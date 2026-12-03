-- Swap two slots of one section's timetable in one step (either may be empty).
create or replace function public.swap_timetable_slots(p_class_id text, p_section_id text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions'
as $$
declare yr text := public.current_year_id();
  da int := (p_payload->>'day_a')::int; pa int := (p_payload->>'period_a')::int;
  db_ int := (p_payload->>'day_b')::int; pb int := (p_payload->>'period_b')::int;
begin
  if not public.has_perm('academics.manage') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if da is null or pa is null or db_ is null or pb is null or da not between 0 and 6 or db_ not between 0 and 6 or pa < 1 or pb < 1 then
    raise exception 'Invalid slots.';
  end if;
  update timetable_entries set period = 1000 + pa
   where year_id = yr and class_id = p_class_id and section_id = p_section_id and day = da and period = pa;
  update timetable_entries set day = da, period = pa
   where year_id = yr and class_id = p_class_id and section_id = p_section_id and day = db_ and period = pb;
  update timetable_entries set day = db_, period = pb
   where year_id = yr and class_id = p_class_id and section_id = p_section_id and day = da and period = 1000 + pa;
  perform public.log_action('timetable.swap', p_class_id || '/' || p_section_id, format('day %s P%s <-> day %s P%s', da, pa, db_, pb));
  return jsonb_build_object('swapped', 1);
end $$;
revoke all on function public.swap_timetable_slots(text, text, jsonb) from public, anon;
grant execute on function public.swap_timetable_slots(text, text, jsonb) to authenticated;
