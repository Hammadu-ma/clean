/* Students — "dropped" status.

   A dropped student takes part in nothing: their ENROLLMENT is switched to 'dropped', and every
   register, marksheet, fee run, promotion, homework and messaging query already only looks at
   enrollments with status = 'active', so they disappear from all of them at once. Their records
   (past attendance, marks, fees) are kept. They are listed on the Dropped students page until an
   admin reactivates them. Dropped students stay dropped across academic years (promotion skips
   them). */

do $$
declare c record;
begin
  for c in select conrelid::regclass::text as t, conname from pg_constraint
           where contype = 'c' and conrelid in ('public.students'::regclass, 'public.enrollments'::regclass)
             and pg_get_constraintdef(oid) like '%status%'
  loop
    execute format('alter table %s drop constraint %I', c.t, c.conname);
  end loop;
end $$;

alter table public.students
  add constraint students_status_check check (status in ('active','transferred','withdrawn','graduated','dropped'));
alter table public.enrollments
  add constraint enrollments_status_check check (status in ('active','transferred','withdrawn','dropped'));

alter table public.students
  add column if not exists dropped_at timestamptz,
  add column if not exists dropped_reason text;

create or replace function public.drop_student(p_student_id text, p_reason text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare st text;
begin
  if not public.has_perm('students.edit') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select status into st from public.students where id = p_student_id;
  if st is null then raise exception 'Student not found.'; end if;
  if st = 'dropped' then raise exception 'This student is already dropped.'; end if;
  if st <> 'active' then raise exception 'Only active students can be dropped (this student is %).', st; end if;

  update public.enrollments set status = 'dropped' where student_id = p_student_id and status = 'active';
  update public.students
     set status = 'dropped', dropped_at = now(), dropped_reason = nullif(btrim(coalesce(p_reason, '')), '')
   where id = p_student_id;
  perform public.log_action('student.dropped', p_student_id, coalesce(nullif(btrim(p_reason), ''), 'dropped'));
  return jsonb_build_object('studentId', p_student_id, 'status', 'dropped');
end $$;

/* Brings a dropped student back into the CURRENT academic year. With no class/section given it
   uses the one they were in when dropped. */
create or replace function public.reactivate_student(p_student_id text, p_class_id text default null, p_section_id text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  st text;
  yr text := public.current_year_id();
  cls text := nullif(p_class_id, '');
  sec text := nullif(p_section_id, '');
  last_cls text; last_sec text;
begin
  if not public.has_perm('students.edit') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select status into st from public.students where id = p_student_id;
  if st is null then raise exception 'Student not found.'; end if;
  if st <> 'dropped' then raise exception 'Only dropped students can be reactivated.'; end if;
  if (cls is null) <> (sec is null) then raise exception 'Choose both a class and a section.'; end if;

  select e.class_id, e.section_id into last_cls, last_sec
    from public.enrollments e where e.student_id = p_student_id order by e.enrolled_on desc nulls last limit 1;

  -- every enrollment that the drop switched off comes back (keeps past-year history visible)
  update public.enrollments set status = 'active' where student_id = p_student_id and status = 'dropped';

  if exists (select 1 from public.enrollments where student_id = p_student_id and year_id = yr) then
    if cls is not null then
      update public.enrollments set class_id = cls, section_id = sec
       where student_id = p_student_id and year_id = yr;
    end if;
  else
    cls := coalesce(cls, last_cls); sec := coalesce(sec, last_sec);
    if cls is null or sec is null then raise exception 'Choose a class and section for this student.'; end if;
    insert into public.enrollments (id, student_id, year_id, class_id, section_id, roll_number, status, enrolled_on)
    values (yr || '-' || p_student_id, p_student_id, yr, cls, sec, null, 'active', current_date);
  end if;

  update public.students set status = 'active', dropped_at = null, dropped_reason = null where id = p_student_id;
  perform public.log_action('student.reactivated', p_student_id, 'reactivated');
  return jsonb_build_object('studentId', p_student_id, 'status', 'active');
end $$;

create or replace function public.list_dropped_students(p_search text default null, p_limit integer default 50, p_offset integer default 0)
returns table (student_id text, reg_no text, full_name text, gender text, photo_path text, guardian_phone text,
               class_id text, section_id text, dropped_at timestamptz, dropped_reason text, total_count bigint)
language plpgsql stable security definer set search_path to 'public'
as $$
declare
  q text := nullif(btrim(coalesce(p_search, '')), '');
  lim integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  off integer := greatest(coalesce(p_offset, 0), 0);
begin
  if not (public.is_admin() and public.has_perm('students.view')) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return query
  with m as (
    select s.id, s.reg_no, btrim(regexp_replace(coalesce(s.first_name,'')||' '||coalesce(s.middle_name,'')||' '||coalesce(s.last_name,''), '\s+', ' ', 'g')) as fname,
           s.gender, s.photo_path, s.guardian_phone, s.dropped_at, s.dropped_reason,
           le.class_id, le.section_id
    from public.students s
    left join lateral (select e.class_id, e.section_id from public.enrollments e
                        where e.student_id = s.id order by e.enrolled_on desc nulls last limit 1) le on true
    where s.status = 'dropped'
      and (q is null or s.reg_no ilike '%'||q||'%'
           or (coalesce(s.first_name,'')||' '||coalesce(s.middle_name,'')||' '||coalesce(s.last_name,'')) ilike '%'||q||'%')
  ), c as (select count(*) n from m)
  select m.id, m.reg_no, m.fname, m.gender, m.photo_path, m.guardian_phone, m.class_id, m.section_id,
         m.dropped_at, m.dropped_reason, c.n
  from m cross join c
  order by m.dropped_at desc nulls last, m.fname
  limit lim offset off;
end $$;

/* set_student_status keeps working for the other statuses and now routes dropped <-> active. */
create or replace function public.set_student_status(p_student_id text, p_status text)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions'
as $$
declare cur text;
begin
  if not public.has_perm('students.edit') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_status not in ('active','transferred','withdrawn','graduated','dropped') then
    raise exception 'unknown status %', p_status;
  end if;
  select status into cur from public.students where id = p_student_id;
  if p_status = 'dropped' then return public.drop_student(p_student_id, null); end if;
  if cur = 'dropped' then
    if p_status = 'active' then return public.reactivate_student(p_student_id, null, null); end if;
    raise exception 'Reactivate this dropped student first.';
  end if;
  update public.students set status = p_status where id = p_student_id;
  perform public.log_action('student.status', p_student_id, p_status);
  return jsonb_build_object('studentId', p_student_id, 'status', p_status);
end $$;

revoke execute on function public.drop_student(text,text), public.reactivate_student(text,text,text),
  public.list_dropped_students(text,integer,integer) from public, anon;
grant execute on function public.drop_student(text,text), public.reactivate_student(text,text,text),
  public.list_dropped_students(text,integer,integer) to authenticated;
