import type { Lang } from "./i18n";
import { getLang } from "./i18n";
import { formatCalendarDate } from "./calendar";
import type { PdfLogo } from "./pdfLogo";
import { addSchoolFonts } from "./purchaseSlipPdf";
import { collectTexts, pdfDraw, type Draw } from "./pdfDraw";

/** Timetable PDF (A4 landscape). The layout is written once (drawTimetable) and drawn two ways:
 *  as real vector text in embedded fonts for the PDF (sharp at any zoom, selectable, Amharic works),
 *  and on a canvas for the on-screen preview. */

export interface TimetableCell { subject: string; teacher: string; room: string; color: string }
export interface TimetableSheet {
  title: string; // "Grade 5 · A"
  days: number[]; // 0 = Monday
  periods: { period: number; time: string; end?: string }[];
  cell: (day: number, period: number) => TimetableCell | null;
  /** Break label shown before a period number, e.g. {4: "Lunch · 12:00–12:40"}. */
  breaks?: Record<number, string>;
}
export interface TimetableMeta { schoolName: string; motto: string; year: string; logo: PdfLogo | null; lang: Lang; schoolColors?: boolean }

const L = {
  en: { title: "CLASS TIMETABLE", cls: "Class", year: "Academic year", period: "Period", subject: "Subject", teacher: "Teacher", weekly: "Per week", director: "Director", head: "Academic Head", issued: "Issued",
    days: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] },
  om: { title: "SAGANTAA SA'AATII", cls: "Kutaa", year: "Waggaa barnootaa", period: "Wayitii", subject: "Gosa barnootaa", teacher: "Barsiisaa", weekly: "Torbanitti", director: "Daarektara", head: "Itti gaafatamaa Barnootaa", issued: "Guyyaa",
    days: ["Wiixata", "Kibxata", "Roobii", "Kamisa", "Jimaata", "Sanbata", "Dilbata"] },
  am: { title: "የክፍል ጊዜ ሰሌዳ", cls: "ክፍል", year: "የትምህርት ዘመን", period: "ክፍለ ጊዜ", subject: "የትምህርት ዓይነት", teacher: "መምህር", weekly: "በሳምንት", director: "ርዕሰ መምህር", head: "የትምህርት ክፍል ኃላፊ", issued: "የተሰጠበት ቀን",
    days: ["ሰኞ", "ማክሰኞ", "ረቡዕ", "ሐሙስ", "ዓርብ", "ቅዳሜ", "እሑድ"] },
} as const;

const C = { pine: "#16352a", gold: "#eeb73f", ink: "#1b2620", soft: "#5d6b62", mist: "#c9d2c6", paper: "#f3f5f0" };
const FONT = `"Noto Sans Ethiopic","Noto Sans",Nyala,"Segoe UI",Roboto,Arial,sans-serif`;
const W = 297, H = 210, M = 10, PX = 8; // page in mm, canvas pixels per mm

function hsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
  if (!d) return [0, 0, l];
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, d / (1 - Math.abs(2 * l - 1)), l];
}

/** Picks the logo's strongest colour (and a second one if it has it). Lightness is fixed so
 *  white header text stays readable. Null for black/white/grey logos. */
export function logoTheme(logo: CanvasImageSource): typeof C | null {
  const n = 64, c = document.createElement("canvas");
  c.width = c.height = n;
  const g = c.getContext("2d")!;
  g.drawImage(logo, 0, 0, n, n);
  const px = g.getImageData(0, 0, n, n).data;
  const bins = Array.from({ length: 24 }, () => ({ n: 0, h: 0, s: 0 }));
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 200) continue;
    const [h, s, l] = hsl(px[i], px[i + 1], px[i + 2]);
    if (s < 0.25 || l < 0.1 || l > 0.9) continue;
    const bin = bins[Math.floor(h / 15) % 24];
    bin.n++; bin.h += h; bin.s += s;
  }
  const ranked = bins.filter((b) => b.n > 12).sort((a, b) => b.n - a.n).map((b) => ({ h: b.h / b.n, s: b.s / b.n }));
  const main = ranked[0];
  if (!main) return null;
  const second = ranked.find((b) => Math.min(Math.abs(b.h - main.h), 360 - Math.abs(b.h - main.h)) > 40);
  const col = (h: number, s: number, l: number) => `hsl(${Math.round(h)}, ${Math.round(s * 100)}%, ${l}%)`;
  const s = Math.min(main.s, 0.75);
  return {
    ...C,
    pine: col(main.h, s, 22),
    gold: second ? col(second.h, Math.min(second.s, 0.85), 52) : col(main.h, s, 55),
    mist: col(main.h, 0.18, 82),
    paper: col(main.h, 0.3, 96),
  };
}

