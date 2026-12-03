/* Mark entry — save many students' marks in one call, all or nothing.

   p_payload = {"rows": [{"student_id": "...", "set": {"<item_id>": 12.5, ...}, "clear": ["<item_id>", ...]}, ...]}

   - Each student's existing marks are merged with "set"; items in "clear" are removed.
     Items not mentioned are left as they are, so a partial edit never wipes other marks.
   - Every mark is checked against its item's maximum (0 ≤ mark ≤ max).
   - One transaction: if any row fails, nothing is saved and the error names the student.
   - Permission, lock and enrolment rules are the same as save_student_marks. */

create or replace function public.save_marks_batch(p_structure_id text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  st public.assessment_structures;
  p_rows jsonb := coalesce(p_payload->'rows', '[]'::jsonb);
  elem jsonb; sid text; sets jsonb; clears jsonb; merged jsonb; k text; v numeric; mx numeric;
  who text; n int := 0;
begin
  select * into st from public.assessment_structures where id = p_structure_id;
  if st.id is null then raise exception 'This mark sheet no longer exists.'; end if;
  if not (public.is_admin() or public.teacher_can_write_structure(p_structure_id)) then
    raise exception 'You are not assigned to enter marks for this assessment.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'rows must be a list'; end if;
  if jsonb_array_length(p_rows) > 200 then raise exception 'At most 200 students can be saved at once.'; end if;

  for elem in select * from jsonb_array_elements(p_rows) loop
    sid := elem->>'student_id';
    sets := coalesce(elem->'set', '{}'::jsonb);
    clears := coalesce(elem->'clear', '[]'::jsonb);
    select coalesce(nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), ''), sid) into who from public.students s where s.id = sid;
    who := coalesce(who, sid);

    if not exists (select 1 from public.enrollments e
                    where e.student_id = sid and e.year_id = st.year_id
                      and e.class_id = st.class_id and e.status = 'active') then
      raise exception '% is not enrolled in this grade this year.', who;
    end if;
    if jsonb_typeof(sets) <> 'object' or jsonb_typeof(clears) <> 'array' then raise exception 'Bad data for %.', who; end if;

    for k in select jsonb_object_keys(sets) loop
      select ai.max_mark into mx from public.assessment_items ai where ai.id = k and ai.structure_id = st.id;
      if not found then raise exception 'Unknown assessment item for %.', who; end if;
      begin
        v := (sets->>k)::numeric;
      exception when others then
        raise exception 'A mark for % is not a number.', who;
      end;
      if v is null or v < 0 or v > mx then
        raise exception 'A mark for % is outside 0–%.', who, mx;
      end if;
    end loop;

    merged := coalesce((select jsonb_object_agg(m.item_id, m.raw_mark)
                          from public.assessment_marks m
                         where m.structure_id = st.id and m.student_id = sid), '{}'::jsonb);
    merged := (merged - array(select jsonb_array_elements_text(clears))) || sets;
    perform public.save_student_marks(st.id, sid, merged);   -- access + lock checks live here
    n := n + 1;
  end loop;

  return jsonb_build_object('ok', true, 'saved', n);
end $$;

revoke all on function public.save_marks_batch(text, jsonb) from public, anon;
grant execute on function public.save_marks_batch(text, jsonb) to authenticated;
