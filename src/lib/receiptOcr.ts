/**
 * Reads a payment receipt photo/screenshot fully on the device (tesseract.js self-hosted under /ocr + a QR decoder —
 * no receipt ever leaves the phone, no AI service) and pulls out amount, reference, date, bank, payer and receiver.
 *
 * Reliability comes from cross-checking, not from trusting one read:
 *  - the QR code on most Ethiopian receipts carries the transaction id (exact, no OCR guessing);
 *  - FT… references encode the date (FT + YY + day-of-year + 5 chars) and Awash ids start with YYMMDDhhmm, so the
 *    printed date and the reference must agree — and that also corrects 0/O, 1/I, 5/S misreads;
 *  - the paid amount must satisfy  total = amount + commission + VAT  and match "Amount in words" when printed;
 *  - two OCR passes (different page layouts / image filters) are merged when the first one is not conclusive;
 *  - every field carries a confidence; the UI only pre-fills medium/high ones and the person still confirms.
 */
import type { BankAccount } from "../types";

export type Conf = "high" | "medium" | "low";
export type ReceiptMethod = "telebirr" | "cbe_birr" | "bank_transfer";
export interface ReceiptReading {
  amount?: number;
  /** Every plausible paid amount on the receipt, best first (the first is `amount`). */
  amounts?: number[];
  reference?: string;
  /** ISO date (YYYY-MM-DD) the payment was made, as printed on the receipt. */
  date?: string;
  time?: string;
  /** Bank / wallet that issued the receipt. */
  bank?: string;
  method?: ReceiptMethod;
  /** Bank printed next to the receiver (only when the receipt labels one). */
  receiverBank?: string;
  payer?: string; payerAccount?: string;
  receiver?: string; receiverAccount?: string;
  reason?: string;
  conf: Partial<Record<"amount" | "reference" | "date", Conf>>;
  warnings: string[];
  text: string;
}
type Parsed = Omit<ReceiptReading, "text">;

export const ETHIOPIAN_BANKS = [
  "Commercial Bank of Ethiopia", "Awash Bank", "Dashen Bank", "Bank of Abyssinia", "Wegagen Bank", "Cooperative Bank of Oromia", "Zemen Bank", "Hibret Bank",
  "Nib International Bank", "Oromia Bank", "Bunna Bank", "Berhan Bank", "Abay Bank", "Addis International Bank", "Lion International Bank", "Enat Bank",
  "Global Bank Ethiopia", "Amhara Bank", "Siinqee Bank", "Tsedey Bank", "Hijra Bank", "ZamZam Bank", "Gadaa Bank", "Ahadu Bank", "Goh Betoch Bank",
  "Shabelle Bank", "Rammis Bank", "Tsehay Bank", "Development Bank of Ethiopia",
];

const BANKS: { name: string; method?: ReceiptMethod; re: RegExp }[] = [
  { name: "CBE Birr", method: "cbe_birr", re: /cbe\s*birr/i },
  { name: "telebirr", method: "telebirr", re: /tele\s*birr|ethio\s*telecom/i },
  { name: "Commercial Bank of Ethiopia", method: "bank_transfer", re: /commercial\s*bank\s*of\s*ethiopia|\bcbe\b|cbetetaa/i },
  { name: "Awash Bank", method: "bank_transfer", re: /awash/i },
  { name: "Bank of Abyssinia", method: "bank_transfer", re: /abyssinia|\bboa\b|abaysetaa/i },
  { name: "Dashen Bank", method: "bank_transfer", re: /dashen|dashetaa|\bamole\b/i },
  { name: "Wegagen Bank", method: "bank_transfer", re: /wegagen|wegaetaa/i },
  { name: "Zemen Bank", method: "bank_transfer", re: /zemen/i },
  { name: "Hibret Bank", method: "bank_transfer", re: /hibret|united\s*bank/i },
  { name: "Cooperative Bank of Oromia", method: "bank_transfer", re: /coop(?:erative)?\s*bank|coopbank|coopeth/i },
  { name: "Nib International Bank", method: "bank_transfer", re: /nib\s*international|\bnib\s*bank|\bnib\b/i },
  { name: "Oromia Bank", method: "bank_transfer", re: /oromia\s*(?:international\s*)?bank/i },
  { name: "Bunna Bank", method: "bank_transfer", re: /bunna/i },
  { name: "Berhan Bank", method: "bank_transfer", re: /berhan/i },
  { name: "Abay Bank", method: "bank_transfer", re: /abay\s*bank/i },
  { name: "Addis International Bank", method: "bank_transfer", re: /addis\s*international/i },
  { name: "Lion International Bank", method: "bank_transfer", re: /lion\s*(?:international\s*)?bank/i },
  { name: "Enat Bank", method: "bank_transfer", re: /\benat\b/i },
  { name: "Global Bank Ethiopia", method: "bank_transfer", re: /global\s*bank/i },
  { name: "Amhara Bank", method: "bank_transfer", re: /amhara\s*bank/i },
  { name: "Siinqee Bank", method: "bank_transfer", re: /siinqee|sinqee/i },
  { name: "Tsedey Bank", method: "bank_transfer", re: /tsedey|tsedei/i },
  { name: "Hijra Bank", method: "bank_transfer", re: /hijra/i },
  { name: "ZamZam Bank", method: "bank_transfer", re: /zam\s*zam/i },
  { name: "Gadaa Bank", method: "bank_transfer", re: /gadaa/i },
  { name: "Ahadu Bank", method: "bank_transfer", re: /ahadu/i },
  { name: "Goh Betoch Bank", method: "bank_transfer", re: /goh\s*betoch/i },
  { name: "Shabelle Bank", method: "bank_transfer", re: /shabelle/i },
  { name: "Rammis Bank", method: "bank_transfer", re: /rammis/i },
  { name: "Tsehay Bank", method: "bank_transfer", re: /tsehay/i },
  { name: "Development Bank of Ethiopia", method: "bank_transfer", re: /development\s*bank\s*of\s*ethiopia/i },
  { name: "M-Pesa", re: /m[-\s]?pesa|safaricom/i },
  { name: "HelloCash", re: /hello\s*cash/i },
];

