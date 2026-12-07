import { useEffect, useRef } from "react";
import { peekBootstrap, shareBootstrap } from "./bootstrapDedupe";
import { subscribePush } from "./activity";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  keepPreviousData,
} from "@tanstack/react-query";
import { ApiError, callRpc, callWrite, csrfToken } from "./http";
import { useAcademicYear } from "./yearContext";
import type { Student } from "../types";

/**
 * The data layer that replaces "load the whole school into a JavaScript
 * object and filter it with .filter()".
 *
 * Every hook here has three properties the old model could not have:
 *
 *   BOUNDED     — a request returns a page, never a table. The response size
 *                 is set by the page size, not by how many students the
 *                 school has or how many years it has been running.
 *   YEAR-SCOPED — the selected academic year is part of every query key and
 *                 every server call, so cached pages from one year can never
 *                 be shown under another.
 *   ROLE-SCOPED — the server decides the boundary (0024_paged_queries.sql).
 *                 A teacher's request for "students" returns their sections;
 *                 the same call from a guardian returns their children. The
 *                 client does not filter for security and cannot widen it.
 *
 * Caching strategy: reference data is effectively permanent, lists are
 * short-lived, and a single record sits in between. Mutations invalidate by
 * prefix rather than refetching everything.
 */

/* ========================================================================
   Query keys — one place, so invalidation can never drift from fetching.
   ======================================================================== */

export const qk = {
  bootstrap: (year: string) => ["bootstrap", year] as const,
  reference: (year: string) => ["reference", year] as const,
  students: (year: string, f: StudentFilters) => ["students", year, f] as const,
  student: (year: string, id: string) => ["student", year, id] as const,
  assessmentStructures: (year: string) => ["assessment-structures", year] as const,
  marksheet: (year: string, structureId: string, sectionId?: string, search?: string, page?: number) => ["marksheet", year, structureId, sectionId ?? "*", search ?? "", page ?? 0] as const,
  register: (year: string, c: string, s: string, day: string) =>
    ["register", year, c, s, day] as const,
  attendanceSummary: (year: string, c?: string, s?: string) =>
    ["attendance-summary", year, c ?? "*", s ?? "*"] as const,
  fees: (year: string, f: FeeFilters) => ["fees", year, f] as const,
  feeStudents: (year: string, f: FeeStudentFilters) => ["fee-students", year, f] as const,
  feeRequests: (year: string, f: FeeRequestFilters) => ["fee-requests", year, f] as const,
  feeRecords: (year: string, f: FeeRecordFilters) => ["fee-records", year, f] as const,
  conversations: (year: string) => ["conversations", year] as const,
  messages: (conversationId: string) => ["messages", conversationId] as const,
  notifications: (unreadOnly: boolean) => ["notifications", unreadOnly] as const,
  audit: (year: string) => ["audit", year] as const,
};

const STALE = {
  /** Classes, subjects, grading scale — changes about twice a year. */
  reference: 60 * 60 * 1000,
  /** Who I am and what I may do — for the session. */
  session: 30 * 60 * 1000,
  /** Lists people edit: stale quickly enough to feel live. */
  list: 30 * 1000,
  /** A single record being viewed. */
  record: 60 * 1000,
  /** Chat: always refetch on mount. */
  realtime: 0,
};

/**
 * Every call goes through the server API — allowlisted, rate-limited, and
 * authenticated by an httpOnly cookie the browser cannot read. Reads are
 * coalesced by src/lib/http.ts; writes never are.
 */
const rpc = <T>(fn: string, args: Record<string, unknown> = {}) => callRpc<T>(fn, args);
const write = <T>(fn: string, args: Record<string, unknown> = {}) => callWrite<T>(fn, args);

export async function saveStudent(payload: Record<string, unknown>, yearId: string) {
  return write<{ studentId: string; created: boolean }>("save_student", { p_payload: payload, p_year_id: yearId });
}

export interface MarksheetExport {
  status: string;
  items: { id: string; name: string; max: number }[];
  rows: { student_id: string; reg_no: string; full_name: string; section: string | null; roll_number: number | null; marks: Record<string, number> }[];
}
export async function exportMarksheet(structureId: string) {
  return rpc<MarksheetExport>("export_marksheet", { p_structure_id: structureId });
}
/** Saves up to 100 students' marks per call, merged into their existing marks. */
export async function bulkSaveMarks(structureId: string, rows: { student_id: string; row_no: number; values: Record<string, number> }[]) {
  return write<{ row: number; ok: boolean; error?: string }[]>("bulk_save_marks", { p_structure_id: structureId, p_payload: { rows } });
}

export interface BulkSaveResult { row: number; ok: boolean; error?: string; result?: { studentId?: string; regNo?: string } }
/** Creates up to 100 students per call; each row reports its own outcome. */
export async function bulkSaveStudents(rows: Record<string, unknown>[], yearId: string) {
  return write<BulkSaveResult[]>("bulk_save_students", { p_year_id: yearId, p_payload: { rows } });
}

export type ExportStudentRow = Record<string, string | number | null>;
export async function exportStudents(yearId: string, status: string | null) {
  return rpc<ExportStudentRow[]>("export_students", { p_year_id: yearId, p_status: status });
}

export async function updateMyProfile(args: {
  username: string;
  currentPassword?: string;
  newPassword?: string;
  fullName?: string;
}): Promise<{ username: string; fullName: string; passwordChanged: boolean }> {
  const token = csrfToken();
  const res = await fetch("/api/auth/update-profile", {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "content-type": "application/json",
      ...(token ? { "x-csrf-token": token } : {}),
    },
    body: JSON.stringify({
      username: args.username,
      currentPassword: args.currentPassword || null,
      newPassword: args.newPassword || null,
      fullName: args.fullName || null,
    }),
  });

  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    const err = payload?.error ?? {};
    throw new ApiError(
      err.code ?? "server_error",
      err.message ?? "Could not update your profile. Please try again.",
      res.status
    );
  }
  return payload.data as { username: string; fullName: string; passwordChanged: boolean };
}

export async function changeUserPassword(userId: string, password: string): Promise<{ userId: string; changed: boolean }> {
  return callWrite("change_user_password", { p_id: userId, p_password: password });
}

export async function createUserAccount(args: {
  username: string;
  password: string;
  fullName: string;
  role: string;
  roleDefId: string;
  teacherId?: string | null;
  studentId?: string | null;
  email?: string | null;
  phone?: string | null;
}): Promise<string> {
  return callWrite<string>("create_user_account", {
    p_username: args.username,
    p_password: args.password,
    p_full_name: args.fullName,
    p_role: args.role,
    p_role_def_id: args.roleDefId,
    p_teacher_id: args.teacherId ?? null,
    p_student_id: args.studentId ?? null,
    p_email: args.email ?? null,
    p_phone: args.phone ?? null,
  });
}

