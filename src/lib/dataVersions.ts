/**
 * Data versions (migration 0134) — decides whether a download this tab already
 * holds is still current, so a reload can skip re-fetching unchanged data.
 *
 * The server keeps one version per feature group that changes whenever any
 * row behind it changes, and returns them with every GET /api/auth/session
 * (which each page load already makes — no extra request).
 *
 * Rules that keep this from ever showing stale data:
 *  - A cached copy is stamped with the versions known BEFORE it was fetched.
 *    The data can only be as new as or newer than its stamp, so a later
 *    mismatch can cause an extra download but never a false "unchanged".
 *  - Versions are trusted for one minute after they arrive. A group first
 *    opened later than that is fetched as before rather than compared with
 *    versions that may already be out of date.
 *  - A copy is never reused after an hour or across a calendar day.
 *  - "core" (reference data, people, roles, permissions) is part of every
 *    group's stamp: a permission change can change what any group returns.
 */

type Versions = Record<string, string>;

let known: { v: Versions; at: number } | null = null;

const TRUST_MS = 60_000;
export const CACHE_MAX_AGE_MS = 60 * 60_000;

/** The bootstrap carries reference data plus summaries of these groups. */
export const BOOTSTRAP_DEPS = ["core", "fees", "academics", "timetable"];
export const groupDeps = (group: string) => (group === "core" ? ["core"] : [group, "core"]);

export function setDataVersions(v: unknown): void {
  known = v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length
    ? { v: v as Versions, at: Date.now() }
    : null;
}

export function clearDataVersions(): void {
  known = null;
}

const stampOf = (v: Versions, deps: string[]) => deps.map((g) => `${g}=${v[g] ?? "?"}`).join("|");

/** Stamp to store with data whose fetch starts now; null when versions are unknown. */
export function stampForFetch(deps: string[]): string | null {
  return known ? stampOf(known.v, deps) : null;
}

export function localDay(): string {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export interface VersionedEntry<T> {
  stamp: string;
  at: number;
  day: string;
  data: T;
}

export function makeEntry<T>(stamp: string, data: T): VersionedEntry<T> {
  return { stamp, at: Date.now(), day: localDay(), data };
}

/** True when `entry` is provably current: same versions as the server reported moments ago. */
export function entryIsCurrent(entry: Partial<VersionedEntry<unknown>> | null | undefined, deps: string[]): boolean {
  if (!entry || typeof entry.stamp !== "string" || typeof entry.at !== "number") return false;
  if (!known || Date.now() - known.at > TRUST_MS) return false;
  if (Date.now() - entry.at > CACHE_MAX_AGE_MS || entry.day !== localDay()) return false;
  if (deps.some((g) => known!.v[g] === undefined)) return false;
  return entry.stamp === stampOf(known.v, deps);
}
