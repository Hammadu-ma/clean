/* ---------------------------------------------------------------------
   0090 — Library inventory

   Books (thumbnail, grade, price, copies) that guardians/students can ask to
   borrow or buy, and that admins can lend, sell or give to a student/family.

   STOCK IS REAL: copies_available only changes inside these functions, under
   a row lock on the book, and a CHECK keeps it between 0 and copies_total.
     approve borrow/purchase, or admin transfer  -> available decreases
     return                                      -> available increases
     lost                                        -> stays out (not restocked)
   Buying/selling/losing a book creates a fee item, so payment goes through
   the app's existing fee-payment flow (guardian pays from Fees).

   No direct table access: RLS is on with no policies; everything goes through
   the SECURITY DEFINER functions below. Idempotent — safe to re-run.
   --------------------------------------------------------------------- */

/* ---------------- tables ---------------- */
create table if not exists public.library_books (
  id               uuid primary key default gen_random_uuid(),
  title            text not null,
  author           text,
  isbn             text,
  grade            text,                       -- e.g. "Grade 5" / "KG" / "All"
  subject          text,
  description      text,
  price            numeric(10,2) not null default 0 check (price >= 0),
  copies_total     int  not null default 0 check (copies_total >= 0),
  copies_available int  not null default 0 check (copies_available >= 0),
  thumbnail        text,                       -- small data: URL (client-resized)
  status           text not null default 'active' check (status in ('active','archived')),
  created_by       uuid references public.profiles(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  check (copies_available <= copies_total),
  check (thumbnail is null or length(thumbnail) <= 150000)
);
create index if not exists ix_library_books_grade on public.library_books (grade);

create table if not exists public.library_transactions (
  id            uuid primary key default gen_random_uuid(),
  book_id       uuid not null references public.library_books(id) on delete restrict,
  student_id    text not null references public.students(id) on delete cascade,
  kind          text not null check (kind in ('borrow','purchase','gift')),
  status        text not null check (status in
                  ('requested','borrowed','returned','lost','purchased','gifted','rejected','cancelled')),
  qty           int  not null default 1 check (qty > 0 and qty <= 20),
  unit_price    numeric(10,2) not null default 0,
  total         numeric(10,2) not null default 0,
  due_date      date,
  fee_item_id   text,
  requested_by  uuid references public.profiles(id) on delete set null,
  handled_by    uuid references public.profiles(id) on delete set null,
  note          text,
  admin_note    text,
  created_at    timestamptz not null default now(),
  decided_at    timestamptz,
  returned_at   timestamptz
);
create index if not exists ix_library_tx_student on public.library_transactions (student_id, status);
create index if not exists ix_library_tx_book    on public.library_transactions (book_id, status);
create index if not exists ix_library_tx_status  on public.library_transactions (status, created_at desc);

alter table public.library_books        enable row level security;
alter table public.library_transactions enable row level security;
revoke all on public.library_books, public.library_transactions from anon, authenticated;

/* ---------------- permissions ---------------- */
insert into public.permissions (id, name, description, category) values
  ('library.view',    'View library',   'Browse the library catalog and own loans/purchases.', 'Library'),
  ('library.request', 'Request books',  'Ask to borrow or buy books for a child / yourself.',  'Library'),
  ('library.manage',  'Manage library', 'Add books, manage stock, lend, sell, transfer and take returns.', 'Library')
on conflict (id) do update set name = excluded.name, description = excluded.description, category = excluded.category;

insert into public.role_permissions (role_def_id, permission_id)
select r.role_def_id, r.permission_id from (values
  ('admin','library.view'),('admin','library.request'),('admin','library.manage'),
  ('coordinator','library.view'),
  ('teacher','library.view'),
  ('student','library.view'),
  ('guardian','library.view'),('guardian','library.request')
) as r(role_def_id, permission_id)
where exists (select 1 from public.role_defs d where d.id = r.role_def_id)
on conflict do nothing;

/* ---------------- notification helpers (same as 0044; defined here so this file is self-contained) ---------------- */
create or replace function public._notify_profiles(
  p_ids uuid[], p_type text, p_title text, p_body text)
returns void language sql security definer set search_path = public as $$
  insert into public.notifications (profile_id, type, title, body)
  select distinct pr.id, p_type, p_title, p_body
  from unnest(coalesce(p_ids, '{}'::uuid[])) u(id)
  join public.profiles pr on pr.id = u.id and pr.status = 'active';
$$;

create or replace function public._student_profile_ids(p_student_ids text[])
returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct id), '{}'::uuid[]) from (
    select pr.id from public.profiles pr
      where pr.role = 'student' and pr.student_id = any(p_student_ids)
    union
    select gs.guardian_id from public.guardian_students gs
      where gs.student_id = any(p_student_ids)
  ) x;
