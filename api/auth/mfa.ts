import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env, originAllowed } from "../_lib/env";
import { adminClient, authenticate, type AuthedContext } from "../_lib/supabase";
import { clientIp, fail, json, methodGuard, readJson } from "../_lib/http";
import { csrfValid, newCsrfToken, sessionCookies, withCookies } from "../_lib/cookies";
import { rateLimit } from "../_lib/ratelimit";

export const config = { runtime: "edge" };

/**
 * POST /api/auth/mfa  { action, ... }   — authenticator-app (TOTP) 2FA for admins
 *
 *   status        who am I / am I enrolled
 *   enroll        start enrolment: returns QR + secret (factor stays unverified)
 *   verify-enroll { factorId, code }  finish enrolment, upgrade session to aal2,
 *                 and revoke every OTHER session of this account
 *   disable       { code }  remove own factor (needs a valid current code)
 *   admins        Super Admin: list admins + 2FA status
 *   reset         { userId }  Super Admin: remove another admin's factor
 *                 (lost phone). They re-enrol on next sign-in.
 *
 * The sign-in challenge itself lives in login.ts (password + code in one go).
 * Only role "admin" (which includes Super Admin) can use this.
 */

type Profile = { role: string; full_name: string; username: string };

const CODE_RE = /^\d{6}$/;

