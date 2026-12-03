import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";
import { readTokens, type SessionTokens } from "./cookies";

/**
 * Two clients, and the difference between them is the whole security model.
 *
 * userClient(token) — the anon key plus THIS user's access token. Every query
 *   it runs is subject to Row Level Security exactly as before. This is what
 *   virtually all of the API uses. Moving to a server backend did not replace
 *   RLS; it put a second, independent boundary in front of it. If a policy
 *   were wrong, the API allowlist still limits the blast radius — and if the
 *   allowlist were wrong, RLS still holds. Neither alone is the security
 *   model.
 *
 * adminClient() — the service role key. Bypasses RLS completely. Used in
 *   exactly two places: exchanging a username for an email at login (the
 *   caller is not authenticated yet, so there is no user context to run as),
 *   and refreshing a token. Every other use is a bug. If you add a third
 *   caller, the question to answer first is "why can't this run as the user?"
 *
 * The service role key is read from the environment inside this module and
 * never returned, logged, or included in a response.
 */

/** Keyed by access token so repeated calls in one invocation reuse a client.
 *  Bounded: a warm instance sees many tokens over its life, and an unbounded
 *  map is a slow memory leak. Clients are cheap to rebuild when evicted. */
const userClients = new Map<string, SupabaseClient>();
const MAX_USER_CLIENTS = 50;

export function userClient(accessToken: string): SupabaseClient {
  const cached = userClients.get(accessToken);
  if (cached) return cached;
  if (userClients.size >= MAX_USER_CLIENTS) userClients.clear();

  const client = createClient(env.supabaseUrl, env.anonKey, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: {
      // The server holds no session state. Every request carries its own
      // token; nothing is persisted between invocations, which is what makes
      // this safe to run on a shared, recycled serverless instance.
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  userClients.set(accessToken, client);
  return client;
}

let admin: SupabaseClient | null = null;

export function adminClient(): SupabaseClient {
  if (admin) return admin;
  admin = createClient(env.supabaseUrl, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return admin;
}

/* ===================================================================== */

export interface AuthedContext {
  tokens: SessionTokens;
  db: SupabaseClient;
  userId: string;
}

/**
 * Resolves the caller from their cookies. Returns null when there is no
 * usable session — the caller should respond 401 and let the client redirect
 * to login.
 *
 * Note what this does NOT do: it does not decode the JWT and trust its
 * claims. The token is handed to Supabase, which verifies the signature
 * server-side. A forged token fails there, not here.
 */
export async function authenticate(req: Request): Promise<AuthedContext | null> {
  const tokens = readTokens(req);
  if (!tokens?.accessToken) return null; // no JWT -> 401 -> client refreshes via sms_rt

  // Same check supabase-js `auth.getUser(jwt)` performs — GET /auth/v1/user,
  // verified by Supabase Auth — without constructing a full client (auth,
  // realtime, storage, functions) on every request just to make one call.
  let userId: string | null = null;
  try {
    const res = await fetch(`${env.supabaseUrl}/auth/v1/user`, {
      headers: { apikey: env.anonKey, authorization: `Bearer ${tokens.accessToken}` },
    });
    if (res.ok) {
      const user = (await res.json().catch(() => null)) as { id?: unknown } | null;
      if (user && typeof user.id === "string" && user.id) userId = user.id;
    }
  } catch {
    return null;
  }
  if (!userId) return null;

  // The client is only built if a handler actually needs it; the main RPC
  // path talks to PostgREST directly (see rpcPassthrough).
  let db: SupabaseClient | null = null;
  return {
    tokens,
    userId,
    get db() {
      return (db ??= userClient(tokens.accessToken));
    },
  };
}

/**
 * Calls an RPC as the signed-in user and returns PostgREST's response body
 * untouched. Same endpoint, headers and token supabase-js would use — so RLS
 * applies exactly as before — but the (often large) JSON payload is never
 * parsed into objects and re-serialised, which was most of the CPU a read
 * request spent on this server.
 */
export async function rpcPassthrough(
  accessToken: string,
  fn: string,
  args: Record<string, unknown>
): Promise<{ ok: true; body: string } | { ok: false; error: { code?: string; message?: string } }> {
  const res = await fetch(`${env.supabaseUrl}/rest/v1/rpc/${encodeURIComponent(fn)}`, {
    method: "POST",
    headers: {
      apikey: env.anonKey,
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      "content-profile": "public", // what supabase-js sends with its default schema
      accept: "application/json",
    },
    body: JSON.stringify(args),
  });
  const text = await res.text();
  if (!res.ok) {
    // Mirrors postgrest-js: a 404 carrying an array means "no rows", and a 404
    // with an empty body means "no content" — both successes, not errors.
    if (res.status === 404 && text === "") return { ok: true, body: "null" };
    let err: { code?: string; message?: string } = { message: text };
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed) && res.status === 404) return { ok: true, body: "[]" };
      if (parsed && typeof parsed === "object") err = parsed;
    } catch { /* non-JSON error body: keep the text */ }
    if (!err.code && !err.message) err.message = `HTTP ${res.status}`;
    return { ok: false, error: err };
  }
  // Void functions answer with an empty body; supabase-js reported that as null.
  return { ok: true, body: text.trim() ? text : "null" };
}

/**
 * Exchanges a refresh token for a new access token. Called by the client's
 * fetch wrapper when a request comes back 401, so a person working through a
 * long afternoon is never bounced to the login screen mid-task.
 */
export async function refreshSession(
  refreshToken: string
): Promise<{ tokens: SessionTokens; expiresIn: number; userId: string } | null> {
  if (!refreshToken) return null;
  const client = createClient(env.supabaseUrl, env.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = await client.auth.refreshSession({ refresh_token: refreshToken });
  if (error || !data.session) return null;
  return {
    tokens: {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
    },
    expiresIn: data.session.expires_in ?? 3600,
    userId: data.session.user.id,
  };
}
