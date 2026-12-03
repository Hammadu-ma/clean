-- "Delete" for records that have history: show exactly what is attached
-- (delete_impact), then — only when the person confirms — clear it and delete
-- (force_delete). Work done by a person (marks, attendance, approvals, logs)
-- is kept with the person's name removed; personal items are deleted.

create or replace function public._delete_kind_check(p_kind text)
returns void language plpgsql stable security definer set search_path to 'public', 'extensions'
as $$
begin
  if p_kind = 'user' and not public.has_perm('users.manage') then
    raise exception 'Deleting accounts requires the users.manage permission.' using errcode = '42501';
  elsif p_kind = 'teacher' and not public.has_perm('teachers.manage') then
    raise exception 'You do not have permission to remove staff.' using errcode = '42501';
  elsif p_kind in ('class', 'subject') and not public.has_perm('academics.manage') then
    raise exception 'You do not have permission to change classes or subjects.' using errcode = '42501';
  elsif p_kind = 'term' and not public.has_perm('academics.manage_years') then
    raise exception 'You do not have permission to change academic years.' using errcode = '42501';
  elsif p_kind not in ('user', 'teacher', 'class', 'subject', 'term') then
    raise exception 'Unknown record type.';
  end if;
end $$;

-- A teacher-role login can't exist without its teacher record, so removing the
-- teacher also removes that login (and clears the login's history).
create or replace function public._teacher_impact(p_id text)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'extensions'
as $$
declare items jsonb := '[]'::jsonb; lg record; ui jsonb;
begin
  items := items || coalesce((select jsonb_agg(x) from (select * from (values
      ('Class assignments (all years)', (select count(*) from teacher_assignments where teacher_id = p_id), 'deleted')
    ) v(label, count, effect) where count > 0) x), '[]'::jsonb);
  for lg in select id, full_name from profiles where teacher_id = p_id and role = 'teacher' loop
    if not public.has_perm('users.manage') then
      raise exception 'This teacher has a login account; deleting it also needs the users.manage permission.' using errcode = '42501';
    end if;
    items := items || jsonb_build_array(jsonb_build_object('label', 'Login account ' || coalesce(lg.full_name, ''), 'count', 1, 'effect', 'deleted'));
    ui := public.delete_impact('user', lg.id::text);
    items := items || coalesce((select jsonb_agg(jsonb_set(i, '{label}', to_jsonb('Login · ' || (i->>'label')))) from jsonb_array_elements(ui->'items') i), '[]'::jsonb);
  end loop;
  return items;
end $$;
revoke all on function public._teacher_impact(text) from public, anon;

create or replace function public.delete_impact(p_kind text, p_id text)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'extensions'
as $$
declare nm text; uid uuid; items jsonb := '[]'::jsonb;
begin
  perform public._delete_kind_check(p_kind);

  if p_kind = 'user' then
    uid := p_id::uuid;
    select full_name into nm from public.profiles where id = uid;
    if nm is null then raise exception 'That account no longer exists.'; end if;
    select jsonb_agg(x) into items from (
      select * from (values
        ('Marks entered', (select count(*) from assessment_marks where entered_by = uid), 'kept'),
        ('Attendance registers taken', (select count(*) from attendance_registers where recorded_by = uid), 'kept'),
        ('Mark sheet submissions and approvals', (select count(*) from mark_submissions where uid in (submitted_by, approved_by, returned_by, published_by, reopen_requested_by, reopen_decided_by)), 'kept'),
        ('Mark change log entries', (select count(*) from mark_audit where actor = uid), 'kept'),
        ('Activity log entries', (select count(*) from audit_log where actor_id = uid), 'kept'),
        ('Announcements posted', (select count(*) from announcements where sender_id = uid), 'kept'),
        ('Events created', (select count(*) from events where created_by = uid) + (select count(*) from event_cards where updated_by = uid), 'kept'),
        ('Messages sent', (select count(*) from messages where sender_id = uid), 'deleted'),
        ('Message reports filed', (select count(*) from message_reports where reporter_id = uid), 'deleted'),
        ('Conversations joined', (select count(*) from conversation_participants where profile_id = uid), 'deleted'),
        ('Staff attendance days', (select count(*) from staff_attendance where profile_id = uid), 'deleted'),
        ('Payroll lines', (select count(*) from payroll_lines where profile_id = uid), 'deleted'),
        ('Store loans and requests', (select count(*) from store_loans where borrower_id = uid), 'deleted'),
        ('Library records handled', (select count(*) from library_transactions where staff_id = uid), 'deleted'),
        ('Linked children', (select count(*) from guardian_students where guardian_id = uid), 'deleted'),
        ('Notifications', (select count(*) from notifications where profile_id = uid), 'deleted')
      ) v(label, count, effect) where count > 0
    ) x;

  elsif p_kind = 'teacher' then
    select name into nm from public.teachers where id = p_id;
    if nm is null then raise exception 'That staff record no longer exists.'; end if;
    items := public._teacher_impact(p_id);

  elsif p_kind = 'class' then
    select name into nm from public.classes where id = p_id;
    if nm is null then raise exception 'That grade no longer exists.'; end if;
    select jsonb_agg(x) into items from (
      select * from (values
        ('Student placements (all years)', (select count(*) from enrollments where class_id = p_id), 'deleted'),
        ('Sections', (select count(*) from sections where class_id = p_id), 'deleted'),
        ('Teacher assignments', (select count(*) from teacher_assignments where class_id = p_id), 'deleted'),
        ('Timetable lessons', (select count(*) from timetable_entries where class_id = p_id), 'deleted'),
        ('Mark sheets', (select count(*) from assessment_structures where class_id = p_id), 'deleted'),
        ('Marks', (select count(*) from assessment_marks m join assessment_structures s on s.id = m.structure_id where s.class_id = p_id), 'deleted'),
        ('Attendance registers', (select count(*) from attendance_registers where class_id = p_id), 'deleted'),
        ('Homework', (select count(*) from homework where class_id = p_id), 'deleted')
      ) v(label, count, effect) where count > 0
    ) x;

  elsif p_kind = 'subject' then
    select name into nm from public.subjects where id = p_id;
    if nm is null then raise exception 'That subject no longer exists.'; end if;
    select jsonb_agg(x) into items from (
      select * from (values
        ('Teacher assignments', (select count(*) from teacher_assignments where subject_id = p_id), 'deleted'),
        ('Timetable lessons', (select count(*) from timetable_entries where subject_id = p_id), 'deleted'),
        ('Mark sheets', (select count(*) from assessment_structures where subject_id = p_id), 'deleted'),
        ('Marks', (select count(*) from assessment_marks m join assessment_structures s on s.id = m.structure_id where s.subject_id = p_id), 'deleted'),
        ('Homework', (select count(*) from homework where subject_id = p_id), 'deleted')
      ) v(label, count, effect) where count > 0
    ) x;

  else -- term
    select name into nm from public.terms where id = p_id;
    if nm is null then raise exception 'That term no longer exists.'; end if;
    select jsonb_agg(x) into items from (
      select * from (values
        ('Mark sheets', (select count(*) from assessment_structures where term_id = p_id), 'deleted'),
        ('Marks', (select count(*) from assessment_marks m join assessment_structures s on s.id = m.structure_id where s.term_id = p_id), 'deleted')
      ) v(label, count, effect) where count > 0
    ) x;
  end if;

  return jsonb_build_object('name', nm, 'items', coalesce(items, '[]'::jsonb));
end $$;

create or replace function public.force_delete(p_kind text, p_id text)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions'
as $$
declare impact jsonb; uid uuid; trole text; lg record;
begin
  impact := public.delete_impact(p_kind, p_id);
  -- Permission is verified above and the person confirmed the listed history:
  -- let this one transaction remove/unlink marks on locked (published) sheets.
  perform set_config('app.student_delete_mode', 'true', true);

  if p_kind = 'user' then
    uid := p_id::uuid;
    if uid = auth.uid() then raise exception 'You can''t delete your own account.'; end if;
    select role into trole from public.profiles where id = uid;
    if trole = 'admin' and not exists (select 1 from public.profiles where role = 'admin' and status = 'active' and id <> uid) then
      raise exception 'The school needs at least one active administrator.';
    end if;
    update assessment_marks set entered_by = null where entered_by = uid;
    update attendance_registers set recorded_by = null where recorded_by = uid;
    update mark_submissions set submitted_by = nullif(submitted_by, uid), approved_by = nullif(approved_by, uid),
      returned_by = nullif(returned_by, uid), published_by = nullif(published_by, uid),
      reopen_requested_by = nullif(reopen_requested_by, uid), reopen_decided_by = nullif(reopen_decided_by, uid)
      where uid in (submitted_by, approved_by, returned_by, published_by, reopen_requested_by, reopen_decided_by);
    update mark_audit set actor = null where actor = uid;
    update audit_log set actor_id = null where actor_id = uid;
    update announcements set sender_id = null where sender_id = uid;
    update events set created_by = null where created_by = uid;
    update event_cards set updated_by = null where updated_by = uid;
    delete from message_reports where reporter_id = uid;
    delete from messages where sender_id = uid;
    perform public.log_action('user.delete', p_id, (impact->>'name') || ' (history cleared)');
    delete from auth.users where id = uid;

  elsif p_kind = 'teacher' then
    delete from teacher_assignments where teacher_id = p_id;
    for lg in select id from profiles where teacher_id = p_id and role = 'teacher' loop
      perform public.force_delete('user', lg.id::text);
    end loop;
    update profiles set teacher_id = null where teacher_id = p_id;
    delete from teachers where id = p_id;
    perform public.log_action('teacher.delete', p_id, (impact->>'name') || ' (history cleared)');

  elsif p_kind = 'class' then
    delete from assessment_marks where structure_id in (select id from assessment_structures where class_id = p_id);
    delete from classes where id = p_id;
    perform public.log_action('class.delete', p_id, (impact->>'name') || ' (history cleared)');

  elsif p_kind = 'subject' then
    delete from assessment_marks where structure_id in (select id from assessment_structures where subject_id = p_id);
    delete from subjects where id = p_id;
    perform public.log_action('subject.delete', p_id, (impact->>'name') || ' (history cleared)');

  else
    delete from assessment_marks where structure_id in (select id from assessment_structures where term_id = p_id);
    delete from assessment_structures where term_id = p_id;
    delete from terms where id = p_id;
    perform public.log_action('term.delete', p_id, (impact->>'name') || ' (history cleared)');
  end if;

  perform set_config('app.student_delete_mode', 'false', true);
  return jsonb_build_object('deleted', 1, 'name', impact->>'name');
end $$;

-- Keep a row's year when its parent is gone (e.g. a log line for a deleted mark sheet).
CREATE OR REPLACE FUNCTION public.tg_inherit_year()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
begin
  if tg_table_name = 'attendance_entries' then
    new.year_id := coalesce((select r.year_id from public.attendance_registers r where r.id = new.register_id), new.year_id);
  elsif tg_table_name in ('assessment_marks','mark_audit') then
    new.year_id := coalesce((select s.year_id from public.assessment_structures s where s.id = new.structure_id), new.year_id);
  end if;
  return new;
end $function$;

revoke all on function public._delete_kind_check(text) from public, anon;
revoke all on function public.delete_impact(text, text) from public, anon;
revoke all on function public.force_delete(text, text) from public, anon;
grant execute on function public.delete_impact(text, text) to authenticated;
grant execute on function public.force_delete(text, text) to authenticated;
