import type { jsPDF } from "jspdf";
import { drawLogoTile, drawSealWatermark, type PdfLogo } from "./pdfLogo";

/* Certificate-style report card. Pure drawing code: the caller prepares the
   data (see buildReportCardPdf in pages/academics.tsx), this file only lays it
   out. Palette matches the rest of the app's exports. */

const C = {
  pine900: [22, 53, 42] as const,
  pine800: [29, 67, 52] as const,
  gold: [201, 150, 40] as const,
  goldLight: [238, 183, 63] as const,
  ink: [27, 38, 32] as const,
  soft: [93, 107, 98] as const,
  mist: [221, 228, 217] as const,
  paper: [247, 244, 234] as const,
};
type RGB = readonly [number, number, number];
const fill = (d: jsPDF, c: RGB) => d.setFillColor(c[0], c[1], c[2]);
const stroke = (d: jsPDF, c: RGB) => d.setDrawColor(c[0], c[1], c[2]);
const ink = (d: jsPDF, c: RGB) => d.setTextColor(c[0], c[1], c[2]);

export interface CertRow {
  subject: string;
  total: string;
  pct: string;
  grade: string;
  items: { name: string; max: number | string; weight: string; score: string | number }[];
  complete: boolean;
}
export interface CertGroup { period: string; average: string; rows: CertRow[] }
export interface CertData {
  schoolName: string;
  motto: string;
  logo: PdfLogo | null;
  photo?: string; // data URL
  studentName: string;
  regId: string;
  placement: string;
  gender: string;
  dob: string;
  yearName: string;
  termLabel: string;
  detail: "summary" | "detailed" | "all";
  showGrade: boolean;
  groups: CertGroup[];
  overall?: { average: string; grade?: string; remark?: string };
  gradeKey: string[]; // e.g. ["A  90 - 100", ...]
}

const W = 210, H = 297, M = 17; // page, content margin
const TOP = 20, BOTTOM = H - 22;

/** Triple border + corner ornaments, drawn on every page at the end. */
function drawFrame(doc: jsPDF) {
  stroke(doc, C.pine900); doc.setLineWidth(1.4); doc.rect(6, 6, W - 12, H - 12);
  stroke(doc, C.gold); doc.setLineWidth(0.5); doc.rect(8.2, 8.2, W - 16.4, H - 16.4);
  stroke(doc, C.pine800); doc.setLineWidth(0.25); doc.rect(9.6, 9.6, W - 19.2, H - 19.2);
  // corner diamonds
  fill(doc, C.gold);
  for (const [cx, cy] of [[8.2, 8.2], [W - 8.2, 8.2], [8.2, H - 8.2], [W - 8.2, H - 8.2]]) {
    const r = 2.4;
    doc.triangle(cx - r, cy, cx, cy - r, cx + r, cy, "F");
    doc.triangle(cx - r, cy, cx, cy + r, cx + r, cy, "F");
  }
  doc.setLineWidth(0.2);
}

function drawRule(doc: jsPDF, y: number) {
  stroke(doc, C.gold); doc.setLineWidth(0.5);
  doc.line(M + 20, y, W / 2 - 4, y); doc.line(W / 2 + 4, y, W - M - 20, y);
  fill(doc, C.gold);
  doc.triangle(W / 2 - 2.6, y, W / 2, y - 2, W / 2 + 2.6, y, "F");
  doc.triangle(W / 2 - 2.6, y, W / 2, y + 2, W / 2 + 2.6, y, "F");
  doc.setLineWidth(0.2);
}

