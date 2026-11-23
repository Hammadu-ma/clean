/**
 * After a redeploy, an already-open tab still points at the OLD hashed chunk
 * files, which the new deploy no longer serves (404 -> "Failed to fetch
 * dynamically imported module"). The cure is a hard reload that fetches the
 * new index.html.
 *
 * The old guard allowed ONE reload per browser session, so the next deploy in
 * the same session was never recovered. This guard is time-based instead: it
 * reloads at most once per 30 s (enough to prevent a reload loop if something
 * is genuinely broken), but is available again for the next deploy.
 */
const KEY = "sms.chunk-reload-at";
const COOLDOWN_MS = 30_000;
const BUST_PARAM = "_v";

export function reloadForNewVersion(): boolean {
  try {
    const last = Number(sessionStorage.getItem(KEY) || 0);
    if (Date.now() - last < COOLDOWN_MS) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    return false; // storage blocked: don't risk a reload loop
  }
  const url = new URL(window.location.href);
  url.searchParams.set(BUST_PARAM, String(Date.now())); // forces a fresh index.html
  window.location.replace(url.toString());
  return true;
}

/** Remove the cache-busting param once the page has loaded, keeping URLs clean. */
export function cleanBustParam() {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has(BUST_PARAM) || url.searchParams.has("_chunk_recovery")) {
      url.searchParams.delete(BUST_PARAM);
      url.searchParams.delete("_chunk_recovery");
      window.history.replaceState(null, "", url.toString());
    }
  } catch { /* ignore */ }
}

export const isStaleChunkError = (err: unknown) =>
  /dynamically imported module|Importing a module script failed|Loading chunk|error loading dynamically|mime type.*text\/html/i.test(
    String(err instanceof Error ? err.message : err),
  );
