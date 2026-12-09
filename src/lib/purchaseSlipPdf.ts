import type { jsPDF as JsPDF } from "jspdf";
import { getLang } from "./i18n";
import { formatCalendarDate } from "./calendar";
import type { PdfLogo } from "./pdfLogo";
import plex400Url from "../assets/fonts/plex-sans-400.ttf?url";
import plex600Url from "../assets/fonts/plex-sans-600.ttf?url";
import plex700Url from "../assets/fonts/plex-sans-700.ttf?url";
import eth400Url from "../assets/fonts/noto-ethiopic-400.ttf?url";
import eth600Url from "../assets/fonts/noto-ethiopic-600.ttf?url&no-inline";

/** Purchase slip, laid out like the school's Excel payment slip: letterhead with the three
 *  school names and contacts, the material table, payment description, the account to pay
 *  into and signatures for the storekeeper audit.
 *
 *  The layout is written once against a small drawing interface and drawn two ways:
 *  as a real vector PDF (jsPDF, embedded IBM Plex Sans + Noto Sans Ethiopic, selectable text)
 *  for printing, and on a canvas with the same fonts for the on-screen preview.
 *  Page: A5 landscape (half of A4). */

export interface SlipLine { material: string; qty: number; unit_price: number; additional?: number; line_total?: number; paid?: number }
export interface SlipData {
  slipNo: string;            // "" for an unsaved (print-only) slip
  date: string;              // YYYY-MM-DD
  requester: string;
  buyer: string;
  notes: string;
  accountName: string;
  accountNo: string;
  paymentStatus?: string;    // Purchase book only: Cash Paid / Bank Transfer / Loan
  lines: SlipLine[];
}
export interface SlipMeta { schoolName: string; logo: PdfLogo | null }

/** Letterhead text, as on the school's Excel slip. The first name is the main (English) one. */
export const SLIP_LETTERHEAD = {
  names: ["MATIF MATI ACADEMY", "AKKAADAMII MAATIIF MAATII", "ማቲፍ ማቲ አካዳሚ"],
  contacts: [
    { label: "Tel", text: "047 211 1155" },
    { label: "Mobile", text: "0911 753 054" },
    { label: "Email", text: "matifacademy888@gmail.com" },
    { label: "Address", text: "Jimma City, in front of Jimma University" },
  ],
};

/** Most materials that fit legibly on one slip. */
export const MAX_SLIP_LINES = 12;

const W = 210;    // A5 landscape
const H = 148.5;
const M = 8;

/* app theme (src/index.css) */
const PINE = "#16352a";
const PINE_50 = "#edf4ef";
const GOLD = "#eeb73f";
const GOLD_300 = "#f5cd6d";
const INK = "#1b2620";
const SOFT = "#5d6b62";
const RULE = "#9fb0a5";
const GRID = "#d3dbd0";
const RUST = "#a63f2f";

