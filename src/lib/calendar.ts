import { useSyncExternalStore } from "react";
import type { Lang } from "./i18n";

/**
 * Switchable calendar for *displaying* dates (Gregorian or Ethiopian).
 * Stored/transmitted dates stay Gregorian ISO strings — only the display changes.
 * Native <input type="date"> pickers remain Gregorian (browser-controlled).
 */
export type Calendar = "gregorian" | "ethiopian";
const STORAGE_KEY = "app.calendar";

function readCal(): Calendar {
  try { if (localStorage.getItem(STORAGE_KEY) === "gregorian") return "gregorian"; } catch { /* ignore */ }
  return "ethiopian"; // default unless the user picked Gregorian
}
let current: Calendar = readCal();
const listeners = new Set<() => void>();

export function setCalendar(c: Calendar) {
  current = c;
  try { localStorage.setItem(STORAGE_KEY, c); } catch { /* ignore */ }
  listeners.forEach((fn) => fn());
}
export function getCalendar(): Calendar { return current; }
export function useCalendar(): Calendar {
  return useSyncExternalStore(
    (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    () => current,
    () => "ethiopian" as Calendar,
  );
}

/* ---------- Gregorian <-> Ethiopian (via Julian Day Number) ---------- */
const ETH_EPOCH_JDN = 1723856;

function gregorianToJdn(y: number, m: number, d: number): number {
  const a = Math.floor((14 - m) / 12);
  const yy = y + 4800 - a;
  const mm = m + 12 * a - 3;
  return d + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400) - 32045;
}

export function toEthiopian(date: Date): { year: number; month: number; day: number } {
  const jdn = gregorianToJdn(date.getFullYear(), date.getMonth() + 1, date.getDate());
  const k = jdn - ETH_EPOCH_JDN;
  const r = ((k % 1461) + 1461) % 1461;
  const n = (r % 365) + 365 * Math.floor(r / 1460);
  return {
    year: 4 * Math.floor(k / 1461) + Math.floor(r / 365) - Math.floor(r / 1460),
    month: Math.floor(n / 30) + 1,
    day: (n % 30) + 1,
  };
}

const ETH_MONTHS: Record<Lang, string[]> = {
  en: ["Meskerem", "Tikimt", "Hidar", "Tahsas", "Tir", "Yekatit", "Megabit", "Miazia", "Ginbot", "Sene", "Hamle", "Nehase", "Pagume"],
  om: ["Fulbaana", "Onkololeessa", "Sadaasa", "Muddee", "Amajjii", "Guraandhala", "Bitootessa", "Ebla", "Caamsaa", "Waxabajjii", "Adoolessa", "Hagayya", "Qaammee"],
  am: ["መስከረም", "ጥቅምት", "ኅዳር", "ታኅሣሥ", "ጥር", "የካቲት", "መጋቢት", "ሚያዝያ", "ግንቦት", "ሰኔ", "ሐምሌ", "ነሐሴ", "ጳጉሜን"],
};
const WEEKDAYS: Record<Lang, string[]> = {
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  om: ["Dil", "Wix", "Kib", "Rob", "Kam", "Jim", "San"],
  am: ["እሑድ", "ሰኞ", "ማክሰኞ", "ረቡዕ", "ሐሙስ", "አርብ", "ቅዳሜ"],
};
const WEEKDAYS_LONG: Record<Lang, string[]> = {
  en: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
  om: ["Dilbata", "Wiixata", "Kibxata", "Roobii", "Kamisa", "Jimaata", "Sanbata"],
  am: ["እሑድ", "ሰኞ", "ማክሰኞ", "ረቡዕ", "ሐሙስ", "አርብ", "ቅዳሜ"],
};
const GREG_MONTHS_AM = ["ጃንዋሪ", "ፌብሩዋሪ", "ማርች", "ኤፕሪል", "ሜይ", "ጁን", "ጁላይ", "ኦገስት", "ሴፕቴምበር", "ኦክቶበር", "ኖቬምበር", "ዲሴምበር"];

