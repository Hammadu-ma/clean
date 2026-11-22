import type { SchoolClass } from "../types";

/** Columns of the import template, in order. `aliases` are extra header names accepted. */
export interface ImportColumn { key: string; label: string; required?: boolean; example: string; note: string; aliases: string[] }

export const IMPORT_COLUMNS: ImportColumn[] = [
  { key: "first_name", label: "First name", required: true, example: "Abebe", note: "Required.", aliases: ["firstname", "given name", "givenname", "name"] },
  { key: "middle_name", label: "Middle name", example: "Kebede", note: "Optional (e.g. father's name).", aliases: ["middlename", "father name", "fathers name"] },
  { key: "last_name", label: "Last name", required: true, example: "Tadesse", note: "Required (grandfather's / family name).", aliases: ["lastname", "surname", "family name", "familyname", "grandfather name"] },
  { key: "gender", label: "Gender", required: true, example: "Male", note: "Required. Male or Female (M / F also accepted).", aliases: ["sex"] },
  { key: "dob", label: "Date of birth", required: true, example: "2012-03-25", note: "Required. YYYY-MM-DD is safest; DD/MM/YYYY is read day-first.", aliases: ["date of birth", "dateofbirth", "birth date", "birthdate", "birthday", "date_of_birth"] },
  { key: "grade", label: "Grade", required: true, example: "Grade 5", note: "Required. Must match a grade in Classes & sections.", aliases: ["class", "level", "grade/class", "class name"] },
  { key: "section", label: "Section", required: true, example: "A", note: "Required. Must match a section of that grade (may be left blank if the grade has one section).", aliases: ["stream", "division"] },
  { key: "roll_number", label: "Roll number", example: "12", note: "Optional whole number.", aliases: ["roll", "roll no", "rollno", "roll_no"] },
  { key: "phone", label: "Student phone", example: "+251911000000", note: "Optional.", aliases: ["student phone", "mobile"] },
  { key: "email", label: "Student email", example: "", note: "Optional.", aliases: ["student email", "e-mail"] },
  { key: "address", label: "Address", example: "Addis Ababa, Bole", note: "Optional.", aliases: [] },
  { key: "guardian_name", label: "Guardian name", example: "Tadesse Alemu", note: "Optional but recommended.", aliases: ["guardian", "father", "parent", "parent name", "guardian_name"] },
  { key: "guardian_relation", label: "Guardian relation", example: "Father", note: "Optional. Father, Mother, Uncle…", aliases: ["relation", "relationship"] },
  { key: "guardian_phone", label: "Guardian phone", example: "+251922000000", note: "Optional but recommended.", aliases: ["parent phone", "guardian mobile"] },
  { key: "guardian_address", label: "Guardian address", example: "", note: "Optional. Defaults to the student's address.", aliases: ["parent address"] },
  { key: "mother_name", label: "Mother name", example: "Almaz Bekele", note: "Optional.", aliases: ["mother", "mothername"] },
  { key: "admission_date", label: "Admission date", example: "2026-09-01", note: "Optional. Defaults to today.", aliases: ["admission", "date of admission", "admitted on"] },
  { key: "previous_school", label: "Previous school", example: "", note: "Optional.", aliases: ["prev school", "last school"] },
  { key: "admission_type", label: "Admission type", example: "New Admission", note: "Optional. New Admission, Transfer or Re-admission.", aliases: ["admission kind"] },
];

const norm = (s: string) => s.toLowerCase().replace(/[\s_\-./]+/g, "");
const HEADER_LOOKUP = new Map<string, string>();
for (const c of IMPORT_COLUMNS) {
  HEADER_LOOKUP.set(norm(c.key), c.key);
  HEADER_LOOKUP.set(norm(c.label), c.key);
  for (const a of c.aliases) HEADER_LOOKUP.set(norm(a), c.key);
}

export interface RawRecord { rowNo: number; values: Record<string, string> }
export interface MappedTable { records: RawRecord[]; ignoredHeaders: string[]; missingRequired: string[] }

