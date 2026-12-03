import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  AssessmentStructure, Audience, DB, Role, Student, User,
} from "./types";
import { buildSeed } from "./data/seed";
import { supabase, isSupabaseConfigured, usernameToEmail } from "./lib/supabase";
import { apiPublicSchoolBranding } from "./lib/http";
import { queryClient } from "./lib/queryClient";
import { detachDevicePush, syncGrantedDevicePush } from "./lib/push";
import { formatAcademicYear, formatCalendarDate } from "./lib/calendar";
import { getLang } from "./lib/i18n";
import { isUserActive, subscribeActivity, subscribePush } from "./lib/activity";
import { groupDeps, stampForFetch } from "./lib/dataVersions";
import {
  hydrate, hydrateCore, hydrateGroup, ALL_LAZY_GROUPS, sync, setProfileId, loadProfileForSession,
  mapConversations, mapMessages, dbCache, fetchMyPermissions, fetchNotificationsPulse, lastNotificationsPulse, rememberNotificationsPulse,
  type DbMode, type LazyGroup,
} from "./lib/backend";

export const uid = () => crypto.randomUUID();

/** Turns update()'s raw sync-error list into one clear sentence. Login-account
 *  failures (tagged "login for X: …" in backend.ts) are common and recoverable
 *  — the record itself still saved — so they're worded differently from a
 *  failure to save the record itself. Account-deletion failures (tagged
 *  "delete for X: …") get their own wording too, since — unlike every other
 *  sync error — nothing was actually saved: the account is still live on the
 *  server and the caller should reconnect to undo the optimistic local removal
 *  rather than believe the "deleted" state it's showing. */
export function describeSyncErrors(errors: string[]): string {
  if (!errors.length) return "";
  const deleteErr = errors.find((e) => e.startsWith("delete for "));
  if (deleteErr) return deleteErr.replace(/^delete for [^:]+: /, "");
  const core = errors.find((e) => !e.startsWith("login for "));
  if (core) return `Saved, but something didn't sync: ${core}`;
  const loginMsg = errors[0].replace(/^login for [^:]+: /, "");
  return `Saved — but the login account could not be created: ${loginMsg}`;
}
export const todayISO = () => new Date().toISOString().slice(0, 10);
export const fmtDate = (isoStr: string) =>
  formatCalendarDate(new Date(isoStr + (isoStr.length === 10 ? "T00:00:00" : "")), { day: true, month: "short", year: true }, getLang());
export const fmtYear = (y: { name: string; start?: string; end?: string } | null | undefined) => formatAcademicYear(y, getLang());
export const fmtShort = (isoStr: string) =>
  formatCalendarDate(new Date(isoStr + (isoStr.length === 10 ? "T00:00:00" : "")), { day: true, month: "short" }, getLang());
/** Exact date + clock time, e.g. "27 Nov 2026, 14:05". */
export const fmtStamp = (isoStr?: string | null) => {
  if (!isoStr || Number.isNaN(new Date(isoStr).getTime())) return "";
  return `${fmtDate(isoStr)}, ${new Date(isoStr).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
};
export const timeAgo = (isoStr: string) => {
  const diff = Date.now() - new Date(isoStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return days === 1 ? "yesterday" : `${days}d ago`;
};
export const fmt1 = (n: number) => {
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
};
export const ordinal = (n: number) => {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
};

/* ================= lookups ================= */
export const getYear = (db: DB, id?: string) => db.years.find((y) => y.id === id);
export const getClass = (db: DB, id?: string) => db.classes.find((c) => c.id === id);
export const getSection = (db: DB, classId?: string, sectionId?: string) =>
  getClass(db, classId)?.sections.find((s) => s.id === sectionId);
export const getSubject = (db: DB, id?: string) => db.subjects.find((s) => s.id === id);
export const getTeacher = (db: DB, id?: string) => db.teachers.find((t) => t.id === id);
export const sectionLabel = (db: DB, classId?: string, sectionId?: string) => {
  const c = getClass(db, classId);
  const s = getSection(db, classId, sectionId);
  return c && s ? `${c.name} — Section ${s.name}` : "—";
};
export const sectionShort = (db: DB, classId?: string, sectionId?: string) => {
  const c = getClass(db, classId);
  const s = getSection(db, classId, sectionId);
  return c && s ? `${c.name} · ${s.name}` : "—";
};
export const fullName = (s: Student) => [s.firstName, s.middleName, s.lastName].filter((x) => x && String(x).trim()).join(" ");
export const shortName = (s: Student) => `${s.firstName} ${s.lastName}`;
export const initials = (s: Student) => `${s.firstName[0] ?? ""}${s.lastName[0] ?? ""}`;
export const studentsOf = (db: DB, classId?: string, sectionId?: string) =>
  db.students.filter(
    (s) => s.enrollment && (!classId || s.enrollment.classId === classId) && (!sectionId || s.enrollment.sectionId === sectionId)
  );
export const teacherFor = (db: DB, yearId: string, classId: string, sectionId: string | undefined, subjectId: string) => {
  const a = db.assignments.find(
    (x) => x.yearId === yearId && x.classId === classId && x.subjectId === subjectId && (!sectionId || x.sectionId === sectionId)
  );
  return a ? getTeacher(db, a.teacherId) : undefined;
};

/* ================= domain math ================= */
export const gradeFor = (pct: number, grading: DB["grading"]) =>
  grading.find((b) => pct >= b.min && pct <= b.max) ?? { min: 0, max: 0, grade: "—", remark: "" };

/** Monday-first weekday index (0=Mon..6=Sun) of a YYYY-MM-DD date — the same
 *  indexing Settings.workingDays uses (NOT JS's Sunday-first getDay()). */
export const weekdayIndex = (iso: string) => (new Date(`${iso.slice(0, 10)}T00:00:00`).getDay() + 6) % 7;
const workingDaysOf = (db: DB) => (db.settings.workingDays?.length ? db.settings.workingDays : [0, 1, 2, 3, 4]);
/** Is this date one of the school's configured working days? */
export const isWorkingDay = (db: DB, iso: string) => workingDaysOf(db).includes(weekdayIndex(iso));
/** The given date if it is a working day, otherwise the closest earlier working day. */
export const latestWorkingDay = (db: DB, iso: string) => {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
  for (let i = 0; i < 7; i++) {
    const cur = new Date(d.getFullYear(), d.getMonth(), d.getDate() - i);
    const out = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}-${String(cur.getDate()).padStart(2, "0")}`;
    if (isWorkingDay(db, out)) return out;
  }
  return iso;
};

export const attendanceStats = (db: DB, studentId: string) => {
  let present = 0, absent = 0, late = 0, excused = 0;
  for (const r of db.attendance) {
    const m = r.marks[studentId];
    if (m === "present") present++;
    else if (m === "absent") absent++;
    else if (m === "late") late++;
    else if (m === "excused") excused++;
  }
  const total = present + absent + late + excused;
  // An excused absence is not held against the student (same rule as staff attendance).
  return { present, absent, late, excused, total, pct: total ? Math.round(((present + excused + late * 0.5) / total) * 100) : 0 };
};

export const structureWeightSum = (st: AssessmentStructure) => st.items.reduce((s, i) => s + i.weight, 0);

