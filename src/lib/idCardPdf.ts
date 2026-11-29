import { jsPDF } from "jspdf";
import type { Student } from "../types";
import { drawLogoTile, type PdfLogo } from "./pdfLogo";
import { code128Bars } from "./code128";

/** ISO/IEC 7810 ID-1 (CR80) card, mm. */
export const CARD_W = 85.6;
export const CARD_H = 53.98;

export interface CardData {
  student: Student;
  school: string;
  motto: string;
  placement: string;
  yearName: string;
  validThru: string;
  /** Photo as a JPEG/PNG data URL (already downsized). */
  photo?: string;
}

const PINE: [number, number, number] = [22, 53, 42];
const GOLD: [number, number, number] = [226, 162, 29];
const INK: [number, number, number] = [27, 38, 32];
const GREY: [number, number, number] = [120, 130, 122];

/** Fit text into `width` mm: shrink the font from maxFs towards minFs until it fits in
 *  `maxLines` lines. Still too long at minFs: cut it and end with "…". The font size is
 *  left set to the size used, so the caller can read it back from doc.getFontSize(). */
function fitText(doc: jsPDF, text: string, width: number, maxLines: number, maxFs: number, minFs: number): { lines: string[]; fits: boolean } {
  const clean = text.replace(/\s+/g, " ").trim();
  for (let fs = maxFs; fs >= minFs - 1e-6; fs -= 0.5) {
    doc.setFontSize(fs);
    const lines: string[] = doc.splitTextToSize(clean, width);
    if (lines.length <= maxLines && lines.every((l) => doc.getTextWidth(l) <= width + 0.01)) return { lines, fits: true };
  }
  doc.setFontSize(minFs);
  // Single line: cut the whole text (not just its first wrapped line) so as much as possible shows.
  const lines: string[] = maxLines === 1 ? [clean] : doc.splitTextToSize(clean, width).slice(0, maxLines);
  let last = lines[lines.length - 1] ?? "";
  while (last.length > 1 && doc.getTextWidth(last + "…") > width) last = last.slice(0, -1);
  lines[lines.length - 1] = last.trimEnd() + "…";
  return { lines, fits: false };
}


/** Front face with its top-left corner at (ox, oy) mm. */
export function drawCardFront(doc: jsPDF, ox: number, oy: number, d: CardData, logo: PdfLogo | null) {
  const W = CARD_W, s = d.student;
  doc.setFillColor(255, 255, 255); doc.rect(ox, oy, W, CARD_H, "F");
  doc.setFillColor(...PINE); doc.rect(ox, oy, W, 15, "F");
  doc.setFillColor(...GOLD); doc.rect(ox, oy + 15, W, 1.2, "F");
  const hasLogo = drawLogoTile(doc, logo, ox + 3, oy + 2, 11);
  const cx = ox + (hasLogo ? (W + 14) / 2 : W / 2);
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  let fs = 9.5; doc.setFontSize(fs);
  while (fs > 6 && doc.getTextWidth(d.school.toUpperCase()) > W - 20) { fs -= 0.5; doc.setFontSize(fs); }
  doc.text(d.school.toUpperCase(), cx, oy + 6.5, { align: "center" });
  doc.setFont("helvetica", "normal"); doc.setFontSize(6);
  doc.text("STUDENT IDENTITY CARD", cx, oy + 11, { align: "center" });

  if (d.photo) {
    const fmt = d.photo.includes("image/png") ? "PNG" : "JPEG";
    try { doc.addImage(d.photo, fmt, ox + 6, oy + 20, 21, 26); } catch { /* unsupported image */ }
  } else {
    doc.setDrawColor(180, 190, 182); doc.setLineWidth(0.4); doc.rect(ox + 6, oy + 20, 21, 26);
    doc.setFontSize(7); doc.setTextColor(140, 150, 142);
    doc.text("PHOTO", ox + 16.5, oy + 34, { align: "center" });
  }

  doc.setTextColor(...INK);
  doc.setFont("helvetica", "bold"); doc.setFontSize(11);
  {
    // One line only (the lines below sit at fixed heights): shrink, then abbreviate the middle name.
    const full = `${s.firstName} ${s.middleName} ${s.lastName}`;
    let r = fitText(doc, full, W - 34, 1, 11, 7.5);
    if (!r.fits && s.middleName) r = fitText(doc, `${s.firstName} ${s.middleName.trim()[0]}. ${s.lastName}`, W - 34, 1, 11, 6.5);
    doc.text(r.lines[0], ox + 31, oy + 24);
  }
  doc.setFont("courier", "bold"); doc.setFontSize(8); doc.setTextColor(...PINE);
  doc.text(s.regId, ox + 31, oy + 29);
  doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(...INK);
  doc.text(d.placement, ox + 31, oy + 34);
  doc.text(`Academic Year ${d.yearName}`, ox + 31, oy + 38);
  doc.text(s.gender, ox + 31, oy + 42);
  doc.setFontSize(6); doc.setTextColor(...GREY);
  doc.text(`Valid thru ${d.validThru}`, ox + 31, oy + 47);
  doc.setFontSize(5.5);
  doc.text(d.motto || "", ox + W / 2, oy + 51.5, { align: "center" });
}

