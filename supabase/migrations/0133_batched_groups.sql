-- 0133: fewer round trips per page load.
--
-- 1. get_app_groups(groups[], year) returns several get_app_group() results in
--    one call, so a page that needs 3-4 feature groups costs one request
--    instead of 3-4. SECURITY INVOKER: every group is read through the same
--    function, as the same user, under the same RLS as before. When the
--    notifications group is requested, the caller's notifications_pulse()
--    fingerprint is included so the client needs no separate baseline call.
--
-- 2. get_bootstrap_v3 carries `hasChildren` (does the caller have linked
--    children?) so the sidebar no longer calls my_children() on every load.
--    The helper answers only for auth.uid() and returns a boolean.

create or replace function public.i_have_linked_children()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select exists (select 1 from public.guardian_students g where g.guardian_id = auth.uid());
$function$;

revoke execute on function public.i_have_linked_children() from public, anon;
grant execute on function public.i_have_linked_children() to authenticated;

create or replace function public.get_app_groups(p_groups text[], p_year_id text default null)
returns jsonb
language sql
stable
set search_path to 'public', 'extensions'
as $function$
  select coalesce(jsonb_object_agg(g, public.get_app_group(g, p_year_id)), '{}'::jsonb)
    || case when 'notifications' = any(p_groups)
         then jsonb_build_object('__pulse', public.notifications_pulse(p_year_id))
         else '{}'::jsonb end
  from (
    select distinct g from unnest(p_groups) as g
    where g in ('core','academics','attendance','fees','homework','timetable','announcements',
                'messaging','notifications','events','audit','reports','people')
    limit 13
  ) x;
$function$;

revoke execute on function public.get_app_groups(text[], text) from public, anon;
grant execute on function public.get_app_groups(text[], text) to authenticated;

CREATE OR REPLACE FUNCTION public.get_bootstrap_v3(p_year_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  with scope as (
    select public.my_scope(coalesce(p_year_id, public.current_year_id())) as s,
           coalesce(p_year_id, public.current_year_id()) as yr
  )
  select public.get_bootstrap(p_year_id)
    || jsonb_build_object(
      'teachers', coalesce((
        select jsonb_agg(to_jsonb(t) order by t.name)
        from (
          select id,name,phone,email,specialty
          from public.teachers
        ) t
      ), '[]'::jsonb),
      'teacher_assignments', coalesce((
        select jsonb_agg(to_jsonb(a) order by a.class_id,a.section_id,a.subject_id)
        from (
          select id,year_id,class_id,section_id,subject_id,teacher_id
          from public.teacher_assignments
          cross join scope
          where year_id=scope.yr
            and ((scope.s->>'role')='admin'
                 or teacher_id=(scope.s->>'teacherId'))
        ) a
      ), '[]'::jsonb),
      'role_permissions', coalesce((
        select jsonb_agg(to_jsonb(rp) order by rp.role_def_id,rp.permission_id)
        from (
          select role_def_id,permission_id from public.role_permissions
        ) rp
      ), '[]'::jsonb),
      'current_student', (
        select jsonb_build_object(
          'id',s.id,'reg_no',s.reg_no,'first_name',s.first_name,'middle_name',s.middle_name,
          'last_name',s.last_name,'gender',s.gender,'dob',s.dob,'phone',s.phone,'email',s.email,
          'address',s.address,'photo_path',s.photo_path,'guardian_name',s.guardian_name,
          'mother_name',s.mother_name,'guardian_relation',s.guardian_relation,
          'guardian_phone',s.guardian_phone,'guardian_address',s.guardian_address,
          'admission_no',s.admission_no,'admission_date',s.admission_date,
          'previous_school',s.previous_school,'admission_type',s.admission_type,
          'enrollment',(
            select to_jsonb(e)
            from public.enrollments e cross join scope
            where e.student_id=s.id and e.year_id=scope.yr
            order by e.enrolled_on desc nulls last limit 1
          )
        )
        from public.students s cross join scope
        where (scope.s->>'role')='student' and s.id=(scope.s->>'studentId')
        limit 1
      ),
      'guardian_children', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id',s.id,'reg_no',s.reg_no,'first_name',s.first_name,'middle_name',s.middle_name,
          'last_name',s.last_name,'gender',s.gender,'dob',s.dob,'phone',s.phone,'email',s.email,
          'address',s.address,'photo_path',s.photo_path,'guardian_name',s.guardian_name,
          'mother_name',s.mother_name,'guardian_relation',s.guardian_relation,
          'guardian_phone',s.guardian_phone,'guardian_address',s.guardian_address,
          'admission_no',s.admission_no,'admission_date',s.admission_date,
          'previous_school',s.previous_school,'admission_type',s.admission_type,
          'enrollment',(
            select to_jsonb(e)
            from public.enrollments e cross join scope
            where e.student_id=s.id and e.year_id=scope.yr
            order by e.enrolled_on desc nulls last limit 1
          )
        ) order by s.last_name,s.first_name)
        from public.students s cross join scope
        where (scope.s->>'role')='guardian'
          and exists (
            select 1 from public.guardian_students g
            where g.guardian_id=auth.uid() and g.student_id=s.id
          )
      ), '[]'::jsonb)
    )
    || jsonb_build_object('yearFlags', public.get_year_grade_flags())
    || jsonb_build_object('hasChildren', public.i_have_linked_children());
$function$;
