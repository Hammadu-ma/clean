/* ---------------------------------------------------------------------
   0098 — Fees: edit added fees, remove a fee from some students, billing whitelist

   * update_fee_item        edit one student's fee (label / amount / due date)
   * list_fee_groups        fees the school added, grouped (same label+amount+due)
   * list_fee_group_students  who is billed in a group
   * update_fee_group       edit a whole group (or only the selected students)
   * remove_fee_from_students  delete unpaid fee items for selected students,
                            optionally adding them to the whitelist
   * fee_whitelist          students who must NOT be billed (all years, or one)
       - a BEFORE INSERT trigger on fee_items skips whitelisted students, so it
         covers bulk add, templates, library sales and single adds alike
       - create_fee_item additionally raises a clear error for a whitelisted student

   Safety: fees with payments are never deleted; an edit can't push the amount
   below what was already paid. Needs fees.manage. Idempotent.
   --------------------------------------------------------------------- */

create table if not exists public.fee_whitelist (
  id          uuid primary key default gen_random_uuid(),
  student_id  text not null references public.students(id) on delete cascade,
  year_id     text,                                  -- null = every year
  reason      text,
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now()
);
create unique index if not exists ux_fee_whitelist on public.fee_whitelist (student_id, coalesce(year_id, ''));
alter table public.fee_whitelist enable row level security;
revoke all on public.fee_whitelist from anon, authenticated;

create or replace function public.fee_is_whitelisted(p_student_id text, p_year_id text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.fee_whitelist w
                  where w.student_id = p_student_id and (w.year_id is null or w.year_id = p_year_id));
$$;

-- Whitelisted students are never billed, whichever code path inserts the fee.
create or replace function public._fee_items_skip_whitelisted()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if public.fee_is_whitelisted(new.student_id, new.year_id) then
    return null;                                   -- silently skip this row
  end if;
  return new;
end $$;
drop trigger if exists trg_fee_items_skip_whitelisted on public.fee_items;
create trigger trg_fee_items_skip_whitelisted before insert on public.fee_items
  for each row execute function public._fee_items_skip_whitelisted();

create or replace function public._fees_manage() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.has_perm('fees.manage') then raise exception 'not permitted' using errcode = '42501'; end if;
end $$;

-- single add: explicit, friendly error instead of a silent skip
create or replace function public.create_fee_item(
  p_student_id text, p_label text, p_amount numeric, p_due_date date default null,
  p_year_id text default null)
returns jsonb language plpgsql security definer as $$
declare
  fid text := 'fee-' || replace(gen_random_uuid()::text, '-', '');
  yr text := coalesce(p_year_id, public.current_year_id());
begin
  if not public.has_perm('fees.manage') then raise exception 'not permitted' using errcode = '42501'; end if;
  if not public.can_view_student(p_student_id) then raise exception 'not permitted' using errcode = '42501'; end if;
  if coalesce(btrim(p_label), '') = '' then raise exception 'a label is required'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'amount must be positive'; end if;
  if not public.year_is_open(yr) then raise exception 'academic year % is closed', yr using errcode = '42501'; end if;
  if public.fee_is_whitelisted(p_student_id, yr) then
    raise exception 'this student is on the billing whitelist — remove them from it to bill them';
  end if;
  insert into public.fee_items (id, student_id, label, amount, paid, due_date, year_id, payments)
  values (fid, p_student_id, btrim(p_label), p_amount, 0, p_due_date, yr, '[]'::jsonb);
  perform public.log_action('fees.create', fid, format('%s — %s', btrim(p_label), p_amount));
  return jsonb_build_object('feeItemId', fid);
end $$;
grant execute on function public.create_fee_item(text,text,numeric,date,text) to authenticated;

