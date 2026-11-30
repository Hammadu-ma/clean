/* 0117 — one detailed profile per staff account (administrators, teachers, other staff roles),
   shown on a tabbed page like the student and family profiles.

   get_staff_profile(p_user_id) returns everything in a single call, and every section is
   included ONLY if the caller may see it; the page shows just the tabs the server returned:
     overview   : staff admins, anyone with teachers.view, or the person themself
     teaching   : same as overview (classes/subjects this year)
     attendance : admins, staff_attendance.manage, or self
     payroll    : payroll.manage (full, with bank details); self sees only their PAID payslips
     library    : admins, library.manage, or self
     store      : store.manage, or self
     devices    : admins, devices.track/manage, or self
   Read-only; nothing is written and no existing function is changed. */

create or replace function public.get_staff_profile(p_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, auth as $$
declare
  me        uuid    := auth.uid();
  is_self   boolean := (p_user_id = auth.uid());
  adm       boolean := public.is_admin();
  can_users boolean := public.is_admin() or public.has_perm('users.manage');
  can_view  boolean;
  can_pay   boolean := public.has_perm('payroll.manage');
  can_att   boolean;
  can_lib   boolean;
  can_store boolean;
  can_dev   boolean;
  p         public.profiles%rowtype;
  res       jsonb;
  yr        text;
begin
  can_view  := can_users or public.has_perm('teachers.view') or is_self;
  can_att   := adm or public.has_perm('staff_attendance.manage') or is_self;
  can_lib   := adm or public.has_perm('library.manage') or is_self;
  can_store := public.has_perm('store.manage') or is_self;
  can_dev   := adm or public.has_perm('devices.track') or public.has_perm('devices.manage') or is_self;

  if me is null or not can_view then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into p from public.profiles where id = p_user_id and role in ('admin','teacher');
  if p.id is null then raise exception 'unknown staff account'; end if;

  res := jsonb_build_object(
    'can', jsonb_build_object(
      'attendance', can_att, 'payroll', can_pay or is_self, 'library', can_lib, 'store', can_store,
      'devices', can_dev, 'manage_payroll', can_pay),
    'overview', jsonb_build_object(
      'id', p.id, 'full_name', p.full_name, 'username', p.username, 'role', p.role,
      'role_name', coalesce((select rd.name from public.role_defs rd where rd.id = p.role_def_id), initcap(p.role)),
      'status', p.status, 'email', p.email, 'phone', p.phone, 'staff_no', p.staff_no,
      'photo_path', p.photo_path, 'teacher_id', p.teacher_id, 'created_at', p.created_at,
      'specialty', (select t.specialty from public.teachers t where t.id = p.teacher_id),
      'last_active', case when can_users or is_self then (select max(d.last_active_at) from public.device_sessions d where d.user_id = p.id) end));

  /* teaching: this year's classes and subjects */
  select id into yr from public.academic_years where is_active order by start_date desc limit 1;
  res := res || jsonb_build_object('teaching', jsonb_build_object(
    'year', (select name from public.academic_years where id = yr),
    'assignments', coalesce((
      select jsonb_agg(jsonb_build_object('class', c.name, 'section', s.name, 'subject', sub.name)
                       order by c.name, s.name, sub.name)
        from public.teacher_assignments ta
        join public.classes  c   on c.id = ta.class_id
        join public.sections s   on s.id = ta.section_id
        join public.subjects sub on sub.id = ta.subject_id
       where p.teacher_id is not null and ta.teacher_id = p.teacher_id and ta.year_id = yr), '[]'::jsonb)));

  if can_att then
    res := res || jsonb_build_object('attendance', jsonb_build_object(
      'counts', coalesce((select jsonb_object_agg(x.status, x.n)
                            from (select status, count(*) as n from public.staff_attendance
                                   where profile_id = p.id and day >= current_date - 59 group by status) x), '{}'::jsonb),
      'recent', coalesce((select jsonb_agg(jsonb_build_object('day', r.day, 'status', r.status, 'method', r.method,
                                                               'checked_in_at', r.checked_in_at, 'note', r.note) order by r.day desc)
                            from (select * from public.staff_attendance where profile_id = p.id order by day desc limit 14) r), '[]'::jsonb)));
  end if;

  if can_pay then
    res := res || jsonb_build_object('payroll', jsonb_build_object(
      'base_salary', (select base_salary from public.payroll_pay where profile_id = p.id),
      'bank', (select jsonb_build_object('bank_name', b.bank_name, 'account_number', b.account_number, 'account_holder', b.account_holder)
                 from public.payroll_bank b where b.profile_id = p.id),
      'items', coalesce((select jsonb_agg(jsonb_build_object('kind', i.kind, 'label', i.label, 'amount', i.amount) order by i.created_at)
                           from public.payroll_items i where i.profile_id = p.id), '[]'::jsonb),
      'payslips', coalesce((select jsonb_agg(jsonb_build_object('period', r.period, 'status', r.status, 'paid_at', r.paid_at,
                              'base_salary', l.base_salary, 'allowances', l.allowances, 'deductions', l.deductions,
                              'extra_deduction', l.extra_deduction, 'net', l.net) order by r.period desc)
                              from (select * from public.payroll_lines where profile_id = p.id) l
                              join public.payroll_runs r on r.id = l.run_id), '[]'::jsonb)));
  elsif is_self then
    -- a staff member sees only their own PAID payslips, never bank details or draft runs
    res := res || jsonb_build_object('payroll', jsonb_build_object(
      'payslips', coalesce((select jsonb_agg(jsonb_build_object('period', r.period, 'status', r.status, 'paid_at', r.paid_at,
                              'base_salary', l.base_salary, 'allowances', l.allowances, 'deductions', l.deductions,
                              'extra_deduction', l.extra_deduction, 'net', l.net) order by r.period desc)
                              from (select * from public.payroll_lines where profile_id = p.id) l
                              join public.payroll_runs r on r.id = l.run_id and r.status = 'paid'), '[]'::jsonb)));
  end if;

  if can_lib then
    res := res || jsonb_build_object('library', coalesce((
      select jsonb_agg(jsonb_build_object('title', b.title, 'author', b.author, 'qty', t.qty, 'status', t.status,
                         'due_date', t.due_date, 'borrowed_at', coalesce(t.decided_at, t.created_at), 'returned_at', t.returned_at,
                         'open', (t.status = 'borrowed' and t.returned_at is null)) order by t.created_at desc)
        from (select * from public.library_transactions where staff_id = p.id order by created_at desc limit 30) t
        join public.library_books b on b.id = t.book_id), '[]'::jsonb));
  end if;

  if can_store then
    res := res || jsonb_build_object('store', coalesce((
      select jsonb_agg(jsonb_build_object('item', i.name, 'kind', i.kind, 'qty', l.qty, 'status', l.status, 'purpose', l.purpose,
                         'due_date', l.due_date, 'issued_at', l.issued_at, 'returned_at', l.returned_at,
                         'consumed', l.consumed,
                         'open', (l.status = 'issued' and not l.consumed and l.returned_at is null)) order by l.created_at desc)
        from (select * from public.store_loans where borrower_id = p.id order by created_at desc limit 30) l
        join public.store_items i on i.id = l.item_id), '[]'::jsonb));
  end if;

  if can_dev then
    res := res || jsonb_build_object('devices', coalesce((
      select jsonb_agg(jsonb_build_object('device_name', d.device_name, 'os', d.os, 'browser', d.browser, 'city', d.city,
                         'country', d.country, 'last_active_at', d.last_active_at, 'created_at', d.created_at,
                         'active', exists (select 1 from auth.sessions s where s.id = d.session_id) and d.terminated_at is null)
                         order by d.last_active_at desc)
        from (select * from public.device_sessions where user_id = p.id order by last_active_at desc limit 8) d), '[]'::jsonb));
  end if;

  return res;
end $$;

revoke execute on function public.get_staff_profile(uuid) from public, anon;
grant execute on function public.get_staff_profile(uuid) to authenticated;
