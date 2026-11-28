/* 0112 — real device identity.

   Before: a "device" was an Auth session, so every login created a new row.
   Now the API sends a long-lived per-browser id (HttpOnly cookie `sms_did`)
   inside p_info->>'device_id'. Effects:
   - public.user_devices remembers every browser a user has signed in from.
   - One browser = one row in the Devices list: a new login from a known
     browser replaces that browser's earlier session record (its old tokens
     were overwritten in the cookie, so they are unreachable anyway).
     Records ended by an admin are kept as history.
   - A sign-in from an unknown browser, for a user who already has known
     browsers, writes a `device.new_login` audit entry.
   Same signature as 0103, so existing grants stay in place. */

alter table public.device_sessions add column if not exists device_id text;
create index if not exists device_sessions_device_idx on public.device_sessions (user_id, device_id);

create table if not exists public.user_devices (
  user_id       uuid not null references public.profiles(id) on delete cascade,
  device_id     text not null check (device_id ~ '^[0-9a-f]{32}$'),
  first_seen_at timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  primary key (user_id, device_id)
);
alter table public.user_devices enable row level security;  -- no policies: functions only

create or replace function public.register_device_session(p_info jsonb)
returns void language plpgsql security definer set search_path to 'public', 'auth'
as $$
declare
  sid uuid := nullif(auth.jwt()->>'session_id', '')::uuid;
  uid uuid := auth.uid();
  model text := nullif(left(btrim(coalesce(p_info->>'model', '')), 80), '');
  did text := case when p_info->>'device_id' ~ '^[0-9a-f]{32}$' then p_info->>'device_id' end;
  is_new boolean := false;
  dname text := coalesce(nullif(left(btrim(coalesce(p_info->>'name', '')), 80), ''), 'Unknown device');
begin
  if sid is null or uid is null then return; end if;
  if not exists (select 1 from auth.sessions s where s.id = sid and s.user_id = uid) then return; end if;

  -- Unknown browser for a user who already has known ones = a new device.
  -- (A user's very first known browser is not "new".)
  if did is not null and not exists (select 1 from public.device_sessions where session_id = sid) then
    is_new := exists (select 1 from public.user_devices where user_id = uid)
          and not exists (select 1 from public.user_devices where user_id = uid and device_id = did);
  end if;

  insert into public.device_sessions as d
    (session_id, user_id, device_id, device_name, device_model, device_type, os, os_version, browser, browser_version,
     ip, city, region, country, user_agent)
  values
    (sid, uid, did, dname, model,
     case when p_info->>'type' in ('phone','tablet','desktop') then p_info->>'type' else 'desktop' end,
     left(p_info->>'os', 40), left(p_info->>'os_version', 40),
     left(p_info->>'browser', 40), left(p_info->>'browser_version', 40),
     left(p_info->>'ip', 64), left(p_info->>'city', 80), left(p_info->>'region', 80), left(p_info->>'country', 8),
     left(p_info->>'user_agent', 400))
  on conflict (session_id) do update set
    last_active_at  = now(),
    device_id       = coalesce(d.device_id, excluded.device_id),
    -- a request without the model hint must not wipe a model we already know
    device_name     = case when excluded.device_model is null then d.device_name else excluded.device_name end,
    device_model    = coalesce(excluded.device_model, d.device_model),
    device_type     = excluded.device_type,
    os              = coalesce(excluded.os, d.os),
    os_version      = coalesce(excluded.os_version, d.os_version),
    browser         = coalesce(excluded.browser, d.browser),
    browser_version = coalesce(excluded.browser_version, d.browser_version),
    ip              = coalesce(excluded.ip, d.ip),
    city            = coalesce(excluded.city, d.city),
    region          = coalesce(excluded.region, d.region),
    country         = coalesce(excluded.country, d.country),
    user_agent      = coalesce(excluded.user_agent, d.user_agent);

  if did is not null then
    insert into public.user_devices (user_id, device_id) values (uid, did)
    on conflict (user_id, device_id) do update set last_seen_at = now();

    -- One browser, one record: end this browser's older sessions (their tokens
    -- were replaced in the cookie) and drop their ended records. Admin-ended
    -- records (terminated_at set) stay as history.
    delete from auth.sessions s
     using public.device_sessions o
     where o.user_id = uid and o.device_id = did and o.session_id <> sid and s.id = o.session_id;
    delete from public.device_sessions x
     where x.user_id = uid and x.device_id = did and x.session_id <> sid and x.terminated_at is null
       and not exists (select 1 from auth.sessions s where s.id = x.session_id);
  end if;

  if is_new then
    insert into public.audit_log (actor_id, actor_name, action, target, detail)
    values (uid, coalesce((select full_name from public.profiles where id = uid), ''), 'device.new_login', uid::text,
            dname || coalesce(' · ' || nullif(btrim(concat_ws(', ', p_info->>'city', p_info->>'country')), ''), ''));
  end if;

  -- keep the history tidy: drop ended records after 60 days, forget browsers unused for ~13 months
  delete from public.device_sessions x
   where x.last_active_at < now() - interval '60 days'
     and not exists (select 1 from auth.sessions s where s.id = x.session_id);
  delete from public.user_devices where user_id = uid and last_seen_at < now() - interval '400 days';
end $$;