/** Code 128 barcode as vector bars. The first bar starts exactly at x (so it lines up with the
 *  text next to it) and the barcode is never wider than maxW mm or thinner than ~0.2 mm per module.
 *  `label` prints the text under it, left-aligned with the bars. */
function drawBarcode(doc: jsPDF, x: number, y: number, text: string, o: { maxW: number; h: number; label?: boolean }) {
  const code = code128Bars(text);
  if (!code) return;
  const mod = Math.min(0.4, o.maxW / code.modules);
  doc.setFillColor(0, 0, 0);
  for (const b of code.bars) doc.rect(x + b.x * mod, y, b.w * mod, o.h, "F");
  if (o.label) {
    doc.setFont("courier", "bold"); doc.setFontSize(6); doc.setTextColor(...INK);
    doc.text(text, x, y + o.h + 3.2);
    doc.setFont("helvetica", "normal");               // leave the font as the caller had it
  }
}

/** Back face with its top-left corner at (ox, oy) mm. */
export function drawCardBack(doc: jsPDF, ox: number, oy: number, d: CardData, logo: PdfLogo | null) {
  const W = CARD_W, s = d.student, g = s.guardian;
  doc.setFillColor(255, 255, 255); doc.rect(ox, oy, W, CARD_H, "F");
  doc.setFillColor(...PINE); doc.rect(ox, oy, W, 8, "F");
  const hasLogo = drawLogoTile(doc, logo, ox + 2, oy + 1, 6);
  doc.setTextColor(255, 255, 255); doc.setFont("helvetica", "bold"); doc.setFontSize(7);
  doc.text(d.school.toUpperCase(), ox + (hasLogo ? (W + 8) / 2 : W / 2), oy + 5, { align: "center" });
  doc.setTextColor(...INK); doc.setFont("helvetica", "bold"); doc.setFontSize(7.5);
  doc.text("Guardian / Emergency Contact", ox + 6, oy + 14);
  doc.setFont("helvetica", "normal"); doc.setFontSize(7);
  doc.text(`${g.relation}: ${g.father}`, ox + 6, oy + 19, { maxWidth: W - 12 });
  doc.text(`Phone: ${g.phone ?? "—"}`, ox + 6, oy + 23.5);
  doc.text(`Address: ${(g.address || s.address || "—").slice(0, 60)}`, ox + 6, oy + 28, { maxWidth: W - 12 });
  drawBarcode(doc, ox + 6, oy + 31, s.regId, { maxW: 40, h: 9, label: true });
  doc.setDrawColor(...INK); doc.setLineWidth(0.3); doc.line(ox + 50, oy + 44, ox + 80, oy + 44);
  doc.setFontSize(5.5); doc.setTextColor(...GREY);
  doc.text("Registrar signature", ox + 65, oy + 46.5, { align: "center" });
  doc.text("If found, please return to the school office.", ox + 6, oy + 50);
}

