import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { CheckCircle2, Download, GraduationCap, KeyRound, RefreshCw, Search, Users, UserSquare2, AlertTriangle } from "lucide-react";
import { useApp, todayISO } from "../store";
import { Btn, Chip, Modal, TextInput } from "../ui";
import { bulkCreateAccounts, listPeopleWithoutAccounts, type BulkAccountResult, type PersonKind, type PersonWithoutAccount } from "../lib/api";
import { baseUsername, cleanUsername, simplePassword, uniqueUsernames } from "../lib/credentials";
import { buildXlsx, downloadBlob } from "../lib/tabular";

const PAGE = 100;
const BATCH = 20;
const KINDS: { id: PersonKind; label: string; singular: string; icon: JSX.Element }[] = [
  { id: "student", label: "Students", singular: "Student", icon: <GraduationCap className="h-3.5 w-3.5" /> },
  { id: "guardian", label: "Guardians", singular: "Guardian", icon: <Users className="h-3.5 w-3.5" /> },
  { id: "teacher", label: "Teachers", singular: "Teacher", icon: <UserSquare2 className="h-3.5 w-3.5" /> },
];
const kindLabel = (k: PersonKind) => KINDS.find((x) => x.id === k)!.singular;
const selKey = (p: Pick<PersonWithoutAccount, "kind" | "key">) => `${p.kind}:${p.key}`;

interface Draft { person: PersonWithoutAccount; username: string; password: string; result?: BulkAccountResult }

