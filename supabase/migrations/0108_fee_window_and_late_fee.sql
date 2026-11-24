/* ---------------------------------------------------------------------
   0108 — Fee payment window (from → to) and a per-day late fee

   * A fee can now have a payment window: `due_from` (optional start) and
     `due_date` (the last day to pay without penalty — unchanged column).
   * `penalty_per_day` (ETB, 0 = none): for every day AFTER due_date until the
     fee is fully paid, one more penalty unit is charged.
   * The penalty is stored as its own fee line per student
     ("Late fee — Tuition (3 days × 50)", id 'pen-<fee id>'), so balances,
     payments, receipts and reports keep working with no other changes.
     Accrual stops the moment the fee's own amount is fully paid; the late fee
     itself then stays fixed and is paid like any other fee.
   * Waive a late fee = delete that line (delete_fee_item). It is not re-created.
   * Late fees are refreshed (a) instantly when a fee is paid or edited and
     (b) by refresh_fee_penalties(), which the API calls at most every few
     minutes when fee data is read.

   Days are counted in Ethiopian local time (Africa/Addis_Ababa).

   Function naming: create_fee_item_v2 / bulk_create_fee_items_v2 /
   get_student_fee_windows are new names so older callers keep working. The
   0098 functions update_fee_item, list_fee_groups, list_fee_group_students and
   update_fee_group are replaced in place (same names, extra optional args).
   Idempotent — safe to re-run.
   --------------------------------------------------------------------- */

alter table public.fee_items
  add column if not exists due_from          date,
  add column if not exists penalty_per_day   numeric(10,2) not null default 0,
  add column if not exists is_penalty        boolean       not null default false,
  add column if not exists penalty_parent_id text references public.fee_items(id) on delete cascade,
  add column if not exists penalty_waived    boolean       not null default false,
  add column if not exists penalty_final     boolean       not null default false;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'fee_items_penalty_nonneg') then
    alter table public.fee_items add constraint fee_items_penalty_nonneg check (penalty_per_day >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'fee_items_window_order') then
    alter table public.fee_items add constraint fee_items_window_order
      check (due_from is null or due_date is null or due_from <= due_date);
  end if;
end $$;

create unique index if not exists fee_items_penalty_parent_uidx on public.fee_items (penalty_parent_id) where is_penalty;
create index if not exists fee_items_penalty_due_idx on public.fee_items (due_date)
  where penalty_per_day > 0 and not is_penalty and not penalty_waived and not penalty_final;

/* ---------------- validation helper ---------------- */
create or replace function public._fee_window_check(p_from date, p_due date, p_rate numeric)
returns void language plpgsql immutable as $$
begin
  if coalesce(p_rate, 0) < 0 then raise exception 'the late fee per day cannot be negative'; end if;
  if coalesce(p_rate, 0) > 0 and p_due is null then raise exception 'set a due date to charge a late fee'; end if;
  if p_from is not null and p_due is not null and p_from > p_due then
    raise exception 'the "from" date must be on or before the due date';
  end if;
end $$;

/* ---------------- core: keep one fee's late-fee line up to date ---------------- */
create or replace function public.fee_penalty_sync(p_fee_id text)
returns void language plpgsql security definer set search_path = public as $$
declare
  f public.fee_items;
  today date := (now() at time zone 'Africa/Addis_Ababa')::date;
  days int; want numeric; paid_up boolean; rate text;