/** Strips the CSV-injection apostrophe our own export may have added. */
const clean = (v: string) => v.replace(/^'(?=[=+\-@])/, "").trim();

export function mapTable(table: string[][]): MappedTable {
  if (!table.length) return { records: [], ignoredHeaders: [], missingRequired: IMPORT_COLUMNS.filter((c) => c.required).map((c) => c.label) };
  const header = table[0];
  const keys = header.map((h) => HEADER_LOOKUP.get(norm(h)) ?? null);
  const seen = new Set<string>();
  const colKey = keys.map((k) => (k && !seen.has(k) ? (seen.add(k), k) : null)); // first column wins on duplicates
  const ignoredHeaders = header.filter((h, i) => !colKey[i] && h.trim() !== "");
  const missingRequired = IMPORT_COLUMNS.filter((c) => c.required && !seen.has(c.key)).map((c) => c.label);
  const records: RawRecord[] = [];
  for (let r = 1; r < table.length; r++) {
    const values: Record<string, string> = {};
    colKey.forEach((k, i) => { if (k) values[k] = clean(table[r][i] ?? ""); });
    if (Object.values(values).every((v) => v === "")) continue;
    records.push({ rowNo: r + 1, values }); // rowNo matches the spreadsheet row (header = row 1)
  }
  return { records, ignoredHeaders, missingRequired };
}

/* ---------------- value normalisers ---------------- */

const MALE = new Set(["male", "m", "boy", "man", "ወንድ", "dhiira", "dhiiraa"]);
const FEMALE = new Set(["female", "f", "girl", "woman", "ሴት", "dubartii", "durba"]);
export function parseGender(v: string): "Male" | "Female" | null {
  const k = v.trim().toLowerCase();
  return MALE.has(k) ? "Male" : FEMALE.has(k) ? "Female" : null;
}

const pad = (n: number) => String(n).padStart(2, "0");
function valid(y: number, m: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}
/** Accepts YYYY-MM-DD, YYYY/MM/DD, DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY and Excel serial numbers. */
export function parseDate(v: string): string | null {
  const s = v.trim();
  if (!s) return null;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/.exec(s);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return valid(+m[3], +m[2], +m[1]); // day-first
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const serial = Math.floor(Number(s));
    if (serial > 20000 && serial < 80000) {
      const d = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
      return valid(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    }
  }
  return null;
}

const gradeKey = (s: string) => s.toLowerCase().replace(/\b(grade|class|std|standard|year)\b/g, "").replace(/[\s_\-.]+/g, "").replace(/^0+(?=\d)/, "");
const nameKey = (s: string) => s.toLowerCase().replace(/[\s_\-.]+/g, "");

export function findPlacement(classes: SchoolClass[], grade: string, section: string): { classId: string; sectionId: string } | string {
  const gk = gradeKey(grade);
  const cls = classes.find((c) => gradeKey(c.name) === gk) ?? classes.find((c) => nameKey(c.name) === nameKey(grade));
  if (!cls) return `Grade "${grade}" doesn't exist. Check Classes & sections.`;
  const sk = nameKey(section);
  if (!sk) {
    return cls.sections.length === 1
      ? { classId: cls.id, sectionId: cls.sections[0].id }
      : `Section is required for ${cls.name} (${cls.sections.map((s) => s.name).join(", ") || "no sections set up"}).`;
  }
  const sec = cls.sections.find((s) => nameKey(s.name) === sk);
  if (!sec) return `${cls.name} has no section "${section}" (available: ${cls.sections.map((s) => s.name).join(", ") || "none"}).`;
  return { classId: cls.id, sectionId: sec.id };
}

export interface ValidatedRow {
  rowNo: number;
  values: Record<string, string>;
  errors: string[];
  warnings: string[];
  /** Only set when there are no errors. Sent to save_student via bulk_save_students. */
  payload?: Record<string, unknown>;
  dupKey: string;
}

export const dupKeyOf = (first: string, last: string, dob: string) => `${nameKey(first)}|${nameKey(last)}|${dob}`;

export function validateRecord(rec: RawRecord, classes: SchoolClass[], today: string): ValidatedRow {
  const v = rec.values;
  const errors: string[] = [];
  const warnings: string[] = [];
  const get = (k: string) => (v[k] ?? "").trim();

  if (!get("first_name")) errors.push("First name is required.");
  if (!get("last_name")) errors.push("Last name is required.");
  for (const k of ["first_name", "middle_name", "last_name"]) if (get(k).length > 80) errors.push(`${k.replace("_", " ")} is too long.`);

  const gender = parseGender(get("gender"));
  if (!get("gender")) errors.push("Gender is required.");
  else if (!gender) errors.push(`Gender "${get("gender")}" not recognised (use Male or Female).`);

  const dob = parseDate(get("dob"));
  if (!get("dob")) errors.push("Date of birth is required.");
  else if (!dob) errors.push(`Date of birth "${get("dob")}" isn't a valid date (use YYYY-MM-DD).`);
  else if (dob > today) errors.push("Date of birth is in the future.");
  else {
    const age = (Date.parse(today) - Date.parse(dob)) / (365.25 * 86400000);
    if (age < 3 || age > 30) warnings.push(`Age ${Math.floor(age)} looks unusual — check the date of birth.`);
  }

  let placement: { classId: string; sectionId: string } | null = null;
  if (!get("grade")) errors.push("Grade is required.");
  else {
    const p = findPlacement(classes, get("grade"), get("section"));
    if (typeof p === "string") errors.push(p); else placement = p;
  }

  let roll: number | null = null;
  if (get("roll_number")) {
    if (!/^\d{1,4}$/.test(get("roll_number"))) errors.push("Roll number must be a whole number.");
    else roll = Number(get("roll_number"));
  }
  if (get("email") && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(get("email"))) errors.push(`Email "${get("email")}" isn't valid.`);

  let admDate: string | null = null;
  if (get("admission_date")) {
    admDate = parseDate(get("admission_date"));
    if (!admDate) errors.push(`Admission date "${get("admission_date")}" isn't a valid date.`);
  }

  const dupKey = dob ? dupKeyOf(get("first_name"), get("last_name"), dob) : "";
  if (errors.length) return { rowNo: rec.rowNo, values: v, errors, warnings, dupKey };

  const guardianName = get("guardian_name");
  const payload: Record<string, unknown> = {
    reg_no: null, // assigned by the server (same as single registration)
    admission_no: null,
    first_name: get("first_name"), middle_name: get("middle_name"), last_name: get("last_name"),
    gender, dob,
    phone: get("phone") || null, email: get("email") || null, address: get("address") || null,
    guardian_name: guardianName || null,
    guardian_relation: get("guardian_relation") || (guardianName ? "Guardian" : null),
    guardian_phone: get("guardian_phone") || null,
    guardian_address: get("guardian_address") || get("address") || null,
    mother_name: get("mother_name") || null,
    admission_date: admDate ?? today,
    previous_school: get("previous_school") || null,
    admission_type: get("admission_type") || "New Admission",
    class_id: placement!.classId, section_id: placement!.sectionId,
    roll_number: roll,
    row_no: rec.rowNo,
  };
  return { rowNo: rec.rowNo, values: v, errors, warnings, payload, dupKey };
}
