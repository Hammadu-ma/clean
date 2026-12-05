import { env, originAllowed } from "../_lib/env";
import { authenticate } from "../_lib/supabase";
import { csrfValid } from "../_lib/cookies";
import { fail, json, methodGuard, readJson } from "../_lib/http";
import { rateLimit } from "../_lib/ratelimit";

export const config = { runtime: "edge" };

/**
 * POST /api/storage/presign
 *
 * Proxies the `r2-storage` Supabase Edge Function so the browser never learns
 * the Supabase project URL or holds a token to call it with. The presigned R2
 * URL that comes back is short-lived and scoped to one object key, so handing
 * it to the browser is fine — the browser PUTs the bytes straight to R2 and
 * they never pass through this function. That matters: streaming a 10MB scan
 * of a birth certificate through a serverless function would be slow, costly,
 * and pointless.
 *
 * VALIDATION HAPPENS HERE, NOT IN THE CLIENT
 * The old client-side checks were advisory — anyone could call the edge
 * function directly with whatever they liked. These are enforced.
 */

const OWNER_TYPES = new Set(["student_photo", "student_document", "fee_receipt", "school_logo", "staff_photo"]);

/** Per owner type: what may be uploaded, and how big. */
const RULES: Record<string, { maxBytes: number; mime: RegExp }> = {
  student_photo: { maxBytes: 5 * 1024 * 1024, mime: /^image\/(jpeg|png|webp)$/ },
  staff_photo: { maxBytes: 5 * 1024 * 1024, mime: /^image\/(jpeg|png|webp)$/ },
  student_document: {
    maxBytes: 20 * 1024 * 1024,
    mime: /^(image\/(jpeg|png|webp)|application\/pdf)$/,
  },
  fee_receipt: { maxBytes: 10 * 1024 * 1024, mime: /^(image\/(jpeg|png|webp)|application\/pdf)$/ },
  school_logo: { maxBytes: 5 * 1024 * 1024, mime: /^image\/(svg\+xml|jpeg|png|webp)$/ },
};

const STORAGE_LIMIT = 60;
const MAX_BATCH = 40;
const BATCH_CONCURRENCY = 8;

/** One call to the r2-storage edge function, as the signed-in user. */
async function callEdge(accessToken: string, payload: Record<string, unknown>): Promise<{ ok: boolean; status: number; payload: unknown }> {
  const res = await fetch(`${env.supabaseUrl}/functions/v1/r2-storage`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      apikey: env.anonKey,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => null);
  const ok = res.ok && !(data && typeof data === "object" && "error" in data);
  return { ok, status: res.status, payload: data };
}

/**
 * Download links for several files in ONE request to this server, so a screen
 * full of photos costs one function invocation instead of one per photo. Each
 * file still goes through the edge function individually, with the user's own
 * token, so its can_view_file check is unchanged; a file the user may not see
 * comes back as an error for that entry only.
 */
async function downloadBatch(ctx: NonNullable<Awaited<ReturnType<typeof authenticate>>>, raw: unknown): Promise<Response> {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_BATCH) {
    return fail("invalid_request", `Send between 1 and ${MAX_BATCH} files.`);
  }
  const items: { ownerType: string; ownerId: string; key: string }[] = [];
  for (const it of raw) {
    const o = (it ?? {}) as Record<string, unknown>;
    if (typeof o.ownerType !== "string" || !OWNER_TYPES.has(o.ownerType)) return fail("invalid_request", "Unsupported file category.");
    if (typeof o.ownerId !== "string" || !o.ownerId || o.ownerId.length > 128) return fail("invalid_request", "A file owner is required.");
    if (typeof o.key !== "string" || !o.key || o.key.length > 512) return fail("invalid_request", "A storage key is required.");
    items.push({ ownerType: o.ownerType, ownerId: o.ownerId, key: o.key });
  }

  const rl = await rateLimit(`storage:${ctx.userId}`, STORAGE_LIMIT, items.length);
  if (!rl.allowed) return fail("rate_limited", "Too many file operations. Please wait a moment.");

  const results: ({ url: string } | { error: string })[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        const r = await callEdge(ctx.tokens.accessToken, { action: "presign-download", ...items[i] });
        const url = (r.payload as { url?: unknown } | null)?.url;
        results[i] = r.ok && typeof url === "string" ? { url } : { error: "unavailable" };
        if (!r.ok) console.warn("[storage] batch item refused:", r.status);
      } catch {
        results[i] = { error: "unavailable" };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(BATCH_CONCURRENCY, items.length) }, worker));
  return json({ ok: true, data: { results } });
}

