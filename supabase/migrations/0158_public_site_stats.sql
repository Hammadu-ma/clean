/* 0158 — public landing stats (real counts only, no personal data) */
create or replace function public.public_site_meta()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'school', (select jsonb_build_object('name', name, 'motto', motto, 'siteContent', site_content) from public.schools order by id limit 1),
    'classes', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by level) from public.classes), '[]'::jsonb),
    'stats', jsonb_build_object(
      'students', (select count(*) from public.students where coalesce(status,'active') = 'active'),
      'teachers', (select count(*) from public.teachers),
      'classes',  (select count(*) from public.classes),
      'subjects', (select count(*) from public.subjects)));
$$;
revoke all on function public.public_site_meta() from public, anon, authenticated;
grant execute on function public.public_site_meta() to service_role;