/** Canonical bank name found in `s` (or undefined). Used for receipts and for the school's saved account names. */
export function canonicalBank(s: string | undefined): string | undefined {
  if (!s) return undefined;
  for (const b of BANKS) if (b.re.test(s)) return b.name;
  return undefined;
}

/* ───────────────────────── small helpers ───────────────────────── */
const rank: Record<Conf, number> = { low: 0, medium: 1, high: 2 };
const better = (a?: Conf, b?: Conf) => rank[a ?? "low"] >= rank[b ?? "low"];
const bump = (c: Conf): Conf => (c === "low" ? "medium" : "high");
const num2 = (n: number) => Math.round(n * 100) / 100;

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const validDate = (y: number, m: number, d: number) => { const t = new Date(Date.UTC(y, m - 1, d)); return y >= 2000 && t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; };
const doy = (y: number, m: number, d: number) => Math.round((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 0)) / 864e5);
const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const fromDoy = (y: number, n: number) => { const t = new Date(Date.UTC(y, 0, n)); return { y, m: t.getUTCMonth() + 1, d: t.getUTCDate() }; };

/** OCR clean-up that is safe on any receipt: pipes → I, odd spaces, ETBO.75 → ETB 0.75. */
function clean(raw: string): string {
  return raw.replace(/[|]/g, "I").replace(/[   ]/g, " ").replace(/\r/g, "")
    .replace(/\b(ETB|Birr)\s*[Oo](?=[.,]\d)/gi, "$1 0")
    .replace(/(?<=\d)[Oo](?=\d|\.\d)|(?<=\.)[Oo](?=\d)/g, "0");
}

/* ───────────────────────── dates ───────────────────────── */
interface FoundDate { y: number; m: number; d: number; time?: string; ambiguous?: { m: number; d: number } }
function findDates(text: string): FoundDate[] {
  const out: FoundDate[] = [];
  const timeAfter = (s: string) => s.match(/^[\s,T-]*(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?/i);
  const fmtTime = (t: RegExpMatchArray | null) => {
    if (!t) return undefined;
    let h = Number(t[1]); const mm = t[2]; const ap = t[3]?.toUpperCase();
    if (ap === "PM" && h < 12) h += 12; if (ap === "AM" && h === 12) h = 0;
    return h <= 23 ? `${String(h).padStart(2, "0")}:${mm}` : undefined;
  };
  for (const m of text.matchAll(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/g)) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (validDate(y, mo, d)) out.push({ y, m: mo, d, time: fmtTime(timeAfter(text.slice(m.index! + m[0].length, m.index! + m[0].length + 14))) });
  }
  for (const m of text.matchAll(/\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2})\b/g)) {
    const [a, b, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const time = fmtTime(timeAfter(text.slice(m.index! + m[0].length, m.index! + m[0].length + 14)));
    if (a > 12 && validDate(y, b, a)) out.push({ y, m: b, d: a, time });
    else if (b > 12 && validDate(y, a, b)) out.push({ y, m: a, d: b, time });
    else if (validDate(y, b, a)) out.push({ y, m: b, d: a, time, ambiguous: validDate(y, a, b) && a !== b ? { m: a, d: b } : undefined }); // dd/mm is the Ethiopian convention
  }
  for (const m of text.matchAll(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\b/g)) {
    const mo = MONTHS[m[1].toLowerCase().slice(0, m[1].toLowerCase().startsWith("sept") ? 4 : 3)]; const d = Number(m[2]); const y = Number(m[3]);
    if (mo && validDate(y, mo, d)) out.push({ y, m: mo, d, time: fmtTime(timeAfter(text.slice(m.index! + m[0].length, m.index! + m[0].length + 14))) });
  }
  for (const m of text.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,9})\.?,?[\s-]+(20\d{2})\b/g)) {
    const mo = MONTHS[m[2].toLowerCase().slice(0, m[2].toLowerCase().startsWith("sept") ? 4 : 3)]; const d = Number(m[1]); const y = Number(m[3]);
    if (mo && validDate(y, mo, d)) out.push({ y, m: mo, d, time: fmtTime(timeAfter(text.slice(m.index! + m[0].length, m.index! + m[0].length + 14))) });
  }
  return out;
}

