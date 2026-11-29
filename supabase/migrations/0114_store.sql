/* ===========================================================================
   0114 — School Store: materials that staff can borrow and return
   ---------------------------------------------------------------------------
   Two kinds of item
     returnable  projector, laptop, microscope, keys …  borrowed → returned
     consumable  markers, paper, chalk …                handed out, never returned

   Flow
     staff request  →  storekeeper approves (= hands over)  →  storekeeper marks it
     returned (good / damaged / lost).  The storekeeper can also hand an item
     straight to someone without a request first.

   Stock is never edited by hand: every change writes a row to store_movements
   (received, issued, returned, damaged, lost, adjust) so each item has a history.

   Permissions
     store.view     see items and your own borrowings      (admin, teacher)
     store.request  request items                          (admin, teacher)
     store.manage   add/edit items, approve, issue, receive returns, see everyone's
                    borrowings                             (admin; assign to any role)

   Security: tables have RLS enabled and NO policies — everything goes through
   SECURITY DEFINER functions that check has_perm() themselves.
   Every important action is written to the audit log; borrowers and storekeepers
   get notifications; a daily job (06:30 Addis) sends due-tomorrow / overdue reminders.
   Safe to re-run.
   =========================================================================== */

insert into public.permissions (id, name, description, category) values
  ('store.view',    'View the store',    'See store items and your own borrowings.',                                  'Store'),
  ('store.request', 'Request store items','Ask to borrow school materials from the store.',                            'Store'),
  ('store.manage',  'Manage the store',  'Add items, approve requests, hand out items, receive returns, see all borrowings.', 'Store')
on conflict (id) do nothing;

insert into public.role_permissions (role_def_id, permission_id) values
  ('admin',   'store.view'), ('admin',   'store.request'), ('admin', 'store.manage'),
  ('teacher', 'store.view'), ('teacher', 'store.request')
on conflict do nothing;

