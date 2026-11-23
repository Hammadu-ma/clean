/* Payroll: staff bank accounts, so the admin can copy them to pay salaries.

   One row per staff member (bank, account number, account holder). Only people
   with payroll.manage can read or change them; the table has RLS on and no
   policies, so it is reachable only through the SECURITY DEFINER functions.
   get_payroll_staff / get_payroll_run now also return the bank columns
   (appended at the end). Idempotent. */

create table if not exists public.payroll_bank (
  profile_id     uuid primary key references public.profiles(id) on delete cascade,
  bank_name      text,
  account_number text,
  account_holder text,
  updated_at     timestamptz not null default now()
);
alter table public.payroll_bank enable row level security;
revoke all on public.payroll_bank from anon, authenticated;

drop function if exists public.get_payroll_staff();
create function public.get_payroll_staff()
returns table (profile_id uuid, full_name text, role text, base_salary numeric, items jsonb,
               bank_name text, account_number text, account_holder text)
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
                     from public.payroll_items i where i.profile_id = p.id), '[]'::jsonb),
           pb.bank_name, pb.account_number, pb.account_holder
    from public.profiles p
    left join public.payroll_pay pp on pp.profile_id = p.id
    left join public.payroll_bank pb on pb.profile_id = p.id
    where p.status = 'active' and p.role in ('admin','teacher')
    order by p.role, 2;
end $$;

drop function if exists public.get_payroll_run(uuid);
create function public.get_payroll_run(p_run_id uuid)
returns table (line_id uuid, profile_id uuid, full_name text, role text, period text, status text,
               base_salary numeric, allowances numeric, deductions numeric, extra_deduction numeric,
               net numeric, note text, items jsonb,
               bank_name text, account_number text, account_holder text)
language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if not public.has_perm('payroll.manage') then
    raise exception 'You do not have permission to manage payroll.' using errcode = '42501';
  end if;
  return query
    select l.id, l.profile_id, coalesce(nullif(p.full_name,''), p.username), p.role, r.period, r.status,
           l.base_salary, l.allowances, l.deductions, l.extra_deduction, l.net, l.note, l.items,
           pb.bank_name, pb.account_number, pb.account_holder
    from public.payroll_lines l
    join public.payroll_runs r on r.id = l.run_id
    join public.profiles p on p.id = l.profile_id
    left join public.payroll_bank pb on pb.profile_id = l.profile_id
    where l.run_id = p_run_id
    order by p.role, 3;
end $$;

create or replace function public.set_staff_bank(
  p_profile_id uuid, p_bank_name text, p_account_number text, p_account_holder text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare b text := nullif(btrim(p_bank_name), ''); a text := nullif(regexp_replace(btrim(coalesce(p_account_number,'')), '\s+', ' ', 'g'), '');
        h text := nullif(btrim(p_account_holder), '');
begin
  if not public.has_perm('payroll.manage') then
    raise exception 'You do not have permission to manage payroll.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_profile_id and p.role in ('admin','teacher')) then
    raise exception 'That person is not a staff member.';
  end if;
  if a is not null and a !~ '^[0-9A-Za-z][0-9A-Za-z \-]{2,38}$' then
    raise exception 'Account number can only contain letters, numbers, spaces and dashes (3–39 characters).';
  end if;
  if b is null and a is null and h is null then
    delete from public.payroll_bank where profile_id = p_profile_id;
    return jsonb_build_object('ok', true, 'cleared', true);
  end if;
  insert into public.payroll_bank (profile_id, bank_name, account_number, account_holder)
  values (p_profile_id, left(b, 80), a, left(h, 120))
  on conflict (profile_id) do update
    set bank_name = excluded.bank_name, account_number = excluded.account_number,
        account_holder = excluded.account_holder, updated_at = now();
  return jsonb_build_object('ok', true);
end $$;

grant execute on function public.get_payroll_staff() to authenticated;
grant execute on function public.get_payroll_run(uuid) to authenticated;
grant execute on function public.set_staff_bank(uuid,text,text,text) to authenticated;
notify pgrst, 'reload schema';
