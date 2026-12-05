import type { jsPDF as JsPDF } from "jspdf";
import type { PdfLogo } from "./pdfLogo";
import { addSchoolFonts, pickPdfFont } from "./purchaseSlipPdf";
import { PT, pdfDraw } from "./pdfDraw";

/** Generic list PDF in the same look as the student list (studentsPdf.ts): school header, stat boxes,
 *  zebra table, page footer. Real vector text with embedded fonts (Amharic works). Used by payroll
 *  and families; wording arrives already translated from the caller. */

export interface TableCol {
  key: string;
  label: string;
  /** Relative width; columns are scaled to fill the page. */
  w: number;
  align?: "left" | "center" | "right";
  bold?: boolean;
  /** Optional second, smaller line under the value (read from this key of the row). */
  subKey?: string;
  /** Wrap the value onto up to this many lines instead of shrinking it. */
  wrap?: number;
}
export type TableRowData = Record<string, string>;
export interface TableStat { value: string; label: string; accent?: "gold" | "pine" | "rose" }
export interface TablePdfMeta {
  schoolName: string;
  motto: string;
  logo: PdfLogo | null;
  title: string;
  subtitle: string;
  generatedText: string;
  pageLabel: string;
  generatedLabel: string;
  numberLabel?: string;
  orientation?: "portrait" | "landscape";
}

const C = {
  pine: "#16352a", pine600: "#2c654c", gold: "#eeb73f", rose: "#a8386b",
  ink: "#1b2620", soft: "#5d6b62", mist: "#c9d2c6", paper: "#f3f5f0",
};
const ACCENT = { gold: C.gold, pine: C.pine600, rose: C.rose };

