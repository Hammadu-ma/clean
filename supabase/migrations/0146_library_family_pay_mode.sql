/* ---------------------------------------------------------------------
   0146 — Families choose how to pay when requesting a book:
          "cash" (pay the library) or "loan" (pay later from Fees).
   * library_transactions.pay_mode stores the family's choice on the request.
   * library_request   — purchase only; takes p_pay_mode ('cash' | 'loan').
   * library_review    — approve takes p_paid: true = cash received (fee is
                         created and settled), false = fee added unpaid (loan).
   * library_list_transactions now returns payMode.
   Idempotent — safe to re-run. Needs 0090–0096.
   --------------------------------------------------------------------- */

alter table public.library_transactions add column if not exists pay_mode text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'library_tx_pay_mode') then
    alter table public.library_transactions add constraint library_tx_pay_mode
      check (pay_mode is null or pay_mode in ('cash','loan'));
  end if;
end $$;

drop function if exists public.library_request(text,text,text,int,text);
drop function if exists public.library_review(text,text,text,date);

create or replace function public.library_request(
  p_book_id text, p_student_id text, p_kind text, p_qty int default 1, p_note text default null,
  p_pay_mode text default 'cash')
returns jsonb language plpgsql security definer set search_path = public as $$
declare b public.library_books; q int := greatest(coalesce(p_qty,1),1); t uuid; pm text := coalesce(nullif(btrim(p_pay_mode),''), 'cash');
begin
  if not (public.is_admin() or public.has_perm('library.request')) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_kind <> 'purchase' then raise exception 'families can only buy books'; end if;
  if pm not in ('cash','loan') then raise exception 'payment must be cash or loan'; end if;
  if q > 5 then raise exception 'you can request at most 5 copies at a time'; end if;
  if not public.library_can_act_for(p_student_id) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into b from public.library_books where id = p_book_id::uuid and status = 'active';
  if b.id is null then raise exception 'book not found'; end if;
  if b.copies_available < q then raise exception 'only % cop% available', b.copies_available,
       case when b.copies_available = 1 then 'y is' else 'ies are' end; end if;
  if exists (select 1 from public.library_transactions x
              where x.book_id = b.id and x.student_id = p_student_id and x.kind = p_kind and x.status = 'requested') then
    raise exception 'you already have a pending request for this book';
  end if;
  insert into public.library_transactions (book_id, student_id, kind, status, qty, unit_price, total, requested_by, note, pay_mode)
  values (b.id, p_student_id, p_kind, 'requested', q, b.price, b.price * q, auth.uid(), nullif(btrim(p_note),''), pm)
  returning id into t;
  perform public._notify_profiles(
    array(select pr.id from public.profiles pr where pr.status = 'active' and pr.role = 'admin'),
    'library', 'Book request', b.title || ' — buy request (×' || q || ', ' || case when pm = 'loan' then 'loan' else 'cash' end || ')');
  return jsonb_build_object('id', t);
end $$;

create or replace function public.library_review(
  p_id text, p_decision text, p_note text default null, p_due_date date default null, p_paid boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t public.library_transactions; b public.library_books; fid text; new_status text;
begin
  perform public._library_manage();
  select * into t from public.library_transactions where id = p_id::uuid for update;
  if t.id is null or t.status <> 'requested' then raise exception 'request is not pending'; end if;

  if p_decision = 'reject' then
    update public.library_transactions set status = 'rejected', admin_note = nullif(btrim(p_note),''),
           handled_by = auth.uid(), decided_at = now() where id = t.id;
    perform public._library_notify_student(t.student_id, 'Book request declined',
      coalesce(nullif(btrim(p_note),''), 'Your book request was not approved.'));
    return jsonb_build_object('status','rejected');
  end if;
  if p_decision <> 'approve' then raise exception 'decision must be approve or reject'; end if;

  select * into b from public.library_books where id = t.book_id for update;   -- serialise on the book
  if b.copies_available < t.qty then
    raise exception 'not enough copies: % available, % requested', b.copies_available, t.qty;
  end if;
  update public.library_books set copies_available = copies_available - t.qty, updated_at = now() where id = b.id;

  if t.kind = 'purchase' then
    fid := public._library_fee(t.student_id, 'Book: ' || b.title || case when t.qty > 1 then ' ×' || t.qty else '' end, t.total);
    if p_paid then perform public._library_mark_paid(fid); end if;   -- cash received: fee is settled
    new_status := 'purchased';
  else
    new_status := 'borrowed';
  end if;
  update public.library_transactions set status = new_status, fee_item_id = fid,
         due_date = case when t.kind = 'borrow' then coalesce(p_due_date, current_date + 14) end,
         admin_note = nullif(btrim(p_note),''), handled_by = auth.uid(), decided_at = now()
   where id = t.id;
  perform public.log_action('library.' || new_status, t.id::text, b.title);
  perform public._library_notify_student(t.student_id,
    case when t.kind = 'purchase' then 'Book purchase approved' else 'Book borrow approved' end,
    b.title || case when t.kind = 'purchase' then case when p_paid then ' — paid in cash, thank you.' else ' — fee added, please pay from Fees.' end
                    else ' — due ' || to_char(coalesce(p_due_date, current_date + 14), 'DD Mon YYYY') || '.' end);
  return jsonb_build_object('status', new_status, 'feeItemId', fid);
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
           t.kind, t.pay_mode as "payMode", t.status, t.qty, t.unit_price as "unitPrice", t.total, t.due_date as "dueDate",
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

do $$ declare f text; begin
  foreach f in array array[
    'library_request(text,text,text,int,text,text)', 'library_review(text,text,text,date,boolean)']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
notify pgrst, 'reload schema';
