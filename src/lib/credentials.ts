/* Username + simple-password generation for bulk account creation. */

// Ethiopic (Ge'ez) syllables → Latin, so Amharic / Tigrinya names still give a usable username.
// Rows start at U+1200 and are 8 code points each: 7 vowel orders (ä u i a e ə o) + labialised.
const ETHIOPIC_ROWS = ["h", "l", "h", "m", "s", "r", "s", "sh", "q", "qu", "q", "qu", "b", "v", "t", "ch", "h", "hu", "n", "ny", "", "k", "ku", "h", "hu", "w", "", "z", "zh", "y", "d", "d", "j", "g", "gu", "ng", "t", "ch", "p", "ts", "ts", "f", "p"];
const ORDER_VOWELS = ["e", "u", "i", "a", "e", "", "o", "wa"];

function transliterate(input: string): string {
  let out = "";
  let atWordStart = true;
  for (const ch of input) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0x1200 && cp < 0x1200 + ETHIOPIC_ROWS.length * 8) {
      const row = Math.floor((cp - 0x1200) / 8);
      const order = (cp - 0x1200) % 8;
      const consonant = ETHIOPIC_ROWS[row];
      let vowel = ORDER_VOWELS[order];
      if (consonant === "" && order === 0) vowel = "a";        // አ / ዐ in the first order read "a"
      if (order === 5) vowel = atWordStart ? "i" : "";          // a bare consonant is silent, except at the start
      out += consonant + vowel;
      atWordStart = false;
    } else {
      out += ch;
      atWordStart = /\s/.test(ch);
    }
  }
  return out;
}

const latin = (s: string) =>
  transliterate(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** "Abebe Kebede Tadesse" → "abebe.tadesse". Falls back when the name has no usable letters. */
export function baseUsername(fullName: string, fallback: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  const first = latin(parts[0] ?? "");
  const last = parts.length > 1 ? latin(parts[parts.length - 1]) : "";
  let u = last ? `${first}.${last}` : first;
  u = u.replace(/^\.+|\.+$/g, "").slice(0, 28);
  const digits = latin(fallback).replace(/\D/g, "").slice(-4);
  if (u.replace(/\./g, "").length < 3) u = `${u}${digits}`.replace(/^\.+/, "") || latin(fallback) || "user";
  return u.length < 3 ? `${u}${Math.floor(100 + Math.random() * 900)}` : u;
}

/** Makes every username in the list unique (kebede, kebede2, kebede3…), also against `taken`. */
export function uniqueUsernames(bases: string[], taken: Set<string> = new Set()): string[] {
  const used = new Set(taken);
  return bases.map((b) => {
    let u = b, i = 1;
    while (used.has(u)) { i += 1; u = `${b}${i}`; }
    used.add(u);
    return u;
  });
}

const CONS = "bdfgklmnprstz";
const VOW = "aeiou";
const pick = (chars: string, buf: Uint32Array, i: number) => chars[buf[i] % chars.length];

/** Easy to read out and type: two syllables + 3 digits, e.g. "kame472". (7 characters, no look-alikes.) */
export function simplePassword(): string {
  const buf = new Uint32Array(7);
  crypto.getRandomValues(buf);
  const digits = "23456789";
  return pick(CONS, buf, 0) + pick(VOW, buf, 1) + pick(CONS, buf, 2) + pick(VOW, buf, 3) + pick(digits, buf, 4) + pick(digits, buf, 5) + pick(digits, buf, 6);
}

export const cleanUsername = (v: string) => v.toLowerCase().replace(/[^a-z0-9._-]/g, "");
