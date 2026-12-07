import { adminClient } from "./_lib/supabase";
import { originAllowed } from "./_lib/env";
import { clientIp, fail, failFromPostgres, json, methodGuard, readJson } from "./_lib/http";
import { rateLimit } from "./_lib/ratelimit";

export const config = { runtime: "edge" };

/**
 * Public, unauthenticated admissions endpoint. The browser never touches the
 * tables: every call goes through a service_role-only SQL function that
 * validates and bounds its own input.
 *
 *   GET  ?meta=1             school name/motto/site content + class list
 *   GET  ?ref=..&phone=..    status of one application (needs both)
 *   POST { ...fields }       submit an application
 *
 * Abuse controls: same-origin check, per-IP rate limit, honeypot field, a
 * minimum fill time, payload size cap, and a pending-per-hour ceiling inside
 * SQL. Rate limiting is per-instance unless UPSTASH_* is configured.
 */
const FIELDS = [
  "first_name", "middle_name", "last_name", "gender", "dob", "phone", "email", "address",
  "guardian_name", "guardian_relation", "guardian_phone", "guardian_address", "mother_name",
  "previous_school", "applying_class_id", "note",
] as const;

export default async function handler(req: Request): Promise<Response> {
  const bad = methodGuard(req, "GET", "POST");
  if (bad) return bad;
  if (!originAllowed(req)) return fail("forbidden", "Request origin not allowed.");

  const ip = clientIp(req);
  const db = adminClient();

  try {
    if (req.method === "GET") {
      const url = new URL(req.url);
      if (url.searchParams.get("meta")) {
        const lim = await rateLimit(`pub-meta:${ip}`, 60);
        if (!lim.allowed) return fail("rate_limited", "Too many requests. Please wait a minute.");
        const { data, error } = await db.rpc("public_site_meta");
        if (error) return failFromPostgres(error, "public_site_meta");
        return json({ ok: true, ...(data as Record<string, unknown>) });
      }
      const ref = String(url.searchParams.get("ref") ?? "").slice(0, 32);
      const phone = String(url.searchParams.get("phone") ?? "").slice(0, 24);
      if (!ref || !phone) return fail("invalid_request", "Enter your reference number and the guardian phone number.");
      const lim = await rateLimit(`pub-status:${ip}`, 10);
      if (!lim.allowed) return fail("rate_limited", "Too many lookups. Please wait a minute.");
      const { data, error } = await db.rpc("public_application_status", { p_ref: ref, p_phone: phone });
      if (error) return failFromPostgres(error, "public_application_status");
      // Same answer whether the reference or the phone was wrong.
      if (!data) return fail("not_found", "No application matches those details.");
      return json({ ok: true, application: data });
    }

    // POST
    const body = await readJson<Record<string, unknown>>(req, 16 * 1024);
    if (!body) return fail("invalid_request", "Malformed request.");

    // Honeypot: real people never see or fill this field.
    if (String(body.website ?? "").trim() !== "") return json({ ok: true, refNo: "APP-00-000000", duplicate: false });
    // Minimum fill time: a form completed in under 4s is a script.
    if (Number(body.elapsedMs ?? 0) < 4000) return fail("invalid_request", "Please review your details and submit again.");

    const [byIp, byHour] = await Promise.all([rateLimit(`pub-apply:${ip}`, 4), rateLimit("pub-apply:global", 120)]);
    if (!byIp.allowed || !byHour.allowed) {
      return fail("rate_limited", "Too many submissions. Please wait a minute and try again.", {
        "retry-after": String(Math.max(byIp.retryAfterSeconds, byHour.retryAfterSeconds)),
      });
    }

    const meta = await db.rpc("public_site_meta");
    const open = (meta.data as { school?: { siteContent?: { admissionsOpen?: boolean } } } | null)?.school?.siteContent?.admissionsOpen;
    if (open === false) return fail("forbidden", "Admissions are currently closed.");

    const payload: Record<string, string> = {};
    for (const k of FIELDS) {
      const v = body[k];
      if (typeof v === "string") payload[k] = v.slice(0, 500);
    }
    const { data, error } = await db.rpc("public_submit_application", { p_payload: payload, p_ip: ip });
    if (error) return failFromPostgres(error, "public_submit_application");
    const out = data as { refNo: string; duplicate: boolean };
    return json({ ok: true, refNo: out.refNo, duplicate: out.duplicate });
  } catch (e) {
    console.error("[public-apply]", e);
    return fail("server_error", "Something went wrong. Please try again.");
  }
}
