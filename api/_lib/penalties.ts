import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Late fees accrue by the calendar day (migration 0109). There is no scheduler
 * in this project, so whenever fee data is about to be read we ask the database
 * to bring overdue late fees up to date — at most once every few minutes per
 * server instance. The database function is idempotent, takes no input, and
 * only does date arithmetic, so it runs as the signed-in user like everything
 * else and is safe for anyone to trigger. Failures (for example before the
 * migration has been applied) are swallowed: reading fees must never break.
 */
const EVERY_MS = 5 * 60_000;
let lastRun = 0;
let inflight: Promise<void> | null = null;

/** Operations whose result includes fee balances. */
export function readsFees(fn: string): boolean {
  return fn.startsWith("get_bootstrap") || fn.includes("fee");
}

export async function refreshFeePenaltiesIfStale(db: SupabaseClient): Promise<void> {
  if (inflight) return inflight;
  const now = Date.now();
  if (now - lastRun < EVERY_MS) return;
  lastRun = now;
  inflight = (async () => {
    try {
      const { error } = await db.rpc("refresh_fee_penalties");
      if (error) console.warn("[penalties] refresh skipped:", error.message);
    } catch (e) {
      console.warn("[penalties] refresh failed:", e);
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}
