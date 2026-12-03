-- 0134: data versions — lets a reload reuse data it already has.
--
-- The browser keeps the last bootstrap and feature-group downloads in
-- sessionStorage (per tab, per user, wiped on logout and when the tab
-- closes). On reload it needs to know whether that copy is still current.
-- This migration records, per feature group, a version that changes whenever
-- any row behind that group changes; /api/auth/session returns the versions
-- with the session it already loads, and the client re-downloads only the
-- groups whose version moved.
--
-- Design notes
--  * Lock-free: a change appends one row to data_change_log instead of
--    updating a shared counter row, so concurrent writers never wait on (or
--    deadlock against) each other.
--  * At most one log row per group per transaction: a transaction-local
--    setting remembers which groups it already logged, so a 1,000-row import
--    adds one row, not 1,000. A rolled-back transaction leaves nothing.
--  * Row-level triggers: an UPDATE/DELETE that touches no rows (e.g. a no-op
--    fee-penalty refresh) logs nothing and does not invalidate any cache.
--  * The version of a group is "<max id>:<row count>". A transaction that
--    commits after a later-numbered one still changes the count, so no commit
--    can go unnoticed. Pruning also changes it, which only causes a harmless
--    extra download.
--  * Versions are school-wide and say nothing about rows, only that "something
--    in fees changed". Readable by signed-in users only.

create table if not exists public.data_change_log (
  id  bigint generated always as identity primary key,
  grp text not null,
  at  timestamptz not null default now()
);
create index if not exists data_change_log_grp_id on public.data_change_log (grp, id desc);

alter table public.data_change_log enable row level security;
revoke all on public.data_change_log from public, anon, authenticated;

create or replace function public.log_data_change()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  g text;
begin
  foreach g in array tg_argv loop
    if coalesce(current_setting('dv.' || g, true), '') = '' then
      begin
        insert into public.data_change_log (grp) values (g);
        perform set_config('dv.' || g, '1', true);
      exception when others then
        -- Never let version bookkeeping block a real write. Clients still
        -- re-download at least hourly, so a missed entry self-heals.
        raise warning 'data_change_log: %', sqlerrm;
      end;
    end if;
  end loop;
  return null;
end
$function$;

revoke execute on function public.log_data_change() from public, anon, authenticated;

/* Keeps the log small: drops rows older than two days, always keeping each
   group's newest row. Run on roughly 1 in 100 version reads; each run that
   deletes rows also changes those groups' versions (one extra download). */
create or replace function public.prune_data_change_log()
returns void
language sql
security definer
set search_path to 'public'
as $function$
  delete from public.data_change_log l
  where l.at < now() - interval '2 days'
    and exists (select 1 from public.data_change_log n where n.grp = l.grp and n.id > l.id);
$function$;

revoke execute on function public.prune_data_change_log() from public, anon, authenticated;

create or replace function public.get_data_versions()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  out jsonb;
begin
  if auth.uid() is null then
    return '{}'::jsonb;
  end if;
  if random() < 0.01 then
    perform public.prune_data_change_log();
  end if;
  select coalesce(jsonb_object_agg(grp, mx::text || ':' || n::text), '{}'::jsonb)
    into out
  from (select grp, max(id) mx, count(*) n from public.data_change_log group by grp) x;
  return out;
end
$function$;

revoke execute on function public.get_data_versions() from public, anon;
grant execute on function public.get_data_versions() to authenticated;

-- Table → feature groups whose cached copy it affects. "core" covers the
-- bootstrap's reference data, people and permissions; the client treats a
-- core change as invalidating every group (permissions decide what a group
-- returns).
do $$
declare
  m record;
  trg text;
begin
  for m in
    select * from (values
      ('schools', array['core']), ('academic_years', array['core']), ('terms', array['core']),
      ('classes', array['core']), ('sections', array['core']), ('subjects', array['core']),
      ('class_subjects', array['core']), ('teachers', array['core']),
      ('teacher_assignments', array['core']), ('students', array['core']),
      ('enrollments', array['core']), ('student_documents', array['core']),
      ('role_defs', array['core']), ('role_permissions', array['core']),
      ('permissions', array['core']), ('profiles', array['core']),
      ('guardian_students', array['core']),
      ('grade_bands', array['core', 'academics']),
      ('assessment_structures', array['academics']), ('assessment_items', array['academics']),
      ('assessment_marks', array['academics']), ('mark_submissions', array['academics']),
      ('attendance_registers', array['attendance']), ('attendance_entries', array['attendance']),
      ('fee_items', array['fees']), ('fee_payment_requests', array['fees']),
      ('homework', array['homework']), ('timetable_entries', array['timetable']),
      ('announcements', array['announcements']), ('announcement_reads', array['announcements']),
      ('conversations', array['messaging']), ('conversation_participants', array['messaging']),
      ('messages', array['messaging']), ('notifications', array['notifications']),
      ('events', array['events']), ('audit_log', array['audit']),
      ('message_reports', array['reports'])
    ) as t(tbl, grps)
  loop
    if to_regclass('public.' || m.tbl) is null then
      continue;
    end if;
    trg := 'zz_data_version_' || m.tbl;
    execute format('drop trigger if exists %I on public.%I', trg, m.tbl);
    execute format(
      'create trigger %I after insert or update or delete on public.%I for each row execute function public.log_data_change(%s)',
      trg, m.tbl, (select string_agg(quote_literal(g), ', ') from unnest(m.grps) g));
    execute format('drop trigger if exists %I on public.%I', trg || '_t', m.tbl);
    execute format(
      'create trigger %I after truncate on public.%I for each statement execute function public.log_data_change(%s)',
      trg || '_t', m.tbl, (select string_agg(quote_literal(g), ', ') from unnest(m.grps) g));
  end loop;
end
$$;

-- Seed one row per group so every version starts known.
insert into public.data_change_log (grp)
select g from unnest(array['core','academics','attendance','fees','homework','timetable',
  'announcements','messaging','notifications','events','audit','reports']) g
where not exists (select 1 from public.data_change_log l where l.grp = g);
