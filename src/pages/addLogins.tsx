import { useMemo, useState } from "react";
import { Download, RefreshCw, Search, Users } from "lucide-react";
import type { User } from "../types";
import { fullName, sectionShort, todayISO, useApp, useLazyGroups } from "../store";
import { Btn, Chip, EmptyState, Modal, TextInput, checkboxCls } from "../ui";
import { defaultRoleIdFor } from "../rbac";
import { createUserAccount, updateUserAccount } from "../lib/api";
import { buildFamilies } from "../lib/families";
import { buildXlsx, downloadBlob } from "../lib/tabular";

/**
 * "Existing people" — give logins to students, guardians and teachers who are
 * already on record. Pick people (tabs + checkboxes), review the auto-generated
 * usernames and simple passwords (editable), optionally export them to Excel,
 * then create all the accounts.
 */
type Kind = "student" | "guardian" | "teacher";
interface Person {
  key: string;
  kind: Kind;
  name: string;
  sub: string;
  phone?: string;
  studentId?: string;
  teacherId?: string;
  childrenIds?: string[];
}
interface Cred { username: string; password: string }
type Status = "pending" | "working" | "done" | "error";
interface Result { status: Status; message?: string }

const TAB_LABEL: Record<Kind, string> = { student: "Students", guardian: "Guardians", teacher: "Teachers" };
const KIND_LABEL: Record<Kind, string> = { student: "Student", guardian: "Guardian", teacher: "Teacher" };
const ROLE: Record<Kind, User["role"]> = { student: "student", guardian: "guardian", teacher: "teacher" };
const USERNAME_RE = /^(?=.{3,64}$)[a-z0-9][a-z0-9._-]*(@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,})?$/;

const slug = (s: string) =>
  s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** first.last from the name; falls back to "user" for names with no Latin letters. */
function baseUsername(name: string): string {
  const parts = slug(name).split(" ").filter(Boolean);
  if (!parts.length) return "user";
  return parts.length === 1 ? parts[0] : `${parts[0]}.${parts[parts.length - 1]}`;
}

/** Login names look like an email: first.last@matif.com. A number is added
 *  only when that exact name is already taken (first.last2@matif.com). */
const LOGIN_DOMAIN = "matif.com";

function uniqueUsername(base: string, taken: Set<string>): string {
  const local = (base.length >= 3 ? base : `${base}user`).slice(0, 40);
  let n = 1;
  let u = `${local}@${LOGIN_DOMAIN}`;
  while (taken.has(u)) { n += 1; u = `${local}${n}@${LOGIN_DOMAIN}`; }
  taken.add(u);
  return u;
}

/** Simple, readable password: 4 letters + 3 digits, no look-alike characters (e.g. kmbt482). */
function genPassword(): string {
  const L = "abcdefghjkmnpqrstuvwxyz";
  const D = "23456789";
  const r = new Uint32Array(7);
  crypto.getRandomValues(r);
  let s = "";
  for (let i = 0; i < 4; i++) s += L[r[i] % L.length];
  for (let i = 4; i < 7; i++) s += D[r[i] % D.length];
  return s;
}

