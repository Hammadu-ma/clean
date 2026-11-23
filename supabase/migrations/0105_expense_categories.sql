/* Configurable expense categories.

   - Categories live in public.expense_categories instead of being hard-coded.
   - Anyone with expenses.manage can add, rename, archive/restore and (if never
     used) delete categories. Renaming also updates past expenses so the ledger
     stays consistent. Archived categories disappear from the "add expense"
     list but keep appearing on old entries and in filters.
   - New expenses must use an active category; editing an old expense may keep
     its archived category.                                                    */

create table if not exists public.expense_categories (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(btrim(name)) between 1 and 60),
  active     boolean not null default true,
  sort_order int  not null default 0,
  created_at timestamptz not null default now()
);
create unique index if not exists expense_categories_name_uidx on public.expense_categories (lower(btrim(name)));
alter table public.expense_categories enable row level security;

/* Starter set (editable afterwards). Also picks up any category already used by existing expenses. */
insert into public.expense_categories (name, sort_order)
select v.name, v.ord from (values
  ('Utilities (water, electricity)', 1), ('Rent', 2), ('Internet & communication', 3), ('Maintenance & repairs', 4),
  ('Stationery & office supplies', 5), ('Teaching materials', 6), ('Furniture & equipment', 7), ('Cleaning & security', 8),
  ('Fuel & transport', 9), ('Food & refreshments', 10), ('Events & activities', 11), ('Taxes, licences & fees', 12),
  ('Staff welfare', 13), ('Other', 14)) as v(name, ord)
on conflict do nothing;
insert into public.expense_categories (name, sort_order)
select distinct btrim(e.category), 100 from public.expenses e
on conflict do nothing;

create or replace function public.get_expense_categories(p_include_inactive boolean default true)
returns table (id uuid, name text, active boolean, used_count bigint)
language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if not public.has_perm('expenses.view') then
    raise exception 'You do not have permission to view expenses.' using errcode = '42501';
  end if;
  return query
    select c.id, c.name, c.active, (select count(*) from public.expenses e where e.category = c.name)
    from public.expense_categories c
    where p_include_inactive or c.active
    order by c.active desc, c.sort_order, lower(c.name);
end $$;

create or replace function public.add_expense_category(p_name text)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare nm text := btrim(coalesce(p_name, '')); new_id uuid;
begin
  if not public.has_perm('expenses.manage') then
    raise exception 'You do not have permission to manage expenses.' using errcode = '42501';
  end if;
  if nm = '' then raise exception 'Type a category name.'; end if;
  if char_length(nm) > 60 then raise exception 'Category names can be at most 60 characters.'; end if;
  if exists (select 1 from public.expense_categories where lower(btrim(name)) = lower(nm)) then
    raise exception 'A category called "%" already exists.', nm;
  end if;
  insert into public.expense_categories (name, sort_order)
  values (nm, coalesce((select max(sort_order) from public.expense_categories where sort_order < 100), 0) + 1)
  returning id into new_id;
  perform public.log_action('expense.category.add', new_id::text, nm);
  return jsonb_build_object('ok', true, 'id', new_id);
end $$;

create or replace function public.rename_expense_category(p_id uuid, p_name text)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare nm text := btrim(coalesce(p_name, '')); old text;
begin
  if not public.has_perm('expenses.manage') then
    raise exception 'You do not have permission to manage expenses.' using errcode = '42501';
  end if;
  if nm = '' then raise exception 'Type a category name.'; end if;
  if char_length(nm) > 60 then raise exception 'Category names can be at most 60 characters.'; end if;
  select name into old from public.expense_categories where id = p_id for update;
  if old is null then raise exception 'That category no longer exists.'; end if;
  if exists (select 1 from public.expense_categories where lower(btrim(name)) = lower(nm) and id <> p_id) then
    raise exception 'A category called "%" already exists.', nm;
  end if;
  update public.expense_categories set name = nm where id = p_id;
  update public.expenses set category = nm where category = old;
  perform public.log_action('expense.category.rename', p_id::text, old || ' -> ' || nm);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.set_expense_category_active(p_id uuid, p_active boolean)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare nm text;
