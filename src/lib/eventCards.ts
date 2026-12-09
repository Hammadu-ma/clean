import type { EventCardContent } from "./api";

/** Starter wording. Everything stays editable per event; these are only a head start. */
export const CARD_TEMPLATES: { id: string; label: string; card: Omit<EventCardContent, "template"> }[] = [
  {
    id: "year-end",
    label: "Year-end celebration",
    card: {
      heading: "You are invited to our Year-End Celebration",
      message:
        "Dear {family},\n\nAs the school year comes to a close, we warmly invite you and your family to celebrate the hard work and achievements of our students.\n\nYour presence means a great deal to them and to all of us at {school}.",
      closing: "We look forward to celebrating with you.",
      show_details: true,
    },
  },
  {
    id: "parents-meeting",
    label: "Parents' meeting",
    card: {
      heading: "Parents' Meeting",
      message:
        "Dear {family},\n\nWe would like to invite you to a parents' meeting to talk about your child's progress and the term ahead.\n\nYour attendance is important to us.",
      closing: "Thank you for your cooperation.",
      show_details: true,
    },
  },
  {
    id: "results-day",
    label: "Results day",
    card: {
      heading: "Results Day",
      message:
        "Dear {family},\n\nStudent results are ready. Please come to the school to receive the report card and to meet your child's teachers.",
      closing: "Please bring this card with you.",
      show_details: true,
    },
  },
  {
    id: "school-closing",
    label: "School closing / holiday",
    card: {
      heading: "School Closing Notice",
      message:
        "Dear {family},\n\n{school} will be closed for the holiday. Classes will resume on the date announced by the school.\n\nWe wish you and your family a safe and happy break.",
      closing: "With kind regards.",
      show_details: false,
    },
  },
  {
    id: "general",
    label: "General invitation",
    card: {
      heading: "{event}",
      message: "Dear {family},\n\nWe are pleased to invite you to {event} at {school}.",
      closing: "We hope to see you there.",
      show_details: true,
    },
  },
];

export function templateCard(id: string): EventCardContent {
  const t = CARD_TEMPLATES.find((x) => x.id === id) ?? CARD_TEMPLATES[CARD_TEMPLATES.length - 1];
  return { template: t.id, ...t.card };
}

export interface CardContext { school: string; motto: string; event: string; date: string; time?: string; place?: string; family: string; students?: string }

/** {school} {event} {date} {time} {place} {family} {students}. Unknown {words} are left as typed. */
export function fillCard(text: string, c: CardContext): string {
  const map: Record<string, string> = {
    school: c.school, event: c.event, date: c.date, time: c.time ?? "", place: c.place ?? "", family: c.family,
    students: c.students || "your children",
  };
  return text.replace(/\{(school|event|date|time|place|family|students)\}/g, (_, k: string) => map[k]);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const para = (s: string) => esc(s).split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, "<br>")}</p>`).join("");

/** The card as self-contained HTML (all text escaped). Used for the on-screen preview and for printing,
 *  so both look the same, and any script (Latin, Amharic, Arabic...) prints correctly. */
export function cardHtml(card: EventCardContent, c: CardContext, logoUrl?: string | null): string {
  const heading = esc(fillCard(card.heading, c));
  const rows = [
    ["Date", c.date],
    ...(c.time ? [["Time", c.time]] : []),
    ...(c.place ? [["Place", c.place]] : []),
  ];
  return `
<div class="evc">
  <div class="evc-head">
    ${logoUrl ? `<img src="${esc(logoUrl)}" alt="">` : ""}
    <div class="evc-school">${esc(c.school)}</div>
  </div>
  <div class="evc-gold"></div>
  <div class="evc-body">
    <h1>${heading}</h1>
    <div class="evc-msg">${para(fillCard(card.message, c))}</div>
    ${card.show_details ? `<div class="evc-box">${rows.map(([k, v]) => `<div><b>${k}</b><span>${esc(v)}</span></div>`).join("")}</div>` : ""}
    ${card.closing ? `<p class="evc-close">${esc(fillCard(card.closing, c))}</p>` : ""}
  </div>
  <div class="evc-foot">${esc(c.motto || c.school)}</div>