export function AddLoginsModal({ onClose }: { onClose: () => void }) {
  const { db, toast, reconnect } = useApp();
  const loaded = useLazyGroups("people");
  const [tab, setTab] = useState<Kind>("student");
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Record<string, Person>>({});
  const [creds, setCreds] = useState<Record<string, Cred>>({});
  const [step, setStep] = useState<"pick" | "review" | "done">("pick");
  const [results, setResults] = useState<Record<string, Result>>({});
  const [busy, setBusy] = useState(false);
  const [bulkPw, setBulkPw] = useState("");

  // People who are on record but have no login yet.
  const people = useMemo<Record<Kind, Person[]>>(() => {
    const withStudent = new Set(db.users.map((u) => u.studentId).filter(Boolean));
    const withTeacher = new Set(db.users.map((u) => u.teacherId).filter(Boolean));
    const students: Person[] = db.students
      .filter((s) => !withStudent.has(s.id))
      .map((s) => ({
        key: `s:${s.id}`, kind: "student" as const, name: fullName(s).replace(/\s+/g, " ").trim(),
        sub: `${s.regId ?? ""} · ${sectionShort(db, s.enrollment?.classId, s.enrollment?.sectionId)}`,
        phone: s.phone || undefined, studentId: s.id,
      }));
    const teachers: Person[] = db.teachers
      .filter((t) => !withTeacher.has(t.id))
      .map((t) => ({
        key: `t:${t.id}`, kind: "teacher" as const, name: t.name,
        sub: t.phone || t.email || t.specialty || "", phone: t.phone, teacherId: t.id,
      }));
    const guardians: Person[] = buildFamilies(db)
      .filter((f) => !f.account && f.children.length > 0)
      .map((f) => ({
        key: `g:${f.key}`, kind: "guardian" as const, name: f.name,
        sub: `${f.phone || "no phone"} · ${f.children.map((c) => c.firstName).join(", ")}`,
        phone: f.phone || undefined, childrenIds: f.children.map((c) => c.id),
      }));
    const by = (a: Person, b: Person) => a.name.localeCompare(b.name);
    return { student: students.sort(by), guardian: guardians.sort(by), teacher: teachers.sort(by) };
  }, [db.students, db.teachers, db.users]);

  const term = q.trim().toLowerCase();
  const visible = people[tab].filter((p) => !term || p.name.toLowerCase().includes(term) || p.sub.toLowerCase().includes(term));
  const pickedList = Object.values(picked).sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)
  );
  const allVisiblePicked = visible.length > 0 && visible.every((p) => picked[p.key]);

  const toggle = (p: Person) =>
    setPicked((cur) => {
      const next = { ...cur };
      if (next[p.key]) delete next[p.key]; else next[p.key] = p;
      return next;
    });
  const toggleAllVisible = () =>
    setPicked((cur) => {
      const next = { ...cur };
      if (allVisiblePicked) visible.forEach((p) => delete next[p.key]);
      else visible.forEach((p) => { next[p.key] = p; });
      return next;
    });

  const existingNames = () => new Set(db.users.map((u) => u.username.toLowerCase()));

  const generateFor = (list: Person[], keep: Record<string, Cred>, regenUsernames: boolean, regenPasswords: boolean) => {
    const taken = existingNames();
    // Reserve what is being kept so new names never collide with it.
    for (const p of list) if (keep[p.key] && !regenUsernames) taken.add(keep[p.key].username.toLowerCase());
    const out: Record<string, Cred> = {};
    for (const p of list) {
      const prev = keep[p.key];
      out[p.key] = {
        username: prev && !regenUsernames ? prev.username : uniqueUsername(baseUsername(p.name), taken),
        password: prev && !regenPasswords ? prev.password : genPassword(),
      };
    }
    return out;
  };

  const goReview = () => {
    setCreds((cur) => generateFor(pickedList, cur, false, false));
    setStep("review");
  };

  const setCred = (key: string, patch: Partial<Cred>) =>
    setCreds((cur) => ({ ...cur, [key]: { ...cur[key], ...patch } }));

  /** Set one custom password for everyone in the list. "{username}" is replaced
   *  by each person's own username, so "{username}@2026" gives each a distinct one. */
  const applyBulkPassword = () => {
    const tpl = bulkPw.trim();
    if (tpl.length < 6) { toast("Choose a password of at least 6 characters.", "warn"); return; }
    if (tpl.length > 100) { toast("That password is too long.", "warn"); return; }
    const next: Record<string, Cred> = {};
    for (const p of pickedList) {
      const c = creds[p.key];
      if (!c) continue;
      const pw = tpl.split("{username}").join(c.username.trim().toLowerCase());
      if (pw.length < 6) { toast(`Password for ${p.name} would be shorter than 6 characters.`, "warn"); return; }
      next[p.key] = { ...c, password: pw };
    }
    setCreds((cur) => ({ ...cur, ...next }));
    toast(`Password set for ${Object.keys(next).length} ${Object.keys(next).length === 1 ? "person" : "people"}. You can still edit any of them.`, "ok");
  };

  const exportXlsx = async () => {
    const rows = pickedList.map((p) => {
      const c = creds[p.key];
      const r = results[p.key];
      return [
        p.name, KIND_LABEL[p.kind], c?.username ?? "", c?.password ?? "", p.sub,
        r?.status === "done" ? "Created" : r?.status === "error" ? `Failed: ${r.message ?? ""}` : "Not created yet",
      ];
    });
    const blob = await buildXlsx([{
      name: "Credentials",
      header: ["Name", "Type", "Username", "Password", "Details", "Status"],
      rows, widths: [30, 12, 24, 16, 38, 28],
    }]);
    downloadBlob(`login-credentials-${todayISO()}.xlsx`, blob);
  };

  const create = async () => {
    const taken = existingNames();
    const seen = new Set<string>();
    for (const p of pickedList) {
      const c = creds[p.key];
      const un = c.username.trim().toLowerCase();
      if (!USERNAME_RE.test(un)) { toast(`"${c.username}" for ${p.name}: use letters, numbers, dot, underscore or hyphen, optionally followed by @domain (max 64 characters).`, "warn"); return; }
      if (c.password.length < 6) { toast(`Password for ${p.name} must be at least 6 characters.`, "warn"); return; }
      if (taken.has(un)) { toast(`Username "${un}" is already taken.`, "warn"); return; }
      if (seen.has(un)) { toast(`Username "${un}" is used twice in this list.`, "warn"); return; }
      seen.add(un);
    }
    setBusy(true);
    setStep("done");
    const init: Record<string, Result> = {};
    pickedList.forEach((p) => { init[p.key] = { status: "pending" }; });
    setResults(init);

    const queue = [...pickedList];
    const setOne = (key: string, r: Result) => setResults((cur) => ({ ...cur, [key]: r }));
    const worker = async () => {
      for (let p = queue.shift(); p; p = queue.shift()) {
        const c = creds[p.key];
        setOne(p.key, { status: "working" });
        try {
          const id = await createUserAccount({
            username: c.username.trim().toLowerCase(), password: c.password, fullName: p.name,
            role: ROLE[p.kind], roleDefId: defaultRoleIdFor(ROLE[p.kind]),
            teacherId: p.teacherId ?? null, studentId: p.studentId ?? null, phone: p.phone ?? null,
          });
          if (p.kind === "guardian" && p.childrenIds?.length) await updateUserAccount({ id, children: p.childrenIds });
          setOne(p.key, { status: "done" });
        } catch (e) {
          setOne(p.key, { status: "error", message: e instanceof Error ? e.message : String(e) });
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    await reconnect();
    setBusy(false);
  };

  const doneCount = Object.values(results).filter((r) => r.status === "done").length;
  const failCount = Object.values(results).filter((r) => r.status === "error").length;
  const close = () => { if (!busy) onClose(); };

  const footer =
    step === "pick" ? (
      <>
        <Btn variant="ghost" onClick={close}>Cancel</Btn>
        <Btn variant="gold" disabled={pickedList.length === 0} onClick={goReview}>
          Continue{pickedList.length ? ` (${pickedList.length})` : ""}
        </Btn>
      </>
    ) : step === "review" ? (
      <>
        <Btn variant="ghost" onClick={() => setStep("pick")}>Back</Btn>
        <Btn variant="soft" onClick={exportXlsx}><Download className="h-4 w-4" />Export Excel</Btn>
        <Btn variant="gold" onClick={create}>Create {pickedList.length} login{pickedList.length === 1 ? "" : "s"}</Btn>
      </>
    ) : (
      <>
        <Btn variant="soft" onClick={exportXlsx}><Download className="h-4 w-4" />Export Excel</Btn>
        <Btn variant="gold" disabled={busy} busy={busy} onClick={close}>Done</Btn>
      </>
    );

  return (
    <Modal
      title="Add logins for existing people"
      kicker={step === "pick" ? "Step 1 — choose people" : step === "review" ? "Step 2 — review usernames & passwords" : "Creating logins"}
      onClose={close}
      wide
      footer={footer}
    >
      {step === "pick" && (
        <div>
          <div className="mb-3 flex flex-wrap gap-1.5">
            {(Object.keys(TAB_LABEL) as Kind[]).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => { setTab(k); setQ(""); }}
                className={`rounded-lg border px-3 py-1.5 text-[12.5px] font-bold transition-colors ${tab === k ? "border-pine-800 bg-pine-800 text-white" : "border-mist bg-white text-ink hover:bg-pine-50"}`}
              >
                {TAB_LABEL[k]} <span className="opacity-70">({people[k].length})</span>
              </button>
            ))}
          </div>
          <div className="relative mb-3">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
            <TextInput value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${TAB_LABEL[tab].toLowerCase()}…`} className="!pl-9" />
          </div>
          {!loaded && visible.length === 0 ? (
            <p className="py-10 text-center text-[12.5px] text-soft">Loading people…</p>
          ) : visible.length === 0 ? (
            <EmptyState icon={<Users className="h-5 w-5" />} title="Nobody here needs a login" body={`Every ${KIND_LABEL[tab].toLowerCase()} on record already has one, or nothing matches your search.`} />
          ) : (
            <div className="overflow-hidden rounded-xl border border-mist">
              <label className="flex cursor-pointer items-center gap-3 border-b border-mist bg-paper/60 px-4 py-2.5 text-[12px] font-bold text-soft">
                <input type="checkbox" className={checkboxCls} checked={allVisiblePicked} onChange={toggleAllVisible} />
                Select all {visible.length} shown
                <span className="ml-auto font-mono">{pickedList.length} selected in total</span>
              </label>
              <ul className="max-h-[46vh] divide-y divide-mist/70 overflow-y-auto">
                {visible.map((p) => (
                  <li key={p.key}>
                    <label className="flex cursor-pointer items-center gap-3 px-4 py-2.5 hover:bg-pine-50/60">
                      <input type="checkbox" className={checkboxCls} checked={!!picked[p.key]} onChange={() => toggle(p)} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px] font-bold text-ink">{p.name}</span>
                        <span className="block truncate text-[11px] text-soft">{p.sub}</span>
                      </span>
                      <Chip tone="gray">{KIND_LABEL[p.kind]}</Chip>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {step === "review" && (
        <div>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <p className="mr-auto text-[12px] text-soft">
              Usernames are built as name@matif.com (a number is added only if the name is already taken) and passwords are simple random ones. Edit any of them, then create the logins. Export first if you want a copy to hand out.
            </p>
            <Btn size="sm" variant="soft" onClick={() => setCreds((cur) => generateFor(pickedList, cur, true, false))}><RefreshCw className="h-3.5 w-3.5" />Usernames</Btn>
            <Btn size="sm" variant="soft" onClick={() => setCreds((cur) => generateFor(pickedList, cur, false, true))}><RefreshCw className="h-3.5 w-3.5" />Passwords</Btn>
          </div>
          <div className="mb-3 rounded-xl border border-mist bg-paper/60 p-3">
            <p className="mb-1.5 text-[12px] font-bold text-ink">Set one custom password for all {pickedList.length}</p>
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-[200px] flex-1">
                <TextInput value={bulkPw} onChange={(e) => setBulkPw(e.target.value)} placeholder="e.g. Welcome@2026  or  {username}@2026" className="font-mono" autoComplete="off" />
              </div>
              <Btn size="sm" variant="gold" disabled={bulkPw.trim().length < 6} onClick={applyBulkPassword}>Apply to all</Btn>
            </div>
            <p className="mt-1.5 text-[11px] text-soft">
              Everyone gets this exact password. Add <span className="font-mono">{"{username}"}</span> to make each one different. Everyone sharing a password is easy to guess, so ask people to change it after their first login.
            </p>
          </div>
          <div className="max-h-[52vh] overflow-auto rounded-xl border border-mist">
            <table className="w-full min-w-[560px] text-[13px]">
              <thead className="sticky top-0 bg-paper text-left text-[11px] font-bold uppercase tracking-wider text-soft">
                <tr><th className="px-3 py-2">Person</th><th className="px-3 py-2">Username</th><th className="px-3 py-2">Password</th></tr>
              </thead>
              <tbody className="divide-y divide-mist/70">
                {pickedList.map((p) => (
                  <tr key={p.key}>
                    <td className="px-3 py-2">
                      <span className="block font-bold text-ink">{p.name}</span>
                      <span className="text-[11px] text-soft">{KIND_LABEL[p.kind]}</span>
                    </td>
                    <td className="px-3 py-1.5"><TextInput value={creds[p.key]?.username ?? ""} onChange={(e) => setCred(p.key, { username: e.target.value })} className="font-mono" autoComplete="off" /></td>
                    <td className="px-3 py-1.5"><TextInput value={creds[p.key]?.password ?? ""} onChange={(e) => setCred(p.key, { password: e.target.value })} className="font-mono" autoComplete="off" /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {step === "done" && (
        <div>
          <p className="mb-3 text-[12.5px] font-semibold text-ink">
            {busy ? "Creating logins…" : `${doneCount} created${failCount ? `, ${failCount} failed` : ""}.`}
            {!busy && <span className="font-normal text-soft"> Export the Excel now — passwords can't be viewed again later.</span>}
          </p>
          <div className="max-h-[52vh] overflow-auto rounded-xl border border-mist">
            <table className="w-full min-w-[520px] text-[13px]">
              <tbody className="divide-y divide-mist/70">
                {pickedList.map((p) => {
                  const r = results[p.key] ?? { status: "pending" as Status };
                  return (
                    <tr key={p.key}>
                      <td className="px-3 py-2"><span className="block font-bold text-ink">{p.name}</span><span className="font-mono text-[11px] text-soft">{creds[p.key]?.username}</span></td>
                      <td className="px-3 py-2 text-right">
                        {r.status === "done" && <Chip tone="pine">Created</Chip>}
                        {r.status === "working" && <Chip tone="gold">Creating…</Chip>}
                        {r.status === "pending" && <Chip tone="gray">Waiting</Chip>}
                        {r.status === "error" && <span className="text-[11.5px] font-semibold text-rust-600">{r.message}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
}
