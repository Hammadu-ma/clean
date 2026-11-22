/* ---------------------------------------------------------------------
   0083 — bulk student import / export

   bulk_save_students(): creates many students in one call by delegating to
   save_student() for each row (so permission checks, ID/admission numbering,
   enrollment and audit logging stay exactly as in single registration).
   Each row runs in its own sub-transaction: one bad row never blocks the rest
   and the result reports every row's outcome. Always CREATES — any `id` in a
   row is ignored, so an import can never overwrite an existing student.

   export_students(): flat, full-detail student list for a year (guardian,
   admission and placement included) — list_students() omits those columns.

   Safe to re-run.
   --------------------------------------------------------------------- */
create or replace function public.bulk_save_students(p_year_id text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  rows_in jsonb := coalesce(p_payload->'rows', '[]'::jsonb);
  elem jsonb;
  res jsonb;
  out jsonb := '[]'::jsonb;
  n int := 0;
begin
  if not public.has_perm('students.create') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if jsonb_typeof(rows_in) <> 'array' then
    raise exception 'rows must be a list';
  end if;
  if jsonb_array_length(rows_in) > 100 then
    raise exception 'at most 100 students per batch';
  end if;

  for elem in select * from jsonb_array_elements(rows_in) loop
    n := n + 1;
    begin
      res := public.save_student((elem - 'id') - 'row_no', p_year_id);
      out := out || jsonb_build_array(jsonb_build_object(
        'row', coalesce((elem->>'row_no')::int, n), 'ok', true, 'result', res));
    exception when others then
      out := out || jsonb_build_array(jsonb_build_object(
        'row', coalesce((elem->>'row_no')::int, n), 'ok', false, 'error', sqlerrm));
    end;
  end loop;
  return out;
end $$;
grant execute on function public.bulk_save_students(text, jsonb) to authenticated;

create or replace function public.export_students(p_year_id text, p_status text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare yr text := coalesce(p_year_id, public.current_year_id());
begin
  if not public.has_perm('students.view') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(row_to_json(x) order by x.class_level, x.section, x.last_name, x.first_name)
    from (
      select s.reg_no, s.admission_no, s.first_name, s.middle_name, s.last_name,
             s.gender, s.dob, s.status, c.name as class_name, c.level as class_level,
             sec.name as section, e.roll_number, s.phone, s.email, s.address,
             s.guardian_name, s.guardian_relation, s.guardian_phone, s.guardian_address,
             s.mother_name, s.admission_date, s.previous_school, s.admission_type
        from public.students s
        left join public.enrollments e on e.student_id = s.id and e.year_id = yr
        left join public.classes c on c.id = e.class_id
        left join public.sections sec on sec.id = e.section_id
       where (p_status is null or p_status = 'all' or s.status = p_status)
       limit 20000
    ) x), '[]'::jsonb);
end $$;
grant execute on function public.export_students(text, text) to authenticated;
