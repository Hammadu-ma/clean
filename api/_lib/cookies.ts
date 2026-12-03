import { env } from "./env";

/**
 * Session transport.
 *
 * WHAT CHANGED AND WHY
 * Before, `@supabase/supabase-js` persisted the access and refresh tokens in
 * localStorage, where any script on the page can read them — a single XSS, or
 * one compromised npm dependency, walks away with a token that authenticates
 * as that user until it expires. That is the standard trade-off Supabase makes
 * for a browser-direct architecture, and it is the main thing moving to a
 * server backend buys you.
 *
 * Now both tokens live in httpOnly cookies. JavaScript in the page cannot read
 * them at all — not the app's own code, not an injected script. The browser
 * attaches them to same-origin `/api` requests and nothing else.
 *
 * COOKIE FLAGS, AND WHY EACH ONE
 *   HttpOnly   — script can't read it. The whole point.
 *   Secure     — never sent over plain HTTP.
 *   SameSite=Strict — the browser won't attach it to a request originating
 *                from another site, which is CSRF defence at the transport
 *                layer rather than the application layer.
 *   Path=/api  — not sent with page/asset requests, so it isn't in logs or
 *                CDN request lines it has no business being in.
 *
 * The CSRF token is deliberately NOT httpOnly: the client must read it to echo
 * it back in a header. That is the double-submit pattern, and it is safe
 * because an attacker on another origin can neither read the cookie nor set
 * the header. It is also the one cookie set at Path=/ (like the hint): a
 * script can only read cookies whose path matches the page's, and the page
 * lives at "/".
 */

const ACCESS = "sms_at";
const REFRESH = "sms_rt";
const CSRF = "sms_csrf";
/** Readable by the client on purpose — carries no credential, only enough to
 *  paint the right shell on the first frame. See src/lib/session.ts. */
const HINT = "sms_hint";

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
}

export interface SessionHint {
  role: string;
  name: string;
  exp: number;
}

/* ------------------------------ parsing ------------------------------ */

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.get("cookie");
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function readTokens(req: Request): SessionTokens | null {
  const c = parseCookies(req);
  // The access cookie may be gone (or expired) while the refresh cookie is
  // still good — that is the normal state after an hour. Returning null here
  // made every such session look signed-out and made refresh impossible.
  if (!c[ACCESS] && !c[REFRESH]) return null;
  return { accessToken: c[ACCESS] ?? "", refreshToken: c[REFRESH] ?? "" };
}

/* ---------------------------- device identity ---------------------------- */

/** Long-lived random id for this browser, so a repeat login from the same
 *  browser is recognised as the same device. HttpOnly (script can't read or
 *  forge it) and deliberately NOT cleared on logout. It is not a credential:
 *  it only labels a device, it never authenticates anyone. */
const DEVICE = "sms_did";
const DEVICE_RE = /^[0-9a-f]{32}$/;

export function readDeviceId(req: Request): string | null {
  const v = parseCookies(req)[DEVICE];
  return v && DEVICE_RE.test(v) ? v : null;
}

export function newDeviceId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Set-Cookie for the device id. 400 days is the most browsers allow; every
 *  sign-in / refresh re-sends it, so an in-use device never expires. */
export function deviceCookie(id: string): string {
  return serialize(DEVICE, id, { maxAge: 60 * 60 * 24 * 400, httpOnly: true });
}

/** Marks "this browser's device row was refreshed for this user recently".
 *  While it lives, the plain session check (GET /api/auth/session with a valid
 *  token) skips register_device_session(), so a device's "last active" time is
 *  at most 2 minutes behind instead of a database write on every check.
 *  Sign-in and token refresh — the paths that create or rotate a session and
 *  run the one-browser-one-record cleanup — always record. Not a credential. */
const DEVICE_SEEN = "sms_dseen";
const DEVICE_SEEN_TTL = 120;

export function deviceSeenRecently(req: Request, userId: string): boolean {
  return parseCookies(req)[DEVICE_SEEN] === userId;
}