function drawPhoto(doc: jsPDF, photo: string | undefined, x: number, y: number, w: number, h: number) {
  fill(doc, C.paper); stroke(doc, C.gold); doc.setLineWidth(0.8);
  doc.rect(x - 1.5, y - 1.5, w + 3, h + 3, "FD");
  stroke(doc, C.pine900); doc.setLineWidth(0.3); doc.rect(x - 0.6, y - 0.6, w + 1.2, h + 1.2);
  let drawn = false;
  if (photo) {
    const fmt = photo.includes("image/png") ? "PNG" : "JPEG";
    try { doc.addImage(photo, fmt, x, y, w, h); drawn = true; } catch { /* fall back to placeholder */ }
  }
  if (!drawn) {
    fill(doc, C.mist); doc.rect(x, y, w, h, "F");
    fill(doc, C.soft);
    doc.circle(x + w / 2, y + h * 0.38, w * 0.2, "F");
    doc.ellipse(x + w / 2, y + h * 0.88, w * 0.36, h * 0.26, "F");
    fill(doc, C.mist); doc.rect(x, y + h, w, 0.01, "F");
  }
  doc.setLineWidth(0.2);
}

function field(doc: jsPDF, label: string, value: string, x: number, y: number, w: number) {
  doc.setFont("helvetica", "bold"); doc.setFontSize(7); ink(doc, C.soft);
  doc.text(label.toUpperCase(), x, y);
  doc.setFont("times", "bold"); doc.setFontSize(11); ink(doc, C.ink);
  const text = doc.splitTextToSize(value || "—", w)[0] as string;
  doc.text(text, x, y + 5.2);
  stroke(doc, C.mist); doc.setLineWidth(0.3);
  doc.setLineDashPattern([0.6, 0.8], 0); doc.line(x, y + 6.8, x + w, y + 6.8);
  doc.setLineDashPattern([], 0); doc.setLineWidth(0.2);
}

type Col = { header: string; width: number; align?: "left" | "center" | "right" };

function table(doc: jsPDF, y: number, cols: Col[], rows: (string | number)[][]): number {
  const usable = W - M * 2;
  const total = cols.reduce((s, c) => s + c.width, 0);
  const cs = cols.map((c) => ({ ...c, width: (c.width / total) * usable }));
  const rowH = 6.8, headH = 7.5;
  const head = () => {
    fill(doc, C.pine800); doc.rect(M, y, usable, headH, "F");
    fill(doc, C.gold); doc.rect(M, y + headH - 0.6, usable, 0.6, "F");
    doc.setFont("helvetica", "bold"); doc.setFontSize(8); ink(doc, [255, 255, 255]);
    let x = M;
    for (const c of cs) {
      const tx = c.align === "center" ? x + c.width / 2 : c.align === "right" ? x + c.width - 2.5 : x + 2.5;
      doc.text(c.header, tx, y + 5, { align: c.align ?? "left" });
      x += c.width;
    }
    y += headH;
  };
  head();
  rows.forEach((row, i) => {
    if (y + rowH > BOTTOM) { doc.addPage(); y = TOP; head(); }
    if (i % 2 === 0) { fill(doc, C.paper); doc.rect(M, y, usable, rowH, "F"); }
    doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); ink(doc, C.ink);
    let x = M;
    row.forEach((cell, ci) => {
      const c = cs[ci];
      const tx = c.align === "center" ? x + c.width / 2 : c.align === "right" ? x + c.width - 2.5 : x + 2.5;
      doc.text(String(cell ?? "—"), tx, y + 4.7, { align: c.align ?? "left" });
      x += c.width;
    });
    stroke(doc, C.mist); doc.line(M, y + rowH, M + usable, y + rowH);
    y += rowH;
  });
  stroke(doc, C.pine800); doc.setLineWidth(0.4); doc.line(M, y, M + usable, y); doc.setLineWidth(0.2);
  return y;
}

function banner(doc: jsPDF, y: number, title: string, note: string): number {
  if (y > BOTTOM - 40) { doc.addPage(); y = TOP; }
  fill(doc, C.pine900); doc.rect(M, y, W - M * 2, 8.5, "F");
  fill(doc, C.gold); doc.rect(M, y, 1.8, 8.5, "F");
  doc.setFont("times", "bold"); doc.setFontSize(11.5); ink(doc, [255, 255, 255]);
  doc.text(title, M + 5, y + 5.8);
  doc.setFont("helvetica", "normal"); doc.setFontSize(8.5);
  doc.text(note, W - M - 3, y + 5.6, { align: "right" });
  return y + 8.5 + 2.5;
}