/* ---------------------------------------------------------------- tables */
create table if not exists public.store_items (
  id              uuid primary key default gen_random_uuid(),
  name            text not null check (char_length(name) between 1 and 120),
  category        text not null default 'General' check (char_length(category) between 1 and 60),
  location        text check (char_length(location) <= 120),
  kind            text not null default 'returnable' check (kind in ('returnable', 'consumable')),
  qty_total       int  not null default 0 check (qty_total >= 0),   -- units the school owns (incl. ones out on loan)
  low_stock_level int  not null default 0 check (low_stock_level >= 0),
  notes           text check (char_length(notes) <= 500),
  active          boolean not null default true,
  created_by      uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index if not exists store_items_name_uidx on public.store_items (lower(name)) where active;
create index if not exists store_items_category_idx on public.store_items (category);

create table if not exists public.store_loans (
  id             uuid primary key default gen_random_uuid(),
  item_id        uuid not null references public.store_items(id) on delete restrict,
  borrower_id    uuid not null references public.profiles(id) on delete cascade,
  qty            int  not null check (qty > 0),
  purpose        text check (char_length(purpose) <= 200),
  status         text not null check (status in ('requested', 'issued', 'returned', 'rejected', 'cancelled')),
  consumed       boolean not null default false,        -- consumable handed out: nothing to return
  requested_at   timestamptz not null default now(),
  due_date       date,
  decided_by     uuid references public.profiles(id) on delete set null,
  decided_at     timestamptz,
  decision_note  text check (char_length(decision_note) <= 300),
  issued_by      uuid references public.profiles(id) on delete set null,
  issued_at      timestamptz,
  returned_by    uuid references public.profiles(id) on delete set null,
  returned_at    timestamptz,
  return_condition text check (return_condition in ('good', 'damaged', 'lost')),
  return_note    text check (char_length(return_note) <= 300),
  created_at     timestamptz not null default now()
);
create index if not exists store_loans_status_idx   on public.store_loans (status);
create index if not exists store_loans_borrower_idx on public.store_loans (borrower_id, status);
create index if not exists store_loans_item_idx     on public.store_loans (item_id, status);
create index if not exists store_loans_due_idx      on public.store_loans (due_date) where status = 'issued' and not consumed;

create table if not exists public.store_movements (
  id          bigint generated always as identity primary key,
  item_id     uuid not null references public.store_items(id) on delete cascade,
  kind        text not null check (kind in ('received', 'issued', 'returned', 'damaged', 'lost', 'adjust')),
  qty         int  not null,
  total_after int  not null,
  loan_id     uuid references public.store_loans(id) on delete set null,
  person_id   uuid references public.profiles(id) on delete set null,
  note        text check (char_length(note) <= 300),
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists store_movements_item_idx on public.store_movements (item_id, created_at desc);

alter table public.store_items     enable row level security;
alter table public.store_loans     enable row level security;
alter table public.store_movements enable row level security;

/* --------------------------------------------------------------- helpers */
create or replace function public._store_today() returns date language sql stable as $$
  select (now() at time zone 'Africa/Addis_Ababa')::date
$$;

create or replace function public._store_name(p_id uuid) returns text language sql stable security definer set search_path to 'public' as $$
  select coalesce(nullif(full_name, ''), username, 'Someone') from public.profiles where id = p_id
$$;

create or replace function public._store_out(p_item uuid) returns int language sql stable security definer set search_path to 'public' as $$
  select coalesce(sum(qty), 0)::int from public.store_loans where item_id = p_item and status = 'issued' and not consumed
$$;

/* people who can run the store: roles with store.manage (or all permissions) */
create or replace function public._store_managers() returns setof uuid language sql stable security definer set search_path to 'public' as $$
  select p.id from public.profiles p join public.role_defs r on r.id = p.role_def_id
  where p.status = 'active'
    and (r.all_permissions or exists (select 1 from public.role_permissions rp where rp.role_def_id = r.id and rp.permission_id = 'store.manage'))
$$;

create or replace function public._store_notify(p_to uuid, p_title text, p_body text) returns void
language plpgsql security definer set search_path to 'public' as $$
begin
  if p_to is null then return; end if;
  insert into public.notifications (profile_id, type, title, body, target_route) values (p_to, 'store', p_title, p_body, '/store');
exception when others then
  raise warning 'store notification failed: %', sqlerrm;   -- never block the real action
end $$;

/* hand an item over: turns a 'requested' loan into 'issued' (or consumes stock) */
create or replace function public._store_issue(p_loan uuid, p_by uuid) returns void
language plpgsql security definer set search_path to 'public' as $$
declare l public.store_loans%rowtype; i public.store_items%rowtype; avail int; total_after int;
begin
  select * into l from public.store_loans where id = p_loan for update;
  if not found or l.status <> 'requested' then raise exception 'This request is no longer pending.'; end if;
  select * into i from public.store_items where id = l.item_id for update;
  if not i.active then raise exception '% is archived and cannot be handed out.', i.name; end if;
  avail := case when i.kind = 'returnable' then i.qty_total - public._store_out(i.id) else i.qty_total end;
  if l.qty > avail then raise exception 'Only % of % available right now.', avail, i.name; end if;

  if i.kind = 'consumable' then
    total_after := i.qty_total - l.qty;
    update public.store_items set qty_total = total_after, updated_at = now() where id = i.id;
    update public.store_loans set status = 'issued', consumed = true, issued_by = p_by, issued_at = now(), due_date = null where id = l.id;
  else
    total_after := i.qty_total;
    update public.store_loans set status = 'issued', issued_by = p_by, issued_at = now(),
           due_date = coalesce(due_date, public._store_today() + 7) where id = l.id;
  end if;
  insert into public.store_movements (item_id, kind, qty, total_after, loan_id, person_id, created_by)
  values (i.id, 'issued', l.qty, total_after, l.id, l.borrower_id, p_by);
end $$;

/* ----------------------------------------------------------------- reads */
create or replace function public.get_store_items(p_search text default null, p_category text default null, p_include_inactive boolean default false)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare s text := lower(nullif(btrim(coalesce(p_search, '')), '')); res jsonb;
begin
  if not public.has_perm('store.view') then raise exception 'You do not have permission to view the store.' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by lower(x.name)), '[]'::jsonb) into res from (
    select i.id, i.name, i.category, i.location, i.kind, i.qty_total, i.low_stock_level, i.notes, i.active,
           o.qty_out,
           case when i.kind = 'returnable' then greatest(i.qty_total - o.qty_out, 0) else i.qty_total end as qty_available
    from public.store_items i
    left join lateral (select coalesce(sum(l.qty), 0)::int qty_out from public.store_loans l
                       where l.item_id = i.id and l.status = 'issued' and not l.consumed) o on true
    where (p_include_inactive or i.active)
      and (nullif(btrim(coalesce(p_category, '')), '') is null or i.category = p_category)
      and (s is null or lower(i.name) like '%' || s || '%' or lower(i.category) like '%' || s || '%' or lower(coalesce(i.location, '')) like '%' || s || '%')
  ) x;
  return res;
