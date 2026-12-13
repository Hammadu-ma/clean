import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Ban,
  Banknote, BookOpen, CalendarCheck2, CalendarRange, Check, CheckCheck, CheckCircle2, Settings2,
  ClipboardList, Clock as ClockIcon, Eye, FileBarChart2, FileDown, Globe2, Layers,
  PenLine, Pencil, Plus, Printer, Receipt, RotateCcw, Save, Send, ShieldCheck, Table2, Tag, Trash2,
  Undo2, UserCheck, UserX, Wallet, Camera, Upload, AlertTriangle, ChevronLeft, ChevronRight, Copy, LayoutGrid, List, Search, Users, FileSpreadsheet, Download, CheckSquare, Square, ChevronUp, ChevronDown, Sparkles,
} from "lucide-react";
import type {
  AcademicYear, BellFormat, BellSlot, AssessmentItem, AssessmentStructure, Assignment, AttendanceStatus, DB, FeeItem, Homework,
  PaymentMethod, PaymentRequest, SchoolClass, Section, Student, Submission, Subject, Term, TimetableEntry,
} from "../types";
import { assessmentCalc, attendanceStats, childrenOf, describeSyncErrors, feeStats, fmt1, fmtDate, fullName, getClass, getSubject, getTeacher, getYear, gradeFor, ordinal, sectionLabel, sectionShort, shortName, structureRanks, structureWeightSum, studentAverage, studentOf, studentResults, studentsOf, submissionFor, submissionStatus, teacherFor, teacherPairs, teacherStudentIds, todayISO, uid, useApp, useLazyGroups, fmtYear, isWorkingDay, latestWorkingDay, fmtStamp } from "../store";
import { hasPermission, isSuperAdmin, pushAudit, pushNotifications } from "../rbac";
import { WEEKDAYS } from "../data/seed";
import { DEFAULT_PERIODS, requestMarksReopen, reviewMarksReopen } from "../lib/backend";
import { buildXlsx, downloadBlob, type SheetSpec } from "../lib/tabular";
import { loadSchoolLogo, drawSealWatermark } from "../lib/pdfLogo";
import { printPdf } from "../lib/printPdf";
import { buildTimetablePdf, type TimetableSheet } from "../lib/timetablePdf";
import { getLang } from "../lib/i18n";
import { drawThemedHeader, drawThemedTable, newThemedDoc } from "../lib/exportKit";
import { clearFeeReceipt, getDownloadUrl, getDownloadDataUrl, uploadFile, isStorageConfigured } from "../lib/storage";
import { canReadReceipt, readReceipt, matchSchoolAccount, describeReading, canonicalBank, ETHIOPIAN_BANKS, type ReceiptReading } from "../lib/receiptOcr";
import { ReceiptNote } from "../ReceiptNote";
import { ScanOverlay, type ScanPhase } from "../ScanOverlay";
import { buildReportCardsPdf, type CardData, type CardSubject } from "../lib/reportCardPdf";
import { shrinkPhoto } from "../lib/idCardPdf";
import { Avatar, Btn, Chip, EmptyState, Field, Modal, PageHead, Panel, Ring, Select, SkeletonCards, SkeletonPanel, SkeletonRows, Stat, Tabs, TextArea, TextInput, checkboxCls, UserAvatar, tdCls, thCls, useConfirm, Sheet, SkeletonTable, SkeletonGrid, SkeletonForm } from "../ui";
import { AccessDenied } from "./Auth";
import { DeleteWithHistory } from "./deleteWithHistory";
import { FeeSourceDetails } from "./library";
import { FeeRecordsTab } from "./feeRecords";
import { FeeApprovalsCard } from "./feeApprovals";
import { isPendingFee } from "../lib/feeRequests";
import { FeeGroupsModal, FeeWhitelistModal, EditFeeItemModal } from "./feeManage";
import { formatsOf, formatForClass, periodSlots, lessonSpan, blockKey, isBlocked } from "../lib/bell";
import { generateBest, type GenDemand, type GenFixed, type GenSection } from "../lib/ttgen";
import { setWeeklyLessons, applyGeneratedTimetable } from "../lib/api";
import { useMarkBlankReasons, setMarkBlankReason } from "../lib/api";
import { copyTimetable, remapTimetablePeriods, saveBellFormats, swapTimetableSlots, ensureStaffTeacher, useStaffDirectory, useTimetableTeachers, useClassSubjects, useSectionStudentCounts, setClassSubjects, copyAssignments, useRegister, saveRegister, useAssessmentStructures, useMarksheetPage, saveMarksBatch, saveStructure, copyStructure, deleteStructure, useGradeBands, useClassReport, fetchClassReport, setSubmissionStatus, useStudentResults, useStudents, studentRowToStudent, useFeeStudentSummary, fetchFeeStudentSummaryAll, useFeePaymentRequests, createFeeItem, deleteFeeItem, recordFeePayment, reviewFeePaymentRequest, bulkCreateFeeItems, useFeeLedger, useStudentFeeWindows, fetchStudentResults, fetchStudentFull, listStudentRowsAll, type StudentRow, type MarksBatchRow, type AssessmentStructureRow, type ClassReportStudent } from "../lib/api";
import { useAcademicYear } from "../lib/yearContext";
import { FeeWindowFields, checkWindow, emptyWindow, windowText } from "./feeWindow";
import type { FeeWindowValue } from "./feeWindow";
import { useT } from "../lib/i18n";

// DAYS was a fixed 5-day week; the timetable now reads db.settings.workingDays
// instead (a configurable subset of WEEKDAYS, imported below) so schools can
// add or remove days rather than being stuck at exactly 5 or 6.
const PERIODS = [1, 2, 3, 4, 5, 6];

/* ================= submission status chip (used by mark entry) ================= */
function SubmissionChip({ status }: { status: Submission["status"] }) {
  const meta: Record<Submission["status"], { tone: "gray" | "steel" | "gold" | "pine" | "rust"; label: string }> = {
    draft: { tone: "gray", label: "Draft" },
    submitted: { tone: "steel", label: "Submitted" },
    approved: { tone: "gold", label: "Approved" },
    published: { tone: "pine", label: "Published" },
    returned: { tone: "rust", label: "Returned" },
  };
  const m = meta[status];
  return <Chip tone={m.tone}>{m.label}</Chip>;
}

/** Real numbers (not text) so teachers can sort, filter and calculate in Excel. */
const num1 = (n: number) => Math.round(n * 10) / 10;

async function exportMarkSheetXlsx(db: DB, structure: AssessmentStructure, roster: Student[]) {
  const ranks = structureRanks(db, structure);
  const showGrade = getYear(db, structure.yearId)?.showGrade !== false;
  const header = ["#", "Student", "Reg. No", ...structure.items.map((i) => `${i.name} (/${i.max})`), "Total", "%", ...(showGrade ? ["Grade"] : []), "Rank"];
  const rows = roster.map((s, i) => {
    const calc = assessmentCalc(db, structure, s.id);
    const grade = calc?.complete ? gradeFor(calc.pct, db.grading) : null;
    return [
      i + 1, fullName(s), s.regId,
      ...structure.items.map((it) => calc?.raw[it.id] ?? ""),
      calc?.complete ? num1(calc.total) : "",
      calc?.complete ? num1(calc.pct) : "",
      ...(showGrade ? [grade?.grade ?? ""] : []),
      calc?.complete && ranks[s.id] ? ranks[s.id] : "",
    ];
  });
  const subject = getSubject(db, structure.subjectId)?.name ?? "Subject";
  const blob = await buildXlsx([{ name: `${getClass(db, structure.classId)?.name ?? "Marks"} ${subject}`.replace(/[\\/?*[\]:]/g, " ").slice(0, 31), header, rows }]);
  const fname = `Marksheet-${getSubject(db, structure.subjectId)?.code ?? "subject"}-${getClass(db, structure.classId)?.name ?? ""}-${structure.period}.xlsx`.replace(/\s+/g, "-");
  downloadBlob(fname, blob);
}

async function exportMarkSheetPdf(db: DB, structure: AssessmentStructure, roster: Student[]) {
  const logo = await loadSchoolLogo(db.settings);
  const ranks = structureRanks(db, structure);
  const showGrade = getYear(db, structure.yearId)?.showGrade !== false;
  const doc = newThemedDoc("landscape");
  const y0 = drawThemedHeader(doc, db.settings.schoolName, "Mark Sheet", `${getClass(db, structure.classId)?.name} · ${getSubject(db, structure.subjectId)?.name} · ${structure.period}`, logo);
  const columns = [
    { header: "#", width: 8, align: "center" as const },
    { header: "Student", width: 45 },
    ...structure.items.map((it) => ({ header: `${it.name} /${it.max}`, width: 22, align: "center" as const })),
    { header: "Total", width: 18, align: "center" as const },
    { header: "%", width: 14, align: "center" as const },
    ...(showGrade ? [{ header: "Grade", width: 14, align: "center" as const }] : []),
    { header: "Rank", width: 12, align: "center" as const },
  ];
  const rows = roster.map((s, i) => {
    const calc = assessmentCalc(db, structure, s.id);
    const grade = calc?.complete ? gradeFor(calc.pct, db.grading) : null;
    return [
      i + 1, fullName(s),
      ...structure.items.map((it) => calc?.raw[it.id] ?? "—"),
      calc?.complete ? fmt1(calc.total) : "—",
      calc?.complete ? `${fmt1(calc.pct)}%` : "—",
      ...(showGrade ? [grade?.grade ?? "—"] : []),
      calc?.complete && ranks[s.id] ? ordinal(ranks[s.id] as number) : "—",
    ];
  });
  drawThemedTable(doc, y0 + 2, columns, rows);
  drawSealWatermark(doc, logo);
  doc.save(`Marksheet-${getSubject(db, structure.subjectId)?.code ?? "subject"}-${structure.period}.pdf`.replace(/\s+/g, "-"));
}

/* ================= mark entry (admin full / teacher scoped) ================= */
/** Parses a typed mark. "" = cleared (null). Over the maximum, negative or not a number = error. */
function parseMark(raw: string, max: number): { value: number | null; error: boolean } {
  const t = raw.trim();
  if (t === "") return { value: null, error: false };
  const v = Number(t);
  if (!Number.isFinite(v) || v < 0 || v > max) return { value: null, error: true };
  return { value: Math.round(v * 100) / 100, error: false };
}

/* Unsaved marks are also kept on this device, so a closed tab or a lost connection doesn't lose them. */
const draftKey = (structureId: string) => `markDraft:${structureId}`;
function saveMarkDraft(structureId: string, marks: Record<string, Record<string, string>>) {
  try { localStorage.setItem(draftKey(structureId), JSON.stringify({ at: new Date().toISOString(), marks })); } catch { /* storage full or blocked */ }
}
function readMarkDraft(structureId: string): { at: string; marks: Record<string, Record<string, string>> } | null {
  try {
    const d = JSON.parse(localStorage.getItem(draftKey(structureId)) ?? "null");
    return d && d.marks && Object.keys(d.marks).length ? d : null;
  } catch { return null; }
}
function clearMarkDraft(structureId: string) {
  try { localStorage.removeItem(draftKey(structureId)); } catch { /* ignore */ }
}

const BLANK_REASONS = ["Absent", "Sick", "Exempt", "Transferred", "Late joiner"];
function BlankReasonModal({ cell, onClose, onSave }: { cell: { who: string; item: string; reason: string }; onClose: () => void; onSave: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState(cell.reason);
  const [busy, setBusy] = useState(false);
  const save = async (v: string) => { setBusy(true); await onSave(v); setBusy(false); };
  return (
    <Modal title="Why is this mark blank?" kicker={`${cell.who} · ${cell.item}`} onClose={onClose}
      footer={<>
        {cell.reason && <Btn variant="dangerSoft" disabled={busy} onClick={() => save("")}>Remove reason</Btn>}
        <Btn variant="soft" onClick={onClose}>Cancel</Btn>
        <Btn variant="gold" disabled={busy || !reason.trim()} onClick={() => save(reason)}><Save className="h-4 w-4" /> Save</Btn>
      </>}>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {BLANK_REASONS.map((r) => (
          <button key={r} onClick={() => setReason(r)} className={`rounded-lg border px-2.5 py-1 text-[12px] font-semibold ${reason === r ? "border-pine-400 bg-pine-50 text-pine-800 dark:text-mint-100" : "border-mist text-soft hover:border-pine-300"}`}>{r}</button>
        ))}
      </div>
      <TextInput value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="Or write a reason" />
      <p className="mt-2 text-[11.5px] text-soft">The reason is removed automatically if a mark is entered later.</p>
    </Modal>
  );
}

export function MarkEntryPage() {
  const { db, currentUser, yearId, toast, isGroupLoaded, refreshGroup } = useApp();
  const location = useLocation();
  const assessmentQuery = useAssessmentStructures();
  const role = currentUser?.role ?? "admin";
  const isAdmin = role === "admin";
  const pairs = teacherPairs(db, currentUser);
  const [marksPage, setMarksPage] = useState(0);
  const [marksSearch, setMarksSearch] = useState("");
  const [sortBy, setSortBy] = useState<"roll" | "rank">("roll");
  const canViewMarks = hasPermission(db, currentUser, "exams.view");
  const confirm = useConfirm();
  // Edits made in the grid but not yet pushed to the server, exactly as typed.
  // Keyed by student, then by assessment item; "" means "cleared this cell".
  // Values above the maximum or not numbers are kept (shown in red) and block saving.
  const [pendingMarks, setPendingMarks] = useState<Record<string, Record<string, string>>>({});
  const [draftOffer, setDraftOffer] = useState<{ at: string; marks: Record<string, Record<string, string>> } | null>(null);
  const qc = useQueryClient();
  const [savingMarks, setSavingMarks] = useState(false);
  const dirtyStudentIds = Object.keys(pendingMarks).filter((sid) => Object.keys(pendingMarks[sid]).length > 0);

  // The grading scale lives in the heavy "academics" data group, which this page doesn't load.
  const grading = useGrading();
  const [copyFrom, setCopyFrom] = useState<AssessmentStructure | null>(null);
  const [focusCol, setFocusCol] = useState<number | null>(null);

  const allStructures: AssessmentStructure[] = useMemo(() => (assessmentQuery.rows ?? []).map((st) => ({
    id: st.id, yearId: st.year_id, classId: st.class_id, subjectId: st.subject_id, period: st.period,
    items: (st.items ?? []).map((i) => ({ id: i.id, name: i.name, max: Number(i.max), weight: Number(i.weight) })),
  })), [assessmentQuery.rows]);

  const allowedStructures = allStructures.filter((st) => {
    if (isAdmin) return true;
    return pairs.some((p) => p.classId === st.classId && p.subjectIds.includes(st.subjectId));
  });

  const classOptions = [...new Set(allowedStructures.map((st) => st.classId))];
  const subjectOptions = [...new Set(allowedStructures.map((st) => st.subjectId))];
  // The Semester filter lists the selected academic year's own terms (Academic
  // years & terms), in their set order, whether or not a structure exists yet.
  // "Annual" is offered only if a structure uses it. Structure periods that
  // match none of the year's terms (legacy/mismatched names) are kept
  // reachable, but in a separate group so they are clearly not year terms.
  const norm = (v: string) => v.trim().toLowerCase();
  const yearTermNames = db.terms.filter((t) => t.yearId === yearId).sort((x, y) => x.seq - y.seq).map((t) => t.name);
  const yearTermKeys = new Set(yearTermNames.map(norm));
  const structurePeriods = [...new Set(allowedStructures.map((st) => st.period))];
  const periodOptions = [
    ...yearTermNames,
    ...structurePeriods.filter((p) => norm(p) === "annual" && !yearTermKeys.has("annual")),
  ];
  const mismatchedPeriods = structurePeriods.filter((p) => norm(p) !== "annual" && !yearTermKeys.has(norm(p)));

  const requestedStructureId = new URLSearchParams(location.search).get("structure");
  const requestedStructure = requestedStructureId ? allowedStructures.find((st) => st.id === requestedStructureId) : undefined;
  const requestedStructureKey = requestedStructure ? `${requestedStructure.id}|${requestedStructure.classId}|${requestedStructure.subjectId}|${requestedStructure.period}` : "";

  const [filterClassId, setFilterClassId] = useState<string>(requestedStructure?.classId ?? "");
  const [filterSectionId, setFilterSectionId] = useState<string>("");
  const [filterSubjectId, setFilterSubjectId] = useState<string>(requestedStructure?.subjectId ?? "");
  const [filterPeriod, setFilterPeriod] = useState<string>(requestedStructure?.period ?? "");

  useEffect(() => {
    if (!requestedStructure) return;
    setFilterClassId(requestedStructure.classId);
    setFilterSubjectId(requestedStructure.subjectId);
    setFilterPeriod(requestedStructure.period);
    setFilterSectionId("");
  }, [requestedStructureKey]);

  const filteredStructures = allowedStructures.filter((st) => {
    if (filterClassId && st.classId !== filterClassId) return false;
    if (filterSectionId) {
      const cls = getClass(db, st.classId);
      if (!cls?.sections.some((s) => s.id === filterSectionId)) return false;
    }
    if (filterSubjectId && st.subjectId !== filterSubjectId) return false;
    if (filterPeriod && norm(st.period) !== norm(filterPeriod)) return false;
    return true;
  });

  const [editStruct, setEditStruct] = useState<AssessmentStructure | "new" | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);

  // The sheet opens when the filters narrow to exactly one structure (or one is picked from the list).
  const [showList, setShowList] = useState(false);
  const listFilters = useRef<{ classId: string; subjectId: string; period: string } | null>(null);
  const structure = !showList && filteredStructures.length === 1 ? filteredStructures[0] : null;
  const marksQuery = useMarksheetPage(structure?.id ?? null, filterSectionId || undefined, marksSearch, marksPage, sortBy === "rank" ? 200 : 100);
  const submissionRaw = marksQuery.data?.submission ?? {};
  const submission: Submission | undefined = (submissionRaw as any).id ? {
    id: (submissionRaw as any).id, structureId: structure?.id ?? "", status: ((submissionRaw as any).status ?? marksQuery.data?.status ?? "draft") as Submission["status"],
    submittedBy: (submissionRaw as any).submitted_by ?? undefined, submittedAt: (submissionRaw as any).submitted_at ?? undefined,
    approvedBy: (submissionRaw as any).approved_by ?? undefined, approvedAt: (submissionRaw as any).approved_at ?? undefined,
    publishedBy: (submissionRaw as any).published_by ?? undefined, publishedAt: (submissionRaw as any).published_at ?? undefined,
    returnedBy: (submissionRaw as any).returned_by ?? undefined, returnedAt: (submissionRaw as any).returned_at ?? undefined,
    returnReason: (submissionRaw as any).return_reason ?? undefined,
    reopenReason: (submissionRaw as any).reopen_reason ?? undefined,
    reopenRequestStatus: (submissionRaw as any).reopen_request_status ?? "none",
    reopenRequestedBy: (submissionRaw as any).reopen_requested_by ?? undefined,
    reopenRequestedAt: (submissionRaw as any).reopen_requested_at ?? undefined,
    reopenRequestReason: (submissionRaw as any).reopen_request_reason ?? undefined,
    reopenDecidedBy: (submissionRaw as any).reopen_decided_by ?? undefined,
    reopenDecidedAt: (submissionRaw as any).reopen_decided_at ?? undefined,
    reopenDecisionNote: (submissionRaw as any).reopen_decision_note ?? undefined,
  } : undefined;
  const status = (marksQuery.data?.status ?? "draft") as Submission["status"];
  // "Rank" puts 1st place first; students without a complete result (no rank yet) go last, in roll order.
  const orderedRows = useMemo(() => {
    const rows = marksQuery.rows ?? [];
    return sortBy === "rank" ? [...rows].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity)) : rows;
  }, [marksQuery.rows, sortBy]);
  const roster: Student[] = useMemo(() => orderedRows.map((r) => {
    const [firstName, ...rest] = String(r.full_name ?? "").trim().split(/\s+/);
    return {
      id: r.student_id, regId: r.reg_no, firstName: firstName ?? "", middleName: "", lastName: rest.join(" "), gender: "Male", dob: "", status: "active", photo: r.photo_path ?? undefined,
      guardian: { father: "", relation: "Guardian" }, admission: { number: "", date: "", type: "" },
      enrollment: { yearId: structure?.yearId ?? yearId, classId: structure?.classId ?? "", sectionId: filterSectionId || "", rollNumber: r.roll_number ?? undefined, status: "active" }, history: [], documents: [],
    };
  }), [orderedRows, structure, yearId, filterSectionId]);
  // Server marks, with any not-yet-saved edits from the grid layered on top —
  // so totals/percentages/grades update live as you type, without a round
  // trip per keystroke.
  const viewDb = useMemo(() => {
    const serverMarksForStructure = structure ? Object.fromEntries((marksQuery.rows ?? []).map((r) => [r.student_id, r.marks])) : {};
    const mergedMarksForStructure: Record<string, Record<string, number>> = {};
    for (const sid of new Set([...Object.keys(serverMarksForStructure), ...Object.keys(pendingMarks)])) {
      const merged = { ...(serverMarksForStructure[sid] ?? {}) };
      for (const [itemId, raw] of Object.entries(pendingMarks[sid] ?? {})) {
        const item = structure?.items.find((it) => it.id === itemId);
        const p = parseMark(raw, item?.max ?? 0);
        if (p.value === null || p.error) delete merged[itemId]; else merged[itemId] = p.value;
      }
      mergedMarksForStructure[sid] = merged;
    }
    return {
      ...db,
      grading,
      students: roster,
      assessmentMarks: structure ? { ...db.assessmentMarks, [structure.id]: mergedMarksForStructure } : db.assessmentMarks,
    };
  }, [db, grading, roster, structure, marksQuery.rows, pendingMarks]);
  const ranks = useMemo(() => Object.fromEntries((marksQuery.rows ?? []).map((r) => [r.student_id, r.rank ?? undefined])), [marksQuery.rows]);

  useEffect(() => { setMarksPage(0); }, [structure?.id, filterSectionId, marksSearch, sortBy]);
  // Pending edits belong to one specific structure (class+subject+period) —
  // discard them the moment that identity changes, but not on section/search,
  // which only filter which slice of the same structure's roster is shown.
  useEffect(() => { setPendingMarks({}); }, [structure?.id]);

  /* Protect unsaved marks: browser close/reload, in-app links, and a backup on this device. */
  const gridRef = useRef<HTMLTableSectionElement>(null);
  const dirtyCount = dirtyStudentIds.length;
  useEffect(() => {
    if (dirtyCount === 0) return;
    const onUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    const onClick = (e: MouseEvent) => {
      const a = (e.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      const href = a?.getAttribute("href") ?? "";
      if (!a || !href.startsWith("#/") || href === window.location.hash || a.target === "_blank") return;
      e.preventDefault(); e.stopPropagation();
      void confirm({
        title: "Leave without saving?",
        body: `You have unsaved marks for ${dirtyCount} student${dirtyCount === 1 ? "" : "s"}. A copy stays on this device and is offered again when you reopen this mark sheet.`,
        confirmLabel: "Leave page", cancelLabel: "Stay", variant: "danger",
      }).then((ok) => { if (ok) window.location.hash = href; });
    };
    window.addEventListener("beforeunload", onUnload);
    document.addEventListener("click", onClick, true);
    return () => { window.removeEventListener("beforeunload", onUnload); document.removeEventListener("click", onClick, true); };
  }, [dirtyCount]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (structure && dirtyCount > 0) saveMarkDraft(structure.id, pendingMarks);
  }, [pendingMarks]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setDraftOffer(structure ? readMarkDraft(structure.id) : null); }, [structure?.id]);

  const confirmDiscardMarks = async () => {
    if (dirtyStudentIds.length === 0) return true;
    const ok = await confirm({
      title: "Discard unsaved marks?",
      body: `You have unsaved marks for ${dirtyStudentIds.length} student${dirtyStudentIds.length === 1 ? "" : "s"}. Switching now will discard them unless you save first.`,
      confirmLabel: "Discard changes",
      cancelLabel: "Keep editing",
      variant: "danger",
    });
    if (ok && structure) clearMarkDraft(structure.id);
    return ok;
  };

  const availableSections = useMemo(() => {
    if (!filterClassId) return [];
    const cls = getClass(db, filterClassId);
    return cls?.sections || [];
  }, [db, filterClassId]);

  const canApprove = hasPermission(db, currentUser, "results.manage");
  const showGrade = getYear(db, structure?.yearId)?.showGrade !== false;
  const canPublish = hasPermission(db, currentUser, "results.publish");
  const canReopen = isSuperAdmin(db, currentUser); // DB enforces super-admin-only for this transition
  const canEnter = hasPermission(db, currentUser, "exams.enter_marks");
  // The database only allows writing assessment structures with exams.manage —
  // mirror that here so admin-shaped roles without it don't see buttons that
  // would fail on save.
  // Teachers set up mark sheets for the grade and subject pairs they're assigned to
  // (the database checks the same); exams.manage covers every sheet for everyone else.
  const mySheetPairs = useMemo(() => {
    if (role !== "teacher") return null;
    const m = new Map<string, Set<string>>();
    for (const p of pairs) for (const sid of p.subjectIds) m.set(p.classId, (m.get(p.classId) ?? new Set()).add(sid));
    return m;
  }, [role, pairs]);
  // Needs the "Manage exams" permission; teachers are further limited to what they teach.
  const canManageStructures = hasPermission(db, currentUser, "exams.manage") && (mySheetPairs ? mySheetPairs.size > 0 : true);
  const canManageThis = !!structure && canManageStructures && (mySheetPairs ? !!mySheetPairs.get(structure.classId)?.has(structure.subjectId) : true);
  const canEdit = canEnter && (status === "draft" || status === "returned");
  // Blank marks: highlighted until filled, or explained with a reason (absent, sick…).
  const blanksQuery = useMarkBlankReasons(structure?.id ?? null);
  const reasonOf = useMemo(() => new Map((blanksQuery.data?.reasons ?? []).map((x) => [`${x.student_id}|${x.item_id}`, x.reason])), [blanksQuery.data]);
  const unexplained = blanksQuery.data?.unexplained ?? 0;
  const [reasonCell, setReasonCell] = useState<{ studentId: string; itemId: string; who: string; item: string; reason: string } | null>(null);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  const [returnReason, setReturnReason] = useState("");
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [reopenOpen, setReopenOpen] = useState(false);
  const [reopenReasonInput, setReopenReasonInput] = useState("");
  // Tracks which workflow action (if any) is mid-flight, so its button can
  // show a spinner and every button can be disabled — without this there was
  // no feedback while `update()` was awaiting the server round-trip, which
  // made a slow save look hung and invited a second, overlapping click.
  const [workflowBusy, setWorkflowBusy] = useState<"submit" | "approve" | "return" | "publish" | "reopen" | "reopenRequest" | "reopenReview" | null>(null);
  const [reopenRequestOpen, setReopenRequestOpen] = useState(false);
  const [reopenRequestReason, setReopenRequestReason] = useState("");
  const [reopenReviewOpen, setReopenReviewOpen] = useState(false);
  const [reopenReviewDecision, setReopenReviewDecision] = useState<"approved" | "rejected">("approved");
  const [reopenReviewNote, setReopenReviewNote] = useState("");

  const canEditStructure = canManageThis && (isAdmin || status === "draft" || status === "returned");

  if (!canViewMarks) {
    return <AccessDenied required="exams.view" reason="Your role doesn't include this permission. Ask an administrator to grant it in Roles & permissions if you need it." />;
  }
  const canRequestReopen = !isAdmin && role === "teacher" && ["submitted", "approved", "published"].includes(status);
  const hasPendingReopenRequest = submission?.reopenRequestStatus === "pending";

  const doRequestReopen = async () => {
    if (!structure || !reopenRequestReason.trim() || workflowBusy) {
      if (!reopenRequestReason.trim()) toast("Please explain why these marks need to be reopened.", "warn");
      return;
    }
    setWorkflowBusy("reopenRequest");
    const error = await requestMarksReopen(structure.id, reopenRequestReason.trim());
    setWorkflowBusy(null);
    if (error) {
      toast(error, "warn");
      return;
    }
    await marksQuery.refetch(); afterWorkflow();
    setReopenRequestReason("");
    setReopenRequestOpen(false);
    toast("Reopen request sent to administrators.");
  };

  const doReviewReopen = async () => {
    if (!structure || workflowBusy || (reopenReviewDecision === "rejected" && !reopenReviewNote.trim())) {
      if (reopenReviewDecision === "rejected" && !reopenReviewNote.trim()) toast("A reason is required when rejecting the request.", "warn");
      return;
    }
    setWorkflowBusy("reopenReview");
    const error = await reviewMarksReopen(structure.id, reopenReviewDecision, reopenReviewNote.trim() || undefined);
    setWorkflowBusy(null);
    if (error) {
      toast(error, "warn");
      return;
    }
    await marksQuery.refetch(); afterWorkflow();
    setReopenReviewNote("");
    setReopenReviewOpen(false);
    toast(reopenReviewDecision === "approved" ? "Request approved — the teacher can edit marks again." : "Reopen request rejected.");
  };

  const doSubmit = async () => {
    if (!structure || !currentUser || workflowBusy) return;
    setWorkflowBusy("submit");
    try {
      const result = await setSubmissionStatus(structure.id, "submitted");
      if ((result as any)?.error) { toast((result as any).error, "warn"); return; }
      await marksQuery.refetch(); afterWorkflow();
      setConfirmSubmit(false);
      toast("Submitted for administrative review.");
    } catch (e) { toast(e instanceof Error ? e.message : "Couldn't submit marks.", "warn"); }
    finally { setWorkflowBusy(null); }
  };

  const doApprove = async () => {
    if (!structure || workflowBusy) return;
    setWorkflowBusy("approve");
    try {
      const result = await setSubmissionStatus(structure.id, "approved");
      if ((result as any)?.error) { toast((result as any).error, "warn"); return; }
      await marksQuery.refetch(); afterWorkflow();
      toast("Marks approved.");
    } catch (e) { toast(e instanceof Error ? e.message : "Couldn't approve marks.", "warn"); }
    finally { setWorkflowBusy(null); }
  };

  const doReturn = async () => {
    if (!structure || !returnReason.trim() || workflowBusy) { if (!returnReason.trim()) toast("A reason is required to return marks.", "warn"); return; }
    setWorkflowBusy("return");
    try {
      const result = await setSubmissionStatus(structure.id, "returned", returnReason.trim());
      if ((result as any)?.error) { toast((result as any).error, "warn"); return; }
      await marksQuery.refetch(); afterWorkflow();
      setReturnOpen(false); setReturnReason("");
      toast("Returned for correction.");
    } catch (e) { toast(e instanceof Error ? e.message : "Couldn't return marks.", "warn"); }
    finally { setWorkflowBusy(null); }
  };

  const doPublish = async () => {
    if (!structure || workflowBusy) return;
    setWorkflowBusy("publish");
    try {
      const result = await setSubmissionStatus(structure.id, "published");
      if ((result as any)?.error) { toast((result as any).error, "warn"); return; }
      await marksQuery.refetch(); afterWorkflow();
      setConfirmPublish(false);
      toast("Published — students and families can now view these results.");
    } catch (e) { toast(e instanceof Error ? e.message : "Couldn't publish results.", "warn"); }
    finally { setWorkflowBusy(null); }
  };

  const doReopen = async () => {
    if (!structure || !reopenReasonInput.trim() || workflowBusy) { if (!reopenReasonInput.trim()) toast("A reason is required to reopen a marks workflow.", "warn"); return; }
    setWorkflowBusy("reopen");
    try {
      const result = await setSubmissionStatus(structure.id, "draft", reopenReasonInput.trim());
      if ((result as any)?.error) { toast((result as any).error, "warn"); return; }
      await marksQuery.refetch(); afterWorkflow();
      setReopenOpen(false); setReopenReasonInput("");
      toast("Reopened — marks are editable again.");
    } catch (e) { toast(e instanceof Error ? e.message : "Couldn't reopen marks.", "warn"); }
    finally { setWorkflowBusy(null); }
  };

  // Local-only — edits the grid and marks the student dirty. Nothing is
  // sent to the server until "Save marks" is clicked.
  const setScore = (studentId: string, item: AssessmentItem, raw: string) => {
    if (!structure || !canEdit) return;
    const clean = raw.replace(",", ".").replace(/[^0-9.]/g, "").slice(0, 7);
    setPendingMarks((prev) => ({ ...prev, [studentId]: { ...(prev[studentId] ?? {}), [item.id]: clean } }));
  };

  /* cells holding a value that can't be saved (above the maximum, or not a number) */
  const badCells = new Set<string>();
  if (structure) {
    for (const [sid, items] of Object.entries(pendingMarks)) {
      for (const [itemId, raw] of Object.entries(items)) {
        const item = structure.items.find((it) => it.id === itemId);
        if (item && parseMark(raw, item.max).error) badCells.add(`${sid}|${itemId}`);
      }
    }
  }

  const discardMarks = () => { setPendingMarks({}); if (structure) clearMarkDraft(structure.id); };

  const saveAllMarks = async () => {
    if (!structure || !canEdit || dirtyStudentIds.length === 0 || savingMarks) return;
    if (badCells.size > 0) {
      toast(`${badCells.size} mark${badCells.size === 1 ? " is" : "s are"} above the maximum or not a number. Fix the red boxes first.`, "warn");
      return;
    }
    const rows: MarksBatchRow[] = dirtyStudentIds.map((sid) => {
      const set: Record<string, number> = {};
      const clear: string[] = [];
      for (const [itemId, raw] of Object.entries(pendingMarks[sid] ?? {})) {
        const item = structure.items.find((it) => it.id === itemId);
        const p = parseMark(raw, item?.max ?? 0);
        if (p.value === null) clear.push(itemId); else set[itemId] = p.value;
      }
      return { student_id: sid, set, clear };
    });
    setSavingMarks(true);
    let saved = 0;
    try {
      // One transaction per batch of 200 — a batch is saved completely or not at all.
      for (let i = 0; i < rows.length; i += 200) {
        await saveMarksBatch(structure.id, rows.slice(i, i + 200));
        saved += Math.min(200, rows.length - i);
      }
      discardMarks();
      setSavedAt(new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }));
      await marksQuery.refetch(); afterWorkflow(); void blanksQuery.refetch();
      toast(`Saved marks for ${saved} student${saved === 1 ? "" : "s"}.`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Couldn't save marks — try again.";
      toast(saved > 0 ? `Saved ${saved} students, then stopped: ${msg}` : `Nothing was saved: ${msg}`, "warn");
      if (saved > 0) { await marksQuery.refetch(); afterWorkflow(); }
    } finally {
      setSavingMarks(false);
    }
  };

  /* Keyboard: Enter / ↓ moves down the column, Shift+Enter / ↑ moves up — marks are entered one assessment at a time. */
  const onCellKey = (e: React.KeyboardEvent<HTMLInputElement>, row: number, col: number) => {
    let next: number | null = null;
    if (e.key === "Enter") next = e.shiftKey ? row - 1 : row + 1;
    else if (e.key === "ArrowDown") next = row + 1;
    else if (e.key === "ArrowUp") next = row - 1;
    if (next === null) return;
    e.preventDefault();
    const el = gridRef.current?.querySelector<HTMLInputElement>(`input[data-cell="${next}:${col}"]`);
    if (el) { el.focus(); el.select(); }
  };

  const openSheet = (st: AssessmentStructure) => {
    listFilters.current = { classId: filterClassId, subjectId: filterSubjectId, period: filterPeriod };
    setFilterClassId(st.classId); setFilterSubjectId(st.subjectId); setFilterPeriod(st.period); setFilterSectionId("");
    setShowList(false);
  };
  const backToList = async () => {
    if (!(await confirmDiscardMarks())) return;
    discardMarks(); setMarksSearch(""); setFilterSectionId("");
    const f = listFilters.current;
    if (f) { setFilterClassId(f.classId); setFilterSubjectId(f.subjectId); setFilterPeriod(f.period); listFilters.current = null; }
    setShowList(true);
  };
  const afterWorkflow = () => { void qc.invalidateQueries({ queryKey: ["assessment-structures"] }); };
  /** After a structure is created/edited/copied/deleted: refresh this list, open sheets, and the app store if another page loaded it. */
  const afterStructureChange = async () => {
    await Promise.all([qc.invalidateQueries({ queryKey: ["assessment-structures"] }), qc.invalidateQueries({ queryKey: ["marksheet"] })]);
    if (isGroupLoaded("academics")) refreshGroup("academics");
  };

  const completeCount = structure ? roster.filter((s) => assessmentCalc(viewDb, structure, s.id)?.complete).length : 0;
  const serverMarks: Record<string, Record<string, number>> = Object.fromEntries((marksQuery.rows ?? []).map((r) => [r.student_id, r.marks ?? {}]));
  const bands = [...(viewDb.grading ?? [])].sort((a, b) => b.min - a.min);
  const gradeTone = (g: string): "pine" | "gold" | "rust" => {
    const i = bands.findIndex((b) => b.grade === g);
    // Upper half of the school's bands reads green, the lowest (fail) band red, the rest amber.
    return i === bands.length - 1 && i > 0 ? "rust" : i < Math.max(1, Math.floor(bands.length / 2)) ? "pine" : "gold";
  };
  const statusOrder: Record<string, number> = { returned: 0, draft: 1, submitted: 2, approved: 3, published: 4 };
  const sheetList = [...filteredStructures].sort((a, b) =>
    (getClass(db, a.classId)?.name ?? "").localeCompare(getClass(db, b.classId)?.name ?? "", undefined, { numeric: true })
    || (getSubject(db, a.subjectId)?.name ?? "").localeCompare(getSubject(db, b.subjectId)?.name ?? "")
    || a.period.localeCompare(b.period));
  const statusOf = (id: string) => ((assessmentQuery.rows ?? []).find((r) => r.id === id)?.status ?? "draft") as Submission["status"];
  const needAttention = sheetList.filter((st) => { const x = statusOf(st.id); return x === "draft" || x === "returned"; }).length;

  return (
    <div className="mx-auto max-w-6xl">
      <PageHead kicker="Examination" title="Mark entry" sub={isAdmin ? "Open a mark sheet to enter marks. Totals, percentages, grades and ranks are worked out for you." : "Your mark sheets for the subjects you teach."}>
        {canManageStructures && <Btn variant="soft" onClick={() => setEditStruct("new")}><Plus className="h-4 w-4" /> New mark sheet</Btn>}
      </PageHead>

      <div className="anim-rise mb-4 flex flex-wrap items-end gap-3">
        <Field label="Semester" className="w-40">
          <Select value={filterPeriod} onChange={async (e) => { const v = e.target.value; if (await confirmDiscardMarks()) setFilterPeriod(v); }}>
            <option value="">All semesters</option>
            {periodOptions.map((p) => <option key={p} value={p}>{p}</option>)}
            {mismatchedPeriods.length > 0 && (
              <optgroup label="Not a term of this year">
                {mismatchedPeriods.map((p) => <option key={p} value={p}>{p}</option>)}
              </optgroup>
            )}
          </Select>
        </Field>
        <Field label="Grade" className="w-40">
          <Select value={filterClassId} onChange={async (e) => { const v = e.target.value; if (await confirmDiscardMarks()) { setFilterClassId(v); setFilterSectionId(""); } }}>
            <option value="">All grades</option>
            {classOptions.map((id) => { const cls = getClass(db, id); return cls ? <option key={id} value={id}>{cls.name}</option> : null; })}
          </Select>
        </Field>
        <Field label="Subject" className="w-48">
          <Select value={filterSubjectId} onChange={async (e) => { const v = e.target.value; if (await confirmDiscardMarks()) setFilterSubjectId(v); }}>
            <option value="">All subjects</option>
            {subjectOptions.map((id) => { const subj = getSubject(db, id); return subj ? <option key={id} value={id}>{subj.name}</option> : null; })}
          </Select>
        </Field>
        {(filterClassId || filterSubjectId || filterPeriod) && (
          <Btn size="sm" variant="soft" className="mb-1" onClick={async () => { if (await confirmDiscardMarks()) { discardMarks(); setFilterClassId(""); setFilterSectionId(""); setFilterSubjectId(""); setFilterPeriod(""); } }}>
            <RotateCcw className="h-3.5 w-3.5" /> Clear
          </Btn>
        )}
        <span className="mb-2.5 ml-auto text-[12px] text-soft">Academic year <b className="text-ink">{getYear(db, yearId)?.name ?? "—"}</b></span>
      </div>

      {assessmentQuery.isPending ? (
        <SkeletonTable rows={8} cols={5} />
      ) : allowedStructures.length === 0 ? (
        <Panel className="anim-rise"><EmptyState icon={<Table2 className="h-5 w-5" />} title="No mark sheets yet" body={canManageStructures ? "Create a mark sheet: subject, semester and the assessments with their maximum marks and weights." : "Mark sheets appear here once the office sets them up for your subjects."} action={canManageStructures ? <Btn variant="gold" onClick={() => setEditStruct("new")}><Plus className="h-4 w-4" /> New mark sheet</Btn> : undefined} /></Panel>
      ) : !structure ? (
        <Panel className="anim-rise overflow-hidden">
          {sheetList.length === 0 ? (
            <EmptyState icon={<Table2 className="h-5 w-5" />} title="No mark sheet matches" body="Try another semester, grade or subject." />
          ) : (
            <>
              <div className="flex items-baseline justify-between border-b border-mist px-4 py-3 sm:px-5">
                <h2 className="font-display text-[15px] font-bold text-ink">{sheetList.length} mark sheet{sheetList.length === 1 ? "" : "s"}</h2>
                {needAttention > 0
                  ? <span className="rounded-full bg-gold-100 px-2.5 py-0.5 text-[12px] font-semibold text-gold-700 dark:text-gold-300">{needAttention} to complete</span>
                  : <span className="text-[12px] font-semibold text-pine-700 dark:text-mint-200">All submitted</span>}
              </div>
              <ul className="divide-y divide-mist">
                {[...sheetList].sort((a, b) => (statusOrder[statusOf(a.id)] ?? 9) - (statusOrder[statusOf(b.id)] ?? 9)).map((st) => (
                  <li key={st.id}>
                    <button type="button" onClick={() => openSheet(st)} className={`group flex w-full cursor-pointer items-center gap-4 border-l-[3px] px-4 py-3 text-left transition-colors hover:bg-pine-50/60 sm:px-5 ${statusOf(st.id) === "draft" || statusOf(st.id) === "returned" ? "border-gold-400" : statusOf(st.id) === "published" ? "border-pine-500" : "border-transparent"}`}>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-semibold text-ink transition-colors group-hover:text-pine-700 dark:group-hover:text-mint-200">{getSubject(db, st.subjectId)?.name ?? "Subject"}</span>
                        <span className="block truncate text-[12px] text-soft">{getClass(db, st.classId)?.name} · {st.period} · {st.items.length} assessment{st.items.length === 1 ? "" : "s"}</span>
                      </span>
                      <SubmissionChip status={statusOf(st.id)} />
                      <ChevronRight className="h-4 w-4 shrink-0 text-soft transition-transform group-hover:translate-x-0.5 group-hover:text-pine-700 dark:group-hover:text-mint-200" />
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Panel>
      ) : (
        <Panel className="anim-rise overflow-hidden">
          {/* title */}
          <div className="relative flex flex-wrap items-start justify-between gap-3 overflow-hidden bg-pine-900 px-4 py-4 sm:px-6 sm:py-5">
            <div className="pointer-events-none absolute -right-10 -top-14 h-44 w-44 rounded-full border-[18px] border-pine-800/70" />
            <div className="relative min-w-0">
              <button type="button" onClick={() => void backToList()} className="mb-1 inline-flex cursor-pointer items-center gap-1 text-[12px] font-semibold text-mint-200 hover:text-white">
                <ChevronLeft className="h-3.5 w-3.5" /> All mark sheets
              </button>
              <h2 className="font-display text-[19px] font-extrabold leading-tight tracking-tight text-white sm:text-[21px]">
                {getSubject(db, structure.subjectId)?.name} <span className="font-semibold text-mint-200">· {getClass(db, structure.classId)?.name} · {structure.period}</span>
              </h2>
              <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] text-mint-200">
                {structure.items.map((i) => <span key={i.id}>{i.name} <b className="font-semibold text-gold-300">{fmt1(i.weight)}%</b></span>)}
              </p>
              {roster.length > 0 && (
                <div className="mt-2.5 flex items-center gap-2.5">
                  <div className="h-1.5 w-40 overflow-hidden rounded-full bg-pine-800 sm:w-56">
                    <div className="h-full rounded-full bg-gold-400 transition-all duration-500" style={{ width: `${Math.round((completeCount / roster.length) * 100)}%` }} />
                  </div>
                  <span className="text-[12px] text-mint-200"><b className="font-semibold text-white">{completeCount}</b> of {roster.length} complete{marksQuery.pageCount > 1 ? " on this page" : ""}</span>
                </div>
              )}
            </div>
            <div className="relative flex items-center gap-1 [&_button]:text-mint-100 [&_button:hover]:bg-pine-800 [&_button:hover]:text-white">
              <SubmissionChip status={status} />
              {isAdmin && <Btn size="sm" variant="ghost" title="Download Excel" onClick={() => void exportMarkSheetXlsx(viewDb, structure, roster).catch(() => toast("Could not create the Excel file.", "warn"))}><FileSpreadsheet className="h-4 w-4" /></Btn>}
              {isAdmin && <Btn size="sm" variant="ghost" title="Print PDF" onClick={() => { void exportMarkSheetPdf(viewDb, structure, roster); }}><Printer className="h-4 w-4" /></Btn>}
              {canManageThis && <Btn size="sm" variant="ghost" title="Copy to other subjects" onClick={() => setCopyFrom(structure)}><Copy className="h-4 w-4" /></Btn>}
              {canEditStructure && <Btn size="sm" variant="ghost" title="Edit assessments" onClick={async () => { if (await confirmDiscardMarks()) { discardMarks(); setEditStruct(structure); } }}><Settings2 className="h-4 w-4" /></Btn>}
            </div>
          </div>

          {/* actions */}
          <div className="flex flex-wrap items-center gap-2 border-b border-mist bg-paper/60 px-4 py-2.5 sm:px-5">
            {canEdit && (
              <>
                <Btn variant="gold" size="sm" busy={savingMarks} disabled={dirtyStudentIds.length === 0 || savingMarks || badCells.size > 0} onClick={() => void saveAllMarks()}>
                  <Check className="h-3.5 w-3.5" /> Save{dirtyStudentIds.length > 0 ? ` (${dirtyStudentIds.length})` : ""}
                </Btn>
                {dirtyStudentIds.length > 0 && <Btn size="sm" variant="soft" disabled={savingMarks} onClick={discardMarks}>Discard</Btn>}
              </>
            )}
            <span className="text-[12px]">
              {badCells.size > 0 ? <span className="font-semibold text-rust-700 dark:text-ember-300">{badCells.size} mark{badCells.size === 1 ? "" : "s"} above the maximum</span>
                : dirtyStudentIds.length > 0 ? <span className="rounded-full bg-gold-100 px-2.5 py-0.5 font-semibold text-gold-700 dark:text-gold-300">{dirtyStudentIds.length} unsaved</span>
                : savedAt ? <span className="inline-flex items-center gap-1 font-medium text-pine-700 dark:text-mint-200"><Check className="h-3.5 w-3.5" /> Saved at {savedAt}</span> : null}
            </span>
            <span className="ml-auto flex flex-wrap items-center gap-2">
              {canEdit && canEnter && (
                <Btn size="sm" variant="soft" disabled={!!workflowBusy} onClick={() => { if (dirtyStudentIds.length > 0) { toast("Save your marks before submitting for review.", "warn"); return; } setConfirmSubmit(true); }}><Send className="h-3.5 w-3.5" /> Submit for review</Btn>
              )}
              {status === "submitted" && canApprove && (
                <>
                  <Btn size="sm" variant="dangerSoft" disabled={!!workflowBusy} onClick={() => setReturnOpen(true)}><Undo2 className="h-3.5 w-3.5" /> Return</Btn>
                  <Btn variant="gold" size="sm" busy={workflowBusy === "approve"} disabled={!!workflowBusy} onClick={doApprove}><CheckCheck className="h-3.5 w-3.5" /> Approve</Btn>
                </>
              )}
              {status === "approved" && canPublish && (
                <Btn variant="gold" size="sm" disabled={!!workflowBusy} onClick={() => setConfirmPublish(true)}><Globe2 className="h-3.5 w-3.5" /> Publish results</Btn>
              )}
              {(status === "approved" || status === "published") && canReopen && (
                <Btn size="sm" variant="soft" disabled={!!workflowBusy} onClick={() => setReopenOpen(true)}><RotateCcw className="h-3.5 w-3.5" /> Reopen</Btn>
              )}
              {canRequestReopen && !hasPendingReopenRequest && (
                <Btn size="sm" variant="soft" disabled={!!workflowBusy} onClick={() => setReopenRequestOpen(true)}><RotateCcw className="h-3.5 w-3.5" /> Request reopen</Btn>
              )}
              {canRequestReopen && hasPendingReopenRequest && <span className="text-[12px] text-gold-700 dark:text-gold-300">Reopen request pending</span>}
            </span>
          </div>

          {/* notices */}
          {!canEdit && (
            <p className="flex items-center gap-1.5 border-b border-mist px-4 py-2 text-[12px] text-soft sm:px-5">
              <ShieldCheck className="h-3.5 w-3.5 text-pine-600 dark:text-mint-300" />
              {status === "submitted" ? "Locked while it waits for review." : status === "approved" ? "Locked. Approved and ready to publish." : status === "published" ? "Locked. Published to students and families." : "You can view these marks but not change them."}
            </p>
          )}
          {canEdit && status === "returned" && submission?.returnReason && (
            <p className="border-b border-rust-200 bg-rust-100/50 px-4 py-2 text-[12.5px] text-rust-700 dark:text-ember-300 sm:px-5"><b>Returned for correction:</b> {submission.returnReason}</p>
          )}
          {canEdit && draftOffer && dirtyStudentIds.length === 0 && (
            <div className="flex flex-wrap items-center gap-3 border-b border-gold-200 bg-gold-100/50 px-4 py-2.5 text-[12.5px] sm:px-5">
              <span className="text-ink">Unsaved marks from {fmtStamp(new Date(draftOffer.at).toISOString())} were kept on this device.</span>
              <span className="ml-auto flex gap-2">
                <Btn size="sm" variant="soft" onClick={() => { clearMarkDraft(structure.id); setDraftOffer(null); }}>Discard</Btn>
                <Btn variant="gold" size="sm" onClick={() => { setPendingMarks(draftOffer.marks); setDraftOffer(null); }}>Restore</Btn>
              </span>
            </div>
          )}
          {isAdmin && hasPendingReopenRequest && submission && (
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-gold-200 bg-gold-100/50 px-4 py-3 sm:px-5">
              <div className="min-w-0 text-[12.5px]">
                <p className="font-semibold text-ink">The teacher asked to reopen these marks</p>
                <p className="mt-0.5 text-soft">{submission.reopenRequestReason || "No reason given."} · {submission.reopenRequestedAt ? fmtDate(submission.reopenRequestedAt) : "recently"}</p>
              </div>
              <div className="flex shrink-0 gap-2">
                <Btn size="sm" variant="dangerSoft" disabled={!!workflowBusy} onClick={() => { setReopenReviewDecision("rejected"); setReopenReviewOpen(true); }}>Reject</Btn>
                <Btn variant="gold" size="sm" disabled={!!workflowBusy} onClick={() => { setReopenReviewDecision("approved"); setReopenReviewOpen(true); }}>Approve &amp; reopen</Btn>
              </div>
            </div>
          )}

          {/* view controls */}
          <div className="flex flex-wrap items-center gap-2 px-4 py-2.5 sm:px-5">
            <div className="relative w-full sm:w-56">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-soft" />
              <TextInput className="pl-8" value={marksSearch} onChange={(e) => setMarksSearch(e.target.value)} placeholder="Find a student" />
            </div>
            {availableSections.length > 1 && (
              <div className="w-36">
                <Select value={filterSectionId} onChange={(e) => setFilterSectionId(e.target.value)}>
                  <option value="">All sections</option>
                  {availableSections.map((sec) => <option key={sec.id} value={sec.id}>Section {sec.name}</option>)}
                </Select>
              </div>
            )}
            <div className="w-36">
              <Select value={sortBy} onChange={(e) => setSortBy(e.target.value as "roll" | "rank")}>
                <option value="roll">Roll order</option>
                <option value="rank">By rank</option>
              </Select>
            </div>
            {unexplained > 0 && <span className="rounded-md border border-dashed border-rust-300 bg-rust-50 px-2 py-1 text-[11.5px] font-semibold text-rust-700 dark:text-ember-300">{unexplained} blank mark{unexplained === 1 ? "" : "s"} without a reason</span>}
            {canEdit && <span className="ml-auto hidden text-[11.5px] text-soft md:inline">Enter moves down · Shift+Enter moves up</span>}
          </div>

          <div className="mark-entry-table-wrap overflow-x-auto border-t border-mist">
            <table className="mark-entry-table w-full min-w-[860px]">
              <thead className="border-b border-mist bg-paper/60">
                <tr>
                  <th className={`${thCls()} w-10`}>#</th>
                  <th className={`${thCls()} mark-entry-student-head`}>Student</th>
                  {structure.items.map((it, j) => (
                    <th key={it.id} className={`${thCls()} text-center transition-colors ${focusCol === j ? "!text-pine-700 dark:text-mint-200 shadow-[inset_0_-2px_0_var(--color-gold-400)]" : ""}`}>
                      <span className="block whitespace-nowrap">{it.name}</span>
                      <span className="text-[10px] font-medium normal-case tracking-normal text-soft">out of {it.max}</span>
                    </th>
                  ))}
                  <th className={`${thCls()} text-center`}>Total</th>
                  <th className={`${thCls()} text-center`}>%</th>
                  {showGrade && <th className={`${thCls()} text-center`}>Grade</th>}
                  <th className={`${thCls()} text-center`}>Rank</th>
                </tr>
              </thead>
              <tbody ref={gridRef} className="divide-y divide-mist/70">
                {roster.map((s, i) => {
                  const calc = assessmentCalc(viewDb, structure, s.id);
                  const grade = calc?.complete ? gradeFor(calc.pct, viewDb.grading) : null;
                  const rowBad = structure.items.some((it) => badCells.has(`${s.id}|${it.id}`));
                  return (
                    <tr key={s.id} className={`group/row transition-colors hover:bg-pine-50/50 focus-within:bg-gold-100/50! ${rowBad ? "bg-rust-100/30" : ""}`}>
                      <td className={`${tdCls()} tnum text-[12px] text-soft`}>{s.enrollment?.rollNumber ?? i + 1}</td>
                      <td className={`${tdCls()} mark-entry-student-cell`}>
                        <span className="flex items-center gap-2.5">
                          <Avatar student={s} size={30} />
                          <span className="min-w-0">
                            <span className="block font-semibold text-ink transition-colors group-focus-within/row:text-pine-700 dark:text-mint-200">{shortName(s)}</span>
                            <span className="block text-[11px] text-soft">{s.regId}{calc && !calc.complete ? " · incomplete" : !calc ? " · no marks yet" : ""}</span>
                          </span>
                        </span>
                      </td>
                      {structure.items.map((it, j) => {
                        const pending = pendingMarks[s.id]?.[it.id];
                        const val = pending ?? (serverMarks[s.id]?.[it.id] != null ? String(serverMarks[s.id][it.id]) : "");
                        const bad = badCells.has(`${s.id}|${it.id}`);
                        const reason = reasonOf.get(`${s.id}|${it.id}`);
                        const blank = val.trim() === "" && !bad;
                        const unfilled = blank && !reason;
                        return (
                          <td key={it.id} className={`${tdCls()} text-center`}>
                            <input
                              type="text" inputMode="decimal" autoComplete="off" enterKeyHint="next"
                              data-cell={`${i}:${j}`}
                              value={val}
                              placeholder="–"
                              disabled={!canEdit}
                              aria-label={`${shortName(s)}, ${it.name} out of ${it.max}`}
                              aria-invalid={bad || undefined}
                              title={bad ? `Must be a number from 0 to ${it.max}` : undefined}
                              onChange={(e) => setScore(s.id, it, e.target.value)}
                              onKeyDown={(e) => onCellKey(e, i, j)}
                              onFocus={(e) => { e.target.select(); setFocusCol(j); }}
                              onBlur={() => setFocusCol((c) => (c === j ? null : c))}
                              className={`tnum w-16 rounded-md border px-2 py-1.5 text-center text-[13.5px] font-semibold outline-none transition-colors focus:ring-2 ${bad ? "border-rust-500 bg-rust-100 text-rust-700 dark:text-ember-300 focus:ring-rust-500/25" : pending !== undefined && !blank ? "border-gold-400 bg-gold-100/40 focus:border-pine-600 focus:ring-gold-300/50" : unfilled ? "border-dashed border-rust-300 bg-rust-50 focus:border-pine-600 focus:ring-gold-300/50" : "border-mist bg-card focus:border-pine-600 focus:ring-gold-300/50"} ${!canEdit ? "cursor-not-allowed text-soft" : ""}`}
                            />
                            {blank && (reason || canEdit) && (
                              <button type="button" tabIndex={-1} disabled={!canEdit}
                                onClick={() => setReasonCell({ studentId: s.id, itemId: it.id, who: shortName(s), item: it.name, reason: reason ?? "" })}
                                className={`mx-auto mt-0.5 block max-w-[5.5rem] truncate text-[10px] ${reason ? "font-semibold text-soft" : "text-rust-600/70 dark:text-ember-400/70 hover:text-rust-700 dark:hover:text-ember-300"} disabled:cursor-default`}
                                title={reason ?? "Leaving this blank on purpose? Add a reason."}>
                                {reason ?? "+ reason"}
                              </button>
                            )}
                          </td>
                        );
                      })}
                      <td className={`${tdCls()} tnum text-center text-[13.5px] font-bold ${calc?.complete ? "text-pine-800 dark:text-mint-100" : calc ? "text-ink" : "text-soft/50"}`}>{calc ? fmt1(calc.total) : "–"}</td>
                      <td className={`${tdCls()} tnum text-center text-[13px] ${calc ? "text-ink" : "text-soft/50"}`}>{calc ? `${fmt1(calc.pct)}%` : "–"}</td>
                      {showGrade && <td className={`${tdCls()} text-center`}>{grade ? <Chip tone={gradeTone(grade.grade)}>{grade.grade}</Chip> : <span className="text-soft/40">–</span>}</td>}
                      <td className={`${tdCls()} tnum text-center text-[12.5px] ${calc?.complete && (ranks[s.id] ?? 99) <= 3 ? "font-bold text-gold-700 dark:text-gold-300" : "text-soft"}`}>{calc?.complete && ranks[s.id] ? ordinal(ranks[s.id] as number) : "–"}</td>
                    </tr>
                  );
                })}
                {roster.length === 0 && <tr><td colSpan={structure.items.length + 6} className="px-5 py-10 text-center text-[12.5px] text-soft">{marksSearch ? "No student matches that search." : "No students in this grade yet."}</td></tr>}
              </tbody>
            </table>
          </div>
          {(marksQuery.pageCount > 1 || (sortBy === "rank" && marksQuery.pageCount > 1)) && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-mist px-4 py-3 sm:px-5">
              <span className="text-[12px] text-soft">
                {marksQuery.page * marksQuery.pageSize + (roster.length ? 1 : 0)}–{marksQuery.page * marksQuery.pageSize + roster.length} of {marksQuery.total} students{sortBy === "rank" ? " · ranked within this page" : ""}
              </span>
              <div className="flex gap-2">
                <Btn size="sm" variant="soft" disabled={marksPage === 0 || marksQuery.isFetching} onClick={() => setMarksPage((p) => Math.max(0, p - 1))}>Previous</Btn>
                <Btn size="sm" variant="soft" disabled={marksPage >= marksQuery.pageCount - 1 || marksQuery.isFetching} onClick={() => setMarksPage((p) => Math.min(marksQuery.pageCount - 1, p + 1))}>Next</Btn>
              </div>
            </div>
          )}
        </Panel>
      )}

      {editStruct && canManageStructures && (
        <StructureModal
          limitTo={mySheetPairs ?? undefined}
          existing={editStruct === "new" ? undefined : editStruct}
          row={editStruct === "new" ? undefined : (assessmentQuery.rows ?? []).find((r) => r.id === editStruct.id)}
          defaults={{ classId: filterClassId || undefined, subjectId: filterSubjectId || undefined, period: filterPeriod || undefined }}
          onClose={() => setEditStruct(null)}
          onSaved={async (t) => {
            setEditStruct(null);
            await afterStructureChange();
            listFilters.current = null;
            setFilterClassId(t.classId); setFilterSubjectId(t.subjectId); setFilterPeriod(t.period); setFilterSectionId(""); setShowList(false);
          }}
          onDeleted={async () => {
            setEditStruct(null);
            await afterStructureChange();
            listFilters.current = null; setFilterSubjectId(""); setFilterSectionId(""); setShowList(true);
          }}
        />
      )}
      {copyFrom && canManageStructures && (
        <CopyStructureModal source={copyFrom} all={allStructures} limitTo={mySheetPairs ?? undefined} onClose={() => setCopyFrom(null)}
          onDone={async () => { setCopyFrom(null); await afterStructureChange(); }} />
      )}

      {structure && reasonCell && (
        <BlankReasonModal cell={reasonCell} onClose={() => setReasonCell(null)} onSave={async (reason) => {
          try {
            await setMarkBlankReason(structure.id, reasonCell.studentId, reasonCell.itemId, reason);
            await blanksQuery.refetch();
            setReasonCell(null);
          } catch (e) { toast(e instanceof Error ? e.message : "Couldn't save the reason.", "warn"); }
        }} />
      )}
      {structure && confirmSubmit && (
        <Modal title="Submit marks for review" kicker={`${getSubject(db, structure.subjectId)?.name} · ${getClass(db, structure.classId)?.name} · ${structure.period}`} onClose={() => !workflowBusy && setConfirmSubmit(false)}
          footer={<><Btn variant="soft" disabled={!!workflowBusy} onClick={() => setConfirmSubmit(false)}>Cancel</Btn><Btn variant="gold" busy={workflowBusy === "submit"} onClick={doSubmit}><Send className="h-4 w-4" /> Submit</Btn></>}>
          <p className="text-[13px] leading-relaxed text-ink">
            You are about to submit marks for <strong>{getClass(db, structure.classId)?.name}</strong> — <strong>{getSubject(db, structure.subjectId)?.name}</strong> — <strong>{structure.period}</strong>.
          </p>
          <p className="mt-2 rounded-lg bg-paper px-3 py-2.5 text-[12.5px] leading-relaxed text-soft">
            Once submitted, marks are locked and require administrative review before publication.
            {unexplained > 0 && <span className="mt-1 block font-semibold text-rust-700 dark:text-ember-300">{unexplained} mark{unexplained === 1 ? " is" : "s are"} still blank with no reason.</span>}
            {canApprove && <span className="mt-1 block font-semibold text-pine-700 dark:text-mint-200">You hold the approve permission, so you may also approve this submission.</span>}
          </p>
        </Modal>
      )}

      {structure && returnOpen && (
        <Modal title="Return for correction" kicker="A reason is required" onClose={() => !workflowBusy && setReturnOpen(false)}
          footer={<><Btn variant="soft" disabled={!!workflowBusy} onClick={() => setReturnOpen(false)}>Cancel</Btn><Btn variant="danger" busy={workflowBusy === "return"} onClick={doReturn}><Undo2 className="h-4 w-4" /> Return marks</Btn></>}>
          <Field label="Reason" required>
            <TextArea value={returnReason} onChange={(e) => setReturnReason(e.target.value)} placeholder="e.g. Please verify Abebe's mark — the attendance register shows he was absent." />
          </Field>
          <p className="mt-2 text-[12px] text-soft">The teacher will be notified and can correct and resubmit.</p>
        </Modal>
      )}

      {structure && reopenOpen && (
        <Modal title="Reopen marks workflow" kicker="Super-admin only — a reason is required" onClose={() => !workflowBusy && setReopenOpen(false)}
          footer={<><Btn variant="soft" disabled={!!workflowBusy} onClick={() => setReopenOpen(false)}>Cancel</Btn><Btn variant="danger" busy={workflowBusy === "reopen"} onClick={doReopen}><RotateCcw className="h-4 w-4" /> Reopen</Btn></>}>
          <Field label="Reason" required>
            <TextArea value={reopenReasonInput} onChange={(e) => setReopenReasonInput(e.target.value)} placeholder="e.g. Correcting a transcription error found after publishing." />
          </Field>
          <p className="mt-2 text-[12px] text-soft">This unlocks the marks for editing again and is permanently recorded in the audit log.</p>
        </Modal>
      )}

      {structure && reopenRequestOpen && (
        <Modal title="Request marks to be reopened" kicker="Administrator review required" onClose={() => !workflowBusy && setReopenRequestOpen(false)}
          footer={<><Btn variant="soft" disabled={!!workflowBusy} onClick={() => setReopenRequestOpen(false)}>Cancel</Btn><Btn variant="gold" busy={workflowBusy === "reopenRequest"} onClick={doRequestReopen}><Send className="h-4 w-4" /> Send request</Btn></>}>
          <p className="text-[13px] leading-relaxed text-ink">These marks are locked. Explain what needs to be corrected so an administrator can decide whether to reopen them.</p>
          <div className="mt-3"><Field label="Reason" required><TextArea value={reopenRequestReason} onChange={(e) => setReopenRequestReason(e.target.value)} placeholder="e.g. I entered two students' marks against the wrong assessment item." /></Field></div>
          <p className="mt-2 text-[11.5px] text-soft">The request will remain pending until an authorized administrator approves or rejects it.</p>
        </Modal>
      )}

      {structure && reopenReviewOpen && (
        <Modal title={reopenReviewDecision === "approved" ? "Approve reopen request" : "Reject reopen request"} kicker="Teacher request" onClose={() => !workflowBusy && setReopenReviewOpen(false)}
          footer={<><Btn variant="soft" disabled={!!workflowBusy} onClick={() => setReopenReviewOpen(false)}>Cancel</Btn><Btn variant={reopenReviewDecision === "approved" ? "gold" : "danger"} busy={workflowBusy === "reopenReview"} onClick={doReviewReopen}>{reopenReviewDecision === "approved" ? <><RotateCcw className="h-4 w-4" /> Approve & reopen</> : <><Undo2 className="h-4 w-4" /> Reject request</>}</Btn></>}>
          <p className="text-[13px] leading-relaxed text-ink">{submission?.reopenRequestReason || "No reason provided by the teacher."}</p>
          <div className="mt-3"><Field label={reopenReviewDecision === "rejected" ? "Reason for rejection" : "Note (optional)"} required={reopenReviewDecision === "rejected"}><TextArea value={reopenReviewNote} onChange={(e) => setReopenReviewNote(e.target.value)} placeholder={reopenReviewDecision === "rejected" ? "Explain why the marks should remain locked." : "Optional note for the teacher."} /></Field></div>
        </Modal>
      )}

      {structure && confirmPublish && (
        <Modal title="Publish results" kicker={`${getSubject(db, structure.subjectId)?.name} · ${getClass(db, structure.classId)?.name}`} onClose={() => !workflowBusy && setConfirmPublish(false)}
          footer={<><Btn variant="soft" disabled={!!workflowBusy} onClick={() => setConfirmPublish(false)}>Cancel</Btn><Btn variant="gold" busy={workflowBusy === "publish"} onClick={doPublish}><Globe2 className="h-4 w-4" /> Publish</Btn></>}>
          <p className="text-[13px] leading-relaxed text-ink">Publishing makes these results visible to the students of <strong>{getClass(db, structure.classId)?.name}</strong> and their families.</p>
          <p className="mt-2 rounded-lg bg-paper px-3 py-2.5 text-[12.5px] text-soft">This is recorded in the audit log. You can reopen later if a correction is needed.</p>
        </Modal>
      )}
    </div>
  );
}

/** Create / edit an assessment structure — subject + class + period + weighted items. */
/* ---------- Assessment structure editor ----------
   Saves straight to the database (save_structure), which checks everything again:
   weights = 100, no maximum below a mark already entered, no grade/subject/semester
   change once marks exist, and removing a component with marks must be confirmed. */
type DraftItem = { key: string; id?: string; name: string; max: string; weight: string; marks: number; top: number | null };

const numOrNaN = (v: string) => (v.trim() === "" ? NaN : Number(v.replace(",", ".")));
const cleanNum = (v: string) => v.replace(",", ".").replace(/[^0-9.]/g, "").slice(0, 7);

/** Subjects taught in a grade this year (from teacher assignments); all subjects when none are assigned. */
function gradeSubjectIds(db: DB, yearId: string, classId: string): string[] {
  const ids = [...new Set(db.assignments.filter((a) => a.classId === classId && (!a.yearId || a.yearId === yearId)).map((a) => a.subjectId))];
  return ids.length ? ids : db.subjects.map((s) => s.id);
}

function StructureModal({ existing, row, defaults, limitTo, onClose, onSaved, onDeleted }: {
  existing?: AssessmentStructure;
  /** a teacher's own grade → subjects; only these can be chosen */
  limitTo?: Map<string, Set<string>>;
  row?: AssessmentStructureRow;
  defaults?: { classId?: string; subjectId?: string; period?: string };
  onClose: () => void;
  onSaved: (s: { classId: string; subjectId: string; period: string }) => void;
  onDeleted: () => void;
}) {
  const { db, yearId, toast } = useApp();
  const confirm = useConfirm();
  const structureYearId = existing?.yearId ?? yearId;
  const yearTermNames = db.terms.filter((t) => t.yearId === structureYearId).sort((x, y) => x.seq - y.seq).map((t) => t.name);
  const gradeChoices = db.classes.filter((c) => !limitTo || limitTo.has(c.id) || c.id === existing?.classId);
  const subjectsFor = (cid: string) => (limitTo ? db.subjects.filter((s) => limitTo.get(cid)?.has(s.id)).map((s) => s.id) : gradeSubjectIds(db, structureYearId, cid));
  const [classId, setClassId] = useState(existing?.classId ?? (defaults?.classId && (!limitTo || limitTo.has(defaults.classId)) ? defaults.classId : gradeChoices[0]?.id ?? ""));
  const subjectChoices = subjectsFor(classId);
  const [subjectId, setSubjectId] = useState(existing?.subjectId ?? (defaults?.subjectId && subjectChoices.includes(defaults.subjectId) ? defaults.subjectId : subjectChoices[0] ?? ""));
  const [period, setPeriod] = useState(existing?.period ?? defaults?.period ?? yearTermNames[0] ?? "Annual");
  const periodChoices = [...new Set([...yearTermNames, "Annual", ...(existing?.period ? [existing.period] : [])])];
  const periodIsStale = !!existing && existing.period !== "Annual" && !yearTermNames.some((n) => n.trim().toLowerCase() === existing.period.trim().toLowerCase());
  const markCount = row?.mark_count ?? 0;
  const locked = !!existing && markCount > 0;

  const [items, setItems] = useState<DraftItem[]>(() => existing
    ? existing.items.map((i) => {
        const r = row?.items.find((x) => x.id === i.id);
        return { key: i.id, id: i.id, name: i.name, max: String(i.max), weight: String(i.weight), marks: Number(r?.marks ?? 0), top: r?.top == null ? null : Number(r.top) };
      })
    : [
        { key: uid(), name: "Assignment", max: "20", weight: "20", marks: 0, top: null },
        { key: uid(), name: "Mid exam", max: "30", weight: "30", marks: 0, top: null },
        { key: uid(), name: "Final exam", max: "50", weight: "50", marks: 0, top: null },
      ]);
  const [removedMarks, setRemovedMarks] = useState(0);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const weightSum = items.reduce((s, i) => s + (numOrNaN(i.weight) || 0), 0);
  const weightOk = Math.abs(weightSum - 100) < 0.01;
  const rowError = (it: DraftItem): { field: "name" | "max" | "weight"; msg: string } | null => {
    const mx = numOrNaN(it.max), wt = numOrNaN(it.weight);
    if (!it.name.trim()) return { field: "name", msg: "Needs a name" };
    if (!(mx > 0)) return { field: "max", msg: "Out of must be above 0" };
    if (it.top != null && mx < it.top) return { field: "max", msg: `A mark of ${fmt1(it.top)} is already entered` };
    if (!(wt > 0)) return { field: "weight", msg: "Weight must be above 0" };
    return null;
  };
  const errors = items.map(rowError);
  const valid = !!classId && !!subjectId && items.length > 0 && weightOk && errors.every((e) => !e);

  const patch = (key: string, p: Partial<DraftItem>) => setItems((prev) => prev.map((i) => (i.key === key ? { ...i, ...p } : i)));
  const add = () => setItems((prev) => [...prev, { key: uid(), name: "", max: "10", weight: "", marks: 0, top: null }]);
  const remove = async (it: DraftItem) => {
    if (it.marks > 0) {
      const ok = await confirm({
        title: `Remove ${it.name || "this assessment"}?`,
        body: `${it.marks} mark${it.marks === 1 ? " has" : "s have"} been entered for it. They will be deleted when you save.`,
        confirmLabel: "Remove", cancelLabel: "Keep", variant: "danger",
      });
      if (!ok) return;
      setRemovedMarks((n) => n + it.marks);
    }
    setItems((prev) => prev.filter((i) => i.key !== it.key));
  };
  const splitEvenly = () => setItems((prev) => {
    const n = prev.length; const each = Math.floor((100 / n) * 100) / 100;
    return prev.map((i, k) => ({ ...i, weight: String(k === n - 1 ? Math.round((100 - each * (n - 1)) * 100) / 100 : each) }));
  });
  const changeClass = (v: string) => {
    setClassId(v);
    const subs = subjectsFor(v);
    if (!subs.includes(subjectId)) setSubjectId(subs[0] ?? "");
  };

  const save = async () => {
    if (!valid || saving) return;
    setSaving(true);
    try {
      await saveStructure({
        id: existing?.id, year_id: structureYearId, class_id: classId, subject_id: subjectId, period,
        items: items.map((i) => ({ id: i.id, name: i.name.trim(), max: numOrNaN(i.max), weight: numOrNaN(i.weight) })),
        confirm_remove: removedMarks > 0,
      });
      toast(existing ? "Mark sheet updated." : "Mark sheet created.");
      onSaved({ classId, subjectId, period });
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't save the mark sheet.", "warn");
    } finally {
      setSaving(false);
    }
  };
  const del = async () => {
    if (!existing) return;
    const ok = await confirm({
      title: "Delete this mark sheet?",
      body: `${getSubject(db, existing.subjectId)?.name} · ${getClass(db, existing.classId)?.name} · ${existing.period}. No marks have been entered, so nothing else is lost.`,
      confirmLabel: "Delete", cancelLabel: "Cancel", variant: "danger",
    });
    if (!ok) return;
    setDeleting(true);
    try { await deleteStructure(existing.id); toast("Mark sheet deleted."); onDeleted(); }
    catch (e) { toast(e instanceof Error ? e.message : "Couldn't delete the mark sheet.", "warn"); }
    finally { setDeleting(false); }
  };

  const assigned = new Set(subjectChoices);
  const otherSubjects = limitTo ? [] : db.subjects.filter((s) => !assigned.has(s.id));
  const numCls = (bad: boolean) => `tnum w-full rounded-md border px-2 py-1.5 text-center text-[13.5px] font-semibold outline-none focus:ring-2 ${bad ? "border-rust-500 bg-rust-100 text-rust-700 dark:text-ember-300 focus:ring-rust-500/25" : "border-mist bg-card focus:border-pine-500 focus:ring-pine-500/20"}`;

  return (
    <Modal title={existing ? "Edit mark sheet" : "New mark sheet"} kicker={getYear(db, structureYearId)?.name ?? "Academic year"} onClose={onClose} wide
      footer={<>
        {existing && markCount === 0 && <Btn variant="dangerSoft" className="mr-auto" busy={deleting} disabled={saving || deleting} onClick={() => void del()}><Trash2 className="h-4 w-4" /> Delete</Btn>}
        <Btn variant="soft" onClick={onClose}>Cancel</Btn>
        <Btn variant="gold" onClick={() => void save()} busy={saving} disabled={!valid || saving || deleting}><Save className="h-4 w-4" /> Save</Btn>
      </>}>
      <div className="space-y-5">
        <div>
          {locked ? (
            <div className="rounded-xl border border-mist bg-paper/60 px-3.5 py-3">
              <p className="text-[14px] font-semibold text-ink">{getSubject(db, subjectId)?.name} <span className="font-medium text-soft">· {getClass(db, classId)?.name} · {period}</span></p>
              <p className="mt-0.5 text-[12px] text-soft">{markCount} mark{markCount === 1 ? " is" : "s are"} entered, so grade, subject and semester are fixed.</p>
            </div>
          ) : (
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Grade">
              <Select value={classId} disabled={locked} onChange={(e) => changeClass(e.target.value)}>
                {gradeChoices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
            <Field label="Subject">
              <Select value={subjectId} disabled={locked} onChange={(e) => setSubjectId(e.target.value)}>
                {subjectChoices.map((id) => { const s = getSubject(db, id); return s ? <option key={id} value={id}>{s.name}</option> : null; })}
                {otherSubjects.length > 0 && subjectChoices.length < db.subjects.length && (
                  <optgroup label="Not taught in this grade">
                    {otherSubjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </optgroup>
                )}
              </Select>
            </Field>
            <Field label="Semester">
              <Select value={period} disabled={locked} onChange={(e) => setPeriod(e.target.value)}>
                {periodChoices.map((p) => <option key={p} value={p}>{p}{p !== "Annual" && !yearTermNames.includes(p) ? " (not in this year)" : ""}</option>)}
              </Select>
            </Field>
          </div>
          )}
          {!locked && periodIsStale && <p className="mt-2 text-[12px] text-gold-700 dark:text-gold-300">This semester isn't one of this year's terms. Choose one of the year's terms.</p>}
          {yearTermNames.length === 0 && <p className="mt-2 text-[12px] text-soft">This year has no terms yet. Add them under Academic years &amp; terms.</p>}
        </div>

        <div className="overflow-hidden rounded-xl border border-mist">
          <table className="w-full">
            <thead className="border-b border-mist bg-paper/60">
              <tr>
                <th className={`${thCls()} hidden w-8 sm:table-cell`}>#</th>
                <th className={thCls()}>Assessment</th>
                <th className={`${thCls()} w-16 text-center sm:w-24`}>Out of</th>
                <th className={`${thCls()} w-16 text-center sm:w-24`}>Weight</th>
                <th className="w-9" />
              </tr>
            </thead>
            <tbody className="divide-y divide-mist/70">
              {items.map((it, k) => {
                const err = errors[k];
                return (
                  <tr key={it.key} className="align-top">
                    <td className="tnum hidden px-3 pt-4 text-[12px] text-soft sm:table-cell">{k + 1}</td>
                    <td className="py-2.5 pl-2.5 pr-1 sm:px-2">
                      <TextInput value={it.name} maxLength={60} placeholder="e.g. Mid exam" aria-invalid={err?.field === "name" || undefined}
                        onChange={(e) => patch(it.key, { name: e.target.value })} />
                      {(it.marks > 0 || err) && (
                        <p className={`mt-1 text-[11px] ${err ? "text-rust-700 dark:text-ember-300" : "text-soft"}`}>
                          {err ? err.msg : `${it.marks} mark${it.marks === 1 ? "" : "s"} entered · highest ${fmt1(it.top ?? 0)}`}
                        </p>
                      )}
                    </td>
                    <td className="px-1.5 py-2.5 sm:px-2">
                      <input type="text" inputMode="decimal" aria-label={`${it.name || "Assessment"} out of`} value={it.max}
                        onChange={(e) => patch(it.key, { max: cleanNum(e.target.value) })} className={numCls(err?.field === "max")} />
                    </td>
                    <td className="px-1.5 py-2.5 sm:px-2">
                      <input type="text" inputMode="decimal" aria-label={`${it.name || "Assessment"} weight`} value={it.weight} placeholder="0"
                        onChange={(e) => patch(it.key, { weight: cleanNum(e.target.value) })} className={numCls(err?.field === "weight")} />
                    </td>
                    <td className="py-2.5 pr-1 sm:pr-2">
                      <button type="button" onClick={() => void remove(it)} disabled={items.length <= 1} aria-label={`Remove ${it.name || "assessment"}`}
                        className="mt-0.5 cursor-pointer rounded-md p-2 text-soft transition hover:bg-rust-100 hover:text-rust-700 dark:hover:text-ember-300 disabled:cursor-not-allowed disabled:opacity-25">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot className="border-t border-mist bg-paper/40">
              <tr>
                <td className="hidden sm:table-cell" />
                <td colSpan={2} className="px-1.5 py-2.5 sm:px-2">
                  <Btn size="sm" variant="soft" disabled={items.length >= 20} onClick={add}><Plus className="h-3.5 w-3.5" /> Add assessment</Btn>
                </td>
                <td className={`tnum px-2 py-2.5 text-center text-[13.5px] font-bold ${weightOk ? "text-pine-700 dark:text-mint-200" : "text-rust-700 dark:text-ember-300"}`}>{fmt1(weightSum)}%</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        {!weightOk && (
          <p className="-mt-2 flex flex-wrap items-center gap-2 text-[12px] text-rust-700 dark:text-ember-300">
            Weights must add up to 100% (now {fmt1(weightSum)}%).
            <button type="button" onClick={splitEvenly} className="cursor-pointer font-semibold text-pine-700 dark:text-mint-200 underline-offset-2 hover:underline">Split evenly</button>
          </p>
        )}
        {removedMarks > 0 && <p className="-mt-2 text-[12px] text-rust-700 dark:text-ember-300">Saving deletes {removedMarks} mark{removedMarks === 1 ? "" : "s"} of the removed assessment{removedMarks === 1 ? "" : "s"}.</p>}
      </div>
    </Modal>
  );
}

/* Copy a mark sheet's assessments to other grades/subjects in the same semester. */
function CopyStructureModal({ source, all, limitTo, onClose, onDone }: {
  source: AssessmentStructure; all: AssessmentStructure[]; limitTo?: Map<string, Set<string>>; onClose: () => void; onDone: () => void;
}) {
  const { db, toast } = useApp();
  const norm = (v: string) => v.trim().toLowerCase();
  const exists = new Set(all.filter((s) => norm(s.period) === norm(source.period)).map((s) => `${s.classId}|${s.subjectId}`));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const classes = [...db.classes].filter((c) => !limitTo || limitTo.has(c.id)).sort((a, b) => a.level - b.level || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const subsOf = (cid: string) => (limitTo ? db.subjects.filter((s) => limitTo.get(cid)?.has(s.id)).map((s) => s.id) : gradeSubjectIds(db, source.yearId, cid));
  const toggle = (key: string) => setPicked((p) => { const n = new Set(p); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const sameSubject = classes.filter((c) => subsOf(c.id).includes(source.subjectId)).map((c) => `${c.id}|${source.subjectId}`).filter((k) => !exists.has(k));

  const run = async () => {
    if (picked.size === 0 || busy) return;
    setBusy(true);
    try {
      const r = await copyStructure(source.id, [...picked].map((k) => { const [class_id, subject_id] = k.split("|"); return { class_id, subject_id }; }));
      toast(`Created ${r.created} mark sheet${r.created === 1 ? "" : "s"}${r.skipped ? ` · ${r.skipped} already existed` : ""}.`);
      onDone();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't copy the mark sheet.", "warn");
    } finally { setBusy(false); }
  };

  return (
    <Modal title="Copy to other subjects" kicker={`${getSubject(db, source.subjectId)?.name} · ${source.period}`} onClose={onClose} wide
      footer={<>
        <span className="mr-auto text-[12px] text-soft">{picked.size} selected</span>
        <Btn variant="soft" onClick={onClose}>Cancel</Btn>
        <Btn variant="gold" busy={busy} disabled={picked.size === 0 || busy} onClick={() => void run()}><Check className="h-4 w-4" /> Create {picked.size || ""} mark sheet{picked.size === 1 ? "" : "s"}</Btn>
      </>}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-soft">
          Creates sheets with the same assessments ({source.items.map((i) => `${i.name} ${fmt1(i.weight)}%`).join(", ")}). Ones that already exist are skipped.
          {sameSubject.length > 0 && (
            <button type="button" className="cursor-pointer font-semibold text-pine-700 dark:text-mint-200 hover:underline" onClick={() => setPicked(new Set(sameSubject))}>
              {getSubject(db, source.subjectId)?.name} in every grade
            </button>
          )}
        </div>
        <div className="divide-y divide-mist rounded-xl border border-mist">
          {classes.map((c) => {
            const subs = subsOf(c.id);
            const open = subs.map((sid) => `${c.id}|${sid}`).filter((k) => !exists.has(k));
            const allOn = open.length > 0 && open.every((k) => picked.has(k));
            return (
              <div key={c.id} className="flex flex-col gap-2 px-3.5 py-3 sm:flex-row sm:items-start">
                <div className="flex w-36 shrink-0 items-center justify-between gap-2 sm:block">
                  <p className="text-[13px] font-semibold text-ink">{c.name}</p>
                  {open.length > 0 && (
                    <button type="button" className="cursor-pointer text-[11.5px] font-semibold text-pine-700 dark:text-mint-200 hover:underline"
                      onClick={() => setPicked((p) => { const n = new Set(p); for (const k of open) { if (allOn) n.delete(k); else n.add(k); } return n; })}>
                      {allOn ? "Clear" : "All"}
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {subs.map((sid) => {
                    const key = `${c.id}|${sid}`;
                    const has = exists.has(key);
                    const on = picked.has(key);
                    return (
                      <button key={sid} type="button" disabled={has} onClick={() => toggle(key)} title={has ? "Already has a mark sheet" : undefined}
                        className={`cursor-pointer rounded-full border px-2.5 py-1 text-[12px] font-medium transition disabled:cursor-default ${has ? "border-transparent bg-paper text-soft/60 line-through" : on ? "border-pine-600 bg-pine-600 text-white" : "border-mist bg-card text-ink hover:border-pine-400"}`}>
                        {getSubject(db, sid)?.name ?? sid}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}

/* =========================================================================
   CLASSES, SECTIONS & SUBJECTS
   Admin: full CRUD. Teacher/student/guardian: scoped read-only view of the
   classes they teach / are enrolled in, with subjects & teachers shown.
   ========================================================================= */
/* ================= academic years & terms (admin/superadmin, gated by academics.manage_years) ================= */
export function GradeConfigurationPage({ embedded }: { embedded?: boolean } = {}) {
  const { db, currentUser, update, toast, yearId, setYear } = useApp();
  const prevYear = (() => {
    const cur = getYear(db, yearId);
    return db.years.filter((y) => cur && y.start < cur.start).sort((a, b) => b.start.localeCompare(a.start))[0];
  })();
  const prevBands = useGradeBands(prevYear?.id);
  const loaded = true;
  const canManage = hasPermission(db, currentUser, "academics.manage_years");
  const selectedYear = getYear(db, yearId);
  const [rows, setRows] = useState<DB["grading"]>([]);

  useEffect(() => {
    setRows((db.grading ?? []).map((g) => ({ ...g })));
  }, [yearId, db.grading]);

  if (!canManage) return <AccessDenied required="academics.manage_years" reason="Only authorized academic administrators can configure grading." />;

  const save = async () => {
    if (!selectedYear) return;
    const normalized = rows
      .map((g, i) => ({ ...g, yearId: selectedYear.id, id: g.id ?? uid() , min: Number(g.min), max: Number(g.max), grade: g.grade.trim(), remark: g.remark?.trim() ?? "" }))
      .sort((a, b) => b.min - a.min);
    for (let i = 0; i < normalized.length; i++) {
      const g = normalized[i];
      if (!g.grade) { toast("Every grade needs a grade label.", "warn"); return; }
      if (!Number.isFinite(g.min) || !Number.isFinite(g.max) || g.min < 0 || g.max > 100 || g.min > g.max) {
        toast(`Invalid range for ${g.grade}. Use 0–100 and make minimum no greater than maximum.`, "warn"); return;
      }
      for (let j = i + 1; j < normalized.length; j++) {
        const h = normalized[j];
        if (g.min <= h.max && g.max >= h.min) { toast(`${g.grade} overlaps ${h.grade}. Grade ranges cannot overlap.`, "warn"); return; }
      }
    }
    const errors = await update((d) => {
      d.grading = normalized;
      pushAudit(d, currentUser, "grading.update", selectedYear.name, `${normalized.length} grade bands configured`);
    });
    if (errors.length) toast(errors[0], "warn"); else toast("Grade configuration saved.");
  };

  const toggleVisibility = async (show: boolean) => {
    if (!selectedYear) return;
    const errors = await update((d) => {
      const y = d.years.find((x) => x.id === selectedYear.id);
      if (y) y.showGrade = show;
      pushAudit(d, currentUser, "grading.visibility", selectedYear.name, show ? "Grade column enabled" : "Grade column disabled");
    });
    if (errors.length) toast(errors[0], "warn"); else toast(show ? "Grade column enabled." : "Grade column hidden from results.");
  };

  const add = () => setRows((r) => [...r, { id: uid(), yearId: selectedYear?.id, min: 0, max: 49.99, grade: "F", remark: "Needs improvement" }]);
  const remove = (id?: string) => setRows((r) => r.filter((g) => g.id !== id));
  const updateRow = (id: string | undefined, patch: Partial<DB["grading"][number]>) => setRows((r) => r.map((g) => g.id === id ? { ...g, ...patch } : g));

  const copyPrev = () => setRows((prevBands.data ?? []).map((g) => ({ id: uid(), yearId: selectedYear?.id, min: Number(g.min), max: Number(g.max), grade: g.grade, remark: g.remark ?? "" })));

  return <div className={embedded ? "" : "mx-auto max-w-5xl"}>
    {!embedded && <PageHead kicker="Academics" title="Grade configuration" sub="Define percentage ranges for each academic year and decide whether Grade appears on results and report cards.">
      <Btn variant="gold" onClick={save} disabled={!loaded || !selectedYear}><Save className="h-4 w-4" /> Save configuration</Btn>
    </PageHead>}
    {embedded && <p className="mb-3 text-[12.5px] text-soft">The percentage ranges for each grade, per academic year, and whether Grade appears on results and report cards.</p>}

    {rows.length === 0 && prevYear && (prevBands.data?.length ?? 0) > 0 && (
      <Panel className="anim-rise mb-4 flex flex-wrap items-center gap-3 px-4 py-3">
        <Copy className="h-4 w-4 shrink-0 text-pine-700 dark:text-mint-200" />
        <p className="min-w-0 flex-1 text-[13px] text-ink">This year has no grade bands yet. {prevYear.name} had {prevBands.data!.length}.</p>
        <Btn size="sm" variant="gold" onClick={copyPrev}>Copy from {prevYear.name}</Btn>
      </Panel>
    )}

    <Panel className="mb-4 p-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <Field label="Academic year" className="min-w-[220px]">
          <Select value={yearId} onChange={(e) => setYear(e.target.value)}>
            {db.years.slice().sort((a,b) => b.start.localeCompare(a.start)).map((y) => <option key={y.id} value={y.id}>{fmtYear(y)}</option>)}
          </Select>
        </Field>
        <div className="flex items-center gap-3 rounded-xl border border-mist bg-paper px-3 py-2">
          <div><p className="text-[12px] font-bold text-ink">Show Grade in results</p><p className="text-[11px] text-soft">Hide it when this school year uses percentage-only results.</p></div>
          <button type="button" disabled={!canManage} onClick={() => toggleVisibility(!(selectedYear?.showGrade !== false))} className={`relative h-6 w-11 rounded-full transition disabled:cursor-not-allowed disabled:opacity-50 ${selectedYear?.showGrade !== false ? "bg-pine-600" : "bg-mist"}`} aria-label="Toggle Grade column" aria-pressed={selectedYear?.showGrade !== false}>
            <span className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow transition ${selectedYear?.showGrade !== false ? "left-6" : "left-1"}`} />
          </button>
        </div>
      </div>
    </Panel>

    <Panel className="p-0 overflow-hidden">
      <div className="flex items-center justify-between border-b border-mist px-4 py-3">
        <div><p className="font-display text-[15px] font-bold text-ink">Percentage → Grade bands</p><p className="text-[11px] text-soft">Ranges are inclusive. Overlapping ranges are blocked by the database.</p></div>
        <Btn size="sm" variant="soft" onClick={add}><Plus className="h-3.5 w-3.5" /> Add grade</Btn>
      </div>
      {!loaded ? <div className="p-6"><SkeletonTable bare rows={5} cols={3} /></div> : rows.length === 0 ? <EmptyState icon={<Settings2 className="h-5 w-5" />} title="No grade bands configured" body="Add your first percentage range for this academic year." action={<Btn variant="gold" onClick={add}><Plus className="h-4 w-4" /> Add grade</Btn>} /> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left">
            <thead className="border-b border-mist bg-paper/60"><tr><th className={thCls()}>Min %</th><th className={thCls()}>Max %</th><th className={thCls()}>Grade</th><th className={thCls()}>Remark</th><th className={thCls()}></th></tr></thead>
            <tbody>{rows.map((g) => <tr key={g.id} className="border-b border-mist/70 last:border-0">
              <td className={tdCls()}><TextInput type="number" min="0" max="100" step="0.01" value={g.min} onChange={(e) => updateRow(g.id, { min: Number(e.target.value) })} /></td>
              <td className={tdCls()}><TextInput type="number" min="0" max="100" step="0.01" value={g.max} onChange={(e) => updateRow(g.id, { max: Number(e.target.value) })} /></td>
              <td className={tdCls()}><TextInput value={g.grade} onChange={(e) => updateRow(g.id, { grade: e.target.value })} placeholder="A+" /></td>
              <td className={tdCls()}><TextInput value={g.remark} onChange={(e) => updateRow(g.id, { remark: e.target.value })} placeholder="Outstanding" /></td>
              <td className={tdCls()}><button onClick={() => remove(g.id)} className="cursor-pointer rounded-lg p-2 text-soft hover:bg-rust-100 hover:text-rust-600 dark:hover:text-ember-400"><Trash2 className="h-4 w-4" /></button></td>
            </tr>)}</tbody>
          </table>
        </div>
      )}
      <div className="flex justify-end border-t border-mist px-4 py-3"><Btn variant="gold" onClick={save} disabled={!loaded || !selectedYear}><Save className="h-4 w-4" /> Save configuration</Btn></div>
    </Panel>
  </div>;
}

export function AcademicYearsPage() {
  const { db, currentUser, update, toast, setYear } = useApp();
  useLazyGroups(["academics", "homework"]);
  const loc = useLocation();
  const [yTab, setYTab] = useState<"years" | "grading">(() => new URLSearchParams(loc.search).get("tab") === "grading" ? "grading" : "years");
  const yearTabs = <div className="mb-4"><Tabs tabs={[{ id: "years", label: "Years & terms", icon: <CalendarRange className="h-3.5 w-3.5" /> }, { id: "grading", label: "Grading", icon: <Settings2 className="h-3.5 w-3.5" /> }]} active={yTab} onChange={(id) => setYTab(id as "years" | "grading")} /></div>;
  const canManage = hasPermission(db, currentUser, "academics.manage_years");
  const [editYear, setEditYear] = useState<AcademicYear | "new" | null>(null);
  const [editTerm, setEditTerm] = useState<{ yearId: string; term: Term | "new" } | null>(null);
  const [confirmDeleteYear, setConfirmDeleteYear] = useState<AcademicYear | null>(null);
  const [confirmDeleteTerm, setConfirmDeleteTerm] = useState<Term | null>(null);

  if (!canManage) {
    return <AccessDenied required="academics.manage_years" reason="Only Admins and the Super Admin can manage academic years & terms by default. Ask them to grant it to your role in Roles & permissions if you need it." />;
  }

  if (yTab === "grading") {
    return (
      <div className="mx-auto max-w-5xl">
        <PageHead kicker="Academics" title="Academic years" sub="The school calendar, and how percentages turn into grades." />
        {yearTabs}
        <GradeConfigurationPage embedded />
      </div>
    );
  }

  const yearInUse = (y: AcademicYear) =>
    db.students.some((s) => s.enrollment?.yearId === y.id) || db.structures.some((st) => st.yearId === y.id) || db.homework.some((h) => h.yearId === y.id);

  const setActiveYear = async (y: AcademicYear) => {
    const errors = await update((d) => {
      d.years.forEach((x) => { x.active = x.id === y.id; });
      pushAudit(d, currentUser, "year.activate", y.name, "Set as the active academic year");
    });
    if (errors.length) {
      toast(errors[0], "warn");
      return;
    }
    // Selecting a year and making it active are separate concepts, but after
    // activation the admin should immediately be looking at that same year.
    setYear(y.id);
    toast(`${y.name} is now the active academic year.`);
  };

  const removeYear = (y: AcademicYear) => {
    if (y.active) { toast("Set a different year as active before deleting this one.", "warn"); return; }
    if (yearInUse(y)) { toast("This year has enrollment, assessment structures or homework tied to it — remove those first.", "warn"); return; }
    update((d) => {
      d.years = d.years.filter((x) => x.id !== y.id);
      d.terms = d.terms.filter((t) => t.yearId !== y.id);
      pushAudit(d, currentUser, "year.delete", y.name);
    });
    toast("Academic year deleted.");
    setConfirmDeleteYear(null);
  };


  const years = [...db.years].sort((a, b) => b.start.localeCompare(a.start));

  return (
    <div className="mx-auto max-w-4xl">
      <PageHead kicker="Academics" title="Academic years & terms" sub="The academic calendar everything else — enrollment, assessment periods, homework — is dated against.">
        <Btn variant="gold" onClick={() => setEditYear("new")}><Plus className="h-4 w-4" /> New academic year</Btn>
      </PageHead>
      {yearTabs}

      {years.length === 0 ? (
        <Panel className="anim-rise"><EmptyState icon={<CalendarRange className="h-5 w-5" />} title="No academic years yet" body="Create one to start enrolling students and scheduling terms." /></Panel>
      ) : (
        <div className="space-y-4">
          {years.map((y) => {
            const terms = db.terms.filter((t) => t.yearId === y.id).sort((a, b) => a.seq - b.seq);
            return (
              <Panel key={y.id} className="anim-rise p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="flex items-center gap-2 font-display text-[16px] font-bold text-ink">
                      {fmtYear(y)}
                      {y.active && <Chip tone="pine"><CheckCircle2 className="h-3 w-3" /> Active</Chip>}
                    </p>
                    <p className="text-[11.5px] text-soft">{fmtDate(y.start)} — {fmtDate(y.end)}</p>
                  </div>
                  <span className="flex flex-wrap items-center gap-1.5">
                    {!y.active && <Btn size="sm" variant="soft" onClick={() => setActiveYear(y)}><CheckCircle2 className="h-3.5 w-3.5" /> Set active</Btn>}
                    <button onClick={() => setEditYear(y)} className="cursor-pointer rounded p-1.5 text-soft hover:bg-pine-100 hover:text-pine-700 dark:hover:text-mint-200"><Pencil className="h-3.5 w-3.5" /></button>
                    <button onClick={() => setConfirmDeleteYear(y)} className="cursor-pointer rounded p-1.5 text-soft hover:bg-rust-100 hover:text-rust-600 dark:hover:text-ember-400"><Trash2 className="h-3.5 w-3.5" /></button>
                  </span>
                </div>

                <div className="mt-3 border-t border-mist pt-3">
                  <div className="mb-2 flex items-center justify-between">
                    <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-soft">Terms / semesters</p>
                    <button onClick={() => setEditTerm({ yearId: y.id, term: "new" })} className="flex cursor-pointer items-center gap-1 text-[11.5px] font-semibold text-pine-700 dark:text-mint-200 hover:text-pine-800 dark:hover:text-mint-100">
                      <Plus className="h-3.5 w-3.5" /> Add term
                    </button>
                  </div>
                  {terms.length === 0 ? (
                    <p className="text-[12px] text-soft">No terms defined for this year yet.</p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {terms.map((t) => (
                        <span key={t.id} className="flex items-center gap-1.5 rounded-lg border border-mist bg-card py-1 pl-2.5 pr-1.5 text-[12px] font-semibold text-ink">
                          {t.name}
                          <button onClick={() => setEditTerm({ yearId: y.id, term: t })} className="cursor-pointer rounded p-0.5 text-soft hover:bg-pine-100 hover:text-pine-700 dark:hover:text-mint-200"><Pencil className="h-3 w-3" /></button>
                          <button onClick={() => setConfirmDeleteTerm(t)} className="cursor-pointer rounded p-0.5 text-soft hover:bg-rust-100 hover:text-rust-600 dark:hover:text-ember-400"><Trash2 className="h-3 w-3" /></button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </Panel>
            );
          })}
        </div>
      )}

      {editYear && <YearModal existing={editYear === "new" ? null : editYear} onClose={() => setEditYear(null)} />}
      {editTerm && <TermModal yearId={editTerm.yearId} existing={editTerm.term === "new" ? null : editTerm.term} onClose={() => setEditTerm(null)} />}

      {confirmDeleteYear && (
        <Modal title="Delete academic year?" kicker={confirmDeleteYear.name} onClose={() => setConfirmDeleteYear(null)}
          footer={<><Btn variant="soft" onClick={() => setConfirmDeleteYear(null)}>Cancel</Btn><Btn variant="danger" onClick={() => removeYear(confirmDeleteYear)}><Trash2 className="h-4 w-4" /> Delete</Btn></>}>
          <p className="text-[13px] text-soft">This also removes its terms. This can't be undone.</p>
        </Modal>
      )}
      {confirmDeleteTerm && <DeleteWithHistory kind="term" id={confirmDeleteTerm.id} title={confirmDeleteTerm.name} onClose={() => setConfirmDeleteTerm(null)} />}
    </div>
  );
}

function YearModal({ existing, onClose }: { existing: AcademicYear | null; onClose: () => void }) {
  const { toast, db, currentUser, update } = useApp();
  const [name, setName] = useState(existing?.name ?? "");
  const [start, setStart] = useState(existing?.start ?? todayISO());
  const [end, setEnd] = useState(existing?.end ?? todayISO());
  const [makeActive, setMakeActive] = useState(existing?.active ?? db.years.length === 0);

  const save = async () => {
    if (!name.trim()) { toast("Give the academic year a name, e.g. 2027/28.", "warn"); return; }
    if (!start || !end || end <= start) { toast("End date must be after the start date.", "warn"); return; }
    const errors = await update((d) => {
      if (makeActive) d.years.forEach((y) => { y.active = false; });
      if (existing) {
        const y = d.years.find((x) => x.id === existing.id)!;
        y.name = name.trim(); y.start = start; y.end = end; y.active = makeActive || y.active;
        pushAudit(d, currentUser, "year.update", name.trim());
      } else {
        d.years.push({ id: uid(), name: name.trim(), start, end, active: makeActive, showGrade: true });
        pushAudit(d, currentUser, "year.create", name.trim());
      }
    });
    if (errors.length) { toast(describeSyncErrors(errors), "warn"); return; }
    toast(existing ? "Academic year updated." : "Academic year created.");
    onClose();
  };

  return (
    <Modal title={existing ? `Edit ${existing.name}` : "New academic year"} kicker="Academic calendar" onClose={onClose}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant="gold" onClick={save}><Save className="h-4 w-4" /> Save</Btn></>}>
      <div className="space-y-3">
        <Field label="Name" required><TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. 2027/28" /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Start date" required><TextInput type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label="End date" required><TextInput type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-[12.5px] font-semibold text-ink">
          <input type="checkbox" checked={makeActive} onChange={(e) => setMakeActive(e.target.checked)} className={checkboxCls} />
          Make this the active academic year
        </label>
        {makeActive && <p className="text-[11.5px] text-soft">This deactivates whichever year is currently active.</p>}
      </div>
    </Modal>
  );
}

function TermModal({ yearId, existing, onClose }: { yearId: string; existing: Term | null; onClose: () => void }) {
  const { toast, db, currentUser, update } = useApp();
  const [name, setName] = useState(existing?.name ?? "");
  const [seq, setSeq] = useState(existing?.seq ?? (db.terms.filter((t) => t.yearId === yearId).length + 1));

  const save = async () => {
    if (!name.trim()) { toast("Give the term a name, e.g. Semester 1.", "warn"); return; }
    const dup = db.terms.some((t) => t.yearId === yearId && t.id !== existing?.id && t.name.trim().toLowerCase() === name.trim().toLowerCase());
    if (dup) { toast("This year already has a term with that name.", "warn"); return; }
    const errors = await update((d) => {
      if (existing) {
        const t = d.terms.find((x) => x.id === existing.id)!;
        t.name = name.trim(); t.seq = seq;
        pushAudit(d, currentUser, "term.update", name.trim());
      } else {
        d.terms.push({ id: uid(), yearId, name: name.trim(), seq });
        pushAudit(d, currentUser, "term.create", name.trim());
      }
    });
    if (errors.length) { toast(describeSyncErrors(errors), "warn"); return; }
    toast(existing ? "Term updated." : "Term added.");
    onClose();
  };

  return (
    <Modal title={existing ? `Edit ${existing.name}` : "Add term"} kicker={getYear(db, yearId)?.name ?? ""} onClose={onClose}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant="gold" onClick={save}><Save className="h-4 w-4" /> Save</Btn></>}>
      <div className="grid gap-3 sm:grid-cols-[1fr_100px]">
        <Field label="Name" required><TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Semester 1" /></Field>
        <Field label="Order" hint="display order"><TextInput type="number" min={1} value={seq} onChange={(e) => setSeq(Number(e.target.value) || 1)} /></Field>
      </div>
    </Modal>
  );
}

/* ================= classes & subjects ================= */
export function ClassesPage({ scoped }: { scoped?: boolean } = {}) {
  const { db, currentUser, update, toast } = useApp();
  useLazyGroups(["academics", "timetable"]);
  const role = currentUser?.role ?? "admin";
  const canManage = !scoped && hasPermission(db, currentUser, "academics.manage");
  const [tab, setTab] = useState<"classes" | "subjects">("classes");
  const [editClass, setEditClass] = useState<SchoolClass | "new" | null>(null);
  const [editSubject, setEditSubject] = useState<Subject | "new" | null>(null);
  const [confirmDeleteClass, setConfirmDeleteClass] = useState<SchoolClass | null>(null);
  const [confirmDeleteSubject, setConfirmDeleteSubject] = useState<Subject | null>(null);
  const [openClass, setOpenClass] = useState<string | null>(null);
  const [subjQ, setSubjQ] = useState("");
  const [asgModal, setAsgModal] = useState<AsgModalState | null>(null);
  const [subjectsFor, setSubjectsFor] = useState<string | null>(null);
  const [showAllSubj, setShowAllSubj] = useState(false);
  const [weekly, setWeekly] = useState<Record<string, string>>({});
  const [savingWeekly, setSavingWeekly] = useState(false);
  const classSubjects = useClassSubjects(!scoped);
  const secCounts = useSectionStudentCounts(!scoped);
  const qc = useQueryClient();
  const nav = useNavigate();
  const confirm = useConfirm();
  const { yearId } = useApp();

  /* -------- scoped (read-only) view for teacher / student / guardian -------- */
  if (scoped) {
    let pairs: { classId: string; sectionId: string; subjectIds: string[] }[] = [];
    if (role === "teacher") pairs = teacherPairs(db, currentUser);
    else if (role === "student") {
      const s = studentOf(db, currentUser);
      if (s?.enrollment) pairs = [{ classId: s.enrollment.classId, sectionId: s.enrollment.sectionId, subjectIds: db.assignments.filter((a) => a.classId === s.enrollment!.classId && a.sectionId === s.enrollment!.sectionId).map((a) => a.subjectId) }];
    } else if (role === "guardian") {
      pairs = childrenOf(db, currentUser).filter((c) => c.enrollment).map((c) => ({
        classId: c.enrollment!.classId, sectionId: c.enrollment!.sectionId,
        subjectIds: db.assignments.filter((a) => a.classId === c.enrollment!.classId && a.sectionId === c.enrollment!.sectionId).map((a) => a.subjectId),
      }));
    }

    return (
      <div className="mx-auto max-w-5xl">
        <PageHead kicker="Academics" title="My classes" sub="Subjects and the teacher for each, in your current placement." />
        {pairs.length === 0 ? (
          <Panel className="anim-rise"><EmptyState icon={<Layers className="h-5 w-5" />} title="No classes yet" body="Once enrollment or an assignment is set up, it will appear here." /></Panel>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            {pairs.map((p, idx) => (
              <Panel key={idx} className="anim-rise p-4">
                <p className="font-display text-[15px] font-bold text-ink">{sectionLabel(db, p.classId, p.sectionId)}</p>
                <div className="mt-3 space-y-1.5">
                  {[...new Set(p.subjectIds)].map((sid) => {
                    const subj = getSubject(db, sid);
                    const t = teacherFor(db, db.years.find((y) => y.active)?.id ?? "", p.classId, p.sectionId, sid);
                    return (
                      <div key={sid} className="flex items-center justify-between rounded-md bg-paper px-2.5 py-1.5">
                        <span className="flex items-center gap-2 text-[12.5px] font-semibold text-ink">
                          <span className="h-2 w-2 rounded-full" style={{ background: subj?.color }} /> {subj?.name}
                        </span>
                        <span className="text-[11.5px] text-soft">{t?.name ?? "Unassigned"}</span>
                      </div>
                    );
                  })}
                  {p.subjectIds.length === 0 && <p className="text-[12px] text-soft">No subjects assigned yet.</p>}
                </div>
              </Panel>
            ))}
          </div>
        )}
      </div>
    );
  }

  /* -------- admin: manage -------- */
  if (!hasPermission(db, currentUser, "academics.view")) {
    return <AccessDenied required="academics.view" reason="You don't have permission to view academic structure." />;
  }

  const classes = [...db.classes].sort(byLevel);
  const asg = db.assignments.filter((a) => a.yearId === yearId);
  const bySlot = new Map<string, Assignment>();
  for (const a of asg) bySlot.set(asgKey(a), a);
  const curriculum = new Map<string, Set<string>>();
  const weeklyOf = new Map<string, number | null | undefined>();
  for (const r of classSubjects.data ?? []) {
    curriculum.set(r.class_id, (curriculum.get(r.class_id) ?? new Set()).add(r.subject_id));
    weeklyOf.set(`${r.class_id}|${r.subject_id}`, r.weekly);
  }
  const coverage = new Map<string, ClassCoverage>();
  for (const c of db.classes) {
    const list = curriculum.get(c.id);
    const expected = db.subjects.filter((x) => list?.has(x.id)).map((x) => x.id);
    let filled = 0, fullSections = 0;
    for (const sec of c.sections) {
      const k = expected.filter((sub) => bySlot.has(asgKey({ classId: c.id, sectionId: sec.id, subjectId: sub }))).length;
      filled += k;
      if (expected.length > 0 && k === expected.length) fullSections++;
    }
    const slots = expected.length * c.sections.length;
    coverage.set(c.id, { expected, listed: expected.length > 0, gaps: slots - filled, filled, slots, fullSections });
  }
  const secCount = (cId: string, sId: string) => Number(secCounts.data?.find((r) => r.class_id === cId && r.section_id === sId)?.count ?? 0);
  const studentCount = (c: SchoolClass) => c.sections.reduce((t, sec) => t + secCount(c.id, sec.id), 0);
  const cur = openClass ? getClass(db, openClass) : undefined;
  const subjUse = (sid: string) => ({
    grades: db.classes.filter((c) => curriculum.get(c.id)?.has(sid)).length,
    teachers: new Set(asg.filter((a) => a.subjectId === sid).map((a) => a.teacherId)).size,
    inUse: db.assignments.some((a) => a.subjectId === sid) || db.structures.some((st) => st.subjectId === sid) || db.timetable.some((t) => t.subjectId === sid),
  });
  const removeAsg = async (a: Assignment) => {
    const ok = await confirm({
      title: "Remove this assignment?",
      body: `${getTeacher(db, a.teacherId)?.name ?? "The teacher"} will immediately lose access to the students of ${sectionShort(db, a.classId, a.sectionId)} for ${getSubject(db, a.subjectId)?.name ?? "this subject"}.`,
      confirmLabel: "Remove", variant: "danger",
    });
    if (!ok) return;
    setAsgModal(null);
    const errors = await update((d) => {
      d.assignments = d.assignments.filter((x) => x.id !== a.id);
      pushAudit(d, currentUser, "assignment.delete", `${getSubject(db, a.subjectId)?.name ?? "Subject"} · ${sectionShort(db, a.classId, a.sectionId)}`);
    });
    toast(errors.length ? `Couldn't remove it: ${errors[0]}` : "Assignment removed.", errors.length ? "warn" : undefined);
  };
  const openCls = (id: string) => { setOpenClass(id); setWeekly({}); setShowAllSubj(false); };
  const weeklyDirty = Object.keys(weekly).length > 0;
  const saveWeekly = async () => {
    if (!cur) return;
    setSavingWeekly(true);
    try {
      const items = Object.entries(weekly).map(([sid, v]) => ({ class_id: cur.id, subject_id: sid, weekly: Math.max(0, Math.min(30, Number(v) || 0)) }));
      await setWeeklyLessons(items);
      await qc.invalidateQueries({ queryKey: ["class-subjects"] });
      setWeekly({});
      toast("Weekly lessons saved.");
    } catch (e) { toast(e instanceof Error ? e.message : "Couldn't save weekly lessons.", "warn"); }
    finally { setSavingWeekly(false); }
  };

  /* ----- one class opened ----- */
  if (tab === "classes" && cur) {
    const st = coverage.get(cur.id);
    const expected = st?.expected ?? [];
    const totalWeekly = expected.reduce((t, sid) => t + (Number(weekly[sid] ?? weeklyOf.get(`${cur.id}|${sid}`) ?? 0) || 0), 0);
    return (
      <div className="mx-auto max-w-6xl">
        <button type="button" onClick={() => setOpenClass(null)} className="mb-2 cursor-pointer text-[12.5px] font-bold text-pine-700 hover:text-pine-900 dark:text-mint-200 dark:hover:text-mint-50">← All classes</button>
        <PageHead kicker={`Level ${cur.level}`} title={cur.name} sub={`${cur.sections.length} section${cur.sections.length === 1 ? "" : "s"} · ${studentCount(cur)} students · ${expected.length} subjects`}>
          <Btn variant="soft" onClick={() => nav("/admin/timetable")}><CalendarRange className="h-4 w-4" /> Timetable</Btn>
          <Btn variant="soft" onClick={() => nav("/admin/marks")}><ClipboardList className="h-4 w-4" /> Mark entry</Btn>
          {canManage && <Btn variant="soft" onClick={() => setEditClass(cur)}><Pencil className="h-4 w-4" /> Edit class</Btn>}
          {canManage && <Btn variant="soft" onClick={() => setConfirmDeleteClass(cur)}><Trash2 className="h-4 w-4" /> Delete</Btn>}
        </PageHead>

        <div className="mb-4 flex flex-wrap gap-2">
          {cur.sections.map((sec) => (
            <Panel key={sec.id} className="anim-rise px-4 py-2.5">
              <p className="text-[13.5px] font-bold text-ink">Section {sec.name}</p>
              <p className="text-[12px] text-soft">{secCounts.isPending ? "…" : `${secCount(cur.id, sec.id)} students`}</p>
            </Panel>
          ))}
          {cur.sections.length === 0 && <p className="text-[13px] text-soft">No sections yet. Use Edit class to add one.</p>}
        </div>

        <Panel className="anim-rise mb-4 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-mist bg-paper/50 px-4 py-3">
            <div>
              <p className="font-display text-[15px] font-bold text-ink">Subjects and weekly lessons</p>
              <p className="text-[12px] text-soft">{!expected.length ? "Choose which subjects this grade takes." : totalWeekly ? `${totalWeekly} lessons a week in total. The timetable generator uses these numbers.` : "Type how many lessons each subject gets per week. The timetable generator uses these numbers."}</p>
            </div>
            {canManage && (
              <span className="flex gap-2">
                {weeklyDirty && <Btn size="sm" variant="soft" onClick={() => setWeekly({})}>Undo</Btn>}
                {weeklyDirty && <Btn size="sm" variant="gold" busy={savingWeekly} onClick={() => void saveWeekly()}><Save className="h-3.5 w-3.5" /> Save</Btn>}
                <Btn size="sm" variant={expected.length ? "soft" : "gold"} onClick={() => setSubjectsFor(cur.id)}><BookOpen className="h-3.5 w-3.5" /> Choose subjects</Btn>
              </span>
            )}
          </div>
          {expected.length > 0 && (
            <div className="grid gap-1.5 p-3 sm:grid-cols-2 lg:grid-cols-3">
              {expected.map((sid) => {
                const subj = getSubject(db, sid);
                const saved = weeklyOf.get(`${cur.id}|${sid}`);
                return (
                  <div key={sid} className="flex items-center gap-2.5 rounded-lg border border-mist px-3 py-1.5">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: subj?.color }} />
                    <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink">{subj?.name}</span>
                    {canManage
                      ? <TextInput type="number" min={0} max={30} aria-label={`${subj?.name} lessons per week`} className="h-8 w-16 text-center"
                          value={weekly[sid] ?? (saved ?? "")} placeholder="—" onChange={(e) => setWeekly((w) => ({ ...w, [sid]: e.target.value }))} />
                      : <span className="text-[12.5px] font-bold text-ink">{saved ?? "—"}</span>}
                    <span className="w-10 text-[11px] text-soft">/ week</span>
                  </div>
                );
              })}
            </div>
          )}
        </Panel>

        {canManage && cur.sections.length > 0 && (
          <CoverageBoard single db={db} classes={[cur]} classId={cur.id} setClassId={() => {}} coverage={coverage} bySlot={bySlot}
            showAll={showAllSubj} setShowAll={setShowAllSubj} onOpen={setAsgModal} onEditSubjects={setSubjectsFor} loading={classSubjects.isPending} />
        )}

        {editClass && <ClassModal existing={editClass === "new" ? undefined : editClass} onClose={() => setEditClass(null)} />}
        {confirmDeleteClass && <DeleteWithHistory kind="class" id={confirmDeleteClass.id} title={confirmDeleteClass.name} onClose={() => { setConfirmDeleteClass(null); if (!getClass(db, cur.id)) setOpenClass(null); }} />}
        {subjectsFor && <ClassSubjectsModal classId={subjectsFor} selected={curriculum.get(subjectsFor) ?? new Set()} asg={asg} onClose={() => setSubjectsFor(null)} />}
        {asgModal && (asgModal.existing
          ? <AssignmentModal existing={asgModal.existing} curriculum={curriculum} asg={asg} onClose={() => setAsgModal(null)} onRemove={removeAsg} />
          : <NewAssignmentsModal prefill={asgModal.prefill} curriculum={curriculum} asg={asg} onClose={() => setAsgModal(null)} />)}
      </div>
    );
  }

  const sq = subjQ.trim().toLowerCase();
  const shownSubjects = db.subjects.filter((x) => !sq || x.name.toLowerCase().includes(sq) || x.code.toLowerCase().includes(sq));

  return (
    <div className="mx-auto max-w-5xl">
      <PageHead kicker="Academics" title="Classes & sections" sub="The structure everything else (timetable, assignments, enrollment) is built on.">
        {canManage && tab === "classes" && <Btn variant="gold" onClick={() => setEditClass("new")}><Plus className="h-4 w-4" /> New class</Btn>}
        {canManage && tab === "subjects" && <Btn variant="gold" onClick={() => setEditSubject("new")}><Plus className="h-4 w-4" /> New subject</Btn>}
      </PageHead>

      <div className="mb-4"><Tabs tabs={[{ id: "classes", label: "Classes & sections", icon: <Layers className="h-3.5 w-3.5" /> }, { id: "subjects", label: "Subjects", icon: <BookOpen className="h-3.5 w-3.5" /> }]} active={tab} onChange={(id) => setTab(id as any)} /></div>

      {tab === "classes" && (
        classes.length === 0
          ? <Panel className="anim-rise"><EmptyState icon={<Layers className="h-5 w-5" />} title="No classes yet" body="Create the first class to start building the academic structure." action={canManage ? <Btn variant="gold" onClick={() => setEditClass("new")}><Plus className="h-4 w-4" /> New class</Btn> : undefined} /></Panel>
          : (
            <Panel className="anim-rise overflow-hidden">
              <ul className="divide-y divide-mist/70">
                {classes.map((c) => {
                  const st = coverage.get(c.id);
                  return (
                    <li key={c.id} onClick={() => openCls(c.id)} className="flex cursor-pointer flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-3 transition-colors hover:bg-pine-50/60 sm:px-5">
                      <div className="min-w-0 flex-1 basis-48">
                        <p className="font-display text-[15px] font-bold text-ink">{c.name}</p>
                        <p className="text-[12px] text-soft">
                          Level {c.level} · {c.sections.length ? `Sections ${c.sections.map((x) => x.name).join(", ")}` : "no sections"} · {studentCount(c)} students
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {classSubjects.isPending ? null
                          : !st?.listed ? (c.sections.length > 0 && <Chip tone="gold">No subjects chosen</Chip>)
                          : <>
                              <Chip tone="steel">{st.expected.length} subjects</Chip>
                              {st.gaps > 0 ? <Chip tone="gold">{st.gaps} need a teacher</Chip> : <Chip tone="pine">Fully staffed</Chip>}
                            </>}
                        <ChevronRight className="h-4 w-4 text-soft" />
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Panel>
          )
      )}

      {tab === "subjects" && (
        <>
          <div className="relative mb-3 max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
            <TextInput className="pl-9" value={subjQ} onChange={(e) => setSubjQ(e.target.value)} placeholder="Search subject or code" />
          </div>
          <Panel className="anim-rise overflow-hidden">
            <ul className="divide-y divide-mist/70">
              {shownSubjects.map((x) => {
                const u = subjUse(x.id);
                return (
                  <li key={x.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-2.5 sm:px-5">
                    <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: x.color }} />
                    <div className="min-w-0 flex-1 basis-40">
                      <p className="text-[14px] font-bold text-ink">{x.name} <span className="ml-1 text-[11.5px] font-semibold text-soft">{x.code}</span></p>
                      <p className="text-[12px] text-soft">
                        {u.grades || u.teachers ? `Taught in ${u.grades} grade${u.grades === 1 ? "" : "s"} · ${u.teachers} teacher${u.teachers === 1 ? "" : "s"}` : u.inUse ? "Used in past records" : "Not used yet"}
                      </p>
                    </div>
                    {canManage && (
                      <span className="flex gap-1.5">
                        <Btn size="sm" variant="soft" onClick={() => setEditSubject(x)}><Pencil className="h-3.5 w-3.5" /> Edit</Btn>
                        <Btn size="sm" variant="soft" aria-label={`Delete ${x.name}`} onClick={() => setConfirmDeleteSubject(x)}><Trash2 className="h-3.5 w-3.5" /></Btn>
                      </span>
                    )}
                  </li>
                );
              })}
              {shownSubjects.length === 0 && <li><EmptyState icon={<BookOpen className="h-5 w-5" />} title={sq ? "No subjects match" : "No subjects yet"} body={sq ? "Try a different search." : "Add the subjects your school teaches."} /></li>}
            </ul>
          </Panel>
        </>
      )}

      {editClass && <ClassModal existing={editClass === "new" ? undefined : editClass} onClose={() => setEditClass(null)} />}
      {editSubject && <SubjectModal existing={editSubject === "new" ? undefined : editSubject} onClose={() => setEditSubject(null)} />}

      {confirmDeleteClass && <DeleteWithHistory kind="class" id={confirmDeleteClass.id} title={confirmDeleteClass.name} onClose={() => setConfirmDeleteClass(null)} />}
      {confirmDeleteSubject && <DeleteWithHistory kind="subject" id={confirmDeleteSubject.id} title={confirmDeleteSubject.name} onClose={() => setConfirmDeleteSubject(null)} />}
    </div>
  );
}

function ClassModal({ existing, onClose }: { existing?: SchoolClass; onClose: () => void }) {
  const { update, toast, currentUser } = useApp();
  const [name, setName] = useState(existing?.name ?? "");
  const [level, setLevel] = useState(existing?.level ?? 1);
  const [sections, setSections] = useState<Section[]>(existing?.sections.map((s) => ({ ...s })) ?? [{ id: uid(), name: "A" }]);

  const addSection = () => setSections((p) => [...p, { id: uid(), name: String.fromCharCode(65 + p.length) }]);
  const counts = useSectionStudentCounts();
  const removeSection = (id: string) => {
    const n = existing ? Number(counts.data?.find((r) => r.class_id === existing.id && r.section_id === id)?.count ?? 0) : 0;
    if (n > 0) { toast(`Section ${sections.find((s) => s.id === id)?.name ?? ""} still has ${n} student${n === 1 ? "" : "s"}. Move them to another section first.`, "warn"); return; }
    setSections((p) => (p.length > 1 ? p.filter((s) => s.id !== id) : p));
  };
  const renameSection = (id: string, name: string) => setSections((p) => p.map((s) => (s.id === id ? { ...s, name } : s)));

  const save = () => {
    if (!name.trim()) { toast("Give the class a name.", "warn"); return; }
    if (sections.some((s) => !s.name.trim())) { toast("Every section needs a name.", "warn"); return; }
    update((d) => {
      if (existing) {
        const i = d.classes.findIndex((c) => c.id === existing.id);
        if (i >= 0) d.classes[i] = { ...existing, name: name.trim(), level: Number(level), sections };
        pushAudit(d, currentUser, "class.update", name.trim());
      } else {
        d.classes.push({ id: uid(), name: name.trim(), level: Number(level), sections });
        pushAudit(d, currentUser, "class.create", name.trim());
      }
    });
    toast(existing ? "Class updated." : "Class created.");
    onClose();
  };

  return (
    <Modal title={existing ? `Edit ${existing.name}` : "New class"} onClose={onClose}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant="gold" onClick={save}><Save className="h-4 w-4" /> Save</Btn></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Class name" required><TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Grade 9" /></Field>
        <Field label="Level" required><TextInput type="number" min={1} value={level} onChange={(e) => setLevel(Number(e.target.value) || 1)} /></Field>
      </div>
      <div className="mt-4">
        <div className="mb-2 flex items-center justify-between">
          <p className="text-[11.5px] font-bold uppercase tracking-[0.08em] text-soft">Sections</p>
          <Btn size="sm" variant="soft" onClick={addSection}><Plus className="h-3.5 w-3.5" /> Add section</Btn>
        </div>
        <div className="space-y-2">
          {sections.map((s) => (
            <div key={s.id} className="flex items-center gap-2">
              <TextInput value={s.name} onChange={(e) => renameSection(s.id, e.target.value)} className="max-w-[160px]" />
              <button onClick={() => removeSection(s.id)} disabled={sections.length <= 1} className="cursor-pointer rounded p-1.5 text-soft hover:bg-rust-100 hover:text-rust-600 dark:hover:text-ember-400 disabled:opacity-30"><Trash2 className="h-3.5 w-3.5" /></button>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}

function SubjectModal({ existing, onClose }: { existing?: Subject; onClose: () => void }) {
  const { update, toast, currentUser } = useApp();
  const [name, setName] = useState(existing?.name ?? "");
  const [code, setCode] = useState(existing?.code ?? "");
  const [color, setColor] = useState(existing?.color ?? "#2c654c");

  const save = () => {
    if (!name.trim() || !code.trim()) { toast("Name and code are both required.", "warn"); return; }
    update((d) => {
      if (existing) {
        const i = d.subjects.findIndex((s) => s.id === existing.id);
        if (i >= 0) d.subjects[i] = { ...existing, name: name.trim(), code: code.trim().toUpperCase(), color };
        pushAudit(d, currentUser, "subject.update", name.trim());
      } else {
        d.subjects.push({ id: uid(), name: name.trim(), code: code.trim().toUpperCase(), color });
        pushAudit(d, currentUser, "subject.create", name.trim());
      }
    });
    toast(existing ? "Subject updated." : "Subject created.");
    onClose();
  };

  return (
    <Modal title={existing ? `Edit ${existing.name}` : "New subject"} onClose={onClose}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant="gold" onClick={save}><Save className="h-4 w-4" /> Save</Btn></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Subject name" required><TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Chemistry" /></Field>
        <Field label="Code" required><TextInput value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. CHEM" /></Field>
      </div>
      <Field label="Colour" className="mt-3">
        <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="h-9 w-16 cursor-pointer rounded border border-mist bg-card" />
      </Field>
    </Modal>
  );
}

/* =========================================================================
   TIMETABLE (admin builder)
   ========================================================================= */
/* A single "Print / Export" button that opens its actions. */
function ExportMenu({ items, disabled, busy }: { items: { label: string; icon: ReactNode; onClick: () => void }[]; disabled?: boolean; busy?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <Btn variant="soft" disabled={disabled} onClick={() => setOpen((v) => !v)}><Printer className="h-4 w-4" /> {busy ? "Preparing…" : "Print / Export"} <ChevronDown className="h-3.5 w-3.5" /></Btn>
      {open && (<>
        <button aria-label="Close menu" className="fixed inset-0 z-40 cursor-default" onClick={() => setOpen(false)} />
        <div role="menu" className="anim-pop absolute right-0 top-full z-50 mt-1.5 w-60 rounded-xl border border-mist bg-card p-1.5 shadow-2xl">
          {items.map((it) => (
            <button key={it.label} role="menuitem" onClick={() => { setOpen(false); it.onClick(); }}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] font-semibold text-ink hover:bg-paper">
              <span className="text-soft">{it.icon}</span>{it.label}
            </button>
          ))}
        </div>
      </>)}
    </div>
  );
}

export function TimetablePage() {
  const { db, currentUser, update, toast, refreshGroup, reconnect } = useApp();
  const groupsLoaded = useLazyGroups("timetable");
  if (!hasPermission(db, currentUser, "academics.view")) {
    return <AccessDenied required="academics.view" reason="You don't have permission to view the timetable." />;
  }
  const canManage = hasPermission(db, currentUser, "academics.manage");
  // Students and families can view the timetable but not print / download / export it.
  const canExport = !["student", "guardian", "teacher"].includes(currentUser?.role ?? "");
  const defaultClassSection = (() => {
    if (currentUser?.role === "student") {
      const s = studentOf(db, currentUser);
      if (s?.enrollment) return { classId: s.enrollment.classId, sectionId: s.enrollment.sectionId };
    }
    if (currentUser?.role === "guardian") {
      const c = childrenOf(db, currentUser)[0];
      if (c?.enrollment) return { classId: c.enrollment.classId, sectionId: c.enrollment.sectionId };
    }
    if (currentUser?.role === "teacher") {
      const p = teacherPairs(db, currentUser)[0];
      if (p) return { classId: p.classId, sectionId: p.sectionId };
    }
    return { classId: db.classes[0]?.id ?? "", sectionId: "" };
  })();
  // Students and families only see their own class(es).
  const allowedPairs: { classId: string; sectionId: string }[] | null = (() => {
    const ens = currentUser?.role === "student" ? [studentOf(db, currentUser)?.enrollment]
      : currentUser?.role === "guardian" ? childrenOf(db, currentUser).map((c) => c.enrollment) : null;
    if (!ens) return null;
    return ens.filter((e): e is NonNullable<typeof e> => !!e).map((e) => ({ classId: e.classId, sectionId: e.sectionId }));
  })();
  const classOptions = allowedPairs ? db.classes.filter((c) => allowedPairs.some((p) => p.classId === c.id)) : db.classes;
  const isTeacher = currentUser?.role === "teacher" && !!currentUser.teacherId;
  const [mine, setMine] = useState(isTeacher);
  const [showClashes, setShowClashes] = useState(false);
  const [classId, setClassId] = useState(defaultClassSection.classId);
  const cls = getClass(db, classId);
  const sectionOptions = (cls?.sections ?? []).filter((s) => !allowedPairs || allowedPairs.some((p) => p.classId === classId && p.sectionId === s.id));
  const [sectionId, setSectionId] = useState(defaultClassSection.sectionId || cls?.sections[0]?.id || "");
  useEffect(() => {
    const c = getClass(db, classId);
    const ok = (sid: string) => !allowedPairs || allowedPairs.some((p) => p.classId === classId && p.sectionId === sid);
    if (c && !c.sections.some((s) => s.id === sectionId && ok(s.id))) setSectionId(c.sections.find((s) => ok(s.id))?.id ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [classId]);
  const [editCell, setEditCell] = useState<{ day: number; period: number } | null>(null);
  const [editDays, setEditDays] = useState(false);
  const [editPeriods, setEditPeriods] = useState(false);
  const [copying, setCopying] = useState(false);
  // Managers start on the list of time formats; opening one shows its timetables.
  const [openFormat, setOpenFormat] = useState<string | null>(null);
  const listMode = canManage && !(openFormat && formatsOf(db).some((f) => f.id === openFormat));
  const [generating, setGenerating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [preview, setPreview] = useState<(Awaited<ReturnType<typeof buildTimetablePdf>> & { fileName: string; all: boolean }) | null>(null);
  const [schoolColors, setSchoolColors] = useState(() => { try { return localStorage.getItem("tt.schoolColors") === "1"; } catch { return false; } });

  const activeDays = [...(db.settings.workingDays?.length ? db.settings.workingDays : [0, 1, 2, 3, 4])].sort((a, b) => a - b);
  const fmt = formatForClass(db, classId);
  const activePeriods = periodSlots(fmt);
  // Break labels (custom names) shown before a period, per format.
  const breaksOf = (f: BellFormat) => {
    const out: Record<number, string> = {};
    let pending: string[] = [];
    for (const sl of f.slots) {
      if (sl.kind === "break") pending.push(`${sl.name || "Break"} · ${sl.end ? `${sl.time}–${sl.end}` : sl.time}`);
      else { if (pending.length) out[sl.period!] = pending.join("  ·  "); pending = []; }
    }
    return out;
  };
  const activeBreaks = breaksOf(fmt);
  // Blocked periods are being chosen on the grid (shared by every grade in the format).
  const [blocking, setBlocking] = useState<{ id: string; keys: string[] } | null>(null);
  const [savingBlocks, setSavingBlocks] = useState(false);
  const toggleBlock = (day: number, period: number) => setBlocking((b) => {
    if (!b) return b;
    const k = blockKey(day, period);
    return { ...b, keys: b.keys.includes(k) ? b.keys.filter((x) => x !== k) : [...b.keys, k] };
  });
  const saveBlocks = async () => {
    if (!blocking) return;
    setSavingBlocks(true);
    try {
      await saveBellFormats(formatsOf(db).map((f) => f.id === blocking.id ? { ...f, blocked: blocking.keys } : f));
      await reconnect();
      const kept = db.timetable.filter((t) => formatForClass(db, t.classId).id === blocking.id && blocking.keys.includes(blockKey(t.day, t.period))).length;
      toast(kept ? `Saved. ${kept} existing lesson${kept > 1 ? "s are" : " is"} still in blocked periods: remove or move them.` : "Blocked periods saved.", kept ? "warn" : undefined);
      setBlocking(null);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not save blocked periods.", "warn");
    } finally {
      setSavingBlocks(false);
    }
  };

  const entryFor = (day: number, period: number) => db.timetable.find((t) => t.classId === classId && t.sectionId === sectionId && t.day === day && t.period === period);

  const availableSubjects = [...new Set(db.assignments.filter((a) => a.classId === classId && a.sectionId === sectionId).map((a) => a.subjectId))];

  const activePeriodNums = new Set(activePeriods.map((p) => p.period));
  const removedDays = db.timetable.filter((t) => t.classId === classId && t.sectionId === sectionId && !activeDays.includes(t.day));
  const removedPeriods = db.timetable.filter((t) => t.classId === classId && t.sectionId === sectionId && !activePeriodNums.has(t.period));

  const year = db.years.find((y) => y.active);
  const ttTeachers = useTimetableTeachers(year?.id);
  const teacherName = (cId: string, sId: string, subjectId: string) =>
    teacherFor(db, year?.id ?? "", cId, sId, subjectId)?.name ?? ttTeachers.data?.get(`${cId}|${sId}|${subjectId}`) ?? "";
  const yid = year?.id ?? "";
  const teacherIdFor = (e: TimetableEntry) =>
    db.assignments.find((a) => a.yearId === yid && a.classId === e.classId && a.sectionId === e.sectionId && a.subjectId === e.subjectId)?.teacherId;
  // A teacher's lessons on a day, ordered by real start time (grades can use different time formats).
  const myDay = (day: number) => isTeacher
    ? db.timetable.filter((t) => t.day === day && activePeriodsOk(t) && teacherIdFor(t) === currentUser!.teacherId)
      .map((t) => ({ t, span: lessonSpan(db, t.classId, t.period)! }))
      .sort((a, b) => a.span[0] - b.span[0]) : [];
  function activePeriodsOk(t: TimetableEntry) { return !!lessonSpan(db, t.classId, t.period); }
  const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  // One teacher in two classes at overlapping times.
  const clashes = (() => {
    if (!canManage) return [];
    const by = new Map<string, { t: TimetableEntry; span: [number, number] }[]>();
    for (const t of db.timetable) {
      const tid = teacherIdFor(t), span = lessonSpan(db, t.classId, t.period);
      if (!tid || !span) continue;
      const k = `${tid}|${t.day}`;
      by.set(k, [...(by.get(k) ?? []), { t, span }]);
    }
    const out: { teacher: string; day: number; time: string; entries: TimetableEntry[] }[] = [];
    for (const [k, es] of by) {
      es.sort((a, b) => a.span[0] - b.span[0]);
      for (let i = 0; i < es.length; i++) for (let j = i + 1; j < es.length && es[j].span[0] < es[i].span[1]; j++) {
        const [tid, day] = k.split("|");
        out.push({ teacher: db.teachers.find((x) => x.id === tid)?.name ?? "A teacher", day: Number(day), time: hhmm(es[j].span[0]), entries: [es[i].t, es[j].t] });
      }
    }
    return out.sort((a, b) => a.day - b.day || a.time.localeCompare(b.time));
  })();
  // One-click fixes: swap a clashing lesson with another slot of its own
  // section, on the same day (vertical) or same period another day (horizontal),
  // when neither teacher is busy at the new time.
  const overlaps = (a: [number, number] | null, b: [number, number] | null) => !!a && !!b && a[0] < b[1] && b[0] < a[1];
  const busy = (tid: string, day: number, span: [number, number] | null, skip: Set<string>) =>
    db.timetable.some((t) => !skip.has(t.id) && t.day === day && teacherIdFor(t) === tid && overlaps(lessonSpan(db, t.classId, t.period), span));
  const fixesFor = (entries: TimetableEntry[]) => {
    const out: { x: TimetableEntry; y?: TimetableEntry; day: number; period: number; kind: "Vertical" | "Horizontal" }[] = [];
    for (const x of entries) {
      const tidX = teacherIdFor(x);
      if (!tidX) continue;
      const targets = [
        ...periodSlots(formatForClass(db, x.classId)).filter((p) => p.period !== x.period).map((p) => ({ day: x.day, period: p.period, kind: "Vertical" as const })),
        ...activeDays.filter((d) => d !== x.day).map((d) => ({ day: d, period: x.period, kind: "Horizontal" as const })),
      ];
      for (const tg of targets) {
        if (isBlocked(formatForClass(db, x.classId), tg.day, tg.period)) continue;
        const y = db.timetable.find((t) => t.classId === x.classId && t.sectionId === x.sectionId && t.day === tg.day && t.period === tg.period);
        const skip = new Set([x.id, ...(y ? [y.id] : [])]);
        if (busy(tidX, tg.day, lessonSpan(db, x.classId, tg.period), skip)) continue;
        const tidY = y ? teacherIdFor(y) : undefined;
        if (tidY && busy(tidY, x.day, lessonSpan(db, x.classId, x.period), skip)) continue;
        out.push({ x, y, ...tg });
      }
    }
    // Prefer moving into a free slot, then vertical swaps.
    out.sort((a, b) => Number(!!a.y) - Number(!!b.y) || (a.kind === b.kind ? 0 : a.kind === "Vertical" ? -1 : 1));
    return out.slice(0, 3);
  };
  const [fixing, setFixing] = useState(false);
  const applyFix = async (f: ReturnType<typeof fixesFor>[number]) => {
    setFixing(true);
    try {
      await swapTimetableSlots(f.x.classId, f.x.sectionId, { day: f.x.day, period: f.x.period }, { day: f.day, period: f.period });
      refreshGroup("timetable");
      toast("Lessons swapped.");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not swap the lessons.", "warn");
    } finally {
      setFixing(false);
    }
  };
  const sectionName = (cId: string, sId: string) => `${getClass(db, cId)?.name ?? ""} ${getClass(db, cId)?.sections.find((x) => x.id === sId)?.name ?? ""}`.trim();
  const timeRange = (p: { time: string; end?: string }) => p.end ? `${p.time}–${p.end}` : p.time;
  const sheetFor = (cId: string, sId: string): TimetableSheet => {
    const c = getClass(db, cId);
    return {
      title: `${c?.name ?? ""} · ${c?.sections.find((s) => s.id === sId)?.name ?? ""}`,
      days: activeDays,
      periods: periodSlots(formatForClass(db, cId)),
      breaks: breaksOf(formatForClass(db, cId)),
      cell: (day, period) => {
        const e = db.timetable.find((t) => t.classId === cId && t.sectionId === sId && t.day === day && t.period === period);
        const subj = e ? getSubject(db, e.subjectId) : null;
        if (!e || !subj) return null;
        return { subject: subj.name, color: subj.color, room: e.room, teacher: teacherName(cId, sId, e.subjectId) };
      },
    };
  };
  const allFormats = formatsOf(db);
  const gradesOf = (f: BellFormat) => db.classes.filter((c) => formatForClass(db, c.id).id === f.id);
  const curFormat = canManage && openFormat ? allFormats.find((f) => f.id === openFormat) ?? null : null;
  const curGrades = curFormat ? gradesOf(curFormat) : db.classes;
  const openFormatAt = (fid: string, cId?: string, sId?: string) => {
    const f = allFormats.find((x) => x.id === fid);
    const c = cId ? getClass(db, cId) : f ? gradesOf(f)[0] : undefined;
    setOpenFormat(fid);
    if (c) { setClassId(c.id); setSectionId(sId ?? c.sections[0]?.id ?? ""); }
  };
  const fmtSpan = (f: BellFormat) => {
    const first = f.slots[0], last = f.slots.at(-1);
    const np = f.slots.filter((x) => x.kind === "period").length, nb = f.slots.length - np;
    return `${first?.time ?? ""}${last ? ` – ${last.end || last.time}` : ""} · ${np} period${np === 1 ? "" : "s"}${nb ? ` · ${nb} break${nb === 1 ? "" : "s"}` : ""}`;
  };
  const exportPdf = async (all: boolean, download = false, themed = schoolColors) => {
    if (!canExport) return;
    const scope = new Set(curGrades.map((c) => c.id));
    const pairs = all
      ? db.classes.filter((c) => scope.has(c.id)).flatMap((c) => c.sections.map((s) => [c.id, s.id])).filter(([c, s]) => db.timetable.some((t) => t.classId === c && t.sectionId === s))
      : [[classId, sectionId]];
    if (!pairs.length) { toast("No timetable to export yet."); return; }
    setExporting(true);
    try {
      const sheets = pairs.map(([c, s]) => sheetFor(c, s));
      const name = all ? "all-classes" : sheets[0].title.replace(/[\\/:*?"<>|·\s]+/g, "-");
      const built = await buildTimetablePdf(sheets, {
        schoolName: db.settings.schoolName, motto: db.settings.motto, year: year?.name ?? "",
        logo: await loadSchoolLogo(db.settings), lang: getLang(), schoolColors: themed,
      });
      const fileName = `timetable-${name}.pdf`;
      if (download) built.doc.save(fileName);
      else setPreview({ ...built, fileName, all });
    } catch {
      toast("Could not create the PDF. Please try again.");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl">
      {listMode ? (
        <PageHead kicker="Academics" title="Timetable" sub="Each time format and the grades that use it. Open one to see and edit its timetables.">
          <Btn variant="soft" onClick={() => setEditDays(true)}><CalendarRange className="h-4 w-4" /> Working days</Btn>
          <Btn variant="soft" onClick={() => setEditPeriods(true)}><ClockIcon className="h-4 w-4" /> Time formats</Btn>
          <Btn variant="gold" disabled={!groupsLoaded} onClick={() => setGenerating(true)}><Sparkles className="h-4 w-4" /> Generate</Btn>
        </PageHead>
      ) : curFormat ? (<>
        <button onClick={() => setOpenFormat(null)} className="mb-2 inline-flex cursor-pointer items-center gap-1 text-[12.5px] font-semibold text-soft hover:text-ink"><ChevronLeft className="h-4 w-4" /> All formats</button>
        <PageHead kicker="Timetable" title={curFormat.name} sub={fmtSpan(curFormat)}>
          <ExportMenu disabled={!groupsLoaded || exporting} busy={exporting} items={[
            { label: "Preview & print", icon: <Eye className="h-4 w-4" />, onClick: () => exportPdf(false) },
            { label: "Download PDF", icon: <FileDown className="h-4 w-4" />, onClick: () => exportPdf(false, true) },
            { label: `All classes in ${curFormat.name}`, icon: <Printer className="h-4 w-4" />, onClick: () => exportPdf(true) },
          ]} />
          <Btn variant="soft" onClick={() => setEditPeriods(true)}><ClockIcon className="h-4 w-4" /> Edit periods</Btn>
          {blocking?.id === fmt.id ? (
            <>
              <Btn variant="gold" disabled={savingBlocks} onClick={saveBlocks}><Save className="h-4 w-4" /> {savingBlocks ? "Saving…" : "Save blocked periods"}</Btn>
              <Btn variant="soft" disabled={savingBlocks} onClick={() => setBlocking(null)}>Cancel</Btn>
            </>
          ) : (
            <Btn variant="soft" disabled={!groupsLoaded} onClick={() => { setMine(false); setBlocking({ id: fmt.id, keys: [...(fmt.blocked ?? [])] }); }} title="Choose periods that stay empty for every grade in this time format"><Ban className="h-4 w-4" /> Block periods</Btn>
          )}
          <Btn variant="soft" disabled={!groupsLoaded || !db.timetable.some((t) => t.classId === classId && t.sectionId === sectionId)} onClick={() => setCopying(true)} title="Copy this timetable to other sections and grades"><Copy className="h-4 w-4" /> Copy to…</Btn>
          <Btn variant="gold" disabled={!groupsLoaded} onClick={() => setGenerating(true)}><Sparkles className="h-4 w-4" /> Generate</Btn>
        </PageHead>
        {curGrades.length > 0 && (
          <div className="anim-rise mb-4 space-y-2">
            <div className="flex flex-wrap gap-1.5">
              {curGrades.map((c) => (
                <button key={c.id} onClick={() => setClassId(c.id)} className={`cursor-pointer rounded-lg border px-3 py-1.5 text-[12.5px] font-semibold transition-colors ${c.id === classId ? "border-pine-400 bg-pine-50 text-pine-800 dark:text-mint-100" : "border-mist text-soft hover:border-pine-300 hover:text-ink"}`}>{c.name}</button>
              ))}
            </div>
            {sectionOptions.length > 1 && (
              <div className="flex flex-wrap gap-1">
                {sectionOptions.map((sec) => (
                  <button key={sec.id} onClick={() => setSectionId(sec.id)} className={`cursor-pointer rounded-md px-2.5 py-1 text-[12px] font-semibold transition-colors ${sec.id === sectionId ? "bg-pine-800 text-mint-50" : "text-soft hover:bg-pine-50 hover:text-ink"}`}>Section {sec.name}</button>
                ))}
              </div>
            )}
          </div>
        )}
      </>) : (
        <PageHead kicker="Academics" title="Timetable" sub={`${activeDays.map((d) => WEEKDAYS[d]).join(", ")} · ${activePeriods.length} periods a day.`}>
          {isTeacher && (
            <div className="flex rounded-lg border border-mist p-0.5">
              {[true, false].map((m) => <button key={String(m)} onClick={() => setMine(m)} className={`rounded-md px-3 py-1.5 text-[12.5px] font-semibold ${mine === m ? "bg-pine-100 text-pine-800 dark:text-mint-100" : "text-soft"}`}>{m ? "My timetable" : "By class"}</button>)}
            </div>
          )}
          {!mine && <Field label="Class" className="w-36"><Select value={classId} onChange={(e) => setClassId(e.target.value)}>{classOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>}
          {!mine && <Field label="Section" className="w-28"><Select value={sectionId} onChange={(e) => setSectionId(e.target.value)}>{sectionOptions.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>}
          {canExport && <Btn variant="soft" disabled={!groupsLoaded || exporting} onClick={() => exportPdf(false)}><Eye className="h-4 w-4" /> {exporting ? "Preparing…" : "Preview & print"}</Btn>}
          {canExport && <Btn variant="soft" disabled={!groupsLoaded || exporting} onClick={() => exportPdf(false, true)}><FileDown className="h-4 w-4" /> Download PDF</Btn>}
        </PageHead>
      )}

      {listMode && clashes.length > 0 && groupsLoaded && (
        <div className="anim-rise mb-3 rounded-lg border border-rust-200 bg-rust-50 px-3 py-2 text-[12px] text-rust-700 dark:text-ember-300">
          <button className="font-semibold" onClick={() => setShowClashes((v) => !v)}>
            {clashes.length} teacher clash{clashes.length > 1 ? "es" : ""}: the same teacher is booked in two classes at once. {showClashes ? "Hide" : "Show"}
          </button>
          {showClashes && (
            <ul className="mt-1.5 space-y-1">
              {clashes.map((c, i) => (
                <li key={i} className="border-t border-rust-200/60 pt-1.5 first:border-0 first:pt-0">
                  {c.teacher} · {WEEKDAYS[c.day]} {c.time} ·{" "}
                  {c.entries.map((e, j) => (
                    <button key={e.id} className="underline" onClick={() => openFormatAt(formatForClass(db, e.classId).id, e.classId, e.sectionId)}>{j ? ", " : ""}{sectionName(e.classId, e.sectionId)}</button>
                  ))}
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {fixesFor(c.entries).map((f, k) => (
                      <button key={k} disabled={fixing} onClick={() => applyFix(f)}
                        className="rounded-md border border-rust-200 bg-card px-2 py-1 text-[11.5px] font-semibold text-ink hover:border-pine-400 hover:bg-pine-50 disabled:opacity-50">
                        <span className="mr-1 text-soft">{f.kind}:</span>
                        {sectionName(f.x.classId, f.x.sectionId)} {getSubject(db, f.x.subjectId)?.name} {WEEKDAYS[f.x.day].slice(0, 3)} P{f.x.period} → {WEEKDAYS[f.day].slice(0, 3)} P{f.period}
                        {f.y ? ` (swaps with ${getSubject(db, f.y.subjectId)?.name ?? "lesson"})` : " (free)"}
                      </button>
                    ))}
                    {fixesFor(c.entries).length === 0 && <span className="text-[11.5px] text-soft">No clean swap found. Edit one of the lessons by hand.</span>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {listMode && (
        !groupsLoaded ? <SkeletonCards n={3} /> : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {allFormats.map((f, i) => {
              const gs = gradesOf(f);
              const ids = new Set(gs.map((c) => c.id));
              const secs = gs.flatMap((c) => c.sections.map((sec) => [c.id, sec.id] as const));
              const filled = secs.filter(([c, sid]) => db.timetable.some((t) => t.classId === c && t.sectionId === sid)).length;
              const lessons = db.timetable.filter((t) => ids.has(t.classId)).length;
              const fClashes = clashes.filter((c) => c.entries.some((e) => ids.has(e.classId))).length;
              const pct = secs.length ? Math.round((filled / secs.length) * 100) : 0;
              return (
                <button key={f.id} onClick={() => openFormatAt(f.id)} style={{ animationDelay: `${i * 40}ms` }}
                  className="anim-rise group cursor-pointer rounded-xl border border-mist bg-card p-4 text-left transition-all hover:-translate-y-0.5 hover:border-pine-300 hover:shadow-md">
                  <div className="flex items-start gap-2">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-pine-100 text-pine-700 dark:text-mint-200"><ClockIcon className="h-4 w-4" /></span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-display text-[15px] font-bold text-ink">{f.name}</p>
                      <p className="font-mono text-[11px] text-soft">{fmtSpan(f)}</p>
                    </div>
                    {fClashes > 0 && <Chip tone="rust">{fClashes} clash{fClashes > 1 ? "es" : ""}</Chip>}
                  </div>
                  <p className="mt-3 line-clamp-2 text-[12px] text-soft">{gs.length ? gs.map((c) => c.name).join(", ") : "No grades linked yet"}</p>
                  <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-mist"><div className="h-full rounded-full bg-pine-500 transition-all" style={{ width: `${pct}%` }} /></div>
                  <p className="mt-1.5 flex justify-between text-[11.5px] text-soft"><span>{filled} of {secs.length} sections filled</span><span>{lessons} lessons</span></p>
                </button>
              );
            })}
          </div>
        )
      )}
      {!listMode && (<>
      {availableSubjects.length === 0 && canManage && (
        <p className="anim-rise mb-3 rounded-lg border border-gold-200 bg-gold-100/60 px-3 py-2 text-[12px] font-semibold text-gold-700 dark:text-gold-300">No teacher–subject assignments exist for this class/section yet — set those up first so periods can be assigned.</p>
      )}
      {removedDays.length > 0 && canManage && (
        <p className="anim-rise mb-3 rounded-lg border border-gold-200 bg-gold-100/60 px-3 py-2 text-[12px] font-semibold text-gold-700 dark:text-gold-300">
          {removedDays.length} period{removedDays.length > 1 ? "s are" : " is"} scheduled on a day that's no longer a working day ({[...new Set(removedDays.map((t) => WEEKDAYS[t.day]))].join(", ")}) — they're kept, just hidden below. Re-add that day to see them again.
        </p>
      )}
      {removedPeriods.length > 0 && canManage && (
        <p className="anim-rise mb-3 rounded-lg border border-gold-200 bg-gold-100/60 px-3 py-2 text-[12px] font-semibold text-gold-700 dark:text-gold-300">
          {removedPeriods.length} lesson{removedPeriods.length > 1 ? "s are" : " is"} scheduled in a period that no longer exists (P{[...new Set(removedPeriods.map((t) => t.period))].sort((a, b) => a - b).join(", P")}) — hidden below. Saving the period list removes them.
        </p>
      )}

      {!groupsLoaded ? (
        <SkeletonGrid rows={Math.max(activePeriods.length, 4)} />
      ) : (
      <Panel className="anim-rise overflow-x-auto">
        <table className="w-full min-w-[720px]">
          <thead className="border-b border-mist bg-paper/60">
            <tr>
              <th className={`${thCls()} w-24`}>{mine ? "" : "Period"}</th>
              {activeDays.map((day) => <th key={day} className={thCls()}>{WEEKDAYS[day]}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-mist/70">
            {mine && (
              <tr>
                <td className={`${tdCls()} text-[11px] font-semibold text-soft`}>By time</td>
                {activeDays.map((day) => {
                  const ls = myDay(day);
                  return (
                    <td key={day} className={`${tdCls()} align-top`}>
                      {ls.length ? ls.map(({ t: e, span }, i) => {
                        const subj = getSubject(db, e.subjectId);
                        const clash = ls.some((o, j) => j !== i && o.span[0] < span[1] && span[0] < o.span[1]);
                        return (
                          <div key={e.id} className={`mb-1.5 rounded-lg border px-2.5 py-2 last:mb-0 ${clash ? "border-rust-300 bg-rust-50" : "border-pine-200 bg-pine-50"}`}>
                            <span className="block font-mono text-[10.5px] font-bold text-soft">{hhmm(span[0])}–{hhmm(span[1])} · P{e.period}</span>
                            <span className="flex items-center gap-1.5 text-[12px] font-bold text-ink"><span className="h-1.5 w-1.5 rounded-full" style={{ background: subj?.color }} /> {sectionName(e.classId, e.sectionId)}</span>
                            <span className="block text-[10.5px] text-soft">{subj?.name}{e.room ? ` · ${e.room}` : ""}</span>
                          </div>
                        );
                      }) : <span className="block px-2.5 py-2 text-[11.5px] text-soft/60">No lessons</span>}
                    </td>
                  );
                })}
              </tr>
            )}
            {!mine && activePeriods.map((per) => { const p = per.period; const brk = activeBreaks[p]; return (
              <Fragment key={p}>
              {brk && (
                <tr className="bg-paper/60"><td colSpan={activeDays.length + 1} className="px-3 py-1 text-center text-[11px] font-semibold uppercase tracking-wide text-soft">{brk}</td></tr>
              )}
              <tr>
                <td className={`${tdCls()} font-mono text-[12px] font-bold text-soft`}>P{p}<span className="block font-normal text-soft/70">{timeRange(per)}</span></td>
                {activeDays.map((day) => {
                  const e = entryFor(day, p);
                  const subj = e ? getSubject(db, e.subjectId) : null;
                  const teacher = e ? teacherName(classId, sectionId, e.subjectId) : "";
                  const marking = blocking?.id === fmt.id ? blocking.keys : null;
                  const blocked = marking ? marking.includes(blockKey(day, p)) : isBlocked(fmt, day, p);
                  return (
                    <td key={day} className={tdCls()}>
                      <button
                        disabled={!canManage || (blocked && !marking && !e)}
                        aria-pressed={marking ? blocked : undefined}
                        onClick={() => marking ? toggleBlock(day, p) : setEditCell({ day, period: p })}
                        className={`w-full cursor-pointer rounded-lg border px-2.5 py-2 text-left transition-all ${e ? "border-pine-200 bg-pine-50 hover:border-pine-400" : "border-dashed border-mist bg-paper/50 hover:border-pine-300"} ${blocked ? "!border-solid !border-rust-300 !bg-rust-50" : ""} disabled:cursor-not-allowed`}
                      >
                        {subj ? (
                          <>
                            <span className="flex items-center gap-1.5 text-[12px] font-bold text-ink"><span className="h-1.5 w-1.5 rounded-full" style={{ background: subj.color }} /> {subj.name}</span>
                            <span className="block text-[10.5px] text-soft">{teacher || "Unassigned"} · {e!.room}</span>
                          </>
                        ) : (
                          <span className="text-[11.5px] text-soft/60">{blocked ? "Blocked" : marking ? "Tap to block" : canManage ? "+ Assign" : "Free period"}</span>
                        )}
                        {blocked && subj && <span className="block text-[10.5px] font-bold text-rust-600 dark:text-ember-400">Blocked period</span>}
                      </button>
                    </td>
                  );
                })}
              </tr>
              </Fragment>
            ); })}
          </tbody>
        </table>
      </Panel>
      )}

      </>)}
      {preview && (
        <Modal title="Timetable preview" kicker={`${preview.pages.length} page${preview.pages.length > 1 ? "s" : ""}`} wide onClose={() => setPreview(null)}
          footer={<>
            <Btn variant="soft" onClick={() => setPreview(null)}>Close</Btn>
            <Btn variant="soft" onClick={() => preview.doc.save(preview.fileName)}><Download className="h-4 w-4" /> Download</Btn>
            <Btn onClick={() => printPdf(preview.doc, preview.fileName)}><Printer className="h-4 w-4" /> Print</Btn>
          </>}>
          <div className="mb-3 flex gap-2">
            {[false, true].map((themed) => (
              <Btn key={String(themed)} size="sm" variant={schoolColors === themed ? "soft" : "ghost"} disabled={exporting} onClick={() => {
                setSchoolColors(themed);
                try { localStorage.setItem("tt.schoolColors", themed ? "1" : "0"); } catch { /* not remembered */ }
                exportPdf(preview.all, false, themed);
              }}>{schoolColors === themed && <Check className="h-3.5 w-3.5" />} {themed ? "School colours" : "Classic"}</Btn>
            ))}
          </div>
          <div className="space-y-3">
            {preview.pages.map((src, i) => <img key={i} src={src} alt={`Timetable page ${i + 1}`} className="w-full rounded-lg border border-mist" />)}
          </div>
        </Modal>
      )}

      {editDays && (
        <WorkingDaysModal
          selected={activeDays}
          onClose={() => setEditDays(false)}
          onSave={(days) => {
            update((d) => { d.settings.workingDays = days; });
            toast("Working days updated.");
            setEditDays(false);
          }}
        />
      )}

      {editPeriods && (
        <TimeFormatsModal initialClassId={classId} onClose={() => setEditPeriods(false)} />
      )}

      {generating && <GenerateTimetableModal days={activeDays} initialGrades={curFormat ? curGrades.map((c) => c.id) : undefined} onClose={() => setGenerating(false)} onShow={(c, sid) => { if (canManage) openFormatAt(formatForClass(db, c).id, c, sid); else { setClassId(c); setSectionId(sid); } }} />}
      {copying && <CopyTimetableModal classId={classId} sectionId={sectionId} onClose={() => setCopying(false)} />}

      {editCell && (
        <TimetableCellModal
          day={editCell.day} period={editCell.period} classId={classId} sectionId={sectionId}
          existing={entryFor(editCell.day, editCell.period)}
          availableSubjects={availableSubjects}
          onClose={() => setEditCell(null)}
        />
      )}
    </div>
  );
}

/* Copy one section's timetable onto other sections, in this grade or others. */
function CopyTimetableModal({ classId, sectionId, onClose }: { classId: string; sectionId: string; onClose: () => void }) {
  const { db, toast, refreshGroup } = useApp();
  const yearId = db.years.find((y) => y.active)?.id ?? "";
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const src = db.timetable.filter((t) => t.classId === classId && t.sectionId === sectionId);
  const srcCls = getClass(db, classId);
  const classes = [...db.classes].sort(byLevel).filter((c) => c.sections.length > 0);
  const key = (c: string, s: string) => `${c}|${s}`;
  const lessonsIn = (c: string, s: string) => db.timetable.filter((t) => t.classId === c && t.sectionId === s);
  const toggle = (k: string) => setPicked((p) => { const n = new Set(p); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  // What would land in each picked section, and what needs attention afterwards.
  const report = useMemo(() => {
    let lessons = 0, wiped = 0;
    const noTeacher = new Map<string, Set<string>>(); // section label → subjects
    const clashes: string[] = [];
    const busyAt = new Map<string, string>(); // teacherId|day|period → section label
    const label = (c: string, s: string) => { const cl = getClass(db, c); return `${cl?.name ?? ""} ${cl?.sections.find((x) => x.id === s)?.name ?? ""}`.trim(); };
    const targets = [...picked].map((k) => k.split("|") as [string, string]);
    const targetSet = new Set(picked);
    // Lessons that stay where they are: everything outside the picked sections, plus the
    // existing lessons inside them when we only fill empty periods.
    for (const t of db.timetable) {
      if (targetSet.has(key(t.classId, t.sectionId)) && replace) continue;
      const tid = teacherFor(db, yearId, t.classId, t.sectionId, t.subjectId)?.id;
      if (tid) busyAt.set(`${tid}|${t.day}|${t.period}`, label(t.classId, t.sectionId));
    }
    for (const [c, s] of targets) {
      const existing = lessonsIn(c, s);
      if (replace) wiped += existing.length;
      const taken = new Set(replace ? [] : existing.map((t) => `${t.day}|${t.period}`));
      for (const e of src) {
        if (taken.has(`${e.day}|${e.period}`)) continue;
        lessons++;
        const teacher = teacherFor(db, yearId, c, s, e.subjectId);
        const tid = teacher?.id;
        if (!tid) {
          const l = label(c, s);
          if (!noTeacher.has(l)) noTeacher.set(l, new Set());
          noTeacher.get(l)!.add(getSubject(db, e.subjectId)?.name ?? e.subjectId);
          continue;
        }
        const slot = `${tid}|${e.day}|${e.period}`;
        const other = busyAt.get(slot);
        if (other) clashes.push(`${teacher?.name ?? "A teacher"} — ${WEEKDAYS[e.day]} P${e.period}: ${label(c, s)} and ${other}`);
        else busyAt.set(slot, label(c, s));
      }
    }
    return { lessons, wiped, noTeacher, clashes };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked, replace, db.timetable, db.assignments]);

  const run = async () => {
    if (!picked.size || busy) return;
    setBusy(true);
    try {
      const r = await copyTimetable(classId, sectionId, [...picked].map((k) => { const [class_id, section_id] = k.split("|"); return { class_id, section_id }; }), replace);
      refreshGroup("timetable");
      toast(`Copied ${r.copied} lesson${r.copied === 1 ? "" : "s"} to ${r.sections} section${r.sections === 1 ? "" : "s"}.`);
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't copy the timetable.", "warn");
    } finally { setBusy(false); }
  };

  const anyExisting = [...picked].some((k) => { const [c, s] = k.split("|"); return lessonsIn(c, s).length > 0; });

  return (
    <Modal title="Copy timetable" kicker={`${srcCls?.name ?? ""} · ${srcCls?.sections.find((s) => s.id === sectionId)?.name ?? ""} · ${src.length} lessons`} onClose={onClose} wide
      footer={<>
        <span className="mr-auto text-[12px] text-soft">{picked.size} section{picked.size === 1 ? "" : "s"} selected</span>
        <Btn variant="soft" onClick={onClose}>Cancel</Btn>
        <Btn variant="gold" busy={busy} disabled={!picked.size || busy} onClick={() => void run()}><Copy className="h-4 w-4" /> Copy timetable</Btn>
      </>}>
      <div className="space-y-4">
        <p className="text-[12.5px] text-soft">Same subjects, periods and rooms. Each section keeps its own teachers — whoever is assigned to that subject there.</p>
        <div className="divide-y divide-mist rounded-xl border border-mist">
          {classes.map((c) => {
            const keys = c.sections.filter((s) => !(c.id === classId && s.id === sectionId)).map((s) => key(c.id, s.id));
            if (!keys.length) return null;
            const allOn = keys.every((k) => picked.has(k));
            return (
              <div key={c.id} className="flex flex-col gap-2 px-3.5 py-3 sm:flex-row sm:items-center">
                <div className="flex w-36 shrink-0 items-center justify-between gap-2 sm:block">
                  <p className="text-[13px] font-semibold text-ink">{c.name}</p>
                  <button type="button" className="cursor-pointer text-[11.5px] font-semibold text-pine-700 dark:text-mint-200 hover:underline"
                    onClick={() => setPicked((p) => { const n = new Set(p); for (const k of keys) { if (allOn) n.delete(k); else n.add(k); } return n; })}>
                    {allOn ? "Clear" : "All"}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {c.sections.map((s) => {
                    if (c.id === classId && s.id === sectionId) return null;
                    const k = key(c.id, s.id);
                    const on = picked.has(k);
                    const has = lessonsIn(c.id, s.id).length;
                    return (
                      <button key={s.id} type="button" onClick={() => toggle(k)} title={has ? `Already has ${has} lessons` : "Empty"}
                        className={`cursor-pointer rounded-full border px-2.5 py-1 text-[12px] font-medium transition ${on ? "border-pine-600 bg-pine-600 text-white" : "border-mist bg-card text-ink hover:border-pine-400"}`}>
                        {s.name}{has > 0 && <span className={`ml-1 text-[10.5px] ${on ? "text-mint-100" : "text-soft"}`}>· {has}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        {anyExisting && (
          <div className="grid gap-2 sm:grid-cols-2">
            {[false, true].map((r) => (
              <label key={String(r)} className={`flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-[12.5px] transition-colors ${replace === r ? "border-pine-400 bg-pine-50" : "border-mist hover:border-pine-300"}`}>
                <input type="radio" name="tt-copy-mode" checked={replace === r} onChange={() => setReplace(r)} className="mt-0.5 accent-pine-600" />
                <span><span className="block font-semibold text-ink">{r ? "Replace their timetable" : "Fill empty periods only"}</span>
                  <span className="text-soft">{r ? "Clears the lessons those sections already have first." : "Lessons they already have stay as they are."}</span></span>
              </label>
            ))}
          </div>
        )}

        {picked.size > 0 && (
          <div className="space-y-2 text-[12px]">
            <p className="text-soft">{report.lessons} lesson{report.lessons === 1 ? "" : "s"} will be added{report.wiped ? `, ${report.wiped} removed first` : ""}.</p>
            {report.noTeacher.size > 0 && (
              <div className="rounded-lg border border-gold-200 bg-gold-100/60 px-3 py-2 text-gold-700 dark:text-gold-300">
                <p className="font-semibold">No teacher assigned yet — these will show as Unassigned:</p>
                <ul className="mt-1 space-y-0.5">{[...report.noTeacher].map(([sec, subs]) => <li key={sec}>{sec}: {[...subs].join(", ")}</li>)}</ul>
              </div>
            )}
            {report.clashes.length > 0 && (
              <div className="rounded-lg border border-rust-200 bg-rust-50 px-3 py-2 text-rust-700 dark:text-ember-300">
                <p className="font-semibold">{report.clashes.length} teacher clash{report.clashes.length === 1 ? "" : "es"} — same teacher, two classes at once:</p>
                <ul className="mt-1 space-y-0.5">{report.clashes.slice(0, 6).map((c, i) => <li key={i}>{c}</li>)}{report.clashes.length > 6 && <li>…and {report.clashes.length - 6} more</li>}</ul>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

function WorkingDaysModal({ selected, onClose, onSave }: { selected: number[]; onClose: () => void; onSave: (days: number[]) => void }) {
  const [days, setDays] = useState<number[]>(selected);
  const toggle = (d: number) => setDays((cur) => cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d]);
  const save = () => {
    if (!days.length) return;
    onSave([...days].sort((a, b) => a - b));
  };
  return (
    <Modal title="Working days" kicker="Timetable" onClose={onClose}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant="gold" onClick={save} disabled={!days.length}><Save className="h-4 w-4" /> Save</Btn></>}>
      <p className="mb-3 text-[12.5px] text-soft">Choose which days the timetable covers. A day you remove isn't deleted — any periods already scheduled on it stay in place, just hidden, until you add that day back.</p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {WEEKDAYS.map((name, d) => (
          <label key={d} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-[12.5px] font-semibold transition-colors ${days.includes(d) ? "border-pine-400 bg-pine-50 text-pine-800 dark:text-mint-100" : "border-mist text-soft hover:border-pine-300"}`}>
            <input type="checkbox" checked={days.includes(d)} onChange={() => toggle(d)} className={checkboxCls} />
            {name}
          </label>
        ))}
      </div>
      {!days.length && <p className="mt-2 text-[11.5px] font-semibold text-rust-600 dark:text-ember-400">Pick at least one day.</p>}
    </Modal>
  );
}

/* Automatic timetable: set lessons per week, generate a draft, review, apply. */
function GenerateTimetableModal({ days, initialGrades, onClose, onShow }: { days: number[]; initialGrades?: string[]; onClose: () => void; onShow: (classId: string, sectionId: string) => void }) {
  const { db, toast, refreshGroup } = useApp();
  const classSubjects = useClassSubjects();
  const year = db.years.find((y) => y.active);
  const yid = year?.id ?? "";
  const [grades, setGrades] = useState<string[]>(() => initialGrades?.length ? initialGrades : db.classes.map((c) => c.id));
  const [mode, setMode] = useState<"fill" | "rebuild">("fill");
  const [weekly, setWeekly] = useState<Record<string, number> | null>(null);
  const [seed, setSeed] = useState(1);
  const [fillAll, setFillAll] = useState(true);
  const [draft, setDraft] = useState<ReturnType<typeof generateBest> | null>(null);
  const [view, setView] = useState("");
  const [busy, setBusy] = useState(false);
  const [copyFrom, setCopyFrom] = useState<string | null>(null);
  const [copyTo, setCopyTo] = useState<string[]>([]);

  const asg = db.assignments.filter((a) => a.yearId === yid);
  const subjectsOf = (cid: string) => [...new Set([
    ...asg.filter((a) => a.classId === cid).map((a) => a.subjectId),
    ...(classSubjects.data ?? []).filter((x) => x.class_id === cid).map((x) => x.subject_id),
  ])].filter((sid) => getSubject(db, sid)).sort((a, b) => (getSubject(db, a)?.name ?? "").localeCompare(getSubject(db, b)?.name ?? ""));
  const wk = (cid: string, sid: string) => `${cid}|${sid}`;
  // Start from saved numbers, else what the current timetable already has.
  useEffect(() => {
    if (!classSubjects.data || weekly) return;
    const w: Record<string, number> = {};
    for (const c of db.classes) for (const sid of subjectsOf(c.id)) {
      const saved = classSubjects.data.find((x) => x.class_id === c.id && x.subject_id === sid)?.weekly;
      const current = Math.max(0, ...c.sections.map((sec) => db.timetable.filter((t) => t.classId === c.id && t.sectionId === sec.id && t.subjectId === sid).length));
      w[wk(c.id, sid)] = saved ?? current;
    }
    setWeekly(w);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [classSubjects.data]);

  // Copy one grade's lessons-per-week to other grades (subjects they share).
  const copyWeekly = () => {
    if (!copyFrom || !weekly) return;
    const from = subjectsOf(copyFrom);
    let n = 0;
    const w = { ...weekly };
    for (const cid of copyTo) for (const sid of subjectsOf(cid)) {
      if (!from.includes(sid)) continue;
      w[wk(cid, sid)] = weekly[wk(copyFrom, sid)] ?? 0; n++;
    }
    setWeekly(w);
    toast(n ? `Copied to ${copyTo.length} grade${copyTo.length > 1 ? "s" : ""}.` : "Those grades have none of the same subjects.");
    setCopyFrom(null); setCopyTo([]);
  };
  const sectionLabel2 = (cid: string, sid: string) => `${getClass(db, cid)?.name ?? ""} ${getClass(db, cid)?.sections.find((x) => x.id === sid)?.name ?? ""}`.trim();
  const teacherOf = (cid: string, sid: string, subj: string) => asg.find((a) => a.classId === cid && a.sectionId === sid && a.subjectId === subj)?.teacherId;

  const run = (sd: number) => {
    if (!weekly) return;
    const sections: GenSection[] = db.classes.filter((c) => grades.includes(c.id)).flatMap((c) => {
      const f = formatForClass(db, c.id);
      const slots = periodSlots(f).flatMap((p, order) => days.filter((d) => !isBlocked(f, d, p.period)).map((d) => ({ day: d, period: p.period, order, span: lessonSpan(db, c.id, p.period)! })));
      // Subjects given a weekly number take the extra lessons; if none has one, all share equally.
      const subs = subjectsOf(c.id);
      const counted = subs.filter((sid) => (weekly[wk(c.id, sid)] ?? 0) > 0);
      return c.sections.map((sec) => ({
        classId: c.id, sectionId: sec.id, label: sectionLabel2(c.id, sec.id), slots,
        fill: fillAll ? (counted.length ? counted : subs).map((sid) => ({ subjectId: sid, teacherId: teacherOf(c.id, sec.id, sid), weight: weekly[wk(c.id, sid)] || 1 })) : undefined,
      }));
    });
    const fixed: GenFixed[] = db.timetable
      .filter((t) => !(mode === "rebuild" && grades.includes(t.classId)))
      .map((t) => ({ classId: t.classId, sectionId: t.sectionId, day: t.day, period: t.period, subjectId: t.subjectId, teacherId: teacherOf(t.classId, t.sectionId, t.subjectId), span: lessonSpan(db, t.classId, t.period) }));
    const demands: GenDemand[] = sections.flatMap((sec) => subjectsOf(sec.classId).map((subj) => {
      const want = weekly[wk(sec.classId, subj)] ?? 0;
      const have = mode === "fill" ? db.timetable.filter((t) => t.classId === sec.classId && t.sectionId === sec.sectionId && t.subjectId === subj).length : 0;
      const tid = teacherOf(sec.classId, sec.sectionId, subj);
      return { classId: sec.classId, sectionId: sec.sectionId, subjectId: subj, subjectName: getSubject(db, subj)?.name ?? "", teacherId: tid, teacherName: db.teachers.find((x) => x.id === tid)?.name, count: Math.max(0, want - have) };
    })).filter((d) => d.count > 0);
    const res = generateBest(sections, demands, fixed, days, sd);
    setDraft(res);
    setView((v) => v || (sections[0] ? `${sections[0].classId}|${sections[0].sectionId}` : ""));
  };

  const apply = async () => {
    if (!draft || !weekly) return;
    setBusy(true);
    try {
      await setWeeklyLessons(grades.flatMap((cid) => subjectsOf(cid).map((sid) => ({ class_id: cid, subject_id: sid, weekly: weekly[wk(cid, sid)] ?? 0 }))));
      const r = await applyGeneratedTimetable(mode, grades, draft.placed.map((l) => ({ class_id: l.classId, section_id: l.sectionId, day: l.day, period: l.period, subject_id: l.subjectId })));
      refreshGroup("timetable");
      classSubjects.refetch();
      toast(`${r.added} lesson${r.added === 1 ? "" : "s"} added to the timetable.`);
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not apply the timetable.", "warn");
    } finally {
      setBusy(false);
    }
  };

  const noTeacher = draft ? new Set(draft.placed.filter((l) => !teacherOf(l.classId, l.sectionId, l.subjectId)).map((l) => `${sectionLabel2(l.classId, l.sectionId)} ${getSubject(db, l.subjectId)?.name}`)) : new Set<string>();
  const total = draft ? draft.placed.length - draft.extra + draft.unplaced.reduce((a, u) => a + u.missing, 0) : 0;

  if (draft) {
    const [vc, vs] = view.split("|");
    const vPeriods = vc ? periodSlots(formatForClass(db, vc)) : [];
    const kept = mode === "fill" || !grades.includes(vc);
    const cellOf = (d: number, p: number) => {
      const n = draft.placed.find((l) => l.classId === vc && l.sectionId === vs && l.day === d && l.period === p);
      if (n) return { subj: getSubject(db, n.subjectId), isNew: true };
      const o = kept ? db.timetable.find((t) => t.classId === vc && t.sectionId === vs && t.day === d && t.period === p) : undefined;
      return o ? { subj: getSubject(db, o.subjectId), isNew: false } : null;
    };
    return (
      <Modal title="Draft timetable" kicker="Generate" wide onClose={onClose}
        footer={<>
          <Btn variant="soft" onClick={() => setDraft(null)}>Back</Btn>
          <Btn variant="soft" onClick={() => { const n = seed + 1; setSeed(n); run(n); }}><RotateCcw className="h-4 w-4" /> Try again</Btn>
          <Btn variant="gold" disabled={busy || !draft.placed.length} onClick={apply}><Check className="h-4 w-4" /> {busy ? "Applying…" : mode === "rebuild" ? "Replace and apply" : "Apply"}</Btn>
        </>}>
        <p className="mb-3 text-[13px] font-semibold text-ink">{draft.placed.length - draft.extra} of {total} lessons placed{draft.extra ? ` · ${draft.extra} extra to fill open periods` : ""}{draft.empty ? ` · ${draft.empty} open period${draft.empty > 1 ? "s" : ""} left empty (no free teacher or no subject)` : ""}{mode === "rebuild" ? " · existing lessons in the chosen grades will be replaced" : " · existing lessons are kept"}.</p>
        {draft.unplaced.length > 0 && (
          <div className="mb-3 rounded-lg border border-gold-200 bg-gold-100/60 px-3 py-2 text-[12px] text-gold-800">
            <p className="mb-1 font-semibold">Not placed</p>
            <ul className="space-y-0.5">{draft.unplaced.map((u, i) => <li key={i}>{sectionLabel2(u.demand.classId, u.demand.sectionId)} · {u.demand.subjectName} ×{u.missing}: {u.reason}</li>)}</ul>
          </div>
        )}
        {noTeacher.size > 0 && <p className="mb-3 text-[12px] text-soft">No teacher assigned yet (placed anyway): {[...noTeacher].join(", ")}.</p>}
        <div className="mb-2 flex items-center gap-2">
          <Select value={view} onChange={(e) => setView(e.target.value)} className="w-56">
            {db.classes.filter((c) => grades.includes(c.id)).flatMap((c) => c.sections.map((sec) => <option key={sec.id} value={`${c.id}|${sec.id}`}>{sectionLabel2(c.id, sec.id)}</option>))}
          </Select>
          <Btn size="sm" variant="ghost" onClick={() => { onShow(vc, vs); }}>Show on page</Btn>
          <span className="ml-auto flex items-center gap-1.5 text-[11px] text-soft"><span className="h-2.5 w-2.5 rounded-sm border border-gold-400 bg-gold-100" /> new</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-[11.5px]">
            <thead><tr><th className="w-14" />{days.map((d) => <th key={d} className="px-1 py-1 text-left font-semibold text-soft">{WEEKDAYS[d].slice(0, 3)}</th>)}</tr></thead>
            <tbody>
              {vPeriods.map((p) => (
                <tr key={p.period}>
                  <td className="py-0.5 font-mono font-bold text-soft">P{p.period}</td>
                  {days.map((d) => {
                    const c = cellOf(d, p.period);
                    if (!c && isBlocked(formatForClass(db, vc), d, p.period)) return <td key={d} className="p-0.5"><div className="rounded-md border border-mist bg-paper px-1.5 py-1 text-soft">Blocked</div></td>;
                    return <td key={d} className="p-0.5"><div className={`truncate rounded-md border px-1.5 py-1 ${c ? (c.isNew ? "border-gold-400 bg-gold-100/70" : "border-pine-200 bg-pine-50") : "border-dashed border-mist"} `}>{c?.subj?.name ?? "\u00a0"}</div></td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Generate timetable" kicker="Timetable" wide onClose={onClose}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant="gold" disabled={!weekly || !grades.length} onClick={() => run(seed)}><Sparkles className="h-4 w-4" /> Generate draft</Btn></>}>
      <p className="mb-1.5 text-[11.5px] font-bold uppercase tracking-wide text-soft">Grades</p>
      <div className="mb-4 flex flex-wrap gap-1.5">
        {db.classes.map((c) => {
          const on = grades.includes(c.id);
          return <button key={c.id} onClick={() => setGrades((g) => on ? g.filter((x) => x !== c.id) : [...g, c.id])} className={`rounded-lg border px-2.5 py-1 text-[12px] font-semibold ${on ? "border-pine-400 bg-pine-50 text-pine-800 dark:text-mint-100" : "border-mist text-soft"}`}>{on && <Check className="mr-1 inline h-3 w-3" />}{c.name}</button>;
        })}
      </div>
      <div className="mb-4 grid gap-2 sm:grid-cols-2">
        {([["fill", "Fill empty slots", "Keeps every lesson already on the timetable."], ["rebuild", "Rebuild", "Replaces the timetable of the chosen grades."]] as const).map(([m, t, d]) => (
          <button key={m} onClick={() => setMode(m)} className={`rounded-lg border px-3 py-2 text-left ${mode === m ? "border-pine-400 bg-pine-50" : "border-mist"}`}>
            <span className="block text-[12.5px] font-bold text-ink">{t}</span><span className="text-[11.5px] text-soft">{d}</span>
          </button>
        ))}
      </div>
      <label className="mb-4 flex cursor-pointer items-start gap-2 text-[12.5px] text-ink">
        <input type="checkbox" className="mt-0.5" checked={fillAll} onChange={(e) => setFillAll(e.target.checked)} />
        <span><span className="font-bold">Fill every open period</span><span className="block text-[11.5px] text-soft">Adds extra lessons beyond the weekly numbers. Blocked periods stay empty.</span></span>
      </label>
      <p className="mb-1.5 text-[11.5px] font-bold uppercase tracking-wide text-soft">Lessons per week</p>
      {!weekly ? <SkeletonForm rows={4} /> : (
        <div className="space-y-3">
          {db.classes.filter((c) => grades.includes(c.id)).map((c) => {
            const subs = subjectsOf(c.id);
            const sum = subs.reduce((a, sid) => a + (weekly[wk(c.id, sid)] ?? 0), 0);
            const slots = periodSlots(formatForClass(db, c.id)).reduce((n, p) => n + days.filter((d) => !isBlocked(formatForClass(db, c.id), d, p.period)).length, 0);
            return (
              <div key={c.id} className="rounded-lg border border-mist p-2.5">
                <p className="mb-1.5 flex items-center gap-2 text-[12.5px] font-bold text-ink">{c.name}
                  <span className={`ml-auto font-semibold ${sum > slots ? "text-rust-600 dark:text-ember-400" : "text-soft"}`}>{sum} / {slots} slots</span>
                  {subs.length > 0 && db.classes.length > 1 && <Btn size="sm" variant="ghost" onClick={() => { setCopyFrom(copyFrom === c.id ? null : c.id); setCopyTo([]); }}><Copy className="h-3.5 w-3.5" /> Copy to…</Btn>}
                </p>
                {copyFrom === c.id && (
                  <div className="mb-2 rounded-lg bg-paper p-2">
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {db.classes.filter((o) => o.id !== c.id).map((o) => {
                        const on = copyTo.includes(o.id);
                        return <button key={o.id} onClick={() => setCopyTo((t) => on ? t.filter((x) => x !== o.id) : [...t, o.id])} className={`rounded-lg border px-2.5 py-1 text-[12px] font-semibold ${on ? "border-pine-400 bg-pine-50 text-pine-800 dark:text-mint-100" : "border-mist bg-card text-soft"}`}>{on && <Check className="mr-1 inline h-3 w-3" />}{o.name}</button>;
                      })}
                    </div>
                    <div className="flex items-center gap-2">
                      <Btn size="sm" variant="soft" onClick={() => setCopyTo(db.classes.filter((o) => o.id !== c.id).map((o) => o.id))}>All grades</Btn>
                      <Btn size="sm" variant="gold" disabled={!copyTo.length} onClick={copyWeekly}><Copy className="h-3.5 w-3.5" /> Copy</Btn>
                      <span className="text-[11px] text-soft">Copies numbers for subjects both grades have.</span>
                    </div>
                  </div>
                )}
                {subs.length === 0 ? <p className="text-[11.5px] text-soft">No subjects assigned to this grade yet.</p> : (
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 sm:grid-cols-3">
                    {subs.map((sid) => (
                      <label key={sid} className="flex items-center gap-2 text-[12px] text-ink">
                        <span className="min-w-0 flex-1 truncate">{getSubject(db, sid)?.name}</span>
                        <TextInput type="number" min={0} max={40} value={weekly[wk(c.id, sid)] ?? 0} className="w-16"
                          onChange={(e) => setWeekly((w) => ({ ...w!, [wk(c.id, sid)]: Math.max(0, Math.min(40, Number(e.target.value) || 0)) }))} />
                      </label>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Modal>
  );
}

type EditSlot = BellSlot & { orig: number | null };
type EditFormat = { id: string; name: string; classIds: string[]; slots: EditSlot[]; blocked?: string[]; isNew?: boolean };

/* Time formats: named period/break layouts, each linked to grades. Lessons
   follow their period when periods are reordered or removed. */
function TimeFormatsModal({ initialClassId, onClose }: { initialClassId: string; onClose: () => void }) {
  const { db, toast, reconnect, refreshGroup } = useApp();
  const original = formatsOf(db);
  const [formats, setFormats] = useState<EditFormat[]>(() => original.map((f) => ({
    ...f, classIds: [...f.classIds], slots: f.slots.map((sl) => ({ ...sl, end: sl.end ?? "", orig: sl.kind === "period" ? sl.period! : null })),
  })));
  const [sel, setSel] = useState(() => formatForClass(db, initialClassId).id);
  const [saving, setSaving] = useState(false);
  const cur = formats.find((f) => f.id === sel) ?? formats[0];
  const patch = (fn: (f: EditFormat) => EditFormat) => setFormats((all) => all.map((f) => f.id === cur.id ? fn(f) : f));
  const setSlot = (i: number, p: Partial<EditSlot>) => patch((f) => ({ ...f, slots: f.slots.map((x, j) => j === i ? { ...x, ...p } : x) }));
  const move = (i: number, d: number) => patch((f) => {
    const slots = [...f.slots]; const j = i + d;
    if (j < 0 || j >= slots.length) return f;
    [slots[i], slots[j]] = [slots[j], slots[i]];
    return { ...f, slots };
  });
  const addSlot = (kind: "period" | "break") => patch((f) => ({
    ...f, slots: [...f.slots, { kind, time: f.slots.at(-1)?.end || "", end: "", name: kind === "break" ? "Break" : undefined, orig: null }],
  }));
  const toggleClass = (cid: string) => setFormats((all) => all.map((f) =>
    f.id === cur.id ? { ...f, classIds: f.classIds.includes(cid) ? f.classIds.filter((x) => x !== cid) : [...f.classIds, cid] }
      : { ...f, classIds: f.classIds.filter((x) => x !== cid) }));
  const addFormat = () => {
    const id = `bf-${Date.now().toString(36)}`;
    const base = formats[0];
    setFormats((all) => [...all, { id, name: `Format ${all.length + 1}`, classIds: [], isNew: true,
      slots: base.slots.map((x) => ({ ...x, orig: null })) }]);
    setSel(id);
  };
  const removeFormat = () => { setFormats((all) => all.filter((f) => f.id !== cur.id)); setSel("default"); };

  const fmtOfClass = (list: { id: string; classIds: string[] }[], cid: string) => list.find((f) => f.id !== "default" && f.classIds.includes(cid))?.id ?? "default";
  const numbered = (f: EditFormat) => { let n = 0; return f.slots.map((x) => x.kind === "period" ? ++n : 0); };
  // Per grade: old period number -> new number (lessons in unmapped periods are removed).
  const planFor = (cid: string) => {
    const before = fmtOfClass(original, cid), after = fmtOfClass(formats, cid);
    const f = formats.find((x) => x.id === after)!, nums = numbered(f);
    const map: Record<string, number> = {};
    f.slots.forEach((x, i) => {
      if (x.kind !== "period") return;
      if (before === after) { if (x.orig != null) map[String(x.orig)] = nums[i]; }
      else map[String(nums[i])] = nums[i];
    });
    return map;
  };
  const lessonsOf = (cid: string) => db.timetable.filter((t) => t.classId === cid);
  const plans = db.classes.map((c) => ({ cid: c.id, map: planFor(c.id) }));
  const dropped = plans.reduce((n, p) => n + lessonsOf(p.cid).filter((t) => !(String(t.period) in p.map)).length, 0);

  const problem = (() => {
    for (const f of formats) {
      if (!f.name.trim()) return "Every format needs a name.";
      if (!f.slots.some((x) => x.kind === "period")) return `"${f.name}" needs at least one period.`;
      if (f.slots.some((x) => !x.time)) return `Every row in "${f.name}" needs a start time.`;
      if (f.slots.some((x) => x.end && x.end <= x.time)) return `In "${f.name}", an end time is before its start time.`;
      if (f.slots.some((x) => x.kind === "break" && !x.name?.trim())) return `Name every break in "${f.name}".`;
    }
    return "";
  })();

  const save = async () => {
    if (problem) return;
    setSaving(true);
    try {
      const groups = new Map<string, string[]>();
      for (const p of plans) {
        const lessons = lessonsOf(p.cid);
        const changes = lessons.some((t) => p.map[String(t.period)] !== t.period);
        if (!changes) continue;
        const k = JSON.stringify(p.map);
        groups.set(k, [...(groups.get(k) ?? []), p.cid]);
      }
      for (const [k, cids] of groups) await remapTimetablePeriods(JSON.parse(k), cids);
      await saveBellFormats(formats.map((f) => {
        const nums = numbered(f);
        return {
          id: f.id, name: f.name.trim(), classIds: f.id === "default" ? [] : f.classIds,
          blocked: (f.blocked ?? []).flatMap((k) => {
            const [day, period] = k.split(":").map(Number);
            const i = f.slots.findIndex((x) => x.kind === "period" && x.orig === period);
            return i < 0 ? [] : [blockKey(day, nums[i])];
          }),
          slots: f.slots.map((x, i): BellSlot => x.kind === "period"
            ? { kind: "period", period: nums[i], time: x.time, ...(x.end ? { end: x.end } : {}) }
            : { kind: "break", name: x.name!.trim(), time: x.time, ...(x.end ? { end: x.end } : {}) }),
        };
      }));
      await reconnect();
      refreshGroup("timetable");
      toast("Time formats saved.");
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not save time formats.", "warn");
    } finally {
      setSaving(false);
    }
  };

  const nums = numbered(cur);
  const defaultGrades = db.classes.filter((c) => fmtOfClass(formats, c.id) === "default").map((c) => c.name);
  return (
    <Modal title="Time formats" kicker="Timetable" wide onClose={onClose}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant={dropped ? "danger" : "gold"} onClick={save} disabled={!!problem || saving}><Save className="h-4 w-4" /> {saving ? "Saving…" : "Save"}</Btn></>}>
      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        {formats.map((f) => (
          <button key={f.id} onClick={() => setSel(f.id)} className={`rounded-lg border px-3 py-1.5 text-[12.5px] font-semibold ${f.id === cur.id ? "border-pine-400 bg-pine-50 text-pine-800 dark:text-mint-100" : "border-mist text-soft hover:border-pine-300"}`}>{f.name || "Untitled"}</button>
        ))}
        <Btn size="sm" variant="ghost" onClick={addFormat}><Plus className="h-3.5 w-3.5" /> New format</Btn>
      </div>

      <div className="mb-4 flex items-end gap-2">
        <Field label="Name" className="flex-1"><TextInput value={cur.name} onChange={(e) => patch((f) => ({ ...f, name: e.target.value }))} /></Field>
        {cur.id !== "default" && <Btn variant="dangerSoft" onClick={removeFormat}><Trash2 className="h-3.5 w-3.5" /> Delete format</Btn>}
      </div>

      <p className="mb-1.5 text-[11.5px] font-bold uppercase tracking-wide text-soft">Grades</p>
      {cur.id === "default" ? (
        <p className="mb-4 text-[12.5px] text-soft">Used by every grade not linked to another format{defaultGrades.length ? `: ${defaultGrades.join(", ")}` : " (none right now)"}.</p>
      ) : (
        <div className="mb-4 flex flex-wrap gap-1.5">
          {db.classes.map((c) => {
            const on = cur.classIds.includes(c.id);
            const other = !on ? formats.find((f) => f.id !== "default" && f.classIds.includes(c.id)) : null;
            return (
              <button key={c.id} onClick={() => toggleClass(c.id)} title={other ? `Now in ${other.name}` : undefined}
                className={`rounded-lg border px-2.5 py-1 text-[12px] font-semibold ${on ? "border-pine-400 bg-pine-50 text-pine-800 dark:text-mint-100" : "border-mist text-soft hover:border-pine-300"}`}>
                {on && <Check className="mr-1 inline h-3 w-3" />}{c.name}{other ? <span className="ml-1 font-normal text-soft/70">({other.name})</span> : null}
              </button>
            );
          })}
        </div>
      )}

      <p className="mb-1.5 text-[11.5px] font-bold uppercase tracking-wide text-soft">Day</p>
      <div className="space-y-1.5">
        {cur.slots.map((x, i) => (
          <div key={i} className={`flex items-center gap-2 rounded-lg px-2 py-1 ${x.kind === "break" ? "bg-paper" : ""}`}>
            {x.kind === "period"
              ? <span className="w-28 shrink-0 font-mono text-[12px] font-bold text-soft">P{nums[i]}</span>
              : <TextInput value={x.name ?? ""} onChange={(e) => setSlot(i, { name: e.target.value })} className="w-28 shrink-0" placeholder="Break name" />}
            <TextInput type="time" value={x.time} onChange={(e) => setSlot(i, { time: e.target.value })} className="flex-1" aria-label="Start" />
            <span className="text-soft">–</span>
            <TextInput type="time" value={x.end ?? ""} onChange={(e) => setSlot(i, { end: e.target.value })} className="flex-1" aria-label="End" />
            <Btn size="sm" variant="ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up"><ChevronUp className="h-3.5 w-3.5" /></Btn>
            <Btn size="sm" variant="ghost" disabled={i === cur.slots.length - 1} onClick={() => move(i, 1)} aria-label="Move down"><ChevronDown className="h-3.5 w-3.5" /></Btn>
            <Btn size="sm" variant="ghost" onClick={() => patch((f) => ({ ...f, slots: f.slots.filter((_, j) => j !== i) }))} aria-label="Remove"><Trash2 className="h-3.5 w-3.5" /></Btn>
          </div>
        ))}
      </div>
      <div className="mt-3 flex gap-2">
        <Btn size="sm" variant="soft" onClick={() => addSlot("period")}><Plus className="h-3.5 w-3.5" /> Period</Btn>
        <Btn size="sm" variant="soft" onClick={() => addSlot("break")}><Plus className="h-3.5 w-3.5" /> Break</Btn>
      </div>
      {problem && <p className="mt-3 text-[11.5px] font-semibold text-rust-600 dark:text-ember-400">{problem}</p>}
      {dropped > 0 && <p className="mt-3 rounded-lg border border-rust-200 bg-rust-50 px-3 py-2 text-[11.5px] font-semibold text-rust-700 dark:text-ember-300">{dropped} lesson{dropped > 1 ? "s" : ""} in removed periods will be deleted.</p>}
    </Modal>
  );
}

function TimetableCellModal({ day, period, classId, sectionId, existing, availableSubjects, onClose }: {
  day: number; period: number; classId: string; sectionId: string; existing?: TimetableEntry; availableSubjects: string[]; onClose: () => void;
}) {
  const { db, update, toast, currentUser } = useApp();
  const confirm = useConfirm();
  const [subjectId, setSubjectId] = useState(existing?.subjectId ?? availableSubjects[0] ?? "");
  const [room, setRoom] = useState(existing?.room ?? "");
  const [confirmConflict, setConfirmConflict] = useState(false);
  const yearId = db.years.find((y) => y.active)?.id ?? "";

  const teacher = subjectId ? teacherFor(db, yearId, classId, sectionId, subjectId) : undefined;
  // Same teacher, same day & period, some OTHER class/section — a double
  // booking. Looked up by resolving each other slot's own teacher the same
  // way (timetable entries don't store a teacher id directly, only a
  // subject — the teacher comes from that class/section/subject's
  // assignment), not by anything TimetableCellModal already had cached.
  const conflicts = teacher
    ? db.timetable.filter((t) => {
        if (t.day !== day) return false;
        if (t.classId === classId && t.sectionId === sectionId) return false;
        // Grades can use different time formats: compare real times.
        const a = lessonSpan(db, classId, period), b = lessonSpan(db, t.classId, t.period);
        if (a && b ? !(a[0] < b[1] && b[0] < a[1]) : t.period !== period) return false;
        return teacherFor(db, yearId, t.classId, t.sectionId, t.subjectId)?.id === teacher.id;
      })
    : [];

  const doSave = () => {
    update((d) => {
      const i = d.timetable.findIndex((t) => t.classId === classId && t.sectionId === sectionId && t.day === day && t.period === period);
      if (i >= 0) d.timetable[i] = { ...d.timetable[i], subjectId, room: room.trim() };
      else d.timetable.push({ id: uid(), classId, sectionId, day, period, subjectId, room: room.trim() });
      pushAudit(d, currentUser, "timetable.update", `${WEEKDAYS[day]} P${period} · ${getClass(db, classId)?.name}`);
    });
    toast("Timetable updated.");
    onClose();
  };

  const save = () => {
    if (!subjectId) { toast("Choose a subject.", "warn"); return; }
    if (conflicts.length && !confirmConflict) { setConfirmConflict(true); return; }
    doSave();
  };
  const clear = async () => {
    const ok = await confirm({
      title: "Clear this period?",
      body: `${WEEKDAYS[day]} · Period ${period} will be emptied in the timetable.`,
      confirmLabel: "Clear period",
      variant: "danger",
    });
    if (!ok) return;
    update((d) => { d.timetable = d.timetable.filter((t) => !(t.classId === classId && t.sectionId === sectionId && t.day === day && t.period === period)); });
    toast("Period cleared.");
    onClose();
  };

  return (
    <Modal title={`${WEEKDAYS[day]} · Period ${period}`} kicker={sectionLabel(db, classId, sectionId)} onClose={onClose}
      footer={<>
        {existing && <Btn variant="dangerSoft" onClick={clear}><Trash2 className="h-4 w-4" /> Clear</Btn>}
        <Btn variant="soft" onClick={onClose}>Cancel</Btn>
        <Btn variant="gold" onClick={save}><Save className="h-4 w-4" /> Save</Btn>
      </>}>
      <Field label="Subject" required>
        <Select value={subjectId} onChange={(e) => { setSubjectId(e.target.value); setConfirmConflict(false); }}>
          {availableSubjects.length === 0 && <option value="">No assignments for this class/section</option>}
          {availableSubjects.map((sid) => <option key={sid} value={sid}>{getSubject(db, sid)?.name}</option>)}
        </Select>
      </Field>
      <Field label="Room" className="mt-3"><TextInput value={room} onChange={(e) => setRoom(e.target.value)} placeholder="e.g. R-201" /></Field>

      {conflicts.length > 0 && (
        <div className="anim-rise mt-3 flex gap-2.5 rounded-xl border border-rust-200 bg-rust-50 px-3.5 py-3">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rust-600 dark:text-ember-400" />
          <div className="min-w-0 text-[12.5px] leading-relaxed text-rust-800">
            <p className="font-bold">{teacher!.name} is already teaching this period</p>
            <ul className="mt-1 space-y-0.5">
              {conflicts.map((t) => (
                <li key={t.id}>{sectionLabel(db, t.classId, t.sectionId)} · {getSubject(db, t.subjectId)?.name}{t.room ? ` · ${t.room}` : ""}</li>
              ))}
            </ul>
            <p className="mt-1.5 text-rust-700/80 dark:text-ember-300/80">Pick a different subject, or Save again to assign them here too.</p>
          </div>
        </div>
      )}

      {confirmConflict && (
        <Modal title="Double-book this teacher?" kicker={teacher?.name} onClose={() => setConfirmConflict(false)}
          footer={<><Btn variant="soft" onClick={() => setConfirmConflict(false)}>Go back</Btn><Btn variant="danger" onClick={doSave}><Save className="h-4 w-4" /> Assign anyway</Btn></>}>
          <div className="flex gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-rust-100"><AlertTriangle className="h-5 w-5 text-rust-600 dark:text-ember-400" /></div>
            <div className="text-[13px] leading-relaxed text-ink">
              <p><strong>{teacher?.name}</strong> is already scheduled for {WEEKDAYS[day]} · Period {period}, at:</p>
              <ul className="mt-2 space-y-1 rounded-lg border border-mist bg-paper/60 px-3 py-2">
                {conflicts.map((t) => (
                  <li key={t.id} className="flex items-center justify-between">
                    <span className="font-semibold">{sectionLabel(db, t.classId, t.sectionId)}</span>
                    <span className="text-soft">{getSubject(db, t.subjectId)?.name}{t.room ? ` · ${t.room}` : ""}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-soft">Assigning them here too means they'd need to be in two places at once. Go back to pick a different subject, or assign anyway if this is intentional (e.g. a co-taught or combined class).</p>
            </div>
          </div>
        </Modal>
      )}
    </Modal>
  );
}

/* =========================================================================
   ATTENDANCE
   Teacher/admin: mark a daily register. Student/guardian: view stats & history.
   ========================================================================= */
export function AttendancePage() {
  const { db, currentUser, yearId, toast } = useApp();
  const role = currentUser?.role ?? "admin";

  if (role === "student" || role === "guardian") {
    return <AttendanceViewer />;
  }

  if (!hasPermission(db, currentUser, "attendance.view")) {
    return <AccessDenied required="attendance.view" reason="Your role doesn't include this permission. Ask an administrator to grant it in Roles & permissions if you need it." />;
  }

  const canManagePerm = hasPermission(db, currentUser, "attendance.manage");
  const isAdmin = role === "admin";
  const pairs = teacherPairs(db, currentUser);
  const classIds = isAdmin ? db.classes.map((c) => c.id) : [...new Set(pairs.map((p) => p.classId))];

  const [classId, setClassId] = useState(classIds[0] ?? "");
  const cls = getClass(db, classId);
  const sectionOptionsForClass = isAdmin
    ? (cls?.sections ?? [])
    : (cls?.sections ?? []).filter((s) => pairs.some((p) => p.classId === classId && p.sectionId === s.id));
  const [sectionId, setSectionId] = useState(sectionOptionsForClass[0]?.id ?? "");
  // Open on the latest working day (a Saturday/Sunday visit lands on Friday), and
  // only allow marking on days the school has configured as working days.
  const [date, setDate] = useState(() => latestWorkingDay(db, todayISO()));
  const dayOpen = isWorkingDay(db, date);
  const canManage = canManagePerm && dayOpen;
  const [savingAll, setSavingAll] = useState(false);
  const [marks, setMarks] = useState<Record<string, AttendanceStatus>>({});
  // The server's own copy — what "marks" looked like right after the last
  // load/save. Diffing against it is how we know what's actually dirty and
  // need never be re-derived from a network round trip.
  const [savedMarks, setSavedMarks] = useState<Record<string, AttendanceStatus>>({});
  const confirm = useConfirm();

  const isDirty = Object.keys({ ...marks, ...savedMarks }).some((sid) => (marks[sid] ?? null) !== (savedMarks[sid] ?? null));

  const confirmDiscardAttendance = async () => {
    if (!isDirty) return true;
    return confirm({
      title: "Discard unsaved attendance?",
      body: "You have unsaved attendance for this class, section or date. Switching now will discard those marks unless you save first.",
      confirmLabel: "Discard changes",
      cancelLabel: "Keep editing",
      variant: "danger",
    });
  };

  const changeClassId = async (id: string) => { if (await confirmDiscardAttendance()) setClassId(id); };
  const changeSectionId = async (id: string) => { if (await confirmDiscardAttendance()) setSectionId(id); };
  const changeDate = async (d: string) => { if (await confirmDiscardAttendance()) setDate(d); };

  useEffect(() => {
    const opts = isAdmin
      ? (getClass(db, classId)?.sections ?? [])
      : (getClass(db, classId)?.sections ?? []).filter((s) => pairs.some((p) => p.classId === classId && p.sectionId === s.id));
    if (!opts.some((s) => s.id === sectionId)) setSectionId(opts[0]?.id ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [classId]);

  const registerQuery = useRegister(classId || null, sectionId || null, date);
  const registerRows = Array.isArray((registerQuery.data as any)?.rows) ? ((registerQuery.data as any).rows as Array<{student_id:string;full_name:string;roll_number:number|null;status:string}>) : [];
  const registerMap = useMemo(() => new Map(registerRows.map((r) => [r.student_id, r.status as AttendanceStatus])), [registerRows]);

  useEffect(() => {
    const next: Record<string, AttendanceStatus> = {};
    for (const row of registerRows) if (["present","absent","late","excused"].includes(row.status)) next[row.student_id] = row.status as AttendanceStatus;
    setMarks(next);
    setSavedMarks(next);
  }, [registerQuery.dataUpdatedAt, classId, sectionId, date]);

  // Local-only — no network call. "Save attendance" below is what persists it.
  const setMark = (studentId: string, status: AttendanceStatus) => {
    if (!canManage) return;
    setMarks((prev) => ({ ...prev, [studentId]: status }));
  };

  const markAllPresent = () => {
    if (!canManage) return;
    setMarks((prev) => {
      const next = { ...prev };
      registerRows.forEach((r) => { if (!next[r.student_id]) next[r.student_id] = "present"; });
      return next;
    });
  };

  const saveAttendance = async () => {
    if (!canManage || !yearId || !classId || !sectionId || !isDirty) return;
    setSavingAll(true);
    try {
      await saveRegister({ yearId, classId, sectionId, day: date, marks });
      await registerQuery.refetch();
      toast("Attendance saved.");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not save attendance.", "warn");
    } finally {
      setSavingAll(false);
    }
  };

  const counts = { present: 0, absent: 0, late: 0, excused: 0, unmarked: 0 };
  registerRows.forEach((r) => {
    const m = marks[r.student_id] ?? registerMap.get(r.student_id);
    if (m === "present") counts.present++;
    else if (m === "absent") counts.absent++;
    else if (m === "late") counts.late++;
    else if (m === "excused") counts.excused++;
    else counts.unmarked++;
  });

  if (classIds.length === 0) {
    return <AccessDenied required="attendance.manage / a teaching assignment" reason="You aren't assigned to any class-section yet." />;
  }

  return (
    <div className="mx-auto max-w-5xl">
      <PageHead kicker="Attendance" title="Students Attendance" sub="Mark present, absent or late for each student, then save. Unmarked students count as not yet recorded.">
        <Field label="Class" className="w-36"><Select value={classId} onChange={(e) => void changeClassId(e.target.value)}>{classIds.map((id) => <option key={id} value={id}>{getClass(db, id)?.name}</option>)}</Select></Field>
        <Field label="Section" className="w-28"><Select value={sectionId} onChange={(e) => void changeSectionId(e.target.value)}>{sectionOptionsForClass.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        <Field label="Date" className="w-40"><TextInput type="date" value={date} onChange={(e) => void changeDate(e.target.value)} max={todayISO()} /></Field>
      </PageHead>

      {!dayOpen && (
        <div className="anim-rise mb-4 flex items-start gap-2 rounded-xl border border-mist bg-gold-100 px-4 py-3 text-[13px] text-gold-700 dark:text-gold-300">
          <CalendarRange className="mt-0.5 h-4 w-4 shrink-0" />
          <p><b>{new Date(`${date}T00:00:00`).toLocaleDateString("en-US", { weekday: "long" })} is not a working day</b>, so attendance can't be marked. Pick a working day, or change the school's working days in Settings → Working days.</p>
        </div>
      )}

      {registerQuery.isPending ? (
        <><div className="anim-rise mb-4"><SkeletonCards n={4} /></div><SkeletonPanel rows={8} /></>
      ) : registerQuery.isError ? (
        <Panel><EmptyState icon={<CalendarCheck2 className="h-5 w-5" />} title="Attendance could not be loaded" body="Please retry this class, section or date." action={<Btn onClick={() => void registerQuery.refetch()}>Retry</Btn>} /></Panel>
      ) : (
        <>
          <div className="anim-rise mb-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
            <Stat label="Present" value={counts.present} tone="pine" icon={<UserCheck className="h-4.5 w-4.5" />} />
            <Stat label="Absent" value={counts.absent} tone="rust" icon={<UserX className="h-4.5 w-4.5" />} />
            <Stat label="Late" value={counts.late} tone="gold" icon={<ClockIcon className="h-4.5 w-4.5" />} />
            <Stat label="Excused" value={counts.excused} tone="steel" icon={<CalendarCheck2 className="h-4.5 w-4.5" />} />
            <Stat label="Unmarked" value={counts.unmarked} tone="steel" icon={<CalendarCheck2 className="h-4.5 w-4.5" />} />
          </div>

          <Panel className="anim-rise overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-mist bg-paper/60 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <p className="whitespace-nowrap text-[12.5px] font-bold text-ink">{sectionLabel(db, classId, sectionId)} · {fmtDate(date)}</p>
                {isDirty && <Chip tone="gold"><ClockIcon className="h-3 w-3" /> Unsaved</Chip>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {canManage && <Btn size="sm" variant="soft" disabled={savingAll || registerRows.length === 0} onClick={markAllPresent}><CheckCircle2 className="h-3.5 w-3.5" /> Mark rest present</Btn>}
                {canManage && (
                  <Btn size="sm" variant="gold" busy={savingAll} disabled={!isDirty || savingAll} onClick={() => void saveAttendance()}>
                    <Check className="h-3.5 w-3.5" /> Save attendance
                  </Btn>
                )}
              </div>
            </div>
            <div className="attendance-table-wrap">
              <table className="attendance-table">
                <thead className="border-b border-mist bg-paper/60"><tr><th className={`${thCls()} w-12 whitespace-nowrap`}>#</th><th className={`${thCls()} min-w-[260px] whitespace-nowrap`}>Student</th><th className={`${thCls()} min-w-[260px] whitespace-nowrap text-center`}>Status</th></tr></thead>
                <tbody className="divide-y divide-mist/70">
                  {registerRows.map((s, i) => {
                    const m = marks[s.student_id] ?? registerMap.get(s.student_id);
                    return (
                      <tr key={s.student_id} className="transition-colors hover:bg-pine-50/40">
                        <td className={`${tdCls()} whitespace-nowrap tnum text-soft`}>{i + 1}</td>
                        <td className={`${tdCls()} whitespace-nowrap`}><span className="flex items-center gap-2.5 whitespace-nowrap"><UserAvatar name={s.full_name} role="student" size={30} /><span className="whitespace-nowrap font-bold text-ink">{s.full_name}</span></span></td>
                        <td className={`${tdCls()} text-center`}>
                          <span className="inline-flex min-w-max gap-1 whitespace-nowrap">
                            {(["present", "late", "excused", "absent"] as AttendanceStatus[]).map((st) => (
                              <button key={st} type="button" disabled={!canManage || savingAll} onClick={() => setMark(s.student_id, st)}
                                className={`shrink-0 cursor-pointer whitespace-nowrap rounded-md border px-2.5 py-1 text-[11px] font-bold capitalize transition-all disabled:cursor-not-allowed ${m === st ? (st === "present" ? "border-pine-700 bg-pine-700 text-white" : st === "late" ? "border-gold-500 bg-gold-500 text-white" : st === "excused" ? "border-steel-700 bg-steel-700 text-white" : "border-rust-600 bg-rust-600 text-white") : "border-mist bg-card text-soft hover:border-pine-300"}`}>
                                {st}
                              </button>
                            ))}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                  {registerRows.length === 0 && <tr><td colSpan={3}><EmptyState icon={<CalendarCheck2 className="h-5 w-5" />} title="No students in this section" body="Enroll students into this class/section first." /></td></tr>}
                </tbody>
              </table>
            </div>
          </Panel>
        </>
      )}
    </div>
  );
}

/** Read-only attendance view for students (own record) and guardians (per child). */
function AttendanceViewer() {
  const { db, currentUser } = useApp();
  const role = currentUser?.role;
  const viewPerm = role === "guardian" ? "attendance.view_children" : "attendance.view";
  if (!hasPermission(db, currentUser, viewPerm)) {
    return <AccessDenied required={viewPerm} reason="Your role doesn't include this permission. Ask an administrator to grant it in Roles & permissions if you need it." />;
  }
  const kids = role === "guardian" ? childrenOf(db, currentUser) : (studentOf(db, currentUser) ? [studentOf(db, currentUser)!] : []);
  const [selId, setSelId] = useState(kids[0]?.id ?? "");
  const student = kids.find((k) => k.id === selId) ?? kids[0];

  if (!student) return <AccessDenied required="students.view_self / students.view_children" reason="No linked student record was found." />;

  const stats = attendanceStats(db, student.id);
  const history = db.attendance
    .filter((r) => student.enrollment && r.classId === student.enrollment.classId && r.sectionId === student.enrollment.sectionId && r.marks[student.id])
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 30);

  return (
    <div className="mx-auto max-w-3xl">
      <PageHead kicker="Attendance" title={role === "guardian" ? "Students Attendance" : "My attendance"} sub="Present, late and absent counts across the academic year.">
        {role === "guardian" && kids.length > 1 && (
          <Field label="Child" className="w-48"><Select value={selId} onChange={(e) => setSelId(e.target.value)}>{kids.map((k) => <option key={k.id} value={k.id}>{shortName(k)}</option>)}</Select></Field>
        )}
      </PageHead>

      <div className="anim-rise mb-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Stat label="Present" value={stats.present} tone="pine" icon={<UserCheck className="h-4.5 w-4.5" />} />
        <Stat label="Late" value={stats.late} tone="gold" icon={<ClockIcon className="h-4.5 w-4.5" />} />
        <Stat label="Excused" value={stats.excused} tone="steel" icon={<CalendarCheck2 className="h-4.5 w-4.5" />} />
        <Stat label="Absent" value={stats.absent} tone="rust" icon={<UserX className="h-4.5 w-4.5" />} />
        <Stat label="Attendance rate" value={`${stats.pct}%`} tone="steel" icon={<CalendarCheck2 className="h-4.5 w-4.5" />} />
      </div>

      <Panel className="anim-rise overflow-hidden">
        <div className="attendance-table-wrap">
          <table className="attendance-table">
            <thead className="border-b border-mist bg-paper/60"><tr><th className={`${thCls()} min-w-[240px] whitespace-nowrap`}>Date</th><th className={`${thCls()} min-w-[240px] whitespace-nowrap text-center`}>Status</th></tr></thead>
            <tbody className="divide-y divide-mist/70">
            {history.map((r) => (
              <tr key={r.date}><td className={tdCls()}>{fmtDate(r.date)}</td><td className={`${tdCls()} text-center`}><Chip tone={r.marks[student.id] === "present" ? "pine" : r.marks[student.id] === "late" ? "gold" : r.marks[student.id] === "excused" ? "steel" : "rust"}>{r.marks[student.id]}</Chip></td></tr>
            ))}
            {history.length === 0 && <tr><td colSpan={2}><EmptyState icon={<CalendarCheck2 className="h-5 w-5" />} title="No attendance recorded yet" body="Records will appear here once the register is taken." /></td></tr>}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}

/* =========================================================================
   TEACHER–SUBJECT ASSIGNMENTS
   Admin: full CRUD. Teacher/student/guardian: read-only, scoped to them.
   ========================================================================= */
export function AssignmentsPage() {
  const { db, currentUser } = useApp();
  const role = currentUser?.role ?? "admin";

  if (role !== "admin") {
    if (!hasPermission(db, currentUser, "assignments.view")) {
      return <AccessDenied required="assignments.view" reason="Your role doesn't include this permission. Ask an administrator to grant it in Roles & permissions if you need it." />;
    }
    return <AssignmentsReadOnly />;
  }

  if (!hasPermission(db, currentUser, "academics.manage")) {
    return <AccessDenied required="academics.manage" reason="You don't have permission to manage teacher assignments." />;
  }

  return <AdminAssignments />;
}

/** Teachers, students and guardians: who teaches what, grouped by class and section. */
function AssignmentsReadOnly() {
  const { db, currentUser } = useApp();
  const role = currentUser?.role;
  type Row = { classId: string; sectionId: string; subjectId: string; teacherId: string };
  const groups = new Map<string, { classId: string; sectionId: string; who: string[]; rows: Map<string, Row> }>();
  const add = (r: Row, who?: string) => {
    const k = `${r.classId}|${r.sectionId}`;
    const g = groups.get(k) ?? { classId: r.classId, sectionId: r.sectionId, who: [] as string[], rows: new Map<string, Row>() };
    if (who && !g.who.includes(who)) g.who.push(who);
    g.rows.set(r.subjectId, r); // one row per subject, however many children share the section
    groups.set(k, g);
  };
  if (role === "teacher") {
    for (const p of teacherPairs(db, currentUser)) for (const sid of p.subjectIds) add({ classId: p.classId, sectionId: p.sectionId, subjectId: sid, teacherId: currentUser!.teacherId! });
  } else if (role === "student") {
    const s = studentOf(db, currentUser);
    if (s?.enrollment) for (const a of db.assignments.filter((a) => a.classId === s.enrollment!.classId && a.sectionId === s.enrollment!.sectionId)) add(a);
  } else if (role === "guardian") {
    for (const c of childrenOf(db, currentUser)) {
      if (!c.enrollment) continue;
      for (const a of db.assignments.filter((a) => a.classId === c.enrollment!.classId && a.sectionId === c.enrollment!.sectionId)) add(a, shortName(c));
    }
  }
  const levelOf = (id: string) => getClass(db, id)?.level ?? 0;
  const list = Array.from(groups.values()).sort((a, b) => levelOf(a.classId) - levelOf(b.classId) || sectionShort(db, a.classId, a.sectionId).localeCompare(sectionShort(db, b.classId, b.sectionId)));
  const subjName = (id: string) => getSubject(db, id)?.name ?? "";

  return (
    <div className="mx-auto max-w-4xl">
      <PageHead kicker="Academics" title={role === "teacher" ? "My classes" : "Teachers"} sub={role === "teacher" ? "The subjects and sections you teach this year." : "Who teaches each subject."} />
      {list.length === 0 ? (
        <Panel className="anim-rise"><EmptyState icon={<ClipboardList className="h-5 w-5" />} title="Nothing assigned yet" body="This shows once the office assigns teachers." /></Panel>
      ) : (
        <div className="space-y-4">
          {list.map((g) => (
            <Panel key={`${g.classId}|${g.sectionId}`} className="anim-rise overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-mist bg-paper/60 px-4 py-2.5">
                <p className="font-display text-[14.5px] font-bold text-ink">{sectionShort(db, g.classId, g.sectionId)}</p>
                {g.who.length > 0 && <span className="text-[12px] text-soft">{g.who.join(", ")}</span>}
              </div>
              <ul className="divide-y divide-mist/70">
                {Array.from(g.rows.values()).sort((a, b) => subjName(a.subjectId).localeCompare(subjName(b.subjectId))).map((r) => {
                  const subj = getSubject(db, r.subjectId);
                  const t = getTeacher(db, r.teacherId);
                  return (
                    <li key={r.subjectId} className="flex items-center justify-between gap-3 px-4 py-2.5">
                      <span className="flex min-w-0 items-center gap-2 text-[13px] font-semibold text-ink"><span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: subj?.color }} />{subj?.name ?? "Subject"}</span>
                      {role !== "teacher" && (t
                        ? <span className="flex items-center gap-2 text-[13px] text-ink"><UserAvatar name={t.name} role="teacher" size={26} />{t.name}</span>
                        : <span className="text-[12px] text-soft">Not assigned</span>)}
                    </li>
                  );
                })}
              </ul>
            </Panel>
          ))}
        </div>
      )}
    </div>
  );
}

/* =========================================================================
   TEACHER ASSIGNMENTS (admin)
   Three ways to look at the same data, all backed by db.assignments:
     • Coverage board — subject × section grid per grade; gaps are measured
       against the grade's subject list (class_subjects)
     • By teacher     — workload cards, who is busy and who is free
     • All            — searchable list
   ========================================================================= */
type AsgPrefill = { classId?: string; sectionId?: string; subjectId?: string; teacherId?: string };
type AsgView = "board" | "teachers" | "list";
type AsgModalState = { existing?: Assignment; prefill?: AsgPrefill };
/** expected: the grade's subject list; listed: whether that list has been set. */
type ClassCoverage = { expected: string[]; listed: boolean; gaps: number; filled: number; slots: number; fullSections: number };

const asgKey = (a: { classId: string; sectionId: string; subjectId: string }) => `${a.classId}|${a.sectionId}|${a.subjectId}`;
const byLevel = (a: { level: number; name: string }, b: { level: number; name: string }) => a.level - b.level || a.name.localeCompare(b.name, undefined, { numeric: true });

function AdminAssignments() {
  const { db, yearId, currentUser, update, toast, reconnect } = useApp();
  const confirm = useConfirm();
  const [view, setView] = useState<AsgView>("board");
  const classes = useMemo(() => [...db.classes].sort(byLevel), [db.classes]);
  const [classId, setClassId] = useState(classes[0]?.id ?? "");
  const [showAll, setShowAll] = useState(false);
  const [q, setQ] = useState("");
  const [listClass, setListClass] = useState("");
  const [modal, setModal] = useState<AsgModalState | null>(null);
  const [subjectsFor, setSubjectsFor] = useState<string | null>(null);
  const classSubjects = useClassSubjects();

  // Classes can arrive after first paint — keep the selection valid.
  useEffect(() => {
    if (!classes.some((c) => c.id === classId)) setClassId(classes[0]?.id ?? "");
  }, [classes, classId]);

  const year = getYear(db, yearId);
  const asg = useMemo(() => db.assignments.filter((a) => a.yearId === yearId), [db.assignments, yearId]);
  const bySlot = useMemo(() => {
    const m = new Map<string, Assignment>();
    for (const a of asg) m.set(asgKey(a), a);
    return m;
  }, [asg]);
  const curriculum = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const r of classSubjects.data ?? []) m.set(r.class_id, (m.get(r.class_id) ?? new Set()).add(r.subject_id));
    return m;
  }, [classSubjects.data]);

  // Every section of a grade needs a teacher for each subject on the grade's list.
  const coverage = useMemo(() => {
    const out = new Map<string, ClassCoverage>();
    for (const c of db.classes) {
      const list = curriculum.get(c.id);
      const expected = db.subjects.filter((s) => list?.has(s.id)).map((s) => s.id);
      let filled = 0, fullSections = 0;
      for (const s of c.sections) {
        const n = expected.filter((sub) => bySlot.has(asgKey({ classId: c.id, sectionId: s.id, subjectId: sub }))).length;
        filled += n;
        if (expected.length > 0 && n === expected.length) fullSections++;
      }
      const slots = expected.length * c.sections.length;
      out.set(c.id, { expected, listed: expected.length > 0, gaps: slots - filled, filled, slots, fullSections });
    }
    return out;
  }, [db.classes, db.subjects, curriculum, bySlot]);

  const totalGaps = Array.from(coverage.values()).reduce((n, s) => n + s.gaps, 0);
  const totalSections = db.classes.reduce((n, c) => n + c.sections.length, 0);
  const fullSections = Array.from(coverage.values()).reduce((n, s) => n + s.fullSections, 0);
  const unlisted = classes.filter((c) => c.sections.length > 0 && !coverage.get(c.id)?.listed);
  const teachingIds = new Set(asg.map((a) => a.teacherId));
  const teachingCount = db.teachers.filter((t) => teachingIds.has(t.id)).length;
  const idleCount = db.teachers.length - teachingCount;
  const firstGapClass = classes.find((c) => (coverage.get(c.id)?.gaps ?? 0) > 0) ?? unlisted[0];
  const otherYears = db.years.filter((y) => y.id !== yearId);

  const describe = (a: { classId: string; sectionId: string; subjectId: string }) =>
    `${getSubject(db, a.subjectId)?.name ?? "Subject"} · ${sectionShort(db, a.classId, a.sectionId)}`;

  const remove = async (a: Assignment) => {
    const teacher = getTeacher(db, a.teacherId)?.name ?? "The teacher";
    const ok = await confirm({
      title: "Remove this assignment?",
      body: `${teacher} will immediately lose access to the students of ${sectionShort(db, a.classId, a.sectionId)} for ${getSubject(db, a.subjectId)?.name ?? "this subject"}.`,
      confirmLabel: "Remove",
      variant: "danger",
    });
    if (!ok) return;
    setModal(null);
    const errors = await update((d) => {
      d.assignments = d.assignments.filter((x) => x.id !== a.id);
      pushAudit(d, currentUser, "assignment.delete", describe(a));
    });
    toast(errors.length ? `Couldn't remove it: ${errors[0]}` : "Assignment removed.", errors.length ? "warn" : undefined);
  };

  return (
    <div className="mx-auto max-w-6xl">
      <PageHead kicker="Academics" title="Teacher assignments" sub="Who teaches what, and where. This is the source of truth for teacher access across the whole system.">
        {year && <Chip tone="gold"><CalendarRange className="h-3 w-3" /> {fmtYear(year)}</Chip>}
        <Btn variant="gold" onClick={() => setModal({ prefill: { classId } })}><Plus className="h-4 w-4" /> New assignment</Btn>
      </PageHead>

      {asg.length === 0 && otherYears.length > 0 && year && (
        <CopyAssignmentsBanner years={otherYears} toYear={year.id} onCopied={async (n) => { toast(n > 0 ? `${n} assignment${n === 1 ? "" : "s"} copied.` : "Nothing new to copy from that year."); if (n > 0) await reconnect(); }} />
      )}

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Assignments" sub="this year" value={asg.length} icon={<ClipboardList className="h-5 w-5" />} delay={0} />
        <Stat label="Teachers teaching" sub={idleCount > 0 ? `${idleCount} free` : "everyone busy"} value={`${teachingCount}/${db.teachers.length}`} tone="steel" icon={<UserCheck className="h-5 w-5" />} delay={50} />
        <Stat label="Sections fully staffed" sub="every subject has a teacher" value={`${fullSections}/${totalSections}`} icon={<Layers className="h-5 w-5" />} delay={100} />
        <Stat
          label="Open gaps"
          sub={unlisted.length > 0 ? `${unlisted.length} grade${unlisted.length === 1 ? "" : "s"} without a subject list` : totalGaps > 0 ? "tap to fix" : "all filled"}
          value={totalGaps}
          tone={totalGaps > 0 || unlisted.length > 0 ? "gold" : "pine"}
          icon={totalGaps > 0 || unlisted.length > 0 ? <AlertTriangle className="h-5 w-5" /> : <CheckCircle2 className="h-5 w-5" />}
          onClick={firstGapClass ? () => { setClassId(firstGapClass.id); setView("board"); } : undefined}
          delay={150}
        />
      </div>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Tabs
          active={view}
          onChange={(id) => setView(id as AsgView)}
          tabs={[
            { id: "board", label: "Coverage board", icon: <LayoutGrid className="h-3.5 w-3.5" /> },
            { id: "teachers", label: "By teacher", icon: <Users className="h-3.5 w-3.5" /> },
            { id: "list", label: "All assignments", icon: <List className="h-3.5 w-3.5" /> },
          ]}
        />
        {view !== "board" && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-56">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-soft" />
              <TextInput className="pl-8" value={q} onChange={(e) => setQ(e.target.value)} placeholder={view === "teachers" ? "Search teacher or subject…" : "Search teacher, subject, class…"} />
            </div>
            {view === "list" && (
              <Select className="w-40" value={listClass} onChange={(e) => setListClass(e.target.value)}>
                <option value="">All grades</option>
                {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            )}
          </div>
        )}
      </div>

      {view === "board" && (
        <CoverageBoard db={db} classes={classes} classId={classId} setClassId={setClassId} coverage={coverage} bySlot={bySlot} showAll={showAll} setShowAll={setShowAll} onOpen={setModal} onEditSubjects={setSubjectsFor} loading={classSubjects.isPending} />
      )}
      {view === "teachers" && <TeacherCards db={db} asg={asg} q={q} onOpen={setModal} />}
      {view === "list" && <AssignmentList db={db} asg={asg} q={q} classId={listClass} onOpen={setModal} onRemove={remove} />}

      {modal && (modal.existing
        ? <AssignmentModal existing={modal.existing} curriculum={curriculum} asg={asg} onClose={() => setModal(null)} onRemove={remove} />
        : <NewAssignmentsModal prefill={modal.prefill} curriculum={curriculum} asg={asg} onClose={() => setModal(null)} />)}
      {subjectsFor && <ClassSubjectsModal classId={subjectsFor} selected={curriculum.get(subjectsFor) ?? new Set()} asg={asg} onClose={() => setSubjectsFor(null)} />}
    </div>
  );
}

function CopyAssignmentsBanner({ years, toYear, onCopied }: { years: AcademicYear[]; toYear: string; onCopied: (n: number) => Promise<void> }) {
  const { toast } = useApp();
  const sorted = [...years].sort((a, b) => b.start.localeCompare(a.start));
  const [from, setFrom] = useState(sorted[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try { const r = await copyAssignments(from, toYear); await onCopied(r.copied); }
    catch (e) { toast(e instanceof Error ? e.message : "Couldn't copy the assignments.", "warn"); }
    finally { setBusy(false); }
  };
  return (
    <Panel className="anim-rise mb-5 flex flex-wrap items-center gap-3 px-4 py-3">
      <Copy className="h-4 w-4 shrink-0 text-pine-700 dark:text-mint-200" />
      <p className="min-w-0 flex-1 text-[13px] text-ink">No teachers are assigned for this year yet. Start from another year's assignments, then adjust.</p>
      <Select className="w-40" value={from} onChange={(e) => setFrom(e.target.value)}>
        {sorted.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
      </Select>
      <Btn variant="gold" size="sm" busy={busy} disabled={!from || busy} onClick={() => void run()}>Copy assignments</Btn>
    </Panel>
  );
}

function ClassSubjectsModal({ classId, selected, asg, onClose }: { classId: string; selected: Set<string>; asg: Assignment[]; onClose: () => void }) {
  const { db, toast } = useApp();
  const qc = useQueryClient();
  const cls = getClass(db, classId);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(selected));
  const [busy, setBusy] = useState(false);
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const staffed = (id: string) => asg.filter((a) => a.classId === classId && a.subjectId === id).length;
  const droppingStaffed = db.subjects.filter((s) => selected.has(s.id) && !picked.has(s.id) && staffed(s.id) > 0);
  const save = async () => {
    setBusy(true);
    try {
      await setClassSubjects(classId, Array.from(picked));
      await qc.invalidateQueries({ queryKey: ["class-subjects"] });
      toast(`${cls?.name ?? "Grade"} subjects saved.`);
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't save the subjects.", "warn");
    } finally { setBusy(false); }
  };
  return (
    <Modal kicker={cls?.name ?? "Grade"} title="Subjects this grade takes" onClose={onClose}
      footer={<>
        <Btn variant="soft" onClick={onClose}>Cancel</Btn>
        <Btn variant="gold" busy={busy} disabled={busy} onClick={() => void save()}><Save className="h-4 w-4" /> Save</Btn>
      </>}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="text-[12.5px] text-soft">Every section of {cls?.name ?? "this grade"} needs a teacher for each ticked subject.</p>
        <span className="flex shrink-0 gap-3 text-[12px] font-semibold">
          <button type="button" className="cursor-pointer text-pine-700 dark:text-mint-200 hover:text-pine-900 dark:hover:text-mint-50" onClick={() => setPicked(new Set(db.subjects.map((s) => s.id)))}>All</button>
          <button type="button" className="cursor-pointer text-soft hover:text-ink" onClick={() => setPicked(new Set())}>None</button>
        </span>
      </div>
      <div className="grid gap-1.5 sm:grid-cols-2">
        {db.subjects.map((s) => {
          const on = picked.has(s.id);
          const n = staffed(s.id);
          return (
            <label key={s.id} className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 transition-colors ${on ? "border-pine-300 bg-pine-50" : "border-mist hover:border-pine-200"}`}>
              <input type="checkbox" className={checkboxCls} checked={on} onChange={() => toggle(s.id)} />
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: s.color }} />
              <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink">{s.name}</span>
              {n > 0 && <span className="shrink-0 text-[11px] text-soft">{n} assigned</span>}
            </label>
          );
        })}
      </div>
      <p className="mt-3 text-[12px] text-soft">{picked.size} subject{picked.size === 1 ? "" : "s"} selected</p>
      {droppingStaffed.length > 0 && (
        <p className="mt-2 flex items-start gap-2 rounded-lg border border-gold-300 bg-gold-100/60 px-3 py-2 text-[12.5px] text-gold-700 dark:text-gold-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{droppingStaffed.map((s) => s.name).join(", ")} still {droppingStaffed.length === 1 ? "has" : "have"} teachers assigned. They keep them; the subject just stops counting toward gaps.</span>
        </p>
      )}
    </Modal>
  );
}

function CoverageBoard({ db, classes, classId, setClassId, coverage, bySlot, showAll, setShowAll, onOpen, onEditSubjects, loading, single }: {
  single?: boolean; db: DB; classes: DB["classes"]; classId: string; setClassId: (id: string) => void; coverage: Map<string, ClassCoverage>;
  bySlot: Map<string, Assignment>; showAll: boolean; setShowAll: (v: boolean) => void; onOpen: (s: AsgModalState) => void;
  onEditSubjects: (classId: string) => void; loading: boolean;
}) {
  if (classes.length === 0) {
    return <Panel className="anim-rise"><EmptyState icon={<Layers className="h-5 w-5" />} title="No classes yet" body="Create classes and sections first, then come back to assign teachers to them." /></Panel>;
  }
  const cls = getClass(db, classId);
  const st = coverage.get(classId);
  const expected = new Set(st?.expected ?? []);
  const sections = cls?.sections ?? [];
  const assignedHere = new Set(Array.from(bySlot.values()).filter((a) => a.classId === classId).map((a) => a.subjectId));
  // the grade's subjects, plus any other subject that already has a teacher here
  const subjects = db.subjects.filter((s) => showAll || expected.has(s.id) || assignedHere.has(s.id));
  const hidden = db.subjects.length - subjects.length;
  const pct = st && st.slots > 0 ? Math.round((st.filled / st.slots) * 100) : 0;
  const cols = `minmax(170px,1.2fr) repeat(${Math.max(sections.length, 1)}, minmax(165px,1fr))`;

  return (
    <div className="anim-rise">
      {!single && <div className="mb-3 flex gap-2 overflow-x-auto pb-1">
        {classes.map((c) => {
          const s = coverage.get(c.id);
          const active = c.id === classId;
          return (
            <button
              key={c.id}
              onClick={() => setClassId(c.id)}
              className={`flex shrink-0 cursor-pointer items-center gap-2 rounded-xl border px-3.5 py-2 text-[13px] font-bold transition-all duration-150 ${
                active ? "border-pine-800 bg-gradient-to-br from-pine-600 to-pine-900 text-white shadow-md" : "border-mist bg-card text-ink hover:-translate-y-0.5 hover:border-pine-400 hover:shadow-sm"
              }`}
            >
              {c.name}
              {s && s.gaps > 0
                ? <span className={`rounded-full px-1.5 py-0.5 text-[10.5px] font-extrabold ${active ? "bg-gold-400 text-pine-950" : "bg-gold-100 text-gold-700 dark:text-gold-300"}`}>{s.gaps}</span>
                : s && s.slots > 0
                  ? <Check className={`h-3.5 w-3.5 ${active ? "text-mint-200" : "text-pine-500"}`} />
                  : c.sections.length > 0 && !loading
                    ? <span className={`h-1.5 w-1.5 rounded-full ${active ? "bg-gold-300" : "bg-gold-500"}`} title="No subject list yet" />
                    : null}
            </button>
          );
        })}
      </div>}

      <Panel className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-mist bg-paper/50 px-4 py-3">
          <div>
            <p className="font-display text-[16px] font-extrabold tracking-tight text-ink">{single ? "Teachers" : cls?.name}</p>
            <p className="text-[12px] text-soft">
              {sections.length} section{sections.length === 1 ? "" : "s"} · {expected.size} subject{expected.size === 1 ? "" : "s"}
              {st && st.gaps > 0 ? <span className="font-bold text-gold-700 dark:text-gold-300"> · {st.gaps} still need a teacher</span> : st && st.slots > 0 ? <span className="font-bold text-pine-600 dark:text-mint-300"> · fully staffed</span> : null}
            </p>
          </div>
          <div className="flex items-center gap-3">
            {st && st.slots > 0 && <Ring pct={pct} size={48} stroke={5} color={pct === 100 ? "var(--color-pine-600)" : "var(--color-gold-500)"} />}
            {sections.length > 0 && <Btn size="sm" variant="soft" onClick={() => onEditSubjects(classId)}><BookOpen className="h-3.5 w-3.5" /> Subjects</Btn>}
          </div>
        </div>

        {sections.length > 0 && !loading && !st?.listed && (
          <div className="flex flex-wrap items-center gap-3 border-b border-gold-300/70 bg-gold-100/50 px-4 py-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 text-gold-700 dark:text-gold-300" />
            <p className="min-w-0 flex-1 text-[12.5px] text-gold-700 dark:text-gold-300">Choose the subjects {cls?.name ?? "this grade"} takes, so sections missing a teacher show up as gaps.</p>
            <Btn size="sm" variant="gold" onClick={() => onEditSubjects(classId)}>Choose subjects</Btn>
          </div>
        )}

        {sections.length === 0 ? (
          <EmptyState icon={<Layers className="h-5 w-5" />} title="This class has no sections" body="Add at least one section (A, B, …) in Classes & subjects, then assign teachers here." />
        ) : subjects.length === 0 ? (
          <EmptyState
            icon={<ClipboardList className="h-5 w-5" />}
            title={`No teachers assigned in ${cls?.name ?? "this class"} yet`}
            body="Choose the grade's subjects, or assign a teacher directly."
            action={<div className="flex flex-wrap justify-center gap-2">
              <Btn variant="gold" onClick={() => onOpen({ prefill: { classId } })}><Plus className="h-4 w-4" /> Assign a teacher</Btn>
              {db.subjects.length > 0 && <Btn variant="soft" onClick={() => setShowAll(true)}>Show all subjects</Btn>}
            </div>}
          />
        ) : (
          <div className="overflow-x-auto">
            <div className="min-w-[560px]">
              <div className="grid border-b border-mist" style={{ gridTemplateColumns: cols }}>
                <div className={thCls()}>Subject</div>
                {sections.map((sec) => {
                  const n = Array.from(expected).filter((sub) => bySlot.has(asgKey({ classId, sectionId: sec.id, subjectId: sub }))).length;
                  return (
                    <div key={sec.id} className={`${thCls()} flex items-center justify-between gap-2`}>
                      <span>Section {sec.name}</span>
                      {expected.size > 0 && <span className={`tnum rounded-full px-1.5 py-0.5 text-[10px] font-bold ${n === expected.size ? "bg-pine-100 text-pine-700 dark:text-mint-200" : "bg-gold-100 text-gold-700 dark:text-gold-300"}`}>{n}/{expected.size}</span>}
                    </div>
                  );
                })}
              </div>
              {subjects.map((subj) => {
                const isExpected = expected.has(subj.id);
                const filledHere = sections.filter((sec) => bySlot.has(asgKey({ classId, sectionId: sec.id, subjectId: subj.id }))).length;
                const empty = sections.filter((sec) => !bySlot.has(asgKey({ classId, sectionId: sec.id, subjectId: subj.id })));
                return (
                  <div key={subj.id} className="grid items-center border-b border-mist/70 last:border-b-0" style={{ gridTemplateColumns: cols }}>
                    <div className="flex items-center gap-2 px-3 py-2.5">
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: subj.color }} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-bold text-ink">{subj.name}</span>
                        <span className="block text-[10.5px] font-semibold text-soft">{subj.code}{isExpected ? ` · ${filledHere}/${sections.length} sections` : " · not on the grade's list"}</span>
                      </span>
                      {empty.length > 1 && (
                        <button onClick={() => onOpen({ prefill: { classId, subjectId: subj.id, sectionId: "*" } })} title="One teacher for every empty section"
                          className="shrink-0 cursor-pointer rounded-md px-1.5 py-1 text-[10.5px] font-bold text-pine-700 dark:text-mint-200 hover:bg-pine-50">Fill all</button>
                      )}
                    </div>
                    {sections.map((sec) => {
                      const a = bySlot.get(asgKey({ classId, sectionId: sec.id, subjectId: subj.id }));
                      const t = a ? getTeacher(db, a.teacherId) : undefined;
                      return (
                        <div key={sec.id} className="p-1.5">
                          {a ? (
                            <button
                              onClick={() => onOpen({ existing: a })}
                              className={`group flex w-full cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-all duration-150 hover:-translate-y-0.5 hover:shadow-sm ${
                                t ? "border-pine-200 bg-pine-50/60 hover:border-pine-400 hover:bg-pine-100" : "border-rust-200 bg-rust-100/60 hover:bg-rust-100"
                              }`}
                            >
                              <UserAvatar name={t?.name ?? "?"} role="teacher" size={26} />
                              <span className="min-w-0 flex-1 truncate text-[12.5px] font-bold text-ink">{t?.name ?? "Teacher removed"}</span>
                              <Pencil className="h-3 w-3 shrink-0 text-soft opacity-0 transition-opacity group-hover:opacity-100" />
                            </button>
                          ) : (
                            <button
                              onClick={() => onOpen({ prefill: { classId, sectionId: sec.id, subjectId: subj.id } })}
                              className={`flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-dashed px-2.5 py-2 text-[12px] font-bold transition-all duration-150 ${
                                isExpected ? "border-gold-300 bg-gold-100/50 text-gold-700 dark:text-gold-300 hover:bg-gold-100" : "border-mist text-soft/80 hover:border-pine-400 hover:bg-pine-50 hover:text-pine-700 dark:hover:text-mint-200"
                              }`}
                            >
                              <Plus className="h-3.5 w-3.5" /> {isExpected ? "Needs teacher" : "Assign"}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {sections.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-mist bg-paper/40 px-4 py-2.5">
            <p className="text-[11.5px] text-soft">Click a filled cell to change or remove a teacher. Gold cells are sections still missing one.</p>
            {(hidden > 0 || showAll) && subjects.length > 0 && (
              <button onClick={() => setShowAll(!showAll)} className="cursor-pointer text-[12px] font-bold text-pine-700 dark:text-mint-200 hover:text-pine-900 dark:hover:text-mint-50">
                {showAll ? "Show only this grade's subjects" : `Show all subjects (${hidden} more)`}
              </button>
            )}
          </div>
        )}
      </Panel>
    </div>
  );
}

function TeacherCards({ db, asg, q, onOpen }: { db: DB; asg: Assignment[]; q: string; onOpen: (s: AsgModalState) => void }) {
  const byTeacher = new Map<string, Assignment[]>();
  for (const a of asg) byTeacher.set(a.teacherId, [...(byTeacher.get(a.teacherId) ?? []), a]);
  const max = Math.max(1, ...db.teachers.map((t) => byTeacher.get(t.id)?.length ?? 0));
  const needle = q.trim().toLowerCase();

  const teachers = db.teachers
    .filter((t) => {
      if (!needle) return true;
      const subj = (byTeacher.get(t.id) ?? []).map((a) => getSubject(db, a.subjectId)?.name ?? "").join(" ");
      return `${t.name} ${t.specialty ?? ""} ${subj}`.toLowerCase().includes(needle);
    })
    .sort((x, y) => (byTeacher.get(y.id)?.length ?? 0) - (byTeacher.get(x.id)?.length ?? 0) || x.name.localeCompare(y.name));

  if (db.teachers.length === 0) {
    return <Panel className="anim-rise"><EmptyState icon={<Users className="h-5 w-5" />} title="No teachers yet" body="Add teachers on the Teachers page, then assign them to subjects here." /></Panel>;
  }
  if (teachers.length === 0) {
    return <Panel className="anim-rise"><EmptyState icon={<Search className="h-5 w-5" />} title="No teachers match" body="Try a different name or subject." /></Panel>;
  }

  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {teachers.map((t, i) => {
        const lvl = (id: string) => getClass(db, id)?.level ?? 0;
        const mine = (byTeacher.get(t.id) ?? []).slice().sort((a, b) => lvl(a.classId) - lvl(b.classId) || sectionShort(db, a.classId, a.sectionId).localeCompare(sectionShort(db, b.classId, b.sectionId)) || (getSubject(db, a.subjectId)?.name ?? "").localeCompare(getSubject(db, b.subjectId)?.name ?? ""));
        const classes = Array.from(new Set(mine.map((a) => a.classId)));
        return (
          <div key={t.id} className="anim-rise" style={{ animationDelay: `${Math.min(i, 8) * 40}ms` }}>
            <Panel className="flex h-full flex-col p-4 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md">
              <div className="flex items-start gap-3">
                <UserAvatar name={t.name} role="teacher" size={42} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-display text-[15px] font-extrabold tracking-tight text-ink">{t.name}</p>
                  <p className="truncate text-[12px] text-soft">{t.specialty || "No specialty set"}</p>
                </div>
                <div className="text-right">
                  <p className="tnum font-display text-[22px] font-extrabold leading-none text-ink">{mine.length}</p>
                  <p className="text-[10.5px] font-bold uppercase tracking-wider text-soft">assigned</p>
                </div>
              </div>
              <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-mist">
                <div className="h-full rounded-full bg-gradient-to-r from-pine-500 to-pine-700 transition-all duration-700" style={{ width: `${(mine.length / max) * 100}%` }} />
              </div>

              <div className="mt-3 flex-1 space-y-2.5">
                {mine.length === 0 ? (
                  <div className="flex items-center gap-2 rounded-lg border border-dashed border-gold-300 bg-gold-100/40 px-3 py-2.5">
                    <Chip tone="gold">Available</Chip>
                    <span className="text-[12px] text-soft">Not teaching anything this year.</span>
                  </div>
                ) : classes.map((cid) => (
                  <div key={cid}>
                    <p className="mb-1 text-[10.5px] font-bold uppercase tracking-[0.1em] text-soft">{getClass(db, cid)?.name ?? "Class"}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {mine.filter((a) => a.classId === cid).map((a) => {
                        const subj = getSubject(db, a.subjectId);
                        const sec = getClass(db, a.classId)?.sections.find((s) => s.id === a.sectionId);
                        return (
                          <button
                            key={a.id}
                            onClick={() => onOpen({ existing: a })}
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-mist bg-paper px-2 py-1 text-[11.5px] font-semibold text-ink transition-colors hover:border-pine-400 hover:bg-pine-50"
                          >
                            <span className="h-1.5 w-1.5 rounded-full" style={{ background: subj?.color }} />
                            {subj?.name ?? "Subject"}
                            <span className="text-soft">· {sec?.name ?? "?"}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>

              <div className="mt-3 border-t border-mist pt-3">
                <Btn size="sm" variant="soft" onClick={() => onOpen({ prefill: { teacherId: t.id } })}><Plus className="h-3.5 w-3.5" /> Assign {t.name.split(" ").slice(-1)[0]}</Btn>
              </div>
            </Panel>
          </div>
        );
      })}
    </div>
  );
}

function AssignmentList({ db, asg, q, classId, onOpen, onRemove }: {
  db: DB; asg: Assignment[]; q: string; classId: string; onOpen: (s: AsgModalState) => void; onRemove: (a: Assignment) => void;
}) {
  const needle = q.trim().toLowerCase();
  const levelOf = (id: string) => getClass(db, id)?.level ?? 0;
  const rows = asg
    .filter((a) => !classId || a.classId === classId)
    .filter((a) => !needle || `${getTeacher(db, a.teacherId)?.name ?? ""} ${getSubject(db, a.subjectId)?.name ?? ""} ${sectionShort(db, a.classId, a.sectionId)}`.toLowerCase().includes(needle))
    .sort((a, b) =>
      levelOf(a.classId) - levelOf(b.classId) ||
      sectionShort(db, a.classId, a.sectionId).localeCompare(sectionShort(db, b.classId, b.sectionId)) ||
      (getSubject(db, a.subjectId)?.name ?? "").localeCompare(getSubject(db, b.subjectId)?.name ?? ""));

  return (
    <Panel className="anim-rise overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px]">
          <thead className="border-b border-mist bg-paper/60">
            <tr><th className={thCls()}>Grade · Section</th><th className={thCls()}>Subject</th><th className={thCls()}>Teacher</th><th className={thCls()}></th></tr>
          </thead>
          <tbody className="divide-y divide-mist/70">
            {rows.map((a) => {
              const subj = getSubject(db, a.subjectId);
              const t = getTeacher(db, a.teacherId);
              return (
                <tr key={a.id} className="transition-colors hover:bg-pine-50/50">
                  <td className={`${tdCls()} font-semibold text-ink`}>{sectionShort(db, a.classId, a.sectionId)}</td>
                  <td className={tdCls()}><span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: subj?.color }} />{subj?.name ?? "—"}</span></td>
                  <td className={tdCls()}>
                    {t ? <span className="flex items-center gap-2"><UserAvatar name={t.name} role="teacher" size={24} />{t.name}</span> : <Chip tone="rust">Teacher removed</Chip>}
                  </td>
                  <td className={`${tdCls()} text-right`}>
                    <span className="inline-flex gap-1">
                      <button onClick={() => onOpen({ existing: a })} className="cursor-pointer rounded p-1.5 text-soft hover:bg-pine-100 hover:text-pine-700 dark:hover:text-mint-200" aria-label="Edit assignment"><Pencil className="h-3.5 w-3.5" /></button>
                      <button onClick={() => onRemove(a)} className="cursor-pointer rounded p-1.5 text-soft hover:bg-rust-100 hover:text-rust-600 dark:hover:text-ember-400" aria-label="Remove assignment"><Trash2 className="h-3.5 w-3.5" /></button>
                    </span>
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr><td colSpan={4}>
                <EmptyState
                  icon={<ClipboardList className="h-5 w-5" />}
                  title={asg.length === 0 ? "No assignments yet" : "Nothing matches"}
                  body={asg.length === 0 ? "Assign a teacher to a subject for a class and section." : "Try a different search or class."}
                  action={asg.length === 0 ? <Btn variant="gold" onClick={() => onOpen({})}><Plus className="h-4 w-4" /> New assignment</Btn> : undefined}
                />
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
      {rows.length > 0 && <p className="border-t border-mist bg-paper/40 px-4 py-2.5 text-[11.5px] font-semibold text-soft">{rows.length} assignment{rows.length === 1 ? "" : "s"}</p>}
    </Panel>
  );
}

/** New assignments for one teacher: any number of grades, each with its own sections and subjects. */
type AsgBlock = { key: string; classId: string; sectionIds: string[]; subjectIds: string[]; allSubjects: boolean };

function NewAssignmentsModal({ prefill, curriculum, asg, onClose }: {
  prefill?: AsgPrefill; curriculum: Map<string, Set<string>>; asg: Assignment[]; onClose: () => void;
}) {
  const { db, yearId, update, toast, currentUser, reconnect } = useApp();
  const staffDir = useStaffDirectory();
  const classes = useMemo(() => [...db.classes].sort(byLevel), [db.classes]);
  const [teacherId, setTeacherId] = useState(prefill?.teacherId ?? "");
  const [busy, setBusy] = useState(false);
  const holder = (classId: string, secId: string, subId: string) => asg.find((a) => a.classId === classId && a.sectionId === secId && a.subjectId === subId);
  const newBlock = (classId: string, sectionId?: string, subjectId?: string): AsgBlock => {
    const c = getClass(db, classId);
    const secs = c?.sections ?? [];
    let sectionIds = sectionId && sectionId !== "*" ? [sectionId] : secs.map((s) => s.id);
    if (sectionId === "*" && subjectId) { const open = secs.filter((s) => !holder(classId, s.id, subjectId)).map((s) => s.id); if (open.length) sectionIds = open; }
    if (!sectionId && secs.length > 1) sectionIds = [secs[0].id];
    return { key: uid(), classId, sectionIds, subjectIds: subjectId ? [subjectId] : [], allSubjects: false };
  };
  const [blocks, setBlocks] = useState<AsgBlock[]>(() => [newBlock(prefill?.classId ?? classes[0]?.id ?? "", prefill?.sectionId, prefill?.subjectId)]);
  const patch = (key: string, p: Partial<AsgBlock>) => setBlocks((bs) => bs.map((b) => (b.key === key ? { ...b, ...p } : b)));
  const toggleIn = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const usedClasses = new Set(blocks.map((b) => b.classId));
  const nextClass = classes.find((c) => !usedClasses.has(c.id));

  const load = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of asg) m.set(a.teacherId, (m.get(a.teacherId) ?? 0) + 1);
    return m;
  }, [asg]);
  const teachers = [...db.teachers].sort((a, b) => a.name.localeCompare(b.name));
  // Staff without a teacher record (e.g. admins who also teach) — linked on save.
  const otherStaff = (staffDir.data?.list ?? [])
    .filter((m) => m.status === "active" && !(m.teacher_id && db.teachers.some((t) => t.id === m.teacher_id)))
    .sort((a, b) => a.full_name.localeCompare(b.full_name));
  const teacher = teacherId.startsWith("user:")
    ? { name: otherStaff.find((m) => `user:${m.id}` === teacherId)?.full_name ?? "Staff member" }
    : getTeacher(db, teacherId);

  // every grade × section × subject slot this would fill
  const slots = new Map<string, { classId: string; sectionId: string; subjectId: string }>();
  for (const b of blocks) for (const sec of b.sectionIds) for (const sub of b.subjectIds) slots.set(asgKey({ classId: b.classId, sectionId: sec, subjectId: sub }), { classId: b.classId, sectionId: sec, subjectId: sub });
  const all = Array.from(slots.values());
  const already = all.filter((s) => holder(s.classId, s.sectionId, s.subjectId)?.teacherId === teacherId);
  const replacing = all.filter((s) => { const h = holder(s.classId, s.sectionId, s.subjectId); return h && h.teacherId !== teacherId; });
  const toWrite = all.filter((s) => holder(s.classId, s.sectionId, s.subjectId)?.teacherId !== teacherId);
  const incomplete = blocks.some((b) => !b.classId || !b.sectionIds.length || !b.subjectIds.length);
  const canSave = !!teacherId && !incomplete && toWrite.length > 0 && !busy;

  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    let tid = teacherId;
    if (tid.startsWith("user:")) {
      try { tid = await ensureStaffTeacher(tid.slice(5)); }
      catch (e) { setBusy(false); toast(e instanceof Error ? e.message : "Couldn't add this staff member as a teacher.", "warn"); return; }
    }
    const errors = await update((d) => {
      for (const s of toWrite) {
        const clash = d.assignments.find((a) => a.yearId === yearId && a.classId === s.classId && a.sectionId === s.sectionId && a.subjectId === s.subjectId);
        if (clash) clash.teacherId = tid;
        else d.assignments.push({ id: uid(), yearId, ...s, teacherId: tid });
      }
      pushAudit(d, currentUser, "assignment.create", `${teacher?.name ?? "Teacher"}: ${toWrite.length} assignment${toWrite.length === 1 ? "" : "s"}`);
    });
    if (tid !== teacherId) await reconnect();
    setBusy(false);
    if (errors.length) { toast(`Couldn't save: ${errors[0]}`, "warn"); return; }
    toast(toWrite.length === 1 ? "Assignment created." : `${teacher?.name ?? "Teacher"} assigned to ${toWrite.length} classes.`);
    onClose();
  };

  const slotText = (s: { classId: string; sectionId: string; subjectId: string }) => `${getSubject(db, s.subjectId)?.name ?? "Subject"} in ${sectionShort(db, s.classId, s.sectionId)}`;

  return (
    <Modal kicker="Academics" title="New assignment" onClose={onClose} wide
      footer={<>
        <span className="mr-auto text-[12.5px] text-soft">
          {toWrite.length > 0 ? <><b className="text-ink">{toWrite.length}</b> to save{replacing.length ? ` · ${replacing.length} replace another teacher` : ""}{already.length ? ` · ${already.length} already theirs` : ""}</> : already.length ? "Already assigned to this teacher" : null}
        </span>
        <Btn variant="soft" onClick={onClose}>Cancel</Btn>
        <Btn variant="gold" busy={busy} disabled={!canSave} onClick={() => void save()}><Save className="h-4 w-4" /> {replacing.length ? "Save and replace" : "Save"}</Btn>
      </>}
    >
      <Field label="Teacher" required>
        <Select value={teacherId} onChange={(e) => setTeacherId(e.target.value)}>
          <option value="" disabled>Choose a teacher</option>
          {teachers.map((t) => { const n = load.get(t.id) ?? 0; return <option key={t.id} value={t.id}>{`${t.name}${t.specialty ? ` — ${t.specialty}` : ""} · ${n ? `${n} assigned` : "free"}`}</option>; })}
          {otherStaff.length > 0 && <optgroup label="Other staff">{otherStaff.map((m) => <option key={m.id} value={`user:${m.id}`}>{`${m.full_name} — ${m.role_name}`}</option>)}</optgroup>}
        </Select>
      </Field>

      <div className="mt-4 space-y-3">
        {blocks.map((b) => {
          const c = getClass(db, b.classId);
          const secs = c?.sections ?? [];
          const listed = curriculum.get(b.classId);
          const subs = db.subjects.filter((s) => b.allSubjects || !listed?.size || listed.has(s.id) || b.subjectIds.includes(s.id));
          const hiddenCount = db.subjects.length - subs.length;
          return (
            <div key={b.key} className="rounded-xl border border-mist bg-paper/50 p-3">
              <div className="flex flex-wrap items-end gap-3">
                <Field label="Grade" className="w-40">
                  <Select value={b.classId} onChange={(e) => { const nb = newBlock(e.target.value); patch(b.key, { classId: nb.classId, sectionIds: nb.sectionIds, subjectIds: [], allSubjects: false }); }}>
                    {classes.map((x) => <option key={x.id} value={x.id} disabled={x.id !== b.classId && usedClasses.has(x.id)}>{x.name}</option>)}
                  </Select>
                </Field>
                <div className="min-w-0 flex-1">
                  <span className="mb-1.5 flex items-baseline justify-between gap-2">
                    <span className="text-[11.5px] font-bold uppercase tracking-[0.08em] text-soft">Sections</span>
                    {secs.length > 1 && (
                      <button type="button" className="cursor-pointer text-[11.5px] font-semibold text-pine-700 dark:text-mint-200 hover:text-pine-900 dark:hover:text-mint-50"
                        onClick={() => patch(b.key, { sectionIds: b.sectionIds.length === secs.length ? [] : secs.map((s) => s.id) })}>
                        {b.sectionIds.length === secs.length ? "Clear" : "All sections"}
                      </button>
                    )}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {secs.map((s) => {
                      const on = b.sectionIds.includes(s.id);
                      return (
                        <button key={s.id} type="button" onClick={() => patch(b.key, { sectionIds: toggleIn(b.sectionIds, s.id) })}
                          className={`min-h-9 min-w-11 cursor-pointer rounded-lg border px-3 text-[13px] font-bold transition-colors ${on ? "border-pine-700 bg-pine-700 text-white" : "border-mist bg-card text-ink hover:border-pine-400"}`}>
                          {s.name}
                        </button>
                      );
                    })}
                    {secs.length === 0 && <span className="text-[12px] text-soft">This grade has no sections.</span>}
                  </div>
                </div>
                {blocks.length > 1 && (
                  <button type="button" onClick={() => setBlocks((bs) => bs.filter((x) => x.key !== b.key))} aria-label="Remove this grade"
                    className="mb-1 cursor-pointer rounded-lg p-2 text-soft hover:bg-rust-100 hover:text-rust-600 dark:hover:text-ember-400"><Trash2 className="h-4 w-4" /></button>
                )}
              </div>

              <div className="mt-3">
                <span className="mb-1.5 flex items-baseline justify-between gap-2">
                  <span className="text-[11.5px] font-bold uppercase tracking-[0.08em] text-soft">Subjects{listed?.size && !b.allSubjects ? ` · ${c?.name}'s list` : ""}</span>
                  {b.subjectIds.length > 0 && <button type="button" className="cursor-pointer text-[11.5px] font-semibold text-soft hover:text-ink" onClick={() => patch(b.key, { subjectIds: [] })}>Clear</button>}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {subs.map((s) => {
                    const on = b.subjectIds.includes(s.id);
                    return (
                      <button key={s.id} type="button" onClick={() => patch(b.key, { subjectIds: toggleIn(b.subjectIds, s.id) })}
                        className={`inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-[12.5px] font-semibold transition-colors ${on ? "border-pine-700 bg-pine-700 text-white" : "border-mist bg-card text-ink hover:border-pine-400"}`}>
                        <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />{s.name}
                      </button>
                    );
                  })}
                  {!!listed?.size && (hiddenCount > 0 || b.allSubjects) && (
                    <button type="button" onClick={() => patch(b.key, { allSubjects: !b.allSubjects })} className="min-h-9 cursor-pointer px-2 text-[12px] font-semibold text-pine-700 dark:text-mint-200 hover:text-pine-900 dark:hover:text-mint-50">
                      {b.allSubjects ? `Only ${c?.name}'s subjects` : `+ ${hiddenCount} more`}
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {nextClass && (
        <button type="button" onClick={() => setBlocks((bs) => [...bs, newBlock(nextClass.id)])}
          className="mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-dashed border-pine-300 px-3 py-2 text-[12.5px] font-bold text-pine-700 dark:text-mint-200 hover:bg-pine-50">
          <Plus className="h-3.5 w-3.5" /> Add another grade
        </button>
      )}

      {teacher && toWrite.length > 0 && (
        <div className="mt-4 flex items-start gap-3 rounded-xl border border-pine-200 bg-gradient-to-br from-pine-50 to-pine-100/60 px-3.5 py-3">
          <UserAvatar name={teacher.name} role="teacher" size={34} />
          <div className="min-w-0 text-[12.5px] leading-snug text-ink">
            <p><span className="font-extrabold">{teacher.name}</span> will teach:</p>
            <ul className="mt-1 space-y-0.5">
              {blocks.filter((b) => b.sectionIds.length && b.subjectIds.length).map((b) => {
                const secs = getClass(db, b.classId)?.sections ?? [];
                const where = b.sectionIds.length === secs.length && secs.length > 1 ? `${getClass(db, b.classId)?.name} (all sections)` : `${getClass(db, b.classId)?.name} ${secs.filter((s) => b.sectionIds.includes(s.id)).map((s) => s.name).join(", ")}`;
                return <li key={b.key}><b>{where}</b>: {db.subjects.filter((s) => b.subjectIds.includes(s.id)).map((s) => s.name).join(", ")}</li>;
              })}
            </ul>
          </div>
        </div>
      )}
      {replacing.length > 0 && (
        <p className="mt-3 flex items-start gap-2 rounded-lg border border-gold-300 bg-gold-100/60 px-3 py-2 text-[12.5px] text-gold-700 dark:text-gold-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>Saving replaces {replacing.slice(0, 4).map((s) => `${getTeacher(db, holder(s.classId, s.sectionId, s.subjectId)!.teacherId)?.name ?? "a teacher"} (${slotText(s)})`).join(", ")}{replacing.length > 4 ? ` and ${replacing.length - 4} more` : ""}.</span>
        </p>
      )}
    </Modal>
  );
}

function AssignmentModal({ existing, prefill, curriculum, asg, onClose, onRemove }: {
  existing?: Assignment; prefill?: AsgPrefill; curriculum: Map<string, Set<string>>; asg: Assignment[];
  onClose: () => void; onRemove?: (a: Assignment) => void;
}) {
  const { db, yearId, update, toast, currentUser } = useApp();
  const seed = existing ?? prefill ?? {};
  const classes = useMemo(() => [...db.classes].sort(byLevel), [db.classes]);
  const [classId, setClassId] = useState(seed.classId ?? classes[0]?.id ?? "");
  const cls = getClass(db, classId);
  const sections = cls?.sections ?? [];
  const [subjectId, setSubjectId] = useState(seed.subjectId ?? "");
  const [teacherId, setTeacherId] = useState(seed.teacherId ?? "");
  const [allSubjects, setAllSubjects] = useState(false);
  const [busy, setBusy] = useState(false);
  const taken = (secId: string, subId: string) => asg.some((a) => a.id !== existing?.id && a.classId === classId && a.sectionId === secId && a.subjectId === subId);
  // New assignments can cover several sections at once; "*" = every section still missing this subject.
  const initialSections = () => {
    const c = getClass(db, seed.classId ?? classId);
    if (seed.sectionId === "*") { const open = (c?.sections ?? []).filter((s) => !taken(s.id, seed.subjectId ?? "")).map((s) => s.id); return open.length ? open : (c?.sections ?? []).map((s) => s.id); }
    return seed.sectionId ? [seed.sectionId] : c?.sections[0] ? [c.sections[0].id] : [];
  };
  const [sectionIds, setSectionIds] = useState<string[]>(initialSections);
  useEffect(() => {
    const c = getClass(db, classId);
    setSectionIds((ids) => { const keep = ids.filter((id) => c?.sections.some((s) => s.id === id)); return keep.length ? keep : c?.sections[0] ? [c.sections[0].id] : []; });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [classId]);

  const listed = curriculum.get(classId);
  const subjectOptions = db.subjects.filter((s) => allSubjects || !listed?.size || listed.has(s.id) || s.id === subjectId);
  const load = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of asg) if (a.id !== existing?.id) m.set(a.teacherId, (m.get(a.teacherId) ?? 0) + 1);
    return m;
  }, [asg, existing]);
  const teachers = [...db.teachers].sort((a, b) => a.name.localeCompare(b.name));

  const teacher = getTeacher(db, teacherId);
  const subject = getSubject(db, subjectId);
  const clashes = sectionIds
    .map((sid) => ({ sid, a: asg.find((a) => a.id !== existing?.id && a.classId === classId && a.sectionId === sid && a.subjectId === subjectId) }))
    .filter((x): x is { sid: string; a: Assignment } => !!x.a);
  const complete = !!(classId && sectionIds.length && subjectId && teacherId);
  const blocked = !!existing && clashes.length > 0;
  const secName = (sid: string) => sections.find((s) => s.id === sid)?.name ?? "?";
  const where = sectionIds.length === sections.length && sections.length > 1 ? `${cls?.name} (all sections)` : sectionIds.length > 1 ? `${cls?.name} ${sectionIds.map(secName).join(", ")}` : sectionShort(db, classId, sectionIds[0] ?? "");
  const label = `${subject?.name ?? "Subject"} · ${where}`;
  const toggleSection = (sid: string) => setSectionIds((ids) => (ids.includes(sid) ? ids.filter((x) => x !== sid) : [...ids, sid]));

  const save = async () => {
    if (!complete || busy) return;
    if (blocked) { toast("Another assignment already covers that class, section and subject.", "warn"); return; }
    setBusy(true);
    const errors = await update((d) => {
      if (existing) {
        const i = d.assignments.findIndex((a) => a.id === existing.id);
        if (i >= 0) d.assignments[i] = { ...existing, classId, sectionId: sectionIds[0], subjectId, teacherId };
        pushAudit(d, currentUser, "assignment.update", label);
        return;
      }
      for (const sid of sectionIds) {
        const clash = d.assignments.find((a) => a.yearId === yearId && a.classId === classId && a.sectionId === sid && a.subjectId === subjectId);
        if (clash) clash.teacherId = teacherId;
        else d.assignments.push({ id: uid(), yearId, classId, sectionId: sid, subjectId, teacherId });
      }
      pushAudit(d, currentUser, clashes.length ? "assignment.update" : "assignment.create", label);
    });
    setBusy(false);
    if (errors.length) { toast(`Couldn't save: ${errors[0]}`, "warn"); return; }
    toast(existing ? "Assignment updated." : sectionIds.length > 1 ? `${teacher?.name ?? "Teacher"} assigned to ${sectionIds.length} sections.` : clashes.length ? "Teacher replaced." : "Assignment created.");
    onClose();
  };

  return (
    <Modal
      kicker="Academics"
      title={existing ? "Edit assignment" : "New assignment"}
      onClose={onClose}
      footer={<>
        {existing && onRemove && <span className="mr-auto"><Btn variant="dangerSoft" onClick={() => onRemove(existing)}><Trash2 className="h-4 w-4" /> Remove</Btn></span>}
        <Btn variant="soft" onClick={onClose}>Cancel</Btn>
        <Btn variant="gold" busy={busy} onClick={() => void save()} disabled={!complete || blocked || busy}><Save className="h-4 w-4" /> {clashes.length && !existing ? "Save and replace" : "Save"}</Btn>
      </>}
    >
      {complete && teacher && (
        <div className="mb-4 flex items-center gap-3 rounded-xl border border-pine-200 bg-gradient-to-br from-pine-50 to-pine-100/60 px-3.5 py-3">
          <UserAvatar name={teacher.name} role="teacher" size={38} />
          <p className="text-[13px] leading-snug text-ink">
            <span className="font-extrabold">{teacher.name}</span> will teach{" "}
            <span className="inline-flex items-center gap-1 font-extrabold"><span className="h-2 w-2 rounded-full" style={{ background: subject?.color }} />{subject?.name}</span>{" "}
            to <span className="font-extrabold">{where}</span>.
          </p>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Grade" required><Select value={classId} onChange={(e) => setClassId(e.target.value)}>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        {existing || sections.length <= 1 ? (
          <Field label="Section" required>
            <Select value={sectionIds[0] ?? ""} onChange={(e) => setSectionIds([e.target.value])}>{sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
          </Field>
        ) : (
          <div>
            <span className="mb-1.5 flex items-baseline justify-between">
              <span className="text-[11.5px] font-bold uppercase tracking-[0.08em] text-soft">Sections <span className="text-rust-500 dark:text-ember-400">*</span></span>
              <button type="button" className="cursor-pointer text-[11.5px] font-semibold text-pine-700 dark:text-mint-200 hover:text-pine-900 dark:hover:text-mint-50"
                onClick={() => setSectionIds(sectionIds.length === sections.length ? [] : sections.map((s) => s.id))}>
                {sectionIds.length === sections.length ? "Clear" : "All sections"}
              </button>
            </span>
            <div className="flex flex-wrap gap-1.5">
              {sections.map((s) => {
                const on = sectionIds.includes(s.id);
                return (
                  <button key={s.id} type="button" onClick={() => toggleSection(s.id)}
                    className={`min-h-9 min-w-11 cursor-pointer rounded-lg border px-3 text-[13px] font-bold transition-colors ${on ? "border-pine-700 bg-pine-700 text-white" : "border-mist bg-card text-ink hover:border-pine-400"}`}>
                    {s.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <Field label="Subject" required hint={listed?.size ? (allSubjects ? "all subjects" : `${cls?.name}'s subjects`) : undefined}>
          <Select value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
            <option value="" disabled>Choose a subject</option>
            {subjectOptions.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <Field label="Teacher" required>
          <Select value={teacherId} onChange={(e) => setTeacherId(e.target.value)}>
            <option value="" disabled>Choose a teacher</option>
            {teachers.map((t) => { const n = load.get(t.id) ?? 0; return <option key={t.id} value={t.id}>{`${t.name}${t.specialty ? ` — ${t.specialty}` : ""} · ${n ? `${n} assigned` : "free"}`}</option>; })}
          </Select>
        </Field>
      </div>
      {!!listed?.size && (
        <button type="button" onClick={() => setAllSubjects(!allSubjects)} className="mt-2 cursor-pointer text-[12px] font-semibold text-pine-700 dark:text-mint-200 hover:text-pine-900 dark:hover:text-mint-50">
          {allSubjects ? `Only ${cls?.name}'s subjects` : "Show all subjects"}
        </button>
      )}

      {clashes.length > 0 && !existing && (
        <p className="mt-3 flex items-start gap-2 rounded-lg border border-gold-300 bg-gold-100/60 px-3 py-2 text-[12.5px] text-gold-700 dark:text-gold-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>Saving replaces {clashes.map((c) => `${getTeacher(db, c.a.teacherId)?.name ?? "a teacher"} in section ${secName(c.sid)}`).join(", ")} with <b>{teacher?.name ?? "the new teacher"}</b>.</span>
        </p>
      )}
      {blocked && (
        <p className="mt-3 flex items-start gap-2 rounded-lg border border-rust-200 bg-rust-100/60 px-3 py-2 text-[12.5px] text-rust-700 dark:text-ember-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>That section and subject is already assigned to <b>{getTeacher(db, clashes[0].a.teacherId)?.name ?? "another teacher"}</b>. Change one of them, or edit that assignment instead.</span>
        </p>
      )}
      {(db.teachers.length === 0 || db.subjects.length === 0 || db.classes.length === 0) && (
        <p className="mt-3 text-[12.5px] text-soft">You need at least one class, subject and teacher before you can create an assignment.</p>
      )}
    </Modal>
  );
}

/* =========================================================================
   RESULTS / REPORT CARDS (role-aware viewer)
   ========================================================================= */
/* ---- grading helpers (mark entry and report cards) ---------------------------
   The grading scale lives in the heavy "academics" data group; these pages load
   it on its own so grades always show and always print. */
function useGrading(): DB["grading"] {
  const { db, yearId } = useApp();
  const q = useGradeBands(yearId);
  return useMemo(() => (db.grading?.length ? db.grading
    : (q.data ?? []).map((b) => ({ id: b.id, min: Number(b.min), max: Number(b.max), grade: b.grade, remark: b.remark }))), [db.grading, q.data]);
}
/** Upper half of the school's bands reads green, the lowest (fail) band red, the rest amber. */
function bandTone(grade: string, grading: DB["grading"]): "pine" | "gold" | "rust" {
  const bands = [...grading].sort((a, b) => b.min - a.min);
  const i = bands.findIndex((b) => b.grade === grade);
  if (i < 0) return "gold";
  return i === bands.length - 1 && i > 0 ? "rust" : i < Math.max(1, Math.floor(bands.length / 2)) ? "pine" : "gold";
}
const gradeLetter = (pct: number, grading: DB["grading"]) => { const g = gradeFor(pct, grading).grade; return g === "—" ? "" : g; };

function reportRowToStudent(s: ClassReportStudent, yearId: string, classId: string): Student {
  const [firstName, ...rest] = s.name.trim().split(/\s+/);
  return {
    id: s.id, regId: s.reg_no, firstName: firstName ?? "", middleName: "", lastName: rest.join(" "), gender: "Male", dob: "", status: "active", photo: s.photo_path ?? undefined,
    guardian: { father: "", relation: "Guardian" }, admission: { number: "", date: "", type: "" }, history: [], documents: [],
    enrollment: { yearId, classId, sectionId: s.section_id, rollNumber: s.roll ?? undefined, status: "active" },
  } as Student;
}

export function ReportsPage() {
  const { db, currentUser, yearId } = useApp();
  const role = currentUser?.role ?? "admin";
  const isAdmin = role === "admin";
  const isFamily = role === "student" || role === "guardian";
  const canView = hasPermission(db, currentUser, "reports.view");
  const [classId, setClassId] = useState(db.classes[0]?.id ?? "");
  const cls = getClass(db, classId);
  const [sectionId, setSectionId] = useState("");
  const [view, setView] = useState(""); // "" = whole year, else one semester
  const [q, setQ] = useState("");
  const [sortBy, setSortBy] = useState<"roll" | "rank">("roll");
  const [publishedOnly, setPublishedOnly] = useState(false);
  const [openStudent, setOpenStudent] = useState<Student | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  // Whole grade in one call; section and search filter on this side so the cache is shared with the card view.
  const report = useClassReport(classId, null, publishedOnly, canView && !isFamily);
  const periods = useMemo(() => (report.data?.periods ?? []).map((p) => p.name), [report.data]);
  useEffect(() => { if (view && !periods.includes(view)) setView(""); }, [periods, view]);

  if (isFamily) return <ReportCardViewer />;
  if (!canView) return <AccessDenied required="reports.view" reason="You don't have permission to view reports." />;

  const multi = periods.length > 1;
  const shownPeriods = view ? [view] : periods;
  const measure = (s: ClassReportStudent) => (view || !multi ? s.periods[shownPeriods[0]]?.avg ?? null : s.year_avg);
  const rankOf = (s: ClassReportStudent) => (view || !multi ? s.periods[shownPeriods[0]]?.rank ?? null : s.year_rank);
  const missing = (s: ClassReportStudent) => shownPeriods.reduce((n, p) => n + Math.max(0, (s.periods[p]?.total ?? 0) - (s.periods[p]?.done ?? 0)), 0);

  const inSection = (report.data?.students ?? []).filter((s) => !sectionId || s.section_id === sectionId);
  const term = q.trim().toLowerCase();
  const rows = inSection
    .filter((s) => !term || s.name.toLowerCase().includes(term) || s.reg_no.toLowerCase().includes(term))
    .sort((a, b) => sortBy === "rank" ? (rankOf(a) ?? 1e9) - (rankOf(b) ?? 1e9) || (a.roll ?? 1e9) - (b.roll ?? 1e9) : 0);
  const avgs = inSection.map(measure).filter((v): v is number => v != null);
  const classAvg = avgs.length ? avgs.reduce((a, b) => a + b, 0) / avgs.length : null;
  const missingCount = inSection.filter((s) => missing(s) > 0).length;
  const sectionName = (id: string) => cls?.sections.find((x) => x.id === id)?.name ?? "";
  const measureLabel = view || (!multi && periods[0]) || "Year";

  return (
    <div className="mx-auto max-w-6xl">
      <PageHead kicker="Results" title="Report cards" sub="Averages, rank and missing results for each grade. Open a student to view, print or download their report card.">
        {isAdmin && <Btn variant="soft" onClick={() => setBulkOpen(true)}><FileDown className="h-4 w-4" /> Print many</Btn>}
      </PageHead>
      {bulkOpen && <BulkReportCardsModal initialClassId={classId} onClose={() => setBulkOpen(false)} />}

      <div className="anim-rise mb-4 flex flex-wrap items-end gap-3">
        <Field label="Grade" className="w-36">
          <Select value={classId} onChange={(e) => { setClassId(e.target.value); setSectionId(""); }}>{db.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        </Field>
        {(cls?.sections.length ?? 0) > 1 && (
          <Field label="Section" className="w-32">
            <Select value={sectionId} onChange={(e) => setSectionId(e.target.value)}><option value="">All</option>{cls?.sections.map((sec) => <option key={sec.id} value={sec.id}>{sec.name}</option>)}</Select>
          </Field>
        )}
        {multi && (
          <Field label="Show" className="w-40">
            <Select value={view} onChange={(e) => setView(e.target.value)}><option value="">Whole year</option>{periods.map((p) => <option key={p} value={p}>{p}</option>)}</Select>
          </Field>
        )}
        <Field label="Sort" className="w-32">
          <Select value={sortBy} onChange={(e) => setSortBy(e.target.value as "roll" | "rank")}><option value="roll">Roll order</option><option value="rank">By rank</option></Select>
        </Field>
        <div className="relative mb-px w-full sm:w-56">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-soft" />
          <TextInput className="pl-8" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a student" />
        </div>
        <label className="mb-2.5 flex cursor-pointer items-center gap-1.5 text-[12.5px] font-medium text-soft">
          <input type="checkbox" className={checkboxCls} checked={publishedOnly} onChange={(e) => setPublishedOnly(e.target.checked)} /> Published results only
        </label>
      </div>

      <Panel className="anim-rise overflow-hidden">
        {report.isPending ? <SkeletonTable bare rows={6} cols={5} /> : report.error ? (
          <EmptyState icon={<AlertTriangle className="h-5 w-5" />} title="Couldn't load this grade" body={(report.error as Error).message} />
        ) : periods.length === 0 ? (
          <EmptyState icon={<FileBarChart2 className="h-5 w-5" />} title={publishedOnly ? "Nothing published for this grade yet" : "No mark sheets for this grade yet"} body={publishedOnly ? "Untick “Published results only” to see marks still in progress." : "Results show here once mark sheets are set up and marks are entered."} />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-mist px-4 py-3 sm:px-5">
              <h2 className="font-display text-[15px] font-bold text-ink">
                {cls?.name}{sectionId ? ` · Section ${sectionName(sectionId)}` : ""} <span className="font-medium text-soft">· {inSection.length} students</span>
              </h2>
              <span className="flex flex-wrap items-center gap-2 text-[12px]">
                {classAvg != null && <span className="text-soft">{measureLabel} average <b className="font-semibold text-pine-700 dark:text-mint-200">{fmt1(classAvg)}%</b></span>}
                {missingCount > 0
                  ? <span className="rounded-full bg-gold-100 px-2.5 py-0.5 font-semibold text-gold-700 dark:text-gold-300">{missingCount} with missing results</span>
                  : <span className="inline-flex items-center gap-1 font-semibold text-pine-700 dark:text-mint-200"><Check className="h-3.5 w-3.5" /> All results complete</span>}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px]">
                <thead className="border-b border-mist bg-paper/60">
                  <tr>
                    <th className={`${thCls()} w-12`}>#</th>
                    <th className={thCls()}>Student</th>
                    {shownPeriods.map((p) => <th key={p} className={`${thCls()} text-center`}>{p}</th>)}
                    {!view && multi && <th className={`${thCls()} text-center`}>Year</th>}
                    <th className={`${thCls()} text-center`}>Rank</th>
                    <th className={thCls()}>Results</th>
                    <th className="w-24" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-mist/70">
                  {rows.map((s) => {
                    const rank = rankOf(s); const miss = missing(s);
                    const st = reportRowToStudent(s, yearId, classId);
                    return (
                      <tr key={s.id} onClick={() => setOpenStudent(st)} className="group cursor-pointer transition-colors hover:bg-pine-50/50">
                        <td className={`${tdCls()} tnum text-[12px] text-soft`}>{s.roll ?? "–"}</td>
                        <td className={tdCls()}>
                          <span className="flex items-center gap-2.5">
                            <Avatar student={st} size={30} />
                            <span className="min-w-0">
                              <span className="block font-semibold text-ink transition-colors group-hover:text-pine-700 dark:group-hover:text-mint-200">{s.name}</span>
                              <span className="block text-[11px] text-soft">{s.reg_no}{!sectionId && (cls?.sections.length ?? 0) > 1 ? ` · Section ${sectionName(s.section_id)}` : ""}</span>
                            </span>
                          </span>
                        </td>
                        {shownPeriods.map((p) => { const v = s.periods[p]?.avg; return <td key={p} className={`${tdCls()} tnum text-center text-[13px] ${v != null ? "text-ink" : "text-soft/50"}`}>{v != null ? `${fmt1(v)}%` : "–"}</td>; })}
                        {!view && multi && <td className={`${tdCls()} tnum text-center text-[13.5px] font-bold ${s.year_avg != null ? "text-pine-800 dark:text-mint-100" : "text-soft/50"}`}>{s.year_avg != null ? `${fmt1(s.year_avg)}%` : "–"}</td>}
                        <td className={`${tdCls()} tnum text-center`}>
                          {rank ? <><span className={`block text-[13px] ${rank <= 3 ? "font-bold text-gold-700 dark:text-gold-300" : "text-ink"}`}>{ordinal(rank)}</span><span className="block text-[10.5px] text-soft">of {s.section_size}</span></> : <span className="text-soft/50">–</span>}
                        </td>
                        <td className={tdCls()}>
                          {miss > 0 ? <span className="rounded-full bg-gold-100 px-2 py-0.5 text-[11.5px] font-semibold text-gold-700 dark:text-gold-300">{miss} missing</span>
                            : <span className="inline-flex items-center gap-1 text-[12px] font-medium text-pine-700 dark:text-mint-200"><Check className="h-3.5 w-3.5" /> Complete</span>}
                        </td>
                        <td className={`${tdCls()} text-right`}><Btn size="sm" variant="soft" onClick={(e) => { e.stopPropagation(); setOpenStudent(st); }}><Eye className="h-3.5 w-3.5" /> View</Btn></td>
                      </tr>
                    );
                  })}
                  {rows.length === 0 && <tr><td colSpan={shownPeriods.length + 6}><EmptyState icon={<FileBarChart2 className="h-5 w-5" />} title="No students match" body="Try another section or search." /></td></tr>}
                </tbody>
              </table>
            </div>
            <p className="border-t border-mist px-4 py-2.5 text-[11.5px] text-soft sm:px-5">
              Averages count subjects with every assessment marked. Rank is within the student's section.{publishedOnly ? "" : " Includes marks not yet published."}
            </p>
          </>
        )}
      </Panel>

      {openStudent && <ReportCardModal student={openStudent} publishedOnly={publishedOnly} onClose={() => setOpenStudent(null)} />}
    </div>
  );
}

/* ---- Bulk report cards: pick students, one PDF with a card each ------ */
const MAX_BULK_REPORTS = 300;

function BulkReportCardsModal({ onClose, initialClassId }: { onClose: () => void; initialClassId: string }) {
  const { db, toast } = useApp();
  const { yearId } = useAcademicYear();
  const grading = useGrading();
  const structures = useAssessmentStructures();
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  const [cls, setCls] = useState(initialClassId);
  const [sec, setSec] = useState("");
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState<Map<string, StudentRow>>(new Map());
  const [period, setPeriod] = useState(""); // "" = all terms
  const [detail, setDetail] = useState<ReportDetail>("summary");
  const [publishedOnly, setPublishedOnly] = useState(true);
  const [busy, setBusy] = useState<"" | "all" | "pdf">("");
  const [progress, setProgress] = useState("");

  useEffect(() => { const t = setTimeout(() => { setDq(q.trim()); setPage(0); }, 250); return () => clearTimeout(t); }, [q]);
  const list = useStudents({ classId: cls || undefined, sectionId: sec || undefined, search: dq || undefined, page, pageSize: 50 });
  const periods = useMemo(() => Array.from(new Set(structures.rows.map((r) => r.period))), [structures.rows]);

  const toggle = (r: StudentRow) => setPicked((m) => { const n = new Map(m); if (n.has(r.student_id)) n.delete(r.student_id); else n.set(r.student_id, r); return n; });
  const addMany = (rows: StudentRow[]) => setPicked((m) => { const n = new Map(m); rows.forEach((r) => n.set(r.student_id, r)); return n; });

  const selectAllMatching = async () => {
    if (!yearId) return;
    setBusy("all");
    try {
      const rows = await listStudentRowsAll(yearId, { classId: cls || undefined, sectionId: sec || undefined, search: dq || undefined });
      addMany(rows);
      toast(`${rows.length} student${rows.length === 1 ? "" : "s"} selected.`);
    } catch { toast("Couldn't load the full list.", "warn"); }
    finally { setBusy(""); }
  };

  /** Class → section → name, so cards come out in register order. */
  const ordered = useMemo(() => {
    const ci = (id: string) => { const i = db.classes.findIndex((c) => c.id === id); return i < 0 ? 999 : i; };
    return [...picked.values()].sort((a, b) =>
      ci(a.class_id) - ci(b.class_id) || a.section_id.localeCompare(b.section_id) || a.full_name.localeCompare(b.full_name));
  }, [picked, db.classes]);

  const download = async () => {
    if (!yearId || ordered.length === 0) return;
    if (ordered.length > MAX_BULK_REPORTS) { toast(`Please select at most ${MAX_BULK_REPORTS} students per file.`, "warn"); return; }
    setBusy("pdf"); setProgress("Preparing…");
    try {
      const logo = await loadSchoolLogo(db.settings);
      const termLabel = period || "All terms";
      const showGrade = getYear(db, yearId)?.showGrade !== false;
      // Rank, class size and days absent: one call per grade.
      const stats = new Map<string, ClassReportStudent>();
      for (const classId of new Set(ordered.map((r) => r.class_id))) {
        try { (await fetchClassReport(yearId, classId, null, publishedOnly)).students.forEach((s) => stats.set(s.id, s)); } catch { /* cards print without rank */ }
      }
      const out: (CardData | null)[] = new Array(ordered.length).fill(null);
      let next = 0, done = 0;
      const worker = async () => {
        while (next < ordered.length) {
          const idx = next++;
          const r = ordered[idx];
          try {
            const [res, full] = await Promise.all([
              fetchStudentResults(yearId, r.student_id, publishedOnly),
              fetchStudentFull(yearId, r.student_id).catch(() => null),
            ]);
            const rows = normalizeReportResults(res.results ?? []);
            const chosen = period ? rows.filter((x) => x.st.period === period) : rows;
            if (chosen.length > 0) {
              const student = full ?? ({
                id: r.student_id, regId: r.reg_no, firstName: r.first_name, middleName: r.middle_name ?? "", lastName: r.last_name,
                gender: r.gender === "Female" ? "Female" : "Male", dob: r.dob ?? "", status: "active", photo: r.photo_path ?? undefined,
                guardian: { father: "", relation: "Guardian" }, admission: { number: "", date: "", type: "" }, history: [], documents: [],
                enrollment: { yearId, classId: r.class_id, sectionId: r.section_id, status: "active" },
              } as unknown as Student);
              out[idx] = await prepareCardData(db, { grading, showGrade, yearId, stats: stats.get(r.student_id), fetchFull: false }, student, chosen, detail, termLabel, logo);
            }
          } catch { /* this student is skipped and counted below */ }
          setProgress(`Preparing ${++done} / ${ordered.length}…`);
        }
      };
      await Promise.all(Array.from({ length: 6 }, worker));
      const cards = out.filter((c): c is CardData => c !== null);
      if (cards.length === 0) { toast("None of the selected students have results for this selection.", "warn"); return; }
      const doc = await buildReportCardsPdf(cards);
      doc.save(`Report-cards-${fileSlug(termLabel)}-${detail}-${cards.length}-students.pdf`);
      const skipped = ordered.length - cards.length;
      toast(`Downloaded ${cards.length} report card${cards.length === 1 ? "" : "s"}${skipped ? ` · ${skipped} skipped (no results)` : ""}.`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't create the report cards.", "warn");
    } finally { setBusy(""); setProgress(""); }
  };

  const rows = list.rows;
  const pageAllOn = rows.length > 0 && rows.every((r) => picked.has(r.student_id));

  return (
    <Modal title="Print many report cards" kicker={`${picked.size} selected`} onClose={onClose} wide
      footer={<>
        <Btn variant="soft" onClick={onClose}>Close</Btn>
        <span className="flex-1 text-[11.5px] font-semibold text-soft">{progress}</span>
        <Btn onClick={() => void download()} disabled={!!busy || picked.size === 0}><Download className="h-4 w-4" /> {busy === "pdf" ? "Working…" : "Download PDF"}</Btn>
      </>}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[160px] flex-1">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-soft" />
          <TextInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or student ID…" className="!py-1.5 !pl-8 text-[12.5px]" />
        </div>
        <Select value={cls} onChange={(e) => { setCls(e.target.value); setSec(""); setPage(0); }} className="!w-36 !py-1.5 text-[12.5px]">
          <option value="">All grades</option>
          {db.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
        <Select value={sec} onChange={(e) => { setSec(e.target.value); setPage(0); }} disabled={!cls} className="!w-32 !py-1.5 text-[12.5px]">
          <option value="">All sections</option>
          {getClass(db, cls)?.sections.map((s) => <option key={s.id} value={s.id}>Section {s.name}</option>)}
        </Select>
      </div>

      <div className="mb-2 flex flex-wrap items-center gap-2 text-[12px]">
        <Select value={period} onChange={(e) => setPeriod(e.target.value)} className="!w-40 !py-1.5 text-[12.5px]">
          <option value="">Whole year</option>
          {periods.map((p) => <option key={p} value={p}>{p}</option>)}
        </Select>
        <Select value={detail} onChange={(e) => setDetail(e.target.value as ReportDetail)} className="!w-36 !py-1.5 text-[12.5px]">
          {DETAIL_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </Select>
        <label className="flex cursor-pointer items-center gap-1.5 font-semibold text-soft">
          <input type="checkbox" className={checkboxCls} checked={publishedOnly} onChange={(e) => setPublishedOnly(e.target.checked)} /> Published results only
        </label>
      </div>

      <div className="mb-2 flex flex-wrap items-center gap-2 text-[12px]">
        <Btn size="sm" variant="soft" onClick={() => pageAllOn ? setPicked((m) => { const n = new Map(m); rows.forEach((r) => n.delete(r.student_id)); return n; }) : addMany(rows)} disabled={rows.length === 0}>
          {pageAllOn ? "Unselect this page" : "Select this page"}
        </Btn>
        <Btn size="sm" variant="soft" onClick={() => void selectAllMatching()} disabled={!!busy || list.total === 0}>
          {busy === "all" ? "Selecting…" : `Select all ${list.total} matching`}
        </Btn>
        {picked.size > 0 && <Btn size="sm" variant="soft" onClick={() => setPicked(new Map())}>Clear selection</Btn>}
        <span className="ml-auto text-soft">One A4 card per student, with barcode and photo</span>
      </div>

      <div className="grid max-h-[40vh] gap-1.5 overflow-y-auto rounded-lg border border-mist p-2 sm:grid-cols-2">
        {rows.map((r) => {
          const on = picked.has(r.student_id);
          return (
            <button key={r.student_id} type="button" onClick={() => toggle(r)}
              className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-all ${on ? "border-gold-400 bg-gold-100/60" : "border-mist bg-card hover:border-pine-300"}`}>
              {on ? <CheckSquare className="h-4 w-4 shrink-0 text-pine-700 dark:text-mint-200" /> : <Square className="h-4 w-4 shrink-0 text-soft" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-bold text-ink">{r.full_name}</span>
                <span className="block truncate font-mono text-[10.5px] text-soft">{r.reg_no} · {getClass(db, r.class_id)?.name ?? ""}</span>
              </span>
            </button>
          );
        })}
        {rows.length === 0 && <p className="col-span-full py-6 text-center text-[12px] text-soft">{list.isPending ? "Loading…" : "No students match."}</p>}
      </div>

      <div className="mt-2 flex items-center justify-between text-[11.5px] text-soft">
        <Btn size="sm" variant="soft" disabled={page <= 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>Previous</Btn>
        <span className="font-mono">Page {page + 1} / {list.pageCount}</span>
        <Btn size="sm" variant="soft" disabled={page + 1 >= list.pageCount} onClick={() => setPage((p) => p + 1)}>Next</Btn>
      </div>
    </Modal>
  );
}

/** Student/guardian: only ever see PUBLISHED results. */
function ReportCardViewer() {
  const { db, currentUser } = useApp();
  const role = currentUser?.role;
  const kids = role === "guardian" ? childrenOf(db, currentUser) : (studentOf(db, currentUser) ? [studentOf(db, currentUser)!] : []);
  const [selId, setSelId] = useState(kids[0]?.id ?? "");
  const student = kids.find((k) => k.id === selId) ?? kids[0];
  if (!student) return <AccessDenied required="results.view_self / results.view_children" reason="No linked student record was found." />;

  return (
    <div className="mx-auto max-w-3xl">
      <PageHead kicker="Results" title={role === "guardian" ? "Grades" : "My grades"} sub="Only published results are shown here.">
        {role === "guardian" && kids.length > 1 && (
          <Field label="Child" className="w-48"><Select value={selId} onChange={(e) => setSelId(e.target.value)}>{kids.map((k) => <option key={k.id} value={k.id}>{shortName(k)}</option>)}</Select></Field>
        )}
      </PageHead>
      <ReportCardBody student={student} publishedOnly />
    </div>
  );
}

function ReportCardModal({ student, publishedOnly, onClose }: { student: Student; publishedOnly: boolean; onClose: () => void }) {
  return (
    <Modal title={fullName(student)} kicker="Report card" onClose={onClose} wide footer={<Btn variant="soft" onClick={onClose}>Close</Btn>}>
      <ReportCardBody student={student} publishedOnly={publishedOnly} staff />
    </Modal>
  );
}

type ReportResult = {
  st: AssessmentStructure;
  subject: { id: string; name: string; code: string; color: string | null };
  /** pct = Σ mark/max × weight; weights total 100, so it is the subject's score out of 100 */
  calc: { raw: Record<string, number>; pct: number; complete: boolean };
};

function normalizeReportResults(rows: import("../lib/api").StudentResultRow[]): ReportResult[] {
  return rows.map((r) => {
    const items = r.items.map((it) => ({ id: it.id, name: it.name, max: Number(it.max), weight: Number(it.weight) }));
    const raw = Object.fromEntries(Object.entries(r.marks ?? {}).map(([k, v]) => [k, Number(v)]));
    const complete = items.length > 0 && items.every((it) => raw[it.id] != null);
    const pct = items.reduce((sum, it) => sum + ((Number(raw[it.id]) || 0) / Math.max(1, it.max)) * it.weight, 0);
    return {
      st: { id: r.structure.id, yearId: r.structure.year_id, classId: r.structure.class_id, subjectId: r.structure.subject_id, period: r.structure.period, items },
      subject: r.subject,
      calc: { raw, pct, complete },
    };
  });
}

/* ---- Report card downloads -------------------------------------------------
   Every download is organised BY PERIOD (semester / term) first. Detail levels:
     summary  — subjects × semesters (score %, grade), averages and rank
     detailed — every assessment of every subject, per semester
     all      — both                                                           */
type ReportDetail = "summary" | "detailed" | "all";
type ReportFormat = "pdf" | "xlsx";

/** What a card needs besides the student's own results. */
interface CardCtx {
  grading: DB["grading"];
  showGrade: boolean;
  yearId: string;
  /** rank, class size, days absent (from get_class_report) */
  stats?: ClassReportStudent | null;
  /** fetch the full student record (photo, gender, date of birth) first */
  fetchFull?: boolean;
}

/** Group results by period, keeping the order periods first appear in. */
function groupByPeriod(results: ReportResult[]): [string, ReportResult[]][] {
  const map = new Map<string, ReportResult[]>();
  for (const r of results) map.set(r.st.period, [...(map.get(r.st.period) ?? []), r]);
  return Array.from(map.entries());
}

/** Average % of the completed subjects of one term (null when none are complete). */
function periodAverage(rows: ReportResult[]): number | null {
  const done = rows.filter((r) => r.calc.complete);
  return done.length ? done.reduce((s, r) => s + r.calc.pct, 0) / done.length : null;
}
const meanOf = (vals: (number | null | undefined)[]) => { const v = vals.filter((x): x is number => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };

/** Average and rank for a selection: one semester, or the whole year. */
function cardFigures(results: ReportResult[], stats?: ClassReportStudent | null) {
  const groups = groupByPeriod(results);
  const per = Object.fromEntries(groups.map(([p, rows]) => [p, { avg: stats?.periods[p]?.avg ?? periodAverage(rows), rank: stats?.periods[p]?.rank ?? null }]));
  const single = groups.length === 1 ? per[groups[0][0]] : null;
  const avg = single ? single.avg : (stats?.year_avg ?? meanOf(Object.values(per).map((x) => x.avg)));
  const rank = single ? single.rank : (stats?.year_rank ?? null);
  return { per, avg: avg != null ? Number(avg) : null, rank, size: stats?.section_size ?? null, absent: stats?.absent ?? null };
}

const fileSlug = (s: string) => s.trim().replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "report";
const reportFileName = (student: Student, termLabel: string, detail: ReportDetail, format: ReportFormat) =>
  `Report-${student.regId}-${fileSlug(termLabel)}-${detail}.${format}`;

async function exportReportCardXlsx(db: DB, ctx: CardCtx, student: Student, results: ReportResult[], detail: ReportDetail, termLabel: string) {
  const { showGrade } = ctx;
  const gradeOf = (r: ReportResult) => (r.calc.complete ? gradeLetter(r.calc.pct, ctx.grading) : "");
  const fig = cardFigures(results, ctx.stats);

  // One sheet per term. Excel sheet names: max 31 chars, no \ / ? * [ ] :, and unique.
  const used = new Set<string>();
  const sheetName = (period: string) => {
    const base = period.replace(/[\\/?*[\]:]/g, " ").trim().slice(0, 26) || "Term";
    let name = base;
    let n = 2;
    while (used.has(name.toLowerCase())) name = `${base} ${n++}`;
    used.add(name.toLowerCase());
    return name;
  };
  const rankText = (p: string) => (fig.per[p]?.rank ? `${ordinal(fig.per[p].rank!)}${fig.size ? ` of ${fig.size}` : ""}` : "");

  const sheets: SheetSpec[] = groupByPeriod(results).map(([period, rows]) => {
    const avg = fig.per[period]?.avg;
    if (detail === "summary") {
      return {
        name: sheetName(period),
        header: ["Subject", "Score %", ...(showGrade ? ["Grade"] : [])],
        rows: [
          ...rows.map((r) => [r.subject?.name ?? "", r.calc.complete ? num1(r.calc.pct) : "", ...(showGrade ? [gradeOf(r)] : [])]),
          ["Average", avg != null ? num1(avg) : "", ...(showGrade ? [""] : [])],
          ["Rank", rankText(period), ...(showGrade ? [""] : [])],
        ],
      };
    }
    const body: (string | number)[][] = [];
    rows.forEach((r) => {
      r.st.items.forEach((it) => body.push([r.subject?.name ?? "", it.name, it.max, it.weight, r.calc.raw[it.id] ?? "", ...(showGrade ? [""] : [])]));
      body.push([r.subject?.name ?? "", "Subject score %", "", "", r.calc.complete ? num1(r.calc.pct) : "", ...(showGrade ? [gradeOf(r)] : [])]);
    });
    body.push(["Average", "", "", "", avg != null ? num1(avg) : "", ...(showGrade ? [""] : [])]);
    body.push(["Rank", "", "", "", rankText(period), ...(showGrade ? [""] : [])]);
    return {
      name: sheetName(period),
      header: ["Subject", "Assessment", "Out of", "Weight %", "Score", ...(showGrade ? ["Grade"] : [])],
      rows: body,
    };
  });

  const blob = await buildXlsx(sheets);
  downloadBlob(reportFileName(student, termLabel, detail, "xlsx"), blob);
}

/** Everything the printed card needs for one student (photo is fetched here). */
async function prepareCardData(db: DB, ctx: CardCtx, student: Student, results: ReportResult[], detail: ReportDetail, termLabel: string, logo: Awaited<ReturnType<typeof loadSchoolLogo>>): Promise<CardData> {
  let s = student;
  if (ctx.fetchFull !== false) {
    const full = await fetchStudentFull(ctx.yearId, student.id).catch(() => null);
    if (full) s = { ...full, enrollment: full.enrollment ?? student.enrollment };
  }
  const enr = s.enrollment ?? s.history?.[0];

  // Student photo (stored as a file key, or already a data URL). A missing or unreadable photo prints an empty frame.
  let photo: string | undefined;
  if (s.photo) {
    try {
      const raw = s.photo.startsWith("data:") ? s.photo : await getDownloadDataUrl("student_photo", s.id, s.photo);
      photo = await shrinkPhoto(raw, 420);
    } catch { /* frame */ }
  }

  const groups = groupByPeriod(results);
  const periods = groups.map(([p]) => p);
  const subjects: CardSubject[] = [];
  for (const r of results) {
    let sub = subjects.find((x) => x.name === (r.subject?.name ?? ""));
    if (!sub) { sub = { name: r.subject?.name ?? "", byPeriod: {} }; subjects.push(sub); }
    sub.byPeriod[r.st.period] = {
      pct: r.calc.complete ? r.calc.pct : null,
      items: r.st.items.map((it) => ({ name: it.name, max: it.max, weight: it.weight, score: r.calc.raw[it.id] ?? null })),
    };
  }
  const fig = cardFigures(results, ctx.stats);
  const band = fig.avg != null && ctx.showGrade ? gradeFor(fig.avg, ctx.grading) : null;
  const fmtN = (v: number) => String(Math.round(v * 100) / 100);
  const today = new Date();

  return {
    schoolName: db.settings.schoolName, motto: db.settings.motto, logo, photo,
    student: {
      name: fullName(s), regId: s.regId,
      placement: enr ? sectionLabel(db, enr.classId, enr.sectionId) : "–",
      roll: String(enr?.rollNumber ?? ctx.stats?.roll ?? "") || "–",
      gender: s.gender || "–", dob: s.dob ? fmtDate(s.dob) : "–",
    },
    yearName: getYear(db, ctx.yearId)?.name ?? "",
    termLabel: termLabel === "All terms" ? "Whole year" : termLabel,
    detail, showGrade: ctx.showGrade, periods, subjects,
    periodStats: fig.per,
    overall: { avg: fig.avg, rank: fig.rank, grade: band && band.grade !== "—" ? band.grade : "", remark: band?.remark ?? "" },
    sectionSize: fig.size, absent: fig.absent,
    gradeOf: (pct) => gradeLetter(pct, ctx.grading),
    gradeKey: [...ctx.grading].sort((a, b) => b.min - a.min).map((g) => `${g.grade} ${fmtN(g.min)}–${fmtN(g.max)}`),
    issued: `${String(today.getDate()).padStart(2, "0")}/${String(today.getMonth() + 1).padStart(2, "0")}/${today.getFullYear()}`,
    yearEnd: termLabel === "All terms" && periods.length > 1,
  };
}

async function buildReportCardPdf(db: DB, ctx: CardCtx, student: Student, results: ReportResult[], detail: ReportDetail, termLabel: string) {
  const logo = await loadSchoolLogo(db.settings);
  const data = await prepareCardData(db, ctx, student, results, detail, termLabel, logo);
  const doc = await buildReportCardsPdf([data]);
  return { doc, fileName: reportFileName(student, termLabel, detail, "pdf") };
}

async function exportReportCardPdf(db: DB, ctx: CardCtx, student: Student, results: ReportResult[], detail: ReportDetail, termLabel: string) {
  const { doc, fileName } = await buildReportCardPdf(db, ctx, student, results, detail, termLabel);
  doc.save(fileName);
}

/** Prints the exact PDF that Download produces. */
async function printReportCardPdf(db: DB, ctx: CardCtx, student: Student, results: ReportResult[], detail: ReportDetail, termLabel: string) {
  const { doc, fileName } = await buildReportCardPdf(db, ctx, student, results, detail, termLabel);
  printPdf(doc, fileName);
}

const DETAIL_OPTIONS: { id: ReportDetail; label: string; hint: string; icon: ReactNode }[] = [
  { id: "summary", label: "Summary", hint: "Each subject's score and grade per semester, with averages and rank.", icon: <FileBarChart2 className="h-3.5 w-3.5" /> },
  { id: "detailed", label: "Detailed", hint: "Every assessment with its score, out of and weight.", icon: <Table2 className="h-3.5 w-3.5" /> },
  { id: "all", label: "All", hint: "The summary plus the full breakdown, together.", icon: <Layers className="h-3.5 w-3.5" /> },
];
const FORMAT_OPTIONS: { id: ReportFormat; label: string; hint: string; icon: ReactNode }[] = [
  { id: "pdf", label: "PDF", hint: "Ready to print or share", icon: <Printer className="h-4 w-4" /> },
  { id: "xlsx", label: "Excel", hint: "One sheet per term", icon: <FileSpreadsheet className="h-4 w-4" /> },
];

const SheetLabel = ({ children }: { children: ReactNode }) => (
  <p className="mb-2 text-[10.5px] font-bold uppercase tracking-[0.12em] text-soft">{children}</p>
);

/** Pick term, detail level and format, then download. Opens as a sheet OVER the report card. */
function ReportDownloadDialog({ db, ctx, student, results, periods, initialPeriod, initialDetail, onClose }: {
  db: DB; ctx: CardCtx; student: Student; results: ReportResult[]; periods: string[]; initialPeriod: string; initialDetail: ReportDetail; onClose: () => void;
}) {
  const { toast } = useApp();
  const [period, setPeriod] = useState(initialPeriod); // "" = all terms
  const [detail, setDetail] = useState<ReportDetail>(initialDetail);
  const [format, setFormat] = useState<ReportFormat>("pdf");
  const [busy, setBusy] = useState(false);

  const chosen = period ? results.filter((r) => r.st.period === period) : results;
  const termCount = new Set(chosen.map((r) => r.st.period)).size;
  const termLabel = period || "All terms";
  const detailHint = DETAIL_OPTIONS.find((o) => o.id === detail)?.hint;

  const print = async () => {
    if (chosen.length === 0) return;
    setBusy(true);
    try { await printReportCardPdf(db, ctx, student, chosen, detail, termLabel); onClose(); }
    catch { toast("Could not prepare the report for printing.", "warn"); }
    finally { setBusy(false); }
  };

  const download = async () => {
    if (chosen.length === 0) return;
    setBusy(true);
    try {
      if (format === "xlsx") await exportReportCardXlsx(db, ctx, student, chosen, detail, termLabel);
      else await exportReportCardPdf(db, ctx, student, chosen, detail, termLabel);
      toast("Report downloaded.");
      onClose();
    } catch {
      toast("Could not create the file.", "warn");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      title="Download report card"
      kicker={fullName(student)}
      icon={<FileDown className="h-5 w-5" />}
      onClose={onClose}
      footer={<>
        <Btn variant="soft" onClick={onClose}>Cancel</Btn>
        <span className="flex-1" />
        {format === "pdf" && <Btn variant="soft" onClick={() => void print()} disabled={busy || chosen.length === 0}><Printer className="h-4 w-4" /> Print</Btn>}
        <Btn onClick={() => void download()} disabled={busy || chosen.length === 0}><FileDown className="h-4 w-4" /> {busy ? "Preparing…" : "Download"}</Btn>
      </>}
    >
      <div className="space-y-5 pt-1">
        <div>
          <SheetLabel>Semester / term</SheetLabel>
          <div className="-mx-5 flex gap-2 overflow-x-auto px-5 pb-1">
            {[["", "All terms"], ...periods.map((p) => [p, p])].map(([value, label]) => {
              const active = period === value;
              return (
                <button
                  key={value || "all"}
                  type="button"
                  onClick={() => setPeriod(value)}
                  aria-pressed={active}
                  className={`shrink-0 cursor-pointer rounded-full border px-3.5 py-1.5 text-[12.5px] font-bold transition-all duration-150 ${
                    active ? "border-pine-800 bg-gradient-to-br from-pine-600 to-pine-900 text-white shadow-sm" : "border-mist bg-card text-ink hover:border-pine-400"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <SheetLabel>Detail</SheetLabel>
          <div className="grid grid-cols-3 gap-1 rounded-xl bg-paper p-1 ring-1 ring-mist">
            {DETAIL_OPTIONS.map((o) => {
              const active = detail === o.id;
              return (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => setDetail(o.id)}
                  aria-pressed={active}
                  className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-[12.5px] font-bold transition-all duration-150 ${
                    active ? "bg-card text-pine-800 dark:text-mint-100 shadow-sm ring-1 ring-pine-200" : "text-soft hover:text-ink"
                  }`}
                >
                  {o.icon}
                  {o.label}
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-[12px] leading-snug text-soft">{detailHint}</p>
        </div>

        <div>
          <SheetLabel>Format</SheetLabel>
          <div className="grid grid-cols-2 gap-2">
            {FORMAT_OPTIONS.map((o) => {
              const active = format === o.id;
              return (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => setFormat(o.id)}
                  aria-pressed={active}
                  className={`flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-all duration-150 ${
                    active ? "border-pine-800 bg-gradient-to-br from-pine-600 to-pine-900 text-white shadow-md" : "border-mist bg-card text-ink hover:border-pine-400"
                  }`}
                >
                  <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${active ? "bg-white/15 text-gold-400" : "bg-pine-50 text-pine-600 dark:text-mint-300"}`}>{o.icon}</span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-bold leading-tight">{o.label}</span>
                    <span className={`block truncate text-[11.5px] ${active ? "text-mint-100" : "text-soft"}`}>{o.hint}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className={`flex items-center gap-3 rounded-xl border px-3.5 py-3 ${chosen.length === 0 ? "border-gold-300 bg-gold-100/50" : "border-mist bg-paper/70"}`}>
          <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${chosen.length === 0 ? "bg-gold-100 text-gold-700 dark:text-gold-300" : "bg-pine-100 text-pine-700 dark:text-mint-200"}`}><FileDown className="h-4 w-4" /></span>
          <div className="min-w-0 flex-1">
            <p className="truncate font-mono text-[12px] font-semibold text-ink">{reportFileName(student, termLabel, detail, format)}</p>
            <p className={`text-[11.5px] ${chosen.length === 0 ? "font-semibold text-gold-700 dark:text-gold-300" : "text-soft"}`}>
              {chosen.length === 0 ? "No results for this selection." : `${chosen.length} subject result${chosen.length === 1 ? "" : "s"} · ${termCount} term${termCount === 1 ? "" : "s"}, grouped by term`}
            </p>
          </div>
        </div>
      </div>
    </Sheet>
  );
}

function ReportCardBody({ student, publishedOnly, staff }: { student: Student; publishedOnly?: boolean; staff?: boolean }) {
  const { db, yearId } = useApp();
  const grading = useGrading();
  const showGrade = getYear(db, yearId)?.showGrade !== false;
  const resultsQuery = useStudentResults(student.id, publishedOnly);
  const results = useMemo(() => normalizeReportResults(resultsQuery.data?.results ?? []), [resultsQuery.data]);
  // Rank, class size and days absent come from the grade's report (shared cache with the list).
  const classReport = useClassReport(student.enrollment?.classId, null, !!publishedOnly, !!staff);
  const stats = classReport.data?.students.find((x) => x.id === student.id) ?? null;
  const ctx: CardCtx = { grading, showGrade, yearId, stats };
  const [tab, setTab] = useState<"summary" | "detailed">("summary");
  const [downloadOpen, setDownloadOpen] = useState(false);

  // Results are always grouped by period (semester/term), in term order.
  const periods = useMemo(() => {
    const seen: string[] = [];
    for (const r of results) if (!seen.includes(r.st.period)) seen.push(r.st.period);
    return seen;
  }, [results]);
  const [periodFilter, setPeriodFilter] = useState("");
  useEffect(() => { if (periodFilter && !periods.includes(periodFilter)) setPeriodFilter(""); }, [periods, periodFilter]);

  const filteredResults = periodFilter ? results.filter((r) => r.st.period === periodFilter) : results;
  const groups = useMemo(() => groupByPeriod(filteredResults), [filteredResults]);
  const fig = cardFigures(filteredResults, stats);
  const overallGrade = fig.avg != null && showGrade ? gradeLetter(fig.avg, grading) : "";
  const periodLine = (p: string) => {
    const x = fig.per[p];
    return [x?.avg != null ? `Average ${fmt1(x.avg)}%` : "", x?.rank ? `Rank ${ordinal(x.rank)}${fig.size ? ` of ${fig.size}` : ""}` : ""].filter(Boolean).join(" · ");
  };

  if (resultsQuery.isPending) return <SkeletonTable rows={5} cols={5} />;
  if (resultsQuery.error) return <EmptyState icon={<AlertTriangle className="h-5 w-5" />} title="Results unavailable" body={(resultsQuery.error as Error).message || "Could not load this report card."} />;

  const empty = (
    <EmptyState icon={<FileBarChart2 className="h-5 w-5" />} title={publishedOnly ? "No published results yet" : "No results yet"}
      body={publishedOnly ? "Results appear here once the office publishes them." : "No assessment results have been entered for this student."} />
  );

  return (
    <div className="anim-rise">
      <div className="mb-4 overflow-hidden rounded-xl border border-mist">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="font-display text-[15px] font-bold text-ink">{fullName(student)}</p>
            <p className="text-[12px] text-soft">{student.enrollment ? sectionLabel(db, student.enrollment.classId, student.enrollment.sectionId) : "–"} · {student.regId}</p>
          </div>
          {staff && (
            <div className="flex gap-2">
              <Btn size="sm" variant="soft" onClick={() => { void printReportCardPdf(db, ctx, student, filteredResults, tab === "summary" ? "summary" : "detailed", periodFilter || "All terms").catch(() => {}); }} disabled={results.length === 0}><Printer className="h-3.5 w-3.5" /> Print</Btn>
              <Btn size="sm" variant="soft" onClick={() => setDownloadOpen(true)} disabled={results.length === 0}><FileDown className="h-3.5 w-3.5" /> Download</Btn>
            </div>
          )}
        </div>
        {results.length > 0 && (
          <div className="grid grid-cols-2 divide-mist border-t border-mist bg-paper/50 sm:grid-cols-4 sm:divide-x">
            {[
              { label: periodFilter ? `${periodFilter} average` : periods.length > 1 ? "Year average" : "Average", value: fig.avg != null ? `${fmt1(fig.avg)}%` : "–", strong: true },
              ...(showGrade ? [{ label: "Grade", value: overallGrade || "–", strong: false }] : []),
              ...(staff ? [{ label: "Rank in section", value: fig.rank ? `${ordinal(fig.rank)}${fig.size ? ` of ${fig.size}` : ""}` : "–", strong: false }] : []),
              ...(staff ? [{ label: "Days absent", value: fig.absent != null ? String(fig.absent) : "–", strong: false }] : []),
            ].map((x) => (
              <div key={x.label} className="px-4 py-2.5">
                <p className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-soft">{x.label}</p>
                <p className={`tnum mt-0.5 text-[17px] font-bold ${x.strong ? "text-pine-800 dark:text-mint-100" : "text-ink"}`}>{x.value}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <Tabs tabs={[{ id: "summary", label: "Summary", icon: <FileBarChart2 className="h-3.5 w-3.5" /> }, { id: "detailed", label: "Detailed", icon: <Table2 className="h-3.5 w-3.5" /> }]} active={tab} onChange={(id) => setTab(id as "summary" | "detailed")} />
        {periods.length > 1 && (
          <div className="w-44">
            <Select value={periodFilter} onChange={(e) => setPeriodFilter(e.target.value)}>
              <option value="">Whole year</option>
              {periods.map((p) => <option key={p} value={p}>{p}</option>)}
            </Select>
          </div>
        )}
      </div>

      {tab === "summary" ? (
        <Panel className="overflow-x-auto">
          <table className="academic-results-table w-full min-w-[460px]">
            <thead className="border-b border-mist bg-paper/60"><tr><th className={thCls()}>Subject</th><th className={`${thCls()} text-center`}>Score</th>{showGrade && <th className={`${thCls()} text-center`}>Grade</th>}</tr></thead>
            {groups.map(([period, rows]) => (
              <tbody key={period} className="divide-y divide-mist/70">
                <tr className="border-y border-mist bg-pine-50/70">
                  <td colSpan={showGrade ? 3 : 2} className="px-3 py-2">
                    <span className="flex flex-wrap items-center justify-between gap-2"><span className="text-[12.5px] font-bold text-pine-800 dark:text-mint-100">{period}</span><span className="text-[12px] font-semibold text-gold-700 dark:text-gold-300">{periodLine(period)}</span></span>
                  </td>
                </tr>
                {rows.map((r) => {
                  const g = r.calc.complete && showGrade ? gradeLetter(r.calc.pct, grading) : "";
                  return (
                    <tr key={r.st.id}>
                      <td className={tdCls()}>{r.subject?.name}</td>
                      <td className={`${tdCls()} tnum text-center font-semibold ${r.calc.complete ? "text-ink" : "text-soft"}`}>{r.calc.complete ? `${fmt1(r.calc.pct)}%` : "incomplete"}</td>
                      {showGrade && <td className={`${tdCls()} text-center`}>{g ? <Chip tone={bandTone(g, grading)}>{g}</Chip> : <span className="text-soft/50">–</span>}</td>}
                    </tr>
                  );
                })}
              </tbody>
            ))}
            {groups.length === 0 && <tbody><tr><td colSpan={showGrade ? 3 : 2}>{empty}</td></tr></tbody>}
          </table>
        </Panel>
      ) : (
        <div className="space-y-5">
          {groups.map(([period, rows]) => (
            <div key={period}>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b-2 border-gold-400 pb-1.5">
                <span className="text-[13px] font-bold text-pine-800 dark:text-mint-100">{period}</span><span className="text-[12px] font-semibold text-gold-700 dark:text-gold-300">{periodLine(period)}</span>
              </div>
              <div className="space-y-3">
                {rows.map((r) => (
                  <Panel key={r.st.id} className="overflow-hidden">
                    <div className="flex items-center justify-between border-b border-mist bg-paper/60 px-4 py-2.5">
                      <span className="text-[13px] font-bold text-ink">{r.subject?.name}</span>
                      <span className="tnum text-[13px] font-bold text-pine-800 dark:text-mint-100">{r.calc.complete ? `${fmt1(r.calc.pct)}%` : "Incomplete"}</span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="academic-results-table w-full min-w-[420px]">
                        <thead className="border-b border-mist bg-paper/40"><tr><th className={thCls()}>Assessment</th><th className={`${thCls()} text-center`}>Score</th><th className={`${thCls()} text-center`}>Out of</th><th className={`${thCls()} text-center`}>Weight</th></tr></thead>
                        <tbody className="divide-y divide-mist/70">
                          {r.st.items.map((it) => (
                            <tr key={it.id}>
                              <td className={tdCls()}>{it.name}</td>
                              <td className={`${tdCls()} tnum text-center font-semibold`}>{r.calc.raw[it.id] ?? "–"}</td>
                              <td className={`${tdCls()} tnum text-center text-soft`}>{it.max}</td>
                              <td className={`${tdCls()} tnum text-center text-soft`}>{it.weight}%</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </Panel>
                ))}
              </div>
            </div>
          ))}
          {groups.length === 0 && <Panel>{empty}</Panel>}
        </div>
      )}
      {downloadOpen && (
        <ReportDownloadDialog
          db={db}
          ctx={ctx}
          student={student}
          results={results}
          periods={periods}
          initialPeriod={periodFilter}
          initialDetail={tab === "detailed" ? "detailed" : "summary"}
          onClose={() => setDownloadOpen(false)}
        />
      )}
    </div>
  );
}

/* =========================================================================
   FEES (admin ledger + simple receipts)
   ========================================================================= */
function feeStudentToStudent(r: { student_id: string; full_name: string; reg_no: string; class_id: string | null; section_id: string | null }): Student {
  const parts = String(r.full_name ?? "").trim().split(/\s+/);
  return {
    id: r.student_id,
    regId: r.reg_no,
    firstName: parts[0] ?? "",
    middleName: "",
    lastName: parts.slice(1).join(" "),
    gender: "Male",
    dob: "",
    status: "active",
    guardian: { father: "", relation: "Guardian" },
    admission: { number: "", date: "", type: "" },
    enrollment: r.class_id ? { yearId: "", classId: r.class_id, sectionId: r.section_id ?? "", status: "active" } : undefined,
    history: [], documents: [],
  };
}

function feeRequestToPaymentRequest(r: any): PaymentRequest {
  return {
    id: r.id, studentId: r.student_id, feeItemId: r.fee_item_id, amount: Number(r.amount),
    bankAccountId: r.bank_account_id, bankName: r.bank_name, reference: r.reference ?? undefined,
    receiptPath: r.receipt_path ?? undefined, receiptName: r.receipt_name ?? undefined,
    submittedBy: r.submitted_by, submittedByName: r.submitted_by_name ?? undefined, submittedAt: r.submitted_at,
    status: r.status, reviewedBy: r.reviewed_by ?? undefined, reviewedByName: r.reviewed_by_name ?? undefined,
    reviewedAt: r.reviewed_at ?? undefined, reviewNote: r.review_note ?? undefined,
    studentName: r.student_name ?? r.student_id, feeLabel: r.fee_label ?? r.fee_item_id,
  } as PaymentRequest & { studentName: string; feeLabel: string };
}

/* =========================================================================
   FEES (server-paged admin ledger + targeted receipts/payment requests)
   ========================================================================= */
export function FeesPage() {
  const { db, currentUser, toast, update, yearId } = useApp();
  const confirm = useConfirm();
  const canView = hasPermission(db, currentUser, "fees.view");
  const canManage = hasPermission(db, currentUser, "fees.manage");
  const canAnalyze = hasPermission(db, currentUser, "fees.analysis");   // school-wide totals: super admin by default
  const [feesTab, setFeesTab] = useState<"ledgers" | "fees">("ledgers");
  const [classId, setClassId] = useState("");
  const [sectionId, setSectionId] = useState("");
  const [q, setQ] = useState("");
  const [feePage, setFeePage] = useState(0);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [openStudent, setOpenStudent] = useState<Student | null>(null);
  const [reviewRequest, setReviewRequest] = useState<PaymentRequest | null>(null);
  const [bankOpen, setBankOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [whitelistOpen, setWhitelistOpen] = useState(false);
  const [receiptPreview, setReceiptPreview] = useState<PaymentRequest | null>(null);
  const [receiptQuery, setReceiptQuery] = useState("");
  const [receiptFeeFilter, setReceiptFeeFilter] = useState("all");
  const [receiptStatus, setReceiptStatus] = useState("all");
  const [receiptPage, setReceiptPage] = useState(0);
  const [bankDraft, setBankDraft] = useState({ bankName: "", accountName: "", accountNumber: "", branch: "" });

  const exportFeesPdf = async () => {
    if (pdfBusy || !yearId) return;
    setPdfBusy(true);
    try {
      const [rows, { buildTablePdf }] = await Promise.all([
        fetchFeeStudentSummaryAll(yearId, { classId: classId || undefined, sectionId: sectionId || undefined, search: q || undefined }),
        import("../lib/tablePdf"),
      ]);
      if (rows.length === 0) { toast("There are no students to export.", "warn"); return; }
      const logo = await loadSchoolLogo(db.settings);
      const yr = db.years.find((y) => y.id === yearId);
      const sec = cls?.sections.find((x) => x.id === sectionId);
      const scope = [cls ? (sec ? `${cls.name} - ${sec.name}` : cls.name) : "All grades", q.trim() ? `Search "${q.trim()}"` : ""].filter(Boolean).join("  |  ");
      const f = (n: number) => Number(n || 0).toLocaleString("en-US");
      const sum = rows.reduce((a, r) => ({ billed: a.billed + Number(r.billed), paid: a.paid + Number(r.paid), out: a.out + Number(r.outstanding) }), { billed: 0, paid: 0, out: 0 });
      const { doc } = await buildTablePdf(
        [
          { key: "name", label: "Student", w: 44, align: "left", bold: true, subKey: "reg" },
          { key: "cls", label: "Class", w: 22, align: "left" },
          { key: "billed", label: "Billed (Br)", w: 20, align: "right" },
          { key: "paid", label: "Paid (Br)", w: 20, align: "right" },
          { key: "out", label: "Outstanding (Br)", w: 22, align: "right", bold: true },
        ],
        rows.map((r) => ({
          name: r.full_name, reg: r.reg_no, cls: r.class_id ? sectionShort(db, r.class_id, r.section_id ?? "") : "—",
          billed: f(r.billed), paid: f(r.paid), out: Number(r.outstanding) > 0 ? f(r.outstanding) : "–",
        })),
        {
          stats: [
            { value: String(rows.length), label: "Students", accent: "gold" },
            { value: f(sum.billed), label: "Billed (Br)", accent: "pine" },
            { value: f(sum.paid), label: "Collected (Br)", accent: "pine" },
            { value: f(sum.out), label: "Outstanding (Br)", accent: "rose" },
          ],
          totalRow: { name: "TOTAL", reg: "", cls: "", billed: f(sum.billed), paid: f(sum.paid), out: f(sum.out) },
          meta: {
            schoolName: db.settings.schoolName ?? "", motto: db.settings.motto ?? "", logo,
            title: "Fees", subtitle: `${scope}${yr ? `  |  AY ${fmtYear(yr)}` : ""}`,
            generatedText: fmtDate(todayISO()), pageLabel: "Page", generatedLabel: "Generated",
          },
        },
      );
      doc.save(`fees-${todayISO()}.pdf`);
    } catch (e) { toast(e instanceof Error ? e.message : "Couldn't build the PDF.", "warn"); }
    finally { setPdfBusy(false); }
  };

  const cls = getClass(db, classId);
  const feeQuery = useFeeStudentSummary({ classId: classId || undefined, sectionId: sectionId || undefined, search: q || undefined, page: feePage, pageSize: 50 });
  const pendingQuery = useFeePaymentRequests({ status: "pending", page: 0, pageSize: 50 });
  const receiptQueryResult = useFeePaymentRequests({
    status: receiptStatus === "all" ? undefined : receiptStatus,
    search: receiptQuery || undefined,
    receiptOnly: true,
    page: receiptPage,
    pageSize: 50,
  });

  useEffect(() => { setFeePage(0); }, [classId, sectionId, q]);
  useEffect(() => { setReceiptPage(0); }, [receiptQuery, receiptStatus, receiptFeeFilter]);

  if (!canView) {
    return <AccessDenied required="fees.view" reason="You don't have permission to view fee records." />;
  }

  const pendingRequests = (pendingQuery.rows ?? []).map(feeRequestToPaymentRequest);
  const receiptRows = (receiptQueryResult.rows ?? []).map(feeRequestToPaymentRequest);
  const feeOptions = [...new Set((receiptQueryResult.rows ?? []).map((r) => r.fee_label).filter(Boolean))].sort((a: string, b: string) => a.localeCompare(b));
  const filteredReceipts = receiptRows.filter((r: any) => receiptFeeFilter === "all" || r.feeLabel === receiptFeeFilter);
  const totals = { billed: feeQuery.billed, paid: feeQuery.collected, outstanding: feeQuery.outstanding };
  const bankAccounts = db.settings.bankAccounts ?? [];

  const addBankAccount = () => {
    if (!bankDraft.bankName.trim() || !bankDraft.accountName.trim() || !bankDraft.accountNumber.trim()) {
      toast("Bank, account name, and account number are all required.", "warn"); return;
    }
    void update((d) => {
      d.settings.bankAccounts = [...(d.settings.bankAccounts ?? []), {
        id: uid(), bankName: bankDraft.bankName.trim(), accountName: bankDraft.accountName.trim(),
        accountNumber: bankDraft.accountNumber.trim(), branch: bankDraft.branch.trim() || undefined,
      }];
    });
    toast("Bank account added — guardians will see it when paying by transfer.");
    setBankDraft({ bankName: "", accountName: "", accountNumber: "", branch: "" });
  };
  const removeBankAccount = async (id: string) => {
    const acct = (db.settings.bankAccounts ?? []).find((a) => a.id === id);
    const ok = await confirm({
      title: "Remove this bank account?",
      body: `${acct ? `${acct.bankName} — ${acct.accountName}` : "This account"} will no longer be shown to guardians paying by transfer.`,
      confirmLabel: "Remove account",
      variant: "danger",
    });
    if (!ok) return;
    void update((d) => { d.settings.bankAccounts = (d.settings.bankAccounts ?? []).filter((a) => a.id !== id); });
    toast("Bank account removed.");
  };

  return (
    <div className="mx-auto max-w-5xl">
      <PageHead kicker="Finance" title="Fees" sub="Per-student ledgers — billed, paid and outstanding.">
        {feesTab === "ledgers" && <>
        <Field label="Class" className="w-36"><Select value={classId} onChange={(e) => { setClassId(e.target.value); setSectionId(""); }}><option value="">All</option>{db.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label="Section" className="w-28"><Select value={sectionId} onChange={(e) => setSectionId(e.target.value)} disabled={!classId}><option value="">All</option>{cls?.sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        <Field label="Search" className="w-44"><TextInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="Student name…" /></Field>
        <Btn variant="soft" onClick={exportFeesPdf} busy={pdfBusy}><FileDown className="h-4 w-4" /> Export PDF</Btn>
        {canManage && <Btn variant="gold" onClick={() => setBulkOpen(true)}><Plus className="h-4 w-4" /> Bulk add fee item</Btn>}
        {canManage && <Btn variant="soft" onClick={() => setGroupsOpen(true)}><Pencil className="h-4 w-4" /> Manage added fees</Btn>}
        {canManage && <Btn variant="soft" onClick={() => setWhitelistOpen(true)}><ShieldCheck className="h-4 w-4" /> Whitelist</Btn>}
        </>}
      </PageHead>

      <div className="mb-4"><Tabs tabs={[{ id: "ledgers", label: "Ledgers" }, { id: "fees", label: "Fees" }]} active={feesTab} onChange={(id) => setFeesTab(id as "ledgers" | "fees")} /></div>

      <FeeApprovalsCard />
      {feesTab === "fees" ? <FeeRecordsTab showStats={canAnalyze} /> : <>
      {feeQuery.isPending ? (
        <>{canAnalyze && <div className="anim-rise mb-4"><SkeletonCards n={3} /></div>}<SkeletonPanel rows={6} /></>
      ) : (
        <>
          {canAnalyze && (
            <div className="anim-rise mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Stat label="Billed" value={`Br ${totals.billed.toLocaleString()}`} tone="steel" icon={<Banknote className="h-4.5 w-4.5" />} />
              <Stat label="Collected" value={`Br ${totals.paid.toLocaleString()}`} tone="pine" icon={<Wallet className="h-4.5 w-4.5" />} />
              <Stat label="Outstanding" value={`Br ${totals.outstanding.toLocaleString()}`} tone="rust" icon={<Receipt className="h-4.5 w-4.5" />} />
            </div>
          )}
          {canView && <FeeSourceDetails yearId={yearId} />}

          {canManage && pendingRequests.length > 0 && (
            <Panel className="anim-rise mb-4 overflow-hidden border-gold-300">
              <div className="flex items-center justify-between border-b border-mist px-4 py-3 sm:px-5"><h3 className="font-display text-[14px] font-bold">Bank transfers awaiting review</h3><Chip tone="gold">{pendingQuery.total} pending</Chip></div>
              <ul className="divide-y divide-mist/70">
                {pendingRequests.map((r: any) => <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5"><div className="min-w-[160px] flex-1"><p className="text-[13px] font-bold text-ink">{r.studentName ?? r.studentId} — {r.feeLabel ?? "Fee"}</p><p className="text-[11px] text-soft">Br {r.amount.toLocaleString()} · {r.bankName} · submitted by {r.submittedByName ?? "guardian"} · {fmtDate(r.submittedAt.slice(0, 10))}</p></div><Btn size="sm" variant="soft" onClick={() => setReviewRequest(r)}><Eye className="h-3.5 w-3.5" /> Review</Btn></li>)}
              </ul>
            </Panel>
          )}

          {currentUser?.role === "admin" && (
            <Panel className="anim-rise mb-4 overflow-hidden">
              <div className="border-b border-mist px-4 py-3 sm:px-5">
                <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="font-display text-[14px] font-bold">Receipts</h3><p className="mt-0.5 text-[11px] text-soft">Uploaded receipts remain here after approval until an admin clears them.</p></div><Chip tone="gray">{receiptQueryResult.total}</Chip></div>
                <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_220px_140px]"><TextInput value={receiptQuery} onChange={(e) => setReceiptQuery(e.target.value)} placeholder="Search student, fee, bank or reference…" /><Select value={receiptFeeFilter} onChange={(e) => setReceiptFeeFilter(e.target.value)}><option value="all">All fee names</option>{feeOptions.map((label) => <option key={label} value={label}>{label}</option>)}</Select><Select value={receiptStatus} onChange={(e) => setReceiptStatus(e.target.value)}><option value="all">All statuses</option><option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option></Select></div>
              </div>
              <div className="overflow-x-auto"><table className="w-full min-w-[760px]"><thead className="border-b border-mist bg-paper/60"><tr><th className={thCls()}>Student</th><th className={thCls()}>Fee</th><th className={`${thCls()} text-center`}>Amount</th><th className={thCls()}>Status</th><th className={thCls()}>Submitted</th><th className={thCls()}></th></tr></thead><tbody className="divide-y divide-mist/70">
                {filteredReceipts.map((r: any) => <tr key={r.id} className="hover:bg-pine-50/40"><td className={`${tdCls()} whitespace-nowrap font-semibold text-ink`}>{r.studentName ?? r.studentId}</td><td className={`${tdCls()} whitespace-nowrap`}>{r.feeLabel ?? r.feeItemId}</td><td className={`${tdCls()} whitespace-nowrap text-center font-mono font-bold`}>Br {r.amount.toLocaleString()}</td><td className={tdCls()}><Chip tone={r.status === "approved" ? "pine" : r.status === "pending" ? "gold" : "rust"}>{r.status}</Chip></td><td className={`${tdCls()} whitespace-nowrap text-soft`}>{fmtDate(r.submittedAt.slice(0, 10))}</td><td className={`${tdCls()} text-right`}><Btn size="sm" variant="soft" onClick={() => setReceiptPreview(r)}><Eye className="h-3.5 w-3.5" /> Preview</Btn></td></tr>)}
                {filteredReceipts.length === 0 && <tr><td colSpan={6}><EmptyState icon={<Receipt className="h-5 w-5" />} title="No stored receipts" body="Uploaded receipts will stay here until an admin clears them." /></td></tr>}
              </tbody></table></div>
              {receiptQueryResult.pageCount > 1 && <div className="flex items-center justify-between border-t border-mist px-4 py-3"><span className="text-[11px] text-soft">Page {receiptPage + 1} of {receiptQueryResult.pageCount}</span><div className="flex gap-2"><Btn size="sm" variant="soft" disabled={receiptPage === 0} onClick={() => setReceiptPage((p) => Math.max(0, p - 1))}>Previous</Btn><Btn size="sm" variant="soft" disabled={receiptPage >= receiptQueryResult.pageCount - 1} onClick={() => setReceiptPage((p) => p + 1)}>Next</Btn></div></div>}
            </Panel>
          )}

          <Panel className="anim-rise overflow-x-auto"><table className="w-full min-w-[640px]"><thead className="border-b border-mist bg-paper/60"><tr><th className={thCls()}>Student</th><th className={thCls()}>Section</th><th className={`${thCls()} text-center`}>Billed</th><th className={`${thCls()} text-center`}>Paid</th><th className={`${thCls()} text-center`}>Outstanding</th><th className={thCls()}></th></tr></thead><tbody className="divide-y divide-mist/70">
            {feeQuery.rows.map((r) => { const st = feeStudentToStudent(r); return <tr key={r.student_id} className="transition-colors hover:bg-pine-50/50"><td className={tdCls()}><span className="flex items-center gap-2.5"><Avatar student={st} size={30} /><span className="font-bold text-ink">{shortName(st)}</span></span></td><td className={tdCls()}>{r.class_id ? sectionShort(db, r.class_id, r.section_id ?? "") : "—"}</td><td className={`${tdCls()} text-center font-mono`}>{Number(r.billed).toLocaleString()}</td><td className={`${tdCls()} text-center font-mono text-pine-700 dark:text-mint-200`}>{Number(r.paid).toLocaleString()}</td><td className={`${tdCls()} text-center font-mono ${Number(r.outstanding) > 0 ? "font-bold text-rust-600 dark:text-ember-400" : "text-soft"}`}>{Number(r.outstanding).toLocaleString()}</td><td className={`${tdCls()} text-right`}><Btn size="sm" variant="soft" onClick={() => { setOpenStudent(st); }}><Eye className="h-3.5 w-3.5" /> Ledger</Btn></td></tr>; })}
            {feeQuery.rows.length === 0 && <tr><td colSpan={6}><EmptyState icon={<Banknote className="h-5 w-5" />} title="No students match" body="Try a different class, section, or search." /></td></tr>}
          </tbody></table></Panel>
          {feeQuery.pageCount > 1 && <div className="mt-2 flex items-center justify-between"><span className="text-[11.5px] text-soft">Page {feePage + 1} of {feeQuery.pageCount} · {feeQuery.total} students</span><div className="flex gap-2"><Btn size="sm" variant="soft" disabled={feePage === 0 || feeQuery.isFetching} onClick={() => setFeePage((p) => Math.max(0, p - 1))}>Previous</Btn><Btn size="sm" variant="soft" disabled={feePage >= feeQuery.pageCount - 1 || feeQuery.isFetching} onClick={() => setFeePage((p) => p + 1)}>Next</Btn></div></div>}

          {canManage && <Panel className="anim-rise mt-4 overflow-hidden"><button onClick={() => setBankOpen((v) => !v)} className="flex w-full cursor-pointer items-center justify-between px-4 py-3.5 text-left sm:px-5"><h3 className="font-display text-[14px] font-bold">Bank accounts for guardian transfers</h3><Chip tone="gray">{bankAccounts.length}</Chip></button>{bankOpen && <div className="border-t border-mist p-4 sm:p-5"><p className="mb-3 text-[11.5px] text-soft">These are the accounts guardians see when they pay a fee by manual bank transfer.</p><div className="space-y-2">{bankAccounts.map((a) => <div key={a.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-mist bg-card p-2.5"><div className="min-w-[160px] flex-1"><p className="text-[12.5px] font-bold text-ink">{a.bankName} — {a.accountName}</p><p className="font-mono text-[11.5px] text-soft">{a.accountNumber}{a.branch ? ` · ${a.branch}` : ""}</p></div><button onClick={() => removeBankAccount(a.id)} className="cursor-pointer rounded p-1.5 text-soft hover:bg-rust-100 hover:text-rust-600 dark:hover:text-ember-400"><Trash2 className="h-3.5 w-3.5" /></button></div>)}{bankAccounts.length === 0 && <p className="py-3 text-center text-[12px] text-soft">No accounts added yet.</p>}</div><div className="mt-3 grid gap-2 sm:grid-cols-2"><TextInput value={bankDraft.bankName} onChange={(e) => setBankDraft((p) => ({ ...p, bankName: e.target.value }))} placeholder="Bank name" /><TextInput value={bankDraft.accountName} onChange={(e) => setBankDraft((p) => ({ ...p, accountName: e.target.value }))} placeholder="Account holder name" /><TextInput value={bankDraft.accountNumber} onChange={(e) => setBankDraft((p) => ({ ...p, accountNumber: e.target.value }))} placeholder="Account number" /><TextInput value={bankDraft.branch} onChange={(e) => setBankDraft((p) => ({ ...p, branch: e.target.value }))} placeholder="Branch (optional)" /></div><div className="mt-2 flex justify-end"><Btn variant="gold" size="sm" onClick={addBankAccount}><Plus className="h-3.5 w-3.5" /> Add account</Btn></div></div>}</Panel>}
        </>
      )}
      </>}

      {openStudent && <FeeLedgerModal student={openStudent} canManage={canManage} className={(() => { const r = feeQuery.rows.find((x) => x.student_id === openStudent.id); return r?.class_id ? sectionShort(db, r.class_id, r.section_id ?? "") : ""; })()} onClose={() => { setOpenStudent(null); }} />}
      {reviewRequest && <ReviewPaymentRequestModal request={reviewRequest} onClose={() => { setReviewRequest(null); void pendingQuery.refetch(); void feeQuery.refetch(); }} />}
      {receiptPreview && <ReceiptPreviewModal request={receiptPreview} onClose={() => { setReceiptPreview(null); void receiptQueryResult.refetch(); }} />}
      {bulkOpen && <BulkFeeModal onClose={() => { setBulkOpen(false); void feeQuery.refetch(); }} />}
      {groupsOpen && <FeeGroupsModal onClose={() => { setGroupsOpen(false); void feeQuery.refetch(); }} />}
      {whitelistOpen && <FeeWhitelistModal onClose={() => { setWhitelistOpen(false); void feeQuery.refetch(); }} />}
    </div>
  );
}

/** Admin bulk action: create the same fee item (label, amount, due date) for
 *  every student in a chosen class/section in one go, instead of opening
 *  each student's ledger individually. Scope narrows live as class/section
 *  are picked, and any student can be unchecked from the resulting list
 *  before it's created — so it still covers "just these few" without a
 *  separate individual flow. */
function BulkFeeModal({ onClose }: { onClose: () => void }) {
  const { db, currentUser, toast, yearId } = useApp();
  const qc = useQueryClient();
  const [label, setLabel] = useState("");
  const [amount, setAmount] = useState(0);
  const [win, setWin] = useState<FeeWindowValue>(emptyWindow(todayISO()));
  const [classId, setClassId] = useState("");
  const [sectionId, setSectionId] = useState("");
  const [busy, setBusy] = useState(false);
  const cls = getClass(db, classId);
  const sectionName = classId && sectionId ? cls?.sections.find((s) => s.id === sectionId)?.name : undefined;

  const submit = async () => {
    if (!label.trim() || amount <= 0) { toast("Give the fee a label and a positive amount.", "warn"); return; }
    if (!win.to) { toast("Choose the due date.", "warn"); return; }
    const bad = checkWindow(win);
    if (bad) { toast(bad, "warn"); return; }
    setBusy(true);
    try {
      const result = await bulkCreateFeeItems({ yearId, classId: classId || null, sectionId: sectionId || null, label: label.trim(), amount, dueDate: win.to, dueFrom: win.from || null, penaltyPerDay: win.penalty });
      if ((result as any)?.error) { toast((result as any).error, "warn"); return; }
      if (isPendingFee(result)) { void qc.invalidateQueries({ queryKey: ["fee-requests"] }); toast(`"${label.trim()}" was sent for approval. It will be billed once someone with the approve permission accepts it.`); onClose(); return; }
      const count = Number((result as any)?.created ?? 0);
      toast(`Added "${label.trim()}" to ${count} student${count !== 1 ? "s" : ""}.`);
      onClose();
    } catch (e) { toast(e instanceof Error ? e.message : "Couldn't add fee items.", "warn"); }
    finally { setBusy(false); }
  };

  return (
    <Modal title="Bulk add fee item" kicker="The server applies this to every active enrollment in the scope you pick" onClose={onClose} wide
      footer={<><Btn variant="soft" onClick={onClose} disabled={busy}>Cancel</Btn><Btn variant="gold" onClick={submit} busy={busy}><Save className="h-4 w-4" /> Add fee item</Btn></>}>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Label" required><TextInput value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Tuition — Term 2" /></Field>
        <Field label="Amount" required><TextInput type="number" min={0} value={amount} onChange={(e) => setAmount(Number(e.target.value) || 0)} /></Field>
      </div>
      <FeeWindowFields className="mt-2" value={win} onChange={setWin} />
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <Field label="Class"><Select value={classId} onChange={(e) => { setClassId(e.target.value); setSectionId(""); }}><option value="">Whole school</option>{db.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label="Section"><Select value={sectionId} onChange={(e) => setSectionId(e.target.value)} disabled={!classId}><option value="">All sections</option>{cls?.sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
      </div>
      <div className="mt-4 rounded-xl border border-pine-200 bg-pine-50/60 p-4 text-[12.5px] text-soft">
        <p className="font-bold text-ink">Scope</p>
        <p className="mt-1">{classId ? `${cls?.name ?? classId}${sectionName ? ` · Section ${sectionName}` : " · all sections"}` : "All active students in the selected academic year"}</p>
        <p className="mt-1 text-[11.5px]">The database performs the bulk insert directly. Students on the billing whitelist are skipped automatically.</p>
      </div>
    </Modal>
  );
}

function ReceiptPreviewModal({ request, onClose }: { request: PaymentRequest; onClose: () => void }) {
  const { toast, update } = useApp();
  const confirm = useConfirm();
  const [url, setUrl] = useState<string | undefined>(request.receiptDataUrl);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const studentName = (request as any).studentName ?? request.studentId;
  const itemLabel = (request as any).feeLabel ?? request.feeItemId;

  useEffect(() => {
    if (!request.receiptPath || url) return;
    setLoading(true);
    getDownloadUrl("fee_receipt", request.studentId, request.receiptPath)
      .then(setUrl)
      .catch((e) => toast(`Couldn't load the receipt: ${e instanceof Error ? e.message : String(e)}`, "warn"))
      .finally(() => setLoading(false));
  }, [request.receiptPath, request.receiptDataUrl]);

  const clear = async () => {
    const ok = await confirm({ title: "Clear receipt?", body: "This permanently removes the uploaded receipt file. The payment record and audit history stay intact.", confirmLabel: "Clear receipt", variant: "danger" });
    if (!ok) return;
    if (!request.receiptPath) {
      update((d) => { const r = d.paymentRequests.find((x) => x.id === request.id); if (r) { r.receiptDataUrl = undefined; r.receiptName = undefined; } });
      toast("Receipt cleared.");
      onClose();
      return;
    }
    setBusy(true);
    try {
      await clearFeeReceipt(request.id, request.studentId, request.receiptPath);
      update((d) => {
        const r = d.paymentRequests.find((x) => x.id === request.id);
        if (r) { r.receiptPath = undefined; r.receiptDataUrl = undefined; r.receiptName = undefined; }
      });
      toast("Receipt cleared. Payment record remains.");
      onClose();
    } catch (e) {
      toast(`Couldn't clear the receipt: ${e instanceof Error ? e.message : String(e)}`, "warn");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={itemLabel} kicker={studentName} onClose={onClose}
      footer={<><Btn variant="soft" onClick={onClose}>Close</Btn><Btn variant="dangerSoft" onClick={clear} busy={busy}><Trash2 className="h-4 w-4" /> Clear receipt</Btn></>}>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-soft">
        <span>Br {request.amount.toLocaleString()}</span><span>{request.status}</span><span>{fmtDate(request.submittedAt.slice(0, 10))}</span>
      </div>
      <div className="overflow-hidden rounded-xl border border-mist bg-paper/50 p-2">
        {loading ? <p className="py-16 text-center text-[12px] text-soft">Loading receipt…</p> : url ? (
          request.receiptName?.toLowerCase().endsWith(".pdf") ? <iframe src={url} title="Receipt" className="h-[68vh] min-h-[420px] w-full rounded-lg" /> : <a href={url} target="_blank" rel="noopener"><img src={url} alt="Payment receipt" className="mx-auto max-h-[68vh] w-full rounded-lg object-contain" /></a>
        ) : <p className="py-16 text-center text-[12px] text-soft">No receipt file is available.</p>}
      </div>
    </Modal>
  );
}

/** Admin decision point: view the uploaded receipt, then approve (which turns
 *  it into a real Payment on the fee item) or reject it. */
function ReviewPaymentRequestModal({ request, onClose }: { request: PaymentRequest; onClose: () => void }) {
  const { db, currentUser, update, toast } = useApp();
  const [receiptUrl, setReceiptUrl] = useState<string | undefined>(request.receiptDataUrl);
  const [loadingReceipt, setLoadingReceipt] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const studentName = (request as any).studentName ?? request.studentId;
  const itemLabel = (request as any).feeLabel ?? request.feeItemId;

  useEffect(() => {
    if (request.receiptPath && !receiptUrl) {
      setLoadingReceipt(true);
      getDownloadUrl("fee_receipt", request.studentId, request.receiptPath)
        .then(setReceiptUrl)
        .catch((e) => toast(`Couldn't load the receipt: ${e instanceof Error ? e.message : String(e)}`, "warn"))
        .finally(() => setLoadingReceipt(false));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request.receiptPath]);

  const decide = async (status: "approved" | "rejected") => {
    setBusy(true);
    try {
      const result = await reviewFeePaymentRequest(request.id, status, note.trim() || undefined);
      if ((result as any)?.error) { toast((result as any).error, "warn"); return; }
      toast(status === "approved" ? "Payment approved and recorded." : "Request rejected.");
      onClose();
    } catch (e) { toast(e instanceof Error ? e.message : "Couldn't review payment request.", "warn"); }
    finally { setBusy(false); }
  };

  return (
    <Modal title={`${studentName} — ${itemLabel}`} kicker="Review bank transfer receipt" onClose={onClose}
      footer={<>
        <Btn variant="soft" onClick={onClose}>Close</Btn>
        <Btn variant="soft" onClick={() => decide("rejected")} busy={busy}><UserX className="h-4 w-4" /> Reject</Btn>
        <Btn variant="gold" onClick={() => decide("approved")} busy={busy}><CheckCircle2 className="h-4 w-4" /> Approve</Btn>
      </>}>
      <div className="grid gap-2 text-[12.5px] sm:grid-cols-2">
        <div><span className="text-soft">Amount</span> · <span className="font-mono font-bold">Br {request.amount.toLocaleString()}</span></div>
        <div><span className="text-soft">Bank</span> · <span className="font-bold">{request.bankName}</span></div>
        {request.reference && <div><span className="text-soft">Reference</span> · <span className="font-mono">{request.reference}</span></div>}
        <div><span className="text-soft">Submitted</span> · {fmtDate(request.submittedAt.slice(0, 10))} by {request.submittedByName ?? "guardian"}</div>
      </div>

      <div className="mt-3 rounded-lg border border-mist bg-paper/50 p-3">
        <p className="mb-2 text-[10.5px] font-bold uppercase tracking-wider text-soft">Receipt</p>
        {loadingReceipt ? (
          <p className="text-[12px] text-soft">Loading…</p>
        ) : receiptUrl ? (
          /\.pdf($|\?)/i.test(receiptUrl) || (request.receiptName ?? "").toLowerCase().endsWith(".pdf") ? (
            <a href={receiptUrl} target="_blank" rel="noopener" className="text-[12.5px] font-bold text-pine-700 dark:text-mint-200 underline">Open {request.receiptName ?? "receipt"} (PDF)</a>
          ) : (
            <a href={receiptUrl} target="_blank" rel="noopener"><img src={receiptUrl} alt="Payment receipt" className="max-h-72 w-full rounded-lg object-contain" /></a>
          )
        ) : (
          <p className="text-[12px] text-soft">No receipt on file.</p>
        )}
      </div>

      <Field label="Note (optional, shown in the audit log)" className="mt-3">
        <TextArea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="e.g. slip matches the amount and account" />
      </Field>
    </Modal>
  );
}

const PAYMENT_METHODS: { id: PaymentMethod; label: string }[] = [
  { id: "telebirr", label: "telebirr" },
  { id: "cbe_birr", label: "CBE Birr" },
  { id: "bank_transfer", label: "Bank transfer" },
  { id: "cash", label: "Cash" },
  { id: "cheque", label: "Cheque" },
];
const ETH_BANKS = ETHIOPIAN_BANKS;

function methodLabel(m: PaymentMethod) { return PAYMENT_METHODS.find((x) => x.id === m)?.label ?? m; }

/* ============ Record a payment from the ledger (cash, or a transfer receipt that is scanned) ============ */
function RecordPaymentModal({ item, student, onClose, onSaved }: { item: FeeItem; student: Student; onClose: () => void; onSaved: () => void }) {
  const { db, toast } = useApp();
  const qc = useQueryClient();
  const outstanding = Math.max(0, Math.round((item.amount - item.paid) * 100) / 100);
  const accounts = db.settings.bankAccounts ?? [];
  const bankNames = [...new Set([...accounts.map((a) => a.bankName), ...ETH_BANKS])];
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [amountStr, setAmountStr] = useState("");
  const [reference, setReference] = useState("");
  const [bank, setBank] = useState(bankNames[0] ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [scanPhase, setScanPhase] = useState<ScanPhase | null>(null);
  const [scanDetail, setScanDetail] = useState("");
  const [found, setFound] = useState<ReceiptReading | null>(null);
  const [matchWarn, setMatchWarn] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const cash = method === "cash";
  const amount = Number(amountStr) || 0;
  const money = (n: number) => `Br ${Number(n || 0).toLocaleString()}`;

  useEffect(() => () => { if (previewUrl?.startsWith("blob:")) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  /** Reads the amount + reference off the receipt photo and fills the empty fields (still editable). */
  const scan = async (f: File) => {
    setReading(true); setScanPhase("scanning");
    const t0 = Date.now(); let ok = false; let detail = "";
    try {
      const r = await readReceipt(f);
      setFound(r);
      ok = Boolean(r.amount || r.reference);
      detail = describeReading(r, money);
      const sure = (c?: string) => c === "high" || c === "medium";
      if (r.reference && sure(r.conf.reference)) setReference((cur) => (cur.trim() ? cur : r.reference!));
      if (r.amount && sure(r.conf.amount) && r.amount <= outstanding + 0.001) setAmountStr((cur) => (cur.trim() ? cur : String(r.amount)));
      if (r.method && r.method !== method) setMethod(r.method);
      const acc = matchSchoolAccount(r, accounts);
      setMatchWarn(acc.warnings);
      const bk = acc.account?.bankName ?? r.receiverBank;
      const opt = bk ? bankNames.find((n) => canonicalBank(n) === canonicalBank(bk)) : undefined;
      if (opt && (r.method ?? "bank_transfer") === "bank_transfer") setBank(opt);
    } catch { setFound({ conf: {}, warnings: [], text: "" }); } finally {
      const rest = 2400 - (Date.now() - t0); if (rest > 0) await new Promise((res) => setTimeout(res, rest));
      setReading(false); setScanDetail(detail); setScanPhase(ok ? "success" : "fail");
      setTimeout(() => setScanPhase(null), ok ? 2200 : 2400);
    }
  };
  const pickFile = (next: File | null) => {
    if (previewUrl?.startsWith("blob:")) URL.revokeObjectURL(previewUrl);
    setFile(next); setPreviewUrl(next ? URL.createObjectURL(next) : null); setFound(null); setMatchWarn([]);
    if (next && !cash && canReadReceipt(next)) void scan(next);
  };
  const changeMethod = (m: PaymentMethod) => {
    setMethod(m);
    if (m !== "cash" && file && canReadReceipt(file) && !found) void scan(file);
  };

  const save = async () => {
    if (amount <= 0) { toast("Enter the amount paid.", "warn"); return; }
    if (amount > outstanding + 0.001) { toast(`The amount can't be more than the ${money(outstanding)} outstanding.`, "warn"); return; }
    if (!cash && !reference.trim()) { toast("Enter the transaction reference from the receipt.", "warn"); return; }
    if (method === "bank_transfer" && !bank.trim()) { toast("Choose the bank.", "warn"); return; }
    setSaving(true);
    try {
      let note: string | null = null;
      if (file && isStorageConfigured) {
        const up = await uploadFile({ file, ownerType: "fee_receipt", ownerId: student.id, kind: "receipt" });
        note = `Receipt file: ${file.name} (${up.key})${found?.date ? ` · receipt date ${found.date}` : ""}`;
      }
      const result = await recordFeePayment({ feeItemId: item.id, amount, method, reference: reference.trim() || null, bank: method === "bank_transfer" ? bank : null, paymentId: uid(), note });
      if ((result as any)?.error) { toast((result as any).error, "warn"); return; }
      await qc.invalidateQueries({ queryKey: ["fees"] });
      onSaved();
      toast(`Payment of ${money(amount)} recorded.`);
      onClose();
    } catch (e) { toast(e instanceof Error ? e.message : "Couldn't record the payment.", "warn"); }
    finally { setSaving(false); }
  };

  return (
    <Modal title={`Add payment — ${item.label}`} kicker={fullName(student)} onClose={onClose}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant="gold" onClick={save} disabled={saving || reading}><Save className="h-4 w-4" /> {saving ? "Saving…" : "Record payment"}</Btn></>}>
      <div className="mb-3 grid grid-cols-3 gap-2 text-center">
        {([["Billed", item.amount, ""], ["Paid", item.paid, "text-pine-700 dark:text-mint-200"], ["Outstanding", outstanding, outstanding > 0 ? "text-rust-600 dark:text-ember-400" : ""]] as const).map(([k, v, c]) => (
          <div key={k} className="rounded-lg bg-paper p-2"><p className={`font-mono text-[14px] font-extrabold text-ink ${c}`}>{Number(v).toLocaleString()}</p><p className="text-[10px] font-bold uppercase text-soft">{k}</p></div>
        ))}
      </div>
      <div className="space-y-3">
        <Field label="Payment method">
          <Select value={method} onChange={(e) => changeMethod(e.target.value as PaymentMethod)}>{PAYMENT_METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</Select>
        </Field>
        {method === "bank_transfer" && (
          <Field label="Bank" required><Select value={bank} onChange={(e) => setBank(e.target.value)}>{bankNames.map((b) => <option key={b} value={b}>{b}</option>)}</Select></Field>
        )}
        {!cash && (
          <Field label="Receipt" hint="Take a photo or upload — the amount and reference are read automatically.">
            <div className="grid grid-cols-2 gap-2">
              <label className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-dashed border-mist bg-paper/40 px-3 py-3 text-[12.5px] font-bold text-ink hover:bg-paper">
                <Camera className="h-4 w-4 text-soft" /> Take photo
                <input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { pickFile(e.currentTarget.files?.[0] ?? null); e.currentTarget.value = ""; }} />
              </label>
              <label className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-dashed border-mist bg-paper/40 px-3 py-3 text-[12.5px] font-bold text-ink hover:bg-paper">
                <Upload className="h-4 w-4 text-soft" /> Upload
                <input type="file" accept="image/*,.pdf" className="hidden" onChange={(e) => { pickFile(e.currentTarget.files?.[0] ?? null); e.currentTarget.value = ""; }} />
              </label>
            </div>
            {file && previewUrl && (
              <div className="mt-2 overflow-hidden rounded-xl border border-mist bg-paper/50 p-2">
                {file.type === "application/pdf"
                  ? <iframe src={previewUrl} title="Receipt preview" className="h-48 w-full rounded-lg" />
                  : <><img src={previewUrl} alt="Receipt preview" className="mx-auto max-h-48 w-full rounded-lg object-contain" />{scanPhase && <ScanOverlay src={previewUrl} phase={scanPhase} detail={scanDetail} />}</>}
                <p className="mt-1 px-1 text-[10.5px] text-soft">{file.name}</p>
              </div>
            )}
            {file && reading && <p className="mt-1.5 text-[12px] font-semibold text-soft">Reading the receipt…</p>}
            {file && !reading && found && (found.amount || found.reference) && (
              <ReceiptNote r={found} money={money} warnings={[...matchWarn, ...(found.amount && found.amount > outstanding + 0.001 ? ["The receipt amount is more than the outstanding balance — type the amount to record."] : [])]} />
            )}
            {file && !reading && found && !found.amount && !found.reference && <p className="mt-1.5 text-[12px] text-soft">Couldn't read this photo — please type the amount and reference.</p>}
            {file && !canReadReceipt(file) && <p className="mt-1.5 text-[12px] text-soft">PDF receipts can't be read automatically — please type the amount and reference.</p>}
          </Field>
        )}
        <Field label="Amount paid" required>
          <div className="flex gap-2">
            <TextInput type="number" min={0} value={amountStr} onChange={(e) => setAmountStr(e.target.value)} placeholder="0" />
            <Btn variant="soft" onClick={() => setAmountStr(String(outstanding))}>Full {money(outstanding)}</Btn>
          </div>
        </Field>
        <Field label={cash ? "Receipt reference (optional)" : "Transaction reference"} required={!cash} hint={cash ? "The number on the paper receipt you gave, if any." : undefined}>
          <TextInput value={reference} onChange={(e) => setReference(e.target.value)} placeholder={cash ? "e.g. receipt book no. 0457" : "e.g. FT24123ABCDE"} />
        </Field>
        {cash && isStorageConfigured && (
          <Field label="Photo of the receipt (optional)">
            <label className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-dashed border-mist bg-paper/40 px-3 py-3 text-[12.5px] font-bold text-ink hover:bg-paper">
              <Camera className="h-4 w-4 text-soft" /> {file ? file.name : "Take photo / upload"}
              <input type="file" accept="image/*,.pdf" capture="environment" className="hidden" onChange={(e) => { pickFile(e.currentTarget.files?.[0] ?? null); e.currentTarget.value = ""; }} />
            </label>
          </Field>
        )}
      </div>
    </Modal>
  );
}

function FeeLedgerModal({ student, canManage, className, onClose }: { student: Student; canManage: boolean; className?: string; onClose: () => void }) {
  const { db, toast, currentUser, yearId } = useApp();
  const confirm = useConfirm();
  const ledgerQuery = useFeeLedger(student.id);
  const qc = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [amount, setAmount] = useState(0);
  const [win, setWin] = useState<FeeWindowValue>(emptyWindow(todayISO()));
  const windowsQuery = useStudentFeeWindows(student.id);
  const windowOf = (id: string) => (windowsQuery.data ?? []).find((w) => w.id === id);
  const [historyItem, setHistoryItem] = useState<FeeItem | null>(null);
  const [editItem, setEditItem] = useState<FeeItem | null>(null);
  const [payItem, setPayItem] = useState<FeeItem | null>(null);

  const items: FeeItem[] = (ledgerQuery.data?.items ?? []).map((f) => ({
    id: f.id, studentId: f.student_id, label: f.label, amount: Number(f.amount), paid: Number(f.paid), due: f.due_date ?? "", dueFrom: windowOf(f.id)?.dueFrom ?? null, penaltyPerDay: windowOf(f.id)?.penaltyPerDay ?? 0,
    payments: (f.payments ?? []).map((p: any) => ({ id: String(p.id), amount: Number(p.amount), method: p.method as PaymentMethod, reference: p.reference ?? undefined, bank: p.bank ?? undefined, date: p.date ?? "", recordedBy: p.recordedBy ?? undefined })),
  }));
  const stats = useMemo(() => items.reduce((a, f) => ({ billed: a.billed + f.amount, paid: a.paid + f.paid, outstanding: a.outstanding + Math.max(0, f.amount - f.paid) }), { billed: 0, paid: 0, outstanding: 0 }), [items]);

  const addItem = async () => {
    if (!label.trim() || amount <= 0) { toast("Give the fee a label and a positive amount.", "warn"); return; }
    if (!win.to) { toast("Choose the due date.", "warn"); return; }
    const bad = checkWindow(win);
    if (bad) { toast(bad, "warn"); return; }
    try {
      const result = await createFeeItem({ id: uid(), studentId: student.id, label: label.trim(), amount, dueDate: win.to, dueFrom: win.from || null, penaltyPerDay: win.penalty, yearId });
      if ((result as any)?.error) { toast((result as any).error, "warn"); return; }
      if (isPendingFee(result)) { void qc.invalidateQueries({ queryKey: ["fee-requests"] }); toast("Sent for approval — it will be added once someone with the approve permission accepts it."); setAddOpen(false); setLabel(""); setAmount(0); return; }
      await Promise.all([ledgerQuery.refetch(), windowsQuery.refetch()]);
      toast("Fee item added.");
      setAddOpen(false); setLabel(""); setAmount(0);
    } catch (e) { toast(e instanceof Error ? e.message : "Couldn't add fee item.", "warn"); }
  };
  const removeItem = async (f: FeeItem) => {
    const ok = await confirm({ title: "Delete this fee item?", body: `${f.label} for ${fullName(student)} will be removed.`, confirmLabel: "Delete fee", variant: "danger" });
    if (!ok) return;
    try {
      const result = await deleteFeeItem(f.id);
      if ((result as any)?.error) { toast((result as any).error, "warn"); return; }
      await ledgerQuery.refetch();
      toast("Fee item removed.");
    } catch (e) { toast(e instanceof Error ? e.message : "Couldn't remove fee item.", "warn"); }
  };
  const printFamilyReceipt = async () => {
    const { buildFamilyReceiptPdf } = await import("../lib/purchaseSlipPdf");
    const logo = await loadSchoolLogo(db.settings);
    const doc = await buildFamilyReceiptPdf({
      regId: student.regId, studentName: fullName(student), className: className || undefined, date: todayISO(),
      items: items.map((f) => ({ label: f.label, due: f.due || undefined, billed: f.amount, paid: f.paid })),
    }, { schoolName: db.settings.schoolName, logo });
    doc.save(`Family-receipt-${student.regId}.pdf`);
  };

  const printReceipt = async (f: FeeItem) => {
    const { buildFeeReceiptPdf } = await import("../lib/purchaseSlipPdf");
    const logo = await loadSchoolLogo(db.settings);
    const doc = await buildFeeReceiptPdf({
      regId: student.regId, studentName: fullName(student), feeLabel: f.label, date: todayISO(),
      billed: f.amount, paid: f.paid,
      payments: (f.payments ?? []).map((p) => ({ date: p.date, method: methodLabel(p.method), bank: p.bank, reference: p.reference, amount: p.amount })),
    }, { schoolName: db.settings.schoolName, logo });
    doc.save(`Receipt-${student.regId}-${f.label.replace(/\s+/g, "-")}.pdf`);
  };

  return (
    <Modal title={fullName(student)} kicker="Fee ledger" onClose={onClose} wide
      footer={<><Btn variant="soft" onClick={onClose}>Close</Btn>{items.length > 0 && <Btn variant="soft" onClick={printFamilyReceipt}><Printer className="h-4 w-4" /> Family receipt</Btn>}{canManage && <Btn variant="gold" onClick={() => setAddOpen(true)}><Plus className="h-4 w-4" /> Add fee item</Btn>}</>}>
      <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
        <div className="rounded-lg bg-paper p-2.5 text-center"><p className="font-mono text-[16px] font-extrabold text-ink">{stats.billed.toLocaleString()}</p><p className="text-[10.5px] font-bold uppercase text-soft">Billed</p></div>
        <div className="rounded-lg bg-paper p-2.5 text-center"><p className="font-mono text-[16px] font-extrabold text-pine-700 dark:text-mint-200">{stats.paid.toLocaleString()}</p><p className="text-[10.5px] font-bold uppercase text-soft">Paid</p></div>
        <div className="rounded-lg bg-paper p-2.5 text-center"><p className={`font-mono text-[16px] font-extrabold ${stats.outstanding > 0 ? "text-rust-600 dark:text-ember-400" : "text-ink"}`}>{stats.outstanding.toLocaleString()}</p><p className="text-[10.5px] font-bold uppercase text-soft">Outstanding</p></div>
      </div>

      {addOpen && (
        <div className="mb-3 rounded-lg border border-mist bg-paper/50 p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <TextInput value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Tuition — Term 2" />
            <TextInput type="number" min={0} value={amount} onChange={(e) => setAmount(Number(e.target.value) || 0)} placeholder="Amount" />
          </div>
          <FeeWindowFields className="mt-2" value={win} onChange={setWin} />
          <div className="mt-2 flex justify-end gap-2"><Btn size="sm" variant="soft" onClick={() => setAddOpen(false)}>Cancel</Btn><Btn variant="gold" size="sm" onClick={addItem}><Save className="h-3.5 w-3.5" /> Add</Btn></div>
        </div>
      )}

      <div className="space-y-2">
        {items.map((f) => (
          <div key={f.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-mist bg-card p-2.5">
            <div className="min-w-[140px] flex-1">
              <p className="text-[12.5px] font-bold text-ink">{f.label}</p>
              <p className="text-[10.5px] text-soft">{f.id.startsWith("pen-") ? "Late fee · added automatically" : <>{f.dueFrom ? "Pay" : "Due"} {windowText(f.dueFrom, f.due)}{(f.penaltyPerDay ?? 0) > 0 && ` · late fee Br ${f.penaltyPerDay!.toLocaleString()}/day`}</>}{(f.payments?.length ?? 0) > 0 && ` · ${f.payments.length} payment${f.payments.length !== 1 ? "s" : ""}`}</p>
            </div>
            <span className="font-mono text-[12.5px]">Br {f.amount.toLocaleString()}</span>
            <Chip tone={f.paid >= f.amount ? "pine" : f.paid > 0 ? "gold" : "rust"}>{f.paid >= f.amount ? "Paid" : f.paid > 0 ? "Partial" : "Unpaid"}</Chip>
            {canManage && f.paid < f.amount && <Btn size="sm" variant="gold" onClick={() => setPayItem(f)}><Banknote className="h-3.5 w-3.5" /> Add payment</Btn>}
            <Btn size="sm" variant="soft" onClick={() => setHistoryItem(f)}><Eye className="h-3.5 w-3.5" /> History</Btn>
            {canManage && <Btn size="sm" variant="soft" onClick={() => setEditItem(f)}><Pencil className="h-3.5 w-3.5" /> Edit</Btn>}
            {currentUser?.role === "admin" && <Btn size="sm" variant="soft" onClick={() => printReceipt(f)}><Printer className="h-3.5 w-3.5" /> Receipt</Btn>}
            {canManage && <button onClick={() => removeItem(f)} className="cursor-pointer rounded p-1.5 text-soft hover:bg-rust-100 hover:text-rust-600 dark:hover:text-ember-400"><Trash2 className="h-3.5 w-3.5" /></button>}
          </div>
        ))}
        {items.length === 0 && <p className="py-6 text-center text-[12.5px] text-soft">No fee items yet.</p>}
      </div>

      {payItem && <RecordPaymentModal item={payItem} student={student} onClose={() => setPayItem(null)} onSaved={() => { void ledgerQuery.refetch(); }} />}
      {editItem && <EditFeeItemModal item={editItem} studentName={fullName(student)} onClose={() => setEditItem(null)} onSaved={() => { void ledgerQuery.refetch(); }} />}
      {historyItem && (
        <Modal title={`Payment history — ${historyItem.label}`} onClose={() => setHistoryItem(null)} footer={<Btn variant="soft" onClick={() => setHistoryItem(null)}>Close</Btn>}>
          <div className="space-y-2">
            {(historyItem.payments ?? []).length === 0 && <p className="py-4 text-center text-[12.5px] text-soft">No payments yet.</p>}
            {[...(historyItem.payments ?? [])].reverse().map((p) => (
              <div key={p.id} className="rounded-lg border border-mist bg-card p-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[13px] font-bold text-ink">Br {p.amount.toLocaleString()}</span>
                  <Chip tone="pine">{methodLabel(p.method)}</Chip>
                </div>
                <p className="mt-1 text-[11px] text-soft">
                  {fmtDate(p.date)}{p.bank ? ` · ${p.bank}` : ""}{p.reference ? ` · Ref: ${p.reference}` : ""}{p.recordedBy ? ` · recorded by ${p.recordedBy}` : ""}
                </p>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </Modal>
  );
}

/* =========================================================================
   HOMEWORK
   Teacher/admin: set homework for a class/section/subject and see who
   submitted. Student: view what's due and mark it done. Guardian: read-only
   per child.
   ========================================================================= */
export function HomeworkPage() {
  const { db, currentUser } = useApp();
  // "people" brings in the students each roster and the submitted counts are built from.
  const groupsLoaded = useLazyGroups(["homework", "people"]);
  const role = currentUser?.role ?? "admin";

  if (role === "student") return <StudentHomework />;
  if (role === "guardian") return <GuardianHomework />;

  if (!hasPermission(db, currentUser, "homework.view")) {
    return <AccessDenied required="homework.view" reason="Your role doesn't include this permission. Ask an administrator to grant it in Roles & permissions if you need it." />;
  }

  const isAdmin = role === "admin";
  const canManage = hasPermission(db, currentUser, "homework.manage");
  const pairs = teacherPairs(db, currentUser);

  const [classId, setClassId] = useState("");
  const cls = getClass(db, classId);
  const [sectionId, setSectionId] = useState("");
  const [edit, setEdit] = useState<Homework | "new" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Homework | null>(null);
  const [openRoster, setOpenRoster] = useState<Homework | null>(null);

  const scopedClassIds = isAdmin ? db.classes.map((c) => c.id) : [...new Set(pairs.map((p) => p.classId))];

  const rows = db.homework
    .filter((h) => scopedClassIds.includes(h.classId))
    .filter((h) => (isAdmin ? true : pairs.some((p) => p.classId === h.classId && p.sectionId === h.sectionId && p.subjectIds.includes(h.subjectId))))
    .filter((h) => !classId || h.classId === classId)
    .filter((h) => !sectionId || h.sectionId === sectionId)
    .sort((a, b) => b.due.localeCompare(a.due));

  const { update, toast } = useApp();
  const remove = (h: Homework) => {
    update((d) => { d.homework = d.homework.filter((x) => x.id !== h.id); pushAudit(d, currentUser, "homework.delete", h.title); });
    toast("Homework removed.");
    setConfirmDelete(null);
  };

  return (
    <div className="mx-auto max-w-5xl">
      <PageHead kicker="Academics" title="Homework" sub="Set homework for a class & subject, and track who's submitted.">
        <Field label="Class" className="w-36"><Select value={classId} onChange={(e) => { setClassId(e.target.value); setSectionId(""); }}><option value="">All</option>{scopedClassIds.map((id) => <option key={id} value={id}>{getClass(db, id)?.name}</option>)}</Select></Field>
        <Field label="Section" className="w-28"><Select value={sectionId} onChange={(e) => setSectionId(e.target.value)} disabled={!classId}><option value="">All</option>{cls?.sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        {canManage && <Btn variant="gold" onClick={() => setEdit("new")}><Plus className="h-4 w-4" /> Set homework</Btn>}
      </PageHead>

      <div className="space-y-2.5">
        {!groupsLoaded ? (
          <SkeletonPanel rows={Math.min(rows.length || 4, 6)} />
        ) : (
        <>
        {rows.map((h) => {
          const roster = studentsOf(db, h.classId, h.sectionId);
          const submittedCount = roster.filter((s) => h.submitted.includes(s.id)).length;
          const overdue = h.due < todayISO();
          return (
            <Panel key={h.id} className="anim-rise p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="flex items-center gap-2 font-display text-[14.5px] font-bold text-ink">
                    {h.title}
                    <Chip tone={overdue ? "rust" : "steel"}>{overdue ? "Overdue" : `Due ${fmtDate(h.due)}`}</Chip>
                  </p>
                  <p className="mt-0.5 text-[11.5px] text-soft">{sectionShort(db, h.classId, h.sectionId)} · {getSubject(db, h.subjectId)?.name} · issued {fmtDate(h.issued)}</p>
                  {h.description && <p className="mt-1.5 text-[12.5px] text-ink">{h.description}</p>}
                </div>
                <div className="flex items-center gap-2">
                  <Chip tone={submittedCount === roster.length && roster.length > 0 ? "pine" : "gold"}>{submittedCount}/{roster.length} submitted</Chip>
                  <Btn size="sm" variant="soft" onClick={() => setOpenRoster(h)}><Eye className="h-3.5 w-3.5" /> Roster</Btn>
                  {canManage && (isAdmin || pairs.some((p) => p.classId === h.classId && p.sectionId === h.sectionId && p.subjectIds.includes(h.subjectId))) && (
                    <>
                      <button onClick={() => setEdit(h)} className="cursor-pointer rounded p-1.5 text-soft hover:bg-pine-100 hover:text-pine-700 dark:hover:text-mint-200"><Pencil className="h-3.5 w-3.5" /></button>
                      <button onClick={() => setConfirmDelete(h)} className="cursor-pointer rounded p-1.5 text-soft hover:bg-rust-100 hover:text-rust-600 dark:hover:text-ember-400"><Trash2 className="h-3.5 w-3.5" /></button>
                    </>
                  )}
                </div>
              </div>
            </Panel>
          );
        })}
        {rows.length === 0 && <Panel className="anim-rise"><EmptyState icon={<PenLine className="h-5 w-5" />} title="No homework set yet" body="Set homework for a class & subject you teach." action={canManage ? <Btn variant="gold" onClick={() => setEdit("new")}><Plus className="h-4 w-4" /> Set homework</Btn> : undefined} /></Panel>}
        </>
        )}
      </div>

      {edit && <HomeworkModal existing={edit === "new" ? undefined : edit} teacherPairs={pairs} isAdmin={isAdmin} onClose={() => setEdit(null)} />}
      {openRoster && <HomeworkRosterModal homework={openRoster} onClose={() => setOpenRoster(null)} canManage={canManage} />}
      {confirmDelete && (
        <Modal title={`Delete "${confirmDelete.title}"?`} onClose={() => setConfirmDelete(null)}
          footer={<><Btn variant="soft" onClick={() => setConfirmDelete(null)}>Cancel</Btn><Btn variant="danger" onClick={() => remove(confirmDelete)}><Trash2 className="h-4 w-4" /> Delete</Btn></>}>
          <p className="text-[13px] text-ink">This can't be undone.</p>
        </Modal>
      )}
    </div>
  );
}

function HomeworkModal({ existing, teacherPairs: pairs, isAdmin, onClose }: {
  existing?: Homework; teacherPairs: { classId: string; sectionId: string; subjectIds: string[] }[]; isAdmin: boolean; onClose: () => void;
}) {
  const { db, yearId, update, toast, currentUser } = useApp();
  const options = isAdmin
    ? db.classes.flatMap((c) => c.sections.flatMap((s) => db.subjects.map((sub) => ({ classId: c.id, sectionId: s.id, subjectId: sub.id }))))
    : pairs.flatMap((p) => p.subjectIds.map((sid) => ({ classId: p.classId, sectionId: p.sectionId, subjectId: sid })));

  // Grade → Section → Subject are chosen one after another; each list only
  // offers what is valid for the choice before it.
  const [classId, setClassId] = useState(existing?.classId ?? "");
  const [sectionId, setSectionId] = useState(existing?.sectionId ?? "");
  const [subjectId, setSubjectId] = useState(existing?.subjectId ?? "");
  const classChoices = db.classes.filter((c) => options.some((o) => o.classId === c.id));
  const sectionChoices = (db.classes.find((c) => c.id === classId)?.sections ?? []).filter((sec) => options.some((o) => o.classId === classId && o.sectionId === sec.id));
  const subjectChoices = db.subjects.filter((sub) => options.some((o) => o.classId === classId && o.sectionId === sectionId && o.subjectId === sub.id));
  const [title, setTitle] = useState(existing?.title ?? "");
  const [description, setDescription] = useState(existing?.description ?? "");
  const [due, setDue] = useState(existing?.due ?? todayISO());

  const save = () => {
    if (!title.trim()) { toast("Give the homework a title.", "warn"); return; }
    if (!classId) { toast("Choose a grade first.", "warn"); return; }
    if (!sectionId) { toast("Choose a section.", "warn"); return; }
    if (!subjectId) { toast("Choose a subject.", "warn"); return; }
    update((d) => {
      if (existing) {
        const i = d.homework.findIndex((h) => h.id === existing.id);
        if (i >= 0) d.homework[i] = { ...existing, classId, sectionId, subjectId, title: title.trim(), description: description.trim() || undefined, due };
        pushAudit(d, currentUser, "homework.update", title.trim());
      } else {
        d.homework.push({ id: uid(), yearId, classId, sectionId, subjectId, title: title.trim(), description: description.trim() || undefined, issued: todayISO(), due, submitted: [] });
        pushAudit(d, currentUser, "homework.create", title.trim());
        // Students and guardians are notified by the database (0044 trigger on homework).
      }
    });
    toast(existing ? "Homework updated." : "Homework set.");
    onClose();
  };

  return (
    <Modal title={existing ? "Edit homework" : "Set homework"} onClose={onClose}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant="gold" onClick={save}><Save className="h-4 w-4" /> Save</Btn></>}>
      <Field label="1. Grade" required>
        <Select value={classId} onChange={(e) => { setClassId(e.target.value); setSectionId(""); setSubjectId(""); }}>
          <option value="">{classChoices.length ? "Select grade…" : "No teaching assignments found"}</option>
          {classChoices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
      </Field>
      <Field label="2. Section" required className="mt-3">
        <Select value={sectionId} disabled={!classId} onChange={(e) => { setSectionId(e.target.value); setSubjectId(""); }}>
          <option value="">{classId ? "Select section…" : "Choose a grade first"}</option>
          {sectionChoices.map((sec) => <option key={sec.id} value={sec.id}>{sec.name}</option>)}
        </Select>
      </Field>
      <Field label="3. Subject" required className="mt-3">
        <Select value={subjectId} disabled={!sectionId} onChange={(e) => setSubjectId(e.target.value)}>
          <option value="">{sectionId ? "Select subject…" : "Choose a section first"}</option>
          {subjectChoices.map((sub) => <option key={sub.id} value={sub.id}>{sub.name}</option>)}
        </Select>
      </Field>
      <Field label="Title" required className="mt-3"><TextInput value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Chapter 4 exercises" /></Field>
      <Field label="Description" className="mt-3"><TextArea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Optional details…" /></Field>
      <Field label="Due date" required className="mt-3"><TextInput type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
    </Modal>
  );
}

function HomeworkRosterModal({ homework, onClose, canManage }: { homework: Homework; onClose: () => void; canManage: boolean }) {
  const { db, update, toast } = useApp();
  const confirm = useConfirm();
  const roster = studentsOf(db, homework.classId, homework.sectionId);
  // Changes are staged here and only written when the teacher presses Save.
  const [draft, setDraft] = useState<string[]>(() => [...homework.submitted]);
  const [saving, setSaving] = useState(false);
  const saved = new Set(homework.submitted);
  const dirty = draft.length !== saved.size || draft.some((id) => !saved.has(id));

  const toggle = (studentId: string) => {
    if (!canManage) return;
    setDraft((cur) => (cur.includes(studentId) ? cur.filter((id) => id !== studentId) : [...cur, studentId]));
  };

  const save = async () => {
    setSaving(true);
    try {
      const errors = await update((d) => {
        const h = d.homework.find((x) => x.id === homework.id);
        if (h) h.submitted = [...draft];
      });
      if (errors.length) { toast(describeSyncErrors(errors), "warn"); return; }
      toast("Homework submissions saved.");
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const close = async () => {
    if (saving) return;
    if (dirty) {
      const discard = await confirm({
        title: "Discard unsaved changes?",
        body: "You marked some students but haven't saved. Closing now will lose those changes.",
        confirmLabel: "Discard",
        cancelLabel: "Keep editing",
        variant: "danger",
      });
      if (!discard) return;
    }
    onClose();
  };

  return (
    <Modal title={homework.title} kicker={`${sectionShort(db, homework.classId, homework.sectionId)} · due ${fmtDate(homework.due)}`} onClose={close} footer={canManage ? <><Btn variant="soft" disabled={saving} onClick={close}>{dirty ? "Cancel" : "Close"}</Btn><Btn variant="gold" busy={saving} disabled={!dirty} onClick={save}><Save className="h-4 w-4" /> Save changes</Btn></> : <Btn variant="soft" onClick={onClose}>Close</Btn>}>
      <div className="space-y-1.5">
        {canManage && dirty && <p className="rounded-lg border border-gold-200 bg-gold-100/60 px-3 py-2 text-[11.5px] font-semibold text-gold-700 dark:text-gold-300">Unsaved changes — press Save changes to finish.</p>}
        {roster.map((s) => {
          const done = draft.includes(s.id);
          return (
            <div key={s.id} className="flex items-center justify-between rounded-lg border border-mist bg-card p-2.5">
              <span className="flex items-center gap-2.5"><Avatar student={s} size={28} /><span className="text-[12.5px] font-bold text-ink">{shortName(s)}</span></span>
              <button disabled={!canManage} onClick={() => toggle(s.id)} className={`cursor-pointer rounded-md border px-2.5 py-1 text-[11px] font-bold transition-all disabled:cursor-not-allowed ${done ? "border-pine-700 bg-pine-700 text-white" : "border-mist bg-paper text-soft hover:border-pine-300"}`}>
                {done ? "Submitted" : "Not yet"}
              </button>
            </div>
          );
        })}
        {roster.length === 0 && <p className="py-6 text-center text-[12.5px] text-soft">No students in this section.</p>}
      </div>
    </Modal>
  );
}

/** Student: homework due for my class/section, with a self-serve "mark done". */
function StudentHomework() {
  const { t } = useT();
  const { db, currentUser, update, toast } = useApp();
  if (!hasPermission(db, currentUser, "homework.view")) {
    return <AccessDenied required="homework.view" reason="Your role doesn't include this permission. Ask an administrator to grant it in Roles & permissions if you need it." />;
  }
  const student = studentOf(db, currentUser);
  if (!student?.enrollment) return <AccessDenied required="homework.view" reason="No enrollment on record." />;

  const rows = db.homework
    .filter((h) => h.classId === student.enrollment!.classId && h.sectionId === student.enrollment!.sectionId)
    .sort((a, b) => a.due.localeCompare(b.due));

  const toggle = (h: Homework) => {
    update((d) => {
      const x = d.homework.find((y) => y.id === h.id);
      if (!x) return;
      if (x.submitted.includes(student.id)) x.submitted = x.submitted.filter((id) => id !== student.id);
      else x.submitted.push(student.id);
    });
  };

  return (
    <div className="mx-auto max-w-3xl">
      <PageHead kicker="Academics" title="My homework" sub="Mark it done once you've submitted it in class." />
      <div className="space-y-2.5">
        {rows.map((h) => {
          const done = h.submitted.includes(student.id);
          const overdue = !done && h.due < todayISO();
          return (
            <Panel key={h.id} className="anim-rise p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-display text-[14px] font-bold text-ink">{h.title}</p>
                  <p className="mt-0.5 text-[11.5px] text-soft">{getSubject(db, h.subjectId)?.name} · due {fmtDate(h.due)}</p>
                  {h.description && <p className="mt-1.5 text-[12.5px] text-ink">{h.description}</p>}
                </div>
                <div className="flex items-center gap-2">
                  {overdue && <Chip tone="rust">Overdue</Chip>}
                  <Btn size="sm" variant={done ? "soft" : "gold"} onClick={() => toggle(h)}>
                    <CheckCircle2 className="h-3.5 w-3.5" /> {done ? "Submitted" : "Mark done"}
                  </Btn>
                </div>
              </div>
            </Panel>
          );
        })}
        {rows.length === 0 && <Panel className="anim-rise"><EmptyState icon={<PenLine className="h-5 w-5" />} title="No homework yet" body="Homework set by your teachers will appear here." /></Panel>}
      </div>
    </div>
  );
}

/** Guardian: read-only, per child. */
function GuardianHomework() {
  const { t } = useT();
  const { db, currentUser } = useApp();
  if (!hasPermission(db, currentUser, "homework.view")) {
    return <AccessDenied required="homework.view" reason="Your role doesn't include this permission. Ask an administrator to grant it in Roles & permissions if you need it." />;
  }
  const kids = childrenOf(db, currentUser).filter((c) => c.enrollment);
  const [selId, setSelId] = useState(kids[0]?.id ?? "");
  const child = kids.find((k) => k.id === selId) ?? kids[0];
  if (!child?.enrollment) return <AccessDenied required="homework.view" reason="No linked student record was found." />;

  const rows = db.homework
    .filter((h) => h.classId === child.enrollment!.classId && h.sectionId === child.enrollment!.sectionId)
    .sort((a, b) => a.due.localeCompare(b.due));

  return (
    <div className="mx-auto max-w-3xl">
      <PageHead kicker="Academics" title="Homework" sub="What's been set for your child's class.">
        {kids.length > 1 && <Field label="Child" className="w-48"><Select value={selId} onChange={(e) => setSelId(e.target.value)}>{kids.map((k) => <option key={k.id} value={k.id}>{shortName(k)}</option>)}</Select></Field>}
      </PageHead>
      <div className="space-y-2.5">
        {rows.map((h) => {
          const done = h.submitted.includes(child.id);
          return (
            <Panel key={h.id} className="anim-rise p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-display text-[14px] font-bold text-ink">{h.title}</p>
                  <p className="mt-0.5 text-[11.5px] text-soft">{getSubject(db, h.subjectId)?.name} · due {fmtDate(h.due)}</p>
                  {h.description && <p className="mt-1.5 text-[12.5px] text-ink">{h.description}</p>}
                </div>
                <Chip tone={done ? "pine" : h.due < todayISO() ? "rust" : "gold"}>{done ? "Submitted" : h.due < todayISO() ? "Overdue" : "Pending"}</Chip>
              </div>
            </Panel>
          );
        })}
        {rows.length === 0 && <Panel className="anim-rise"><EmptyState icon={<PenLine className="h-5 w-5" />} title="No homework yet" body="Homework set by teachers will appear here." /></Panel>}
      </div>
    </div>
  );
}
