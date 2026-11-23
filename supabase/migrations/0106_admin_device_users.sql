/* "All devices" is now organised by person: one row per user with how many
   devices are signed in. Tapping a user loads that person's devices with the
   existing admin_list_devices(p_user_id => ...). Same permission guard.      */

create or replace function public.admin_list_device_users(
  p_status text default 'active', p_search text default null, p_limit int default 50, p_offset int default 0)
returns table (user_id uuid, username text, full_name text, role text,
               active_count bigint, ended_count bigint, last_active_at timestamptz, total_count bigint)
language plpgsql stable security definer set search_path to 'public', 'auth'
as $$
declare
  q text := nullif(btrim(coalesce(p_search, '')), '');
  lim int := least(greatest(coalesce(p_limit, 50), 1), 200);
  off int := greatest(coalesce(p_offset, 0), 0);
begin
  perform public.devices_guard(null);
  return query
  with base as (
    select s.user_id as uid_, d.device_name as dn, d.ip as ip_, true as act,
           coalesce(d.last_active_at, s.refreshed_at at time zone 'UTC', s.updated_at, s.created_at) as la
    from auth.sessions s left join public.device_sessions d on d.session_id = s.id
    union all
    select d.user_id, d.device_name, d.ip, false, d.last_active_at
    from public.device_sessions d
    where not exists (select 1 from auth.sessions s where s.id = d.session_id)
  ), joined as (
    select b.*, p.username as un, p.full_name as fn, p.role as rl
    from base b join public.profiles p on p.id = b.uid_
    where q is null or p.full_name ilike '%' || q || '%' or p.username ilike '%' || q || '%'
          or coalesce(b.dn, '') ilike '%' || q || '%' or coalesce(b.ip_, '') ilike '%' || q || '%'
  ), grouped as (
    select j.uid_, max(j.un) as un, max(j.fn) as fn, max(j.rl) as rl,
           count(*) filter (where j.act) as a, count(*) filter (where not j.act) as e, max(j.la) as la
    from joined j group by j.uid_
  ), filtered as (
    select * from grouped g
    where coalesce(p_status, 'all') = 'all'
       or (p_status = 'active' and g.a > 0) or (p_status = 'ended' and g.e > 0)
  ), counted as (select count(*) as n from filtered)
  select f.uid_, f.un, f.fn, f.rl, f.a, f.e, f.la, c.n
  from filtered f cross join counted c
  order by (f.a > 0) desc, f.la desc nulls last, lower(f.fn)
  limit lim offset off;
end $$;

revoke execute on function public.admin_list_device_users(text, text, int, int) from public, anon;
grant execute on function public.admin_list_device_users(text, text, int, int) to authenticated, service_role;
