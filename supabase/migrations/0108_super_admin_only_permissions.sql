/* ---------------------------------------------------------------------
   0108 — Two new permissions, super admin only by default

   * fees.analysis  "View payment analysis"
       School-wide billed / collected / outstanding totals and the library vs
       school fee breakdown (fee_source_stats). Per-student ledgers still only
       need fees.view.
   * devices.track  "Track devices"
       READ-ONLY view of every signed-in device (who, where, IP, last active).
       Signing a device out or removing it still needs devices.manage, which
       now includes tracking.

   "Super admin only by default": the Super Admin role has every permission
   automatically; no other role is granted either new permission, and the
   admin role's default devices.manage grant (0103) is removed. A super admin
   can still grant any of them to a role in Roles & permissions.
   Idempotent — safe to re-run.
   --------------------------------------------------------------------- */

insert into public.permissions (id, name, description, category) values
  ('fees.analysis', 'View payment analysis',
   'See school-wide billed, collected and outstanding totals and the library vs school fee breakdown.', 'Fees'),
  ('devices.track', 'Track devices',
   'See every signed-in device (who, where, IP, last active). Cannot sign devices out or remove them.', 'System')
on conflict (id) do nothing;

delete from public.role_permissions where role_def_id = 'admin' and permission_id = 'devices.manage';

/* Listing (target is null) is allowed with devices.track OR devices.manage.
   Acting on a person's devices (target given) still needs devices.manage. */
create or replace function public.devices_guard(p_target uuid)
returns void language plpgsql stable security definer set search_path to 'public'
as $$
declare caller_role text; target_role text;
begin
  if p_target is null then
    if not (public.has_perm('devices.track') or public.has_perm('devices.manage')) then
      raise exception 'You do not have permission to track devices.' using errcode = '42501';
    end if;
    return;
  end if;
  if not public.has_perm('devices.manage') then
    raise exception 'You do not have permission to manage devices.' using errcode = '42501';
  end if;
  select role_def_id into caller_role from public.profiles where id = auth.uid();
  select role_def_id into target_role from public.profiles where id = p_target;
  if target_role = 'superadmin' and caller_role is distinct from 'superadmin' then
    raise exception 'Only a super administrator can manage this person''s devices.' using errcode = '42501';
  end if;
end $$;

/* Payment analysis: totals are only for fees.analysis (was: admin / fees.view / library.manage). */
create or replace function public.fee_source_stats(p_year_id text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare yr text := coalesce(p_year_id, public.current_year_id()); res jsonb;
begin
  if not public.has_perm('fees.analysis') then
    raise exception 'You do not have permission to view payment analysis.' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'library', jsonb_build_object(
        'billed',      coalesce(sum(f.amount) filter (where lib), 0),
        'collected',   coalesce(sum(f.paid)   filter (where lib), 0),
        'outstanding', coalesce(sum(greatest(f.amount - f.paid, 0)) filter (where lib), 0)),
    'school', jsonb_build_object(
        'billed',      coalesce(sum(f.amount) filter (where not lib), 0),
        'collected',   coalesce(sum(f.paid)   filter (where not lib), 0),
        'outstanding', coalesce(sum(greatest(f.amount - f.paid, 0)) filter (where not lib), 0)),
    'total', jsonb_build_object(
        'billed',      coalesce(sum(f.amount), 0),
        'collected',   coalesce(sum(f.paid), 0),
        'outstanding', coalesce(sum(greatest(f.amount - f.paid, 0)), 0)))
  into res
  from (select i.amount, i.paid, (i.label like 'Book: %' or i.label like 'Lost book: %') as lib
          from public.fee_items i where i.year_id = yr) f;
  return res;
end $$;

revoke all on function public.fee_source_stats(text) from public, anon;
grant execute on function public.fee_source_stats(text) to authenticated;
notify pgrst, 'reload schema';