/* ───────────────────────── references ───────────────────────── */
const LOOK: Record<string, string> = { O: "0", Q: "0", D: "0", I: "1", L: "1", S: "5", B: "8", Z: "2", G: "6" };
const fixDigits = (s: string) => s.toUpperCase().replace(/[OQDILSBZG]/g, (c) => LOOK[c] ?? c);

interface RefCand { value: string; conf: Conf; src: "qr" | "ft" | "label" | "numeric" | "wallet" }
/** FT + YY + DDD (day of year) + 5 chars — used by CBE, Bank of Abyssinia and the other banks on the same switch. */
function ftDate(ref: string): { y: number; m: number; d: number } | undefined {
  const m = ref.match(/^FT(\d{2})(\d{3})[A-Z0-9]{5}$/);
  if (!m) return undefined;
  const y = 2000 + Number(m[1]); const n = Number(m[2]);
  if (n < 1 || n > 366) return undefined;
  return fromDoy(y, n);
}
function refCandidates(lines: string[], text: string): RefCand[] {
  const out: RefCand[] = [];
  const up = text.toUpperCase();
  for (const m of up.matchAll(/\bF[T7]\s?([0-9OQDILSBZG]{5})\s?([A-Z0-9]{5})\b/g)) {
    const value = `FT${fixDigits(m[1])}${m[2]}`;
    if (ftDate(value)) out.push({ value, conf: "high", src: "ft" });
  }
  // labelled ids (works for every bank / wallet): "Reference No: …", "Transaction ID …", value possibly on the next line
  const label = /\b(?:transaction|trans\.?|txn|trx|payment|receipt|confirmation|tracking)\s*(?:reference|ref|number|no\.?|id|code|#)|\b(?:reference|ref)\s*(?:number|no\.?|id|code|#)?\b|\bFT\s*(?:number|no\.?)|\binvoice\s*(?:number|no\.?|#)/i;
  lines.forEach((line, i) => {
    const m = line.match(label);
    if (!m) return;
    const tail = line.slice(m.index! + m[0].length);
    const pick = (s: string) => {
      const t = s.match(/^[\s:#.\-–=]*([A-Z0-9][A-Z0-9-]{5,23})\b/i);
      if (!t) return undefined;
      const v = t[1].toUpperCase().replace(/-/g, "");
      if (!/\d/.test(v) || /^(NUMBER|REFERENCE|TRANSACTION|PAYMENT|RECEIPT)$/.test(v) || (v.length < 8 && !/[A-Z]/.test(v))) return undefined;
      return v;
    };
    const v = pick(tail) ?? (tail.trim().replace(/[:#.\-–=\s]/g, "") === "" ? pick(lines[i + 1] ?? "") : undefined);
    if (!v) return;
    const ft = v.match(/^F[T7]([0-9OQDILSBZG]{5})([A-Z0-9]{5})$/);
    if (ft && ftDate(`FT${fixDigits(ft[1])}${ft[2]}`)) { out.push({ value: `FT${fixDigits(ft[1])}${ft[2]}`, conf: "high", src: "label" }); return; }
    if (/^\d{12,20}$/.test(v)) out.push({ value: v, conf: "medium", src: "numeric" });
    else out.push({ value: v, conf: v.length >= 9 && v.length <= 22 && /[A-Z]/.test(v) && /\d/.test(v) ? "medium" : "low", src: "label" });
  });
  return out;
}
/** Awash-style numeric ids start with YYMMDDhhmm of the transaction. */
function numericRefDate(ref: string): { y: number; m: number; d: number } | undefined {
  const m = ref.match(/^(\d{2})(\d{2})(\d{2})\d{6,}$/);
  if (!m) return undefined;
  const y = 2000 + Number(m[1]);
  return validDate(y, Number(m[2]), Number(m[3])) ? { y, m: Number(m[2]), d: Number(m[3]) } : undefined;
}

/** Pulls a transaction id out of whatever a receipt's QR code contains (usually a verification URL). */
export function referenceFromQr(payload: string): string | undefined {
  const up = payload.toUpperCase();
  const ft = up.match(/F[T7]([0-9OQDILSBZG]{5})([A-Z0-9]{5})/);
  if (ft && ftDate(`FT${fixDigits(ft[1])}${ft[2]}`)) return `FT${fixDigits(ft[1])}${ft[2]}`;
  const keyed = payload.match(/(?:id|ref|reference|txn|trx|transaction(?:id|number)?|receipt|trans)[=/:]\s*([A-Za-z0-9]{8,24})/i);
  if (keyed && /\d/.test(keyed[1])) return keyed[1].toUpperCase();
  const tail = payload.split(/[/?&=#]/).reverse().find((t) => /^[A-Za-z0-9]{8,24}$/.test(t) && /\d/.test(t) && /[A-Za-z]/.test(t));
  return tail?.toUpperCase();
}

/* ───────────────────────── amounts ───────────────────────── */
const NUM = /(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d{1,3}(?: \d{3})+(?=\.\d{2})|\d+)(?:\.(\d{1,2}))?(?!\d)/g;
const FEE_WORD = /\b(fee|fees|charge|charges|vat|tax|commission|comm|balance|edrrf|disaster|stamp|duty|cashback|discount|penalty|levy|contribution|recovery)\b/i;
const toNum = (m: RegExpMatchArray) => Number(m[1].replace(/[, ]/g, "") + (m[2] ? "." + m[2] : ""));

/** Removes dates, times, ids, masked accounts and phone numbers so their digits aren't mistaken for money. */
function stripNoise(line: string): string {
  return line
    .replace(/\b20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}\b/g, " ")
    .replace(/\b\d{1,2}[-/.]\d{1,2}[-/.]20\d{2}\b/g, " ")
    .replace(/\b[A-Za-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+20\d{2}\b/g, " ")
    .replace(/\b\d{1,2}(?:st|nd|rd|th)?[\s-]+[A-Za-z]{3,9}\.?,?[\s-]+20\d{2}\b/g, " ")
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?/gi, " ")
    .replace(/\bF[T7][0-9A-Z]{8,12}\b/gi, " ")
    .replace(/\bETB[-–]\s?\d{3,6}\b/gi, " ACCT ")
    .replace(/[\d*#xX•]*[*#•][\d*#xX•]*/g, " ")
    .replace(/\d+(?:\.\d+)?\s*%/g, " ")
    .replace(/\+?251\d{9}|\b0[79]\d{8}\b/g, " ")
    .replace(/\b\d{9,}\b/g, " ");
}

const UNITS: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
export function wordsToNumber(s: string): number | undefined {
  let total = 0, cur = 0, seen = false;
  for (const t of s.toLowerCase().replace(/[^a-z\s-]/g, " ").split(/[\s-]+/).filter(Boolean)) {
    if (t in UNITS) { cur += UNITS[t]; seen = true; }
    else if (t in TENS) { cur += TENS[t]; seen = true; }
    else if (t === "hundred") { cur = (cur || 1) * 100; seen = true; }
    else if (t === "thousand") { total += (cur || 1) * 1000; cur = 0; seen = true; }
    else if (t === "million") { total += (cur || 1) * 1_000_000; cur = 0; seen = true; }
    else if (t === "and") continue;
    else if (seen) break;
  }
  return seen ? total + cur : undefined;
}

function pickAmount(lines: string[], text: string): { amount?: number; amounts?: number[]; conf?: Conf } {
  type C = { v: number; score: number; hits: number };
  const cands = new Map<number, C>();
  const all: number[] = [];
  const add = (v: number, score: number) => {
    const c = cands.get(v);
    if (!c) cands.set(v, { v, score, hits: 1 });
    else { c.score = Math.max(c.score, score) + 0.5; c.hits++; }
  };
  const inRange = (v: number) => v > 0 && v <= 100_000_000;

  // sentence forms: "ETB 41,100.00 has been debited…", "you have transferred ETB 500 to …"
  const flat = text.replace(/\s+/g, " ");
  for (const m of flat.matchAll(/\b(?:ETB|Birr|Br)\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s+(?:has been|was|is)\s+(?:debited|credited|transferred|sent|paid)/gi)) add(toNum(m), 9);
  for (const m of flat.matchAll(/\b(?:transferred|sent|paid|payment of|sent you)\s+(?:ETB|Birr|Br)\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/gi)) add(toNum(m), 9);

  lines.forEach((line, i) => {
    const L = stripNoise(line);
    let prevEnd = 0;
    for (const m of L.matchAll(NUM)) {
      const v = toNum(m);
      if (!inRange(v)) { prevEnd = m.index! + m[0].length; continue; }
      let label = L.slice(prevEnd, m.index!).trim();
      prevEnd = m.index! + m[0].length;
      if (!/[a-z]{3}/i.test(label.replace(/\b(etb|birr|br)\b/gi, ""))) {
        const prev = lines[i - 1] ?? "";
        if (prev && !/\d/.test(stripNoise(prev)) && /[a-z]{3}/i.test(prev)) label = prev;
      }
      const after = L.slice(m.index! + m[0].length, m.index! + m[0].length + 8);
      const money = /\b(etb|birr|br)\b/i.test(label) || /^\s*(etb|birr|br)\b/i.test(after);
      all.push(v);
      const lab = label.toLowerCase();
      if (FEE_WORD.test(lab) && !/\btotal\b/.test(lab)) continue;
      let score = 0;
      if (/(transferred|transfered|transfer|net)\s*amount|amount\s*(transferred|transfered|sent|paid|credited)|amount\s*in\s*figures/.test(lab)) score = 10;
      else if (/\btotal\b.*\b(debit|paid|deduct)|\bdebited\b/.test(lab)) score = 4;
      else if (/\btotal\b/.test(lab)) score = 5;
      else if (/^\W*(amount|paid|payment|sent|settled amount|amount paid)\W*(etb|birr|br)?\W*$/.test(lab)) score = 9;
      else if (/amount|paid|sent|payment/.test(lab)) score = 6;
      else if (money && m[2]) score = 5;
      else if (money) score = 4;
      if (score) add(v, score + (m[2] ? 0.5 : 0) + (m[1].includes(",") ? 0.5 : 0));
    }
  });
  // bare decimals with no label at all (table whose label column was lost by OCR) only help the arithmetic below
  for (const m of stripNoise(text).matchAll(NUM)) { const v = toNum(m); if (inRange(v) && (m[2] || m[1].includes(",")) && !all.includes(v)) all.push(v); }

  // total = amount + commission + VAT (±1 birr rounding): the smaller number of such a pair is what was actually paid
  const nums = [...new Set(all)].filter((n) => n > 0).sort((a, b) => b - a);
  let arithmeticBase: number | undefined; let arithmeticTotal: number | undefined;
  outer: for (const T of nums) for (const B of nums) {
    if (B >= T || T - B > 0.25 * B + 5) continue;
    const diff = T - B; const rest = nums.filter((n) => n !== T && n !== B && n <= diff + 1);
    const sums: number[] = [];
    for (let a = 0; a < rest.length; a++) { sums.push(rest[a]); for (let b = a + 1; b < rest.length; b++) { sums.push(rest[a] + rest[b]); for (let c = b + 1; c < rest.length; c++) sums.push(rest[a] + rest[b] + rest[c]); } }
    if (sums.some((s) => Math.abs(s - diff) <= 1.001)) { arithmeticBase = B; arithmeticTotal = T; break outer; }
  }
  if (arithmeticBase !== undefined) {
    const c = cands.get(arithmeticBase); if (c) { c.score += 4; c.hits++; } else cands.set(arithmeticBase, { v: arithmeticBase, score: 6, hits: 1 });
    const t = cands.get(arithmeticTotal!); if (t) t.score -= 5;
  }
  // "Amount in words: six thousand five hundred"
  const w = text.match(/in\s*words\s*[:\-–]*\s*([a-z][a-z\s-]{3,80})/i);
  const words = w ? wordsToNumber(w[1]) : undefined;
  if (words) { const c = cands.get(words); if (c) { c.score += 5; c.hits++; } else if (all.includes(words)) cands.set(words, { v: words, score: 7, hits: 1 }); }

  const ranked = [...cands.values()].sort((a, b) => b.score - a.score || b.v - a.v);
  const top = ranked[0];
  if (!top) return {};
  const corroborated = top.hits >= 2 || top.v === arithmeticBase || top.v === words;
  const lonely = ranked.every((c) => c === top || c.score < 5);   // nothing else on the receipt looks like the paid amount
  const conf: Conf = top.score >= 9 && (corroborated || lonely) ? "high" : top.score >= 5 ? "medium" : "low";
  const runnerUp = ranked[1];
  const amounts = ranked.filter((c) => c.score >= 5).map((c) => num2(c.v));
  return { amount: num2(top.v), amounts, conf: runnerUp && runnerUp.score >= top.score - 0.5 && runnerUp.v !== top.v && conf !== "high" ? "low" : conf };
}

/* ───────────────────────── parties ───────────────────────── */
type PKey = "payerAccount" | "payerName" | "receiverAccount" | "receiverName" | "receiverBank" | "reason";
const PARTY_LABELS: { key: PKey; re: RegExp }[] = [
  { key: "receiverAccount", re: /^(?:receiver|beneficiary|recipient|payee|credit(?:ed)?|destination|to)\s*(?:a\/?c|account)\b(?:\s*(?:no\.?|number))?(?!\s*name)/i },
  { key: "payerAccount", re: /^(?:source|sender|payer|debit(?:ed)?|from)\s*(?:a\/?c|account)\b(?:\s*(?:no\.?|number))?(?!\s*name)/i },
  { key: "receiverBank", re: /^(?:receiver|beneficiary|recipient|destination|credit(?:ed)?)\s*bank(?:\s*name)?|^bank\s*name/i },
  { key: "payerName", re: /^(?:source\s*account\s*name|sender\s*name|sender|payer(?:\s*name)?|paid\s*by|from\s*name|debited\s*from|account\s*holder|customer\s*name|originator|ordering\s*customer)/i },
  { key: "receiverName", re: /^(?:credited\s*party(?:\s*name)?|transaction\s*to|receiver\s*name|receiver|beneficiary(?:\s*name)?|recipient(?:\s*name)?|payee(?:\s*name)?|credited\s*to|paid\s*to|destination\s*account\s*name|account\s*name|to\s*name)/i },
  { key: "reason", re: /^(?:payment\s*reason|reason(?:\s*for\s*payment)?|purpose|narrative|remarks?|description|note)/i },
];
const ANY_LABEL = /^(?:payment\s*date|transaction\s*(?:date|time|type|id|reference|ref)|reference|amount|vat|charge|comm|total|transfer|inputter|authori[sz]er|payer|receiver|source|sender|bank|reason|note|date|time|type|status|branch|service)/i;
const MASK = /[\dxX*#•.]{4,}/;
const accountTail = (s?: string) => s?.match(/(\d{3,})\s*$/)?.[1];
const cleanName = (s: string) => s.replace(/[^A-Za-zሀ-፿\s.'-]/g, " ").replace(/\s{2,}/g, " ").replace(/^[\s.'-]+|[\s.'-]+$/g, "");
const isNameish = (s: string) => /^[A-Za-zሀ-፿.'\s-]{2,40}$/.test(s) && s.trim().split(/\s+/).length <= 3;

function parseParties(lines: string[], text: string): Partial<Pick<Parsed, "payer" | "payerAccount" | "receiver" | "receiverAccount" | "receiverBank" | "reason">> {
  const out: Record<string, string> = {};
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const { key, re } of PARTY_LABELS) {
      const m = line.match(re);
      if (!m) continue;
      let val = line.slice(m[0].length).replace(/^[\s:.\-–=]+/, "").trim();
      if (!val) val = (lines[i + 1] && !ANY_LABEL.test(lines[i + 1]) ? lines[i + 1] : "").trim();
      if (key === "payerAccount" || key === "receiverAccount") {
        const acc = val.match(MASK)?.[0] ?? val.match(/\d{6,}/)?.[0];
        if (acc && /\d{2,}\s*$/.test(acc) && !out[key]) out[key] = acc;
      } else if (key === "payerName" || key === "receiverName") {
        let name = cleanName(val);
        const next = lines[i + 1] ?? "";
        if (name && isNameish(name) && name.split(/\s+/).length <= 2 && val === line.slice(m[0].length).replace(/^[\s:.\-–=]+/, "").trim()
          && isNameish(next) && next.split(/\s+/).length <= 2 && !ANY_LABEL.test(next) && !PARTY_LABELS.some((p) => p.re.test(next)) && !/\d/.test(next)) name = `${name} ${cleanName(next)}`;
        if (name.length >= 3 && /[A-Za-zሀ-፿]{2}/.test(name) && !out[key]) out[key] = name;
      } else if (key === "receiverBank") {
        const b = canonicalBank(val); if (b && !out[key]) out[key] = b;
      } else if (key === "reason") {
        const r = val.replace(/\s+/g, " ").trim();
        if (r.length >= 2 && r.length <= 120 && !out[key]) out[key] = r;
      }
      break;
    }
  }
  // sentence forms (CBE app / telebirr)
  const flat = text.replace(/\s+/g, " ");
  const cbe = flat.match(/debited from\s+(.+?)\s+ETB[-–\s]*([\dxX*]{3,})\s+for\s+(.+?)\s+ETB[-–\s]*([\dxX*]{3,})\s+on\b/i);
  if (cbe) {
    out.payerName ||= cleanName(cbe[1]); out.payerAccount ||= cbe[2];
    out.receiverName ||= cleanName(cbe[3]); out.receiverAccount ||= cbe[4];
  }
  const tele = flat.match(/transferred\s+ETB\s*[\d,.]+\s+to\s+(.+?)\s*[(\[]\s*([\d*xX\s+]{6,})[)\]]/i);
  if (tele) { out.receiverName ||= cleanName(tele[1]); out.receiverAccount ||= tele[2].replace(/\s+/g, ""); }
  const reason = flat.match(/\bReason\s*[:\-]\s*(.+?)(?:\s+Total Amount|\s+Total|\.\s|$)/i);
  if (reason) out.reason ||= reason[1].trim().slice(0, 120);
  return { payer: out.payerName, payerAccount: out.payerAccount, receiver: out.receiverName, receiverAccount: out.receiverAccount, receiverBank: out.receiverBank, reason: out.reason };
}

/* ───────────────────────── main text parser ───────────────────────── */
function detectBank(lines: string[], text: string): { bank?: string; method?: ReceiptMethod } {
  let best: { name: string; method?: ReceiptMethod; score: number } | undefined;
  for (const b of BANKS) {
    const all = text.match(new RegExp(b.re.source, "gi"))?.length ?? 0;
    if (!all) continue;
    const head = lines.slice(0, 8).some((l) => b.re.test(l)) ? 3 : 0;
    const foot = lines.slice(-4).some((l) => b.re.test(l)) ? 1 : 0;
    const score = all + head + foot + (b.method !== "bank_transfer" && b.method ? 1 : 0);
    if (!best || score > best.score) best = { name: b.name, method: b.method, score };
  }
  return { bank: best?.name, method: best?.method };
}

export function parseReceiptText(raw: string): Parsed {
  const text = clean(raw);
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const warnings: string[] = [];
  const conf: Parsed["conf"] = {};

  const { amount, amounts, conf: amountConf } = pickAmount(lines, text);
  if (amount) { conf.amount = amountConf; }

  const refs = refCandidates(lines, text);
  const dates = findDates(text);

  // choose the reference
  let reference: string | undefined; let refConf: Conf | undefined;
  const orderRef = (a: RefCand, b: RefCand) => rank[b.conf] - rank[a.conf];
  refs.sort(orderRef);
  if (refs[0]) { reference = refs[0].value; refConf = refs[0].conf; }
  if (!reference) {
    for (const m of text.matchAll(/\b(\d{12,20})\b/g)) {
      const d = numericRefDate(m[1]);
      if (d && dates.some((x) => x.y === d.y && x.m === d.m && x.d === d.d)) { reference = m[1]; refConf = "medium"; break; }
    }
  }

  // choose the date, steering ambiguous dd/mm vs mm/dd with the reference's own date
  const refD = reference ? ftDate(reference) ?? numericRefDate(reference) : undefined;
  let date: FoundDate | undefined;
  if (refD) date = dates.find((d) => d.y === refD.y && d.m === refD.m && d.d === refD.d) ?? dates.find((d) => d.ambiguous && d.y === refD.y && d.ambiguous.m === refD.m && d.ambiguous.d === refD.d && ((d.m = refD.m), (d.d = refD.d), true));
  date ??= dates[0];
  let dateConf: Conf | undefined;
  if (date) {
    dateConf = date.ambiguous ? "low" : "medium";
    if (refD) {
      if (refD.y === date.y && refD.m === date.m && refD.d === date.d) { dateConf = "high"; if (refConf) refConf = bump(refConf) === "high" ? "high" : refConf; }
      else { warnings.push("The date printed on the receipt doesn't match the date inside the transaction reference — check both."); dateConf = "low"; if (refConf === "high") refConf = "medium"; }
    }
  } else if (refD && reference) {
    date = { y: refD.y, m: refD.m, d: refD.d }; dateConf = "medium";
  }
  if (date && (date.y < 2020 || date.y > new Date().getFullYear() + 1)) warnings.push("The receipt date looks odd (it may be in the Ethiopian calendar).");
  if (date && Date.UTC(date.y, date.m - 1, date.d) > Date.now() + 864e5) warnings.push("The receipt date is in the future.");

  const { bank, method } = detectBank(lines, text);
  const parties = parseParties(lines, text);
  if (reference) conf.reference = refConf;
  if (date) conf.date = dateConf;
  return {
    amount, amounts, reference, date: date ? iso(date.y, date.m, date.d) : undefined, time: date?.time,
    bank, method, ...parties, conf, warnings,
  };
}

/** Merges two readings of the same receipt: agreement raises confidence, otherwise the more confident value wins. */
export function mergeReadings(a: Parsed, b: Parsed): Parsed {
  const out: Parsed = { ...a, conf: { ...a.conf }, warnings: [...new Set([...a.warnings, ...b.warnings])] };
  for (const k of ["amount", "reference", "date"] as const) {
    const av = a[k], bv = b[k];
    if (bv === undefined) continue;
    if (av === undefined) { (out as any)[k] = bv; out.conf[k] = b.conf[k]; }
    else if (av === bv) out.conf[k] = bump(better(a.conf[k], b.conf[k]) ? a.conf[k] ?? "low" : b.conf[k] ?? "low");
    else if (rank[b.conf[k] ?? "low"] > rank[a.conf[k] ?? "low"]) { (out as any)[k] = bv; out.conf[k] = b.conf[k]; }
    else if (rank[b.conf[k] ?? "low"] === rank[a.conf[k] ?? "low"] && rank[a.conf[k] ?? "low"] >= 1) { out.conf[k] = "low"; out.warnings.push(`Two reads of the receipt disagree on the ${k} — please check it.`); }
  }
  if (a.amounts || b.amounts) out.amounts = [...new Set([...(out.amount !== undefined ? [out.amount] : []), ...(a.amounts ?? []), ...(b.amounts ?? [])])];
  for (const k of ["time", "bank", "method", "receiverBank", "payer", "payerAccount", "receiver", "receiverAccount", "reason"] as const) if (out[k] === undefined && b[k] !== undefined) (out as any)[k] = b[k];
  return out;
}

/** Folds the QR code's transaction id into a reading: it is exact, so it overrides any OCR guess. */
export function applyQr(r: Parsed, payload: string | undefined): Parsed {
  const ref = payload ? referenceFromQr(payload) : undefined;
  if (!ref) return r;
  const out: Parsed = { ...r, conf: { ...r.conf }, warnings: [...r.warnings] };
  if (r.reference && r.reference !== ref && r.conf.reference && r.conf.reference !== "low") out.warnings.push(`The QR code (${ref}) and the printed reference (${r.reference}) differ — the QR code was used.`);
  out.reference = ref; out.conf.reference = "high";
  const d = ftDate(ref) ?? numericRefDate(ref);
  if (d && !out.date) { out.date = iso(d.y, d.m, d.d); out.conf.date = "medium"; }
  return out;
}

/* ───────────────────────── checks against the school's accounts ───────────────────────── */
const tokens = (s?: string) => (s ?? "").toUpperCase().split(/[^A-Zሀ-፿]+/).filter((t) => t.length >= 3 && !["PLC", "BANK", "THE", "AND", "SCHOOL", "ACADEMY"].includes(t));

export interface AccountMatch { account?: BankAccount; strength: "strong" | "weak" | "none"; warnings: string[] }
/** Which of the school's saved accounts did this receipt pay into? Uses the visible account tail, the receiver name and the bank. */
export function matchSchoolAccount(r: Pick<ReceiptReading, "receiver" | "receiverAccount" | "receiverBank" | "bank">, accounts: BankAccount[]): AccountMatch {
  const tail = accountTail(r.receiverAccount);
  const rTokens = tokens(r.receiver);
  const rBank = r.receiverBank ?? r.bank;
  const scored = accounts.map((a) => {
    const digits = a.accountNumber.replace(/\D/g, "");
    const tailOk = !!tail && tail.length >= 3 && digits.endsWith(tail.slice(-Math.min(tail.length, 6)));
    const nameHits = tokens(a.accountName).filter((t) => rTokens.includes(t)).length;
    const bankOk = !!rBank && canonicalBank(a.bankName) === canonicalBank(rBank);
    return { a, tailOk, nameHits, bankOk, score: (tailOk ? 4 : 0) + Math.min(nameHits, 2) * 2 + (bankOk ? 1 : 0) };
  }).filter((x) => x.score > 0).sort((x, y) => y.score - x.score);
  const top = scored[0];
  const warnings: string[] = [];
  const hasReceiverInfo = !!(tail || rTokens.length);
  if (!top) {
    if (hasReceiverInfo && accounts.length) warnings.push(`The receiver on this receipt${r.receiver ? ` (${r.receiver})` : ""} doesn't match any of the school's bank accounts — check it was paid to the right account.`);
    return { strength: "none", warnings };
  }
  if (scored[1] && scored[1].score === top.score) return { strength: "none", warnings };
  const strong = (top.tailOk && (top.nameHits > 0 || top.bankOk || (tail?.length ?? 0) >= 4)) || top.nameHits >= 2;
  if (!strong && hasReceiverInfo && r.receiver && !top.nameHits) warnings.push("Only part of the receiver details match the school's account — double-check the account.");
  return { account: top.a, strength: strong ? "strong" : "weak", warnings };
}

/** Human line for the "Read from the receipt" note. */
export function describeReading(r: ReceiptReading, money: (n: number) => string): string {
  return [r.amount ? money(r.amount) : "", r.reference ? `ref ${r.reference}` : "", r.date ?? "", r.bank ?? ""].filter(Boolean).join(" · ");
}

/* ───────────────────────── image side ───────────────────────── */
async function loadCanvas(file: File, target: (long: number) => number): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("Couldn't read that image.")); i.src = url; });
    const long = Math.max(img.width, img.height); const scale = target(long) / long;
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    const ctx = c.getContext("2d"); if (!ctx) throw new Error("no canvas");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(url); }
}
const toBlob = (c: HTMLCanvasElement) => new Promise<Blob>((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error("no blob"))), "image/png"));

/** Grayscale + contrast stretch (works on every browser, unlike ctx.filter) for the second OCR pass. */
function enhance(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement("canvas"); c.width = src.width; c.height = src.height;
  const ctx = c.getContext("2d")!; ctx.drawImage(src, 0, 0);
  const img = ctx.getImageData(0, 0, c.width, c.height); const d = img.data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) { const g = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]); d[i] = d[i + 1] = d[i + 2] = g; hist[g]++; }
  const n = d.length / 4; let lo = 0, hi = 255, acc = 0;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc > n * 0.01) { lo = i; break; } }
  acc = 0; for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc > n * 0.01) { hi = i; break; } }
  const span = Math.max(40, hi - lo);
  for (let i = 0; i < d.length; i += 4) { const v = Math.max(0, Math.min(255, ((d[i] - lo) * 255) / span)); const s = v < 110 ? v * 0.7 : v > 170 ? 255 : v; d[i] = d[i + 1] = d[i + 2] = s; }
  ctx.putImageData(img, 0, 0); return c;
}

