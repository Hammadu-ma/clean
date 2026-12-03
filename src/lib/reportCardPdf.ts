import type { jsPDF as JsPDF } from "jspdf";
import type { PdfLogo } from "./pdfLogo";
import { SLIP_LETTERHEAD, addSchoolFonts, pickPdfFont } from "./purchaseSlipPdf";
import { code128Bars } from "./barcode128";

/** Student report card, A4 portrait, framed like the school's certificate.
 *  Front page: centred crest (logo, serif school name, motto), a Code 128 barcode of the student ID, the student,
 *  key figures (average, grade, rank, days absent), then the results.
 *  Results are a subject × semester table (summary), every assessment per semester
 *  (detailed), or both (all). Comment, decision, grading key and signatures close it. */

export interface CardItem { name: string; max: number; weight: number; score: number | null }
export interface CardSubject { name: string; byPeriod: Record<string, { pct: number | null; items: CardItem[] }> }
export interface CardData {
  schoolName: string;
  motto?: string;
  logo: PdfLogo | null;
  photo?: string;
  student: { name: string; regId: string; placement: string; roll: string; gender: string; dob: string };
  yearName: string;
  termLabel: string;
  detail: "summary" | "detailed" | "all";
  showGrade: boolean;
  periods: string[];
  subjects: CardSubject[];
  periodStats: Record<string, { avg: number | null; rank: number | null }>;
  overall: { avg: number | null; rank: number | null; grade: string; remark: string };
  sectionSize: number | null;
  absent: number | null;
  /** grade letter for a percentage ("" when grades are hidden) */
  gradeOf: (pct: number) => string;
  gradeKey: string[];
  issued: string;
  /** whole-year card: adds the promotion line */
  yearEnd: boolean;
}

const W = 210, H = 297, M = 17;
/** lowest content line: just above the frame's inner border (287.4) */
const BOTTOM = H - 13;
const PINE = "#16352a", PINE_700 = "#23523e", PINE_50 = "#edf4ef";
const GOLD_DEEP = "#c99628", GOLD_700 = "#9c690a";
const INK = "#1b2620", SOFT = "#5d6b62", RULE = "#9fb0a5", GRID = "#d3dbd0", ZEBRA = "#f6f8f4";
const PT = 72 / 25.4;

const f1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, "");
const pctText = (v: number | null | undefined) => (v == null ? "–" : f1(v));
const ordinal = (n: number) => { const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };

interface TextOpt { size: number; weight?: 400 | 600 | 700; color?: string; align?: "left" | "center" | "right"; maxW?: number }
function text(doc: JsPDF, str: string, x: number, y: number, o: TextOpt) {
  if (!str) return 0;
  doc.setFont(pickPdfFont(str, o.weight ?? 400), "normal");
  let size = o.size;
  doc.setFontSize(size * PT);
  let w = doc.getTextWidth(str);
  if (o.maxW && w > o.maxW) { size *= o.maxW / w; doc.setFontSize(size * PT); w = o.maxW; }
  doc.setTextColor(o.color ?? INK);
  doc.text(str, x, y, { align: o.align ?? "left", baseline: "middle" });
  return w;
}
const box = (doc: JsPDF, x: number, y: number, w: number, h: number, o: { fill?: string; stroke?: string; lw?: number }) => {
  if (o.fill) doc.setFillColor(o.fill);
  if (o.stroke) { doc.setDrawColor(o.stroke); doc.setLineWidth(o.lw ?? 0.2); }
  doc.rect(x, y, w, h, o.fill && o.stroke ? "FD" : o.fill ? "F" : "S");
};
const rule = (doc: JsPDF, x1: number, y1: number, x2: number, y2: number, color = GRID, lw = 0.15) => {
  doc.setDrawColor(color); doc.setLineWidth(lw); doc.line(x1, y1, x2, y2);
};

function barcode(doc: JsPDF, value: string, x: number, y: number, w: number, h: number) {
  const { bars, modules } = code128Bars(value);
  const unit = w / modules;
  doc.setFillColor(INK);
  for (const [at, n] of bars) doc.rect(x + at * unit, y, n * unit, h, "F");
}

