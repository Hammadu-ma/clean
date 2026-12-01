/* Store: borrowers and richer history (two read-only functions).

   1. get_store_borrowers : the staff who have borrowed from the store, with what is out / overdue.
   2. get_store_history   : closed store records with filters (outcome, period, search) and counts.
   Both need the store.manage permission. Nothing existing is changed; the staff profile function
   and its per-tab permissions (staff_profile.*) are left exactly as they are. */

create or replace function public.get_store_borrowers(p_search text default null, p_limit int default 100, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare s text := lower(nullif(btrim(coalesce(p_search, '')), '')); t date := public._store_today(); res jsonb;
begin
  if not public.has_perm('store.manage') then raise exception 'You do not have permission to manage the store.' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.overdue desc, x.units_out desc, x.last_activity desc), '[]'::jsonb) into res from (
    select p.id as borrower_id,
           coalesce(nullif(p.full_name, ''), p.username) as name,
           coalesce(rd.name, initcap(p.role)) as role_name,
           p.staff_no,
           coalesce(sum(l.qty) filter (where l.status = 'issued' and not l.consumed), 0)::int as units_out,
           (count(*) filter (where l.status = 'issued' and not l.consumed and l.due_date < t))::int as overdue,
           (count(*) filter (where l.status = 'requested'))::int as pending,
           (count(*))::int as total,
           max(coalesce(l.returned_at, l.issued_at, l.requested_at)) as last_activity,
           (select string_agg(q.n, ', ') from (
              select distinct i2.name as n from public.store_loans l2 join public.store_items i2 on i2.id = l2.item_id
               where l2.borrower_id = p.id and l2.status = 'issued' and not l2.consumed order by 1 limit 3) q) as items_out
      from public.store_loans l
      join public.profiles p on p.id = l.borrower_id
      left join public.role_defs rd on rd.id = p.role_def_id
     where s is null or lower(coalesce(p.full_name, p.username, '')) like '%' || s || '%'
     group by p.id, p.full_name, p.username, p.role, p.staff_no, rd.name
     order by 6 desc, 5 desc, 9 desc
     limit least(greatest(coalesce(p_limit, 100), 1), 300) offset greatest(coalesce(p_offset, 0), 0)
  ) x;
  return res;
end $$;

/* outcome: all | returned | damaged | lost | handed_out | declined | cancelled
   p_days : only records from the last N days (null = all time) */
create or replace function public.get_store_history(p_outcome text default 'all', p_days int default null,
  p_search text default null, p_limit int default 50, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare s text := lower(nullif(btrim(coalesce(p_search, '')), '')); res jsonb; counts jsonb; rows_ jsonb;
begin
  if not public.has_perm('store.manage') then raise exception 'You do not have permission to manage the store.' using errcode = '42501'; end if;
  with base as (
    select l.*, i.name as item_name, i.kind as item_kind, coalesce(nullif(b.full_name, ''), b.username) as borrower_name,
           case when l.status = 'rejected' then 'declined'
                when l.status = 'cancelled' then 'cancelled'
                when l.status = 'issued' and l.consumed then 'handed_out'
                when l.return_condition = 'lost' then 'lost'
                when l.return_condition = 'damaged' then 'damaged'
                else 'returned' end as outcome,
           coalesce(l.returned_at, l.issued_at, l.decided_at, l.requested_at) as closed_at
      from public.store_loans l
      join public.store_items i on i.id = l.item_id
      join public.profiles b on b.id = l.borrower_id
     where (l.status in ('returned', 'rejected', 'cancelled') or (l.status = 'issued' and l.consumed))
       and (s is null or lower(i.name) like '%' || s || '%' or lower(coalesce(b.full_name, b.username, '')) like '%' || s || '%')
       and (p_days is null or coalesce(l.returned_at, l.issued_at, l.decided_at, l.requested_at) >= now() - make_interval(days => p_days))
  )
  select coalesce(jsonb_object_agg(o, n), '{}'::jsonb) into counts
    from (select outcome as o, count(*) as n from base group by outcome) c;
  with base as (
    select l.*, i.name as item_name, i.kind as item_kind, coalesce(nullif(b.full_name, ''), b.username) as borrower_name,
           case when l.status = 'rejected' then 'declined'
                when l.status = 'cancelled' then 'cancelled'
                when l.status = 'issued' and l.consumed then 'handed_out'
                when l.return_condition = 'lost' then 'lost'
                when l.return_condition = 'damaged' then 'damaged'
                else 'returned' end as outcome,
           coalesce(l.returned_at, l.issued_at, l.decided_at, l.requested_at) as closed_at
      from public.store_loans l
      join public.store_items i on i.id = l.item_id
      join public.profiles b on b.id = l.borrower_id
     where (l.status in ('returned', 'rejected', 'cancelled') or (l.status = 'issued' and l.consumed))
       and (s is null or lower(i.name) like '%' || s || '%' or lower(coalesce(b.full_name, b.username, '')) like '%' || s || '%')
       and (p_days is null or coalesce(l.returned_at, l.issued_at, l.decided_at, l.requested_at) >= now() - make_interval(days => p_days))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'item_name', x.item_name, 'item_kind', x.item_kind, 'borrower_id', x.borrower_id,
           'borrower_name', x.borrower_name, 'qty', x.qty, 'purpose', x.purpose, 'outcome', x.outcome,
           'requested_at', x.requested_at, 'issued_at', x.issued_at, 'returned_at', x.returned_at, 'due_date', x.due_date,
           'return_condition', x.return_condition, 'return_note', x.return_note, 'decision_note', x.decision_note,
           'issued_by_name', public._store_name(x.issued_by), 'returned_by_name', public._store_name(x.returned_by),
           'decided_by_name', public._store_name(x.decided_by), 'closed_at', x.closed_at) order by x.closed_at desc), '[]'::jsonb)
    into rows_
    from (select * from base where coalesce(p_outcome, 'all') = 'all' or outcome = p_outcome
           order by closed_at desc
           limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) x;
  return jsonb_build_object('counts', counts, 'rows', rows_);
end $$;

revoke execute on function public.get_store_borrowers(text, int, int) from public, anon;
revoke execute on function public.get_store_history(text, int, text, int, int) from public, anon;
grant execute on function public.get_store_borrowers(text, int, int) to authenticated;
grant execute on function public.get_store_history(text, int, text, int, int) to authenticated;
