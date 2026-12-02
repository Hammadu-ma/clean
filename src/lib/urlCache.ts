/**
 * Signed-URL cache for R2 downloads. Kept in memory and in sessionStorage
 * (this tab only, gone when the tab closes), and wiped on logout so another
 * user on the same browser can never reuse it. Entries live until shortly
 * before the URL itself expires.
 */
const PREFIX = "sms.url.";
const SAFETY_MS = 60_000;
type Entry = { url: string; exp: number };
const mem = new Map<string, Entry>();

function lifetimeMs(url: string): number {
  try {
    const s = Number(new URL(url).searchParams.get("X-Amz-Expires"));
    if (s > 0) return Math.max(0, s * 1000 - SAFETY_MS);
  } catch { /* fall through */ }
  return 120_000;
}

export function cacheGetUrl(key: string): string | undefined {
  const m = mem.get(key);
  if (m && m.exp > Date.now()) return m.url;
  try {
    const raw = window.sessionStorage.getItem(PREFIX + key);
    if (raw) {
      const e = JSON.parse(raw) as Entry;
      if (e.exp > Date.now()) { mem.set(key, e); return e.url; }
      window.sessionStorage.removeItem(PREFIX + key);
    }
  } catch { /* ignore */ }
  return undefined;
}

export function cacheSetUrl(key: string, url: string): void {
  const e: Entry = { url, exp: Date.now() + lifetimeMs(url) };
  mem.set(key, e);
  try { window.sessionStorage.setItem(PREFIX + key, JSON.stringify(e)); } catch { /* quota/private mode */ }
}

export function clearUrlCache(): void {
  mem.clear();
  try {
    for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
      const k = window.sessionStorage.key(i);
      if (k && k.startsWith(PREFIX)) window.sessionStorage.removeItem(k);
    }
  } catch { /* ignore */ }
}

export function cacheDeleteUrl(key: string): void {
  mem.delete(key);
  try { window.sessionStorage.removeItem(PREFIX + key); } catch { /* ignore */ }
}
