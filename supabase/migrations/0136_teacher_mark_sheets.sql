/* Teachers set up their own mark sheets.

   A teacher may create, edit, copy and delete mark sheets for the grade and
   subject pairs they are assigned to (teacher_assignments) in that year.
   exams.manage still covers every sheet. The existing rules stay: after
   submission only an administrator can change a sheet, and a sheet with
   marks can't be deleted. */

create or replace function public.teacher_teaches(p_year_id text, p_class_id text, p_subject_id text)
returns boolean language sql stable security definer set search_path to 'public'
as $$
  select exists (
    select 1 from public.profiles p
    join public.teacher_assignments ta on ta.teacher_id = p.teacher_id
    where p.id = auth.uid() and p.role = 'teacher' and p.status = 'active'
      and ta.year_id = p_year_id and ta.class_id = p_class_id and ta.subject_id = p_subject_id
  );
$$;
revoke all on function public.teacher_teaches(text, text, text) from public, anon;
grant execute on function public.teacher_teaches(text, text, text) to authenticated;

create or replace function public.save_structure(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare
  is_new boolean := nullif(p_payload->>'id', '') is null;
  sid text := coalesce(nullif(p_payload->>'id', ''), 'as-' || replace(gen_random_uuid()::text, '-', ''));
  yr text := p_payload->>'year_id';
  cls text := p_payload->>'class_id';
  subj text := p_payload->>'subject_id';
  per text := btrim(coalesce(p_payload->>'period', ''));
  items jsonb := coalesce(p_payload->'items', '[]'::jsonb);
  confirm_remove boolean := coalesce((p_payload->>'confirm_remove')::boolean, false);
  manager boolean := public.has_perm('exams.manage');
  tid text; old public.assessment_structures; cur_status text; has_marks boolean := false;
  it jsonb; nm text; mx numeric; wt numeric; total numeric := 0; top numeric; r record;
  cls_name text; subj_name text;
begin
  if not is_new then
    select * into old from public.assessment_structures where id = sid for update;
    if old.id is null then raise exception 'This mark sheet no longer exists.'; end if;
    yr := old.year_id;
  end if;
  if not manager and not (
       public.teacher_teaches(yr, cls, subj)
       and (is_new or public.teacher_teaches(old.year_id, old.class_id, old.subject_id))) then
    raise exception 'You can only set up mark sheets for the grades and subjects you teach.' using errcode = '42501';
  end if;
  if jsonb_typeof(items) <> 'array' or jsonb_array_length(items) = 0 then raise exception 'Add at least one assessment.'; end if;
  if jsonb_array_length(items) > 20 then raise exception 'A mark sheet can have at most 20 assessments.'; end if;

  if lower(per) = 'annual' then tid := null;
  else
    select t.id into tid from public.terms t where t.year_id = yr and lower(btrim(t.name)) = lower(per);
    if tid is null then raise exception 'Choose one of this academic year''s semesters.'; end if;
  end if;

  for it in select * from jsonb_array_elements(items) loop
    nm := btrim(coalesce(it->>'name', ''));
    if nm = '' then raise exception 'Every assessment needs a name.'; end if;
    begin mx := (it->>'max')::numeric; wt := (it->>'weight')::numeric;
    exception when others then raise exception 'Check the numbers for %.', nm; end;
    if mx is null or mx <= 0 or mx > 1000 then raise exception '% needs a maximum mark above 0.', nm; end if;
    if wt is null or wt <= 0 or wt > 100 then raise exception '% needs a weight above 0%%.', nm; end if;
    total := total + wt;
  end loop;
  if abs(total - 100) > 0.01 then raise exception 'The weights add up to % — they must add up to exactly 100.', round(total, 2); end if;

  select name into cls_name from public.classes where id = cls;
  select name into subj_name from public.subjects where id = subj;
  if not is_new then
    select ms.status into cur_status from public.mark_submissions ms where ms.structure_id = sid;
    if not public.is_admin() and coalesce(cur_status, 'draft') not in ('draft', 'returned') then
      raise exception 'This mark sheet is locked after submission. Only an administrator can change it.';
    end if;
    has_marks := exists (select 1 from public.assessment_marks m where m.structure_id = sid);
    if has_marks and (old.class_id <> cls or old.subject_id <> subj or old.term_id is distinct from tid) then
      raise exception 'Marks are already entered, so the grade, subject and semester can''t change.';
    end if;
    for r in select ai.id, ai.name, (select count(*) from public.assessment_marks m where m.item_id = ai.id) n,
                    (select max(m.raw_mark) from public.assessment_marks m where m.item_id = ai.id) hi
               from public.assessment_items ai where ai.structure_id = sid loop
      select (x->>'max')::numeric into mx from jsonb_array_elements(items) x where x->>'id' = r.id;
      if not found then
        if r.n > 0 and not confirm_remove then
          raise exception '% has % mark(s). Confirm removing it.', r.name, r.n;
        end if;
      elsif r.hi is not null and mx < r.hi then
        raise exception '% has a mark of % entered, so its maximum can''t go below that.', r.name, r.hi;
      end if;
    end loop;
  end if;

  if exists (select 1 from public.assessment_structures s
              where s.year_id = yr and s.class_id = cls and s.subject_id = subj
                and s.term_id is not distinct from tid and s.id <> sid) then
    raise exception '% % already has a % mark sheet.', coalesce(cls_name, 'This grade'), coalesce(subj_name, ''), coalesce(nullif(per, ''), 'Annual');
  end if;

  insert into public.assessment_structures (id, year_id, class_id, subject_id, term_id)
  values (sid, yr, cls, subj, tid)
  on conflict (id) do update set class_id = excluded.class_id, subject_id = excluded.subject_id,
                                 term_id = excluded.term_id, updated_at = now();

  delete from public.assessment_items i
   where i.structure_id = sid and not (i.id = any(array(select x->>'id' from jsonb_array_elements(items) x where x->>'id' is not null)));

  insert into public.assessment_items (id, structure_id, name, max_mark, weight, sort)
  select coalesce(nullif(x.v->>'id', ''), 'ai-' || replace(gen_random_uuid()::text, '-', '')), sid, btrim(x.v->>'name'),
         (x.v->>'max')::numeric, (x.v->>'weight')::numeric, (x.n - 1)::int
    from jsonb_array_elements(items) with ordinality as x(v, n)
  on conflict (id) do update set name = excluded.name, max_mark = excluded.max_mark, weight = excluded.weight, sort = excluded.sort
    where assessment_items.structure_id = sid;

  perform public.log_action(case when is_new then 'assessment.create' else 'assessment.save' end, sid,
                            concat_ws(' · ', cls_name, subj_name, nullif(per, '')));
  return jsonb_build_object('structureId', sid);
end $function$;

create or replace function public.copy_structure(p_structure_id text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare
  src public.assessment_structures;
  tgt jsonb; nid text; created int := 0; skipped int := 0;
  targets jsonb := coalesce(p_payload->'targets', '[]'::jsonb);
  manager boolean := public.has_perm('exams.manage');
begin
  select * into src from public.assessment_structures where id = p_structure_id;
  if src.id is null then raise exception 'This mark sheet no longer exists.'; end if;
  if not manager and not public.teacher_teaches(src.year_id, src.class_id, src.subject_id) then
    raise exception 'You do not have permission to set up mark sheets.' using errcode = '42501';
  end if;
  if jsonb_typeof(targets) <> 'array' or jsonb_array_length(targets) > 200 then raise exception 'Choose up to 200 targets.'; end if;

  for tgt in select * from jsonb_array_elements(targets) loop
    if not exists (select 1 from public.classes where id = tgt->>'class_id')
       or not exists (select 1 from public.subjects where id = tgt->>'subject_id') then
      raise exception 'Unknown grade or subject.';
    end if;
    if not manager and not public.teacher_teaches(src.year_id, tgt->>'class_id', tgt->>'subject_id') then
      raise exception 'You can only set up mark sheets for the grades and subjects you teach.' using errcode = '42501';
    end if;
    if exists (select 1 from public.assessment_structures s
                where s.year_id = src.year_id and s.class_id = tgt->>'class_id'
                  and s.subject_id = tgt->>'subject_id' and s.term_id is not distinct from src.term_id) then
      skipped := skipped + 1; continue;
    end if;
    nid := 'as-' || replace(gen_random_uuid()::text, '-', '');
    insert into public.assessment_structures (id, year_id, class_id, subject_id, term_id)
    values (nid, src.year_id, tgt->>'class_id', tgt->>'subject_id', src.term_id);
    insert into public.assessment_items (id, structure_id, name, max_mark, weight, sort)
    select 'ai-' || replace(gen_random_uuid()::text, '-', ''), nid, ai.name, ai.max_mark, ai.weight, ai.sort
      from public.assessment_items ai where ai.structure_id = src.id;
    created := created + 1;
  end loop;

  perform public.log_action('assessment.copy', p_structure_id, created || ' created, ' || skipped || ' skipped');
  return jsonb_build_object('created', created, 'skipped', skipped);
end $function$;

create or replace function public.delete_assessment_structure(p_structure_id text)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions'
as $function$
declare st public.assessment_structures;
begin
  select * into st from public.assessment_structures where id = p_structure_id;
  if st.id is null then return jsonb_build_object('deleted', 0); end if;
  if not public.has_perm('exams.manage') then
    if not public.teacher_teaches(st.year_id, st.class_id, st.subject_id) then
      raise exception 'not permitted' using errcode = '42501';
    end if;
    if coalesce((select ms.status from public.mark_submissions ms where ms.structure_id = st.id), 'draft') not in ('draft', 'returned') then
      raise exception 'This mark sheet is locked after submission. Only an administrator can delete it.';
    end if;
  end if;
  if exists (select 1 from public.assessment_marks where structure_id = p_structure_id) then
    raise exception 'cannot delete an assessment that already has marks entered against it';
  end if;
  delete from public.assessment_structures where id = p_structure_id;
  perform public.log_action('assessment.delete', p_structure_id, null);
  return jsonb_build_object('deleted', 1);
end $function$;
