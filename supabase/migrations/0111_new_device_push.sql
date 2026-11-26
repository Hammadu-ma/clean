/* 0111 — notify the user when their account signs in from a new device.

   0110 writes a `device.new_login` audit entry for a sign-in from an unknown
   browser. This turns that entry into a normal in-app notification for the
   account owner. The existing notifications webhook (push-notification edge
   function) then pushes it to the user's other subscribed devices, so no
   function or client change is needed. Safe to re-run. To turn it off:
     drop trigger if exists audit_new_device_notify on public.audit_log; */

create or replace function public.trg_notify_new_device_login()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  uid uuid;
  msg text;
begin
  if new.action is distinct from 'device.new_login' then return new; end if;
  begin uid := new.target::uuid; exception when others then return new; end;
  if not exists (select 1 from public.profiles where id = uid and status = 'active') then return new; end if;

  msg := 'Your account was just signed in on a new device' ||
         coalesce(': ' || nullif(btrim(new.detail), ''), '') ||
         '. If this was not you, open Devices and sign it out, then change your password.';

  -- target_route is not in every environment's schema, so only use it if present.
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'notifications' and column_name = 'target_route') then
    execute 'insert into public.notifications (profile_id, type, title, body, target_route) values ($1, $2, $3, $4, $5)'
      using uid, 'security', 'New device sign-in', msg, '/devices';
  else
    insert into public.notifications (profile_id, type, title, body)
    values (uid, 'security', 'New device sign-in', msg);
  end if;
  return new;
exception when others then
  -- never let a notification problem block the sign-in that caused it
  raise warning 'new-device notification failed: %', sqlerrm;
  return new;
end $$;

drop trigger if exists audit_new_device_notify on public.audit_log;
create trigger audit_new_device_notify
  after insert on public.audit_log
  for each row execute function public.trg_notify_new_device_login();