async function decodeQr(canvas: HTMLCanvasElement): Promise<string | undefined> {
  try {
    const jsQR = (await import("jsqr")).default;
    const tryRegion = (sx: number, sy: number, sw: number, sh: number) => {
      const t = document.createElement("canvas"); const k = Math.min(2, 1400 / Math.max(sw, sh)) ; t.width = Math.round(sw * Math.max(1, k)); t.height = Math.round(sh * Math.max(1, k));
      const x = t.getContext("2d"); if (!x) return undefined;
      x.drawImage(canvas, sx, sy, sw, sh, 0, 0, t.width, t.height);
      const id = x.getImageData(0, 0, t.width, t.height);
      return jsQR(id.data, id.width, id.height, { inversionAttempts: "attemptBoth" })?.data || undefined;
    };
    const W = canvas.width, H = canvas.height;
    return tryRegion(0, 0, W, H) ?? tryRegion(0, Math.floor(H / 2), W, Math.ceil(H / 2)) ?? tryRegion(0, 0, W, Math.ceil(H / 2))
      ?? tryRegion(Math.floor(W / 2), Math.floor(H / 2), Math.ceil(W / 2), Math.ceil(H / 2)) ?? tryRegion(0, Math.floor(H / 2), Math.ceil(W / 2), Math.ceil(H / 2));
  } catch { return undefined; }
}

