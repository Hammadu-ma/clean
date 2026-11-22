/* ---------------------------------------------------------------------
   0084 — bulk marks import / export

   export_marksheet(): one assessment's class list with Student ID, section,
   roll number and current marks, plus the item list and workflow status.
   Same access gate as saving marks (admin, or the assigned teacher).

   bulk_save_marks(): saves many students' marks in one call. Each row is MERGED
   into the student's existing marks (items not mentioned are untouched —
   save_student_marks() alone would delete them) and then saved through
   save_student_marks(), so the lock trigger (only draft/returned can be edited),
   the range check against each item's maximum and access rules all still apply.
   Each row runs in its own sub-transaction and reports its own outcome.
   Safe to re-run.
   --------------------------------------------------------------------- */
create or replace function public.export_marksheet(p_structure_id text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare st public.assessment_structures;
begin
  select * into st from public.assessment_structures where id = p_structure_id;
  if st.id is null then raise exception 'unknown assessment'; end if;
  if not (public.is_admin() or public.teacher_can_write_structure(p_structure_id)) then
    raise exception 'You do not have access to this assessment.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'status', public.structure_status(p_structure_id),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'max', i.max_mark) order by i.sort)
      from public.assessment_items i where i.structure_id = st.id), '[]'::jsonb),
    'rows', coalesce((
      select jsonb_agg(to_jsonb(x) order by x.section, x.roll_number nulls last, x.full_name)
      from (
        select s.id as student_id, s.reg_no,
               btrim(coalesce(s.first_name,'') || ' ' || coalesce(s.middle_name,'') || ' ' || coalesce(s.last_name,'')) as full_name,
               sec.name as section, e.roll_number,
               coalesce((select jsonb_object_agg(m.item_id, m.raw_mark)
                         from public.assessment_marks m
                         where m.structure_id = st.id and m.student_id = s.id), '{}'::jsonb) as marks
          from public.enrollments e
          join public.students s on s.id = e.student_id
          left join public.sections sec on sec.id = e.section_id
         where e.year_id = st.year_id and e.class_id = st.class_id and e.status = 'active') x), '[]'::jsonb));
end $$;
grant execute on function public.export_marksheet(text) to authenticated;

create or replace function public.bulk_save_marks(p_structure_id text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  st public.assessment_structures;
  rows_in jsonb := coalesce(p_payload->'rows', '[]'::jsonb);
  elem jsonb; sid text; vals jsonb; merged jsonb; k text;
  out jsonb := '[]'::jsonb; n int := 0;
begin
  select * into st from public.assessment_structures where id = p_structure_id;
  if st.id is null then raise exception 'unknown assessment'; end if;
  if not (public.is_admin() or public.teacher_can_write_structure(p_structure_id)) then
    raise exception 'You are not assigned to enter marks for this assessment.' using errcode = '42501';
  end if;
  if jsonb_typeof(rows_in) <> 'array' then raise exception 'rows must be a list'; end if;
  if jsonb_array_length(rows_in) > 100 then raise exception 'at most 100 students per batch'; end if;

  for elem in select * from jsonb_array_elements(rows_in) loop
    n := n + 1;
    sid := elem->>'student_id';
    vals := coalesce(elem->'values', '{}'::jsonb);
    begin
      if not exists (select 1 from public.enrollments e
                      where e.student_id = sid and e.year_id = st.year_id
                        and e.class_id = st.class_id and e.status = 'active') then
        raise exception 'Student is not enrolled in this grade this year.';
      end if;
      for k in select jsonb_object_keys(vals) loop
        if not exists (select 1 from public.assessment_items where id = k and structure_id = st.id) then
          raise exception 'Unknown assessment item.';
        end if;
      end loop;
      merged := coalesce((select jsonb_object_agg(m.item_id, m.raw_mark)
                            from public.assessment_marks m
                           where m.structure_id = st.id and m.student_id = sid), '{}'::jsonb) || vals;
      perform public.save_student_marks(st.id, sid, merged);
      out := out || jsonb_build_array(jsonb_build_object('row', coalesce((elem->>'row_no')::int, n), 'ok', true));
    exception when others then
      out := out || jsonb_build_array(jsonb_build_object('row', coalesce((elem->>'row_no')::int, n), 'ok', false, 'error', sqlerrm));
    end;
  end loop;
  return out;
end $$;
grant execute on function public.bulk_save_marks(text, jsonb) to authenticated;
