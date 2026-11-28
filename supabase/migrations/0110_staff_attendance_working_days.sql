/* ===========================================================================
   0110 — staff attendance follows the school's configured working days
   ---------------------------------------------------------------------------
   Staff attendance used to count a "school day" as any day the QR was opened
   or a record existed — so opening the QR page on a Saturday made Saturday a
   school day and every staff member was counted absent. Settings → Working
   days (schools.working_days, Monday-first 0=Mon..6=Sun) is now honoured:

     • is_working_day(date)        helper (default Mon–Fri when unset)
     • get_staff_checkin_token     no QR on a non-working day (state 'off')
     • staff_check_in              scans rejected on a non-working day
     • set_staff_attendance        manual marks rejected on a non-working day
     • get_staff_attendance_summary only working days count as school days
   Safe to re-run (create or replace). Existing weekend rows are kept but no
   longer counted.
   =========================================================================== */

create or replace function public.is_working_day(p_day date)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select s.working_days from public.schools s order by s.id limit 1), '[0,1,2,3,4]'::jsonb)
         @> to_jsonb(extract(isodow from p_day)::int - 1)
$$;
revoke execute on function public.is_working_day(date) from public, anon;
grant execute on function public.is_working_day(date) to authenticated;

create or replace function public.get_staff_checkin_token()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  d date := public.school_today(); tok text; st text;
  s public.staff_attendance_settings%rowtype;