begin
  if not public.has_perm('expenses.manage') then
    raise exception 'You do not have permission to manage expenses.' using errcode = '42501';
  end if;
  update public.expense_categories set active = coalesce(p_active, true) where id = p_id returning name into nm;
  if nm is null then raise exception 'That category no longer exists.'; end if;
  perform public.log_action(case when coalesce(p_active, true) then 'expense.category.restore' else 'expense.category.archive' end, p_id::text, nm);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.delete_expense_category(p_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare nm text;
begin
  if not public.has_perm('expenses.manage') then
    raise exception 'You do not have permission to manage expenses.' using errcode = '42501';
  end if;
  select name into nm from public.expense_categories where id = p_id for update;
  if nm is null then raise exception 'That category no longer exists.'; end if;
  if exists (select 1 from public.expenses where category = nm) then
    raise exception 'This category has recorded expenses, so it can only be archived, not deleted.';
  end if;
  delete from public.expense_categories where id = p_id;
  perform public.log_action('expense.category.delete', p_id::text, nm);
  return jsonb_build_object('ok', true);
end $$;

/* New expenses must use an active category; edits may keep an archived one. */
create or replace function public.add_expense(
  p_date date, p_category text, p_description text, p_amount numeric,
  p_payee text default null, p_method text default 'Cash', p_reference text default null, p_notes text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare new_id uuid;
begin
  if not public.has_perm('expenses.manage') then
    raise exception 'You do not have permission to manage expenses.' using errcode = '42501';
  end if;
  if p_date is null then raise exception 'Choose the date of the expense.'; end if;
  if p_date > (now() at time zone 'Africa/Addis_Ababa')::date then raise exception 'The date cannot be in the future.'; end if;
  if nullif(btrim(coalesce(p_category, '')), '') is null then raise exception 'Choose a category.'; end if;
  if not exists (select 1 from public.expense_categories where name = btrim(p_category) and active) then
    raise exception 'Choose one of the active categories.';
  end if;
  if nullif(btrim(coalesce(p_description, '')), '') is null then raise exception 'Describe what the money was spent on.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Amount must be more than zero.'; end if;

  insert into public.expenses (expense_date, category, description, amount, payee, payment_method, reference, notes, created_by)
  values (p_date, btrim(p_category), btrim(p_description), round(p_amount, 2),
          nullif(btrim(coalesce(p_payee, '')), ''), coalesce(nullif(btrim(coalesce(p_method, '')), ''), 'Cash'),
          nullif(btrim(coalesce(p_reference, '')), ''), nullif(btrim(coalesce(p_notes, '')), ''), auth.uid())
  returning id into new_id;

  perform public.log_action('expense.add', new_id::text, btrim(p_category) || ': ' || btrim(p_description) || ' = ' || round(p_amount, 2));
  return jsonb_build_object('ok', true, 'id', new_id);
end $$;

create or replace function public.update_expense(
  p_id uuid, p_date date, p_category text, p_description text, p_amount numeric,
  p_payee text default null, p_method text default 'Cash', p_reference text default null, p_notes text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare old public.expenses;
begin
  if not public.has_perm('expenses.manage') then
    raise exception 'You do not have permission to manage expenses.' using errcode = '42501';
  end if;
  select * into old from public.expenses where id = p_id for update;
  if not found then raise exception 'That expense no longer exists.'; end if;
  if old.voided then raise exception 'A voided expense cannot be edited.'; end if;
  if p_date is null then raise exception 'Choose the date of the expense.'; end if;
  if p_date > (now() at time zone 'Africa/Addis_Ababa')::date then raise exception 'The date cannot be in the future.'; end if;
  if nullif(btrim(coalesce(p_category, '')), '') is null then raise exception 'Choose a category.'; end if;
  if btrim(p_category) <> old.category
     and not exists (select 1 from public.expense_categories where name = btrim(p_category) and active) then
    raise exception 'Choose one of the active categories.';
  end if;
  if nullif(btrim(coalesce(p_description, '')), '') is null then raise exception 'Describe what the money was spent on.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Amount must be more than zero.'; end if;

  update public.expenses set
    expense_date = p_date, category = btrim(p_category), description = btrim(p_description), amount = round(p_amount, 2),
    payee = nullif(btrim(coalesce(p_payee, '')), ''), payment_method = coalesce(nullif(btrim(coalesce(p_method, '')), ''), 'Cash'),
    reference = nullif(btrim(coalesce(p_reference, '')), ''), notes = nullif(btrim(coalesce(p_notes, '')), ''),
    updated_at = now()
  where id = p_id;

  perform public.log_action('expense.update', p_id::text,
    old.category || ' ' || old.amount || ' -> ' || btrim(p_category) || ' ' || round(p_amount, 2));
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.get_expense_categories(boolean) from public, anon;
revoke all on function public.add_expense_category(text) from public, anon;
revoke all on function public.rename_expense_category(uuid, text) from public, anon;
revoke all on function public.set_expense_category_active(uuid, boolean) from public, anon;
revoke all on function public.delete_expense_category(uuid) from public, anon;
grant execute on function public.get_expense_categories(boolean) to authenticated;
grant execute on function public.add_expense_category(text) to authenticated;
grant execute on function public.rename_expense_category(uuid, text) to authenticated;
grant execute on function public.set_expense_category_active(uuid, boolean) to authenticated;
grant execute on function public.delete_expense_category(uuid) to authenticated;
