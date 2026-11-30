/* Admin-station check-in: a 2D/1D barcode scanner reads the staff ID card (profiles.staff_no, e.g. STF-0001)
   and marks that person present/late using the same windows and working-day rules as the QR check-in. */
create or replace function public.staff_scan_check_in(p_staff_no text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  d date := public.school_today();
  pr public.profiles%rowtype;
  existing public.staff_attendance%rowtype;
  ts timestamptz := now();
  s public.staff_attendance_settings%rowtype;
  rt time; ds timestamp; ln timestamp; st text := 'present';
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  if not public.has_perm('staff_attendance.manage') then
    raise exception 'You do not have permission to manage staff attendance.' using errcode = '42501';
  end if;
  if not public.is_working_day(d) then
    raise exception 'Today is not a working day, so staff check-in is closed.';
  end if;

  select * into pr from public.profiles where upper(staff_no) = upper(btrim(p_staff_no)) and role in ('admin','teacher');
  if not found then raise exception 'No staff member has ID %.', left(btrim(coalesce(p_staff_no, '')), 40); end if;
  if pr.status <> 'active' then raise exception '% is not an active account.', coalesce(nullif(pr.full_name,''), pr.username); end if;

  select * into existing from public.staff_attendance where profile_id = pr.id and day = d;
  if found and existing.status <> 'absent' then
    return jsonb_build_object('status', existing.status, 'checked_in_at', existing.checked_in_at, 'already', true,
      'full_name', coalesce(nullif(pr.full_name,''), pr.username), 'staff_no', pr.staff_no);
  end if;

  select * into s from public.staff_attendance_settings where id;
  rt := coalesce(s.reset_time, time '00:00');
  ds := public.staff_attendance_day_start(d, rt);
  ln := ts at time zone coalesce(s.timezone, 'Africa/Addis_Ababa');
  if s.scan_start is not null and ln < ds + public.staff_attendance_offset(s.scan_start, rt) then
    raise exception 'Check-in has not opened yet. It opens at %.', to_char(s.scan_start, 'HH24:MI');
  end if;
  if s.scan_end is not null then
    if ln <= ds + public.staff_attendance_offset(s.scan_end, rt) then st := 'present';
    elsif s.late_end is not null and ln <= ds + public.staff_attendance_offset(s.late_end, rt) then st := 'late';
    else raise exception 'Check-in is closed. It closed at %.', to_char(coalesce(s.late_end, s.scan_end), 'HH24:MI');
    end if;
  end if;

  insert into public.staff_attendance (profile_id, day, status, method, checked_in_at, recorded_by)
  values (pr.id, d, st, 'qr', ts, auth.uid())
  on conflict (profile_id, day) do update
    set status = st, method = 'qr', checked_in_at = ts, recorded_by = auth.uid(), updated_at = now();

  insert into public.staff_attendance_tokens (day, token)
  values (d, replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
  on conflict (day) do nothing;

  return jsonb_build_object('status', st, 'checked_in_at', ts, 'already', false,
    'full_name', coalesce(nullif(pr.full_name,''), pr.username), 'staff_no', pr.staff_no);
end $$;
grant execute on function public.staff_scan_check_in(text) to authenticated;
