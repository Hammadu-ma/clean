/* ---------------------------------------------------------------------
   0095 — Families can only REQUEST TO BUY (no borrow requests)
   Same function as 0090's library_request, with borrow rejected.
   Idempotent — safe to re-run.
   --------------------------------------------------------------------- */

create or replace function public.library_request(
  p_book_id text, p_student_id text, p_kind text, p_qty int default 1, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b public.library_books; q int := greatest(coalesce(p_qty,1),1); t uuid;
begin
  if not (public.is_admin() or public.has_perm('library.request')) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_kind <> 'purchase' then raise exception 'families can only buy books'; end if;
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
  insert into public.library_transactions (book_id, student_id, kind, status, qty, unit_price, total, requested_by, note)
  values (b.id, p_student_id, p_kind, 'requested', q, b.price, b.price * q, auth.uid(), nullif(btrim(p_note),''))
  returning id into t;
  -- tell the librarians/admins
  perform public._notify_profiles(
    array(select pr.id from public.profiles pr where pr.status = 'active' and pr.role = 'admin'),
    'library', 'Book request', b.title || ' — ' || p_kind || ' request (×' || q || ')');
  return jsonb_build_object('id', t);
end $$;

revoke all on function public.library_request(text,text,text,int,text) from public, anon;
grant execute on function public.library_request(text,text,text,int,text) to authenticated;
notify pgrst, 'reload schema';
