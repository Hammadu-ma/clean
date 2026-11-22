/* ---------------------------------------------------------------------
   0087 — "Excused" status for student attendance

   Staff attendance already supports present / late / excused / absent; students
   only had present / absent / late. This lets a student register carry
   "excused" too. An excused absence is not held against the student: it counts
   as attended in attendance percentages (same rule as staff).

   - attendance_entries.status CHECK now allows 'excused'.
   - save_register() and get_attendance_summary() are patched IN PLACE from the
     definition that is live in your database (so any later changes to them
     are kept). If a function doesn't look like the expected one, it is left
     alone and a NOTICE says so — nothing is overwritten blindly.
   Safe to re-run.
   --------------------------------------------------------------------- */
do $$
declare c text;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.attendance_entries'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%status%'
  loop
    execute format('alter table public.attendance_entries drop constraint %I', c);
  end loop;
  alter table public.attendance_entries
    add constraint attendance_entries_status_check
    check (status in ('present','absent','late','excused'));
end $$;

do $$
declare def text;
begin
  select pg_get_functiondef('public.save_register(text,text,text,date,jsonb)'::regprocedure) into def;
  if def like '%''excused''%' then
    raise notice 'save_register already accepts excused';
  elsif position('''present'',''absent'',''late''' in def) > 0 then
    execute replace(def, '''present'',''absent'',''late''', '''present'',''absent'',''late'',''excused''');
    raise notice 'save_register patched';
  else
    raise notice 'save_register has an unexpected shape: NOT patched — review it manually';
  end if;
end $$;

do $$
declare def text;
begin
  select pg_get_functiondef(p.oid) into def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'get_attendance_summary' limit 1;
  if def is null then
    raise notice 'get_attendance_summary not found: skipped';
  elsif def like '%''excused''%' then
    raise notice 'get_attendance_summary already counts excused';
  elsif position('+ 0.5 * count(*) filter (where ae.status = ''late''))' in def) > 0 then
    execute replace(def, '+ 0.5 * count(*) filter (where ae.status = ''late''))',
                         '+ count(*) filter (where ae.status = ''excused'') + 0.5 * count(*) filter (where ae.status = ''late''))');
    raise notice 'get_attendance_summary patched';
  else
    raise notice 'get_attendance_summary has an unexpected shape: NOT patched — review it manually';
  end if;
end $$;