async function sessionClient(ctx: AuthedContext): Promise<SupabaseClient | null> {
  const c = createClient(env.supabaseUrl, env.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { error } = await c.auth.setSession({
    access_token: ctx.tokens.accessToken,
    refresh_token: ctx.tokens.refreshToken,
  });
  return error ? null : c;
}

async function verifiedFactorId(c: SupabaseClient): Promise<string | null> {
  const { data } = await c.auth.mfa.listFactors();
  return data?.totp?.find((f) => f.status === "verified")?.id ?? null;
}

export default async function handler(req: Request): Promise<Response> {
  const bad = methodGuard(req, "POST");
  if (bad) return bad;
  if (!originAllowed(req)) return fail("forbidden", "Request origin not allowed.");
  if (!csrfValid(req)) return fail("forbidden", "Missing or invalid CSRF token.");

  const ctx = await authenticate(req);
  if (!ctx) return fail("unauthenticated", "Session expired. Please sign in again.");

  const body = await readJson<{ action?: string; code?: string; factorId?: string; userId?: string; issuer?: string }>(req, 2048);
  if (!body?.action) return fail("invalid_request", "Malformed request.");

  const { data: me } = await ctx.db
    .from("profiles")
    .select("role, full_name, username")
    .eq("id", ctx.userId)
    .maybeSingle<Profile>();
  if (!me || me.role !== "admin") return fail("forbidden", "Two-factor authentication is for administrators.");

  const limited = await rateLimit(`mfa:user:${ctx.userId}`, 12);
  const ipLimited = await rateLimit(`mfa:ip:${clientIp(req)}`, 30);
  if (!limited.allowed || !ipLimited.allowed) {
    return fail("rate_limited", "Too many attempts. Please wait a minute and try again.", {
      "retry-after": String(Math.max(limited.retryAfterSeconds, ipLimited.retryAfterSeconds)),
    });
  }

  try {
    const c = await sessionClient(ctx);
    if (!c) return fail("unauthenticated", "Session expired. Please sign in again.");

    switch (body.action) {
      case "status": {
        const factorId = await verifiedFactorId(c);
        const { data: aal } = await c.auth.mfa.getAuthenticatorAssuranceLevel();
        return json({ ok: true, enrolled: !!factorId, aal: aal?.currentLevel ?? null });
      }

      case "enroll": {
        if (await verifiedFactorId(c)) return fail("conflict", "Two-factor authentication is already on.");
        // Clear half-finished attempts so the factor list never piles up.
        const { data: all } = await adminClient().auth.admin.mfa.listFactors({ userId: ctx.userId });
        for (const f of all?.factors ?? []) {
          if (f.status !== "verified") await adminClient().auth.admin.mfa.deleteFactor({ id: f.id, userId: ctx.userId });
        }
        // Name shown in the authenticator app. Supabase would otherwise use the
        // site URL (localhost:3000) and the internal login email.
        const issuer = String(body.issuer ?? "").replace(/[:%\r\n]/g, "").trim().slice(0, 60) || "Matif Mati Academy";
        const { data, error } = await c.auth.mfa.enroll({ factorType: "totp", issuer, friendlyName: `school-${Date.now()}` });
        if (error || !data) {
          console.error("[mfa] enroll failed:", error?.message);
          return fail("upstream_error", "Could not start setup. Please try again.");
        }
        const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(me.username)}`;
        const uri = `otpauth://totp/${label}?secret=${data.totp.secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
        return json({ ok: true, factorId: data.id, secret: data.totp.secret, uri });
      }

      case "verify-enroll": {
        const code = String(body.code ?? "").replace(/\s/g, "");
        if (!body.factorId || !CODE_RE.test(code)) return fail("invalid_request", "Enter the 6-digit code from your app.");
        const { error } = await c.auth.mfa.challengeAndVerify({ factorId: body.factorId, code });
        if (error) return fail("invalid_request", "That code isn't right or has expired. Try the newest one.");

        const { data: s } = await c.auth.getSession();
        if (!s.session) return fail("server_error", "Could not finish setup. Please sign in again.");

        // Any session opened before 2FA existed is still aal1. Kill them.
        try {
          await adminClient().auth.admin.signOut(s.session.access_token, "others");
        } catch (e) {
          console.warn("[mfa] could not revoke other sessions:", e instanceof Error ? e.message : e);
        }

        const csrf = newCsrfToken();
        return withCookies(
          json({ ok: true, csrfToken: csrf }),
          sessionCookies(
            { accessToken: s.session.access_token, refreshToken: s.session.refresh_token },
            csrf,
            { role: me.role, name: me.full_name, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30 },
            s.session.expires_in ?? 3600
          )
        );
      }

      case "disable": {
        const code = String(body.code ?? "").replace(/\s/g, "");
        const factorId = await verifiedFactorId(c);
        if (!factorId) return fail("conflict", "Two-factor authentication is not on.");
        if (!CODE_RE.test(code)) return fail("invalid_request", "Enter the 6-digit code from your app.");
        const v = await c.auth.mfa.challengeAndVerify({ factorId, code });
        if (v.error) return fail("invalid_request", "That code isn't right or has expired.");
        const { error } = await c.auth.mfa.unenroll({ factorId });
        if (error) return fail("upstream_error", "Could not turn off 2FA. Please try again.");
        // Verifying a code rotates this session's tokens, which makes the ones in
        // the browser's cookies stale. Hand the browser the new ones, otherwise
        // the very next request is a 401 and the person is signed out.
        const { data: s } = await c.auth.getSession();
        if (!s.session) return json({ ok: true });
        const csrf = newCsrfToken();
        return withCookies(
          json({ ok: true, csrfToken: csrf }),
          sessionCookies(
            { accessToken: s.session.access_token, refreshToken: s.session.refresh_token },
            csrf,
            { role: me.role, name: me.full_name, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30 },
            s.session.expires_in ?? 3600
          )
        );
      }

      case "admins":
      case "reset": {
        const { data: isSuper } = await ctx.db.rpc("is_super");
        if (isSuper !== true) return fail("forbidden", "Only the Super Admin can manage other admins' 2FA.");
        const admin = adminClient();

        if (body.action === "admins") {
          const { data: rows } = await ctx.db.from("profiles").select("id, full_name, username").eq("role", "admin");
          const out = [];
          for (const r of rows ?? []) {
            const { data } = await admin.auth.admin.mfa.listFactors({ userId: r.id });
            out.push({
              id: r.id,
              name: r.full_name,
              username: r.username,
              enrolled: !!data?.factors?.some((f) => f.status === "verified"),
              self: r.id === ctx.userId,
            });
          }
          return json({ ok: true, admins: out });
        }

        if (!body.userId || body.userId === ctx.userId) {
          return fail("invalid_request", "Use the profile screen for your own account.");
        }
        const { data: target } = await ctx.db.from("profiles").select("role").eq("id", body.userId).maybeSingle();
        if (target?.role !== "admin") return fail("not_found", "Admin not found.");
        const { data: f } = await admin.auth.admin.mfa.listFactors({ userId: body.userId });
        for (const x of f?.factors ?? []) await admin.auth.admin.mfa.deleteFactor({ id: x.id, userId: body.userId });
        console.warn("[mfa] reset by super admin", { by: ctx.userId, target: body.userId });
        return json({ ok: true });
      }

      default:
        return fail("invalid_request", "Unknown action.");
    }
  } catch (e) {
    console.error("[mfa] unexpected failure:", e);
    return fail("server_error", "Something went wrong. Please try again.");
  }
}