/** Draws one sheet through `d` (canvas or PDF). */
function drawTimetable(d: Draw, s: TimetableSheet, m: TimetableMeta, T: typeof C, hasLogo: boolean) {
  const t = L[m.lang];
  const rect = d.rect;
  const line = (x1: number, y1: number, x2: number, y2: number, color: string = T.mist, width = 0.25) => d.line(x1, y1, x2, y2, color, width);
  const text = (str: string, x: number, y: number, size: number, o: { color?: string; bold?: boolean; align?: "left" | "center" | "right"; maxW?: number } = {}) =>
    d.text(str, x, y, size, { ...o, color: o.color ?? T.ink });

  // Letterhead
  if (hasLogo && m.logo) {
    const w = m.logo.ratio >= 1 ? 22 : 22 * m.logo.ratio;
    d.image(m.logo.dataUrl, M + (22 - w) / 2, 8, w, w / m.logo.ratio);
  }
  text(m.schoolName || "School", W / 2, 12, 7, { bold: true, color: T.pine, maxW: W - 70 });
  if (m.motto) text(m.motto, W / 2, 19, 3.4, { color: T.soft, maxW: W - 70 });
  line(M, 31, W - M, 31, T.pine, 0.8);
  line(M, 32.4, W - M, 32.4, T.gold, 0.5);
  text(t.title, W / 2, 38, 5, { bold: true });
  text(`${t.cls}: ${s.title}`, M, 38, 3.8, { bold: true, align: "left", maxW: 90 });
  text(`${t.year}: ${m.year}`, W - M, 38, 3.8, { bold: true, align: "right", maxW: 90 });

  // Subject summary (measured first so the grid can use the remaining height)
  const summary = new Map<string, TimetableCell & { n: number }>();
  for (const p of s.periods) for (const d of s.days) {
    const c = s.cell(d, p.period);
    if (!c) continue;
    const key = `${c.subject}|${c.teacher}`;
    summary.set(key, { ...c, n: (summary.get(key)?.n ?? 0) + 1 });
  }
  const items = [...summary.values()];
  const perCol = Math.ceil(items.length / 3);
  const rowS = Math.min(4.4, 32 / Math.max(perCol, 1));
  const summaryH = items.length ? 5.5 + perCol * rowS : 0;

  // Grid
  const top = 44, bottom = H - 30 - summaryH - 3;
  const gw = W - M * 2, firstW = 28, headH = 9;
  const colW = (gw - firstW) / s.days.length;
  const gaps = s.periods.map((p, i) => {
    if (s.breaks) return s.breaks[p.period] ?? null;
    const prev = s.periods[i - 1];
    return prev?.end && p.time > prev.end ? `Break · ${prev.end}–${p.time}` : null;
  });
  const brkUnits = gaps.filter(Boolean).length * 0.4;
  const rowH = Math.min(18, (bottom - top - headH) / (s.periods.length + brkUnits));
  const brkH = rowH * 0.4;
  const gridH = headH + rowH * s.periods.length + brkH * gaps.filter(Boolean).length;
  rect(M, top, gw, headH, T.pine);
  text(t.period, M + firstW / 2, top + headH / 2, 3.5, { bold: true, color: "#ffffff", maxW: firstW - 3 });
  s.days.forEach((d, i) => text(t.days[d], M + firstW + colW * (i + 0.5), top + headH / 2, 3.8, { bold: true, color: "#ffffff", maxW: colW - 3 }));
  let y = top + headH;
  const breakXs: [number, number][] = [];
  s.periods.forEach((p, r) => {
    const gap = gaps[r];
    if (gap) {
      rect(M, y, gw, brkH, T.paper);
      text(gap, M + gw / 2, y + brkH / 2, Math.min(3, brkH * 0.6), { bold: true, color: T.soft });
      breakXs.push([y, y + brkH]);
      y += brkH;
      line(M, y, M + gw, y);
    }
    if (r % 2) rect(M, y, gw, rowH, T.paper);
    text(`P${p.period}`, M + firstW / 2, y + rowH * 0.34, Math.min(3.8, rowH * 0.3), { bold: true });
    text(p.end ? `${p.time}–${p.end}` : p.time, M + firstW / 2, y + rowH * 0.7, Math.min(3, rowH * 0.24), { color: T.soft, maxW: firstW - 3 });
    s.days.forEach((d, i) => {
      const x = M + firstW + colW * i, cx = x + colW / 2;
      const c = s.cell(d, p.period);
      if (!c) return text("—", cx, y + rowH / 2, 3.2, { color: T.soft });
      rect(x + 0.6, y + 0.8, 1.2, rowH - 1.6, c.color);
      text(c.subject, cx, y + rowH * 0.34, Math.min(3.8, rowH * 0.3), { bold: true, maxW: colW - 6 });
      text([c.teacher, c.room].filter(Boolean).join(" · "), cx, y + rowH * 0.72, Math.min(2.8, rowH * 0.22), { color: T.soft, maxW: colW - 6 });
    });
    y += rowH;
    line(M, y, M + gw, y);
  });
  line(M, top, M, top + gridH);
  line(M + gw, top, M + gw, top + gridH);
  // Day dividers skip break rows, which span the whole width.
  const segs: [number, number][] = [];
  let from = top;
  for (const [a, b] of breakXs) { segs.push([from, a]); from = b; }
  segs.push([from, top + gridH]);
  for (let i = 0; i < s.days.length; i++) {
    const x = M + firstW + colW * i;
    for (const [a, b] of segs) line(x, a, x, b);
  }

  // Summary in three columns
  if (items.length) {
    const y0 = top + gridH + 5, blockW = gw / 3;
    for (let col = 0; col < Math.ceil(items.length / perCol); col++) {
      const x = M + blockW * col;
      text(t.subject, x + 3, y0, 2.8, { bold: true, color: T.pine, align: "left", maxW: 34 });
      text(t.teacher, x + 40, y0, 2.8, { bold: true, color: T.pine, align: "left", maxW: 34 });
      text(t.weekly, x + blockW - 5, y0, 2.8, { bold: true, color: T.pine, align: "right", maxW: 16 });
      line(x, y0 + 2.4, x + blockW - 4, y0 + 2.4, T.pine, 0.3);
      items.slice(col * perCol, (col + 1) * perCol).forEach((it, r) => {
        const y = y0 + 3 + rowS * (r + 0.5), size = Math.min(2.8, rowS * 0.7);
        rect(x, y - 1, 1.8, 2, it.color);
        text(it.subject, x + 3, y, size, { align: "left", maxW: 35 });
        text(it.teacher, x + 40, y, size, { align: "left", maxW: blockW - 56 });
        text(String(it.n), x + blockW - 5, y, size, { align: "right" });
      });
    }
  }

  // Signatures (space between them is left blank for the stamp), issue date
  const sy = H - 17;
  [[t.director, M], [t.head, W - M - 75]].forEach(([label, x]) => {
    line(x as number, sy, (x as number) + 75, sy, T.ink, 0.3);
    text(label as string, (x as number) + 37.5, sy + 4, 3.2, { bold: true, maxW: 75 });
  });
  text(`${t.issued}: ${formatCalendarDate(new Date(), { day: true, month: "short", year: true }, getLang())}`, W - M, H - 4, 2.6, { color: T.soft, align: "right" });
}

