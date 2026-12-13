import { formatCalendarDate } from "./calendar";
import { getLang } from "./i18n";
import type { DB } from "../types";

/* Turns raw audit rows (action code + database ids) into plain language.
   Nothing here changes what is stored: it only changes how an entry is shown. */

export type AuditTone = "pine" | "gold" | "rust" | "steel" | "gray";
interface Meta { label: string; past: string; tone: AuditTone }

/* --- wording: exact action codes that need their own phrasing --- */
const EXACT: Record<string, Meta> = {
  "role.update": { label: "updated a role", past: "Role updated", tone: "gold" },
  "role.create": { label: "created a role", past: "Role created", tone: "pine" },
  "role.delete": { label: "deleted a role", past: "Role deleted", tone: "rust" },
  "role.enable": { label: "enabled a role", past: "Role enabled", tone: "pine" },
  "role.disable": { label: "disabled a role", past: "Role disabled", tone: "rust" },
  "announcement.publish": { label: "published an announcement", past: "Announcement published", tone: "pine" },
  "announcement.schedule": { label: "scheduled an announcement", past: "Announcement scheduled", tone: "steel" },
  "announcement.draft": { label: "saved an announcement as a draft", past: "Announcement drafted", tone: "gray" },
  "announcement.archive": { label: "archived an announcement", past: "Announcement archived", tone: "gray" },
  "announcement.restore": { label: "restored an announcement", past: "Announcement restored", tone: "pine" },
  "user.replace": { label: "replaced a user account", past: "User account replaced", tone: "steel" },
  "user.deactivate": { label: "deactivated a user account", past: "User account deactivated", tone: "rust" },
  "user.password_change": { label: "changed a user's password", past: "Password changed", tone: "gold" },
  "profile.identity_update": { label: "updated a profile's sign-in identity", past: "Profile identity updated", tone: "steel" },
  "profile.password_and_identity_update": { label: "updated a profile's identity and password", past: "Profile and password updated", tone: "gold" },
  "conversation.open": { label: "opened a conversation", past: "Conversation opened", tone: "steel" },
  "conversation.start": { label: "started a conversation", past: "Conversation started", tone: "steel" },
  "conversation.hide": { label: "hid a conversation", past: "Conversation hidden", tone: "rust" },
  "message.delete": { label: "deleted a message", past: "Message deleted", tone: "rust" },
  "message.report": { label: "reported a message", past: "Message reported", tone: "rust" },
  "report.file": { label: "filed a message report", past: "Message report filed", tone: "rust" },
  "report.resolved": { label: "resolved a message report", past: "Message report resolved", tone: "pine" },
  "report.dismissed": { label: "dismissed a message report", past: "Message report dismissed", tone: "gray" },
  "student.status": { label: "changed a student's status", past: "Student status changed", tone: "gold" },
  "student.dropped": { label: "marked a student as dropped or transferred", past: "Student dropped", tone: "rust" },
  "student.reactivated": { label: "reactivated a student", past: "Student reactivated", tone: "pine" },
  "year.activate": { label: "made an academic year the active one", past: "Academic year activated", tone: "pine" },
  "year.close": { label: "closed an academic year", past: "Academic year closed", tone: "gold" },
  "year.rollover": { label: "rolled students over into a new academic year", past: "Year rollover", tone: "gold" },
  "year.promote": { label: "promoted students to the next class", past: "Students promoted", tone: "pine" },
  "year.grade_visibility": { label: "changed whether students can see grades", past: "Grade visibility changed", tone: "gold" },
  "settings.update": { label: "updated the school settings", past: "Settings updated", tone: "steel" },
  "attendance.save": { label: "recorded attendance", past: "Attendance recorded", tone: "pine" },
  "marks.draft": { label: "saved marks as a draft", past: "Marks drafted", tone: "gray" },
  "marks.submitted": { label: "submitted marks for approval", past: "Marks submitted", tone: "steel" },
  "marks.approved": { label: "approved marks", past: "Marks approved", tone: "pine" },
  "marks.published": { label: "published marks to students", past: "Marks published", tone: "pine" },
  "marks.rejected": { label: "sent marks back for changes", past: "Marks returned", tone: "rust" },
  "fees.pay": { label: "recorded a fee payment", past: "Fee payment recorded", tone: "pine" },
  "fees.payment": { label: "recorded a fee payment", past: "Fee payment recorded", tone: "pine" },
  "fees.payment.approve": { label: "approved a fee payment", past: "Fee payment approved", tone: "pine" },
  "fees.payment.approved": { label: "approved a fee payment request", past: "Fee payment approved", tone: "pine" },
  "fees.payment.reject": { label: "rejected a fee payment", past: "Fee payment rejected", tone: "rust" },
  "fees.payment.rejected": { label: "rejected a fee payment request", past: "Fee payment rejected", tone: "rust" },
  "fees.payment_request": { label: "submitted a fee payment request", past: "Payment request submitted", tone: "steel" },
  "fees.receipt.clear": { label: "removed a fee receipt", past: "Fee receipt removed", tone: "rust" },
  "fees.request": { label: "added a fee that is waiting for approval", past: "Fee sent for approval", tone: "gold" },
  "fees.request.approve": { label: "approved an added fee", past: "Added fee approved", tone: "pine" },
  "fees.request.reject": { label: "rejected an added fee", past: "Added fee rejected", tone: "rust" },
  "fees.bill": { label: "billed a fee", past: "Fee billed", tone: "gold" },
  "fees.bulk_create": { label: "added a fee for many students at once", past: "Fee added in bulk", tone: "gold" },
  "fees.update_group": { label: "changed a fee for a whole group of students", past: "Group fee changed", tone: "gold" },
  "fees.remove_from_students": { label: "removed a fee from students", past: "Fee removed from students", tone: "rust" },
  "fees.whitelist_add": { label: "stopped billing some students (billing whitelist)", past: "Added to billing whitelist", tone: "gold" },
  "fees.whitelist_remove": { label: "started billing a student again (removed from whitelist)", past: "Removed from billing whitelist", tone: "pine" },
  "fees.waive_late_fee": { label: "waived a late fee", past: "Late fee waived", tone: "gold" },
  "fees.manage": { label: "changed fee information", past: "Fee information changed", tone: "gold" },
  "expense.add": { label: "recorded an expense", past: "Expense recorded", tone: "pine" },
  "expense.update": { label: "edited an expense", past: "Expense edited", tone: "steel" },
  "expense.void": { label: "voided an expense", past: "Expense voided", tone: "rust" },
  "expense.category.add": { label: "added an expense category", past: "Expense category added", tone: "pine" },
  "expense.category.rename": { label: "renamed an expense category", past: "Expense category renamed", tone: "steel" },
  "store.item.add": { label: "added a store item", past: "Store item added", tone: "pine" },
  "store.item.update": { label: "edited a store item", past: "Store item edited", tone: "steel" },
  "store.item.archive": { label: "archived a store item", past: "Store item archived", tone: "rust" },
  "store.item.restore": { label: "restored a store item", past: "Store item restored", tone: "pine" },
  "store.receive": { label: "added stock to the store", past: "Store stock added", tone: "pine" },
  "store.request": { label: "requested a store item", past: "Store item requested", tone: "steel" },
  "store.cancel": { label: "cancelled a store request", past: "Store request cancelled", tone: "steel" },
  "store.approve": { label: "approved a store request", past: "Store request approved", tone: "pine" },
  "store.reject": { label: "declined a store request", past: "Store request declined", tone: "rust" },
  "store.issue": { label: "handed out a store item", past: "Store item handed out", tone: "gold" },
  "store.return": { label: "received a store item back", past: "Store item returned", tone: "pine" },
  "expense.category.delete": { label: "deleted an expense category", past: "Expense category deleted", tone: "rust" },
  "library.add": { label: "added a library book", past: "Book added", tone: "pine" },
  "library.update": { label: "edited a library book", past: "Book edited", tone: "steel" },
  "library.delete": { label: "removed a library book", past: "Book removed", tone: "rust" },
  "library.lend": { label: "lent a book to a student", past: "Book lent", tone: "steel" },
  "library.lend.staff": { label: "lent a book to a staff member", past: "Book lent to staff", tone: "steel" },
  "library.return": { label: "took a book back", past: "Book returned", tone: "pine" },
  "library.purchased": { label: "sold a book for cash", past: "Book sold", tone: "pine" },
  "library.transfer.purchase": { label: "transferred a book to a student as a purchase", past: "Book sold to student", tone: "pine" },
  "device.new_login": { label: "signed in from a new device", past: "New device sign-in", tone: "rust" },
  "device.terminate": { label: "signed a device out", past: "Device signed out", tone: "rust" },
  "file.upload": { label: "uploaded a file", past: "File uploaded", tone: "steel" },
  "file.delete": { label: "deleted a file", past: "File deleted", tone: "rust" },
  "timetable.save": { label: "saved a timetable slot", past: "Timetable updated", tone: "steel" },
  "timetable.delete": { label: "removed a timetable slot", past: "Timetable slot removed", tone: "rust" },
  "assignment.save": { label: "assigned a teacher to a subject and class", past: "Teaching assignment saved", tone: "steel" },
  "assignment.delete": { label: "removed a teaching assignment", past: "Teaching assignment removed", tone: "rust" },
};

