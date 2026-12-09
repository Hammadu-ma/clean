import { jsPDF } from "jspdf";
import { drawLogoTile, type PdfLogo } from "./pdfLogo";
import { fitText } from "./idCardPdf";
import { fillCard, type CardContext } from "./eventCards";
import type { EventCardContent } from "./api";
import { addSchoolFonts } from "./purchaseSlipPdf";

const ETHIOPIC = /[\u1200-\u139f]/;
/** The embedded Amharic font has only Ethiopic + basic ASCII, so swap smart punctuation and accents for plain ones. */
const plain = (s: string) => s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014\u2022\u00b7]/g, "-")
  .replace(/\u2026/g, "...").replace(/\u00a0/g, " ").normalize("NFD").replace(/[\u0300-\u036f]/g, "");

const PINE: [number, number, number] = [27, 54, 42];
const GOLD: [number, number, number] = [230, 168, 35];
const INK: [number, number, number] = [27, 36, 32];
const GREY: [number, number, number] = [107, 122, 114];

export const FAMILY_CARDS_PER_SHEET = 2;
const CW = 138, CH = 196;   // one card (mm); two fit side by side on A4 landscape with safe margins

/** One family's card at (x, y), mirroring the on-screen design. `eth` = the Amharic font is loaded and used for the whole card. */
export function drawFamilyCard(doc: jsPDF, x: number, y: number, card: EventCardContent, c: CardContext, logo: PdfLogo | null, eth = false) {
  const font = (style: "normal" | "bold" | "italic") => (eth ? doc.setFont("eth400", "normal") : doc.setFont("helvetica", style));
  const clean = (s: string) => (eth ? plain(s) : s);
  // The Amharic font has one weight, so "bold" is a thin outline in the text colour.
  const heavy = (color: [number, number, number]) => {
    if (!eth) return {};
    doc.setDrawColor(...color); doc.setLineWidth(doc.getFontSize() * 0.006);
    return { renderingMode: "fillThenStroke" as const };
  };
  doc.setFillColor(255, 255, 255); doc.setDrawColor(...PINE); doc.setLineWidth(0.6);
  doc.roundedRect(x, y, CW, CH, 3, 3, "FD");
  // header
  doc.setFillColor(...PINE); doc.rect(x + 0.3, y + 0.3, CW - 0.6, 30, "F");
  const hasLogo = drawLogoTile(doc, logo, x + CW / 2 - 7, y + 4, 14);
  doc.setTextColor(255, 255, 255); font("bold");
  const nm = fitText(doc, clean(c.school.toUpperCase()), CW - 16, 1, 12, 7);
  doc.text(clean(nm.lines[0]), x + CW / 2, y + (hasLogo ? 24.5 : 17), { align: "center", ...heavy([255, 255, 255]) });
  doc.setFillColor(...GOLD); doc.rect(x + 0.3, y + 30.3, CW - 0.6, 1.6, "F");

  // heading
  let cy = y + 44;
  doc.setTextColor(...PINE); font("bold");
  const hd = fitText(doc, clean(fillCard(card.heading, c)), CW - 24, 3, 18, 11);
  const hfs = doc.getFontSize(), hlh = hfs * 0.3528 * 1.2;
  hd.lines.forEach((ln, i) => doc.text(clean(ln), x + CW / 2, cy + i * hlh, { align: "center", ...heavy(PINE) }));
  cy += (hd.lines.length - 1) * hlh + 9;

  // details box (reserve its height first so the message can use what is left)
  const rows: [string, string][] = card.show_details
    ? [["Date", c.date], ...(c.time ? [["Time", c.time] as [string, string]] : []), ...(c.place ? [["Place", c.place] as [string, string]] : [])]
    : [];
  const boxH = rows.length ? 6 + rows.length * 6 : 0;
  const closing = card.closing ? clean(fillCard(card.closing, c)) : "";
  const bottom = y + CH - 14;                       // footer sits below this
  const reserve = (boxH ? boxH + 8 : 0) + (closing ? 12 : 0);
  const avail = bottom - cy - reserve;

  // message: shrink until it fits the space left
  const paras = clean(fillCard(card.message, c)).split(/\n{2,}/);
  let fs = 11, lines: string[][] = [], lh = 0;
  for (; fs >= 7; fs -= 0.5) {
    font("normal"); doc.setFontSize(fs);
    lines = paras.map((p) => doc.splitTextToSize(p.replace(/\n/g, " "), CW - 28));
    lh = fs * 0.3528 * 1.45;
    const h = lines.reduce((a, l) => a + l.length * lh, 0) + (lines.length - 1) * lh * 0.6;
    if (h <= avail) break;
  }
  doc.setTextColor(...INK);
  for (const para of lines) {
    for (const ln of para) { doc.text(ln, x + 14, cy); cy += lh; }
    cy += lh * 0.6;
  }
  cy += 2;

  if (rows.length) {
    doc.setFillColor(246, 248, 246); doc.setDrawColor(214, 221, 216); doc.setLineWidth(0.3);
    doc.roundedRect(x + 14, cy, CW - 28, boxH, 2, 2, "FD");
    rows.forEach(([k, v], i) => {
      const ry = cy + 6 + i * 6;
      font("bold"); doc.setFontSize(9.5); doc.setTextColor(...PINE); doc.text(k, x + 18, ry, heavy(PINE));
      font("normal"); doc.setTextColor(...INK);
      const t = fitText(doc, clean(v), CW - 28 - 26, 1, 9.5, 6.5);
      doc.text(clean(t.lines[0]), x + 38, ry);
    });
    cy += boxH + 8;
  }
  if (closing) {
    font("italic"); doc.setFontSize(10); doc.setTextColor(...INK);
    doc.text(doc.splitTextToSize(closing, CW - 28).slice(0, 2), x + CW / 2, cy, { align: "center" });
  }
  // footer
  doc.setDrawColor(227, 232, 228); doc.setLineWidth(0.3); doc.line(x + 4, y + CH - 11, x + CW - 4, y + CH - 11);
  font("normal"); doc.setFontSize(7.5); doc.setTextColor(...GREY);
  doc.text(clean(c.motto || c.school), x + CW / 2, y + CH - 5.5, { align: "center", maxWidth: CW - 12 });
}

/** Cards two per A4 landscape sheet, with a dashed cut line between them. */
export async function buildFamilyCardSheets(cards: { card: EventCardContent; ctx: CardContext }[], logo: PdfLogo | null): Promise<jsPDF> {
  const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "landscape", compress: true });
  const texts = cards.flatMap(({ card, ctx }) => [card.heading, card.message, card.closing, ...Object.values(ctx)].map((t) => String(t ?? "")));
  const eth = texts.some((t) => ETHIOPIC.test(t));
  if (eth) await addSchoolFonts(doc, texts);
  const ox = [(148.5 - CW) / 2, 148.5 + (148.5 - CW) / 2], oy = (210 - CH) / 2;
  cards.forEach((c, i) => {
    if (i > 0 && i % 2 === 0) doc.addPage();
    drawFamilyCard(doc, ox[i % 2], oy, c.card, c.ctx, logo, eth);
    if (i % 2 === 1 || i === cards.length - 1) {
      doc.setDrawColor(190, 198, 192); doc.setLineWidth(0.2); doc.setLineDashPattern([2, 2], 0);
      doc.line(148.5, 0, 148.5, 210); doc.setLineDashPattern([], 0);
    }
  });
  return doc;
}
