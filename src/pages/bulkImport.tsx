import { useMemo, useRef, useState } from "react";
import { Download, FileSpreadsheet, Upload, CheckCircle2, AlertTriangle } from "lucide-react";
import { fmtYear, getYear, todayISO, useApp } from "../store";
import { hasPermission } from "../rbac";
import { Btn, Chip, EmptyState, PageHead, Panel, Select, Tabs, tdCls, thCls } from "../ui";
import { AccessDenied } from "./Auth";
import { bulkSaveStudents, exportStudents, type ExportStudentRow } from "../lib/api";
import { buildXlsx, csvBlob, downloadBlob, readSpreadsheet, type Cell } from "../lib/tabular";
import { IMPORT_COLUMNS, dupKeyOf, mapTable, validateRecord, type ValidatedRow } from "../lib/studentImport";

const MAX_ROWS = 2000;
const BATCH = 50;
const stamp = () => todayISO().replace(/-/g, "");

type IdOrder = "first" | "last" | "file";
const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
/** Alphabetical by the chosen name order. Server IDs are issued in the order rows are saved. */
function sortRows(list: ValidatedRow[], order: IdOrder): ValidatedRow[] {
  if (order === "file") return list;
  const key = (r: ValidatedRow) => {
    const v = r.values;
    const parts = order === "first" ? [v.first_name, v.middle_name, v.last_name] : [v.last_name, v.first_name, v.middle_name];
    return parts.map((x) => (x ?? "").trim());
  };
  return [...list].sort((a, b) => {
    const ka = key(a), kb = key(b);
    for (let i = 0; i < 3; i++) { const c = collator.compare(ka[i], kb[i]); if (c) return c; }
    return a.rowNo - b.rowNo;
  });
}

interface RowResult { row: number; ok: boolean; error?: string; regNo?: string }

/* ------------------------------------------------------------------ */

export function BulkStudentsPage() {
  const { db, currentUser, mode } = useApp();
  const [tab, setTab] = useState<"import" | "export">("import");
  const canView = hasPermission(db, currentUser, "students.view");
  const canCreate = hasPermission(db, currentUser, "students.create");

  if (!canView && !canCreate) {
    return <AccessDenied required="students.view" reason="Your role doesn't include this permission. Ask an administrator to grant it in Roles & permissions if you need it." />;
  }

  return (
    <div>
      <PageHead kicker="People" title="Import & export students" sub="Add many students at once from a CSV or Excel file, or download the student list for use elsewhere.">
        <Tabs tabs={[{ id: "import", label: "Import", icon: <Upload className="h-3.5 w-3.5" /> }, { id: "export", label: "Export", icon: <Download className="h-3.5 w-3.5" /> }]} active={tab} onChange={(t) => setTab(t as "import" | "export")} />
      </PageHead>
      {mode !== "live" ? (
        <Panel className="p-6"><p className="text-[13px] text-soft">Bulk import and export need the live school database. Reconnect and try again.</p></Panel>
      ) : tab === "import" ? (
        canCreate ? <ImportPanel /> : <Panel className="p-6"><p className="text-[13px] text-soft">You can export students, but importing needs the “Register students” permission.</p></Panel>
      ) : canView ? <ExportPanel /> : <Panel className="p-6"><p className="text-[13px] text-soft">Exporting needs the “View students” permission.</p></Panel>}
    </div>
  );
}

/* ------------------------------ IMPORT ------------------------------ */

