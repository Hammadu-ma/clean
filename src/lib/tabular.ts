/* CSV + Excel helpers for the bulk import/export module.
 * CSV is hand-rolled (RFC 4180: quotes, embedded newlines, BOM, , ; tab
 * delimiters). Excel uses exceljs, loaded on demand so it never weighs down
 * the main bundle. */

export type Cell = string | number | null | undefined;

/** Detects the delimiter from the header line (Excel in many locales saves `;`). */
function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const counts: [string, number][] = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length - 1]);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ",";
}

export function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, "");
  const delim = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"' && field === "") {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(field); field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      rows.push(row); row = [];
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** CSV formula-injection guard: Excel executes a CSV cell that starts with = @
 *  (or + / - followed by a non-number). Phone numbers like +251911… stay as-is.
 *  Real .xlsx text cells are inert, so no guard is needed there. */
function safeText(v: string): string {
  return /^[=@\t\r]/.test(v) || /^[+\-][^0-9\s().-]/.test(v) ? `'${v}` : v;
}

export function toCsv(rows: Cell[][]): string {
  return rows
    .map((r) => r.map((c) => {
      const s = c == null ? "" : typeof c === "number" ? String(c) : safeText(c);
      return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(","))
    .join("\r\n");
}

export function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** UTF-8 BOM so Excel opens Amharic / Afaan Oromoo names correctly. */
export function csvBlob(rows: Cell[][]): Blob {
  return new Blob(["\uFEFF", toCsv(rows)], { type: "text/csv;charset=utf-8" });
}

const pad = (n: number) => String(n).padStart(2, "0");

function cellToString(v: any): string {
  if (v == null) return "";
  if (v instanceof Date) return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
  if (typeof v === "object") {
    if ("result" in v) return cellToString(v.result);           // formula
    if ("richText" in v) return v.richText.map((t: any) => t.text).join("");
    if ("text" in v) return cellToString(v.text);               // hyperlink
    if ("error" in v) return "";
  }
  return String(v).trim();
}

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

/** Reads the first sheet (or one named "Students") of an .xlsx, or a .csv. */
export async function readSpreadsheet(file: File): Promise<string[][]> {
  if (file.size > MAX_IMPORT_BYTES) throw new Error("File is larger than 5 MB. Split it into smaller files.");
  const name = file.name.toLowerCase();
  if (name.endsWith(".csv") || name.endsWith(".txt") || file.type === "text/csv") {
    return parseCsv(await file.text());
  }
  if (name.endsWith(".xls")) throw new Error("Old .xls files aren't supported. Save the file as .xlsx or .csv and try again.");
  if (!name.endsWith(".xlsx")) throw new Error("Unsupported file type. Use a .csv or .xlsx file.");
  const mod: any = await import("exceljs");
  const ExcelJS = mod.default ?? mod;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());
  const ws = wb.worksheets.find((w: any) => /^students?$/i.test(w.name)) ?? wb.worksheets[0];
  if (!ws) throw new Error("The workbook has no sheets.");
  const rows: string[][] = [];
  ws.eachRow({ includeEmpty: false }, (row: any) => {
    const out: string[] = [];
    for (let c = 1; c <= row.cellCount; c++) out.push(cellToString(row.getCell(c).value));
    rows.push(out);
  });
  return rows.filter((r) => r.some((c) => c !== ""));
}

export interface SheetSpec {
  name: string;
  header: string[];
  rows: Cell[][];
  widths?: number[];
  /** Header fill colour (hex, no #). */
  headerColor?: string;
}

export async function buildXlsx(sheets: SheetSpec[]): Promise<Blob> {
  const mod: any = await import("exceljs");
  const ExcelJS = mod.default ?? mod;
  const wb = new ExcelJS.Workbook();
  wb.created = new Date();
  for (const sh of sheets) {
    const ws = wb.addWorksheet(sh.name.slice(0, 31), { views: [{ state: "frozen", ySplit: 1 }] });
    ws.addRow(sh.header);
    for (const r of sh.rows) ws.addRow(r.map((c) => (c == null ? null : c)));
    const head = ws.getRow(1);
    head.font = { bold: true, color: { argb: "FFFFFFFF" } };
    head.alignment = { vertical: "middle" };
    head.height = 22;
    head.eachCell((cell: any) => {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: `FF${sh.headerColor ?? "16352A"}` } };
    });
    sh.header.forEach((h, i) => {
      const longest = Math.max(h.length, ...sh.rows.slice(0, 200).map((r) => String(r[i] ?? "").length));
      ws.getColumn(i + 1).width = sh.widths?.[i] ?? Math.min(40, Math.max(10, longest + 2));
    });
    if (sh.rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sh.header.length } };
  }
  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