const r2 = (v: number) => Math.round(v * 100) / 100;
const fmt = (v: number) => (Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtQty = (v: number) => (Number(v) || 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
const fmtDate = (d: string) => { const [y, m, day] = d.split("-").map(Number); return formatCalendarDate(new Date(y, m - 1, day), { day: true, month: "short", year: true }, getLang()); };
/** Paid so far on a line (purchase book only): the stored amount, else everything unless the slip is a loan. */
export const linePaid = (l: SlipLine, loan: boolean) => r2(Math.min(l.paid ?? (loan ? 0 : lineTotal(l)), lineTotal(l)));
export const lineTotal = (l: SlipLine) => l.line_total ?? r2(r2((Number(l.qty) || 0) * (Number(l.unit_price) || 0)) + r2(Number(l.additional) || 0));

/* ---------------------------------------------------------------- amount in words */
const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve",
  "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
function below1000(n: number): string {
  const h = Math.floor(n / 100), rest = n % 100;
  const parts: string[] = [];
  if (h) parts.push(`${ONES[h]} Hundred`);
  if (rest) parts.push(rest < 20 ? ONES[rest] : TENS[Math.floor(rest / 10)] + (rest % 10 ? `-${ONES[rest % 10]}` : ""));
  return parts.join(" ");
}
function intWords(n: number): string {
  if (n === 0) return "Zero";
  const scales: [number, string][] = [[1e9, "Billion"], [1e6, "Million"], [1e3, "Thousand"], [1, ""]];
  const out: string[] = [];
  for (const [size, name] of scales) {
    const chunk = Math.floor(n / size) % 1000;
    if (chunk) out.push(`${below1000(chunk)}${name ? ` ${name}` : ""}`);
  }
  return out.join(" ");
}
/** 6610.5 -> "Six Thousand Six Hundred Ten Birr and Fifty Cents Only" */
export function amountInWords(v: number): string {
  const cents = Math.round((Number(v) || 0) * 100);
  const birr = Math.floor(cents / 100), c = cents % 100;
  return `${intWords(birr)} Birr${c ? ` and ${intWords(c)} Cent${c === 1 ? "" : "s"}` : ""} Only`;
}

/* ---------------------------------------------------------------- fonts */
type FontKey = "plex400" | "plex600" | "plex700" | "eth400" | "eth600";
const FONT_URLS: Record<FontKey, string> = { plex400: plex400Url, plex600: plex600Url, plex700: plex700Url, eth400: eth400Url, eth600: eth600Url };
const fontBytes = new Map<FontKey, Promise<ArrayBuffer>>();
const loadBytes = (k: FontKey) => {
  if (!fontBytes.has(k)) {
    const p = fetch(FONT_URLS[k]).then((r) => { if (!r.ok) throw new Error(`font ${r.status}`); return r.arrayBuffer(); });
    p.catch(() => fontBytes.delete(k));
    fontBytes.set(k, p);
  }
  return fontBytes.get(k)!;
};
const ETHIOPIC = /[ሀ-᎟ⶀ-⷟]/;
const LETTERHEAD_AM = SLIP_LETTERHEAD.names.filter((s) => ETHIOPIC.test(s));
/** Picks the font for a string: Plex for Latin; Noto Sans Ethiopic for anything with Amharic. */
function pickFont(str: string, weight: number): FontKey {
  if (ETHIOPIC.test(str)) return weight >= 600 && LETTERHEAD_AM.includes(str) ? "eth600" : "eth400";
  return weight >= 700 ? "plex700" : weight >= 600 ? "plex600" : "plex400";
}

/* ---------------------------------------------------------------- drawing interface */
interface TextOpt { size: number; weight?: 400 | 600 | 700; color?: string; align?: "left" | "center" | "right"; maxW?: number }
interface Pen {
  rect(x: number, y: number, w: number, h: number, o: { fill?: string; stroke?: string; lw?: number }): void;
  line(x1: number, y1: number, x2: number, y2: number, color: string, lw: number): void;
  /** Text centred vertically on y, shrunk to maxW. Sizes are in mm (cap-to-descender em). Returns drawn width. */
  text(str: string, x: number, y: number, o: TextOpt): number;
  image(src: string, x: number, y: number, w: number, h: number): void;
}

const PT_PER_MM = 72 / 25.4;

class PdfPen implements Pen {
  constructor(private doc: JsPDF, private ox = 0, private oy = 0) {}
  rect(x: number, y: number, w: number, h: number, o: { fill?: string; stroke?: string; lw?: number }) {
    if (o.fill) this.doc.setFillColor(o.fill);
    if (o.stroke) { this.doc.setDrawColor(o.stroke); this.doc.setLineWidth(o.lw ?? 0.2); }
    this.doc.rect(this.ox + x, this.oy + y, w, h, o.fill && o.stroke ? "FD" : o.fill ? "F" : "S");
  }
  line(x1: number, y1: number, x2: number, y2: number, color: string, lw: number) {
    this.doc.setDrawColor(color); this.doc.setLineWidth(lw);
    this.doc.line(this.ox + x1, this.oy + y1, this.ox + x2, this.oy + y2);
  }
  text(str: string, x: number, y: number, o: TextOpt) {
    if (!str) return 0;
    this.doc.setFont(pickFont(str, o.weight ?? 400), "normal");
    let size = o.size;
    this.doc.setFontSize(size * PT_PER_MM);
    let w = this.doc.getTextWidth(str);
    if (o.maxW && w > o.maxW) { size *= o.maxW / w; this.doc.setFontSize(size * PT_PER_MM); w = o.maxW; }
    this.doc.setTextColor(o.color ?? INK);
    this.doc.text(str, this.ox + x, this.oy + y, { align: o.align ?? "left", baseline: "middle" });
    return w;
  }
  image(src: string, x: number, y: number, w: number, h: number) {
    this.doc.addImage(src, "PNG", this.ox + x, this.oy + y, w, h, undefined, "FAST");
  }
}

const CANVAS_FAMILY: Record<FontKey, string> = { plex400: "SlipPlex", plex600: "SlipPlex", plex700: "SlipPlex", eth400: "SlipEth", eth600: "SlipEth" };
class CanvasPen implements Pen {
  constructor(private g: CanvasRenderingContext2D, private images: Map<string, HTMLImageElement>) {}
  rect(x: number, y: number, w: number, h: number, o: { fill?: string; stroke?: string; lw?: number }) {
    if (o.fill) { this.g.fillStyle = o.fill; this.g.fillRect(x, y, w, h); }
    if (o.stroke) { this.g.strokeStyle = o.stroke; this.g.lineWidth = o.lw ?? 0.2; this.g.strokeRect(x, y, w, h); }
  }
  line(x1: number, y1: number, x2: number, y2: number, color: string, lw: number) {
    this.g.strokeStyle = color; this.g.lineWidth = lw;
    this.g.beginPath(); this.g.moveTo(x1, y1); this.g.lineTo(x2, y2); this.g.stroke();
  }
  text(str: string, x: number, y: number, o: TextOpt) {
    if (!str) return 0;
    const k = pickFont(str, o.weight ?? 400);
    const weight = k === "plex700" ? 700 : k === "plex600" || k === "eth600" ? 600 : 400;
    const set = (s: number) => { this.g.font = `${weight} ${s}px ${CANVAS_FAMILY[k]}, "IBM Plex Sans", "Noto Sans Ethiopic", sans-serif`; };
    set(o.size);
    let w = this.g.measureText(str).width;
    if (o.maxW && w > o.maxW) { set(o.size * (o.maxW / w)); w = o.maxW; }
    this.g.fillStyle = o.color ?? INK; this.g.textAlign = o.align ?? "left"; this.g.textBaseline = "middle";
    this.g.fillText(str, x, y);
    return w;
  }
  image(src: string, x: number, y: number, w: number, h: number) {
    const img = this.images.get(src);
    if (img) this.g.drawImage(img, x, y, w, h);
  }
}

/* ---------------------------------------------------------------- layout */
/** Pine letterhead band with logo, the three school names and contacts. Returns its height. */
function drawLetterhead(p: Pen, meta: SlipMeta): number {
  const x0 = M;
  const headH = 24;
  p.rect(0, 0, W, headH, { fill: PINE });
  p.rect(0, headH, W, 0.8, { fill: GOLD });
  let hx = x0;
  if (meta.logo) {
    const size = 16, ty = (headH - size) / 2;
    p.rect(x0, ty, size, size, { fill: "#ffffff" });
    const iw = meta.logo.ratio >= 1 ? size - 2.4 : (size - 2.4) * meta.logo.ratio;
    const ih = iw / meta.logo.ratio;
    p.image(meta.logo.dataUrl, x0 + (size - iw) / 2, ty + (size - ih) / 2, iw, ih);
    hx = x0 + size + 4;
  }
  const contactX = W - M - 66;
  const [main, ...others] = SLIP_LETTERHEAD.names.length ? SLIP_LETTERHEAD.names : [meta.schoolName || "School"];
  const nameW = contactX - hx - 8;
  p.text(main, hx, 8.4, { size: 5.4, weight: 700, color: "#ffffff", maxW: nameW });
  others.forEach((nm, i) => p.text(nm, hx, 13.9 + i * 4.5, { size: 3.1, weight: 600, color: i === 0 ? GOLD_300 : "#d6e4db", maxW: nameW }));
  p.line(contactX - 4, 4.5, contactX - 4, headH - 4.5, "#3d5e50", 0.25);
  SLIP_LETTERHEAD.contacts.forEach((c, i) => {
    const y = 5.6 + i * 4.3;
    p.text(c.label, contactX, y, { size: 2.6, weight: 600, color: GOLD_300 });
    p.text(c.text, contactX + 13, y, { size: 2.9, color: "#ffffff", maxW: W - M - contactX - 13 });
  });
  return headH;
}

function drawSlip(p: Pen, s: SlipData, meta: SlipMeta) {
  const x0 = M, x1 = W - M, cw = x1 - x0;

  const headH = drawLetterhead(p, meta);

  /* title, number and date */
  const ty = headH + 7.2;
  p.text("PURCHASE SLIP", x0, ty, { size: 5, weight: 700, color: PINE });
  const lw = 12;
  p.text("No.", x1 - 40, ty - 2.3, { size: 2.9, color: SOFT });
  p.text(s.slipNo || "Draft – not saved", x1, ty - 2.3, { size: 3.1, weight: 600, color: s.slipNo ? INK : RUST, align: "right", maxW: 40 - lw + 4 });
  p.text("Date", x1 - 40, ty + 2.4, { size: 2.9, color: SOFT });
  p.text(fmtDate(s.date), x1, ty + 2.4, { size: 3.1, weight: 600, align: "right" });

  /* name / bought by */
  const ny = headH + 16.5;
  const field = (label: string, value: string, fx: number, fw: number) => {
    const w = p.text(label, fx, ny, { size: 3.1, weight: 600 });
    p.text(value, fx + w + 2, ny - 0.2, { size: 3.3, maxW: fw - w - 4 });
    p.line(fx + w + 1.2, ny + 2.2, fx + fw, ny + 2.2, RULE, 0.18);
  };
  field("Name:", s.requester, x0, cw * 0.56 - 4);
  field("Bought by:", s.buyer, x0 + cw * 0.56 + 2, cw * 0.44 - 2);

  /* table */
  const bottomTop = H - M - 33 - (s.paymentStatus ? 10.4 : 0);   // room for the Paid + Remaining rows
  const wordsY = bottomTop - 4.2;
  const noteY = wordsY - 4.4;
  const tTop = ny + 6.5;
  const tBottomMax = (s.notes ? noteY : wordsY) - 3.6;
  const headRowH = 6.2;
  const showPaid = !!s.paymentStatus;                 // purchase book slips also show Paid + Remaining
  const isLoan = /loan/i.test(s.paymentStatus ?? "");
  const cols = showPaid ? [
    { label: "NO.", w: 9, align: "center" as const },
    { label: "DESCRIPTION", w: 0, align: "left" as const },
    { label: "QTY", w: 13, align: "center" as const },
    { label: "PRICE", w: 21, align: "right" as const },
    { label: "ADDITIONAL", w: 20, align: "right" as const },
    { label: "TOTAL", w: 23, align: "right" as const },
    { label: "PAID", w: 23, align: "right" as const },
    { label: "REMAINING", w: 23, align: "right" as const },
  ] : [
    { label: "NO.", w: 10, align: "center" as const },
    { label: "DESCRIPTION", w: 0, align: "left" as const },
    { label: "QUANTITY", w: 18, align: "center" as const },
    { label: "PRICE", w: 25, align: "right" as const },
    { label: "ADDITIONAL", w: 24, align: "right" as const },
    { label: "TOTAL", w: 28, align: "right" as const },
  ];
  cols[1].w = cw - cols.reduce((a, c) => a + c.w, 0);
  const cx: number[] = []; cols.reduce((a, c) => { cx.push(a); return a + c.w; }, x0);
  const tx = (j: number) => cols[j].align === "left" ? cx[j] + 2 : cols[j].align === "right" ? cx[j] + cols[j].w - 2 : cx[j] + cols[j].w / 2;
  const avail = tBottomMax - tTop - headRowH;
  const shown = Math.max(s.lines.length, Math.floor(avail / 5.4)); // blank rows fill a short slip, like the paper form
  const rowH = Math.min(5.4, Math.max(3.5, avail / shown));
  const tBottom = tTop + headRowH + rowH * shown;
  const fs = Math.min(3.1, rowH * 0.6);

  p.rect(x0, tTop, cw, headRowH, { fill: PINE });
  cols.forEach((c, j) => p.text(c.label, tx(j), tTop + headRowH / 2, { size: 2.5, weight: 600, color: "#ffffff", align: c.align, maxW: c.w - 3 }));
  for (let i = 1; i < shown; i++) p.line(x0, tTop + headRowH + i * rowH, x1, tTop + headRowH + i * rowH, GRID, 0.12);
  cx.slice(1).forEach((x) => p.line(x, tTop + headRowH, x, tBottom, GRID, 0.12));
  s.lines.forEach((l, i) => {
    const mid = tTop + headRowH + i * rowH + rowH / 2;
    const add = Number(l.additional) || 0;
    p.text(String(i + 1), tx(0), mid, { size: fs, color: SOFT, align: "center" });
    p.text(l.material, tx(1), mid, { size: fs, maxW: cols[1].w - 4 });
    p.text(fmtQty(l.qty), tx(2), mid, { size: fs, align: "center", maxW: cols[2].w - 3 });
    p.text(fmt(l.unit_price), tx(3), mid, { size: fs, align: "right", maxW: cols[3].w - 4 });
    p.text(add ? fmt(add) : "–", tx(4), mid, { size: fs, align: "right", color: add ? INK : SOFT, maxW: cols[4].w - 4 });
    p.text(fmt(lineTotal(l)), tx(5), mid, { size: fs, weight: 600, align: "right", maxW: cols[5].w - 4 });
    if (showPaid) {
      const paid = linePaid(l, isLoan), left = r2(lineTotal(l) - paid);
      p.text(fmt(paid), tx(6), mid, { size: fs, align: "right", maxW: cols[6].w - 4 });
      p.text(left > 0 ? fmt(left) : "–", tx(7), mid, { size: fs, weight: left > 0 ? 700 : 400, align: "right", color: left > 0 ? "#b42318" : SOFT, maxW: cols[7].w - 4 });
    }
  });
  p.rect(x0, tTop, cw, tBottom - tTop, { stroke: RULE, lw: 0.3 });

  /* totals */
  const totalQty = s.lines.reduce((a, l) => a + (Number(l.qty) || 0), 0);
  const totalAdd = r2(s.lines.reduce((a, l) => a + (Number(l.additional) || 0), 0));
  const totalAll = r2(s.lines.reduce((a, l) => a + lineTotal(l), 0));

  if (s.notes) {
    const w = p.text("Note:", x0, noteY, { size: 2.9, weight: 600, color: SOFT });
    p.text(s.notes, x0 + w + 1.6, noteY, { size: 2.9, color: SOFT, maxW: cw - w - 2 });
  }
  const ww = p.text("Amount in words:", x0, wordsY, { size: 2.9, weight: 600 });
  p.text(amountInWords(totalAll), x0 + ww + 1.6, wordsY, { size: 2.9, maxW: cw - ww - 2 });

  /* payment description */
  const pw = 82, pTop = bottomTop, rh = 5.2;
  const rows: [string, string][] = [
    ["Total quantity", fmtQty(totalQty)],
    ["Additional payment", fmt(totalAdd)],
  ];
  if (s.paymentStatus) {
    const paidAll = r2(s.lines.reduce((a, l) => a + linePaid(l, isLoan), 0));
    rows.push(["Paid", fmt(paidAll)], ["Remaining", fmt(r2(totalAll - paidAll))], ["Payment status", s.paymentStatus]);
  }
  p.rect(x0, pTop, pw, rh, { fill: PINE_50 });
  p.text("PAYMENT DESCRIPTION", x0 + 2.5, pTop + rh / 2, { size: 2.6, weight: 700, color: PINE });
  rows.forEach(([k, v], i) => {
    const ry = pTop + rh * (i + 1);
    p.line(x0, ry, x0 + pw, ry, GRID, 0.12);
    p.text(k, x0 + 2.5, ry + rh / 2, { size: 2.9, color: SOFT });
    p.text(v, x0 + pw - 2.5, ry + rh / 2, { size: 2.9, weight: 600, align: "right" });
  });
  const tY = pTop + rh * (rows.length + 1);
  const totH = 6.6;
  p.rect(x0, tY, pw, totH, { fill: PINE_50 });
  p.line(x0, tY, x0 + pw, tY, RULE, 0.25);
  p.text("TOTAL PAYMENT", x0 + 2.5, tY + totH / 2, { size: 2.9, weight: 700, color: PINE });
  p.text(`${fmt(totalAll)} ETB`, x0 + pw - 2.5, tY + totH / 2, { size: 3.8, weight: 700, color: PINE, align: "right", maxW: pw - 34 });
  const pH = tY + totH - pTop;
  p.rect(x0, pTop, pw, pH, { stroke: RULE, lw: 0.3 });

  /* account + signatures */
  const rx = x0 + pw + 8, rw = x1 - rx;
  if (s.accountName || s.accountNo) {
    const acc = (label: string, value: string, y: number) => {
      p.text(label, rx, y, { size: 2.9, weight: 600 });
      p.text(value || "–", rx + 24, y, { size: 3.2, weight: 600, color: PINE, maxW: rw - 24 });
    };
    acc("Account name:", s.accountName, pTop + 2.6);
    acc("Account no.:", s.accountNo, pTop + 7.4);
  }
  const sigY = pTop + pH - 4;
  const sw = rw / 3;
  ["Requester", "Bought by", "Storekeeper"].forEach((label, i) => {
    const sx = rx + i * sw;
    const w = sw - 5;
    p.line(sx, sigY, sx + w, sigY, INK, 0.2);
    p.text(label, sx, sigY + 2.6, { size: 2.7, weight: 600, maxW: w });
  });

  /* disclaimer, in the bottom margin */
  p.text("This receipt is for use within the school only.", W / 2, H - 4, { size: 2.6, weight: 600, color: SOFT, align: "center", maxW: cw });
}

/* ---------------------------------------------------------------- fee receipt (same look as the slip) */
export interface FeeReceiptPayment { date: string; method: string; bank?: string; reference?: string; amount: number }
export interface FeeReceiptData {
  regId: string; studentName: string; feeLabel: string; date: string;
  billed: number; paid: number; payments: FeeReceiptPayment[];
}

function drawFeeReceipt(p: Pen, d: FeeReceiptData, meta: SlipMeta) {
  const x0 = M, x1 = W - M, cw = x1 - x0;
  const headH = drawLetterhead(p, meta);

  const ty = headH + 7.2;
  p.text("FEE RECEIPT", x0, ty, { size: 5, weight: 700, color: PINE });
  p.text("Reg. no.", x1 - 40, ty - 2.3, { size: 2.9, color: SOFT });
  p.text(d.regId || "–", x1, ty - 2.3, { size: 3.1, weight: 600, align: "right", maxW: 28 });
  p.text("Date", x1 - 40, ty + 2.4, { size: 2.9, color: SOFT });
  p.text(fmtDate(d.date), x1, ty + 2.4, { size: 3.1, weight: 600, align: "right" });

  const ny = headH + 16.5;
  const field = (label: string, value: string, fx: number, fw: number) => {
    const w = p.text(label, fx, ny, { size: 3.1, weight: 600 });
    p.text(value, fx + w + 2, ny - 0.2, { size: 3.3, maxW: fw - w - 4 });
    p.line(fx + w + 1.2, ny + 2.2, fx + fw, ny + 2.2, RULE, 0.18);
  };
  field("Student:", d.studentName, x0, cw * 0.56 - 4);
  field("Fee item:", d.feeLabel, x0 + cw * 0.56 + 2, cw * 0.44 - 2);

  const outstanding = r2(Math.max(0, d.billed - d.paid));
  const bottomTop = H - M - 33;
  const wordsY = bottomTop - 4.2;
  const tTop = ny + 6.5, tBottomMax = wordsY - 3.6, headRowH = 6.2;
  const cols = [
    { label: "NO.", w: 10, align: "center" as const },
    { label: "DATE", w: 24, align: "left" as const },
    { label: "METHOD", w: 32, align: "left" as const },
    { label: "BANK", w: 34, align: "left" as const },
    { label: "REFERENCE", w: 0, align: "left" as const },
    { label: "AMOUNT", w: 30, align: "right" as const },
  ];
  cols[4].w = cw - cols.reduce((a, c) => a + c.w, 0);
  const cx: number[] = []; cols.reduce((a, c) => { cx.push(a); return a + c.w; }, x0);
  const tx = (j: number) => cols[j].align === "left" ? cx[j] + 2 : cols[j].align === "right" ? cx[j] + cols[j].w - 2 : cx[j] + cols[j].w / 2;
  const avail = tBottomMax - tTop - headRowH;
  const maxRows = Math.floor(avail / 5.4);
  const hidden = Math.max(0, d.payments.length - maxRows);
  const rows = d.payments.slice(hidden);                       // newest payments if they don't all fit
  const shown = Math.max(rows.length, maxRows);
  const rowH = Math.min(5.4, Math.max(3.5, avail / shown));
  const tBottom = tTop + headRowH + rowH * shown;
  const fs = Math.min(3.1, rowH * 0.6);

  p.rect(x0, tTop, cw, headRowH, { fill: PINE });
  cols.forEach((c, j) => p.text(c.label, tx(j), tTop + headRowH / 2, { size: 2.5, weight: 600, color: "#ffffff", align: c.align, maxW: c.w - 3 }));
  for (let i = 1; i < shown; i++) p.line(x0, tTop + headRowH + i * rowH, x1, tTop + headRowH + i * rowH, GRID, 0.12);
  cx.slice(1).forEach((x) => p.line(x, tTop + headRowH, x, tBottom, GRID, 0.12));
  rows.forEach((r, i) => {
    const mid = tTop + headRowH + i * rowH + rowH / 2;
    p.text(String(hidden + i + 1), tx(0), mid, { size: fs, color: SOFT, align: "center" });
    p.text(fmtDate(r.date), tx(1), mid, { size: fs, maxW: cols[1].w - 4 });
    p.text(r.method, tx(2), mid, { size: fs, maxW: cols[2].w - 4 });
    p.text(r.bank || "–", tx(3), mid, { size: fs, color: r.bank ? INK : SOFT, maxW: cols[3].w - 4 });
    p.text(r.reference || "–", tx(4), mid, { size: fs, color: r.reference ? INK : SOFT, maxW: cols[4].w - 4 });
    p.text(fmt(r.amount), tx(5), mid, { size: fs, weight: 600, align: "right", maxW: cols[5].w - 4 });
  });
  p.rect(x0, tTop, cw, tBottom - tTop, { stroke: RULE, lw: 0.3 });

  const ww = p.text("Amount in words:", x0, wordsY, { size: 2.9, weight: 600 });
  p.text(amountInWords(d.paid), x0 + ww + 1.6, wordsY, { size: 2.9, maxW: cw - ww - 2 });
  if (hidden) p.text(`Showing the latest ${rows.length} of ${d.payments.length} payments`, x1, tBottom + 2.2, { size: 2.4, color: SOFT, align: "right" });

  const pw = 82, pTop = bottomTop, rh = 5.2;
  const lines: [string, string, string?][] = [
    ["Fee item", d.feeLabel],
    ["Billed", fmt(d.billed)],
    ["Paid to date", fmt(d.paid)],
    ["Outstanding", fmt(outstanding), outstanding > 0 ? "#b42318" : undefined],
  ];
  p.rect(x0, pTop, pw, rh, { fill: PINE_50 });
  p.text("PAYMENT DESCRIPTION", x0 + 2.5, pTop + rh / 2, { size: 2.6, weight: 700, color: PINE });
  lines.forEach(([k, v, c], i) => {
    const ry = pTop + rh * (i + 1);
    p.line(x0, ry, x0 + pw, ry, GRID, 0.12);
    p.text(k, x0 + 2.5, ry + rh / 2, { size: 2.9, color: SOFT });
    p.text(v, x0 + pw - 2.5, ry + rh / 2, { size: 2.9, weight: 600, align: "right", color: c, maxW: pw - 34 });
  });
  const tY = pTop + rh * (lines.length + 1), totH = 6.6;
  p.rect(x0, tY, pw, totH, { fill: PINE_50 });
  p.line(x0, tY, x0 + pw, tY, RULE, 0.25);
  p.text("TOTAL PAID", x0 + 2.5, tY + totH / 2, { size: 2.9, weight: 700, color: PINE });
  p.text(`${fmt(d.paid)} ETB`, x0 + pw - 2.5, tY + totH / 2, { size: 3.8, weight: 700, color: PINE, align: "right", maxW: pw - 34 });
  const pH = tY + totH - pTop;
  p.rect(x0, pTop, pw, pH, { stroke: RULE, lw: 0.3 });

  const rx = x0 + pw + 8, rw = x1 - rx;
  const status = d.paid >= d.billed && d.billed > 0 ? "PAID IN FULL" : d.paid > 0 ? "PARTIALLY PAID" : "UNPAID";
  p.text(status, rx, pTop + 4, { size: 4.4, weight: 700, color: outstanding > 0 ? RUST : PINE, maxW: rw });
  const sigY = pTop + pH - 4, sw = rw / 2;
  ["Received by", "Payer"].forEach((label, i) => {
    const sx = rx + i * sw, w = sw - 5;
    p.line(sx, sigY, sx + w, sigY, INK, 0.2);
    p.text(label, sx, sigY + 2.6, { size: 2.7, weight: 600, maxW: w });
  });
  p.text("This receipt is for use within the school only.", W / 2, H - 4, { size: 2.6, weight: 600, color: SOFT, align: "center", maxW: cw });
}

/** A5 landscape fee receipt PDF in the purchase-slip style. */
export async function buildFeeReceiptPdf(d: FeeReceiptData, meta: SlipMeta) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "mm", format: [H, W], orientation: "landscape", compress: true });
  await addSchoolFonts(doc, [d.studentName, d.feeLabel, ...d.payments.flatMap((r) => [r.bank ?? "", r.reference ?? ""])]);
  doc.setProperties({ title: `Fee receipt ${d.regId}`, creator: meta.schoolName || "School" });
  drawFeeReceipt(new PdfPen(doc), d, meta);
  return doc;
}

