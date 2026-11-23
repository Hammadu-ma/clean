/* ---------------------------------------------------------------------
   0094 — Fee totals split by source (library vs other school fees)

   fee_source_stats(year) returns billed / collected / outstanding for
     library  — fee items created by the library (labels "Book: …" and
                "Lost book: …", the only labels the library writes),
     school   — every other fee item,
     total    — both together,
   for one academic year (default: the current one).
   Read-only. Visible to admins and to anyone with fees.view or library.manage.
   Idempotent — safe to re-run.
   --------------------------------------------------------------------- */

create or replace function public.fee_source_stats(p_year_id text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare yr text := coalesce(p_year_id, public.current_year_id()); res jsonb;
begin
  if not (public.is_admin() or public.has_perm('fees.view') or public.has_perm('library.manage')) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'library', jsonb_build_object(
        'billed',      coalesce(sum(f.amount) filter (where lib), 0),
        'collected',   coalesce(sum(f.paid)   filter (where lib), 0),
        'outstanding', coalesce(sum(greatest(f.amount - f.paid, 0)) filter (where lib), 0)),
    'school', jsonb_build_object(
        'billed',      coalesce(sum(f.amount) filter (where not lib), 0),
        'collected',   coalesce(sum(f.paid)   filter (where not lib), 0),
        'outstanding', coalesce(sum(greatest(f.amount - f.paid, 0)) filter (where not lib), 0)),
    'total', jsonb_build_object(
        'billed',      coalesce(sum(f.amount), 0),
        'collected',   coalesce(sum(f.paid), 0),
        'outstanding', coalesce(sum(greatest(f.amount - f.paid, 0)), 0)))
  into res
  from (select i.amount, i.paid, (i.label like 'Book: %' or i.label like 'Lost book: %') as lib
          from public.fee_items i where i.year_id = yr) f;
  return res;
end $$;

revoke all on function public.fee_source_stats(text) from public, anon;
grant execute on function public.fee_source_stats(text) to authenticated;
notify pgrst, 'reload schema';
