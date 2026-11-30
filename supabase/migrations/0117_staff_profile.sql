/* 0117 — get_staff_profile(p_key): everything about one staff member in a single call.

   This function was already applied to the live database on 2026-11-29 as the migration
   "staff_profile" but was never committed to the repo. This file records it so the repo and
   the database match. It is safe to run again (create or replace; same result).

   p_key is an account id (uuid) or a teacher id, so a teacher with no login can be opened too.
   Each section is returned only if the caller may see it, and `access` says which:
     contact    : self, admin, teachers.manage, users.manage   (email and phone)
     attendance : self, staff_attendance.manage
     payroll    : payroll.manage, or self with payroll.view_self (bank number is always masked)
     library    : self, library.manage
     store      : self, store.manage
     activity   : audit.view
   Everyone else needs teachers.view or users.manage to open a profile at all. */

CREATE OR REPLACE FUNCTION public.get_staff_profile(p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  me uuid := auth.uid();
  prof public.profiles%rowtype;
  tch public.teachers%rowtype;
  self boolean := false;
  adm boolean := public.is_admin();
  can_contact boolean; can_att boolean; can_pay boolean; can_lib boolean; can_store boolean; can_act boolean;
  yr text := public.current_year_id()::text;
  today date := public._store_today();
  lo date := public._store_today() - 29;
  person jsonb; teaching jsonb; att jsonb; pay jsonb; lib jsonb; sto jsonb; act jsonb;
  days_n int;
begin
  if me is null then raise exception 'not authenticated' using errcode = '42501'; end if;

  if p_key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select * into prof from public.profiles where id = p_key::uuid and role in ('admin', 'teacher');
  end if;
  if prof.id is null then
    select * into tch from public.teachers where id = p_key;
    if not found then raise exception 'Staff member not found.'; end if;
    select * into prof from public.profiles where teacher_id = tch.id limit 1;
  elsif prof.teacher_id is not null then
    select * into tch from public.teachers where id = prof.teacher_id;
  end if;

  self := prof.id is not null and prof.id = me;
  if not (self or adm or public.has_perm('teachers.view') or public.has_perm('users.manage')) then
    raise exception 'You do not have permission to view staff profiles.' using errcode = '42501';
  end if;

  can_contact := self or adm or public.has_perm('teachers.manage') or public.has_perm('users.manage');
  can_att     := prof.id is not null and (self or public.has_perm('staff_attendance.manage'));
  can_pay     := prof.id is not null and (public.has_perm('payroll.manage') or (self and public.has_perm('payroll.view_self')));
  can_lib     := prof.id is not null and (self or public.has_perm('library.manage'));
  can_store   := prof.id is not null and (self or public.has_perm('store.manage'));
  can_act     := prof.id is not null and public.has_perm('audit.view');

  person := jsonb_build_object(
    'account_id', prof.id, 'teacher_id', tch.id,
    'full_name', coalesce(nullif(prof.full_name, ''), tch.name),
    'role', coalesce(prof.role, 'teacher'),
    'role_name', coalesce((select rd.name from public.role_defs rd where rd.id = prof.role_def_id), initcap(coalesce(prof.role, 'teacher'))),
    'status', prof.status, 'staff_no', prof.staff_no, 'photo_path', prof.photo_path,
    'specialty', tch.specialty,
    'email', case when can_contact then coalesce(nullif(prof.email, ''), tch.email) end,
    'phone', case when can_contact then coalesce(nullif(prof.phone, ''), tch.phone) end,
    'joined', prof.created_at,
    'last_seen', case when prof.id is not null and (adm or public.has_perm('users.manage'))
                      then (select max(ds.last_active_at) from public.device_sessions ds where ds.user_id = prof.id) end,
    'self', self);

  if tch.id is not null then
    teaching := jsonb_build_object(
      'assignments', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'class_id', a.class_id, 'section_id', a.section_id, 'subject_id', a.subject_id,
                 'class_name', c.name, 'section_name', s.name, 'subject_name', su.name, 'subject_color', su.color,
                 'students', (select count(*) from public.enrollments e
                               where e.year_id = a.year_id and e.class_id = a.class_id and e.section_id = a.section_id
                                 and coalesce(e.status, 'active') = 'active'))
               order by c.level, c.name, s.name, su.name)
        from public.teacher_assignments a
        join public.classes c on c.id = a.class_id
        join public.sections s on s.id = a.section_id
        join public.subjects su on su.id = a.subject_id
        where a.teacher_id = tch.id and a.year_id = yr), '[]'::jsonb),
      'unique_students', (
        select count(distinct e.student_id) from public.enrollments e
        join public.teacher_assignments a on a.year_id = e.year_id and a.class_id = e.class_id and a.section_id = e.section_id
        where a.teacher_id = tch.id and a.year_id = yr and coalesce(e.status, 'active') = 'active'),
      'schedule', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'day', t.day, 'period', t.period, 'class_name', c.name, 'section_name', s.name,
                 'subject_name', su.name, 'room', t.room) order by t.day, t.period)
        from public.timetable_entries t
        join public.teacher_assignments a on a.class_id = t.class_id and a.section_id = t.section_id
             and a.subject_id = t.subject_id and a.year_id = t.year_id and a.teacher_id = tch.id
        join public.classes c on c.id = t.class_id
        join public.sections s on s.id = t.section_id
        join public.subjects su on su.id = t.subject_id
        where t.year_id = yr), '[]'::jsonb),
      'homework', coalesce((
        select jsonb_agg(to_jsonb(x)) from (
          select h.title, h.due, c.name as class_name, s.name as section_name, su.name as subject_name
          from public.homework h
          join public.teacher_assignments a on a.class_id = h.class_id and a.section_id = h.section_id
               and a.subject_id = h.subject_id and a.year_id = h.year_id and a.teacher_id = tch.id
          join public.classes c on c.id = h.class_id
          join public.sections s on s.id = h.section_id
          join public.subjects su on su.id = h.subject_id
          where h.year_id = yr order by h.due desc nulls last, h.created_at desc limit 6) x), '[]'::jsonb));
  end if;

  if can_att then
    select count(*) into days_n from (
      select x.day from (
        select t.day from public.staff_attendance_tokens t where t.day between lo and today
        union
        select a.day from public.staff_attendance a where a.day between lo and today) x
      where public.is_working_day(x.day)) d;
    att := (
      select jsonb_build_object(
        'from', lo, 'to', today, 'school_days', days_n,
        'present', count(*) filter (where m.status = 'present'),
        'late', count(*) filter (where m.status = 'late'),
        'excused', count(*) filter (where m.status = 'excused'),
        'absent', greatest(days_n - count(*) filter (where m.status in ('present', 'late', 'excused')), 0),
        'pct', case when days_n = 0 then null
                    else round(100.0 * count(*) filter (where m.status in ('present', 'late', 'excused')) / days_n, 1) end)
      from public.staff_attendance m where m.profile_id = prof.id and m.day between lo and today and public.is_working_day(m.day))
      || jsonb_build_object('recent', coalesce((
        select jsonb_agg(jsonb_build_object('day', r.day, 'status', r.status, 'method', r.method, 'checked_in_at', r.checked_in_at, 'note', r.note) order by r.day desc)
        from (select * from public.staff_attendance where profile_id = prof.id order by day desc limit 14) r), '[]'::jsonb));
  end if;

  if can_pay then
    pay := jsonb_build_object(
      'base_salary', (select pp.base_salary from public.payroll_pay pp where pp.profile_id = prof.id),
      'items', coalesce((select jsonb_agg(jsonb_build_object('kind', i.kind, 'label', i.label, 'amount', i.amount) order by i.kind, i.created_at)
                           from public.payroll_items i where i.profile_id = prof.id), '[]'::jsonb),
      'bank', (select jsonb_build_object('bank_name', b.bank_name, 'account_holder', b.account_holder,
                        'account_masked', case when coalesce(b.account_number, '') = '' then null
                                               else repeat('•', greatest(length(b.account_number) - 4, 0)) || right(b.account_number, 4) end)
                 from public.payroll_bank b where b.profile_id = prof.id),
      'payslips', coalesce((
        select jsonb_agg(to_jsonb(x) order by x.period desc) from (
          select r.period, r.status, r.paid_at, l.base_salary, l.allowances, l.deductions, l.extra_deduction, l.net, l.note
          from public.payroll_lines l join public.payroll_runs r on r.id = l.run_id
          where l.profile_id = prof.id and (public.has_perm('payroll.manage') or r.status = 'paid')
          order by r.period desc limit 12) x), '[]'::jsonb));
  end if;

  if can_lib then
    lib := (
      select jsonb_build_object(
        'borrowed_now', count(*) filter (where t.status = 'borrowed'),
        'overdue', count(*) filter (where t.status = 'borrowed' and t.due_date < today),
        'returned', count(*) filter (where t.status = 'returned'),
        'lost', count(*) filter (where t.status = 'lost'))
      from public.library_transactions t where t.staff_id = prof.id and t.kind = 'borrow')
      || jsonb_build_object('recent', coalesce((
        select jsonb_agg(to_jsonb(x) order by x.created_at desc) from (
          select b.title, t.status, t.due_date, t.created_at, t.returned_at,
                 (t.status = 'borrowed' and t.due_date < today) as overdue
          from public.library_transactions t join public.library_books b on b.id = t.book_id
          where t.staff_id = prof.id and t.kind = 'borrow' order by t.created_at desc limit 10) x), '[]'::jsonb));
  end if;

  if can_store then
    sto := (
      select jsonb_build_object(
        'out_units', coalesce(sum(l.qty) filter (where l.status = 'issued' and not l.consumed), 0),
        'overdue', count(*) filter (where l.status = 'issued' and not l.consumed and l.due_date < today),
        'pending', count(*) filter (where l.status = 'requested'),
        'total', count(*))
      from public.store_loans l where l.borrower_id = prof.id)
      || jsonb_build_object('recent', coalesce((
        select jsonb_agg(to_jsonb(x) order by x.requested_at desc) from (
          select i.name as item_name, l.qty, l.status, l.consumed, l.requested_at, l.due_date, l.returned_at, l.return_condition,
                 (l.status = 'issued' and not l.consumed and l.due_date < today) as overdue
          from public.store_loans l join public.store_items i on i.id = l.item_id
          where l.borrower_id = prof.id order by l.requested_at desc limit 10) x), '[]'::jsonb));
  end if;

  if can_act then
    act := coalesce((
      select jsonb_agg(to_jsonb(x) order by x.at desc) from (
        select a.action, a.target, a.detail, a.at from public.audit_log a where a.actor_id = prof.id order by a.at desc limit 12) x), '[]'::jsonb);
  end if;

  return jsonb_build_object(
    'person', person, 'teaching', teaching, 'attendance', att, 'payroll', pay, 'library', lib, 'store', sto, 'activity', act,
    'access', jsonb_build_object('contact', can_contact, 'attendance', can_att, 'payroll', can_pay, 'library', can_lib,
                                 'store', can_store, 'activity', can_act, 'has_account', prof.id is not null));
end $function$;

revoke execute on function public.get_staff_profile(text) from public, anon;
grant execute on function public.get_staff_profile(text) to authenticated;
