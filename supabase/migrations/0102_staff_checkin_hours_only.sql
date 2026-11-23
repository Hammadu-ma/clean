/* Staff attendance — remove the configurable reset time; the day always rolls over at midnight
   (settings timezone). The three check-in times (start / on-time end / late end) are all the
   admin sets. Outside the check-in range the daily QR code is not handed out at all. */

update public.staff_attendance_settings set reset_time = time '00:00';

/* 'before' = check-in not open yet, 'closed' = check-in over for today, 'open' = scanning allowed.
   With no times set it is always 'open' (old behaviour). */
create or replace function public.staff_checkin_state()
returns text language plpgsql stable security definer set search_path to 'public'
as $$
declare
  s public.staff_attendance_settings%rowtype;
  rt time; ds timestamp; ln timestamp;
begin
  select * into s from public.staff_attendance_settings where id;
  rt := coalesce(s.reset_time, time '00:00');
  ds := public.staff_attendance_day_start(public.school_today(), rt);
  ln := now() at time zone coalesce(s.timezone, 'Africa/Addis_Ababa');
  if s.scan_start is not null and ln < ds + public.staff_attendance_offset(s.scan_start, rt) then return 'before'; end if;
  if s.scan_end is not null and ln > ds + public.staff_attendance_offset(coalesce(s.late_end, s.scan_end), rt) then return 'closed'; end if;
  return 'open';
end $$;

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
    'checkin_state', public.staff_checkin_state(),
    'opens_at',      to_char(s.scan_start, 'HH24:MI'),
    'closes_at',     to_char(coalesce(s.late_end, s.scan_end), 'HH24:MI'),
    'timezone',      s.timezone,
    'today',         d,
    'next_reset_at', nxt,
    'now',           now()
  );
end $$;

/* p_reset_time is kept only so older callers do not break; it is ignored (day = midnight). */
create or replace function public.set_staff_attendance_settings(
  p_reset_time text default null, p_scan_start text default null, p_scan_end text default null, p_late_end text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  ts time; te time; tl time;
  re text := '^\s*([01]?[0-9]|2[0-3]):[0-5][0-9]\s*$';
begin
  if not public.has_perm('staff_attendance.manage') then
    raise exception 'You do not have permission to manage staff attendance.' using errcode = '42501';
  end if;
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
  if tl is not null and te is null then raise exception 'Set the on-time end before setting a late range.'; end if;
  if ts is not null and te is not null and ts >= te then raise exception 'The on-time end must be after the check-in start.'; end if;
  if te is not null and tl is not null and tl <= te then raise exception 'The late range must end after the on-time end.'; end if;

  insert into public.staff_attendance_settings (id, reset_time, scan_start, scan_end, late_end, updated_by, updated_at)
  values (true, time '00:00', ts, te, tl, auth.uid(), now())
  on conflict (id) do update
    set reset_time = time '00:00', scan_start = excluded.scan_start, scan_end = excluded.scan_end,
        late_end = excluded.late_end, updated_by = auth.uid(), updated_at = now();

  return public.get_staff_attendance_settings();
end $$;

/* The QR token is only handed out while check-in is open. */
create or replace function public.get_staff_checkin_token()
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  d date := public.school_today(); tok text; st text;
  s public.staff_attendance_settings%rowtype;
begin
  if not public.has_perm('staff_attendance.manage') then
    raise exception 'You do not have permission to manage staff attendance.' using errcode = '42501';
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

create or replace function public.regenerate_staff_checkin_token()
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare d date := public.school_today(); tok text;
begin
  if not public.has_perm('staff_attendance.manage') then
    raise exception 'You do not have permission to manage staff attendance.' using errcode = '42501';
  end if;
  if public.staff_checkin_state() <> 'open' then
    raise exception 'Check-in is not open right now, so there is no QR code to renew.';
  end if;
  tok := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.staff_attendance_tokens (day, token) values (d, tok)
  on conflict (day) do update set token = excluded.token, created_at = now();
  return jsonb_build_object('day', d, 'token', tok, 'state', 'open');
end $$;

revoke execute on function public.staff_checkin_state() from public, anon;
grant execute on function public.staff_checkin_state() to authenticated;