/* ---------------------------------------------------------------- family receipt: every fee item with its status */
export interface FamilyReceiptItem { label: string; due?: string; billed: number; paid: number }
export interface FamilyReceiptData { regId: string; studentName: string; className?: string; date: string; items: FamilyReceiptItem[] }

const itemStatus = (i: FamilyReceiptItem) => (i.billed > 0 && i.paid >= i.billed ? "PAID" : i.paid > 0 ? "PARTIAL" : "UNPAID");

function drawFamilyReceipt(p: Pen, d: FamilyReceiptData, meta: SlipMeta, chunk: FamilyReceiptItem[], offset: number, page: number, pages: number) {
  const x0 = M, x1 = W - M, cw = x1 - x0;
  const headH = drawLetterhead(p, meta);
  const last = page === pages;

  const ty = headH + 7.2;
  p.text("FAMILY FEE RECEIPT", x0, ty, { size: 5, weight: 700, color: PINE });
  p.text("Reg. no.", x1 - 40, ty - 2.3, { size: 2.9, color: SOFT });
  p.text(d.regId || "–", x1, ty - 2.3, { size: 3.1, weight: 600, align: "right", maxW: 28 });
  p.text("Date", x1 - 40, ty + 2.4, { size: 2.9, color: SOFT });
  p.text(fmtDate(d.date), x1, ty + 2.4, { size: 3.1, weight: 600, align: "right" });

  const ny = headH + 16.5;
  const field = (label: string, value: string, fx: number, fw: number) => {
    const w = p.text(label, fx, ny, { size: 3.1, weight: 600 });
    p.text(value, fx + w + 2, ny - 0.2, { size: 3.3, maxW: fw - w - 4 });
    p.line(fx + w + 1.2, ny + 2.2, fx + fw, ny + 2.2, RULE, 0.18);
  };
  field("Student:", d.studentName, x0, cw * 0.56 - 4);
  field("Class:", d.className || "–", x0 + cw * 0.56 + 2, cw * 0.44 - 2);

  const totalBilled = r2(d.items.reduce((a, i) => a + i.billed, 0));
  const totalPaid = r2(d.items.reduce((a, i) => a + i.paid, 0));
  const outstanding = r2(d.items.reduce((a, i) => a + Math.max(0, i.billed - i.paid), 0));
  const bottomTop = H - M - 33;
  const wordsY = bottomTop - 4.2;
  const tTop = ny + 6.5, headRowH = 6.2;
  const tBottomMax = (last ? wordsY - 3.6 : H - M - 6);
  const cols = [
    { label: "NO.", w: 10, align: "center" as const },
    { label: "FEE ITEM", w: 0, align: "left" as const },
    { label: "DUE", w: 24, align: "left" as const },
    { label: "BILLED", w: 26, align: "right" as const },
    { label: "PAID", w: 26, align: "right" as const },
    { label: "BALANCE", w: 26, align: "right" as const },
    { label: "STATUS", w: 26, align: "center" as const },
  ];
  cols[1].w = cw - cols.reduce((a, c) => a + c.w, 0);
  const cx: number[] = []; cols.reduce((a, c) => { cx.push(a); return a + c.w; }, x0);
  const tx = (j: number) => cols[j].align === "left" ? cx[j] + 2 : cols[j].align === "right" ? cx[j] + cols[j].w - 2 : cx[j] + cols[j].w / 2;
  const avail = tBottomMax - tTop - headRowH;
  const maxRows = Math.max(1, Math.floor(avail / 5.4));
  const shown = last ? Math.max(chunk.length, Math.min(maxRows, 6)) : chunk.length;
  const rowH = Math.min(5.4, avail / shown);
  const tBottom = tTop + headRowH + rowH * shown;
  const fs = Math.min(3.1, rowH * 0.6);

  p.rect(x0, tTop, cw, headRowH, { fill: PINE });
  cols.forEach((c, j) => p.text(c.label, tx(j), tTop + headRowH / 2, { size: 2.5, weight: 600, color: "#ffffff", align: c.align, maxW: c.w - 3 }));
  for (let i = 1; i < shown; i++) p.line(x0, tTop + headRowH + i * rowH, x1, tTop + headRowH + i * rowH, GRID, 0.12);
  cx.slice(1).forEach((x) => p.line(x, tTop + headRowH, x, tBottom, GRID, 0.12));
  chunk.forEach((it, i) => {
    const mid = tTop + headRowH + i * rowH + rowH / 2;
    const st = itemStatus(it), left = r2(Math.max(0, it.billed - it.paid));
    p.text(String(offset + i + 1), tx(0), mid, { size: fs, color: SOFT, align: "center" });
    p.text(it.label, tx(1), mid, { size: fs, weight: 600, maxW: cols[1].w - 4 });
    p.text(it.due ? fmtDate(it.due) : "–", tx(2), mid, { size: fs, color: it.due ? INK : SOFT, maxW: cols[2].w - 4 });
    p.text(fmt(it.billed), tx(3), mid, { size: fs, align: "right", maxW: cols[3].w - 4 });
    p.text(fmt(it.paid), tx(4), mid, { size: fs, align: "right", maxW: cols[4].w - 4 });
    p.text(left > 0 ? fmt(left) : "–", tx(5), mid, { size: fs, weight: 600, align: "right", color: left > 0 ? RUST : SOFT, maxW: cols[5].w - 4 });
    p.text(st, tx(6), mid, { size: fs * 0.9, weight: 700, align: "center", color: st === "PAID" ? PINE : st === "PARTIAL" ? RUST : SOFT, maxW: cols[6].w - 3 });
  });
  p.rect(x0, tTop, cw, tBottom - tTop, { stroke: RULE, lw: 0.3 });

  if (!last) {
    p.text(`Continued on the next page (${page} of ${pages})`, x1, tBottom + 2.6, { size: 2.6, color: SOFT, align: "right" });
    p.text("This receipt is for use within the school only.", W / 2, H - 4, { size: 2.6, weight: 600, color: SOFT, align: "center", maxW: cw });
    return;
  }
  const ww = p.text("Amount in words:", x0, wordsY, { size: 2.9, weight: 600 });
  p.text(amountInWords(totalPaid), x0 + ww + 1.6, wordsY, { size: 2.9, maxW: cw - ww - 2 });

  const pw = 82, pTop = bottomTop, rh = 5.2;
  const lines: [string, string, string?][] = [
    ["Fee items", String(d.items.length)],
    ["Total billed", fmt(totalBilled)],
    ["Outstanding", fmt(outstanding), outstanding > 0 ? "#b42318" : undefined],
  ];
  p.rect(x0, pTop, pw, rh, { fill: PINE_50 });
  p.text("PAYMENT DESCRIPTION", x0 + 2.5, pTop + rh / 2, { size: 2.6, weight: 700, color: PINE });
  lines.forEach(([k, v, c], i) => {
    const ry = pTop + rh * (i + 1);
    p.line(x0, ry, x0 + pw, ry, GRID, 0.12);
    p.text(k, x0 + 2.5, ry + rh / 2, { size: 2.9, color: SOFT });
    p.text(v, x0 + pw - 2.5, ry + rh / 2, { size: 2.9, weight: 600, align: "right", color: c, maxW: pw - 34 });
  });
  const tY = pTop + rh * (lines.length + 1), totH = 6.6;
  p.rect(x0, tY, pw, totH, { fill: PINE_50 });
  p.line(x0, tY, x0 + pw, tY, RULE, 0.25);
  p.text("TOTAL PAID", x0 + 2.5, tY + totH / 2, { size: 2.9, weight: 700, color: PINE });
  p.text(`${fmt(totalPaid)} ETB`, x0 + pw - 2.5, tY + totH / 2, { size: 3.8, weight: 700, color: PINE, align: "right", maxW: pw - 34 });
  const pH = tY + totH - pTop;
  p.rect(x0, pTop, pw, pH, { stroke: RULE, lw: 0.3 });

  const rx = x0 + pw + 8, rw = x1 - rx;
  const overall = d.items.length > 0 && outstanding <= 0 ? "ALL FEES PAID" : totalPaid > 0 ? "PARTIALLY PAID" : "UNPAID";
  p.text(overall, rx, pTop + 4, { size: 4.4, weight: 700, color: outstanding > 0 ? RUST : PINE, maxW: rw });
  const sigY = pTop + pH - 4, sw = rw / 2;
  ["Received by", "Parent / Guardian"].forEach((label, i) => {
    const sx = rx + i * sw, w = sw - 5;
    p.line(sx, sigY, sx + w, sigY, INK, 0.2);
    p.text(label, sx, sigY + 2.6, { size: 2.7, weight: 600, maxW: w });
  });
  p.text("This receipt is for use within the school only.", W / 2, H - 4, { size: 2.6, weight: 600, color: SOFT, align: "center", maxW: cw });
}