begin
  if not public.has_perm('staff_attendance.manage') then
    raise exception 'You do not have permission to manage staff attendance.' using errcode = '42501';
  end if;
  if not public.is_working_day(d) then
    return jsonb_build_object('day', d, 'token', null, 'state', 'off');
  end if;
  st := public.staff_checkin_state();
  if st <> 'open' then
    select * into s from public.staff_attendance_settings where id;
    return jsonb_build_object('day', d, 'token', null, 'state', st,
      'opens_at', to_char(s.scan_start, 'HH24:MI'), 'closes_at', to_char(coalesce(s.late_end, s.scan_end), 'HH24:MI'));
  end if;
  select token into tok from public.staff_attendance_tokens where day = d;
  if tok is null then
    insert into public.staff_attendance_tokens (day, token)
    values (d, replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
    on conflict (day) do nothing;
    select token into tok from public.staff_attendance_tokens where day = d;
  end if;
  return jsonb_build_object('day', d, 'token', tok, 'state', 'open');
end $$;

create or replace function public.staff_check_in(p_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  d date := public.school_today();
  me uuid := auth.uid();
  good text;
  existing public.staff_attendance%rowtype;
  ts timestamptz := now();
  s public.staff_attendance_settings%rowtype;
  rt time; ds timestamp; ln timestamp; st text := 'present';
begin
  if me is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  if not public.has_perm('staff_attendance.checkin') then
    raise exception 'Your account is not allowed to check in.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles p where p.id = me and p.status = 'active' and p.role in ('admin','teacher')) then
    raise exception 'Only active staff can check in.' using errcode = '42501';
  end if;
  if not public.is_working_day(d) then
    raise exception 'Today is not a working day, so staff check-in is closed.';
  end if;

  select token into good from public.staff_attendance_tokens where day = d;
  if good is null or p_token is null or p_token <> good then
    raise exception 'This QR code is invalid or has expired. Scan today''s code.';
  end if;

  select * into existing from public.staff_attendance where profile_id = me and day = d;
  if found and existing.status <> 'absent' then
    return jsonb_build_object('status', existing.status, 'checked_in_at', existing.checked_in_at, 'already', true);
  end if;

  select * into s from public.staff_attendance_settings where id;
  rt := coalesce(s.reset_time, time '00:00');
  ds := public.staff_attendance_day_start(d, rt);
  ln := ts at time zone coalesce(s.timezone, 'Africa/Addis_Ababa');
  if s.scan_start is not null and ln < ds + public.staff_attendance_offset(s.scan_start, rt) then
    raise exception 'Check-in has not opened yet. It opens at %.', to_char(s.scan_start, 'HH24:MI');
  end if;
  if s.scan_end is not null then
    if ln <= ds + public.staff_attendance_offset(s.scan_end, rt) then
      st := 'present';
    elsif s.late_end is not null and ln <= ds + public.staff_attendance_offset(s.late_end, rt) then
      st := 'late';
    else
      raise exception 'Check-in is closed. It closed at %.', to_char(coalesce(s.late_end, s.scan_end), 'HH24:MI');
    end if;
  end if;

  insert into public.staff_attendance (profile_id, day, status, method, checked_in_at, recorded_by)
  values (me, d, st, 'qr', ts, me)
  on conflict (profile_id, day) do update
    set status = st, method = 'qr', checked_in_at = ts, recorded_by = me, updated_at = now();

  return jsonb_build_object('status', st, 'checked_in_at', ts, 'already', false);
end $$;

create or replace function public.set_staff_attendance(p_profile_id uuid, p_day date, p_status text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.has_perm('staff_attendance.manage') then
    raise exception 'You do not have permission to manage staff attendance.' using errcode = '42501';
  end if;
  if p_status not in ('present','late','excused','absent') then raise exception 'Invalid status.'; end if;
  if p_day is null or p_day > public.school_today() then raise exception 'You cannot mark a future day.'; end if;
  if not public.is_working_day(p_day) then
    raise exception 'That day is not a working day. Add it under Settings → Working days if school was in session.';
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_profile_id and p.role in ('admin','teacher')) then
    raise exception 'That person is not a staff member.';
  end if;

  insert into public.staff_attendance (profile_id, day, status, method, checked_in_at, recorded_by, note)
  values (p_profile_id, p_day, p_status, 'manual',
          case when p_status in ('present','late') then now() end, auth.uid(), nullif(btrim(p_note), ''))
  on conflict (profile_id, day) do update
    set status = excluded.status, method = 'manual', recorded_by = auth.uid(),
        note = coalesce(excluded.note, public.staff_attendance.note),
        checked_in_at = case when excluded.status in ('present','late')
                             then coalesce(public.staff_attendance.checked_in_at, excluded.checked_in_at) end,
        updated_at = now();

  insert into public.staff_attendance_tokens (day, token)
  values (p_day, replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
  on conflict (day) do nothing;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.get_staff_attendance_summary(p_from date, p_to date)
returns table (profile_id uuid, full_name text, role text, present int, late int, excused int, absent int, total_days int, pct numeric)
language plpgsql stable security definer set search_path = public as $$
declare lo date := least(p_from, p_to); hi date := least(greatest(p_from, p_to), public.school_today());
begin
  if not public.has_perm('staff_attendance.manage') then
    raise exception 'You do not have permission to manage staff attendance.' using errcode = '42501';
  end if;
  return query
    with days as (
      select x.day from (
        select t.day from public.staff_attendance_tokens t where t.day between lo and hi
        union
        select a.day from public.staff_attendance a where a.day between lo and hi
      ) x where public.is_working_day(x.day)
    ), staff as (
      select p.id, coalesce(nullif(p.full_name,''), p.username) nm, p.role r
      from public.profiles p where p.status = 'active' and p.role in ('admin','teacher')
    )
    select s.id, s.nm, s.r,
      count(*) filter (where a.status = 'present')::int,
      count(*) filter (where a.status = 'late')::int,
      count(*) filter (where a.status = 'excused')::int,
      count(*) filter (where a.id is null or a.status = 'absent')::int,
      (select count(*) from days)::int,
      case when (select count(*) from days) = 0 then 0
           else round(100.0 * count(*) filter (where a.status in ('present','late','excused')) / (select count(*) from days), 1) end
    from staff s
    cross join days d
    left join public.staff_attendance a on a.profile_id = s.id and a.day = d.day
    group by s.id, s.nm, s.r
    order by s.r, s.nm;
end $$;