export interface ACalc {
  raw: Record<string, number>;
  total: number;
  pct: number;
  complete: boolean;
}

export const assessmentCalc = (db: DB, st: AssessmentStructure, studentId: string): ACalc | null => {
  const row = db.assessmentMarks[st.id]?.[studentId];
  if (!row) return null;
  let total = 0;
  let complete = true;
  const raw: Record<string, number> = {};
  for (const it of st.items) {
    const v = row[it.id];
    if (v == null) { complete = false; continue; }
    raw[it.id] = v;
    if (it.max > 0) total += (v / it.max) * it.weight;
  }
  const ws = structureWeightSum(st);
  return { raw, total: +total.toFixed(2), pct: ws > 0 ? +((total / ws) * 100).toFixed(2) : 0, complete };
};

export const structureRanks = (db: DB, st: AssessmentStructure): Record<string, number> => {
  const list = studentsOf(db, st.classId)
    .map((s) => ({ id: s.id, calc: assessmentCalc(db, st, s.id) }))
    .filter((x): x is { id: string; calc: ACalc } => x.calc != null && x.calc.complete)
    .sort((a, b) => b.calc.pct - a.calc.pct);
  const out: Record<string, number> = {};
  list.forEach((x, i) => {
    if (i > 0 && Math.round(x.calc.pct * 100) === Math.round(list[i - 1].calc.pct * 100)) out[x.id] = out[list[i - 1].id];
    else out[x.id] = i + 1;
  });
  return out;
};

/** Average percentage across all structures for a student (their "grades"). */
export const studentResults = (db: DB, student: Student) => {
  if (!student.enrollment) return [];
  return db.structures
    .filter((st) => st.yearId === student.enrollment!.yearId && st.classId === student.enrollment!.classId)
    .map((st) => ({ st, calc: assessmentCalc(db, st, student.id) }))
    .filter((x) => x.calc != null)
    .map((x) => ({ st: x.st, calc: x.calc!, subject: getSubject(db, x.st.subjectId) }));
};

export const studentAverage = (db: DB, student: Student): number | null => {
  const res = studentResults(db, student).filter((r) => r.calc.complete);
  if (!res.length) return null;
  return +(res.reduce((s, r) => s + r.calc.pct, 0) / res.length).toFixed(1);
};

export const feeStats = (db: DB, studentId: string) => {
  const items = db.fees.filter((f) => f.studentId === studentId);
  const billed = items.reduce((s, f) => s + f.amount, 0);
  const paid = items.reduce((s, f) => s + f.paid, 0);
  return { items, billed, paid, outstanding: billed - paid };
};

/** The most recent still-pending bank-transfer request against a fee item, if any. */
export const pendingRequestFor = (db: DB, feeItemId: string) =>
  db.paymentRequests.find((r) => r.feeItemId === feeItemId && r.status === "pending");

/* ================= mark submission workflow ================= */
export const submissionFor = (db: DB, structureId: string) =>
  db.submissions.find((s) => s.structureId === structureId);

export const submissionStatus = (db: DB, structureId: string): "draft" | "submitted" | "approved" | "published" | "returned" =>
  submissionFor(db, structureId)?.status ?? "draft";

/** True once an assessment's marks are published — the only state students/families may see. */
export const isPublished = (db: DB, structureId: string) => submissionStatus(db, structureId) === "published";

/* =========================================================================
   AUTHORIZATION LAYER — pure functions. Every UI decision and every data
   query goes through these, so access control exists underneath the UI.
   ========================================================================= */

export const getUser = (db: DB, id: string | null) => db.users.find((u) => u.id === id) ?? null;

/** Teacher → class/section pairs they teach (from central assignments). */
export const teacherPairs = (db: DB, user: User | null) => {
  if (!user || user.role !== "teacher" || !user.teacherId) return [] as { classId: string; sectionId: string; subjectIds: string[] }[];
  const map = new Map<string, { classId: string; sectionId: string; subjectIds: string[] }>();
  for (const a of db.assignments) {
    if (a.teacherId !== user.teacherId) continue;
    const key = `${a.classId}|${a.sectionId}`;
    if (!map.has(key)) map.set(key, { classId: a.classId, sectionId: a.sectionId, subjectIds: [] });
    map.get(key)!.subjectIds.push(a.subjectId);
  }
  return [...map.values()];
};

export const teacherClassIds = (db: DB, user: User | null) => [...new Set(teacherPairs(db, user).map((p) => p.classId))];

/** Teacher → the exact student ids they may access. */
export const teacherStudentIds = (db: DB, user: User | null): Set<string> => {
  const pairs = teacherPairs(db, user);
  return new Set(
    db.students
      .filter((s) => s.enrollment && pairs.some((p) => p.classId === s.enrollment!.classId && p.sectionId === s.enrollment!.sectionId))
      .map((s) => s.id)
  );
};

/** Student → their record. */
export const studentOf = (db: DB, user: User | null) =>
  user && user.role === "student" && user.studentId ? db.students.find((s) => s.id === user.studentId) ?? null : null;

/** Guardian → their children's records. */
export const childrenOf = (db: DB, user: User | null): Student[] =>
  user && user.role === "guardian" ? db.students.filter((s) => (user.childrenIds ?? []).includes(s.id)) : [];

/** Student → their linked guardian account (if any). */
export const guardianOfStudent = (db: DB, studentId: string) =>
  db.users.find((u) => u.role === "guardian" && (u.childrenIds ?? []).includes(studentId)) ?? null;

/** Teachers of a student's current class-section. */
export const teachersOfStudent = (db: DB, student: Student) => {
  if (!student.enrollment) return [];
  const seen = new Map<string, { teacherId: string; subjectIds: string[] }>();
  for (const a of db.assignments) {
    if (a.yearId !== student.enrollment.yearId || a.classId !== student.enrollment.classId || a.sectionId !== student.enrollment.sectionId) continue;
    if (!seen.has(a.teacherId)) seen.set(a.teacherId, { teacherId: a.teacherId, subjectIds: [] });
    seen.get(a.teacherId)!.subjectIds.push(a.subjectId);
  }
  return [...seen.values()].map((v) => ({ teacher: getTeacher(db, v.teacherId)!, subjectIds: v.subjectIds }));
};

/** ENTITY-LEVEL CHECK: may this user open this student's record? */
export const canSeeStudent = (db: DB, user: User | null, studentId: string): boolean => {
  if (!user) return false;
  if (user.role === "admin") return true;
  if (user.role === "teacher") return teacherStudentIds(db, user).has(studentId);
  if (user.role === "student") return user.studentId === studentId;
  if (user.role === "guardian") return (user.childrenIds ?? []).includes(studentId);
  return false;
};

