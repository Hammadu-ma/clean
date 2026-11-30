/* 0118 — Store: borrowers, richer history, and a borrower's profile for store/library managers.

   1. get_store_borrowers  : the staff who have borrowed from the store, with what is out / overdue.
   2. get_store_history    : closed store records with filters (outcome, period, search) and counts.
   3. get_staff_profile    : same function as 0117 with two changes
        - a store manager can see a staff member's LIBRARY loans, and a library manager their STORE
          loans (what they borrowed from the school), in the profile;
        - a store or library manager who cannot normally view staff ("limited") can still open the
          profile, but gets ONLY the store and library sections (no contact, teaching, attendance,
          payroll or activity). Everyone who could open a profile before sees exactly what they saw. */

create or replace function public.get_store_borrowers(p_search text default null, p_limit int default 100, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare s text := lower(nullif(btrim(coalesce(p_search, '')), '')); t date := public._store_today(); res jsonb;
begin
  if not public.has_perm('store.manage') then raise exception 'You do not have permission to manage the store.' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.overdue desc, x.units_out desc, x.last_activity desc), '[]'::jsonb) into res from (
    select p.id as borrower_id,
           coalesce(nullif(p.full_name, ''), p.username) as name,
           coalesce(rd.name, initcap(p.role)) as role_name,
           p.staff_no,
           coalesce(sum(l.qty) filter (where l.status = 'issued' and not l.consumed), 0)::int as units_out,
           (count(*) filter (where l.status = 'issued' and not l.consumed and l.due_date < t))::int as overdue,
           (count(*) filter (where l.status = 'requested'))::int as pending,
           (count(*))::int as total,
           max(coalesce(l.returned_at, l.issued_at, l.requested_at)) as last_activity,
           (select string_agg(q.n, ', ') from (
              select distinct i2.name as n from public.store_loans l2 join public.store_items i2 on i2.id = l2.item_id
               where l2.borrower_id = p.id and l2.status = 'issued' and not l2.consumed order by 1 limit 3) q) as items_out
      from public.store_loans l
      join public.profiles p on p.id = l.borrower_id
      left join public.role_defs rd on rd.id = p.role_def_id
     where s is null or lower(coalesce(p.full_name, p.username, '')) like '%' || s || '%'
     group by p.id, p.full_name, p.username, p.role, p.staff_no, rd.name
     order by 6 desc, 5 desc, 9 desc
     limit least(greatest(coalesce(p_limit, 100), 1), 300) offset greatest(coalesce(p_offset, 0), 0)
  ) x;
  return res;
end $$;

/* outcome: all | returned | damaged | lost | handed_out | declined | cancelled
   p_days : only records from the last N days (null = all time) */
create or replace function public.get_store_history(p_outcome text default 'all', p_days int default null,
  p_search text default null, p_limit int default 50, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare s text := lower(nullif(btrim(coalesce(p_search, '')), '')); res jsonb; counts jsonb; rows_ jsonb;
begin
  if not public.has_perm('store.manage') then raise exception 'You do not have permission to manage the store.' using errcode = '42501'; end if;
  with base as (
    select l.*, i.name as item_name, i.kind as item_kind, coalesce(nullif(b.full_name, ''), b.username) as borrower_name,
           case when l.status = 'rejected' then 'declined'
                when l.status = 'cancelled' then 'cancelled'
                when l.status = 'issued' and l.consumed then 'handed_out'
                when l.return_condition = 'lost' then 'lost'
                when l.return_condition = 'damaged' then 'damaged'
                else 'returned' end as outcome,
           coalesce(l.returned_at, l.issued_at, l.decided_at, l.requested_at) as closed_at
      from public.store_loans l
      join public.store_items i on i.id = l.item_id
      join public.profiles b on b.id = l.borrower_id
     where (l.status in ('returned', 'rejected', 'cancelled') or (l.status = 'issued' and l.consumed))
       and (s is null or lower(i.name) like '%' || s || '%' or lower(coalesce(b.full_name, b.username, '')) like '%' || s || '%')
       and (p_days is null or coalesce(l.returned_at, l.issued_at, l.decided_at, l.requested_at) >= now() - make_interval(days => p_days))
  )
  select coalesce(jsonb_object_agg(o, n), '{}'::jsonb) into counts
    from (select outcome as o, count(*) as n from base group by outcome) c;
  with base as (
    select l.*, i.name as item_name, i.kind as item_kind, coalesce(nullif(b.full_name, ''), b.username) as borrower_name,
           case when l.status = 'rejected' then 'declined'
                when l.status = 'cancelled' then 'cancelled'
                when l.status = 'issued' and l.consumed then 'handed_out'
                when l.return_condition = 'lost' then 'lost'
                when l.return_condition = 'damaged' then 'damaged'
                else 'returned' end as outcome,
           coalesce(l.returned_at, l.issued_at, l.decided_at, l.requested_at) as closed_at
      from public.store_loans l
      join public.store_items i on i.id = l.item_id
      join public.profiles b on b.id = l.borrower_id
     where (l.status in ('returned', 'rejected', 'cancelled') or (l.status = 'issued' and l.consumed))
       and (s is null or lower(i.name) like '%' || s || '%' or lower(coalesce(b.full_name, b.username, '')) like '%' || s || '%')
       and (p_days is null or coalesce(l.returned_at, l.issued_at, l.decided_at, l.requested_at) >= now() - make_interval(days => p_days))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'item_name', x.item_name, 'item_kind', x.item_kind, 'borrower_id', x.borrower_id,
           'borrower_name', x.borrower_name, 'qty', x.qty, 'purpose', x.purpose, 'outcome', x.outcome,
           'requested_at', x.requested_at, 'issued_at', x.issued_at, 'returned_at', x.returned_at, 'due_date', x.due_date,
           'return_condition', x.return_condition, 'return_note', x.return_note, 'decision_note', x.decision_note,
           'issued_by_name', public._store_name(x.issued_by), 'returned_by_name', public._store_name(x.returned_by),
           'decided_by_name', public._store_name(x.decided_by), 'closed_at', x.closed_at) order by x.closed_at desc), '[]'::jsonb)
    into rows_
    from (select * from base where coalesce(p_outcome, 'all') = 'all' or outcome = p_outcome
           order by closed_at desc
           limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) x;
  return jsonb_build_object('counts', counts, 'rows', rows_);
