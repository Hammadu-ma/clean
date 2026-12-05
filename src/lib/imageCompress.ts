/**
 * Gentle, upload-time image compression (runs in the browser, before the file
 * is sent to storage). Goals: smaller files → faster lists, less storage, with
 * no visible quality loss at the sizes the app displays.
 *
 * Safety rules:
 *  • Only JPEG / PNG / WebP are touched. PDFs, GIF, SVG, HEIC and anything the
 *    browser can't decode are uploaded exactly as chosen.
 *  • School logos are never touched (transparency + sharp edges matter).
 *  • Small files are skipped, nothing is ever up-scaled, and if the result is
 *    not at least 10% smaller the ORIGINAL file is uploaded instead.
 *  • Any error at all → the original file is uploaded. Compression can never
 *    block an upload.
 *  • Receipts and documents get higher quality / size than photos so printed
 *    text and numbers stay readable.
 */
export interface CompressProfile {
  /** Longest side in pixels after resizing (never enlarged). */
  maxEdge: number;
  /** JPEG quality 0–1. */
  quality: number;
  /** Files at or below this size are left alone. */
  skipUnderBytes: number;
}

export const COMPRESS_PROFILES: Record<string, CompressProfile | undefined> = {
  student_photo: { maxEdge: 1024, quality: 0.85, skipUnderBytes: 120 * 1024 },
  staff_photo: { maxEdge: 1024, quality: 0.85, skipUnderBytes: 120 * 1024 },
  fee_receipt: { maxEdge: 1800, quality: 0.9, skipUnderBytes: 250 * 1024 },
  student_document: { maxEdge: 2000, quality: 0.9, skipUnderBytes: 300 * 1024 },
  school_logo: undefined,
};

const SUPPORTED = new Set(["image/jpeg", "image/png", "image/webp"]);
const PHOTO_OWNERS = new Set(["student_photo", "staff_photo"]);

/** Some phones/browsers give an empty or odd MIME type (HEIC, camera apps). Fall back to the extension. */
export function effectiveImageType(file: File): string {
  if (SUPPORTED.has(file.type)) return file.type;
  const ext = file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  return file.type;
}

/** Size to fit inside maxEdge on the longest side, preserving aspect ratio, never enlarging. */
export function fitWithin(w: number, h: number, maxEdge: number): { width: number; height: number } {
  const longest = Math.max(w, h);
  if (longest <= maxEdge) return { width: w, height: h };
  const scale = maxEdge / longest;
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

async function decode(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === "function") {
    // "from-image" applies the EXIF rotation so phone photos aren't saved sideways.
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
    return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("decode failed"));
      el.src = url;
    });
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => {} };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Returns the compressed file, or the original when compression isn't appropriate or doesn't help. */
export async function compressForUpload(file: File, ownerType: string): Promise<File> {
  try {
    const profile = COMPRESS_PROFILES[ownerType];
    if (!profile) return file;
    // Profile photos must end up as JPEG/PNG/WebP (the server rejects anything else, e.g. iPhone HEIC),
    // so those are always re-encoded when the type isn't already acceptable.
    const mustConvert = PHOTO_OWNERS.has(ownerType) && !SUPPORTED.has(file.type);
    if (!mustConvert && (!SUPPORTED.has(file.type) || file.size <= profile.skipUnderBytes)) return file;
    if (typeof document === "undefined") return file;

    const img = await decode(file);
    try {
      if (!img.width || !img.height) return file;
      const { width, height } = fitWithin(img.width, img.height, profile.maxEdge);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return file;
      ctx.fillStyle = "#ffffff"; // transparent PNG areas become white, not black
      ctx.fillRect(0, 0, width, height);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img.source, 0, 0, width, height);

      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", profile.quality));
      if (!blob || (!mustConvert && blob.size > file.size * 0.9)) return file; // not worth it → keep the original
      const base = file.name.replace(/\.[^./\\]+$/, "") || "upload";
      return new File([blob], `${base}.jpg`, { type: "image/jpeg", lastModified: Date.now() });
    } finally {
      img.close();
    }
  } catch {
    return file;
  }
}
