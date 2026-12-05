import type { PdfLogo } from "./pdfLogo";

/** Student list PDF (A4 portrait, as many pages as needed).
 *  Everything is real vector text and shapes, so it stays razor-sharp at any zoom and the
 *  text can be selected and searched. Fonts are embedded (IBM Plex Sans + Noto Sans Ethiopic),
 *  so Amharic names are real text too. Wording arrives already translated from the caller. */

export interface StudentsPdfRow {
  regId: string;
  name: string;
  gender: string;
  placement: string;
  roll: string;
  dob: string;
  phone: string;
}

export interface StudentsPdfLabels {
  no: string; student: string; gender: string; placement: string; roll: string; dob: string; guardianPhone: string;
  total: string; boys: string; girls: string; page: string; generated: string; male: string; female: string;
}

export interface StudentsPdfMeta {
  schoolName: string;
  motto: string;
  logo: PdfLogo | null;
  title: string;
  subtitle: string;
  generatedText: string;
  labels: StudentsPdfLabels;
}

import type { jsPDF as JsPDF } from "jspdf";
import { addSchoolFonts } from "./purchaseSlipPdf";
import { pdfDraw } from "./pdfDraw";

const C = {
  pine: "#16352a", pine600: "#2c654c", pine100: "#dce9e0",
  gold: "#eeb73f",
  rose: "#a8386b", rose100: "#f8e3ed",
  ink: "#1b2620", soft: "#5d6b62", mist: "#c9d2c6", paper: "#f3f5f0",
};
const W = 210, H = 297, M = 12;
const GW = W - M * 2;
const HEAD_H = 8.5, ROW_H = 8.6;
const FIRST_TOP = 74, NEXT_TOP = 20, BOTTOM = H - 16;
const COLS = { no: 10, student: 62, gender: 18, placement: 30, roll: 14, dob: 26, phone: 26 };
type ColKey = keyof typeof COLS;

const perPage = (top: number) => Math.max(1, Math.floor((BOTTOM - top - HEAD_H) / ROW_H));

function paginate<T>(rows: T[]): T[][] {
  const first = perPage(FIRST_TOP), next = perPage(NEXT_TOP);
  const pages: T[][] = [rows.slice(0, first)];
  for (let i = first; i < rows.length; i += next) pages.push(rows.slice(i, i + next));
  return pages;
}