export const canReadReceipt = (file: File) => /^image\/(jpeg|png|webp)$/.test(file.type);

const complete = (r: Parsed) => r.amount !== undefined && r.reference !== undefined && r.conf.amount === "high" && r.conf.reference === "high" && !!r.date;

export async function readReceipt(file: File): Promise<ReceiptReading> {
  const { createWorker } = await import("tesseract.js");
  const base = await loadCanvas(file, (long) => (long > 2200 ? 2200 : long < 1100 ? Math.min(long * 2, 1100) : long));
  const qr = await decodeQr(base);
  const worker = await createWorker("eng", 1, { workerPath: "/ocr/worker.min.js", corePath: "/ocr/core", langPath: "/ocr/lang", workerBlobURL: false, gzip: true });
  try {
    const first = await worker.recognize(await toBlob(base));
    let text = first.data.text;
    let parsed = applyQr(parseReceiptText(text), qr);
    if (!complete(parsed)) {
      // second opinion: different page layout + cleaned-up image; merged with the first so agreement counts as confirmation
      await worker.setParameters({ tessedit_pageseg_mode: "6" as never });
      const second = await worker.recognize(await toBlob(enhance(base)));
      text += "\n" + second.data.text;
      parsed = applyQr(mergeReadings(parseReceiptText(first.data.text), parseReceiptText(second.data.text)), qr);
    }
    return { ...parsed, text };
  } finally { void worker.terminate(); }
}
