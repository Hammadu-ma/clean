/* Purchase slips — new printed layout (school letterhead, payment description, account details).

   - Each material line can carry an ADDITIONAL PAYMENT (transport, delivery, ...).
     line_total = qty × unit_price + additional; the slip total includes it.
   - A slip can show the ACCOUNT NAME / ACCOUNT NO. the money is paid into.
   Old slips keep working: additional defaults to 0, account fields are optional. */

alter table public.purchase_slip_lines
  add column if not exists additional numeric(12,2) not null default 0 check (additional >= 0);

alter table public.purchase_slips
  add column if not exists total_additional numeric(14,2) not null default 0,
  add column if not exists account_name text check (char_length(account_name) <= 120),
  add column if not exists account_no   text check (char_length(account_no) <= 60);

/* return type changes, so the old function has to go first */
drop function if exists public.get_purchase_slips(date, date, text, boolean, int, int);

create or replace function public.get_purchase_slips(
  p_from date default null, p_to date default null, p_search text default null,
  p_include_void boolean default false, p_limit int default 30, p_offset int default 0)
returns table (id uuid, slip_no text, slip_date date, requester_name text, buyer_name text, notes text,
               item_count int, total_qty numeric, total_additional numeric, total_amount numeric,
               account_name text, account_no text,
               voided boolean, void_reason text, recorded_by text, created_at timestamptz, lines jsonb)
language plpgsql stable security definer set search_path to 'public'
as $$
declare s text := lower(nullif(btrim(coalesce(p_search, '')), ''));
begin
  if not public.has_perm('purchase_slips.view') then
    raise exception 'You do not have permission to view purchase slips.' using errcode = '42501';
  end if;
  return query
    select ps.id, ps.slip_no, ps.slip_date, ps.requester_name, ps.buyer_name, ps.notes,
           ps.item_count, ps.total_qty, ps.total_additional, ps.total_amount,
           ps.account_name, ps.account_no, ps.voided, ps.void_reason,
           coalesce(nullif(p.full_name, ''), p.username), ps.created_at,
           coalesce((select jsonb_agg(jsonb_build_object('material', l.material, 'qty', l.qty,
                                      'unit_price', l.unit_price, 'additional', l.additional,
                                      'line_total', l.line_total) order by l.position)
                     from public.purchase_slip_lines l where l.slip_id = ps.id), '[]'::jsonb)
    from public.purchase_slips ps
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
drop function if exists public.add_purchase_slip(date, text, text, text, jsonb);

/* p_payload = {"lines":[{"material","qty","unit_price","additional"}, ...]} */
create or replace function public.add_purchase_slip(
  p_date date, p_requester text, p_buyer text default null, p_notes text default null,
  p_payload jsonb default '{}'::jsonb, p_account_name text default null, p_account_no text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  yr int; seq int; no text; new_id uuid; ln jsonb; pos int := 0;
  m text; q numeric; up numeric; ad numeric;
  t_qty numeric := 0; t_add numeric := 0; t_amt numeric := 0;
begin
  if not public.has_perm('purchase_slips.manage') then
    raise exception 'You do not have permission to manage purchase slips.' using errcode = '42501';
  end if;
  if p_date is null then raise exception 'Choose the date of the slip.'; end if;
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
  insert into public.purchase_slip_counters (year, last) values (yr, 1)
    on conflict (year) do update set last = public.purchase_slip_counters.last + 1
    returning last into seq;
  no := 'PS-' || yr || '-' || lpad(seq::text, 4, '0');

  insert into public.purchase_slips (slip_no, slip_date, requester_name, buyer_name, notes, item_count, total_qty,
                                     total_additional, total_amount, account_name, account_no, created_by)
  values (no, p_date, btrim(p_requester), nullif(btrim(coalesce(p_buyer, '')), ''), nullif(btrim(coalesce(p_notes, '')), ''),
          jsonb_array_length(p_payload -> 'lines'), round(t_qty, 2), round(t_add, 2), round(t_amt, 2),
          nullif(btrim(coalesce(p_account_name, '')), ''), nullif(btrim(coalesce(p_account_no, '')), ''), auth.uid())
  returning id into new_id;

  for ln in select * from jsonb_array_elements(p_payload -> 'lines') loop
    pos := pos + 1;
    q := (ln ->> 'qty')::numeric; up := (ln ->> 'unit_price')::numeric; ad := coalesce((ln ->> 'additional')::numeric, 0);
    insert into public.purchase_slip_lines (slip_id, position, material, qty, unit_price, additional, line_total)
    values (new_id, pos, btrim(ln ->> 'material'), round(q, 2), round(up, 2), round(ad, 2), round(q * up, 2) + round(ad, 2));
  end loop;

  perform public.log_action('purchase_slip.add', new_id::text, no || ' for ' || btrim(p_requester) || ' = ' || round(t_amt, 2));
  return jsonb_build_object('ok', true, 'id', new_id, 'slip_no', no);
end $$;

revoke all on function public.get_purchase_slips(date, date, text, boolean, int, int) from public, anon;
revoke all on function public.add_purchase_slip(date, text, text, text, jsonb, text, text) from public, anon;
grant execute on function public.get_purchase_slips(date, date, text, boolean, int, int) to authenticated;
grant execute on function public.add_purchase_slip(date, text, text, text, jsonb, text, text) to authenticated;
