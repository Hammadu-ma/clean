import { getDownloadUrl } from "./storage";

/** The school logo converted to a PNG data URL (jsPDF can't embed WebP). */
export interface PdfLogo { dataUrl: string; ratio: number }

interface LogoSettings {
  logos?: { key: string; name: string }[];
  activeLogoKey?: string;
  publicLogoKey?: string;
  publicLogoUrl?: string;
}

const cache = new Map<string, PdfLogo>();

async function toPng(src: string): Promise<PdfLogo> {
  const res = await fetch(src);
  if (!res.ok) throw new Error(`logo ${res.status}`);
  const blob = await res.blob();
  const bmp = await createImageBitmap(blob);
  const max = 320;
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  ctx.drawImage(bmp, 0, 0, w, h);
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

/** Draws the logo inside a white rounded tile at (x, y) with side `size` mm. Returns false if no logo. */
export function drawLogoTile(doc: import("jspdf").jsPDF, logo: PdfLogo | null | undefined, x: number, y: number, size: number): boolean {
  if (!logo) return false;
  doc.setFillColor(255, 255, 255);
  doc.roundedRect(x, y, size, size, size * 0.12, size * 0.12, "F");
  const pad = size * 0.08;
  const box = size - pad * 2;
  const w = logo.ratio >= 1 ? box : box * logo.ratio;
  const h = logo.ratio >= 1 ? box / logo.ratio : box;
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