function ImportPanel() {
  const { db, yearId, toast, reconnect } = useApp();
  const year = getYear(db, yearId);
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [fileName, setFileName] = useState("");
  const [fatal, setFatal] = useState<string[]>([]);
  const [ignored, setIgnored] = useState<string[]>([]);
  const [rows, setRows] = useState<ValidatedRow[]>([]);
  const [dupNote, setDupNote] = useState<Map<number, string>>(new Map());
  const [skipDup, setSkipDup] = useState(true);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [order, setOrder] = useState<IdOrder>("first");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [results, setResults] = useState<RowResult[] | null>(null);

  const reset = () => { setFileName(""); setFatal([]); setIgnored([]); setRows([]); setDupNote(new Map()); setResults(null); setProgress(null); if (fileRef.current) fileRef.current.value = ""; };

  const yearOk = !!year && year.active;

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    reset();
    setFileName(file.name);
    setBusy(true);
    try {
      const table = await readSpreadsheet(file);
      const mapped = mapTable(table);
      setIgnored(mapped.ignoredHeaders);
      if (mapped.missingRequired.length) { setFatal([`Missing required column${mapped.missingRequired.length > 1 ? "s" : ""}: ${mapped.missingRequired.join(", ")}. Download the template to see the expected headers.`]); return; }
      if (!mapped.records.length) { setFatal(["The file has headers but no student rows."]); return; }
      if (mapped.records.length > MAX_ROWS) { setFatal([`The file has ${mapped.records.length} rows. Import at most ${MAX_ROWS} at a time.`]); return; }

      const today = todayISO();
      const validated = mapped.records.map((r) => validateRecord(r, db.classes, today));

      // Duplicate detection: within the file, and against students already in the school.
      const notes = new Map<number, string>();
      const firstSeen = new Map<string, number>();
      for (const v of validated) {
        if (!v.dupKey) continue;
        const prev = firstSeen.get(v.dupKey);
        if (prev !== undefined) notes.set(v.rowNo, `Same name & birth date as row ${prev} in this file.`);
        else firstSeen.set(v.dupKey, v.rowNo);
      }
      try {
        const existing = await exportStudents(yearId, "all");
        const byKey = new Map<string, string>();
        for (const s of existing) byKey.set(dupKeyOf(String(s.first_name ?? ""), String(s.last_name ?? ""), String(s.dob ?? "")), String(s.reg_no ?? ""));
        for (const v of validated) {
          const hit = v.dupKey && byKey.get(v.dupKey);
          if (hit !== undefined && v.dupKey && byKey.has(v.dupKey) && !notes.has(v.rowNo)) notes.set(v.rowNo, `May already exist as ${hit || "an existing student"}.`);
        }
      } catch { /* duplicate check against existing students is best-effort */ }
      setDupNote(notes);
      setRows(validated);
    } catch (e) {
      setFatal([e instanceof Error ? e.message : "Could not read this file."]);
    } finally {
      setBusy(false);
    }
  };

  const ordered = useMemo(() => sortRows(rows, order), [rows, order]);
  const counts = useMemo(() => {
    const bad = rows.filter((r) => r.errors.length).length;
    const dup = rows.filter((r) => !r.errors.length && dupNote.has(r.rowNo)).length;
    const toImport = rows.filter((r) => !r.errors.length && !(skipDup && dupNote.has(r.rowNo))).length;
    return { total: rows.length, bad, dup, toImport };
  }, [rows, dupNote, skipDup]);

  const runImport = async () => {
    const queue = ordered.filter((r) => !r.errors.length && !(skipDup && dupNote.has(r.rowNo)));
    if (!queue.length || !yearOk) return;
    setBusy(true);
    const out: RowResult[] = [];
    setProgress({ done: 0, total: queue.length });
    for (let i = 0; i < queue.length; i += BATCH) {
      const batch = queue.slice(i, i + BATCH);
      try {
        const res = await bulkSaveStudents(batch.map((b) => b.payload!), yearId);
        for (const r of res) out.push({ row: r.row, ok: r.ok, error: r.error, regNo: r.result?.regNo });
      } catch (e) {
        // The write may or may not have committed — never retry blindly (that could create duplicates).
        const msg = e instanceof Error ? e.message : "Request failed";
        for (const b of batch) out.push({ row: b.rowNo, ok: false, error: `${msg}. Outcome unknown — check the Students list before re-importing this row.` });
      }
      setProgress({ done: Math.min(i + BATCH, queue.length), total: queue.length });
    }
    setResults(out);
    setBusy(false);
    const okCount = out.filter((r) => r.ok).length;
    toast(`${okCount} student${okCount === 1 ? "" : "s"} imported${okCount < out.length ? `, ${out.length - okCount} failed` : ""}.`, okCount < out.length ? "warn" : "ok");
    void reconnect();
  };

  const downloadTemplate = async (kind: "csv" | "xlsx") => {
    const header = IMPORT_COLUMNS.map((c) => c.label);
    if (kind === "csv") { downloadBlob("student-import-template.csv", csvBlob([header])); return; }
    const guide: Cell[][] = IMPORT_COLUMNS.map((c) => [c.label, c.required ? "Yes" : "No", c.example, c.note]);
    const placements: Cell[][] = db.classes.flatMap((c) => (c.sections.length ? c.sections : [{ name: "" }]).map((s) => [c.name, s.name]));
    const blob = await buildXlsx([
      { name: "Students", header, rows: [] },
      { name: "Instructions", header: ["Column", "Required", "Example", "Notes"], rows: guide, widths: [22, 10, 22, 80], headerColor: "8A6A1E" },
      { name: "Grades & sections", header: ["Grade", "Section"], rows: placements, widths: [24, 14], headerColor: "8A6A1E" },
    ]);
    downloadBlob("student-import-template.xlsx", blob);
  };

  const downloadFailed = () => {
    const failed = new Map((results ?? []).filter((r) => !r.ok).map((r) => [r.row, r.error ?? ""]));
    const bad = rows.filter((r) => r.errors.length || failed.has(r.rowNo));
    const out: Cell[][] = [[...IMPORT_COLUMNS.map((c) => c.label), "Row", "Problem"]];
    for (const r of bad) out.push([...IMPORT_COLUMNS.map((c) => r.values[c.key] ?? ""), r.rowNo, r.errors.join(" ") || failed.get(r.rowNo) || ""]);
    downloadBlob(`students-to-fix-${stamp()}.csv`, csvBlob(out));
  };

  if (!yearOk) {
    return <Panel className="p-6"><p className="text-[13px] text-soft">Students are enrolled into the <b>active</b> academic year{year ? ` (currently viewing ${year.name})` : ""}. Switch to the active year to import.</p></Panel>;
  }

  /* ----- results screen ----- */
  if (results) {
    const ok = results.filter((r) => r.ok).length;
    const failed = results.filter((r) => !r.ok);
    const nameOf = (n: number) => { const r = rows.find((x) => x.rowNo === n); return r ? `${r.values.first_name ?? ""} ${r.values.last_name ?? ""}`.trim() : `Row ${n}`; };
    return (
      <Panel className="p-5">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 h-6 w-6 text-pine-600 dark:text-mint-300" />
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-[17px] font-extrabold text-ink">{ok} student{ok === 1 ? "" : "s"} imported into {fmtYear(year)}</h2>
            <p className="mt-0.5 text-[13px] text-soft">Student IDs and admission numbers were assigned automatically. Login accounts are not created by import.</p>
            {failed.length > 0 && (
              <div className="mt-4">
                <p className="text-[13px] font-bold text-rust-700 dark:text-ember-300">{failed.length} row{failed.length === 1 ? "" : "s"} could not be saved</p>
                <div className="mt-2 max-h-72 overflow-auto rounded-lg border border-mist">
                  <table className="w-full"><thead className="bg-paper"><tr><th className={thCls()}>Row</th><th className={thCls()}>Student</th><th className={thCls()}>Problem</th></tr></thead>
                    <tbody>{failed.map((f) => <tr key={f.row} className="border-t border-mist"><td className={tdCls()}>{f.row}</td><td className={tdCls()}>{nameOf(f.row)}</td><td className={`${tdCls()} text-rust-700 dark:text-ember-300`}>{f.error}</td></tr>)}</tbody></table>
                </div>
              </div>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              {failed.length > 0 && <Btn variant="outline" onClick={downloadFailed}><Download className="h-4 w-4" /> Download rows to fix</Btn>}
              <Btn variant="gold" onClick={reset}>Import another file</Btn>
            </div>
          </div>
        </div>
      </Panel>
    );
  }

  const position = new Map<number, number>();
  ordered.filter((r) => !r.errors.length && !(skipDup && dupNote.has(r.rowNo))).forEach((r, i) => position.set(r.rowNo, i + 1));
  const visible = (onlyProblems ? ordered.filter((r) => r.errors.length || r.warnings.length || dupNote.has(r.rowNo)) : rows).slice(0, 300);

  return (
    <div className="space-y-4">
      <Panel className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-[14px] font-extrabold text-ink">1. Get the template</h2>
            <p className="mt-0.5 max-w-xl text-[12.5px] text-soft">Fill in one student per row. Required: first name, last name, gender, date of birth, grade and section. Student IDs and admission numbers are assigned automatically. Students are added to <b>{year?.name}</b>.</p>
          </div>
          <div className="flex gap-2">
            <Btn variant="outline" onClick={() => void downloadTemplate("xlsx")}><FileSpreadsheet className="h-4 w-4" /> Excel template</Btn>
            <Btn variant="outline" onClick={() => void downloadTemplate("csv")}><Download className="h-4 w-4" /> CSV template</Btn>
          </div>
        </div>
      </Panel>

      <Panel className="p-5">
        <h2 className="text-[14px] font-extrabold text-ink">2. Upload your file</h2>
        <label
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); void handleFile(e.dataTransfer.files?.[0]); }}
          className="mt-3 flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-mist bg-paper px-4 py-8 text-center hover:border-pine-600"
        >
          <Upload className="h-6 w-6 text-pine-700 dark:text-mint-200" />
          <span className="text-[13px] font-bold text-ink">{busy && !progress ? "Reading file…" : fileName || "Choose a .csv or .xlsx file, or drop it here"}</span>
          <span className="text-[11.5px] text-soft">Up to {MAX_ROWS} students and 5 MB per file</span>
          <input ref={fileRef} type="file" accept=".csv,.xlsx,text/csv" className="sr-only" disabled={busy} onChange={(e) => void handleFile(e.target.files?.[0])} />
        </label>
        {fatal.map((m, i) => <p key={i} className="mt-3 flex items-start gap-2 text-[13px] font-semibold text-rust-700 dark:text-ember-300"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{m}</p>)}
        {ignored.length > 0 && !fatal.length && <p className="mt-3 text-[12px] text-soft">Ignored columns (not part of the import): {ignored.join(", ")}.</p>}
      </Panel>

      {rows.length > 0 && (
        <Panel className="p-5">
          <h2 className="text-[14px] font-extrabold text-ink">3. Review and import</h2>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px]">
            <Chip tone="pine">{counts.total} rows</Chip>
            <Chip tone="pine">{counts.toImport} ready</Chip>
            {counts.bad > 0 && <Chip tone="rust">{counts.bad} with errors (will be skipped)</Chip>}
            {counts.dup > 0 && <Chip tone="gold">{counts.dup} possible duplicates</Chip>}
          </div>
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[12.5px] text-ink">
            {counts.dup > 0 && <label className="flex items-center gap-1.5"><input type="checkbox" checked={skipDup} onChange={(e) => setSkipDup(e.target.checked)} /> Skip possible duplicates</label>}
            <label className="flex items-center gap-1.5">Assign student IDs in order of
              <Select value={order} onChange={(e) => setOrder(e.target.value as IdOrder)} className="w-44">
                <option value="first">first name A→Z</option>
                <option value="last">last name A→Z</option>
                <option value="file">file order</option>
              </Select>
            </label>
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} /> Show only rows with problems</label>
          </div>
          <div className="mt-3 max-h-[26rem] overflow-auto rounded-lg border border-mist">
            <table className="w-full min-w-[640px]">
              <thead className="sticky top-0 bg-paper"><tr>{["ID order", "Row", "Student", "Gender", "Born", "Grade / section", "Status"].map((h) => <th key={h} className={thCls()}>{h}</th>)}</tr></thead>
              <tbody>
                {visible.map((r) => {
                  const dup = dupNote.get(r.rowNo);
                  return (
                    <tr key={r.rowNo} className="border-t border-mist align-top">
                      <td className={tdCls()}>{position.get(r.rowNo) ?? "—"}</td>
                      <td className={tdCls()}>{r.rowNo}</td>
                      <td className={tdCls()}>{`${r.values.first_name ?? ""} ${r.values.middle_name ?? ""} ${r.values.last_name ?? ""}`.replace(/\s+/g, " ").trim() || "—"}</td>
                      <td className={tdCls()}>{r.payload ? String(r.payload.gender) : r.values.gender || "—"}</td>
                      <td className={tdCls()}>{r.payload ? String(r.payload.dob) : r.values.dob || "—"}</td>
                      <td className={tdCls()}>{[r.values.grade, r.values.section].filter(Boolean).join(" · ") || "—"}</td>
                      <td className={tdCls()}>
                        {r.errors.length ? <span className="text-rust-700 dark:text-ember-300">{r.errors.join(" ")}</span>
                          : <>{dup ? <Chip tone="gold">{skipDup ? "Skip: " : ""}{dup}</Chip> : <Chip tone="pine">Ready</Chip>}{r.warnings.map((w, i) => <span key={i} className="ml-1 text-[11.5px] text-gold-700 dark:text-gold-300">{w}</span>)}</>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {rows.length > visible.length && !onlyProblems && <p className="mt-1 text-[11.5px] text-soft">Showing the first {visible.length} of {rows.length} rows. All rows are validated and will be imported.</p>}
          {progress && <div className="mt-3"><div className="h-2 overflow-hidden rounded-full bg-mist"><div className="h-full bg-pine-600 transition-all" style={{ width: `${(progress.done / progress.total) * 100}%` }} /></div><p className="mt-1 text-[12px] text-soft">Importing {progress.done} / {progress.total}…</p></div>}
          <div className="mt-4 flex flex-wrap gap-2">
            <Btn variant="gold" busy={busy} disabled={!counts.toImport} onClick={() => void runImport()}>Import {counts.toImport} student{counts.toImport === 1 ? "" : "s"}</Btn>
            {counts.bad > 0 && <Btn variant="outline" disabled={busy} onClick={downloadFailed}><Download className="h-4 w-4" /> Download rows with errors</Btn>}
            <Btn variant="soft" disabled={busy} onClick={reset}>Cancel</Btn>
          </div>
        </Panel>
      )}

      {!rows.length && !fileName && (
        <Panel className="p-2"><EmptyState icon={<FileSpreadsheet className="h-6 w-6" />} title="No file selected" body="Upload a filled-in template to preview it before anything is saved." /></Panel>
      )}
    </div>
  );
}

/* ------------------------------ EXPORT ------------------------------ */

const EXPORT_HEADER = ["Student ID", "Admission no", "First name", "Middle name", "Last name", "Gender", "Date of birth", "Status", "Grade", "Section", "Roll number", "Student phone", "Student email", "Address", "Guardian name", "Guardian relation", "Guardian phone", "Guardian address", "Mother name", "Admission date", "Previous school", "Admission type"];
const EXPORT_KEYS = ["reg_no", "admission_no", "first_name", "middle_name", "last_name", "gender", "dob", "status", "class_name", "section", "roll_number", "phone", "email", "address", "guardian_name", "guardian_relation", "guardian_phone", "guardian_address", "mother_name", "admission_date", "previous_school", "admission_type"];

function ExportPanel() {
  const { db, yearId, toast } = useApp();
  const year = getYear(db, yearId);
  const [cls, setCls] = useState("");
  const [sec, setSec] = useState("");
  const [status, setStatus] = useState("active");
  const [busy, setBusy] = useState<"" | "csv" | "xlsx">("");
  const selClass = db.classes.find((c) => c.id === cls);

  const run = async (kind: "csv" | "xlsx") => {
    setBusy(kind);
    try {
      let data: ExportStudentRow[] = await exportStudents(yearId, status === "all" ? "all" : status);
      if (cls) {
        const c = db.classes.find((x) => x.id === cls);
        const s = c?.sections.find((x) => x.id === sec);
        data = data.filter((r) => r.class_name === c?.name && (!s || r.section === s.name));
      }
      if (!data.length) { toast("No students match these filters.", "warn"); return; }
      const rows: Cell[][] = data.map((r) => EXPORT_KEYS.map((k) => r[k] as Cell));
      const base = `students-${(year?.name ?? "school").replace(/[^\w-]+/g, "-")}-${stamp()}`;
      if (kind === "csv") downloadBlob(`${base}.csv`, csvBlob([EXPORT_HEADER, ...rows]));
      else downloadBlob(`${base}.xlsx`, await buildXlsx([{ name: "Students", header: EXPORT_HEADER, rows }]));
      toast(`${data.length} student${data.length === 1 ? "" : "s"} exported.`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not export students.", "warn");
    } finally {
      setBusy("");
    }
  };

  return (
    <Panel className="p-5">
      <h2 className="text-[14px] font-extrabold text-ink">Export students — {year ? fmtYear(year) : "current year"}</h2>
      <p className="mt-0.5 text-[12.5px] text-soft">Includes guardian, admission and placement details. Grade and section reflect the selected academic year.</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <label className="text-[12px] font-bold text-ink">Grade<Select value={cls} onChange={(e) => { setCls(e.target.value); setSec(""); }}><option value="">All grades</option>{db.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></label>
        <label className="text-[12px] font-bold text-ink">Section<Select value={sec} disabled={!selClass} onChange={(e) => setSec(e.target.value)}><option value="">All sections</option>{selClass?.sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></label>
        <label className="text-[12px] font-bold text-ink">Status<Select value={status} onChange={(e) => setStatus(e.target.value)}><option value="active">Active</option><option value="all">All statuses</option><option value="transferred">Transferred</option><option value="withdrawn">Withdrawn</option><option value="graduated">Graduated</option></Select></label>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Btn busy={busy === "xlsx"} disabled={!!busy} onClick={() => void run("xlsx")}><FileSpreadsheet className="h-4 w-4" /> Export Excel (.xlsx)</Btn>
        <Btn variant="outline" busy={busy === "csv"} disabled={!!busy} onClick={() => void run("csv")}><Download className="h-4 w-4" /> Export CSV</Btn>
      </div>
      <p className="mt-3 text-[11.5px] text-soft">Exports contain personal data about minors. Store and share the file carefully, and delete it when you no longer need it.</p>
    </Panel>
  );
}
