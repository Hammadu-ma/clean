import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Banknote, ChevronLeft, ChevronRight, Receipt, Search, UserRound, Users, Wallet, X } from "lucide-react";
import { useApp, fmtDate } from "../store";
import { useFeeRecords, useFeeStudentSummary } from "../lib/api";
import { useSideSlot } from "../Layout";
import { Btn, Chip, EmptyState, Field, Panel, Select, SkeletonCards, SkeletonPanel, Stat, TextInput } from "../ui";

const thCls = () => "px-5 py-3.5 text-left text-[11px] font-bold uppercase tracking-[0.08em] text-soft whitespace-nowrap";
const tdCls = () => "px-5 py-3.5 text-[13.5px] leading-relaxed align-middle";

const money = (n: number) => `Br ${Number(n || 0).toLocaleString()}`;
const METHOD_LABEL: Record<string, string> = { cash: "Cash", telebirr: "Telebirr", cbe_birr: "CBE Birr", cheque: "Cheque" };
export const methodLabel = (m: string | null | undefined) => (m ? METHOD_LABEL[m] ?? m : "—");
const STATUS_TONE = { paid: "pine", partial: "gold", unpaid: "rust" } as const;

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

type PickedStudent = { id: string; name: string; reg: string };

/** "Fees" tab. Two modes: the all-fees table, or Students (the sidebar becomes a student list and each student's payments open on the right). */
export function FeeRecordsTab({ showStats }: { showStats: boolean }) {
  const [mode, setMode] = useState<"all" | "students">("all");
  const [picked, setPicked] = useState<PickedStudent | null>(null);
  const openStudent = (st: PickedStudent) => { setPicked(st); setMode("students"); };
  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-lg border border-mist bg-card p-0.5">
        {([["all", "All fees", Receipt], ["students", "Students", UserRound]] as const).map(([id, label, Icon]) => (
          <button key={id} onClick={() => setMode(id)}
            className={`flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px] font-semibold transition-colors ${mode === id ? "bg-pine-700 text-white" : "text-soft hover:bg-paper"}`}>
            <Icon className="h-3.5 w-3.5" /> {label}
          </button>
        ))}
      </div>
      {mode === "all" ? <AllFees showStats={showStats} onOpenStudent={openStudent} /> : <StudentsMode picked={picked} onPick={setPicked} onExit={() => setMode("all")} />}
    </div>
  );
}

