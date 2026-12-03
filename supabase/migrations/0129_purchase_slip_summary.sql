/* Purchase slips — totals for the summary cards on the page (issued slips only). */
create or replace function public.get_purchase_slip_summary()
returns jsonb language plpgsql stable security definer set search_path to 'public'
as $$
declare
  today date := (now() at time zone 'Africa/Addis_Ababa')::date;
  m0 date := date_trunc('month', today)::date;
  y0 date := date_trunc('year', today)::date;
  res jsonb;
begin
  if not public.has_perm('purchase_slips.view') then
    raise exception 'You do not have permission to view purchase slips.' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'month_count',     count(*) filter (where not voided and slip_date >= m0),
    'month_amount',    coalesce(sum(total_amount) filter (where not voided and slip_date >= m0), 0),
    'year_count',      count(*) filter (where not voided and slip_date >= y0),
    'year_amount',     coalesce(sum(total_amount) filter (where not voided and slip_date >= y0), 0),
    'year_additional', coalesce(sum(total_additional) filter (where not voided and slip_date >= y0), 0),
    'year_voided',     count(*) filter (where voided and slip_date >= y0)
  ) into res
  from public.purchase_slips;

  return res || coalesce((
    select jsonb_build_object('top_requester', requester_name, 'top_requester_amount', amt)
    from (select min(requester_name) as requester_name, sum(total_amount) as amt
          from public.purchase_slips
          where not voided and slip_date >= y0
          group by lower(btrim(requester_name))
          order by sum(total_amount) desc limit 1) t), '{}'::jsonb);
end $$;

revoke all on function public.get_purchase_slip_summary() from public, anon;
grant execute on function public.get_purchase_slip_summary() to authenticated;