/** Pick people who already exist in the school and give them logins — one, or many at once. */
export function AddFromExistingModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const [step, setStep] = useState<"pick" | "review" | "done">("pick");
  const [kind, setKind] = useState<PersonKind>("student");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => { const t = window.setTimeout(() => setSearch(q.trim()), 250); return () => window.clearTimeout(t); }, [q]);
  const [selected, setSelected] = useState<Map<string, PersonWithoutAccount>>(new Map());
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  /* ---------------- step 1: choose people ---------------- */
  const list = useInfiniteQuery({
    queryKey: ["people-no-account", kind, search],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => listPeopleWithoutAccounts(kind, search, PAGE, pageParam),
    getNextPageParam: (last, all) => (all.reduce((n, p) => n + p.rows.length, 0) < last.total ? all.length * PAGE : undefined),
  });
  const rows = list.data?.pages.flatMap((p) => p.rows) ?? [];
  const total = list.data?.pages[0]?.total ?? 0;
  const counts = {
    student: useQuery({ queryKey: ["people-no-account-n", "student", search], queryFn: () => listPeopleWithoutAccounts("student", search, 1, 0).then((r) => r.total) }).data,
    guardian: useQuery({ queryKey: ["people-no-account-n", "guardian", search], queryFn: () => listPeopleWithoutAccounts("guardian", search, 1, 0).then((r) => r.total) }).data,
    teacher: useQuery({ queryKey: ["people-no-account-n", "teacher", search], queryFn: () => listPeopleWithoutAccounts("teacher", search, 1, 0).then((r) => r.total) }).data,
  };
  const allLoadedSelected = rows.length > 0 && rows.every((r) => selected.has(selKey(r)));
  const toggle = (p: PersonWithoutAccount) => setSelected((m) => { const n = new Map(m); const k = selKey(p); if (n.has(k)) n.delete(k); else n.set(k, p); return n; });
  const toggleAllLoaded = () => setSelected((m) => { const n = new Map(m); if (allLoadedSelected) rows.forEach((r) => n.delete(selKey(r))); else rows.forEach((r) => n.set(selKey(r), r)); return n; });
  const selectedCount = (k: PersonKind) => Array.from(selected.values()).filter((p) => p.kind === k).length;

  /* ---------------- step 2: review credentials ---------------- */
  const startReview = () => {
    const people = Array.from(selected.values());
    const bases = people.map((p) => baseUsername(p.name, p.ref ?? p.id ?? p.key));
    const names = uniqueUsernames(bases);
    setDrafts(people.map((person, i) => ({ person, username: names[i], password: simplePassword() })));
    setStep("review");
  };
  const patch = (i: number, d: Partial<Draft>) => setDrafts((all) => all.map((x, j) => (j === i ? { ...x, ...d } : x)));
  const regenerateAll = () => setDrafts((all) => all.map((d) => (d.result?.ok ? d : { ...d, password: simplePassword() })));
  const pending = drafts.filter((d) => !d.result?.ok);
  const invalid = pending.some((d) => d.username.length < 3 || d.password.length < 6);

  const create = async () => {
    setBusy(true);
    const todo = drafts.map((d, i) => ({ d, i })).filter(({ d }) => !d.result?.ok);
    setProgress({ done: 0, total: todo.length });
    const next = [...drafts];
    for (let s = 0; s < todo.length; s += BATCH) {
      const slice = todo.slice(s, s + BATCH);
      try {
        const res = await bulkCreateAccounts(slice.map(({ d, i }) => ({
          row_no: i, kind: d.person.kind, full_name: d.person.name, username: d.username, password: d.password,
          student_id: d.person.kind === "student" ? d.person.id : null,
          teacher_id: d.person.kind === "teacher" ? d.person.id : null,
          children: d.person.kind === "guardian" ? d.person.student_ids ?? [] : undefined,
          phone: d.person.phone, email: d.person.email,
        })));
        for (const r of res) {
          const d = next[r.row];
          next[r.row] = { ...d, username: r.ok && r.username ? r.username : d.username, result: r };
        }
      } catch (e) {
        // The write may or may not have committed — never retry blindly.
        const msg = e instanceof Error ? e.message : "Request failed";
        for (const { i } of slice) next[i] = { ...next[i], result: { row: i, ok: false, error: `${msg}. Outcome unknown — check the users list before retrying.` } };
      }
      setProgress({ done: Math.min(s + BATCH, todo.length), total: todo.length });
    }
    setDrafts(next);
    setBusy(false);
    setStep("done");
    const ok = next.filter((d) => d.result?.ok).length;
    toast(`${ok} account${ok === 1 ? "" : "s"} created${ok < next.length ? `, ${next.length - ok} failed` : ""}.`, ok < next.length ? "warn" : "ok");
    onDone();
  };

  /* ---------------- step 3: credentials export ---------------- */
  const created = drafts.filter((d) => d.result?.ok);
  const failed = drafts.filter((d) => !d.result?.ok);
  const exportCredentials = async () => {
    const header = ["Name", "Type", "Username", "Password", "Class / Children", "Phone"];
    const rows = created.map((d) => [d.person.name, kindLabel(d.person.kind), d.username, d.password, d.person.detail ?? "", d.person.phone ?? ""]);
    const blob = await buildXlsx([{ name: "Credentials", header, rows, widths: [30, 12, 24, 16, 40, 16] }]);
    downloadBlob(`credentials-${todayISO().replace(/-/g, "")}.xlsx`, blob);
  };

  const footer =
    step === "pick" ? (
      <div className="flex w-full items-center justify-between gap-2">
        <span className="text-[12px] text-soft">{selected.size ? `${selected.size} selected` : "Select people to give them a login"}</span>
        <div className="flex gap-2">
          {selected.size > 0 && <Btn variant="ghost" onClick={() => setSelected(new Map())}>Clear</Btn>}
          <Btn disabled={!selected.size} onClick={startReview}>Continue{selected.size ? ` (${selected.size})` : ""}</Btn>
        </div>
      </div>
    ) : step === "review" ? (
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        <Btn variant="ghost" disabled={busy} onClick={() => setStep("pick")}>Back</Btn>
        <div className="flex gap-2">
          <Btn variant="outline" disabled={busy} onClick={regenerateAll}><RefreshCw className="h-4 w-4" /> New passwords</Btn>
          <Btn busy={busy} disabled={!pending.length || invalid} onClick={() => void create()}>Create {pending.length} account{pending.length === 1 ? "" : "s"}</Btn>
        </div>
      </div>
    ) : (
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        {failed.length > 0 ? <Btn variant="outline" onClick={() => setStep("review")}>Fix {failed.length} failed</Btn> : <span />}
        <div className="flex gap-2">
          {created.length > 0 && <Btn onClick={() => void exportCredentials()}><Download className="h-4 w-4" /> Export credentials (Excel)</Btn>}
          <Btn variant="ghost" onClick={onClose}>Done</Btn>
        </div>
      </div>
    );

  const subtitle = useMemo(() => (step === "pick" ? "Step 1 of 2 · choose people" : step === "review" ? "Step 2 of 2 · usernames & passwords" : "Accounts created"), [step]);

  return (
    <Modal title="Add users from existing people" kicker={subtitle} onClose={onClose} wide footer={footer}>
      {step === "pick" && (
        <div>
          <div role="tablist" className="flex flex-wrap gap-1.5">
            {KINDS.map((k) => (
              <button key={k.id} type="button" role="tab" aria-selected={kind === k.id} onClick={() => setKind(k.id)}
                className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12.5px] font-bold transition-colors ${kind === k.id ? "border-pine-700 bg-pine-50 text-pine-800" : "border-mist text-soft hover:border-pine-300"}`}>
                {k.icon}{k.label}
                <span className="font-mono text-[10.5px] text-soft/80">{counts[k.id] ?? "…"}</span>
                {selectedCount(k.id) > 0 && <span className="rounded-full bg-pine-700 px-1.5 text-[10px] text-white">{selectedCount(k.id)}</span>}
              </button>
            ))}
          </div>
          <p className="mt-2 text-[12px] text-soft">
            {kind === "guardian" ? "Guardians come from the guardian details on student records; each family is listed until a guardian login exists." : `Only ${kind === "student" ? "students" : "teachers"} without a login are listed.`}
          </p>
          <div className="relative mt-3"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" /><TextInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name…" className="pl-9" /></div>

          <div className="mt-3 max-h-[380px] overflow-y-auto rounded-xl border border-mist">
            <label className="sticky top-0 z-[1] flex cursor-pointer items-center gap-3 border-b border-mist bg-paper/95 px-4 py-2 text-[12px] font-bold text-ink backdrop-blur-sm">
              <input type="checkbox" checked={allLoadedSelected} onChange={toggleAllLoaded} disabled={!rows.length} />
              Select all {rows.length ? `${rows.length} shown` : ""}
              <span className="ml-auto font-normal text-soft">{total} without a login</span>
            </label>
            <ul className="divide-y divide-mist/70">
              {list.isError ? <li className="p-8 text-center text-[12.5px] text-rust-800">Couldn't load people: {(list.error as Error)?.message}</li>
                : list.isPending ? <li className="p-8 text-center text-[12.5px] text-soft">Loading…</li>
                : rows.length === 0 ? <li className="p-8 text-center text-[12.5px] text-soft">{search ? "No one matches your search." : "Everyone here already has a login. 🎉"}</li>
                : rows.map((p) => (
                  <li key={selKey(p)}>
                    <label className={`flex cursor-pointer items-start gap-3 px-4 py-2.5 hover:bg-pine-50/60 ${selected.has(selKey(p)) ? "bg-pine-50" : ""}`}>
                      <input type="checkbox" className="mt-1" checked={selected.has(selKey(p))} onChange={() => toggle(p)} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-bold text-ink">{p.name}</span>
                        <span className="block truncate text-[11.5px] text-soft">{[p.kind === "student" ? p.ref : p.kind === "guardian" ? p.ref : null, p.detail].filter(Boolean).join(" · ") || "—"}</span>
                      </span>
                    </label>
                  </li>
                ))}
            </ul>
          </div>
          {list.hasNextPage && <div className="mt-2 flex justify-end"><Btn size="sm" variant="soft" busy={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>Load more ({rows.length} of {total})</Btn></div>}
        </div>
      )}

      {step === "review" && (
        <div>
          <p className="text-[12.5px] text-soft">
            {drafts.length === 1 ? "Set this person's username and password." : "Usernames come from the names and passwords are generated. Edit any of them before creating."} Passwords are shown only here and in the export, so keep the file safe.
          </p>
          <div className="mt-3 max-h-[400px] overflow-auto rounded-xl border border-mist">
            <table className="w-full min-w-[640px] text-left">
              <thead className="sticky top-0 bg-paper"><tr>{["Person", "Username", "Password", ""].map((h) => <th key={h} className="px-3 py-2 text-[10.5px] font-bold uppercase tracking-wider text-soft">{h}</th>)}</tr></thead>
              <tbody>
                {drafts.map((d, i) => (
                  <tr key={selKey(d.person)} className="border-t border-mist/70 align-top">
                    <td className="px-3 py-2"><p className="text-[13px] font-bold text-ink">{d.person.name}</p><p className="text-[11px] text-soft">{kindLabel(d.person.kind)}{d.person.detail ? ` · ${d.person.detail}` : ""}</p></td>
                    <td className="px-3 py-2"><TextInput value={d.username} disabled={!!d.result?.ok} onChange={(e) => patch(i, { username: cleanUsername(e.target.value), result: undefined })} /></td>
                    <td className="px-3 py-2"><TextInput value={d.password} disabled={!!d.result?.ok} onChange={(e) => patch(i, { password: e.target.value, result: undefined })} className="font-mono" /></td>
                    <td className="px-3 py-2">
                      {d.result && !d.result.ok ? <span className="flex items-start gap-1 text-[11.5px] text-rust-700"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{d.result.error}</span>
                        : d.result?.ok ? <Chip tone="pine">Created</Chip>
                        : <button type="button" title="New password" aria-label="New password" onClick={() => patch(i, { password: simplePassword() })} className="mt-1 cursor-pointer rounded-lg p-1.5 text-soft hover:bg-paper hover:text-pine-700"><KeyRound className="h-4 w-4" /></button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {invalid && <p className="mt-2 text-[12px] text-rust-700">Usernames need at least 3 characters and passwords at least 6.</p>}
          {progress && busy && <div className="mt-3"><div className="h-2 overflow-hidden rounded-full bg-mist"><div className="h-full bg-pine-600 transition-all" style={{ width: `${(progress.done / Math.max(progress.total, 1)) * 100}%` }} /></div><p className="mt-1 text-[12px] text-soft">Creating {progress.done} / {progress.total}…</p></div>}
        </div>
      )}

      {step === "done" && (
        <div>
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 h-6 w-6 text-pine-600" />
            <div>
              <h3 className="font-display text-[16px] font-extrabold text-ink">{created.length} account{created.length === 1 ? "" : "s"} created</h3>
              <p className="mt-0.5 text-[12.5px] text-soft">Export the credentials now — passwords can't be shown again. Hand them out securely and ask people to change their password after the first login.</p>
            </div>
          </div>
          {created.some((d) => d.result?.adjusted) && <p className="mt-3 text-[12px] text-gold-700">Some usernames were already taken, so a number was added. The list below shows the final usernames.</p>}
          <div className="mt-3 max-h-[320px] overflow-auto rounded-xl border border-mist">
            <table className="w-full min-w-[520px] text-left">
              <thead className="sticky top-0 bg-paper"><tr>{["Person", "Username", "Password", ""].map((h) => <th key={h} className="px-3 py-2 text-[10.5px] font-bold uppercase tracking-wider text-soft">{h}</th>)}</tr></thead>
              <tbody>
                {drafts.map((d) => (
                  <tr key={selKey(d.person)} className="border-t border-mist/70">
                    <td className="px-3 py-2 text-[13px] font-bold text-ink">{d.person.name}<span className="block text-[11px] font-normal text-soft">{kindLabel(d.person.kind)}</span></td>
                    <td className="px-3 py-2 font-mono text-[12.5px]">{d.username}</td>
                    <td className="px-3 py-2 font-mono text-[12.5px]">{d.result?.ok ? d.password : "—"}</td>
                    <td className="px-3 py-2">{d.result?.ok ? <Chip tone="pine">Created</Chip> : <span className="text-[11.5px] text-rust-700">{d.result?.error}</span>}</td>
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