/** A5 landscape family receipt listing every fee item with its status; continues on extra pages if the list is long. */
export async function buildFamilyReceiptPdf(d: FamilyReceiptData, meta: SlipMeta) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "mm", format: [H, W], orientation: "landscape", compress: true });
  await addSchoolFonts(doc, [d.studentName, d.className ?? "", ...d.items.map((i) => i.label)]);
  doc.setProperties({ title: `Family receipt ${d.regId}`, creator: meta.schoolName || "School" });
  const perPage = 8;
  const chunks: FamilyReceiptItem[][] = [];
  for (let i = 0; i < d.items.length; i += perPage) chunks.push(d.items.slice(i, i + perPage));
  if (chunks.length === 0) chunks.push([]);
  // the last page also holds the totals box, so move overflow rows to their own page when it would not fit
  const lastRows = chunks[chunks.length - 1].length;
  if (chunks.length > 0 && lastRows > 6) { const spill = chunks[chunks.length - 1].splice(6); chunks.push(spill); }
  chunks.forEach((c, i) => { if (i > 0) doc.addPage([H, W], "landscape"); drawFamilyReceipt(new PdfPen(doc), d, meta, c, chunks.slice(0, i).reduce((a, x) => a + x.length, 0), i + 1, chunks.length); });
  return doc;
}

