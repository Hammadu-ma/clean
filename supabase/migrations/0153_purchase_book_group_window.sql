/* Purchase book — make the grouping window configurable.
   purchase_book_settings.group_days = how many days of one person's library purchases go onto ONE slip:
     0 = no grouping (one slip per sale), 1 = same day (default), 2..31 = a rolling window that starts on the
     slip's date. Changing it affects NEW sales only; existing slips are not re-merged. */

create table if not exists public.purchase_book_settings (
  id boolean primary key default true check (id),
  group_days int not null default 1 check (group_days between 0 and 31),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.purchase_book_settings enable row level security;
insert into public.purchase_book_settings (id) values (true) on conflict do nothing;

create or replace function public.get_purchase_book_settings() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.has_perm('purchase_books.view') then
    raise exception 'You do not have permission to view purchase book entries.' using errcode = '42501';
  end if;
  return (select jsonb_build_object('group_days', group_days) from public.purchase_book_settings where id);
end $$;

create or replace function public.set_purchase_book_settings(p_group_days int) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.has_perm('purchase_books.manage') then
    raise exception 'You do not have permission to manage purchase book entries.' using errcode = '42501';
  end if;
  if p_group_days is null or p_group_days < 0 or p_group_days > 31 then
    raise exception 'Grouping must be between 0 (off) and 31 days.';
  end if;
  update public.purchase_book_settings set group_days = p_group_days, updated_by = auth.uid(), updated_at = now() where id;
  perform public.log_action('purchase_book.settings', 'group_days', p_group_days::text);
  return jsonb_build_object('ok', true, 'group_days', p_group_days);
end $$;

revoke all on function public.get_purchase_book_settings() from public, anon;
revoke all on function public.set_purchase_book_settings(int) from public, anon;
grant execute on function public.get_purchase_book_settings() to authenticated;
grant execute on function public.set_purchase_book_settings(int) to authenticated;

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

notify pgrst, 'reload schema';
