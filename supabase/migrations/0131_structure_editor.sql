/* Assessment structure editor — safe save, copy, and the data the editor needs.

   list_assessment_structures  + per-item mark count and highest mark, + structure mark count
   save_structure(payload)     validated save (weights = 100, max > highest mark entered,
                               no grade/subject/semester change once marks exist,
                               removing a component with marks needs confirm_remove,
                               friendly duplicate message)
   copy_structure(id, payload) copy components to other grade/subject pairs, same semester
   get_grade_bands(year)       the year's grading scale, without loading every mark */

create or replace function public.list_assessment_structures(p_year_id text default null)
returns jsonb language plpgsql stable set search_path to 'public', 'extensions'
as $$
declare
  yr text := coalesce(p_year_id, current_year_id());
  me public.profiles;
begin
  select p.* into me from public.profiles p where p.id = auth.uid() and p.status = 'active';
  if me.id is null or not public.has_perm('exams.view') then
    raise exception 'not permitted' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', s.id, 'year_id', s.year_id, 'class_id', s.class_id, 'subject_id', s.subject_id, 'term_id', s.term_id,
      'period', coalesce(t.name, s.term_id, 'Annual'), 'status', coalesce(ms.status, 'draft'),
      'mark_count', (select count(*) from public.assessment_marks m where m.structure_id = s.id),
      'items', coalesce((
        select jsonb_agg(jsonb_build_object('id', ai.id, 'name', ai.name, 'max', ai.max_mark, 'weight', ai.weight,
                                            'marks', coalesce(agg.n, 0), 'top', agg.top) order by ai.sort)
        from public.assessment_items ai
        left join lateral (select count(*) n, max(m.raw_mark) top from public.assessment_marks m where m.item_id = ai.id) agg on true
        where ai.structure_id = s.id
      ), '[]'::jsonb)
    ) order by s.class_id, s.subject_id, s.term_id, s.id)
    from public.assessment_structures s
    left join public.terms t on t.id = s.term_id
    left join public.mark_submissions ms on ms.structure_id = s.id
    where s.year_id = yr and (me.role = 'admin' or public.teacher_can_write_structure(s.id))
  ), '[]'::jsonb);
end $$;

create or replace function public.save_structure(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  is_new boolean := nullif(p_payload->>'id', '') is null;
  sid text := coalesce(nullif(p_payload->>'id', ''), 'as-' || replace(gen_random_uuid()::text, '-', ''));
  yr text := p_payload->>'year_id';
  cls text := p_payload->>'class_id';
  subj text := p_payload->>'subject_id';
  per text := btrim(coalesce(p_payload->>'period', ''));
  items jsonb := coalesce(p_payload->'items', '[]'::jsonb);
  confirm_remove boolean := coalesce((p_payload->>'confirm_remove')::boolean, false);
  tid text; old public.assessment_structures; cur_status text; has_marks boolean := false;
  it jsonb; nm text; mx numeric; wt numeric; total numeric := 0; top numeric; r record;
  cls_name text; subj_name text;
begin
  if not public.has_perm('exams.manage') then
    raise exception 'You do not have permission to set up mark sheets.' using errcode = '42501';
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
    select * into old from public.assessment_structures where id = sid for update;
    if old.id is null then raise exception 'This mark sheet no longer exists.'; end if;
    yr := old.year_id;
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
    where assessment_items.structure_id = sid;   -- never touch another sheet's component

  perform public.log_action(case when is_new then 'assessment.create' else 'assessment.save' end, sid,
                            concat_ws(' · ', cls_name, subj_name, nullif(per, '')));
  return jsonb_build_object('structureId', sid);
end $$;

create or replace function public.copy_structure(p_structure_id text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  src public.assessment_structures;
  tgt jsonb; nid text; created int := 0; skipped int := 0;
  targets jsonb := coalesce(p_payload->'targets', '[]'::jsonb);
begin
  if not public.has_perm('exams.manage') then
    raise exception 'You do not have permission to set up mark sheets.' using errcode = '42501';
  end if;
  select * into src from public.assessment_structures where id = p_structure_id;
  if src.id is null then raise exception 'This mark sheet no longer exists.'; end if;
  if jsonb_typeof(targets) <> 'array' or jsonb_array_length(targets) > 200 then raise exception 'Choose up to 200 targets.'; end if;

  for tgt in select * from jsonb_array_elements(targets) loop
    if not exists (select 1 from public.classes where id = tgt->>'class_id')
       or not exists (select 1 from public.subjects where id = tgt->>'subject_id') then
      raise exception 'Unknown grade or subject.';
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
end $$;

create or replace function public.get_grade_bands(p_year_id text default null)
returns jsonb language sql stable security definer set search_path to 'public'
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'min', g.min_pct, 'max', g.max_pct, 'grade', g.grade, 'remark', coalesce(g.remark, ''))
                            order by g.min_pct desc), '[]'::jsonb)
    from public.grade_bands g
   where g.year_id = coalesce(p_year_id, public.current_year_id())
     and auth.uid() is not null;
$$;

revoke all on function public.save_structure(jsonb) from public, anon;
revoke all on function public.copy_structure(text, jsonb) from public, anon;
revoke all on function public.get_grade_bands(text) from public, anon;
grant execute on function public.save_structure(jsonb) to authenticated;
grant execute on function public.copy_structure(text, jsonb) to authenticated;
grant execute on function public.get_grade_bands(text) to authenticated;
