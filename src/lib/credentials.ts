import { callWrite } from "./http";
import { buildXlsx, downloadBlob } from "./tabular";

/* ------------------------------------------------------------ usernames --- */

/** Lower-case latin letters/digits only ("Chälä Bekele" -> "chalabekele"). */
export const slug = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,63}$/;

/**
 * "first.last" from a person's name; falls back to `fallback` when the name
 * has too few latin letters (e.g. Amharic script). Adds 2, 3, … until it is
 * not in `taken`, and records the result in `taken`.
 */
export function suggestUsername(names: string[], fallback: string, taken: Set<string>): string {
  const parts = names.map(slug).filter(Boolean);
  let base = parts.length > 1 ? `${parts[0]}.${parts[parts.length - 1]}` : parts[0] ?? "";
  if (base.replace(/\./g, "").length < 3) base = slug(fallback) || "user";
  base = base.slice(0, 56);
  let candidate = base;
  for (let n = 2; taken.has(candidate) || !USERNAME_RE.test(candidate); n++) {
    candidate = `${base}${n}`;
    if (n > 9999) break;
  }
  taken.add(candidate);
  return candidate;
}

/* ------------------------------------------------------------ passwords --- */

const CONSONANTS = "bdfgklmnprstz";
const VOWELS = "aeiou";
const pick = (chars: string) => {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return chars[buf[0] % chars.length];
};

/** Easy to read out and type: three syllables + three digits, e.g. "dukame482". */
export function makePassword(): string {
  let out = "";
  for (let i = 0; i < 3; i++) out += pick(CONSONANTS) + pick(VOWELS);
  for (let i = 0; i < 3; i++) out += pick("0123456789");
  return out;
}

/* -------------------------------------------------------- bulk creation --- */

export type LoginKind = "student" | "teacher" | "guardian";

export interface NewLogin {
  kind: LoginKind;
  username: string;
  password: string;
  fullName: string;
  phone?: string;
  studentId?: string;
  teacherId?: string;
  children?: string[];
}

export interface CreateResult { ok: boolean; error?: string }

const CHUNK = 50;

/** Creates the accounts in batches; results line up with `items` by position. */
export async function createLogins(items: NewLogin[], onProgress?: (done: number) => void): Promise<CreateResult[]> {
  const results: CreateResult[] = [];
  for (let i = 0; i < items.length; i += CHUNK) {
    const slice = items.slice(i, i + CHUNK);
    try {
      const res = await callWrite<{ results: { index: number; ok: boolean; error?: string }[] }>("bulk_create_user_accounts", {
        p_payload: {
          items: slice.map((x) => ({
            kind: x.kind, username: x.username, password: x.password, full_name: x.fullName,
            phone: x.phone ?? "", student_id: x.studentId ?? "", teacher_id: x.teacherId ?? "", children: x.children ?? [],
          })),
        },
      });
      const byIndex = new Map(res.results.map((r) => [r.index, r]));
      slice.forEach((_, j) => {
        const r = byIndex.get(j);
        results.push(r ? { ok: r.ok, error: r.error } : { ok: false, error: "No answer from the server." });
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "The request failed.";
      slice.forEach(() => results.push({ ok: false, error: msg }));
    }
    onProgress?.(Math.min(i + CHUNK, items.length));
  }
  return results;
}

/* ---------------------------------------------------------------- Excel --- */

export interface CredentialRow {
  kind: LoginKind;
  name: string;
  detail: string;
  username: string;
  password: string;
  status: string;
}

const KIND_LABEL: Record<LoginKind, string> = { student: "Student", guardian: "Guardian", teacher: "Teacher" };

export async function downloadCredentialsXlsx(rows: CredentialRow[], filename: string) {
  const blob = await buildXlsx([
    {
      name: "Credentials",
      header: ["Type", "Name", "Class / details", "Username", "Password", "Status"],
      rows: rows.map((r) => [KIND_LABEL[r.kind], r.name, r.detail, r.username, r.password, r.status]),
      widths: [12, 30, 30, 22, 16, 28],
    },
  ]);
  downloadBlob(filename, blob);
}
