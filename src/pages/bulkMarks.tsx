import { useEffect, useMemo, useRef, useState } from "react";
import { Download, FileSpreadsheet, Upload, CheckCircle2, AlertTriangle, Lock } from "lucide-react";
import { getClass, todayISO, useApp } from "../store";
import { hasPermission } from "../rbac";
import { teacherPairs } from "../store";
import { Btn, Chip, Field, PageHead, Panel, Select, Tabs, tdCls, thCls } from "../ui";
import { AccessDenied } from "./Auth";
import { bulkSaveMarks, exportMarksheet, useAssessmentStructures, type MarksheetExport } from "../lib/api";
import { buildXlsx, csvBlob, downloadBlob, readSpreadsheet, type Cell } from "../lib/tabular";
import { isEditableStatus, marksheetTable, parseMarksTable, type MarkRowResult, type ParsedMarks } from "../lib/marksImport";

const BATCH = 50;
const stamp = () => todayISO().replace(/-/g, "");
const safeName = (s: string) => s.replace(/[^\w-]+/g, "-").replace(/-+/g, "-");

export function BulkMarksPage() {
  const { db, currentUser, yearId, toast, mode } = useApp();
  const query = useAssessmentStructures();
  const isAdmin = currentUser?.role === "admin";
  const pairs = teacherPairs(db, currentUser);
  const fileRef = useRef<HTMLInputElement>(null);

  const [tab, setTab] = useState<"import" | "export">("import");
  const [classId, setClassId] = useState("");
  const [subjectId, setSubjectId] = useState("");
  const [period, setPeriod] = useState("");
  const [sectionFilter, setSectionFilter] = useState("");
  const [sheet, setSheet] = useState<MarksheetExport | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [fileName, setFileName] = useState("");
  const [parsed, setParsed] = useState<ParsedMarks | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [results, setResults] = useState<{ row: number; ok: boolean; error?: string }[] | null>(null);

  const canUse = hasPermission(db, currentUser, "exams.view");
  const structures = useMemo(() => query.rows.filter((st) => isAdmin || pairs.some((p) => p.classId === st.class_id && p.subjectIds.includes(st.subject_id))), [query.rows, isAdmin, pairs]);
  // Grade → Subject → Term: each list only offers what exists for the choice before it.
  const classChoices = db.classes.filter((c) => structures.some((st) => st.class_id === c.id));
  const subjectChoices = db.subjects.filter((sub) => structures.some((st) => st.class_id === classId && st.subject_id === sub.id));
  const periodChoices = Array.from(new Set(structures.filter((st) => st.class_id === classId && st.subject_id === subjectId).map((st) => st.period)));
  const chosen = structures.find((st) => st.class_id === classId && st.subject_id === subjectId && st.period === period);
  const structureId = chosen?.id ?? "";
  const className = getClass(db, classId)?.name ?? "Grade";
  const subjectName = db.subjects.find((s) => s.id === subjectId)?.name ?? "Subject";
  const labelOf = () => `${className} · ${subjectName} · ${period}`;

  // Only one option? Pick it for the user.
  useEffect(() => { if (!classId && classChoices.length === 1) setClassId(classChoices[0].id); }, [classChoices.length, classId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (classId && !subjectId && subjectChoices.length === 1) setSubjectId(subjectChoices[0].id); }, [classId, subjectChoices.length, subjectId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (subjectId && !period && periodChoices.length === 1) setPeriod(periodChoices[0]); }, [subjectId, periodChoices.length, period]); // eslint-disable-line react-hooks/exhaustive-deps

  const resetUpload = () => { setFileName(""); setParsed(null); setResults(null); setProgress(null); if (fileRef.current) fileRef.current.value = ""; };

  const load = async (id: string) => {
    setSheet(null); setLoadError(""); resetUpload(); setSectionFilter("");
    if (!id) return;
    setLoading(true);
    try { setSheet(await exportMarksheet(id)); }
    catch (e) { setLoadError(e instanceof Error ? e.message : "Could not load this assessment."); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(structureId); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [structureId]);

  if (!canUse) return <AccessDenied required="exams.view" reason="Your role doesn't include this permission. Ask an administrator to grant it in Roles & permissions if you need it." />;

  const editable = sheet ? isEditableStatus(sheet.status) : false;
  const sections = sheet ? Array.from(new Set(sheet.rows.map((r) => r.section ?? "").filter(Boolean))) : [];
  const sheetRows = sheet ? (sectionFilter ? sheet.rows.filter((r) => r.section === sectionFilter) : sheet.rows) : [];

  const download = async (kind: "csv" | "xlsx") => {
    if (!sheet || !chosen) return;
    const { header, rows } = marksheetTable({ ...sheet, rows: sheetRows });
    const base = `marks-${safeName(labelOf())}${sectionFilter ? `-${safeName(sectionFilter)}` : ""}-${stamp()}`;
    if (kind === "csv") { downloadBlob(`${base}.csv`, csvBlob([header, ...rows])); return; }
    const notes: Cell[][] = [
      ["Fill in marks in the Marks sheet and upload the file back."],
      ["Keep the Student ID column unchanged — it is how students are matched."],
      ["Each mark must be a number from 0 up to the maximum shown in the column title, with at most 2 decimals."],
      ["Leave a cell blank to keep the existing mark. Blank cells never delete marks."],
      ["Marks can only be imported while the assessment is a draft or returned for changes."],
    ];
    downloadBlob(`${base}.xlsx`, await buildXlsx([
      { name: "Marks", header, rows },
      { name: "Instructions", header: ["How to use this file"], rows: notes, widths: [100], headerColor: "8A6A1E" },
    ]));
  };

  const handleFile = async (file: File | undefined) => {
    if (!file || !sheet) return;
    resetUpload(); setFileName(file.name); setBusy(true);
    try { setParsed(parseMarksTable(await readSpreadsheet(file), sheet)); }
    catch (e) { setParsed({ rows: [], ignoredHeaders: [], matchedItems: [], unmatchedItems: [], fatal: e instanceof Error ? e.message : "Could not read this file." }); }
    finally { setBusy(false); }
  };

  const queue: MarkRowResult[] = (parsed?.rows ?? []).filter((r) => !r.errors.length && r.changed > 0);
  const counts = {
    total: parsed?.rows.length ?? 0,
    bad: (parsed?.rows ?? []).filter((r) => r.errors.length).length,
    unchanged: (parsed?.rows ?? []).filter((r) => !r.errors.length && r.changed === 0).length,
    cells: queue.reduce((n, r) => n + r.changed, 0),
  };

  const runImport = async () => {
    if (!chosen || !queue.length || !editable) return;
    setBusy(true);
    const out: { row: number; ok: boolean; error?: string }[] = [];
    setProgress({ done: 0, total: queue.length });
    for (let i = 0; i < queue.length; i += BATCH) {
      const batch = queue.slice(i, i + BATCH);
      try {
        out.push(...await bulkSaveMarks(chosen.id, batch.map((b) => ({ student_id: b.studentId!, row_no: b.rowNo, values: b.values }))));
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Request failed";
        for (const b of batch) out.push({ row: b.rowNo, ok: false, error: `${msg}. Outcome unknown — reload the assessment and check before re-importing.` });
      }
      setProgress({ done: Math.min(i + BATCH, queue.length), total: queue.length });
    }
    setResults(out); setBusy(false);
    const ok = out.filter((r) => r.ok).length;
    toast(`Marks saved for ${ok} student${ok === 1 ? "" : "s"}${ok < out.length ? `, ${out.length - ok} failed` : ""}.`, ok < out.length ? "warn" : "ok");
    try { setSheet(await exportMarksheet(chosen.id)); } catch { /* keep old sheet */ }
  };

  const downloadProblems = () => {
    if (!sheet || !parsed) return;
    const failed = new Map((results ?? []).filter((r) => !r.ok).map((r) => [r.row, r.error ?? ""]));
    const bad = parsed.rows.filter((r) => r.errors.length || failed.has(r.rowNo));
    const header = ["Student ID", "Name", ...sheet.items.map((i) => `${i.name} (/${i.max})`), "Row", "Problem"];
    const rows: Cell[][] = bad.map((r) => [r.regNo, r.name, ...sheet.items.map((i) => (r.values[i.id] ?? "") as Cell), r.rowNo, r.errors.join(" ") || failed.get(r.rowNo) || ""]);
    downloadBlob(`marks-to-fix-${stamp()}.csv`, csvBlob([header, ...rows]));
  };

  const selector = (
    <Panel className="p-5">
      <h2 className="text-[14px] font-extrabold text-ink">Choose the assessment</h2>
      <p className="mt-0.5 text-[12.5px] text-soft">Select the grade, then the subject, then the term. Each list only shows what exists for your previous choice.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <Field label={`${classId ? "✓" : "1."} Grade`} required>
          <Select value={classId} disabled={busy} onChange={(e) => { setClassId(e.target.value); setSubjectId(""); setPeriod(""); }}>
            <option value="">{query.isLoading ? "Loading…" : classChoices.length ? "Select grade…" : "No assessments available"}</option>
            {classChoices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label={`${subjectId ? "✓" : "2."} Subject`} required>
          <Select value={subjectId} disabled={!classId || busy} onChange={(e) => { setSubjectId(e.target.value); setPeriod(""); }}>
            <option value="">{classId ? "Select subject…" : "Choose a grade first"}</option>
            {subjectChoices.map((sub) => <option key={sub.id} value={sub.id}>{sub.name}</option>)}
          </Select>
        </Field>
        <Field label={`${period ? "✓" : "3."} Term`} required>
          <Select value={period} disabled={!subjectId || busy} onChange={(e) => setPeriod(e.target.value)}>
            <option value="">{subjectId ? "Select term…" : "Choose a subject first"}</option>
            {periodChoices.map((p) => <option key={p} value={p}>{p}</option>)}
          </Select>
        </Field>
      </div>
      {loading && <p className="mt-3 text-[12.5px] text-soft">Loading class list…</p>}
      {loadError && <p className="mt-3 flex items-start gap-2 text-[13px] font-semibold text-rust-700 dark:text-ember-300"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{loadError}</p>}
      {sheet && (
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-mist bg-paper px-3 py-2 text-[12.5px]">
          <span className="font-extrabold text-ink">{labelOf()}</span>
          <Chip tone={editable ? "pine" : "gold"}>{sheet.status}</Chip>
          <Chip tone="gray">{sheet.rows.length} students</Chip>
          <Chip tone="gray">{sheet.items.length} item{sheet.items.length === 1 ? "" : "s"}: {sheet.items.map((i) => `${i.name} /${i.max}`).join(", ")}</Chip>
          {!editable && <span className="flex items-center gap-1 text-gold-700 dark:text-gold-300"><Lock className="h-3.5 w-3.5" /> Marks are {sheet.status}. Reopen the assessment in Mark entry to import. You can still export.</span>}
        </div>
      )}
    </Panel>
  );

  if (results) {
    const ok = results.filter((r) => r.ok).length;
    const failed = results.filter((r) => !r.ok);
    return (
      <div>
        <PageHead kicker="Academics" title="Import & export marks" />
        <Panel className="p-5">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 h-6 w-6 text-pine-600 dark:text-mint-300" />
            <div className="min-w-0 flex-1">
              <h2 className="font-display text-[17px] font-extrabold text-ink">Marks saved for {ok} student{ok === 1 ? "" : "s"}</h2>
              <p className="mt-0.5 text-[13px] text-soft">{chosen ? labelOf() : ""}. Review them in Mark entry, then submit as usual.</p>
              {failed.length > 0 && (
                <div className="mt-4">
                  <p className="text-[13px] font-bold text-rust-700 dark:text-ember-300">{failed.length} row{failed.length === 1 ? "" : "s"} could not be saved</p>
                  <div className="mt-2 max-h-72 overflow-auto rounded-lg border border-mist"><table className="w-full"><thead className="bg-paper"><tr><th className={thCls()}>Row</th><th className={thCls()}>Student</th><th className={thCls()}>Problem</th></tr></thead>
                    <tbody>{failed.map((f) => <tr key={f.row} className="border-t border-mist"><td className={tdCls()}>{f.row}</td><td className={tdCls()}>{parsed?.rows.find((r) => r.rowNo === f.row)?.name}</td><td className={`${tdCls()} text-rust-700 dark:text-ember-300`}>{f.error}</td></tr>)}</tbody></table></div>
                </div>
              )}
              <div className="mt-4 flex flex-wrap gap-2">
                {failed.length > 0 && <Btn variant="outline" onClick={downloadProblems}><Download className="h-4 w-4" /> Download rows to fix</Btn>}
                <Btn variant="gold" onClick={resetUpload}>Import another file</Btn>
              </div>
            </div>
          </div>
        </Panel>
      </div>
    );
  }

  const uploadPanel = sheet ? (
    <Panel className="p-5">
      <h2 className="text-[14px] font-extrabold text-ink">Step 2 — Upload the filled marksheet</h2>
      <label onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void handleFile(e.dataTransfer.files?.[0]); }}
        className="mt-3 flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-mist bg-paper px-4 py-7 text-center hover:border-pine-600">
        <Upload className="h-6 w-6 text-pine-700 dark:text-mint-200" />
        <span className="text-[13px] font-bold text-ink">{fileName || "Choose a .csv or .xlsx file, or drop it here"}</span>
        <input ref={fileRef} type="file" accept=".csv,.xlsx,text/csv" className="sr-only" disabled={busy} onChange={(e) => void handleFile(e.target.files?.[0])} />
      </label>
      {parsed?.fatal && <p className="mt-3 flex items-start gap-2 text-[13px] font-semibold text-rust-700 dark:text-ember-300"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{parsed.fatal}</p>}
      {parsed && !parsed.fatal && (
        <div className="mt-4">
          <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
            <Chip tone="pine">{counts.total} rows</Chip>
            <Chip tone="pine">{queue.length} students · {counts.cells} marks to save</Chip>
            {counts.unchanged > 0 && <Chip tone="gray">{counts.unchanged} unchanged</Chip>}
            {counts.bad > 0 && <Chip tone="rust">{counts.bad} with errors (skipped)</Chip>}
          </div>
          {parsed.unmatchedItems.length > 0 && <p className="mt-2 text-[12px] text-soft">Not in the file (left untouched): {parsed.unmatchedItems.join(", ")}.</p>}
          {parsed.ignoredHeaders.length > 0 && <p className="mt-1 text-[12px] text-soft">Ignored columns: {parsed.ignoredHeaders.join(", ")}.</p>}
          <div className="mt-3 max-h-[26rem] overflow-auto rounded-lg border border-mist">
            <table className="w-full min-w-[560px]">
              <thead className="sticky top-0 bg-paper"><tr><th className={thCls()}>Row</th><th className={thCls()}>Student</th>{sheet.items.map((i) => <th key={i.id} className={thCls()}>{i.name} <span className="font-normal normal-case text-soft">/{i.max}</span></th>)}<th className={thCls()}>Status</th></tr></thead>
              <tbody>
                {parsed.rows.slice(0, 300).map((r) => (
                  <tr key={r.rowNo} className="border-t border-mist align-top">
                    <td className={tdCls()}>{r.rowNo}</td>
                    <td className={tdCls()}>{r.name || r.regNo || "—"}<div className="font-mono text-[10.5px] text-soft">{r.regNo}</div></td>
                    {sheet.items.map((i) => {
                      const v = r.values[i.id]; const prev = r.previous[i.id];
                      return <td key={i.id} className={tdCls()}>{v === undefined ? <span className="text-soft">—</span> : prev !== undefined && prev !== v ? <span><s className="text-soft">{prev}</s> <b className="text-pine-700 dark:text-mint-200">{v}</b></span> : <span>{v}</span>}</td>;
                    })}
                    <td className={tdCls()}>{r.errors.length ? <span className="text-rust-700 dark:text-ember-300">{r.errors.join(" ")}</span> : r.changed ? <Chip tone="pine">{r.changed} to save</Chip> : <Chip tone="gray">No change</Chip>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {parsed.rows.length > 300 && <p className="mt-1 text-[11.5px] text-soft">Showing the first 300 of {parsed.rows.length} rows. All rows are validated and will be saved.</p>}
          {progress && <div className="mt-3"><div className="h-2 overflow-hidden rounded-full bg-mist"><div className="h-full bg-pine-600 transition-all" style={{ width: `${(progress.done / progress.total) * 100}%` }} /></div><p className="mt-1 text-[12px] text-soft">Saving {progress.done} / {progress.total}…</p></div>}
          <div className="mt-4 flex flex-wrap gap-2">
            <Btn variant="gold" busy={busy} disabled={!queue.length} onClick={() => void runImport()}>Save marks for {queue.length} student{queue.length === 1 ? "" : "s"}</Btn>
            {counts.bad > 0 && <Btn variant="outline" disabled={busy} onClick={downloadProblems}><Download className="h-4 w-4" /> Download rows with errors</Btn>}
            <Btn variant="soft" disabled={busy} onClick={resetUpload}>Cancel</Btn>
          </div>
        </div>
      )}
    </Panel>
  ) : null;

  const rules = (
    <Panel className="p-5">
      <h2 className="text-[14px] font-extrabold text-ink">Before you upload</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-[12.5px] text-soft">
        <li>Use the marksheet downloaded from this page and keep the <b className="text-ink">Student ID</b> column unchanged. It's how students are matched.</li>
        <li>Each mark is a number from 0 up to the maximum shown in the column title, with at most 2 decimals.</li>
        <li><b className="text-ink">Blank cells keep the existing mark.</b> Nothing is ever deleted by an import.</li>
        <li>Only draft or returned assessments can be changed. Saved marks still need to be submitted in Mark entry.</li>
      </ul>
    </Panel>
  );

  const body = !sheet ? (
    <Panel className="p-6"><p className="text-[13px] text-soft">{chosen === undefined && classId && subjectId && period ? "No assessment exists for this combination." : "Choose a grade, subject and term to begin."}</p></Panel>
  ) : tab === "export" ? (
    <Panel className="p-5">
      <h2 className="text-[14px] font-extrabold text-ink">Export the marksheet</h2>
      <p className="mt-0.5 max-w-xl text-[12.5px] text-soft">One row per student with the current marks filled in. You can also fill it in offline and upload it on the Import tab.</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <Field label="Section">
          <Select value={sectionFilter} onChange={(e) => setSectionFilter(e.target.value)}>
            <option value="">All sections ({sheet.rows.length})</option>
            {sections.map((sec) => <option key={sec} value={sec}>{sec} ({sheet.rows.filter((r) => r.section === sec).length})</option>)}
          </Select>
        </Field>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Btn onClick={() => void download("xlsx")} disabled={!sheetRows.length}><FileSpreadsheet className="h-4 w-4" /> Export Excel (.xlsx)</Btn>
        <Btn variant="outline" onClick={() => void download("csv")} disabled={!sheetRows.length}><Download className="h-4 w-4" /> Export CSV</Btn>
      </div>
    </Panel>
  ) : (
    <div className="space-y-4">
      {rules}
      <Panel className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-[14px] font-extrabold text-ink">Step 1 — Get the marksheet</h2>
            <p className="mt-0.5 max-w-xl text-[12.5px] text-soft">Download, fill in the marks, save.</p>
          </div>
          <div className="flex gap-2">
            <Btn variant="outline" onClick={() => void download("xlsx")}><FileSpreadsheet className="h-4 w-4" /> Excel</Btn>
            <Btn variant="outline" onClick={() => void download("csv")}><Download className="h-4 w-4" /> CSV</Btn>
          </div>
        </div>
      </Panel>
      {editable ? uploadPanel : <Panel className="p-5"><p className="flex items-center gap-2 text-[13px] text-gold-700 dark:text-gold-300"><Lock className="h-4 w-4" /> This assessment is {sheet.status}, so marks can't be imported right now.</p></Panel>}
    </div>
  );

  return (
    <div className="space-y-4">
      <PageHead kicker="Academics" title="Import & export marks" sub="Download a class marksheet, fill it in offline, and upload it back. Existing marks you don't touch are never deleted.">
        <Tabs tabs={[{ id: "import", label: "Import", icon: <Upload className="h-3.5 w-3.5" /> }, { id: "export", label: "Export", icon: <Download className="h-3.5 w-3.5" /> }]} active={tab} onChange={(t) => setTab(t as "import" | "export")} />
      </PageHead>
      {mode !== "live" ? <Panel className="p-6"><p className="text-[13px] text-soft">Bulk marks import needs the live school database. Reconnect and try again.</p></Panel> : (<>
        {selector}
        {body}
      </>)}
    </div>
  );
}