end $$;

create or replace function public.get_store_summary() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare t date := public._store_today(); me uuid := auth.uid(); res jsonb;
begin
  if not public.has_perm('store.view') then raise exception 'You do not have permission to view the store.' using errcode = '42501'; end if;
  select jsonb_build_object(
    'items',       (select count(*) from public.store_items where active),
    'out_units',   (select coalesce(sum(qty), 0) from public.store_loans where status = 'issued' and not consumed),
    'borrowers',   (select count(distinct borrower_id) from public.store_loans where status = 'issued' and not consumed),
    'overdue',     (select count(*) from public.store_loans where status = 'issued' and not consumed and due_date < t),
    'pending',     (select count(*) from public.store_loans where status = 'requested'),
    'low_stock',   (select count(*) from public.store_items i where i.active and i.low_stock_level > 0
                      and (case when i.kind = 'returnable' then i.qty_total - public._store_out(i.id) else i.qty_total end) <= i.low_stock_level),
    'mine_out',    (select count(*) from public.store_loans where borrower_id = me and status = 'issued' and not consumed),
    'mine_overdue',(select count(*) from public.store_loans where borrower_id = me and status = 'issued' and not consumed and due_date < t),
    'mine_pending',(select count(*) from public.store_loans where borrower_id = me and status = 'requested')
  ) into res;
  return res;
end $$;

/* scope: pending | out | overdue | returned | closed | all.  Non-managers only ever see their own. */
create or replace function public.get_store_loans(p_scope text default 'out', p_mine boolean default false,
  p_search text default null, p_limit int default 50, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare s text := lower(nullif(btrim(coalesce(p_search, '')), '')); t date := public._store_today();
        mine boolean := coalesce(p_mine, false); res jsonb;
begin
  if not public.has_perm('store.view') then raise exception 'You do not have permission to view the store.' using errcode = '42501'; end if;
  if not public.has_perm('store.manage') then mine := true; end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.sort_a asc nulls last, x.sort_b desc), '[]'::jsonb) into res from (
    select l.id, l.item_id, i.name as item_name, i.kind as item_kind, l.borrower_id,
           coalesce(nullif(b.full_name, ''), b.username) as borrower_name,
           l.qty, l.purpose, l.status, l.consumed, l.requested_at, l.due_date, l.issued_at, l.returned_at,
           l.return_condition, l.return_note, l.decision_note,
           (l.status = 'issued' and not l.consumed and l.due_date < t) as overdue,
           case when l.status = 'issued' and not l.consumed and l.due_date < t then t - l.due_date else 0 end as days_overdue,
           case when p_scope in ('out', 'overdue', 'pending') then coalesce(l.due_date, l.requested_at::date) end as sort_a,
           coalesce(l.returned_at, l.issued_at, l.requested_at) as sort_b
    from public.store_loans l
    join public.store_items i on i.id = l.item_id
    join public.profiles b on b.id = l.borrower_id
    where (not mine or l.borrower_id = auth.uid())
      and case coalesce(p_scope, 'all')
            when 'pending'  then l.status = 'requested'
            when 'out'      then l.status = 'issued' and not l.consumed
            when 'overdue'  then l.status = 'issued' and not l.consumed and l.due_date < t
            when 'returned' then l.status = 'returned' or (l.status = 'issued' and l.consumed)
            when 'closed'   then l.status in ('returned', 'rejected', 'cancelled') or (l.status = 'issued' and l.consumed)
            else true end
      and (s is null or lower(i.name) like '%' || s || '%' or lower(coalesce(b.full_name, b.username, '')) like '%' || s || '%')
    order by sort_a asc nulls last, sort_b desc
    limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
  ) x;
  return res;