/* ---------------- edit one fee ---------------- */
create or replace function public.update_fee_item(
  p_fee_item_id text, p_label text, p_amount numeric, p_due_date date default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare f public.fee_items;
begin
  perform public._fees_manage();
  select * into f from public.fee_items where id = p_fee_item_id for update;
  if f.id is null then raise exception 'fee item not found'; end if;
  if not public.year_is_open(f.year_id) then raise exception 'academic year % is closed', f.year_id using errcode = '42501'; end if;
  if coalesce(btrim(p_label), '') = '' then raise exception 'a label is required'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'amount must be positive'; end if;
  if p_amount < f.paid then raise exception 'amount cannot be below what is already paid (%)', f.paid; end if;
  update public.fee_items set label = btrim(p_label), amount = p_amount, due_date = p_due_date where id = f.id;
  perform public.log_action('fees.update', f.id, format('%s: %s → %s', btrim(p_label), f.amount, p_amount));
  return jsonb_build_object('updated', 1);
end $$;

/* ---------------- groups ---------------- */
create or replace function public.list_fee_groups(p_year_id text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare yr text := coalesce(p_year_id, public.current_year_id());
begin
  perform public._fees_manage();
  return coalesce((select jsonb_agg(to_jsonb(x) order by x."dueDate" desc nulls last, x.label) from (
    select f.label, f.amount, f.due_date as "dueDate",
           count(*)::int as students,
           count(*) filter (where f.paid > 0)::int as "withPayments",
           sum(f.amount)::numeric as billed, sum(f.paid)::numeric as collected
      from public.fee_items f where f.year_id = yr
     group by f.label, f.amount, f.due_date) x), '[]'::jsonb);
end $$;

create or replace function public.list_fee_group_students(
  p_year_id text, p_label text, p_amount numeric, p_due_date date default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public._fees_manage();
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.name) from (
    select f.id as "feeItemId", f.student_id as "studentId",
           trim(s.first_name || ' ' || coalesce(s.middle_name || ' ', '') || s.last_name) as name,
           f.amount, f.paid
      from public.fee_items f join public.students s on s.id = f.student_id
     where f.year_id = coalesce(p_year_id, public.current_year_id())
       and f.label = p_label and f.amount = p_amount and f.due_date is not distinct from p_due_date) x), '[]'::jsonb);
end $$;

