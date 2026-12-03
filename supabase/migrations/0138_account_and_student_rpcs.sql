/* Restores three account/student RPCs the app calls but the live database
   was missing, so "Add user", "Add logins" (bulk), "Change password" and
   "Delete student" all failed with "function does not exist".

   - create_user_account: same as 0018, plus a pinned search_path so
     crypt()/gen_salt() resolve from the `extensions` schema (where pgcrypto
     lives on Supabase). bulk_create_user_accounts calls this one too.
   - change_user_password: never had a migration. An admin with users.manage
     sets another account's password. Only an admin can reset an admin's
     password, and the target's existing sessions are signed out.
   - delete_student: never had a migration. Deletes the student and its
     dependent records (marks, attendance, enrollments, fees, documents, …
     all cascade). A linked student login is deleted too; if that login has
     history (sent messages, audit entries) it is disabled and unlinked
     instead, so the delete doesn't fail. */

-- 1. create_user_account ----------------------------------------------------
create or replace function public.create_user_account(
  p_username text, p_password text, p_full_name text, p_role text,
  p_role_def_id text, p_teacher_id text default null, p_student_id text default null,
  p_email text default null, p_phone text default null
) returns uuid language plpgsql security definer
set search_path = public, extensions as $$
declare
  uname text := lower(trim(p_username));
  new_id uuid := gen_random_uuid();
  auth_email text := lower(trim(p_username)) || '@riverside.school';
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
  if exists (select 1 from public.profiles where lower(username) = uname)
     or exists (select 1 from auth.users where lower(email) = auth_email) then
    raise exception 'That username is already taken.';
  end if;

  cols := 'instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, '
       || 'raw_app_meta_data, raw_user_meta_data, created_at, updated_at, '
       || 'confirmation_token, recovery_token';
  vals := format(
    '%L, %L, %L, %L, %L, %L, now(), '
    || '%L, jsonb_build_object(''username'', %L), now(), now(), '''', ''''',
    '00000000-0000-0000-0000-000000000000', new_id, 'authenticated', 'authenticated',
    auth_email, extensions.crypt(p_password, extensions.gen_salt('bf')),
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

revoke all on function public.create_user_account(text,text,text,text,text,text,text,text,text) from public, anon;
grant execute on function public.create_user_account(text,text,text,text,text,text,text,text,text) to authenticated;

-- 2. change_user_password ---------------------------------------------------
create or replace function public.change_user_password(p_id text, p_password text)
returns jsonb language plpgsql security definer
set search_path = public, extensions as $$
declare
  uid uuid;
  target public.profiles;
begin
  if not public.has_perm('users.manage') then
    raise exception 'Changing passwords requires the users.manage permission.' using errcode = '42501';
  end if;
  begin
    uid := p_id::uuid;
  exception when invalid_text_representation then
    raise exception 'That account no longer exists.';
  end;
  select * into target from public.profiles where id = uid;
  if target.id is null then
    raise exception 'That account no longer exists.';
  end if;
  if target.role = 'admin' and uid <> auth.uid() and not public.is_admin() then
    raise exception 'Only an administrator can change an administrator''s password.' using errcode = '42501';
  end if;
  if p_password is null or length(p_password) < 6 then
    raise exception 'Password must be at least 6 characters.';
  end if;

  update auth.users
     set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')),
         updated_at = now()
   where id = uid;

  -- Sign the account out everywhere else so the old password stops working
  -- on devices that were already logged in. Not for your own account, or
  -- you'd be kicked out mid-save.
  if uid <> auth.uid() then
    delete from auth.sessions where user_id = uid;
  end if;

  perform public.log_action('user.password', uid::text, target.username);
  return jsonb_build_object('userId', uid, 'changed', true);
end $$;

revoke all on function public.change_user_password(text, text) from public, anon;
grant execute on function public.change_user_password(text, text) to authenticated;

-- 3. delete_student ---------------------------------------------------------
create or replace function public.delete_student(p_student_id text)
returns jsonb language plpgsql security definer
set search_path = public, extensions as $$
declare
  s_name text;
  login record;
  logins_deleted int := 0;
  logins_disabled int := 0;
begin
  if not public.has_perm('students.delete') then
    raise exception 'Deleting students requires the students.delete permission.' using errcode = '42501';
  end if;

  select coalesce(nullif(trim(concat_ws(' ', s.first_name, s.last_name)), ''), s.id)
    into s_name from public.students s where s.id = p_student_id;
  if s_name is null then
    raise exception 'That student no longer exists.';
  end if;

  -- The student's own login (profiles.student_id is ON DELETE RESTRICT).
  for login in select id from public.profiles where student_id = p_student_id loop
    begin
      delete from auth.users where id = login.id; -- cascades to profiles
      logins_deleted := logins_deleted + 1;
    exception when foreign_key_violation then
      update public.profiles set student_id = null, status = 'disabled' where id = login.id;
      delete from auth.sessions where user_id = login.id;
      logins_disabled := logins_disabled + 1;
    end;
  end loop;

  delete from public.students where id = p_student_id; -- dependents cascade

  perform public.log_action('student.delete', p_student_id, s_name);
  return jsonb_build_object('deleted', 1, 'loginsDeleted', logins_deleted, 'loginsDisabled', logins_disabled);
end $$;

revoke all on function public.delete_student(text) from public, anon;
grant execute on function public.delete_student(text) to authenticated;

notify pgrst, 'reload schema';
