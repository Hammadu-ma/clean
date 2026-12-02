/**
 * Object storage client — Cloudflare R2 via the `r2-storage` Supabase Edge
 * Function (see supabase/functions/r2-storage). The browser never holds an
 * R2 credential: it asks the edge function for a short-lived presigned URL,
 * then talks to R2 directly for the actual PUT/GET.
 *
 * `ownerType` is a generic tag ("student_photo", "student_document", …) that
 * both the edge function and the `file_objects` RLS policies use to decide
 * who can touch a given key — see supabase/migrations/0014_file_storage.sql.
 * Add a new owner type there (one `case` branch) before using it here.
 */
import { useEffect, useState } from "react";
import { compressForUpload } from "./imageCompress";
import { isSupabaseConfigured, supabase } from "./supabase";
import { callWrite } from "./http";
import { cacheDeleteUrl, cacheGetUrl, cacheSetUrl } from "./urlCache";

export type FileOwnerType = "student_photo" | "student_document" | "fee_receipt" | "school_logo" | "staff_photo";

/** True once R2 uploads are actually wired up (needs the Supabase project + edge function). */
export const isStorageConfigured = isSupabaseConfigured;

interface UploadResult { url: string; key: string; method: "PUT" }
interface DownloadResult { url: string }

async function invokeStorage<T>(body: Record<string, unknown>): Promise<T> {
  if (!supabase) throw new Error("File storage needs a connected Supabase project.");
  const { data, error } = await supabase.functions.invoke("r2-storage", { body });
  if (error) throw new Error(error.message ?? "Storage request failed.");
  if (data && typeof data === "object" && "error" in data) throw new Error(String((data as any).error));
  return data as T;
}

/** Uploads a file to R2 and records it in `file_objects`. Returns the storage key. */
export async function uploadFile(opts: {
  file: File;
  ownerType: FileOwnerType;
  ownerId: string;
  kind?: string;
}): Promise<{ key: string; fileId: string | null }> {
  const { ownerType, ownerId, kind } = opts;
  if (!supabase) throw new Error("File storage needs a connected Supabase project.");
  // Gentle client-side compression (photos/receipts/document images only; falls back to the original).
  const file = await compressForUpload(opts.file, ownerType);

  const { url, key } = await invokeStorage<UploadResult>({
    action: "presign-upload",
    ownerType,
    ownerId,
    filename: file.name,
    contentType: file.type || "application/octet-stream",
    size: file.size,
  });

  const put = await fetch(url, {
    method: "PUT",
    headers: { "content-type": file.type || "application/octet-stream" },
    body: file,
  });
  if (!put.ok) throw new Error(`Upload to storage failed (${put.status}).`);

  // Metadata is recorded through a named API operation rather than a direct
  // table insert. The server re-derives `uploaded_by` from the session instead
  // of accepting it from the client, and re-checks that this user may touch
  // this student at all — the old version trusted both.
  const registered = await callWrite<{ fileId: string | null; key: string }>("register_file", {
    p_owner_type: ownerType,
    p_owner_id: ownerId,
    p_storage_key: key,
    p_original_name: file.name,
    p_mime_type: file.type || null,
    p_size_bytes: file.size,
    p_kind: kind ?? null,
  });

  return { key, fileId: registered?.fileId ?? null };
}

/** Returns a short-lived signed GET URL for a stored object. */
// Signed URLs are cached (memory + sessionStorage, see urlCache.ts) until just
// before they expire, shared between in-flight requests, and presigned at most
// 4 at a time, so a screen with hundreds of avatars costs one request per
// photo per hour instead of one per render.
const urlInflight = new Map<string, Promise<string>>();
let activePresigns = 0;
const presignWaiters: Array<() => void> = [];

async function presignSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activePresigns >= 4) await new Promise<void>((r) => presignWaiters.push(r));
  activePresigns++;
  try { return await fn(); } finally { activePresigns--; presignWaiters.shift()?.(); }
}

const downloadKey = (ownerType: string, ownerId: string, key: string) => `${ownerType}:${ownerId}:${key}`;

/** Cached URL if we already have a live one, else undefined (no network). */
export function peekDownloadUrl(ownerType: FileOwnerType, ownerId: string | undefined, key: string | undefined): string | undefined {
  if (!ownerId || !key) return undefined;
  return cacheGetUrl(downloadKey(ownerType, ownerId, key));
}

export async function getDownloadUrl(ownerType: FileOwnerType, ownerId: string, key: string): Promise<string> {
  const ck = downloadKey(ownerType, ownerId, key);
  const hit = cacheGetUrl(ck);
  if (hit) return hit;
  const pending = urlInflight.get(ck);
  if (pending) return pending;
  const p = presignSlot(() => invokeStorage<DownloadResult>({ action: "presign-download", ownerType, ownerId, key }))
    .then(({ url }) => { cacheSetUrl(ck, url); return url; })
    .finally(() => { urlInflight.delete(ck); });
  urlInflight.set(ck, p);
  return p;
}

/** Same as getDownloadUrl, but inlined as a data: URL (handy for jsPDF / <img> without a visible network flash). */
export async function getDownloadDataUrl(ownerType: FileOwnerType, ownerId: string, key: string): Promise<string> {
  const url = await getDownloadUrl(ownerType, ownerId, key);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Couldn't fetch file (${res.status}).`);
  const blob = await res.blob();
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Couldn't read file."));
    reader.readAsDataURL(blob);
  });
}

/** Deletes the R2 object and its `file_objects` row. `fileId` is optional (only needed if you have it handy). */
export async function deleteFile(ownerType: FileOwnerType, ownerId: string, key: string, fileId?: string | null) {
  await invokeStorage({ action: "delete", ownerType, ownerId, key });
  cacheDeleteUrl(downloadKey(ownerType, ownerId, key));
  // Key, not id: the storage key is what both sides agree on, and it spares
  // every caller from having to carry a file id around just to delete.
  void fileId;
  await callWrite("unregister_file", { p_storage_key: key });
}

/** Clears a fee receipt from the school's receipt register after the R2 object is removed.
 * The payment request and its audit trail remain intact; only the receipt file reference is cleared. */
export async function clearFeeReceipt(requestId: string, ownerId: string, key: string) {
  await deleteFile("fee_receipt", ownerId, key);
  await callWrite("clear_fee_receipt", { p_request_id: requestId });
}

/**
 * Resolves a stored value to something an <img src> can use directly.
 *  - undefined/empty            -> undefined (caller shows a placeholder)
 *  - "data:" / "blob:" / "http" -> returned as-is (legacy inline photo, or a local
 *                                  object-URL preview set while an upload is in flight)
 *  - anything else              -> treated as an R2 key and resolved to a signed URL
 */
export function useSignedUrl(ownerType: FileOwnerType, ownerId: string | undefined, value: string | undefined) {
  const [url, setUrl] = useState<string | undefined>(
    value && /^(data:|blob:|https?:)/.test(value) ? value : peekDownloadUrl(ownerType, ownerId, value),
  );

  useEffect(() => {
    if (!value) { setUrl(undefined); return; }
    if (/^(data:|blob:|https?:)/.test(value)) { setUrl(value); return; }
    if (!ownerId) { setUrl(undefined); return; }

    const cached = peekDownloadUrl(ownerType, ownerId, value);
    if (cached) { setUrl(cached); return; }

    let cancelled = false;
    getDownloadUrl(ownerType, ownerId, value)
      .then((u) => { if (!cancelled) setUrl(u); })
      .catch(() => { if (!cancelled) setUrl(undefined); });
    return () => { cancelled = true; };
  }, [ownerType, ownerId, value]);

  return url;
}
