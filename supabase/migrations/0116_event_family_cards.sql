/* 0116 — family cards for school events (year-end celebration, parents'
   meeting, results day, ...).

   A card belongs to ONE event and only stores its wording; the date, time and
   place always come from the event itself, and the audience is the event's own
   audience (the existing notification on event creation is unchanged).
   - Read: row security mirrors event visibility, so a family sees a card only
     if they can see the event.
   - Write: only people with 'events.manage', through the two functions below.
   Nothing in the event tables or their functions is touched. */

create table if not exists public.event_cards (
  event_id     text primary key references public.events(id) on delete cascade,
  template     text not null default 'general',
  heading      text not null default '',
  message      text not null default '',
  closing      text not null default '',
  show_details boolean not null default true,
  updated_by   uuid references public.profiles(id),
  updated_at   timestamptz not null default now()
);
alter table public.event_cards enable row level security;
grant select on public.event_cards to authenticated;

do $$ begin
  create policy event_cards_sel on public.event_cards for select to authenticated
    using (exists (select 1 from public.events e where e.id = event_id));
exception when duplicate_object then null;
end $$;

/* security invoker on purpose: row security above decides what each person gets */
create or replace function public.list_event_cards()
returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'event_id', c.event_id, 'template', c.template, 'heading', c.heading,
    'message', c.message, 'closing', c.closing, 'show_details', c.show_details)), '[]'::jsonb)
  from public.event_cards c;
$$;
grant execute on function public.list_event_cards() to authenticated;

create or replace function public.save_event_card(p_event_id text, p_card jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.has_perm('events.manage') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not exists (select 1 from public.events where id = p_event_id) then
    raise exception 'unknown event';
  end if;
  insert into public.event_cards (event_id, template, heading, message, closing, show_details, updated_by, updated_at)
  values (p_event_id,
          left(coalesce(nullif(btrim(p_card->>'template'), ''), 'general'), 40),
          left(coalesce(p_card->>'heading', ''), 160),
          left(coalesce(p_card->>'message', ''), 1500),
          left(coalesce(p_card->>'closing', ''), 300),
          coalesce((p_card->>'show_details')::boolean, true),
          auth.uid(), now())
  on conflict (event_id) do update set
    template = excluded.template, heading = excluded.heading, message = excluded.message,
    closing = excluded.closing, show_details = excluded.show_details,
    updated_by = excluded.updated_by, updated_at = now();
  perform public.log_action('event.card', p_event_id, null);
  return jsonb_build_object('ok', true);
end $$;
grant execute on function public.save_event_card(text, jsonb) to authenticated;

create or replace function public.delete_event_card(p_event_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.has_perm('events.manage') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  delete from public.event_cards where event_id = p_event_id;
  perform public.log_action('event.card.delete', p_event_id, null);
  return jsonb_build_object('ok', true);
end $$;
grant execute on function public.delete_event_card(text) to authenticated;

/* Match the project's lockdown (no anonymous execution of RPCs). Applied to the live database
   as a follow-up migration, "event_family_cards_revoke_anon". */
revoke execute on function public.list_event_cards() from public, anon;
revoke execute on function public.save_event_card(text, jsonb) from public, anon;
revoke execute on function public.delete_event_card(text) from public, anon;
grant execute on function public.list_event_cards() to authenticated;
grant execute on function public.save_event_card(text, jsonb) to authenticated;
grant execute on function public.delete_event_card(text) to authenticated;
