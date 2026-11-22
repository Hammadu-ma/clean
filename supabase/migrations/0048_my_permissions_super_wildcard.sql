/* ---------------------------------------------------------------------
   0048 — my_permissions(): return ['*'] for all-permission (Super Admin) roles

   The client models a Super Admin as permissions = ['*']. my_permissions()
   returned the full list of permission ids instead, and the client's live
   permission sync (focus + every 3 min) overwrote ['*'] with that list. The
   '*' marker vanished, so isSuper turned false and the Roles page said
   "system role — only the Super Admin may change its permission set" to the
   Super Admin. Returning the wildcard keeps both sides consistent.
   Idempotent.
   --------------------------------------------------------------------- */
create or replace function public.my_permissions()
returns text[] language sql security definer stable set search_path = public as $$
  select case
    when r.all_permissions then array['*']::text[]
    else coalesce(array(
      select rp.permission_id from public.role_permissions rp
      where rp.role_def_id = r.id
    ), '{}')
  end
  from public.profiles p
  join public.role_defs r on r.id = p.role_def_id
  where p.id = auth.uid() and p.status = 'active' and r.status = 'active';
$$;
revoke all on function public.my_permissions() from public, anon;
grant execute on function public.my_permissions() to authenticated;
notify pgrst, 'reload schema';
