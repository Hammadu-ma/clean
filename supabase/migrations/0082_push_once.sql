/* ---------------------------------------------------------------------
   0082 — push each notification at most once

   The push-notification function is triggered by a database webhook. If
   that webhook also fires on UPDATE (e.g. after "mark read"), or is
   retried, the same notification used to be pushed again. The function now
   atomically claims a notification by setting pushed_at, and only the call
   that wins the claim sends. Safe to re-run.
   --------------------------------------------------------------------- */
alter table public.notifications add column if not exists pushed_at timestamptz;

-- Everything that already exists has been announced one way or another;
-- never replay it.
update public.notifications set pushed_at = coalesce(created_at, now())
 where pushed_at is null;