end $$;

create or replace function public.get_store_movements(p_item uuid, p_limit int default 50)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare res jsonb;
begin
  if not public.has_perm('store.view') then raise exception 'You do not have permission to view the store.' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) into res from (
    select m.id, m.kind, m.qty, m.total_after, m.note, m.created_at,
           public._store_name(m.person_id) as person_name, public._store_name(m.created_by) as by_name
    from public.store_movements m where m.item_id = p_item
    order by m.created_at desc, m.id desc limit least(greatest(coalesce(p_limit, 50), 1), 200)
  ) x;
  return res;
end $$;

create or replace function public.get_store_staff() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare res jsonb;
begin
  if not public.has_perm('store.manage') then raise exception 'You do not have permission to manage the store.' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', coalesce(nullif(p.full_name, ''), p.username), 'role', p.role)
         order by lower(coalesce(nullif(p.full_name, ''), p.username))), '[]'::jsonb) into res
  from public.profiles p where p.status = 'active' and p.role in ('admin', 'teacher');
  return res;
end $$;

/* ------------------------------------------------------------ item admin */
create or replace function public.save_store_item(p_id uuid, p_name text, p_category text, p_location text,
  p_kind text, p_qty int, p_low int, p_notes text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare old public.store_items%rowtype; new_id uuid; nm text := btrim(coalesce(p_name, '')); out_now int;
begin
  if not public.has_perm('store.manage') then raise exception 'You do not have permission to manage the store.' using errcode = '42501'; end if;
  if nm = '' then raise exception 'Enter the item name.'; end if;
  if p_kind not in ('returnable', 'consumable') then raise exception 'Choose returnable or consumable.'; end if;
  if p_qty is null or p_qty < 0 then raise exception 'Quantity cannot be negative.'; end if;

  if p_id is null then
    if exists (select 1 from public.store_items where lower(name) = lower(nm) and active) then
      raise exception 'An item called "%" already exists.', nm;
    end if;
    insert into public.store_items (name, category, location, kind, qty_total, low_stock_level, notes, created_by)
    values (nm, coalesce(nullif(btrim(coalesce(p_category, '')), ''), 'General'), nullif(btrim(coalesce(p_location, '')), ''),
            p_kind, p_qty, greatest(coalesce(p_low, 0), 0), nullif(btrim(coalesce(p_notes, '')), ''), auth.uid())
    returning id into new_id;
    if p_qty > 0 then
      insert into public.store_movements (item_id, kind, qty, total_after, created_by) values (new_id, 'received', p_qty, p_qty, auth.uid());
    end if;
    perform public.log_action('store.item.add', new_id::text, nm || ' × ' || p_qty);
    return jsonb_build_object('ok', true, 'id', new_id);
  end if;

  select * into old from public.store_items where id = p_id for update;
  if not found then raise exception 'Item not found.'; end if;
  if lower(old.name) <> lower(nm) and exists (select 1 from public.store_items where lower(name) = lower(nm) and active and id <> p_id) then
    raise exception 'An item called "%" already exists.', nm;
  end if;
  if old.kind <> p_kind and exists (select 1 from public.store_loans where item_id = p_id) then
    raise exception 'The type cannot be changed once the item has been borrowed.';
  end if;
  out_now := public._store_out(p_id);
  if p_qty < out_now then raise exception '% units are out on loan, so the total cannot be below that.', out_now; end if;

  update public.store_items set name = nm, category = coalesce(nullif(btrim(coalesce(p_category, '')), ''), 'General'),
         location = nullif(btrim(coalesce(p_location, '')), ''), kind = p_kind, qty_total = p_qty,
         low_stock_level = greatest(coalesce(p_low, 0), 0), notes = nullif(btrim(coalesce(p_notes, '')), ''), updated_at = now()
   where id = p_id;
  if p_qty <> old.qty_total then
    insert into public.store_movements (item_id, kind, qty, total_after, note, created_by)
    values (p_id, 'adjust', abs(p_qty - old.qty_total), p_qty, 'Quantity corrected from ' || old.qty_total || ' to ' || p_qty, auth.uid());
  end if;
  perform public.log_action('store.item.update', p_id::text, nm);
  return jsonb_build_object('ok', true, 'id', p_id);
end $$;

create or replace function public.set_store_item_active(p_id uuid, p_active boolean) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare i public.store_items%rowtype;
begin
  if not public.has_perm('store.manage') then raise exception 'You do not have permission to manage the store.' using errcode = '42501'; end if;
  select * into i from public.store_items where id = p_id for update;
  if not found then raise exception 'Item not found.'; end if;
  if not p_active and exists (select 1 from public.store_loans where item_id = p_id and status in ('issued', 'requested') and not consumed) then
    raise exception 'This item has open requests or is out on loan. Settle those first.';
  end if;
  if p_active and exists (select 1 from public.store_items where lower(name) = lower(i.name) and active and id <> p_id) then
    raise exception 'Another active item already uses this name.';
  end if;
  update public.store_items set active = p_active, updated_at = now() where id = p_id;
  perform public.log_action(case when p_active then 'store.item.restore' else 'store.item.archive' end, p_id::text, i.name);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.receive_store_stock(p_item uuid, p_qty int, p_note text default null) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare i public.store_items%rowtype;
begin
  if not public.has_perm('store.manage') then raise exception 'You do not have permission to manage the store.' using errcode = '42501'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'Enter how many units were received.'; end if;
  select * into i from public.store_items where id = p_item for update;
  if not found or not i.active then raise exception 'Item not found.'; end if;
  update public.store_items set qty_total = qty_total + p_qty, updated_at = now() where id = p_item;
  insert into public.store_movements (item_id, kind, qty, total_after, note, created_by)
  values (p_item, 'received', p_qty, i.qty_total + p_qty, nullif(btrim(coalesce(p_note, '')), ''), auth.uid());
  perform public.log_action('store.receive', p_item::text, i.name || ' +' || p_qty);
  return jsonb_build_object('ok', true);
end $$;

/* ------------------------------------------------------------ borrowing */
create or replace function public.request_store_item(p_item uuid, p_qty int, p_purpose text default null, p_due date default null) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare i public.store_items%rowtype; avail int; new_id uuid; me uuid := auth.uid(); t date := public._store_today(); m uuid;
begin
  if not public.has_perm('store.request') then raise exception 'You do not have permission to request store items.' using errcode = '42501'; end if;
  select * into i from public.store_items where id = p_item;
  if not found or not i.active then raise exception 'This item is not available.'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'Enter how many you need.'; end if;
  avail := case when i.kind = 'returnable' then i.qty_total - public._store_out(i.id) else i.qty_total end;
  if p_qty > avail then raise exception 'Only % of % available right now.', avail, i.name; end if;
  if i.kind = 'returnable' then
    if p_due is not null and p_due < t then raise exception 'The return date cannot be in the past.'; end if;
    if p_due is not null and p_due > t + 365 then raise exception 'The return date is too far away.'; end if;
  end if;

  insert into public.store_loans (item_id, borrower_id, qty, purpose, status, due_date)
  values (i.id, me, p_qty, nullif(btrim(coalesce(p_purpose, '')), ''), 'requested', case when i.kind = 'returnable' then coalesce(p_due, t + 7) end)
  returning id into new_id;

  perform public.log_action('store.request', new_id::text, i.name || ' × ' || p_qty);
  for m in select * from public._store_managers() loop
    if m <> me then
      perform public._store_notify(m, 'New store request', public._store_name(me) || ' requested ' || p_qty || ' × ' || i.name || '.');
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'id', new_id);
end $$;

