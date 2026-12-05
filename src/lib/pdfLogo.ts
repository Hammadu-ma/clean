import { getDownloadUrl } from "./storage";

/** The school logo converted to a PNG data URL (jsPDF can't embed WebP). */
export interface PdfLogo { dataUrl: string; ratio: number }

interface LogoSettings {
  logos?: { key: string; name: string }[];
  activeLogoKey?: string;
  publicLogoKey?: string;
  publicLogoUrl?: string;
}

/** If the picture has an opaque near-white background (e.g. a JPG), make the part connected to the edges transparent. */
function knockOutWhiteBackground(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const isBg = (i: number) => d[i + 3] > 200 && d[i] > 235 && d[i + 1] > 235 && d[i + 2] > 235;
  const corners = [0, (w - 1) * 4, (h - 1) * w * 4, ((h - 1) * w + w - 1) * 4];
  if (!corners.every(isBg)) return;
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const k = y * w + x;
    if (seen[k] || !isBg(k * 4)) return;
    seen[k] = 1; stack.push(k);
  };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
  while (stack.length) {
    const k = stack.pop()!; d[k * 4 + 3] = 0;
    const x = k % w, y = (k - x) / w;
    push(x + 1, y); push(x - 1, y); push(x, y + 1); push(x, y - 1);
  }
  ctx.putImageData(img, 0, 0);
}

const cache = new Map<string, PdfLogo>();

async function toPng(src: string): Promise<PdfLogo> {
  const res = await fetch(src);
  if (!res.ok) throw new Error(`logo ${res.status}`);
  const blob = await res.blob();
  const bmp = await createImageBitmap(blob);
  const max = 640;
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  ctx.drawImage(bmp, 0, 0, w, h);
  knockOutWhiteBackground(ctx, w, h);
  return { dataUrl: canvas.toDataURL("image/png"), ratio: w / h };
}

/** Loads the admin-selected school logo (falls back to the bundled one). Never throws. */
export async function loadSchoolLogo(settings: LogoSettings): Promise<PdfLogo | null> {
  const active = settings.activeLogoKey || settings.logos?.[0]?.key;
  const cacheKey = active || "default";
  const hit = cache.get(cacheKey);
  if (hit) return hit;
  const sources: (() => Promise<string>)[] = [];
  if (active) {
    if (settings.publicLogoKey === active && settings.publicLogoUrl) sources.push(async () => settings.publicLogoUrl!);
    sources.push(() => getDownloadUrl("school_logo", "school-1", active));
  }
  sources.push(async () => "/logo-512.webp");
  for (const get of sources) {
    try {
      const logo = await toPng(await get());
      cache.set(cacheKey, logo);
      return logo;
    } catch { /* try next source */ }
  }
  return null;
}

/** Draws the logo (transparent PNG, no backing tile) fitted inside a size x size box at (x, y) mm. Returns false if no logo. */
export function drawLogoTile(doc: import("jspdf").jsPDF, logo: PdfLogo | null | undefined, x: number, y: number, size: number): boolean {
  if (!logo) return false;
  const w = logo.ratio >= 1 ? size : size * logo.ratio;
  const h = logo.ratio >= 1 ? size / logo.ratio : size;
  try { doc.addImage(logo.dataUrl, "PNG", x + (size - w) / 2, y + (size - h) / 2, w, h); } catch { return false; }
  return true;
}

/** Faint centred seal of the logo, once on every page of the document body. Call just before doc.save(). */
export function drawSealWatermark(doc: import("jspdf").jsPDF, logo: PdfLogo | null | undefined, opacity = 0.09) {
  if (!logo) return;
  const pages = doc.getNumberOfPages();
  const pw = doc.internal.pageSize.getWidth();
  const ph = doc.internal.pageSize.getHeight();
  const box = Math.min(pw, ph) * 0.55;
  const w = logo.ratio >= 1 ? box : box * logo.ratio;
  const h = logo.ratio >= 1 ? box / logo.ratio : box;
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    try {
      doc.saveGraphicsState();
      doc.setGState(new (doc as any).GState({ opacity }));
      doc.addImage(logo.dataUrl, "PNG", (pw - w) / 2, (ph - h) / 2 + 6, w, h);
      doc.restoreGraphicsState();
    } catch { /* watermark is cosmetic; never block the export */ }
  }
}
