import { useMemo, useRef, useState } from "react";
import { jsPDF } from "jspdf";
import { loadSchoolLogo, drawLogoTile } from "../lib/pdfLogo";
import { printPdf } from "../lib/printPdf";
import {
  Camera, Check, ChevronLeft, ChevronRight, CreditCard, Download, FileText, GraduationCap, ImagePlus,
  Printer, Trash2, Upload, User, Users, X,
} from "lucide-react";
import type { Student, StudentDoc, User as UserAccount } from "../types";
import { describeSyncErrors, fmtYear, getClass, getSection, getYear, sectionLabel, todayISO, uid, useApp } from "../store";
import { pushAudit } from "../rbac";
import { Btn, Chip, Field, Modal, Panel, SchoolLogo, Select, TextArea, TextInput, UsernameConflictModal, checkboxCls } from "../ui";
import { getDownloadDataUrl, isStorageConfigured, uploadFile, useSignedUrl } from "../lib/storage";
import { hasPermission } from "../rbac";
import { saveStudent, createUserAccount, useUsers } from "../lib/api";
import { deleteUserAccount } from "../lib/backend";

const readAsDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("read failed"));
    r.readAsDataURL(file);
  });

const STEPS = ["Personal", "Guardian", "Admission", "Placement", "Photo & Docs", "Review"];

interface WizardProps {
  student?: Student; // present = edit mode
  onClose: () => void;
  onSaved?: (id: string) => void;
}