/* ---------------------------------------------------------------- output */
function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function fontsNeeded(s: SlipData): FontKey[] {
  const keys: FontKey[] = ["plex400", "plex600", "plex700"];
  if (LETTERHEAD_AM.length) keys.push("eth600");
  if ([s.requester, s.buyer, s.notes, s.accountName, ...s.lines.map((l) => l.material)].some((t) => ETHIOPIC.test(t))) keys.push("eth400");
  return keys;
}

/** Builds the PDF. mode "single" = one A5 landscape slip; "sheet" = two on an A4 page with a cut line. */
export async function buildSlipPdf(s: SlipData, meta: SlipMeta, mode: "single" | "sheet") {
  const { jsPDF } = await import("jspdf");
  const keys = fontsNeeded(s);
  const bufs = await Promise.all(keys.map(loadBytes));
  const doc = mode === "single"
    ? new jsPDF({ unit: "mm", format: [H, W], orientation: "landscape", compress: true })
    : new jsPDF({ unit: "mm", format: "a4", orientation: "portrait", compress: true });
  keys.forEach((k, i) => { doc.addFileToVFS(`${k}.ttf`, toBase64(bufs[i])); doc.addFont(`${k}.ttf`, k, "normal"); });
  doc.setProperties({ title: s.slipNo ? `Purchase slip ${s.slipNo}` : "Purchase slip (draft)", creator: meta.schoolName || "School" });
  drawSlip(new PdfPen(doc), s, meta);
  if (mode === "sheet") {
    drawSlip(new PdfPen(doc, 0, H), s, meta);
    doc.setDrawColor(160, 160, 160); doc.setLineWidth(0.15);
    doc.setLineDashPattern([1.5, 1.5], 0);
    doc.line(0, H, W, H);
    doc.setLineDashPattern([], 0);
  }
  return doc;
}

