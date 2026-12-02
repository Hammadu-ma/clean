-- 0124_notifications_group_own_rows.sql
-- get_app_group('notifications') returned every notification of the year, and
-- for admins (notif_sel allows is_admin()) that meant EVERYONE's rows on every
-- refresh. Every consumer in the app already filters to the signed-in user
-- (notificationBelongsToUser requires n.userId === user.id), so returning only
-- the caller's own rows, with only the columns the client maps, changes nothing
-- the user can see. Only the notifications branch is edited; the rest of the
-- function body is preserved exactly. Fails (and changes nothing) if the
-- expected text is not found exactly once.
do $mig$
declare
  d  text := pg_get_functiondef('public.get_app_group(text,text)'::regprocedure);
  d2 text;
begin
  d2 := regexp_replace(
    d,
    'select\s+\*\s+from\s+public\.notifications\s+where\s+year_id\s*=\s*coalesce\(p_year_id,\s*public\.current_year_id\(\)\)',
    'select id, profile_id, type, title, body, is_read, created_at, target_type, target_id, target_route from public.notifications where profile_id = auth.uid() and year_id = coalesce(p_year_id, public.current_year_id())',
    'g'
  );
  if d2 = d or (length(d2) - length(replace(d2, 'profile_id = auth.uid() and year_id', ''))) <> length('profile_id = auth.uid() and year_id') then
    raise exception 'get_app_group notifications branch not found exactly once; nothing changed';
  end if;
  execute d2;
end
$mig$;
