/* ===========================================================================
   0111 — automatic audit-log retention (7 days) + daily export reminder
   ---------------------------------------------------------------------------
   Every day at 03:00 UTC (06:00 Addis Ababa) audit_retention_run():
     1. deletes audit entries older than 7 days,
     2. records ONE audit entry saying how many were removed (so the cleanup
        itself is never silent),
     3. notifies every active Super Admin (role with all permissions) once a
        day while any entry has 3 days or less left, telling them how many
        entries are about to be deleted and when the oldest goes — with a link
        to the Audit log page to export.
   To change the policy edit keep_days / warn_days below and re-run this file.
   Safe to re-run.
   =========================================================================== */

create extension if not exists pg_cron;

create or replace function public.audit_retention_run()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  keep_days constant int := 7;   -- entries older than this are deleted
  warn_days constant int := 3;   -- start reminding when this many days are left
  removed bigint := 0;
  expiring bigint := 0;
  oldest timestamptz;
  notified int := 0;
begin
  delete from public.audit_log where at < now() - make_interval(days => keep_days);
  get diagnostics removed = row_count;

  if removed > 0 then
    insert into public.audit_log (actor_id, actor_name, action, target, detail)
    values (null, 'System', 'audit.purge', 'Audit log',
            format('Automatically removed %s entries older than %s days', removed, keep_days));
  end if;

  -- Entries with <= warn_days left before they are deleted.
  select count(*), min(at) into expiring, oldest
  from public.audit_log
  where at < now() - make_interval(days => keep_days - warn_days)
    and action <> 'audit.purge';

  if expiring > 0 then
    insert into public.notifications (profile_id, type, title, body, target_route)
    select p.id, 'system', 'Export the audit log',
           format('%s audit entries will be deleted automatically within %s days (the oldest on %s). Export the log now if you need to keep it.',
                  expiring, warn_days,
                  to_char((oldest + make_interval(days => keep_days)) at time zone 'Africa/Addis_Ababa', 'DD Mon YYYY')),
           '/admin/audit'
    from public.profiles p
    join public.role_defs r on r.id = p.role_def_id
    where r.all_permissions and p.status = 'active'
      and not exists (
        select 1 from public.notifications n
        where n.profile_id = p.id and n.title = 'Export the audit log' and n.created_at >= date_trunc('day', now())
      );
    get diagnostics notified = row_count;
  end if;

  return jsonb_build_object('removed', removed, 'expiring', expiring, 'notified', notified);
end $$;

revoke execute on function public.audit_retention_run() from public, anon, authenticated;

select cron.schedule('audit-retention-daily', '0 3 * * *', $$select public.audit_retention_run()$$);
