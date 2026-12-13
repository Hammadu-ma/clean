/* Security hardening (already applied live).
   * Family (guardian) accounts could read every profile (email, phone). Now: own profile, staff profiles,
     and people they share a conversation with. Staff roles keep seeing everyone.
   * Pin the search path of every SECURITY DEFINER function that had none. */
create or replace function public.profile_visible(p_id uuid, p_role text)
returns boolean language sql stable security definer set search_path = public, extensions as $$
  select p_id = auth.uid()
      or p_role is distinct from 'guardian'
      or not exists (select 1 from public.profiles me where me.id = auth.uid() and me.role = 'guardian')
      or exists (select 1 from public.conversation_participants a
                   join public.conversation_participants b on b.conversation_id = a.conversation_id
                  where a.profile_id = auth.uid() and b.profile_id = p_id);
$$;
revoke execute on function public.profile_visible(uuid, text) from public, anon;
grant execute on function public.profile_visible(uuid, text) to authenticated;
drop policy if exists profiles_sel on public.profiles;
create policy profiles_sel on public.profiles for select to authenticated using (public.profile_visible(id, role));
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.prosecdef and p.prokind = 'f' and p.proconfig is null loop
    execute format('alter function %s set search_path = public, extensions', f.sig);
  end loop;
end $$;