/* -------- communication: audiences resolved through relationships -------- */
export const audienceContainsUser = (db: DB, user: User | null, aud: Audience): boolean => {
  if (!user) return false;
  switch (aud.kind) {
    case "everyone":
      return true;
    case "teachers":
      return user.role === "teacher" || user.role === "admin";
    case "students":
      return user.role === "student";
    case "guardians":
      return user.role === "guardian";
    case "section-students": {
      if (user.role !== "student" || !user.studentId) return user.role === "admin";
      const s = db.students.find((x) => x.id === user.studentId);
      return !!s?.enrollment && s.enrollment.classId === aud.classId && s.enrollment.sectionId === aud.sectionId;
    }
    case "section-guardians": {
      if (user.role !== "guardian") return user.role === "admin";
      return childrenOf(db, user).some(
        (c) => c.enrollment?.classId === aud.classId && c.enrollment?.sectionId === aud.sectionId
      );
    }
  }
};

export const audienceLabel = (db: DB, aud: Audience) => {
  switch (aud.kind) {
    case "everyone": return "Everyone";
    case "teachers": return "All teachers";
    case "students": return "All students";
    case "guardians": return "All guardians";
    case "section-students": return `${sectionShort(db, aud.classId, aud.sectionId)} — students`;
    case "section-guardians": return `${sectionShort(db, aud.classId, aud.sectionId)} — guardians`;
  }
};

export const audienceSize = (db: DB, aud: Audience): number => {
  switch (aud.kind) {
    case "everyone": return db.users.filter((u) => u.status === "active").length;
    case "teachers": return db.users.filter((u) => u.role === "teacher" && u.status === "active").length;
    case "students": return db.users.filter((u) => u.role === "student" && u.status === "active").length;
    case "guardians": return db.users.filter((u) => u.role === "guardian" && u.status === "active").length;
    case "section-students": return studentsOf(db, aud.classId, aud.sectionId).length;
    case "section-guardians":
      return new Set(studentsOf(db, aud.classId, aud.sectionId).flatMap((s) => db.users.filter((u) => u.role === "guardian" && (u.childrenIds ?? []).includes(s.id)).map((u) => u.id))).size;
  }
};

/** Where each role lands after signing in. */
export const homePathFor = (role: Role) => `/${role}/dashboard`;

/* ================= provider ================= */
export interface Toast {
  id: number;
  msg: string;
  tone: "ok" | "warn";
}

interface Ctx {
  db: DB;
  /** Applies fn to a draft, commits it, and (in live mode) syncs to Supabase.
   *  Returns the sync errors, if any — empty in local mode or when everything
   *  landed. Most callers can ignore the return value; callers doing
   *  something the person must know actually persisted (e.g. creating a
   *  login) should await it and check. */
  update: (fn: (d: DB) => void) => Promise<string[]>;
  yearId: string;
  setYear: (id: string) => void;
  sessionUserId: string | null;
  currentUser: User | null;
  login: (username: string, password: string, code?: string) => Promise<{ ok: boolean; error?: string; user?: User; mfaRequired?: boolean }>;
  logout: () => void;
  toast: (msg: string, tone?: "ok" | "warn") => void;
  ui: { toast: Toast | null };
  dismissToast: () => void;
  ready: boolean;
  /** live = real Supabase data · local = in-memory seed · off = client unconfigured */
  mode: DbMode;
  /** True when the project is reachable but the migrations haven't been applied yet. */
  schemaMissing: boolean;
  /** Re-probe the database and re-hydrate (after migrations are applied). */
  reconnect: () => Promise<DbMode | "missing" | "error">;
  sessionChecked: boolean;
  /** True once this feature's tables have been fetched this session (or the
   *  app isn't in live mode, where everything is already in memory). Pages
   *  can use this to show a loading state instead of trusting an empty
   *  array as "no records". */
  isGroupLoaded: (group: LazyGroup) => boolean;
  /** Fetches one feature's tables on demand, once per session, the first
   *  time a page that needs them mounts. Safe to call every render — it's a
   *  no-op once loaded or while already in flight. */
  ensureGroup: (group: LazyGroup) => void;
  refreshGroup: (group: LazyGroup) => void;
  /** Ids of users with a live Supabase Realtime presence in this session —
   *  i.e. currently have the app open. Used for Telegram-style "online"
   *  indicators in Messages. Empty outside live mode. */
  onlineUserIds: Set<string>;
}

const AppCtx = createContext<Ctx | null>(null);

/** Which DB fields each lazy group owns — mirrors the switch in
 *  hydrateGroup() (backend.ts) and the fields it zeroes out on every core
 *  hydrate. Used by mergeFreshCore() below. */
const GROUP_FIELDS: Record<LazyGroup, (keyof DB)[]> = {
  academics: ["structures", "assessmentMarks", "submissions", "grading"],
  attendance: ["attendance"],
  fees: ["fees", "paymentRequests"],
  homework: ["homework"],
  timetable: ["timetable"],
  announcements: ["announcements"],
  messaging: ["conversations", "messages"],
  notifications: ["notifications"],
  events: ["events"],
  audit: ["audit"],
  reports: ["reports"],
  people: ["users", "students"],
};

/**
 * hydrateCore() always comes back with every lazy-group field forced empty
 * (see backend.ts) — it has no way to know which groups this tab has
 * already fetched. Blindly `setDb(core)`-ing that over the live db used to
 * wipe out any group a page had already loaded (via ensureGroup, straight
 * off the wire or instant-painted from its own cache) the moment the core
 * hydrate landed — a visible "data shows, then disappears a beat later" on
 * every refresh of a page like Attendance/Fees/Messages. This restores the
 * already-loaded groups' fields from the current db before the fresh core
 * replaces everything else, so a group only ever goes empty because
 * hydrateGroup() itself said so, never as a side-effect of the core
 * refresh racing past it.
 */
/**
 * Paged lists (students, users, rosters…) and single student records live in
 * React Query's own cache, separate from this store. Writes that go through
 * update() / reconnect() don't know about it, so without this a saved student
 * keeps showing its old data (or is missing from the list) until the cache
 * happens to go stale. Marking these keys stale refetches the ones on screen.
 */
const PEOPLE_QUERY_KEYS = ["students", "student", "users", "fee-students", "register", "marksheet", "attendance-summary"];
function invalidatePeopleQueries() {
  for (const k of PEOPLE_QUERY_KEYS) void queryClient.invalidateQueries({ queryKey: [k] });
}