function seal(doc: jsPDF, cx: number, cy: number, r: number) {
  stroke(doc, C.gold); doc.setLineWidth(0.8); doc.circle(cx, cy, r);
  doc.setLineWidth(0.3); doc.circle(cx, cy, r - 1.6);
  doc.setLineDashPattern([0.5, 0.9], 0); doc.circle(cx, cy, r - 3.2); doc.setLineDashPattern([], 0);
  doc.setFont("times", "bold"); doc.setFontSize(6.5); ink(doc, C.gold);
  doc.text("OFFICIAL", cx, cy - 0.6, { align: "center" });
  doc.text("SEAL", cx, cy + 2.6, { align: "center" });
  doc.setLineWidth(0.2);
}

function renderStudent(doc: jsPDF, d: CertData): void {
  /* ---- Letterhead ---- */
  let y = 15;
  if (drawLogoTile(doc, d.logo, W / 2 - 11, y, 22)) y += 25;
  doc.setFont("times", "bold"); doc.setFontSize(20); ink(doc, C.pine900);
  doc.text((d.schoolName || "School").toUpperCase(), W / 2, y + 3, { align: "center", charSpace: 0.6 });
  y += 8;
  if (d.motto) {
    doc.setFont("times", "italic"); doc.setFontSize(10); ink(doc, C.soft);
    doc.text(`“${d.motto}”`, W / 2, y, { align: "center" });
    y += 5;
  }
  y += 2; drawRule(doc, y); y += 8;
  doc.setFont("times", "bold"); doc.setFontSize(17); ink(doc, C.gold);
  doc.text("ACADEMIC REPORT CARD", W / 2, y, { align: "center", charSpace: 1.2 });
  y += 6;
  doc.setFont("times", "italic"); doc.setFontSize(10.5); ink(doc, C.soft);
  doc.text(`${d.termLabel}${d.yearName ? `  ·  Academic Year ${d.yearName}` : ""}`, W / 2, y, { align: "center" });
  y += 6;
  doc.setFont("times", "italic"); doc.setFontSize(9.5);
  doc.text("This is to certify that the student named below has attained the following results", W / 2, y, { align: "center" });
  y += 7;

  /* ---- Student block (photo right, fields left) ---- */
  const photoW = 30, photoH = 38;
  const px = W - M - photoW - 1.5;
  drawPhoto(doc, d.photo, px, y, photoW, photoH);
  const fw = px - M - 8;
  field(doc, "Name of student", d.studentName, M, y + 1, fw);
  field(doc, "Registration no.", d.regId, M, y + 14, fw / 2 - 3);
  field(doc, "Class / Section", d.placement, M + fw / 2 + 3, y + 14, fw / 2 - 3);
  field(doc, "Gender", d.gender, M, y + 27, fw / 2 - 3);
  field(doc, "Date of birth", d.dob, M + fw / 2 + 3, y + 27, fw / 2 - 3);
  y += photoH + 9;

  /* ---- Results ---- */
  for (const g of d.groups) {
    y = banner(doc, y, g.period, g.average);
    if (d.detail !== "detailed") {
      y = table(doc, y, [
        { header: "SUBJECT", width: 70 },
        { header: "TOTAL", width: 25, align: "center" },
        { header: "%", width: 25, align: "center" },
        ...(d.showGrade ? [{ header: "GRADE", width: 22, align: "center" as const }] : []),
      ], g.rows.map((r) => [r.subject, r.total, r.pct, ...(d.showGrade ? [r.grade] : [])]));
      y += 5;
    }
    if (d.detail !== "summary") {
      for (const r of g.rows) {
        if (y > BOTTOM - 30) { doc.addPage(); y = TOP; }
        doc.setFont("times", "bold"); doc.setFontSize(10.5); ink(doc, C.pine900);
        doc.text(`${r.subject}${r.complete ? `  —  ${r.total} (${r.pct})` : "  —  incomplete"}`, M, y + 4);
        y += 6;
        y = table(doc, y, [
          { header: "ASSESSMENT", width: 65 }, { header: "MAX", width: 25, align: "center" },
          { header: "WEIGHT", width: 25, align: "center" }, { header: "SCORE", width: 25, align: "center" },
        ], r.items.map((it) => [it.name, it.max, it.weight, it.score]));
        y += 4;
      }
    }
    y += 3;
  }

  /* ---- Overall result, key, signatures (keep together on one page) ---- */
  if (y > BOTTOM - 78) { doc.addPage(); y = TOP; }
  if (d.overall) {
    fill(doc, C.paper); stroke(doc, C.gold); doc.setLineWidth(0.5);
    doc.rect(M, y, W - M * 2, 15, "FD");
    doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); ink(doc, C.soft);
    doc.text("OVERALL AVERAGE", M + 5, y + 5.5);
    doc.setFont("times", "bold"); doc.setFontSize(15); ink(doc, C.pine900);
    doc.text(d.overall.average, M + 5, y + 12);
    if (d.overall.grade) {
      doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); ink(doc, C.soft);
      doc.text("GRADE", M + 55, y + 5.5);
      doc.setFont("times", "bold"); doc.setFontSize(15); ink(doc, C.pine900);
      doc.text(d.overall.grade, M + 55, y + 12);
    }
    if (d.overall.remark) {
      doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); ink(doc, C.soft);
      doc.text("REMARK", M + 85, y + 5.5);
      doc.setFont("times", "italic"); doc.setFontSize(11); ink(doc, C.ink);
      doc.text(doc.splitTextToSize(d.overall.remark, W - M - 90 - M)[0] as string, M + 85, y + 11.5);
    }
    doc.setLineWidth(0.2);
    y += 20;
  }
  if (d.showGrade && d.gradeKey.length) {
    doc.setFont("helvetica", "bold"); doc.setFontSize(7); ink(doc, C.soft);
    doc.text("GRADING KEY", M, y + 2);
    doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); ink(doc, C.ink);
    const lines = doc.splitTextToSize(d.gradeKey.join("     "), W - M * 2) as string[];
    doc.text(lines, M, y + 6.5);
    y += 6.5 + lines.length * 3.6 + 4;
  }
  y = Math.max(y + 8, BOTTOM - 22);
  const colW = (W - M * 2 - 30) / 3;
  const labels = ["Class Teacher", "Head Teacher", "Parent / Guardian"];
  labels.forEach((l, i) => {
    const x = M + i * (colW + 15);
    stroke(doc, C.ink); doc.setLineWidth(0.3); doc.line(x, y, x + colW, y);
    doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); ink(doc, C.soft);
    doc.text(l.toUpperCase(), x + colW / 2, y + 4.5, { align: "center" });
  });
  doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); ink(doc, C.soft);
  doc.text(`Date issued: ${new Date().toLocaleDateString("en-GB")}`, M, y + 11);
  seal(doc, W / 2, y - 9, 10);
}

/** One PDF holding a certificate per student; each student starts on a fresh page. */
export function buildCertificateReportsPdf(doc: jsPDF, list: CertData[]): void {
  if (list.length === 0) return;
  const ranges: [number, number][] = [];
  list.forEach((d, i) => {
    if (i > 0) doc.addPage();
    const start = doc.getNumberOfPages();
    renderStudent(doc, d);
    ranges.push([start, doc.getNumberOfPages()]);
  });
  list.forEach((d, i) => {
    const [start, end] = ranges[i];
    for (let p = start; p <= end; p++) {
      doc.setPage(p);
      drawFrame(doc);
      if (p > start) {
        doc.setFont("times", "italic"); doc.setFontSize(8); ink(doc, C.soft);
        doc.text(`${d.studentName} · ${d.regId} · page ${p - start + 1} of ${end - start + 1}`, W / 2, H - 12.5, { align: "center" });
      }
    }
  });
  drawSealWatermark(doc, list[0].logo, 0.07);
}

export function buildCertificateReportPdf(doc: jsPDF, d: CertData): void {
  buildCertificateReportsPdf(doc, [d]);
}
