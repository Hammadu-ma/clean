/* Report cards — one call for a whole grade.

   get_class_report(year, class, section?, published_only)
   → { periods: [{name, seq}], students: [{ id, reg_no, name, section_id, roll,
         periods: { "<name>": {avg, done, total, rank} }, year_avg, year_rank,
         section_size, absent }] }

   A subject counts once every assessment has a mark; its score is
   Σ mark/max × weight (weights total 100, so it is already a percentage).
   A semester average is the mean of its complete subjects; the year average
   is the mean of the semester averages. Ranks are within the section,
   standard competition ranking (ties share a place), computed over the whole
   section even when the caller can only see some of its students. */

create or replace function public.get_class_report(p_year_id text, p_class_id text, p_section_id text default null, p_published_only boolean default false)
returns jsonb language plpgsql stable security definer set search_path to 'public'
as $$
declare
  yr text := coalesce(p_year_id, public.current_year_id());
  res jsonb;
begin
  if auth.uid() is null or not (public.is_admin() or public.has_perm('reports.view')) then
    raise exception 'You do not have permission to view reports.' using errcode = '42501';
  end if;

  with st as (
    select a.id, coalesce(t.name, 'Annual') as period, coalesce(t.seq, 999) as seq
      from public.assessment_structures a
      left join public.terms t on t.id = a.term_id
      left join public.mark_submissions ms on ms.structure_id = a.id
     where a.year_id = yr and a.class_id = p_class_id
       and (not p_published_only or ms.status = 'published')
  ),
  enr as (
    select e.student_id, e.section_id, e.roll_number
      from public.enrollments e
     where e.year_id = yr and e.class_id = p_class_id and e.status = 'active'
  ),
  subj as (
    select e.student_id, st.id as structure_id, st.period, st.seq,
           count(ai.id) as n_items, count(m.id) as n_marks,
           sum(coalesce(m.raw_mark, 0) / nullif(ai.max_mark, 0) * ai.weight) as pct
      from enr e
      cross join st
      join public.assessment_items ai on ai.structure_id = st.id
      left join public.assessment_marks m on m.item_id = ai.id and m.student_id = e.student_id
     group by e.student_id, st.id, st.period, st.seq
  ),
  per as (
    select s.student_id, s.period, s.seq,
           avg(s.pct) filter (where s.n_items > 0 and s.n_marks = s.n_items) as avg,
           count(*) filter (where s.n_items > 0 and s.n_marks = s.n_items) as done,
           count(*) as total
      from subj s group by s.student_id, s.period, s.seq
  ),
  per_ranked as (
    select p.*, e.section_id,
           case when p.avg is null then null
                else rank() over (partition by e.section_id, p.period order by p.avg desc nulls last) end as rnk
      from per p join enr e on e.student_id = p.student_id
  ),
  yr_avg as (
    select e.student_id, e.section_id, avg(p.avg) as year_avg
      from enr e left join per p on p.student_id = e.student_id and p.avg is not null
     group by e.student_id, e.section_id
  ),
  yr_ranked as (
    select y.*, case when y.year_avg is null then null
                     else rank() over (partition by y.section_id order by y.year_avg desc nulls last) end as year_rank,
           count(*) over (partition by y.section_id) as section_size
      from yr_avg y
  ),
  absent as (
    select ae.student_id, count(*) filter (where ae.status = 'absent') as n
      from public.attendance_entries ae
      join enr e on e.student_id = ae.student_id
     where ae.year_id = yr
     group by ae.student_id
  )
  select jsonb_build_object(
    'periods', coalesce((select jsonb_agg(jsonb_build_object('name', x.period, 'seq', x.seq) order by x.seq, x.period)
                           from (select distinct period, seq from st) x), '[]'::jsonb),
    'students', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', s.id, 'reg_no', s.reg_no,
               'name', btrim(concat_ws(' ', s.first_name, nullif(s.middle_name, ''), s.last_name)),
               'section_id', e.section_id, 'roll', e.roll_number,
               'periods', coalesce((select jsonb_object_agg(pr.period, jsonb_build_object(
                                      'avg', round(pr.avg, 2), 'done', pr.done, 'total', pr.total, 'rank', pr.rnk))
                                      from per_ranked pr where pr.student_id = e.student_id), '{}'::jsonb),
               'year_avg', round(y.year_avg, 2), 'year_rank', y.year_rank, 'section_size', y.section_size,
               'absent', coalesce(ab.n, 0))
             order by e.roll_number nulls last, s.first_name, s.last_name)
        from enr e
        join public.students s on s.id = e.student_id
        join yr_ranked y on y.student_id = e.student_id
        left join absent ab on ab.student_id = e.student_id
       where (p_section_id is null or e.section_id = p_section_id)
         and public.can_view_student(e.student_id)
    ), '[]'::jsonb)
  ) into res;

  return res;
end $$;

revoke all on function public.get_class_report(text, text, text, boolean) from public, anon;
grant execute on function public.get_class_report(text, text, text, boolean) to authenticated;