begin
  select * into f from public.fee_items where id = p_fee_id;
  if f.id is null or f.is_penalty or f.penalty_waived or f.due_date is null or f.penalty_per_day <= 0 then return; end if;

  paid_up := f.paid >= f.amount;
  if paid_up and f.penalty_final then return; end if;        -- accrual already stopped

  days := greatest(0, today - f.due_date);
  want := round(days * f.penalty_per_day, 2);
  rate := trim(trailing '.' from trim(trailing '0' from to_char(f.penalty_per_day, 'FM999999990.00')));

  perform set_config('app.fee_penalty_sync', '1', true);
  if want > 0 then
    insert into public.fee_items (id, student_id, year_id, term_id, label, amount, paid, due_date, payments, is_penalty, penalty_parent_id)
    values ('pen-' || f.id, f.student_id, f.year_id, f.term_id,
            format('Late fee — %s (%s day%s × %s)', f.label, days, case when days = 1 then '' else 's' end, rate),
            want, 0, f.due_date, '[]'::jsonb, true, f.id)
    on conflict (id) do update
      set amount = greatest(excluded.amount, public.fee_items.paid), label = excluded.label, updated_at = now();
  else
    delete from public.fee_items where id = 'pen-' || f.id and paid = 0;   -- e.g. due date moved later
  end if;
  perform set_config('app.fee_penalty_sync', '', true);

  if f.penalty_final is distinct from paid_up then
    update public.fee_items set penalty_final = paid_up where id = f.id;
  end if;
end $$;

/* Run for every overdue fee whose late fee is out of date. Safe for anyone to
   call: it takes no input and only applies date arithmetic. */
create or replace function public.refresh_fee_penalties()
returns int language plpgsql security definer set search_path = public as $$
declare
  today date := (now() at time zone 'Africa/Addis_Ababa')::date;
  r record; n int := 0;
begin
  for r in
    select f.id from public.fee_items f
     where not f.is_penalty and f.penalty_per_day > 0 and not f.penalty_waived and not f.penalty_final
       and f.due_date is not null and f.due_date < today
       and public.year_is_open(f.year_id)
       and (select c.amount from public.fee_items c where c.id = 'pen-' || f.id)
           is distinct from round((today - f.due_date) * f.penalty_per_day, 2)
  loop
    perform public.fee_penalty_sync(r.id);
    n := n + 1;
  end loop;
  return n;
end $$;

/* ---------------- triggers ---------------- */
create or replace function public._fee_penalty_trg()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.fee_penalty_sync(new.id);
  return null;
end $$;
drop trigger if exists trg_fee_penalty_sync on public.fee_items;
create trigger trg_fee_penalty_sync
  after insert or update of paid, amount, due_date, penalty_per_day on public.fee_items
  for each row when (not new.is_penalty and new.penalty_per_day > 0)
  execute function public._fee_penalty_trg();

-- Deleting a late-fee line waives it (so it is not re-created). Deleting a fee
-- by hand is refused while its late fee has payments recorded.
create or replace function public._fee_penalty_before_delete()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.is_penalty then
    if coalesce(current_setting('app.fee_penalty_sync', true), '') <> '1' then
      update public.fee_items set penalty_waived = true where id = old.penalty_parent_id;
    end if;
  elsif pg_trigger_depth() = 1
        and exists (select 1 from public.fee_items c where c.penalty_parent_id = old.id and c.paid > 0) then
    raise exception 'this fee''s late fee already has payments recorded, so it cannot be removed';
  end if;
  return old;
end $$;
drop trigger if exists trg_fee_penalty_before_delete on public.fee_items;
create trigger trg_fee_penalty_before_delete before delete on public.fee_items
  for each row execute function public._fee_penalty_before_delete();

-- Notifications: say "Late fee charged" for late-fee lines, and show the window.
create or replace function public.trg_notify_fee_item()
returns trigger language plpgsql security definer set search_path = public as $$
declare amt text := trim(to_char(new.amount, 'FM999,999,990.00'));
begin
  perform public._notify_profiles(
    public._student_profile_ids(array[new.student_id]), 'fee',
    case when new.is_penalty then 'Late fee charged' else 'New fee added' end,
    new.label || ' — ' || amt
      || case when new.is_penalty then ''
              when new.due_date is null then ''
              when new.due_from is not null then ' (pay ' || to_char(new.due_from, 'DD Mon') || ' – ' || to_char(new.due_date, 'DD Mon YYYY') || ')'
              else ' (due ' || to_char(new.due_date, 'DD Mon YYYY') || ')' end
      || case when not new.is_penalty and new.penalty_per_day > 0
              then '. Late fee ' || trim(to_char(new.penalty_per_day, 'FM999,999,990.00')) || ' per day after the due date.' else '' end);
  return null;
