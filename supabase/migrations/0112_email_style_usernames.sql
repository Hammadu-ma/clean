/* 0112 — email-style usernames (e.g. ahmed.khan@matif.com).

   0018 always built the Auth login email as <username>@riverside.school. For a
   username that already contains "@" that gives "a@matif.com@riverside.school",
   which is not a valid email and fails at sign-in. Now: a username containing
   "@" is used as the Auth email as it is; plain usernames behave exactly as
   before. Login itself looks the account up by username and reads its Auth
   email, so nothing else changes. Same signature as 0018 (grants kept). */

create or replace function public.create_user_account(
  p_username text, p_password text, p_full_name text, p_role text,
  p_role_def_id text, p_teacher_id text default null, p_student_id text default null,
  p_email text default null, p_phone text default null
) returns uuid language plpgsql security definer as $$
declare
  uname text := lower(trim(p_username));
  new_id uuid := gen_random_uuid();
  -- Auth login identity — ALWAYS this pattern. Never the contact email:
  -- the client's login screen can only ever guess this exact address.
  auth_email text := case when position('@' in lower(trim(p_username))) > 0
                          then lower(trim(p_username))
                          else lower(trim(p_username)) || '@riverside.school' end;
  -- Contact/display email shown in the UI — the real address if one was
  -- given, otherwise falls back to the login address for display purposes.
  contact_email text := lower(coalesce(nullif(trim(p_email), ''), auth_email));
  cols  text;
  vals  text;
  c     text;
begin
  if not public.has_perm('users.manage') then
    raise exception 'Creating accounts requires the users.manage permission.';
  end if;
  if p_password is null or length(p_password) < 6 then
    raise exception 'Password must be at least 6 characters.';
  end if;
  if uname = '' then
    raise exception 'Username is required.';
  end if;
  if exists (select 1 from public.profiles where lower(username) = uname) then
    raise exception 'That username is already taken.';
  end if;

  cols := 'instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, '
       || 'raw_app_meta_data, raw_user_meta_data, created_at, updated_at, '
       || 'confirmation_token, recovery_token';
  vals := format(
    '%L, %L, %L, %L, %L, crypt(%L, gen_salt(''bf'')), now(), '
    || '%L, jsonb_build_object(''username'', %L), now(), now(), '''', ''''',
    '00000000-0000-0000-0000-000000000000', new_id, 'authenticated', 'authenticated',
    auth_email, p_password,
    '{"provider":"email","providers":["email"]}', uname);

  foreach c in array array[
    'audit_info', 'is_anonymous', 'is_sso_user',
    'email_change', 'email_change_token_new', 'email_change_token_current',
    'phone_change', 'phone_change_token', 'reauthentication_token'
  ] loop
    if exists (
      select 1 from information_schema.columns
      where table_schema = 'auth' and table_name = 'users' and column_name = c
    ) then
      cols := cols || ', ' || c;
      vals := vals || case c
        when 'audit_info' then ', ''{}''::jsonb'
        when 'is_anonymous' then ', false'
        when 'is_sso_user' then ', false'
        else ', '''''
      end;
    end if;
  end loop;
  execute format('insert into auth.users (%s) values (%s)', cols, vals);

  insert into auth.identities
    (id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at)
  values
    (gen_random_uuid(), new_id, jsonb_build_object('sub', new_id::text, 'email', auth_email),
     'email', new_id::text, now(), now(), now());

  insert into public.profiles
    (id, school_id, username, full_name, email, phone, role, role_def_id, status, teacher_id, student_id)
  values
    (new_id, 'school-1', uname, p_full_name, contact_email, p_phone, p_role, p_role_def_id,
     'active', p_teacher_id, p_student_id);

  insert into public.audit_log (actor_id, actor_name, action, target, detail)
  select auth.uid(), p2.full_name, 'user.create', p_full_name, 'role=' || p_role
  from public.profiles p2 where p2.id = auth.uid();

  return new_id;
end $$;
