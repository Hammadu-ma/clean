/* 162 — Fees tab: cash-receiver filter + per-student payment detail
   Adds p_receiver (matches payments[].recordedBy) and p_student_id (adds a
   pay_list of every payment on each returned fee). Also returns the list of
   receivers and each row's last receiver. */

drop function if exists public.get_fee_records(text, text, text, text, text, integer, integer);
drop function if exists public.get_fee_records(text, text, text, text, text, text, integer, integer);

create or replace function public.get_fee_records(
  p_year_id text default null, p_class_id text default null, p_status text default null,
  p_method text default null, p_search text default null, p_kind text default null,
  p_receiver text default null, p_student_id text default null,
  p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  yr   text := coalesce(p_year_id, public.current_year_id());
  me   public.profiles;
  lim  integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  off_ integer := greatest(coalesce(p_offset, 0), 0);
  q    text := nullif(btrim(coalesce(p_search, '')), '');
  st   text := nullif(btrim(coalesce(p_status, '')), '');
  mth  text := nullif(btrim(coalesce(p_method, '')), '');
  kind_ text := nullif(btrim(coalesce(p_kind, '')), '');
  rcv_f text := nullif(btrim(coalesce(p_receiver, '')), '');
  sid  text := nullif(btrim(coalesce(p_student_id, '')), '');
begin
  select * into me from public.profiles where id = auth.uid() and status = 'active';
  if me.id is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.has_perm('fees.view') then raise exception 'not permitted' using errcode = '42501'; end if;

  return (
    with base as (
      select f.id as fee_id, f.student_id, f.label, f.amount, f.paid, f.payments,
             s.reg_no,
             btrim(coalesce(s.first_name,'') || ' ' || coalesce(s.last_name,'')) as sname,
             e.class_id, e.section_id, c.name as class_name, c.level as class_level,
             case when f.paid >= f.amount then 'paid' when f.paid > 0 then 'partial' else 'unpaid' end as status
        from public.fee_items f
        join public.students s on s.id = f.student_id
        left join public.enrollments e on e.student_id = f.student_id and e.year_id = yr
        left join public.classes c on c.id = e.class_id
       where f.year_id = yr
         and (kind_ is null or ((f.label like 'Book: %' or f.label like 'Lost book: %') = (kind_ = 'library')))
         and (p_class_id is null or e.class_id = p_class_id)
         and (sid is null or f.student_id = sid)
         and (q is null or s.reg_no ilike '%' || q || '%'
              or (coalesce(s.first_name,'') || ' ' || coalesce(s.last_name,'')) ilike '%' || q || '%')
         and (
           me.role = 'admin'
           or (me.role = 'student'  and f.student_id = me.student_id)
           or (me.role = 'guardian' and exists (select 1 from public.guardian_students g
                 where g.guardian_id = me.id and g.student_id = f.student_id))
           or (me.role = 'teacher'  and exists (
                 select 1 from public.teacher_assignments ta
                  where ta.teacher_id = me.teacher_id and ta.year_id = yr
                    and ta.class_id = e.class_id and ta.section_id = e.section_id))
         )
    ),
    pays as (
      select b.fee_id,
             case when coalesce(nullif(p->>'method',''),'cash') = 'bank_transfer'
                  then coalesce(nullif(btrim(p->>'bank'),''), 'Bank transfer')
                  else coalesce(nullif(p->>'method',''),'cash') end as src,
             coalesce((p->>'amount')::numeric, 0) as amt,
             p->>'date' as d,
             coalesce(nullif(btrim(p->>'recordedBy'),''), '—') as rcv,
             p->>'id' as pid, p->>'reference' as ref
        from base b, lateral jsonb_array_elements(coalesce(b.payments, '[]'::jsonb)) p
    ),
    stat_set as (select * from base b where st is null or b.status = st),
    row_set  as (select * from stat_set s
                  where (mth is null
                     or exists (select 1 from pays p where p.fee_id = s.fee_id and p.src = mth))
                  and (rcv_f is null
                     or exists (select 1 from pays p where p.fee_id = s.fee_id and p.rcv = rcv_f)))
    select jsonb_build_object(
      'total', (select count(*) from row_set),
      'stats', jsonb_build_object(
        'records',     (select count(*) from stat_set),
        'students',    (select count(distinct student_id) from stat_set),
        'paid',        (select count(*) from stat_set where status = 'paid'),
        'partial',     (select count(*) from stat_set where status = 'partial'),
        'unpaid',      (select count(*) from stat_set where status = 'unpaid'),
        'billed',      coalesce((select sum(amount) from stat_set), 0),
        'collected',   coalesce((select sum(paid) from stat_set), 0),
        'outstanding', coalesce((select sum(greatest(amount - paid, 0)) from stat_set), 0)),
      'by_source', coalesce((
        select jsonb_agg(jsonb_build_object('src', x.src, 'count', x.c, 'total', x.t) order by x.t desc)
          from (select p.src, count(*) c, sum(p.amt) t
                  from pays p join stat_set s on s.fee_id = p.fee_id group by p.src) x), '[]'::jsonb),
      'receivers', coalesce((
        select jsonb_agg(jsonb_build_object('name', x.rcv, 'count', x.c, 'total', x.t) order by x.t desc)
          from (select p.rcv, count(*) c, sum(p.amt) t
                  from pays p join stat_set s on s.fee_id = p.fee_id group by p.rcv) x), '[]'::jsonb),
      'by_class', coalesce((
        select jsonb_agg(jsonb_build_object('id', x.class_id, 'name', x.class_name, 'records', x.n) order by x.lvl)
          from (select s.class_id, coalesce(s.class_name, 'No class') class_name, min(s.class_level) lvl, count(*) n
                  from stat_set s group by s.class_id, s.class_name) x), '[]'::jsonb),
      'rows', coalesce((
        select jsonb_agg(r.j order by r.ord)
          from (select row_number() over (order by lp.d desc nulls last, s.sname, s.label) ord,
                       jsonb_build_object(
                         'fee_id', s.fee_id, 'student_id', s.student_id, 'student_name', s.sname,
                         'reg_no', s.reg_no, 'class_name', s.class_name, 'label', s.label,
                         'amount', s.amount, 'paid', s.paid, 'remaining', greatest(s.amount - s.paid, 0),
                         'status', s.status, 'last_method', lp.src, 'last_date', lp.d, 'last_receiver', lp.rcv,
                         'payments', (select count(*) from pays p where p.fee_id = s.fee_id),
                         'pay_list', case when sid is null then null else coalesce((
                            select jsonb_agg(jsonb_build_object('id', p.pid, 'amount', p.amt, 'method', p.src, 'date', p.d, 'receiver', p.rcv, 'reference', p.ref) order by p.d desc nulls last)
                              from pays p where p.fee_id = s.fee_id), '[]'::jsonb) end) j
                  from row_set s
                  left join lateral (select p.src, p.d, p.rcv from pays p where p.fee_id = s.fee_id
                                      order by p.d desc nulls last limit 1) lp on true
                 order by ord
                 limit lim offset off_) r), '[]'::jsonb)
    )
  );
end $$;

grant execute on function public.get_fee_records(text, text, text, text, text, text, text, text, integer, integer) to authenticated;