/** Certificate frame: pine outer line, gold line, fine inner line, gold corner diamonds. Drawn on every page. */
function frame(doc: JsPDF) {
  doc.setDrawColor(PINE); doc.setLineWidth(1.3); doc.rect(6, 6, W - 12, H - 12);
  doc.setDrawColor(GOLD_DEEP); doc.setLineWidth(0.5); doc.rect(8.2, 8.2, W - 16.4, H - 16.4);
  doc.setDrawColor(PINE_700); doc.setLineWidth(0.2); doc.rect(9.6, 9.6, W - 19.2, H - 19.2);
  doc.setFillColor(GOLD_DEEP);
  for (const [cx, cy] of [[8.2, 8.2], [W - 8.2, 8.2], [8.2, H - 8.2], [W - 8.2, H - 8.2]]) {
    const r = 2.4;
    doc.triangle(cx - r, cy, cx, cy - r, cx + r, cy, "F");
    doc.triangle(cx - r, cy, cx, cy + r, cx + r, cy, "F");
  }
}

/** Gold rule with a diamond in the middle. */
function diamondRule(doc: JsPDF, y: number, half = 52) {
  doc.setDrawColor(GOLD_DEEP); doc.setLineWidth(0.45);
  doc.line(W / 2 - half, y, W / 2 - 4.5, y); doc.line(W / 2 + 4.5, y, W / 2 + half, y);
  doc.setFillColor(GOLD_DEEP);
  doc.triangle(W / 2 - 2.8, y, W / 2, y - 2, W / 2 + 2.8, y, "F");
  doc.triangle(W / 2 - 2.8, y, W / 2, y + 2, W / 2 + 2.8, y, "F");
}

/** Serif text (the certificate's built-in Times), centred unless told otherwise. */
function serif(doc: JsPDF, str: string, x: number, y: number, o: { size: number; style?: "bold" | "italic" | "normal"; color?: string; align?: "left" | "center" | "right"; charSpace?: number }) {
  doc.setFont("times", o.style ?? "normal");
  doc.setFontSize(o.size * PT);
  doc.setTextColor(o.color ?? INK);
  // jsPDF ignores charSpace when aligning, so place letter-spaced text by its real width
  const cs = o.charSpace ?? 0, align = o.align ?? "center";
  const w = doc.getTextWidth(str) + cs * Math.max(0, str.length - 1);
  const left = align === "center" ? x - w / 2 : align === "right" ? x - w : x;
  doc.text(str, left, y, { baseline: "middle", charSpace: cs });
}

/** Front-page heading: centred crest, school name, motto, the other school names, contacts, then the title. */
function crest(doc: JsPDF, d: CardData) {
  let y = 14;
  if (d.logo) {
    const size = 19;
    const iw = d.logo.ratio >= 1 ? size : size * d.logo.ratio, ih = iw / d.logo.ratio;
    doc.addImage(d.logo.dataUrl, "PNG", W / 2 - iw / 2, y, iw, ih, undefined, "FAST");
    y += ih + 5;
  } else y += 4;
  const [main, ...others] = SLIP_LETTERHEAD.names.length ? SLIP_LETTERHEAD.names : [d.schoolName || "School"];
  serif(doc, main.toUpperCase(), W / 2, y, { size: 7.4, style: "bold", color: PINE, charSpace: 0.7 });
  y += 6.2;
  if (d.motto) { serif(doc, `\u201c${d.motto}\u201d`, W / 2, y, { size: 3.8, style: "italic", color: SOFT }); y += 5.4; }
  if (others.length) {
    // each name on its own run (Latin and Ethiopic use different fonts), separated by a gold dot
    const size = 2.9, gap = 7;
    const widths = others.map((nm) => { doc.setFont(pickPdfFont(nm, 600), "normal"); doc.setFontSize(size * PT); return doc.getTextWidth(nm); });
    let x = W / 2 - (widths.reduce((a, b) => a + b, 0) + gap * (others.length - 1)) / 2;
    others.forEach((nm, i) => {
      text(doc, nm, x, y, { size, weight: 600, color: GOLD_700 });
      x += widths[i];
      if (i < others.length - 1) { doc.setFillColor(GOLD_DEEP); doc.circle(x + gap / 2, y, 0.45, "F"); x += gap; }
    });
    y += 4.4;
  }
  text(doc, SLIP_LETTERHEAD.contacts.map((c) => c.text).join("   ·   "), W / 2, y, { size: 2.55, color: SOFT, align: "center", maxW: W - 2 * M - 10 });
  y += 4.5;
  diamondRule(doc, y);
  y += 6.5;
  serif(doc, "ACADEMIC REPORT CARD", W / 2, y, { size: 6.2, style: "bold", color: GOLD_DEEP, charSpace: 1.4 });
  y += 5.5;
  serif(doc, `${d.termLabel}${d.yearName ? `   ·   Academic Year ${d.yearName}` : ""}`, W / 2, y, { size: 3.7, style: "italic", color: SOFT });

  /* barcode of the student ID, top-right inside the frame */
  const bw = 40, bh = 9, bx = W - M - bw, by = 15;
  barcode(doc, d.student.regId, bx, by, bw, bh);
  text(doc, d.student.regId, bx + bw / 2, by + bh + 2.6, { size: 2.7, weight: 600, color: INK, align: "center" });
  return y + 5;
}

