/* ---------------------------------------------------------------------
   0155 — Library: additional fee, amount paid (part payment) and slip Paid / Remaining.
   Builds on the library cart (library_checkout / library_review_order) WITHOUT replacing them:
   * library_transactions.additional (extra fee, admin sales) and .amount_paid (paid up front).
   * library_sell_many        — admin cart sale to ONE student: books + additional fee, amount paid
                                (the rest goes to Fees as a loan). Atomic.
   * library_checkout_paid    — family checkout: calls library_checkout, then records the amount
                                the family actually transferred (can be less than the total).
   * library_review_order_paid— approves/declines the order via library_review_order, then settles
                                the declared amount (bank transfer) instead of the whole fee.
   * library_order_amounts    — total / paid / remaining of an order, for the reviewer.
   * Purchase book slips      — lines carry additional + paid; get_purchase_books returns 'paid'
                                per line (remaining = line_total - paid).
   Idempotent. Needs 0090-0154.
   --------------------------------------------------------------------- */

alter table public.library_transactions
  add column if not exists additional  numeric(12,2) not null default 0 check (additional >= 0),
  add column if not exists amount_paid numeric(12,2) check (amount_paid is null or amount_paid >= 0);
alter table public.purchase_book_lines add column if not exists paid numeric(14,2) not null default 0;

/* part / full payment on a fee, recorded as a payment (method 'cash' or 'bank') */
create or replace function public._library_pay(p_fee_item_id text, p_amount numeric, p_method text default 'cash',
                                               p_bank text default null, p_ref text default null)
returns void language plpgsql security definer set search_path = public as $$
declare f public.fee_items; recorder text; amt numeric;
begin
  if p_fee_item_id is null or coalesce(p_amount, 0) <= 0 then return; end if;
  select * into f from public.fee_items where id = p_fee_item_id for update;
  if f.id is null then return; end if;
  amt := least(p_amount, f.amount - f.paid);
  if amt <= 0 then return; end if;
  select full_name into recorder from public.profiles where id = auth.uid();
  update public.fee_items
     set paid = f.paid + amt,
         payments = coalesce(payments, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
           'id', 'pay-' || replace(gen_random_uuid()::text, '-', ''),
           'amount', amt, 'method', coalesce(p_method, 'cash'), 'reference', p_ref, 'bank', p_bank,
           'date', to_char(now(), 'YYYY-MM-DD'), 'recordedBy', recorder))
   where id = f.id;
end $$;
revoke all on function public._library_pay(text,numeric,text,text,text) from public, anon, authenticated;

