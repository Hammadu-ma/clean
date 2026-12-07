/* 0157 — Public admission applications
   Anonymous visitors never touch students/profiles. They submit an application
   through /api/public-apply (service role -> public_submit_application). Admins
   with admissions.manage review it; approving registers the student through the
   existing save_student (so reg/admission numbering and audit stay in one place). */

create table if not exists public.admission_applications (
  id text primary key default ('ap-' || replace(gen_random_uuid()::text, '-', '')),
  ref_no text not null unique,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  first_name text not null, middle_name text, last_name text not null,
  gender text not null check (gender in ('Male','Female')),
  dob date not null,
  phone text, email text, address text,
  guardian_name text not null, guardian_relation text, guardian_phone text not null, guardian_address text,
  mother_name text, previous_school text,
  applying_class_id text references public.classes(id) on delete set null,
  note text,
  submitted_ip text,
  reviewed_by uuid, reviewed_at timestamptz, reject_reason text,
  student_id text,
  created_at timestamptz not null default now()
);
create index if not exists admission_applications_status_idx on public.admission_applications (status, created_at desc);

alter table public.admission_applications enable row level security;
revoke all on public.admission_applications from anon, authenticated;

alter table public.schools add column if not exists site_content jsonb not null default '{}'::jsonb;

insert into public.permissions (id, name, description, category) values
 ('admissions.manage','Manage admissions','Review public applications and register approved applicants.','Students')
on conflict (id) do nothing;
insert into public.role_permissions (role_def_id, permission_id) values ('admin','admissions.manage')
on conflict do nothing;

/* ---- public side: service_role only (called by /api/public-apply) ---- */
create or replace function public.public_submit_application(p_payload jsonb, p_ip text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  fn text := btrim(coalesce(p_payload->>'first_name',''));
  ln text := btrim(coalesce(p_payload->>'last_name',''));
  gn text := btrim(coalesce(p_payload->>'guardian_name',''));
  gp text := btrim(coalesce(p_payload->>'guardian_phone',''));
  gd text := p_payload->>'gender';
  bd date;
  cls text := nullif(p_payload->>'applying_class_id','');
  ref text; dup text; tries int := 0;
begin
  if fn = '' or ln = '' or gn = '' or gp = '' then raise exception 'Please fill in all required fields.' using errcode = 'P0001'; end if;
  if gd not in ('Male','Female') then raise exception 'Please choose a gender.' using errcode = 'P0001'; end if;
  begin bd := (p_payload->>'dob')::date; exception when others then bd := null; end;
  if bd is null or bd > current_date or bd < date '1990-01-01' then raise exception 'Please enter a valid date of birth.' using errcode = 'P0001'; end if;
  if gp !~ '^[0-9+() -]{7,20}$' then raise exception 'Please enter a valid guardian phone number.' using errcode = 'P0001'; end if;
  if cls is not null and not exists (select 1 from public.classes where id = cls) then cls := null; end if;
  if (select count(*) from public.admission_applications where status = 'pending' and created_at > now() - interval '1 hour') > 300 then
    raise exception 'We are receiving too many applications right now. Please try again later.' using errcode = 'P0001';
  end if;

  select ref_no into dup from public.admission_applications
   where status = 'pending' and lower(first_name) = lower(fn) and lower(last_name) = lower(ln)
     and dob = bd and guardian_phone = gp limit 1;
  if dup is not null then return jsonb_build_object('refNo', dup, 'duplicate', true); end if;

  loop
    ref := 'APP-' || to_char(now(), 'YY') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
    begin
      insert into public.admission_applications (ref_no, first_name, middle_name, last_name, gender, dob, phone, email, address,
        guardian_name, guardian_relation, guardian_phone, guardian_address, mother_name, previous_school, applying_class_id, note, submitted_ip)
      values (ref, left(fn,60), left(nullif(btrim(p_payload->>'middle_name'),''),60), left(ln,60), gd, bd,
        left(nullif(btrim(p_payload->>'phone'),''),30), left(nullif(btrim(p_payload->>'email'),''),120), left(nullif(btrim(p_payload->>'address'),''),200),
        left(gn,100), left(nullif(btrim(p_payload->>'guardian_relation'),''),30), left(gp,20), left(nullif(btrim(p_payload->>'guardian_address'),''),200),
        left(nullif(btrim(p_payload->>'mother_name'),''),100), left(nullif(btrim(p_payload->>'previous_school'),''),150), cls,
        left(nullif(btrim(p_payload->>'note'),''),500), left(p_ip,64));
      exit;
    exception when unique_violation then
      tries := tries + 1; if tries > 5 then raise; end if;
    end;
  end loop;
  return jsonb_build_object('refNo', ref, 'duplicate', false);
end $$;
revoke all on function public.public_submit_application(jsonb, text) from public, anon, authenticated;
grant execute on function public.public_submit_application(jsonb, text) to service_role;

create or replace function public.public_application_status(p_ref text, p_phone text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare a public.admission_applications;
begin
  select * into a from public.admission_applications
   where ref_no = upper(btrim(p_ref))
     and regexp_replace(guardian_phone, '\D', '', 'g') = regexp_replace(coalesce(p_phone,''), '\D', '', 'g')
     and length(regexp_replace(coalesce(p_phone,''), '\D', '', 'g')) >= 7;
  if a.id is null then return null; end if;
  return jsonb_build_object('refNo', a.ref_no, 'status', a.status, 'applicant', a.first_name || ' ' || a.last_name,
    'submittedAt', a.created_at, 'reason', case when a.status = 'rejected' then a.reject_reason end);
end $$;
revoke all on function public.public_application_status(text, text) from public, anon, authenticated;
grant execute on function public.public_application_status(text, text) to service_role;

create or replace function public.public_site_meta()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'school', (select jsonb_build_object('name', name, 'motto', motto, 'siteContent', site_content) from public.schools order by id limit 1),
    'classes', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by level) from public.classes), '[]'::jsonb));
