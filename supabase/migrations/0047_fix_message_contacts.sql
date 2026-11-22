/* ---------------------------------------------------------------------
   0047 — Messaging: non-admin users could not see their related contacts

   Causes fixed
   1. can_message_user() relied on can_view_student(), which evaluates the
      CALLER's identity — so it was wrong/asymmetric when checking another
      user (e.g. student -> teacher, guardian -> teacher). It now uses
      explicit, symmetric joins (enrollments x teacher_assignments).
   2. Everyone -> admin and teacher <-> teacher are always allowed.
   3. Default communication permissions are re-granted to the teacher,
      student, guardian (and coordinator) roles if the clean-baseline reset
      or a manual edit removed them (has_perm('communication.send') failing
      returned an empty contact list for every non-admin).
   Idempotent. Safe to re-run.
   --------------------------------------------------------------------- */

-- 3. Re-grant default communication permissions (no-op if already there).
insert into public.role_permissions (role_def_id, permission_id)
select r.role_def_id, r.permission_id
from (values
  ('teacher','communication.view'),('teacher','communication.send'),
  ('teacher','communication.message_student'),('teacher','communication.message_parent'),
  ('teacher','communication.message_admin'),
  ('student','communication.view'),('student','communication.send'),
  ('student','communication.message_teacher'),('student','communication.message_admin'),
  ('guardian','communication.view'),('guardian','communication.send'),
  ('guardian','communication.message_teacher'),('guardian','communication.message_admin'),
  ('coordinator','communication.view'),('coordinator','communication.send'),
  ('coordinator','communication.message_teacher'),('coordinator','communication.message_student'),
  ('coordinator','communication.message_parent'),('coordinator','communication.message_admin')
) as r(role_def_id, permission_id)
where exists (select 1 from public.role_defs d where d.id = r.role_def_id)
  and exists (select 1 from public.permissions p where p.id = r.permission_id)
on conflict do nothing;

-- 1 + 2. Symmetric, caller-independent relationship check.
create or replace function public.can_message_user(other uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    with me   as (select * from public.profiles where id = auth.uid() and status = 'active'),
         them as (select * from public.profiles where id = other     and status = 'active')
    select 1 from me, them
    where me.id <> them.id
      and (public.is_admin() or public.has_perm('communication.send'))
      and (
        me.role = 'admin'
        or them.role = 'admin'
        or (me.role = 'teacher' and them.role = 'teacher')
        -- teacher <-> student (teacher assigned to the student's section)
        or (me.role = 'teacher' and them.role = 'student' and exists (
              select 1 from public.teacher_assignments ta
              join public.enrollments e on e.year_id = ta.year_id
                and e.class_id = ta.class_id and e.section_id = ta.section_id
                and e.status = 'active'
              where ta.teacher_id::text = me.teacher_id::text
                and e.student_id::text = them.student_id::text))
        or (me.role = 'student' and them.role = 'teacher' and exists (
              select 1 from public.teacher_assignments ta
              join public.enrollments e on e.year_id = ta.year_id
                and e.class_id = ta.class_id and e.section_id = ta.section_id
                and e.status = 'active'
              where ta.teacher_id::text = them.teacher_id::text
                and e.student_id::text = me.student_id::text))
        -- teacher <-> guardian (via the guardian's children)
        or (me.role = 'teacher' and them.role = 'guardian' and exists (
              select 1 from public.guardian_students g
              join public.enrollments e on e.student_id::text = g.student_id::text and e.status = 'active'
              join public.teacher_assignments ta on ta.year_id = e.year_id
                and ta.class_id = e.class_id and ta.section_id = e.section_id
              where g.guardian_id = them.id and ta.teacher_id::text = me.teacher_id::text))
        or (me.role = 'guardian' and them.role = 'teacher' and exists (
              select 1 from public.guardian_students g
              join public.enrollments e on e.student_id::text = g.student_id::text and e.status = 'active'
              join public.teacher_assignments ta on ta.year_id = e.year_id
                and ta.class_id = e.class_id and ta.section_id = e.section_id
              where g.guardian_id = me.id and ta.teacher_id::text = them.teacher_id::text))
      )
  );
$$;

revoke all on function public.can_message_user(uuid) from public, anon;
grant execute on function public.can_message_user(uuid) to authenticated;

notify pgrst, 'reload schema';
