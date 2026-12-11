import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { windowText } from "./feeWindow";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";
import {
  BadgeCheck, Baby, BookOpen, Camera, Printer, CalendarCheck2, CreditCard, FileBarChart2, FileDown, History, Inbox, KeyRound, Layers, Lock,
  FileText as Notebook, Pencil, Plus, Search, ShieldCheck, Trash2, User as UserIcon, Users, Wallet, Eye, GraduationCap, X, UserMinus, UserCheck,
} from "lucide-react";
import type { DB, Enrollment, FeeItem, Role, Student, User, UserStatus } from "../types";
import {
  assessmentCalc, attendanceStats, canSeeStudent, childrenOf, describeSyncErrors, feeStats, fmtDate, fullName, getClass, getSection,
  getSubject, gradeFor, guardianOfStudent, homePathFor, ordinal, pendingRequestFor, sectionLabel, sectionShort, shortName,
  studentAverage, studentOf, studentResults, structureRanks, teacherPairs, teachersOfStudent,
  todayISO, uid, useApp, useLazyGroups,
  fmtYear,
} from "../store";
import { Avatar, Btn, Chip, EmptyState, Field, Modal, TextArea, PageHead, Panel, Ring, RoleBadge, Select, Skel, SkeletonPanel, SkeletonRows, Stat, Tabs, TextInput, UserAvatar, UsernameConflictModal, tdCls, thCls, useConfirm, checkboxCls, SkeletonProfile } from "../ui";
import { getDownloadUrl, isStorageConfigured, uploadFile } from "../lib/storage";
import { canReadReceipt, readReceipt } from "../lib/receiptOcr";
import { ScanOverlay, type ScanPhase } from "../ScanOverlay";
import { effectiveImageType } from "../lib/imageCompress";
import { DeleteWithHistory } from "./deleteWithHistory";
import { AccessDenied } from "./Auth";
import { TwoFactorPanel } from "./TwoFactor";
import { buildFamilies, familyKeyOf, onlyDigits, phoneKey, type Family } from "../lib/families";
import { AddLoginsModal } from "./addLogins";
import { StaffAvatar, StaffIdCardsModal } from "./staffIdCards";
import { canOpenStaffProfile } from "./staffProfile";
import { defaultRoleIdFor, hasPermission, pushAudit } from "../rbac";
import { changeUserPassword, createUserAccount, updateUserAccount, setStaffPhoto, updateMyProfile, useStaffDirectory, useStudents, studentRowToStudent, listStudentRowsAll, useStudentDetail, studentDetailToStudent } from "../lib/api";
import { deleteStudentRecord } from "../lib/backend";
import { callRpc } from "../lib/http";
import { IDCardModal, RegistrationWizard } from "./registration";
import { BulkIdCardsModal } from "./idCardsBulk";
import { useT } from "../lib/i18n";

