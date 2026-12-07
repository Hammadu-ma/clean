/* Restore 'staff_photo' support in register_file (the live copy had lost it).
   Same definition as in 0115; nothing else is changed. */

create or replace function public.register_file(p_owner_type text, p_owner_id text, p_storage_key text, p_original_name text default null::text, p_mime_type text default null::text, p_size_bytes bigint default null::bigint, p_kind text default null::text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare new_id uuid;
begin
  if p_owner_type not in ('student_photo','student_document','fee_receipt','school_logo','staff_photo') then
    raise exception 'unsupported owner type %', p_owner_type;
  end if;

  if p_owner_type = 'school_logo' then
    if not public.can_manage_file(p_owner_type, p_owner_id) then raise exception 'not permitted' using errcode='42501'; end if;
    if not exists (select 1 from public.schools where id = p_owner_id) then raise exception 'school not found'; end if;
  elsif p_owner_type = 'staff_photo' then
    if not public.can_manage_file(p_owner_type, p_owner_id) then raise exception 'not permitted' using errcode='42501'; end if;
    if not exists (select 1 from public.profiles where id::text = p_owner_id and role in ('admin','teacher')) then
      raise exception 'unknown staff account';
    end if;
  else
    if not public.can_view_student(p_owner_id) then raise exception 'not permitted' using errcode='42501'; end if;
    if p_owner_type = 'student_photo' and not public.has_perm('students.edit') then raise exception 'not permitted' using errcode='42501'; end if;
    if p_owner_type = 'student_document' and not public.has_perm('students.edit') then raise exception 'not permitted' using errcode='42501'; end if;
    if p_owner_type = 'fee_receipt' and not public.can_manage_file(p_owner_type, p_owner_id) then raise exception 'not permitted' using errcode='42501'; end if;
  end if;

  insert into public.file_objects(owner_type, owner_id, storage_key, original_name, mime_type, size_bytes, kind, uploaded_by)
  values(p_owner_type, p_owner_id, p_storage_key, p_original_name, p_mime_type, p_size_bytes, p_kind, auth.uid())
  on conflict (storage_key) do update set
    original_name = excluded.original_name, mime_type = excluded.mime_type,
    size_bytes = excluded.size_bytes, kind = excluded.kind
  returning id into new_id;

  if p_owner_type = 'student_document' then
    insert into public.student_documents(id, student_id, name, kind, size, doc_date, storage_path)
    values(new_id::text, p_owner_id, coalesce(p_original_name,p_storage_key), p_kind, p_size_bytes::text, current_date, p_storage_key)
    on conflict (id) do update set name=excluded.name, kind=excluded.kind, size=excluded.size, storage_path=excluded.storage_path;
  end if;

  perform public.log_action('file.upload', p_storage_key, coalesce(p_original_name,p_owner_type));
  return jsonb_build_object('fileId',new_id,'key',p_storage_key);
end;
$$;