/** Shrinks a photo data URL to a small JPEG so a 100-card PDF stays light. */
export async function shrinkPhoto(dataUrl: string, maxSide = 360): Promise<string> {
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("img")); i.src = dataUrl;
    });
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const ctx = c.getContext("2d"); if (!ctx) return dataUrl;
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
    return c.toDataURL("image/jpeg", 0.85);
  } catch { return dataUrl; }
}

/* ---- A4 sheets: 2 columns x 3 rows of true-size cards ---------------------- */
const COLS = 2, ROWS = 3, GAP_X = 4, GAP_Y = 6;
export const CARDS_PER_SHEET = COLS * ROWS;

/** Full cut line around the card, drawn 0.3 mm outside the edge so cutting on it leaves the card art intact. */
function cutLine(doc: jsPDF, x: number, y: number) {
  const o = 0.3;
  doc.setDrawColor(110, 118, 112); doc.setLineWidth(0.25);
  doc.rect(x - o, y - o, CARD_W + 2 * o, CARD_H + 2 * o, "S");
}

/**
 * All cards of one side on A4 pages, 6 per page. Student n sits in the same cell
 * on the fronts file and on the backs file; on the backs the two columns are
 * mirrored so that, printed double-sided (flip on the long edge), every back
 * lands exactly behind its front.
 */
export function buildCardSheets(cards: CardData[], side: "front" | "back", logo: PdfLogo | null): jsPDF {
  return layoutSheets(cards, side, (doc, x, y, c) => (side === "front" ? drawCardFront : drawCardBack)(doc, x, y, c, logo));
}

function layoutSheets<T>(cards: T[], side: "front" | "back", draw: (doc: jsPDF, x: number, y: number, c: T) => void): jsPDF {
  const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
  const gridW = COLS * CARD_W + (COLS - 1) * GAP_X;
  const gridH = ROWS * CARD_H + (ROWS - 1) * GAP_Y;
  const x0 = (210 - gridW) / 2, y0 = (297 - gridH) / 2;
  cards.forEach((c, i) => {
    const pos = i % CARDS_PER_SHEET;
    if (i > 0 && pos === 0) doc.addPage("a4", "portrait");
    const row = Math.floor(pos / COLS);
    const col = side === "back" ? COLS - 1 - (pos % COLS) : pos % COLS;
    const x = x0 + col * (CARD_W + GAP_X), y = y0 + row * (CARD_H + GAP_Y);
    draw(doc, x, y, c);
    cutLine(doc, x, y);
  });
  return doc;
}

/* ---- Staff ID cards: same size and layout rules, navy header so they are never mistaken for student cards ---- */
const NAVY: [number, number, number] = [30, 55, 90];

export interface StaffCardData {
  name: string;
  staffNo: string;
  title: string;      // specialty / role
  phone?: string;
  school: string;
  motto: string;
  /** Photo as a JPEG/PNG data URL (already downsized). */
  photo?: string;
}