export default async function handler(req: Request): Promise<Response> {
  const bad = methodGuard(req, "POST");
  if (bad) return bad;
  if (!originAllowed(req)) {
    return fail("forbidden", "Request origin not allowed.");
  }

  const ctx = await authenticate(req);
  if (!ctx) return fail("unauthenticated", "Your session has expired. Please sign in again.");
  if (!csrfValid(req)) return fail("forbidden", "Invalid request token.");

  // Peek at the body first: a batch is charged one rate-limit unit per file,
  // so batching never raises how many links a user can obtain per minute.
  const body = await readJson<{
    action?: string;
    ownerType?: string;
    ownerId?: string;
    filename?: string;
    contentType?: string;
    size?: number;
    key?: string;
    items?: unknown;
  }>(req, 32768);
  if (!body) return fail("invalid_request", "Malformed request.");

  if (body.action === "presign-download-batch") return downloadBatch(ctx, body.items);

  const rl = await rateLimit(`storage:${ctx.userId}`, STORAGE_LIMIT);
  if (!rl.allowed) return fail("rate_limited", "Too many file operations. Please wait a moment.");

  const requestedAction = String(body.action ?? "");
  if (!["presign-upload", "presign-download", "delete"].includes(requestedAction)) {
    return fail("invalid_request", "Unsupported storage action.");
  }
  const action = requestedAction as "presign-upload" | "presign-download" | "delete";
  const ownerType = String(body.ownerType ?? "");
  if (!OWNER_TYPES.has(ownerType)) return fail("invalid_request", "Unsupported file category.");

  if ((action === "presign-download" || action === "delete") && typeof body.key !== "string") {
    return fail("invalid_request", "A storage key is required.");
  }

  if (action === "presign-upload") {
    const rule = RULES[ownerType];
    const size = Number(body.size ?? 0);
    const contentType = String(body.contentType ?? "");

    if (!Number.isFinite(size) || size <= 0 || size > rule.maxBytes) {
      return fail(
        "invalid_request",
        `Files here must be under ${Math.round(rule.maxBytes / (1024 * 1024))}MB.`
      );
    }
    if (!rule.mime.test(contentType)) {
      return fail("invalid_request", "That file type isn't allowed here.");
    }
    // The filename is echoed into a storage key and, later, a download header.
    // Strip anything that could traverse a path or inject a header.
    const safeName = String(body.filename ?? "file")
      .replace(/[^\w.\- ]+/g, "_")
      .slice(0, 120);
    body.filename = safeName || "file";
  }

  try {
    // Called with the user's own token, so the edge function's own ownership
    // checks (0014_file_storage.sql) still apply — this proxy adds a layer,
    // it doesn't replace one.
    const { ok, status, payload } = await callEdge(ctx.tokens.accessToken, { ...body, action });
    if (!ok) {
      console.error("[storage] upstream refused:", status, payload);
      // Pass through the edge function's own short reason for client errors (type/size/permission) and
      // for a missing-secrets misconfiguration, so the uploader sees why instead of a generic message.
      const reason = (payload as { error?: unknown } | null)?.error;
      const msg = typeof reason === "string" && reason.length < 160 && (status < 500 || /not configured/i.test(reason)) ? reason : null;
      return fail("upstream_error", msg ?? "The file service couldn't handle that request.");
    }
    return json({ ok: true, data: payload });
  } catch (e) {
    console.error("[storage] proxy failed:", e);
    return fail("upstream_error", "The file service is unavailable right now.");
  }
}
