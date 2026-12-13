/* ---------------------------------------------------------------------
   0195 — "Approve added fees" permission (fees.approve)

   * Anyone with fees.manage can still ASK to add a fee (single or bulk), but unless
     they also hold fees.approve the fee is NOT created: it is stored as a pending request
     (fee_requests) and changes nothing — it is not billed, shown or counted anywhere.
   * Anyone with fees.approve adds fees directly, with no extra step.
   * A person with fees.approve reviews pending requests (approve = the fee is created
     exactly as asked; reject = nothing is created).
   * Super admin only by default (all_permissions roles have it automatically; no other
     role is granted it) — grantable to any role in Roles & permissions.
   * Older/other ways of adding fees (create_fee_item, bulk_create_fee_items,
     apply_fee_template) are limited to fees.approve so they cannot bypass the approval.
   Idempotent — safe to re-run.
   --------------------------------------------------------------------- */

insert into public.permissions (id, name, description, category) values
  ('fees.approve', 'Approve added fees',
   'Add fees without needing approval, and approve or reject fees that other staff added. Without it, a fee added by someone with Manage fees stays pending until approved.', 'Fees')
on conflict (id) do nothing;

create table if not exists public.fee_requests (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null check (kind in ('single', 'bulk')),
  payload       jsonb not null,
  summary       text not null,
  status        text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  requested_by  uuid default auth.uid(),
  requested_at  timestamptz not null default now(),
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text,
  result        jsonb
);
alter table public.fee_requests enable row level security;   -- no policies: reached only through the functions below
create index if not exists fee_requests_status_idx on public.fee_requests (status, requested_at desc);

/* ---- shared checks + the real creators (no permission checks: callers decide) ---- */
create or replace function public._fee_item_check(p_student_id text, p_label text, p_amount numeric, p_due_date date,
                                                   p_year_id text, p_due_from date, p_penalty numeric)
returns void language plpgsql security definer set search_path = public as $$
declare yr text := coalesce(nullif(p_year_id, ''), public.current_year_id());
begin
  if coalesce(btrim(p_label), '') = '' then raise exception 'a label is required'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'amount must be positive'; end if;
  if not public.year_is_open(yr) then raise exception 'academic year % is closed', yr using errcode = '42501'; end if;
  if public.fee_is_whitelisted(p_student_id, yr) then
    raise exception 'this student is on the billing whitelist — remove them from it to bill them';
  end if;
  perform public._fee_window_check(p_due_from, p_due_date, coalesce(p_penalty, 0));
end $$;

create or replace function public._fee_item_do(p_student_id text, p_label text, p_amount numeric, p_due_date date,
                                                p_year_id text, p_id text, p_due_from date, p_penalty numeric)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  fid text := coalesce(nullif(btrim(p_id), ''), 'fee-' || replace(gen_random_uuid()::text, '-', ''));
  yr text := coalesce(nullif(p_year_id, ''), public.current_year_id());
  rate numeric := coalesce(p_penalty, 0);
begin
  perform public._fee_item_check(p_student_id, p_label, p_amount, p_due_date, yr, p_due_from, rate);
  insert into public.fee_items (id, student_id, label, amount, paid, due_date, due_from, penalty_per_day, year_id, payments)
  values (fid, p_student_id, btrim(p_label), p_amount, 0, p_due_date, p_due_from, rate, yr, '[]'::jsonb);
  perform public.log_action('fees.create', fid, format('%s — %s', btrim(p_label), p_amount));
  return jsonb_build_object('feeItemId', fid);
end $$;

create or replace function public._fee_bulk_check(p_year_id text, p_label text, p_amount numeric, p_due_date date,
                                                   p_due_from date, p_penalty numeric)
returns void language plpgsql security definer set search_path = public as $$
declare yr text := coalesce(nullif(p_year_id, ''), public.current_year_id());
begin
  if not public.year_is_open(yr) then raise exception 'academic year % is closed', yr using errcode = '42501'; end if;
  if coalesce(btrim(p_label), '') = '' then raise exception 'a label is required'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'amount must be positive'; end if;
  perform public._fee_window_check(p_due_from, p_due_date, coalesce(p_penalty, 0));
end $$;

create or replace function public._fee_bulk_do(p_year_id text, p_label text, p_amount numeric, p_due_date date,
                                                p_class_id text, p_section_id text, p_due_from date, p_penalty numeric)