function AllFees({ showStats, onOpenStudent }: { showStats: boolean; onOpenStudent: (s: PickedStudent) => void }) {
  const { db } = useApp();
  const [receiver, setReceiver] = useState("");
  const [classId, setClassId] = useState("");
  const [status, setStatus] = useState("");
  const [kind, setKind] = useState("");
  const [method, setMethod] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const search = useDebounced(q);
  useEffect(() => { setPage(0); }, [classId, status, kind, method, receiver, search]);

  const rec = useFeeRecords({ classId: classId || undefined, status: status || undefined, method: method || undefined, kind: kind || undefined, receiver: receiver || undefined, search: search || undefined, page });
  const filtered = Boolean(classId || status || kind || method || receiver || q);
  const reset = () => { setClassId(""); setStatus(""); setKind(""); setMethod(""); setReceiver(""); setQ(""); };
  const d = rec.data;
  const s = d?.stats;
  const pct = s && s.billed > 0 ? Math.round((s.collected / s.billed) * 100) : 0;
  const seg = (n: number) => (s && s.records > 0 ? (n / s.records) * 100 : 0);

  return (
    <div className="space-y-4">
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_120px_150px_120px_160px_auto] sm:items-end">
        <Field label="Search"><TextInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="Student name or ID…" /></Field>
        <Field label="Type"><Select value={kind} onChange={(e) => setKind(e.target.value)}><option value="">All</option><option value="school">School</option><option value="library">Library</option></Select></Field>
        <Field label="Class"><Select value={classId} onChange={(e) => setClassId(e.target.value)}><option value="">All classes</option>{db.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label="Status"><Select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option><option value="paid">Paid</option><option value="partial">Partial</option><option value="unpaid">Unpaid</option></Select></Field>
        <Field label="Cash receiver"><Select value={receiver} onChange={(e) => setReceiver(e.target.value)}><option value="">Anyone</option>{(d?.receivers ?? []).filter((r) => r.name !== "—").map((r) => <option key={r.name} value={r.name}>{r.name}</option>)}{receiver && !(d?.receivers ?? []).some((r) => r.name === receiver) && <option value={receiver}>{receiver}</option>}</Select></Field>
        <Btn variant="soft" onClick={reset} disabled={!filtered}><X className="h-4 w-4" /> Reset</Btn>
      </div>

      {rec.isPending ? (
        <><SkeletonCards n={4} /><SkeletonPanel rows={6} /></>
      ) : rec.isError ? (
        <Panel className="p-6 text-center text-[13px] text-rust-700 dark:text-ember-300">
          {rec.error instanceof Error && rec.error.message ? rec.error.message : "Couldn't load fee records."}
          <div className="mt-3"><Btn size="sm" variant="soft" onClick={() => void rec.refetch()}>Try again</Btn></div>
        </Panel>
      ) : d && s && (
        <>
          {showStats && (
            <div className="anim-rise grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Stat label="Records" value={s.records.toLocaleString()} sub={`${s.students.toLocaleString()} students`} tone="steel" icon={<Users className="h-4.5 w-4.5" />} />
              <Stat label="Billed" value={money(s.billed)} tone="gold" icon={<Banknote className="h-4.5 w-4.5" />} />
              <Stat label="Collected" value={money(s.collected)} sub={`${pct}% of billed`} tone="pine" icon={<Wallet className="h-4.5 w-4.5" />} />
              <Stat label="Outstanding" value={money(s.outstanding)} tone="rust" icon={<Receipt className="h-4.5 w-4.5" />} />
            </div>
          )}

          <Panel className="anim-rise p-4 sm:p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-display text-[14px] font-bold">Payment status</h3>
              <p className="text-[11.5px] text-soft">{s.paid} paid · {s.partial} partial · {s.unpaid} unpaid</p>
            </div>
            <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-mist">
              <div className="bg-pine-600 transition-all" style={{ width: `${seg(s.paid)}%` }} />
              <div className="bg-gold-400 transition-all" style={{ width: `${seg(s.partial)}%` }} />
              <div className="bg-rust-400 transition-all" style={{ width: `${seg(s.unpaid)}%` }} />
            </div>

            {d.by_source.length > 0 && (
              <div className="mt-4">
                <p className="mb-2 text-[11px] font-bold uppercase tracking-wide text-soft">Collected by</p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {d.by_source.map((b) => (
                    <button key={b.src} onClick={() => setMethod(method === b.src ? "" : b.src)}
                      className={`cursor-pointer rounded-lg border px-3 py-2 text-left transition-colors ${method === b.src ? "border-pine-600 bg-pine-50" : "border-mist bg-card hover:bg-paper"}`}>
                      <p className="truncate text-[11.5px] text-soft">{methodLabel(b.src)}</p>
                      <p className="text-[14px] font-bold tabular-nums text-ink">{money(b.total)}</p>
                      <p className="text-[10.5px] text-soft">{b.count} payment{b.count !== 1 ? "s" : ""}</p>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {d.by_class.length > 1 && (
              <div className="mt-4">
                <p className="mb-2 text-[11px] font-bold uppercase tracking-wide text-soft">By class</p>
                <div className="flex flex-wrap gap-1.5">
                  {d.by_class.map((c) => (
                    <button key={c.id ?? "none"} disabled={!c.id} onClick={() => c.id && setClassId(classId === c.id ? "" : c.id)}
                      className={`rounded-full border px-2.5 py-1 text-[11.5px] ${c.id && classId === c.id ? "border-pine-600 bg-pine-50 font-bold" : "border-mist bg-card"} ${c.id ? "cursor-pointer hover:bg-paper" : ""}`}>
                      {c.name} <span className="font-bold tabular-nums">{c.records}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </Panel>

          <Panel className="anim-rise max-h-[72vh] overflow-auto">
            <table className="w-full min-w-[1180px]">
              <thead className="sticky top-0 z-10 border-b border-mist bg-paper">
                <tr>
                  <th className={thCls()}>Student</th><th className={thCls()}>Class</th><th className={thCls()}>Fee</th>
                  <th className={`${thCls()} text-right`}>Total</th><th className={`${thCls()} text-right`}>Paid</th><th className={`${thCls()} text-right`}>Remaining</th>
                  <th className={thCls()}>Paid via</th><th className={thCls()}>Paid to</th><th className={thCls()}>Status</th><th className={thCls()}>Last payment</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-mist/70">
                {d.rows.map((r) => (
                  <tr key={r.fee_id} className="transition-colors hover:bg-pine-50/40">
                    <td className={`${tdCls()} whitespace-nowrap`}><button onClick={() => onOpenStudent({ id: r.student_id, name: r.student_name, reg: r.reg_no })} className="cursor-pointer text-left"><p className="font-semibold text-ink hover:text-pine-700 hover:underline">{r.student_name}</p><p className="text-[10.5px] text-soft">{r.reg_no}</p></button></td>
                    <td className={`${tdCls()} whitespace-nowrap`}>{r.class_name ?? "—"}</td>
                    <td className={`${tdCls()} min-w-[180px]`}>{r.label}</td>
                    <td className={`${tdCls()} text-right tabular-nums`}>{money(r.amount)}</td>
                    <td className={`${tdCls()} text-right tabular-nums`}>{money(r.paid)}</td>
                    <td className={`${tdCls()} text-right font-semibold tabular-nums ${r.remaining > 0 ? "text-rust-700 dark:text-ember-300" : "text-soft"}`}>{money(r.remaining)}</td>
                    <td className={`${tdCls()} whitespace-nowrap`}>{methodLabel(r.last_method)}{r.payments > 1 ? <span className="ml-1 text-[10.5px] text-soft">+{r.payments - 1}</span> : null}</td>
                    <td className={`${tdCls()} whitespace-nowrap`}>{r.last_receiver && r.last_receiver !== "—" ? r.last_receiver : "—"}</td>
                    <td className={tdCls()}><Chip tone={STATUS_TONE[r.status]}>{r.status}</Chip></td>
                    <td className={`${tdCls()} whitespace-nowrap text-soft`}>{r.last_date ? fmtDate(r.last_date.slice(0, 10)) : "—"}</td>
                  </tr>
                ))}
                {d.rows.length === 0 && <tr><td colSpan={10}><EmptyState icon={<Receipt className="h-5 w-5" />} title="No fee records" body="Try a different class, status, payment method or search." /></td></tr>}
              </tbody>
            </table>
          </Panel>
          {rec.pageCount > 1 && (
            <div className="flex items-center justify-between">
              <span className="text-[11.5px] text-soft">Page {page + 1} of {rec.pageCount} · {rec.total} records</span>
              <div className="flex gap-2">
                <Btn size="sm" variant="soft" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>Previous</Btn>
                <Btn size="sm" variant="soft" disabled={page >= rec.pageCount - 1} onClick={() => setPage((p) => p + 1)}>Next</Btn>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ---------- Students mode ---------- */

function StudentList({ picked, onPick, onExit, dark }: { picked: PickedStudent | null; onPick: (s: PickedStudent) => void; onExit: () => void; dark?: boolean }) {
  const { db } = useApp();
  const [q, setQ] = useState("");
  const [classId, setClassId] = useState("");
  const [page, setPage] = useState(0);
  const search = useDebounced(q);
  useEffect(() => { setPage(0); }, [search, classId]);
  const list = useFeeStudentSummary({ search: search || undefined, classId: classId || undefined, page, pageSize: 40 });
  const inp = dark
    ? "w-full rounded-lg border border-pine-800 bg-pine-900/70 py-2 pl-8 pr-2 text-[12.5px] text-white outline-none placeholder:text-pine-400 focus:border-gold-400/70"
    : "w-full rounded-lg border border-mist bg-card py-2 pl-8 pr-2 text-[12.5px] outline-none focus:border-pine-600";
  return (
    <div className={`flex h-full flex-col ${dark ? "text-mint-100" : ""}`}>
      <div className="space-y-2 p-3">
        <button onClick={onExit} className={`flex cursor-pointer items-center gap-1.5 text-[12px] font-semibold ${dark ? "text-mint-300 hover:text-white" : "text-soft hover:text-ink"}`}>
          <ArrowLeft className="h-3.5 w-3.5" /> Back to all fees
        </button>
        <div className="relative">
          <Search className={`pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 ${dark ? "text-pine-400" : "text-soft"}`} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find student…" className={inp} autoComplete="off" />
        </div>
        <select value={classId} onChange={(e) => setClassId(e.target.value)} className={`w-full rounded-lg border px-2 py-1.5 text-[12px] outline-none ${dark ? "border-pine-800 bg-pine-900/70 text-white" : "border-mist bg-card"}`}>
          <option value="">All classes</option>
          {db.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2">
        {list.isPending && <p className="px-3 py-6 text-center text-[12px] opacity-70">Loading…</p>}
        {!list.isPending && list.rows.length === 0 && <p className="px-3 py-6 text-center text-[12px] opacity-70">No students found</p>}
        {list.rows.map((r) => {
          const on = picked?.id === r.student_id;
          return (
            <button key={r.student_id} onClick={() => onPick({ id: r.student_id, name: r.full_name, reg: r.reg_no })}
              className={`mb-0.5 flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-left transition-colors ${on ? (dark ? "bg-pine-800 text-white" : "bg-pine-50 text-ink") : (dark ? "hover:bg-pine-900" : "hover:bg-paper")}`}>
              <span className="min-w-0">
                <span className="block truncate text-[12.5px] font-semibold">{r.full_name}</span>
                <span className="block truncate text-[10.5px] opacity-60">{r.reg_no}</span>
              </span>
              <span className={`shrink-0 text-[10.5px] font-bold tabular-nums ${Number(r.outstanding) > 0 ? (dark ? "text-gold-300" : "text-rust-700") : (dark ? "text-mint-300" : "text-pine-700")}`}>
                {Number(r.outstanding) > 0 ? money(r.outstanding) : "Paid"}
              </span>
            </button>
          );
        })}
      </div>
      {list.pageCount > 1 && (
        <div className={`flex items-center justify-between border-t px-3 py-2 text-[11px] ${dark ? "border-pine-800" : "border-mist"}`}>
          <button disabled={page === 0} onClick={() => setPage((p) => p - 1)} className="cursor-pointer p-1 disabled:opacity-30"><ChevronLeft className="h-4 w-4" /></button>
          <span className="opacity-70">{page + 1} / {list.pageCount}</span>
          <button disabled={page >= list.pageCount - 1} onClick={() => setPage((p) => p + 1)} className="cursor-pointer p-1 disabled:opacity-30"><ChevronRight className="h-4 w-4" /></button>
        </div>
      )}
    </div>
  );
}

function StudentsMode({ picked, onPick, onExit }: { picked: PickedStudent | null; onPick: (s: PickedStudent) => void; onExit: () => void }) {
  const slot = useSideSlot(true);
  return (
    <>
      {slot && createPortal(<StudentList picked={picked} onPick={onPick} onExit={onExit} dark />, slot)}
      <Panel className="h-[min(320px,45vh)] overflow-hidden lg:hidden"><StudentList picked={picked} onPick={onPick} onExit={onExit} /></Panel>
      {picked ? <StudentDetail key={picked.id} student={picked} /> : (
        <Panel><EmptyState icon={<UserRound className="h-5 w-5" />} title="Choose a student" body="Tap a name in the list to see every fee and payment." /></Panel>
      )}
    </>
  );
}

function StudentDetail({ student }: { student: PickedStudent }) {
  const rec = useFeeRecords({ studentId: student.id, pageSize: 200 });
  if (rec.isPending) return <SkeletonPanel rows={5} />;
  if (rec.isError) return <Panel className="p-6 text-center text-[13px] text-rust-700">Couldn't load this student's payments.<div className="mt-3"><Btn size="sm" variant="soft" onClick={() => void rec.refetch()}>Try again</Btn></div></Panel>;
  const rows = rec.data?.rows ?? [];
  const billed = rows.reduce((a, r) => a + Number(r.amount), 0);
  const paid = rows.reduce((a, r) => a + Number(r.paid), 0);
  const left = Math.max(billed - paid, 0);
  const pct = billed > 0 ? Math.min(100, Math.round((paid / billed) * 100)) : 0;
  return (
    <div className="space-y-4">
      <Panel className="anim-rise p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="grid h-11 w-11 place-items-center rounded-full bg-pine-100 font-display text-[16px] font-extrabold text-pine-800">{student.name.trim().charAt(0).toUpperCase()}</span>
            <div>
              <h3 className="font-display text-[16px] font-extrabold text-ink">{student.name}</h3>
              <p className="text-[11.5px] text-soft">{student.reg}{rows[0]?.class_name ? ` · ${rows[0].class_name}` : ""}</p>
            </div>
          </div>
          <div className="flex gap-5 text-right">
            <div><p className="text-[10.5px] uppercase tracking-wide text-soft">Billed</p><p className="text-[14px] font-bold tabular-nums">{money(billed)}</p></div>
            <div><p className="text-[10.5px] uppercase tracking-wide text-soft">Paid</p><p className="text-[14px] font-bold tabular-nums text-pine-700">{money(paid)}</p></div>
            <div><p className="text-[10.5px] uppercase tracking-wide text-soft">Remaining</p><p className={`text-[14px] font-bold tabular-nums ${left > 0 ? "text-rust-700" : "text-soft"}`}>{money(left)}</p></div>
          </div>
        </div>
        <div className="mt-4 flex h-2 overflow-hidden rounded-full bg-mist"><div className="bg-pine-600 transition-all" style={{ width: `${pct}%` }} /></div>
        <p className="mt-1 text-right text-[11px] text-soft">{pct}% paid</p>
      </Panel>

      {rows.length === 0 && <Panel><EmptyState icon={<Receipt className="h-5 w-5" />} title="No fees yet" body="This student has no fee records this year." /></Panel>}
      {rows.map((r) => (
        <Panel key={r.fee_id} className="anim-rise overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-mist bg-paper/60 px-4 py-3">
            <div className="flex items-center gap-2"><h4 className="text-[13.5px] font-bold text-ink">{r.label}</h4><Chip tone={STATUS_TONE[r.status]}>{r.status}</Chip></div>
            <p className="text-[12px] tabular-nums text-soft">Total <b className="text-ink">{money(r.amount)}</b> · Paid <b className="text-pine-700">{money(r.paid)}</b> · Remain <b className={r.remaining > 0 ? "text-rust-700" : "text-soft"}>{money(r.remaining)}</b></p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px]">
              <thead><tr><th className={thCls()}>Date</th><th className={`${thCls()} text-right`}>Amount</th><th className={thCls()}>Paid via</th><th className={thCls()}>Paid to</th><th className={thCls()}>Reference</th></tr></thead>
              <tbody className="divide-y divide-mist/70">
                {(r.pay_list ?? []).map((p, i) => (
                  <tr key={p.id ?? i}>
                    <td className={`${tdCls()} whitespace-nowrap`}>{p.date ? fmtDate(p.date.slice(0, 10)) : "—"}</td>
                    <td className={`${tdCls()} text-right font-semibold tabular-nums`}>{money(p.amount)}</td>
                    <td className={tdCls()}>{methodLabel(p.method)}</td>
                    <td className={`${tdCls()} whitespace-nowrap`}>{p.receiver && p.receiver !== "—" ? p.receiver : "—"}</td>
                    <td className={`${tdCls()} text-soft`}>{p.reference || "—"}</td>
                  </tr>
                ))}
                {(r.pay_list ?? []).length === 0 && <tr><td colSpan={5} className="px-4 py-5 text-center text-[12px] text-soft">No payments yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </Panel>
      ))}
    </div>
  );
}