export async function deleteUserAccount(userId: string): Promise<{ error: string | null }> {
  try {
    await callWrite("delete_user_account", { p_id: userId });
    return { error: null };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export async function updateUserAccount(payload: Record<string, unknown>): Promise<{ userId: string }> {
  return callWrite<{ userId: string }>("update_user_account", { p_payload: payload });
}

/* ========================================================================
   Bootstrap — one request, role-shaped, year-scoped.
   Replaces get_app_bootstrap()'s full-database dump.
   ======================================================================== */

export interface Scope {
  profileId: string;
  role: "admin" | "teacher" | "student" | "guardian";
  roleDefId: string;
  yearId: string;
  permissions: string[];
  teacherId?: string;
  studentId?: string;
  childIds?: string[];
  assignments?: { classId: string; sectionId: string; subjectId: string }[];
  children?: { studentId: string; classId: string; sectionId: string; rollNumber: number }[];
}

export interface Bootstrap {
  yearId: string;
  scope: Scope;
  reference: {
    school: Record<string, unknown> | null;
    years: unknown[];
    terms: unknown[];
    classes: { id: string; name: string; level: number }[];
    sections: { id: string; class_id: string; name: string }[];
    subjects: { id: string; name: string; code: string; color: string | null }[];
    grading: { min_pct: number; max_pct: number; grade: string; remark: string }[];
    roleDefs: unknown[];
  };
  profile: Record<string, unknown> | null;
  unread: number;
  summary?: Record<string, number>;
  timetable?: unknown[];
  structures?: unknown[];
  fees?: unknown[];
  children?: unknown[];
}

export function useBootstrap() {
  const { yearId } = useAcademicYear();
  return useQuery({
    queryKey: qk.bootstrap(yearId ?? ""),
    enabled: Boolean(yearId),
    staleTime: STALE.session,
    // Shares the request hydrateCore() just made for this page load (see bootstrapDedupe.ts).
    queryFn: () => shareBootstrap<Bootstrap>(yearId, () => rpc<Bootstrap>("get_bootstrap_v3", { p_year_id: yearId })),
  });
}

/** Live count for the admin Fees navigation badge. The bootstrap summary is
 * intentionally tiny for administrators (counts only), so this does not load
 * the fee ledger just to render the sidebar. */
export function useAdminPendingFeePayments(yearId: string | null, enabled = true): number {
  // Asks the database for just the number (a few bytes) instead of the whole
  // bootstrap. Falls back to the bootstrap summary if the function is missing.
  // No timer: refreshes on tab focus (when stale) and when a push arrives.
  const { data } = useQuery({
    queryKey: ["pending-fee-payments", yearId ?? ""] as const,
    enabled: enabled && Boolean(yearId),
    // Re-checked on tab focus at most every 5 minutes; a reload is always fresh.
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      // On page load the bootstrap already carries this exact count
      // (summary.pendingFeePayments); reuse it instead of a second request.
      try {
        const shared = await peekBootstrap<Bootstrap>(yearId);
        const n = shared?.summary?.pendingFeePayments;
        if (typeof n === "number") return n;
      } catch { /* fall through to the dedicated call */ }
      try {
        return Number((await rpc<number>("pending_fee_payments_count", { p_year_id: yearId })) ?? 0);
      } catch {
        const b = await rpc<Bootstrap>("get_bootstrap_v3", { p_year_id: yearId });
        return Number(b?.summary?.pendingFeePayments ?? 0);
      }
    },
  });
  return Number(data ?? 0);
}

/** The caller's permission set, for gating UI. Authorization still happens
 *  on the server — this only decides what is worth rendering. */
export function usePermissions(): Set<string> {
  const { data } = useBootstrap();
  return new Set(data?.scope?.permissions ?? []);
}

/* ========================================================================
   Students — paged and searched on the server.

   The old people.tsx filtered an in-memory array on every keystroke. At
   5,000 students that is 5,000 string comparisons per character typed, on
   the UI thread. Here the browser sends the search term and receives 50
   rows; the trigram index in 0022 does the matching.
   ======================================================================== */

export interface StudentFilters {
  classId?: string;
  sectionId?: string;
  status?: string;
  search?: string;
  sort?: "name" | "roll" | "reg" | "admission";
  page?: number;
  pageSize?: number;
}

export interface StudentRow {
  student_id: string;
  reg_no: string;
  full_name: string;
  first_name: string;
  middle_name: string | null;
  last_name: string;
  gender: string;
  dob: string;
  photo_path: string | null;
  status: string;
  class_id: string;
  section_id: string;
  roll_number: number | null;
  guardian_phone: string | null;
  admission_date?: string | null;
  total_count: number;
}

export function useStudents(filters: StudentFilters = {}) {
  const { yearId } = useAcademicYear();
  const pageSize = filters.pageSize ?? 50;
  const page = filters.page ?? 0;

  const query = useQuery({
    queryKey: qk.students(yearId ?? "", { ...filters, page, pageSize }),
    enabled: Boolean(yearId),
    staleTime: STALE.list,
    // Keeps the previous page on screen while the next one loads, so paging
    // and typing don't flash an empty table.
    placeholderData: keepPreviousData,
    queryFn: () =>
      rpc<StudentRow[]>("list_students", {
        p_year_id: yearId,
        p_class_id: filters.classId ?? null,
        p_section_id: filters.sectionId ?? null,
        p_status: filters.status ?? "active",
        p_search: filters.search?.trim() || null,
        p_sort: filters.sort ?? "name",
        p_limit: pageSize,
        p_offset: page * pageSize,
      }),
  });

  const rows = query.data ?? [];
  const total = rows[0]?.total_count ?? 0;
  return {
    ...query,
    rows,
    total,
    page,
    pageSize,
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export interface UserRow {
  id: string;
  full_name: string;
  username: string;
  role: string;
  role_def_id: string;
  status: string;
  email: string | null;
  phone: string | null;
  teacher_id: string | null;
  student_id: string | null;
  created_at: string;
  children_ids: string[];
  linked_name: string | null;
  linked_class_id: string | null;
  linked_section_id: string | null;
  total_count: number;
}

export interface UserFilters {
  enabled?: boolean;
  role?: string;
  status?: string;
  search?: string;
  classId?: string;
  sectionId?: string;
  page?: number;
  pageSize?: number;
  /** Don't wait for the academic year to resolve (contact pickers). */
  anyYear?: boolean;
}

export function useUsers(filters: UserFilters = {}) {
  const { yearId } = useAcademicYear();
  const pageSize = filters.pageSize ?? 50;
  const page = filters.page ?? 0;
  const query = useQuery({
    queryKey: ["users", yearId ?? "", { ...filters, page, pageSize }] as const,
    enabled: (Boolean(yearId) || Boolean(filters.anyYear)) && (filters.enabled ?? true),
    staleTime: STALE.list,
    placeholderData: keepPreviousData,
    queryFn: () => rpc<UserRow[]>("list_users", {
      p_year_id: yearId ?? null,
      p_role: filters.role ?? null,
      p_status: filters.status ?? null,
      p_search: filters.search?.trim() || null,
      p_class_id: filters.classId ?? null,
      p_section_id: filters.sectionId ?? null,
      p_limit: pageSize,
      p_offset: page * pageSize,
    }),
  });
  const rows = query.data ?? [];
  const total = rows[0]?.total_count ?? 0;
  return { ...query, rows, total, page, pageSize, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
}

export function useStudentDetail(studentId: string | null) {
  const { yearId } = useAcademicYear();
  return useQuery({
    queryKey: qk.student(yearId ?? "", studentId ?? ""),
    enabled: Boolean(yearId && studentId),
    staleTime: STALE.record,
    queryFn: () =>
      rpc<Record<string, unknown>>("get_student_detail", {
        p_student_id: studentId,
        p_year_id: yearId,
      }),
  });
}

/** Every active student matching the filters (pages through list_students, 200 per call, capped at 1,000). */
export async function listStudentRowsAll(yearId: string, f: { classId?: string; sectionId?: string; search?: string }): Promise<StudentRow[]> {
  const out: StudentRow[] = [];
  for (let offset = 0; offset < 1000; offset += 200) {
    const rows = await rpc<StudentRow[]>("list_students", {
      p_year_id: yearId, p_class_id: f.classId ?? null, p_section_id: f.sectionId ?? null, p_status: "active",
      p_search: f.search?.trim() || null, p_sort: "name", p_limit: 200, p_offset: offset,
    });
    out.push(...rows);
    if (rows.length < 200) break;
  }
  return out;
}

/** One student's full record (guardian, photo, enrollment) as the UI's Student shape. */
export async function fetchStudentFull(yearId: string, studentId: string): Promise<Student | null> {
  const detail = await rpc<Record<string, any>>("get_student_detail", { p_student_id: studentId, p_year_id: yearId });
  return studentDetailToStudent(detail);
}

/** Maps a `list_students` row (a directory/search-result row) into the
 *  Student shape the rest of the UI expects. Deliberately thin — this row
 *  doesn't carry guardian name, documents, or full admission detail, only
 *  what a directory listing needs. Use `studentDetailToStudent` for a full
 *  single-student record. */
export function studentRowToStudent(r: StudentRow, yearId?: string): Student {
  return {
    id: r.student_id,
    regId: r.reg_no,
    firstName: r.first_name,
    middleName: r.middle_name ?? "",
    lastName: r.last_name,
    gender: r.gender === "Female" ? "Female" : "Male",
    dob: r.dob ?? "",
    status: (r.status as Student["status"]) || "active",
    photo: r.photo_path ?? undefined,
    guardian: { father: "", relation: "Guardian", phone: r.guardian_phone ?? undefined },
    admission: { number: "", date: r.admission_date ?? "", type: "" },
    enrollment: { yearId: yearId ?? "", classId: r.class_id, sectionId: r.section_id, rollNumber: r.roll_number ?? undefined, status: "active" } as Student["enrollment"],
    history: [],
    documents: [],
  };
}

/** Maps a `get_student_detail` response (the raw students row plus its full
 *  enrollment history, documents, and guardians) into the Student shape.
 *  Enrollments come back ordered newest-year-first, so [0] is "current". */
export function studentDetailToStudent(detail: Record<string, any>): Student | null {
  const s = detail?.student;
  if (!s?.id) return null;
  const enrollments = Array.isArray(detail.enrollments) ? detail.enrollments : [];
  const latest = enrollments[0];
  const guardians = Array.isArray(detail.guardians) ? detail.guardians : [];
  const primaryGuardian = guardians[0];
  const documents = Array.isArray(detail.documents) ? detail.documents : [];

  return {
    id: s.id,
    regId: s.reg_no ?? "",
    firstName: s.first_name ?? "",
    middleName: s.middle_name ?? "",
    lastName: s.last_name ?? "",
    gender: s.gender === "Female" ? "Female" : "Male",
    dob: s.dob ?? "",
    status: (s.status as Student["status"]) || "active",
    photo: s.photo_path ?? undefined,
    phone: s.phone ?? undefined,
    email: s.email ?? undefined,
    address: s.address ?? undefined,
    guardian: {
      father: s.guardian_name ?? primaryGuardian?.full_name ?? "",
      mother: s.mother_name ?? undefined,
      relation: s.guardian_relation ?? primaryGuardian?.relation ?? "Guardian",
      phone: s.guardian_phone ?? primaryGuardian?.phone ?? undefined,
      address: s.guardian_address ?? undefined,
    },
    admission: {
      number: s.admission_no ?? "",
      date: s.admission_date ?? "",
      previousSchool: s.previous_school ?? undefined,
      type: s.admission_type ?? "New Admission",
    },
    enrollment: latest
      ? { yearId: latest.year_id, classId: latest.class_id, sectionId: latest.section_id, rollNumber: latest.roll_number ?? undefined, status: latest.status, enrolledOn: latest.enrolled_on }
      : undefined,
    history: enrollments.map((e: any) => ({
      yearId: e.year_id, classId: e.class_id, sectionId: e.section_id, rollNumber: e.roll_number ?? undefined, status: e.status, enrolledOn: e.enrolled_on,
    })),
    documents: documents.map((d: any) => ({
      id: d.id, name: d.name, kind: d.kind, size: d.size, date: d.doc_date, storagePath: d.storage_path,
    })),
  };
}

/* ========================================================================
   Marks and attendance — the two tables that grow fastest.
   ======================================================================== */

export interface AssessmentStructureRow {
  id: string;
  year_id: string;
  class_id: string;
  subject_id: string;
  term_id: string;
  period: string;
  status: string;
  /** marks entered on this sheet (all students) */
  mark_count?: number;
  /** per component: marks entered and the highest one */
  items: { id: string; name: string; max: number; weight: number; marks?: number; top?: number | null }[];
}

export interface StructurePayload {
  id?: string; year_id: string; class_id: string; subject_id: string; period: string;
  items: { id?: string; name: string; max: number; weight: number }[];
  confirm_remove?: boolean;
}
/** Validated save: weights = 100, no max below a mark already entered, no grade/subject/semester change once marked. */
export async function saveStructure(payload: StructurePayload) {
  return write<{ structureId: string }>("save_structure", { p_payload: payload });
}
export async function copyStructure(structureId: string, targets: { class_id: string; subject_id: string }[]) {
  return write<{ created: number; skipped: number }>("copy_structure", { p_structure_id: structureId, p_payload: { targets } });
}
export async function deleteStructure(structureId: string) {
  return write("delete_assessment_structure", { p_structure_id: structureId });
}
/** The year's grading scale, without loading the whole academics group. */
/** Which subjects each grade takes (the assignments board measures gaps against it). */
export interface ClassSubjectRow { class_id: string; subject_id: string; weekly?: number | null }
export function useClassSubjects(enabled = true) {
  return useQuery({
    queryKey: ["class-subjects"],
    enabled,
    staleTime: STALE.reference,
    queryFn: () => rpc<ClassSubjectRow[]>("get_class_subjects", {}),
  });
}
export async function setClassSubjects(classId: string, subjectIds: string[]) {
  return write<{ count: number }>("set_class_subjects", { p_class_id: classId, p_payload: { subject_ids: subjectIds } });
}
/** Copies one year's teacher assignments into another; filled slots are kept. */
export async function copyAssignments(fromYear: string, toYear: string) {
  return write<{ copied: number }>("copy_assignments", { p_from_year: fromYear, p_to_year: toYear });
}

export async function copyTimetable(classId: string, sectionId: string, targets: { class_id: string; section_id: string }[], replace: boolean) {
  return write<{ copied: number; removed: number; sections: number }>("copy_timetable", {
    p_class_id: classId, p_section_id: sectionId, p_payload: { targets, replace },
  });
}

export function useGradeBands(yearId: string | null | undefined) {
  return useQuery({
    queryKey: ["grade-bands", yearId ?? ""],
    enabled: Boolean(yearId),
    staleTime: STALE.reference,
    queryFn: () => rpc<{ id: string; min: number; max: number; grade: string; remark: string }[]>("get_grade_bands", { p_year_id: yearId }),
  });
}

export function useAssessmentStructures() {
  const { yearId } = useAcademicYear();
  const query = useQuery({
    queryKey: qk.assessmentStructures(yearId ?? ""),
    enabled: Boolean(yearId),
    staleTime: STALE.reference,
    queryFn: () => rpc<AssessmentStructureRow[]>("list_assessment_structures", { p_year_id: yearId }),
  });
  return { ...query, rows: query.data ?? [] };
}

export interface MarksheetPageRow {
  student_id: string;
  full_name: string;
  reg_no: string;
  photo_path?: string | null;
  roll_number: number | null;
  marks: Record<string, number>;
  total: number;
  pct: number;
  complete: boolean;
  rank: number | null;
  total_count: number;
}

export interface MarksheetPage {
  structure: { id: string; year_id: string; class_id: string; subject_id: string; term_id: string; period: string };
  status: string;
  submission: Record<string, any>;
  items: { id: string; name: string; max: number; weight: number }[];
  rows: MarksheetPageRow[];
}

export function useMarksheetPage(structureId: string | null, sectionId?: string, search?: string, page = 0, pageSize = 100) {
  const { yearId } = useAcademicYear();
  const query = useQuery({
    queryKey: qk.marksheet(yearId ?? "", structureId ?? "", sectionId, search, page),
    enabled: Boolean(structureId),
    staleTime: STALE.record,
    placeholderData: keepPreviousData,
    queryFn: () => rpc<MarksheetPage>("get_marksheet_page", {
      p_structure_id: structureId, p_section_id: sectionId ?? null, p_search: search?.trim() || null,
      p_limit: pageSize, p_offset: page * pageSize,
    }),
  });
  const rows = query.data?.rows ?? [];
  const total = rows[0]?.total_count ?? 0;
  return { ...query, data: query.data ?? null, rows, total, page, pageSize, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
}

export async function saveStudentMarks(structureId: string, studentId: string, values: Record<string, number>) {
  return write("save_student_marks", { p_structure_id: structureId, p_student_id: studentId, p_values: values });
}

export interface MarksBatchRow { student_id: string; set: Record<string, number>; clear: string[] }
/** Saves many students' marks in one transaction (all or nothing). Unmentioned items are kept. */
export async function saveMarksBatch(structureId: string, rows: MarksBatchRow[]) {
  return write<{ ok: boolean; saved: number }>("save_marks_batch", { p_structure_id: structureId, p_payload: { rows } });
}

export async function setSubmissionStatus(structureId: string, status: "submitted" | "approved" | "returned" | "published" | "draft", reason?: string) {
  return write("set_submission_status", { p_structure_id: structureId, p_status: status, p_reason: reason ?? null });
}

export function useMarksheet(structureId: string | null) {
  const { yearId } = useAcademicYear();
  return useQuery({
    queryKey: qk.marksheet(yearId ?? "", structureId ?? ""),
    enabled: Boolean(structureId),
    staleTime: STALE.record,
    queryFn: () => rpc<Record<string, unknown>>("get_marksheet", { p_structure_id: structureId }),
  });
}

export async function saveRegister(args: {
  yearId: string;
  classId: string;
  sectionId: string;
  day: string;
  marks: Record<string, string>;
}) {
  return write("save_register", {
    p_year_id: args.yearId,
    p_class_id: args.classId,
    p_section_id: args.sectionId,
    p_day: args.day,
    p_marks: args.marks,
  });
}

export function useRegister(classId: string | null, sectionId: string | null, day: string) {
  const { yearId } = useAcademicYear();
  return useQuery({
    queryKey: qk.register(yearId ?? "", classId ?? "", sectionId ?? "", day),
    enabled: Boolean(yearId && classId && sectionId && day),
    staleTime: STALE.list,
    queryFn: () =>
      rpc<Record<string, unknown>>("get_register", {
        p_year_id: yearId,
        p_class_id: classId,
        p_section_id: sectionId,
        p_day: day,
      }),
  });
}

export interface AttendanceSummaryPageFilters {
  classId?: string;
  sectionId?: string;
  from?: string;
  to?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

export function useAttendanceSummaryPage(filters: AttendanceSummaryPageFilters = {}) {
  const { yearId } = useAcademicYear();
  const pageSize = filters.pageSize ?? 50;
  const page = filters.page ?? 0;
  const query = useQuery({
    queryKey: ["attendance-summary-page", yearId ?? "", { ...filters, page, pageSize }] as const,
    enabled: Boolean(yearId),
    staleTime: STALE.list,
    placeholderData: keepPreviousData,
    queryFn: () => rpc<AttendanceSummaryRow[]>("get_attendance_summary_page", {
      p_year_id: yearId,
      p_class_id: filters.classId ?? null,
      p_section_id: filters.sectionId ?? null,
      p_from: filters.from ?? null,
      p_to: filters.to ?? null,
      p_search: filters.search?.trim() || null,
      p_limit: pageSize,
      p_offset: page * pageSize,
    }),
  });
  const rows = query.data ?? [];
  const total = rows[0]?.total_count ?? 0;
  return { ...query, rows, total, page, pageSize, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
}

export interface AttendanceSummaryRow {
  student_id: string;
  full_name: string;
  roll_number: number | null;
  present: number;
  absent: number;
  late: number;
  total: number;
  pct: number;
  total_count?: number;
}

export function useAttendanceSummary(classId?: string, sectionId?: string, from?: string, to?: string) {
  const { yearId } = useAcademicYear();
  return useQuery({
    queryKey: [...qk.attendanceSummary(yearId ?? "", classId, sectionId), from ?? "*", to ?? "*"],
    enabled: Boolean(yearId),
    staleTime: STALE.list,
    queryFn: () =>
      rpc<AttendanceSummaryRow[]>("get_attendance_summary", {
        p_year_id: yearId,
        p_class_id: classId ?? null,
        p_section_id: sectionId ?? null,
        p_from: from ?? null,
        p_to: to ?? null,
      }),
  });
}

/* ========================================================================
   Fees
   ======================================================================== */

export interface FeeFilters {
  classId?: string;
  sectionId?: string;
  onlyOutstanding?: boolean;
  search?: string;
  page?: number;
  pageSize?: number;
}

export interface FeeRow {
  fee_id: string;
  student_id: string;
  full_name: string;
  class_id: string | null;
  section_id: string | null;
  label: string;
  amount: number;
  paid: number;
  due_date: string | null;
  term_id: string | null;
  total_count: number;
  total_billed: number;
  total_paid: number;
}

export interface FeeStudentFilters {
  classId?: string;
  sectionId?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

export interface FeeStudentSummaryRow {
  student_id: string; full_name: string; reg_no: string; class_id: string | null; section_id: string | null;
  billed: number; paid: number; outstanding: number; total_count: number; total_billed: number; total_paid: number; total_outstanding: number;
}

export function useFeeStudentSummary(filters: FeeStudentFilters = {}) {
  const { yearId } = useAcademicYear();
  const pageSize = filters.pageSize ?? 50;
  const page = filters.page ?? 0;
  const query = useQuery({
    queryKey: qk.feeStudents(yearId ?? "", { ...filters, page, pageSize }),
    enabled: Boolean(yearId),
    staleTime: STALE.list,
    placeholderData: keepPreviousData,
    queryFn: () => rpc<FeeStudentSummaryRow[]>("list_fee_student_summary", {
      p_year_id: yearId, p_class_id: filters.classId ?? null, p_section_id: filters.sectionId ?? null,
      p_search: filters.search?.trim() || null, p_limit: pageSize, p_offset: page * pageSize,
    }),
  });
  const rows = query.data ?? [];
  const total = rows[0]?.total_count ?? 0;
  return { ...query, rows, total, billed: rows[0]?.total_billed ?? 0, collected: rows[0]?.total_paid ?? 0, outstanding: rows[0]?.total_outstanding ?? 0, page, pageSize, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
}

/** Every student row matching the filters (the Fees page list is server-paged; PDF export needs all of them). */
export async function fetchFeeStudentSummaryAll(yearId: string, f: Pick<FeeStudentFilters, "classId" | "sectionId" | "search">): Promise<FeeStudentSummaryRow[]> {
  const all: FeeStudentSummaryRow[] = [];
  const size = 200;
  for (let off = 0; off < 20_000; off += size) {
    const chunk = await rpc<FeeStudentSummaryRow[]>("list_fee_student_summary", {
      p_year_id: yearId, p_class_id: f.classId ?? null, p_section_id: f.sectionId ?? null, p_search: f.search?.trim() || null, p_limit: size, p_offset: off,
    });
    all.push(...chunk);
    if (chunk.length < size) break;
  }
  return all;
}

export interface FeeRecordFilters { classId?: string; status?: string; method?: string; kind?: string; receiver?: string; studentId?: string; search?: string; page?: number; pageSize?: number }
export interface FeeRecordRow {
  fee_id: string; student_id: string; student_name: string; reg_no: string; class_name: string | null; label: string;
  amount: number; paid: number; remaining: number; status: "paid" | "partial" | "unpaid";
  last_method: string | null; last_date: string | null; last_receiver?: string | null; payments: number;
  pay_list?: { id: string | null; amount: number; method: string; date: string | null; receiver: string; reference: string | null }[] | null;
}
export interface FeeRecordsData {
  total: number;
  stats: { records: number; students: number; paid: number; partial: number; unpaid: number; billed: number; collected: number; outstanding: number };
  by_source: { src: string; count: number; total: number }[];
  by_class: { id: string | null; name: string; records: number }[];
  receivers?: { name: string; count: number; total: number }[];
  rows: FeeRecordRow[];
}
/** One row per student fee with how it was paid, plus headline stats (database migration 0154). */
export function useFeeRecords(filters: FeeRecordFilters = {}) {
  const { yearId } = useAcademicYear();
  const pageSize = filters.pageSize ?? 50;
  const page = filters.page ?? 0;
  const query = useQuery({
    queryKey: qk.feeRecords(yearId ?? "", { ...filters, page, pageSize }),
    enabled: Boolean(yearId), staleTime: STALE.list, placeholderData: keepPreviousData,
    queryFn: () => rpc<FeeRecordsData>("get_fee_records", {
      p_year_id: yearId, p_class_id: filters.classId ?? null, p_status: filters.status ?? null,
      p_method: filters.method ?? null, p_kind: filters.kind ?? null, p_receiver: filters.receiver ?? null, p_student_id: filters.studentId ?? null, p_search: filters.search?.trim() || null, p_limit: pageSize, p_offset: page * pageSize,
    }),
  });
  const total = query.data?.total ?? 0;
  return { ...query, page, pageSize, total, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
}

export interface FeeRequestRow {
  id: string; student_id: string; fee_item_id: string; amount: number; bank_account_id: string; bank_name: string; reference: string | null;
  receipt_path: string | null; receipt_name: string | null; submitted_by: string; submitted_by_name: string | null; submitted_at: string; status: string;
  reviewed_by: string | null; reviewed_by_name: string | null; reviewed_at: string | null; review_note: string | null; student_name: string; fee_label: string; total_count: number;
}
export interface FeeRequestFilters {
  status?: string; search?: string; receiptOnly?: boolean; page?: number; pageSize?: number;
}
export function useFeePaymentRequests(filters: FeeRequestFilters = {}) {
  const { yearId } = useAcademicYear();
  const pageSize = filters.pageSize ?? 50;
  const page = filters.page ?? 0;
  const query = useQuery({
    queryKey: qk.feeRequests(yearId ?? "", { ...filters, page, pageSize }),
    enabled: Boolean(yearId), staleTime: STALE.list, placeholderData: keepPreviousData,
    queryFn: () => rpc<FeeRequestRow[]>("list_fee_payment_requests", {
      p_year_id: yearId, p_status: filters.status ?? null, p_search: filters.search?.trim() || null,
      p_receipt_only: filters.receiptOnly ?? false, p_limit: pageSize, p_offset: page * pageSize,
    }),
  });
  const rows = query.data ?? [];
  const total = rows[0]?.total_count ?? 0;
  return { ...query, rows, total, page, pageSize, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
}

export async function bulkCreateFeeItems(args: { yearId: string; classId?: string | null; sectionId?: string | null; label: string; amount: number; dueDate?: string | null; dueFrom?: string | null; penaltyPerDay?: number }) {
  return write("bulk_create_fee_items_v2", { p_year_id: args.yearId, p_class_id: args.classId ?? null, p_section_id: args.sectionId ?? null, p_label: args.label, p_amount: args.amount, p_due_date: args.dueDate ?? null, p_due_from: args.dueFrom || null, p_penalty_per_day: args.penaltyPerDay ?? 0 });
}
export async function createFeeItem(args: { id: string; studentId: string; label: string; amount: number; dueDate?: string | null; dueFrom?: string | null; penaltyPerDay?: number; yearId?: string | null }) {
  return write("create_fee_item_v2", { p_id: args.id, p_student_id: args.studentId, p_label: args.label, p_amount: args.amount, p_due_date: args.dueDate ?? null, p_year_id: args.yearId ?? null, p_due_from: args.dueFrom || null, p_penalty_per_day: args.penaltyPerDay ?? 0 });
}
export interface FeeWindowInfo { id: string; dueFrom: string | null; penaltyPerDay: number; penaltyWaived: boolean }
/** Payment window + late-fee rate for one student's fees (the ledger query doesn't carry them). */
export function useStudentFeeWindows(studentId: string | null) {
  return useQuery({
    queryKey: ["fee-ledger-windows", studentId ?? ""] as const,
    enabled: Boolean(studentId),
    staleTime: STALE.record,
    queryFn: () => rpc<FeeWindowInfo[]>("get_student_fee_windows", { p_student_id: studentId }),
  });
}
export async function deleteFeeItem(feeItemId: string) { return write("delete_fee_item", { p_fee_item_id: feeItemId }); }
export async function recordFeePayment(args: { feeItemId: string; amount: number; method: string; reference?: string | null; bank?: string | null; paymentId?: string | null; note?: string | null }) {
  return write("record_fee_payment", { p_fee_item_id: args.feeItemId, p_amount: args.amount, p_method: args.method, p_reference: args.reference ?? null, p_bank: args.bank ?? null, p_payment_id: args.paymentId ?? null, p_note: args.note ?? null });
}
export async function reviewFeePaymentRequest(requestId: string, status: "approved" | "rejected", note?: string) {
  return write("review_fee_payment_request", { p_request_id: requestId, p_status: status, p_note: note ?? null });
}

export interface FeeLedgerItem {
  id: string; student_id: string; label: string; amount: number; paid: number; due_date: string | null; term_id: string | null; payments: any[];
}
export interface FeeLedger {
  student: { id: string; reg_no: string; first_name: string; middle_name?: string | null; last_name: string; photo_path?: string | null };
  items: FeeLedgerItem[];
}
export function useFeeLedger(studentId: string | null) {
  const { yearId } = useAcademicYear();
  return useQuery({
    queryKey: ["fee-ledger", yearId ?? "", studentId ?? ""] as const,
    enabled: Boolean(yearId && studentId),
    staleTime: STALE.record,
    queryFn: () => rpc<FeeLedger>("get_fee_ledger", { p_year_id: yearId, p_student_id: studentId }),
  });
}

export function useFees(filters: FeeFilters = {}) {
  const { yearId } = useAcademicYear();
  const pageSize = filters.pageSize ?? 50;
  const page = filters.page ?? 0;

  const query = useQuery({
    queryKey: qk.fees(yearId ?? "", { ...filters, page, pageSize }),
    enabled: Boolean(yearId),
    staleTime: STALE.list,
    placeholderData: keepPreviousData,
    queryFn: () =>
      rpc<FeeRow[]>("list_fees", {
        p_year_id: yearId,
        p_class_id: filters.classId ?? null,
        p_section_id: filters.sectionId ?? null,
        p_only_outstanding: filters.onlyOutstanding ?? false,
        p_search: filters.search?.trim() || null,
        p_limit: pageSize,
        p_offset: page * pageSize,
      }),
  });

  const rows = query.data ?? [];
  return {
    ...query,
    rows,
    total: rows[0]?.total_count ?? 0,
    billed: rows[0]?.total_billed ?? 0,
    collected: rows[0]?.total_paid ?? 0,
    page,
    pageSize,
  };
}

export interface StudentResultRow {
  structure: { id: string; year_id: string; class_id: string; subject_id: string; term_id: string; period: string };
  subject: { id: string; name: string; code: string; color: string | null };
  status: string;
  items: { id: string; name: string; max: number; weight: number }[];
  marks: Record<string, number>;
}

export interface StudentResultsResponse {
  student: { id: string; reg_no: string; first_name: string; middle_name?: string | null; last_name: string; photo_path?: string | null; class_id?: string | null; section_id?: string | null; roll_number?: number | null };
  results: StudentResultRow[];
}

export function fetchStudentResults(yearId: string, studentId: string, publishedOnly = false) {
  return rpc<StudentResultsResponse>("get_student_results", { p_student_id: studentId, p_year_id: yearId, p_published_only: publishedOnly });
}

export interface ClassReportPeriod { avg: number | null; done: number; total: number; rank: number | null }
export interface ClassReportStudent {
  id: string; reg_no: string; name: string; section_id: string; roll: number | null; photo_path?: string | null;
  periods: Record<string, ClassReportPeriod>;
  year_avg: number | null; year_rank: number | null; section_size: number; absent: number;
}
export interface ClassReport { periods: { name: string; seq: number }[]; students: ClassReportStudent[] }
/** A whole grade in one call: semester averages, year average, rank in section, missing results, days absent. */
export function fetchClassReport(yearId: string, classId: string, sectionId: string | null, publishedOnly: boolean) {
  return rpc<ClassReport>("get_class_report", { p_year_id: yearId, p_class_id: classId, p_section_id: sectionId, p_published_only: publishedOnly });
}
export function useClassReport(classId: string | null | undefined, sectionId: string | null, publishedOnly: boolean, enabled = true) {
  const { yearId } = useAcademicYear();
  return useQuery({
    queryKey: ["class-report", yearId ?? "", classId ?? "", sectionId ?? "*", publishedOnly] as const,
    enabled: enabled && Boolean(yearId && classId),
    staleTime: 60_000,
    queryFn: () => fetchClassReport(yearId!, classId!, sectionId, publishedOnly),
  });
}

export function useStudentResults(studentId: string | null, publishedOnly = false) {
  const { yearId } = useAcademicYear();
  return useQuery({
    queryKey: ["student-results", yearId ?? "", studentId ?? "", publishedOnly] as const,
    enabled: Boolean(yearId && studentId),
    staleTime: STALE.record,
    queryFn: () => rpc<StudentResultsResponse>("get_student_results", {
      p_student_id: studentId, p_year_id: yearId, p_published_only: publishedOnly,
    }),
  });
}

/* ========================================================================
   Messaging — keyset pagination.

   OFFSET-based paging gets slower the further back you scroll, because the
   database still has to walk the rows it is skipping. "Everything before
   this timestamp" is an index seek no matter how deep the thread goes, so
   scrolling back through two years of messages costs the same as loading
   the first screen.
   ======================================================================== */

export interface MessageReportRow {
  id: string; message_id: string; conversation_id: string; reporter_id: string; reported_user_id: string | null;
  reason: string; detail: string | null; status: string; created_at: string;
  reporter_name: string | null; reporter_username: string | null; reported_user_name: string | null;
  reported_user_username: string | null; reported_user_role: string | null; message_body: string | null;
}

export function useMessageReports(status?: string, page = 0, pageSize = 50) {
  return useQuery({
    queryKey: ["message-reports", status ?? "*", page, pageSize] as const,
    staleTime: STALE.list,
    queryFn: () => rpc<MessageReportRow[]>("list_message_reports", { p_status: status ?? null, p_limit: pageSize, p_offset: page * pageSize }),
  });
}

export async function reviewMessageReport(reportId: string, status: "resolved" | "dismissed") {
  return write("review_message_report", { p_report_id: reportId, p_status: status });
}

export async function setConversationStatus(conversationId: string, status: "active" | "archived" | "hidden") {
  return write("set_conversation_status", { p_conversation_id: conversationId, p_status: status });
}

/**
 * Smart live updates: polls a tiny fingerprint function (a few bytes) and
 * refetches `targetKey` only when the fingerprint changes. Same freshness as
 * polling the full data, without downloading it when nothing happened.
 * Polls only while the tab is visible and checks immediately on tab focus.
 * If the fingerprint call fails, the target's own slow safety-net refetch
 * keeps it correct.
 */
function usePulseRefetch(
  name: string,
  fn: string,
  args: Record<string, unknown>,
  enabled: boolean,
  intervalMs: number | false,
  targetKey: readonly unknown[],
) {
  const qc = useQueryClient();
  const last = useRef<string | null>(null);
  const pulseKey = ["pulse", name, JSON.stringify(args)] as const;
  // A push arriving in this tab re-checks immediately.
  useEffect(() => subscribePush(() => { if (enabled) void qc.invalidateQueries({ queryKey: pulseKey }); }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [qc, enabled, name, JSON.stringify(args)]);
  const { data } = useQuery({
    queryKey: pulseKey,
    enabled,
    // On focus at most every 5 minutes; a push re-checks immediately (above).
    staleTime: 5 * 60_000,
    refetchInterval: intervalMs,
    refetchOnWindowFocus: true,
    retry: false,
    queryFn: () => rpc<{ h: string }>(fn, args),
  });
  const h = data?.h;
  useEffect(() => {
    if (!h) return;
    if (last.current !== null && last.current !== h) void qc.invalidateQueries({ queryKey: targetKey });
    last.current = h;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [h]);
}

export function useConversations() {
  const { yearId } = useAcademicYear();
  const targetKey = qk.conversations(yearId ?? "");
  usePulseRefetch("conversations", "messaging_pulse", { p_year_id: yearId }, Boolean(yearId), false, targetKey);
  return useQuery({
    queryKey: targetKey,
    enabled: Boolean(yearId),
    staleTime: STALE.realtime,
    // Live updates come from the fingerprint check above; this slow refetch
    // (visible tab only) is just a safety net.
    refetchOnWindowFocus: false,
    queryFn: () => rpc<unknown[]>("list_conversations", { p_year_id: yearId, p_limit: 30 }),
  });
}

export interface MessageRow {
  id: string;
  sender_id: string;
  body: string;
  read_by: string[];
  created_at: string;
}

export async function sendMessage(conversationId: string, body: string) {
  return write("send_message", { p_conversation_id: conversationId, p_body: body });
}
export async function markConversationRead(conversationId: string) {
  return write("mark_message_read", { p_conversation_id: conversationId });
}

export async function fileMessageReport(args: { messageId: string; conversationId: string; reason: string; detail?: string }) {
  return write("file_message_report", {
    p_message_id: args.messageId,
    p_conversation_id: args.conversationId,
    p_reason: args.reason,
    p_detail: args.detail?.trim() || null,
  });
}

export interface StaffProfile {
  person: {
    account_id: string | null; teacher_id: string | null; full_name: string; role: "admin" | "teacher"; role_name: string;
    status: "active" | "disabled" | null; staff_no: string | null; photo_path: string | null; specialty: string | null;
    email?: string | null; phone?: string | null; joined: string | null; last_seen?: string | null; self: boolean;
  };
  teaching: null | {
    assignments: { class_name: string; section_name: string; subject_name: string; subject_color: string | null; students: number }[];
    unique_students: number;
    schedule: { day: number; period: number; class_name: string; section_name: string; subject_name: string; room: string | null }[];
    homework: { title: string; due: string | null; class_name: string; section_name: string; subject_name: string }[];
  };
  attendance: null | {
    from: string; to: string; school_days: number; present: number; late: number; excused: number; absent: number; pct: number | null;
    recent: { day: string; status: string; method: string | null; checked_in_at: string | null; note: string | null }[];
  };
  payroll: null | {
    base_salary: number | null;
    items: { kind: "allowance" | "deduction"; label: string; amount: number }[];
    bank: { bank_name: string | null; account_holder: string | null; account_masked: string | null } | null;
    payslips: { period: string; status: "draft" | "paid"; paid_at: string | null; base_salary: number; allowances: number; deductions: number; extra_deduction: number; net: number }[];
  };
  library: null | {
    borrowed_now: number; overdue: number; returned: number; lost: number;
    recent: { title: string; status: string; due_date: string | null; created_at: string; returned_at: string | null; overdue: boolean }[];
  };
  store: null | {
    out_units: number; overdue: number; pending: number; total: number;
    recent: { item_name: string; qty: number; status: string; consumed: boolean; requested_at: string; due_date: string | null; returned_at: string | null; return_condition: string | null; overdue: boolean }[];
  };
  activity: null | { action: string; target: string | null; detail: string | null; at: string }[];
  access: { overview: boolean; attendance: boolean; payroll: boolean; library: boolean; store: boolean; activity: boolean; has_account: boolean };
}

/** One staff member (a teacher or any account), by account id or teacher id. The server only returns the
 *  sections this person may see, and says which in `access`. */
export function useStaffProfile(key: string | undefined) {
  return useQuery({
    queryKey: ["staff-profile", key] as const,
    enabled: !!key,
    staleTime: 30_000,
    queryFn: () => rpc<StaffProfile>("get_staff_profile", { p_key: key! }),
  });
}

export interface StaffMember {
  id: string; full_name: string; username: string; role: "admin" | "teacher"; role_name: string;
  status: "active" | "disabled"; phone: string | null;
  staff_no: string | null; photo_path: string | null; teacher_id?: string | null;
}

export type DeleteKind = "user" | "teacher" | "class" | "subject" | "term";
export interface DeleteImpact { name: string; items: { label: string; count: number; effect: "kept" | "deleted" | "disabled" }[] }
/** What is attached to a record (and what deleting it would do to each part). */
export function fetchDeleteImpact(kind: DeleteKind, id: string) {
  return rpc<DeleteImpact>("delete_impact", { p_kind: kind, p_id: id });
}
/** Clears the record's history (as listed by fetchDeleteImpact) and deletes it. */
export function forceDelete(kind: DeleteKind, id: string) {
  return write<{ deleted: number; name: string }>("force_delete", { p_kind: kind, p_id: id });
}

/** Gives a staff account a teacher record (if it has none) so it can be assigned to teach. */
export function ensureStaffTeacher(userId: string) {
  return write<string>("ensure_staff_teacher", { p_user_id: userId });
}

/** Teacher name for every class/section/subject this year — readable by anyone who can view the timetable. */
export function useTimetableTeachers(yearId: string | null | undefined) {
  return useQuery({
    queryKey: ["timetable-teachers", yearId ?? ""] as const,
    enabled: Boolean(yearId),
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const rows = (await rpc<{ class_id: string; section_id: string; subject_id: string; name: string }[]>("get_timetable_teachers", { p_year_id: yearId })) ?? [];
      return new Map(rows.map((r) => [`${r.class_id}|${r.section_id}|${r.subject_id}`, r.name] as const));
    },
  });
}

/** Every login account that is not a student or family account, with its staff ID and photo key. */
export function useStaffDirectory() {
  return useQuery({
    queryKey: ["staff-directory"] as const,
    // Every staff edit on this device invalidates it explicitly; this only
    // bounds how long another admin's change can take to show up.
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const rows = (await rpc<StaffMember[]>("staff_directory", {})) ?? [];
      return { list: rows, byId: new Map(rows.map((r) => [r.id, r] as const)) };
    },
  });
}

/** Saves (or, with an empty key, clears) a staff account's photo. */
export function setStaffPhoto(userId: string, photoKey: string) {
  return callWrite("set_staff_photo", { p_user_id: userId, p_photo_path: photoKey });
}

export interface EventCardContent { template: string; heading: string; message: string; closing: string; show_details: boolean }

/** Family cards, by event id. Row security decides which ones this person can see. */
export function useEventCards() {
  return useQuery({
    queryKey: ["event-cards"] as const,
    staleTime: 30_000,
    queryFn: async () => {
      const rows = (await rpc<(EventCardContent & { event_id: string })[]>("list_event_cards", {})) ?? [];
      return new Map(rows.map((r) => [r.event_id, r] as const));
    },
  });
}

export function saveEventCard(eventId: string, card: EventCardContent) {
  return callWrite("save_event_card", { p_event_id: eventId, p_card: card });
}

export function deleteEventCard(eventId: string) {
  return callWrite("delete_event_card", { p_event_id: eventId });
}

/** Active students per section for the selected year (whole school; needs academics.view). */
export function useSectionStudentCounts(enabled = true) {
  const { yearId } = useAcademicYear();
  return useQuery({
    queryKey: ["section-student-counts", yearId ?? ""] as const,
    enabled: enabled && Boolean(yearId),
    staleTime: STALE.list,
    queryFn: () => rpc<{ class_id: string; section_id: string; count: number }[]>("section_student_counts", { p_year_id: yearId }),
  });
}

export function useTeacherSectionCounts() {
  const { yearId } = useAcademicYear();
  return useQuery({
    queryKey: ["teacher-section-counts", yearId ?? ""] as const,
    enabled: Boolean(yearId),
    staleTime: STALE.list,
    queryFn: () => rpc<{ class_id: string; section_id: string; count: number }[]>("teacher_section_counts", { p_year_id: yearId }),
  });
}

export function useMessages(conversationId: string | null, pageSize = 50) {
  const targetKey = qk.messages(conversationId ?? "");
  // Checked every 15s while this thread is open and the user is active (and the
  // moment a push arrives); only re-downloaded when something actually changed.
  usePulseRefetch("thread", "thread_pulse", { p_conversation_id: conversationId }, Boolean(conversationId), 15_000, targetKey);
  return useInfiniteQuery({
    queryKey: targetKey,
    enabled: Boolean(conversationId),
    staleTime: STALE.realtime,
    // Safety net only (visible tab); live updates come from the fingerprint.
    refetchOnWindowFocus: false,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      rpc<MessageRow[]>("list_messages", {
        p_conversation_id: conversationId,
        p_before: pageParam,
        p_limit: pageSize,
      }),
    // The cursor is the oldest message we have; a short page means we've
    // reached the start of the thread.
    getNextPageParam: (last) =>
      last.length < pageSize ? undefined : last[last.length - 1]?.created_at ?? undefined,
  });
}

export function useNotifications(unreadOnly = false, pageSize = 30) {
  return useInfiniteQuery({
    queryKey: qk.notifications(unreadOnly),
    enabled: true,
    staleTime: STALE.realtime,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      rpc<{
        id: string;
        type: string;
        title: string;
        body: string;
        is_read: boolean;
        year_id: string | null;
        target_type: string | null;
        target_id: string | null;
        target_route: string | null;
        created_at: string;
      }[]>("list_notifications", {
        p_before: pageParam,
        p_limit: pageSize,
        p_unread_only: unreadOnly,
      }),
    getNextPageParam: (last) =>
      last.length < pageSize ? undefined : last[last.length - 1]?.created_at ?? undefined,
  });
}

export function useAuditLog(pageSize = 50) {
  const { yearId } = useAcademicYear();
  return useInfiniteQuery({
    queryKey: qk.audit(yearId ?? ""),
    enabled: Boolean(yearId),
    staleTime: STALE.list,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      rpc<{ id: string; at: string }[]>("list_audit", {
        p_year_id: yearId,
        p_before: pageParam,
        p_limit: pageSize,
      }),
    getNextPageParam: (last) =>
      last.length < pageSize ? undefined : last[last.length - 1]?.at ?? undefined,
  });
}

/* ========================================================================
   Year lifecycle mutations (0025_year_lifecycle.sql).
   ======================================================================== */

export function useYearAdmin() {
  const qc = useQueryClient();
  const invalidateEverything = () => qc.invalidateQueries();

  return {
    createYear: useMutation({
      mutationFn: (v: { id: string; name: string; start: string; end: string; terms?: string[] }) =>
        write("create_academic_year", {
          p_id: v.id,
          p_name: v.name,
          p_start: v.start,
          p_end: v.end,
          p_terms: v.terms ?? ["Term 1", "Term 2", "Term 3"],
        }),
      onSuccess: () => qc.invalidateQueries({ queryKey: ["academic-years"] }),
    }),

    setActiveYear: useMutation({
      mutationFn: (yearId: string) => write("set_active_year", { p_year_id: yearId }),
      onSuccess: invalidateEverything,
    }),

    closeYear: useMutation({
      mutationFn: (yearId: string) => write("close_year", { p_year_id: yearId }),
      onSuccess: () => qc.invalidateQueries({ queryKey: ["academic-years"] }),
    }),

    /** Copy a year's structure (assignments, timetable, grading, assessment
     *  shapes, fee templates) into a new year. Records are never copied. */
    rollover: useMutation({
      mutationFn: (v: { from: string; to: string }) =>
        write<Record<string, number>>("rollover_year", { p_from_year: v.from, p_to_year: v.to }),
      onSuccess: invalidateEverything,
    }),

    /** Move every active enrollment up one class level in one statement. */
    promote: useMutation({
      mutationFn: (v: { from: string; to: string; classId?: string; graduateTop?: boolean }) =>
        write<{ promoted: number; graduated: number }>("promote_students", {
          p_from_year: v.from,
          p_to_year: v.to,
          p_class_id: v.classId ?? null,
          p_graduate_top: v.graduateTop ?? true,
        }),
      onSuccess: invalidateEverything,
    }),

    /** Bill an entire class from one template. */
    applyFeeTemplate: useMutation({
      mutationFn: (templateId: string) => write("apply_fee_template", { p_template_id: templateId }),
      onSuccess: () => qc.invalidateQueries({ queryKey: ["fees"] }),
    }),
  };
}

/* ========================================================================
   Prefetching — the cheapest speed win available.

   Fires the request while the user is still deciding to click, so the page
   is already in cache by the time it mounts. Call from onMouseEnter on a
   row, or on a nav link.
   ======================================================================== */

export function usePrefetch() {
  const qc = useQueryClient();
  const { yearId } = useAcademicYear();

  return {
    student: (id: string) =>
      qc.prefetchQuery({
        queryKey: qk.student(yearId ?? "", id),
        queryFn: () => rpc("get_student_detail", { p_student_id: id, p_year_id: yearId }),
        staleTime: STALE.record,
      }),
    marksheet: (structureId: string) =>
      qc.prefetchQuery({
        queryKey: qk.marksheet(yearId ?? "", structureId),
        queryFn: () => rpc("get_marksheet", { p_structure_id: structureId }),
        staleTime: STALE.record,
      }),
  };
}

/* ---------- staff who are also parents ---------- */
export interface MyChild {
  studentId: string; regNo: string; name: string; photoPath: string | null; relation: string;
  classId: string | null; sectionId: string | null; rollNumber: number | string | null;
  feesTotal: number; feesPaid: number; present: number; absent: number; excused: number;
}

/** The signed-in person's linked children (empty when none). Used to show "My children" to staff. */
export function useMyChildren(enabled = true) {
  const { yearId } = useAcademicYear();
  return useQuery({
    queryKey: ["my-children", yearId] as const,
    enabled,
    staleTime: 60_000,
    queryFn: () => rpc<MyChild[]>("my_children", { p_year_id: yearId }),
  });
}

/** Whether the signed-in person has any linked children — all the sidebar
 *  needs to decide on the "My children" link. Read from the bootstrap this
 *  page load already fetched (0133 `hasChildren`); falls back to my_children
 *  only when that is not available. */
export function useHasLinkedChildren(enabled = true): boolean {
  const { yearId } = useAcademicYear();
  const { data } = useQuery({
    queryKey: ["has-children", yearId] as const,
    enabled,
    queryFn: async () => {
      try {
        const shared = await peekBootstrap<{ hasChildren?: unknown }>(yearId);
        if (typeof shared?.hasChildren === "boolean") return shared.hasChildren;
      } catch { /* fall through */ }
      const kids = await rpc<MyChild[]>("my_children", { p_year_id: yearId });
      return Array.isArray(kids) && kids.length > 0;
    },
  });
  return data === true;
}

/** Admin: replace the set of students a staff account is a parent of. */
export async function setStaffChildren(profileId: string, studentIds: string[], relation = "Parent") {
  await callWrite("set_staff_children", { p_profile: profileId, p_children: studentIds, p_relation: relation });
}

export interface StaffChild { studentId: string; regNo: string; name: string; relation: string }
export function useStaffChildren(profileId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: ["staff-children", profileId] as const,
    enabled: enabled && !!profileId,
    queryFn: () => rpc<StaffChild[]>("staff_children", { p_profile: profileId! }),
  });
}

/** Renumbers this year's lessons after periods are removed/reordered.
 *  map: old period number → new number; lessons in other periods are removed. */
export async function remapTimetablePeriods(map: Record<string, number>, classIds?: string[]) {
  return write<{ moved: number; removed: number }>("remap_timetable_periods", { p_map: map, ...(classIds ? { p_class_ids: classIds } : {}) });
}
export async function saveBellFormats(formats: import("../types").BellFormat[]) {
  return write<{ saved: number }>("save_bell_formats", { p_payload: { formats } });
}
/** Swaps two slots of one section's timetable (either may be empty). */
export async function swapTimetableSlots(classId: string, sectionId: string, a: { day: number; period: number }, b: { day: number; period: number }) {
  return write<{ swapped: number }>("swap_timetable_slots", {
    p_class_id: classId, p_section_id: sectionId,
    p_payload: { day_a: a.day, period_a: a.period, day_b: b.day, period_b: b.period },
  });
}
export async function setWeeklyLessons(items: { class_id: string; subject_id: string; weekly: number }[]) {
  return write<{ saved: number }>("set_weekly_lessons", { p_payload: { items } });
}
export async function applyGeneratedTimetable(mode: "fill" | "rebuild", classIds: string[], entries: { class_id: string; section_id: string; day: number; period: number; subject_id: string }[]) {
  return write<{ added: number; removed: number }>("apply_generated_timetable", { p_payload: { mode, class_ids: classIds, entries } });
}

export interface BlankReasons { reasons: { student_id: string; item_id: string; reason: string }[]; unexplained: number }
/** Why some marks on a sheet are intentionally blank, and how many blanks have no reason. */
export function useMarkBlankReasons(structureId: string | null) {
  return useQuery({
    queryKey: ["mark-blank-reasons", structureId ?? ""],
    enabled: Boolean(structureId),
    staleTime: STALE.record,
    queryFn: () => rpc<BlankReasons>("get_mark_blank_reasons", { p_structure_id: structureId }),
  });
}
export async function setMarkBlankReason(structureId: string, studentId: string, itemId: string, reason: string) {
  return write("set_mark_blank_reason", { p_structure_id: structureId, p_payload: { student_id: studentId, item_id: itemId, reason } });
}
