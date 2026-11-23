/* ---------------------------------------------------------------------
   0096 — Library history by PEOPLE

   library_history_people(view, search, limit, offset)
     view 'borrowed' -> everyone who borrowed books (staff loans and any older
                        student loans), with copies, currently on loan, overdue.
     view 'sold'     -> everyone who was sold books, with copies and amount.
     One row per person (a student or a staff member), newest activity first.
   library_history_person_books(person, view)
     The books behind one person row (person key = 's:<student id>' or
     'p:<staff profile id>'), newest first.
   Librarian/admin only, read-only. Idempotent — safe to re-run.
   --------------------------------------------------------------------- */

create or replace function public.library_history_people(
  p_view text, p_search text default null, p_limit int default 40, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare res jsonb; n int; s text := nullif(btrim(coalesce(p_search, '')), '');
begin
  perform public._library_manage();
  if p_view not in ('borrowed','sold') then raise exception 'view must be borrowed or sold'; end if;

  with ppl as (
    select coalesce('s:' || t.student_id, 'p:' || t.staff_id::text) as pkey,
           coalesce(trim(st.first_name || ' ' || coalesce(st.middle_name || ' ', '') || st.last_name), sp.full_name) as pname,
           case when t.student_id is not null then 'student' else 'staff' end as ptype,
           count(distinct t.book_id)::int as books, coalesce(sum(t.qty), 0)::int as copies,
           coalesce(sum(t.total), 0) as amount,
           coalesce(sum(t.qty) filter (where t.status = 'borrowed'), 0)::int as on_loan,
           (count(*) filter (where t.status = 'borrowed' and t.due_date < current_date))::int as overdue,
           max(coalesce(t.decided_at, t.created_at)) as last_at
      from public.library_transactions t
      left join public.students st on st.id = t.student_id
      left join public.profiles sp on sp.id = t.staff_id
     where ((p_view = 'borrowed' and t.kind = 'borrow' and t.status in ('borrowed','returned','lost'))
         or (p_view = 'sold'     and t.kind = 'purchase' and t.status = 'purchased'))
     group by 1, 2, 3
  ), flt as (
    select * from ppl where s is null or pname ilike '%' || s || '%'
  ), pg as (
    select * from flt order by last_at desc
     limit least(greatest(coalesce(p_limit, 40), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
  )
  select (select count(*) from flt),
         coalesce((select jsonb_agg(jsonb_build_object(
           'key', pkey, 'name', pname, 'type', ptype, 'books', books, 'copies', copies,
           'amount', amount, 'onLoan', on_loan, 'overdue', overdue, 'lastAt', last_at)
           order by last_at desc) from pg), '[]'::jsonb)
    into n, res;
  return jsonb_build_object('total', n, 'rows', res);
end $$;

create or replace function public.library_history_person_books(p_person text, p_view text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare res jsonb; sid text; pid uuid;
begin
  perform public._library_manage();
  if p_view not in ('borrowed','sold') then raise exception 'view must be borrowed or sold'; end if;
  if p_person like 's:%' then sid := substr(p_person, 3);
  elsif p_person like 'p:%' then pid := substr(p_person, 3)::uuid;
  else raise exception 'unknown person'; end if;

  select coalesce(jsonb_agg(to_jsonb(x) order by x."createdAt" desc), '[]'::jsonb) into res from (
    select t.id, t.book_id as "bookId", b.title as "bookTitle", b.thumbnail, b.author,
           t.qty, t.status, t.unit_price as "unitPrice", t.total, t.due_date as "dueDate",
           (t.status = 'borrowed' and t.due_date < current_date) as overdue,
           t.created_at as "createdAt", t.returned_at as "returnedAt"
      from public.library_transactions t
      join public.library_books b on b.id = t.book_id
     where ((sid is not null and t.student_id = sid) or (pid is not null and t.staff_id = pid))
       and ((p_view = 'borrowed' and t.kind = 'borrow' and t.status in ('borrowed','returned','lost'))
         or (p_view = 'sold'     and t.kind = 'purchase' and t.status = 'purchased'))
     limit 200
  ) x;
  return res;
end $$;

do $$ declare f text; begin
  foreach f in array array['library_history_people(text,text,int,int)', 'library_history_person_books(text,text)']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
notify pgrst, 'reload schema';
