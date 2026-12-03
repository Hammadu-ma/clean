-- Time formats: named period/break layouts, each linked to grades.
-- [{id, name, slots:[{kind:'period'|'break', period?, name?, time, end?}], classIds:[]}]
-- The format with id 'default' covers every grade not linked elsewhere.
alter table public.schools add column if not exists bell_formats jsonb not null default '[]'::jsonb;

create or replace function public.save_bell_formats(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions'
as $$
declare def jsonb; per jsonb; p_formats jsonb := p_payload->'formats';
begin
  if not public.has_perm('academics.manage') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if jsonb_typeof(p_formats) is distinct from 'array' then raise exception 'Invalid time formats.'; end if;
  select f into def from jsonb_array_elements(p_formats) f where f->>'id' = 'default';
  if def is null then raise exception 'The default time format is missing.'; end if;
  select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('period', (s->>'period')::int, 'time', s->>'time', 'end', nullif(s->>'end', ''))))
    into per from jsonb_array_elements(def->'slots') s where s->>'kind' = 'period';
  if per is null then raise exception 'The default time format needs at least one period.'; end if;
  update public.schools set bell_formats = p_formats, periods = per
   where id = (select id from public.schools order by id limit 1);
  perform public.log_action('timetable.formats', null, format('%s formats', jsonb_array_length(p_formats)));
  return jsonb_build_object('saved', jsonb_array_length(p_formats));
end $$;
revoke all on function public.save_bell_formats(jsonb) from public, anon;
grant execute on function public.save_bell_formats(jsonb) to authenticated;

drop function if exists public.remap_timetable_periods(jsonb);
create or replace function public.remap_timetable_periods(p_map jsonb, p_class_ids jsonb default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions'
as $$
declare yr text := public.current_year_id(); dropped int; moved int;
begin
  if not public.has_perm('academics.manage') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if jsonb_typeof(p_map) <> 'object' then raise exception 'Invalid period map.'; end if;
  create temp table if not exists _remap_cls(id text) on commit drop;
  delete from _remap_cls;
  if p_class_ids is null then insert into _remap_cls select id from classes;
  else insert into _remap_cls select jsonb_array_elements_text(p_class_ids); end if;
  delete from timetable_entries t where t.year_id = yr and t.class_id in (select id from _remap_cls) and not (p_map ? t.period::text);
  get diagnostics dropped = row_count;
  update timetable_entries t set period = 1000 + (p_map->>t.period::text)::int
   where t.year_id = yr and t.class_id in (select id from _remap_cls) and (p_map->>t.period::text)::int <> t.period;
  get diagnostics moved = row_count;
  update timetable_entries set period = period - 1000 where year_id = yr and period > 1000;
  perform public.log_action('timetable.periods', yr, format('%s moved, %s removed', moved, dropped));
  return jsonb_build_object('moved', moved, 'removed', dropped);
end $$;
revoke all on function public.remap_timetable_periods(jsonb, jsonb) from public, anon;
grant execute on function public.remap_timetable_periods(jsonb, jsonb) to authenticated;
