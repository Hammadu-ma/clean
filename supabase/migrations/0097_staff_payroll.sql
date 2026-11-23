/* Staff payroll.

   - Admin sets a monthly base salary per staff member, plus recurring
     allowances / deductions (transport, loan repayment, ...).
   - A payroll run snapshots one month ("YYYY-MM"): every staff member with a
     salary gets a line. Admin can add a one-off extra deduction per line while
     the run is a draft, then marks the run paid.
   - Staff (admin + teacher roles) see their own payslips once a run is paid.
   - Attendance does NOT change pay automatically; deductions are manual.

   Staff = active profiles whose role is 'admin' or 'teacher'.
   All reads/writes go through SECURITY DEFINER functions; the tables have RLS
   enabled and no policies, so nothing is reachable directly. */

insert into public.permissions (id, name, description, category) values
  ('payroll.manage',    'Manage payroll',    'Set staff salaries, allowances and deductions, run and pay monthly payroll.', 'Payroll'),
  ('payroll.view_self', 'View own payslips', 'See your own payslips once a payroll run is paid.', 'Payroll')
on conflict (id) do nothing;

insert into public.role_permissions (role_def_id, permission_id) values
  ('admin',   'payroll.manage'),
  ('admin',   'payroll.view_self'),
  ('teacher', 'payroll.view_self')
on conflict do nothing;

create table if not exists public.payroll_pay (
  profile_id  uuid primary key references public.profiles(id) on delete cascade,
  base_salary numeric(12,2) not null check (base_salary >= 0),
  updated_at  timestamptz not null default now()
);
alter table public.payroll_pay enable row level security;

create table if not exists public.payroll_items (
  id         uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  kind       text not null check (kind in ('allowance','deduction')),
  label      text not null,
  amount     numeric(12,2) not null check (amount > 0),
  created_at timestamptz not null default now()
);
create index if not exists payroll_items_profile_idx on public.payroll_items (profile_id);
alter table public.payroll_items enable row level security;

create table if not exists public.payroll_runs (
  id         uuid primary key default gen_random_uuid(),
  period     text not null unique check (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  status     text not null default 'draft' check (status in ('draft','paid')),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  paid_at    timestamptz
);
alter table public.payroll_runs enable row level security;

create table if not exists public.payroll_lines (
  id              uuid primary key default gen_random_uuid(),
  run_id          uuid not null references public.payroll_runs(id) on delete cascade,
  profile_id      uuid not null references public.profiles(id) on delete cascade,
  base_salary     numeric(12,2) not null,
  allowances      numeric(12,2) not null default 0,
  deductions      numeric(12,2) not null default 0,
  extra_deduction numeric(12,2) not null default 0 check (extra_deduction >= 0),
  net             numeric(12,2) not null,
  items           jsonb not null default '[]'::jsonb,
  note            text,
  unique (run_id, profile_id)
);
create index if not exists payroll_lines_profile_idx on public.payroll_lines (profile_id);
alter table public.payroll_lines enable row level security;

/* ---------- admin: staff, salaries and recurring items ---------- */
create or replace function public.get_payroll_staff()
returns table (profile_id uuid, full_name text, role text, base_salary numeric, items jsonb)
language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if not public.has_perm('payroll.manage') then
    raise exception 'You do not have permission to manage payroll.' using errcode = '42501';
  end if;
  return query
    select p.id, coalesce(nullif(p.full_name,''), p.username), p.role, pp.base_salary,
           coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'kind', i.kind, 'label', i.label, 'amount', i.amount)
                                      order by i.created_at)
                     from public.payroll_items i where i.profile_id = p.id), '[]'::jsonb)
    from public.profiles p
    left join public.payroll_pay pp on pp.profile_id = p.id
    where p.status = 'active' and p.role in ('admin','teacher')
    order by p.role, 2;
end $$;

create or replace function public.set_staff_pay(p_profile_id uuid, p_base_salary numeric)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
begin
  if not public.has_perm('payroll.manage') then
    raise exception 'You do not have permission to manage payroll.' using errcode = '42501';
  end if;
  if p_base_salary is null or p_base_salary < 0 then raise exception 'Salary must be zero or more.'; end if;
  if not exists (select 1 from public.profiles p where p.id = p_profile_id and p.role in ('admin','teacher')) then
    raise exception 'That person is not a staff member.';
  end if;
  insert into public.payroll_pay (profile_id, base_salary) values (p_profile_id, round(p_base_salary, 2))
  on conflict (profile_id) do update set base_salary = excluded.base_salary, updated_at = now();
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.add_payroll_item(p_profile_id uuid, p_kind text, p_label text, p_amount numeric)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare new_id uuid;
begin
  if not public.has_perm('payroll.manage') then
    raise exception 'You do not have permission to manage payroll.' using errcode = '42501';
  end if;
  if p_kind not in ('allowance','deduction') then raise exception 'Invalid item type.'; end if;
  if nullif(btrim(p_label), '') is null then raise exception 'Give the item a name.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Amount must be more than zero.'; end if;
  if not exists (select 1 from public.profiles p where p.id = p_profile_id and p.role in ('admin','teacher')) then
    raise exception 'That person is not a staff member.';
  end if;
  insert into public.payroll_items (profile_id, kind, label, amount)
  values (p_profile_id, p_kind, btrim(p_label), round(p_amount, 2)) returning id into new_id;
  return jsonb_build_object('ok', true, 'id', new_id);
end $$;

