import { adminClient, authenticate } from "./_lib/supabase";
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

const BUCKET = "admission-receipts";
// base64 of this stays under the server's 2 MB request cap
const MAX_RECEIPT_BYTES = 1_400_000;
const RECEIPT_TYPES: Record<string, { ext: string; magic: number[] }> = {
  "image/jpeg": { ext: "jpg", magic: [0xff, 0xd8, 0xff] },
  "image/png": { ext: "png", magic: [0x89, 0x50, 0x4e, 0x47] },
  "image/webp": { ext: "webp", magic: [0x52, 0x49, 0x46, 0x46] },
  "application/pdf": { ext: "pdf", magic: [0x25, 0x50, 0x44, 0x46] },
};

function decodeReceipt(raw: unknown): { bytes: Uint8Array; type: string; ext: string; name: string } | null {
  const r = (raw ?? {}) as { name?: unknown; type?: unknown; data?: unknown };
  const kind = RECEIPT_TYPES[String(r.type)];
  if (!kind || typeof r.data !== "string" || !r.data) return null;
  let bytes: Uint8Array;
  try { bytes = Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0)); } catch { return null; }
  if (bytes.length > MAX_RECEIPT_BYTES || !kind.magic.every((b, i) => bytes[i] === b)) return null;
  return { bytes, type: String(r.type), ext: kind.ext, name: String(r.name ?? "receipt").slice(0, 150) };
}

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
      // Staff only: a short-lived link to one application's receipt.
      const receiptFor = url.searchParams.get("receipt");
      if (receiptFor) {
        const ctx = await authenticate(req);
        if (!ctx) return fail("unauthenticated", "Your session has expired. Please sign in again.");
        const { data: path, error } = await ctx.db.rpc("admission_receipt_path", { p_id: receiptFor.slice(0, 128) });
        if (error) return failFromPostgres(error, "admission_receipt_path");
        if (!path) return fail("not_found", "No receipt on this application.");
        const signed = await db.storage.from(BUCKET).createSignedUrl(path as string, 600);
        if (signed.error) return fail("server_error", "Couldn't open the receipt.");
        return json({ ok: true, url: signed.data.signedUrl });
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
    const body = await readJson<Record<string, unknown>>(req, 2 * 1024 * 1024);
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
    // Admission fee: the amount and accounts come from the database, never from the browser.
    const fee = (meta.data as { fee?: { accounts?: { id: string; bankName: string }[] } | null } | null)?.fee;
    let receiptPath: string | null = null;
    if (fee) {
      const account = fee.accounts?.find((a) => a.id === body.bank_account_id);
      const file = decodeReceipt(body.receipt);
      if (!account) return fail("invalid_request", "Choose the bank account you paid into.");
      if (!file) return fail("invalid_request", "Upload your payment receipt (photo or PDF, up to 1.4 MB).");
      receiptPath = `${new Date().getUTCFullYear()}/${crypto.randomUUID()}.${file.ext}`;
      const up = await db.storage.from(BUCKET).upload(receiptPath, file.bytes, { contentType: file.type });
      if (up.error) return fail("server_error", "Couldn't upload the receipt. Please try again.");
      Object.assign(payload, {
        receipt_path: receiptPath, receipt_name: file.name, bank_name: account.bankName,
        payment_ref: String(body.payment_ref ?? "").slice(0, 100),
      });
    }

    const { data, error } = await db.rpc("public_submit_application", { p_payload: payload, p_ip: ip });
    const out = data as { refNo: string; duplicate: boolean; receiptUsed?: boolean };
    // Don't keep a file that no application points at.
    if (receiptPath && (error || !out.receiptUsed)) await db.storage.from(BUCKET).remove([receiptPath]);
    if (error) return failFromPostgres(error, "public_submit_application");
    return json({ ok: true, refNo: out.refNo, duplicate: out.duplicate });
  } catch (e) {
    console.error("[public-apply]", e);
    return fail("server_error", "Something went wrong. Please try again.");
  }
}