/* --- wording: built from "<thing>.<action>" when there is no exact entry --- */
const NOUN: Record<string, string> = {
  student: "student", user: "user account", teacher: "teacher", role: "role", subject: "subject", class: "class",
  term: "term", year: "academic year", conversation: "conversation", library: "library item", fees: "fee",
  expense: "expense", timetable: "timetable slot", assignment: "teaching assignment", assessment: "assessment",
  homework: "homework", event: "school event", file: "file", device: "device", profile: "profile",
  announcement: "announcement", report: "message report", message: "message", marks: "marks", settings: "school settings",
};
const VERB: Record<string, [string, string, AuditTone]> = {
  create: ["added", "added", "pine"], add: ["added", "added", "pine"], save: ["saved", "saved", "steel"],
  update: ["updated", "updated", "steel"], edit: ["edited", "edited", "steel"], delete: ["deleted", "deleted", "rust"],
  remove: ["removed", "removed", "rust"], void: ["voided", "voided", "rust"], approve: ["approved", "approved", "pine"],
  reject: ["rejected", "rejected", "rust"], publish: ["published", "published", "pine"], close: ["closed", "closed", "gold"],
};
const article = (w: string) => (/^(user|uni|use)/i.test(w) ? "a" : /^[aeiou]/i.test(w) ? "an" : "a");
const humanize = (s: string) => s.replace(/[._-]+/g, " ").replace(/\s+/g, " ").trim();

