/* ---------------------------------------------------------------------
   0091 — Library: families + multi-book transfer

   library_list_families   — every family (a guardian and their linked children),
                             plus students with no guardian, with how many books
                             each child currently has. Librarian/admin only.
   library_transfer_many   — lend / sell / give several books to ONE student in a
                             single all-or-nothing call. It reuses library_transfer,
                             so stock locks, fee items and notifications behave
                             exactly the same as a single transfer.

   Idempotent — safe to re-run.
   --------------------------------------------------------------------- */

create or replace function public.library_list_families(
  p_search text default null, p_limit int default 40, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare res jsonb; n int; s text := nullif(btrim(coalesce(p_search, '')), '');
begin
  perform public._library_manage();

  with fam as (
    -- one row per guardian (family head)
    select pr.id::text as fid, pr.full_name as fname, pr.phone as phone, false as unlinked
      from public.profiles pr
     where pr.role = 'guardian' and pr.status = 'active'
    union all
    -- students nobody is linked to: shown as their own family so none are missed
    select 'student:' || st.id, trim(st.first_name || ' ' || st.last_name) || ' (no guardian linked)', st.phone, true
      from public.students st
     where st.status = 'active'
       and not exists (select 1 from public.guardian_students g where g.student_id = st.id)
  ),
  kids as (
    select g.guardian_id::text as fid, st.id as sid,
           trim(st.first_name || ' ' || coalesce(st.middle_name || ' ', '') || st.last_name) as sname
      from public.guardian_students g join public.students st on st.id = g.student_id
     where st.status = 'active'
    union all
    select 'student:' || st.id, st.id,
           trim(st.first_name || ' ' || coalesce(st.middle_name || ' ', '') || st.last_name)
      from public.students st
     where st.status = 'active'
       and not exists (select 1 from public.guardian_students g where g.student_id = st.id)
  ),
  filt as (
    select f.* from fam f
     where s is null or f.fname ilike '%' || s || '%'
        or exists (select 1 from kids k where k.fid = f.fid and k.sname ilike '%' || s || '%')
  )
  select count(*) into n from filt;

  with fam as (
    select pr.id::text as fid, pr.full_name as fname, pr.phone as phone
      from public.profiles pr where pr.role = 'guardian' and pr.status = 'active'
    union all
    select 'student:' || st.id, trim(st.first_name || ' ' || st.last_name) || ' (no guardian linked)', st.phone
      from public.students st
     where st.status = 'active'
       and not exists (select 1 from public.guardian_students g where g.student_id = st.id)
  ),
  kids as (
    select g.guardian_id::text as fid, st.id as sid,
           trim(st.first_name || ' ' || coalesce(st.middle_name || ' ', '') || st.last_name) as sname
      from public.guardian_students g join public.students st on st.id = g.student_id
     where st.status = 'active'
    union all
    select 'student:' || st.id, st.id,
           trim(st.first_name || ' ' || coalesce(st.middle_name || ' ', '') || st.last_name)
      from public.students st
     where st.status = 'active'
       and not exists (select 1 from public.guardian_students g where g.student_id = st.id)
  ),
  filt as (
    select f.* from fam f
     where s is null or f.fname ilike '%' || s || '%'
        or exists (select 1 from kids k where k.fid = f.fid and k.sname ilike '%' || s || '%')
     order by f.fname
     limit least(greatest(coalesce(p_limit, 40), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', f.fid, 'name', f.fname, 'phone', f.phone,
           'children', coalesce((
              select jsonb_agg(jsonb_build_object(
                       'id', k.sid, 'name', k.sname,
                       'onLoan', coalesce((select sum(t.qty) from public.library_transactions t
                                            where t.student_id = k.sid and t.status = 'borrowed'), 0),
                       'owned',  coalesce((select sum(t.qty) from public.library_transactions t
                                            where t.student_id = k.sid and t.status in ('purchased','gifted')), 0))
                     order by k.sname)
                from kids k where k.fid = f.fid), '[]'::jsonb)
         ) order by f.fname), '[]'::jsonb)
    into res from filt f;

  return jsonb_build_object('total', n, 'rows', res);
end $$;

create or replace function public.library_transfer_many(
  p_student_id text, p_kind text, p_payload jsonb,
  p_due_date date default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare it jsonb; cnt int := 0; fees int := 0; r jsonb;
begin
  perform public._library_manage();
  if jsonb_typeof(p_payload->'items') <> 'array' or jsonb_array_length(p_payload->'items') = 0 then
    raise exception 'choose at least one book';
  end if;
  if jsonb_array_length(p_payload->'items') > 40 then raise exception 'too many books at once (max 40)'; end if;

  for it in select * from jsonb_array_elements(p_payload->'items') loop
    -- any failure (e.g. not enough copies) rolls the whole batch back
    r := public.library_transfer(it->>'bookId', p_student_id, p_kind,
                                 greatest(coalesce((it->>'qty')::int, 1), 1), p_due_date, p_note);
    cnt := cnt + 1;
    if r->>'feeItemId' is not null then fees := fees + 1; end if;
  end loop;
  return jsonb_build_object('books', cnt, 'fees', fees);
end $$;

do $$ declare f text; begin
  foreach f in array array[
    'library_list_families(text,int,int)', 'library_transfer_many(text,text,jsonb,date,text)']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