/* ================= students directory (role-scoped) ================= */
export function StudentsPage({ scoped }: { scoped?: boolean }) {
  const { db, currentUser, yearId, update, toast, reconnect } = useApp();
  const confirm = useConfirm();
  const groupsLoaded = useLazyGroups("attendance");
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [cls, setCls] = useState("");
  const [sec, setSec] = useState("");
  const [page, setPage] = useState(0);
  const [regOpen, setRegOpen] = useState(false);
  const [bulkIdOpen, setBulkIdOpen] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);

  const isAdmin = currentUser?.role === "admin";
  const canRegister = hasPermission(db, currentUser, "students.create");
  const canDeleteStudent = isAdmin && hasPermission(db, currentUser, "students.delete");
  const role = currentUser?.role ?? "admin";

  const removeStudent = async (student: Student) => {
    if (!canDeleteStudent) {
      toast("You don't have permission to delete students.", "warn");
      return;
    }
    const ok = await confirm({
      title: `Delete ${shortName(student)}?`,
      body: `This permanently removes the student record and its linked school data. This cannot be undone.${student.photo || student.documents.length ? " Any stored student files will also be removed from the record." : ""}`,
      confirmLabel: "Delete student",
      cancelLabel: "Keep student",
      variant: "danger",
    });
    if (!ok) return;

    const result = await deleteStudentRecord(student.id);
    if (result.error) {
      toast(result.error, "warn");
      return;
    }
    toast(`${shortName(student)} was permanently deleted.`);
    await reconnect();
  };

  // Level-1 view gate — matches the sidebar's perm for this route, so a role
  // that has the link removed can't reach the page directly either.
  const viewPerm = role === "admin" ? "students.view" : role === "teacher" ? "students.view_assigned" : role === "guardian" ? "students.view_children" : "students.view_self";
  if (!hasPermission(db, currentUser, viewPerm)) {
    return <AccessDenied required={viewPerm} reason="Your role doesn't include this permission. Ask an administrator to grant it in Roles & permissions if you need it." />;
  }

  // Authorization underneath the UI: the server enforces the same boundary
  // (0024_paged_queries.sql — an admin's call returns everyone, a teacher's
  // returns their sections, a guardian's returns their children), so this
  // page doesn't need to re-derive it client-side.
  const studentsQuery = useStudents({ classId: cls || undefined, sectionId: sec || undefined, search: q, page, pageSize: 50 });
  const rows = studentsQuery.rows.map((r) => studentRowToStudent(r, yearId));


  /* PDF of every student matching the current search / grade / section (not just the visible page).
     The server applies the same role scoping as the table. */
  const exportPdf = async () => {
    if (pdfBusy) return;
    setPdfBusy(true);
    try {
      const [all, { buildStudentsPdf }, { loadSchoolLogo }] = await Promise.all([
        listStudentRowsAll(yearId, { classId: cls || undefined, sectionId: sec || undefined, search: q }),
        import("../lib/studentsPdf"),
        import("../lib/pdfLogo"),
      ]);
      if (all.length === 0) { toast("There are no students to export.", "warn"); return; }
      const cl = getClass(db, cls);
      const scope = [cl ? cl.name : "All grades", cl && sec ? `Section ${getSection(db, cls, sec)?.name ?? ""}`.trim() : "", q.trim() ? `Search "${q.trim()}"` : ""].filter(Boolean).join("  |  ");
      const yearName = db.years.find((y) => y.id === yearId)?.name ?? "";
      const students = all.map((r) => studentRowToStudent(r, yearId));
      const { doc } = await buildStudentsPdf(
        students.map((s) => {
          const c = getClass(db, s.enrollment?.classId);
          const sc = getSection(db, s.enrollment?.classId, s.enrollment?.sectionId);
          return {
            regId: s.regId, name: fullName(s), gender: s.gender,
            placement: c ? (sc ? `${c.name} - ${sc.name}` : c.name) : "—",
            roll: s.enrollment?.rollNumber != null ? String(s.enrollment.rollNumber) : "—",
            dob: s.dob ? fmtDate(s.dob) : "—", phone: s.guardian.phone || "—",
          };
        }),
        {
          schoolName: db.settings.schoolName ?? "", motto: db.settings.motto ?? "",
          logo: await loadSchoolLogo(db.settings),
          title: scoped ? (role === "teacher" ? "My Students" : "My Children") : "Student List",
          subtitle: `${scope}  |  AY ${yearName}`,
          generatedText: fmtDate(new Date().toISOString().slice(0, 10)),
          labels: { no: "#", student: "Student", gender: "Gender", placement: "Grade / section", roll: "Roll", dob: "Date of birth", guardianPhone: "Guardian phone", total: "Students", boys: "Boys", girls: "Girls", page: "Page", generated: "Generated", male: "Male", female: "Female" },
        },
      );
      doc.save(`students-${new Date().toISOString().slice(0, 10)}.pdf`);
    } catch (e) {
      toast((e as Error).message || "Could not create the PDF.", "warn");
    } finally {
      setPdfBusy(false);
    }
  };

  const profilePath = (id: string) =>
    role === "admin" ? `/admin/students/${id}` : role === "teacher" ? `/teacher/students/${id}` : `/guardian/children/${id}`;

  const head = scoped
    ? role === "teacher"
      ? { kicker: "Teaching", title: "My students", sub: `Only students in your ${teacherPairs(db, currentUser).length} assigned class sections appear here — the rest of the school is out of scope.` }
      : { kicker: "Family", title: "My children", sub: "Your registered children, exactly as linked by the front office." }
    : { kicker: "People", title: "Students", sub: `${studentsQuery.total} enrolled in AY ${db.years.find((y) => y.id === yearId)?.name}. One record per student — reused by attendance, marks, fees and reports.` };

  return (
    <div className="mx-auto max-w-6xl">
      <PageHead {...head}>
        <Btn variant="soft" onClick={exportPdf} busy={pdfBusy} disabled={studentsQuery.total === 0}><FileDown className="h-4 w-4" /> PDF</Btn>
        {isAdmin && !scoped && (
          <Btn variant="soft" onClick={() => setBulkIdOpen(true)}><CreditCard className="h-4 w-4" /> ID cards</Btn>
        )}
        {canRegister && (
          <Btn variant="gold" onClick={() => setRegOpen(true)}><Plus className="h-4 w-4" /> Register student</Btn>
        )}
      </PageHead>
      {bulkIdOpen && <BulkIdCardsModal onClose={() => setBulkIdOpen(false)} />}

      <Panel className="anim-rise overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-mist px-4 py-3">
          <div className="relative min-w-[200px] flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
            <TextInput value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} placeholder="Search name or student ID…" className="!pl-9" />
          </div>
          <Select value={cls} onChange={(e) => { setCls(e.target.value); setSec(""); setPage(0); }} className="!w-40">
            <option value="">All grades</option>
            {db.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
          <Select value={sec} onChange={(e) => { setSec(e.target.value); setPage(0); }} className="!w-36" disabled={!cls}>
            <option value="">All sections</option>
            {getClass(db, cls)?.sections.map((s) => <option key={s.id} value={s.id}>Section {s.name}</option>)}
          </Select>
        </div>

        {studentsQuery.isPending && !rows.length ? (
          <div className="p-3"><SkeletonPanel bare rows={6} /></div>
        ) : rows.length === 0 ? (
          <EmptyState icon={<Users className="h-5 w-5" />} title="No students match" body={scoped ? "No students are linked to your account yet." : "Adjust the filters or register a new student."} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px]">
              <thead className="border-b border-mist bg-paper/60">
                <tr>
                  <th className={thCls()}>Student</th>
                  <th className={thCls()}>Placement</th>
                  <th className={`${thCls()} hidden md:table-cell`}>Guardian</th>
                  <th className={`${thCls()} hidden sm:table-cell`}>Admitted</th>
                  <th className={thCls()}>Attendance</th>
                  <th className={thCls()}></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-mist/70">
                {rows.map((s) => {
                  const att = attendanceStats(db, s.id);
                  const g = guardianOfStudent(db, s.id);
                  return (
                    <tr key={s.id} onClick={() => nav(profilePath(s.id))} className="cursor-pointer transition-colors hover:bg-pine-50/70">
                      <td className={tdCls()}>
                        <span className="flex items-center gap-3">
                          <Avatar student={s} size={34} />
                          <span>
                            <span className="block font-bold text-ink">{fullName(s)}</span>
                            <span className="font-mono text-[11px] text-soft">{s.regId}</span>
                          </span>
                        </span>
                      </td>
                      <td className={tdCls()}><Chip tone="pine">{sectionShort(db, s.enrollment!.classId, s.enrollment!.sectionId)}</Chip></td>
                      <td className={`${tdCls()} hidden text-soft md:table-cell`}>{g ? g.name : s.guardian.father}</td>
                      <td className={`${tdCls()} hidden text-soft sm:table-cell`}>{fmtDate(s.admission.date)}</td>
                      <td className={tdCls()}>
                        <span className="flex items-center gap-2">
                          {groupsLoaded ? (
                            <Ring pct={att.pct} size={34} stroke={4} label={`${Math.round(att.pct)}`} color={att.pct >= 90 ? "var(--color-pine-600)" : att.pct >= 75 ? "var(--color-gold-500)" : "var(--color-rust-500)"} />
                          ) : (
                            <Skel className="h-[34px] w-[34px] rounded-full" />
                          )}
                        </span>
                      </td>
                      <td className={`${tdCls()} text-right whitespace-nowrap`} onClick={(e) => e.stopPropagation()}>
                        <span className="inline-flex items-center gap-1">
                          <Chip tone="gray">View <Eye className="h-3 w-3" /></Chip>
                          {canDeleteStudent && (
                            <button
                              type="button"
                              onClick={() => removeStudent(s)}
                              className="cursor-pointer rounded p-1.5 text-soft transition hover:bg-rust-100 hover:text-rust-600 dark:hover:text-ember-400"
                              title={`Delete ${shortName(s)}`}
                              aria-label={`Delete ${shortName(s)}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {rows.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-mist bg-paper/40 px-4 py-3">
            <p className="text-[11px] font-semibold text-soft">{studentsQuery.total} student{studentsQuery.total === 1 ? "" : "s"}</p>
            <div className="flex items-center gap-2">
              <Btn size="sm" variant="soft" disabled={page <= 0 || studentsQuery.isFetching} onClick={() => setPage((p) => Math.max(0, p - 1))}>Previous</Btn>
              <span className="min-w-[86px] text-center font-mono text-[11px] text-soft">Page {page + 1} / {studentsQuery.pageCount}</span>
              <Btn size="sm" variant="soft" disabled={page + 1 >= studentsQuery.pageCount || studentsQuery.isFetching} onClick={() => setPage((p) => p + 1)}>Next</Btn>
            </div>
          </div>
        )}
      </Panel>

      {regOpen && <RegistrationWizard onClose={() => setRegOpen(false)} onSaved={(id) => nav(`/admin/students/${id}`)} />}
    </div>
  );
}

/* ================= register student (admin) ================= */
function RegisterStudentModal({ onClose, onSaved }: { onClose: () => void; onSaved: (id: string) => void }) {
  const { db, yearId, update, toast, reconnect } = useApp();
  const [f, setF] = useState({
    firstName: "", middleName: "", lastName: "", gender: "Male" as "Male" | "Female", dob: "", address: "",
    gFather: "", gPhone: "", classId: db.classes[0]?.id ?? "", sectionId: "", admDate: todayISO(), prevSchool: "",
    makeLogin: true, username: "", password: "",
  });
  const set = (k: string, v: string | boolean) => setF((p) => ({ ...p, [k]: v }));
  const [conflict, setConflict] = useState<User | null>(null);

  const finalizeSave = async (loginUsername?: string, loginPassword?: string, replaceId?: string) => {
    const id = uid();
    const regNo = `ST-2026-${String(db.students.length + 1).padStart(3, "0")}`;
    const errors = await update((d) => {
      d.students.push({
        id, regId: regNo,
        firstName: f.firstName.trim(), middleName: f.middleName.trim(), lastName: f.lastName.trim(),
        gender: f.gender, dob: f.dob, address: f.address.trim(),
        guardian: { father: f.gFather.trim() || "—", relation: "Father", phone: f.gPhone.trim(), address: f.address.trim() },
        admission: { number: `ADM-2026-${String(d.students.length + 1).padStart(3, "0")}`, date: f.admDate, previousSchool: f.prevSchool.trim(), type: "New Admission" },
        enrollment: { yearId, classId: f.classId, sectionId: f.sectionId, status: "active", enrolledOn: f.admDate },
        history: [{ yearId, classId: f.classId, sectionId: f.sectionId, status: "active", enrolledOn: f.admDate }],
        documents: [],
        status: "active",
      });
      if (loginUsername && loginPassword) {
        if (replaceId) {
          const ridx = d.users.findIndex((u) => u.id === replaceId);
          if (ridx >= 0) d.users.splice(ridx, 1);
        }
        d.users.push({
          id: uid(), name: `${f.firstName.trim()} ${f.lastName.trim()}`, username: loginUsername, password: loginPassword,
          role: "student", roleId: "student", status: "active", studentId: id, createdAt: todayISO(),
        });
      }
    });
    if (errors.length) {
      toast(describeSyncErrors(errors), "warn");
    } else {
      toast(`${f.firstName.trim()} ${f.lastName.trim()} registered${loginUsername ? " — student login created" : ""}.`);
      if (loginUsername) await reconnect();
    }
    onSaved(id);
  };

  const save = async () => {
    if (!f.firstName.trim() || !f.lastName.trim() || !f.dob || !f.sectionId) {
      toast("First name, last name, date of birth and section are required.", "warn");
      return;
    }
    if (f.makeLogin && (!f.username.trim() || !f.password.trim())) {
      toast("Login needs a username and password (or untick “Create login”).", "warn");
      return;
    }
    if (f.makeLogin && f.password.trim().length < 6) {
      toast("Password must be at least 6 characters.", "warn");
      return;
    }
    const loginUsername = f.username.trim().toLowerCase();
    if (f.makeLogin) {
      const existing = db.users.find((u) => u.username.toLowerCase() === loginUsername);
      if (existing) { setConflict(existing); return; }
      await finalizeSave(loginUsername, f.password.trim());
    } else {
      await finalizeSave();
    }
  };

  return (
    <>
      <Modal
        title="Register student"
        kicker="One record, reused everywhere"
        onClose={onClose}
        wide
        footer={
          <>
            <Btn variant="soft" onClick={onClose}>Cancel</Btn>
            <Btn variant="gold" onClick={save}><Plus className="h-4 w-4" /> Save student</Btn>
          </>
        }
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="First name" required><TextInput value={f.firstName} onChange={(e) => set("firstName", e.target.value)} /></Field>
          <Field label="Middle name"><TextInput value={f.middleName} onChange={(e) => set("middleName", e.target.value)} /></Field>
          <Field label="Last name" required><TextInput value={f.lastName} onChange={(e) => set("lastName", e.target.value)} /></Field>

          <Field label="Gender" required>
            <Select value={f.gender} onChange={(e) => set("gender", e.target.value)}>
              <option>Male</option>
              <option>Female</option>
            </Select>
          </Field>

          <Field label="Date of birth" required><TextInput type="date" value={f.dob} onChange={(e) => set("dob", e.target.value)} /></Field>
          <Field label="Admission date" required><TextInput type="date" value={f.admDate} onChange={(e) => set("admDate", e.target.value)} /></Field>

          <Field label="Guardian name"><TextInput value={f.gFather} onChange={(e) => set("gFather", e.target.value)} /></Field>
          <Field label="Guardian phone"><TextInput value={f.gPhone} onChange={(e) => set("gPhone", e.target.value)} /></Field>
          <Field label="Previous school"><TextInput value={f.prevSchool} onChange={(e) => set("prevSchool", e.target.value)} /></Field>

          <Field label="Grade" required>
            <Select value={f.classId} onChange={(e) => setF((p) => ({ ...p, classId: e.target.value, sectionId: "" }))}>
              {db.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>

          <Field label="Section" required>
            <Select value={f.sectionId} onChange={(e) => set("sectionId", e.target.value)}>
              <option value="">Select…</option>
              {getClass(db, f.classId)?.sections.map((s) => <option key={s.id} value={s.id}>Section {s.name}</option>)}
            </Select>
          </Field>

          <Field label="Address"><TextInput value={f.address} onChange={(e) => set("address", e.target.value)} /></Field>
        </div>

        <div className="mt-4 rounded-lg border border-pine-200 bg-pine-50 p-3.5">
          <label className="flex cursor-pointer items-center gap-2.5">
            <input type="checkbox" checked={f.makeLogin} onChange={(e) => set("makeLogin", e.target.checked)} className={checkboxCls} />
            <span className="text-[12.5px] font-bold text-pine-900 dark:text-mint-50">Create a student login</span>
            <span className="text-[11px] text-pine-700 dark:text-mint-200">— they sign in and see only their own records</span>
          </label>

          {f.makeLogin && (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label="Username" required><TextInput value={f.username} onChange={(e) => set("username", e.target.value)} placeholder="e.g. abebe.k" className="font-mono" /></Field>
              <Field label="Temporary password" required><TextInput value={f.password} onChange={(e) => set("password", e.target.value)} className="font-mono" /></Field>
            </div>
          )}
        </div>
      </Modal>

      {conflict && (
        <UsernameConflictModal
          existing={conflict}
          username={f.username.trim().toLowerCase()}
          password={f.password.trim()}
          onCancel={() => setConflict(null)}
          onReplace={async () => {
            const c = conflict;
            setConflict(null);
            await finalizeSave(f.username.trim().toLowerCase(), f.password.trim(), c!.id);
          }}
          onUseNew={async (u, p) => {
            const other = db.users.find((x) => x.username.toLowerCase() === u);
            if (other) {
              setConflict(other);
              return;
            }
            setConflict(null);
            await finalizeSave(u, p);
          }}
        />
      )}
    </>
  );
}

/* ================= student profile (entity-guarded) ================= */
export function StudentProfilePage() {
  const { db, currentUser, toast } = useApp();
  const groupsLoaded = useLazyGroups(["attendance", "academics", "homework", "fees"]);
  const { id } = useParams();
  const [tab, setTab] = useState("overview");
  const [editOpen, setEditOpen] = useState(false);
  const [idCardOpen, setIdCardOpen] = useState(false);
  const [payItem, setPayItem] = useState<FeeItem | null>(null);
  const [dropOpen, setDropOpen] = useState(false);
  const [reactOpen, setReactOpen] = useState(false);
  const qcProfile = useQueryClient();

  const detailQuery = useStudentDetail(id ?? null);
  const s = detailQuery.data ? studentDetailToStudent(detailQuery.data) : undefined;

  const openDocument = async (dc: Student["documents"][number]) => {
    if (dc.storagePath) {
      try {
        const url = await getDownloadUrl("student_document", id!, dc.storagePath);
        window.open(url, "_blank", "noopener");
      } catch (e) {
        toast(`Couldn't open ${dc.name}: ${e instanceof Error ? e.message : String(e)}`, "warn");
      }
    } else if (dc.dataUrl) {
      window.open(dc.dataUrl, "_blank", "noopener");
    } else {
      toast("No preview available for this file.", "warn");
    }
  };

  /*
   * IMPORTANT:
   * These hooks must run on every render.
   * They cannot appear after the loading/permission returns below.
   */
  const [gradePeriodFilter, setGradePeriodFilter] = useState("");
  const results = s ? studentResults(db, s) : [];

  const gradePeriods = useMemo(() => {
    const seen: string[] = [];
    for (const r of results) {
      if (!seen.includes(r.st.period)) {
        seen.push(r.st.period);
      }
    }
    return seen;
  }, [results]);

  useEffect(() => {
    if (
      gradePeriodFilter &&
      !gradePeriods.includes(gradePeriodFilter)
    ) {
      setGradePeriodFilter("");
    }
  }, [gradePeriods, gradePeriodFilter]);

  const filteredResults = gradePeriodFilter
    ? results.filter((r) => r.st.period === gradePeriodFilter)
    : results;

  const gradeGroups = useMemo(() => {
    const map = new Map<string, typeof results>();

    for (const r of filteredResults) {
      map.set(
        r.st.period,
        [...(map.get(r.st.period) ?? []), r]
      );
    }

    return [...map.entries()];
  }, [filteredResults]);

  if (!id) {
    return (
      <AccessDenied
        required="A valid student id"
        reason="No student record matches that address."
      />
    );
  }

  if (detailQuery.isPending) {
    return (
      <div className="mx-auto max-w-6xl">
        <SkeletonProfile />
      </div>
    );
  }

  if (!s) {
    const why =
      currentUser?.role === "teacher"
        ? "This student isn't in any class section you teach. Teacher access follows your subject assignments."
        : currentUser?.role === "guardian"
          ? "This student isn't registered under your guardian account. Guardians can only open their own children."
          : currentUser?.role === "student"
            ? "Students can only open their own record."
            : currentUser
              ? "No student record matches that address."
              : "You need to sign in to view this record.";

    return (
      <AccessDenied
        required="A valid student id or a relationship to this student"
        reason={why}
      />
    );
  }

  const isAdmin = currentUser?.role === "admin";
  const isGuardian = currentUser?.role === "guardian";
  const canEditStudent = isAdmin && hasPermission(db, currentUser, "students.edit");
  const isDropped = s.status === "dropped";
  const afterStatusChange = () => {
    setDropOpen(false);
    setReactOpen(false);
    void qcProfile.invalidateQueries();
  };
  const enr = s.enrollment;
  const att = attendanceStats(db, s.id);
  const avg = studentAverage(db, s);
  const fees = feeStats(db, s.id);
  const teachers = teachersOfStudent(db, s);
  const homework = db.homework.filter(
    (h) =>
      h.classId === enr?.classId &&
      h.sectionId === enr?.sectionId
  );

  return (
    <div className="mx-auto max-w-6xl">
      <Panel className="anim-rise overflow-hidden">
        <div className="relative bg-pine-900 px-4 py-4 sm:px-6 sm:py-5">
          <div className="pointer-events-none absolute -right-10 -top-14 h-44 w-44 rounded-full border-[18px] border-pine-800/70" />

          <div className="flex flex-wrap items-center gap-3 sm:gap-4">
            <Avatar
              student={s}
              size={56}
              className="ring-4 ring-pine-700"
            />

            <div className="min-w-0">
              <h1 className="font-display text-[21px] font-extrabold leading-tight tracking-tight text-white sm:text-[25px]">
                {fullName(s)}
              </h1>

              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <Chip className="!border-pine-700 !bg-pine-800 font-mono !text-gold-300">
                  {s.regId}
                </Chip>

                {enr && (
                  <Chip tone="gold">
                    {sectionLabel(db, enr.classId, enr.sectionId)}
                  </Chip>
                )}

                <Chip className="!border-pine-700 !bg-pine-800 !text-mint-200">
                  {s.gender}
                </Chip>

                {isDropped && <Chip tone="rust">Dropped</Chip>}

                {!isAdmin && (
                  <Chip className="!border-pine-700 !bg-pine-800 !text-mint-200">
                    <Lock className="h-3 w-3" />
                    Read-only for {currentUser?.role}
                  </Chip>
                )}
              </div>
            </div>

            <div className="ml-auto flex gap-2">
              {isAdmin && (
                <Btn
                  variant="soft"
                  size="sm"
                  onClick={() => setIdCardOpen(true)}
                >
                  <CreditCard className="h-3.5 w-3.5" />
                  ID card
                </Btn>
              )}

              {isAdmin && (
                <Btn
                  variant="gold"
                  size="sm"
                  onClick={() => setEditOpen(true)}
                >
                  <Pencil className="h-3.5 w-3.5" />
                  Edit
                </Btn>
              )}

              {canEditStudent && s.status === "active" && (
                <Btn variant="soft" size="sm" onClick={() => setDropOpen(true)}>
                  <UserMinus className="h-3.5 w-3.5" />
                  Drop
                </Btn>
              )}

              {canEditStudent && isDropped && (
                <Btn variant="gold" size="sm" onClick={() => setReactOpen(true)}>
                  <UserCheck className="h-3.5 w-3.5" />
                  Reactivate
                </Btn>
              )}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-px bg-mist sm:grid-cols-4">
          {[
            {
              label: "Attendance",
              node: groupsLoaded ? (
                <Ring
                  pct={att.pct}
                  size={42}
                  stroke={5}
                  color={
                    att.pct >= 90
                      ? "var(--color-pine-600)"
                      : "var(--color-gold-500)"
                  }
                />
              ) : (
                <Skel className="h-[42px] w-[42px] rounded-full" />
              ),
            },
            {
              label: "Average",
              node: groupsLoaded ? (
                <span className="font-display text-[20px] font-extrabold text-pine-800 dark:text-mint-100 sm:text-[24px]">
                  {avg != null ? `${avg}%` : "—"}
                </span>
              ) : (
                <Skel className="h-6 w-12" />
              ),
            },
            {
              label: "Grade",
              node: groupsLoaded ? (
                <span className="font-display text-[20px] font-extrabold text-ink sm:text-[24px]">
                  {avg != null
                    ? gradeFor(avg, db.grading).grade
                    : "—"}
                </span>
              ) : (
                <Skel className="h-6 w-8" />
              ),
            },
            {
              label: "Guardian",
              node: (
                <span className="text-[13px] font-bold text-ink">
                  {guardianOfStudent(db, s.id)?.name ??
                    s.guardian.father}
                </span>
              ),
            },
          ].map((x) => (
            <div
              key={x.label}
              className="bg-card px-3.5 py-3 sm:px-4"
            >
              <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.12em] text-soft">
                {x.label}
              </p>
              {x.node}
            </div>
          ))}
        </div>
      </Panel>

      <div className="anim-rise mt-4">
        <Tabs
          tabs={[
            {
              id: "overview",
              label: "Overview",
              icon: <UserIcon className="h-3.5 w-3.5" />,
            },
            {
              id: "grades",
              label: "Grades",
              icon: <FileBarChart2 className="h-3.5 w-3.5" />,
            },
            {
              id: "attendance",
              label: "Attendance",
              icon: <CalendarCheck2 className="h-3.5 w-3.5" />,
            },
            {
              id: "assignments",
              label: "Assignments",
              icon: <Notebook className="h-3.5 w-3.5" />,
            },
            ...(isAdmin || isGuardian
              ? [
                  {
                    id: "fees",
                    label: "Fees",
                    icon: <Wallet className="h-3.5 w-3.5" />,
                  },
                ]
              : []),
            {
              id: "documents",
              label: "Documents",
              icon: <Inbox className="h-3.5 w-3.5" />,
            },
            {
              id: "history",
              label: "History",
              icon: <History className="h-3.5 w-3.5" />,
            },
          ]}
          active={tab}
          onChange={setTab}
        />
      </div>

      <div className="mt-4 space-y-4">
        {!groupsLoaded && tab !== "overview" ? (
          <SkeletonPanel rows={5} />
        ) : (
          <>
            {tab === "overview" && (
              <div className="anim-rise grid gap-4 md:grid-cols-3">
                <Panel className="p-5">
                  <h3 className="mb-3 font-display text-[14px] font-bold">
                    Personal
                  </h3>
                  <dl className="space-y-2.5 text-[13px]">
                    <div>
                      <dt className="text-[10.5px] font-bold uppercase tracking-wider text-soft">
                        Date of birth
                      </dt>
                      <dd className="font-semibold text-ink">
                        {fmtDate(s.dob)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10.5px] font-bold uppercase tracking-wider text-soft">
                        Address
                      </dt>
                      <dd className="font-semibold text-ink">
                        {s.address || "—"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10.5px] font-bold uppercase tracking-wider text-soft">
                        Student email
                      </dt>
                      <dd className="font-semibold text-ink">
                        {s.email || "—"}
                      </dd>
                    </div>
                  </dl>
                </Panel>

                <Panel className="p-5">
                  <h3 className="mb-3 font-display text-[14px] font-bold">
                    Family
                  </h3>
                  <dl className="space-y-2.5 text-[13px]">
                    <div>
                      <dt className="text-[10.5px] font-bold uppercase tracking-wider text-soft">
                        Guardian ({s.guardian.relation})
                      </dt>
                      <dd className="font-semibold text-ink">
                        {s.guardian.father}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10.5px] font-bold uppercase tracking-wider text-soft">
                        Mother
                      </dt>
                      <dd className="font-semibold text-ink">
                        {s.guardian.mother || "—"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10.5px] font-bold uppercase tracking-wider text-soft">
                        Phone
                      </dt>
                      <dd className="font-semibold text-ink">
                        {s.guardian.phone || "—"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10.5px] font-bold uppercase tracking-wider text-soft">
                        Linked account
                      </dt>
                      <dd>
                        {guardianOfStudent(db, s.id) ? (
                          <Chip tone="gold">
                            <Baby className="h-3 w-3" />
                            {guardianOfStudent(db, s.id)!.username}
                          </Chip>
                        ) : (
                          <Chip tone="gray">none</Chip>
                        )}
                      </dd>
                    </div>
                  </dl>
                </Panel>

                <Panel className="p-5">
                  <h3 className="mb-3 font-display text-[14px] font-bold">
                    Placement & teachers
                  </h3>
                  <dl className="space-y-2.5 text-[13px]">
                    <div>
                      <dt className="text-[10.5px] font-bold uppercase tracking-wider text-soft">
                        Class
                      </dt>
                      <dd className="font-semibold text-ink">
                        {enr
                          ? sectionLabel(
                              db,
                              enr.classId,
                              enr.sectionId
                            )
                          : "—"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10.5px] font-bold uppercase tracking-wider text-soft">
                        Admitted
                      </dt>
                      <dd className="font-semibold text-ink">
                        {fmtDate(s.admission.date)} ·{" "}
                        {s.admission.type}
                      </dd>
                    </div>
                    <div>
                      <dt className="mb-1 text-[10.5px] font-bold uppercase tracking-wider text-soft">
                        Teachers
                      </dt>
                      <dd className="flex flex-wrap gap-1">
                        {teachers.map(
                          ({ teacher, subjectIds }) => (
                            <Chip
                              key={teacher.id}
                              tone="pine"
                            >
                              {teacher.name} ·{" "}
                              {subjectIds
                                .map(
                                  (x) =>
                                    getSubject(db, x)?.code
                                )
                                .join("/")}
                            </Chip>
                          )
                        )}
                      </dd>
                    </div>
                  </dl>
                </Panel>
              </div>
            )}

            {tab === "grades" && (
              <Panel className="anim-rise overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-mist px-5 py-3.5">
                  <div>
                    <h3 className="font-display text-[15px] font-bold">
                      Assessment results
                    </h3>
                    <p className="text-[11.5px] text-soft">
                      Totals and percentages are weighted from each
                      subject's assessment structure.
                    </p>
                  </div>

                  {gradePeriods.length > 1 && (
                    <Field label="Term" className="w-44">
                      <Select
                        value={gradePeriodFilter}
                        onChange={(e) =>
                          setGradePeriodFilter(e.target.value)
                        }
                      >
                        <option value="">All terms</option>
                        {gradePeriods.map((p) => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  )}
                </div>

                <div className="overflow-x-auto">
                  <table className="academic-results-table w-full min-w-[760px]">
                    <thead className="border-b border-mist bg-paper/60">
                      <tr>
                        <th className={`${thCls()} whitespace-nowrap`}>
                          Subject
                        </th>
                        <th
                          className={`${thCls()} min-w-[220px] whitespace-nowrap`}
                        >
                          Structure
                        </th>
                        <th
                          className={`${thCls()} w-[100px] whitespace-nowrap`}
                        >
                          %
                        </th>
                        <th
                          className={`${thCls()} w-[100px] whitespace-nowrap`}
                        >
                          Grade
                        </th>
                        <th
                          className={`${thCls()} min-w-[120px] whitespace-nowrap`}
                        >
                          Position
                        </th>
                      </tr>
                    </thead>

                    {gradeGroups.map(([period, rows]) => (
                      <tbody
                        key={period}
                        className="divide-y divide-mist/70"
                      >
                        <tr className="bg-paper/70">
                          <td
                            colSpan={5}
                            className="px-3 py-1.5 text-[10.5px] font-bold uppercase tracking-[0.1em] text-soft"
                          >
                            {period}
                          </td>
                        </tr>

                        {rows.map(({ st, calc, subject }) => {
                          const ranks = structureRanks(db, st);
                          const band = gradeFor(
                            calc.pct,
                            db.grading
                          );

                          return (
                            <tr
                              key={st.id}
                              className="transition-colors hover:bg-pine-50/50"
                            >
                              <td
                                className={`${tdCls()} whitespace-nowrap`}
                              >
                                <span className="flex items-center gap-2 whitespace-nowrap font-bold text-ink">
                                  <span
                                    className="h-4 w-1 shrink-0 rounded-full"
                                    style={{
                                      background:
                                        subject?.color,
                                    }}
                                  />
                                  {subject?.name}
                                </span>
                              </td>

                              <td
                                className={`${tdCls()} min-w-[220px] whitespace-nowrap text-[11.5px] text-soft`}
                              >
                                {st.items
                                  .map((i) => i.name)
                                  .join(" · ")}
                              </td>

                              <td
                                className={`${tdCls()} whitespace-nowrap font-mono text-[12.5px] font-bold ${
                                  calc.complete
                                    ? "text-pine-800 dark:text-mint-100"
                                    : "text-gold-600 dark:text-gold-400"
                                }`}
                              >
                                {calc.complete
                                  ? `${calc.pct}%`
                                  : "in progress"}
                              </td>

                              <td
                                className={`${tdCls()} whitespace-nowrap`}
                              >
                                {calc.complete ? (
                                  <Chip
                                    tone={
                                      calc.pct >= 80
                                        ? "pine"
                                        : calc.pct >= 50
                                          ? "gold"
                                          : "rust"
                                    }
                                  >
                                    {band.grade}
                                  </Chip>
                                ) : (
                                  "—"
                                )}
                              </td>

                              <td
                                className={`${tdCls()} whitespace-nowrap text-soft`}
                              >
                                {calc.complete &&
                                ranks[s.id]
                                  ? `${ordinal(
                                      ranks[s.id]
                                    )} of ${
                                      Object.keys(ranks)
                                        .length
                                    }`
                                  : "—"}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    ))}

                    {gradeGroups.length === 0 && (
                      <tbody>
                        <tr>
                          <td
                            colSpan={5}
                            className="px-5 py-10 text-center text-[12.5px] text-soft"
                          >
                            No assessment structures for this class
                            yet.
                          </td>
                        </tr>
                      </tbody>
                    )}
                  </table>
                </div>
              </Panel>
            )}

            {tab === "attendance" && (
              <div className="anim-rise grid gap-4 md:grid-cols-3">
                <Panel className="flex flex-col items-center justify-center gap-2 p-6">
                  <Ring
                    pct={att.pct}
                    size={110}
                    stroke={9}
                    color={
                      att.pct >= 90
                        ? "var(--color-pine-600)"
                        : att.pct >= 75
                          ? "var(--color-gold-500)"
                          : "var(--color-rust-500)"
                    }
                  />
                  <p className="font-display text-[15px] font-bold">
                    Overall attendance
                  </p>
                  <div className="mt-1 flex gap-2">
                    <Chip tone="pine">
                      {att.present} present
                    </Chip>
                    <Chip tone="gold">
                      {att.late} late
                    </Chip>
                    {att.excused > 0 && <Chip tone="steel">{att.excused} excused</Chip>}
                    <Chip tone="rust">
                      {att.absent} absent
                    </Chip>
                  </div>
                </Panel>

                <Panel className="overflow-hidden md:col-span-2">
                  <div className="border-b border-mist px-5 py-3.5">
                    <h3 className="font-display text-[15px] font-bold">
                      Register history
                    </h3>
                  </div>
                  <ul className="max-h-[360px] divide-y divide-mist/70 overflow-y-auto">
                    {db.attendance
                      .filter(
                        (r) =>
                          r.classId === enr?.classId &&
                          r.sectionId === enr?.sectionId &&
                          r.marks[s.id]
                      )
                      .sort((a, b) =>
                        b.date.localeCompare(a.date)
                      )
                      .map((r) => (
                        <li
                          key={r.date}
                          className="flex items-center justify-between px-5 py-2.5"
                        >
                          <span className="text-[13px] font-semibold text-ink">
                            {fmtDate(r.date)}
                          </span>
                          <Chip
                            tone={
                              r.marks[s.id] === "present"
                                ? "pine"
                                : r.marks[s.id] === "late"
                                  ? "gold"
                                  : r.marks[s.id] === "excused"
                                    ? "steel"
                                    : "rust"
                            }
                          >
                            {r.marks[s.id]}
                          </Chip>
                        </li>
                      ))}

                    {db.attendance.filter(
                      (r) => r.marks[s.id]
                    ).length === 0 && (
                      <li className="px-5 py-10 text-center text-[12.5px] text-soft">
                        No registers recorded yet.
                      </li>
                    )}
                  </ul>
                </Panel>
              </div>
            )}

            {tab === "assignments" && (
              <Panel className="anim-rise overflow-hidden">
                <ul className="divide-y divide-mist/70">
                  {homework.map((h) => {
                    const done = h.submitted.includes(s.id);

                    return (
                      <li
                        key={h.id}
                        className="flex items-center gap-3 px-5 py-3"
                      >
                        <span
                          className="h-8 w-1 shrink-0 rounded-full"
                          style={{
                            background:
                              getSubject(
                                db,
                                h.subjectId
                              )?.color,
                          }}
                        />

                        <div className="min-w-0 flex-1">
                          <p className="text-[13.5px] font-bold text-ink">
                            {h.title}
                          </p>
                          <p className="text-[11.5px] text-soft">
                            {getSubject(
                              db,
                              h.subjectId
                            )?.name}{" "}
                            · issued {fmtDate(h.issued)} · due{" "}
                            {fmtDate(h.due)}
                          </p>
                        </div>

                        <Chip
                          tone={
                            done
                              ? "pine"
                              : h.due < todayISO()
                                ? "rust"
                                : "gold"
                          }
                        >
                          {done
                            ? "Submitted"
                            : h.due < todayISO()
                              ? "Overdue"
                              : "Pending"}
                        </Chip>
                      </li>
                    );
                  })}

                  {homework.length === 0 && (
                    <li className="px-5 py-10 text-center text-[12.5px] text-soft">
                      No assignments for this class yet.
                    </li>
                  )}
                </ul>
              </Panel>
            )}

            {tab === "fees" && (
              <Panel className="anim-rise overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-mist px-4 py-3.5 sm:px-5">
                  <h3 className="font-display text-[15px] font-bold">
                    Fee ledger
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    <Chip tone="gray">
                      Billed ETB {fees.billed.toLocaleString()}
                    </Chip>
                    <Chip tone="pine">
                      Paid ETB {fees.paid.toLocaleString()}
                    </Chip>
                    <Chip
                      tone={
                        fees.outstanding > 0
                          ? "rust"
                          : "pine"
                      }
                    >
                      Due ETB{" "}
                      {fees.outstanding.toLocaleString()}
                    </Chip>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full min-w-[540px]">
                    <thead className="border-b border-mist bg-paper/60">
                      <tr>
                        <th className={thCls()}>Item</th>
                        <th className={thCls()}>Amount</th>
                        <th className={thCls()}>Paid</th>
                        <th className={thCls()}>Due</th>
                        <th className={thCls()}>Status</th>
                        {isGuardian && (
                          <th className={thCls()}></th>
                        )}
                      </tr>
                    </thead>

                    <tbody className="divide-y divide-mist/70">
                      {fees.items.map((f) => {
                        const pending =
                          pendingRequestFor(db, f.id);
                        const due = f.amount - f.paid > 0;

                        return (
                          <tr key={f.id}>
                            <td
                              className={`${tdCls()} font-bold text-ink`}
                            >
                              {f.label}
                            </td>
                            <td
                              className={`${tdCls()} font-mono text-[12px]`}
                            >
                              ETB{" "}
                              {f.amount.toLocaleString()}
                            </td>
                            <td
                              className={`${tdCls()} font-mono text-[12px]`}
                            >
                              ETB{" "}
                              {f.paid.toLocaleString()}
                            </td>
                            <td
                              className={`${tdCls()} text-soft`}
                            >
                              {f.id.startsWith("pen-") ? "Late fee" : windowText(f.dueFrom, f.due)}
                              {(f.penaltyPerDay ?? 0) > 0 && (
                                <span className="block text-[10.5px] text-rust-600 dark:text-ember-400">Late fee Br {f.penaltyPerDay!.toLocaleString()}/day</span>
                              )}
                            </td>
                            <td className={tdCls()}>
                              {pending ? (
                                <Chip tone="gold">
                                  Pending review
                                </Chip>
                              ) : due ? (
                                <Chip tone="rust">
                                  ETB{" "}
                                  {(
                                    f.amount - f.paid
                                  ).toLocaleString()}{" "}
                                  due
                                </Chip>
                              ) : (
                                <Chip tone="pine">
                                  Settled
                                </Chip>
                              )}
                            </td>
                            {isGuardian && (
                              <td
                                className={`${tdCls()} text-right`}
                              >
                                {due && !pending && (
                                  <Btn
                                    size="sm"
                                    variant="soft"
                                    onClick={() =>
                                      setPayItem(f)
                                    }
                                  >
                                    <Wallet className="h-3.5 w-3.5" />
                                    Pay
                                  </Btn>
                                )}
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </Panel>
            )}

            {tab === "documents" && (
              <Panel className="anim-rise overflow-hidden">
                <ul className="divide-y divide-mist/70">
                  {s.documents.map((dc) => (
                    <li
                      key={dc.id}
                      className="flex items-center gap-3 px-5 py-3"
                    >
                      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-pine-100 text-pine-700 dark:text-mint-200">
                        <Notebook className="h-4 w-4" />
                      </span>

                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-bold text-ink">
                          {dc.name}
                        </p>
                        <p className="text-[11px] text-soft">
                          {dc.kind} · {dc.size} ·{" "}
                          {fmtDate(dc.date)}
                        </p>
                      </div>

                      <Chip tone="gray">{dc.kind}</Chip>

                      {(dc.storagePath || dc.dataUrl) && (
                        <Btn
                          size="sm"
                          variant="soft"
                          onClick={() =>
                            openDocument(dc)
                          }
                        >
                          <Eye className="h-3.5 w-3.5" />
                          Open
                        </Btn>
                      )}
                    </li>
                  ))}

                  {s.documents.length === 0 && (
                    <li className="px-5 py-10 text-center text-[12.5px] text-soft">
                      No documents on file.
                    </li>
                  )}
                </ul>
              </Panel>
            )}

            {tab === "history" && (
              <Panel className="anim-rise p-6">
                <h3 className="mb-1 font-display text-[15px] font-bold">
                  Academic history
                </h3>
                <p className="mb-5 text-[12px] text-soft">
                  Placements are appended each year — the record is
                  never overwritten.
                </p>

                <ol className="relative ml-3 space-y-5 border-l-2 border-pine-200 pl-6">
                  {[...s.history]
                    .sort((a, b) =>
                      a.yearId.localeCompare(b.yearId)
                    )
                    .map((h, i, arr) => {
                      const yr = db.years.find(
                        (y) => y.id === h.yearId
                      );
                      const current =
                        i === arr.length - 1;

                      return (
                        <li
                          key={h.yearId + i}
                          className="relative"
                        >
                          <span
                            className={`absolute -left-[31px] top-1 h-4 w-4 rounded-full border-4 ${
                              current
                                ? "border-gold-300 bg-gold-500"
                                : "border-pine-200 bg-pine-600"
                            }`}
                          />
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[12px] font-bold text-pine-700 dark:text-mint-200">
                              {fmtYear(yr)}
                            </span>
                            <span className="font-display text-[15px] font-bold text-ink">
                              {sectionLabel(
                                db,
                                h.classId,
                                h.sectionId
                              )}
                            </span>
                            {current && (
                              <Chip tone="gold">
                                Current year
                              </Chip>
                            )}
                          </div>
                        </li>
                      );
                    })}
                </ol>
              </Panel>
            )}
          </>
        )}
      </div>

      {editOpen && isAdmin && (
        <RegistrationWizard
          student={s}
          onClose={() => setEditOpen(false)}
        />
      )}

      {idCardOpen && (
        <IDCardModal
          student={s}
          onClose={() => setIdCardOpen(false)}
        />
      )}

      {dropOpen && <DropStudentModal student={s} onClose={() => setDropOpen(false)} onDone={afterStatusChange} />}
      {reactOpen && (
        <ReactivateStudentModal
          studentId={s.id}
          name={shortName(s)}
          classId={enr?.classId}
          sectionId={enr?.sectionId}
          onClose={() => setReactOpen(false)}
          onDone={afterStatusChange}
        />
      )}

      {payItem && (
        <PayFeeModal
          student={s}
          item={payItem}
          onClose={() => setPayItem(null)}
        />
      )}
    </div>
  );
}

/* Guardian self-service: pick the school's bank account, copy it, pay outside
   the app, then upload the receipt here. Lands as a pending request — it
   never touches fee_items.paid until an admin reviews the receipt and
   approves it (guardians don't hold fees.manage, so they couldn't write
   fee_items directly even if this tried to). */
/* ------------------------------------------------ dropped students */
const rpcErr = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Please try again.");

function DropStudentModal({ student, onClose, onDone }: { student: Student; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await callRpc("drop_student", { p_student_id: student.id, p_reason: reason.trim() || null });
      toast(`${shortName(student)} was dropped. Find them under Dropped students.`, "ok");
      onDone();
    } catch (e) {
      toast(rpcErr(e), "warn");
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Drop ${shortName(student)}?`}
      onClose={onClose}
      footer={<>
        <Btn variant="soft" onClick={onClose}>Cancel</Btn>
        <Btn variant="danger" busy={busy} onClick={submit}>Drop student</Btn>
      </>}
    >
      <p className="text-[13px] leading-relaxed text-soft">
        A dropped student is removed from attendance, marks, fees, homework and promotion, and is moved to the Dropped students page.
        Their past records are kept, and you can reactivate them at any time.
      </p>
      <Field label="Reason (optional)" className="mt-3">
        <TextArea rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Moved away, stopped attending…" />
      </Field>
    </Modal>
  );
}

function ReactivateStudentModal({ studentId, name, classId, sectionId, onClose, onDone }: {
  studentId: string; name: string; classId?: string; sectionId?: string; onClose: () => void; onDone: () => void;
}) {
  const { db, toast } = useApp();
  const [cls, setCls] = useState(classId ?? "");
  const [sec, setSec] = useState(sectionId ?? "");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await callRpc("reactivate_student", { p_student_id: studentId, p_class_id: cls || null, p_section_id: sec || null });
      toast(`${name} is active again.`, "ok");
      onDone();
    } catch (e) {
      toast(rpcErr(e), "warn");
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Reactivate ${name}?`}
      onClose={onClose}
      footer={<>
        <Btn variant="soft" onClick={onClose}>Cancel</Btn>
        <Btn variant="gold" busy={busy} disabled={!cls || !sec} onClick={submit}>Reactivate</Btn>
      </>}
    >
      <p className="text-[13px] leading-relaxed text-soft">
        The student returns to the current academic year and takes part in attendance, marks and fees again. Choose the class and section to place them in.
      </p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Field label="Grade">
          <Select value={cls} onChange={(e) => { setCls(e.target.value); setSec(""); }}>
            <option value="">Select…</option>
            {db.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Section">
          <Select value={sec} onChange={(e) => setSec(e.target.value)} disabled={!cls}>
            <option value="">Select…</option>
            {getClass(db, cls)?.sections.map((x) => <option key={x.id} value={x.id}>Section {x.name}</option>)}
          </Select>
        </Field>
      </div>
    </Modal>
  );
}

interface DroppedRow {
  student_id: string; reg_no: string; full_name: string; gender: string; photo_path: string | null; guardian_phone: string | null;
  class_id: string | null; section_id: string | null; dropped_at: string | null; dropped_reason: string | null; total_count: number;
}

export function DroppedStudentsPage() {
  const { db, currentUser } = useApp();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const [target, setTarget] = useState<DroppedRow | null>(null);
  const PAGE = 50;
  const canEdit = hasPermission(db, currentUser, "students.edit");

  const query = useQuery({
    queryKey: ["students-dropped", q.trim(), page],
    queryFn: () => callRpc<DroppedRow[]>("list_dropped_students", { p_search: q.trim() || null, p_limit: PAGE, p_offset: page * PAGE }),
    placeholderData: (prev) => prev,
  });
  const rows = query.data ?? [];
  const total = rows[0]?.total_count ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE));

  if (!hasPermission(db, currentUser, "students.view")) {
    return <AccessDenied required="students.view" reason="Your role doesn't include this permission. Ask an administrator to grant it." />;
  }

  return (
    <div className="mx-auto max-w-6xl">
      <PageHead kicker="People" title="Dropped students" sub={`${total} dropped. They take part in no school activity until reactivated; their records are kept.`} />
      <Panel className="anim-rise overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-mist px-4 py-3">
          <div className="relative min-w-[200px] flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
            <TextInput value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} placeholder="Search name or student ID…" className="!pl-9" />
          </div>
        </div>
        {query.isPending && !rows.length ? (
          <div className="p-3"><SkeletonPanel bare rows={5} /></div>
        ) : rows.length === 0 ? (
          <EmptyState icon={<UserMinus className="h-5 w-5" />} title="No dropped students" body="Students you drop appear here until you reactivate them." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px]">
              <thead className="border-b border-mist bg-paper/60">
                <tr>
                  <th className={thCls()}>Student</th>
                  <th className={thCls()}>Last class</th>
                  <th className={`${thCls()} hidden sm:table-cell`}>Dropped on</th>
                  <th className={`${thCls()} hidden md:table-cell`}>Reason</th>
                  <th className={thCls()}></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-mist/70">
                {rows.map((r) => (
                  <tr key={r.student_id} onClick={() => nav(`/admin/students/${r.student_id}`)} className="cursor-pointer transition-colors hover:bg-pine-50/70">
                    <td className={tdCls()}>
                      <span className="block font-bold text-ink">{r.full_name}</span>
                      <span className="font-mono text-[11px] text-soft">{r.reg_no}</span>
                    </td>
                    <td className={tdCls()}>{r.class_id && r.section_id ? <Chip tone="gray">{sectionShort(db, r.class_id, r.section_id)}</Chip> : <span className="text-soft">—</span>}</td>
                    <td className={`${tdCls()} hidden text-soft sm:table-cell`}>{r.dropped_at ? fmtDate(r.dropped_at) : "—"}</td>
                    <td className={`${tdCls()} hidden max-w-[240px] truncate text-soft md:table-cell`}>{r.dropped_reason || "—"}</td>
                    <td className={`${tdCls()} text-right whitespace-nowrap`} onClick={(e) => e.stopPropagation()}>
                      {canEdit && <Btn size="sm" variant="gold" onClick={() => setTarget(r)}><UserCheck className="h-3.5 w-3.5" /> Reactivate</Btn>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {rows.length > 0 && pageCount > 1 && (
          <div className="flex items-center justify-end gap-2 border-t border-mist bg-paper/40 px-4 py-3">
            <Btn size="sm" variant="soft" disabled={page <= 0 || query.isFetching} onClick={() => setPage((p) => Math.max(0, p - 1))}>Previous</Btn>
            <span className="min-w-[86px] text-center font-mono text-[11px] text-soft">Page {page + 1} / {pageCount}</span>
            <Btn size="sm" variant="soft" disabled={page + 1 >= pageCount || query.isFetching} onClick={() => setPage((p) => p + 1)}>Next</Btn>
          </div>
        )}
      </Panel>
      {target && (
        <ReactivateStudentModal
          studentId={target.student_id}
          name={target.full_name}
          classId={target.class_id ?? undefined}
          sectionId={target.section_id ?? undefined}
          onClose={() => setTarget(null)}
          onDone={() => { setTarget(null); void qc.invalidateQueries(); }}
        />
      )}
    </div>
  );
}

function PayFeeModal({
  student,
  item,
  onClose,
}: {
  student: Student;
  item: FeeItem;
  onClose: () => void;
}) {
  const { db, currentUser, update, toast } = useApp();
  const accounts = db.settings.bankAccounts ?? [];

  const [accountId, setAccountId] = useState(
    accounts[0]?.id ?? ""
  );
  const [reference, setReference] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(
    null
  );
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [reading, setReading] = useState(false);
  const [scanPhase, setScanPhase] = useState<ScanPhase | null>(null);
  const [scanDetail, setScanDetail] = useState("");
  const [found, setFound] = useState<{ amount?: number; reference?: string } | null>(null);

  const outstanding = item.amount - item.paid;
  const account = accounts.find((a) => a.id === accountId);

  useEffect(
    () => () => {
      if (previewUrl?.startsWith("blob:")) {
        URL.revokeObjectURL(previewUrl);
      }
    },
    [previewUrl]
  );

  const copyAccount = async () => {
    if (!account) return;

    try {
      await navigator.clipboard.writeText(
        account.accountNumber
      );
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast("Couldn't copy the account number.", "warn");
    }
  };

  const pickFile = (next: File | null) => {
    if (previewUrl?.startsWith("blob:")) {
      URL.revokeObjectURL(previewUrl);
    }

    setFile(next);
    setPreviewUrl(
      next ? URL.createObjectURL(next) : null
    );
    setFound(null);
    if (next && canReadReceipt(next)) void scan(next);
  };

  /** Reads the amount + reference off the receipt photo and pre-fills the empty reference (still editable). */
  const scan = async (f: File) => {
    setReading(true); setScanPhase("scanning");
    const t0 = Date.now();
    let ok = false; let detail = "";
    try {
      const r = await readReceipt(f);
      setFound({ amount: r.amount, reference: r.reference });
      ok = Boolean(r.amount || r.reference);
      detail = [r.amount ? `ETB ${r.amount.toLocaleString()}` : "", r.reference ? `ref ${r.reference}` : ""].filter(Boolean).join(" · ");
      if (r.reference) setReference((cur) => (cur.trim() ? cur : r.reference!));
    } catch {
      setFound({});
    } finally {
      const rest = 2400 - (Date.now() - t0);   // keep the scan visible for one full laser pass
      if (rest > 0) await new Promise((res) => setTimeout(res, rest));
      setReading(false); setScanDetail(detail); setScanPhase(ok ? "success" : "fail");
      setTimeout(() => setScanPhase(null), ok ? 2200 : 2400);
    }
  };

  const submit = async () => {
    if (!account) {
      toast("Choose the bank account.", "warn");
      return;
    }

    if (!file) {
      toast("Choose the receipt file first.", "warn");
      return;
    }

    setBusy(true);

    try {
      let receiptPath: string | undefined;
      let receiptDataUrl: string | undefined;

      if (isStorageConfigured) {
        const { key } = await uploadFile({
          file,
          ownerType: "fee_receipt",
          ownerId: student.id,
          kind: "receipt",
        });
        receiptPath = key;
      } else {
        receiptDataUrl = await new Promise<string>(
          (resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(String(r.result));
            r.onerror = () =>
              reject(
                new Error("Couldn't read the file.")
              );
            r.readAsDataURL(file);
          }
        );
      }

      update((d) => {
        d.paymentRequests.push({
          id: uid(),
          studentId: student.id,
          feeItemId: item.id,
          amount: outstanding,
          bankAccountId: account.id,
          bankName: account.bankName,
          reference:
            reference.trim() || undefined,
          receiptPath,
          receiptDataUrl,
          receiptName: file.name,
          submittedBy: currentUser?.id ?? "",
          submittedByName: currentUser?.name,
          submittedAt: new Date().toISOString(),
          status: "pending",
        });
      });

      setSubmitted(true);
      toast("Receipt submitted for review.");
    } catch (e) {
      toast(
        `Couldn't upload the receipt: ${
          e instanceof Error ? e.message : String(e)
        }`,
        "warn"
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Pay — ${item.label}`}
      kicker={`Outstanding · ETB ${outstanding.toLocaleString()}`}
      onClose={onClose}
      footer={
        submitted ? (
          <Btn variant="gold" onClick={onClose}>Done</Btn>
        ) : (
          <>
            <Btn variant="soft" onClick={onClose}>
              Cancel
            </Btn>
            <Btn variant="gold" onClick={submit} busy={busy}>
              <Wallet className="h-4 w-4" />
              Upload receipt
            </Btn>
          </>
        )
      }
    >
      {submitted ? (
        <div className="space-y-3">
          <div className="rounded-xl border border-pine-200 bg-pine-50 px-4 py-3 text-center">
            <p className="text-[13px] font-bold text-pine-800 dark:text-mint-100">
              Receipt uploaded
            </p>
            <p className="mt-1 text-[11.5px] text-pine-700 dark:text-mint-200">
              The school will review it before the payment is
              confirmed.
            </p>
          </div>

          {previewUrl && (
            <div className="overflow-hidden rounded-xl border border-mist bg-paper/50 p-2">
              {file?.type === "application/pdf" ? (
                <iframe
                  src={previewUrl}
                  title="Receipt preview"
                  className="h-80 w-full rounded-lg"
                />
              ) : (
                <img
                  src={previewUrl}
                  alt="Receipt preview"
                  className="mx-auto max-h-80 w-full rounded-lg object-contain"
                />
              )}
            </div>
          )}
        </div>
      ) : accounts.length === 0 ? (
        <p className="py-8 text-center text-[12.5px] text-soft">
          No bank account is available yet.
        </p>
      ) : (
        <div className="space-y-3">
          <div className="rounded-xl border border-mist bg-paper/60 p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-[10px] font-bold uppercase tracking-wider text-soft">
                  Pay into
                </p>
                <p className="mt-0.5 truncate text-[13px] font-bold text-ink">
                  {account?.bankName} · {account?.accountName}
                </p>
                <p className="mt-1 font-mono text-[13.5px] font-extrabold text-ink">
                  {account?.accountNumber}
                </p>
              </div>

              <Btn
                size="sm"
                variant={copied ? "soft" : "gold"}
                onClick={copyAccount}
              >
                {copied ? "Copied" : "Copy"}
              </Btn>
            </div>
          </div>

          <Field label="Bank account">
            <Select
              value={accountId}
              onChange={(e) =>
                setAccountId(e.target.value)
              }
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.bankName} — {a.accountName}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Reference" className="mt-2">
            <TextInput
              value={reference}
              onChange={(e) =>
                setReference(e.target.value)
              }
              placeholder="Optional transaction/slip number"
            />
          </Field>

          <Field label="Receipt" required className="mt-2">
            <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-mist bg-paper/40 px-4 py-5 text-center hover:bg-paper">
              <Wallet className="h-5 w-5 text-soft" />
              <span className="mt-1.5 text-[12.5px] font-bold text-ink">
                Choose photo or PDF
              </span>
              <span className="mt-0.5 text-[10.5px] text-soft">
                Up to 10 MB
              </span>
              <input
                type="file"
                accept="image/*,.pdf"
                className="hidden"
                onChange={(e) =>
                  pickFile(
                    e.currentTarget.files?.[0] ??
                      null
                  )
                }
              />
            </label>

            {file && previewUrl && (
              <div className="mt-2 overflow-hidden rounded-xl border border-mist bg-paper/50 p-2">
                {file.type === "application/pdf" ? (
                  <iframe
                    src={previewUrl}
                    title="Receipt preview"
                    className="h-64 w-full rounded-lg"
                  />
                ) : (
                  <>
                    <img
                      src={previewUrl}
                      alt="Receipt preview"
                      className="mx-auto max-h-64 w-full rounded-lg object-contain"
                    />
                    {scanPhase && <ScanOverlay src={previewUrl} phase={scanPhase} detail={scanDetail} />}
                  </>
                )}
                <p className="mt-1 px-1 text-[10.5px] text-soft">
                  {file.name}
                </p>
              </div>
            )}
            {file && reading && (
              <p className="mt-1.5 text-[12px] font-semibold text-soft">Reading the receipt…</p>
            )}
            {file && !reading && found && (found.amount || found.reference) && (
              <p className="mt-1.5 rounded-lg bg-pine-50 px-3 py-2 text-[12px] text-pine-800 dark:text-mint-100">
                Read from the receipt: {found.amount ? <b>ETB {found.amount.toLocaleString()}</b> : "no amount"}
                {found.reference ? <> · ref <b className="font-mono">{found.reference}</b></> : ""}. Please check it is right.
                {found.amount && Math.abs(found.amount - outstanding) > 0.001 ? (
                  <span className="block font-semibold text-rust-700 dark:text-ember-300">
                    The receipt amount is different from the outstanding amount (ETB {outstanding.toLocaleString()}).
                  </span>
                ) : null}
              </p>
            )}
            {file && !reading && found && !found.amount && !found.reference && (
              <p className="mt-1.5 text-[12px] text-soft">Couldn't read this photo — please type the reference above.</p>
            )}
            {file && !canReadReceipt(file) && (
              <p className="mt-1.5 text-[12px] text-soft">PDF receipts can't be read automatically — please type the reference.</p>
            )}
          </Field>
        </div>
      )}
    </Modal>
  );
}

/* Guardian-facing overview across every registered child */
export function GuardianFeesPage() {
  const { t } = useT();
  const { db, currentUser } = useApp();
  const groupsLoaded = useLazyGroups("fees");

  /*
   * IMPORTANT:
   * Keep this hook before the permission return.
   */
  const [
    payItem,
    setPayItem,
  ] = useState<{
    student: Student;
    item: FeeItem;
  } | null>(null);

  if (
    !hasPermission(
      db,
      currentUser,
      "fees.view_children"
    )
  ) {
    return (
      <AccessDenied
        required="fees.view_children"
        reason="You don't have permission to view fees."
      />
    );
  }

  const printFamilyReceipt = async (s: Student, fees: ReturnType<typeof feeStats>) => {
    const [{ buildFamilyReceiptPdf }, { loadSchoolLogo }] = await Promise.all([import("../lib/purchaseSlipPdf"), import("../lib/pdfLogo")]);
    const doc = await buildFamilyReceiptPdf({
      regId: s.regId, studentName: fullName(s), className: s.enrollment ? sectionShort(db, s.enrollment.classId, s.enrollment.sectionId) : undefined, date: todayISO(),
      items: fees.items.map((f) => ({ label: f.label, due: f.due || undefined, billed: f.amount, paid: f.paid })),
    }, { schoolName: db.settings.schoolName, logo: await loadSchoolLogo(db.settings) });
    doc.save(`Family-receipt-${s.regId}.pdf`);
  };

  const kids = childrenOf(db, currentUser);

  const totals = kids.reduce(
    (acc, s) => {
      const f = feeStats(db, s.id);
      acc.billed += f.billed;
      acc.paid += f.paid;
      acc.outstanding += f.outstanding;
      return acc;
    },
    { billed: 0, paid: 0, outstanding: 0 }
  );

  return (
    <div className="mx-auto max-w-4xl">
      <PageHead
        kicker="Finance"
        title="Fees"
        sub="Fee ledgers for your registered children."
      />

      {!groupsLoaded ? (
        <SkeletonPanel
          rows={Math.min(kids.length || 3, 6)}
        />
      ) : (
        <>
          <div className="anim-rise mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Stat
              label="Billed"
              value={`ETB ${totals.billed.toLocaleString()}`}
              tone="steel"
              icon={
                <CreditCard className="h-4.5 w-4.5" />
              }
            />
            <Stat
              label="Paid"
              value={`ETB ${totals.paid.toLocaleString()}`}
              tone="pine"
              icon={
                <Wallet className="h-4.5 w-4.5" />
              }
            />
            <Stat
              label="Outstanding"
              value={`ETB ${totals.outstanding.toLocaleString()}`}
              tone="rust"
              icon={
                <Notebook className="h-4.5 w-4.5" />
              }
            />
          </div>

          {kids.length === 0 ? (
            <Panel>
              <EmptyState
                icon={<Baby className="h-5 w-5" />}
                title="No children linked"
                body="Contact the school office if this doesn't look right."
              />
            </Panel>
          ) : (
            <div className="space-y-4">
              {kids.map((s) => {
                const fees = feeStats(db, s.id);

                return (
                  <Panel
                    key={s.id}
                    className="anim-rise overflow-hidden"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-mist px-4 py-3.5 sm:px-5">
                      <span className="flex items-center gap-2.5">
                        <Avatar student={s} size={30} />
                        <span className="font-display text-[14px] font-bold text-ink">
                          {fullName(s)}
                        </span>
                      </span>

                      <div className="flex flex-wrap items-center gap-2">
                        {fees.items.length > 0 && <Btn size="sm" variant="soft" onClick={() => { void printFamilyReceipt(s, fees); }}><Printer className="h-3.5 w-3.5" /> Family receipt</Btn>}
                        <Chip tone="gray">
                          Billed ETB{" "}
                          {fees.billed.toLocaleString()}
                        </Chip>
                        <Chip tone="pine">
                          Paid ETB{" "}
                          {fees.paid.toLocaleString()}
                        </Chip>
                        <Chip
                          tone={
                            fees.outstanding > 0
                              ? "rust"
                              : "pine"
                          }
                        >
                          Due ETB{" "}
                          {fees.outstanding.toLocaleString()}
                        </Chip>
                      </div>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[520px]">
                        <thead className="border-b border-mist bg-paper/60">
                          <tr>
                            <th className={thCls()}>
                              Item
                            </th>
                            <th className={thCls()}>
                              Amount
                            </th>
                            <th className={thCls()}>
                              Paid
                            </th>
                            <th className={thCls()}>
                              Due date
                            </th>
                            <th className={thCls()}>
                              Status
                            </th>
                            <th className={thCls()}></th>
                          </tr>
                        </thead>

                        <tbody className="divide-y divide-mist/70">
                          {fees.items.map((f) => {
                            const pending =
                              pendingRequestFor(db, f.id);
                            const due =
                              f.amount - f.paid > 0;

                            return (
                              <tr key={f.id}>
                                <td
                                  className={`${tdCls()} font-bold text-ink`}
                                >
                                  {f.label}
                                </td>
                                <td
                                  className={`${tdCls()} font-mono text-[12px]`}
                                >
                                  ETB{" "}
                                  {f.amount.toLocaleString()}
                                </td>
                                <td
                                  className={`${tdCls()} font-mono text-[12px]`}
                                >
                                  ETB{" "}
                                  {f.paid.toLocaleString()}
                                </td>
                                <td
                                  className={`${tdCls()} text-soft`}
                                >
                                  {f.id.startsWith("pen-") ? "Late fee" : windowText(f.dueFrom, f.due)}
                                  {(f.penaltyPerDay ?? 0) > 0 && (
                                    <span className="block text-[10.5px] text-rust-600 dark:text-ember-400">Late fee Br {f.penaltyPerDay!.toLocaleString()}/day</span>
                                  )}
                                </td>
                                <td className={tdCls()}>
                                  {pending ? (
                                    <Chip tone="gold">
                                      Pending review
                                    </Chip>
                                  ) : due ? (
                                    <Chip tone="rust">
                                      ETB{" "}
                                      {(
                                        f.amount -
                                        f.paid
                                      ).toLocaleString()}{" "}
                                      due
                                    </Chip>
                                  ) : (
                                    <Chip tone="pine">
                                      Settled
                                    </Chip>
                                  )}
                                </td>

                                <td
                                  className={`${tdCls()} text-right`}
                                >
                                  {due && !pending && (
                                    <Btn
                                      size="sm"
                                      variant="soft"
                                      onClick={() =>
                                        setPayItem({
                                          student: s,
                                          item: f,
                                        })
                                      }
                                    >
                                      <Wallet className="h-3.5 w-3.5" />
                                      Pay
                                    </Btn>
                                  )}
                                </td>
                              </tr>
                            );
                          })}

                          {fees.items.length === 0 && (
                            <tr>
                              <td
                                colSpan={6}
                                className="py-6 text-center text-[12px] text-soft"
                              >
                                No fee items yet.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </Panel>
                );
              })}
            </div>
          )}
        </>
      )}

      {payItem && (
        <PayFeeModal
          student={payItem.student}
          item={payItem.item}
          onClose={() => setPayItem(null)}
        />
      )}
    </div>
  );
}

function EditStudentModal({
  student,
  onClose,
}: {
  student: Student;
  onClose: () => void;
}) {
  const { update, toast, db } = useApp();

  const [f, setF] = useState({
    firstName: student.firstName,
    middleName: student.middleName,
    lastName: student.lastName,
    phone: student.phone ?? "",
    address: student.address ?? "",
    classId: student.enrollment?.classId ?? "",
    sectionId: student.enrollment?.sectionId ?? "",
    gFather: student.guardian.father,
    gPhone: student.guardian.phone ?? "",
  });

  const save = () => {
    if (
      !f.firstName.trim() ||
      !f.lastName.trim() ||
      !f.classId ||
      !f.sectionId
    ) {
      toast(
        "Names and placement are required.",
        "warn"
      );
      return;
    }

    update((d) => {
      const st = d.students.find(
        (x) => x.id === student.id
      )!;

      st.firstName = f.firstName.trim();
      st.middleName = f.middleName.trim();
      st.lastName = f.lastName.trim();
      st.phone = f.phone.trim();
      st.address = f.address.trim();
      st.guardian.father = f.gFather.trim();
      st.guardian.phone = f.gPhone.trim();

      const prev = st.enrollment;

      if (
        prev &&
        (prev.classId !== f.classId ||
          prev.sectionId !== f.sectionId)
      ) {
        const next: Enrollment = {
          yearId: prev.yearId,
          classId: f.classId,
          sectionId: f.sectionId,
          status: "active",
          enrolledOn: prev.enrolledOn,
        };

        st.enrollment = next;
        st.history[st.history.length - 1] = next;
      }
    });

    toast("Student record updated.");
    onClose();
  };

  return (
    <Modal
      title={`Edit ${shortName(student)}`}
      kicker="Admin only"
      onClose={onClose}
      footer={
        <>
          <Btn variant="soft" onClick={onClose}>
            Cancel
          </Btn>
          <Btn variant="gold" onClick={save}>Save changes</Btn>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="First name" required>
          <TextInput
            value={f.firstName}
            onChange={(e) =>
              setF((p) => ({
                ...p,
                firstName: e.target.value,
              }))
            }
          />
        </Field>

        <Field label="Middle name">
          <TextInput
            value={f.middleName}
            onChange={(e) =>
              setF((p) => ({
                ...p,
                middleName: e.target.value,
              }))
            }
          />
        </Field>

        <Field label="Last name" required>
          <TextInput
            value={f.lastName}
            onChange={(e) =>
              setF((p) => ({
                ...p,
                lastName: e.target.value,
              }))
            }
          />
        </Field>

        <Field label="Phone">
          <TextInput
            value={f.phone}
            onChange={(e) =>
              setF((p) => ({
                ...p,
                phone: e.target.value,
              }))
            }
          />
        </Field>

        <Field label="Grade" required>
          <Select
            value={f.classId}
            onChange={(e) =>
              setF((p) => ({
                ...p,
                classId: e.target.value,
                sectionId: "",
              }))
            }
          >
            {db.classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>

        <Field label="Section" required>
          <Select
            value={f.sectionId}
            onChange={(e) =>
              setF((p) => ({
                ...p,
                sectionId: e.target.value,
              }))
            }
          >
            {getClass(
              db,
              f.classId
            )?.sections.map((s) => (
              <option key={s.id} value={s.id}>
                Section {s.name}
              </option>
            ))}
          </Select>
        </Field>

        <Field label="Guardian name">
          <TextInput
            value={f.gFather}
            onChange={(e) =>
              setF((p) => ({
                ...p,
                gFather: e.target.value,
              }))
            }
          />
        </Field>

        <Field label="Guardian phone">
          <TextInput
            value={f.gPhone}
            onChange={(e) =>
              setF((p) => ({
                ...p,
                gPhone: e.target.value,
              }))
            }
          />
        </Field>
      </div>

      <p className="mt-3 text-[11px] text-soft">
        Changing placement rewrites this year's history entry
        only — earlier years remain intact.
      </p>
    </Modal>
  );
}

/* ================= teachers + central assignment board (admin) ================= */
/* ================= staff photo picker (used in the Add / Edit staff form) ================= */
function StaffPhotoPicker({ name, preview, existing, busy, locked, onPick, onRemove }: {
  name: string; preview: string | null; existing: ReactNode | null; busy: boolean; locked: string | null;
  onPick: (f: File) => void; onRemove?: () => void;
}) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");
  const has = !!preview || !!existing;
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl bg-gradient-to-br from-pine-50 via-white dark:via-card to-gold-100/40 p-5 ring-1 ring-pine-100 sm:col-span-2">
      <label
        className={`group relative block ${locked ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}
        onDragOver={(e) => { if (!locked) e.preventDefault(); }}
        onDrop={(e) => { if (locked) return; e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) onPick(f); }}
      >
        <span className="grid h-28 w-28 place-items-center overflow-hidden rounded-full bg-white shadow-lg outline-2 outline-offset-2 outline-dashed outline-pine-300 transition group-hover:outline-pine-600">
          {preview ? (
            <img src={preview} alt="" className="h-full w-full object-cover" />
          ) : existing ? (
            <span className="block h-full w-full [&>*]:!h-full [&>*]:!w-full">{existing}</span>
          ) : initials ? (
            <span className="font-display text-[32px] font-extrabold text-pine-700 dark:text-mint-200">{initials}</span>
          ) : (
            <Camera className="h-9 w-9 text-pine-400" />
          )}
        </span>
        <span className="absolute -bottom-0.5 -right-0.5 grid h-9 w-9 place-items-center rounded-full bg-pine-800 text-white shadow-lg ring-4 ring-white transition group-hover:scale-110">
          <Camera className="h-4 w-4" />
        </span>
        {busy && (
          <span className="absolute inset-0 grid place-items-center rounded-full bg-white/80 dark:bg-card/80 text-[11px] font-bold text-pine-800 dark:text-mint-100">Uploading…</span>
        )}
        <input type="file" accept="image/*" className="hidden" disabled={!!locked || busy}
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onPick(f); }} />
      </label>
      <div className="text-center">
        <p className="font-display text-[13.5px] font-bold text-ink">Profile photo</p>
        <p className="mt-0.5 max-w-[280px] text-[11.5px] text-soft">
          {locked ?? (has ? "Tap the photo to change it." : "Tap the circle or drop an image here · JPG or PNG")}
        </p>
      </div>
      {!locked && has && onRemove && (
        <button type="button" onClick={onRemove} disabled={busy}
          className="cursor-pointer rounded-full px-3 py-1 text-[11.5px] font-semibold text-rust-600 dark:text-ember-400 transition hover:bg-rust-100 disabled:opacity-50">
          Remove photo
        </button>
      )}
    </div>
  );
}

export function TeachersPage() {
  const [delTeacherId, setDelTeacherId] = useState<string | null>(null);
  const { db, currentUser, yearId, update, toast, reconnect } =
    useApp();
  const qcStaff = useQueryClient();
  const confirm = useConfirm();
  const navTeacher = useNavigate();
  const [staffFilter, setStaffFilter] = useState<"all" | "teaching" | "other">("all");
  const [staffQ, setStaffQ] = useState("");
  const [staffPdfBusy, setStaffPdfBusy] = useState(false);
  // The staff table is built inside the JSX below; it parks the currently filtered rows here for the PDF button.
  const staffShownRef = useRef<{ name: string; roleLabel: string; sub: string; email: string; phone: string; teaching: boolean; active: boolean | null; sections: number; subjects: number }[]>([]);
  const exportStaffPdf = async () => {
    if (staffPdfBusy) return;
    const list = staffShownRef.current;
    if (!list.length) { toast("There is no staff to export.", "warn"); return; }
    setStaffPdfBusy(true);
    try {
      const [{ buildTablePdf }, { loadSchoolLogo }] = await Promise.all([import("../lib/tablePdf"), import("../lib/pdfLogo")]);
      const yearName = db.years.find((y) => y.id === yearId)?.name ?? "";
      const scope = [staffFilter === "teaching" ? "Teaching" : staffFilter === "other" ? "Non-teaching" : "All staff", staffQ.trim() ? `Search "${staffQ.trim()}"` : ""].filter(Boolean).join("  |  ");
      const { doc } = await buildTablePdf(
        [
          { key: "name", label: "Staff", w: 38, align: "left", bold: true, subKey: "role" },
          { key: "phone", label: "Phone", w: 22 },
          { key: "email", label: "Email", w: 36, align: "left" },
          { key: "load", label: "Teaching load", w: 24 },
          { key: "status", label: "Status", w: 16 },
        ],
        list.map((r) => ({
          name: r.name, role: r.roleLabel || r.sub, phone: r.phone || "—", email: r.email || "—",
          load: r.teaching ? `${r.sections} sec · ${r.subjects} subj` : "—",
          status: r.active === null ? "No login" : r.active ? "Active" : "Disabled",
        })),
        {
          stats: [
            { value: String(list.length), label: "Staff", accent: "gold" },
            { value: String(list.filter((r) => r.teaching).length), label: "Teaching", accent: "pine" },
            { value: String(list.filter((r) => !r.teaching).length), label: "Non-teaching", accent: "rose" },
          ],
          meta: {
            schoolName: db.settings.schoolName ?? "", motto: db.settings.motto ?? "",
            logo: await loadSchoolLogo(db.settings),
            title: "Staff List", subtitle: `${scope}  |  AY ${yearName}`,
            generatedText: fmtDate(new Date().toISOString().slice(0, 10)), pageLabel: "Page", generatedLabel: "Generated",
          },
        },
      );
      doc.save(`staff-${new Date().toISOString().slice(0, 10)}.pdf`);
    } catch (e) {
      toast((e as Error).message || "Could not create the PDF.", "warn");
    } finally {
      setStaffPdfBusy(false);
    }
  };
  const staffDirT = useStaffDirectory();

  const [editT, setEditT] = useState<{
    id?: string;
    acctId?: string;
    acctRole?: "admin" | "teacher";
    status?: "active" | "disabled";
    kind?: "teacher" | "staff";
    name: string;
    specialty: string;
    phone: string;
    email: string;
    roleId?: string;
    username?: string;
    password?: string;
  } | null>(null);
  const [savingStaff, setSavingStaff] = useState(false);
  // false = closed, true = all-staff picker, string = one person's card
  const [cardsOpen, setCardsOpen] = useState<boolean | string>(false);
  const staffRoles = db.roles.filter((r) => r.status === "active" && r.appliesTo.includes("admin"));

  // Photo picker state. Photos live on the login account, so: a new staff member's photo is held until
  // the account exists; an existing teacher's photo uploads straight away (if they have a login).
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [photoBusyT, setPhotoBusyT] = useState(false);
  useEffect(() => {
    if (editT) return;
    setPhotoFile(null);
    setPhotoPreview((u) => { if (u) URL.revokeObjectURL(u); return null; });
  }, [editT]);
  const editAcctId = editT?.acctId ?? (editT?.id
    ? db.users.find((u) => u.teacherId === editT.id)?.id
      ?? staffDirT.data?.list.find((m) => m.full_name === db.teachers.find((t) => t.id === editT.id)?.name)?.id
    : undefined);
  const editAcctPhoto = editAcctId ? staffDirT.data?.byId.get(editAcctId)?.photo_path : null;

  const uploadPhotoFor = async (userId: string, file: File) => {
    const { key } = await uploadFile({ file, ownerType: "staff_photo", ownerId: userId });
    await setStaffPhoto(userId, key);
    await qcStaff.invalidateQueries({ queryKey: ["staff-directory"] });
  };
  const pickStaffPhoto = async (file: File) => {
    if (!/^image\//.test(effectiveImageType(file)) && !/\.(heic|heif)$/i.test(file.name)) { toast("Choose an image file (JPG/PNG).", "warn"); return; }
    if (file.size > 15 * 1024 * 1024) { toast("That image is too large — choose one under 15 MB.", "warn"); return; }
    if (editAcctId) {
      if (!isStorageConfigured) { toast("Photo upload needs file storage to be connected.", "warn"); return; }
      setPhotoBusyT(true);
      try {
        await uploadPhotoFor(editAcctId, file);
        setPhotoPreview((u) => { if (u) URL.revokeObjectURL(u); return URL.createObjectURL(file); });
        toast("Staff photo saved.");
      } catch (e) {
        toast(`Photo upload failed: ${e instanceof Error ? e.message : String(e)}`, "warn");
      } finally { setPhotoBusyT(false); }
      return;
    }
    setPhotoFile(file);
    setPhotoPreview((u) => { if (u) URL.revokeObjectURL(u); return URL.createObjectURL(file); });
  };
  const removeStaffPhotoT = async () => {
    if (editAcctId && !photoFile) {
      setPhotoBusyT(true);
      try {
        await setStaffPhoto(editAcctId, "");
        await qcStaff.invalidateQueries({ queryKey: ["staff-directory"] });
        setPhotoPreview((u) => { if (u) URL.revokeObjectURL(u); return null; });
        toast("Staff photo removed.");
      } catch (e) {
        toast(e instanceof Error ? e.message : "Couldn't remove the photo.", "warn");
      } finally { setPhotoBusyT(false); }
      return;
    }
    setPhotoFile(null);
    setPhotoPreview((u) => { if (u) URL.revokeObjectURL(u); return null; });
  };

  if (
    !hasPermission(db, currentUser, "teachers.view")
  ) {
    return (
      <AccessDenied
        required="teachers.view"
        reason="Your role doesn't include this permission. Ask an administrator to grant it in Roles & permissions if you need it."
      />
    );
  }

  const canManageTeachers = hasPermission(
    db,
    currentUser,
    "teachers.manage"
  );

  const saveStaffAccount = async () => {
    if (!editT) return;
    const name = editT.name.trim();
    const un = (editT.username ?? "").trim().toLowerCase();
    if (!name) { toast("Name is required.", "warn"); return; }
    if (!editT.roleId) { toast("Choose a role for this staff member.", "warn"); return; }
    if (!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(un)) { toast("Username: 3-64 letters, numbers, dot, underscore or hyphen.", "warn"); return; }
    if ((editT.password ?? "").length < 6) { toast("Password must be at least 6 characters.", "warn"); return; }
    if (db.users.some((u) => u.username.toLowerCase() === un)) { toast(`Username "${un}" is already taken.`, "warn"); return; }
    setSavingStaff(true);
    try {
      const newId = await createUserAccount({
        username: un, password: editT.password ?? "", fullName: name, role: "admin", roleDefId: editT.roleId,
        phone: editT.phone.trim() || null, email: editT.email.trim() || null,
      });
      let photoFailed = false;
      if (photoFile && newId) {
        try { await uploadPhotoFor(newId, photoFile); } catch { photoFailed = true; }
      }
      await reconnect();
      await qcStaff.invalidateQueries({ queryKey: ["staff-directory"] });
      toast(photoFailed ? "Staff member added, but the photo didn't upload — add it from their profile." : "Staff member added.", photoFailed ? "warn" : undefined);
      setEditT(null);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "warn");
    } finally {
      setSavingStaff(false);
    }
  };

  const saveAccountEdit = async () => {
    if (!editT?.acctId) return;
    const name = editT.name.trim();
    if (!name) { toast("Name is required.", "warn"); return; }
    setSavingStaff(true);
    try {
      await updateUserAccount({
        id: editT.acctId, full_name: name, phone: editT.phone.trim(),
        ...(editT.email.trim() ? { email: editT.email.trim() } : {}),
        ...(editT.roleId ? { role_def_id: editT.roleId } : {}),
        ...(editT.status ? { status: editT.status } : {}),
      });
      if (editT.id) {
        await update((d) => {
          const t = d.teachers.find((x) => x.id === editT.id);
          if (t) { t.name = name; t.specialty = editT.specialty.trim(); t.phone = editT.phone.trim(); t.email = editT.email.trim(); }
        });
      }
      await reconnect();
      await qcStaff.invalidateQueries({ queryKey: ["staff-directory"] });
      toast("Staff member updated.");
      setEditT(null);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "warn");
    } finally {
      setSavingStaff(false);
    }
  };

  const saveTeacher = () => {
    if (editT?.acctId) { void saveAccountEdit(); return; }
    if (editT && !editT.id && editT.kind === "staff") { void saveStaffAccount(); return; }
    if (!editT || !editT.name.trim()) {
      toast("Teacher name is required.", "warn");
      return;
    }

    update((d) => {
      if (editT.id) {
        const t = d.teachers.find(
          (x) => x.id === editT.id
        )!;

        t.name = editT.name.trim();
        t.specialty = editT.specialty.trim();
        t.phone = editT.phone.trim();
        t.email = editT.email.trim();
      } else {
        d.teachers.push({
          id: uid(),
          name: editT.name.trim(),
          specialty: editT.specialty.trim(),
          phone: editT.phone.trim(),
          email: editT.email.trim(),
        });
      }
    });

    toast(
      editT.id
        ? "Teacher updated."
        : "Teacher added."
    );

    setEditT(null);
  };

  const removeTeacher = (id: string) => setDelTeacherId(id);

  return (
    <div className="mx-auto max-w-6xl">
      {delTeacherId && <DeleteWithHistory kind="teacher" id={delTeacherId} title={db.teachers.find((t) => t.id === delTeacherId)?.name ?? "this teacher"} onClose={() => setDelTeacherId(null)} />}
      <PageHead
        kicker="People"
        title="Staff"
        sub="Everyone who works at the school — teachers and non-teaching staff."
      >
        <Btn variant="soft" onClick={exportStaffPdf} busy={staffPdfBusy}><FileDown className="h-4 w-4" /> PDF</Btn>
        {hasPermission(db, currentUser, "users.manage") && (
          <Btn variant="soft" onClick={() => setCardsOpen(true)}>
            <CreditCard className="h-4 w-4" />
            Staff ID cards
          </Btn>
        )}
        {canManageTeachers && (
          <Btn
            variant="gold"
            onClick={() =>
              setEditT({
                kind: "teacher",
                name: "",
                specialty: "",
                phone: "",
                email: "",
                roleId: "",
                username: "",
                password: "",
              })
            }
          >
            <Plus className="h-4 w-4" />
            Add staff
          </Btn>
        )}
      </PageHead>

      <div className="grid gap-5">
        {(() => {
          type Row = { acctId?: string; roleId?: string; acctRole?: "admin" | "teacher"; username?: string; key: string; navId?: string; name: string; teaching: boolean; roleLabel: string; sub: string; email: string; phone: string; active: boolean | null; sections: number; subjects: number; teacherId?: string; photo?: string | null };
          const dirList = staffDirT.data?.list ?? [];
          const linked = new Set<string>();
          const fromDir = dirList.map((m): Row => {
            const acct = db.users.find((u) => u.id === m.id);
            const tid = acct?.teacherId ?? db.teachers.find((t) => t.name === m.full_name)?.id;
            if (tid) linked.add(tid);
            const t = tid ? db.teachers.find((x) => x.id === tid) : undefined;
            const load = tid ? db.assignments.filter((x) => x.yearId === yearId && x.teacherId === tid) : [];
            const teaching = m.role === "teacher" || !!t;
            return {
              key: m.id, navId: m.id, name: m.full_name, teaching, roleLabel: m.role_name,
              acctId: m.id, acctRole: m.role, username: m.username,
              roleId: acct?.roleId ?? db.roles.find((x) => x.name === m.role_name)?.id,
              sub: m.role_name, email: acct?.email ?? t?.email ?? "", phone: m.phone ?? t?.phone ?? "",
              active: m.status === "active",
              sections: new Set(load.map((x) => x.sectionId)).size, subjects: new Set(load.map((x) => x.subjectId)).size,
              teacherId: tid, photo: m.photo_path,
            };
          });
          // Teacher records that have no login account yet.
          const noLogin = db.teachers.filter((t) => !linked.has(t.id)).map((t): Row => {
            const load = db.assignments.filter((x) => x.yearId === yearId && x.teacherId === t.id);
            return {
              key: t.id, navId: t.id, name: t.name, teaching: true, roleLabel: "Teacher", sub: t.specialty || "Teacher",
              email: t.email ?? "", phone: t.phone ?? "", active: null,
              sections: new Set(load.map((x) => x.sectionId)).size, subjects: new Set(load.map((x) => x.subjectId)).size,
              teacherId: t.id, photo: null,
            };
          });
          const rows: Row[] = [...fromDir, ...noLogin];
          const q = staffQ.trim().toLowerCase();
          const shown = rows.filter((r) =>
            (staffFilter === "all" || (staffFilter === "teaching" ? r.teaching : !r.teaching)) &&
            (!q || `${r.name} ${r.sub} ${r.email} ${r.phone} ${r.roleLabel}`.toLowerCase().includes(q)));
          staffShownRef.current = shown;
          return (
            <Panel className="anim-rise overflow-hidden">
              <div className="flex flex-wrap items-center gap-2 border-b border-mist px-4 py-3">
                <div className="relative min-w-[200px] flex-1">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
                  <TextInput value={staffQ} onChange={(e) => setStaffQ(e.target.value)} placeholder="Search name, role, email or phone…" className="!pl-9" />
                </div>
                <Select value={staffFilter} onChange={(e) => setStaffFilter(e.target.value as "all" | "teaching" | "other")} className="!w-44">
                  <option value="all">All staff</option>
                  <option value="teaching">Teaching</option>
                  <option value="other">Non-teaching</option>
                </Select>
              </div>

              {shown.length === 0 ? (
                <EmptyState icon={<Users className="h-5 w-5" />} title="No staff match" body="Adjust the search or filter." />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[680px]">
                    <thead className="border-b border-mist bg-paper/60">
                      <tr>
                        <th className={thCls()}>Staff</th>
                        <th className={thCls()}>Role</th>
                        <th className={`${thCls()} hidden md:table-cell`}>Contact</th>
                        <th className={`${thCls()} hidden sm:table-cell`}>Teaching load</th>
                        <th className={thCls()}>Status</th>
                        <th className={thCls()}></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-mist/70">
                      {shown.map((r) => {
                        const canOpen = canOpenStaffProfile(db, currentUser, r.navId);
                        const dbT = r.teacherId ? db.teachers.find((x) => x.id === r.teacherId) : undefined;
                        return (
                          <tr key={r.key} onClick={canOpen ? () => navTeacher(`/admin/staff/${r.navId}`) : undefined}
                            className={`transition-colors hover:bg-pine-50/70 ${canOpen ? "cursor-pointer" : ""}`}>
                            <td className={tdCls()}>
                              <span className="flex items-center gap-3">
                                <StaffAvatar id={r.navId ?? r.key} name={r.name} role={r.teaching ? "teacher" : "admin"} photoKey={r.photo} size={34} />
                                <span className="min-w-0">
                                  <span className="block font-bold text-ink">{r.name}</span>
                                  <span className="block truncate font-mono text-[11px] text-soft">{r.email || r.username || "—"}</span>
                                </span>
                              </span>
                            </td>
                            <td className={tdCls()}>
                              <Chip tone={r.teaching ? "pine" : "gray"}>{r.sub}</Chip>
                            </td>
                            <td className={`${tdCls()} hidden text-soft md:table-cell`}>{r.phone || "—"}</td>
                            <td className={`${tdCls()} hidden text-soft sm:table-cell`}>
                              {r.teaching ? `${r.sections} section${r.sections === 1 ? "" : "s"} · ${r.subjects} subject${r.subjects === 1 ? "" : "s"}` : "—"}
                            </td>
                            <td className={tdCls()}>
                              <Chip tone={r.active === null ? "gray" : r.active ? "pine" : "rust"}>
                                {r.active === null ? "No login" : r.active ? "Active" : "Disabled"}
                              </Chip>
                            </td>
                            <td className={`${tdCls()} text-right whitespace-nowrap`} onClick={(e) => e.stopPropagation()}>
                              <span className="inline-flex items-center gap-1">
                                {canOpen && <Chip tone="gray">View <Eye className="h-3 w-3" /></Chip>}
                                {r.acctId && (hasPermission(db, currentUser, "users.manage") || currentUser?.id === r.acctId) && (
                                  <button type="button" aria-label="ID card" title="Staff ID card" onClick={() => setCardsOpen(r.acctId!)}
                                    className="cursor-pointer rounded p-1.5 text-soft transition hover:bg-gold-100 hover:text-ink"><CreditCard className="h-3.5 w-3.5" /></button>
                                )}
                                {canManageTeachers && (
                                  <>
                                    <button type="button" aria-label="Edit" title="Edit"
                                      onClick={() => setEditT({
                                        id: dbT?.id, acctId: r.acctId, acctRole: r.acctRole, status: r.active === false ? "disabled" : "active",
                                        kind: r.teaching ? "teacher" : "staff", name: r.name, specialty: dbT?.specialty ?? "",
                                        phone: r.phone, email: r.email, roleId: r.roleId ?? "",
                                      })}
                                      className="cursor-pointer rounded p-1.5 text-soft transition hover:bg-pine-100 hover:text-pine-800 dark:hover:text-mint-100"><Pencil className="h-3.5 w-3.5" /></button>
                                    {dbT && (
                                      <button type="button" aria-label="Remove" title="Remove" onClick={() => removeTeacher(dbT.id)}
                                        className="cursor-pointer rounded p-1.5 text-soft transition hover:bg-rust-100 hover:text-rust-600 dark:hover:text-ember-400"><Trash2 className="h-3.5 w-3.5" /></button>
                                    )}
                                  </>
                                )}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {shown.length > 0 && (
                <div className="border-t border-mist bg-paper/40 px-4 py-3">
                  <p className="text-[11px] font-semibold text-soft">{shown.length} staff member{shown.length === 1 ? "" : "s"}</p>
                </div>
              )}
            </Panel>
          );
        })()}
      </div>

      {cardsOpen !== false && (
        <StaffIdCardsModal onClose={() => setCardsOpen(false)} onlyId={typeof cardsOpen === "string" ? cardsOpen : undefined} />
      )}

      {editT && canManageTeachers && (
        <Modal
          title={
            editT.id || editT.acctId
              ? "Edit staff"
              : "Add staff"
          }
          kicker="People"
          onClose={() => setEditT(null)}
          footer={
            <>
              <Btn
                variant="soft"
                onClick={() => setEditT(null)}
              >
                Cancel
              </Btn>
              <Btn variant="gold" onClick={saveTeacher} busy={savingStaff} disabled={savingStaff}>
                Save
              </Btn>
            </>
          }
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <StaffPhotoPicker
              name={editT.name}
              preview={photoPreview}
              existing={editAcctId && editAcctPhoto ? <StaffAvatar id={editAcctId} name={editT.name || "Staff"} role="teacher" photoKey={editAcctPhoto} size={112} /> : null}
              busy={photoBusyT || savingStaff}
              locked={!editT.id && !editT.acctId && (editT.kind ?? "teacher") === "teacher"
                ? "Photos are saved on a login account — after adding the teacher, give them a login to add a photo."
                : editT.id && !editAcctId
                  ? "This teacher has no login yet. Add a login first, then you can upload a photo."
                  : null}
              onPick={(f) => void pickStaffPhoto(f)}
              onRemove={() => void removeStaffPhotoT()}
            />
            {!editT.id && !editT.acctId && (
              <Field label="Type" required className="sm:col-span-2">
                <Select
                  value={editT.kind ?? "teacher"}
                  onChange={(e) => setEditT({ ...editT, kind: e.target.value as "teacher" | "staff" })}
                >
                  <option value="teacher">Teacher</option>
                  <option value="staff">Staff (non-teaching)</option>
                </Select>
              </Field>
            )}
            <Field
              label="Name"
              required
              className="sm:col-span-2"
            >
              <TextInput
                value={editT.name}
                onChange={(e) =>
                  setEditT({
                    ...editT,
                    name: e.target.value,
                  })
                }
                placeholder="Mr. …"
              />
            </Field>

            {(editT.id || (!editT.acctId && (editT.kind ?? "teacher") === "teacher")) && (
              <Field label="Specialty">
                <TextInput
                  value={editT.specialty}
                  onChange={(e) =>
                    setEditT({
                      ...editT,
                      specialty:
                        e.target.value,
                    })
                  }
                />
              </Field>
            )}
            {(editT.acctId || (!editT.id && editT.kind === "staff")) && (
              <Field label="Role" required>
                <Select value={editT.roleId ?? ""} onChange={(e) => setEditT({ ...editT, roleId: e.target.value })}>
                  <option value="">Choose a role…</option>
                  {(editT.acctId ? db.roles.filter((r) => r.status === "active" && r.appliesTo.includes(editT.acctRole ?? "admin")) : staffRoles)
                    .map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </Select>
              </Field>
            )}
            {editT.acctId && (
              <Field label="Status">
                <Select value={editT.status ?? "active"} onChange={(e) => setEditT({ ...editT, status: e.target.value as "active" | "disabled" })}>
                  <option value="active">Active</option>
                  <option value="disabled">Disabled (can't sign in)</option>
                </Select>
              </Field>
            )}

            <Field label="Phone">
              <TextInput
                value={editT.phone}
                onChange={(e) =>
                  setEditT({
                    ...editT,
                    phone: e.target.value,
                  })
                }
              />
            </Field>

            <Field
              label="Email"
              className="sm:col-span-2"
            >
              <TextInput
                value={editT.email}
                onChange={(e) =>
                  setEditT({
                    ...editT,
                    email:
                      e.target.value,
                  })
                }
              />
            </Field>
          </div>

          {!editT.id && !editT.acctId && editT.kind === "staff" ? (
            <div className="mt-4 grid gap-4 border-t border-mist pt-4 sm:grid-cols-2">
              <Field label="Username" required>
                <TextInput value={editT.username ?? ""} onChange={(e) => setEditT({ ...editT, username: e.target.value })} placeholder="e.g. ahmed.ali" autoComplete="off" />
              </Field>
              <Field label="Password" required>
                <TextInput value={editT.password ?? ""} onChange={(e) => setEditT({ ...editT, password: e.target.value })} placeholder="At least 6 characters" autoComplete="new-password" />
              </Field>
              <p className="text-[11px] text-soft sm:col-span-2">Non-teaching staff sign in with this login. Their access follows the role you choose.</p>
            </div>
          ) : (
            <p className="mt-3 text-[11px] text-soft">
              Give them a login from Users &amp; roles → Add logins.
            </p>
          )}
        </Modal>
      )}
    </div>
  );
}

/* ================= reusable: searchable, filterable student picker ================= */
function StudentPicker({
  db,
  selectedIds,
  onToggle,
  placeholder = "Search name or student ID…",
}: {
  db: DB;
  selectedIds: string[];
  onToggle: (id: string) => void;
  placeholder?: string;
}) {
  const [q, setQ] = useState("");
  const [cls, setCls] = useState("");
  const [sec, setSec] = useState("");

  // The scalable bootstrap deliberately leaves db.students empty for admins and
  // staff, so the picker must page through students on the server instead.
  const [debouncedQ, setDebouncedQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);

  const studentsQuery = useStudents({
    classId: cls || undefined,
    sectionId: sec || undefined,
    search: debouncedQ || undefined,
    pageSize: 100,
  });
  const rows = useMemo(
    () => studentsQuery.rows.map((r) => studentRowToStudent(r)),
    [studentsQuery.rows]
  );

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[160px] flex-1">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-soft" />
          <TextInput
            value={q}
            onChange={(e) =>
              setQ(e.target.value)
            }
            placeholder={placeholder}
            className="!py-1.5 !pl-8 text-[12.5px]"
          />
        </div>

        <Select
          value={cls}
          onChange={(e) => {
            setCls(e.target.value);
            setSec("");
          }}
          className="!w-36 !py-1.5 text-[12.5px]"
        >
          <option value="">All grades</option>
          {db.classes.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>

        <Select
          value={sec}
          onChange={(e) =>
            setSec(e.target.value)
          }
          className="!w-32 !py-1.5 text-[12.5px]"
          disabled={!cls}
        >
          <option value="">All sections</option>
          {getClass(
            db,
            cls
          )?.sections.map((s) => (
            <option
              key={s.id}
              value={s.id}
            >
              Section {s.name}
            </option>
          ))}
        </Select>

        {(q || cls || sec) && (
          <button
            type="button"
            onClick={() => {
              setQ("");
              setCls("");
              setSec("");
            }}
            className="cursor-pointer text-[11px] font-semibold text-soft hover:text-pine-700 dark:hover:text-mint-200"
          >
            Clear
          </button>
        )}
      </div>

      <div className="grid max-h-64 gap-1.5 overflow-y-auto rounded-lg border border-mist p-2 sm:grid-cols-2">
        {rows.map((s) => {
          const on = selectedIds.includes(s.id);

          return (
            <button
              key={s.id}
              type="button"
              onClick={() =>
                onToggle(s.id)
              }
              className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-all ${
                on
                  ? "border-gold-400 bg-gold-100/60"
                  : "border-mist bg-card hover:border-pine-300"
              }`}
            >
              <Avatar
                student={s}
                size={26}
              />

              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] font-bold text-ink">
                  {shortName(s)}
                </span>

                <span className="flex items-center gap-1.5">
                  <span className="font-mono text-[9.5px] text-soft">
                    {s.regId}
                  </span>
                  <span className="text-[10px] text-soft">
                    ·{" "}
                    {s.enrollment
                      ? sectionShort(
                          db,
                          s.enrollment
                            .classId,
                          s.enrollment
                            .sectionId
                        )
                      : "Unplaced"}
                  </span>
                </span>
              </span>

              {on && (
                <BadgeCheck className="h-3.5 w-3.5 shrink-0 text-gold-600 dark:text-gold-400" />
              )}
            </button>
          );
        })}

        {studentsQuery.isPending && rows.length === 0 && (
          <p className="col-span-full rounded-lg bg-paper/60 px-3 py-6 text-center text-[11.5px] text-soft">
            Loading students…
          </p>
        )}

        {studentsQuery.isError && (
          <p className="col-span-full rounded-lg bg-rust-50 px-3 py-6 text-center text-[11.5px] text-rust-700 dark:text-ember-300">
            Couldn't load students. Close this and try again.
          </p>
        )}

        {!studentsQuery.isPending && !studentsQuery.isError && rows.length === 0 && (
          <p className="col-span-full rounded-lg bg-paper/60 px-3 py-6 text-center text-[11.5px] text-soft">
            No students match those filters.
          </p>
        )}

        {studentsQuery.total > rows.length && (
          <p className="col-span-full text-center text-[10.5px] text-soft">
            Showing the first {rows.length} of {studentsQuery.total} — search or pick a grade to narrow it down.
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Loads the school-wide user + student lists these admin pages work on (the
 * bounded bootstrap only carries the signed-in person). Re-requests them after
 * reconnect(), which resets every loaded group.
 */
function usePeopleGroup(): boolean {
  const { ensureGroup } = useApp();
  const loaded = useLazyGroups("people");
  useEffect(() => {
    if (!loaded) ensureGroup("people");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);
  return loaded;
}

/* ================= families (derived from student records) =================
 * A "family" is every student who shares the same guardian (matched on phone
 * number, falling back to guardian name). It exists whether or not the
 * guardian has a login. A login (guardian account) is optional and is linked
 * to the family through its children. */
const familyPath = (key: string) => `/admin/families/${encodeURIComponent(key)}`;
const FAMILY_PAGE_SIZE = 50;

export function FamiliesPage() {
  const { db, currentUser, yearId, toast } = useApp();
  const navigate = useNavigate();
  const loaded = usePeopleGroup();
  const [q, setQ] = useState("");
  const [classId, setClassId] = useState("");
  const [login, setLogin] = useState<"all" | "with" | "without">("all");
  const [page, setPage] = useState(0);
  const [famPdfBusy, setFamPdfBusy] = useState(false);
  const families = useMemo(() => buildFamilies(db), [db.students, db.users]);

  if (!hasPermission(db, currentUser, "families.view")) {
    return (
      <AccessDenied
        required="families.view"
        reason="Your role doesn't include this permission. Ask an administrator to grant it in Roles & permissions if you need it."
      />
    );
  }

  const term = q.trim().toLowerCase();
  const termDigits = onlyDigits(q);
  const rows = families.filter((f) => {
    if (login === "with" && !f.account) return false;
    if (login === "without" && f.account) return false;
    if (classId && !f.children.some((c) => c.enrollment?.classId === classId)) return false;
    if (!term) return true;
    return (
      f.name.toLowerCase().includes(term) ||
      (termDigits.length >= 3 && onlyDigits(f.phone).includes(termDigits)) ||
      f.children.some((c) => fullName(c).toLowerCase().includes(term) || (c.regId ?? "").toLowerCase().includes(term))
    );
  });
  const pageCount = Math.max(1, Math.ceil(rows.length / FAMILY_PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const shown = rows.slice(safePage * FAMILY_PAGE_SIZE, (safePage + 1) * FAMILY_PAGE_SIZE);
  const withLogin = families.filter((f) => f.account).length;

  /* PDF of every family matching the current search / grade / login filter (not just the visible page). */
  const exportFamiliesPdf = async () => {
    if (famPdfBusy) return;
    setFamPdfBusy(true);
    try {
      const [{ buildTablePdf }, { loadSchoolLogo }] = await Promise.all([import("../lib/tablePdf"), import("../lib/pdfLogo")]);
      if (rows.length === 0) { toast("There are no families to export.", "warn"); return; }
      const yearName = db.years.find((y) => y.id === yearId)?.name ?? "";
      const cl = getClass(db, classId);
      const scope = [cl ? cl.name : "All grades", login === "with" ? "With login" : login === "without" ? "No login yet" : "", q.trim() ? `Search "${q.trim()}"` : ""].filter(Boolean).join("  |  ");
      const childLine = (c: Student) => {
        const ce = getClass(db, c.enrollment?.classId);
        const se = getSection(db, c.enrollment?.classId, c.enrollment?.sectionId);
        return `${fullName(c)}${ce ? ` (${se ? `${ce.name} - ${se.name}` : ce.name})` : ""}`;
      };
      const kids = rows.reduce((t, f) => t + f.children.length, 0);
      const { doc } = await buildTablePdf(
        [
          { key: "name", label: "Guardian", w: 34, align: "left", bold: true, subKey: "relation" },
          { key: "phone", label: "Phone", w: 22 },
          { key: "children", label: "Children", w: 64, align: "left", wrap: 3 },
          { key: "login", label: "Login", w: 12 },
        ],
        rows.map((f) => ({
          name: f.name, relation: f.relation || (f.mother ? `Mother: ${f.mother}` : ""),
          phone: f.phone || "—", children: f.children.map(childLine).join("; ") || "—", login: f.account ? "Yes" : "No",
        })),
        {
          stats: [
            { value: String(rows.length), label: "Families", accent: "gold" },
            { value: String(kids), label: "Children", accent: "pine" },
            { value: String(rows.filter((f) => f.account).length), label: "With login", accent: "rose" },
          ],
          meta: {
            schoolName: db.settings.schoolName ?? "", motto: db.settings.motto ?? "",
            logo: await loadSchoolLogo(db.settings),
            title: "Family List", subtitle: `${scope}  |  AY ${yearName}`,
            generatedText: fmtDate(new Date().toISOString().slice(0, 10)), pageLabel: "Page", generatedLabel: "Generated",
          },
        },
      );
      doc.save(`families-${new Date().toISOString().slice(0, 10)}.pdf`);
    } catch (e) {
      toast((e as Error).message || "Could not create the PDF.", "warn");
    } finally {
      setFamPdfBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl">
      <PageHead
        kicker="People"
        title="Families"
        sub={`${families.length} guardian${families.length === 1 ? "" : "s"} from student records · ${withLogin} with a login. Open one to edit details or add a login.`}
      >
        <Btn variant="soft" onClick={exportFamiliesPdf} busy={famPdfBusy} disabled={rows.length === 0}><FileDown className="h-4 w-4" /> PDF</Btn>
      </PageHead>
      <Panel className="anim-rise overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-mist px-4 py-3">
          <div className="relative min-w-[200px] flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
            <TextInput
              value={q}
              onChange={(e) => { setQ(e.target.value); setPage(0); }}
              placeholder="Search guardian, phone, child or student ID…"
              className="!pl-9"
            />
          </div>
          <Select value={classId} onChange={(e) => { setClassId(e.target.value); setPage(0); }} className="!w-40">
            <option value="">All grades</option>
            {db.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
          <Select value={login} onChange={(e) => { setLogin(e.target.value as typeof login); setPage(0); }} className="!w-40">
            <option value="all">All guardians</option>
            <option value="with">With login</option>
            <option value="without">No login yet</option>
          </Select>
        </div>

        {!loaded && shown.length === 0 ? (
          <div className="p-3"><SkeletonPanel bare rows={6} /></div>
        ) : shown.length === 0 ? (
          <EmptyState
            icon={<Users className="h-5 w-5" />}
            title="No families match"
            body="Adjust the filters, or register students so their guardians appear here."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px]">
              <thead className="border-b border-mist bg-paper/60">
                <tr>
                  <th className={thCls()}>Guardian</th>
                  <th className={`${thCls()} hidden sm:table-cell`}>Phone</th>
                  <th className={thCls()}>Children</th>
                  <th className={thCls()}>Login</th>
                  <th className={thCls()} />
                </tr>
              </thead>
              <tbody className="divide-y divide-mist/70">
                {shown.map((f) => (
                  <tr key={f.key} onClick={() => navigate(familyPath(f.key))} className="cursor-pointer transition-colors hover:bg-pine-50/70">
                    <td className={tdCls()}>
                      <span className="flex items-center gap-3">
                        <UserAvatar name={f.name} role="guardian" size={34} />
                        <span>
                          <span className="block font-bold text-ink">{f.name}</span>
                          <span className="text-[11px] text-soft">{f.relation || "Guardian"}</span>
                        </span>
                      </span>
                    </td>
                    <td className={`${tdCls()} hidden font-mono text-[12px] text-soft sm:table-cell`}>{f.phone || "—"}</td>
                    <td className={tdCls()}>
                      <span className="flex flex-wrap gap-1">
                        {f.children.slice(0, 3).map((c) => <Chip key={c.id} tone="pine">{shortName(c)}</Chip>)}
                        {f.children.length > 3 && <Chip tone="gray">+{f.children.length - 3}</Chip>}
                        {f.children.length === 0 && <Chip tone="gold">No children linked</Chip>}
                      </span>
                    </td>
                    <td className={tdCls()}>
                      {f.account ? (
                        <Chip tone={f.account.status === "active" ? "pine" : "rust"}>@{f.account.username}</Chip>
                      ) : (
                        <Chip tone="gray">No login</Chip>
                      )}
                    </td>
                    <td className={`${tdCls()} text-right whitespace-nowrap`}>
                      <Chip tone="gray">View</Chip>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {rows.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-mist bg-paper/40 px-4 py-3">
            <p className="text-[11px] font-semibold text-soft">{rows.length} guardian{rows.length === 1 ? "" : "s"}</p>
            <div className="flex items-center gap-2">
              <Btn size="sm" variant="soft" disabled={safePage <= 0} onClick={() => setPage(safePage - 1)}>Previous</Btn>
              <span className="min-w-[86px] text-center font-mono text-[11px] text-soft">Page {safePage + 1} / {pageCount}</span>
              <Btn size="sm" variant="soft" disabled={safePage + 1 >= pageCount} onClick={() => setPage(safePage + 1)}>Next</Btn>
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}

export function FamilyProfilePage() {
  const { key } = useParams();
  const { db, currentUser } = useApp();
  const navigate = useNavigate();
  const loaded = usePeopleGroup();
  const [editing, setEditing] = useState(false);
  const [addingLogin, setAddingLogin] = useState(false);
  const families = useMemo(() => buildFamilies(db), [db.students, db.users]);
  const family = families.find((f) => f.key === key);

  if (!hasPermission(db, currentUser, "families.view")) {
    return <AccessDenied required="families.view" reason="Your role doesn't include this permission." />;
  }
  if (!loaded) return <div className="mx-auto max-w-6xl"><SkeletonPanel rows={6} /></div>;
  if (!family) {
    return (
      <div className="mx-auto max-w-6xl">
        <Panel>
          <EmptyState
            icon={<Users className="h-5 w-5" />}
            title="Family not found"
            body="This guardian may have been edited or removed."
          />
          <div className="pb-6 text-center"><Btn variant="soft" onClick={() => navigate("/admin/families")}>Back to families</Btn></div>
        </Panel>
      </div>
    );
  }

  const isAdmin = currentUser?.role === "admin";
  const canManageUsers = hasPermission(db, currentUser, "users.manage");
  const role = currentUser?.role;
  const studentPath = (id: string) =>
    role === "admin" ? `/admin/students/${id}` : role === "teacher" ? `/teacher/students/${id}` : `/guardian/children/${id}`;
  const detail = (label: string, value?: string | null) => (
    <div>
      <dt className="text-[10.5px] font-bold uppercase tracking-wider text-soft">{label}</dt>
      <dd className="font-semibold text-ink">{value || "—"}</dd>
    </div>
  );

  return (
    <div className="mx-auto max-w-6xl">
      <Panel className="anim-rise overflow-hidden">
        <div className="relative bg-pine-900 px-4 py-4 sm:px-6 sm:py-5">
          <div className="flex flex-wrap items-center gap-3 sm:gap-4">
            <UserAvatar name={family.name} role="guardian" size={56} />
            <div className="min-w-0">
              <h1 className="font-display text-[21px] font-extrabold leading-tight tracking-tight text-white sm:text-[25px]">{family.name}</h1>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <Chip tone="gold">{family.relation || "Guardian"}</Chip>
                <Chip className="!border-pine-700 !bg-pine-800 !text-mint-200">
                  {family.children.length} child{family.children.length === 1 ? "" : "ren"}
                </Chip>
                {family.account
                  ? <Chip className="!border-pine-700 !bg-pine-800 font-mono !text-gold-300">@{family.account.username}</Chip>
                  : <Chip className="!border-pine-700 !bg-pine-800 !text-mint-200">No login</Chip>}
              </div>
            </div>
            <div className="ml-auto flex gap-2">
              {isAdmin && family.children.length > 0 && (
                <Btn variant="gold" size="sm" onClick={() => setEditing(true)}><Pencil className="h-3.5 w-3.5" />Edit</Btn>
              )}
              {canManageUsers && !family.account && family.children.length > 0 && (
                <Btn variant="soft" size="sm" onClick={() => setAddingLogin(true)}><KeyRound className="h-3.5 w-3.5" />Add login</Btn>
              )}
            </div>
          </div>
        </div>
      </Panel>

      <div className="anim-rise mt-4 grid gap-4 md:grid-cols-3">
        <Panel className="p-5">
          <h3 className="mb-3 font-display text-[14px] font-bold">Guardian</h3>
          <dl className="space-y-2.5 text-[13px]">
            {detail("Name", family.name)}
            {detail("Relationship", family.relation)}
            {detail("Phone", family.phone)}
            {detail("Address", family.address)}
            {detail("Mother", family.mother)}
          </dl>
        </Panel>

        <Panel className="p-5">
          <h3 className="mb-3 font-display text-[14px] font-bold">Login account</h3>
          {family.account ? (
            <div className="space-y-2.5 text-[13px]">
              <div className="flex items-center gap-2">
                <Chip tone={family.account.status === "active" ? "pine" : "rust"}>{family.account.status}</Chip>
                <span className="font-mono font-semibold text-ink">@{family.account.username}</span>
              </div>
              <p className="text-[12px] text-soft">This guardian can sign in and sees only their linked children.</p>
              {canManageUsers && <Btn size="sm" variant="soft" onClick={() => navigate("/admin/users")}>Manage in Users & roles</Btn>}
            </div>
          ) : (
            <div className="space-y-3 text-[13px]">
              <p className="text-[12px] text-soft">
                No login yet. The guardian is still on record through their children. Add a login only if they should sign in to see grades, attendance and fees.
              </p>
              {canManageUsers && family.children.length > 0 && (
                <Btn size="sm" variant="gold" onClick={() => setAddingLogin(true)}><KeyRound className="h-3.5 w-3.5" />Add login account</Btn>
              )}
            </div>
          )}
        </Panel>

        <Panel className="p-5">
          <h3 className="mb-3 font-display text-[14px] font-bold">Summary</h3>
          <dl className="space-y-2.5 text-[13px]">
            {detail("Children", String(family.children.length))}
            {detail("Grades", [...new Set(family.children.map((c) => c.enrollment ? getClass(db, c.enrollment.classId)?.name : undefined).filter(Boolean))].join(", "))}
          </dl>
        </Panel>
      </div>

      <Panel className="anim-rise mt-4 overflow-hidden">
        <div className="border-b border-mist px-5 py-3.5"><h3 className="font-display text-[15px] font-bold">Children</h3></div>
        {family.children.length === 0 ? (
          <p className="px-5 py-10 text-center text-[12.5px] text-soft">No children are linked to this login yet. Link them in Users & roles.</p>
        ) : (
          <ul className="divide-y divide-mist/70">
            {family.children.map((c) => (
              <li key={c.id} onClick={() => navigate(studentPath(c.id))} className="flex cursor-pointer items-center gap-3 px-5 py-3 transition-colors hover:bg-pine-50/60">
                <Avatar student={c} size={34} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-bold text-ink">{fullName(c)}</p>
                  <p className="font-mono text-[11px] text-soft">{c.regId}</p>
                </div>
                <Chip tone="pine">{sectionShort(db, c.enrollment?.classId, c.enrollment?.sectionId)}</Chip>
                <Chip tone="gray">View</Chip>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {editing && (
        <EditFamilyModal
          family={family}
          onClose={() => setEditing(false)}
          onSaved={(newKey) => {
            setEditing(false);
            if (newKey !== family.key) navigate(familyPath(newKey), { replace: true });
          }}
        />
      )}
      {addingLogin && <AddFamilyLoginModal family={family} onClose={() => setAddingLogin(false)} />}
    </div>
  );
}

function EditFamilyModal({ family, onClose, onSaved }: { family: Family; onClose: () => void; onSaved: (newKey: string) => void }) {
  const { update, toast } = useApp();
  const [f, setF] = useState({
    name: family.name === "Guardian not recorded" ? "" : family.name,
    relation: family.relation || "Father",
    phone: family.phone,
    address: family.address,
    mother: family.mother,
  });
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<typeof f>) => setF((s) => ({ ...s, ...p }));

  const save = async () => {
    if (!f.name.trim()) { toast("Guardian name is required.", "warn"); return; }
    const ids = new Set(family.children.map((c) => c.id));
    setBusy(true);
    try {
      const errors = await update((d) => {
        for (const st of d.students) {
          if (!ids.has(st.id)) continue;
          st.guardian.father = f.name.trim();
          st.guardian.relation = f.relation;
          st.guardian.phone = f.phone.trim();
          st.guardian.address = f.address.trim();
          st.guardian.mother = f.mother.trim();
        }
      });
      if (errors.length) { toast(describeSyncErrors(errors), "warn"); return; }
      toast(`Guardian details updated on ${ids.size} student record${ids.size === 1 ? "" : "s"}.`);
      onSaved(familyKeyOf({ father: f.name.trim(), phone: f.phone.trim() }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Edit ${family.name}`}
      kicker="Applies to all linked children"
      onClose={() => { if (!busy) onClose(); }}
      footer={<><Btn variant="soft" disabled={busy} onClick={onClose}>Cancel</Btn><Btn variant="gold" busy={busy} onClick={save}>Save changes</Btn></>}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Guardian name" required><TextInput value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Relationship">
          <Select value={f.relation} onChange={(e) => set({ relation: e.target.value })}>
            {["Father", "Mother", "Guardian", "Uncle", "Aunt", "Other"].map((r) => <option key={r}>{r}</option>)}
          </Select>
        </Field>
        <Field label="Phone"><TextInput value={f.phone} onChange={(e) => set({ phone: e.target.value })} /></Field>
        <Field label="Mother name"><TextInput value={f.mother} onChange={(e) => set({ mother: e.target.value })} /></Field>
        <Field label="Address" className="sm:col-span-2"><TextInput value={f.address} onChange={(e) => set({ address: e.target.value })} /></Field>
      </div>
      <p className="mt-3 text-[11px] text-soft">
        These details are stored on each child's student record, so the change shows on every linked child ({family.children.length}).
      </p>
    </Modal>
  );
}

function AddFamilyLoginModal({ family, onClose }: { family: Family; onClose: () => void }) {
  const { db, update, toast, reconnect } = useApp();
  const suggested = `${family.name.split(/\s+/)[0].toLowerCase().replace(/[^a-z0-9]/g, "")}${phoneKey(family.phone).slice(-4)}`;
  const [username, setUsername] = useState(suggested);
  const [password, setPassword] = useState(() => Math.random().toString(36).slice(2, 10));
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const un = username.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(un)) { toast("Username must be 3-64 characters: letters, numbers, dot, underscore or hyphen.", "warn"); return; }
    if (password.trim().length < 6) { toast("Password must be at least 6 characters.", "warn"); return; }
    if (db.users.some((u) => u.username.toLowerCase() === un)) { toast("That username is already taken.", "warn"); return; }
    setBusy(true);
    try {
      const errors = await update((d) => {
        d.users.push({
          id: uid(), name: family.name, username: un, password: password.trim(), role: "guardian",
          roleId: defaultRoleIdFor("guardian"), status: "active", phone: family.phone, email: "",
          childrenIds: family.children.map((c) => c.id), createdAt: todayISO(),
        });
      });
      if (errors.length) { toast(describeSyncErrors(errors), "warn"); return; }
      toast(`Login created for ${family.name}.`);
      await reconnect();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Add login for ${family.name}`}
      kicker="Optional — lets the guardian sign in"
      onClose={() => { if (!busy) onClose(); }}
      footer={<><Btn variant="soft" disabled={busy} onClick={onClose}>Cancel</Btn><Btn variant="gold" busy={busy} onClick={save}><KeyRound className="h-4 w-4" />Create login</Btn></>}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Username" required><TextInput value={username} onChange={(e) => setUsername(e.target.value)} className="font-mono" autoComplete="off" /></Field>
        <Field label="Temporary password" required hint="share this with the guardian"><TextInput value={password} onChange={(e) => setPassword(e.target.value)} className="font-mono" autoComplete="off" /></Field>
      </div>
      <p className="mt-3 rounded-lg border border-pine-200 bg-pine-50 px-3 py-2.5 text-[12px] text-pine-800 dark:text-mint-100">
        Will be linked to {family.children.length} child{family.children.length === 1 ? "" : "ren"}: {family.children.map((c) => shortName(c)).join(", ")}.
      </p>
    </Modal>
  );
}

/* ================= user management (admin, req 16) ================= */
export function UsersPage() {
  const [delUser, setDelUser] = useState<User | null>(null);
  const {
    db,
    currentUser,
    update,
    toast,
    reconnect,
  } = useApp();
  const peopleLoaded = usePeopleGroup();

  const confirm = useConfirm();

  const [bulkOpen, setBulkOpen] = useState(false);
  const staffDir = useStaffDirectory();
  const navStaff = useNavigate();
  const qcStaff = useQueryClient();
  const [staffCardsOpen, setStaffCardsOpen] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [edit, setEdit] =
    useState<User | "new" | null>(
      null
    );

  const [conflict, setConflict] =
    useState<User | null>(null);

  const [tab, setTab] = useState<
    "all" |
    "teacher" |
    "student" |
    "guardian" |
    "admin"
  >("all");

  const [q, setQ] = useState("");
  const [cls, setCls] =
    useState("");
  const [sec, setSec] =
    useState("");

  const showClassFilter =
    tab === "student" ||
    tab === "guardian";

  const relLabel = (u: User) => {
    if (u.role === "admin") {
      return "Administrative account";
    }

    if (u.role === "teacher") {
      const teacher = u.teacherId
        ? db.teachers.find(
            (t) =>
              t.id ===
              u.teacherId
          )
        : undefined;

      return teacher?.name
        ? `Staff · ${teacher.name}`
        : "Staff record not linked";
    }

    if (u.role === "student") {
      const student =
        u.studentId
          ? db.students.find(
              (s) =>
                s.id ===
                u.studentId
            )
          : undefined;

      if (!student) {
        return "Student record not linked";
      }

      const enrollment =
        student.enrollment;

      const clsName = enrollment
        ? getClass(
            db,
            enrollment.classId
          )?.name
        : undefined;

      const secName = enrollment
        ? getSection(
            db,
            enrollment.classId,
            enrollment.sectionId
          )?.name
        : undefined;

      return clsName
        ? `Student · ${clsName}${
            secName
              ? ` · ${secName}`
              : ""
          }`
        : "Student record";
    }

    const count =
      u.childrenIds?.length ?? 0;

    return count === 1
      ? "Guardian · 1 child"
      : `Guardian · ${count} children`;
  };

  const rows = db.users
    .filter(
      (u) =>
        tab === "all" ||
        u.role === tab
    )
    .filter((u) => {
      const needle =
        q.trim().toLowerCase();

      return (
        !needle ||
        u.name
          .toLowerCase()
          .includes(needle) ||
        u.username
          .toLowerCase()
          .includes(needle)
      );
    })
    .filter((u) => {
      if (
        !showClassFilter ||
        !cls
      ) {
        return true;
      }

      const ids =
        u.role === "student"
          ? ([u.studentId].filter(
              Boolean
            ) as string[])
          : u.role === "guardian"
            ? u.childrenIds ??
              []
            : [];

      return ids.some(
        (studentId) => {
          const student =
            db.students.find(
              (s) =>
                s.id ===
                studentId
            );

          return (
            student?.enrollment
              ?.classId ===
              cls &&
            (!sec ||
              student
                .enrollment
                .sectionId === sec)
          );
        }
      );
    })
    .sort((a, b) =>
      a.name.localeCompare(b.name)
    );

  if (
    !hasPermission(
      db,
      currentUser,
      "users.manage"
    )
  ) {
    return (
      <AccessDenied
        required="users.manage"
        reason="Your role doesn't include account administration. Ask an administrator to make changes here."
      />
    );
  }

  const blank: User = {
    id: "",
    name: "",
    username: "",
    password: "",
    role: "student",
    roleId: "student",
    status: "active",
    createdAt: todayISO(),
  };

  const uploadStaffPhoto = async (userId: string, file: File) => {
    if (!/^image\//.test(effectiveImageType(file)) && !/\.(heic|heif)$/i.test(file.name)) { toast("Choose an image file (JPG/PNG).", "warn"); return; }
    if (!isStorageConfigured) { toast("Photo upload needs file storage to be connected.", "warn"); return; }
    setPhotoBusy(true);
    try {
      const { key } = await uploadFile({ file, ownerType: "staff_photo", ownerId: userId });
      await setStaffPhoto(userId, key);
      await qcStaff.invalidateQueries({ queryKey: ["staff-directory"] });
      toast("Staff photo saved.");
    } catch (e) {
      toast(`Photo upload failed: ${e instanceof Error ? e.message : String(e)}`, "warn");
    } finally { setPhotoBusy(false); }
  };

  const removeStaffPhoto = async (userId: string) => {
    setPhotoBusy(true);
    try {
      await setStaffPhoto(userId, "");
      await qcStaff.invalidateQueries({ queryKey: ["staff-directory"] });
      toast("Staff photo removed.");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't remove the photo.", "warn");
    } finally { setPhotoBusy(false); }
  };

  const draft =
    edit === "new"
      ? blank
      : edit;

  const set = (
    patch: Partial<User>
  ) =>
    setEdit((p) =>
      p && p !== "new"
        ? {
            ...p,
            ...patch,
          }
        : p === "new"
          ? {
              ...blank,
              ...patch,
            }
          : p
    );

  const finalizeSave = async (
    loginUsername: string,
    loginPassword: string,
    replaceId?: string
  ) => {
    if (!draft) return;

    const isNew = !draft.id;
    const passwordToSet =
      loginPassword.trim();

    const errors = await update((d) => {
      if (replaceId) {
        const ridx =
          d.users.findIndex(
            (u) =>
              u.id ===
              replaceId
          );

        if (ridx >= 0) {
          d.users.splice(ridx, 1);
        }
      }

      if (draft.id) {
        const u =
          d.users.find(
            (x) =>
              x.id ===
              draft.id
          )!;

        Object.assign(u, {
          ...draft,
          name: draft.name.trim(),
          username:
            loginUsername,
          password: "",
        });
      } else {
        d.users.push({
          ...draft,
          id: uid(),
          name: draft.name.trim(),
          username:
            loginUsername,
          password:
            passwordToSet,
        });
      }
    });

    if (errors.length) {
      toast(
        describeSyncErrors(errors),
        "warn"
      );
      return;
    }

    if (!isNew && passwordToSet) {
      try {
        await changeUserPassword(
          draft.id!,
          passwordToSet
        );
      } catch (e) {
        toast(
          `User saved, but password was not changed: ${
            (e as Error).message
          }`,
          "warn"
        );

        setEdit(null);
        return;
      }
    }

    toast(
      draft.id
        ? passwordToSet
          ? "User updated and password changed."
          : "User updated."
        : `User created with role "${draft.role}".`
    );

    if (isNew) {
      await reconnect();
    }

    setEdit(null);
  };

  const toggleStatus = async (u: User) => {
    if (u.id === currentUser?.id) {
      toast("You can't disable your own account.", "warn");
      return;
    }

    const next = u.status === "active" ? "disabled" : "active";

    const errors = await update((d) => {
      const target = d.users.find((x) => x.id === u.id);
      if (target) target.status = next;
    });

    if (errors.length) {
      toast(describeSyncErrors(errors), "warn");
      return;
    }

    toast(`${u.name} is now ${next}.`);
  };

  const removeUser = (user: User) => {
    if (user.id === currentUser?.id) { toast("You can't delete your own account.", "warn"); return; }
    setDelUser(user);
  };

  const save = async () => {
    if (!draft) return;

    if (draft.id && draft.id === currentUser?.id) {
      const stored = db.users.find((u) => u.id === draft.id);
      if (stored && (stored.role !== draft.role || stored.roleId !== draft.roleId || stored.status !== draft.status)) {
        toast("You can't change your own role, permission profile or status.", "warn");
        return;
      }
    }

    if (
      !draft.name.trim() ||
      !draft.username.trim()
    ) {
      toast(
        "Name and username are required.",
        "warn"
      );
      return;
    }

    if (
      !draft.id &&
      !draft.password.trim()
    ) {
      toast(
        "A password is required for a new user.",
        "warn"
      );
      return;
    }

    if (
      draft.password.trim() &&
      draft.password.trim().length <
        6
    ) {
      toast(
        "Password must be at least 6 characters.",
        "warn"
      );
      return;
    }

    if (
      draft.role === "teacher" &&
      !draft.teacherId
    ) {
      toast(
        "Pick a staff record to link — a teacher account needs one.",
        "warn"
      );
      return;
    }

    if (
      draft.role === "student" &&
      !draft.studentId
    ) {
      toast(
        "Pick a student record to link — a student account needs one.",
        "warn"
      );
      return;
    }

    const loginUsername =
      draft.username
        .trim()
        .toLowerCase();

    const existing =
      db.users.find(
        (u) =>
          u.username.toLowerCase() ===
            loginUsername &&
          u.id !== draft.id
      );

    if (existing) {
      setConflict(existing);
      return;
    }

    await finalizeSave(
      loginUsername,
      draft.password.trim()
    );
  };

  const exportUsersPdf = async () => {
    if (!rows.length) { toast("There are no users to export.", "warn"); return; }
    setPdfBusy(true);
    try {
      const { saveQuickPdf } = await import("../lib/quickPdf");
      const roleName = (u: User) => db.roles.find((r) => r.id === u.roleId)?.name ?? u.role;
      const active = rows.filter((u) => u.status === "active").length;
      await saveQuickPdf({
        settings: db.settings, title: "Users & Roles",
        subtitle: [tab === "all" ? "All users" : `Base role: ${tab}`, q.trim() && `Search "${q.trim()}"`].filter(Boolean).join("  |  "),
        fileName: `users-${new Date().toISOString().slice(0, 10)}.pdf`,
        cols: [
          { label: "Name", w: 34, bold: true }, { label: "Username", w: 24 }, { label: "Staff no.", w: 14 },
          { label: "Permission role", w: 24 }, { label: "Relationship", w: 36 }, { label: "Status", w: 14 },
        ],
        rows: rows.map((u) => [u.name, `@${u.username}`, staffDir.data?.byId.get(u.id)?.staff_no ?? "", roleName(u), relLabel(u), u.status]),
        stats: [
          { value: String(rows.length), label: "Users", accent: "gold" }, { value: String(active), label: "Active", accent: "pine" },
          { value: String(rows.length - active), label: "Disabled", accent: "rose" },
        ],
      });
    } catch (e) { toast((e as Error).message || "Could not create the PDF.", "warn"); } finally { setPdfBusy(false); }
  };

  return (
    <div className="mx-auto max-w-6xl">
      {delUser && <DeleteWithHistory kind="user" id={delUser.id} title={delUser.name} onClose={() => setDelUser(null)} />}
      <PageHead
        kicker="Administration"
        title="Users & roles"
        sub="Manage accounts, roles and access. Passwords are changed directly in authentication and are never stored in profile records."
      >
        <div className="flex flex-wrap gap-2">
          <Btn variant="soft" onClick={exportUsersPdf} busy={pdfBusy}>
            <FileDown className="h-4 w-4" />
            PDF
          </Btn>
          <Btn variant="soft" onClick={() => setBulkOpen(true)}>
            <Users className="h-4 w-4" />
            Existing people
          </Btn>
          <Btn variant="soft" onClick={() => setStaffCardsOpen(true)}>
            <CreditCard className="h-4 w-4" />
            Staff ID cards
          </Btn>
          <Btn
            variant="gold"
            onClick={() =>
              setEdit("new")
            }
          >
            <Plus className="h-4 w-4" />
            New user
          </Btn>
        </div>
      </PageHead>

      <div className="mb-4">
        <Tabs
          tabs={[
            {
              id: "all",
              label: `All · ${db.users.length}`,
            },
            {
              id: "teacher",
              label: `Teachers · ${
                db.users.filter(
                  (u) =>
                    u.role ===
                    "teacher"
                ).length
              }`,
            },
            {
              id: "student",
              label: `Students · ${
                db.users.filter(
                  (u) =>
                    u.role ===
                    "student"
                ).length
              }`,
            },
            {
              id: "guardian",
              label: `Families · ${
                db.users.filter(
                  (u) =>
                    u.role ===
                    "guardian"
                ).length
              }`,
            },
            {
              id: "admin",
              label: `Admins · ${
                db.users.filter(
                  (u) =>
                    u.role ===
                    "admin"
                ).length
              }`,
            },
          ]}
          active={tab}
          onChange={(id) => {
            setTab(
              id as typeof tab
            );
            setCls("");
            setSec("");
          }}
        />
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />

          <TextInput
            value={q}
            onChange={(e) =>
              setQ(
                e.target.value
              )
            }
            placeholder="Search name or username…"
            className="!pl-9"
          />
        </div>

        {showClassFilter && (
          <>
            <Select
              value={cls}
              onChange={(e) => {
                setCls(
                  e.target.value
                );
                setSec("");
              }}
              className="!w-40"
            >
              <option value="">
                All grades
              </option>

              {db.classes.map(
                (c) => (
                  <option
                    key={c.id}
                    value={c.id}
                  >
                    {c.name}
                  </option>
                )
              )}
            </Select>

            <Select
              value={sec}
              onChange={(e) =>
                setSec(
                  e.target.value
                )
              }
              className="!w-36"
              disabled={!cls}
            >
              <option value="">
                All sections
              </option>

              {getClass(
                db,
                cls
              )?.sections.map(
                (s) => (
                  <option
                    key={s.id}
                    value={s.id}
                  >
                    Section {s.name}
                  </option>
                )
              )}
            </Select>
          </>
        )}
      </div>

      <Panel className="anim-rise overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px]">
            <thead className="border-b border-mist bg-paper/60">
              <tr>
                <th className={thCls()}>
                  User
                </th>
                <th className={thCls()}>
                  Role
                </th>
                <th
                  className={`${thCls()} hidden md:table-cell`}
                >
                  Relationship
                </th>
                <th className={thCls()}>
                  Status
                </th>
                <th className={thCls()}></th>
              </tr>
            </thead>

            <tbody className="divide-y divide-mist/70">
              {!peopleLoaded && rows.length === 0 && (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-10 text-center text-[12.5px] text-soft"
                  >
                    Loading users…
                  </td>
                </tr>
              )}

              {peopleLoaded && rows.length === 0 && (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-10 text-center text-[12.5px] text-soft"
                  >
                    No users match these
                    filters.
                  </td>
                </tr>
              )}

              {rows.map((u) => (
                <tr
                  key={u.id}
                  className="transition-colors hover:bg-pine-50/50"
                >
                  <td className={tdCls()}>
                    <span
                      className={`flex items-center gap-3 ${(u.role === "admin" || u.role === "teacher") && canOpenStaffProfile(db, currentUser, u.id) ? "cursor-pointer" : ""}`}
                      title={(u.role === "admin" || u.role === "teacher") && canOpenStaffProfile(db, currentUser, u.id) ? "Open staff profile" : undefined}
                      onClick={(u.role === "admin" || u.role === "teacher") && canOpenStaffProfile(db, currentUser, u.id) ? () => navStaff(`/admin/staff/${u.id}`) : undefined}
                    >
                      {u.role === "admin" || u.role === "teacher" ? (
                        <StaffAvatar id={u.id} name={u.name} role={u.role} photoKey={staffDir.data?.byId.get(u.id)?.photo_path} size={34} />
                      ) : (
                        <UserAvatar
                          name={u.name}
                          role={u.role}
                          size={34}
                        />
                      )}

                      <span>
                        <span className="block font-bold text-ink">
                          {u.name}

                          {u.id ===
                            currentUser?.id && (
                            <span className="ml-1.5 text-[10.5px] font-semibold text-gold-600 dark:text-gold-400">
                              (you)
                            </span>
                          )}
                        </span>

                        <span className="font-mono text-[11px] text-soft">
                          @{u.username}
                          {staffDir.data?.byId.get(u.id)?.staff_no ? ` · ${staffDir.data.byId.get(u.id)!.staff_no}` : ""}
                        </span>
                      </span>
                    </span>
                  </td>

                  <td className={tdCls()}>
                    <RoleBadge
                      role={u.role}
                      full
                    />
                  </td>

                  <td
                    className={`${tdCls()} hidden text-soft md:table-cell`}
                  >
                    {relLabel(u)}
                  </td>

                  <td className={tdCls()}>
                    <button
                      onClick={() =>
                        toggleStatus(u)
                      }
                      className="cursor-pointer"
                      title="Toggle status"
                    >
                      <Chip
                        tone={
                          u.status ===
                          "active"
                            ? "pine"
                            : "rust"
                        }
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            u.status ===
                            "active"
                              ? "bg-pine-500 live-dot"
                              : "bg-rust-500"
                          }`}
                        />
                        {u.status}
                      </Chip>
                    </button>
                  </td>

                  <td
                    className={`${tdCls()} text-right whitespace-nowrap`}
                  >
                    <span className="inline-flex gap-1">
                      <button
                        onClick={() =>
                          setEdit({
                            ...u,
                            password: "",
                          })
                        }
                        className="cursor-pointer rounded p-1.5 text-soft hover:bg-pine-100 hover:text-pine-700 dark:hover:text-mint-200"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>

                      <button
                        onClick={() =>
                          removeUser(u)
                        }
                        disabled={
                          u.id ===
                          currentUser?.id
                        }
                        className="cursor-pointer rounded p-1.5 text-soft hover:bg-rust-100 hover:text-rust-600 dark:hover:text-ember-400 disabled:cursor-not-allowed disabled:opacity-30"
                        title={
                          u.id ===
                          currentUser?.id
                            ? "You can't delete your own account"
                            : `Delete ${u.name}`
                        }
                        aria-label={
                          u.id ===
                          currentUser?.id
                            ? "You can't delete your own account"
                            : `Delete ${u.name}`
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      {bulkOpen && <AddLoginsModal onClose={() => setBulkOpen(false)} />}
      {staffCardsOpen && <StaffIdCardsModal onClose={() => setStaffCardsOpen(false)} />}

      {draft && (
        <Modal
          title={
            draft.id
              ? `Edit ${draft.name}`
              : "New user"
          }
          kicker="Authentication & access"
          onClose={() =>
            setEdit(null)
          }
          wide
          footer={
            <>
              <Btn
                variant="soft"
                onClick={() =>
                  setEdit(null)
                }
              >
                Cancel
              </Btn>

              <Btn variant="gold" onClick={save}>
                <ShieldCheck className="h-4 w-4" />
                Save user
              </Btn>
            </>
          }
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Full name"
              required
            >
              <TextInput
                value={draft.name}
                onChange={(e) =>
                  set({
                    name: e.target.value,
                  })
                }
              />
            </Field>

            <Field label="Email">
              <TextInput
                value={
                  draft.email ?? ""
                }
                onChange={(e) =>
                  set({
                    email:
                      e.target.value,
                  })
                }
              />
            </Field>

            <Field
              label="Username"
              required
            >
              <TextInput
                value={
                  draft.username
                }
                readOnly={Boolean(
                  draft.id
                )}
                onChange={(e) =>
                  set({
                    username:
                      e.target.value,
                  })
                }
                className="font-mono"
              />
            </Field>

            <Field
              label={
                draft.id
                  ? "New password (optional)"
                  : "Password"
              }
              required={!draft.id}
            >
              <TextInput
                type="password"
                value={
                  draft.password
                }
                onChange={(e) =>
                  set({
                    password:
                      e.target.value,
                  })
                }
                className="font-mono"
              />
            </Field>

            <Field
              label="Base role"
              required
              hint="drives relationships"
            >
              <Select
                value={draft.role}
                disabled={!!draft.id && draft.id === currentUser?.id}
                onChange={(e) => {
                  const r =
                    e.target
                      .value as Role;

                  set({
                    role: r,
                    roleId:
                      defaultRoleIdFor(
                        r
                      ),
                    teacherId:
                      undefined,
                    studentId:
                      undefined,
                    childrenIds:
                      r ===
                      "guardian"
                        ? []
                        : undefined,
                  });
                }}
              >
                <option value="admin">
                  Administrator
                </option>
                <option value="teacher">
                  Teacher
                </option>
                <option value="student">
                  Student
                </option>
                <option value="guardian">
                  Guardian
                </option>
              </Select>
            </Field>

            <Field
              label="Permission profile"
              required
              hint="drives what they can do"
            >
              <Select
                value={
                  draft.roleId
                }
                disabled={!!draft.id && draft.id === currentUser?.id}
                onChange={(e) =>
                  set({
                    roleId:
                      e.target
                        .value,
                  })
                }
              >
                {db.roles
                  .filter(
                    (r) =>
                      r.status ===
                        "active" &&
                      r.appliesTo.includes(
                        draft.role
                      )
                  )
                  .map((r) => (
                    <option
                      key={r.id}
                      value={r.id}
                    >
                      {r.name}
                      {r.system
                        ? ""
                        : " · custom"}
                    </option>
                  ))}
              </Select>
            </Field>

            <Field
              label="Status"
              required
            >
              <Select
                value={
                  draft.status
                }
                disabled={!!draft.id && draft.id === currentUser?.id}
                onChange={(e) =>
                  set({
                    status:
                      e.target
                        .value as UserStatus,
                  })
                }
              >
                <option value="active">
                  Active
                </option>
                <option value="disabled">
                  Disabled
                </option>
              </Select>
            </Field>
          </div>

          {!!draft.id && draft.id === currentUser?.id && (
            <p className="mt-2 rounded-lg border border-gold-200 bg-gold-100/60 px-3 py-2 text-[11.5px] font-semibold text-gold-700 dark:text-gold-300">
              This is your own account — you can't change your role, permission profile or status. Ask another administrator.
            </p>
          )}

          <div className="mt-4 rounded-lg border border-pine-200 bg-pine-50 p-3.5">
            <p className="mb-2 text-[11.5px] font-bold uppercase tracking-[0.1em] text-pine-800 dark:text-mint-100">
              Relationship — what this
              account can reach
            </p>

            {draft.role ===
              "teacher" && (
              <Field
                label="Link to staff record"
                hint="class access follows their subject assignments"
              >
                <Select
                  value={
                    draft.teacherId ??
                    ""
                  }
                  onChange={(e) =>
                    set({
                      teacherId:
                        e.target
                          .value ||
                        undefined,
                    })
                  }
                >
                  <option value="">
                    — none —
                  </option>

                  {db.teachers.map(
                    (t) => (
                      <option
                        key={t.id}
                        value={t.id}
                      >
                        {t.name}
                      </option>
                    )
                  )}
                </Select>
              </Field>
            )}

            {draft.role ===
              "student" && (
              <div>
                <p className="mb-1.5 text-[11.5px] font-bold uppercase tracking-[0.08em] text-soft">
                  Link to student record
                  {draft.studentId
                    ? " — 1 selected"
                    : ""}
                </p>

                <StudentPicker
                  db={db}
                  selectedIds={
                    draft.studentId
                      ? [
                          draft.studentId,
                        ]
                      : []
                  }
                  onToggle={(id) =>
                    set({
                      studentId:
                        id ===
                        draft.studentId
                          ? undefined
                          : id,
                    })
                  }
                  placeholder="Search the student by name or ID…"
                />
              </div>
            )}

            {draft.role ===
              "guardian" && (
              <div>
                <p className="mb-1.5 text-[11.5px] font-bold uppercase tracking-[0.08em] text-soft">
                  Children —{" "}
                  {
                    (
                      draft.childrenIds ??
                      []
                    ).length
                  }{" "}
                  selected
                </p>

                <StudentPicker
                  db={db}
                  selectedIds={
                    draft.childrenIds ??
                    []
                  }
                  onToggle={(id) =>
                    set({
                      childrenIds:
                        (
                          draft.childrenIds ??
                          []
                        ).includes(
                          id
                        )
                          ? (
                              draft.childrenIds ??
                              []
                            ).filter(
                              (x) =>
                                x !==
                                id
                            )
                          : [
                              ...(draft.childrenIds ??
                                []),
                              id,
                            ],
                    })
                  }
                  placeholder="Search a child by name or student ID…"
                />
              </div>
            )}

            {draft.role ===
              "admin" && (
              <p className="text-[12px] text-pine-800 dark:text-mint-100">
                Administrators manage
                the whole school — users,
                records, settings and
                communication.
              </p>
            )}

            {draft.id && (draft.role === "admin" || draft.role === "teacher") && (
              <div className="flex items-center gap-3 rounded-xl border border-mist p-3 sm:col-span-2">
                <StaffAvatar id={draft.id} name={draft.name} role={draft.role} photoKey={staffDir.data?.byId.get(draft.id)?.photo_path} size={56} />
                <div className="min-w-0 flex-1">
                  <p className="text-[12.5px] font-bold text-ink">
                    Staff photo & ID{staffDir.data?.byId.get(draft.id)?.staff_no ? ` · ${staffDir.data.byId.get(draft.id)!.staff_no}` : ""}
                  </p>
                  <p className="text-[11px] text-soft">Printed on the staff ID card. JPG or PNG, up to 5 MB.</p>
                </div>
                <label className={`cursor-pointer rounded-lg bg-pine-800 px-3 py-1.5 text-[12px] font-bold text-white ${photoBusy ? "pointer-events-none opacity-60" : ""}`}>
                  {photoBusy ? "Uploading…" : staffDir.data?.byId.get(draft.id)?.photo_path ? "Replace" : "Upload"}
                  <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" disabled={photoBusy}
                    onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f && draft.id) void uploadStaffPhoto(draft.id, f); }} />
                </label>
                {staffDir.data?.byId.get(draft.id)?.photo_path && (
                  <Btn size="sm" variant="soft" disabled={photoBusy} onClick={() => void removeStaffPhoto(draft.id)}>Remove</Btn>
                )}
              </div>
            )}
          </div>
        </Modal>
      )}

      {conflict && draft && (
        <UsernameConflictModal
          existing={conflict}
          username={draft.username
            .trim()
            .toLowerCase()}
          password={draft.password.trim()}
          onCancel={() =>
            setConflict(null)
          }
          onReplace={async () => {
            const c = conflict;
            setConflict(null);

            await finalizeSave(
              draft.username
                .trim()
                .toLowerCase(),
              draft.password.trim(),
              c!.id
            );
          }}
          onUseNew={async (
            u,
            p
          ) => {
            const other =
              db.users.find(
                (x) =>
                  x.username.toLowerCase() ===
                    u &&
                  x.id !==
                    draft.id
              );

            if (other) {
              setConflict(other);
              return;
            }

            setConflict(null);
            await finalizeSave(
              u,
              p
            );
          }}
        />
      )}
    </div>
  );
}

/* ================= profile (any role) ================= */
export function ProfilePage() {
  const {
    db,
    currentUser,
    toast,
    reconnect,
    logout,
  } = useApp();

  useLazyGroups("academics");

  const nav = useNavigate();

  const [username, setUsername] =
    useState(
      currentUser?.username ??
        ""
    );

  const [fullName, setFullName] =
    useState(
      currentUser?.name ?? ""
    );

  const [pw, setPw] = useState({
    current: "",
    next: "",
    confirm: "",
  });

  const [saving, setSaving] =
    useState(false);

  if (!currentUser) {
    return null;
  }

  const u = currentUser;

  const saveProfile = async () => {
    const nextUsername =
      username
        .trim()
        .toLowerCase();

    if (!nextUsername) {
      toast(
        "Username is required.",
        "warn"
      );
      return;
    }

    if (
      !/^[a-z0-9][a-z0-9._-]{2,63}$/.test(
        nextUsername
      )
    ) {
      toast(
        "Username must be 3-64 characters using letters, numbers, dot, underscore or hyphen.",
        "warn"
      );
      return;
    }

    if (
      pw.next &&
      pw.next.length < 6
    ) {
      toast(
        "New password must be at least 6 characters.",
        "warn"
      );
      return;
    }

    if (
      pw.next &&
      pw.next !==
        pw.confirm
    ) {
      toast(
        "New passwords don't match.",
        "warn"
      );
      return;
    }

    if (
      pw.next &&
      !pw.current
    ) {
      toast(
        "Enter your current password to change your password.",
        "warn"
      );
      return;
    }

    setSaving(true);

    try {
      await updateMyProfile({
        username:
          nextUsername,
        fullName:
          fullName.trim(),
        currentPassword:
          pw.current ||
          undefined,
        newPassword:
          pw.next ||
          undefined,
      });

      setPw({
        current: "",
        next: "",
        confirm: "",
      });

      setUsername(
        nextUsername
      );

      toast("Profile updated.");

      await reconnect();
    } catch (e) {
      toast(
        (e as Error).message ||
          "Could not update your profile.",
        "warn"
      );
    } finally {
      setSaving(false);
    }
  };

  const pairs =
    teacherPairs(db, u);

  const me =
    studentOf(db, u);

  const kids =
    childrenOf(db, u);

  return (
    <div className="mx-auto max-w-4xl">
      <PageHead
        kicker="Account"
        title="My profile"
        sub="Your identity, role and the relationships that shape your access."
      />

      <div className="grid gap-4 md:grid-cols-5">
        <Panel className="anim-rise p-5 md:col-span-2">
          <div className="flex items-center gap-3">
            <UserAvatar
              name={u.name}
              role={u.role}
              size={54}
            />

            <div>
              <p className="font-display text-[17px] font-extrabold text-ink">
                {u.name}
              </p>

              <div className="mt-1 flex items-center gap-1.5">
                <RoleBadge
                  role={u.role}
                  full
                />

                <Chip
                  tone={
                    u.status ===
                    "active"
                      ? "pine"
                      : "rust"
                  }
                >
                  {u.status}
                </Chip>
              </div>
            </div>
          </div>

          <dl className="mt-4 space-y-2.5 text-[13px]">
            <div className="flex justify-between gap-3">
              <dt className="text-soft">
                Username
              </dt>
              <dd className="font-mono font-semibold text-ink">
                @{u.username}
              </dd>
            </div>

            <div className="flex justify-between gap-3">
              <dt className="text-soft">
                Email
              </dt>
              <dd className="font-semibold text-ink">
                {u.email || "—"}
              </dd>
            </div>

            <div className="flex justify-between gap-3">
              <dt className="text-soft">
                Phone
              </dt>
              <dd className="font-semibold text-ink">
                {u.phone || "—"}
              </dd>
            </div>

            <div className="flex justify-between gap-3">
              <dt className="text-soft">
                Member since
              </dt>
              <dd className="font-semibold text-ink">
                {fmtDate(
                  u.createdAt
                )}
              </dd>
            </div>
          </dl>
        </Panel>

        {u.role === "admin" && <TwoFactorPanel />}

        <Panel className="anim-rise p-5 md:col-span-3">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void saveProfile();
            }}
          >
            <h2 className="font-display text-[15px] font-bold">
              Account settings
            </h2>

            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <Field
                label="Username"
                required
              >
                <TextInput
                  value={username}
                  onChange={(e) =>
                    setUsername(
                      e.target.value
                    )
                  }
                  className="font-mono"
                  autoComplete="username"
                />
              </Field>

              <Field label="Full name">
                <TextInput
                  value={fullName}
                  onChange={(e) =>
                    setFullName(
                      e.target.value
                    )
                  }
                  autoComplete="name"
                />
              </Field>

              <Field label="Current password">
                <TextInput
                  type="password"
                  value={pw.current}
                  onChange={(e) =>
                    setPw((p) => ({
                      ...p,
                      current:
                        e.target.value,
                    }))
                  }
                  className="font-mono"
                  autoComplete="current-password"
                />
              </Field>

              <Field label="New password">
                <TextInput
                  type="password"
                  value={pw.next}
                  onChange={(e) =>
                    setPw((p) => ({
                      ...p,
                      next:
                        e.target.value,
                    }))
                  }
                  className="font-mono"
                  autoComplete="new-password"
                />
              </Field>

              <Field
                label="Confirm new password"
                className="sm:col-span-2"
              >
                <TextInput
                  type="password"
                  value={
                    pw.confirm
                  }
                  onChange={(e) =>
                    setPw((p) => ({
                      ...p,
                      confirm:
                        e.target.value,
                    }))
                  }
                  className="font-mono"
                  autoComplete="new-password"
                />
              </Field>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <Btn variant="gold"
                type="submit"
                disabled={saving}
              >
                <Lock className="h-4 w-4" />
                {saving
                  ? "Saving…"
                  : "Save account settings"}
              </Btn>

              <Btn
                type="button"
                variant="outline"
                onClick={() => {
                  logout();
                  nav("/login", {
                    replace: true,
                  });
                }}
              >
                <X className="h-4 w-4" />
                Sign out
              </Btn>
            </div>
          </form>

          {u.role === "teacher" && (
            <div className="mt-6 border-t border-mist pt-4">
              <h3 className="mb-2 font-display text-[14px] font-bold">
                My classes
              </h3>

              <div className="flex flex-wrap gap-1.5">
                {pairs.map((p) => (
                  <Chip
                    key={
                      p.classId +
                      p.sectionId
                    }
                    tone="pine"
                    className="!text-[11.5px]"
                  >
                    <Layers className="h-3 w-3" />

                    {sectionShort(
                      db,
                      p.classId,
                      p.sectionId
                    )}{" "}
                    ·{" "}
                    {p.subjectIds
                      .map(
                        (s) =>
                          getSubject(
                            db,
                            s
                          )?.code
                      )
                      .join("/")}
                  </Chip>
                ))}

                {pairs.length ===
                  0 && (
                  <Chip tone="gray">
                    No assignments yet
                  </Chip>
                )}
              </div>
            </div>
          )}

          {u.role ===
            "guardian" && (
            <div className="mt-6 border-t border-mist pt-4">
              <h3 className="mb-2 font-display text-[14px] font-bold">
                My children
              </h3>

              <div className="grid gap-2 sm:grid-cols-2">
                {kids.map((k) => (
                  <button
                    key={k.id}
                    onClick={() =>
                      nav(
                        `/guardian/children/${k.id}`
                      )
                    }
                    className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-mist bg-paper/60 px-3 py-2.5 text-left transition-all hover:-translate-y-0.5 hover:border-gold-400 hover:shadow-md"
                  >
                    <Avatar
                      student={k}
                      size={32}
                    />

                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-bold text-ink">
                        {shortName(k)}
                      </span>

                      <span className="text-[10.5px] text-soft">
                        {sectionShort(
                          db,
                          k.enrollment
                            ?.classId,
                          k.enrollment
                            ?.sectionId
                        )}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {u.role ===
            "student" &&
            me && (
              <div className="mt-6 border-t border-mist pt-4">
                <h3 className="mb-2 font-display text-[14px] font-bold">
                  My placement
                </h3>

                <div className="flex flex-wrap items-center gap-2">
                  <Chip
                    tone="pine"
                    className="!text-[11.5px]"
                  >
                    <BookOpen className="h-3 w-3" />
                    {sectionLabel(
                      db,
                      me.enrollment
                        ?.classId,
                      me.enrollment
                        ?.sectionId
                    )}
                  </Chip>

                  <Chip
                    tone="gray"
                    className="font-mono"
                  >
                    {me.regId}
                  </Chip>

                  <Chip tone="gold">
                    Avg{" "}
                    {studentAverage(
                      db,
                      me
                    ) ?? "—"}
                    %
                  </Chip>
                </div>
              </div>
            )}
        </Panel>
      </div>
    </div>
  );
}
