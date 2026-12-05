/* Purchase book — a copy of the Invoice (purchase slips) feature with its own
   tables, numbers (PB-YYYY-0001) and permissions, plus a PAYMENT STATUS on every
   entry: Cash Paid, Bank Transfer or Loan. Final form of 0127+0128+0129 in one file. */

/* Purchase book.

   When the owner buys materials on behalf of a teacher or staff member he
   lists them (name, count, unit price), prints a small slip, the requester
   signs / thumbprints it and takes it to the storekeeper for audit.

   - Every slip gets a unique, gapless number (PS-YYYY-0001) from a counter row
     that is locked while the number is taken.
   - Issued slips are never edited. A mistaken slip is VOIDED with a reason, so
     the printed paper can always be checked against the record.
   - Every issue / void is written to the audit log.
   - All access goes through SECURITY DEFINER functions; the tables have RLS
     enabled and no policies, so nothing is reachable directly.
   - purchase_books.view   = see and reprint saved slips
     purchase_books.manage = issue and void slips                              */

insert into public.permissions (id, name, description, category) values
  ('purchase_books.view',   'View purchase book entries',   'See and reprint saved purchase book entries.',                'Purchase book'),
  ('purchase_books.manage', 'Manage purchase book entries', 'Create, print and void purchase book entries for materials bought on behalf of staff.', 'Purchase book')
on conflict (id) do nothing;

insert into public.role_permissions (role_def_id, permission_id) values
  ('admin', 'purchase_books.view'),
  ('admin', 'purchase_books.manage')
on conflict do nothing;

create table if not exists public.purchase_book_counters (
  year int primary key,
  last int not null default 0
);
alter table public.purchase_book_counters enable row level security;

create table if not exists public.purchase_books (
  id             uuid primary key default gen_random_uuid(),
  slip_no        text not null unique,
  slip_date      date not null,
  requester_name text not null check (char_length(requester_name) between 1 and 120),
  buyer_name     text check (char_length(buyer_name) <= 120),
  notes          text check (char_length(notes) <= 300),
  item_count     int not null check (item_count > 0),
  total_qty      numeric(12,2) not null,
  total_amount   numeric(14,2) not null,
  voided         boolean not null default false,
  void_reason    text,
  voided_by      uuid references public.profiles(id) on delete set null,
  voided_at      timestamptz,
  created_by     uuid references public.profiles(id) on delete set null,
  created_at     timestamptz not null default now()
);
create index if not exists purchase_books_date_idx on public.purchase_books (slip_date desc, created_at desc);
alter table public.purchase_books enable row level security;

create table if not exists public.purchase_book_lines (
  id         uuid primary key default gen_random_uuid(),
  slip_id    uuid not null references public.purchase_books(id) on delete cascade,
  position   int not null,
  material   text not null check (char_length(material) between 1 and 120),
  qty        numeric(12,2) not null check (qty > 0),
  unit_price numeric(12,2) not null check (unit_price >= 0),
  line_total numeric(14,2) not null
);
create index if not exists purchase_book_lines_slip_idx on public.purchase_book_lines (slip_id, position);
alter table public.purchase_book_lines enable row level security;


alter table public.purchase_book_lines
  add column if not exists additional numeric(12,2) not null default 0 check (additional >= 0);
alter table public.purchase_books
  add column if not exists total_additional numeric(14,2) not null default 0,
  add column if not exists account_name text check (char_length(account_name) <= 120),
  add column if not exists account_no   text check (char_length(account_no) <= 60),
  add column if not exists payment_status text not null default 'cash_paid'
    check (payment_status in ('cash_paid','bank_transfer','loan'));

/* return type changes, so the old function has to go first */
drop function if exists public.get_purchase_books(date, date, text, boolean, int, int);

create or replace function public.get_purchase_books(
  p_from date default null, p_to date default null, p_search text default null,
  p_include_void boolean default false, p_limit int default 30, p_offset int default 0)
