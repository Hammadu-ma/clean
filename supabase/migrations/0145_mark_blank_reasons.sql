-- Reasons for intentionally blank marks (absent, sick, exempt…), per student per item.
create table if not exists public.mark_blank_reasons (
  structure_id text not null references public.assessment_structures(id) on delete cascade,
  item_id text not null references public.assessment_items(id) on delete cascade,
  student_id text not null references public.students(id) on delete cascade,
  reason text not null check (length(reason) between 1 and 200),
  set_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (structure_id, item_id, student_id)
);
alter table public.mark_blank_reasons enable row level security;

-- A mark entered for a cell makes its "why blank" reason obsolete.
create or replace function public.tg_clear_blank_reason()
returns trigger language plpgsql security definer set search_path to 'public'
as $$
begin
  delete from public.mark_blank_reasons
   where structure_id = new.structure_id and item_id = new.item_id and student_id = new.student_id;
  return new;
end $$;
drop trigger if exists trg_clear_blank_reason on public.assessment_marks;
create trigger trg_clear_blank_reason after insert or update on public.assessment_marks
  for each row execute function public.tg_clear_blank_reason();

create or replace function public.get_mark_blank_reasons(p_structure_id text)
returns jsonb language plpgsql stable security definer set search_path to 'public'
as $$
declare st public.assessment_structures; unexplained int;
begin
  if not (public.has_perm('exams.view') or public.teacher_can_write_structure(p_structure_id)) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into st from assessment_structures where id = p_structure_id;
  if st.id is null then return jsonb_build_object('reasons', '[]'::jsonb, 'unexplained', 0); end if;
  select count(*) into unexplained
    from enrollments e cross join assessment_items i
   where e.year_id = st.year_id and e.class_id = st.class_id and e.status = 'active' and i.structure_id = st.id
     and not exists (select 1 from assessment_marks m where m.structure_id = st.id and m.item_id = i.id and m.student_id = e.student_id)
     and not exists (select 1 from mark_blank_reasons r where r.structure_id = st.id and r.item_id = i.id and r.student_id = e.student_id);
  return jsonb_build_object(
    'reasons', coalesce((select jsonb_agg(jsonb_build_object('student_id', student_id, 'item_id', item_id, 'reason', reason)) from mark_blank_reasons where structure_id = p_structure_id), '[]'::jsonb),
    'unexplained', unexplained);
end $$;

-- p_payload: {student_id, item_id, reason}; an empty reason removes it.
create or replace function public.set_mark_blank_reason(p_structure_id text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare sid text := p_payload->>'student_id'; iid text := p_payload->>'item_id';
  rsn text := nullif(btrim(coalesce(p_payload->>'reason', '')), ''); stat text;
begin
  if not (public.is_admin() or public.teacher_can_write_structure(p_structure_id)) then
    raise exception 'You are not assigned to enter marks for this assessment.' using errcode = '42501';
  end if;
  select status into stat from mark_submissions where structure_id = p_structure_id;
  if coalesce(stat, 'draft') not in ('draft', 'returned') then
    raise exception 'These marks are locked. Ask for them to be reopened first.';
  end if;
  if not exists (select 1 from assessment_items where id = iid and structure_id = p_structure_id) then
    raise exception 'Unknown assessment item.';
  end if;
  if rsn is null then
    delete from mark_blank_reasons where structure_id = p_structure_id and item_id = iid and student_id = sid;
  else
    if exists (select 1 from assessment_marks where structure_id = p_structure_id and item_id = iid and student_id = sid) then
      raise exception 'This student already has a mark here.';
    end if;
    insert into mark_blank_reasons (structure_id, item_id, student_id, reason, set_by)
    values (p_structure_id, iid, sid, left(rsn, 200), auth.uid())
    on conflict (structure_id, item_id, student_id) do update set reason = excluded.reason, set_by = excluded.set_by, updated_at = now();
  end if;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.get_mark_blank_reasons(text) from public, anon;
revoke all on function public.set_mark_blank_reason(text, jsonb) from public, anon;
grant execute on function public.get_mark_blank_reasons(text) to authenticated;
grant execute on function public.set_mark_blank_reason(text, jsonb) to authenticated;
