/* Library sales prepare their slip automatically.
   Whenever a library_transactions row becomes a 'purchase'/'purchased' (admin sells a book,
   sells books to a family, or approves a family's buy request) a Purchase book entry is
   created by trigger: one slip per sale (all books sold in the same database transaction to
   the same student share one slip). Payment status follows the book fee: unpaid = Loan,
   paid in cash = Cash Paid, paid by bank transfer = Bank Transfer, and it updates itself when
   the fee is paid later in Fees. Slips are marked source = 'library'. */

alter table public.purchase_books
  add column if not exists source text not null default 'manual' check (source in ('manual','library')),
  add column if not exists library_student_id text,
  add column if not exists sale_txid bigint,
  add column if not exists fee_item_ids text[] not null default '{}';
create index if not exists purchase_books_fee_items_idx on public.purchase_books using gin (fee_item_ids);
create index if not exists purchase_books_sale_idx on public.purchase_books (sale_txid, library_student_id) where source = 'library';

create or replace function public._purchase_book_refresh_status(p_slip uuid)
returns void language plpgsql security definer set search_path to 'public'
as $$
declare ids text[]; unpaid boolean; bank boolean; st text;
begin
  select fee_item_ids into ids from public.purchase_books where id = p_slip and source = 'library';
  if ids is null or cardinality(ids) = 0 then return; end if;
  select bool_or(f.paid < f.amount),
         bool_or(exists (select 1 from jsonb_array_elements(coalesce(f.payments, '[]'::jsonb)) p where p ->> 'method' = 'bank_transfer'))
    into unpaid, bank
    from public.fee_items f where f.id = any (ids);
  st := case when coalesce(unpaid, false) then 'loan'
             when coalesce(bank, false) then 'bank_transfer'
             else 'cash_paid' end;
  update public.purchase_books set payment_status = st where id = p_slip and payment_status is distinct from st;
end $$;

create or replace function public._purchase_book_from_library_sale()
returns trigger language plpgsql security definer set search_path to 'public'
as $$
declare
  s public.students; b public.library_books; slip public.purchase_books;
  nm text; pos int; tx bigint := txid_current(); yr int; seq int; no text;
begin
  if new.kind <> 'purchase' or new.status <> 'purchased' then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'purchased' then return new; end if;

  select * into b from public.library_books where id = new.book_id;
  select * into s from public.students where id = new.student_id;
  if b.id is null or s.id is null then return new; end if;
  nm := left(btrim(concat_ws(' ', s.first_name, s.middle_name, s.last_name)), 120);

  select * into slip from public.purchase_books
   where source = 'library' and sale_txid = tx and library_student_id = new.student_id and not voided
   limit 1 for update;

  if slip.id is null then
    yr := extract(year from (now() at time zone 'Africa/Addis_Ababa'))::int;
    insert into public.purchase_book_counters (year, last) values (yr, 1)
      on conflict (year) do update set last = public.purchase_book_counters.last + 1
      returning last into seq;
    no := 'PB-' || yr || '-' || lpad(seq::text, 4, '0');
    insert into public.purchase_books (slip_no, slip_date, requester_name, buyer_name, notes, item_count, total_qty,
                                       total_additional, total_amount, payment_status, source, library_student_id,
                                       sale_txid, fee_item_ids, created_by)
    values (no, (now() at time zone 'Africa/Addis_Ababa')::date, nm, null, 'Library book sale', 1, new.qty, 0, new.total,
            'cash_paid', 'library', new.student_id, tx,
            case when new.fee_item_id is null then '{}'::text[] else array[new.fee_item_id] end,
            coalesce(new.handled_by, auth.uid()))
    returning * into slip;
  else
    update public.purchase_books
       set item_count = item_count + 1, total_qty = total_qty + new.qty, total_amount = total_amount + new.total,
           fee_item_ids = case when new.fee_item_id is null then fee_item_ids else fee_item_ids || new.fee_item_id end
     where id = slip.id;
  end if;

  select coalesce(max(position), 0) + 1 into pos from public.purchase_book_lines where slip_id = slip.id;
  insert into public.purchase_book_lines (slip_id, position, material, qty, unit_price, additional, line_total)
  values (slip.id, pos, left(b.title, 120), new.qty, new.unit_price, 0, new.total);

  perform public._purchase_book_refresh_status(slip.id);
  return new;