/** Heading on continuation pages. */
function contHeader(doc: JsPDF, d: CardData) {
  serif(doc, d.student.name, M, 17, { size: 4, style: "bold", color: PINE, align: "left" });
  text(doc, `${d.student.regId}   ·   ${d.yearName}   ·   ${d.termLabel}`, W - M, 17, { size: 2.9, color: SOFT, align: "right" });
  doc.setDrawColor(GOLD_DEEP); doc.setLineWidth(0.4); doc.line(M, 21, W - M, 21);
  return 26;
}

/** Placeholder portrait when the student has no photo: a soft head-and-shoulders silhouette. */
function avatar(doc: JsPDF, x: number, y: number, w: number, h: number) {
  const cx = x + w / 2;
  doc.saveGraphicsState();
  doc.rect(x, y, w, h, null); doc.clip(); doc.discardPath();
  doc.setFillColor(PINE_50); doc.rect(x, y, w, h, "F");
  doc.setFillColor("#c3d6ca");
  doc.circle(cx, y + h * 0.4, w * 0.21, "F");
  doc.ellipse(cx, y + h * 1.02, w * 0.42, h * 0.33, "F");
  doc.restoreGraphicsState();
  box(doc, x, y, w, h, { stroke: RULE, lw: 0.2 });
}

function front(doc: JsPDF, d: CardData) {
  let y = crest(doc, d);

  /* student */
  const ph = 28, pw = 22.4;
  const panelH = ph + 6;
  box(doc, M, y, W - 2 * M, panelH, { fill: PINE_50 });
  box(doc, M, y, 1.2, panelH, { fill: PINE_700 });
  const photoX = W - M - pw - 3;
  if (d.photo) {
    try { doc.addImage(d.photo, "JPEG", photoX, y + 3, pw, ph, undefined, "FAST"); }
    catch { box(doc, photoX, y + 3, pw, ph, { stroke: RULE }); }
  } else {
    box(doc, photoX, y + 3, pw, ph, { fill: "#ffffff", stroke: RULE, lw: 0.2 });
    avatar(doc, photoX, y + 3, pw, ph);
  }
  const fields: [string, string][] = [
    ["Full name", d.student.name], ["Student ID", d.student.regId],
    ["Grade & section", d.student.placement], ["Roll number", d.student.roll],
    ["Gender", d.student.gender], ["Date of birth", d.student.dob],
  ];
  const colW = (photoX - M - 10) / 2;
  fields.forEach(([label, value], i) => {
    const fx = M + 7 + (i % 2) * colW, fy = y + 6 + Math.floor(i / 2) * 9.8;
    text(doc, label.toUpperCase(), fx, fy, { size: 2.4, weight: 600, color: SOFT });
    text(doc, value || "–", fx, fy + 4.6, { size: i === 0 ? 4 : 3.5, weight: i === 0 ? 700 : 600, maxW: colW - 4 });
  });
  y += panelH + 4;

  /* key figures */
  const figs: [string, string, string?][] = [
    ["Average", d.overall.avg != null ? `${f1(d.overall.avg)}%` : "–"],
    ...(d.showGrade ? [["Grade", d.overall.grade || "–", d.overall.remark] as [string, string, string]] : []),
    ["Rank in section", d.overall.rank ? ordinal(d.overall.rank) : "–", d.sectionSize ? `of ${d.sectionSize} students` : undefined],
    ["Days absent", d.absent != null ? String(d.absent) : "–", "this school year"],
  ];
  const gap = 4, fw = (W - 2 * M - gap * (figs.length - 1)) / figs.length, fh = 17.5;
  figs.forEach(([label, value, sub], i) => {
    const fx = M + i * (fw + gap);
    box(doc, fx, y, fw, fh, { stroke: GRID, lw: 0.25 });
    text(doc, label.toUpperCase(), fx + 4, y + 5, { size: 2.4, weight: 600, color: SOFT, maxW: fw - 8 });
    text(doc, value, fx + 4, y + 10.6, { size: 6, weight: 700, color: i === 0 ? PINE : INK, maxW: fw - 8 });
    if (sub) text(doc, sub, fx + 4, y + 14.9, { size: 2.5, color: SOFT, maxW: fw - 8 });
  });
  return y + fh + 6;
}