export function drawStaffFront(doc: jsPDF, ox: number, oy: number, d: StaffCardData, logo: PdfLogo | null) {
  const W = CARD_W;
  doc.setFillColor(255, 255, 255); doc.rect(ox, oy, W, CARD_H, "F");
  doc.setFillColor(...NAVY); doc.rect(ox, oy, W, 15, "F");
  doc.setFillColor(...GOLD); doc.rect(ox, oy + 15, W, 1.2, "F");
  const hasLogo = drawLogoTile(doc, logo, ox + 3, oy + 2, 11);
  const cx = ox + (hasLogo ? (W + 14) / 2 : W / 2);
  doc.setTextColor(255, 255, 255); doc.setFont("helvetica", "bold");
  let fs = 9.5; doc.setFontSize(fs);
  while (fs > 6 && doc.getTextWidth(d.school.toUpperCase()) > W - 20) { fs -= 0.5; doc.setFontSize(fs); }
  doc.text(d.school.toUpperCase(), cx, oy + 6.5, { align: "center" });
  doc.setFont("helvetica", "normal"); doc.setFontSize(6);
  doc.text("STAFF IDENTITY CARD", cx, oy + 11, { align: "center" });

  if (d.photo) {
    const fmt = d.photo.includes("image/png") ? "PNG" : "JPEG";
    try { doc.addImage(d.photo, fmt, ox + 6, oy + 20, 21, 26); } catch { /* unsupported image */ }
  } else {
    doc.setDrawColor(180, 190, 182); doc.setLineWidth(0.4); doc.rect(ox + 6, oy + 20, 21, 26);
    doc.setFontSize(7); doc.setTextColor(140, 150, 142);
    doc.text("PHOTO", ox + 16.5, oy + 34, { align: "center" });
  }

  doc.setTextColor(...INK); doc.setFont("helvetica", "bold");
  const nm = fitText(doc, d.name, W - 34, 2, 11, 7);
  const nameFs = doc.getFontSize();
  const lh = nameFs * 0.3528 * 1.2;                  // line height in mm
  nm.lines.forEach((ln, i) => doc.text(ln, ox + 31, oy + 24 + i * lh));
  let y = oy + 24 + (nm.lines.length - 1) * lh + 5.5; // everything else starts below the last name line
  doc.setFont("courier", "bold"); doc.setFontSize(8); doc.setTextColor(...NAVY);
  doc.text(d.staffNo, ox + 31, y);
  y += 4.5;
  doc.setFont("helvetica", "normal"); doc.setTextColor(...INK);
  if (d.title) {
    const t = fitText(doc, d.title, W - 34, 1, 7.5, 5.5);
    doc.text(t.lines[0], ox + 31, y);
    y += 4.5;
  }
  doc.setFontSize(6.5); doc.setTextColor(...GREY);
  if (d.phone) doc.text(d.phone, ox + 31, y);
  // Barcode of the staff ID: bottom strip, left edge aligned with the text column (x = 31).
  drawBarcode(doc, ox + 31, oy + 45.5, d.staffNo, { maxW: W - 36, h: 7 });
}

export function drawStaffBack(doc: jsPDF, ox: number, oy: number, d: StaffCardData, logo: PdfLogo | null) {
  const W = CARD_W;
  doc.setFillColor(255, 255, 255); doc.rect(ox, oy, W, CARD_H, "F");
  doc.setFillColor(...NAVY); doc.rect(ox, oy, W, 8, "F");
  const hasLogo = drawLogoTile(doc, logo, ox + 2, oy + 1, 6);
  doc.setTextColor(255, 255, 255); doc.setFont("helvetica", "bold"); doc.setFontSize(7);
  doc.text(d.school.toUpperCase(), ox + (hasLogo ? (W + 8) / 2 : W / 2), oy + 5, { align: "center" });
  doc.setTextColor(...INK); doc.setFont("helvetica", "bold"); doc.setFontSize(7.5);
  doc.text("This card identifies a member of staff", ox + 6, oy + 14);
  doc.setFont("helvetica", "normal"); doc.setFontSize(7);
  doc.text("It must be worn or shown on request while on school premises.", ox + 6, oy + 19, { maxWidth: W - 12 });
  doc.text("Report a lost card to the school office immediately.", ox + 6, oy + 24, { maxWidth: W - 12 });
  doc.setDrawColor(...INK); doc.setLineWidth(0.3); doc.line(ox + 50, oy + 44, ox + 80, oy + 44);
  doc.setFontSize(5.5); doc.setTextColor(...GREY);
  doc.text(d.motto || "", ox + 6, oy + 36, { maxWidth: 40 });
  doc.text("Authorised signature", ox + 65, oy + 46.5, { align: "center" });
  doc.text("If found, please return to the school office.", ox + 6, oy + 50);
}

/** Staff cards on A4, 6 per page, with the same front/back alignment rules as student cards. */
export function buildStaffCardSheets(cards: StaffCardData[], side: "front" | "back", logo: PdfLogo | null): jsPDF {
  return layoutSheets(cards, side, (doc, x, y, c) => (side === "front" ? drawStaffFront : drawStaffBack)(doc, x, y, c, logo));
}
