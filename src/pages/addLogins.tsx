import { useMemo, useState } from "react";
import { CheckCircle2, Download, KeyRound, RefreshCw, Search, Trash2, UserPlus, XCircle } from "lucide-react";
import { getClass, getSection, useApp } from "../store";
import { useT } from "../lib/i18n";
import {
  USERNAME_RE, createLogins, downloadCredentialsXlsx, makePassword, suggestUsername,
  type CredentialRow, type LoginKind, type NewLogin,
} from "../lib/credentials";
import { Btn, Chip, EmptyState, Modal, Select, Tabs, TextInput, checkboxCls, tdCls, thCls } from "../ui";
import type { Family } from "./people";

interface Person {
  key: string;
  kind: LoginKind;
  name: string;
  detail: string;
  phone?: string;
  /** names used to build a username */
  nameParts: string[];
  fallback: string;
  studentId?: string;
  teacherId?: string;
  children?: string[];
  classIds: string[];
}

interface Row extends Person { username: string; password: string }

const stamp = () => new Date().toISOString().slice(0, 10);

export function AddLoginsModal({ families, onClose }: { families: Family[]; onClose: () => void }) {
  const { db, toast, reconnect } = useApp();
  const { t } = useT();

  const [tab, setTab] = useState<LoginKind>("student");
  const [q, setQ] = useState("");
  const [classId, setClassId] = useState("");
  const [picked, setPicked] = useState<Map<string, Person>>(new Map());
  const [step, setStep] = useState<"pick" | "review" | "done">("pick");
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState<{ ok: boolean; error?: string }[]>([]);

  /* ---- everyone on file who has no login yet ---- */
  const people = useMemo(() => {
    const haveStudent = new Set(db.users.map((u) => u.studentId).filter(Boolean));
    const haveTeacher = new Set(db.users.map((u) => u.teacherId).filter(Boolean));
    const out: Person[] = [];

    for (const s of db.students) {
      if (haveStudent.has(s.id) || (s.status && s.status !== "active")) continue;
      const en = s.enrollment;
      const cls = en ? getClass(db, en.classId)?.name : undefined;
      const sec = en ? getSection(db, en.classId, en.sectionId)?.name : undefined;
      out.push({
        key: `student:${s.id}`, kind: "student",
        name: [s.firstName, s.middleName, s.lastName].filter(Boolean).join(" "),
        detail: [s.regId, cls && sec ? `${cls} · ${sec}` : cls].filter(Boolean).join(" · "),
        phone: s.phone, nameParts: [s.firstName, s.lastName], fallback: `st${s.regId ?? ""}`,
        studentId: s.id, classIds: en ? [en.classId] : [],
      });
    }
    for (const tch of db.teachers) {
      if (haveTeacher.has(tch.id)) continue;
      const parts = tch.name.trim().split(/\s+/);
      out.push({
        key: `teacher:${tch.id}`, kind: "teacher", name: tch.name,
        detail: [tch.specialty, tch.phone].filter(Boolean).join(" · "),
        phone: tch.phone, nameParts: [parts[0] ?? "", parts[parts.length - 1] ?? ""], fallback: "teacher",
        teacherId: tch.id, classIds: [],
      });
    }
    for (const f of families) {
      if (f.account || f.children.length === 0) continue;
      const parts = f.name.trim().split(/\s+/);
      const digits = (f.phone ?? "").replace(/\D/g, "").slice(-4);
      out.push({
        key: `guardian:${f.key}`, kind: "guardian", name: f.name,
        detail: [f.phone, `${f.children.length} ${f.children.length === 1 ? "child" : "children"}`].filter(Boolean).join(" · "),
        phone: f.phone, nameParts: [parts[0] ?? "", parts[parts.length - 1] ?? ""], fallback: `g${digits}`,
        children: f.children.map((c) => c.id),
        classIds: f.children.map((c) => c.enrollment?.classId).filter((x): x is string => Boolean(x)),
      });
    }
    return out;
  }, [db, families]);

  const counts = useMemo(() => ({
    student: people.filter((p) => p.kind === "student").length,
    guardian: people.filter((p) => p.kind === "guardian").length,
    teacher: people.filter((p) => p.kind === "teacher").length,
  }), [people]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return people
      .filter((p) => p.kind === tab)
      .filter((p) => !classId || p.classIds.includes(classId))
      .filter((p) => !needle || `${p.name} ${p.detail}`.toLowerCase().includes(needle))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [people, tab, q, classId]);

  const allShownPicked = shown.length > 0 && shown.every((p) => picked.has(p.key));

  const toggle = (p: Person) =>
    setPicked((prev) => {
      const next = new Map(prev);
      if (next.has(p.key)) next.delete(p.key); else next.set(p.key, p);
      return next;
    });
  const toggleAllShown = () =>
    setPicked((prev) => {
      const next = new Map(prev);
      if (allShownPicked) shown.forEach((p) => next.delete(p.key)); else shown.forEach((p) => next.set(p.key, p));
      return next;
    });

  /* ---- build suggested credentials for the picked people ---- */
  const startReview = (list: Person[]) => {
    const taken = new Set(db.users.map((u) => u.username.toLowerCase()));
    setRows(list.map((p) => ({ ...p, username: suggestUsername(p.nameParts, p.fallback, taken), password: makePassword() })));
    setStep("review");
  };

  const setRow = (key: string, patch: Partial<Row>) => setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  /* username problems (format, clash with existing accounts, clash inside this list) */
  const problems = useMemo(() => {
    const existing = new Set(db.users.map((u) => u.username.toLowerCase()));
    const seen = new Map<string, number>();
    rows.forEach((r) => { const u = r.username.trim().toLowerCase(); seen.set(u, (seen.get(u) ?? 0) + 1); });
    const out = new Map<string, string>();
    for (const r of rows) {
      const u = r.username.trim().toLowerCase();
      if (!USERNAME_RE.test(u)) out.set(r.key, "3–64 characters: letters, numbers, dot, underscore, hyphen");
      else if (existing.has(u)) out.set(r.key, "Already taken");
      else if ((seen.get(u) ?? 0) > 1) out.set(r.key, "Used twice in this list");
      else if (r.password.trim().length < 6) out.set(r.key, "Password needs 6+ characters");
    }
    return out;
  }, [rows, db.users]);

  const credentialRows = (status: (i: number) => string): CredentialRow[] =>
    rows.map((r, i) => ({ kind: r.kind, name: r.name, detail: r.detail, username: r.username.trim().toLowerCase(), password: r.password, status: status(i) }));

  const exportNow = async (status: (i: number) => string) => {
    try { await downloadCredentialsXlsx(credentialRows(status), `logins-${stamp()}.xlsx`); }
    catch { toast("Could not create the Excel file.", "warn"); }
  };

  const create = async () => {
    if (problems.size > 0 || rows.length === 0) return;
    setBusy(true);
    setProgress(0);
    const items: NewLogin[] = rows.map((r) => ({
      kind: r.kind, username: r.username.trim().toLowerCase(), password: r.password.trim(), fullName: r.name,
      phone: r.phone, studentId: r.studentId, teacherId: r.teacherId, children: r.children,
    }));
    const res = await createLogins(items, setProgress);
    setResults(res);
    setBusy(false);
    setStep("done");
    const okCount = res.filter((r) => r.ok).length;
    toast(`${okCount} of ${res.length} login${res.length === 1 ? "" : "s"} created.`, okCount === res.length ? "ok" : "warn");
    if (okCount > 0) {
      // Passwords are only known right now — hand over the sheet straight away.
      void downloadCredentialsXlsx(
        rows.map((r, i) => ({ kind: r.kind, name: r.name, detail: r.detail, username: r.username.trim().toLowerCase(),
          password: res[i]?.ok ? r.password : "", status: res[i]?.ok ? "Created" : `Failed: ${res[i]?.error ?? "unknown error"}` })),
        `logins-${stamp()}.xlsx`,
      ).catch(() => toast("Accounts were created, but the Excel file could not be made. Use “Download Excel” below.", "warn"));
      await reconnect();
    }
  };

  const okCount = results.filter((r) => r.ok).length;

  /* ------------------------------------------------------------- render --- */
  const footer =
    step === "pick" ? (
      <>
        <p className="mr-auto text-[12px] font-semibold text-soft">{picked.size} {t("selected")}</p>
        <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
        <Btn variant="gold" disabled={picked.size === 0} onClick={() => startReview([...picked.values()])}>
          <KeyRound className="h-4 w-4" /> Next: usernames &amp; passwords
        </Btn>
      </>
    ) : step === "review" ? (
      <>
        <Btn variant="ghost" disabled={busy} onClick={() => setStep("pick")}>Back</Btn>
        <Btn variant="ghost" disabled={busy} onClick={() => setRows((p) => p.map((r) => ({ ...r, password: makePassword() })))}>
          <RefreshCw className="h-4 w-4" /> New passwords
        </Btn>
        <Btn variant="ghost" disabled={busy || rows.length === 0} onClick={() => void exportNow(() => "Not created yet")}>
          <Download className="h-4 w-4" /> Download Excel
        </Btn>
        <Btn variant="gold" busy={busy} disabled={problems.size > 0 || rows.length === 0} onClick={() => void create()}>
          <UserPlus className="h-4 w-4" /> {busy ? `${progress}/${rows.length}` : `Create ${rows.length} login${rows.length === 1 ? "" : "s"}`}
        </Btn>
      </>
    ) : (
      <>
        <Btn variant="ghost" onClick={() => void exportNow((i) => (results[i]?.ok ? "Created" : `Failed: ${results[i]?.error ?? "unknown error"}`))}>
          <Download className="h-4 w-4" /> Download Excel
        </Btn>
        <Btn variant="gold" onClick={onClose}>Done</Btn>
      </>
    );

  return (
    <Modal title="Add logins for existing people" kicker="Authentication & access" onClose={onClose} wide footer={footer}>
      {step === "pick" && (
        <div>
          <Tabs
            active={tab}
            onChange={(id) => { setTab(id as LoginKind); setClassId(""); setQ(""); }}
            tabs={[
              { id: "student", label: `${t("Students")} · ${counts.student}` },
              { id: "guardian", label: `${t("Guardians")} · ${counts.guardian}` },
              { id: "teacher", label: `${t("Teachers")} · ${counts.teacher}` },
            ]}
          />
          <p className="mt-2 text-[12px] text-soft">{t("Only people without a login are listed. Tick the ones you want, then set their usernames and passwords.")}</p>

          <div className="mt-3 flex flex-wrap items-end gap-3">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
              <TextInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or details…" className="pl-9" />
            </div>
            {tab !== "teacher" && (
              <div className="w-48">
                <Select value={classId} onChange={(e) => setClassId(e.target.value)}>
                  <option value="">{t("All classes")}</option>
                  {db.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </div>
            )}
          </div>

          {shown.length === 0 ? (
            <EmptyState icon={<UserPlus className="h-6 w-6" />} title="Nobody to show" body="Everyone here already has a login, or nothing matches your search." />
          ) : (
            <div className="mt-3 overflow-x-auto overscroll-x-contain rounded-lg border border-mist">
              <table className="w-full min-w-[520px] whitespace-nowrap">
                <thead>
                  <tr className="border-b border-mist bg-paper/60">
                    <th className={`${thCls()} w-10`}>
                      <input type="checkbox" className={checkboxCls} checked={allShownPicked} onChange={toggleAllShown} aria-label={t("Select all")} />
                    </th>
                    <th className={thCls()}>{t("Name")}</th>
                    <th className={thCls()}>{t("Details")}</th>
                    <th className={`${thCls()} text-right`} />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((p) => (
                    <tr key={p.key} className={`cursor-pointer border-b border-mist/60 last:border-0 hover:bg-paper/50 ${picked.has(p.key) ? "bg-pine-50/60" : ""}`} onClick={() => toggle(p)}>
                      <td className={tdCls()}>
                        <input type="checkbox" className={checkboxCls} checked={picked.has(p.key)} onChange={() => toggle(p)} onClick={(e) => e.stopPropagation()} aria-label={p.name} />
                      </td>
                      <td className={`${tdCls()} font-semibold text-ink`}>{p.name}</td>
                      <td className={`${tdCls()} text-soft`}>{p.detail || "—"}</td>
                      <td className={`${tdCls()} text-right`}>
                        <Btn size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); startReview([p]); }}>
                          <KeyRound className="h-3.5 w-3.5" /> Set login
                        </Btn>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {step === "review" && (
        <div>
          <p className="mb-3 text-[12.5px] text-soft">
            {t("Usernames are made from each person's name and passwords are generated for you. You can edit any of them before creating the logins.")}
          </p>
          <div className="overflow-x-auto overscroll-x-contain rounded-lg border border-mist">
            <table className="w-full min-w-[720px] whitespace-nowrap">
              <thead>
                <tr className="border-b border-mist bg-paper/60">
                  <th className={thCls()}>{t("Name")}</th>
                  <th className={thCls()}>{t("Type")}</th>
                  <th className={thCls()}>{t("Username")}</th>
                  <th className={thCls()}>{t("Password")}</th>
                  <th className={`${thCls()} w-10`} />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const bad = problems.get(r.key);
                  return (
                    <tr key={r.key} className="border-b border-mist/60 align-top last:border-0">
                      <td className={tdCls()}><p className="font-semibold text-ink">{r.name}</p><p className="text-[11px] text-soft">{r.detail}</p></td>
                      <td className={tdCls()}><Chip tone="gray">{t(r.kind === "student" ? "Student" : r.kind === "guardian" ? "Guardian" : "Teacher")}</Chip></td>
                      <td className={tdCls()}>
                        <div className="w-52">
                          <TextInput value={r.username} onChange={(e) => setRow(r.key, { username: e.target.value })} autoCapitalize="none" spellCheck={false} />
                          {bad && <p className="mt-1 whitespace-normal text-[11px] font-semibold text-rust-700">{t(bad)}</p>}
                        </div>
                      </td>
                      <td className={tdCls()}>
                        <div className="flex w-44 items-center gap-1.5">
                          <TextInput value={r.password} onChange={(e) => setRow(r.key, { password: e.target.value })} spellCheck={false} className="font-mono" />
                          <button type="button" title={t("New password")} aria-label={t("New password")} onClick={() => setRow(r.key, { password: makePassword() })}
                            className="grid h-9 w-9 shrink-0 cursor-pointer place-items-center rounded-lg border border-mist text-soft hover:border-pine-300 hover:text-pine-700">
                            <RefreshCw className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                      <td className={tdCls()}>
                        <button type="button" aria-label={t("Remove")} onClick={() => setRows((p) => p.filter((x) => x.key !== r.key))}
                          className="grid h-9 w-9 cursor-pointer place-items-center rounded-lg text-soft hover:bg-rust-100 hover:text-rust-700">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-[11.5px] text-soft">{t("Passwords can't be looked up later. Download the Excel sheet and keep it somewhere safe.")}</p>
        </div>
      )}

      {step === "done" && (
        <div>
          <div className="mb-3 flex items-center gap-2">
            {okCount === results.length ? <CheckCircle2 className="h-6 w-6 text-pine-600" /> : <XCircle className="h-6 w-6 text-rust-600" />}
            <p className="text-[15px] font-bold text-ink">{okCount} {t("of")} {results.length} {t("logins created")}</p>
          </div>
          {okCount > 0 && <p className="mb-3 text-[12.5px] text-soft">{t("The Excel sheet with usernames and passwords was downloaded. If it didn't open, use “Download Excel” below.")}</p>}
          <div className="overflow-x-auto overscroll-x-contain rounded-lg border border-mist">
            <table className="w-full min-w-[560px] whitespace-nowrap">
              <thead><tr className="border-b border-mist bg-paper/60"><th className={thCls()}>{t("Name")}</th><th className={thCls()}>{t("Username")}</th><th className={thCls()}>{t("Status")}</th></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.key} className="border-b border-mist/60 last:border-0">
                    <td className={`${tdCls()} font-semibold text-ink`}>{r.name}</td>
                    <td className={tdCls()}>{r.username}</td>
                    <td className={tdCls()}>
                      {results[i]?.ok ? <Chip tone="pine">{t("Created")}</Chip> : <span className="whitespace-normal text-[12px] font-semibold text-rust-700">{results[i]?.error}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
}
