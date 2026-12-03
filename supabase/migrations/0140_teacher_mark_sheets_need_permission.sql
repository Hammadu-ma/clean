-- Teachers may create/edit/copy/delete mark sheets only with the exams.manage
-- permission, and then only for the grades and subjects they teach.
-- Non-teacher roles with exams.manage manage all sheets.
create or replace function public.teacher_teaches(p_year_id text, p_class_id text, p_subject_id text)
returns boolean language sql stable security definer set search_path to 'public'
as $$
  select public.has_perm('exams.manage') and exists (
    select 1 from public.profiles p
    join public.teacher_assignments ta on ta.teacher_id = p.teacher_id
    where p.id = auth.uid() and p.role = 'teacher' and p.status = 'active'
      and ta.year_id = p_year_id and ta.class_id = p_class_id and ta.subject_id = p_subject_id
  );
$$;

create or replace function public.is_school_manager_for_exams()
returns boolean language sql stable security definer set search_path to 'public'
as $$
  select public.has_perm('exams.manage')
     and coalesce((select role from public.profiles where id = auth.uid()), '') <> 'teacher';
$$;
revoke all on function public.is_school_manager_for_exams() from public, anon;
grant execute on function public.is_school_manager_for_exams() to authenticated;

do $mig$
declare f text; src text;
begin
  foreach f in array array['public.save_structure(jsonb)', 'public.copy_structure(text,jsonb)', 'public.delete_assessment_structure(text)'] loop
    src := pg_get_functiondef(f::regprocedure);
    src := replace(src, 'public.has_perm(''exams.manage'')', 'public.is_school_manager_for_exams()');
    execute src;
  end loop;
end $mig$;