</div>`;
}

/** Card styling. Colours are plain values so the print window (which has no app CSS) matches the preview. */
export const CARD_CSS = `
.evc{box-sizing:border-box;width:100%;max-width:520px;margin:0 auto;background:#fff;color:#1b2420;border:2px solid #1b362a;border-radius:10px;overflow:hidden;font-family:Georgia,'Noto Serif Ethiopic','Noto Serif',serif;display:flex;flex-direction:column;min-height:560px}
.evc *{box-sizing:border-box}
.evc-head{background:#1b362a;color:#fff;padding:18px 20px;text-align:center}
.evc-head img{display:block;margin:0 auto 8px;max-height:56px;max-width:140px;object-fit:contain}
.evc-school{font-weight:700;letter-spacing:.08em;text-transform:uppercase;font-size:15px}
.evc-gold{height:5px;background:#e6a823}
.evc-body{flex:1;padding:26px 28px}
.evc-body h1{margin:0 0 16px;text-align:center;font-size:25px;line-height:1.25;color:#1b362a}
.evc-msg p{margin:0 0 12px;font-size:14.5px;line-height:1.6}
.evc-box{margin:18px 0 6px;border:1px solid #d6ddd8;background:#f6f8f6;border-radius:8px;padding:12px 14px}
.evc-box div{display:flex;gap:10px;font-size:14px;padding:3px 0}
.evc-box b{width:54px;color:#1b362a;flex:none}
.evc-box span{flex:1}
.evc-close{margin:16px 0 0;font-style:italic;text-align:center;font-size:14px}
.evc-foot{padding:10px 16px;text-align:center;font-size:11px;color:#6b7a72;border-top:1px solid #e3e8e4}
`;

/** Opens the print dialog with just the card (choose "Save as PDF" there to download it). */
export function printEventCard(html: string): boolean {
  const w = window.open("", "_blank", "width=720,height=900");
  if (!w) return false;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Family card</title><style>
@page{size:A5 portrait;margin:8mm}
html,body{margin:0;background:#fff}
${CARD_CSS}
.evc{max-width:none;min-height:190mm;-webkit-print-color-adjust:exact;print-color-adjust:exact}
</style></head><body>${html}<script>window.onload=function(){setTimeout(function(){window.print()},250)}</script></body></html>`);
  w.document.close();
  return true;
}

/** All the cards at once, two per A4 landscape sheet, for any script. Opens the print dialog
 *  ("Save as PDF" there to download). */
export function printEventCardsBulk(htmls: string[]): boolean {
  const w = window.open("", "_blank", "width=1000,height=800");
  if (!w) return false;
  const sheets: string[] = [];
  for (let i = 0; i < htmls.length; i += 2) sheets.push(`<section class="sheet">${htmls[i]}${htmls[i + 1] ?? ""}</section>`);
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Family cards</title><style>
@page{size:A4 landscape;margin:0}
html,body{margin:0;background:#fff}
${CARD_CSS}
.sheet{width:297mm;height:210mm;display:flex;align-items:center;justify-content:space-around;page-break-after:always;break-after:page;overflow:hidden}
.evc{width:138mm;max-width:none;height:196mm;min-height:0;margin:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}
</style></head><body>${sheets.join("")}<script>window.onload=function(){setTimeout(function(){window.print()},400)}</script></body></html>`);
  w.document.close();
  return true;
}

/** True when the text uses characters the built-in PDF fonts can't draw (Arabic etc.; Amharic is embedded). */
export function needsUnicodePrint(...texts: string[]): boolean {
  return texts.some((t) => /[^\u0000-\u00ff\u2018\u2019\u201c\u201d\u2013\u2014\u2026\u2022\u20ac\u1200-\u139f]/.test(t));
}