function metaFor(action: string): Meta {
  const hit = EXACT[action];
  if (hit) return hit;
  const [head, ...rest] = action.split(".");
  const tail = rest[rest.length - 1] ?? "";
  const noun = NOUN[head];
  const v = VERB[tail];
  if (noun && v) {
    const cap = noun[0].toUpperCase() + noun.slice(1);
    return { label: `${v[1]} ${article(noun)} ${noun}`, past: `${cap} ${v[0]}`, tone: v[2] };
  }
  const text = humanize(action);
  return { label: `did “${text}”`, past: text[0] ? text[0].toUpperCase() + text.slice(1) : action, tone: "gray" };
}

/* --- ids → names --- */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIXED = /^(conv|ann|msg|fee|pen|ev|evt|hw|req|usr|stu|cls|sec|sub|tch)-[0-9a-f]{8,}$/i;
const looksOpaque = (s: string) => UUID.test(s) || PREFIXED.test(s) || /^[0-9a-f]{24,}$/i.test(s);

const FILE_KINDS: Record<string, string> = {
  student_photo: "student photo", school_logo: "school logo", user_photo: "profile photo", teacher_photo: "teacher photo",
  receipt: "payment receipt", library_cover: "book cover", attachment: "attachment", homework: "homework file",
};
const DAY = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const fmtDate = (compact: string) => {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(compact);
  if (!m) return compact;
  return formatCalendarDate(new Date(+m[1], +m[2] - 1, +m[3]), { day: true, month: "short", year: true }, getLang());
};

export interface AuditLike { action: string; target: string; detail?: string; userName: string }
export interface AuditView { meta: Meta; sentence: string; targetLabel: string; detail: string }

