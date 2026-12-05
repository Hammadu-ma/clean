/**
 * Reads a payment receipt photo/screenshot in the browser (tesseract.js, self-hosted under /ocr — no
 * receipt ever leaves the device) and pulls out the amount and the transaction reference.
 * Results are suggestions: the UI pre-fills the fields and the person confirms them.
 */
export interface ReceiptReading { amount?: number; reference?: string; text: string }

const NUM = /(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?![\d])/g;
const SKIP_LINE = /\b(fee|fees|charge|charges|vat|tax|commission|balance|service|duty|stamp)\b/i;
const MONEY_WORD = /\b(etb|birr|br)\b/i;
const LABEL = /(amount|total|paid|transferred|transfer|debited|sent|payment)/i;

export function parseReceiptText(raw: string): Omit<ReceiptReading, "text"> {
  const text = raw.replace(/[|]/g, "I").replace(/\u00a0/g, " ");
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  // amount: best-scoring number on a line that talks about money
  let best: { v: number; score: number } | null = null;
  for (const line of lines) {
    if (SKIP_LINE.test(line) && !/\btotal\b/i.test(line)) continue;
    const money = MONEY_WORD.test(line), label = LABEL.test(line);
    if (!money && !label) continue;
    for (const m of line.matchAll(NUM)) {
      const v = Number(m[1].replace(/,/g, "") + (m[2] ? "." + m[2] : ""));
      if (!(v > 0) || v > 100_000_000) continue;
      if (/^\d{9,}$/.test(m[1])) continue;                         // account / phone numbers
      const score = (money ? 3 : 0) + (label ? 3 : 0) + (m[2] ? 1 : 0) + (m[1].includes(",") ? 1 : 0);
      if (score < 3) continue;
      if (!best || score > best.score || (score === best.score && v > best.v)) best = { v, score };
    }
  }

  // reference: CBE "FT…" ids first, then anything labelled reference / transaction / receipt no.
  let reference: string | undefined;
  const ft = text.match(/\b(FT\d{2}[0-9A-Z]{6,})\b/);
  if (ft) reference = ft[1];
  if (!reference) {
    const re = /(?:reference|ref|transaction|trans|txn|trx|receipt|confirmation|invoice)\s*(?:no|number|id|code|#)?\s*[:#.\-]?\s*([A-Z0-9]{6,24})\b/gi;
    for (const m of text.matchAll(re)) {
      const c = m[1].toUpperCase();
      if (/\d/.test(c) && !/^(NUMBER|REFERENCE|TRANSACTION)$/.test(c)) { reference = c; break; }
    }
  }
  return { amount: best?.v, reference };
}

/** Shrinks / upscales to a size OCR likes and converts to a PNG blob. */
async function prepare(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("Couldn't read that image.")); i.src = url; });
    const long = Math.max(img.width, img.height);
    const scale = long > 2200 ? 2200 / long : long < 1100 ? Math.min(2, 1100 / long) : 1;
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    const ctx = c.getContext("2d"); if (!ctx) throw new Error("no canvas");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return await new Promise<Blob>((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error("no blob"))), "image/png"));
  } finally { URL.revokeObjectURL(url); }
}

export const canReadReceipt = (file: File) => /^image\/(jpeg|png|webp)$/.test(file.type);

export async function readReceipt(file: File): Promise<ReceiptReading> {
  const { createWorker } = await import("tesseract.js");
  const blob = await prepare(file);
  const worker = await createWorker("eng", 1, {
    workerPath: "/ocr/worker.min.js", corePath: "/ocr/core", langPath: "/ocr/lang",
    workerBlobURL: false, gzip: true,
  });
  try {
    const { data } = await worker.recognize(blob);
    return { text: data.text, ...parseReceiptText(data.text) };
  } finally { void worker.terminate(); }
}
