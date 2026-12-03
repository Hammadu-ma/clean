/**
 * The only way the browser talks to anything.
 *
 * There is no Supabase client in the bundle any more, no project URL, no anon
 * key. Every request goes to a same-origin `/api` path, the session rides in
 * httpOnly cookies the page cannot read, and the server decides what is
 * allowed. A person reading the deployed JavaScript learns the shape of the
 * API and nothing else.
 *
 * Three things this layer does that matter for speed:
 *
 *   COALESCING   — two components mounting in the same tick and asking for
 *                  the same thing produce one network request, not two.
 *                  React Query already dedupes by query key; this catches
 *                  the calls that don't go through it.
 *   REFRESH      — a 401 triggers one token refresh and one retry, invisibly.
 *                  A single refresh is shared by every request that hit 401
 *                  at the same moment, so a page with six queries open
 *                  refreshes once rather than six times.
 *   FAST FAILURE — a request that is taking too long is aborted rather than
 *                  left to hang a loading spinner indefinitely.
 */

import { setDataVersions } from "./dataVersions";

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = "ApiError";
  }

  /** The session is gone — the UI should route to login rather than retry. */
  get isAuthError() {
    return this.code === "unauthenticated";
  }
  get isPermissionError() {
    return this.code === "forbidden";
  }
}

/* ---------------------------------------------------------------- CSRF --- */

const CSRF_COOKIE = "sms_csrf";

function readCookie(name: string): string | null {
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

/** Readable by design — it is the double-submit half of CSRF protection, not
 *  a credential. The token that actually authenticates is httpOnly. */
export const csrfToken = () => readCookie(CSRF_COOKIE);

/* ------------------------------------------------------------- refresh --- */

let refreshInFlight: Promise<boolean> | null = null;

async function refreshSession(): Promise<boolean> {
  // One refresh, shared. Without this, six concurrent 401s become six
  // refresh calls, five of which race and lose — and a lost race can
  // invalidate the token the winner just issued.
  if (refreshInFlight) return refreshInFlight;

  const doRefresh = async (): Promise<boolean> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch("/api/auth/session", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
        });
        if (res.ok) { clearSessionShare(); return true; }
        // Definitive "session is gone" — don't hammer it.
        if (res.status === 401 || res.status === 403) return false;
      } catch { /* network blip: retry */ }
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
    return false;
  };

  refreshInFlight = (async () => {
    try {
      // Refresh tokens rotate; two tabs refreshing at once can invalidate each
      // other. A Web Lock serialises refreshes across every tab of this origin,
      // and a tab that waited just reuses the cookies the winner already set.
      const locks = (navigator as any).locks;
      if (locks?.request) {
        return await locks.request("sms-session-refresh", doRefresh);
      }
      return await doRefresh();
    } finally {
      // Cleared on the next tick so simultaneous callers all see the same
      // promise, but a later 401 can start a fresh attempt.
      setTimeout(() => {
        refreshInFlight = null;
      }, 0);
    }
  })();

  return refreshInFlight;
}

/* ----------------------------------------------------------- coalescing -- */

const inFlight = new Map<string, Promise<unknown>>();

/* ------------------------------------------------------------- request --- */

interface CallOptions {
  /** Abort after this many ms. */
  timeoutMs?: number;
  /** Skip coalescing — use for writes, which are never interchangeable. */
  unique?: boolean;
  signal?: AbortSignal;
}

async function request<T>(
  path: string,
  body: Record<string, unknown>,
  opts: CallOptions,
  isRetry = false
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? 20_000);

  // Let a caller's own abort (component unmounted, search term changed)
  // cancel the request too.
  if (opts.signal) {
    if (opts.signal.aborted) controller.abort();
    else opts.signal.addEventListener("abort", () => controller.abort(), { once: true });
  }

  try {
    const token = csrfToken();
    const res = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      signal: controller.signal,
      headers: {
        "content-type": "application/json",
        ...(token ? { "x-csrf-token": token } : {}),
      },
      body: JSON.stringify(body),
    });

    const payload = await res.json().catch(() => null);

    if (res.status === 401 && !isRetry) {
      // Access token expired mid-session. Refresh once and replay; the
      // person never sees it happen.
      const refreshed = await refreshSession();
      if (refreshed) return request<T>(path, body, opts, true);
    }

    if (
      res.status === 403 &&
      !isRetry &&
      payload?.error?.code === "forbidden" &&
      /invalid request token/i.test(String(payload?.error?.message ?? ""))
    ) {
      // A session restored from an older tab/deployment can have a stale CSRF
      // cookie while its auth cookie is still valid. Refresh rotates the CSRF
      // token and its paired session cookies; retry once automatically.
      const refreshed = await refreshSession();
      if (refreshed) return request<T>(path, body, opts, true);
    }

    if (!res.ok || !payload?.ok) {
      const err = payload?.error ?? {};
      throw new ApiError(
        err.code ?? "server_error",
        err.message ?? "Something went wrong. Please try again.",
        res.status
      );
    }

    return payload.data as T;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if ((e as Error)?.name === "AbortError") {
      throw new ApiError("upstream_error", "That took too long. Check your connection and try again.", 0);
    }
    throw new ApiError("upstream_error", "Couldn't reach the server. Check your connection.", 0);
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Calls an allowlisted database function through the API.
 *
 * `fn` must be one of the names in api/_lib/allowlist.ts. Anything else comes
 * back 404 — which is deliberate: the client cannot reach an operation the
 * server has not explicitly published, even if someone edits the bundle.
 */