/* ---------------------------------------------------------------- results */
interface Cursor { y: number }

function ensure(doc: JsPDF, d: CardData, c: Cursor, need: number) {
  if (c.y + need <= BOTTOM) return;
  doc.addPage();
  c.y = contHeader(doc, d);
}

function sectionTitle(doc: JsPDF, d: CardData, c: Cursor, title: string, right?: string) {
  ensure(doc, d, c, 16);
  text(doc, title, M, c.y + 2, { size: 3.8, weight: 700, color: PINE });
  if (right) text(doc, right, W - M, c.y + 2, { size: 3, weight: 600, color: GOLD_700, align: "right" });
  c.y += 8;
}

function summaryTable(doc: JsPDF, d: CardData, c: Cursor) {
  const multi = d.periods.length > 1;
  const cols: { label: string; w: number; align: "left" | "center" }[] = [{ label: "SUBJECT", w: 0, align: "left" }];
  const pw = Math.min(26, Math.max(17, 92 / Math.max(1, d.periods.length)));
  d.periods.forEach((p) => cols.push({ label: p.toUpperCase(), w: pw, align: "center" }));
  if (multi) cols.push({ label: "AVERAGE", w: 22, align: "center" });
  if (d.showGrade) cols.push({ label: "GRADE", w: 18, align: "center" });
  cols[0].w = W - 2 * M - cols.slice(1).reduce((a, x) => a + x.w, 0);
  const xs: number[] = []; cols.reduce((a, x) => { xs.push(a); return a + x.w; }, M);
  const tx = (j: number) => (cols[j].align === "left" ? xs[j] + 3 : xs[j] + cols[j].w / 2);
  // rows shrink a little (never below 5 mm) when that keeps a summary card on one page
  const nRows = d.subjects.length + 2;
  const room = BOTTOM - c.y - 7 - 2 - (d.detail === "summary" ? closingHeight(d) : 0);
  const headH = 7, rowH = Math.max(5, Math.min(6.4, (room - headH) / nRows));

  const head = () => {
    box(doc, M, c.y, W - 2 * M, headH, { fill: PINE });
    cols.forEach((col, j) => text(doc, col.label, tx(j), c.y + headH / 2, { size: 2.5, weight: 600, color: "#ffffff", align: col.align, maxW: col.w - 3 }));
    c.y += headH;
  };
  ensure(doc, d, c, headH + rowH * 3);
  head();

  d.subjects.forEach((s, i) => {
    if (c.y + rowH > BOTTOM) { doc.addPage(); c.y = contHeader(doc, d); head(); }
    if (i % 2 === 1) box(doc, M, c.y, W - 2 * M, rowH, { fill: ZEBRA });
    const vals = d.periods.map((p) => s.byPeriod[p]?.pct ?? null);
    const done = vals.filter((v): v is number => v != null);
    const avg = done.length ? done.reduce((a, b) => a + b, 0) / done.length : null;
    let j = 0;
    text(doc, s.name, tx(j++), c.y + rowH / 2, { size: 3.2, weight: 600, maxW: cols[0].w - 5 });
    vals.forEach((v) => { text(doc, pctText(v), tx(j++), c.y + rowH / 2, { size: 3.2, color: v == null ? RULE : INK, align: "center" }); });
    if (multi) text(doc, pctText(avg), tx(j++), c.y + rowH / 2, { size: 3.2, weight: 700, color: PINE, align: "center" });
    if (d.showGrade) {
      const g = (multi ? avg : vals[0]) != null ? d.gradeOf((multi ? avg : vals[0]) as number) : "";
      text(doc, g || "–", tx(j++), c.y + rowH / 2, { size: 3.2, weight: 700, color: g ? GOLD_700 : RULE, align: "center" });
    }
    c.y += rowH;
    rule(doc, M, c.y, W - M, c.y);
  });

  /* totals */
  const totalRow = (label: string, cells: string[], last: string) => {
    ensure(doc, d, c, rowH);
    box(doc, M, c.y, W - 2 * M, rowH, { fill: PINE_50 });
    let j = 0;
    text(doc, label, tx(j++), c.y + rowH / 2, { size: 3, weight: 700, color: PINE });
    cells.forEach((v) => text(doc, v, tx(j++), c.y + rowH / 2, { size: 3.1, weight: 700, align: "center" }));
    if (multi) text(doc, last, tx(j++), c.y + rowH / 2, { size: 3.1, weight: 700, color: PINE, align: "center" });
    c.y += rowH;
  };
  totalRow("Average", d.periods.map((p) => pctText(d.periodStats[p]?.avg)), pctText(d.overall.avg));
  totalRow(d.sectionSize ? `Rank (of ${d.sectionSize})` : "Rank", d.periods.map((p) => (d.periodStats[p]?.rank ? ordinal(d.periodStats[p]!.rank!) : "–")), d.overall.rank ? ordinal(d.overall.rank) : "–");
  box(doc, M, c.y - rowH * 2, W - 2 * M, rowH * 2, { stroke: GRID, lw: 0.2 });
  c.y += 6;
}