$$;
revoke all on function public.public_site_meta() from public, anon, authenticated;
grant execute on function public.public_site_meta() to service_role;

/* ---- admin side ---- */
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
        select a.*, c.name as class_name from public.admission_applications a
          left join public.classes c on c.id = a.applying_class_id
         where (p_status is null or a.status = p_status)
           and (q is null or a.ref_no ilike '%'||q||'%' or (a.first_name||' '||a.last_name) ilike '%'||q||'%' or a.guardian_phone ilike '%'||q||'%')
         order by a.created_at desc limit lim offset off_) r), '[]'::jsonb));
end $$;
grant execute on function public.list_applications(text,text,integer,integer) to authenticated;

create or replace function public.review_application(p_id text, p_decision text, p_reason text default null,
  p_class_id text default null, p_section_id text default null, p_year_id text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a public.admission_applications; saved jsonb; sid text;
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
      'first_name', a.first_name, 'middle_name', a.middle_name, 'last_name', a.last_name, 'gender', a.gender, 'dob', a.dob,
      'phone', a.phone, 'email', a.email, 'address', a.address,
      'guardian_name', a.guardian_name, 'guardian_relation', coalesce(a.guardian_relation, 'Father'), 'guardian_phone', a.guardian_phone,
      'guardian_address', coalesce(a.guardian_address, a.address), 'mother_name', a.mother_name, 'previous_school', a.previous_school,
      'admission_date', current_date, 'admission_type', 'New Admission',
      'class_id', coalesce(p_class_id, a.applying_class_id), 'section_id', p_section_id)), p_year_id);
    sid := saved->>'studentId';
    update public.admission_applications set status = 'approved', student_id = sid, reviewed_by = auth.uid(), reviewed_at = now() where id = p_id;
    perform public.log_action('admission.approve', p_id, a.ref_no || ' -> ' || sid);
    return jsonb_build_object('status', 'approved', 'studentId', sid);
  end if;
  raise exception 'unknown decision' using errcode = 'P0001';
end $$;
grant execute on function public.review_application(text,text,text,text,text,text) to authenticated;
