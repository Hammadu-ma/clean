/* ---------------------------------------------------------------------
   0089 — create login accounts for people who already exist

   list_people_without_accounts(): students / guardians / teachers who have no
   login yet, with search + paging.
     - student : active students with no profile linked (profiles.student_id)
     - teacher : teachers with no profile linked (profiles.teacher_id)
     - guardian: guardians are not separate records — they are the guardian
       name/phone on student records. Students that share the same guardian
       name + phone are one family. A family is listed until a guardian
       account with that name is linked (guardian_students) to one of its
       children.

   bulk_create_accounts(): creates many accounts in one call. Each row is
   delegated to create_user_account() (same permission check, auth user,
   audit entry) and, for guardians, update_user_account() to link the
   children. One bad row never blocks the others. A username that is already
   taken gets a number appended (kebede -> kebede2) and the final username is
   returned. Passwords are only passed through — never stored or logged here.
   Safe to re-run.
   --------------------------------------------------------------------- */
create or replace function public.list_people_without_accounts(
  p_kind text, p_search text default null, p_limit int default 100, p_offset int default 0
) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  q   text := nullif(btrim(coalesce(p_search, '')), '');
  yr  text := public.current_year_id();
  lim int  := least(greatest(coalesce(p_limit, 100), 1), 200);
  off int  := greatest(coalesce(p_offset, 0), 0);
  res jsonb;
begin
  if not public.has_perm('users.manage') then
    raise exception 'not permitted' using errcode = '42501';
  end if;

  if p_kind = 'student' then
    with base as (
      select s.id, s.reg_no,
             btrim(concat_ws(' ', s.first_name, s.middle_name, s.last_name)) as name,
             s.phone, s.email, concat_ws(' · ', c.name, sec.name) as detail
        from public.students s
        left join public.enrollments e on e.student_id = s.id and e.year_id = yr
        left join public.classes c on c.id = e.class_id
        left join public.sections sec on sec.id = e.section_id
       where s.status = 'active'
         and not exists (select 1 from public.profiles p where p.student_id = s.id)
         and (q is null or concat_ws(' ', s.first_name, s.middle_name, s.last_name) ilike '%' || q || '%'
                        or s.reg_no ilike '%' || q || '%')
    ), pg as (select * from base order by name limit lim offset off)
    select jsonb_build_object(
      'total', (select count(*) from base),
      'rows', coalesce((select jsonb_agg(jsonb_build_object(
          'key', id, 'kind', 'student', 'id', id, 'name', name, 'ref', reg_no,
          'detail', detail, 'phone', phone, 'email', email) order by name) from pg), '[]'::jsonb))
    into res;

  elsif p_kind = 'teacher' then
    with base as (
      select t.id, t.name, t.phone, t.email, t.specialty
        from public.teachers t
       where not exists (select 1 from public.profiles p where p.teacher_id = t.id)
         and (q is null or t.name ilike '%' || q || '%')
    ), pg as (select * from base order by name limit lim offset off)
    select jsonb_build_object(
      'total', (select count(*) from base),
      'rows', coalesce((select jsonb_agg(jsonb_build_object(
          'key', id, 'kind', 'teacher', 'id', id, 'name', name, 'ref', specialty,
          'detail', specialty, 'phone', phone, 'email', email) order by name) from pg), '[]'::jsonb))
    into res;

  elsif p_kind = 'guardian' then
    with g as (
      select lower(btrim(s.guardian_name)) as gname,
             regexp_replace(coalesce(s.guardian_phone, ''), '\D', '', 'g') as gphone,
             (array_agg(btrim(s.guardian_name)))[1] as name,
             (array_agg(s.guardian_phone))[1] as phone,
             (array_agg(s.guardian_relation))[1] as relation,
             array_agg(s.id order by s.last_name, s.first_name) as child_ids,
             string_agg(btrim(concat_ws(' ', s.first_name, s.last_name)), ', ' order by s.last_name, s.first_name) as child_names
        from public.students s
       where s.status = 'active' and nullif(btrim(s.guardian_name), '') is not null
       group by 1, 2
    ), base as (
      select g.* from g
       where not exists (
               select 1 from public.guardian_students gs
                 join public.profiles p on p.id = gs.guardian_id
                where gs.student_id = any (g.child_ids) and lower(btrim(p.full_name)) = g.gname)
         and (q is null or g.gname ilike '%' || lower(q) || '%'
                        or g.child_names ilike '%' || q || '%'
                        or g.gphone like '%' || regexp_replace(q, '\D', '', 'g') || '%' and regexp_replace(q, '\D', '', 'g') <> '')
    ), pg as (select * from base order by name limit lim offset off)
    select jsonb_build_object(
      'total', (select count(*) from base),
      'rows', coalesce((select jsonb_agg(jsonb_build_object(
          'key', md5(gname || '|' || gphone), 'kind', 'guardian', 'id', null, 'name', name,
          'ref', relation, 'detail', child_names, 'phone', phone, 'email', null,
          'student_ids', to_jsonb(child_ids)) order by name) from pg), '[]'::jsonb))
    into res;
  else
    raise exception 'unknown kind %', p_kind;
  end if;
  return res;