/** One sheet on a canvas (the on-screen preview). */
export function renderTimetablePage(s: TimetableSheet, m: TimetableMeta, logo: CanvasImageSource | null): HTMLCanvasElement {
  const T = (m.schoolColors && logo ? logoTheme(logo) : null) ?? C;
  const canvas = document.createElement("canvas");
  canvas.width = W * PX; canvas.height = H * PX;
  const g = canvas.getContext("2d")!;
  g.scale(PX, PX);
  g.textBaseline = "middle";
  g.fillStyle = "#ffffff"; g.fillRect(0, 0, W, H);
  const d: Draw = {
    rect: (x, y, w, h, fill) => { g.fillStyle = fill; g.fillRect(x, y, w, h); },
    pill: (x, y, w, h, fill) => { g.fillStyle = fill; g.beginPath(); g.roundRect(x, y, w, h, h / 2); g.fill(); },
    line: (x1, y1, x2, y2, color = T.mist, width = 0.25) => { g.strokeStyle = color; g.lineWidth = width; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); },
    text: (str, x, y, size, o = {}) => {
      const set = (px: number) => { g.font = `${o.bold ? 700 : 400} ${px}px ${FONT}`; };
      set(size);
      const width = g.measureText(str).width;
      if (o.maxW && width > o.maxW) set(size * (o.maxW / width));
      g.fillStyle = o.color ?? T.ink; g.textAlign = o.align ?? "center";
      g.fillText(str, x, y);
    },
    image: () => { /* the logo is drawn below from the decoded image */ },
  };
  drawTimetable(d, s, m, T, false);
  if (logo && m.logo) {
    const w = m.logo.ratio >= 1 ? 22 : 22 * m.logo.ratio;
    g.drawImage(logo, M + (22 - w) / 2, 8, w, w / m.logo.ratio);
  }
  return canvas;
}

/** Builds the PDF once (real vector text); `pages` are canvas pictures used only for the on-screen preview. */
export async function buildTimetablePdf(sheets: TimetableSheet[], meta: TimetableMeta) {
  const { jsPDF } = await import("jspdf");
  let logo: HTMLImageElement | null = null;
  if (meta.logo) {
    const img = new Image();
    img.src = meta.logo.dataUrl;
    try { await img.decode(); logo = img; } catch { /* export without logo */ }
  }
  await document.fonts?.ready; // preview canvas fonts
  const T = (meta.schoolColors && logo ? logoTheme(logo) : null) ?? C;
  const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "landscape", compress: true });

  const strings: string[] = [meta.schoolName, meta.motto, meta.year, ...Object.values(L[meta.lang]).flat() as string[]];
  const collector = collectTexts(strings);
  for (const s of sheets) drawTimetable(collector, s, meta, T, !!logo);
  await addSchoolFonts(doc, strings);
  doc.setProperties({ title: `${meta.schoolName} - ${L[meta.lang].title}`, subject: meta.year });

  const pdf = pdfDraw(doc);
  sheets.forEach((s, i) => {
    if (i) doc.addPage();
    drawTimetable(pdf, s, meta, T, !!logo);
  });
  const pages = sheets.map((s) => renderTimetablePage(s, meta, logo).toDataURL("image/jpeg", 0.92));
  return { doc, pages };
}
