import type { jsPDF } from "jspdf";
import { pickPdfFont } from "./purchaseSlipPdf";

/** Tiny vector drawing kit shared by the school PDFs. Everything is real PDF text and shapes
 *  (sharp at any zoom, selectable, searchable) in embedded fonts: IBM Plex Sans for Latin and
 *  Noto Sans Ethiopic for Amharic. Sizes and coordinates are in mm; text `y` is its vertical centre. */

export const PT = 72 / 25.4; // font sizes are given in mm, jsPDF wants points

export interface DrawTextOpts { color?: string; bold?: boolean; align?: "left" | "center" | "right"; maxW?: number }
export interface Draw {
  rect(x: number, y: number, w: number, h: number, fill: string): void;
  pill(x: number, y: number, w: number, h: number, fill: string): void;
  line(x1: number, y1: number, x2: number, y2: number, color?: string, width?: number): void;
  text(str: string, x: number, y: number, size: number, o?: DrawTextOpts): void;
  /** A raster picture (logo). Failure to embed is swallowed so a PDF never fails over a logo. */
  image(dataUrl: string, x: number, y: number, w: number, h: number): void;
}

/** "#rrggbb" for hex or hsl(h, s%, l%) strings (jsPDF only understands hex). */
export function toHex(c: string): string {
  const m = /^hsl\(\s*([\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*\)$/i.exec(c.trim());
  if (!m) return c;
  const h = Number(m[1]), s = Number(m[2]) / 100, l = Number(m[3]) / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))));
  return `#${[f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

export function pdfDraw(doc: jsPDF): Draw {
  return {
    rect: (x, y, w, h, fill) => { doc.setFillColor(toHex(fill)); doc.rect(x, y, w, h, "F"); },
    pill: (x, y, w, h, fill) => { doc.setFillColor(toHex(fill)); doc.roundedRect(x, y, w, h, h / 2, h / 2, "F"); },
    line: (x1, y1, x2, y2, color = "#c9d2c6", width = 0.25) => { doc.setDrawColor(toHex(color)); doc.setLineWidth(width); doc.line(x1, y1, x2, y2); },
    text: (raw, x, y, size, o = {}) => {
      const str = String(raw ?? "");
      if (!str) return;
      doc.setFont(pickPdfFont(str, o.bold ? 700 : 400), "normal");
      let pt = size * PT;
      doc.setFontSize(pt);
      const w = doc.getTextWidth(str);
      if (o.maxW && w > o.maxW) { pt *= o.maxW / w; doc.setFontSize(pt); }
      doc.setTextColor(toHex(o.color ?? "#1b2620"));
      doc.text(str, x, y, { align: o.align ?? "center", baseline: "middle" });
    },
    image: (dataUrl, x, y, w, h) => { try { doc.addImage(dataUrl, "PNG", x, y, w, h); } catch { /* export without logo */ } },
  };
}

/** A Draw that draws nothing and records the strings, so the fonts a document needs can be embedded first. */
export function collectTexts(into: string[]): Draw {
  return { rect() {}, pill() {}, line() {}, image() {}, text: (s) => { into.push(String(s ?? "")); } };
}