export interface DateParts {
  weekday?: "short" | "long";
  day?: boolean;
  month?: "short" | "long";
  year?: boolean;
}

/** Format a date in the active calendar. `lang` picks month/weekday names. */
export function formatCalendarDate(input: Date, parts: DateParts, lang: Lang, cal: Calendar = current): string {
  if (cal === "gregorian") {
    if (lang === "am") {
      const bits: string[] = [];
      if (parts.weekday) bits.push(WEEKDAYS_LONG.am[input.getDay()] + ",");
      if (parts.day) bits.push(String(input.getDate()));
      if (parts.month) bits.push(GREG_MONTHS_AM[input.getMonth()]);
      if (parts.year) bits.push(String(input.getFullYear()));
      return bits.join(" ");
    }
    return input.toLocaleDateString("en-GB", {
      weekday: parts.weekday, day: parts.day ? "numeric" : undefined,
      month: parts.month, year: parts.year ? "numeric" : undefined,
    });
  }
  const e = toEthiopian(input);
  const names = ETH_MONTHS[lang] ?? ETH_MONTHS.en;
  const bits: string[] = [];
  if (parts.weekday) bits.push((parts.weekday === "long" ? WEEKDAYS_LONG : WEEKDAYS)[lang][input.getDay()] + (lang === "am" ? "," : ""));
  if (parts.day) bits.push(String(e.day));
  if (parts.month) {
    const full = names[e.month - 1];
    bits.push(parts.month === "short" && lang === "en" ? full.slice(0, 3) : full);
  }
  if (parts.year) bits.push(String(e.year) + (lang === "am" ? " ዓ.ም" : " EC"));
  return bits.join(" ");
}


/**
 * Academic-year label in the active calendar. Gregorian shows the stored name
 * (e.g. "2026/27"). Ethiopian shows the EC school year, e.g. "2019 EC" /
 * "2019 ዓ.ም". The EC year is taken from the middle of the academic year, because
 * a September start can fall just before the Ethiopian new year (11 Sept).
 * Stored data is never changed.
 */
export function formatAcademicYear(year: { name: string; start?: string; end?: string } | null | undefined, lang: Lang, cal: Calendar = current): string {
  if (!year) return "";
  if (cal !== "ethiopian" || !year.start) return year.name;
  const a = new Date(`${year.start.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(a.getTime())) return year.name;
  let b = year.end ? new Date(`${year.end.slice(0, 10)}T00:00:00`) : new Date(a.getTime() + 240 * 86400000);
  if (Number.isNaN(b.getTime()) || b < a) b = new Date(a.getTime() + 240 * 86400000);
  const mid = new Date((a.getTime() + b.getTime()) / 2);
  return `${toEthiopian(mid).year}${lang === "am" ? " ዓ.ም" : " EC"}`;
}


/* ---------- helpers for the date picker (Ethiopian grid) ---------- */
/** Inverse of toEthiopian: Ethiopian (year, month 1-13, day) -> local Gregorian Date. */
export function ethiopianToDate(year: number, month: number, day: number): Date {
  const jdn = ETH_EPOCH_JDN + 365 * year + Math.floor(year / 4) + 30 * (month - 1) + (day - 1);
  const a = jdn + 32044;
  const b = Math.floor((4 * a + 3) / 146097);
  const c = a - Math.floor((146097 * b) / 4);
  const d = Math.floor((4 * c + 3) / 1461);
  const e = c - Math.floor((1461 * d) / 4);
  const m = Math.floor((5 * e + 2) / 153);
  return new Date(100 * b + d - 4800 + Math.floor(m / 10), m + 2 - 12 * Math.floor(m / 10), e - Math.floor((153 * m + 2) / 5) + 1);
}
export const ethiopianMonthNames = (lang: Lang): string[] => ETH_MONTHS[lang] ?? ETH_MONTHS.en;
export const weekdayShortNames = (lang: Lang): string[] => WEEKDAYS[lang] ?? WEEKDAYS.en;