function mergeFreshCore(core: DB, current: DB, loaded: Set<LazyGroup>): DB {
  const merged: DB = { ...core };
  for (const group of loaded) {
    for (const field of GROUP_FIELDS[group]) {
      (merged as any)[field] = (current as any)[field];
    }
  }
  return merged;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [db, setDb] = useState<DB>(() => buildSeed());
  const [ready, setReady] = useState(false);
  const [mode, setMode] = useState<DbMode>("off");
  const [schemaMissing, setSchemaMissing] = useState(false);
  const [sessionUserId, setSessionUserId] = useState<string | null>(null);
  // Mirrors sessionUserId for the background hydrateCore() kicked off by
  // login() below — that promise resolves after login() has already
  // returned, so it needs a way to check "is this still the active session"
  // that isn't a stale closure over the sessionUserId state at call time.
  const sessionUserIdRef = useRef<string | null>(null);
  // False until the initial supabase.auth.getSession() call resolves. Routes
  // that redirect-to-login on "no currentUser" must wait for this instead of
  // reading a not-yet-checked session as "signed out".
  const [sessionChecked, setSessionChecked] = useState(false);
  const [yearId, setYearId] = useState("");
  const [toastState, setToastState] = useState<Toast | null>(null);
  const dbRef = useRef(db);
  const applySessionUserId = (id: string | null) => { sessionUserIdRef.current = id; setSessionUserId(id); };
  // Which feature groups this session has actually fetched — tracked with
  // both a ref (so ensureGroup can check synchronously and never double-fire
  // for two components that mount in the same tick) and state (so isGroupLoaded
  // reads trigger a re-render once a fetch lands).
  const loadedGroupsRef = useRef<Set<LazyGroup>>(new Set());
  const loadingGroupsRef = useRef<Set<LazyGroup>>(new Set());

  // Monotonically increasing write epochs prevent a background hydration
  // request that started before a mutation from overwriting the optimistic
  // state with an older server snapshot after the mutation has already saved.
  // A pending refresh is queued when such a stale request is detected.
  const writeEpochRef = useRef<Record<string, number>>({});
  const pendingRefreshRef = useRef<Set<LazyGroup>>(new Set());

  const changedLazyGroups = (before: DB, after: DB): LazyGroup[] => {
    const changed: LazyGroup[] = [];
    for (const group of ALL_LAZY_GROUPS) {
      const fields = GROUP_FIELDS[group];
      if (fields.some((field) => JSON.stringify((before as any)[field]) !== JSON.stringify((after as any)[field]))) {
        changed.push(group);
      }
    }
    return changed;
  };

  const bumpWriteEpochs = (groups: LazyGroup[]) => {
    for (const group of groups) {
      writeEpochRef.current[group] = (writeEpochRef.current[group] ?? 0) + 1;
    }
  };
  const [loadedGroupsTick, setLoadedGroupsTick] = useState(0);

  /* Boot: every load re-confirms against Supabase — never a fake seed
   * standing in as if it were real data. The one exception is dbCache
   * (see backend.ts): a per-tab, per-user instant-repaint of the last
   * confirmed snapshot, painted while this same hydrateCore() call is
   * still in flight underneath it and overwritten the moment it resolves.
   * Without any cached snapshot, the spinner stays up until hydrateCore()
   * actually resolves against the live database, exactly as before. */
  useEffect(() => {
    let mounted = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    // Set inside the session-check branch below and read again once
    // hydrateCore() resolves, so a retry pass (isRetry=true, which skips
    // that branch) still knows who to write the refreshed cache back for.
    let uidForCache: string | null = null;

    // Load the public school identity before authentication so the getting/login
    // screen uses the same name, motto, and active logo configured by the admin.
    void apiPublicSchoolBranding().then((branding) => {
      if (!mounted || !branding) return;
      const current = dbRef.current;
      const next: DB = {
        ...current,
        settings: {
          ...current.settings,
          schoolName: branding.schoolName,
          motto: branding.motto,
          publicLogoKey: branding.logoKey,
          publicLogoUrl: branding.logoUrl,
        },
      };
      dbRef.current = next;
      setDb(next);
      document.title = branding.schoolName.trim() || "MATIF Mati Academy";
    });

    const attempt = async (isRetry: boolean) => {
      if (!isRetry && isSupabaseConfigured && supabase) {
        const { data } = await supabase.auth.getSession();
        const uid = data?.session?.user?.id ?? null;
        uidForCache = uid;
        if (uid) {
          applySessionUserId(uid); setProfileId(uid);

          // Instant paint: if this exact user already has a confirmed
          // snapshot from earlier in this tab, show it right away instead
          // of a blank spinner. hydrateCore() below still runs regardless
          // and overwrites this the moment it lands — usually well under a
          // second later — so this never risks the person acting on data
          // that doesn't get reconciled.
          const cached = dbCache.readCache<DB>(dbCache.cacheKey(uid, "core"));
          if (cached && Array.isArray(cached.students) && Array.isArray(cached.years)) {
            dbRef.current = cached;
            setDb(cached);
            setMode("live");
            setYearId(cached.years.find((y) => y.active)?.id ?? cached.years[0]?.id ?? "");
            setReady(true);
          }
        }
        supabase.auth.onAuthStateChange((_evt, session) => {
          const id = session?.user?.id ?? null;
          applySessionUserId(id);
          setProfileId(id);
        });
      }
      if (!isRetry) setSessionChecked(true);

      // hydrateCore() only pulls the small reference data (school structure,
      // people, permissions) — a dozen tables instead of all 33 — so first
      // paint no longer waits on messages/attendance/fees/marks/etc. Those
      // load lazily via ensureGroup() the moment a page that needs them
      // mounts.
      const { db: core, mode: m, schemaMissing: missing, transientError } = await hydrateCore();
      if (!mounted) return;

      if (transientError) {
        // The probe itself failed (network blip, timeout) — this is NOT
        // "schema missing" or "not configured". If we're already live this
        // session, leave mode/db exactly as they are (don't kick the person
        // to a fake local-demo state) and quietly retry once shortly after.
        if (modeRef.current === "live") {
          if (!isRetry) retryTimer = setTimeout(() => { attempt(true); }, 4000);
          return;
        }
        setMode("off");
        setSchemaMissing(false);
        setReady(true);
        return;
      }

      const mergedCoreBase = mergeFreshCore(core, dbRef.current, loadedGroupsRef.current);
      const publicSettings = dbRef.current.settings;
      const mergedCore: DB = {
        ...mergedCoreBase,
        settings: {
          ...mergedCoreBase.settings,
          ...(publicSettings.schoolName.trim() && !mergedCoreBase.settings.schoolName.trim() ? { schoolName: publicSettings.schoolName } : {}),
          ...(publicSettings.motto.trim() && !mergedCoreBase.settings.motto.trim() ? { motto: publicSettings.motto } : {}),
          ...(publicSettings.publicLogoKey ? { publicLogoKey: publicSettings.publicLogoKey, publicLogoUrl: publicSettings.publicLogoUrl } : {}),
        },
      };
      dbRef.current = mergedCore;
      setDb(mergedCore);
      setMode(m);
      setSchemaMissing(missing);
      setYearId(mergedCore.years.find((y) => y.active)?.id ?? mergedCore.years[0]?.id ?? "");
      setReady(true);
      if (m === "live" && uidForCache) dbCache.writeCache(dbCache.cacheKey(uidForCache, "core"), core);
    };

    attempt(false);
    return () => { mounted = false; if (retryTimer) clearTimeout(retryTimer); };
  }, []);

  /** Re-probe and re-hydrate — used by the setup console after migrations land. */
  const reconnect = async (): Promise<DbMode | "missing" | "error"> => {
    const wasLive = modeRef.current === "live";
    const loadedBefore = new Set(loadedGroupsRef.current);
    const { db: loaded, mode: m, schemaMissing: missing, transientError } = await hydrateCore(undefined, { fresh: true });
    if (transientError) return "error"; // nothing was cleared up front, so there is nothing to restore
    const nextYear = loaded.years.find((y) => y.active)?.id ?? loaded.years[0]?.id ?? "";

    if (wasLive && m === "live") {
      // Same live session (e.g. right after saving a student or creating a login).
      // hydrateCore() hands back every lazy-group field EMPTY, so replacing the db
      // outright wiped students/users/etc. and marked them "not loaded" — but the
      // page that was already open only requests its groups when it first mounts,
      // so it sat on its skeleton until a hard refresh. Instead keep what is on
      // screen, swap in the fresh core, and re-read each loaded group in place.
      const merged = mergeFreshCore(loaded, dbRef.current, loadedBefore);
      dbRef.current = merged;
      yearIdRef.current = nextYear;
      setDb(merged);
      setMode(m);
      setSchemaMissing(missing);
      setYearId(nextYear);
      invalidatePeopleQueries();

      // The student / user lists are exactly what callers just changed (saved,
      // created, deleted), so wait for them: when reconnect() resolves they are
      // fresh and a deleted record is really gone, not just hidden by a cache.
      if (loadedBefore.has("people")) {
        try {
          const partial = await hydrateGroup("people", dbRef.current, nextYear);
          const fresh: DB = { ...dbRef.current, ...partial };
          dbRef.current = fresh;
          setDb(fresh);
        } catch (e) {
          console.warn("[store] could not refresh people after reconnect:", e);
        }
      }
      // Other groups a student change can touch (attendance, fees, marks…) are
      // refreshed in the background. Groups that already poll themselves are
      // skipped — every group is one request against a per-minute limit, so
      // re-reading everything visited this session after each save could trip it.
      for (const g of loadedBefore) {
        if (g === "people" || g === "messaging" || g === "notifications" || g === "announcements") continue;
        refreshGroup(g);
      }
      return missing ? "missing" : m;
    }

    // Mode changed (first connect, setup finished, or the connection dropped):
    // start clean, as before.
    loadedGroupsRef.current = new Set();
    loadingGroupsRef.current = new Set();
    dbRef.current = loaded;
    setDb(loaded);
    setMode(m);
    setSchemaMissing(missing);
    setYearId(nextYear);
    if (m !== "live") { applySessionUserId(null); setProfileId(null); }
    return missing ? "missing" : m;
  };

  /** True once `group`'s tables have been fetched this session — always
   *  true outside live mode, since local/off already hold everything in
   *  memory. Depends on loadedGroupsTick so components re-render once a
   *  fetch this hook kicked off actually lands. */
  const isGroupLoaded = (group: LazyGroup): boolean => {
    void loadedGroupsTick;
    return modeRef.current !== "live" || loadedGroupsRef.current.has(group);
  };

  /** Fetches one feature group's tables on demand. No-op outside live mode
   *  (already fully in memory) and no-op once loaded or already in flight,
   *  so it's safe for every page to call unconditionally on mount. */
  const refreshGroup = useCallback((group: LazyGroup) => {
    if (modeRef.current !== "live") return;
    if (loadingGroupsRef.current.has(group)) {
      pendingRefreshRef.current.add(group);
      return;
    }

    loadingGroupsRef.current.add(group);
    const requestEpoch = writeEpochRef.current[group] ?? 0;
    const requestYear = yearIdRef.current || undefined;
    const stamp = stampForFetch(groupDeps(group));

    hydrateGroup(group, dbRef.current, requestYear)
      .then((partial) => {
        const currentEpoch = writeEpochRef.current[group] ?? 0;
        // A write started while this request was in flight. Its response is
        // therefore not authoritative and must never replace newer local
        // state. Queue a fresh fetch after the write settles.
        if (currentEpoch !== requestEpoch || requestYear !== (yearIdRef.current || undefined)) {
          pendingRefreshRef.current.add(group);
          return;
        }
        const merged: DB = { ...dbRef.current, ...partial };
        dbRef.current = merged;
        setDb(merged);
        if (sessionUserId && group !== "people") dbCache.writeGroupCache(sessionUserId, group, partial, stamp, requestYear ?? "");
      })
      .catch((e) => console.warn(`[store] realtime refresh failed for ${group}:`, e))
      .finally(() => {
        loadingGroupsRef.current.delete(group);
        if (pendingRefreshRef.current.has(group)) {
          pendingRefreshRef.current.delete(group);
          queueMicrotask(() => refreshGroup(group));
        }
      });
  }, [sessionUserId]);

  const ensureGroup = (group: LazyGroup) => {
    if (modeRef.current !== "live") return;
    if (loadedGroupsRef.current.has(group) || loadingGroupsRef.current.has(group)) return;
    loadingGroupsRef.current.add(group);

    // Same instant-paint trick as the core boot cache: if this group was
    // already fetched for this exact user earlier in this tab, show it
    // immediately while the real fetch below confirms/reconciles it.
    const year = yearIdRef.current || "";
    if (sessionUserId && group !== "people") {
      const cached = dbCache.readGroupCache<Partial<DB>>(sessionUserId, group);
      if (cached && (!cached.entry || cached.entry.year === year)) {
        dbRef.current = { ...dbRef.current, ...cached.data };
        setDb(dbRef.current);
        // The session this page load just fetched reported the same data
        // versions this copy was downloaded under: nothing behind it has
        // changed, so there is nothing to fetch (0134).
        if (dbCache.groupCacheIsCurrent(group, cached.entry, year)) {
          if (group === "notifications" && cached.entry?.pulse) rememberNotificationsPulse(year || undefined, cached.entry.pulse);
          loadingGroupsRef.current.delete(group);
          loadedGroupsRef.current.add(group);
          setLoadedGroupsTick((t) => t + 1);
          return;
        }
      }
    }

    const stamp = stampForFetch(groupDeps(group));
    hydrateGroup(group, dbRef.current, year || undefined)
      .then((partial) => {
        const merged: DB = { ...dbRef.current, ...partial };
        dbRef.current = merged;
        setDb(merged);
        if (sessionUserId && group !== "people") dbCache.writeGroupCache(sessionUserId, group, partial, stamp, year);
      })
      .catch((e) => console.warn(`[store] failed to load ${group}:`, e))
      .finally(() => {
        loadingGroupsRef.current.delete(group);
        loadedGroupsRef.current.add(group);
        setLoadedGroupsTick((t) => t + 1);
      });
  };

  /**
   * Switches which academic year the app is viewing. The "Academic year"
   * dropdown (Layout.tsx, academics.tsx) has called this since before this
   * change; until 0035/0036 it was effectively cosmetic — the underlying
   * data was already fetched for every year at once, so picking a
   * different one just filtered an in-memory array. 0035 scoped those
   * fetches to a single year for the (very real) bandwidth/growth reasons
   * documented there, which made this the one thing that had to start
   * actually doing something: request that year's data for real.
   *
   * Re-fetches core (teacher_assignments is year-scoped) via the same
   * mergeFreshCore() boot uses, so it doesn't blank out groups a page
   * already loaded — then re-fetches those already-loaded groups too, for
   * the new year, so a page that's open right now updates immediately
   * instead of only on next navigation.
   */
  const setYear = async (id: string) => {
    const changed = id !== yearIdRef.current;
    yearIdRef.current = id;
    setYearId(id);
    if (!changed || modeRef.current !== "live") return;

    // A year switch is a hard data boundary. Never leave last year's lazy
    // data visible while the new year's requests are in flight. The pages
    // using useLazyGroups() will re-run for the new year and refill these
    // groups from Supabase.
    const staleGroups = Array.from(loadedGroupsRef.current);
    loadedGroupsRef.current = new Set();
    loadingGroupsRef.current = new Set();
    let cleared = { ...dbRef.current };
    for (const group of staleGroups) {
      for (const field of GROUP_FIELDS[group]) {
        (cleared as any)[field] = field === "assessmentMarks" ? {} : [];
      }
    }
    dbRef.current = cleared;
    setDb(cleared);
    setLoadedGroupsTick((t) => t + 1);

    const { db: core } = await hydrateCore(id);
    // The user may have switched again while the core request was in flight.
    if (yearIdRef.current !== id) return;
    dbRef.current = core;
    setDb(core);
    setLoadedGroupsTick((t) => t + 1);

  };

  const currentUser = useMemo(() => {
    const u = getUser(db, sessionUserId);
    if (!u || u.status !== "active") return null;
    return u;
  }, [db, sessionUserId]);

  /* ================= realtime: messages, conversations, presence =================
   * Keeps Messages Telegram-like: a new message from the other side appears
   * the instant it's written (no refetch), a read receipt flips the
   * sender's ticks live, a brand-new conversation someone starts with me
   * shows up in the inbox on its own, and an "online" dot reflects who
   * currently has the app open. RLS still decides what each connected
   * session actually receives — see 0013_enable_realtime_messaging.sql. */
  const [onlineUserIds, setOnlineUserIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    // ---------------------------------------------------------------------
    // REALTIME IS OFF WHILE THE APP IS ON THE SERVER API.
    //
    // Supabase Realtime is a direct WebSocket from the browser to the
    // project, authenticated with a token the browser holds. The whole point
    // of the API migration is that the browser holds no such token and has no
    // route to the project — so this subscription cannot work as written, and
    // the honest thing is to turn it off rather than leave a socket that
    // silently never connects.
    //
    // What replaces it, in order of effort:
    //   1. Polling. `useMessages()` / `useConversations()` in src/lib/api.ts
    //      accept React Query's `refetchInterval`. A 5s poll on the open
    //      thread is a two-line change and is genuinely fine for a school.
    //   2. Server-sent events. Add `api/messages/stream.ts` holding a
    //      server-side Supabase subscription and relaying it to the browser
    //      over SSE. Keeps the credential server-side; one connection per
    //      user. This is the right answer if live chat matters.
    //
    // Presence (the "online" dot) has no equivalent without one of the above,
    // so it reports nobody rather than reporting wrongly.
    // ---------------------------------------------------------------------
    setOnlineUserIds(new Set());
    return;

    // eslint-disable-next-line no-unreachable
    if (mode !== "live" || !supabase || !sessionUserId) {
      setOnlineUserIds(new Set());
      return;
    }
    const client = supabase as any;
    const channel = client.channel("school-realtime", { config: { presence: { key: sessionUserId } } });

    const mergeMessage = (row: any, isUpdate: boolean) => {
      const msg = mapMessages([row])[0];
      const cur = dbRef.current;
      if (!cur.conversations.some((c) => c.id === msg.conversationId)) return; // not (yet) a conversation of mine
      const exists = cur.messages.some((m) => m.id === msg.id);
      if (!isUpdate && exists) return; // our own optimistic send already added it
      if (isUpdate && !exists) return;
      const next: DB = { ...cur, messages: exists ? cur.messages.map((m) => (m.id === msg.id ? msg : m)) : [...cur.messages, msg] };
      dbRef.current = next;
      setDb(next);
    };

    channel
      .on("presence", { event: "sync" }, () => {
        setOnlineUserIds(new Set(Object.keys(channel.presenceState())));
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, (payload: any) => mergeMessage(payload.new, false))
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "messages" }, (payload: any) => mergeMessage(payload.new, true))
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "conversation_participants", filter: `profile_id=eq.${sessionUserId}` },
        async (payload: any) => {
          const conversationId = (payload.new as any).conversation_id as string;
          if (dbRef.current.conversations.some((c) => c.id === conversationId)) return;
          const [{ data: convRow }, { data: partRows }] = await Promise.all([
            client.from("conversations").select("*").eq("id", conversationId).maybeSingle(),
            client.from("conversation_participants").select("*").eq("conversation_id", conversationId),
          ]);
          if (!convRow) return;
          const conv = mapConversations([convRow], partRows ?? [])[0];
          const cur = dbRef.current;
          if (cur.conversations.some((c) => c.id === conv.id)) return;
          const next: DB = { ...cur, conversations: [conv, ...cur.conversations] };
          dbRef.current = next;
          setDb(next);
        }
      )
      .subscribe((status: string) => {
        if (status === "SUBSCRIBED") channel.track({ online_at: new Date().toISOString() });
      });

    return () => { client.removeChannel(channel); };
  }, [mode, sessionUserId]);

  // Session points at a profile RLS didn't include in the hydrated set → pull it in.
  useEffect(() => {
    if (!ready || !sessionUserId || getUser(db, sessionUserId)) return;
    let cancelled = false;
    loadProfileForSession(sessionUserId).then((p) => {
      if (cancelled || !p) return;
      update((d) => { d.users = [...d.users.filter((u) => u.id !== p.id), p]; });
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, sessionUserId, db]);

  /**
   * Keeps the signed-in user's OWN permission set in sync with whatever an
   * admin most recently saved on RolesPage — that page's own copy claims
   * "permissions apply immediately" / a disabled role's users "lose access
   * immediately", but role_defs is only ever loaded once, at boot (as part
   * of core). Without this, that claim was only true for the editing
   * admin's own tab (via the normal optimistic update()); everyone else
   * kept operating on whatever permission set they'd had since they opened
   * the app, until they happened to reload the page.
   *
   * A full core re-hydrate would work too but is overkill for "did my
   * permissions change" — my_permissions() is a few bytes back for exactly
   * that question, so this polls it: once when the tab regains focus (the
   * common case — someone gets told "try again now" and switches back to
   * an already-open tab) and every few minutes as a backstop for a tab
   * that's never lost focus. Patches only the current user's own role_def
   * in place; if that role turns out to be shared with other signed-in
   * users, each of their own tabs does the same check independently.
   */
  useEffect(() => {
    // Note: only gate on sessionUserId, not modeRef.current — mode only
    // flips to "live" after hydrateCore() resolves, which happens *after*
    // sessionUserId is already set during boot. Gating effect setup itself
    // on mode here would mean this effect fires once, while mode is still
    // whatever it starts as, sees "not live", and returns — registering
    // neither listener for the rest of the session, since sessionUserId
    // won't change again after login. syncPermissions() below re-checks
    // mode itself, at the moment it actually runs, which is what matters.
    if (!sessionUserId) return;

    const syncPermissions = async () => {
      if (modeRef.current !== "live") return;
      let fresh = await fetchMyPermissions();
      if (!fresh) return;
      if (fresh.length === 0) {
        // Empty = disabled role OR a transient failure. Re-check once before
        // stripping someone's access mid-task; a second empty answer is real.
        await new Promise((r) => setTimeout(r, 1500));
        fresh = await fetchMyPermissions();
        if (!fresh) return;
      }
      const cur = dbRef.current;
      const me = getUser(cur, sessionUserId);
      if (!me) return;
      const i = cur.roles.findIndex((r) => r.id === me.roleId);
      if (i < 0) return;
      // Wildcard (Super Admin) roles are never rewritten into a flat list.
      if (cur.roles[i].permissions.includes("*") || cur.roles[i].id === "superadmin") {
        if (fresh.length > 0) return;
      }
      if (fresh.includes("*")) fresh = ["*"];
      const before = cur.roles[i].permissions;
      const same = before.length === fresh.length && new Set(before).size === new Set(fresh).size
        && before.every((p) => fresh.includes(p));
      if (same) return;
      const roles = [...cur.roles];
      roles[i] = { ...roles[i], permissions: fresh };
      const next: DB = { ...cur, roles };
      dbRef.current = next;
      setDb(next);
      toast("Your permissions were just updated.");
    };

    // At most once every 5 minutes: switching tabs back and forth used to
    // re-ask on every single focus. A reload always picks up the latest set.
    let lastSync = Date.now(); // boot just loaded permissions with the bootstrap
    const onFocus = () => {
      if (Date.now() - lastSync < 5 * 60_000) return;
      lastSync = Date.now();
      void syncPermissions();
    };
    window.addEventListener("focus", onFocus);
    return () => { window.removeEventListener("focus", onFocus); };
  }, [sessionUserId]);

  const modeRef = useRef(mode);
  modeRef.current = mode;

  useEffect(() => {
    if (!sessionUserId || mode !== "live") return;
    void syncGrantedDevicePush(sessionUserId).catch((error) => {
      console.warn("[push] background registration failed:", error);
    });
  }, [sessionUserId, mode]);
  const yearIdRef = useRef(yearId);
  yearIdRef.current = yearId;

  const update = (fn: (d: DB) => void): Promise<string[]> => {
    // No offline/local write path: if Supabase isn't live, refuse rather than
    // mutate in-memory state that would only look saved.
    if (modeRef.current !== "live") return Promise.resolve(["Not connected to Supabase — nothing was saved."]);
    const prev = dbRef.current;
    const draft = structuredClone(prev);
    fn(draft);

    // Mark changed feature groups BEFORE the write begins. Any poll/hydration
    // already in flight that returns after this point is stale by definition.
    const writeGroups = changedLazyGroups(prev, draft);
    bumpWriteEpochs(writeGroups);

    dbRef.current = draft;
    setDb(draft);
    return sync(prev, draft).then(async (errors) => {
      // Invalidate every pre-write refresh again at the moment the server
      // write has settled. This also catches refreshes that started after the
      // optimistic update but before the RPC finished.
      bumpWriteEpochs(writeGroups);

      if (errors.length) {
        // The optimistic draft may not match what actually landed on the
        // server — pull the authoritative state back down rather than let
        // the UI keep showing a change that didn't really save. Without
        // this, a failed write (e.g. a rejected new user) leaves a
        // permanent "ghost" record in local state for the rest of the
        // session — one with a placeholder id that was never swapped for
        // a real one — which then breaks unrelated features later (e.g. a
        // notification recipient list built from that ghost user).
        const recovered = await hydrate();
        if (recovered.transientError) {
          // The re-fetch itself failed (network blip) — don't stomp real
          // local state with the fake seed; just report the sync error.
          console.warn("[store] recovery hydrate() failed transiently; keeping current state");
        } else {
          dbRef.current = recovered.db;
          setDb(recovered.db);
          // hydrate() (unlike hydrateCore()) pulls every table, so everything
          // is now genuinely fresh — mark every lazy group loaded rather than
          // let an already-mounted page's ensureGroup() immediately refetch
          // and briefly stomp this recovered state with a slower request.
          loadedGroupsRef.current = new Set(ALL_LAZY_GROUPS);
          setLoadedGroupsTick((t) => t + 1);
        }
      } else {
        // Re-read just the groups affected by this successful mutation so the
        // UI confirms the server state immediately, rather than waiting for
        // the next polling tick. If an older request is still in flight, the
        // pending-refresh mechanism above will run the fresh request after it.
        for (const group of writeGroups) refreshGroup(group);
        if (Array.from(writeGroups).includes("people")) invalidatePeopleQueries();
      }
      return errors;
    }); // PostgreSQL; RLS decides what lands
  };

  const login = async (username: string, password: string, code?: string): Promise<{ ok: boolean; error?: string; user?: User; mfaRequired?: boolean }> => {
    // No offline/local auth path: sign-in always goes through Supabase Auth.
    if (mode !== "live" || !supabase) {
      return { ok: false, error: "Not connected to Supabase yet — finish setup above, then try again." };
    }
    const { data, error } = await supabase.auth.signInWithPassword({ email: usernameToEmail(username), password, code });
    if (error?.code === "mfa_required") return { ok: false, mfaRequired: true };
    if (error || !data.user) return { ok: false, error: error?.message === "Invalid login credentials" ? "Incorrect username or password." : error?.message ?? "Sign-in failed." };
    const id = data.user.id;
    applySessionUserId(id);
    setProfileId(id);

    // Drop every lazy-loaded group so pages that already mounted before this
    // sign-in (or belonged to a previous session) fetch that data fresh
    // under the new account instead of showing stale/wrong-user content.
    loadedGroupsRef.current = new Set();
    loadingGroupsRef.current = new Set();

    // Instant paint from this user's last confirmed snapshot on this device,
    // if any — same pattern as the boot-time instant-paint above — so the
    // dashboard they land on doesn't flash zeroed-out data while the fresh
    // hydrateCore() below is still in flight.
    const cachedCore = dbCache.readCache<DB>(dbCache.cacheKey(id, "core"));
    if (cachedCore && Array.isArray(cachedCore.students) && Array.isArray(cachedCore.years)) {
      dbRef.current = cachedCore;
      setDb(cachedCore);
      setMode("live");
      setYearId(cachedCore.years.find((y) => y.active)?.id ?? cachedCore.years[0]?.id ?? "");
    }

    // Resolving *who* just signed in only needs their own profile row — a
    // single indexed lookup — not the ~14-table (or bootstrap-RPC) core
    // hydrate. Fetching that in full before letting the person past the
    // login button is what was making sign-in feel slow; it now runs in the
    // background below instead, same as any other lazy group, and the
    // dashboard reflows onto it a moment later.
    let profile = getUser(dbRef.current, id) ?? (await loadProfileForSession(id));
    if (profile && profile.status !== "active") {
      await supabase.auth.signOut();
      applySessionUserId(null);
      setProfileId(null);
      return { ok: false, error: "This account has been disabled. Contact the administrator." };
    }
    if (profile && !getUser(dbRef.current, id)) {
      const merged: DB = { ...dbRef.current, users: [...dbRef.current.users.filter((u) => u.id !== profile!.id), profile!] };
      dbRef.current = merged;
      setDb(merged);
    }

    // Full core refresh, in the background — not awaited. Guarded against
    // this no longer being the active session (e.g. a quick logout, or a
    // second sign-in) landing stale data after the fact.
    hydrateCore().then(({ db: fresh, mode: m, schemaMissing: missing, transientError }) => {
      if (transientError || sessionUserIdRef.current !== id) return;
      const mergedFresh = mergeFreshCore(fresh, dbRef.current, loadedGroupsRef.current);
      dbRef.current = mergedFresh;
      setDb(mergedFresh);
      setMode(m);
      setSchemaMissing(missing);
      setYearId(mergedFresh.years.find((y) => y.active)?.id ?? mergedFresh.years[0]?.id ?? "");
      if (m === "live") dbCache.writeCache(dbCache.cacheKey(id, "core"), fresh);
      setLoadedGroupsTick((t) => t + 1);
    });

    return profile ? { ok: true, user: profile } : { ok: true };
  };

  const logout = () => {
    // Detach this device from the account BEFORE the session cookie is destroyed,
    // otherwise the unsubscribe request arrives unauthenticated and the endpoint
    // stays registered to the previous user. Bounded so logout never hangs.
    const detached = sessionUserId
      ? Promise.race([
          detachDevicePush().catch((error) => console.warn("[push] detach on logout failed:", error)),
          new Promise<void>((resolve) => window.setTimeout(resolve, 2500)),
        ])
      : Promise.resolve();
    void detached.then(() => {
      // If someone signed in again in the meantime, their session must not be killed.
      if (!sessionUserIdRef.current) supabase?.auth.signOut();
    });
    if (sessionUserId) dbCache.clearUserCache(sessionUserId);
    applySessionUserId(null);
    setProfileId(null);
    // Wipe in-memory state along with the auth session — otherwise the next
    // sign-in on this tab/device (possibly a different person) would still
    // have the previous session's data sitting in `db` and in the
    // loaded-groups cache until every page happened to re-trigger a fetch.
    const blank = buildSeed();
    dbRef.current = blank;
    setDb(blank);
    loadedGroupsRef.current = new Set();
    loadingGroupsRef.current = new Set();
    setLoadedGroupsTick((t) => t + 1);
  };

  const toast = (msg: string, tone: "ok" | "warn" = "ok") => setToastState({ id: Date.now(), msg, tone });
  const dismissToast = () => setToastState(null);

  const value = {
    db, update,
    yearId, setYear,
    sessionUserId, currentUser, login, logout,
    toast, ui: { toast: toastState }, dismissToast,
    ready, mode, schemaMissing, reconnect, sessionChecked,
    isGroupLoaded, ensureGroup, refreshGroup, onlineUserIds,
  };

  if (!ready) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper">
        <div className="anim-rise text-center">
          <div className="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-[3px] border-pine-200 border-t-pine-700" />
          <p className="font-display text-[15px] font-bold text-ink">{db.settings.schoolName || "MATIF Mati Academy"}</p>
          <p className="mt-1 text-[12px] text-soft">{"Connecting…"}</p>
        </div>
      </div>
    );
  }

  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}

