/* 0163 — save_student issues the school numbers for new students.
   The live save_student fell back to reg_no = internal id and never set admission_no,
   so "assigned automatically" (registration wizard) and application approval could not
   produce a student ID. For a NEW student with no reg_no / admission_no supplied it now
   takes the next number from next_student_number() (one counter per school+year) and
   returns it as regNo. Inside the caller's transaction, so a failed save burns no number.
   Editing an existing student with no reg_no supplied keeps the stored one. */
create or replace function public.save_student(p_payload jsonb, p_year_id text default null)
returns jsonb language plpgsql security definer as $$
declare
  sid text := nullif(p_payload->>'id', '');
  yr  text := coalesce(p_year_id, public.current_year_id());
  sch text;
  is_new boolean;
  reg text := nullif(btrim(coalesce(p_payload->>'reg_no', '')), '');
  adm text := nullif(btrim(coalesce(p_payload->>'admission_no', '')), '');
  yl integer;
  n integer;
begin
  if sid is null then
    raise exception 'a student id is required';
  end if;
  is_new := not exists (select 1 from public.students where id = sid);

  if is_new then
    if not public.has_perm('students.create') then
      raise exception 'not permitted' using errcode = '42501';
    end if;
  else
    if not public.has_perm('students.edit') then
      raise exception 'not permitted' using errcode = '42501';
    end if;
  end if;

  select id into sch from public.schools order by id limit 1;

  if is_new and (reg is null or adm is null) then
    yl := extract(year from coalesce(nullif(p_payload->>'admission_date', '')::date, current_date))::integer;
    n := public.next_student_number(sch, yl);
    reg := coalesce(reg, 'ST-' || yl || '-' || lpad(n::text, 4, '0'));
    adm := coalesce(adm, 'ADM-' || yl || '-' || lpad(n::text, 4, '0'));
  end if;

  insert into public.students (
    id, school_id, reg_no, admission_no, first_name, middle_name, last_name,
    gender, dob, phone, email, address, guardian_name, guardian_relation,
    guardian_phone, guardian_address, mother_name, admission_date,
    previous_school, admission_type, photo_path)
  values (
    sid, sch,
    coalesce(reg, sid),
    adm,
    p_payload->>'first_name', p_payload->>'middle_name', p_payload->>'last_name',
    coalesce(p_payload->>'gender', 'Male'),
    (p_payload->>'dob')::date,
    p_payload->>'phone', p_payload->>'email', p_payload->>'address',
    p_payload->>'guardian_name', p_payload->>'guardian_relation',
    p_payload->>'guardian_phone', p_payload->>'guardian_address',
    p_payload->>'mother_name',
    nullif(p_payload->>'admission_date','')::date,
    p_payload->>'previous_school', p_payload->>'admission_type',
    p_payload->>'photo_path')
  on conflict (id) do update set
    reg_no            = case when reg is null then public.students.reg_no else excluded.reg_no end,
    admission_no      = excluded.admission_no,
    first_name        = excluded.first_name,
    middle_name       = excluded.middle_name,
    last_name         = excluded.last_name,
    gender            = excluded.gender,
    dob               = excluded.dob,
    phone             = excluded.phone,
    email             = excluded.email,
    address           = excluded.address,
    guardian_name     = excluded.guardian_name,
    guardian_relation = excluded.guardian_relation,
    guardian_phone    = excluded.guardian_phone,
    guardian_address  = excluded.guardian_address,
    mother_name       = excluded.mother_name,
    admission_date    = excluded.admission_date,
    previous_school   = excluded.previous_school,
    admission_type    = excluded.admission_type,
    photo_path        = coalesce(excluded.photo_path, public.students.photo_path);

  if (p_payload ? 'class_id') and (p_payload ? 'section_id') then
    insert into public.enrollments (id, student_id, year_id, class_id, section_id, roll_number, status, enrolled_on)
    values (yr || '-' || sid, sid, yr,
            p_payload->>'class_id', p_payload->>'section_id',
            nullif(p_payload->>'roll_number','')::integer, 'active', current_date)
    on conflict (student_id, year_id) do update set
      class_id    = excluded.class_id,
      section_id  = excluded.section_id,
      roll_number = excluded.roll_number;
  end if;

  perform public.log_action(
    case when is_new then 'student.create' else 'student.update' end, sid,
    btrim(coalesce(p_payload->>'first_name','') || ' ' || coalesce(p_payload->>'last_name','')));

  return jsonb_build_object('studentId', sid, 'created', is_new,
    'regNo', (select reg_no from public.students where id = sid));
end $$;
