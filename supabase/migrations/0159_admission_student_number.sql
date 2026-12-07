/* Approving an application: send the record id save_student() requires, leave reg_no and
   admission_no empty so the database issues the next numbers, and show the issued ID. */

create or replace function public.review_application(p_id text, p_decision text, p_reason text default null,
  p_class_id text default null, p_section_id text default null, p_year_id text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a public.admission_applications; saved jsonb; sid text; regno text;
begin
  if not public.has_perm('admissions.manage') then raise exception 'not permitted' using errcode = '42501'; end if;
  select * into a from public.admission_applications where id = p_id for update;
  if a.id is null then raise exception 'application not found' using errcode = 'P0001'; end if;
  if a.status <> 'pending' then raise exception 'This application has already been reviewed.' using errcode = 'P0001'; end if;

  if p_decision = 'reject' then
    if btrim(coalesce(p_reason,'')) = '' then raise exception 'Please give a reason for rejecting.' using errcode = 'P0001'; end if;
    update public.admission_applications set status = 'rejected', reject_reason = left(btrim(p_reason),300), reviewed_by = auth.uid(), reviewed_at = now() where id = p_id;
    perform public.log_action('admission.reject', p_id, a.ref_no);
    return jsonb_build_object('status', 'rejected');
  elsif p_decision = 'approve' then
    saved := public.save_student(jsonb_strip_nulls(jsonb_build_object(
      'id', gen_random_uuid()::text,
      'first_name', a.first_name, 'middle_name', a.middle_name, 'last_name', a.last_name, 'gender', a.gender, 'dob', a.dob,
      'phone', a.phone, 'email', a.email, 'address', a.address,
      'guardian_name', a.guardian_name, 'guardian_relation', coalesce(a.guardian_relation, 'Father'), 'guardian_phone', a.guardian_phone,
      'guardian_address', coalesce(a.guardian_address, a.address), 'mother_name', a.mother_name, 'previous_school', a.previous_school,
      'admission_date', current_date, 'admission_type', 'New Admission',
      'class_id', coalesce(p_class_id, a.applying_class_id), 'section_id', p_section_id)), p_year_id);
    sid := saved->>'studentId';
    select reg_no into regno from public.students where id = sid;
    -- Never keep a student whose school ID was not issued; the exception undoes the insert.
    if regno is null or regno = sid then
      raise exception 'The student ID could not be generated.' using errcode = 'P0001';
    end if;
    update public.admission_applications set status = 'approved', student_id = sid, reviewed_by = auth.uid(), reviewed_at = now() where id = p_id;
    perform public.log_action('admission.approve', p_id, a.ref_no || ' -> ' || regno);
    return jsonb_build_object('status', 'approved', 'studentId', sid, 'regNo', regno);
  end if;
  raise exception 'unknown decision' using errcode = 'P0001';
end $$;
grant execute on function public.review_application(text,text,text,text,text,text) to authenticated;

create or replace function public.list_applications(p_status text default null, p_search text default null,
  p_limit integer default 50, p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  q text := nullif(btrim(coalesce(p_search,'')), '');
  lim integer := least(greatest(coalesce(p_limit,50),1),200);
  off_ integer := greatest(coalesce(p_offset,0),0);
begin
  if not public.has_perm('admissions.manage') then raise exception 'not permitted' using errcode = '42501'; end if;
  return jsonb_build_object(
    'counts', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from public.admission_applications group by status) c),
    'rows', coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at desc) from (
        select a.*, c.name as class_name, s.reg_no from public.admission_applications a
          left join public.students s on s.id = a.student_id
          left join public.classes c on c.id = a.applying_class_id
         where (p_status is null or a.status = p_status)
           and (q is null or a.ref_no ilike '%'||q||'%' or (a.first_name||' '||a.last_name) ilike '%'||q||'%' or a.guardian_phone ilike '%'||q||'%')
         order by a.created_at desc limit lim offset off_) r), '[]'::jsonb));
end $$;
grant execute on function public.list_applications(text,text,integer,integer) to authenticated;