$$;

/* ---------------- helpers ---------------- */
create or replace function public.library_can_act_for(p_student_id text)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_admin() or public.has_perm('library.manage')
      or exists (select 1 from public.guardian_students g
                 where g.guardian_id = auth.uid() and g.student_id = p_student_id)
      or exists (select 1 from public.profiles p
                 where p.id = auth.uid() and p.role = 'student' and p.student_id = p_student_id);
$$;

create or replace function public._library_manage()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_admin() or public.has_perm('library.manage')) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
end $$;

create or replace function public._library_fee(p_student_id text, p_label text, p_amount numeric)
returns text language plpgsql security definer set search_path = public as $$
declare fid text := 'fee-' || replace(gen_random_uuid()::text, '-', ''); yr text := public.current_year_id();
begin
  if coalesce(p_amount, 0) <= 0 then return null; end if;
  insert into public.fee_items (id, student_id, label, amount, paid, due_date, year_id, payments)
  values (fid, p_student_id, left(p_label, 200), p_amount, 0, current_date + 14, yr, '[]'::jsonb);
  return fid;
end $$;

create or replace function public._library_notify_student(p_student_id text, p_title text, p_body text)
returns void language sql security definer set search_path = public as $$
  select public._notify_profiles(public._student_profile_ids(array[p_student_id]), 'library', p_title, p_body);
$$;

