/* 0103 — device tracker (like Telegram's "Devices").

   Supabase Auth already keeps one row per signed-in session in auth.sessions;
   deleting that row signs the device out immediately (the API checks the
   session on every request and the refresh token is removed with it).
   What Auth does NOT know is the real device: it only sees our server. So the
   API reports each session's device (model, OS, browser, place, IP) to
   register_device_session(), which stores it in public.device_sessions.

   - Everyone: see their own signed-in devices, end one, or end all others.
   - Admins (devices.manage): see every device, end it, sign a user out
     everywhere, or remove a record from history.
   All access is through the functions below; the table has RLS on and no
   direct policies. */

insert into public.permissions (id, name, description, category) values
  ('devices.manage', 'Manage devices', 'See every signed-in device, sign devices out and remove them from the list.', 'System')
on conflict (id) do nothing;
insert into public.role_permissions (role_def_id, permission_id) values ('admin', 'devices.manage') on conflict do nothing;

create table if not exists public.device_sessions (
  session_id     uuid primary key,
  user_id        uuid not null references public.profiles(id) on delete cascade,
  device_name    text not null default 'Unknown device',
  device_model   text,
  device_type    text not null default 'desktop' check (device_type in ('phone','tablet','desktop')),
  os             text,
  os_version     text,
  browser        text,
  browser_version text,
  ip             text,
  city           text,
  region         text,
  country        text,
  user_agent     text,
  created_at     timestamptz not null default now(),
  last_active_at timestamptz not null default now(),
  terminated_at  timestamptz,
  terminated_by  uuid references public.profiles(id) on delete set null
);
create index if not exists device_sessions_user_idx on public.device_sessions (user_id, last_active_at desc);
alter table public.device_sessions enable row level security;

/* ---------- API reports the current device (runs as the signed-in user) ---------- */
create or replace function public.register_device_session(p_info jsonb)
returns void language plpgsql security definer set search_path to 'public', 'auth'
as $$
declare
  sid uuid := nullif(auth.jwt()->>'session_id', '')::uuid;
  uid uuid := auth.uid();
  model text := nullif(left(btrim(coalesce(p_info->>'model', '')), 80), '');
begin
  if sid is null or uid is null then return; end if;
  if not exists (select 1 from auth.sessions s where s.id = sid and s.user_id = uid) then return; end if;

  insert into public.device_sessions as d
    (session_id, user_id, device_name, device_model, device_type, os, os_version, browser, browser_version,
     ip, city, region, country, user_agent)
  values
    (sid, uid,
     coalesce(nullif(left(btrim(coalesce(p_info->>'name', '')), 80), ''), 'Unknown device'),
     model,
     case when p_info->>'type' in ('phone','tablet','desktop') then p_info->>'type' else 'desktop' end,
     left(p_info->>'os', 40), left(p_info->>'os_version', 40),
     left(p_info->>'browser', 40), left(p_info->>'browser_version', 40),
     left(p_info->>'ip', 64), left(p_info->>'city', 80), left(p_info->>'region', 80), left(p_info->>'country', 8),
     left(p_info->>'user_agent', 400))
  on conflict (session_id) do update set
    last_active_at  = now(),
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

  -- keep the history tidy: drop ended records after 60 days
  delete from public.device_sessions x
   where x.last_active_at < now() - interval '60 days'
     and not exists (select 1 from auth.sessions s where s.id = x.session_id);
end $$;

create or replace function public.touch_device_session()
returns void language plpgsql security definer set search_path to 'public', 'auth'
as $$
declare sid uuid := nullif(auth.jwt()->>'session_id', '')::uuid;
begin
  if sid is null or auth.uid() is null then return; end if;
  update public.device_sessions set last_active_at = now()
   where session_id = sid and user_id = auth.uid() and last_active_at < now() - interval '2 minutes';
end $$;

/* ---------- my devices ---------- */
create or replace function public.list_my_devices()
returns table (session_id uuid, device_name text, device_model text, device_type text, os text, os_version text,
               browser text, browser_version text, ip text, city text, region text, country text,
               created_at timestamptz, last_active_at timestamptz, is_current boolean)
language plpgsql stable security definer set search_path to 'public', 'auth'
as $$
declare sid uuid := nullif(auth.jwt()->>'session_id', '')::uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  return query
    select s.id,
           coalesce(d.device_name, 'Unknown device'), d.device_model, coalesce(d.device_type, 'desktop'),
           d.os, d.os_version, d.browser, d.browser_version, d.ip, d.city, d.region, d.country,
           coalesce(d.created_at, s.created_at),
           coalesce(d.last_active_at, s.refreshed_at at time zone 'UTC', s.updated_at, s.created_at),
           (s.id = sid)
    from auth.sessions s
    left join public.device_sessions d on d.session_id = s.id
    where s.user_id = auth.uid()
    order by (s.id = sid) desc, 14 desc;
