-- 0127: carry the per-year "show grade" flags inside get_bootstrap_v3.
--
-- Every page load used to make a separate get_year_grade_flags() call right
-- after the bootstrap, purely to read one boolean per academic year. That was
-- one extra serverless invocation per page view. The bootstrap now includes
-- the same answer under `yearFlags` (computed by the same SECURITY DEFINER
-- function, so nothing about who can see what changes). The client still falls
-- back to the separate call when `yearFlags` is absent, so app and database can
-- be deployed in either order.
--
-- The body below is the live definition of get_bootstrap_v3 unchanged, with
-- only the final `|| jsonb_build_object('yearFlags', ...)` added.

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
    || jsonb_build_object('yearFlags', public.get_year_grade_flags());
$function$;