export async function callRpc<T>(
  fn: string,
  args: Record<string, unknown> = {},
  opts: CallOptions = {}
): Promise<T> {
  const path = `/api/rpc/${encodeURIComponent(fn)}`;

  if (opts.unique) return request<T>(path, args, opts);

  const key = `${fn}:${JSON.stringify(args)}`;
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<T>;

  const promise = request<T>(path, args, opts).finally(() => inFlight.delete(key));
  inFlight.set(key, promise);
  return promise;
}

/** Writes are never coalesced — two identical saves are two intentional acts. */
export const callWrite = <T>(fn: string, args: Record<string, unknown> = {}) =>
  callRpc<T>(fn, args, { unique: true, timeoutMs: 30_000 });

/* ---------------------------------------------------------------- auth --- */

export interface SignedInUser {
  role: "admin" | "teacher" | "student" | "guardian";
  name: string;
}

export type LoginResult =
  | { ok: true; user: SignedInUser; mfaSetupRecommended?: boolean }
  | { ok: false; error: string; mfaRequired?: boolean };

/** `code` is the 6-digit authenticator code, sent only on the second step for admins. */
export async function apiLogin(username: string, password: string, code?: string): Promise<LoginResult> {
  try {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password, ...(code ? { code } : {}) }),
    });
    const payload = await res.json().catch(() => null);
    clearSessionShare();
    if (payload?.ok && payload.mfaRequired) return { ok: false, error: "", mfaRequired: true };
    if (!res.ok || !payload?.ok) {
      return { ok: false, error: payload?.error?.message ?? "Sign-in failed. Please try again." };
    }
    try {
      if (payload.mfaSetupRecommended) sessionStorage.setItem("mfa_nudge", "1");
      else sessionStorage.removeItem("mfa_nudge");
    } catch { /* private mode */ }
    return { ok: true, user: payload.user as SignedInUser, mfaSetupRecommended: !!payload.mfaSetupRecommended };
  } catch {
    return { ok: false, error: "Couldn't reach the server. Check your connection." };
  }
}

/** Authenticator-app (2FA) calls. Retries once after a silent token refresh. */
export async function mfaCall<T = Record<string, unknown>>(body: Record<string, unknown>): Promise<T> {
  const send = () => {
    const token = csrfToken();
    return fetch("/api/auth/mfa", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", ...(token ? { "x-csrf-token": token } : {}) },
      body: JSON.stringify(body),
    });
  };
  let res = await send();
  if (res.status === 401 && (await refreshSession())) res = await send();
  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    const err = payload?.error ?? {};
    throw new ApiError(err.code ?? "server_error", err.message ?? "Something went wrong. Please try again.", res.status);
  }
  return payload as T;
}

export async function apiLogout(): Promise<void> {
  clearSessionShare();
  const token = csrfToken();
  try {
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", ...(token ? { "x-csrf-token": token } : {}) },
    });
  } catch {
    // The cookies expire on their own; a failed logout call must not trap
    // someone on a screen they're trying to leave.
  }
}

export interface ServerProfile {
  id: string;
  full_name: string;
  username: string;
  role: SignedInUser["role"];
  role_def_id: string;
  status: string;
  email: string | null;
  phone: string | null;
  teacher_id: string | null;
  student_id: string | null;
}

/** The authoritative "who am I". Returns null when not signed in.
 *  Note: the endpoint itself answers 200 with `profile: null` for "not
 *  signed in" rather than 401 — see api/auth/session.ts for why — so this
 *  only treats a genuine transport failure or an explicit error as null. */

export interface PublicSchoolBranding {
  schoolName: string;
  motto: string;
  logoKey?: string;
  logoUrl?: string;
}

/** Public school identity used before authentication on the login/loading page. */
export async function apiPublicSchoolBranding(): Promise<PublicSchoolBranding | null> {
  try {
    // Public data, cached for a few minutes by the endpoint's own headers.
    const res = await fetch("/api/public-branding", { credentials: "same-origin" });
    const payload = await res.json().catch(() => null);
    if (!res.ok || !payload?.ok || !payload.branding) return null;
    return payload.branding as PublicSchoolBranding;
  } catch {
    return null;
  }
}

/**
 * One page load asks "who am I?" from several places at once (auth shim,
 * store boot, hydrateCore, profile load). Each answer costs a server call, an
 * Auth check and a profile read, so callers within a few seconds of each other
 * share one request. Anything that changes the session (sign-in, sign-out,
 * token refresh) clears the share, so nobody reads an answer from before it.
 */
const SESSION_SHARE_MS = 5_000;
let sessionShare: { at: number; p: Promise<ServerProfile | null> } | null = null;

export function clearSessionShare(): void {
  sessionShare = null;
}

export function apiSession(): Promise<ServerProfile | null> {
  const now = Date.now();
  if (!sessionShare || now - sessionShare.at >= SESSION_SHARE_MS) {
    sessionShare = { at: now, p: fetchSession() };
  }
  // Each caller gets its own copy, so nobody can mutate another's profile.
  return sessionShare.p.then((p) => (p ? { ...p } : null));
}

async function fetchSession(): Promise<ServerProfile | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("/api/auth/session", { credentials: "same-origin" });
      if (res.status === 401 || res.status === 403) return null;
      if (res.ok) {
        const payload = await res.json().catch(() => null);
        // Versions of the data behind each feature (0134), so cached downloads
        // can be reused on this load when nothing changed.
        setDataVersions(payload?.ok ? payload.versions : null);
        return payload?.ok ? ((payload.profile as ServerProfile | null) ?? null) : null;
      }
      // 5xx / cold start: retry rather than treating it as "signed out".
    } catch { /* network blip: retry */ }
    await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
  }
  return null;
}
