/* Staff attendance — check-in end time.

   The admin already chooses when each attendance day STARTS (reset_time, 0088). This adds
   when check-in ENDS: a QR scan after that time is refused, so late arrivals are not
   silently counted as present. Admins can still mark anyone manually.

   - checkin_end is optional. Empty = check-in stays open all day (the old behaviour).
   - The window runs from the start time to the end time, possibly across midnight.
   - Start and end cannot be the same time. */

alter table public.staff_attendance_settings add column if not exists checkin_end time;

/* Is check-in open right now? Cyclic: time since the start must be within the window length. */
create or replace function public.staff_attendance_checkin_open()
returns boolean language sql stable security definer set search_path to 'public'
as $$
  select case
    when s.checkin_end is null then true
    else (
      mod(mod(extract(epoch from ((now() at time zone s.timezone)::time - s.reset_time))::numeric, 86400) + 86400, 86400)
      <=
      mod(mod(extract(epoch from (s.checkin_end - s.reset_time))::numeric, 86400) + 86400, 86400)
    )
  end
  from public.staff_attendance_settings s where s.id
$$;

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
  nxt := ((d::timestamp + (s.reset_time - time '00:00'))
          - case when s.reset_time > time '12:00' then interval '1 day' else interval '0' end
          + interval '1 day') at time zone s.timezone;
  return jsonb_build_object(
    'reset_time',    to_char(s.reset_time, 'HH24:MI'),
    'checkin_end',   to_char(s.checkin_end, 'HH24:MI'),
    'checkin_open',  coalesce(public.staff_attendance_checkin_open(), true),
    'timezone',      s.timezone,
    'today',         d,
    'next_reset_at', nxt,
    'now',           now()
  );
end $$;

/* The old one-argument version must go, or calls with one argument become ambiguous. */
drop function if exists public.set_staff_attendance_settings(text);

create or replace function public.set_staff_attendance_settings(p_reset_time text, p_checkin_end text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare t time; e time;
begin
  if not public.has_perm('staff_attendance.manage') then
    raise exception 'You do not have permission to manage staff attendance.' using errcode = '42501';
  end if;
  if p_reset_time is null or p_reset_time !~ '^\s*([01]?[0-9]|2[0-3]):[0-5][0-9]\s*$' then
    raise exception 'Enter the start time as HH:MM, for example 07:00.';
  end if;
  t := btrim(p_reset_time)::time;

  if p_checkin_end is not null and btrim(p_checkin_end) <> '' then
    if p_checkin_end !~ '^\s*([01]?[0-9]|2[0-3]):[0-5][0-9]\s*$' then
      raise exception 'Enter the end time as HH:MM, for example 17:00.';
    end if;
    e := btrim(p_checkin_end)::time;
    if e = t then raise exception 'The end time must be different from the start time.'; end if;
  end if;

  insert into public.staff_attendance_settings (id, reset_time, checkin_end, updated_by, updated_at)
  values (true, t, e, auth.uid(), now())
  on conflict (id) do update
    set reset_time = excluded.reset_time, checkin_end = excluded.checkin_end,
        updated_by = auth.uid(), updated_at = now();

  return public.get_staff_attendance_settings();
end $$;

/* QR check-in: same as 0085, plus the end-time rule. */
create or replace function public.staff_check_in(p_token text)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  d date := public.school_today();
  me uuid := auth.uid();
  good text;
  existing public.staff_attendance%rowtype;
  ts timestamptz := now();
  endt time;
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

  if not coalesce(public.staff_attendance_checkin_open(), true) then
    select checkin_end into endt from public.staff_attendance_settings where id;
    raise exception 'Check-in closed at %. Ask the admin office to mark you.', to_char(endt, 'HH24:MI');
  end if;

  insert into public.staff_attendance (profile_id, day, status, method, checked_in_at, recorded_by)
  values (me, d, 'present', 'qr', ts, me)
  on conflict (profile_id, day) do update
    set status = 'present', method = 'qr', checked_in_at = ts, recorded_by = me, updated_at = now();

  return jsonb_build_object('status', 'present', 'checked_in_at', ts, 'already', false);
end $$;

revoke execute on function public.get_staff_attendance_settings(), public.set_staff_attendance_settings(text, text),
  public.staff_attendance_checkin_open(), public.staff_check_in(text) from public, anon;
grant  execute on function public.get_staff_attendance_settings(), public.set_staff_attendance_settings(text, text),
  public.staff_attendance_checkin_open(), public.staff_check_in(text) to authenticated;