end $$;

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
  full_view boolean; limited boolean := false;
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
  full_view := self or adm or public.has_perm('teachers.view') or public.has_perm('users.manage');
  -- a store or library manager without staff-viewing rights may still open a borrower, but only sees what they borrowed
  limited := not full_view and (public.has_perm('store.manage') or public.has_perm('library.manage'));
  if not (full_view or limited) then
    raise exception 'You do not have permission to view staff profiles.' using errcode = '42501';
  end if;

  can_contact := full_view and (self or adm or public.has_perm('teachers.manage') or public.has_perm('users.manage'));
  can_att     := full_view and prof.id is not null and (self or public.has_perm('staff_attendance.manage'));
  can_pay     := full_view and prof.id is not null and (public.has_perm('payroll.manage') or (self and public.has_perm('payroll.view_self')));
  -- what a person has borrowed from the school (library and store) is visible to the managers of either
  can_lib     := prof.id is not null and (self or public.has_perm('library.manage') or public.has_perm('store.manage'));
  can_store   := prof.id is not null and (self or public.has_perm('store.manage') or public.has_perm('library.manage'));
  can_act     := full_view and prof.id is not null and public.has_perm('audit.view');

  person := jsonb_build_object(
    'account_id', prof.id, 'teacher_id', tch.id,
    'full_name', coalesce(nullif(prof.full_name, ''), tch.name),
    'role', coalesce(prof.role, 'teacher'),
    'role_name', coalesce((select rd.name from public.role_defs rd where rd.id = prof.role_def_id), initcap(coalesce(prof.role, 'teacher'))),
    'status', prof.status, 'staff_no', prof.staff_no, 'photo_path', case when full_view then prof.photo_path end,
    'specialty', tch.specialty,
    'email', case when can_contact then coalesce(nullif(prof.email, ''), tch.email) end,
    'phone', case when can_contact then coalesce(nullif(prof.phone, ''), tch.phone) end,
    'joined', prof.created_at,
    'last_seen', case when full_view and prof.id is not null and (adm or public.has_perm('users.manage'))
                      then (select max(ds.last_active_at) from public.device_sessions ds where ds.user_id = prof.id) end,
    'self', self);

  if tch.id is not null and full_view then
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
    'access', jsonb_build_object('limited', limited, 'contact', can_contact, 'attendance', can_att, 'payroll', can_pay, 'library', can_lib,
                                 'store', can_store, 'activity', can_act, 'has_account', prof.id is not null));
end $function$;


revoke execute on function public.get_staff_profile(text) from public, anon;
grant execute on function public.get_staff_profile(text) to authenticated;

revoke execute on function public.get_store_borrowers(text, int, int) from public, anon;
revoke execute on function public.get_store_history(text, int, text, int, int) from public, anon;
grant execute on function public.get_store_borrowers(text, int, int) to authenticated;
grant execute on function public.get_store_history(text, int, text, int, int) to authenticated;
