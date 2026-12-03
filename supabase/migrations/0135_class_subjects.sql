/* Teacher assignments: each grade's subject list, and copying a year's assignments.

   class_subjects says which subjects a grade takes. The assignments board
   measures gaps against it: every section of the grade needs a teacher for
   each of these subjects. Seeded from the subjects already assigned in a grade. */

create table if not exists public.class_subjects (
  class_id   text not null references public.classes(id) on delete cascade,
  subject_id text not null references public.subjects(id) on delete cascade,
  primary key (class_id, subject_id)
);
alter table public.class_subjects enable row level security;
drop policy if exists class_subjects_sel on public.class_subjects;
create policy class_subjects_sel on public.class_subjects for select to authenticated using (true);

insert into public.class_subjects (class_id, subject_id)
select distinct class_id, subject_id from public.teacher_assignments
on conflict do nothing;

/* [{class_id, subject_id}] for every grade */
create or replace function public.get_class_subjects()
returns jsonb language sql stable security definer set search_path to 'public'
as $$
  select case when auth.uid() is null then '[]'::jsonb else
    coalesce((select jsonb_agg(jsonb_build_object('class_id', class_id, 'subject_id', subject_id)) from public.class_subjects), '[]'::jsonb) end;
$$;

/* Replaces a grade's subject list: p_payload = {subject_ids: [...]} */
create or replace function public.set_class_subjects(p_class_id text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare ids text[] := array(select jsonb_array_elements_text(coalesce(p_payload->'subject_ids', '[]'::jsonb)));
begin
  if not public.has_perm('academics.manage') then
    raise exception 'You do not have permission to change grade subjects.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.classes where id = p_class_id) then
    raise exception 'That grade no longer exists.' using errcode = 'P0002';
  end if;
  delete from public.class_subjects where class_id = p_class_id and not (subject_id = any(ids));
  insert into public.class_subjects (class_id, subject_id)
  select p_class_id, s.id from public.subjects s where s.id = any(ids)
  on conflict do nothing;
  perform public.log_action('class_subjects.update', p_class_id, cardinality(ids)::text || ' subjects');
  return jsonb_build_object('count', (select count(*) from public.class_subjects where class_id = p_class_id));
end $$;

/* Copies one year's teacher assignments into another; slots already filled are kept. */
create or replace function public.copy_assignments(p_from_year text, p_to_year text)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions'
as $$
declare n integer;
begin
  if not public.has_perm('academics.manage') then
    raise exception 'You do not have permission to manage teacher assignments.' using errcode = '42501';
  end if;
  if p_from_year = p_to_year then
    raise exception 'Pick a different year to copy from.' using errcode = '22023';
  end if;
  insert into public.teacher_assignments (id, year_id, class_id, section_id, subject_id, teacher_id)
  select 'asg-' || replace(gen_random_uuid()::text, '-', ''), p_to_year, a.class_id, a.section_id, a.subject_id, a.teacher_id
    from public.teacher_assignments a
   where a.year_id = p_from_year
  on conflict (year_id, class_id, section_id, subject_id) do nothing;
  get diagnostics n = row_count;
  perform public.log_action('assignment.copy', p_to_year, n::text || ' copied from ' || p_from_year);
  return jsonb_build_object('copied', n);
end $$;

revoke all on function public.get_class_subjects() from public, anon;
revoke all on function public.set_class_subjects(text, jsonb) from public, anon;
revoke all on function public.copy_assignments(text, text) from public, anon;
grant execute on function public.get_class_subjects() to authenticated;
grant execute on function public.set_class_subjects(text, jsonb) to authenticated;
grant execute on function public.copy_assignments(text, text) to authenticated;
