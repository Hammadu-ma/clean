/**
 * Lets hydrateCore() (store boot / sign-in / year switch) and useBootstrap()
 * (TanStack Query) share ONE get_bootstrap_v3 request instead of each firing
 * their own a moment apart.
 *
 * Deliberately conservative:
 *  - in memory, for this tab: a 10 second window that collapses "same page
 *    load" duplicates.
 *  - across reloads, a sessionStorage copy is reused ONLY when the server's
 *    data versions prove it is unchanged (see "Reuse across reloads" below).
 *  - scoped to the signed-in user. A different user (or a logout) wipes it.
 *  - callers that need the very latest (after saving something, after a
 *    migration) pass { fresh: true } and always go to the server.
 *  - every caller gets its own deep copy, so nobody can mutate another's data.
 */
import { BOOTSTRAP_DEPS, entryIsCurrent, makeEntry, stampForFetch, type VersionedEntry } from "./dataVersions";

const TTL_MS = 10_000;

type Entry = { at: number; p: Promise<unknown> };
const entries = new Map<string, Entry>();
let owner: string | null = null;

/** Call whenever the signed-in user is known (or null when signed out). */
export function setBootstrapOwner(userId: string | null): void {
  if (owner !== userId) entries.clear();
  owner = userId;
}

export function clearBootstrapShare(): void {
  entries.clear();
  owner = null;
}

/**
 * The bootstrap this page load already fetched (or is fetching) for `yearId`,
 * if there is one inside the share window — otherwise null, without making a
 * request. Lets small widgets read a number the bootstrap already carries
 * instead of asking the server for it separately on every page load.
 */
export function peekBootstrap<T>(yearId: string | null | undefined): Promise<T> | null {
  if (!owner) return null;
  const fresh = (e: Entry | undefined) => (e && Date.now() - e.at < TTL_MS ? e : undefined);
  const hit = fresh(entries.get(yearId || "current"));
  if (hit) return (hit.p as Promise<T>).then((d) => structuredClone(d));
  // A "current year" request still in flight answers for a specific year id
  // once it lands, if that turns out to be the year it returned.
  const cur = yearId ? fresh(entries.get("current")) : undefined;
  if (!cur) return null;
  return (cur.p as Promise<T>).then((d) => {
    if ((d as { yearId?: string } | null)?.yearId !== yearId) throw new Error("different year");
    return structuredClone(d);
  });
}

/* ---- Reuse across reloads (0134) -------------------------------------
   The last bootstrap is also kept in sessionStorage — this tab only, this
   user only, removed on logout (same prefix as dbCache, so clearUserCache
   wipes it) and when the tab closes. On a reload it is reused only if the
   data versions the session just reported prove nothing it depends on has
   changed (see dataVersions.ts); otherwise it is fetched as before. */
const storeKey = (uid: string, key: string) => `sms_cache_v1_${uid}_boot_${key}`;

function readStored<T>(uid: string, key: string): VersionedEntry<T> | null {
  try {
    const raw = sessionStorage.getItem(storeKey(uid, key));
    return raw ? (JSON.parse(raw) as VersionedEntry<T>) : null;
  } catch {
    return null;
  }
}

function writeStored(uid: string, key: string, entry: VersionedEntry<unknown>) {
  try {
    sessionStorage.setItem(storeKey(uid, key), JSON.stringify(entry));
  } catch { /* quota or storage unavailable — caching is optional */ }
}

export async function shareBootstrap<T>(
  yearId: string | null | undefined,
  load: () => Promise<T>,
  opts: { fresh?: boolean } = {},
): Promise<T> {
  // Without a known user there is nothing safe to share against.
  if (!owner) return load();

  const key = yearId || "current";
  const hit = entries.get(key);
  if (!opts.fresh && hit && Date.now() - hit.at < TTL_MS) {
    return (hit.p as Promise<T>).then((d) => structuredClone(d));
  }

  const uid = owner;
  if (!opts.fresh) {
    const stored = readStored<T>(uid, key);
    if (stored && entryIsCurrent(stored, BOOTSTRAP_DEPS)) {
      const reused: Entry = { at: Date.now(), p: Promise.resolve(stored.data) };
      entries.set(key, reused);
      const yr = (stored.data as { yearId?: string } | null)?.yearId;
      if (yr && !entries.has(yr)) entries.set(yr, reused);
      return Promise.resolve(structuredClone(stored.data));
    }
  }

  const stamp = stampForFetch(BOOTSTRAP_DEPS);
  const entry: Entry = { at: Date.now(), p: load() };
  if (stamp) {
    entry.p.then((data) => {
      if (owner !== uid || !data) return;
      writeStored(uid, key, makeEntry(stamp, data));
      const yr = (data as { yearId?: string } | null)?.yearId;
      if (yr && yr !== key) writeStored(uid, yr, makeEntry(stamp, data));
    }, () => { /* failures are never stored */ });
  }
  entries.set(key, entry);
  entry.p.then(
    (data) => {
      // The "current year" request also answers a later request for that year id.
      const yr = (data as { yearId?: string } | null)?.yearId;
      if (yr && entries.get(key) === entry && !entries.has(yr)) entries.set(yr, entry);
    },
    () => { if (entries.get(key) === entry) entries.delete(key); }, // never share a failure
  );
  return (entry.p as Promise<T>).then((d) => structuredClone(d));
}
