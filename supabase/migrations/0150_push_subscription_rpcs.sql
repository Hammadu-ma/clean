/* Push subscriptions — the two functions api/push/subscribe.ts and unsubscribe.ts call.
   They were referenced by the API but never created, so every subscribe/unsubscribe
   failed (100% error rate). A device endpoint belongs to whoever signed in last on it;
   each user keeps at most their 10 most recent devices. */

create or replace function public.save_push_subscription(
  p_endpoint text, p_subscription jsonb, p_user_agent text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'Not signed in.' using errcode = '42501'; end if;
  if p_endpoint is null or p_endpoint !~* '^https://' or char_length(p_endpoint) > 2048 then
    raise exception 'This device subscription is not valid.';
  end if;

  insert into public.push_subscriptions (endpoint, profile_id, subscription, user_agent)
  values (p_endpoint, uid, p_subscription, nullif(left(coalesce(p_user_agent, ''), 500), ''))
  on conflict (endpoint) do update
    set profile_id = excluded.profile_id,
        subscription = excluded.subscription,
        user_agent = excluded.user_agent,
        updated_at = now();

  delete from public.push_subscriptions
   where profile_id = uid
     and endpoint in (select endpoint from public.push_subscriptions
                      where profile_id = uid
                      order by updated_at desc offset 10);
  return jsonb_build_object('saved', true);
end $$;

create or replace function public.remove_push_subscription(p_endpoint text)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare uid uuid := auth.uid(); n int;
begin
  if uid is null then raise exception 'Not signed in.' using errcode = '42501'; end if;
  delete from public.push_subscriptions where endpoint = p_endpoint and profile_id = uid;
  get diagnostics n = row_count;
  return jsonb_build_object('removed', n > 0);
end $$;

revoke all on function public.save_push_subscription(text, jsonb, text) from public, anon;
revoke all on function public.remove_push_subscription(text) from public, anon;
grant execute on function public.save_push_subscription(text, jsonb, text) to authenticated;
grant execute on function public.remove_push_subscription(text) to authenticated;