create or replace function public.update_fee_group(
  p_year_id text, p_label text, p_amount numeric, p_due_date date,
  p_new_label text, p_new_amount numeric, p_new_due date, p_fee_item_ids text[] default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare yr text := coalesce(p_year_id, public.current_year_id()); n int; skipped int;
begin
  perform public._fees_manage();
  if not public.year_is_open(yr) then raise exception 'academic year % is closed', yr using errcode = '42501'; end if;
  if coalesce(btrim(p_new_label), '') = '' then raise exception 'a label is required'; end if;
  if p_new_amount is null or p_new_amount <= 0 then raise exception 'amount must be positive'; end if;

  select count(*) into skipped from public.fee_items f
   where f.year_id = yr and f.label = p_label and f.amount = p_amount and f.due_date is not distinct from p_due_date
     and (p_fee_item_ids is null or f.id = any(p_fee_item_ids)) and f.paid > p_new_amount;

  update public.fee_items f set label = btrim(p_new_label), amount = p_new_amount, due_date = p_new_due
   where f.year_id = yr and f.label = p_label and f.amount = p_amount and f.due_date is not distinct from p_due_date
     and (p_fee_item_ids is null or f.id = any(p_fee_item_ids)) and f.paid <= p_new_amount;
  get diagnostics n = row_count;
  perform public.log_action('fees.update_group', p_label, format('%s students → %s / %s', n, btrim(p_new_label), p_new_amount));
  return jsonb_build_object('updated', n, 'skippedAlreadyPaidMore', skipped);
end $$;

/* ---------------- remove from some ---------------- */
create or replace function public.remove_fee_from_students(
  p_fee_item_ids text[], p_whitelist boolean default false, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare removed int := 0; kept int := 0; sids text[]; wl int := 0;
begin
  perform public._fees_manage();
  select count(*) into kept from public.fee_items where id = any(p_fee_item_ids) and paid > 0;
  with del as (delete from public.fee_items where id = any(p_fee_item_ids) and paid = 0 returning student_id)
  select array_agg(distinct student_id), count(*) into sids, removed from del;
  removed := coalesce(removed, 0);
  -- only students whose fee was really removed are whitelisted (not those kept because they paid)
  if p_whitelist and sids is not null then
    insert into public.fee_whitelist (student_id, year_id, reason, created_by)
    select s, null, nullif(btrim(p_reason), ''), auth.uid() from unnest(sids) s
    on conflict do nothing;
    get diagnostics wl = row_count;
  end if;
  perform public.log_action('fees.remove_from_students', null, format('%s removed, %s kept (payments), %s whitelisted', removed, kept, wl));
  return jsonb_build_object('removed', removed, 'keptBecausePaid', kept, 'whitelisted', wl);
end $$;

/* ---------------- whitelist ---------------- */
create or replace function public.fee_whitelist_list(p_search text default null, p_limit int default 100, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare n int; res jsonb;
begin
  perform public._fees_manage();
  select count(*) into n from public.fee_whitelist w join public.students s on s.id = w.student_id
   where p_search is null or p_search = '' or (s.first_name || ' ' || s.last_name) ilike '%' || p_search || '%';
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into res from (
    select w.id, w.student_id as "studentId",
           trim(s.first_name || ' ' || coalesce(s.middle_name || ' ', '') || s.last_name) as name,
           w.year_id as "yearId", w.reason, w.created_at as "createdAt"
      from public.fee_whitelist w join public.students s on s.id = w.student_id
     where p_search is null or p_search = '' or (s.first_name || ' ' || s.last_name) ilike '%' || p_search || '%'
     order by s.first_name, s.last_name
     limit least(greatest(coalesce(p_limit,100),1),500) offset greatest(coalesce(p_offset,0),0)) x;
  return jsonb_build_object('total', n, 'rows', res);
end $$;

create or replace function public.fee_whitelist_add(
  p_student_ids text[], p_reason text default null, p_year_id text default null, p_waive_unpaid boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare added int; waived int := 0;
begin
  perform public._fees_manage();
  if coalesce(array_length(p_student_ids, 1), 0) = 0 then raise exception 'choose at least one student'; end if;
  if array_length(p_student_ids, 1) > 500 then raise exception 'too many students at once (max 500)'; end if;
  insert into public.fee_whitelist (student_id, year_id, reason, created_by)
  select s.id, nullif(p_year_id, ''), nullif(btrim(p_reason), ''), auth.uid()
    from public.students s where s.id = any(p_student_ids)
  on conflict do nothing;
  get diagnostics added = row_count;
  if p_waive_unpaid then
    delete from public.fee_items f
     where f.student_id = any(p_student_ids) and f.paid = 0
       and (nullif(p_year_id, '') is null or f.year_id = p_year_id);
    get diagnostics waived = row_count;
  end if;
  perform public.log_action('fees.whitelist_add', null, format('%s students, %s unpaid fees waived', added, waived));
  return jsonb_build_object('added', added, 'waivedUnpaid', waived);
end $$;

create or replace function public.fee_whitelist_remove(p_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform public._fees_manage();
  delete from public.fee_whitelist where id = p_id::uuid;
  get diagnostics n = row_count;
  perform public.log_action('fees.whitelist_remove', p_id, null);
  return jsonb_build_object('removed', n);
end $$;

do $$ declare f text; begin
  foreach f in array array[
    'fee_is_whitelisted(text,text)', 'update_fee_item(text,text,numeric,date)', 'list_fee_groups(text)',
    'list_fee_group_students(text,text,numeric,date)', 'update_fee_group(text,text,numeric,date,text,numeric,date,text[])',
    'remove_fee_from_students(text[],boolean,text)', 'fee_whitelist_list(text,int,int)',
    'fee_whitelist_add(text[],text,text,boolean)', 'fee_whitelist_remove(text)']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
notify pgrst, 'reload schema';