end $$;

/* ---------------- create ---------------- */
create or replace function public.create_fee_item_v2(
  p_student_id text, p_label text, p_amount numeric, p_due_date date default null, p_year_id text default null,
  p_id text default null, p_due_from date default null, p_penalty_per_day numeric default 0)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  fid text := coalesce(nullif(btrim(p_id), ''), 'fee-' || replace(gen_random_uuid()::text, '-', ''));
  yr text := coalesce(nullif(p_year_id, ''), public.current_year_id());
  rate numeric := coalesce(p_penalty_per_day, 0);
begin
  if not public.has_perm('fees.manage') then raise exception 'not permitted' using errcode = '42501'; end if;
  if not public.can_view_student(p_student_id) then raise exception 'not permitted' using errcode = '42501'; end if;
  if coalesce(btrim(p_label), '') = '' then raise exception 'a label is required'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'amount must be positive'; end if;
  if not public.year_is_open(yr) then raise exception 'academic year % is closed', yr using errcode = '42501'; end if;
  if public.fee_is_whitelisted(p_student_id, yr) then
    raise exception 'this student is on the billing whitelist — remove them from it to bill them';
  end if;
  perform public._fee_window_check(p_due_from, p_due_date, rate);

  insert into public.fee_items (id, student_id, label, amount, paid, due_date, due_from, penalty_per_day, year_id, payments)
  values (fid, p_student_id, btrim(p_label), p_amount, 0, p_due_date, p_due_from, rate, yr, '[]'::jsonb);

  perform public.log_action('fees.create', fid, format('%s — %s', btrim(p_label), p_amount));
  return jsonb_build_object('feeItemId', fid);
end $$;

create or replace function public.bulk_create_fee_items_v2(
  p_year_id text, p_label text, p_amount numeric, p_due_date date,
  p_class_id text default null, p_section_id text default null,
  p_due_from date default null, p_penalty_per_day numeric default 0)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  yr text := coalesce(nullif(p_year_id, ''), public.current_year_id());
  rate numeric := coalesce(p_penalty_per_day, 0);
  n int;
begin
  perform public._fees_manage();
  if not public.year_is_open(yr) then raise exception 'academic year % is closed', yr using errcode = '42501'; end if;
  if coalesce(btrim(p_label), '') = '' then raise exception 'a label is required'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'amount must be positive'; end if;
  perform public._fee_window_check(p_due_from, p_due_date, rate);

  with ins as (
    insert into public.fee_items (id, student_id, year_id, label, amount, paid, due_date, due_from, penalty_per_day, payments)
    select 'fee-' || replace(gen_random_uuid()::text, '-', ''), s.student_id, yr, btrim(p_label), p_amount, 0,
           p_due_date, p_due_from, rate, '[]'::jsonb
      from (select distinct e.student_id from public.enrollments e
             where e.year_id = yr and e.status = 'active'
               and (nullif(p_class_id, '') is null or e.class_id = p_class_id)
               and (nullif(p_section_id, '') is null or e.section_id = p_section_id)) s
    returning 1)                               -- whitelisted students are skipped by trigger
  select count(*) into n from ins;

  perform public.log_action('fees.bulk_create', null, format('%s × %s students', btrim(p_label), n));
  return jsonb_build_object('created', n);
end $$;

