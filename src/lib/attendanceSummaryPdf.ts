import type { PdfLogo } from "./pdfLogo";

/** Staff attendance summary PDF (A4 portrait, as many pages as the list needs).
 *  Pages are drawn on a canvas so the browser shapes Ethiopic text (jsPDF's built-in
 *  fonts can't) and then placed on A4 pages, the same approach as the timetable PDF.
 *  All wording and dates arrive already translated/formatted by the caller, so the
 *  PDF follows the app's language and calendar without this file knowing about either. */

export interface AttendanceSummaryRow {
  full_name: string;
  role: string;
  present: number;
  late: number;
  excused: number;
  absent: number;
  total_days: number;
  pct: number;
}

export interface AttendanceSummaryLabels {
  no: string; name: string; present: string; late: string; excused: string; absent: string; days: string;
  staff: string; schoolDays: string; average: string; page: string; generated: string;
}

export interface AttendanceSummaryMeta {
  schoolName: string;
  motto: string;
  logo: PdfLogo | null;
  title: string;
  periodText: string;
  generatedText: string;
  roleLabel: (role: string) => string;
  labels: AttendanceSummaryLabels;
}

const C = {
  pine: "#16352a", pine600: "#2c654c", pine100: "#dce9e0",
  gold: "#eeb73f", gold100: "#fdf1d6", gold700: "#9c690a",
  rust: "#a63f2f", rust100: "#f6e1dc",
  ink: "#1b2620", soft: "#5d6b62", mist: "#c9d2c6", paper: "#f3f5f0",
};
const FONT = `"Noto Sans Ethiopic","Noto Sans",Nyala,"Segoe UI",Roboto,Arial,sans-serif`;
const W = 210, H = 297, M = 12, PX = 8; // A4 portrait in mm, canvas pixels per mm
const GW = W - M * 2;
const HEAD_H = 8.5, ROW_H = 8.2;
const FIRST_TOP = 74, NEXT_TOP = 20, BOTTOM = H - 16;
// Column widths in mm (sum = GW)
const COLS = { no: 10, name: 66, present: 18, late: 18, excused: 18, absent: 18, days: 16, pct: 22 };

const perPage = (top: number) => Math.max(1, Math.floor((BOTTOM - top - HEAD_H) / ROW_H));

function paginate<T>(rows: T[]): T[][] {
  const pages: T[][] = [];
  let i = 0;
  const first = perPage(FIRST_TOP);
  pages.push(rows.slice(0, first));
  i = first;
  const next = perPage(NEXT_TOP);
  while (i < rows.length) { pages.push(rows.slice(i, i + next)); i += next; }
  return pages;
}

const pctStyle = (pct: number) =>
  pct >= 90 ? { fg: C.pine600, bg: C.pine100 } : pct >= 75 ? { fg: C.gold700, bg: C.gold100 } : { fg: C.rust, bg: C.rust100 };

interface Stats { staff: number; schoolDays: number; average: number }
function statsOf(rows: AttendanceSummaryRow[]): Stats {
  const n = rows.length;
  const avg = n ? rows.reduce((a, r) => a + (Number(r.pct) || 0), 0) / n : 0;
  return { staff: n, schoolDays: rows.reduce((m, r) => Math.max(m, Number(r.total_days) || 0), 0), average: Math.round(avg * 10) / 10 };
}

