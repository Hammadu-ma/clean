/* Copy one section's timetable to other sections and grades (this year).

   copy_timetable(class, section, {targets: [{class_id, section_id}], replace})
   replace = true  → each target's timetable becomes an exact copy
   replace = false → only the target's empty periods are filled */

create or replace function public.copy_timetable(p_class_id text, p_section_id text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions'
as $$
declare
  yr text := public.current_year_id();
  targets jsonb := coalesce(p_payload->'targets', '[]'::jsonb);
  do_replace boolean := coalesce((p_payload->>'replace')::boolean, false);
  t jsonb; n integer; copied integer := 0; removed integer := 0; sections integer := 0;
begin
  if not public.has_perm('academics.manage') then
    raise exception 'You do not have permission to change the timetable.' using errcode = '42501';
  end if;
  if jsonb_typeof(targets) <> 'array' or jsonb_array_length(targets) = 0 then raise exception 'Choose at least one section to copy to.'; end if;
  if jsonb_array_length(targets) > 200 then raise exception 'Choose up to 200 sections.'; end if;
  if not exists (select 1 from public.timetable_entries where year_id = yr and class_id = p_class_id and section_id = p_section_id) then
    raise exception 'This section has no timetable to copy yet.';
  end if;

  for t in select * from jsonb_array_elements(targets) loop
    if not exists (select 1 from public.sections s where s.id = t->>'section_id' and s.class_id = t->>'class_id') then
      raise exception 'Unknown grade or section.';
    end if;
    continue when t->>'class_id' = p_class_id and t->>'section_id' = p_section_id;
    if do_replace then
      delete from public.timetable_entries where year_id = yr and class_id = t->>'class_id' and section_id = t->>'section_id';
      get diagnostics n = row_count; removed := removed + n;
    end if;
    insert into public.timetable_entries (id, year_id, class_id, section_id, day, period, subject_id, room)
    select 'tt-' || replace(gen_random_uuid()::text, '-', ''), yr, t->>'class_id', t->>'section_id', e.day, e.period, e.subject_id, e.room
      from public.timetable_entries e
     where e.year_id = yr and e.class_id = p_class_id and e.section_id = p_section_id
    on conflict (year_id, class_id, section_id, day, period) do nothing;
    get diagnostics n = row_count; copied := copied + n;
    sections := sections + 1;
  end loop;

  perform public.log_action('timetable.copy', p_class_id || '/' || p_section_id,
                            format('%s lessons to %s sections%s', copied, sections, case when do_replace then ' (replaced)' else '' end));
  return jsonb_build_object('copied', copied, 'removed', removed, 'sections', sections);
end $$;

revoke all on function public.copy_timetable(text, text, jsonb) from public, anon;
grant execute on function public.copy_timetable(text, text, jsonb) to authenticated;