/* ---------------- edit one fee ---------------- */
drop function if exists public.update_fee_item(text, text, numeric, date);
create or replace function public.update_fee_item(
  p_fee_item_id text, p_label text, p_amount numeric, p_due_date date default null,
  p_due_from date default null, p_penalty_per_day numeric default null, p_set_window boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare f public.fee_items; new_from date; new_rate numeric;
begin
  perform public._fees_manage();
  select * into f from public.fee_items where id = p_fee_item_id for update;
  if f.id is null then raise exception 'fee item not found'; end if;
  if f.is_penalty then raise exception 'late fees are calculated automatically — delete the line to waive it'; end if;
  if not public.year_is_open(f.year_id) then raise exception 'academic year % is closed', f.year_id using errcode = '42501'; end if;
  if coalesce(btrim(p_label), '') = '' then raise exception 'a label is required'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'amount must be positive'; end if;
  if p_amount < f.paid then raise exception 'amount cannot be below what is already paid (%)', f.paid; end if;

  new_from := case when p_set_window then p_due_from else f.due_from end;
  new_rate := case when p_set_window then coalesce(p_penalty_per_day, 0) else f.penalty_per_day end;
  perform public._fee_window_check(new_from, p_due_date, new_rate);

  update public.fee_items
     set label = btrim(p_label), amount = p_amount, due_date = p_due_date, due_from = new_from, penalty_per_day = new_rate
   where id = f.id;
  perform public.log_action('fees.update', f.id, format('%s: %s → %s', btrim(p_label), f.amount, p_amount));
  return jsonb_build_object('updated', 1);
end $$;

/* ---------------- groups (identity now includes window + rate) ---------------- */
drop function if exists public.list_fee_groups(text);
create or replace function public.list_fee_groups(p_year_id text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare yr text := coalesce(p_year_id, public.current_year_id());
begin
  perform public._fees_manage();
  return coalesce((select jsonb_agg(to_jsonb(x) order by x."dueDate" desc nulls last, x.label) from (
    select f.label, f.amount, f.due_date as "dueDate", f.due_from as "dueFrom", f.penalty_per_day as "penaltyPerDay",
           count(*)::int as students,
           count(*) filter (where f.paid > 0)::int as "withPayments",
           sum(f.amount)::numeric as billed, sum(f.paid)::numeric as collected
      from public.fee_items f where f.year_id = yr and not f.is_penalty
     group by f.label, f.amount, f.due_date, f.due_from, f.penalty_per_day) x), '[]'::jsonb);
end $$;

drop function if exists public.list_fee_group_students(text, text, numeric, date);
create or replace function public.list_fee_group_students(
  p_year_id text, p_label text, p_amount numeric, p_due_date date default null,
  p_due_from date default null, p_penalty_per_day numeric default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public._fees_manage();
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.name) from (
    select f.id as "feeItemId", f.student_id as "studentId",
           trim(s.first_name || ' ' || coalesce(s.middle_name || ' ', '') || s.last_name) as name,
           f.amount, f.paid
      from public.fee_items f join public.students s on s.id = f.student_id
     where f.year_id = coalesce(p_year_id, public.current_year_id()) and not f.is_penalty
       and f.label = p_label and f.amount = p_amount and f.due_date is not distinct from p_due_date
       and f.due_from is not distinct from p_due_from and f.penalty_per_day = coalesce(p_penalty_per_day, 0)) x), '[]'::jsonb);
end $$;

