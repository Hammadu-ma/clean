/* ---------------------------------------------------------------------
   0093 — Library sales: "cash paid" or "loan"

   When books are sold to a family the librarian chooses:
     cash paid -> the fee item is created AND settled in the same step
                  (paid = amount, with a cash entry in the payment history),
                  so it counts as money received.
     loan      -> the fee item is added unpaid, due in 14 days, and shows in
                  the family's Fees to be paid later (the previous behaviour).
   Applies to library_transfer (one book) and library_transfer_many (several).
   Idempotent — safe to re-run. Needs 0090–0092.
   --------------------------------------------------------------------- */

create or replace function public._library_mark_paid(p_fee_item_id text)
returns void language plpgsql security definer set search_path = public as $$
declare f public.fee_items; recorder text;
begin
  if p_fee_item_id is null then return; end if;
  select * into f from public.fee_items where id = p_fee_item_id for update;
  if f.id is null then return; end if;
  select full_name into recorder from public.profiles where id = auth.uid();
  update public.fee_items
     set paid = f.amount,
         payments = coalesce(payments, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
           'id', 'pay-' || replace(gen_random_uuid()::text, '-', ''),
           'amount', f.amount, 'method', 'cash', 'reference', null, 'bank', null,
           'date', to_char(now(), 'YYYY-MM-DD'), 'recordedBy', recorder))
   where id = f.id;
end $$;
revoke all on function public._library_mark_paid(text) from public, anon, authenticated;

-- replace the older signatures so calls with the old argument list are not ambiguous
drop function if exists public.library_transfer(text,text,text,int,date,text);
drop function if exists public.library_transfer_many(text,text,jsonb,date,text);

create or replace function public.library_transfer(
  p_book_id text, p_student_id text, p_kind text, p_qty int default 1,
  p_due_date date default null, p_note text default null, p_paid boolean default false)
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
    if p_paid then perform public._library_mark_paid(fid); end if;   -- cash received: fee is settled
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
    b.title || case when p_kind = 'purchase' then case when p_paid then ' — paid in cash, thank you.' else ' — fee added, please pay from Fees.' end else '' end);
  return jsonb_build_object('id', t, 'status', st, 'feeItemId', fid, 'copiesAvailable', b.copies_available - q);
end $$;

create or replace function public.library_transfer_many(
  p_student_id text, p_kind text, p_payload jsonb,
  p_due_date date default null, p_note text default null, p_paid boolean default false)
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
                                 greatest(coalesce((it->>'qty')::int, 1), 1), null, p_note, coalesce(p_paid, false));
    cnt := cnt + 1;
    if r->>'feeItemId' is not null then fees := fees + 1; end if;
  end loop;
  return jsonb_build_object('books', cnt, 'fees', fees, 'paid', coalesce(p_paid, false));
end $$;

do $$ declare f text; begin
  foreach f in array array[
    'library_transfer(text,text,text,int,date,text,boolean)', 'library_transfer_many(text,text,jsonb,date,text,boolean)']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