function renderPage(
  doc: JsPDF, pageRows: StudentsPdfRow[], startIndex: number, pageNo: number, pageCount: number,
  stats: { total: number; boys: number; girls: number }, m: StudentsPdfMeta,
) {
  const L = m.labels;
  const d = pdfDraw(doc);
  const { rect, pill, text } = d;
  const line = (x1: number, y1: number, x2: number, y2: number, color = C.mist, width = 0.25) => d.line(x1, y1, x2, y2, color, width);

  let top: number;
  if (pageNo === 0) {
    rect(0, 0, W, 3, C.pine);
    rect(0, 3, W, 0.8, C.gold);
    if (m.logo) {
      const w = m.logo.ratio >= 1 ? 22 : 22 * m.logo.ratio;
      d.image(m.logo.dataUrl, M + (22 - w) / 2, 9, w, w / m.logo.ratio);
    }
    text(m.schoolName || "School", W / 2, 15, 7, { bold: true, color: C.pine, maxW: GW - 50 });
    if (m.motto) text(m.motto, W / 2, 22, 3.4, { color: C.soft, maxW: GW - 50 });
    line(M, 34, W - M, 34, C.pine, 0.8);
    line(M, 35.4, W - M, 35.4, C.gold, 0.5);
    text(m.title.toUpperCase(), W / 2, 43, 5, { bold: true, maxW: GW });
    text(m.subtitle, W / 2, 50, 3.6, { color: C.soft, maxW: GW });

    const gap = 4, bw = (GW - gap * 2) / 3, by = 55, bh = 15;
    const boxes: [string, string, string][] = [
      [String(stats.total), L.total, C.gold],
      [String(stats.boys), L.boys, C.pine600],
      [String(stats.girls), L.girls, C.rose],
    ];
    boxes.forEach(([value, label, accent], i) => {
      const x = M + (bw + gap) * i;
      rect(x, by, bw, bh, C.paper);
      rect(x, by, 1.2, bh, accent);
      text(value, x + bw / 2, by + 6, 6.4, { bold: true, color: C.pine, maxW: bw - 8 });
      text(label, x + bw / 2, by + 11.5, 2.8, { color: C.soft, maxW: bw - 8 });
    });
    top = FIRST_TOP;
  } else {
    text(m.schoolName || "School", M, 10, 3.8, { bold: true, color: C.pine, align: "left", maxW: GW * 0.55 });
    text(m.title, W - M, 10, 3, { color: C.soft, align: "right", maxW: GW * 0.45 });
    line(M, 14, W - M, 14, C.pine, 0.5);
    top = NEXT_TOP;
  }

  const xs = {} as Record<ColKey, number>;
  let acc = M;
  (Object.keys(COLS) as ColKey[]).forEach((k) => { xs[k] = acc; acc += COLS[k]; });
  const cx = (k: ColKey) => xs[k] + COLS[k] / 2;

  rect(M, top, GW, HEAD_H, C.pine);
  const hy = top + HEAD_H / 2;
  const hd = { bold: true, color: "#ffffff" };
  text(L.no, cx("no"), hy, 3.1, { ...hd, maxW: COLS.no - 2 });
  text(L.student, xs.student + 2, hy, 3.3, { ...hd, align: "left", maxW: COLS.student - 4 });
  (["gender", "placement", "roll", "dob", "phone"] as const).forEach((k) =>
    text(k === "phone" ? L.guardianPhone : L[k], cx(k), hy, 3.1, { ...hd, maxW: COLS[k] - 2 }));

  pageRows.forEach((r, i) => {
    const y = top + HEAD_H + ROW_H * i;
    if (i % 2) rect(M, y, GW, ROW_H, C.paper);
    const mid = y + ROW_H / 2;
    text(String(startIndex + i + 1), cx("no"), mid, 3, { color: C.soft });
    text(r.name, xs.student + 2, y + 3.2, 3.5, { bold: true, align: "left", maxW: COLS.student - 4 });
    text(r.regId, xs.student + 2, y + 6.5, 2.6, { color: C.soft, align: "left", maxW: COLS.student - 4 });
    const female = r.gender === "Female";
    pill(cx("gender") - 6.5, mid - 2.5, 13, 5, female ? C.rose100 : C.pine100);
    text(female ? L.female : L.male, cx("gender"), mid, 2.9, { bold: true, color: female ? C.rose : C.pine600, maxW: 11.5 });
    text(r.placement, cx("placement"), mid, 3.2, { maxW: COLS.placement - 3 });
    text(r.roll, cx("roll"), mid, 3.2, { color: C.soft });
    text(r.dob, cx("dob"), mid, 3, { maxW: COLS.dob - 2 });
    text(r.phone, cx("phone"), mid, 3, { maxW: COLS.phone - 2 });
    line(M, y + ROW_H, M + GW, y + ROW_H);
  });
  const end = top + HEAD_H + ROW_H * pageRows.length;
  line(M, end, M + GW, end, C.pine, 0.4);

  line(M, H - 12, W - M, H - 12, C.mist, 0.3);
  text(`${L.generated}: ${m.generatedText}`, M, H - 8, 2.6, { color: C.soft, align: "left", maxW: GW * 0.6 });
  text(`${L.page} ${pageNo + 1} / ${pageCount}`, W - M, H - 8, 2.6, { color: C.soft, align: "right" });
  rect(0, H - 1.2, W, 1.2, C.pine);
}

/** Builds the PDF (a jsPDF document the caller can .save() or print). */
export async function buildStudentsPdf(rows: StudentsPdfRow[], meta: StudentsPdfMeta) {
  const { jsPDF } = await import("jspdf");

  const chunks = paginate(rows);
  const girls = rows.filter((r) => r.gender === "Female").length;
  const stats = { total: rows.length, girls, boys: rows.length - girls };
  const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait", compress: true });
  await addSchoolFonts(doc, [
    meta.schoolName, meta.motto, meta.title, meta.subtitle, ...Object.values(meta.labels),
    ...rows.flatMap((r) => [r.name, r.placement, r.dob, r.regId]),
  ]);
  doc.setProperties({ title: `${meta.schoolName} - ${meta.title}`, subject: meta.subtitle });
  let start = 0;
  chunks.forEach((chunk, i) => {
    if (i) doc.addPage();
    renderPage(doc, chunk, start, i, chunks.length, stats, meta);
    start += chunk.length;
  });
  return { doc, pageCount: chunks.length };
}