create or replace function public.delete_payroll_item(p_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
begin
  if not public.has_perm('payroll.manage') then
    raise exception 'You do not have permission to manage payroll.' using errcode = '42501';
  end if;
  delete from public.payroll_items where id = p_id;
  return jsonb_build_object('ok', true);
end $$;

/* ---------- admin: monthly runs ---------- */
create or replace function public.create_payroll_run(p_period text)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare rid uuid; n int;
begin
  if not public.has_perm('payroll.manage') then
    raise exception 'You do not have permission to manage payroll.' using errcode = '42501';
  end if;
  if p_period is null or p_period !~ '^\d{4}-(0[1-9]|1[0-2])$' then raise exception 'Pick a valid month.'; end if;
  if exists (select 1 from public.payroll_runs where period = p_period) then
    raise exception 'Payroll for % already exists.', p_period;
  end if;

  insert into public.payroll_runs (period, created_by) values (p_period, auth.uid()) returning id into rid;

  insert into public.payroll_lines (run_id, profile_id, base_salary, allowances, deductions, net, items)
  select rid, p.id, pp.base_salary,
         coalesce(sum(i.amount) filter (where i.kind = 'allowance'), 0),
         coalesce(sum(i.amount) filter (where i.kind = 'deduction'), 0),
         pp.base_salary
           + coalesce(sum(i.amount) filter (where i.kind = 'allowance'), 0)
           - coalesce(sum(i.amount) filter (where i.kind = 'deduction'), 0),
         coalesce(jsonb_agg(jsonb_build_object('kind', i.kind, 'label', i.label, 'amount', i.amount) order by i.created_at)
                  filter (where i.id is not null), '[]'::jsonb)
  from public.profiles p
  join public.payroll_pay pp on pp.profile_id = p.id
  left join public.payroll_items i on i.profile_id = p.id
  where p.status = 'active' and p.role in ('admin','teacher')
  group by p.id, pp.base_salary;

  get diagnostics n = row_count;
  if n = 0 then
    delete from public.payroll_runs where id = rid;
    raise exception 'No staff have a salary set yet. Set salaries first.';
  end if;
  return jsonb_build_object('ok', true, 'id', rid, 'lines', n);
end $$;

create or replace function public.get_payroll_runs()
returns table (id uuid, period text, status text, paid_at timestamptz, staff_count bigint, total_net numeric)
language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if not public.has_perm('payroll.manage') then
    raise exception 'You do not have permission to manage payroll.' using errcode = '42501';
  end if;
  return query
    select r.id, r.period, r.status, r.paid_at, count(l.id), coalesce(sum(l.net), 0)
    from public.payroll_runs r
    left join public.payroll_lines l on l.run_id = r.id
    group by r.id order by r.period desc;
end $$;

create or replace function public.get_payroll_run(p_run_id uuid)
returns table (line_id uuid, profile_id uuid, full_name text, role text, period text, status text,
               base_salary numeric, allowances numeric, deductions numeric, extra_deduction numeric,
               net numeric, note text, items jsonb)
language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if not public.has_perm('payroll.manage') then
    raise exception 'You do not have permission to manage payroll.' using errcode = '42501';
  end if;
  return query
    select l.id, l.profile_id, coalesce(nullif(p.full_name,''), p.username), p.role, r.period, r.status,
           l.base_salary, l.allowances, l.deductions, l.extra_deduction, l.net, l.note, l.items
    from public.payroll_lines l
    join public.payroll_runs r on r.id = l.run_id
    join public.profiles p on p.id = l.profile_id
    where l.run_id = p_run_id
    order by p.role, 3;
end $$;

create or replace function public.update_payroll_line(p_line_id uuid, p_extra_deduction numeric, p_note text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare st text;
begin
  if not public.has_perm('payroll.manage') then
    raise exception 'You do not have permission to manage payroll.' using errcode = '42501';
  end if;
  if p_extra_deduction is null or p_extra_deduction < 0 then raise exception 'Deduction must be zero or more.'; end if;
  select r.status into st from public.payroll_lines l join public.payroll_runs r on r.id = l.run_id where l.id = p_line_id;
  if st is null then raise exception 'Payroll line not found.'; end if;
  if st <> 'draft' then raise exception 'This payroll is already paid and cannot be changed.'; end if;
  update public.payroll_lines
     set extra_deduction = round(p_extra_deduction, 2),
         net = base_salary + allowances - deductions - round(p_extra_deduction, 2),
         note = nullif(btrim(p_note), '')
   where id = p_line_id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.mark_payroll_run_paid(p_run_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
begin
  if not public.has_perm('payroll.manage') then
    raise exception 'You do not have permission to manage payroll.' using errcode = '42501';
  end if;
  update public.payroll_runs set status = 'paid', paid_at = now() where id = p_run_id and status = 'draft';
  if not found then raise exception 'Payroll not found or already paid.'; end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.delete_payroll_run(p_run_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
begin
  if not public.has_perm('payroll.manage') then
    raise exception 'You do not have permission to manage payroll.' using errcode = '42501';
  end if;
  delete from public.payroll_runs where id = p_run_id and status = 'draft';
  if not found then raise exception 'Only draft payroll can be deleted.'; end if;
  return jsonb_build_object('ok', true);
end $$;

/* ---------- staff: own payslips (paid runs only) ---------- */
create or replace function public.get_my_payslips()
returns table (period text, paid_at timestamptz, base_salary numeric, allowances numeric, deductions numeric,
               extra_deduction numeric, net numeric, note text, items jsonb)
language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if not public.has_perm('payroll.view_self') then
    raise exception 'You do not have permission to view payslips.' using errcode = '42501';
  end if;
  return query
    select r.period, r.paid_at, l.base_salary, l.allowances, l.deductions, l.extra_deduction, l.net, l.note, l.items
    from public.payroll_lines l
    join public.payroll_runs r on r.id = l.run_id
    where l.profile_id = auth.uid() and r.status = 'paid'
    order by r.period desc;
end $$;