function renderPage(
  pageRows: AttendanceSummaryRow[], startIndex: number, pageNo: number, pageCount: number,
  stats: Stats, m: AttendanceSummaryMeta, logo: CanvasImageSource | null
): HTMLCanvasElement {
  const L = m.labels;
  const canvas = document.createElement("canvas");
  canvas.width = W * PX; canvas.height = H * PX;
  const g = canvas.getContext("2d")!;
  g.scale(PX, PX);
  g.textBaseline = "middle";

  const rect = (x: number, y: number, w: number, h: number, fill: string) => { g.fillStyle = fill; g.fillRect(x, y, w, h); };
  const pill = (x: number, y: number, w: number, h: number, fill: string) => {
    g.fillStyle = fill; g.beginPath();
    if (typeof g.roundRect === "function") g.roundRect(x, y, w, h, h / 2); else g.rect(x, y, w, h);
    g.fill();
  };
  const line = (x1: number, y1: number, x2: number, y2: number, color = C.mist, width = 0.25) => {
    g.strokeStyle = color; g.lineWidth = width; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
  };
  /** Text shrinks to fit maxW, so long names are never clipped. */
  const text = (str: string, x: number, y: number, size: number, o: { color?: string; bold?: boolean; align?: CanvasTextAlign; maxW?: number } = {}) => {
    const set = (px: number) => { g.font = `${o.bold ? 700 : 400} ${px}px ${FONT}`; };
    set(size);
    const width = g.measureText(str).width;
    if (o.maxW && width > o.maxW) set(size * (o.maxW / width));
    g.fillStyle = o.color ?? C.ink; g.textAlign = o.align ?? "center";
    g.fillText(str, x, y);
  };

  rect(0, 0, W, H, "#ffffff");

  let top: number;
  if (pageNo === 0) {
    // Letterhead
    if (logo && m.logo) {
      const w = m.logo.ratio >= 1 ? 22 : 22 * m.logo.ratio;
      g.drawImage(logo, M + (22 - w) / 2, 8, w, w / m.logo.ratio);
    }
    text(m.schoolName || "School", W / 2, 14, 7, { bold: true, color: C.pine, maxW: GW - 50 });
    if (m.motto) text(m.motto, W / 2, 21, 3.4, { color: C.soft, maxW: GW - 50 });
    line(M, 33, W - M, 33, C.pine, 0.8);
    line(M, 34.4, W - M, 34.4, C.gold, 0.5);
    text(m.title.toUpperCase(), W / 2, 42, 5, { bold: true, maxW: GW });
    text(m.periodText, W / 2, 49, 3.6, { color: C.soft, maxW: GW });

    // Headline numbers
    const gap = 4, bw = (GW - gap * 2) / 3, by = 54, bh = 15;
    const boxes: [string, string][] = [
      [String(stats.staff), L.staff],
      [String(stats.schoolDays), L.schoolDays],
      [`${stats.average}%`, L.average],
    ];
    boxes.forEach(([value, label], i) => {
      const x = M + (bw + gap) * i;
      rect(x, by, bw, bh, C.paper);
      rect(x, by, 1.2, bh, C.gold);
      text(value, x + bw / 2, by + 6, 6.4, { bold: true, color: C.pine, maxW: bw - 8 });
      text(label, x + bw / 2, by + 11.5, 2.8, { color: C.soft, maxW: bw - 8 });
    });
    top = FIRST_TOP;
  } else {
    // Running header on continuation pages
    text(m.schoolName || "School", M, 10, 3.8, { bold: true, color: C.pine, align: "left", maxW: GW * 0.55 });
    text(m.title, W - M, 10, 3, { color: C.soft, align: "right", maxW: GW * 0.45 });
    line(M, 14, W - M, 14, C.pine, 0.5);
    top = NEXT_TOP;
  }

  // Table header
  const xs: Record<keyof typeof COLS, number> = { no: 0, name: 0, present: 0, late: 0, excused: 0, absent: 0, days: 0, pct: 0 };
  let acc = M;
  (Object.keys(COLS) as (keyof typeof COLS)[]).forEach((k) => { xs[k] = acc; acc += COLS[k]; });
  const cx = (k: keyof typeof COLS) => xs[k] + COLS[k] / 2;

  rect(M, top, GW, HEAD_H, C.pine);
  const hy = top + HEAD_H / 2;
  text(L.no, cx("no"), hy, 3.1, { bold: true, color: "#ffffff", maxW: COLS.no - 2 });
  text(L.name, xs.name + 2, hy, 3.3, { bold: true, color: "#ffffff", align: "left", maxW: COLS.name - 4 });
  (["present", "late", "excused", "absent", "days"] as const).forEach((k) => text(L[k], cx(k), hy, 3.1, { bold: true, color: "#ffffff", maxW: COLS[k] - 2 }));
  text("%", cx("pct"), hy, 3.3, { bold: true, color: "#ffffff" });

  // Rows
  pageRows.forEach((r, i) => {
    const y = top + HEAD_H + ROW_H * i;
    if (i % 2) rect(M, y, GW, ROW_H, C.paper);
    const mid = y + ROW_H / 2;
    text(String(startIndex + i + 1), cx("no"), mid, 3, { color: C.soft });
    text(r.full_name, xs.name + 2, y + 3.1, 3.5, { bold: true, align: "left", maxW: COLS.name - 4 });
    text(m.roleLabel(r.role), xs.name + 2, y + 6.4, 2.6, { color: C.soft, align: "left", maxW: COLS.name - 4 });
    text(String(r.present), cx("present"), mid, 3.5);
    text(String(r.late), cx("late"), mid, 3.5);
    text(String(r.excused), cx("excused"), mid, 3.5);
    text(String(r.absent), cx("absent"), mid, 3.5, r.absent ? { bold: true, color: C.rust } : {});
    text(String(r.total_days), cx("days"), mid, 3.5);
    const pct = Number(r.pct) || 0, st = pctStyle(pct);
    pill(cx("pct") - 7.5, mid - 2.6, 15, 5.2, st.bg);
    text(`${pct}%`, cx("pct"), mid, 3.3, { bold: true, color: st.fg, maxW: 13 });
    line(M, y + ROW_H, M + GW, y + ROW_H);
  });
  line(M, top + HEAD_H + ROW_H * pageRows.length, M + GW, top + HEAD_H + ROW_H * pageRows.length, C.mist, 0.4);

  // Footer
  line(M, H - 12, W - M, H - 12, C.mist, 0.3);
  text(`${L.generated}: ${m.generatedText}`, M, H - 8, 2.6, { color: C.soft, align: "left", maxW: GW * 0.6 });
  text(`${L.page} ${pageNo + 1} / ${pageCount}`, W - M, H - 8, 2.6, { color: C.soft, align: "right" });

  return canvas;
}

/** Builds the PDF (a jsPDF document the caller can .save() or print). */
export async function buildAttendanceSummaryPdf(rows: AttendanceSummaryRow[], meta: AttendanceSummaryMeta) {
  const { jsPDF } = await import("jspdf");
  let logo: HTMLImageElement | null = null;
  if (meta.logo) {
    const img = new Image();
    img.src = meta.logo.dataUrl;
    try { await img.decode(); logo = img; } catch { /* export without logo */ }
  }
  await document.fonts?.ready;

  const chunks = paginate(rows);
  const stats = statsOf(rows);
  const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait", compress: true });
  let start = 0;
  chunks.forEach((chunk, i) => {
    if (i) doc.addPage();
    const canvas = renderPage(chunk, start, i, chunks.length, stats, meta, logo);
    doc.addImage(canvas.toDataURL("image/jpeg", 0.92), "JPEG", 0, 0, W, H);
    start += chunk.length;
  });
  return { doc, pageCount: chunks.length };
}
