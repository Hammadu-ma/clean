/* School expenses ledger.

   - Every amount the school spends is recorded here (date, category, what it
     was for, who was paid, how, reference number, amount).
   - Expenses are never hard-deleted: a mistaken entry is VOIDED with a reason,
     so the financial trail stays intact. Voided rows are excluded from totals.
   - Every add / edit / void is written to the audit log.
   - All access goes through SECURITY DEFINER functions; the table has RLS
     enabled and no policies, so nothing is reachable directly.
   - expenses.view  = read the ledger and summaries
     expenses.manage = add, edit and void entries                              */

insert into public.permissions (id, name, description, category) values
  ('expenses.view',   'View expenses',   'See the school expense ledger and summaries.', 'Expenses'),
  ('expenses.manage', 'Manage expenses', 'Record, edit and void school expenses.',       'Expenses')
on conflict (id) do nothing;

insert into public.role_permissions (role_def_id, permission_id) values
  ('admin', 'expenses.view'),
  ('admin', 'expenses.manage')
on conflict do nothing;

create table if not exists public.expenses (
  id             uuid primary key default gen_random_uuid(),
  expense_date   date not null,
  category       text not null check (char_length(category) between 1 and 60),
  description    text not null check (char_length(description) between 1 and 200),
  amount         numeric(12,2) not null check (amount > 0),
  payee          text check (char_length(payee) <= 120),
  payment_method text not null default 'Cash' check (char_length(payment_method) <= 40),
  reference      text check (char_length(reference) <= 80),
  notes          text check (char_length(notes) <= 500),
  voided         boolean not null default false,
  void_reason    text,
  voided_by      uuid references public.profiles(id) on delete set null,
  voided_at      timestamptz,
  created_by     uuid references public.profiles(id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists expenses_date_idx     on public.expenses (expense_date desc, created_at desc);
create index if not exists expenses_category_idx on public.expenses (category);
alter table public.expenses enable row level security;

/* ---------- list (filtered, paged) ---------- */
create or replace function public.get_expenses(
  p_from date default null, p_to date default null, p_category text default null,
  p_search text default null, p_include_void boolean default false,
  p_limit int default 50, p_offset int default 0)
returns table (id uuid, expense_date date, category text, description text, amount numeric,
               payee text, payment_method text, reference text, notes text,
               voided boolean, void_reason text, recorded_by text, created_at timestamptz)
language plpgsql stable security definer set search_path to 'public'
as $$
declare s text := lower(nullif(btrim(coalesce(p_search, '')), ''));
begin
  if not public.has_perm('expenses.view') then
    raise exception 'You do not have permission to view expenses.' using errcode = '42501';
  end if;
  return query
    select e.id, e.expense_date, e.category, e.description, e.amount, e.payee, e.payment_method,
           e.reference, e.notes, e.voided, e.void_reason,
           coalesce(nullif(p.full_name, ''), p.username), e.created_at
    from public.expenses e
    left join public.profiles p on p.id = e.created_by
    where (p_from is null or e.expense_date >= p_from)
      and (p_to is null or e.expense_date <= p_to)
      and (nullif(p_category, '') is null or e.category = p_category)
      and (p_include_void or not e.voided)
      and (s is null or position(s in lower(e.description)) > 0
                     or position(s in lower(coalesce(e.payee, ''))) > 0
                     or position(s in lower(coalesce(e.reference, ''))) > 0)
    order by e.expense_date desc, e.created_at desc
    limit greatest(1, least(coalesce(p_limit, 50), 200)) offset greatest(0, coalesce(p_offset, 0));
end $$;

/* ---------- totals for the same filters (voided rows never counted) ---------- */
create or replace function public.get_expense_summary(
  p_from date default null, p_to date default null, p_category text default null, p_search text default null)
returns jsonb
language plpgsql stable security definer set search_path to 'public'
as $$
declare s text := lower(nullif(btrim(coalesce(p_search, '')), '')); result jsonb;
begin
  if not public.has_perm('expenses.view') then
    raise exception 'You do not have permission to view expenses.' using errcode = '42501';
  end if;
  with f as (
    select e.category, e.amount from public.expenses e
    where not e.voided
      and (p_from is null or e.expense_date >= p_from)
      and (p_to is null or e.expense_date <= p_to)
      and (nullif(p_category, '') is null or e.category = p_category)
      and (s is null or position(s in lower(e.description)) > 0
                     or position(s in lower(coalesce(e.payee, ''))) > 0
                     or position(s in lower(coalesce(e.reference, ''))) > 0)
  )
  select jsonb_build_object(
    'total', coalesce((select sum(amount) from f), 0),
    'count', (select count(*) from f),
    'by_category', coalesce((select jsonb_agg(jsonb_build_object('category', c, 'total', t, 'count', k) order by t desc)
                             from (select category c, sum(amount) t, count(*) k from f group by category) x), '[]'::jsonb)
  ) into result;
  return result;
end $$;

/* ---------- write ---------- */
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

create or replace function public.void_expense(p_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare old public.expenses;
begin
  if not public.has_perm('expenses.manage') then
    raise exception 'You do not have permission to manage expenses.' using errcode = '42501';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a short reason for voiding this expense.'; end if;
  select * into old from public.expenses where id = p_id for update;
  if not found then raise exception 'That expense no longer exists.'; end if;
  if old.voided then raise exception 'This expense is already voided.'; end if;

  update public.expenses
     set voided = true, void_reason = btrim(p_reason), voided_by = auth.uid(), voided_at = now(), updated_at = now()
   where id = p_id;

  perform public.log_action('expense.void', p_id::text, old.category || ' ' || old.amount || ' — ' || btrim(p_reason));
  return jsonb_build_object('ok', true);
end $$;

/* Same lock-down every other function in this project uses: callable only by
   signed-in users (the functions above also enforce has_perm themselves). */
revoke all on function public.get_expenses(date, date, text, text, boolean, int, int) from public, anon;
revoke all on function public.get_expense_summary(date, date, text, text) from public, anon;
revoke all on function public.add_expense(date, text, text, numeric, text, text, text, text) from public, anon;
revoke all on function public.update_expense(uuid, date, text, text, numeric, text, text, text, text) from public, anon;
revoke all on function public.void_expense(uuid, text) from public, anon;
grant execute on function public.get_expenses(date, date, text, text, boolean, int, int) to authenticated;
grant execute on function public.get_expense_summary(date, date, text, text) to authenticated;
grant execute on function public.add_expense(date, text, text, numeric, text, text, text, text) to authenticated;
grant execute on function public.update_expense(uuid, date, text, text, numeric, text, text, text, text) to authenticated;
grant execute on function public.void_expense(uuid, text) to authenticated;
