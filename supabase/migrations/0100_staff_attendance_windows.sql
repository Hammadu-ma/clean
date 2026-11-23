/* Staff attendance — check-in time windows.

   On top of the daily reset time (0088) the admin can now set:
     scan_start  when check-in OPENS            (before it: scan rejected)
     scan_end    end of the ON-TIME range       (scan between start and end = present)
     late_end    end of the LATE range          (scan after scan_end up to late_end = late)
   After late_end (or after scan_end when no late range is set) check-in is closed.
   Any of the three can be empty = that limit is not enforced (old behaviour when all empty).
   Times are wall-clock in the settings timezone, placed inside the school day that starts at
   reset_time. */

alter table public.staff_attendance_settings
  add column if not exists scan_start time,
  add column if not exists scan_end   time,
  add column if not exists late_end   time;

/* Distance of a wall-clock time from the start of the school day (0..24h). */
create or replace function public.staff_attendance_offset(p_t time, p_reset time)
returns interval language sql immutable
as $$ select case when p_t >= p_reset then p_t - p_reset else (p_t - p_reset) + interval '24 hours' end $$;

/* Local timestamp at which school day d starts. */
create or replace function public.staff_attendance_day_start(p_day date, p_reset time)
returns timestamp language sql immutable
as $$ select p_day::timestamp + (p_reset - time '00:00')
          - case when p_reset > time '12:00' then interval '1 day' else interval '0' end $$;

create or replace function public.get_staff_attendance_settings()
returns jsonb language plpgsql stable security definer set search_path to 'public'
as $$
declare
  s public.staff_attendance_settings%rowtype;
  d date := public.school_today();
  nxt timestamptz;
begin
  if not (public.has_perm('staff_attendance.manage') or public.has_perm('staff_attendance.checkin')) then
    raise exception 'You do not have permission to view staff attendance settings.' using errcode = '42501';
  end if;
  select * into s from public.staff_attendance_settings where id;
  if not found then s.reset_time := time '00:00'; s.timezone := 'Africa/Addis_Ababa'; end if;
  nxt := (public.staff_attendance_day_start(d, s.reset_time) + interval '1 day') at time zone s.timezone;
  return jsonb_build_object(
    'reset_time',    to_char(s.reset_time, 'HH24:MI'),
    'scan_start',    to_char(s.scan_start, 'HH24:MI'),
    'scan_end',      to_char(s.scan_end,   'HH24:MI'),
    'late_end',      to_char(s.late_end,   'HH24:MI'),
    'timezone',      s.timezone,
    'today',         d,
    'next_reset_at', nxt,
    'now',           now()
  );
end $$;

/* Replaces set_staff_attendance_settings(text). Empty/NULL window values clear that limit. */
drop function if exists public.set_staff_attendance_settings(text);
create or replace function public.set_staff_attendance_settings(
  p_reset_time text, p_scan_start text default null, p_scan_end text default null, p_late_end text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  rt time; ts time; te time; tl time;
  re text := '^\s*([01]?[0-9]|2[0-3]):[0-5][0-9]\s*$';
  o_s interval; o_e interval; o_l interval;
begin
  if not public.has_perm('staff_attendance.manage') then
    raise exception 'You do not have permission to manage staff attendance.' using errcode = '42501';
  end if;
  if p_reset_time is null or p_reset_time !~ re then
    raise exception 'Enter the reset time as HH:MM, for example 04:00.';
  end if;
  rt := btrim(p_reset_time)::time;
  if nullif(btrim(p_scan_start), '') is not null then
    if p_scan_start !~ re then raise exception 'Enter the check-in start time as HH:MM.'; end if;
    ts := btrim(p_scan_start)::time;
  end if;
  if nullif(btrim(p_scan_end), '') is not null then
    if p_scan_end !~ re then raise exception 'Enter the on-time end as HH:MM.'; end if;
    te := btrim(p_scan_end)::time;
  end if;
  if nullif(btrim(p_late_end), '') is not null then
    if p_late_end !~ re then raise exception 'Enter the late end time as HH:MM.'; end if;
    tl := btrim(p_late_end)::time;
  end if;

  if tl is not null and te is null then
    raise exception 'Set the on-time end before setting a late range.';
  end if;
  if ts is not null then o_s := public.staff_attendance_offset(ts, rt); end if;
  if te is not null then o_e := public.staff_attendance_offset(te, rt); end if;
  if tl is not null then o_l := public.staff_attendance_offset(tl, rt); end if;
  if o_s is not null and o_e is not null and o_s >= o_e then
    raise exception 'The on-time end must be after the check-in start.';
  end if;
  if o_e is not null and o_l is not null and o_l <= o_e then
    raise exception 'The late range must end after the on-time end.';
  end if;

  insert into public.staff_attendance_settings (id, reset_time, scan_start, scan_end, late_end, updated_by, updated_at)
  values (true, rt, ts, te, tl, auth.uid(), now())
  on conflict (id) do update
    set reset_time = excluded.reset_time, scan_start = excluded.scan_start, scan_end = excluded.scan_end,
        late_end = excluded.late_end, updated_by = auth.uid(), updated_at = now();

  return public.get_staff_attendance_settings();
end $$;

create or replace function public.staff_check_in(p_token text)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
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

  select token into good from public.staff_attendance_tokens where day = d;
  if good is null or p_token is null or p_token <> good then
    raise exception 'This QR code is invalid or has expired. Scan today''s code.';
  end if;

  select * into existing from public.staff_attendance where profile_id = me and day = d;
  if found and existing.status <> 'absent' then
    return jsonb_build_object('status', existing.status, 'checked_in_at', existing.checked_in_at, 'already', true);
  end if;

  /* check-in windows */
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

revoke execute on function public.set_staff_attendance_settings(text,text,text,text),
  public.staff_attendance_offset(time,time), public.staff_attendance_day_start(date,time) from public, anon;
grant execute on function public.set_staff_attendance_settings(text,text,text,text),
  public.staff_attendance_offset(time,time), public.staff_attendance_day_start(date,time) to authenticated;