returns table (id uuid, slip_no text, slip_date date, requester_name text, buyer_name text, notes text,
               item_count int, total_qty numeric, total_additional numeric, total_amount numeric,
               account_name text, account_no text, payment_status text,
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
           ps.account_name, ps.account_no, ps.payment_status, ps.voided, ps.void_reason,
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

/* new signature (account fields), so drop the old one */
drop function if exists public.add_purchase_book(date, text, text, text, jsonb);

/* p_payload = {"lines":[{"material","qty","unit_price","additional"}, ...]} */
create or replace function public.add_purchase_book(
  p_date date, p_requester text, p_buyer text default null, p_notes text default null,
  p_payload jsonb default '{}'::jsonb, p_account_name text default null, p_account_no text default null,
  p_payment_status text default 'cash_paid')
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  yr int; seq int; no text; new_id uuid; ln jsonb; pos int := 0;
  m text; q numeric; up numeric; ad numeric;
  t_qty numeric := 0; t_add numeric := 0; t_amt numeric := 0;
begin
  if not public.has_perm('purchase_books.manage') then
    raise exception 'You do not have permission to manage purchase book entries.' using errcode = '42501';
  end if;
  if p_date is null then raise exception 'Choose the date of the slip.'; end if;
  if coalesce(p_payment_status, '') not in ('cash_paid','bank_transfer','loan') then raise exception 'Choose the payment status (Cash Paid, Bank Transfer or Loan).'; end if;
  if p_date > (now() at time zone 'Africa/Addis_Ababa')::date then raise exception 'The date cannot be in the future.'; end if;
  if nullif(btrim(coalesce(p_requester, '')), '') is null then raise exception 'Enter the name of the person who asked for the materials.'; end if;
  if jsonb_typeof(p_payload -> 'lines') is distinct from 'array' or jsonb_array_length(p_payload -> 'lines') = 0 then
    raise exception 'Add at least one material.';
  end if;
  if jsonb_array_length(p_payload -> 'lines') > 60 then raise exception 'A slip can have at most 60 materials.'; end if;

  /* validate and total first, so nothing is written (and no number is used) on a bad line */
  for ln in select * from jsonb_array_elements(p_payload -> 'lines') loop
    m := nullif(btrim(coalesce(ln ->> 'material', '')), '');
    q := (ln ->> 'qty')::numeric;
    up := (ln ->> 'unit_price')::numeric;
    ad := coalesce((ln ->> 'additional')::numeric, 0);
    if m is null then raise exception 'Every row needs a material name.'; end if;
    if q is null or q <= 0 then raise exception 'Quantity must be more than zero for "%".', m; end if;
    if up is null or up < 0 then raise exception 'Price is missing or invalid for "%".', m; end if;
    if ad < 0 then raise exception 'Additional payment cannot be negative for "%".', m; end if;
    t_qty := t_qty + q;
    t_add := t_add + round(ad, 2);
    t_amt := t_amt + round(q * up, 2) + round(ad, 2);
  end loop;

  yr := extract(year from (now() at time zone 'Africa/Addis_Ababa'))::int;
  insert into public.purchase_book_counters (year, last) values (yr, 1)
    on conflict (year) do update set last = public.purchase_book_counters.last + 1
    returning last into seq;
  no := 'PB-' || yr || '-' || lpad(seq::text, 4, '0');

  insert into public.purchase_books (slip_no, slip_date, requester_name, buyer_name, notes, item_count, total_qty,
                                     total_additional, total_amount, account_name, account_no, payment_status, created_by)
  values (no, p_date, btrim(p_requester), nullif(btrim(coalesce(p_buyer, '')), ''), nullif(btrim(coalesce(p_notes, '')), ''),
          jsonb_array_length(p_payload -> 'lines'), round(t_qty, 2), round(t_add, 2), round(t_amt, 2),
          nullif(btrim(coalesce(p_account_name, '')), ''), nullif(btrim(coalesce(p_account_no, '')), ''), p_payment_status, auth.uid())
  returning id into new_id;

  for ln in select * from jsonb_array_elements(p_payload -> 'lines') loop
    pos := pos + 1;
    q := (ln ->> 'qty')::numeric; up := (ln ->> 'unit_price')::numeric; ad := coalesce((ln ->> 'additional')::numeric, 0);
    insert into public.purchase_book_lines (slip_id, position, material, qty, unit_price, additional, line_total)
    values (new_id, pos, btrim(ln ->> 'material'), round(q, 2), round(up, 2), round(ad, 2), round(q * up, 2) + round(ad, 2));
  end loop;

  perform public.log_action('purchase_book.add', new_id::text, no || ' for ' || btrim(p_requester) || ' = ' || round(t_amt, 2));
  return jsonb_build_object('ok', true, 'id', new_id, 'slip_no', no);
end $$;

revoke all on function public.get_purchase_books(date, date, text, boolean, int, int) from public, anon;
revoke all on function public.add_purchase_book(date, text, text, text, jsonb, text, text, text) from public, anon;
grant execute on function public.get_purchase_books(date, date, text, boolean, int, int) to authenticated;
grant execute on function public.add_purchase_book(date, text, text, text, jsonb, text, text, text) to authenticated;

/* Purchase book — totals for the summary cards on the page (issued slips only). */
create or replace function public.get_purchase_book_summary()
returns jsonb language plpgsql stable security definer set search_path to 'public'
as $$
declare
  today date := (now() at time zone 'Africa/Addis_Ababa')::date;
  m0 date := date_trunc('month', today)::date;
  y0 date := date_trunc('year', today)::date;
  res jsonb;
begin
  if not public.has_perm('purchase_books.view') then
    raise exception 'You do not have permission to view purchase book entries.' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'month_count',     count(*) filter (where not voided and slip_date >= m0),
    'month_amount',    coalesce(sum(total_amount) filter (where not voided and slip_date >= m0), 0),
    'year_count',      count(*) filter (where not voided and slip_date >= y0),
    'year_amount',     coalesce(sum(total_amount) filter (where not voided and slip_date >= y0), 0),
    'year_additional', coalesce(sum(total_additional) filter (where not voided and slip_date >= y0), 0),
    'year_loan_amount', coalesce(sum(total_amount) filter (where not voided and slip_date >= y0 and payment_status = 'loan'), 0),
    'year_loan_count',  count(*) filter (where not voided and slip_date >= y0 and payment_status = 'loan'),
    'year_voided',     count(*) filter (where voided and slip_date >= y0)
  ) into res
  from public.purchase_books;

  return res || coalesce((
    select jsonb_build_object('top_requester', requester_name, 'top_requester_amount', amt)
    from (select min(requester_name) as requester_name, sum(total_amount) as amt
          from public.purchase_books
          where not voided and slip_date >= y0
          group by lower(btrim(requester_name))
          order by sum(total_amount) desc limit 1) t), '{}'::jsonb);
end $$;

revoke all on function public.get_purchase_book_summary() from public, anon;
grant execute on function public.get_purchase_book_summary() to authenticated;

/* void (never delete) */
create or replace function public.void_purchase_book(p_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare old public.purchase_books;
begin
  if not public.has_perm('purchase_books.manage') then
    raise exception 'You do not have permission to manage purchase book entries.' using errcode = '42501';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a short reason for voiding this entry.'; end if;
  select * into old from public.purchase_books where id = p_id for update;
  if not found then raise exception 'That entry no longer exists.'; end if;
  if old.voided then raise exception 'This entry is already voided.'; end if;

  update public.purchase_books
     set voided = true, void_reason = btrim(p_reason), voided_by = auth.uid(), voided_at = now()
   where id = p_id;

  perform public.log_action('purchase_book.void', p_id::text, old.slip_no || ' — ' || btrim(p_reason));
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.void_purchase_book(uuid, text) from public, anon;
grant execute on function public.void_purchase_book(uuid, text) to authenticated;