end $$;
grant execute on function public.list_people_without_accounts(text, text, int, int) to authenticated;

create or replace function public.bulk_create_accounts(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  rows_in jsonb := coalesce(p_payload->'rows', '[]'::jsonb);
  elem jsonb; out jsonb := '[]'::jsonb; n int := 0;
  kind text; fname text; pw text; base text; uname text; i int; newid uuid;
  kids text[]; role_id text; rowno int;
begin
  if not public.has_perm('users.manage') then
    raise exception 'Creating accounts requires the users.manage permission.' using errcode = '42501';
  end if;
  if jsonb_typeof(rows_in) <> 'array' then raise exception 'rows must be a list'; end if;
  if jsonb_array_length(rows_in) > 50 then raise exception 'at most 50 accounts per batch'; end if;

  for elem in select * from jsonb_array_elements(rows_in) loop
    n := n + 1;
    rowno := coalesce((elem->>'row_no')::int, n);
    kind := elem->>'kind';
    fname := btrim(coalesce(elem->>'full_name', ''));
    pw := elem->>'password';
    begin
      if kind not in ('student', 'teacher', 'guardian') then raise exception 'Unknown person type.'; end if;
      if fname = '' then raise exception 'Name is missing.'; end if;
      if pw is null or length(pw) < 6 then raise exception 'Password must be at least 6 characters.'; end if;
      base := regexp_replace(lower(btrim(coalesce(elem->>'username', ''))), '[^a-z0-9._-]', '', 'g');
      if length(base) < 3 then raise exception 'Username must have at least 3 letters or digits.'; end if;
      role_id := coalesce(nullif(btrim(elem->>'role_def_id'), ''), kind);
      if not exists (select 1 from public.role_defs where id = role_id) then raise exception 'Unknown role.'; end if;

      if kind = 'student' then
        if exists (select 1 from public.profiles where student_id = elem->>'student_id') then
          raise exception 'This student already has an account.'; end if;
      elsif kind = 'teacher' then
        if exists (select 1 from public.profiles where teacher_id = elem->>'teacher_id') then
          raise exception 'This teacher already has an account.'; end if;
      else
        kids := array(select jsonb_array_elements_text(coalesce(elem->'children', '[]'::jsonb)));
        if coalesce(array_length(kids, 1), 0) = 0 then raise exception 'No children are linked to this guardian.'; end if;
        if exists (select 1 from public.guardian_students gs join public.profiles p on p.id = gs.guardian_id
                    where gs.student_id = any (kids) and lower(btrim(p.full_name)) = lower(fname)) then
          raise exception 'This guardian already has an account.'; end if;
      end if;

      uname := base; i := 1;
      while exists (select 1 from public.profiles where lower(username) = uname) loop
        i := i + 1; uname := base || i::text;
      end loop;

      newid := public.create_user_account(
        uname, pw, fname, kind, role_id,
        case when kind = 'teacher' then elem->>'teacher_id' end,
        case when kind = 'student' then elem->>'student_id' end,
        nullif(btrim(elem->>'email'), ''), nullif(btrim(elem->>'phone'), ''));
      if kind = 'guardian' then
        perform public.update_user_account(jsonb_build_object('id', newid, 'children', to_jsonb(kids)));
      end if;
      out := out || jsonb_build_array(jsonb_build_object(
        'row', rowno, 'ok', true, 'username', uname, 'adjusted', uname <> base, 'user_id', newid));
    exception when others then
      out := out || jsonb_build_array(jsonb_build_object('row', rowno, 'ok', false, 'error', sqlerrm));
    end;
  end loop;
  return out;
end $$;
grant execute on function public.bulk_create_accounts(jsonb) to authenticated;
