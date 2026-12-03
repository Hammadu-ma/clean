-- Let any staff member be assigned to teach, and let everyone who can view
-- the timetable see which teacher takes each lesson.

-- Gives a staff account a teacher record (if it has none) so it can be assigned.
create or replace function public.ensure_staff_teacher(p_user_id uuid)
returns text language plpgsql security definer set search_path to 'public', 'extensions'
as $$
declare me public.profiles; tid text;
begin
  if not public.has_perm('academics.manage') then
    raise exception 'You do not have permission to change teacher assignments.' using errcode = '42501';
  end if;
  select * into me from public.profiles where id = p_user_id and role in ('admin', 'teacher');
  if me.id is null then raise exception 'Unknown staff member.'; end if;
  if me.teacher_id is not null and exists (select 1 from public.teachers where id = me.teacher_id) then
    return me.teacher_id;
  end if;
  tid := gen_random_uuid()::text;
  insert into public.teachers (id, school_id, name, phone, email)
  values (tid, coalesce(me.school_id, (select id from public.schools limit 1)), coalesce(nullif(me.full_name, ''), me.username), me.phone, me.email);
  update public.profiles set teacher_id = tid where id = me.id;
  perform public.log_action('teacher.link_staff', tid, coalesce(me.full_name, me.username));
  return tid;
end $$;
revoke all on function public.ensure_staff_teacher(uuid) from public, anon;
grant execute on function public.ensure_staff_teacher(uuid) to authenticated;

-- Who teaches each class/section/subject this year — names only, for the timetable.
create or replace function public.get_timetable_teachers(p_year_id text default null)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'extensions'
as $$
begin
  if not public.has_perm('academics.view') then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('class_id', a.class_id, 'section_id', a.section_id, 'subject_id', a.subject_id, 'name', t.name))
      from public.teacher_assignments a join public.teachers t on t.id = a.teacher_id
     where a.year_id = coalesce(p_year_id, public.current_year_id())), '[]'::jsonb);
end $$;
revoke all on function public.get_timetable_teachers(text) from public, anon;
grant execute on function public.get_timetable_teachers(text) to authenticated;

-- staff_directory: also return teacher_id, and allow academic managers to read it.
CREATE OR REPLACE FUNCTION public.staff_directory()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
begin
  if public.is_admin() or public.has_perm('users.manage') or public.has_perm('academics.manage') then
    return coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'full_name', p.full_name, 'username', p.username, 'role', p.role,
        'role_name', coalesce(rd.name, initcap(p.role)), 'status', p.status,
        'email', p.email, 'phone', p.phone, 'staff_no', p.staff_no, 'photo_path', p.photo_path,
        'teacher_id', p.teacher_id)
        order by p.staff_no)
      from public.profiles p left join public.role_defs rd on rd.id = p.role_def_id
      where p.role in ('admin','teacher')), '[]'::jsonb);
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', p.id, 'full_name', p.full_name, 'username', p.username, 'role', p.role,
      'role_name', coalesce(rd.name, initcap(p.role)), 'status', p.status,
      'email', p.email, 'phone', p.phone, 'staff_no', p.staff_no, 'photo_path', p.photo_path,
      'teacher_id', p.teacher_id))
    from public.profiles p left join public.role_defs rd on rd.id = p.role_def_id
    where p.id = auth.uid() and p.role in ('admin','teacher')), '[]'::jsonb);
end $function$;
