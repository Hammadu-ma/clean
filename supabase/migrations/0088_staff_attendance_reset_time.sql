/* Staff attendance — admin-set daily reset time.

   Until now the "school day" rolled over at midnight (Africa/Addis_Ababa), hard-coded in
   school_today(). The admin can now choose WHEN each attendance day starts, e.g. 04:00.

   Nothing needs a scheduler: every attendance row, QR token and register is keyed by the
   school day, so when the day rolls over:
     - a new QR code is issued (yesterday's stops working),
     - every staff member is back to the initial "not scanned" state,
     - yesterday's records stay intact in the history.
   Only school_today() changes — all the existing functions already use it.

   A school day is the 24 hours that START at the reset time. It is labelled with the calendar
   date it mostly covers: a 04:00 reset makes "23 Nov" run 23 Nov 04:00 -> 24 Nov 04:00, and a
   18:00 reset makes "24 Nov" run 23 Nov 18:00 -> 24 Nov 18:00 (so a 07:00 scan on the 24th is
   recorded on the 24th, not the 23rd).

   Changing the time takes effect immediately. Moving it can pull the current school day to a
   neighbouring date (its records and QR code are kept). */

create table if not exists public.staff_attendance_settings (
  id          boolean primary key default true check (id),        -- exactly one row
  reset_time  time    not null default '00:00',
  timezone    text    not null default 'Africa/Addis_Ababa',
  updated_by  uuid references public.profiles(id) on delete set null,
  updated_at  timestamptz not null default now()
);
insert into public.staff_attendance_settings (id) values (true) on conflict (id) do nothing;
alter table public.staff_attendance_settings enable row level security;
-- No policies on purpose: only the SECURITY DEFINER functions below read or write it.

/* How far to shift "now" before taking its date, so the label is the calendar date the
   24h window mostly covers: back by the reset time up to 12:00, forward past it. */
create or replace function public.staff_attendance_day_shift(p_reset time)
returns interval language sql immutable
as $$
  select case when p_reset <= time '12:00' then -(p_reset - time '00:00')
              else interval '24 hours' - (p_reset - time '00:00') end
$$;

/* SECURITY DEFINER so any caller (not just admins) can ask what the school day is. */
create or replace function public.school_today()
returns date language sql stable security definer set search_path to 'public'
as $$
  select ((now() at time zone coalesce(s.timezone, 'Africa/Addis_Ababa'))
          + public.staff_attendance_day_shift(coalesce(s.reset_time, time '00:00')))::date
  from (select 1) d
  left join public.staff_attendance_settings s on s.id
$$;

/* Current reset time, the school day it implies, and when the next reset happens.
   Staff need it too (the check-in page decides "today" from it). */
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
  -- the window that is "day d" started at d + reset_time (or the day before, for resets after 12:00)
  nxt := ((d::timestamp + (s.reset_time - time '00:00'))
          - case when s.reset_time > time '12:00' then interval '1 day' else interval '0' end
          + interval '1 day') at time zone s.timezone;
  return jsonb_build_object(
    'reset_time',    to_char(s.reset_time, 'HH24:MI'),
    'timezone',      s.timezone,
    'today',         d,
    'next_reset_at', nxt,
    'now',           now()
  );
end $$;

create or replace function public.set_staff_attendance_settings(p_reset_time text)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare t time;
begin
  if not public.has_perm('staff_attendance.manage') then
    raise exception 'You do not have permission to manage staff attendance.' using errcode = '42501';
  end if;
  if p_reset_time is null or p_reset_time !~ '^\s*([01]?[0-9]|2[0-3]):[0-5][0-9]\s*$' then
    raise exception 'Enter the reset time as HH:MM, for example 04:00.';
  end if;
  t := btrim(p_reset_time)::time;

  insert into public.staff_attendance_settings (id, reset_time, updated_by, updated_at)
  values (true, t, auth.uid(), now())
  on conflict (id) do update
    set reset_time = excluded.reset_time, updated_by = auth.uid(), updated_at = now();

  return public.get_staff_attendance_settings();
end $$;

revoke execute on function public.get_staff_attendance_settings(), public.set_staff_attendance_settings(text), public.staff_attendance_day_shift(time) from public, anon;
grant  execute on function public.get_staff_attendance_settings(), public.set_staff_attendance_settings(text), public.staff_attendance_day_shift(time) to authenticated;