/* one admin sale line: stock -1, fee (price + additional), pay part/all up front */
create or replace function public._library_sell(p_book_id uuid, p_student_id text, p_qty int, p_additional numeric,
                                                p_pay numeric, p_note text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b public.library_books; q int := greatest(coalesce(p_qty, 1), 1); ad numeric := greatest(coalesce(p_additional, 0), 0);
        due numeric; fid text; t uuid; pay numeric := greatest(coalesce(p_pay, 0), 0);
begin
  if q > 100 then raise exception 'quantity too large'; end if;
  if not exists (select 1 from public.students s where s.id = p_student_id) then raise exception 'unknown student'; end if;
  select * into b from public.library_books where id = p_book_id for update;
  if b.id is null then raise exception 'book not found'; end if;
  if b.copies_available < q then raise exception '“%”: not enough copies (% available, % requested)', b.title, b.copies_available, q; end if;
  due := b.price * q + ad;
  update public.library_books set copies_available = copies_available - q, updated_at = now() where id = b.id;
  fid := public._library_fee(p_student_id, 'Book: ' || b.title || case when q > 1 then ' ×' || q else '' end, due);
  if fid is not null and pay > 0 then perform public._library_pay(fid, least(pay, due), 'cash'); end if;
  insert into public.library_transactions (book_id, student_id, kind, status, qty, unit_price, total, additional, amount_paid,
                                           fee_item_id, requested_by, handled_by, admin_note, decided_at, pay_mode)
  values (b.id, p_student_id, 'purchase', 'purchased', q, b.price, b.price * q, ad, least(pay, due),
          fid, auth.uid(), auth.uid(), nullif(btrim(p_note), ''), now(), case when least(pay, due) >= due then 'cash' else 'loan' end)
  returning id into t;
  perform public.log_action('library.transfer.purchase', t::text, b.title || ' → ' || p_student_id);
  perform public._library_notify_student(p_student_id, 'Book sold to you',
    b.title || case when least(pay, due) >= due then ' — paid, thank you.' when pay > 0 then ' — part paid, the balance is in Fees.' else ' — fee added, please pay from Fees.' end);
  return jsonb_build_object('id', t, 'feeItemId', fid, 'due', due, 'paid', least(pay, due));
end $$;
revoke all on function public._library_sell(uuid,text,int,numeric,numeric,text) from public, anon, authenticated;


create or replace function public.library_sell_many(
  p_student_id text, p_payload jsonb, p_amount_paid numeric default 0, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare it jsonb; b public.library_books; q int; ad numeric; due numeric; grand numeric := 0; rem numeric; pay numeric;
        cnt int := 0; fees int := 0; paidSum numeric := 0; r jsonb;
begin
  perform public._library_manage();
  if jsonb_typeof(p_payload->'items') <> 'array' or jsonb_array_length(p_payload->'items') = 0 then raise exception 'choose at least one book'; end if;
  if jsonb_array_length(p_payload->'items') > 40 then raise exception 'too many books at once (max 40)'; end if;
  for it in select * from jsonb_array_elements(p_payload->'items') loop
    select * into b from public.library_books where id = (it->>'bookId')::uuid and status = 'active';
    if b.id is null then raise exception 'a book in the cart is no longer available'; end if;
    grand := grand + b.price * greatest(coalesce((it->>'qty')::int, 1), 1) + greatest(coalesce((it->>'additional')::numeric, 0), 0);
  end loop;
  rem := greatest(coalesce(p_amount_paid, 0), 0);
  if rem > grand then raise exception 'the amount paid (%) is more than the total (%)', rem, grand; end if;
  for it in select * from jsonb_array_elements(p_payload->'items') loop
    select * into b from public.library_books where id = (it->>'bookId')::uuid;
    q := greatest(coalesce((it->>'qty')::int, 1), 1);
    ad := greatest(coalesce((it->>'additional')::numeric, 0), 0);
    due := b.price * q + ad; pay := least(rem, due); rem := rem - pay;
    r := public._library_sell(b.id, p_student_id, q, ad, pay, p_note);
    cnt := cnt + 1; if r->>'feeItemId' is not null then fees := fees + 1; end if;
    paidSum := paidSum + coalesce((r->>'paid')::numeric, 0);
  end loop;
  return jsonb_build_object('books', cnt, 'fees', fees, 'total', grand, 'paid', paidSum, 'remaining', grand - paidSum);
end $$;

/* family checkout + the amount actually transferred (null = the whole total) */
create or replace function public.library_checkout_paid(
  p_student_id text, p_pay_mode text, p_payload jsonb, p_note text default null,
  p_bank_account_id text default null, p_bank_name text default null, p_reference text default null,
  p_receipt_path text default null, p_receipt_name text default null, p_amount_paid numeric default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb; total numeric; rem numeric; t record; pay numeric; oid text;
begin
  execute format('select public.library_checkout(p_student_id => %L, p_pay_mode => %L, p_payload => %L::jsonb, p_note => %L, p_bank_account_id => %L, p_bank_name => %L, p_reference => %L, p_receipt_path => %L, p_receipt_name => %L)',
                 p_student_id, p_pay_mode, p_payload::text, p_note, p_bank_account_id, p_bank_name, p_reference, p_receipt_path, p_receipt_name) into r;
  if p_pay_mode = 'cash' and p_amount_paid is not null then
    total := coalesce((r->>'total')::numeric, 0);
    if p_amount_paid <= 0 then raise exception 'enter the amount you paid'; end if;
    if p_amount_paid > total then raise exception 'the amount paid (%) is more than the order total (%)', p_amount_paid, total; end if;
    rem := p_amount_paid; oid := r->>'orderId';
    for t in select x.id, x.total from public.library_transactions x
              where x.status = 'requested' and x.student_id = p_student_id and x.requested_by = auth.uid()
                and ((oid is not null and to_jsonb(x)->>'order_id' = oid) or x.created_at = now())
              order by x.id loop
      pay := least(rem, t.total); rem := rem - pay;
      update public.library_transactions set amount_paid = pay where id = t.id;
    end loop;
  end if;
  return r || jsonb_build_object('amountPaid', p_amount_paid);
end $$;

/* approve / decline a whole order; on approve the declared amount (not the whole fee) is settled */
create or replace function public.library_review_order_paid(
  p_order_id text, p_decision text, p_note text default null, p_paid boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare res jsonb; ids uuid[]; i uuid; t public.library_transactions; due numeric;
begin
  perform public._library_manage();
  ids := array(select x.id from public.library_transactions x where to_jsonb(x)->>'order_id' = p_order_id and x.status = 'requested' order by x.id);
  execute format('select public.library_review_order(p_order_id => %L, p_decision => %L, p_note => %L, p_paid => false)', p_order_id, p_decision, p_note) into res;
  if p_decision = 'approve' and coalesce(p_paid, false) then
    foreach i in array ids loop
      select * into t from public.library_transactions where id = i;
      if t.fee_item_id is null then continue; end if;
      due := t.total + t.additional;
      perform public._library_pay(t.fee_item_id, least(coalesce(t.amount_paid, due), due), 'bank',
                                  to_jsonb(t)->>'bank_name', to_jsonb(t)->>'reference');
    end loop;
  end if;
  return res;
end $$;

create or replace function public.library_order_amounts(p_order_id text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare tot numeric; pd numeric;
begin
  perform public._library_manage();
  select coalesce(sum(x.total + x.additional), 0),
         coalesce(sum(case when x.pay_mode = 'loan' then 0 else coalesce(x.amount_paid, x.total + x.additional) end), 0)
    into tot, pd from public.library_transactions x where to_jsonb(x)->>'order_id' = p_order_id;
  return jsonb_build_object('total', tot, 'paid', pd, 'remaining', greatest(tot - pd, 0));
end $$;

create or replace function public._pb_recalc(p_slip uuid) returns void
language plpgsql security definer set search_path = public as $$
declare st text;
begin
  update public.purchase_book_lines l set paid = least(coalesce(f.paid, 0), l.line_total)
    from public.library_transactions lt
    left join public.fee_items f on f.id = lt.fee_item_id
   where lt.id = l.library_tx_id and l.slip_id = p_slip;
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
create or replace function public._pb_from_sale(p_tx uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  t public.library_transactions; b public.library_books; who text; seller text;
  d date; yr int; seq int; no text; pid uuid; pos int; gd int;
begin
  select slip_id into pid from public.purchase_book_lines where library_tx_id = p_tx;
  if pid is not null then return pid; end if;
  select * into t from public.library_transactions where id = p_tx;
  if t.id is null or t.kind <> 'purchase' or t.status <> 'purchased' then return null; end if;
  d := (coalesce(t.decided_at, t.created_at) at time zone 'Africa/Addis_Ababa')::date;
  perform pg_advisory_xact_lock(hashtext('pb:' || t.student_id || ':' || d::text));

  select * into b from public.library_books where id = t.book_id;
  select group_days into gd from public.purchase_book_settings where id;
  gd := coalesce(gd, 1);

  /* group_days = N: join this person's open slip whose date is within the last N days (1 = same day, 0 = never group) */
  if gd > 0 then
    select id into pid from public.purchase_books
     where student_id = t.student_id and not voided
       and slip_date between d - (gd - 1) and d
     order by slip_date desc, created_at limit 1 for update;
  end if;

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
    values (no, d, left(coalesce(who, t.student_id), 120), left(seller, 120), 'Library book sale', 1, t.qty, t.additional, t.total + t.additional,
            public._pb_status(t.fee_item_id), t.handled_by, t.student_id)
    returning id into pid;
  end if;

  select coalesce(max(position), 0) + 1 into pos from public.purchase_book_lines where slip_id = pid;
  insert into public.purchase_book_lines (slip_id, position, material, qty, unit_price, additional, line_total, library_tx_id)
  values (pid, pos, left(coalesce(b.title, 'Book'), 120), t.qty, t.unit_price, t.additional, t.total + t.additional, t.id);
  perform public._pb_recalc(pid);
  return pid;
end $$;



update public.purchase_book_lines l set paid = least(coalesce(f.paid, 0), l.line_total)
  from public.library_transactions lt
  left join public.fee_items f on f.id = lt.fee_item_id
 where lt.id = l.library_tx_id;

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
                                      'line_total', l.line_total,
                                      'paid', case when l.library_tx_id is null then case when ps.payment_status = 'loan' then 0 else l.line_total end else least(l.paid, l.line_total) end) order by l.position)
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

do $$ declare f text; begin
  foreach f in array array[
    'library_sell_many(text,jsonb,numeric,text)',
    'library_checkout_paid(text,text,jsonb,text,text,text,text,text,text,numeric)',
    'library_review_order_paid(text,text,text,boolean)',
    'library_order_amounts(text)']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