export function deviceSeenCookie(userId: string): string {
  return serialize(DEVICE_SEEN, userId, { maxAge: DEVICE_SEEN_TTL, httpOnly: true });
}

export function readCsrfCookie(req: Request): string | null {
  return parseCookies(req)[CSRF] ?? null;
}

/* ------------------------------ writing ------------------------------ */

function serialize(
  name: string,
  value: string,
  opts: { maxAge: number; httpOnly: boolean; path?: string }
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${opts.path ?? "/api"}`,
    `Max-Age=${opts.maxAge}`,
    "SameSite=Strict",
  ];
  if (opts.httpOnly) parts.push("HttpOnly");
  if (env.isProduction) parts.push("Secure");
  return parts.join("; ");
}

/**
 * Builds the Set-Cookie headers for a freshly established session.
 *
 * Note `Response` allows repeated Set-Cookie headers only via `Headers.append`,
 * so this returns an array the caller appends one at a time rather than a
 * single object — collapsing them into one header silently drops all but the
 * last cookie, which is a fun afternoon to debug.
 */
export function sessionCookies(
  tokens: SessionTokens,
  csrfToken: string,
  hint: SessionHint,
  accessTtlSeconds: number
): string[] {
  // Refresh tokens are long-lived by design; the access token is short.
  const refreshTtl = 60 * 60 * 24 * 30; // 30 days
  return [
    // Cookie outlives the JWT on purpose: Supabase rejects an expired JWT
    // (-> 401 -> client refresh). If the cookie vanished with it, the browser
    // would silently drop the session an hour in.
    serialize(ACCESS, tokens.accessToken, { maxAge: Math.max(accessTtlSeconds, refreshTtl), httpOnly: true }),
    serialize(REFRESH, tokens.refreshToken, { maxAge: refreshTtl, httpOnly: true }),
    // Path=/ (not /api): the app is served from "/", and document.cookie only
    // exposes cookies whose Path covers the *page*, not the request URL. With
    // Path=/api the client could never read this token, never sent the
    // x-csrf-token header, and every write / upload came back 403.
    serialize(CSRF, csrfToken, { maxAge: refreshTtl, httpOnly: false, path: "/" }),
    // Expire the earlier Path=/api copy so two cookies of the same name can't
    // both be sent to /api and race each other.
    serialize(CSRF, "", { maxAge: 0, httpOnly: false, path: "/api" }),
    // The hint is readable by the app and sent on every path, because the
    // page itself (not just /api) needs it to decide what to render first.
    serialize(HINT, JSON.stringify(hint), { maxAge: refreshTtl, httpOnly: false, path: "/" }),
  ];
}

export function clearCookies(): string[] {
  const kill = (name: string, path: string, httpOnly: boolean) =>
    serialize(name, "", { maxAge: 0, httpOnly, path });
  return [
    kill(ACCESS, "/api", true),
    kill(REFRESH, "/api", true),
    kill(CSRF, "/", false),
    kill(CSRF, "/api", false), // legacy path, see sessionCookies()
    kill(HINT, "/", false),
    kill(DEVICE_SEEN, "/api", true),
  ];
}

export function withCookies(res: Response, cookies: string[]): Response {
  const headers = new Headers(res.headers);
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(res.body, { status: res.status, headers });
}

/* ------------------------------ CSRF ------------------------------ */

export function newCsrfToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Double-submit verification, in constant time.
 *
 * A timing-safe comparison matters here for the same reason it does for any
 * secret: a naive `===` short-circuits on the first differing character, and
 * the difference is measurable over enough requests.
 */
export function csrfValid(req: Request): boolean {
  const cookie = readCsrfCookie(req);
  const header = req.headers.get("x-csrf-token");
  if (!cookie || !header || cookie.length !== header.length) return false;
  let diff = 0;
  for (let i = 0; i < cookie.length; i++) diff |= cookie.charCodeAt(i) ^ header.charCodeAt(i);
  return diff === 0;
}
