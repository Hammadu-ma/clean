-- 0193: optional admission fee with receipt upload on the public application.
alter table public.admission_applications
  add column if not exists fee_amount numeric,
  add column if not exists bank_name text,
  add column if not exists payment_ref text,
  add column if not exists receipt_path text,
  add column if not exists receipt_name text;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('admission-receipts', 'admission-receipts', false, 2097152, array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do nothing;

-- The fee to charge, or null when it is off, zero, or there is no bank account to pay into.
create or replace function public._admission_fee() returns numeric
language sql stable security definer set search_path to 'public' as $$
  select case when site_content->'admissionFee'->>'enabled' = 'true'
              and coalesce((site_content->'admissionFee'->>'amount')::numeric, 0) > 0
              and jsonb_array_length(coalesce(bank_accounts, '[]'::jsonb)) > 0
         then (site_content->'admissionFee'->>'amount')::numeric end
  from public.schools order by id limit 1;
$$;
revoke all on function public._admission_fee() from public, anon, authenticated;

create or replace function public.public_site_meta() returns jsonb
language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object(
    'school', (select jsonb_build_object('name', name, 'motto', motto, 'siteContent', site_content) from public.schools order by id limit 1),
    'classes', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by level) from public.classes), '[]'::jsonb),
    'fee', (select jsonb_build_object('amount', public._admission_fee(), 'accounts', bank_accounts)
              from public.schools where public._admission_fee() is not null order by id limit 1));
$$;

create or replace function public.get_admission_fee() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not public.has_perm('admissions.manage') then raise exception 'not permitted' using errcode = '42501'; end if;
  return (select jsonb_build_object(
      'enabled', coalesce(site_content->'admissionFee'->>'enabled' = 'true', false),
      'amount', coalesce((site_content->'admissionFee'->>'amount')::numeric, 0),
      'accounts', jsonb_array_length(coalesce(bank_accounts, '[]'::jsonb)))
    from public.schools order by id limit 1);
end $$;

create or replace function public.set_admission_fee(p_enabled boolean, p_amount numeric) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
begin
  if not public.has_perm('admissions.manage') then raise exception 'not permitted' using errcode = '42501'; end if;
  if p_amount is null or p_amount < 0 or p_amount > 1000000 then raise exception 'Enter a valid amount.' using errcode = 'P0001'; end if;
  if p_enabled and p_amount = 0 then raise exception 'Set an amount above zero to turn the fee on.' using errcode = 'P0001'; end if;
  update public.schools
     set site_content = coalesce(site_content, '{}'::jsonb) || jsonb_build_object('admissionFee', jsonb_build_object('enabled', p_enabled, 'amount', round(p_amount, 2)))
   where id = (select id from public.schools order by id limit 1);
  return public.get_admission_fee();
end $$;

create or replace function public.admission_receipt_path(p_id text) returns text
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not public.has_perm('admissions.manage') then raise exception 'not permitted' using errcode = '42501'; end if;
  return (select receipt_path from public.admission_applications where id = p_id);
end $$;

revoke all on function public.get_admission_fee(), public.set_admission_fee(boolean, numeric), public.admission_receipt_path(text) from public, anon;
grant execute on function public.get_admission_fee(), public.set_admission_fee(boolean, numeric), public.admission_receipt_path(text) to authenticated;

-- Patch the live submit function in place: require the receipt when a fee applies, and store it.
do $do$
declare d text := pg_get_functiondef('public.public_submit_application(jsonb,text)'::regprocedure);
        o text;
begin
  d := replace(d, E'\r', '');
  if position('_admission_fee' in d) > 0 then return; end if;
  o := d;
  d := replace(d, 'ref text; dup text; tries int := 0;', 'ref text; dup text; tries int := 0;
  fee numeric := public._admission_fee();
  rp text := nullif(p_payload->>''receipt_path'','''');');
  d := replace(d, 'if dup is not null then return jsonb_build_object(''refNo'', dup, ''duplicate'', true); end if;',
  'if dup is not null then
    -- an earlier application without a receipt picks this one up
    if rp is not null then
      update public.admission_applications set receipt_path = rp, receipt_name = left(p_payload->>''receipt_name'',150),
        bank_name = left(p_payload->>''bank_name'',100), payment_ref = left(p_payload->>''payment_ref'',100), fee_amount = fee
       where ref_no = dup and receipt_path is null;
      return jsonb_build_object(''refNo'', dup, ''duplicate'', true, ''receiptUsed'', found);
    end if;
    return jsonb_build_object(''refNo'', dup, ''duplicate'', true);
  end if;
  if fee is not null and rp is null then raise exception ''Please upload your admission fee receipt.'' using errcode = ''P0001''; end if;');
  d := replace(d, 'applying_class_id, note, submitted_ip)', 'applying_class_id, note, submitted_ip, fee_amount, bank_name, payment_ref, receipt_path, receipt_name)');
  d := replace(d, 'left(p_ip,64));', 'left(p_ip,64),
        case when rp is not null then fee end, left(p_payload->>''bank_name'',100), left(p_payload->>''payment_ref'',100), rp, left(p_payload->>''receipt_name'',150));');
  d := replace(d, 'return jsonb_build_object(''refNo'', ref, ''duplicate'', false);', 'return jsonb_build_object(''refNo'', ref, ''duplicate'', false, ''receiptUsed'', rp is not null);');
  if (length(d) - length(o)) < 900 or position('fee_amount, bank_name' in d) = 0 or position('rp, left(' in d) = 0 or position('upload your admission' in d) = 0 then
    raise exception 'submit function patch did not apply';
  end if;
  execute d;
end $do$;
