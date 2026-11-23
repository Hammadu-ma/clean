/* 0107 — Payment analysis
   One read-only RPC that aggregates every money-linked area in a single call:
   fees (school + library), expenses and payroll.
   Each section is only returned if the caller already holds that area's
   permission (fees.view / expenses.view / payroll.manage), so no new
   permission is introduced and nothing becomes visible that wasn't already. */

create or replace function public.get_payment_analytics(
  p_year_id text default null,
  p_from    date default null,
  p_to      date default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  yr     text := coalesce(p_year_id, public.current_year_id());
  d_to   date := coalesce(p_to, current_date);
  d_from date := coalesce(p_from, (date_trunc('month', d_to) - interval '11 months')::date);
  f_ok   boolean := public.has_perm('fees.view');
  e_ok   boolean := public.has_perm('expenses.view');
  p_ok   boolean := public.has_perm('payroll.manage');
  fees   jsonb := null;
  exps   jsonb := null;
  pay    jsonb := null;
begin
  if not (f_ok or e_ok or p_ok) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if d_from > d_to then
    raise exception 'invalid date range';
  end if;

  /* ---------------------------------------------------------- fees */
  if f_ok then
    with items as (
      select i.id, i.student_id, i.label, i.amount, i.paid, i.due_date, i.payments,
             (i.label like 'Book: %' or i.label like 'Lost book: %') as lib
        from public.fee_items i
       where i.year_id = yr
    ),
    pays as (
      select it.lib,
             (p->>'date')::date as d,
             coalesce((p->>'amount')::numeric, 0) as amt,
             coalesce(nullif(p->>'method', ''), 'cash') as method
        from items it,
             lateral jsonb_array_elements(coalesce(it.payments, '[]'::jsonb)) p
       where (p->>'date') ~ '^\d{4}-\d{2}-\d{2}$'
    ),
    in_range as (select * from pays where d between d_from and d_to)
    select jsonb_build_object(
      'totals', jsonb_build_object(
        'billed',      coalesce((select sum(amount) from items), 0),
        'collected',   coalesce((select sum(paid) from items), 0),
        'outstanding', coalesce((select sum(greatest(amount - paid, 0)) from items), 0),
        'school_billed',    coalesce((select sum(amount) from items where not lib), 0),
        'school_collected', coalesce((select sum(paid)   from items where not lib), 0),
        'library_billed',    coalesce((select sum(amount) from items where lib), 0),
        'library_collected', coalesce((select sum(paid)   from items where lib), 0),
        'collected_in_range', coalesce((select sum(amt) from in_range), 0),
        'payments_in_range',  (select count(*) from in_range)),
      'monthly', coalesce((
        select jsonb_agg(jsonb_build_object('month', m, 'school', s, 'library', l) order by m)
          from (select to_char(d, 'YYYY-MM') m,
                       coalesce(sum(amt) filter (where not lib), 0) s,
                       coalesce(sum(amt) filter (where lib), 0) l
                  from in_range group by 1) x), '[]'::jsonb),
      'by_method', coalesce((
        select jsonb_agg(jsonb_build_object('method', method, 'total', t, 'count', c) order by t desc)
          from (select method, sum(amt) t, count(*) c from in_range group by 1) x), '[]'::jsonb),
      'by_class', coalesce((
        select jsonb_agg(jsonb_build_object('class', name, 'billed', b, 'collected', c) order by lvl)
          from (select cl.name, cl.level lvl, sum(it.amount) b, sum(it.paid) c
                  from items it
                  join public.enrollments e on e.student_id = it.student_id and e.year_id = yr
                  join public.classes cl on cl.id = e.class_id
                 group by cl.name, cl.level) x), '[]'::jsonb),
      'by_fee', coalesce((
        select jsonb_agg(jsonb_build_object('label', label, 'billed', b, 'collected', c) order by b desc)
          from (select label, sum(amount) b, sum(paid) c
                  from items where not lib
                 group by label order by sum(amount) desc limit 8) x), '[]'::jsonb),
      'aging', (
        select jsonb_build_object(
          'not_due',  coalesce(sum(greatest(amount - paid, 0)) filter (where due_date is null or due_date >= current_date), 0),
          'd1_30',    coalesce(sum(greatest(amount - paid, 0)) filter (where due_date <  current_date and due_date >= current_date - 30), 0),
          'd31_60',   coalesce(sum(greatest(amount - paid, 0)) filter (where due_date <  current_date - 30 and due_date >= current_date - 60), 0),
          'd60_plus', coalesce(sum(greatest(amount - paid, 0)) filter (where due_date <  current_date - 60), 0))
          from items where amount > paid),
      'students_with_balance', (select count(distinct student_id) from items where amount > paid)
    ) into fees;
  end if;

  /* ------------------------------------------------------ expenses */
  if e_ok then
    select jsonb_build_object(
      'total', coalesce(sum(amount), 0),
      'count', count(*),
      'monthly', coalesce((
        select jsonb_agg(jsonb_build_object('month', m, 'total', t) order by m)
          from (select to_char(expense_date, 'YYYY-MM') m, sum(amount) t
                  from public.expenses
                 where not voided and expense_date between d_from and d_to
                 group by 1) x), '[]'::jsonb),
      'by_category', coalesce((
        select jsonb_agg(jsonb_build_object('category', category, 'total', t, 'count', c) order by t desc)
          from (select category, sum(amount) t, count(*) c
                  from public.expenses
                 where not voided and expense_date between d_from and d_to
                 group by 1) x), '[]'::jsonb),
      'by_method', coalesce((
        select jsonb_agg(jsonb_build_object('method', payment_method, 'total', t) order by t desc)
          from (select payment_method, sum(amount) t
                  from public.expenses
                 where not voided and expense_date between d_from and d_to
                 group by 1) x), '[]'::jsonb)
    ) into exps
    from public.expenses
    where not voided and expense_date between d_from and d_to;
  end if;

  /* ------------------------------------------------------- payroll */
  if p_ok then
    select jsonb_build_object(
      'paid_total', coalesce(sum(l.net) filter (where r.status = 'paid'), 0),
      'draft_total', coalesce(sum(l.net) filter (where r.status = 'draft'), 0),
      'gross_paid', coalesce(sum(l.base_salary + l.allowances) filter (where r.status = 'paid'), 0),
      'deductions_paid', coalesce(sum(l.deductions + l.extra_deduction) filter (where r.status = 'paid'), 0),
      'runs', coalesce((
        select jsonb_agg(jsonb_build_object('period', period, 'status', status, 'net', net,
                                            'gross', gross, 'deductions', ded, 'staff', staff) order by period)
          from (select r2.period, r2.status,
                       sum(l2.net) net,
                       sum(l2.base_salary + l2.allowances) gross,
                       sum(l2.deductions + l2.extra_deduction) ded,
                       count(*) staff
                  from public.payroll_runs r2
                  join public.payroll_lines l2 on l2.run_id = r2.id
                 where r2.period between to_char(d_from, 'YYYY-MM') and to_char(d_to, 'YYYY-MM')
                 group by r2.period, r2.status) x), '[]'::jsonb)
    ) into pay
    from public.payroll_runs r
    join public.payroll_lines l on l.run_id = r.id
    where r.period between to_char(d_from, 'YYYY-MM') and to_char(d_to, 'YYYY-MM');
  end if;

  return jsonb_build_object(
    'year_id', yr, 'from', d_from, 'to', d_to,
    'fees', fees, 'expenses', exps, 'payroll', pay);
end $$;

revoke all on function public.get_payment_analytics(text, date, date) from public, anon;
grant execute on function public.get_payment_analytics(text, date, date) to authenticated;
notify pgrst, 'reload schema';