/* ---------------- books ---------------- */
create or replace function public.library_list_books(
  p_search text default null, p_grade text default null,
  p_include_archived boolean default false,
  p_limit int default 60, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare mgr boolean := public.is_admin() or public.has_perm('library.manage'); res jsonb; n int;
begin
  if not (mgr or public.has_perm('library.view')) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select count(*) into n from public.library_books b
   where (mgr and p_include_archived or b.status = 'active')
     and (p_grade is null or p_grade = '' or b.grade = p_grade)
     and (p_search is null or p_search = '' or b.title ilike '%'||p_search||'%'
          or b.author ilike '%'||p_search||'%' or b.isbn ilike '%'||p_search||'%');
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into res from (
    select b.id, b.title, b.author, b.isbn, b.grade, b.subject, b.description, b.price,
           b.copies_total as "copiesTotal", b.copies_available as "copiesAvailable",
           b.thumbnail, b.status
      from public.library_books b
     where (mgr and p_include_archived or b.status = 'active')
       and (p_grade is null or p_grade = '' or b.grade = p_grade)
       and (p_search is null or p_search = '' or b.title ilike '%'||p_search||'%'
            or b.author ilike '%'||p_search||'%' or b.isbn ilike '%'||p_search||'%')
     order by b.title
     limit least(greatest(coalesce(p_limit, 60), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
  ) x;
  return jsonb_build_object('total', n, 'rows', res);
end $$;

create or replace function public.library_save_book(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  bid uuid := nullif(p_payload->>'id','')::uuid;
  b public.library_books;
  v_total int := greatest(coalesce((p_payload->>'copiesTotal')::int, 0), 0);
  out_now int;
  v_title text := btrim(coalesce(p_payload->>'title',''));
  v_price numeric := greatest(coalesce((p_payload->>'price')::numeric, 0), 0);
begin
  perform public._library_manage();
  if v_title = '' then raise exception 'title is required'; end if;
  if v_total > 100000 then raise exception 'copies is too large'; end if;

  if bid is null then
    insert into public.library_books (title, author, isbn, grade, subject, description, price,
                                      copies_total, copies_available, thumbnail, status, created_by)
    values (v_title, nullif(btrim(p_payload->>'author'),''), nullif(btrim(p_payload->>'isbn'),''),
            nullif(btrim(p_payload->>'grade'),''), nullif(btrim(p_payload->>'subject'),''),
            nullif(btrim(p_payload->>'description'),''), v_price, v_total, v_total,
            nullif(p_payload->>'thumbnail',''), coalesce(nullif(p_payload->>'status',''),'active'), auth.uid())
    returning * into b;
    perform public.log_action('library.add', b.id::text, v_title);
  else
    select * into b from public.library_books where id = bid for update;
    if b.id is null then raise exception 'unknown book'; end if;
    out_now := b.copies_total - b.copies_available;          -- copies currently out of the shelf
    if v_total < out_now then
      raise exception '% copies are out (borrowed/sold/transferred) — total cannot be below that', out_now;
    end if;
    update public.library_books set
      title = v_title,
      author = nullif(btrim(p_payload->>'author'),''),
      isbn = nullif(btrim(p_payload->>'isbn'),''),
      grade = nullif(btrim(p_payload->>'grade'),''),
      subject = nullif(btrim(p_payload->>'subject'),''),
      description = nullif(btrim(p_payload->>'description'),''),
      price = v_price,
      copies_total = v_total,
      copies_available = v_total - out_now,                  -- stock stays consistent with what's out
      thumbnail = case when p_payload ? 'thumbnail' then nullif(p_payload->>'thumbnail','') else thumbnail end,
      status = coalesce(nullif(p_payload->>'status',''), status),
      updated_at = now()
    where id = bid returning * into b;
    perform public.log_action('library.update', b.id::text, v_title);
  end if;
  return jsonb_build_object('id', b.id, 'copiesAvailable', b.copies_available);
end $$;

create or replace function public.library_delete_book(p_book_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b public.library_books;
begin
  perform public._library_manage();
  select * into b from public.library_books where id = p_book_id::uuid for update;
  if b.id is null then raise exception 'unknown book'; end if;
  if exists (select 1 from public.library_transactions t where t.book_id = b.id) then
    update public.library_books set status = 'archived', updated_at = now() where id = b.id;
    return jsonb_build_object('archived', true);          -- has history: keep, hide
  end if;
  delete from public.library_books where id = b.id;
  perform public.log_action('library.delete', b.id::text, b.title);
  return jsonb_build_object('deleted', true);
end $$;

/* ---------------- requests (guardian / student) ---------------- */
create or replace function public.library_request(
  p_book_id text, p_student_id text, p_kind text, p_qty int default 1, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b public.library_books; q int := greatest(coalesce(p_qty,1),1); t uuid;
begin
  if not (public.is_admin() or public.has_perm('library.request')) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_kind not in ('borrow','purchase') then raise exception 'kind must be borrow or purchase'; end if;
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

create or replace function public.library_cancel_request(p_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t public.library_transactions;
begin
  select * into t from public.library_transactions where id = p_id::uuid for update;
  if t.id is null or t.status <> 'requested' then raise exception 'request is not pending'; end if;
  if not (t.requested_by = auth.uid() or public.is_admin() or public.has_perm('library.manage')) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  update public.library_transactions set status = 'cancelled', decided_at = now() where id = t.id;
  return jsonb_build_object('ok', true);
end $$;

/* ---------------- admin: approve / reject ---------------- */
create or replace function public.library_review(
  p_id text, p_decision text, p_note text default null, p_due_date date default null)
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
    b.title || case when t.kind = 'purchase' then ' — fee added, please pay from Fees.'
                    else ' — due ' || to_char(coalesce(p_due_date, current_date + 14), 'DD Mon YYYY') || '.' end);
  return jsonb_build_object('status', new_status, 'feeItemId', fid);
end $$;

/* ---------------- admin: direct transfer ---------------- */
create or replace function public.library_transfer(
  p_book_id text, p_student_id text, p_kind text, p_qty int default 1,
  p_due_date date default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b public.library_books; q int := greatest(coalesce(p_qty,1),1); fid text; st text; t uuid;
begin
  perform public._library_manage();
  if p_kind not in ('borrow','purchase','gift') then raise exception 'kind must be borrow, purchase or gift'; end if;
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

/* ---------------- admin: return / lost ---------------- */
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
    fid := public._library_fee(t.student_id, 'Lost book: ' || b.title || case when t.qty > 1 then ' ×' || t.qty else '' end, b.price * t.qty);
    -- the copy is gone for good: shrink the library's total so stock stays truthful
    update public.library_books set copies_total = greatest(copies_total - t.qty, 0), updated_at = now() where id = b.id;
  end if;
  update public.library_transactions set status = p_outcome, returned_at = now(), handled_by = auth.uid(),
         fee_item_id = coalesce(fid, fee_item_id), admin_note = coalesce(nullif(btrim(p_note),''), admin_note)
   where id = t.id;
  perform public.log_action('library.' || p_outcome, t.id::text, b.title);
  return jsonb_build_object('status', p_outcome, 'feeItemId', fid);
end $$;

/* ---------------- who can the caller act for? (guardian -> children, student -> self) --- */
create or replace function public.library_my_students()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id,
           'name', trim(s.first_name || ' ' || coalesce(s.middle_name || ' ', '') || s.last_name)) order by s.first_name), '[]'::jsonb)
    from public.students s
   where exists (select 1 from public.guardian_students g where g.guardian_id = auth.uid() and g.student_id = s.id)
      or exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'student' and p.student_id = s.id);
$$;

/* ---------------- lists ---------------- */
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
           trim(s.first_name || ' ' || coalesce(s.middle_name || ' ', '') || s.last_name) as "studentName",
           t.kind, t.status, t.qty, t.unit_price as "unitPrice", t.total, t.due_date as "dueDate",
           (t.status = 'borrowed' and t.due_date < current_date) as overdue,
           t.fee_item_id as "feeItemId", t.note, t.admin_note as "adminNote",
           t.created_at as "createdAt", t.decided_at as "decidedAt", t.returned_at as "returnedAt"
      from public.library_transactions t
      join public.library_books b on b.id = t.book_id
      join public.students s on s.id = t.student_id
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

create or replace function public.library_summary()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public._library_manage();
  return (select jsonb_build_object(
    'titles',     (select count(*) from public.library_books where status = 'active'),
    'copies',     (select coalesce(sum(copies_total),0) from public.library_books where status = 'active'),
    'available',  (select coalesce(sum(copies_available),0) from public.library_books where status = 'active'),
    'onLoan',     (select coalesce(sum(qty),0) from public.library_transactions where status = 'borrowed'),
    'overdue',    (select count(*) from public.library_transactions where status = 'borrowed' and due_date < current_date),
    'pending',    (select count(*) from public.library_transactions where status = 'requested'),
    'stockValue', (select coalesce(sum(price * copies_available),0) from public.library_books where status = 'active')));
end $$;

/* ---------------- grants ---------------- */
do $$ declare f text; begin
  foreach f in array array[
    'library_can_act_for(text)', 'library_list_books(text,text,boolean,int,int)', 'library_save_book(jsonb)',
    'library_delete_book(text)', 'library_request(text,text,text,int,text)', 'library_cancel_request(text)',
    'library_review(text,text,text,date)', 'library_transfer(text,text,text,int,date,text)',
    'library_return(text,text,text)', 'library_list_transactions(text,text,text,int,int)', 'library_summary()', 'library_my_students()']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
