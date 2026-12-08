-- 0169: notify results managers when marks are submitted.
create or replace function public.trg_notify_marks_submitted()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  teacher_name text;
  subject_name text;
  class_name text;
begin
  if new.status <> 'submitted' then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'submitted' then return new; end if;

  select coalesce(full_name, 'Teacher') into teacher_name
  from public.profiles where id = auth.uid();

  select coalesce(su.name, 'Subject'), coalesce(c.name, 'Class')
  into subject_name, class_name
  from public.assessment_structures st
  left join public.subjects su on su.id = st.subject_id
  left join public.classes c on c.id = st.class_id
  where st.id = new.structure_id;

  insert into public.notifications (profile_id, type, title, body, target_type, target_id, target_route)
  select p.id, 'result', 'Marks submitted for review',
         format('%s submitted %s — %s.', coalesce(teacher_name, 'Teacher'),
                coalesce(subject_name, 'Subject'), coalesce(class_name, 'Class')),
         'marks', new.structure_id,
         case when p.role = 'admin' then '/admin/marks?structure=' else '/teacher/marks?structure=' end
           || new.structure_id
  from public.profiles p
  left join public.role_defs rd on rd.id = p.role_def_id
  where p.status = 'active'
    and p.id is distinct from auth.uid()
    and (rd.all_permissions or exists (
      select 1 from public.role_permissions rp
      where rp.role_def_id = p.role_def_id and rp.permission_id = 'results.manage'));

  return new;
exception when others then
  -- a notification problem must never block the submission
  raise warning 'marks-submitted notification failed: %', sqlerrm;
  return new;
end $$;

drop trigger if exists notify_marks_submitted on public.mark_submissions;
create trigger notify_marks_submitted after insert or update of status on public.mark_submissions
  for each row execute function public.trg_notify_marks_submitted();
