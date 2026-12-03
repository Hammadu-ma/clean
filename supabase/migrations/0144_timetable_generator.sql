-- Timetable generator: lessons per week per grade subject, and a one-step apply.
alter table public.class_subjects add column if not exists weekly int check (weekly is null or weekly between 0 and 40);

create or replace function public.get_class_subjects()
returns jsonb language sql stable security definer set search_path to 'public'
as $$
  select case when auth.uid() is null then '[]'::jsonb else
    coalesce((select jsonb_agg(jsonb_build_object('class_id', class_id, 'subject_id', subject_id, 'weekly', weekly)) from public.class_subjects), '[]'::jsonb) end;
$$;

-- p_payload: {items:[{class_id, subject_id, weekly}]}
create or replace function public.set_weekly_lessons(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare n int;
begin
  if not public.has_perm('academics.manage') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  insert into class_subjects (class_id, subject_id, weekly)
  select i->>'class_id', i->>'subject_id', least(greatest((i->>'weekly')::int, 0), 40)
    from jsonb_array_elements(coalesce(p_payload->'items', '[]'::jsonb)) i
   where exists (select 1 from classes c where c.id = i->>'class_id') and exists (select 1 from subjects s where s.id = i->>'subject_id')
  on conflict (class_id, subject_id) do update set weekly = excluded.weekly;
  get diagnostics n = row_count;
  return jsonb_build_object('saved', n);
end $$;

-- p_payload: {mode:'fill'|'rebuild', class_ids:[...], entries:[{class_id, section_id, day, period, subject_id}]}
create or replace function public.apply_generated_timetable(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions'
as $$
declare yr text := public.current_year_id(); removed int := 0; added int;
begin
  if not public.has_perm('academics.manage') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_payload->>'mode' = 'rebuild' then
    delete from timetable_entries where year_id = yr
      and class_id in (select jsonb_array_elements_text(coalesce(p_payload->'class_ids', '[]'::jsonb)));
    get diagnostics removed = row_count;
  end if;
  insert into timetable_entries (id, year_id, class_id, section_id, day, period, subject_id)
  select 'tt-' || replace(gen_random_uuid()::text, '-', ''), yr, e->>'class_id', e->>'section_id', (e->>'day')::int, (e->>'period')::int, e->>'subject_id'
    from jsonb_array_elements(coalesce(p_payload->'entries', '[]'::jsonb)) e
   where exists (select 1 from sections s where s.id = e->>'section_id' and s.class_id = e->>'class_id')
     and exists (select 1 from subjects s where s.id = e->>'subject_id')
     and (e->>'day')::int between 0 and 6 and (e->>'period')::int > 0
  on conflict (year_id, class_id, section_id, day, period) do nothing;
  get diagnostics added = row_count;
  perform public.log_action('timetable.generate', yr, format('%s added, %s replaced', added, removed));
  return jsonb_build_object('added', added, 'removed', removed);
end $$;

revoke all on function public.set_weekly_lessons(jsonb) from public, anon;
revoke all on function public.apply_generated_timetable(jsonb) from public, anon;
grant execute on function public.set_weekly_lessons(jsonb) to authenticated;
grant execute on function public.apply_generated_timetable(jsonb) to authenticated;