returns jsonb language plpgsql security definer set search_path = public as $$
declare yr text := coalesce(nullif(p_year_id, ''), public.current_year_id()); rate numeric := coalesce(p_penalty, 0); n int;
begin
  perform public._fee_bulk_check(yr, p_label, p_amount, p_due_date, p_due_from, rate);
  with ins as (
    insert into public.fee_items (id, student_id, year_id, label, amount, paid, due_date, due_from, penalty_per_day, payments)
    select 'fee-' || replace(gen_random_uuid()::text, '-', ''), s.student_id, yr, btrim(p_label), p_amount, 0,
           p_due_date, p_due_from, rate, '[]'::jsonb
      from (select distinct e.student_id from public.enrollments e
             where e.year_id = yr and e.status = 'active'
               and (nullif(p_class_id, '') is null or e.class_id = p_class_id)
               and (nullif(p_section_id, '') is null or e.section_id = p_section_id)) s
    returning 1)
  select count(*) into n from ins;
  perform public.log_action('fees.bulk_create', null, format('%s × %s students', btrim(p_label), n));
  return jsonb_build_object('created', n);
end $$;

/* ---- public entry points: same names/signatures the app already calls ---- */
create or replace function public.create_fee_item_v2(p_student_id text, p_label text, p_amount numeric, p_due_date date default null,
  p_year_id text default null, p_id text default null, p_due_from date default null, p_penalty_per_day numeric default 0)
returns jsonb language plpgsql security definer set search_path = public as $$
declare rid uuid; sname text; yr text := coalesce(nullif(p_year_id, ''), public.current_year_id());
begin
  if not public.has_perm('fees.manage') then raise exception 'not permitted' using errcode = '42501'; end if;
  if not public.can_view_student(p_student_id) then raise exception 'not permitted' using errcode = '42501'; end if;
  perform public._fee_item_check(p_student_id, p_label, p_amount, p_due_date, yr, p_due_from, p_penalty_per_day);

  if public.has_perm('fees.approve') then
    return public._fee_item_do(p_student_id, p_label, p_amount, p_due_date, yr, p_id, p_due_from, p_penalty_per_day);
  end if;

  select btrim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')) into sname from public.students s where s.id = p_student_id;
  insert into public.fee_requests (kind, payload, summary) values (
    'single',
    jsonb_build_object('student_id', p_student_id, 'label', btrim(p_label), 'amount', p_amount, 'due_date', p_due_date,
                       'year_id', yr, 'id', nullif(btrim(coalesce(p_id, '')), ''), 'due_from', p_due_from, 'penalty', coalesce(p_penalty_per_day, 0)),
    format('%s — %s for %s', btrim(p_label), p_amount, coalesce(nullif(sname, ''), p_student_id)))
  returning id into rid;
  perform public.log_action('fees.request', rid::text, format('Fee waiting for approval: %s — %s', btrim(p_label), p_amount));
  return jsonb_build_object('pending', true, 'requestId', rid);
end $$;

create or replace function public.bulk_create_fee_items_v2(p_year_id text, p_label text, p_amount numeric, p_due_date date,
  p_class_id text default null, p_section_id text default null, p_due_from date default null, p_penalty_per_day numeric default 0)
returns jsonb language plpgsql security definer set search_path = public as $$
declare rid uuid; yr text := coalesce(nullif(p_year_id, ''), public.current_year_id()); scope text;
begin
  perform public._fees_manage();
  perform public._fee_bulk_check(yr, p_label, p_amount, p_due_date, p_due_from, p_penalty_per_day);

  if public.has_perm('fees.approve') then
    return public._fee_bulk_do(yr, p_label, p_amount, p_due_date, p_class_id, p_section_id, p_due_from, p_penalty_per_day);
  end if;

  select case when nullif(p_class_id, '') is null then 'whole school'
              else coalesce((select c.name from public.classes c where c.id = p_class_id), p_class_id)
                   || coalesce(' / ' || (select s.name from public.sections s where s.id = nullif(p_section_id, '')), '') end into scope;
  insert into public.fee_requests (kind, payload, summary) values (
    'bulk',
    jsonb_build_object('year_id', yr, 'label', btrim(p_label), 'amount', p_amount, 'due_date', p_due_date,
                       'class_id', nullif(p_class_id, ''), 'section_id', nullif(p_section_id, ''), 'due_from', p_due_from, 'penalty', coalesce(p_penalty_per_day, 0)),
    format('%s — %s for %s', btrim(p_label), p_amount, scope))
  returning id into rid;
  perform public.log_action('fees.request', rid::text, format('Bulk fee waiting for approval: %s — %s (%s)', btrim(p_label), p_amount, scope));
  return jsonb_build_object('pending', true, 'requestId', rid);
end $$;

