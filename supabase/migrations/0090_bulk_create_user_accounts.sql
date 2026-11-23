/* 0090 — create logins for people who are already on file, many at a time.

   Used by Users & roles → "Existing people". Each item creates one account by
   calling create_user_account() (so permission checks, auth records, audit
   log and username rules stay in one place) inside its own sub-transaction:
   one bad row never stops the others, and nothing is half-created.

   payload = { "items": [ {
       "kind": "student" | "teacher" | "guardian",
       "username": "...", "password": "...", "full_name": "...", "phone": "...",
       "student_id": "...",          -- kind = student
       "teacher_id": "...",          -- kind = teacher
       "children":  ["id", ...]      -- kind = guardian (student ids)
   } ] }
   returns { "results": [ { "index": 0, "ok": true, "id": "<uuid>" }
                        | { "index": 1, "ok": false, "error": "..." } ] }
   Passwords are only passed on to Supabase Auth; they are never stored or logged. */
create or replace function public.bulk_create_user_accounts(p_payload jsonb)
returns jsonb
language plpgsql security definer set search_path to 'public', 'extensions'
as $$
declare
  items jsonb := coalesce(p_payload->'items', '[]'::jsonb);
  it jsonb;
  i int := 0;
  results jsonb := '[]'::jsonb;
  k text; uname text; pw text; nm text; phone text; sid text; tid text;
  new_id uuid; msg text;
begin
  if not public.has_perm('users.manage') then
    raise exception 'Creating accounts requires the users.manage permission.' using errcode = '42501';
  end if;
  if jsonb_typeof(items) <> 'array' then raise exception 'items must be a list'; end if;
  if jsonb_array_length(items) > 100 then raise exception 'Too many accounts in one request (max 100).'; end if;

  for it in select * from jsonb_array_elements(items) loop
    begin
      k     := it->>'kind';
      uname := lower(btrim(coalesce(it->>'username', '')));
      pw    := coalesce(it->>'password', '');
      nm    := btrim(coalesce(it->>'full_name', ''));
      phone := nullif(btrim(coalesce(it->>'phone', '')), '');
      sid   := nullif(it->>'student_id', '');
      tid   := nullif(it->>'teacher_id', '');

      if k not in ('student','teacher','guardian') then raise exception 'Invalid account type.'; end if;
      if nm = '' then raise exception 'Name is required.'; end if;
      if uname !~ '^[a-z0-9][a-z0-9._-]{2,63}$' then
        raise exception 'Username must be 3-64 characters: letters, numbers, dot, underscore or hyphen.';
      end if;
      if length(pw) < 6 then raise exception 'Password must be at least 6 characters.'; end if;

      if k = 'student' then
        if sid is null or not exists (select 1 from public.students where id = sid) then
          raise exception 'Student record not found.';
        end if;
        if exists (select 1 from public.profiles where student_id = sid) then
          raise exception 'This student already has a login.';
        end if;
      elsif k = 'teacher' then
        if tid is null or not exists (select 1 from public.teachers where id = tid) then
          raise exception 'Teacher record not found.';
        end if;
        if exists (select 1 from public.profiles where teacher_id = tid) then
          raise exception 'This teacher already has a login.';
        end if;
      else
        if jsonb_typeof(it->'children') is distinct from 'array' or jsonb_array_length(it->'children') = 0 then
          raise exception 'A guardian login needs at least one child.';
        end if;
      end if;

      new_id := public.create_user_account(
        uname, pw, nm, k, k,
        case when k = 'teacher' then tid end,
        case when k = 'student' then sid end,
        null, phone);

      if k = 'guardian' then
        insert into public.guardian_students (guardian_id, student_id)
        select new_id, s.id from public.students s
        where s.id = any(array(select jsonb_array_elements_text(it->'children')))
        on conflict do nothing;
      end if;

      results := results || jsonb_build_object('index', i, 'ok', true, 'id', new_id);
    exception when others then
      msg := sqlerrm;
      -- only pass on messages written for people; anything else stays generic
      if msg !~* '(username|password|already has a login|not found|required|invalid account type|at least one child|permission)' then
        msg := 'Could not create this account.';
      end if;
      results := results || jsonb_build_object('index', i, 'ok', false, 'error', msg);
    end;
    i := i + 1;
  end loop;

  return jsonb_build_object('results', results);
end $$;

revoke execute on function public.bulk_create_user_accounts(jsonb) from public, anon;
grant execute on function public.bulk_create_user_accounts(jsonb) to authenticated, service_role;