function detailedTables(doc: JsPDF, d: CardData, c: Cursor) {
  const rowH = 5.2;
  const colScore = W - M - 62, colMax = W - M - 40, colWeight = W - M - 18;
  for (const p of d.periods) {
    const st = d.periodStats[p];
    sectionTitle(doc, d, c, p, [st?.avg != null ? `Average ${f1(st.avg)}%` : "", st?.rank ? `Rank ${ordinal(st.rank)}${d.sectionSize ? ` of ${d.sectionSize}` : ""}` : ""].filter(Boolean).join("   ·   "));
    for (const s of d.subjects) {
      const r = s.byPeriod[p];
      if (!r) continue;
      ensure(doc, d, c, rowH * (r.items.length + 2));
      box(doc, M, c.y, W - 2 * M, rowH + 0.6, { fill: PINE_50 });
      text(doc, s.name, M + 3, c.y + (rowH + 0.6) / 2, { size: 3.2, weight: 700, maxW: 90 });
      const g = r.pct != null && d.showGrade ? d.gradeOf(r.pct) : "";
      text(doc, r.pct != null ? `${f1(r.pct)}%${g ? `   ${g}` : ""}` : "Incomplete", W - M - 3, c.y + (rowH + 0.6) / 2, { size: 3.2, weight: 700, color: r.pct != null ? PINE : SOFT, align: "right" });
      c.y += rowH + 0.6;
      text(doc, "SCORE", colScore, c.y + 2.2, { size: 2.2, weight: 600, color: SOFT, align: "center" });
      text(doc, "OUT OF", colMax, c.y + 2.2, { size: 2.2, weight: 600, color: SOFT, align: "center" });
      text(doc, "WEIGHT", colWeight, c.y + 2.2, { size: 2.2, weight: 600, color: SOFT, align: "center" });
      c.y += 3.6;
      for (const it of r.items) {
        text(doc, it.name, M + 7, c.y + rowH / 2, { size: 3, color: INK, maxW: colScore - M - 22 });
        text(doc, it.score != null ? f1(it.score) : "–", colScore, c.y + rowH / 2, { size: 3, weight: 600, color: it.score != null ? INK : RULE, align: "center" });
        text(doc, f1(it.max), colMax, c.y + rowH / 2, { size: 3, color: SOFT, align: "center" });
        text(doc, `${f1(it.weight)}%`, colWeight, c.y + rowH / 2, { size: 3, color: SOFT, align: "center" });
        c.y += rowH;
        rule(doc, M + 5, c.y, W - M, c.y);
      }
      c.y += 2.6;
    }
    c.y += 3;
  }
}

