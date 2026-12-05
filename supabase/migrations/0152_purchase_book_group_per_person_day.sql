/* Purchase book — ONE slip per person per day.
   All library sales to the same student/family on the same day (Addis Ababa date) now go
   onto a single PB slip as extra lines, instead of one slip per book sale.
   - lines remember their sale (purchase_book_lines.library_tx_id)
   - slip payment status = loan if ANY sale is unpaid, else bank_transfer if any paid by bank, else cash_paid
   - voided slips are never reused: a later sale the same day opens a new slip
   - existing one-per-sale slips are merged (earliest slip number is kept). Idempotent. */

alter table public.purchase_book_lines
  add column if not exists library_tx_id uuid unique references public.library_transactions(id) on delete set null;
alter table public.purchase_books
  add column if not exists student_id text references public.students(id) on delete set null;
create index if not exists purchase_books_person_day_idx on public.purchase_books (student_id, slip_date) where student_id is not null;

/* recompute totals + payment status of an auto slip from its lines */
create or replace function public._pb_recalc(p_slip uuid) returns void
language plpgsql security definer set search_path = public as $$
declare st text;
begin
  select case when bool_or(public._pb_status(lt.fee_item_id) = 'loan') then 'loan'
              when bool_or(public._pb_status(lt.fee_item_id) = 'bank_transfer') then 'bank_transfer'
              else 'cash_paid' end
    into st
    from public.purchase_book_lines l
    join public.library_transactions lt on lt.id = l.library_tx_id
   where l.slip_id = p_slip;
  update public.purchase_books pb set
    item_count = greatest(1, (select count(*) from public.purchase_book_lines where slip_id = p_slip)),
    total_qty = (select coalesce(sum(qty), 0) from public.purchase_book_lines where slip_id = p_slip),
    total_additional = (select coalesce(sum(additional), 0) from public.purchase_book_lines where slip_id = p_slip),
    total_amount = (select coalesce(sum(line_total), 0) from public.purchase_book_lines where slip_id = p_slip),
    payment_status = coalesce(st, pb.payment_status)
   where pb.id = p_slip;
end $$;
revoke all on function public._pb_recalc(uuid) from public, anon, authenticated;

create or replace function public._pb_from_sale(p_tx uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  t public.library_transactions; b public.library_books; who text; seller text;
  d date; yr int; seq int; no text; pid uuid; pos int;
begin
  select slip_id into pid from public.purchase_book_lines where library_tx_id = p_tx;
  if pid is not null then return pid; end if;
  select * into t from public.library_transactions where id = p_tx;
  if t.id is null or t.kind <> 'purchase' or t.status <> 'purchased' then return null; end if;
  d := (coalesce(t.decided_at, t.created_at) at time zone 'Africa/Addis_Ababa')::date;
  perform pg_advisory_xact_lock(hashtext('pb:' || t.student_id || ':' || d::text));

  select * into b from public.library_books where id = t.book_id;

  select id into pid from public.purchase_books
   where student_id = t.student_id and slip_date = d and not voided
   order by created_at limit 1 for update;

  if pid is null then
    select nullif(btrim(concat_ws(' ', s.first_name, s.middle_name, s.last_name)), '') into who
      from public.students s where s.id = t.student_id;
    select coalesce(nullif(p.full_name, ''), p.username) into seller from public.profiles p where p.id = t.handled_by;
    yr := extract(year from d)::int;
    insert into public.purchase_book_counters (year, last) values (yr, 1)
      on conflict (year) do update set last = public.purchase_book_counters.last + 1 returning last into seq;
    no := 'PB-' || yr || '-' || lpad(seq::text, 4, '0');
    insert into public.purchase_books (slip_no, slip_date, requester_name, buyer_name, notes, item_count, total_qty,
                                       total_additional, total_amount, payment_status, created_by, student_id)
    values (no, d, left(coalesce(who, t.student_id), 120), left(seller, 120), 'Library book sale', 1, t.qty, 0, t.total,
            public._pb_status(t.fee_item_id), t.handled_by, t.student_id)
    returning id into pid;
  end if;

  select coalesce(max(position), 0) + 1 into pos from public.purchase_book_lines where slip_id = pid;
  insert into public.purchase_book_lines (slip_id, position, material, qty, unit_price, additional, line_total, library_tx_id)
  values (pid, pos, left(coalesce(b.title, 'Book'), 120), t.qty, t.unit_price, 0, t.total, t.id);
  perform public._pb_recalc(pid);
  return pid;
end $$;
revoke all on function public._pb_from_sale(uuid) from public, anon, authenticated;

/* when a fee is paid, refresh every open slip that holds a sale of that fee */
create or replace function public._pb_trg_fee() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in select distinct l.slip_id from public.library_transactions lt
             join public.purchase_book_lines l on l.library_tx_id = lt.id
             join public.purchase_books pb on pb.id = l.slip_id
            where lt.fee_item_id = new.id and not pb.voided loop
    perform public._pb_recalc(r.slip_id);
  end loop;
  return new;
end $$;

/* ---- merge existing one-per-sale slips ---- */
update public.purchase_book_lines l set library_tx_id = pb.library_tx_id
  from public.purchase_books pb
 where l.slip_id = pb.id and pb.library_tx_id is not null and l.library_tx_id is null;
update public.purchase_books pb set student_id = lt.student_id
  from public.library_transactions lt
 where pb.library_tx_id = lt.id and pb.student_id is null;

do $$ declare g record; keep uuid; r record; begin
  for g in select student_id, slip_date from public.purchase_books
            where student_id is not null and not voided
            group by student_id, slip_date having count(*) > 1 loop
    select id into keep from public.purchase_books
     where student_id = g.student_id and slip_date = g.slip_date and not voided
     order by slip_no limit 1;
    update public.purchase_book_lines set slip_id = keep
     where slip_id in (select id from public.purchase_books
                        where student_id = g.student_id and slip_date = g.slip_date and not voided and id <> keep);
    delete from public.purchase_books
     where student_id = g.student_id and slip_date = g.slip_date and not voided and id <> keep;
    with o as (select id, row_number() over (order by position, id) rn from public.purchase_book_lines where slip_id = keep)
      update public.purchase_book_lines l set position = o.rn from o where l.id = o.id;
    perform public._pb_recalc(keep);
  end loop;
end $$;

notify pgrst, 'reload schema';