export function useApp() {
  const ctx = useContext(AppCtx);
  if (!ctx) throw new Error("useApp must be used inside AppProvider");
  return ctx;
}

/** Call at the top of any page that reads one or more lazy-loaded feature
 *  groups (attendance, fees, homework, timetable, academics/marks,
 *  announcements, messaging, notifications, events, audit, reports).
 *  Triggers the fetch on mount (once per session; a no-op afterward) and
 *  returns whether every requested group has landed, so the page can show
 *  a loading state instead of reading an empty array as "no records". */
export function useLazyGroups(groups: LazyGroup | LazyGroup[]): boolean {
  const { isGroupLoaded, ensureGroup, refreshGroup, yearId } = useApp();
  const list = Array.isArray(groups) ? groups : [groups];
  const key = list.join(",");
  useEffect(() => {
    for (const g of list) ensureGroup(g);
    // Re-run whenever the selected academic year changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, yearId]);

  // The browser intentionally talks to our server API rather than holding a
  // Supabase credential, so a direct browser Realtime socket is not possible.
  // Keep communication genuinely live from the user perspective with a small
  // polling loop. It only refreshes the groups actually used by this page.
  const liveGroup: LazyGroup | null = list.includes("messaging")
    ? "messaging"
    : list.includes("notifications")
      ? "notifications"
      : list.includes("announcements")
        ? "announcements"
        : null;
  // Read during render, i.e. before this mount's ensureGroup() runs: true only
  // when the group was loaded earlier (a page revisited), not when it was just
  // served from a still-current cached copy on this load.
  const liveWasLoaded = liveGroup ? isGroupLoaded(liveGroup) : false;

  useEffect(() => {
    if (!liveGroup) return;

    // Keep notification delivery on the same bounded polling path as the
    // other live groups. Long-lived SSE connections have produced connection
    // resets in some deployments, which can leave the global header stale even
    // though the notification row was successfully inserted in PostgreSQL.
    // get_app_snapshot is rate limited to 10/min, so these intervals must stay
    // at 6s or slower. This loader is mounted once from AppShell, so it
    // refreshes notifications even while the user is on Messages, Dashboard, etc.
    // Web push already delivers new notifications, so this loop is only a
    // safety net: slow, skipped while the tab is hidden, and refreshed once
    // when the tab becomes visible again.
    let lastFull = Date.now();
    const full = () => { lastFull = Date.now(); refreshGroup(liveGroup); };
    let tick: () => void;
    if (liveGroup === "notifications") {
      // Smart path: ask the database for a few-byte fingerprint of this user's
      // notifications and download them only when it changed (new, read or
      // deleted). Falls back to a slow full refresh if the check is unavailable,
      // plus a 10-minute full refresh as a safety net.
      let lastPulse: string | null = null;
      let busy = false;
      tick = () => {
        if (!isUserActive() || busy) return;
        busy = true;
        // Baseline: the fingerprint that came with the latest notifications
        // group download (0133), so the first check needs no extra request.
        const base = lastNotificationsPulse(yearId || undefined) ?? lastPulse;
        void fetchNotificationsPulse(yearId || undefined).then((p) => {
          if (p === null) {
            if (Date.now() - lastFull > 60_000) full();
            return;
          }
          if (base !== null && p !== base) full();
          else if (Date.now() - lastFull > 10 * 60_000) full();
          lastPulse = p;
        }).finally(() => { busy = false; });
      };
    } else {
      tick = () => { if (isUserActive()) full(); };
    }
    // No timer: refresh when the tab becomes visible/focused, when the user
    // comes back from idle, and the moment a push arrives (at most once every
    // 5 minutes, except pushes, which always go through immediately).
    let lastRun = 0;
    const run = (force = false) => {
      if (!isUserActive()) return;
      if (!force && Date.now() - lastRun < 5 * 60_000) return;
      lastRun = Date.now();
      tick();
    };
    const onVisible = () => run();
    const onFocusEv = () => run();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocusEv);
    const offActivity = subscribeActivity(onVisible);
    const offPush = subscribePush(() => run(true));
    // First visit: ensureGroup() above is already fetching this group, so a
    // forced refresh now would download it twice. Notifications still take
    // their (tiny) baseline fingerprint, and a page revisited later refreshes.
    // Notifications take their baseline fingerprint from that same download.
    if (liveWasLoaded) run(true);
    else lastRun = Date.now();
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocusEv);
      offActivity(); offPush();
    };
  }, [key, yearId, refreshGroup]);

  return list.every((g) => isGroupLoaded(g));
}