function closingHeight(d: CardData) {
  return 19.5 + (d.yearEnd ? 7.5 : 0) + (d.showGrade && d.gradeKey.length ? 4 : 0) + 10 + 12;
}

function closing(doc: JsPDF, d: CardData, c: Cursor) {
  const need = closingHeight(d);
  ensure(doc, d, c, need);
  let y = Math.max(c.y + 2, BOTTOM - need);

  text(doc, "Homeroom teacher's comment", M, y, { size: 3, weight: 700, color: PINE });
  rule(doc, M, y + 7, W - M, y + 7, RULE, 0.2);
  rule(doc, M, y + 14, W - M, y + 14, RULE, 0.2);
  y += 19.5;
  if (d.yearEnd) {
    const w = text(doc, "Decision:", M, y, { size: 3, weight: 700, color: PINE });
    text(doc, "Promoted to ____________________        Repeat ____        Remark ____________________________", M + w + 3, y, { size: 3, color: SOFT });
    y += 7.5;
  }
  if (d.showGrade && d.gradeKey.length) {
    text(doc, "GRADING", M, y, { size: 2.4, weight: 600, color: SOFT });
    text(doc, d.gradeKey.join("     "), M + 15, y, { size: 2.8, color: INK, maxW: W - 2 * M - 15 });
    y += 4;
  }

  const labels = ["Homeroom teacher", "Director", "Parent / guardian"];
  const sw = (W - 2 * M) / labels.length;
  const sigY = y + 10;
  labels.forEach((label, i) => {
    const sx = M + i * sw, w = sw - 8;
    rule(doc, sx, sigY, sx + w, sigY, INK, 0.2);
    text(doc, label, sx, sigY + 3.2, { size: 2.9, weight: 600, maxW: w });
    text(doc, "Signature & date", sx, sigY + 7, { size: 2.5, color: SOFT });
  });
  text(doc, `Issued ${d.issued}`, W - M, sigY + 11, { size: 2.6, color: SOFT, align: "right" });
}

function drawCard(doc: JsPDF, d: CardData) {
  const c: Cursor = { y: front(doc, d) };
  if (d.detail !== "detailed") { sectionTitle(doc, d, c, "Results", d.periods.length > 1 ? "Scores in %" : undefined); summaryTable(doc, d, c); }
  if (d.detail !== "summary") detailedTables(doc, d, c);
  closing(doc, d, c);
}

/** One PDF with a card per student (each starts on a new page). */
export async function buildReportCardsPdf(cards: CardData[]) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait", compress: true });
  await addSchoolFonts(doc, [...SLIP_LETTERHEAD.names, ...SLIP_LETTERHEAD.contacts.map((c) => c.text), ...cards.flatMap((d) => [d.student.name, d.student.placement, ...d.subjects.map((s) => s.name), ...d.periods])]);
  doc.setProperties({ title: cards.length === 1 ? `Report card – ${cards[0].student.name}` : `Report cards (${cards.length})`, creator: cards[0]?.schoolName || "School" });
  cards.forEach((d, i) => { if (i > 0) doc.addPage(); drawCard(doc, d); });
  for (let i = 1; i <= doc.getNumberOfPages(); i++) { doc.setPage(i); frame(doc); }
  return doc;
}
