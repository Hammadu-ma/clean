/* Purchase book — slips are now made AUTOMATICALLY from book sales.
   Every library purchase (librarian sells to a family, or a family request is approved)
   gets a PB-YYYY-NNNN entry with the book lines and a payment status:
     fee fully paid in cash -> cash_paid, paid by bank -> bank_transfer, unpaid -> loan.
   When the family later pays the fee, the entry flips to paid by itself.
   Also back-fills the sales that already exist. Idempotent (one entry per sale). */

alter table public.purchase_books
  add column if not exists library_tx_id uuid unique references public.library_transactions(id) on delete set null;
create index if not exists library_tx_fee_idx on public.library_transactions (fee_item_id) where fee_item_id is not null;

create or replace function public._pb_status(p_fee_id text) returns text
language plpgsql stable security definer set search_path = public as $$
declare f public.fee_items; m text;
begin
  if p_fee_id is null then return 'loan'; end if;
  select * into f from public.fee_items where id = p_fee_id;
  if f.id is null or coalesce(f.paid, 0) < f.amount or f.amount <= 0 then return 'loan'; end if;
  select lower(coalesce(e->>'method', 'cash')) into m
    from jsonb_array_elements(coalesce(f.payments, '[]'::jsonb)) e order by e->>'date' desc limit 1;
  return case when coalesce(m, 'cash') = 'cash' then 'cash_paid' else 'bank_transfer' end;
end $$;
revoke all on function public._pb_status(text) from public, anon, authenticated;

create or replace function public._pb_from_sale(p_tx uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  t public.library_transactions; b public.library_books; who text; seller text;
  d date; yr int; seq int; no text; pid uuid;
begin
  select id into pid from public.purchase_books where library_tx_id = p_tx;
  if pid is not null then return pid; end if;
  select * into t from public.library_transactions where id = p_tx;
  if t.id is null or t.kind <> 'purchase' or t.status <> 'purchased' then return null; end if;
  select * into b from public.library_books where id = t.book_id;
  select nullif(btrim(concat_ws(' ', s.first_name, s.middle_name, s.last_name)), '') into who
    from public.students s where s.id = t.student_id;
  select coalesce(nullif(p.full_name, ''), p.username) into seller from public.profiles p where p.id = t.handled_by;
  d := (coalesce(t.decided_at, t.created_at) at time zone 'Africa/Addis_Ababa')::date;
  yr := extract(year from d)::int;
  insert into public.purchase_book_counters (year, last) values (yr, 1)
    on conflict (year) do update set last = public.purchase_book_counters.last + 1 returning last into seq;
  no := 'PB-' || yr || '-' || lpad(seq::text, 4, '0');
  insert into public.purchase_books (slip_no, slip_date, requester_name, buyer_name, notes, item_count, total_qty,
                                     total_additional, total_amount, payment_status, created_by, library_tx_id)
  values (no, d, left(coalesce(who, t.student_id), 120), left(seller, 120), 'Library book sale', 1, t.qty, 0, t.total,
          public._pb_status(t.fee_item_id), t.handled_by, t.id)
  returning id into pid;
  insert into public.purchase_book_lines (slip_id, position, material, qty, unit_price, additional, line_total)
  values (pid, 1, left(coalesce(b.title, 'Book'), 120), t.qty, t.unit_price, 0, t.total);
  return pid;
end $$;
revoke all on function public._pb_from_sale(uuid) from public, anon, authenticated;

create or replace function public._pb_trg_sale() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.kind = 'purchase' and new.status = 'purchased' then perform public._pb_from_sale(new.id); end if;
  return new;
end $$;
drop trigger if exists pb_sale_ins on public.library_transactions;
create trigger pb_sale_ins after insert on public.library_transactions
  for each row when (new.kind = 'purchase' and new.status = 'purchased') execute function public._pb_trg_sale();
drop trigger if exists pb_sale_upd on public.library_transactions;
create trigger pb_sale_upd after update of status on public.library_transactions
  for each row when (new.kind = 'purchase' and new.status = 'purchased' and old.status is distinct from new.status)
  execute function public._pb_trg_sale();

create or replace function public._pb_trg_fee() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.purchase_books pb set payment_status = public._pb_status(new.id)
   from public.library_transactions lt
   where lt.fee_item_id = new.id and pb.library_tx_id = lt.id and not pb.voided
     and pb.payment_status is distinct from public._pb_status(new.id);
  return new;
end $$;
drop trigger if exists pb_fee_sync on public.fee_items;
create trigger pb_fee_sync after update of paid, payments on public.fee_items
  for each row when (old.paid is distinct from new.paid or old.payments is distinct from new.payments)
  execute function public._pb_trg_fee();

/* back-fill existing sales, oldest first so numbers follow the dates */
do $$ declare r record; begin
  for r in select id from public.library_transactions where kind = 'purchase' and status = 'purchased'
           order by coalesce(decided_at, created_at) loop
    perform public._pb_from_sale(r.id);
  end loop;
end $$;

notify pgrst, 'reload schema';