export async function buildTablePdf(
  columns: TableCol[],
  rows: TableRowData[],
  opts: { meta: TablePdfMeta; stats?: TableStat[]; totalRow?: TableRowData },
) {
  const { meta, stats = [], totalRow } = opts;
  const { jsPDF } = await import("jspdf");
  const landscape = meta.orientation === "landscape";
  const W = landscape ? 297 : 210, H = landscape ? 210 : 297, M = 12;
  const GW = W - M * 2;
  const HEAD_H = 8.5, NO_W = 10;
  const maxWrap = Math.max(1, ...columns.map((c) => c.wrap ?? 1));
  const hasSub = columns.some((c) => c.subKey);
  const ROW_H = Math.max(8.6, maxWrap > 1 ? maxWrap * 3.7 + 2.6 : hasSub ? 8.6 : 8.6);
  const FIRST_TOP = stats.length ? 74 : 58, NEXT_TOP = 20, BOTTOM = H - 16;

  const doc: JsPDF = new jsPDF({ unit: "mm", format: "a4", orientation: landscape ? "landscape" : "portrait", compress: true });
  const allRows = totalRow ? [...rows, totalRow] : rows;
  await addSchoolFonts(doc, [
    meta.schoolName, meta.motto, meta.title, meta.subtitle, meta.pageLabel, meta.generatedLabel, meta.numberLabel ?? "#",
    ...columns.map((c) => c.label),
    ...stats.flatMap((s) => [s.value, s.label]),
    ...allRows.flatMap((r) => columns.flatMap((c) => [r[c.key] ?? "", c.subKey ? r[c.subKey] ?? "" : ""])),
  ]);
  doc.setProperties({ title: `${meta.schoolName} - ${meta.title}`, subject: meta.subtitle });

  // Column geometry: a fixed "#" column plus the rest scaled to fill the page width.
  const totalW = columns.reduce((s, c) => s + c.w, 0);
  const colW = columns.map((c) => (c.w / totalW) * (GW - NO_W));
  const xs: number[] = [];
  let acc = M + NO_W;
  colW.forEach((w) => { xs.push(acc); acc += w; });

  const perPage = (top: number) => Math.max(1, Math.floor((BOTTOM - top - HEAD_H) / ROW_H));
  const first = perPage(FIRST_TOP), next = perPage(NEXT_TOP);
  const pages: TableRowData[][] = [allRows.slice(0, first)];
  for (let i = first; i < allRows.length; i += next) pages.push(allRows.slice(i, i + next));

  const d = pdfDraw(doc);
  const { rect, text } = d;
  const line = (x1: number, y1: number, x2: number, y2: number, color = C.mist, width = 0.25) => d.line(x1, y1, x2, y2, color, width);

  /** Wraps `str` into at most `max` lines that fit `maxW` mm at `size` mm type. */
  const wrapLines = (str: string, size: number, maxW: number, max: number): string[] => {
    doc.setFont(pickPdfFont(str, 400), "normal");
    doc.setFontSize(size * PT);
    const lines = (doc.splitTextToSize(str, maxW) as string[]).filter(Boolean);
    if (lines.length <= max) return lines;
    const cut = lines.slice(0, max);
    cut[max - 1] = `${cut[max - 1].replace(/[\s,;]+$/, "").slice(0, Math.max(0, cut[max - 1].length - 2))}…`;
    return cut;
  };

  let start = 0;
  pages.forEach((pageRows, pageNo) => {
    if (pageNo) doc.addPage();
    let top: number;
    if (pageNo === 0) {
      rect(0, 0, W, 3, C.pine);
      rect(0, 3, W, 0.8, C.gold);
      if (meta.logo) {
        const w = meta.logo.ratio >= 1 ? 22 : 22 * meta.logo.ratio;
        d.image(meta.logo.dataUrl, M + (22 - w) / 2, 9, w, w / meta.logo.ratio);
      }
      text(meta.schoolName || "School", W / 2, 15, 7, { bold: true, color: C.pine, maxW: GW - 50 });
      if (meta.motto) text(meta.motto, W / 2, 22, 3.4, { color: C.soft, maxW: GW - 50 });
      line(M, 34, W - M, 34, C.pine, 0.8);
      line(M, 35.4, W - M, 35.4, C.gold, 0.5);
      text(meta.title.toUpperCase(), W / 2, 43, 5, { bold: true, maxW: GW });
      text(meta.subtitle, W / 2, 50, 3.6, { color: C.soft, maxW: GW });
      if (stats.length) {
        const gap = 4, bw = (GW - gap * (stats.length - 1)) / stats.length, by = 55, bh = 15;
        stats.forEach((s, i) => {
          const x = M + (bw + gap) * i;
          rect(x, by, bw, bh, C.paper);
          rect(x, by, 1.2, bh, ACCENT[s.accent ?? "gold"]);
          text(s.value, x + bw / 2, by + 6, 6.4, { bold: true, color: C.pine, maxW: bw - 8 });
          text(s.label, x + bw / 2, by + 11.5, 2.8, { color: C.soft, maxW: bw - 8 });
        });
      }
      top = FIRST_TOP;
    } else {
      text(meta.schoolName || "School", M, 10, 3.8, { bold: true, color: C.pine, align: "left", maxW: GW * 0.55 });
      text(meta.title, W - M, 10, 3, { color: C.soft, align: "right", maxW: GW * 0.45 });
      line(M, 14, W - M, 14, C.pine, 0.5);
      top = NEXT_TOP;
    }

    // Header row
    rect(M, top, GW, HEAD_H, C.pine);
    const hy = top + HEAD_H / 2;
    const hd = { bold: true, color: "#ffffff" };
    text(meta.numberLabel ?? "#", M + NO_W / 2, hy, 3.1, { ...hd, maxW: NO_W - 2 });
    columns.forEach((c, i) => {
      const al = c.align ?? "center";
      const x = al === "left" ? xs[i] + 2 : al === "right" ? xs[i] + colW[i] - 2 : xs[i] + colW[i] / 2;
      text(c.label, x, hy, 3.1, { ...hd, align: al, maxW: colW[i] - 4 });
    });

    // Body rows
    pageRows.forEach((r, i) => {
      const y = top + HEAD_H + ROW_H * i;
      const isTotal = !!totalRow && r === totalRow;
      if (isTotal) rect(M, y, GW, ROW_H, C.paper);
      else if (i % 2) rect(M, y, GW, ROW_H, C.paper);
      const mid = y + ROW_H / 2;
      if (!isTotal) text(String(start + i + 1), M + NO_W / 2, mid, 3, { color: C.soft });
      columns.forEach((c, ci) => {
        const val = r[c.key] ?? "";
        const sub = c.subKey ? r[c.subKey] ?? "" : "";
        const al = c.align ?? "center";
        const x = al === "left" ? xs[ci] + 2 : al === "right" ? xs[ci] + colW[ci] - 2 : xs[ci] + colW[ci] / 2;
        const mw = colW[ci] - 4;
        const bold = isTotal || c.bold;
        if (c.wrap && c.wrap > 1 && val) {
          const ls = wrapLines(val, 3.1, mw, c.wrap);
          const lh = 3.7, y0 = mid - ((ls.length - 1) * lh) / 2;
          ls.forEach((ln, li) => text(ln, x, y0 + li * lh, 3.1, { align: al, maxW: mw, bold }));
        } else if (sub) {
          text(val, x, y + 3.2, 3.5, { bold: true, align: al, maxW: mw });
          text(sub, x, y + 6.5, 2.6, { color: C.soft, align: al, maxW: mw });
        } else {
          text(val, x, mid, 3.2, { align: al, maxW: mw, bold });
        }
      });
      line(M, y + ROW_H, M + GW, y + ROW_H, isTotal ? C.pine : C.mist, isTotal ? 0.4 : 0.25);
    });
    const end = top + HEAD_H + ROW_H * pageRows.length;
    line(M, end, M + GW, end, C.pine, 0.4);

    line(M, H - 12, W - M, H - 12, C.mist, 0.3);
    text(`${meta.generatedLabel}: ${meta.generatedText}`, M, H - 8, 2.6, { color: C.soft, align: "left", maxW: GW * 0.6 });
    text(`${meta.pageLabel} ${pageNo + 1} / ${pages.length}`, W - M, H - 8, 2.6, { color: C.soft, align: "right" });
    rect(0, H - 1.2, W, 1.2, C.pine);
    start += pageRows.length - (totalRow && pageRows.includes(totalRow) ? 1 : 0);
  });

  return { doc, pageCount: pages.length };
}
