-- 0123_egress_pulse_functions.sql
-- Tiny "has anything changed?" functions. The app polls these (a few bytes)
-- and only downloads the real data when the answer changes. Read-only, run
-- with the caller's rights, so existing RLS and role checks still apply.
-- Additive: no existing function, table or policy is changed.

-- Admin sidebar badge: same count get_bootstrap() reports as pendingFeePayments.
create or replace function public.pending_fee_payments_count(p_year_id text default null)
returns integer language sql stable set search_path to 'public', 'extensions' as $$
  select count(*)::int
  from public.fee_payment_requests r
  join public.fee_items f on f.id = r.fee_item_id
  where f.year_id = coalesce(p_year_id, public.current_year_id())
    and r.status = 'pending';
$$;

-- The caller's own notifications for the year: count, unread count, and a
-- fingerprint of ids + read state (changes on add, delete or mark-read).
create or replace function public.notifications_pulse(p_year_id text default null)
returns jsonb language sql stable set search_path to 'public', 'extensions' as $$
  select jsonb_build_object(
    'n', count(*),
    'u', count(*) filter (where not n.is_read),
    'h', md5(coalesce(string_agg(n.id::text || case when n.is_read then '1' else '0' end, ',' order by n.id), ''))
  )
  from public.notifications n
  where n.profile_id = auth.uid()
    and n.year_id = coalesce(p_year_id, public.current_year_id());
$$;

-- Fingerprint of the caller's conversations for the year (membership via
-- is_conversation_member): conversation activity, message count, unread count.
create or replace function public.messaging_pulse(p_year_id text default null)
returns jsonb language sql stable set search_path to 'public', 'extensions' as $$
  select jsonb_build_object('h', md5(coalesce(string_agg(
    c.id || ':' || c.updated_at::text || ':' || s.cnt::text || ':' || s.unread::text, ',' order by c.id), '')))
  from public.conversations c
  cross join lateral (
    select count(*) as cnt,
           count(*) filter (where not (auth.uid() = any(m.read_by))) as unread
    from public.messages m where m.conversation_id = c.id
  ) s
  where c.year_id = coalesce(p_year_id, public.current_year_id())
    and public.is_conversation_member(c.id);
$$;

-- Fingerprint of one thread: message count, newest message, read receipts.
-- RLS on messages still decides what the caller can see.
create or replace function public.thread_pulse(p_conversation_id text)
returns jsonb language sql stable set search_path to 'public', 'extensions' as $$
  select jsonb_build_object('h', md5(
    count(*)::text || ':' || coalesce(max(m.created_at)::text, '') || ':' ||
    coalesce(sum(coalesce(array_length(m.read_by, 1), 0)), 0)::text))
  from public.messages m
  where m.conversation_id = p_conversation_id;
$$;

revoke all on function public.pending_fee_payments_count(text) from public, anon;
revoke all on function public.notifications_pulse(text) from public, anon;
revoke all on function public.messaging_pulse(text) from public, anon;
revoke all on function public.thread_pulse(text) from public, anon;
grant execute on function public.pending_fee_payments_count(text) to authenticated, service_role;
grant execute on function public.notifications_pulse(text) to authenticated, service_role;
grant execute on function public.messaging_pulse(text) to authenticated, service_role;
grant execute on function public.thread_pulse(text) to authenticated, service_role;