create or replace function public.cancel_store_request(p_id uuid) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare l public.store_loans%rowtype;
begin
  select * into l from public.store_loans where id = p_id for update;
  if not found or l.status <> 'requested' then raise exception 'This request can no longer be cancelled.'; end if;
  if l.borrower_id <> auth.uid() and not public.has_perm('store.manage') then raise exception 'You can only cancel your own requests.' using errcode = '42501'; end if;
  update public.store_loans set status = 'cancelled', decided_by = auth.uid(), decided_at = now() where id = p_id;
  perform public.log_action('store.cancel', p_id::text, null);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.decide_store_request(p_id uuid, p_approve boolean, p_note text default null) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare l public.store_loans%rowtype; nm text; note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not public.has_perm('store.manage') then raise exception 'You do not have permission to manage the store.' using errcode = '42501'; end if;
  select * into l from public.store_loans where id = p_id for update;
  if not found or l.status <> 'requested' then raise exception 'This request is no longer pending.'; end if;
  select name into nm from public.store_items where id = l.item_id;

  if coalesce(p_approve, false) then
    perform public._store_issue(p_id, auth.uid());
    update public.store_loans set decided_by = auth.uid(), decided_at = now(), decision_note = note where id = p_id;
    perform public.log_action('store.approve', p_id::text, nm || ' × ' || l.qty || ' → ' || public._store_name(l.borrower_id));
    perform public._store_notify(l.borrower_id, 'Store request approved',
      'Your request for ' || l.qty || ' × ' || nm || ' is approved. Collect it from the store.' || coalesce(' Note: ' || note, ''));
  else
    update public.store_loans set status = 'rejected', decided_by = auth.uid(), decided_at = now(), decision_note = note where id = p_id;
    perform public.log_action('store.reject', p_id::text, nm || ' × ' || l.qty || ' → ' || public._store_name(l.borrower_id));
    perform public._store_notify(l.borrower_id, 'Store request declined',
      'Your request for ' || l.qty || ' × ' || nm || ' was declined.' || coalesce(' Reason: ' || note, ''));
  end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.issue_store_item(p_item uuid, p_borrower uuid, p_qty int, p_purpose text default null, p_due date default null) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare i public.store_items%rowtype; new_id uuid; t date := public._store_today(); due date;
