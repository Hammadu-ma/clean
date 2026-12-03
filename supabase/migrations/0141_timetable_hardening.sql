-- Timetable hardening: year-scoped deletes, validated saves, and renumbering
-- lessons when periods are removed/reordered.

create or replace function public.delete_timetable_entry(p_class_id text, p_section_id text, p_day integer, p_period integer)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions'
as $$
begin
  if not public.has_perm('academics.manage') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  delete from public.timetable_entries
   where year_id = public.current_year_id()
     and class_id = p_class_id and section_id = p_section_id and day = p_day and period = p_period;
  perform public.log_action('timetable.delete', p_class_id || '/' || p_section_id, format('day %s period %s', p_day, p_period));
  return jsonb_build_object('deleted', 1);
end $$;

create or replace function public.save_timetable_entry(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions'
as $$
declare
  eid text := coalesce(nullif(p_payload->>'id', ''), 'tt-' || replace(gen_random_uuid()::text, '-', ''));
  c text := p_payload->>'class_id'; s text := p_payload->>'section_id';
  d int; p int; subj text := p_payload->>'subject_id'; rm text := nullif(trim(coalesce(p_payload->>'room', '')), '');
  yr text := public.current_year_id(); found_id text;
begin
  if not public.has_perm('academics.manage') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  begin
    d := (p_payload->>'day')::int; p := (p_payload->>'period')::int;
  exception when others then
    raise exception 'Invalid day or period.';
  end;
  if d is null or d < 0 or d > 6 then raise exception 'Invalid day.'; end if;
  if p is null or p < 1 or p > 30 then raise exception 'Invalid period.'; end if;
  if not exists (select 1 from sections where id = s and class_id = c) then
    raise exception 'That section does not belong to this grade.';
  end if;
  if not exists (select 1 from subjects where id = subj) then
    raise exception 'That subject no longer exists.';
  end if;

  update timetable_entries set day = d, period = p, subject_id = subj, room = rm
   where id = eid and year_id = yr returning id into found_id;
  if found_id is null then
    insert into timetable_entries (id, year_id, class_id, section_id, day, period, subject_id, room)
    values (eid, yr, c, s, d, p, subj, rm)
    on conflict (year_id, class_id, section_id, day, period)
      do update set subject_id = excluded.subject_id, room = excluded.room
    returning id into found_id;
  end if;
  perform public.log_action('timetable.save', found_id, null);
  return jsonb_build_object('entryId', found_id);
end $$;

-- p_map: {"<old period>": <new period>, ...}. Lessons in periods not in the map
-- are deleted. Runs for the current year only.
create or replace function public.remap_timetable_periods(p_map jsonb)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions'
as $$
declare yr text := public.current_year_id(); dropped int; moved int;
begin
  if not public.has_perm('academics.manage') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if jsonb_typeof(p_map) <> 'object' then raise exception 'Invalid period map.'; end if;
  delete from timetable_entries t where t.year_id = yr and not (p_map ? t.period::text);
  get diagnostics dropped = row_count;
  update timetable_entries t set period = 1000 + (p_map->>t.period::text)::int
   where t.year_id = yr and (p_map->>t.period::text)::int <> t.period;
  get diagnostics moved = row_count;
  update timetable_entries set period = period - 1000 where year_id = yr and period > 1000;
  perform public.log_action('timetable.periods', yr, format('%s moved, %s removed', moved, dropped));
  return jsonb_build_object('moved', moved, 'removed', dropped);
end $$;

revoke all on function public.remap_timetable_periods(jsonb) from public, anon;
grant execute on function public.remap_timetable_periods(jsonb) to authenticated;