/* ---- review ---- */
create or replace function public.list_fee_requests(p_status text default 'pending')
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare approver boolean := public.has_perm('fees.approve');
begin
  if not (approver or public.has_perm('fees.manage')) then raise exception 'not permitted' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', r.id, 'kind', r.kind, 'summary', r.summary, 'status', r.status, 'note', r.decision_note,
             'requestedAt', r.requested_at, 'decidedAt', r.decided_at,
             'requestedBy', (select p.full_name from public.profiles p where p.id = r.requested_by),
             'decidedBy', (select p.full_name from public.profiles p where p.id = r.decided_by),
             'mine', r.requested_by = auth.uid(),
             'result', r.result) order by r.requested_at desc)
      from (select * from public.fee_requests x
             where (p_status is null or x.status = p_status)
               and (approver or x.requested_by = auth.uid())
             order by x.requested_at desc limit 100) r), '[]'::jsonb);
end $$;

create or replace function public.review_fee_request(p_id uuid, p_decision text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.fee_requests; res jsonb; pl jsonb;
begin
  if not public.has_perm('fees.approve') then raise exception 'not permitted' using errcode = '42501'; end if;
  if p_decision not in ('approve', 'reject') then raise exception 'decision must be approve or reject'; end if;
  select * into r from public.fee_requests where id = p_id for update;
  if r.id is null then raise exception 'request not found'; end if;
  if r.status <> 'pending' then raise exception 'this request was already %', r.status; end if;
  pl := r.payload;

  if p_decision = 'approve' then
    if r.kind = 'single' then
      res := public._fee_item_do(pl->>'student_id', pl->>'label', (pl->>'amount')::numeric, nullif(pl->>'due_date', '')::date,
                                 pl->>'year_id', pl->>'id', nullif(pl->>'due_from', '')::date, (pl->>'penalty')::numeric);
    else
      res := public._fee_bulk_do(pl->>'year_id', pl->>'label', (pl->>'amount')::numeric, nullif(pl->>'due_date', '')::date,
                                 pl->>'class_id', pl->>'section_id', nullif(pl->>'due_from', '')::date, (pl->>'penalty')::numeric);
    end if;
  end if;

  update public.fee_requests
     set status = case p_decision when 'approve' then 'approved' else 'rejected' end,
         decided_by = auth.uid(), decided_at = now(), decision_note = nullif(btrim(coalesce(p_note, '')), ''), result = res
   where id = p_id;
  perform public.log_action('fees.request.' || p_decision, p_id::text, r.summary);
  return jsonb_build_object('status', p_decision, 'result', res);
end $$;

/* ---- close the side doors: other ways of adding fees need fees.approve ---- */
create or replace function public.create_fee_item(p_student_id text, p_label text, p_amount numeric, p_due_date date default null,
  p_year_id text default null, p_id text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.has_perm('fees.manage') then raise exception 'not permitted' using errcode = '42501'; end if;
  if not public.has_perm('fees.approve') then raise exception 'Adding a fee needs approval — use Add fee in Fees so it can be sent for approval.' using errcode = '42501'; end if;
  if not public.can_view_student(p_student_id) then raise exception 'not permitted' using errcode = '42501'; end if;
  return public._fee_item_do(p_student_id, p_label, p_amount, p_due_date, p_year_id, p_id, null, 0);
end $$;

create or replace function public.create_fee_item(p_student_id text, p_label text, p_amount numeric, p_due_date date default null,
  p_year_id text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  return public.create_fee_item(p_student_id, p_label, p_amount, p_due_date, p_year_id, null::text);
end $$;

create or replace function public.bulk_create_fee_items(p_year_id text default null, p_class_id text default null, p_section_id text default null,
  p_label text default null, p_amount numeric default null, p_due_date date default null)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.has_perm('fees.manage') then raise exception 'not permitted' using errcode = '42501'; end if;
  if not public.has_perm('fees.approve') then raise exception 'Adding a fee needs approval — use Bulk add in Fees so it can be sent for approval.' using errcode = '42501'; end if;
  return public._fee_bulk_do(p_year_id, p_label, p_amount, p_due_date, p_class_id, p_section_id, null, 0);
end $$;

do $$
declare def text;
begin
  select pg_get_functiondef('public.apply_fee_template(text)'::regprocedure) into def;
  if def not ilike '%fees.approve%' then
    def := replace(def, E'  if not public.has_perm(''fees.manage'') then',
                        E'  if not public.has_perm(''fees.approve'') then\n    raise exception ''Applying a fee template needs the Approve added fees permission'' using errcode = ''42501'';\n  end if;\n  if not public.has_perm(''fees.manage'') then');
    execute def;
  end if;
end $$;

/* internal helpers are not callable from the client */
revoke execute on function public._fee_item_check(text,text,numeric,date,text,date,numeric),
  public._fee_item_do(text,text,numeric,date,text,text,date,numeric),
  public._fee_bulk_check(text,text,numeric,date,date,numeric),
  public._fee_bulk_do(text,text,numeric,date,text,text,date,numeric) from public, anon, authenticated;
