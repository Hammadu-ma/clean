/* =========================================================================
   0122 — staff who are also parents (additive only)

   Nothing existing is altered. Two new functions:

   my_children(year)           the signed-in person's linked children with
                               class, fee totals and attendance counts.
                               Works for any role; returns [] when unlinked.
   set_staff_children(...)     admin-only: link / unlink a staff account to
                               students via the existing guardian_students
                               table (the staff member keeps their role).
   ========================================================================= */

create or replace function public.my_children(p_year_id text default null)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  with yr as (select coalesce(p_year_id, public.current_year_id()) as id)
  select coalesce(jsonb_agg(jsonb_build_object(
    'studentId',  s.id,
    'regNo',      s.reg_no,
    'name',       trim(concat_ws(' ', s.first_name, s.middle_name, s.last_name)),
    'photoPath',  s.photo_path,
    'relation',   g.relation,
    'classId',    e.class_id,
    'sectionId',  e.section_id,
    'rollNumber', e.roll_number,
    'feesTotal',  coalesce(f.total, 0),
    'feesPaid',   coalesce(f.paid, 0),
    'present',    coalesce(a.present, 0),
    'absent',     coalesce(a.absent, 0),
    'excused',    coalesce(a.excused, 0)
  ) order by s.first_name, s.last_name), '[]'::jsonb)
  from public.guardian_students g
  join public.students s on s.id = g.student_id
  cross join yr
  left join public.enrollments e on e.student_id = s.id and e.year_id = yr.id
  left join lateral (
    select sum(fi.amount) as total, sum(fi.paid) as paid
    from public.fee_items fi
    where fi.student_id = s.id and fi.year_id = yr.id
      and not (coalesce(fi.is_penalty, false) and coalesce(fi.penalty_waived, false))
  ) f on true
  left join lateral (
    select count(*) filter (where ae.status = 'present') as present,
           count(*) filter (where ae.status = 'absent')  as absent,
           count(*) filter (where ae.status = 'excused') as excused
    from public.attendance_entries ae
    where ae.student_id = s.id and ae.year_id = yr.id
  ) a on true
  where g.guardian_id = auth.uid();
$$;
revoke all on function public.my_children(text) from public;
grant execute on function public.my_children(text) to authenticated;

create or replace function public.set_staff_children(
  p_profile  text,
  p_children text[],
  p_relation text default 'Parent'
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  pid uuid := p_profile::uuid;
  ids text[] := coalesce(p_children, '{}');
begin
  if not (public.is_admin() or public.has_perm('users.manage')) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles where id = pid and role in ('teacher', 'admin')) then
    raise exception 'Only staff accounts can be linked this way' using errcode = '22023';
  end if;

  delete from public.guardian_students
   where guardian_id = pid and not (student_id = any (ids));

  insert into public.guardian_students (guardian_id, student_id, relation)
  select pid, s.id, coalesce(nullif(trim(p_relation), ''), 'Parent')
  from public.students s
  where s.id = any (ids)
  on conflict (guardian_id, student_id) do nothing;
end $$;
revoke all on function public.set_staff_children(text, text[], text) from public;
grant execute on function public.set_staff_children(text, text[], text) to authenticated;

create or replace function public.staff_children(p_profile text)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if not (public.is_admin() or public.has_perm('users.manage')) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'studentId', s.id, 'regNo', s.reg_no, 'relation', g.relation,
      'name', trim(concat_ws(' ', s.first_name, s.middle_name, s.last_name))
    ) order by s.first_name)
    from public.guardian_students g
    join public.students s on s.id = g.student_id
    where g.guardian_id = p_profile::uuid
  ), '[]'::jsonb);
end $$;
revoke all on function public.staff_children(text) from public;
grant execute on function public.staff_children(text) to authenticated;
