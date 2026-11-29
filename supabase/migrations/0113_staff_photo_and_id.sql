/* 0113 — staff photos and staff ID numbers.

   - teachers.staff_no: a stable staff ID (STF-0001, STF-0002, ...). Existing
     staff are numbered once by creation order; new staff get the next number
     automatically on insert (trigger), so save_teacher is unchanged.
   - teachers.photo_path: key of the staff photo in file storage (owner type
     'staff_photo'). Kept out of the main app bootstrap on purpose; it is read
     through staff_extras() so the security-sensitive snapshot functions are
     not touched.
   - File functions learn the 'staff_photo' owner type. Everything else in
     them is copied unchanged from 0015 / 0032.
   Deploy note: the r2-storage edge function must also be redeployed so it
   accepts the 'staff_photo' owner type. */

alter table public.teachers add column if not exists staff_no text;
alter table public.teachers add column if not exists photo_path text;

create sequence if not exists public.staff_no_seq;

do $$
declare r record; n int := 0;
begin
  for r in select id from public.teachers where staff_no is null order by created_at, id loop
    n := nextval('public.staff_no_seq');
    update public.teachers set staff_no = 'STF-' || lpad(n::text, 4, '0') where id = r.id;
  end loop;
end $$;

create unique index if not exists teachers_staff_no_key on public.teachers (staff_no);

create or replace function public.trg_teachers_staff_no()
returns trigger language plpgsql as $$
begin
  if new.staff_no is null or btrim(new.staff_no) = '' then
    new.staff_no := 'STF-' || lpad(nextval('public.staff_no_seq')::text, 4, '0');
  end if;
  return new;
end $$;
drop trigger if exists teachers_staff_no on public.teachers;
create trigger teachers_staff_no before insert on public.teachers
  for each row execute function public.trg_teachers_staff_no();

/* ---- file access: add 'staff_photo' (other branches identical to 0015) ---- */
create or replace function public.can_view_file(p_owner_type text, p_owner_id text)
returns boolean language sql stable security definer set search_path = public as $$
  select case p_owner_type
    when 'student_photo'    then can_view_student(p_owner_id)
    when 'student_document' then can_view_student(p_owner_id)
    when 'fee_receipt'      then can_view_student(p_owner_id) or has_perm('fees.manage')
    when 'staff_photo'      then is_admin() or has_perm('teachers.view') or has_perm('teachers.manage')
                                 or exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.teacher_id = p_owner_id)
    else is_admin()
  end;
$$;

create or replace function public.can_manage_file(p_owner_type text, p_owner_id text)
returns boolean language sql stable security definer set search_path = public as $$
  select case p_owner_type
    when 'student_photo'    then can_view_student(p_owner_id) and has_perm('students.edit')
    when 'student_document' then can_view_student(p_owner_id) and has_perm('students.edit')
    when 'fee_receipt'      then can_view_student(p_owner_id) or has_perm('fees.manage')
    when 'staff_photo'      then is_admin() or has_perm('teachers.manage')
    else is_admin()
  end;
$$;

/* ---- register / unregister (identical to 0032 apart from the staff branch) ---- */
create or replace function public.register_file(
  p_owner_type text, p_owner_id text, p_storage_key text,
  p_original_name text default null, p_mime_type text default null,
  p_size_bytes bigint default null, p_kind text default null)
returns jsonb language plpgsql security definer as $$
declare new_id uuid;
begin
  if p_owner_type not in ('student_photo','student_document','fee_receipt','staff_photo') then
    raise exception 'unsupported owner type %', p_owner_type;
  end if;

  if p_owner_type = 'staff_photo' then
    if not (public.is_admin() or public.has_perm('teachers.manage')) then
      raise exception 'not permitted' using errcode = '42501';
    end if;
    if not exists (select 1 from public.teachers where id = p_owner_id) then
      raise exception 'unknown staff member';
    end if;
  else
    if not public.can_view_student(p_owner_id) then
      raise exception 'not permitted' using errcode = '42501';
    end if;
    if p_owner_type = 'student_photo' and not public.has_perm('students.edit') then
      raise exception 'not permitted' using errcode = '42501';
    end if;
  end if;

  insert into public.file_objects (
    owner_type, owner_id, storage_key, original_name, mime_type, size_bytes, kind, uploaded_by)
  values (p_owner_type, p_owner_id, p_storage_key, p_original_name, p_mime_type,
          p_size_bytes, p_kind, auth.uid())
  on conflict (storage_key) do update set
    original_name = excluded.original_name,
    mime_type     = excluded.mime_type,
    size_bytes    = excluded.size_bytes,
    kind          = excluded.kind
  returning id into new_id;

  if p_owner_type = 'student_document' then
    insert into public.student_documents (id, student_id, name, kind, size, doc_date, storage_path)
    values (new_id::text, p_owner_id, coalesce(p_original_name, p_storage_key), p_kind,
            p_size_bytes::text, current_date, p_storage_key)
    on conflict (id) do update set
      name = excluded.name, kind = excluded.kind, size = excluded.size, storage_path = excluded.storage_path;
  end if;

  perform public.log_action('file.upload', p_storage_key, coalesce(p_original_name, p_owner_type));
  return jsonb_build_object('fileId', new_id, 'key', p_storage_key);
end $$;
grant execute on function public.register_file(text,text,text,text,text,bigint,text) to authenticated;

create or replace function public.unregister_file(p_storage_key text)
returns jsonb language plpgsql security definer as $$
declare f public.file_objects;
begin
  select * into f from public.file_objects where storage_key = p_storage_key;
  if f.id is null then return jsonb_build_object('deleted', 0); end if;

  if f.owner_type = 'staff_photo' then
    if not (public.is_admin() or public.has_perm('teachers.manage')) then
      raise exception 'not permitted' using errcode = '42501';
    end if;
  elsif not public.can_view_student(f.owner_id) or not public.has_perm('students.edit') then
    raise exception 'not permitted' using errcode = '42501';
  end if;

  delete from public.file_objects where id = f.id;
  delete from public.student_documents where id = f.id::text;
  perform public.log_action('file.delete', p_storage_key, f.original_name);
  return jsonb_build_object('deleted', 1);
end $$;
grant execute on function public.unregister_file(text) to authenticated;

/* ---- staff extras: read + set ---- */
create or replace function public.staff_extras()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if public.is_admin() or public.has_perm('teachers.view') or public.has_perm('teachers.manage') then
    return coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'staff_no', t.staff_no, 'photo_path', t.photo_path)) from public.teachers t), '[]'::jsonb);
  end if;
  -- anyone else (a teacher with a login) sees only their own record
  return coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'staff_no', t.staff_no, 'photo_path', t.photo_path))
                     from public.teachers t join public.profiles pr on pr.teacher_id = t.id where pr.id = auth.uid()), '[]'::jsonb);
end $$;
grant execute on function public.staff_extras() to authenticated;

create or replace function public.set_staff_photo(p_teacher_id text, p_photo_path text)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not (public.is_admin() or public.has_perm('teachers.manage')) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  update public.teachers set photo_path = nullif(btrim(p_photo_path), ''), updated_at = now() where id = p_teacher_id;
  if not found then raise exception 'unknown staff member'; end if;
  perform public.log_action('staff.photo', p_teacher_id, null);
  return jsonb_build_object('ok', true);
end $$;
grant execute on function public.set_staff_photo(text, text) to authenticated;
