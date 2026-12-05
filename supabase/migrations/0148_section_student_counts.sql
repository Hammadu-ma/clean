-- Active students per section for the selected year, for the Classes page (whole school).
create or replace function public.section_student_counts(p_year_id text default null)
returns jsonb language sql stable security definer set search_path to 'public','extensions' as $$
  select coalesce(jsonb_agg(jsonb_build_object('class_id',class_id,'section_id',section_id,'count',n)),'[]'::jsonb)
  from (
    select e.class_id, e.section_id, count(*) n
    from public.enrollments e
    where e.year_id = coalesce(p_year_id, public.current_year_id()) and e.status = 'active'
    group by e.class_id, e.section_id
  ) c
  where public.is_admin() or public.has_perm('academics.view');
$$;
revoke all on function public.section_student_counts(text) from public, anon;
grant execute on function public.section_student_counts(text) to authenticated;