begin
  if not public.has_perm('store.manage') then raise exception 'You do not have permission to manage the store.' using errcode = '42501'; end if;
  select * into i from public.store_items where id = p_item;
  if not found or not i.active then raise exception 'This item is not available.'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'Enter how many to hand out.'; end if;
  if not exists (select 1 from public.profiles where id = p_borrower and status = 'active' and role in ('admin', 'teacher')) then
    raise exception 'Choose an active staff member.';
  end if;
  if i.kind = 'returnable' then
    due := coalesce(p_due, t + 7);
    if due < t then raise exception 'The return date cannot be in the past.'; end if;
  end if;

  insert into public.store_loans (item_id, borrower_id, qty, purpose, status, due_date)
  values (i.id, p_borrower, p_qty, nullif(btrim(coalesce(p_purpose, '')), ''), 'requested', due)
  returning id into new_id;
  perform public._store_issue(new_id, auth.uid());
  update public.store_loans set decided_by = auth.uid(), decided_at = now() where id = new_id;

  perform public.log_action('store.issue', new_id::text, i.name || ' × ' || p_qty || ' → ' || public._store_name(p_borrower));
  if p_borrower <> auth.uid() then
    perform public._store_notify(p_borrower, 'Store item handed to you',
      p_qty || ' × ' || i.name || ' was recorded as handed to you.' || case when due is not null then ' Please return it by ' || to_char(due, 'DD Mon YYYY') || '.' else '' end);
  end if;
  return jsonb_build_object('ok', true, 'id', new_id);
end $$;

create or replace function public.return_store_item(p_id uuid, p_condition text default 'good', p_note text default null) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare l public.store_loans%rowtype; i public.store_items%rowtype; cond text := coalesce(p_condition, 'good'); total_after int; note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not public.has_perm('store.manage') then raise exception 'You do not have permission to manage the store.' using errcode = '42501'; end if;
  if cond not in ('good', 'damaged', 'lost') then raise exception 'Choose good, damaged or lost.'; end if;
  select * into l from public.store_loans where id = p_id for update;
  if not found or l.status <> 'issued' or l.consumed then raise exception 'This item is not currently out on loan.'; end if;
  select * into i from public.store_items where id = l.item_id for update;

  total_after := case when cond = 'good' then i.qty_total else greatest(i.qty_total - l.qty, 0) end;
  if cond <> 'good' then update public.store_items set qty_total = total_after, updated_at = now() where id = i.id; end if;
  update public.store_loans set status = 'returned', returned_by = auth.uid(), returned_at = now(), return_condition = cond, return_note = note where id = p_id;
  insert into public.store_movements (item_id, kind, qty, total_after, loan_id, person_id, note, created_by)
  values (i.id, case cond when 'good' then 'returned' when 'damaged' then 'damaged' else 'lost' end, l.qty, total_after, l.id, l.borrower_id, note, auth.uid());

  perform public.log_action('store.return', p_id::text, i.name || ' × ' || l.qty || ' (' || cond || ') ← ' || public._store_name(l.borrower_id));
  if cond <> 'good' then
    perform public._store_notify(l.borrower_id, 'Store return recorded',
      'Your return of ' || l.qty || ' × ' || i.name || ' was recorded as ' || cond || '.' || coalesce(' Note: ' || note, ''));
  end if;
  return jsonb_build_object('ok', true);
