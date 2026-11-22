/* ---------------------------------------------------------------------
   0085 — "Show Grade in results" per academic year

   The app (Grade configuration page) has always read academic_years.show_grade
   and called set_year_grade_visibility(), but neither was ever created in the
   database, so the switch could not be turned off: the save failed and the
   year kept showing grades. Existing years stay ON (default true).
   Safe to re-run.
   --------------------------------------------------------------------- */
alter table public.academic_years
  add column if not exists show_grade boolean not null default true;

create or replace function public.set_year_grade_visibility(p_year_id text, p_show_grade boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.has_perm('academics.manage_years') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not exists (select 1 from public.academic_years where id = p_year_id) then
    raise exception 'unknown academic year %', p_year_id;
  end if;

  update public.academic_years set show_grade = coalesce(p_show_grade, true) where id = p_year_id;
  perform public.log_action('year.grade_visibility', p_year_id, case when coalesce(p_show_grade, true) then 'shown' else 'hidden' end);
  return jsonb_build_object('yearId', p_year_id, 'showGrade', coalesce(p_show_grade, true));
end $$;
grant execute on function public.set_year_grade_visibility(text, boolean) to authenticated;