export function RegistrationWizard({ student, onClose, onSaved }: WizardProps) {
  const { db, currentUser, yearId, update, toast, reconnect, mode } = useApp();
  const isEdit = !!student;
  // Registering a student and issuing them a login are gated separately: the
  // server enforces `students.create` on the insert and `users.manage` on
  // account creation independently (a role like Coordinator can have one
  // without the other), so the UI must mirror both checks rather than a
  // single coarse "admin" flag — otherwise a user with only `students.create`
  // could tick "Create a student login", fill it in, and only find out at
  // save time that the login half of the request was rejected server-side.
  const canCreateLogin = hasPermission(db, currentUser, "users.manage");
  // Generated once, up front — files uploaded during the wizard (before the
  // student row exists) need a stable id to key their storage path off of.
  const [studentId] = useState(() => student?.id ?? uid());
  const activeYear = getYear(db, yearId) ?? db.years.find((y) => y.active);
  const yrPrefix = activeYear ? activeYear.name.slice(0, 4) : "2026";

  // In live mode the database assigns the student ID and admission number when a
  // new student is saved (atomic counter that restarts every academic year), so the
  // form only shows them. Editing keeps the existing values untouched.
  const serverNumbers = mode === "live" && !isEdit;
  // Offline/demo mode has no server, so work out the next number from existing students.
  const nextNum = db.students.reduce((max, st) => {
    const m = new RegExp(`^ST-${yrPrefix}-(\\d+)$`).exec(st.regId ?? "");
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0) + 1;
  const [f, setF] = useState({
    regId: student?.regId ?? (serverNumbers ? "" : `ST-${yrPrefix}-${String(nextNum).padStart(4, "0")}`),
    firstName: student?.firstName ?? "",
    middleName: student?.middleName ?? "",
    lastName: student?.lastName ?? "",
    gender: student?.gender ?? ("Male" as "Male" | "Female"),
    dob: student?.dob ?? "",
    phone: student?.phone ?? "",
    email: student?.email ?? "",
    address: student?.address ?? "",
    gFather: student?.guardian.father ?? "",
    gMother: student?.guardian.mother ?? "",
    gRelation: student?.guardian.relation ?? "Father",
    gPhone: student?.guardian.phone ?? "",
    gAddress: student?.guardian.address ?? "",
    admNo: student?.admission.number ?? (serverNumbers ? "" : `ADM-${yrPrefix}-${String(nextNum).padStart(4, "0")}`),
    admDate: student?.admission.date ?? todayISO(),
    prevSchool: student?.admission.previousSchool ?? "",
    admType: student?.admission.type ?? "New Admission",
    classId: student?.enrollment?.classId ?? db.classes[0]?.id ?? "",
    sectionId: student?.enrollment?.sectionId ?? "",
    makeLogin: false,
    username: "",
    password: "stud123",
  });
  const usernameProbe = useUsers({
    enabled: mode === "live" && !isEdit && f.makeLogin && Boolean(f.username.trim()),
    search: f.username.trim().toLowerCase() || undefined,
    page: 0, pageSize: 5,
  });
  // `photoKey` is what actually gets saved (an R2 object key, or — offline/
  // demo mode only — a raw data: URL). `photo` is always something an <img>
  // can render directly: an instant local preview while an upload is in
  // flight, falling back to a signed URL resolved for the persisted key.
  const [photoKey, setPhotoKey] = useState<string | undefined>(student?.photo);
  const [localPhotoPreview, setLocalPhotoPreview] = useState<string | undefined>(undefined);
  const [photoUploading, setPhotoUploading] = useState(false);
  const remotePhotoPreview = useSignedUrl("student_photo", studentId, photoKey);
  const photo = localPhotoPreview ?? remotePhotoPreview;
  const [docs, setDocs] = useState<StudentDoc[]>(student?.documents ?? []);
  const [step, setStep] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const docRef = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<typeof f>) => setF((p) => ({ ...p, ...patch }));

  const classObj = getClass(db, f.classId);

  const stepValid = useMemo(() => {
    switch (step) {
      case 0: return !!(f.firstName.trim() && f.lastName.trim() && f.dob);
      case 1: return !!f.gFather.trim();
      case 2: return (serverNumbers || !!f.admNo.trim()) && !!f.admDate;
      case 3: return !!f.classId && !!f.sectionId;
      default: return true;
    }
  }, [step, f]);

  const pickPhoto = async (file?: File) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) { toast("Choose an image file (JPG/PNG).", "warn"); return; }

    if (!isStorageConfigured) {
      // Offline/demo mode: no R2 behind this, keep the old inline behavior.
      setPhotoKey(await readAsDataUrl(file));
      return;
    }

    const localUrl = URL.createObjectURL(file);
    setLocalPhotoPreview(localUrl);
    setPhotoUploading(true);
    try {
      const { key } = await uploadFile({ file, ownerType: "student_photo", ownerId: studentId });
      setPhotoKey(key);
    } catch (e) {
      toast(`Photo upload failed: ${e instanceof Error ? e.message : String(e)}`, "warn");
      setLocalPhotoPreview(undefined);
    } finally {
      setPhotoUploading(false);
    }
  };

  const addDocs = async (files: File[]) => {
    const items: StudentDoc[] = [];
    for (const file of files) {
      const kind = file.type.startsWith("image/") ? "Image" : "Document";
      const size = `${Math.max(1, Math.round(file.size / 1024))} KB`;
      if (isStorageConfigured) {
        try {
          const { key } = await uploadFile({ file, ownerType: "student_document", ownerId: studentId, kind });
          items.push({ id: uid(), name: file.name, kind, size, date: todayISO(), storagePath: key });
        } catch (e) {
          toast(`${file.name} failed to upload: ${e instanceof Error ? e.message : String(e)}`, "warn");
        }
      } else {
        const small = file.size < 400_000;
        items.push({ id: uid(), name: file.name, kind, size, date: todayISO(), dataUrl: small ? await readAsDataUrl(file) : undefined });
      }
    }
    setDocs((d) => [...d, ...items]);
    if (items.length) toast(`${items.length} file(s) attached.`);
  };

  const [conflict, setConflict] = useState<UserAccount | null>(null);
  const [saving, setSaving] = useState(false);

  // Does the actual write — student record, plus a login with the given
  // credentials if requested. replaceId, if set, drops that existing user
  // first (used when the admin chooses "replace" on a username conflict).
  const finalizeSave = async (loginUsername?: string, loginPassword?: string, replaceId?: string) => {
    const id = studentId;
    const payload = {
      id,
      reg_no: serverNumbers ? null : f.regId.trim(),
      admission_no: serverNumbers ? null : f.admNo.trim(),
      first_name: f.firstName.trim(), middle_name: f.middleName.trim(), last_name: f.lastName.trim(),
      gender: f.gender, dob: f.dob || null,
      phone: f.phone.trim() || null, email: f.email.trim() || null, address: f.address.trim() || null,
      guardian_name: f.gFather.trim(), guardian_relation: f.gRelation,
      guardian_phone: f.gPhone.trim() || null, guardian_address: f.gAddress.trim() || f.address.trim() || null,
      mother_name: f.gMother.trim() || null,
      admission_date: f.admDate || null, previous_school: f.prevSchool.trim() || null,
      admission_type: f.admType, photo_path: photoKey || null,
      class_id: f.classId, section_id: f.sectionId,
    };

    if (mode === "live") {
      try {
        const saved = await saveStudent(payload, yearId);
        const issuedRegNo = (saved as { regNo?: string } | null | undefined)?.regNo;
        if (!isEdit && loginUsername && loginPassword) {
          if (replaceId) {
            const replaceResult = await deleteUserAccount(replaceId);
            if (replaceResult.error) throw new Error(replaceResult.error);
          }
          await createUserAccount({
            username: loginUsername,
            password: loginPassword,
            fullName: `${f.firstName.trim()} ${f.lastName.trim()}`,
            role: "student", roleDefId: "student", studentId: id,
            email: f.email.trim() || null, phone: f.phone.trim() || null,
          });
        }
        toast(isEdit ? "Student record updated." : `${f.firstName.trim()} ${f.lastName.trim()} registered${issuedRegNo ? ` as ${issuedRegNo}` : ""}${loginUsername ? " — login created" : ""}.`);
        await reconnect();
        onSaved?.(id);
        onClose();
      } catch (e) {
        toast(e instanceof Error ? e.message : "Could not save this student.", "warn");
      }
      return;
    }

    const errors = await update((d) => {
      const record: Student = {
        id,
        regId: f.regId.trim(),
        firstName: f.firstName.trim(), middleName: f.middleName.trim(), lastName: f.lastName.trim(),
        gender: f.gender, dob: f.dob, status: "active", photo: photoKey,
        phone: f.phone.trim(), email: f.email.trim(), address: f.address.trim(),
        guardian: { father: f.gFather.trim(), mother: f.gMother.trim(), relation: f.gRelation, phone: f.gPhone.trim(), address: f.gAddress.trim() || f.address.trim() },
        admission: { number: f.admNo.trim(), date: f.admDate, previousSchool: f.prevSchool.trim(), type: f.admType },
        enrollment: { yearId, classId: f.classId, sectionId: f.sectionId, status: "active", enrolledOn: f.admDate },
        history: isEdit
          ? [...student!.history.slice(0, -1), { yearId, classId: f.classId, sectionId: f.sectionId, status: "active", enrolledOn: f.admDate }]
          : [{ yearId, classId: f.classId, sectionId: f.sectionId, status: "active", enrolledOn: f.admDate }],
        documents: docs,
      };
      const idx = d.students.findIndex((x) => x.id === id);
      if (idx >= 0) d.students[idx] = record; else d.students.push(record);
      pushAudit(d, currentUser, isEdit ? "student.edit" : "student.register", `${record.firstName} ${record.lastName}`, isEdit ? "Record updated via wizard" : `Admitted to ${sectionLabel(db, f.classId, f.sectionId)}`);
      if (!isEdit && loginUsername && loginPassword) {
        if (replaceId) d.users = d.users.filter((u) => u.id !== replaceId);
        d.users.push({ id: uid(), name: `${record.firstName} ${record.lastName}`, username: loginUsername, password: loginPassword, role: "student", roleId: "student", status: "active", studentId: id, email: record.email, createdAt: todayISO() });
      }
    });
    if (errors.length) toast(describeSyncErrors(errors), "warn");
    else toast(isEdit ? "Student record updated." : `${f.firstName.trim()} ${f.lastName.trim()} registered${loginUsername ? " — login created" : ""}.`);
    onSaved?.(id);
    onClose();
  }
  const save = async () => {
    if (!f.firstName.trim() || !f.lastName.trim() || !f.dob) { toast("Names and date of birth are required.", "warn"); return; }
    if (!f.classId || !f.sectionId) { toast("Pick a grade and section.", "warn"); return; }
    if (!isEdit && f.makeLogin && (!f.username.trim() || !f.password.trim())) { toast("Login needs a username and password.", "warn"); return; }
    if (!isEdit && f.makeLogin && f.password.trim().length < 6) { toast("Password must be at least 6 characters.", "warn"); return; }
    const loginUsername = f.username.trim().toLowerCase(); // normalize now: login always looks up the lowercase form

    if (!isEdit && f.makeLogin) {
      const existingRow = usernameProbe.rows.find((u) => u.username.toLowerCase() === loginUsername);
      const existing = existingRow ? ({
        id: existingRow.id, name: existingRow.full_name, username: existingRow.username, password: "", role: existingRow.role as UserAccount["role"],
        roleId: existingRow.role_def_id, status: existingRow.status as UserAccount["status"], email: existingRow.email ?? undefined, phone: existingRow.phone ?? undefined,
        teacherId: existingRow.teacher_id ?? undefined, studentId: existingRow.student_id ?? undefined, childrenIds: existingRow.children_ids ?? undefined, createdAt: existingRow.created_at,
      } as UserAccount) : undefined;
      if (existing) { setConflict(existing); return; }
      setSaving(true);
      try {
        await finalizeSave(loginUsername, f.password.trim());
      } finally {
        setSaving(false);
      }
    } else {
      setSaving(true);
      try {
        await finalizeSave();
      } finally {
        setSaving(false);
      }
    }
  };

  const canNext = stepValid;

  return (
    <>
    <Modal
      title={isEdit ? `Edit ${student!.firstName} ${student!.lastName}` : "Register new student"}
      kicker={isEdit ? "Update the permanent record — history is preserved" : "One permanent record, reused everywhere"}
      onClose={() => { if (!saving) onClose(); }}
      closeOnBackdrop={false}
      wide
      footer={
        <>
          <Btn variant="ghost" disabled={saving} onClick={() => (step === 0 ? onClose() : setStep((s) => s - 1))}>
            <ChevronLeft className="h-4 w-4" /> {step === 0 ? "Cancel" : "Back"}
          </Btn>
          {step < STEPS.length - 1 ? (
            <Btn onClick={() => setStep((s) => s + 1)} disabled={!canNext}>
              Next: {STEPS[step + 1]} <ChevronRight className="h-4 w-4" />
            </Btn>
          ) : (
            <Btn variant="gold" busy={saving} onClick={save}><Check className="h-4 w-4" /> {isEdit ? "Save changes" : "Register student"}</Btn>
          )}
        </>
      }
    >
      {/* stepper */}
      <div className="mb-5 flex items-center gap-1.5 overflow-x-auto pb-1">
        {STEPS.map((label, i) => (
          <button
            key={label}
            onClick={() => i < step && setStep(i)}
            className={`flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11.5px] font-bold transition-all ${
              i === step ? "border-pine-700 bg-pine-800 text-white shadow-sm"
              : i < step ? "cursor-pointer border-pine-300 bg-pine-50 text-pine-700"
              : "border-mist bg-card text-soft"
            }`}
          >
            <span className={`flex h-4.5 w-4.5 items-center justify-center rounded-full text-[10px] ${i === step ? "bg-gold-400 text-pine-950" : i < step ? "bg-pine-600 text-white" : "bg-mist text-soft"}`}>
              {i < step ? <Check className="h-3 w-3" /> : i + 1}
            </span>
            {label}
          </button>
        ))}
      </div>

      {step === 0 && (
        <div className="anim-rise grid gap-4 sm:grid-cols-2">
          <Field label="Student ID" hint={serverNumbers ? "assigned automatically when saved" : "auto-generated, editable"}><TextInput value={f.regId} onChange={(e) => set({ regId: e.target.value })} className="font-mono" disabled={serverNumbers} placeholder={serverNumbers ? `ST-${yrPrefix}-…` : undefined} /></Field>
          <Field label="Gender"><Select value={f.gender} onChange={(e) => set({ gender: e.target.value as "Male" | "Female" })}><option>Male</option><option>Female</option></Select></Field>
          <Field label="First name" required><TextInput value={f.firstName} onChange={(e) => set({ firstName: e.target.value })} /></Field>
          <Field label="Middle name"><TextInput value={f.middleName} onChange={(e) => set({ middleName: e.target.value })} /></Field>
          <Field label="Last name" required><TextInput value={f.lastName} onChange={(e) => set({ lastName: e.target.value })} /></Field>
          <Field label="Date of birth" required><TextInput type="date" value={f.dob} onChange={(e) => set({ dob: e.target.value })} /></Field>
          <Field label="Student phone"><TextInput value={f.phone} onChange={(e) => set({ phone: e.target.value })} /></Field>
          <Field label="Student email"><TextInput value={f.email} onChange={(e) => set({ email: e.target.value })} /></Field>
          <Field label="Home address" className="sm:col-span-2"><TextInput value={f.address} onChange={(e) => set({ address: e.target.value })} /></Field>
        </div>
      )}

      {step === 1 && (
        <div className="anim-rise grid gap-4 sm:grid-cols-2">
          <Field label="Guardian / father name" required><TextInput value={f.gFather} onChange={(e) => set({ gFather: e.target.value })} /></Field>
          <Field label="Mother name"><TextInput value={f.gMother} onChange={(e) => set({ gMother: e.target.value })} /></Field>
          <Field label="Relationship"><Select value={f.gRelation} onChange={(e) => set({ gRelation: e.target.value })}><option>Father</option><option>Mother</option><option>Guardian</option><option>Uncle</option><option>Aunt</option><option>Other</option></Select></Field>
          <Field label="Guardian phone"><TextInput value={f.gPhone} onChange={(e) => set({ gPhone: e.target.value })} /></Field>
          <Field label="Guardian address" className="sm:col-span-2" hint="defaults to home address"><TextInput value={f.gAddress} onChange={(e) => set({ gAddress: e.target.value })} /></Field>
        </div>
      )}

      {step === 2 && (
        <div className="anim-rise grid gap-4 sm:grid-cols-2">
          <Field label="Admission number" required={!serverNumbers} hint={serverNumbers ? "assigned automatically when saved" : undefined}><TextInput value={f.admNo} onChange={(e) => set({ admNo: e.target.value })} className="font-mono" disabled={serverNumbers} placeholder={serverNumbers ? `ADM-${yrPrefix}-…` : undefined} /></Field>
          <Field label="Admission date" required><TextInput type="date" value={f.admDate} onChange={(e) => set({ admDate: e.target.value })} /></Field>
          <Field label="Previous school"><TextInput value={f.prevSchool} onChange={(e) => set({ prevSchool: e.target.value })} /></Field>
          <Field label="Admission type"><Select value={f.admType} onChange={(e) => set({ admType: e.target.value })}><option>New Admission</option><option>Transfer</option><option>Re-admission</option></Select></Field>
        </div>
      )}

      {step === 3 && (
        <div className="anim-rise grid gap-4 sm:grid-cols-2">
          <Field label="Academic year"><TextInput value={fmtYear(activeYear)} disabled className="bg-paper/60" /></Field>
          <Field label="Grade" required>
            <Select value={f.classId} onChange={(e) => set({ classId: e.target.value, sectionId: "" })}>
              {db.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="Section" required className="sm:col-span-2">
            <Select value={f.sectionId} onChange={(e) => set({ sectionId: e.target.value })}>
              <option value="">Select…</option>
              {classObj?.sections.map((s) => <option key={s.id} value={s.id}>Section {s.name}</option>)}
            </Select>
          </Field>
          {f.classId && f.sectionId && (
            <p className="rounded-lg border border-pine-200 bg-pine-50 px-3 py-2.5 text-[12.5px] font-semibold text-pine-800 sm:col-span-2">
              <GraduationCap className="mr-1.5 inline h-4 w-4" /> Will be enrolled in {sectionLabel(db, f.classId, f.sectionId)} · AY {fmtYear(activeYear)}
            </p>
          )}
        </div>
      )}

      {step === 4 && (
        <div className="anim-rise space-y-5">
          <div>
            <p className="mb-2 text-[11.5px] font-bold uppercase tracking-[0.08em] text-soft">Student photo — used on the ID card</p>
            <div className="flex items-center gap-4">
              <div className="flex h-24 w-20 items-center justify-center overflow-hidden rounded-xl border-2 border-dashed border-mist bg-paper/60">
                {photo ? (
                  <img src={photo} alt="Student" className="h-full w-full object-cover" />
                ) : (
                  <User className="h-8 w-8 text-soft/50" />
                )}
              </div>
              <div className="flex flex-col gap-2">
                <Btn size="sm" variant="soft" disabled={photoUploading} onClick={() => fileRef.current?.click()}>
                  <ImagePlus className="h-3.5 w-3.5" /> {photoUploading ? "Uploading…" : photo ? "Replace photo" : "Upload photo"}
                </Btn>
                {photo && !photoUploading && <Btn size="sm" variant="ghost" onClick={() => { setPhotoKey(undefined); setLocalPhotoPreview(undefined); }}><Trash2 className="h-3.5 w-3.5" /> Remove</Btn>}
                <p className="text-[11px] text-soft">JPG/PNG, square works best.</p>
              </div>
              <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => { pickPhoto(e.target.files?.[0]); e.target.value = ""; }} />
            </div>
          </div>

          <div>
            <p className="mb-2 text-[11.5px] font-bold uppercase tracking-[0.08em] text-soft">Documents — birth certificate, previous records, ID</p>
            <div
              onClick={() => docRef.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); addDocs(Array.from(e.dataTransfer.files)); }}
              className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-mist bg-paper/50 px-4 py-7 text-center transition-all hover:border-pine-400 hover:bg-pine-50/50"
            >
              <Upload className="h-6 w-6 text-pine-600" />
              <p className="text-[13px] font-bold text-ink">Drag & drop or click to upload</p>
              <p className="text-[11px] text-soft">Files under 400 KB keep a preview you can open in-app</p>
            </div>
            <input ref={docRef} type="file" multiple className="hidden" onChange={(e) => { addDocs(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
            {docs.length > 0 && (
              <ul className="mt-3 space-y-1.5">
                {docs.map((dc) => (
                  <li key={dc.id} className="flex items-center gap-2.5 rounded-lg border border-mist bg-card px-3 py-2">
                    <FileText className="h-4 w-4 shrink-0 text-pine-600" />
                    <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-ink">{dc.name}</span>
                    <span className="text-[10.5px] text-soft">{dc.size}</span>
                    <button onClick={() => setDocs((d) => d.filter((x) => x.id !== dc.id))} className="cursor-pointer rounded p-1 text-soft hover:bg-rust-100 hover:text-rust-600"><X className="h-3.5 w-3.5" /></button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {step === 5 && (
        <div className="anim-rise space-y-4">
          <div className="flex items-center gap-4 rounded-xl border border-mist bg-paper/60 p-4">
            <div className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-full bg-pine-700 ring-2 ring-pine-300">
              {photo ? <img src={photo} alt="" className="h-full w-full object-cover" /> : <User className="h-7 w-7 text-pine-200" />}
            </div>
            <div className="min-w-0">
              <p className="font-display text-[16px] font-extrabold text-ink">{f.firstName} {f.middleName} {f.lastName}</p>
              <p className="font-mono text-[11.5px] text-soft">{f.regId || "ID assigned on save"} · {f.gender} · b. {f.dob}</p>
              <p className="mt-1 text-[12px] font-semibold text-pine-700">{sectionLabel(db, f.classId, f.sectionId)} · AY {fmtYear(activeYear)}</p>
            </div>
          </div>
          <div className="grid gap-x-6 gap-y-1.5 text-[12.5px] sm:grid-cols-2">
            <p className="text-soft">Guardian <span className="float-right font-semibold text-ink">{f.gFather || "—"}</span></p>
            <p className="text-soft">Guardian phone <span className="float-right font-mono font-semibold text-ink">{f.gPhone || "—"}</span></p>
            <p className="text-soft">Admission no <span className="float-right font-mono font-semibold text-ink">{f.admNo || "assigned on save"}</span></p>
            <p className="text-soft">Admitted <span className="float-right font-semibold text-ink">{f.admDate}</span></p>
            <p className="text-soft">Documents <span className="float-right font-semibold text-ink">{docs.length} attached</span></p>
          </div>
          {!isEdit && canCreateLogin && (
            <div className="rounded-lg border border-pine-200 bg-pine-50 p-3.5">
              <label className="flex cursor-pointer items-center gap-2.5">
                <input type="checkbox" checked={f.makeLogin} onChange={(e) => set({ makeLogin: e.target.checked })} className={checkboxCls} />
                <span className="text-[12.5px] font-bold text-pine-900">Create a student login</span>
                <span className="text-[11px] text-pine-700">— they sign in and see only their own records</span>
              </label>
              {f.makeLogin && (
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <Field label="Username" required><TextInput value={f.username} onChange={(e) => set({ username: e.target.value })} className="font-mono" placeholder="e.g. abebe.k" /></Field>
                  <Field label="Temporary password" required><TextInput value={f.password} onChange={(e) => set({ password: e.target.value })} className="font-mono" /></Field>
                </div>
              )}
            </div>
          )}
          {!isEdit && !canCreateLogin && (
            <p className="rounded-lg border border-mist bg-paper px-3.5 py-2.5 text-[11.5px] text-soft">
              Your role can register students but not create accounts — ask an administrator to set up this student's login afterward.
            </p>
          )}
        </div>
      )}
    </Modal>
    {conflict && (
      <UsernameConflictModal
        existing={conflict}
        username={f.username.trim().toLowerCase()}
        password={f.password.trim()}
        onCancel={() => setConflict(null)}
        onReplace={async () => { const c = conflict; setConflict(null); await finalizeSave(f.username.trim().toLowerCase(), f.password.trim(), c!.id); }}
        onUseNew={async (u, p) => {
          const other = db.users.find((x) => x.username.toLowerCase() === u);
          if (other) { setConflict(other); return; }
          setConflict(null);
          await finalizeSave(u, p);
        }}
      />
    )}
    </>
  );
}

/* ================= ID card ================= */
export function IDCardModal({ student, onClose }: { student: Student; onClose: () => void }) {
  const { db, yearId, toast, currentUser } = useApp();
  const canExport = currentUser?.role === "admin";
  const activeYear = getYear(db, yearId) ?? db.years.find((y) => y.active);
  const school = db.settings.schoolName;
  const enr = student.enrollment;
  const placement = enr ? sectionLabel(db, enr.classId, enr.sectionId) : "—";
  const guardian = student.guardian;
  const photoUrl = useSignedUrl("student_photo", student.id, student.photo);

  type CardLogo = Awaited<ReturnType<typeof loadSchoolLogo>>;
  const PINE: [number, number, number] = [22, 53, 42];
  const GOLD: [number, number, number] = [226, 162, 29];
  const INK: [number, number, number] = [27, 38, 32];
  const CW = 85.6, CH = 54; // CR80 card, mm

  const loadPhoto = async () => {
    if (!student.photo) return undefined;
    try {
      return student.photo.startsWith("data:") ? student.photo : await getDownloadDataUrl("student_photo", student.id, student.photo);
    } catch {
      toast("Couldn't load the student's photo — printing the card without it.", "warn");
      return undefined;
    }
  };

  /** One card face drawn with its top-left corner at (ox, oy) mm. */
  const drawFront = (doc: jsPDF, ox: number, oy: number, photoDataUrl: string | undefined, logo: CardLogo) => {
    const W = CW;
    doc.setFillColor(...PINE); doc.rect(ox, oy, W, 15, "F");
    doc.setFillColor(...GOLD); doc.rect(ox, oy + 15, W, 1.2, "F");
    const frontLogo = drawLogoTile(doc, logo, ox + 3, oy + 2, 11);
    const fcx = ox + (frontLogo ? (W + 14) / 2 : W / 2);
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    let fs = 9.5; doc.setFontSize(fs);
    while (fs > 6 && doc.getTextWidth(school.toUpperCase()) > W - 20) { fs -= 0.5; doc.setFontSize(fs); }
    doc.text(school.toUpperCase(), fcx, oy + 6.5, { align: "center" });
    doc.setFont("helvetica", "normal"); doc.setFontSize(6);
    doc.text("STUDENT IDENTITY CARD", fcx, oy + 11, { align: "center" });

    if (photoDataUrl) {
      const fmt = photoDataUrl.includes("image/png") ? "PNG" : "JPEG";
      try { doc.addImage(photoDataUrl, fmt, ox + 6, oy + 20, 21, 26); } catch { /* unsupported image */ }
    } else {
      doc.setDrawColor(180, 190, 182); doc.setLineWidth(0.4); doc.rect(ox + 6, oy + 20, 21, 26);
      doc.setFontSize(7); doc.setTextColor(140, 150, 142);
      doc.text("PHOTO", ox + 16.5, oy + 34, { align: "center" });
    }

    doc.setTextColor(...INK);
    doc.setFont("helvetica", "bold"); doc.setFontSize(11);
    doc.text(`${student.firstName} ${student.middleName} ${student.lastName}`, ox + 31, oy + 24);
    doc.setFont("courier", "bold"); doc.setFontSize(8); doc.setTextColor(...PINE);
    doc.text(student.regId, ox + 31, oy + 29);
    doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(...INK);
    doc.text(placement, ox + 31, oy + 34);
    doc.text(`Academic Year ${activeYear?.name ?? ""}`, ox + 31, oy + 38);
    doc.text(student.gender, ox + 31, oy + 42);
    doc.setFontSize(6); doc.setTextColor(120, 130, 122);
    doc.text(`Valid thru ${activeYear?.end ?? ""}`, ox + 31, oy + 47);
    doc.setFontSize(5.5);
    doc.text(db.settings.motto, ox + W / 2, oy + 51.5, { align: "center" });
  };

  const drawBack = (doc: jsPDF, ox: number, oy: number, logo: CardLogo) => {
    const W = CW;
    doc.setFillColor(...PINE); doc.rect(ox, oy, W, 8, "F");
    const backLogo = drawLogoTile(doc, logo, ox + 2, oy + 1, 6);
    doc.setTextColor(255, 255, 255); doc.setFont("helvetica", "bold"); doc.setFontSize(7);
    doc.text(school.toUpperCase(), ox + (backLogo ? (W + 8) / 2 : W / 2), oy + 5, { align: "center" });
    doc.setTextColor(...INK); doc.setFont("helvetica", "bold"); doc.setFontSize(7.5);
    doc.text("Guardian / Emergency Contact", ox + 6, oy + 14);
    doc.setFont("helvetica", "normal"); doc.setFontSize(7);
    doc.text(`${guardian.relation}: ${guardian.father}`, ox + 6, oy + 19);
    doc.text(`Phone: ${guardian.phone ?? "—"}`, ox + 6, oy + 23.5);
    doc.text(`Address: ${(guardian.address || student.address || "—").slice(0, 60)}`, ox + 6, oy + 28);
    doc.setDrawColor(...INK); doc.setLineWidth(0.3); doc.line(ox + 50, oy + 44, ox + 80, oy + 44);
    doc.setFontSize(5.5); doc.setTextColor(120, 130, 122);
    doc.text("Registrar signature", ox + 65, oy + 46.5, { align: "center" });
    doc.text("If found, please return to the school office.", ox + 6, oy + 50);
  };

  /** Card-sized PDF (page 1 front, page 2 back) — for card printers. */
  const buildCardPdf = async () => {
    const [photo, logo] = await Promise.all([loadPhoto(), loadSchoolLogo(db.settings)]);
    const doc = new jsPDF({ unit: "mm", format: [CW, CH], orientation: "landscape" });
    drawFront(doc, 0, 0, photo, logo);
    doc.addPage([CW, CH], "landscape");
    drawBack(doc, 0, 0, logo);
    return doc;
  };

  /** A4 sheet with both faces at true CR80 size, ready to print on office paper and cut out. */
  const buildSheetPdf = async () => {
    const [photo, logo] = await Promise.all([loadPhoto(), loadSchoolLogo(db.settings)]);
    const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
    const ox = (210 - CW) / 2, y1 = 28, y2 = y1 + CH + 16;
    doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(120, 130, 122);
    doc.text("Student ID card — print at 100% (actual size), then cut along the grey outline", 105, 16, { align: "center" });
    doc.text("FRONT", ox, y1 - 2.5); doc.text("BACK", ox, y2 - 2.5);
    drawFront(doc, ox, y1, photo, logo);
    drawBack(doc, ox, y2, logo);
    doc.setDrawColor(170, 178, 172); doc.setLineWidth(0.2);
    doc.rect(ox, y1, CW, CH, "S"); doc.rect(ox, y2, CW, CH, "S");
    return doc;
  };

  const downloadPdf = async () => {
    const doc = await buildCardPdf();
    doc.save(`id-card-${student.regId}.pdf`);
    toast("ID card PDF downloaded.");
  };

  const printCard = async () => {
    try { printPdf(await buildSheetPdf(), `id-card-${student.regId}.pdf`); }
    catch { toast("Couldn't prepare the card for printing.", "warn"); }
  };

  return (
    <Modal title="Student ID card" kicker={`${student.regId} · CR80 format`} onClose={onClose} wide
      footer={
        <>
          <Btn variant="ghost" onClick={onClose}>Close</Btn>
          {canExport && <Btn variant="soft" onClick={() => void printCard()}><Printer className="h-4 w-4" /> Print</Btn>}
          {canExport && <Btn variant="gold" onClick={downloadPdf}><Download className="h-4 w-4" /> Download PDF</Btn>}
        </>
      }>
      <div className="idcard-sheet flex flex-wrap items-start justify-center gap-6">
        {/* FRONT */}
        <div>
          <div className="idcard flex flex-col bg-card">
            <div className="relative bg-pine-900 px-14 py-2 text-center">
              <SchoolLogo settings={db.settings} size={34} className="absolute left-2.5 top-1/2 -translate-y-1/2 !bg-transparent !p-0 !ring-0 !rounded-none" />
              <p className="font-display text-[12px] font-extrabold uppercase tracking-wide text-white">{school}</p>
              <p className="text-[7.5px] font-semibold tracking-[0.2em] text-pine-300">STUDENT IDENTITY CARD</p>
            </div>
            <div className="h-[3px] bg-gold-400" />
            <div className="flex flex-1 gap-3 p-3">
              <div className="flex h-[104px] w-[84px] shrink-0 items-center justify-center overflow-hidden rounded-md border border-mist bg-paper">
                {photoUrl ? <img src={photoUrl} alt="" className="h-full w-full object-cover" /> : <User className="h-8 w-8 text-soft/40" />}
              </div>
              <div className="min-w-0 flex-1">
                <p className="font-display text-[15px] font-extrabold leading-tight text-ink">{student.firstName} {student.middleName} {student.lastName}</p>
                <p className="font-mono text-[11px] font-bold text-pine-700">{student.regId}</p>
                <div className="mt-1.5 space-y-0.5 text-[10.5px] font-semibold text-soft">
                  <p className="text-ink">{placement}</p>
                  <p>AY {fmtYear(activeYear)}</p>
                  <p>{student.gender}</p>
                  <p className="text-[9px] text-soft/70">Valid thru {activeYear?.end}</p>
                </div>
              </div>
            </div>
            <p className="pb-1.5 text-center text-[7.5px] italic text-soft/70">{db.settings.motto}</p>
          </div>
          <p className="no-print mt-1.5 text-center text-[10.5px] font-semibold text-soft">Front</p>
        </div>

        {/* BACK */}
        <div>
          <div className="idcard flex flex-col bg-card">
            <div className="relative bg-pine-900 px-12 py-1.5 text-center">
              <SchoolLogo settings={db.settings} size={24} className="absolute left-2.5 top-1/2 -translate-y-1/2 !bg-transparent !p-0 !ring-0 !rounded-none" />
              <p className="font-display text-[10px] font-extrabold uppercase tracking-wide text-white">{school}</p>
            </div>
            <div className="flex-1 space-y-2 p-4">
              <div>
                <p className="text-[9px] font-bold uppercase tracking-wider text-soft">Guardian / Emergency contact</p>
                <p className="text-[11.5px] font-bold text-ink">{guardian.relation}: {guardian.father}</p>
                <p className="font-mono text-[10.5px] text-soft">{guardian.phone || "—"}</p>
                <p className="text-[10px] text-soft">{(guardian.address || student.address || "—").slice(0, 55)}</p>
              </div>
              <div className="flex items-end justify-between pt-3">
                <p className="max-w-[150px] text-[8.5px] italic text-soft/70">If found, please return to the school office.</p>
                <div className="text-center">
                  <div className="h-px w-[110px] bg-ink/60" />
                  <p className="mt-0.5 text-[8px] text-soft">Registrar signature</p>
                </div>
              </div>
            </div>
          </div>
          <p className="no-print mt-1.5 text-center text-[10.5px] font-semibold text-soft">Back</p>
        </div>
      </div>
      <p className="no-print mt-4 text-center text-[11px] text-soft">
        {!student.photo && <Chip tone="gold" className="mr-2"><Camera className="h-3 w-3" /> No photo on file — upload one in Edit</Chip>}
        Print gives an A4 sheet with both sides at true card size; Download PDF gives card-size pages for a card printer.
      </p>
    </Modal>
  );
}
