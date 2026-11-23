/* 0089 — student attendance summaries: add an `excused` count column.

   An excused absence counts as attended in the percentage — the same rule used
   by attendanceStats() in the app and by staff attendance:
       pct = (present + excused + 0.5 * late) / all recorded days
   (0087 added the 'excused' status itself.)  Safe to re-run. */

/* get_student_detail: include an excused count (skipped if already there) */
do $$
declare o oid; d text; needle text := '''late'',    count(*) filter (where status = ''late''),';
begin
  select p.oid into o from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname = 'get_student_detail' limit 1;
  d := pg_get_functiondef(o);
  if d like '%''excused''%' then
    raise notice 'get_student_detail already has excused';
  elsif position(needle in d) > 0 then
    execute replace(d, needle, needle || E'\r\n        ''excused'', count(*) filter (where status = ''excused''),');
  else
    raise notice 'get_student_detail: unexpected shape, left alone';
  end if;
end $$;

/* summaries: new `excused` column (return type changes, so drop + create) */
drop function if exists public.get_attendance_summary(text, text, text, date, date);
create function public.get_attendance_summary(
  p_year_id text, p_class_id text default null, p_section_id text default null,
  p_from date default null, p_to date default null)
returns table(student_id text, full_name text, roll_number integer, present bigint, absent bigint,
              late bigint, excused bigint, total bigint, pct numeric)
language plpgsql stable security definer set search_path to 'public', 'extensions'
as $$
declare me public.profiles;
begin
  select * into me from public.profiles where id = auth.uid() and status = 'active';
  if me.id is null then raise exception 'not authenticated' using errcode = '28000'; end if;

  return query
  select s.id,
         btrim(coalesce(s.first_name,'') || ' ' || coalesce(s.last_name,'')),
         e.roll_number,
         count(*) filter (where ae.status = 'present'),
         count(*) filter (where ae.status = 'absent'),
         count(*) filter (where ae.status = 'late'),
         count(*) filter (where ae.status = 'excused'),
         count(ae.*),
         case when count(ae.*) = 0 then 0
              else round(100.0 * (count(*) filter (where ae.status in ('present','excused'))
                                + 0.5 * count(*) filter (where ae.status = 'late'))
                         / count(ae.*), 1) end
  from public.enrollments e
  join public.students s on s.id = e.student_id
  left join public.attendance_entries ae on ae.student_id = e.student_id and ae.year_id = e.year_id
  left join public.attendance_registers r on r.id = ae.register_id
  where e.year_id = p_year_id
    and (p_class_id   is null or e.class_id   = p_class_id)
    and (p_section_id is null or e.section_id = p_section_id)
    and (p_from is null or r.day >= p_from)
    and (p_to   is null or r.day <= p_to)
    and (
      me.role = 'admin'
      or (me.role = 'student'  and e.student_id = me.student_id)
      or (me.role = 'guardian' and exists (select 1 from public.guardian_students g
            where g.guardian_id = me.id and g.student_id = e.student_id))
      or (me.role = 'teacher'  and exists (select 1 from public.teacher_assignments ta
            where ta.teacher_id = me.teacher_id and ta.year_id = e.year_id
              and ta.class_id = e.class_id and ta.section_id = e.section_id))
    )
  group by s.id, s.first_name, s.last_name, e.roll_number
  order by e.roll_number nulls last;
end $$;

drop function if exists public.get_attendance_summary_page(text, text, text, date, date, text, integer, integer);
create function public.get_attendance_summary_page(
  p_year_id text, p_class_id text default null, p_section_id text default null,
  p_from date default null, p_to date default null, p_search text default null,
  p_limit integer default 50, p_offset integer default 0)
returns table(student_id text, full_name text, roll_number integer, present bigint, absent bigint,
              late bigint, excused bigint, total bigint, pct numeric, total_count bigint)
language plpgsql stable security definer set search_path to 'public'
as $$
declare
  me public.profiles;
  lim integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  off integer := greatest(coalesce(p_offset, 0), 0);
  q text := nullif(btrim(coalesce(p_search, '')), '');
begin
  select p.* into me from public.profiles p where p.id = auth.uid() and p.status = 'active';
  if me.id is null then raise exception 'not authenticated' using errcode = '28000'; end if;

  return query
  with matched as (
    select
      s.id as sid,
      btrim(coalesce(s.first_name,'') || ' ' || coalesce(s.last_name,'')) as fname,
      e.roll_number as roll,
      count(*) filter (where ae.status = 'present') as p,
      count(*) filter (where ae.status = 'absent') as a,
      count(*) filter (where ae.status = 'late') as l,
      count(*) filter (where ae.status = 'excused') as x,
      count(ae.*) as total,
      case when count(ae.*) = 0 then 0
           else round(100.0 * (count(*) filter (where ae.status in ('present','excused'))
                              + 0.5 * count(*) filter (where ae.status = 'late'))
                      / count(ae.*), 1)
      end as pct
    from public.enrollments e
    join public.students s on s.id = e.student_id
    left join public.attendance_entries ae on ae.student_id = e.student_id and ae.year_id = e.year_id
    left join public.attendance_registers r on r.id = ae.register_id
    where e.year_id = p_year_id
      and e.status = 'active'
      and (p_class_id is null or e.class_id = p_class_id)
      and (p_section_id is null or e.section_id = p_section_id)
      and (p_from is null or r.day >= p_from)
      and (p_to is null or r.day <= p_to)
      and (
        me.role = 'admin'
        or (me.role = 'student' and e.student_id = me.student_id)
        or (me.role = 'guardian' and exists (
          select 1 from public.guardian_students g where g.guardian_id = me.id and g.student_id = e.student_id))
        or (me.role = 'teacher' and exists (
          select 1 from public.teacher_assignments ta
          where ta.teacher_id = me.teacher_id and ta.year_id = e.year_id
            and ta.class_id = e.class_id and ta.section_id = e.section_id))
      )
      and (
        q is null
        or s.reg_no ilike '%' || q || '%'
        or (coalesce(s.first_name,'') || ' ' || coalesce(s.middle_name,'') || ' ' || coalesce(s.last_name,''))
           ilike '%' || q || '%'
      )
    group by s.id, s.first_name, s.last_name, e.roll_number
  ),
  counted as (select count(*) as n from matched)
  select m.sid, m.fname, m.roll, m.p, m.a, m.l, m.x, m.total, m.pct, c.n
  from matched m cross join counted c
  order by m.roll nulls last, m.fname, m.sid
  limit lim offset off;
end;
$$;

grant execute on function public.get_attendance_summary(text, text, text, date, date) to authenticated, service_role;
grant execute on function public.get_attendance_summary_page(text, text, text, date, date, text, integer, integer) to authenticated, service_role;
