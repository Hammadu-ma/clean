/* 0126 — push notification plumbing (no secrets in this file).
   After applying: seed push_secrets once with
     push_vapid_public_key, push_vapid_private_key, push_vapid_subject,
     push_webhook_secret, push_function_url, push_function_jwt
   (e.g. via select public.ensure_push_config(pub, priv, subject) plus inserts),
   and deploy the push-notification edge function. Safe to re-run. */
create extension if not exists pg_net with schema extensions;

create table if not exists public.push_secrets (
  name text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
alter table public.push_secrets enable row level security;
revoke all on public.push_secrets from public, anon, authenticated;
grant all on public.push_secrets to service_role;

create or replace function public.get_push_secret(p_name text)
returns text language sql security definer set search_path = public as $$
  select value from public.push_secrets where name = p_name
$$;
revoke execute on function public.get_push_secret(text) from public, anon, authenticated;
grant execute on function public.get_push_secret(text) to service_role;

create or replace function public.ensure_push_config(p_public_key text, p_private_key text, p_subject text)
returns text language plpgsql security definer set search_path = public as $$
declare k text;
begin
  select value into k from public.push_secrets where name = 'push_vapid_public_key';
  if k is null then
    insert into public.push_secrets(name, value) values
      ('push_vapid_public_key', p_public_key),
      ('push_vapid_private_key', p_private_key),
      ('push_vapid_subject', p_subject)
    on conflict (name) do nothing;
    update public.push_config set public_key = p_public_key, subject = p_subject, updated_at = now() where singleton;
    if not found then
      insert into public.push_config(singleton, public_key, subject) values (true, p_public_key, p_subject);
    end if;
    k := p_public_key;
  end if;
  return k;
end $$;
revoke execute on function public.ensure_push_config(text, text, text) from public, anon, authenticated;
grant execute on function public.ensure_push_config(text, text, text) to service_role;

create or replace function public.trg_push_notification()
returns trigger language plpgsql security definer set search_path = public, extensions, net as $$
declare u text; j text; s text;
begin
  select value into u from public.push_secrets where name = 'push_function_url';
  select value into j from public.push_secrets where name = 'push_function_jwt';
  select value into s from public.push_secrets where name = 'push_webhook_secret';
  if u is null or s is null then return new; end if;
  perform net.http_post(
    url := u,
    headers := jsonb_build_object('content-type', 'application/json', 'authorization', 'Bearer ' || coalesce(j, ''), 'x-push-secret', s),
    body := jsonb_build_object('notification_id', new.id::text),
    timeout_milliseconds := 5000
  );
  return new;
exception when others then
  raise warning 'push webhook failed: %', sqlerrm;
  return new;
end $$;
revoke execute on function public.trg_push_notification() from public, anon, authenticated;

drop trigger if exists notifications_push_webhook on public.notifications;
create trigger notifications_push_webhook
  after insert on public.notifications
  for each row execute function public.trg_push_notification();
