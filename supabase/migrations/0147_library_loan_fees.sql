/* ---------------------------------------------------------------------
   0147 — Library loans (pay later) always reach Fees.
   * Book charges (loan purchases, lost books) are not school fees, so the
     fee-exempt list no longer silently drops them.
   * library_list_transactions: p_status 'loan' lists approved pay-later
     purchases; rows include feePaid / feeBalance.
   * Restores the fee for loan purchases approved before this fix.
   --------------------------------------------------------------------- */

create or replace function public._fee_items_skip_whitelisted()
returns trigger language plpgsql security definer set search_path to 'public'
as $$
begin
  if coalesce(current_setting('app.fee_force', true), '') = 'true' then return new; end if;  -- library charges
  if public.fee_is_whitelisted(new.student_id, new.year_id) then
    return null;                                   -- silently skip this row
  end if;
  return new;
end $$;

create or replace function public._library_fee(p_student_id text, p_label text, p_amount numeric)
returns text language plpgsql security definer set search_path to 'public'
as $$
declare fid text := 'fee-' || replace(gen_random_uuid()::text, '-', ''); yr text := public.current_year_id();
begin
  if coalesce(p_amount, 0) <= 0 then return null; end if;
  perform set_config('app.fee_force', 'true', true);
  insert into public.fee_items (id, student_id, label, amount, paid, due_date, year_id, payments)
  values (fid, p_student_id, left(p_label, 200), p_amount, 0, current_date + 14, yr, '[]'::jsonb);
  perform set_config('app.fee_force', 'false', true);
  if not exists (select 1 from public.fee_items where id = fid) then
    raise exception 'Could not add the book fee to this family.';
  end if;
  return fid;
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
          or (p_status = 'overdue' and t.status = 'borrowed' and t.due_date < current_date)
          or (p_status = 'loan' and t.status = 'purchased' and t.pay_mode = 'loan'))
     and (p_student_id is null or p_student_id = '' or t.student_id = p_student_id)
     and (p_book_id is null or p_book_id = '' or t.book_id = p_book_id::uuid);
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into res from (
    select t.id, t.book_id as "bookId", b.title as "bookTitle", b.thumbnail, b.grade,
           t.student_id as "studentId",
           coalesce(trim(s.first_name || ' ' || coalesce(s.middle_name || ' ', '') || s.last_name), sp.full_name) as "studentName",
           t.staff_id as "staffId",
           t.kind, t.pay_mode as "payMode", t.status, t.qty, t.unit_price as "unitPrice", t.total, t.due_date as "dueDate",
           (t.status = 'borrowed' and t.due_date < current_date) as overdue,
           t.fee_item_id as "feeItemId",
           (f.id is not null and f.paid >= f.amount) as "feePaid",
           case when f.id is not null then greatest(f.amount - f.paid, 0) end as "feeBalance",
           t.note, t.admin_note as "adminNote",
           t.created_at as "createdAt", t.decided_at as "decidedAt", t.returned_at as "returnedAt"
      from public.library_transactions t
      join public.library_books b on b.id = t.book_id
      left join public.students s on s.id = t.student_id
      left join public.profiles sp on sp.id = t.staff_id
      left join public.fee_items f on f.id = t.fee_item_id
     where (mgr or public.library_can_act_for(t.student_id))
       and (p_status is null or p_status = '' or t.status = p_status
            or (p_status = 'overdue' and t.status = 'borrowed' and t.due_date < current_date)
            or (p_status = 'loan' and t.status = 'purchased' and t.pay_mode = 'loan'))
       and (p_student_id is null or p_student_id = '' or t.student_id = p_student_id)
       and (p_book_id is null or p_book_id = '' or t.book_id = p_book_id::uuid)
     order by coalesce(t.decided_at, t.created_at) desc
     limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
  ) x;
  return jsonb_build_object('total', n, 'rows', res);
end $$;

-- Restore fees for approved loan purchases whose fee was dropped.
do $$ declare t record; b record; nid text; begin
  perform set_config('app.fee_force', 'true', true);
  for t in select * from public.library_transactions x
            where x.status = 'purchased' and x.pay_mode = 'loan' and x.total > 0
              and (x.fee_item_id is null or not exists (select 1 from public.fee_items f where f.id = x.fee_item_id)) loop
    select title into b from public.library_books where id = t.book_id;
    insert into public.fee_items (id, student_id, label, amount, paid, due_date, year_id, payments)
    values (coalesce(t.fee_item_id, 'fee-' || replace(gen_random_uuid()::text, '-', '')), t.student_id,
            left('Book: ' || b.title || case when t.qty > 1 then ' ×' || t.qty else '' end, 200), t.total, 0,
            coalesce(t.decided_at::date, current_date) + 14, public.current_year_id(), '[]'::jsonb)
    returning id into nid;
    update public.library_transactions set fee_item_id = nid where id = t.id;
  end loop;
  perform set_config('app.fee_force', 'false', true);
end $$;
