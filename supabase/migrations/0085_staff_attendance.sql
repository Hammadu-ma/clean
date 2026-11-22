/* Staff / teacher attendance.

   - Admin shows a daily QR code (one random token per school day).
   - A staff member scans it with their phone, signs in, and is marked present.
   - Anyone without a record for a school day counts as absent.
   - Admins can also set a status manually (present / late / excused / absent).

   Staff = active profiles whose role is 'admin' or 'teacher'.
   "School day" = a day the QR was generated, or any day that has a record.
   All reads/writes go through SECURITY DEFINER functions; the tables have RLS
   enabled and no direct policies for writes. */

insert into public.permissions (id, name, description, category) values
  ('staff_attendance.manage',  'Manage staff attendance', 'Show the daily check-in QR, view the staff register and mark staff manually.', 'Attendance'),
  ('staff_attendance.checkin', 'Staff check-in',          'Scan the daily QR code to mark yourself present.', 'Attendance')
on conflict (id) do nothing;

insert into public.role_permissions (role_def_id, permission_id) values
  ('admin',   'staff_attendance.manage'),
  ('admin',   'staff_attendance.checkin'),
  ('teacher', 'staff_attendance.checkin')
on conflict do nothing;

create table if not exists public.staff_attendance_tokens (
  day        date primary key,
  token      text not null,
  created_at timestamptz not null default now()
);
alter table public.staff_attendance_tokens enable row level security;

create table if not exists public.staff_attendance (
  id            uuid primary key default gen_random_uuid(),
  profile_id    uuid not null references public.profiles(id) on delete cascade,
  day           date not null,
  status        text not null check (status in ('present','late','excused','absent')),
  method        text not null check (method in ('qr','manual')),
  checked_in_at timestamptz,
  recorded_by   uuid references public.profiles(id) on delete set null,
  note          text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (profile_id, day)
);
create index if not exists staff_attendance_day_idx on public.staff_attendance (day);
alter table public.staff_attendance enable row level security;

drop policy if exists staff_attendance_select on public.staff_attendance;
create policy staff_attendance_select on public.staff_attendance
  for select to authenticated
  using (profile_id = auth.uid() or public.has_perm('staff_attendance.manage'));

create or replace function public.school_today()
returns date language sql stable
as $$ select (now() at time zone 'Africa/Addis_Ababa')::date $$;

/* ---------- admin: today's QR token ---------- */
create or replace function public.get_staff_checkin_token()
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare d date := public.school_today(); tok text;
begin
  if not public.has_perm('staff_attendance.manage') then
    raise exception 'You do not have permission to manage staff attendance.' using errcode = '42501';
  end if;
  select token into tok from public.staff_attendance_tokens where day = d;
  if tok is null then
    insert into public.staff_attendance_tokens (day, token)
    values (d, replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
    on conflict (day) do nothing;
    select token into tok from public.staff_attendance_tokens where day = d;
  end if;
  return jsonb_build_object('day', d, 'token', tok);
end $$;

create or replace function public.regenerate_staff_checkin_token()
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare d date := public.school_today(); tok text;
begin
  if not public.has_perm('staff_attendance.manage') then
    raise exception 'You do not have permission to manage staff attendance.' using errcode = '42501';
  end if;
  tok := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.staff_attendance_tokens (day, token) values (d, tok)
  on conflict (day) do update set token = excluded.token, created_at = now();
  return jsonb_build_object('day', d, 'token', tok);
end $$;

/* ---------- staff: scan ---------- */
create or replace function public.staff_check_in(p_token text)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  d date := public.school_today();
  me uuid := auth.uid();
  good text;
  existing public.staff_attendance%rowtype;
  ts timestamptz := now();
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

  insert into public.staff_attendance (profile_id, day, status, method, checked_in_at, recorded_by)
  values (me, d, 'present', 'qr', ts, me)
  on conflict (profile_id, day) do update
    set status = 'present', method = 'qr', checked_in_at = ts, recorded_by = me, updated_at = now();

  return jsonb_build_object('status', 'present', 'checked_in_at', ts, 'already', false);
end $$;

/* ---------- admin: register for a day ---------- */
create or replace function public.get_staff_attendance_day(p_day date)
returns table (profile_id uuid, full_name text, role text, status text, recorded boolean,
               method text, checked_in_at timestamptz, note text)
language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if not public.has_perm('staff_attendance.manage') then
    raise exception 'You do not have permission to manage staff attendance.' using errcode = '42501';
  end if;
  return query
    select p.id, coalesce(nullif(p.full_name,''), p.username), p.role,
           coalesce(a.status, 'absent'), (a.id is not null),
           a.method, a.checked_in_at, a.note
    from public.profiles p
    left join public.staff_attendance a on a.profile_id = p.id and a.day = p_day
    where p.status = 'active' and p.role in ('admin','teacher')
    order by p.role, 2;
end $$;

create or replace function public.set_staff_attendance(p_profile_id uuid, p_day date, p_status text, p_note text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
begin
  if not public.has_perm('staff_attendance.manage') then
    raise exception 'You do not have permission to manage staff attendance.' using errcode = '42501';
  end if;
  if p_status not in ('present','late','excused','absent') then raise exception 'Invalid status.'; end if;
  if p_day is null or p_day > public.school_today() then raise exception 'You cannot mark a future day.'; end if;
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
  on conflict (day) do nothing;   -- marking a day makes it a school day
  return jsonb_build_object('ok', true);
end $$;

/* ---------- admin: range summary ---------- */
create or replace function public.get_staff_attendance_summary(p_from date, p_to date)
returns table (profile_id uuid, full_name text, role text, present int, late int, excused int, absent int, total_days int, pct numeric)
language plpgsql stable security definer set search_path to 'public'
as $$
declare lo date := least(p_from, p_to); hi date := least(greatest(p_from, p_to), public.school_today());
begin
  if not public.has_perm('staff_attendance.manage') then
    raise exception 'You do not have permission to manage staff attendance.' using errcode = '42501';
  end if;
  return query
    with days as (
      select t.day from public.staff_attendance_tokens t where t.day between lo and hi
      union
      select a.day from public.staff_attendance a where a.day between lo and hi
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

/* ---------- staff: my own records ---------- */
create or replace function public.get_my_staff_attendance(p_from date default null, p_to date default null)
returns table (day date, status text, method text, checked_in_at timestamptz)
language sql stable security definer set search_path to 'public'
as $$
  select a.day, a.status, a.method, a.checked_in_at
  from public.staff_attendance a
  where a.profile_id = auth.uid()
    and a.day between coalesce(p_from, public.school_today() - 30) and coalesce(p_to, public.school_today())
  order by a.day desc;
$$;

revoke execute on function public.get_staff_checkin_token(), public.regenerate_staff_checkin_token(),
  public.staff_check_in(text), public.get_staff_attendance_day(date),
  public.set_staff_attendance(uuid, date, text, text), public.get_staff_attendance_summary(date, date),
  public.get_my_staff_attendance(date, date), public.school_today() from public, anon;
grant execute on function public.get_staff_checkin_token(), public.regenerate_staff_checkin_token(),
  public.staff_check_in(text), public.get_staff_attendance_day(date),
  public.set_staff_attendance(uuid, date, text, text), public.get_staff_attendance_summary(date, date),
  public.get_my_staff_attendance(date, date), public.school_today() to authenticated;
