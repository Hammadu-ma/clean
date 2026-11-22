import type { MarksheetExport } from "./api";
import type { Cell } from "./tabular";

type Sheet = MarksheetExport;
export const isEditableStatus = (s: string) => s === "draft" || s === "returned";

const norm = (s: string) => s.toLowerCase().replace(/[\s_\-./]+/g, "");
/** "Quiz 1 (/20)", "Quiz 1 [20]", "Quiz 1 out of 20" → "quiz1" */
const itemKey = (h: string) => norm(h.replace(/\(\s*\/?\s*[\d.,]+\s*\)|\[\s*\/?\s*[\d.,]+\s*\]|\bout of\s*[\d.,]+|\/\s*[\d.,]+\s*$/gi, ""));
const ID_HEADERS = new Set(["studentid", "regno", "regid", "id", "studentno", "idnumber"]);

export const itemHeader = (i: { name: string; max: number }) => `${i.name} (/${i.max})`;

/** Table for the downloadable marksheet: identity columns + one column per item, pre-filled with current marks. */
export function marksheetTable(sheet: Sheet): { header: string[]; rows: Cell[][] } {
  const header = ["Student ID", "Name", "Section", "Roll number", ...sheet.items.map(itemHeader)];
  const rows: Cell[][] = sheet.rows.map((r) => [r.reg_no, r.full_name, r.section ?? "", r.roll_number ?? "", ...sheet.items.map((i) => (r.marks[i.id] ?? "") as Cell)]);
  return { header, rows };
}

export interface MarkRowResult {
  rowNo: number;
  regNo: string;
  name: string;
  studentId?: string;
  /** itemId → new mark, only cells that are valid. */
  values: Record<string, number>;
  /** itemId → previous mark (if any). */
  previous: Record<string, number | undefined>;
  changed: number;
  errors: string[];
}
export interface ParsedMarks { rows: MarkRowResult[]; ignoredHeaders: string[]; fatal: string | null; matchedItems: string[]; unmatchedItems: string[] }

export function parseMark(raw: string): number | string {
  const s = raw.trim().replace(/^'/, "");
  if (/^\d+,\d{1,2}$/.test(s)) return Number(s.replace(",", "."));
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return `"${raw.trim()}" isn't a valid mark (numbers only, up to 2 decimals; leave blank for no change).`;
  return Number(s);
}

export function parseMarksTable(table: string[][], sheet: Sheet): ParsedMarks {
  const empty = (fatal: string): ParsedMarks => ({ rows: [], ignoredHeaders: [], fatal, matchedItems: [], unmatchedItems: [] });
  if (table.length < 2) return empty("The file has no student rows.");
  const header = table[0];
  const idCol = header.findIndex((h) => ID_HEADERS.has(norm(h)));
  if (idCol < 0) return empty('The file needs a "Student ID" column. Download the marksheet to get the right layout.');

  const itemByKey = new Map(sheet.items.map((i) => [itemKey(i.name), i]));
  const colItem = header.map((h, c) => (c === idCol ? undefined : itemByKey.get(itemKey(h))));
  const used = new Set(colItem.filter(Boolean).map((i) => i!.id));
  const matchedItems = sheet.items.filter((i) => used.has(i.id)).map((i) => i.name);
  if (!matchedItems.length) return empty(`None of the columns match this assessment's items (${sheet.items.map((i) => i.name).join(", ")}).`);
  const identity = new Set(["name", "fullname", "studentname", "section", "roll", "rollnumber", "rollno"]);
  const ignoredHeaders = header.filter((h, c) => c !== idCol && !colItem[c] && h.trim() && !identity.has(norm(h)));

  const byReg = new Map(sheet.rows.map((r) => [r.reg_no.trim().toLowerCase(), r]));
  const seen = new Set<string>();
  const rows: MarkRowResult[] = [];
  for (let r = 1; r < table.length; r++) {
    const line = table[r];
    const regNo = (line[idCol] ?? "").trim().replace(/^'/, "");
    if (!regNo && line.every((c) => !String(c ?? "").trim())) continue;
    const student = byReg.get(regNo.toLowerCase());
    const res: MarkRowResult = { rowNo: r + 1, regNo, name: student?.full_name ?? "", studentId: student?.student_id, values: {}, previous: {}, changed: 0, errors: [] };
    if (!regNo) res.errors.push("Student ID is empty.");
    else if (!student) res.errors.push("Student ID not found in this grade.");
    else if (seen.has(regNo.toLowerCase())) res.errors.push("Duplicate Student ID in this file.");
    seen.add(regNo.toLowerCase());
    colItem.forEach((item, c) => {
      if (!item) return;
      const cell = (line[c] ?? "").trim();
      if (!cell) return;
      const v = parseMark(cell);
      if (typeof v === "string") { res.errors.push(`${item.name}: ${v}`); return; }
      if (v > item.max) { res.errors.push(`${item.name}: ${v} is above the maximum of ${item.max}.`); return; }
      const prev = student?.marks[item.id];
      res.values[item.id] = v;
      res.previous[item.id] = prev;
      if (prev === undefined || Number(prev) !== v) res.changed++;
    });
    rows.push(res);
  }
  if (!rows.length) return empty("No student rows found.");
  return { rows, ignoredHeaders, fatal: null, matchedItems, unmatchedItems: sheet.items.filter((i) => !used.has(i.id)).map((i) => i.name) };
}