/* preview: same layout on a canvas, with the same font files */
let canvasFonts: Promise<void> | null = null;
function ensureCanvasFonts(): Promise<void> {
  if (!canvasFonts) {
    canvasFonts = (async () => {
      const specs: [FontKey, string, string][] = [
        ["plex400", "SlipPlex", "400"], ["plex600", "SlipPlex", "600"], ["plex700", "SlipPlex", "700"],
        ["eth400", "SlipEth", "400"], ["eth600", "SlipEth", "600"],
      ];
      await Promise.all(specs.map(async ([k, family, weight]) => {
        const face = new FontFace(family, await loadBytes(k), { weight });
        await face.load();
        document.fonts.add(face);
      }));
    })();
    canvasFonts.catch(() => { canvasFonts = null; });
  }
  return canvasFonts;
}

/** A PNG of the slip for the on-screen preview. */
export async function renderSlipPreview(s: SlipData, meta: SlipMeta, pxPerMm = 6): Promise<string> {
  const images = new Map<string, HTMLImageElement>();
  const [, logo] = await Promise.all([
    ensureCanvasFonts().catch(() => undefined),
    meta.logo ? (async () => { const img = new Image(); img.src = meta.logo!.dataUrl; try { await img.decode(); return img; } catch { return null; } })() : null,
  ]);
  if (logo && meta.logo) images.set(meta.logo.dataUrl, logo);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(W * pxPerMm); canvas.height = Math.round(H * pxPerMm);
  const g = canvas.getContext("2d")!;
  g.scale(pxPerMm, pxPerMm);
  g.fillStyle = "#ffffff"; g.fillRect(0, 0, W, H);
  drawSlip(new CanvasPen(g, images), s, meta);
  return canvas.toDataURL("image/png");
}

/* ---------------------------------------------------------------- shared with other school PDFs */
export type PdfFontKey = FontKey;
export const pickPdfFont = pickFont;
/** Embeds IBM Plex Sans (+ Noto Sans Ethiopic for the letterhead and any Amharic in `texts`) into a jsPDF document. */
export async function addSchoolFonts(doc: JsPDF, texts: string[]) {
  const keys: FontKey[] = ["plex400", "plex600", "plex700"];
  if (LETTERHEAD_AM.length) keys.push("eth600");
  if (texts.some((t) => t && ETHIOPIC.test(t))) keys.push("eth400");
  const bufs = await Promise.all(keys.map(loadBytes));
  keys.forEach((k, i) => { doc.addFileToVFS(`${k}.ttf`, toBase64(bufs[i])); doc.addFont(`${k}.ttf`, k, "normal"); });
}
