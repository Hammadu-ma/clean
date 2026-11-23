/* ---------------------------------------------------------------------
   0092 — Library rules: families only BUY, staff only BORROW, no "give"

   * library_transfer / library_transfer_many: students/families can only be
     sold books (borrow and gift are rejected).
   * Staff (teachers, admins) can borrow books: library_list_staff and
     library_lend_staff. A staff loan is a library_transactions row with
     staff_id set instead of student_id; returns work as before (no fee is
     raised if a staff loan is marked lost).
   Idempotent — safe to re-run. Needs 0090 and 0091.
   --------------------------------------------------------------------- */

alter table public.library_transactions alter column student_id drop not null;
alter table public.library_transactions add column if not exists staff_id uuid references public.profiles(id) on delete cascade;
create index if not exists ix_library_tx_staff on public.library_transactions (staff_id, status);
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'library_tx_one_borrower') then
    alter table public.library_transactions add constraint library_tx_one_borrower
      check ((student_id is null) <> (staff_id is null));
  end if;
end $$;

create or replace function public.library_transfer(
  p_book_id text, p_student_id text, p_kind text, p_qty int default 1,
  p_due_date date default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b public.library_books; q int := greatest(coalesce(p_qty,1),1); fid text; st text; t uuid;
begin
  perform public._library_manage();
  if p_kind <> 'purchase' then raise exception 'families can only buy books'; end if;
  if q > 100 then raise exception 'quantity too large'; end if;
  if not exists (select 1 from public.students s where s.id = p_student_id) then raise exception 'unknown student'; end if;

  select * into b from public.library_books where id = p_book_id::uuid for update;
  if b.id is null then raise exception 'book not found'; end if;
  if b.copies_available < q then raise exception 'not enough copies: % available, % requested', b.copies_available, q; end if;

  update public.library_books set copies_available = copies_available - q, updated_at = now() where id = b.id;
  if p_kind = 'purchase' then
    fid := public._library_fee(p_student_id, 'Book: ' || b.title || case when q > 1 then ' ×' || q else '' end, b.price * q);
    st := 'purchased';
  elsif p_kind = 'gift' then st := 'gifted';
  else st := 'borrowed'; end if;

  insert into public.library_transactions (book_id, student_id, kind, status, qty, unit_price, total,
                                           due_date, fee_item_id, requested_by, handled_by, admin_note, decided_at)
  values (b.id, p_student_id, p_kind, st, q, b.price, case when p_kind = 'purchase' then b.price * q else 0 end,
          case when p_kind = 'borrow' then coalesce(p_due_date, current_date + 14) end,
          fid, auth.uid(), auth.uid(), nullif(btrim(p_note),''), now())
  returning id into t;
  perform public.log_action('library.transfer.' || p_kind, t::text, b.title || ' → ' || p_student_id);
  perform public._library_notify_student(p_student_id,
    case p_kind when 'borrow' then 'Book lent to you' when 'gift' then 'Book given to you' else 'Book sold to you' end,
    b.title || case when p_kind = 'purchase' then ' — fee added, please pay from Fees.' else '' end);
  return jsonb_build_object('id', t, 'status', st, 'feeItemId', fid, 'copiesAvailable', b.copies_available - q);
end $$;

create or replace function public.library_return(p_id text, p_outcome text default 'returned', p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t public.library_transactions; b public.library_books; fid text;
begin
  perform public._library_manage();
  if p_outcome not in ('returned','lost') then raise exception 'outcome must be returned or lost'; end if;
  select * into t from public.library_transactions where id = p_id::uuid for update;
  if t.id is null or t.status <> 'borrowed' then raise exception 'this loan is not active'; end if;
  select * into b from public.library_books where id = t.book_id for update;

  if p_outcome = 'returned' then
    update public.library_books set copies_available = least(copies_available + t.qty, copies_total), updated_at = now() where id = b.id;
  else
    if t.student_id is not null then fid := public._library_fee(t.student_id, 'Lost book: ' || b.title || case when t.qty > 1 then ' ×' || t.qty else '' end, b.price * t.qty); end if;
    -- the copy is gone for good: shrink the library's total so stock stays truthful
    update public.library_books set copies_total = greatest(copies_total - t.qty, 0), updated_at = now() where id = b.id;
  end if;
  update public.library_transactions set status = p_outcome, returned_at = now(), handled_by = auth.uid(),
         fee_item_id = coalesce(fid, fee_item_id), admin_note = coalesce(nullif(btrim(p_note),''), admin_note)
   where id = t.id;
  perform public.log_action('library.' || p_outcome, t.id::text, b.title);
  return jsonb_build_object('status', p_outcome, 'feeItemId', fid);
end $$;

create or replace function public.library_list_transactions(
  p_status text default null, p_student_id text default null, p_book_id text default null,
  p_limit int default 50, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare mgr boolean := public.is_admin() or public.has_perm('library.manage'); res jsonb; n int;
begin
  if not (mgr or public.has_perm('library.view')) then raise exception 'not permitted' using errcode = '42501'; end if;
  select count(*) into n from public.library_transactions t
   where (mgr or public.library_can_act_for(t.student_id))
     and (p_status is null or p_status = '' or t.status = p_status
          or (p_status = 'overdue' and t.status = 'borrowed' and t.due_date < current_date))
     and (p_student_id is null or p_student_id = '' or t.student_id = p_student_id)
     and (p_book_id is null or p_book_id = '' or t.book_id = p_book_id::uuid);
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into res from (
    select t.id, t.book_id as "bookId", b.title as "bookTitle", b.thumbnail, b.grade,
           t.student_id as "studentId",
           coalesce(trim(s.first_name || ' ' || coalesce(s.middle_name || ' ', '') || s.last_name), sp.full_name) as "studentName",
           t.staff_id as "staffId",
           t.kind, t.status, t.qty, t.unit_price as "unitPrice", t.total, t.due_date as "dueDate",
           (t.status = 'borrowed' and t.due_date < current_date) as overdue,
           t.fee_item_id as "feeItemId", t.note, t.admin_note as "adminNote",
           t.created_at as "createdAt", t.decided_at as "decidedAt", t.returned_at as "returnedAt"
      from public.library_transactions t
      join public.library_books b on b.id = t.book_id
      left join public.students s on s.id = t.student_id
      left join public.profiles sp on sp.id = t.staff_id
     where (mgr or public.library_can_act_for(t.student_id))
       and (p_status is null or p_status = '' or t.status = p_status
            or (p_status = 'overdue' and t.status = 'borrowed' and t.due_date < current_date))
       and (p_student_id is null or p_student_id = '' or t.student_id = p_student_id)
       and (p_book_id is null or p_book_id = '' or t.book_id = p_book_id::uuid)
     order by t.created_at desc
     limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
  ) x;
  return jsonb_build_object('total', n, 'rows', res);
end $$;

create or replace function public.library_list_staff(
  p_search text default null, p_limit int default 40, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare res jsonb; n int; s text := nullif(btrim(coalesce(p_search, '')), '');
begin
  perform public._library_manage();
  select count(*) into n from public.profiles p
   where p.role in ('admin','teacher') and p.status = 'active' and (s is null or p.full_name ilike '%'||s||'%');
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'name', x.full_name, 'role', x.role, 'phone', x.phone,
           'onLoan', coalesce((select sum(t.qty) from public.library_transactions t
                                where t.staff_id = x.id and t.status = 'borrowed'), 0)) order by x.full_name), '[]'::jsonb)
    into res from (
      select p.id, p.full_name, p.role, p.phone from public.profiles p
       where p.role in ('admin','teacher') and p.status = 'active' and (s is null or p.full_name ilike '%'||s||'%')
       order by p.full_name
       limit least(greatest(coalesce(p_limit, 40), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) x;
  return jsonb_build_object('total', n, 'rows', res);
end $$;

create or replace function public.library_lend_staff(
  p_staff_id text, p_payload jsonb, p_due_date date default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare it jsonb; b public.library_books; q int; cnt int := 0; sid uuid := p_staff_id::uuid; names text := '';
begin
  perform public._library_manage();
  if not exists (select 1 from public.profiles p where p.id = sid and p.role in ('admin','teacher') and p.status = 'active') then
    raise exception 'unknown staff member';
  end if;
  if jsonb_typeof(p_payload->'items') <> 'array' or jsonb_array_length(p_payload->'items') = 0 then
    raise exception 'choose at least one book';
  end if;
  if jsonb_array_length(p_payload->'items') > 40 then raise exception 'too many books at once (max 40)'; end if;

  for it in select * from jsonb_array_elements(p_payload->'items') loop
    q := greatest(coalesce((it->>'qty')::int, 1), 1);
    if q > 100 then raise exception 'quantity too large'; end if;
    select * into b from public.library_books where id = (it->>'bookId')::uuid for update;
    if b.id is null then raise exception 'book not found'; end if;
    if b.copies_available < q then raise exception 'not enough copies of %: % available, % requested', b.title, b.copies_available, q; end if;
    update public.library_books set copies_available = copies_available - q, updated_at = now() where id = b.id;
    insert into public.library_transactions (book_id, staff_id, kind, status, qty, unit_price, total,
                                             due_date, requested_by, handled_by, admin_note, decided_at)
    values (b.id, sid, 'borrow', 'borrowed', q, b.price, 0, coalesce(p_due_date, current_date + 14),
            auth.uid(), auth.uid(), nullif(btrim(p_note),''), now());
    perform public.log_action('library.lend.staff', sid::text, b.title);
    names := names || case when names = '' then '' else ', ' end || b.title;
    cnt := cnt + 1;
  end loop;
  perform public._notify_profiles(array[sid], 'library', 'Books lent to you',
    left(names, 200) || ' — due ' || to_char(coalesce(p_due_date, current_date + 14), 'DD Mon YYYY') || '.');
  return jsonb_build_object('books', cnt);
end $$;

-- families: sell only
create or replace function public.library_transfer_many(
  p_student_id text, p_kind text, p_payload jsonb,
  p_due_date date default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare it jsonb; cnt int := 0; fees int := 0; r jsonb;
begin
  perform public._library_manage();
  if p_kind <> 'purchase' then raise exception 'families can only buy books'; end if;
  if jsonb_typeof(p_payload->'items') <> 'array' or jsonb_array_length(p_payload->'items') = 0 then
    raise exception 'choose at least one book';
  end if;
  if jsonb_array_length(p_payload->'items') > 40 then raise exception 'too many books at once (max 40)'; end if;
  for it in select * from jsonb_array_elements(p_payload->'items') loop
    r := public.library_transfer(it->>'bookId', p_student_id, 'purchase',
                                 greatest(coalesce((it->>'qty')::int, 1), 1), null, p_note);
    cnt := cnt + 1;
    if r->>'feeItemId' is not null then fees := fees + 1; end if;
  end loop;
  return jsonb_build_object('books', cnt, 'fees', fees);
end $$;

do $$ declare f text; begin
  foreach f in array array[
    'library_transfer(text,text,text,int,date,text)', 'library_return(text,text,text)',
    'library_list_transactions(text,text,text,int,int)', 'library_list_staff(text,int,int)',
    'library_lend_staff(text,jsonb,date,text)', 'library_transfer_many(text,text,jsonb,date,text)']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