/** Builds a describer that knows the school's people, classes and subjects. */
export function makeAuditDescriber(db: Pick<DB, "users" | "students" | "teachers" | "classes" | "subjects" | "years" | "roles" | "events" | "announcements" | "timetable" | "assignments" | "structures" | "terms">) {
  const names = new Map<string, string>();
  const put = (id: string | undefined, name: string | undefined) => { if (id && name) names.set(id, name); };
  db.users.forEach((u) => put(u.id, u.name));
  db.teachers.forEach((t) => put(t.id, t.name));
  db.subjects.forEach((s) => put(s.id, s.name));
  db.terms.forEach((t) => put(t.id, t.name));
  db.years.forEach((y) => put(y.id, `${y.name} academic year`));
  db.roles.forEach((r) => put(r.id, r.name));
  db.events.forEach((e) => put(e.id, e.title));
  db.announcements.forEach((a) => put(a.id, a.title));
  const classOf = new Map<string, string>();
  db.classes.forEach((c) => {
    put(c.id, c.name); classOf.set(c.id, c.name);
    c.sections.forEach((s) => put(s.id, `${c.name} ${s.name}`));
  });
  db.students.forEach((s) => {
    const full = [s.firstName, s.middleName, s.lastName].filter(Boolean).join(" ");
    put(s.id, full); put(s.regId, `${full} (${s.regId})`);
  });
  const lookup = (id: string | undefined | null): string | null => (id ? names.get(id.trim()) ?? null : null);

  const slot = (e: { classId: string; sectionId: string; subjectId: string; day?: number; period?: number }) =>
    [lookup(e.sectionId) ?? lookup(e.classId), lookup(e.subjectId),
      e.day != null ? DAY[e.day] : null, e.period != null ? `period ${e.period}` : null].filter(Boolean).join(" · ");

  /** The thing the action was done to, in words. null = nothing readable to show. */
  function subjectOf(a: AuditLike): { subject: string | null; extra?: string } {
    const t = (a.target ?? "").trim();
    const d = (a.detail ?? "").trim();

    if (a.action === "attendance.save") {
      const m = /^ay-[\d-]+?-(\d{8})-([^-]{8}-[^-]{4}-[^-]{4}-[^-]{4}-[^-]{12})/.exec(t);
      if (m) return { subject: [lookup(m[2]), fmtDate(m[1])].filter(Boolean).join(" · ") };
    }
    if (a.action.startsWith("timetable.")) {
      const [x, y] = t.split("/");
      const day = /day (\d+) period (\d+)/.exec(d);
      if (y) return { subject: [lookup(x), lookup(y), day ? DAY[+day[1]] : null, day ? `period ${day[2]}` : null].filter(Boolean).join(" · ") || null };
      const e = db.timetable.find((r) => r.id === t);
      if (e) return { subject: slot(e) };
    }
    if (a.action.startsWith("assignment.")) {
      const e = db.assignments.find((r) => r.id === t);
      if (e) return { subject: [lookup(e.teacherId), lookup(e.subjectId), lookup(e.sectionId) ?? lookup(e.classId)].filter(Boolean).join(" · ") };
    }
    if (a.action.startsWith("assessment.") || a.action.startsWith("marks.")) {
      const e = db.structures.find((r) => r.id === t);
      if (e) return { subject: [lookup(e.classId), lookup(e.subjectId), e.period].filter(Boolean).join(" · "), extra: d };
    }
    if (a.action === "fees.bulk_create") {
      const [c, s] = t.split(":");
      const where = c === "all" || !c ? "All classes" : lookup(s && s !== "all" ? s : c) ?? "Selected classes";
      return { subject: where, extra: d };
    }
    if (a.action === "settings.update") return { subject: d || null, extra: "" };
    if (a.action === "year.grade_visibility") {
      const y = lookup(t) ?? "Academic year";
      return { subject: y, extra: d === "hidden" ? "Grades are now hidden from students" : d === "visible" || d === "shown" ? "Grades are now visible to students" : d };
    }
    if (a.action.startsWith("file.")) {
      const parts = t.split("/");
      const kind = FILE_KINDS[parts[0]] || humanize(parts[0] || "") || "file";
      const owner = parts[1] ? lookup(parts[1]) ?? (/^(ST-|[A-Z]{2,}-)/i.test(parts[1]) ? parts[1] : null) : null;
      return { subject: owner ? `${kind[0].toUpperCase()}${kind.slice(1)} — ${owner}` : kind[0].toUpperCase() + kind.slice(1), extra: d };
    }
    if (a.action === "device.terminate") {
      return { subject: lookup(t) ?? lookup(d) ?? null };
    }

    // general rules ------------------------------------------------------
    if (!t) return { subject: null };
    const resolved = lookup(t);
    if (resolved) return { subject: resolved, extra: d && d.toLowerCase() !== resolved.toLowerCase() ? d : undefined };
    if (/^ay-\d{4}-\d{4}$/.test(t)) return { subject: `${t.slice(3, 7)}/${t.slice(8)} academic year`, extra: d };
    if (looksOpaque(t) || t.includes("/") || t.includes(":")) {
      // an internal id: the detail text is the readable part (a name, a title…)
      if (/ -> |→/.test(d)) return { subject: null, extra: d };   // a "before → after" summary
      return { subject: d || null };
    }
    return { subject: t, extra: d };
  }

  return function describe(a: AuditLike): AuditView {
    const meta = metaFor(a.action);
    const { subject, extra } = subjectOf(a);
    const raw = (extra ?? (subject && subject === (a.detail ?? "").trim() ? "" : (a.detail ?? "").trim())) || "";
    const detail = (looksOpaque(raw) ? "" : raw).replace(/\breg_no=/g, "Registration no: ").replace(/\brole=/g, "Role: ").replace(/ -> /g, " → ");
    return {
      meta,
      sentence: subject ? `${a.userName} ${meta.label}: ${subject}` : `${a.userName} ${meta.label}`,
      targetLabel: subject || "—",
      detail,
    };
  };
}
