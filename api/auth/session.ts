import { fail, json, methodGuard } from "../_lib/http";
import { deviceCookie, deviceSeenCookie, deviceSeenRecently, newCsrfToken, newDeviceId, readDeviceId, readTokens, sessionCookies, withCookies } from "../_lib/cookies";
import { authenticate, refreshSession, rpcPassthrough, userClient } from "../_lib/supabase";
import { parseDevice } from "../_lib/device";

/** Best effort: record this device as active. Never blocks or fails the request. */
async function reportDevice(db: ReturnType<typeof userClient>, req: Request, deviceId: string) {
  try { await db.rpc("register_device_session", { p_info: parseDevice(req, deviceId) }); } catch { /* ignore */ }
}

export const config = { runtime: "edge" };

/**
 * Per-feature data versions (0134), returned with the session so a reload can
 * tell which of its cached downloads are still current without an extra
 * request. Best effort: on any failure the client simply re-downloads.
 */
async function dataVersions(accessToken: string): Promise<Record<string, string> | undefined> {
  try {
    const r = await rpcPassthrough(accessToken, "get_data_versions", {});
    if (!r.ok) return undefined;
    const v = JSON.parse(r.body) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * GET  /api/auth/session   — who am I, according to the server
 * POST /api/auth/session   — refresh an expired access token
 *
 * The client calls GET once on boot to confirm the optimistic state it
 * painted from the (non-secret) hint cookie, and POST automatically when a
 * request comes back 401. A teacher entering marks for an hour should never
 * be dropped at the login screen because a token rolled over.
 *
 * GET deliberately answers 200 with `profile: null` when nobody is signed
 * in, rather than 401. "No session yet" is the ordinary state of a fresh tab
 * — not an error — and every page load produces exactly one of these calls.
 * Answering 401 for the expected case just puts a red entry in the browser's
 * console on every single visit, which reads as "something is broken" even
 * when nothing is. A real problem (a malformed cookie, an expired token that
 * fails to refresh) still surfaces through the RPC endpoints, which a person
 * is actually trying to use at that point.
 */
export default async function handler(req: Request): Promise<Response> {
  const bad = methodGuard(req, "GET", "POST");
  if (bad) return bad;

  // Sessions that pre-date device ids get one here, on their next request.
  const deviceId = readDeviceId(req) ?? newDeviceId();
  const deviceSetCookie = deviceCookie(deviceId);

  if (req.method === "GET") {
    let ctx = await authenticate(req);

    if (!ctx) {
      const tokens = readTokens(req);
      if (tokens?.refreshToken) {
        const refreshed = await refreshSession(tokens.refreshToken);
        if (refreshed) {
          ctx = {
            tokens: refreshed.tokens,
            db: userClient(refreshed.tokens.accessToken),
            userId: refreshed.userId,
          };

          const [{ data: me }, versions] = await Promise.all([
            ctx.db
              .from("profiles")
              .select("id, full_name, username, role, role_def_id, status, email, phone, teacher_id, student_id")
              .eq("id", ctx.userId)
              .maybeSingle(),
            dataVersions(refreshed.tokens.accessToken),
          ]);

          if (me?.status === "active") {
            await reportDevice(ctx.db, req, deviceId);
            const csrf = newCsrfToken();
            return withCookies(
              json({ ok: true, profile: me, csrfToken: csrf, versions }),
              [
                ...sessionCookies(
                  refreshed.tokens,
                  csrf,
                  { role: me.role, name: me.full_name, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30 },
                  refreshed.expiresIn
                ),
                deviceSetCookie,
              ]
            );
          }
        }
      }

      return json({ ok: true, profile: null });
    }

    const [{ data, error }, versions] = await Promise.all([
      ctx.db
        .from("profiles")
        .select("id, full_name, username, role, role_def_id, status, email, phone, teacher_id, student_id")
        .eq("id", ctx.userId)
        .maybeSingle(),
      dataVersions(ctx.tokens.accessToken),
    ]);

    if (error || !data) return json({ ok: true, profile: null });
    if (data.status !== "active") return fail("forbidden", "This account has been disabled.");

    if (deviceSeenRecently(req, ctx.userId)) {
      return withCookies(json({ ok: true, profile: data, versions }), [deviceSetCookie]);
    }
    await reportDevice(ctx.db, req, deviceId);
    return withCookies(json({ ok: true, profile: data, versions }), [deviceSetCookie, deviceSeenCookie(ctx.userId)]);
  }

  // --- refresh ---
  const tokens = readTokens(req);
  if (!tokens?.refreshToken) return fail("unauthenticated", "Session expired. Please sign in again.");

  const refreshed = await refreshSession(tokens.refreshToken);
  if (!refreshed) return fail("unauthenticated", "Session expired. Please sign in again.");

  const db = userClient(refreshed.tokens.accessToken);
  const { data: me } = await db
    .from("profiles")
    .select("role, full_name, status")
    .eq("id", refreshed.userId)
    .maybeSingle();

  if (!me || me.status !== "active") {
    return fail("forbidden", "This account has been disabled.");
  }

  await reportDevice(db, req, deviceId);

  // The CSRF token is rotated with the session, so a token captured from an
  // earlier session can't be replayed against a new one.
  const csrf = newCsrfToken();
  return withCookies(
    json({ ok: true, csrfToken: csrf, user: { role: me.role, name: me.full_name } }),
    [
      ...sessionCookies(
        refreshed.tokens,
        csrf,
        { role: me.role, name: me.full_name, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30 },
        refreshed.expiresIn
      ),
      deviceSetCookie,
    ]
  );
}