end $$;

create or replace function public.terminate_my_device(p_session_id uuid)
returns void language plpgsql security definer set search_path to 'public', 'auth'
as $$
declare sid uuid := nullif(auth.jwt()->>'session_id', '')::uuid; n int;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_session_id = sid then raise exception 'Use Sign out to leave this device.'; end if;
  delete from auth.sessions where id = p_session_id and user_id = auth.uid();
  get diagnostics n = row_count;
  if n = 0 then raise exception 'Device not found.'; end if;
  update public.device_sessions set terminated_at = now(), terminated_by = auth.uid() where session_id = p_session_id;
end $$;

create or replace function public.terminate_other_devices()
returns int language plpgsql security definer set search_path to 'public', 'auth'
as $$
declare sid uuid := nullif(auth.jwt()->>'session_id', '')::uuid; n int;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  update public.device_sessions set terminated_at = now(), terminated_by = auth.uid()
   where user_id = auth.uid() and session_id <> coalesce(sid, '00000000-0000-0000-0000-000000000000'::uuid)
     and exists (select 1 from auth.sessions s where s.id = session_id);
  delete from auth.sessions where user_id = auth.uid() and id <> coalesce(sid, '00000000-0000-0000-0000-000000000000'::uuid);
  get diagnostics n = row_count;
  return n;
end $$;

/* ---------- admin ---------- */
create or replace function public.devices_guard(p_target uuid)
returns void language plpgsql stable security definer set search_path to 'public'
as $$
declare caller_role text; target_role text;
begin
  if not public.has_perm('devices.manage') then
    raise exception 'You do not have permission to manage devices.' using errcode = '42501';
  end if;
  if p_target is not null then
    select role_def_id into caller_role from public.profiles where id = auth.uid();
    select role_def_id into target_role from public.profiles where id = p_target;
    if target_role = 'superadmin' and caller_role is distinct from 'superadmin' then
      raise exception 'Only a super administrator can manage this person''s devices.' using errcode = '42501';
    end if;
  end if;
end $$;

create or replace function public.admin_list_devices(
  p_user_id uuid default null, p_status text default 'all', p_search text default null,
  p_limit int default 100, p_offset int default 0)
returns table (session_id uuid, user_id uuid, username text, full_name text, role text,
               device_name text, device_model text, device_type text, os text, os_version text,
               browser text, browser_version text, ip text, city text, region text, country text,
               created_at timestamptz, last_active_at timestamptz, active boolean, is_current boolean,
               terminated_at timestamptz, terminated_by_name text, total_count bigint)
language plpgsql stable security definer set search_path to 'public', 'auth'
as $$
declare
  sid uuid := nullif(auth.jwt()->>'session_id', '')::uuid;
  q text := nullif(btrim(coalesce(p_search, '')), '');
  lim int := least(greatest(coalesce(p_limit, 100), 1), 200);
  off int := greatest(coalesce(p_offset, 0), 0);
begin
  perform public.devices_guard(null);
  return query
  with base as (
    select s.id as sid_, s.user_id as uid_, d.device_name as dn, d.device_model as dm, d.device_type as dt,
           d.os as os_, d.os_version as osv, d.browser as br, d.browser_version as brv, d.ip as ip_,
           d.city as ci, d.region as rg, d.country as co,
           coalesce(d.created_at, s.created_at) as cr,
           coalesce(d.last_active_at, s.refreshed_at at time zone 'UTC', s.updated_at, s.created_at) as la,
           true as act, d.terminated_at as ta, d.terminated_by as tb
    from auth.sessions s left join public.device_sessions d on d.session_id = s.id
    union all
    select d.session_id, d.user_id, d.device_name, d.device_model, d.device_type, d.os, d.os_version,
           d.browser, d.browser_version, d.ip, d.city, d.region, d.country, d.created_at, d.last_active_at,
           false, d.terminated_at, d.terminated_by
    from public.device_sessions d
    where not exists (select 1 from auth.sessions s where s.id = d.session_id)
  ), joined as (
    select b.*, p.username as un, p.full_name as fn, p.role as rl, tp.full_name as tbn
    from base b
    join public.profiles p on p.id = b.uid_
    left join public.profiles tp on tp.id = b.tb
    where (p_user_id is null or b.uid_ = p_user_id)
      and (coalesce(p_status, 'all') = 'all'
           or (p_status = 'active' and b.act) or (p_status = 'ended' and not b.act))
      and (q is null or p.full_name ilike '%' || q || '%' or p.username ilike '%' || q || '%'
           or coalesce(b.dn, '') ilike '%' || q || '%' or coalesce(b.ip_, '') ilike '%' || q || '%')
  ), counted as (select count(*) as n from joined)
  select j.sid_, j.uid_, j.un, j.fn, j.rl,
         coalesce(j.dn, 'Unknown device'), j.dm, coalesce(j.dt, 'desktop'), j.os_, j.osv, j.br, j.brv, j.ip_, j.ci, j.rg, j.co,
         j.cr, j.la, j.act, (j.sid_ = sid), j.ta, j.tbn, c.n
  from joined j cross join counted c
  order by j.act desc, j.la desc
  limit lim offset off;