exception when others then
  raise warning 'purchase book slip for library sale % failed: %', new.id, sqlerrm;   -- never block the sale
  return new;
end $$;

drop trigger if exists trg_purchase_book_from_library_sale on public.library_transactions;
create trigger trg_purchase_book_from_library_sale
  after insert or update of status on public.library_transactions
  for each row execute function public._purchase_book_from_library_sale();

create or replace function public._purchase_book_on_fee_change()
returns trigger language plpgsql security definer set search_path to 'public'
as $$
declare r record;
begin
  if new.paid is distinct from old.paid or new.payments is distinct from old.payments or new.amount is distinct from old.amount then
    for r in select id from public.purchase_books where source = 'library' and fee_item_ids @> array[new.id] loop
      perform public._purchase_book_refresh_status(r.id);
    end loop;
  end if;
  return new;
exception when others then
  raise warning 'purchase book status sync for fee % failed: %', new.id, sqlerrm;   -- never block a payment
  return new;
end $$;

drop trigger if exists trg_purchase_book_on_fee_change on public.fee_items;
create trigger trg_purchase_book_on_fee_change
  after update of paid, payments, amount on public.fee_items
  for each row execute function public._purchase_book_on_fee_change();

revoke all on function public._purchase_book_refresh_status(uuid) from public, anon, authenticated;
revoke all on function public._purchase_book_from_library_sale() from public, anon, authenticated;
revoke all on function public._purchase_book_on_fee_change() from public, anon, authenticated;

/* list also returns where the slip came from */
drop function if exists public.get_purchase_books(date, date, text, boolean, int, int);
create or replace function public.get_purchase_books(
  p_from date default null, p_to date default null, p_search text default null,
  p_include_void boolean default false, p_limit int default 30, p_offset int default 0)
returns table (id uuid, slip_no text, slip_date date, requester_name text, buyer_name text, notes text,
               item_count int, total_qty numeric, total_additional numeric, total_amount numeric,
               account_name text, account_no text, payment_status text, source text,
               voided boolean, void_reason text, recorded_by text, created_at timestamptz, lines jsonb)
language plpgsql stable security definer set search_path to 'public'
as $$
declare s text := lower(nullif(btrim(coalesce(p_search, '')), ''));
begin
  if not public.has_perm('purchase_books.view') then
    raise exception 'You do not have permission to view purchase book entries.' using errcode = '42501';
  end if;
  return query
    select ps.id, ps.slip_no, ps.slip_date, ps.requester_name, ps.buyer_name, ps.notes,
           ps.item_count, ps.total_qty, ps.total_additional, ps.total_amount,
           ps.account_name, ps.account_no, ps.payment_status, ps.source, ps.voided, ps.void_reason,
           coalesce(nullif(p.full_name, ''), p.username), ps.created_at,
           coalesce((select jsonb_agg(jsonb_build_object('material', l.material, 'qty', l.qty,
                                      'unit_price', l.unit_price, 'additional', l.additional,
                                      'line_total', l.line_total) order by l.position)
                     from public.purchase_book_lines l where l.slip_id = ps.id), '[]'::jsonb)
    from public.purchase_books ps
    left join public.profiles p on p.id = ps.created_by
    where (p_from is null or ps.slip_date >= p_from)
      and (p_to is null or ps.slip_date <= p_to)
      and (p_include_void or not ps.voided)
      and (s is null or position(s in lower(ps.slip_no)) > 0
                     or position(s in lower(ps.requester_name)) > 0
                     or position(s in lower(coalesce(ps.buyer_name, ''))) > 0)
    order by ps.slip_date desc, ps.created_at desc
    limit greatest(1, least(coalesce(p_limit, 30), 100)) offset greatest(0, coalesce(p_offset, 0));
end $$;
revoke all on function public.get_purchase_books(date, date, text, boolean, int, int) from public, anon;
grant execute on function public.get_purchase_books(date, date, text, boolean, int, int) to authenticated;
