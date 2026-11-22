/* ---------------------------------------------------------------------
   0086 — expose "Show Grade in results" to every signed-in user

   get_bootstrap_v3() projects only id/name/dates/is_active for academic
   years, so the show_grade flag saved by 0085 never reached the app and
   every year looked like "show grade" again after a reload. This tiny
   read-only function returns just the flags; the app merges them in.
   Requires 0085. Safe to re-run.
   --------------------------------------------------------------------- */
create or replace function public.get_year_grade_flags()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'show_grade', show_grade)), '[]'::jsonb)
    from public.academic_years;
$$;
grant execute on function public.get_year_grade_flags() to authenticated;