drop function if exists public.update_fee_group(text, text, numeric, date, text, numeric, date, text[]);
create or replace function public.update_fee_group(
  p_year_id text, p_label text, p_amount numeric, p_due_date date,
  p_new_label text, p_new_amount numeric, p_new_due date, p_fee_item_ids text[] default null,
  p_due_from date default null, p_penalty_per_day numeric default 0,
  p_new_due_from date default null, p_new_penalty_per_day numeric default null, p_set_window boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  yr text := coalesce(p_year_id, public.current_year_id()); n int; skipped int;
  old_rate numeric := coalesce(p_penalty_per_day, 0);
  new_from date; new_rate numeric;
begin
  perform public._fees_manage();
  if not public.year_is_open(yr) then raise exception 'academic year % is closed', yr using errcode = '42501'; end if;
  if coalesce(btrim(p_new_label), '') = '' then raise exception 'a label is required'; end if;
  if p_new_amount is null or p_new_amount <= 0 then raise exception 'amount must be positive'; end if;

  new_from := case when p_set_window then p_new_due_from else p_due_from end;
  new_rate := case when p_set_window then coalesce(p_new_penalty_per_day, 0) else old_rate end;
  perform public._fee_window_check(new_from, p_new_due, new_rate);

  select count(*) into skipped from public.fee_items f
   where f.year_id = yr and not f.is_penalty and f.label = p_label and f.amount = p_amount
     and f.due_date is not distinct from p_due_date and f.due_from is not distinct from p_due_from and f.penalty_per_day = old_rate
     and (p_fee_item_ids is null or f.id = any(p_fee_item_ids)) and f.paid > p_new_amount;

  update public.fee_items f
     set label = btrim(p_new_label), amount = p_new_amount, due_date = p_new_due, due_from = new_from, penalty_per_day = new_rate
   where f.year_id = yr and not f.is_penalty and f.label = p_label and f.amount = p_amount
     and f.due_date is not distinct from p_due_date and f.due_from is not distinct from p_due_from and f.penalty_per_day = old_rate
     and (p_fee_item_ids is null or f.id = any(p_fee_item_ids)) and f.paid <= p_new_amount;
  get diagnostics n = row_count;
  perform public.log_action('fees.update_group', p_label, format('%s students → %s / %s', n, btrim(p_new_label), p_new_amount));
  return jsonb_build_object('updated', n, 'skippedAlreadyPaidMore', skipped);
end $$;

/* ---------------- delete (also guards late-fee payments) ---------------- */
create or replace function public.delete_fee_item(p_fee_item_id text)
returns jsonb language plpgsql security definer as $$
declare f public.fee_items;
begin
  if not public.has_perm('fees.manage') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into f from public.fee_items where id = p_fee_item_id;
  if f.id is null then return jsonb_build_object('deleted', 0); end if;
  if f.paid > 0 then
    raise exception 'cannot delete a fee item that already has payments recorded against it';
  end if;

  delete from public.fee_items where id = f.id;
  perform public.log_action(case when f.is_penalty then 'fees.waive_late_fee' else 'fees.delete' end, p_fee_item_id, f.label);
  return jsonb_build_object('deleted', 1);
end $$;

/* ---------------- window info for the ledger (read-only) ---------------- */
create or replace function public.get_student_fee_windows(p_student_id text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.can_view_student(p_student_id) then raise exception 'not permitted' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
            'id', f.id, 'dueFrom', f.due_from, 'penaltyPerDay', f.penalty_per_day, 'penaltyWaived', f.penalty_waived))
          from public.fee_items f
         where f.student_id = p_student_id and not f.is_penalty
           and (f.due_from is not null or f.penalty_per_day > 0 or f.penalty_waived)), '[]'::jsonb);
end $$;

/* ---------------- grants ---------------- */
do $$ declare f text; begin
  foreach f in array array[
    'create_fee_item_v2(text,text,numeric,date,text,text,date,numeric)',
    'bulk_create_fee_items_v2(text,text,numeric,date,text,text,date,numeric)',
    'update_fee_item(text,text,numeric,date,date,numeric,boolean)',
    'list_fee_groups(text)',
    'list_fee_group_students(text,text,numeric,date,date,numeric)',
    'update_fee_group(text,text,numeric,date,text,numeric,date,text[],date,numeric,date,numeric,boolean)',
    'delete_fee_item(text)',
    'get_student_fee_windows(text)',
    'refresh_fee_penalties()']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  revoke all on function public.fee_penalty_sync(text) from public, anon, authenticated;
  revoke all on function public._fee_window_check(date, date, numeric) from public, anon;
end $$;
notify pgrst, 'reload schema';
