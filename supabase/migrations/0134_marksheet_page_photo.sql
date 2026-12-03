/* get_marksheet_page: returns each student's photo_path (avatars on mark entry), and the
   total / complete checks now look only at this sheet's items, so rank is filled in. */

create or replace function public.get_marksheet_page(p_structure_id text, p_section_id text default null, p_search text default null, p_limit integer default 100, p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'extensions'
as $function$
declare
  st public.assessment_structures;
  me public.profiles;
  lim integer := least(greatest(coalesce(p_limit,100),1),100);
  off integer := greatest(coalesce(p_offset,0),0);
  q text := nullif(btrim(coalesce(p_search,'')),'');
begin
  select p.* into me from public.profiles p where p.id=auth.uid() and p.status='active';
  if me.id is null then
    raise exception 'not authenticated' using errcode='28000';
  end if;

  select * into st from public.assessment_structures where id=p_structure_id;
  if st.id is null or not public.has_perm('exams.view') or (me.role<>'admin' and not public.teacher_can_write_structure(st.id)) then
    raise exception 'not permitted' using errcode='42501';
  end if;

  return jsonb_build_object(
    'structure',jsonb_build_object(
      'id',st.id,'year_id',st.year_id,'class_id',st.class_id,'subject_id',st.subject_id,'term_id',st.term_id,
      'period',coalesce((select name from public.terms where id=st.term_id),st.term_id,'Annual')
    ),
    'status',coalesce((select ms.status from public.mark_submissions ms where ms.structure_id=st.id),'draft'),
    'submission',coalesce((select to_jsonb(ms) from public.mark_submissions ms where ms.structure_id=st.id),'{}'::jsonb),
    'items',coalesce((
      select jsonb_agg(jsonb_build_object('id',ai.id,'name',ai.name,'max',ai.max_mark,'weight',ai.weight) order by ai.sort)
      from public.assessment_items ai where ai.structure_id=st.id
    ),'[]'::jsonb),
    'rows',coalesce((
      with base as (
        select s.id sid,
               btrim(coalesce(s.first_name,'')||' '||coalesce(s.last_name,'')) fname,
               s.reg_no, s.photo_path,
               e.roll_number
        from public.enrollments e
        join public.students s on s.id=e.student_id
        where e.year_id=st.year_id and e.class_id=st.class_id and e.status='active'
          and (p_section_id is null or e.section_id=p_section_id)
          and (q is null or s.reg_no ilike '%'||q||'%' or
               (coalesce(s.first_name,'')||' '||coalesce(s.last_name,'')) ilike '%'||q||'%')
      ),
      calc as (
        select b.*,
          coalesce((
            select jsonb_object_agg(m.item_id,m.raw_mark)
            from public.assessment_marks m
            where m.structure_id=st.id and m.student_id=b.sid
          ),'{}'::jsonb) marks
        from base b
      ),
      totals as (
        select c.*,
          coalesce((
            select sum(((c.marks->>ai.id)::numeric/nullif(ai.max_mark,0))*ai.weight)
            from public.assessment_items ai
            where ai.structure_id=st.id and c.marks ? ai.id
          ),0) total,
          exists(select 1 from public.assessment_items ai where ai.structure_id=st.id)
          and not exists(
            select 1 from public.assessment_items ai
            where ai.structure_id=st.id and nullif(c.marks->>ai.id,'') is null
          ) complete
        from calc c
      ),
      ranked as (
        select t.*,
               count(*) over() total_count,
               case when t.complete then rank() over(order by t.complete desc, t.total desc) else null end as row_rank
        from totals t
      ),
      paged as (
        select *
        from ranked
        order by roll_number nulls last,fname,sid
        limit lim offset off
      )
      select jsonb_agg(jsonb_build_object(
        'student_id',sid,'full_name',fname,'reg_no',reg_no,'roll_number',roll_number,'photo_path',photo_path,
        'marks',marks,'total',total,'pct',round(total,1),'complete',complete,
        'rank',row_rank,'total_count',total_count
      ) order by roll_number nulls last,fname,sid)
      from paged
    ),'[]'::jsonb)
  );
end;
$function$;