end $$;

create or replace function public.admin_terminate_device(p_session_id uuid)
returns void language plpgsql security definer set search_path to 'public', 'auth'
as $$
declare sid uuid := nullif(auth.jwt()->>'session_id', '')::uuid; owner_id uuid; me_name text; n int;
begin
  select user_id into owner_id from auth.sessions where id = p_session_id;
  if owner_id is null then select user_id into owner_id from public.device_sessions where session_id = p_session_id; end if;
  if owner_id is null then raise exception 'Device not found.'; end if;
  perform public.devices_guard(owner_id);
  if p_session_id = sid then raise exception 'Use Sign out to leave this device.'; end if;

  delete from auth.sessions where id = p_session_id;
  update public.device_sessions set terminated_at = coalesce(terminated_at, now()), terminated_by = auth.uid()
   where session_id = p_session_id;
  select full_name into me_name from public.profiles where id = auth.uid();
  insert into public.audit_log (actor_id, actor_name, action, target, detail)
  values (auth.uid(), coalesce(me_name, ''), 'device.terminate', owner_id::text, p_session_id::text);
end $$;

create or replace function public.admin_remove_device(p_session_id uuid)
returns void language plpgsql security definer set search_path to 'public', 'auth'
as $$
declare sid uuid := nullif(auth.jwt()->>'session_id', '')::uuid; owner_id uuid; me_name text;
begin
  select user_id into owner_id from auth.sessions where id = p_session_id;
  if owner_id is null then select user_id into owner_id from public.device_sessions where session_id = p_session_id; end if;
  if owner_id is null then raise exception 'Device not found.'; end if;
  perform public.devices_guard(owner_id);
  if p_session_id = sid then raise exception 'Use Sign out to leave this device.'; end if;

  delete from auth.sessions where id = p_session_id;          -- ends it first if it is still signed in
  delete from public.device_sessions where session_id = p_session_id;
  select full_name into me_name from public.profiles where id = auth.uid();
  insert into public.audit_log (actor_id, actor_name, action, target, detail)
  values (auth.uid(), coalesce(me_name, ''), 'device.remove', owner_id::text, p_session_id::text);
end $$;

create or replace function public.admin_terminate_user_devices(p_user_id uuid)
returns int language plpgsql security definer set search_path to 'public', 'auth'
as $$
declare sid uuid := coalesce(nullif(auth.jwt()->>'session_id', '')::uuid, '00000000-0000-0000-0000-000000000000'::uuid);
        n int; me_name text;
begin
  perform public.devices_guard(p_user_id);
  update public.device_sessions set terminated_at = now(), terminated_by = auth.uid()
   where user_id = p_user_id and session_id <> sid and terminated_at is null
     and exists (select 1 from auth.sessions s where s.id = session_id);
  delete from auth.sessions where user_id = p_user_id and id <> sid;
  get diagnostics n = row_count;
  select full_name into me_name from public.profiles where id = auth.uid();
  insert into public.audit_log (actor_id, actor_name, action, target, detail)
  values (auth.uid(), coalesce(me_name, ''), 'device.terminate_all', p_user_id::text, n::text || ' device(s)');
  return n;
end $$;

revoke execute on function public.register_device_session(jsonb), public.touch_device_session(),
  public.list_my_devices(), public.terminate_my_device(uuid), public.terminate_other_devices(),
  public.devices_guard(uuid), public.admin_list_devices(uuid, text, text, int, int),
  public.admin_terminate_device(uuid), public.admin_remove_device(uuid), public.admin_terminate_user_devices(uuid)
  from public, anon;
grant execute on function public.register_device_session(jsonb), public.touch_device_session(),
  public.list_my_devices(), public.terminate_my_device(uuid), public.terminate_other_devices(),
  public.admin_list_devices(uuid, text, text, int, int),
  public.admin_terminate_device(uuid), public.admin_remove_device(uuid), public.admin_terminate_user_devices(uuid)
  to authenticated, service_role;