end $$;

/* ------------------------------------------------- daily overdue reminders */
create or replace function public.store_overdue_notify() returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare t date := public._store_today(); r record; m uuid; n_over int; sent int := 0;
begin
  for r in
    select l.id, l.borrower_id, l.qty, l.due_date, i.name from public.store_loans l join public.store_items i on i.id = l.item_id
    where l.status = 'issued' and not l.consumed and l.due_date <= t + 1
  loop
    if not exists (select 1 from public.notifications n where n.profile_id = r.borrower_id and n.type = 'store'
                   and n.created_at >= date_trunc('day', now()) and n.body like '%' || r.name || '%' and n.title in ('Store item due soon', 'Store item overdue')) then
      perform public._store_notify(r.borrower_id,
        case when r.due_date < t then 'Store item overdue' else 'Store item due soon' end,
        case when r.due_date < t then 'Please return ' || r.qty || ' × ' || r.name || ' — it was due on ' || to_char(r.due_date, 'DD Mon YYYY') || '.'
             else r.qty || ' × ' || r.name || ' is due ' || case when r.due_date = t then 'today' else 'tomorrow' end || '.' end);
      sent := sent + 1;
    end if;
  end loop;

  select count(*) into n_over from public.store_loans where status = 'issued' and not consumed and due_date < t;
  if n_over > 0 then
    for m in select * from public._store_managers() loop
      if not exists (select 1 from public.notifications n where n.profile_id = m and n.type = 'store' and n.title = 'Overdue store items' and n.created_at >= date_trunc('day', now())) then
        perform public._store_notify(m, 'Overdue store items', n_over || ' item(s) are overdue. Open the Store to follow up.');
      end if;
    end loop;
  end if;
  return jsonb_build_object('reminders', sent, 'overdue', n_over);
end $$;

/* -------------------------------------------------------------- grants */
revoke all on function public._store_today(), public._store_name(uuid), public._store_out(uuid), public._store_managers(),
  public._store_notify(uuid, text, text), public._store_issue(uuid, uuid), public.store_overdue_notify() from public, anon, authenticated;

revoke all on function
  public.get_store_items(text, text, boolean), public.get_store_summary(), public.get_store_loans(text, boolean, text, int, int),
  public.get_store_movements(uuid, int), public.get_store_staff(),
  public.save_store_item(uuid, text, text, text, text, int, int, text), public.set_store_item_active(uuid, boolean),
  public.receive_store_stock(uuid, int, text), public.request_store_item(uuid, int, text, date), public.cancel_store_request(uuid),
  public.decide_store_request(uuid, boolean, text), public.issue_store_item(uuid, uuid, int, text, date),
  public.return_store_item(uuid, text, text)
from public, anon;
grant execute on function
  public.get_store_items(text, text, boolean), public.get_store_summary(), public.get_store_loans(text, boolean, text, int, int),
  public.get_store_movements(uuid, int), public.get_store_staff(),
  public.save_store_item(uuid, text, text, text, text, int, int, text), public.set_store_item_active(uuid, boolean),
  public.receive_store_stock(uuid, int, text), public.request_store_item(uuid, int, text, date), public.cancel_store_request(uuid),
  public.decide_store_request(uuid, boolean, text), public.issue_store_item(uuid, uuid, int, text, date),
  public.return_store_item(uuid, text, text)
to authenticated;

select cron.schedule('store-overdue-daily', '30 3 * * *', $$select public.store_overdue_notify()$$);
