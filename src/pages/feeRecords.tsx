import { useEffect, useState } from "react";
import { Banknote, Receipt, Users, Wallet, X } from "lucide-react";
import { useApp, fmtDate } from "../store";
import { useFeeRecords } from "../lib/api";
import { Btn, Chip, EmptyState, Field, Panel, Select, SkeletonCards, SkeletonPanel, Stat, TextInput, tdCls, thCls } from "../ui";

const money = (n: number) => `Br ${Number(n || 0).toLocaleString()}`;
const METHOD_LABEL: Record<string, string> = { cash: "Cash", telebirr: "Telebirr", cbe_birr: "CBE Birr", cheque: "Cheque" };
export const methodLabel = (m: string | null | undefined) => (m ? METHOD_LABEL[m] ?? m : "—");
const STATUS_TONE = { paid: "pine", partial: "gold", unpaid: "rust" } as const;

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

/** "Fees" tab: every student fee with how it was paid, and clean headline stats. */
export function FeeRecordsTab({ showStats }: { showStats: boolean }) {
  const { db } = useApp();
  const [classId, setClassId] = useState("");
  const [status, setStatus] = useState("");
  const [kind, setKind] = useState("");
  const [method, setMethod] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const search = useDebounced(q);
  useEffect(() => { setPage(0); }, [classId, status, kind, method, search]);

  const rec = useFeeRecords({ classId: classId || undefined, status: status || undefined, method: method || undefined, kind: kind || undefined, search: search || undefined, page });
  const filtered = Boolean(classId || status || kind || method || q);
  const reset = () => { setClassId(""); setStatus(""); setKind(""); setMethod(""); setQ(""); };
  const d = rec.data;
  const s = d?.stats;
  const pct = s && s.billed > 0 ? Math.round((s.collected / s.billed) * 100) : 0;
  const seg = (n: number) => (s && s.records > 0 ? (n / s.records) * 100 : 0);

  return (
    <div className="space-y-4">
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_130px_160px_130px_auto] sm:items-end">
        <Field label="Search"><TextInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="Student name or ID…" /></Field>
        <Field label="Type"><Select value={kind} onChange={(e) => setKind(e.target.value)}><option value="">All</option><option value="school">School</option><option value="library">Library</option></Select></Field>
        <Field label="Class"><Select value={classId} onChange={(e) => setClassId(e.target.value)}><option value="">All classes</option>{db.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label="Status"><Select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option><option value="paid">Paid</option><option value="partial">Partial</option><option value="unpaid">Unpaid</option></Select></Field>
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

          <Panel className="anim-rise overflow-x-auto">
            <table className="w-full min-w-[760px]">
              <thead className="border-b border-mist bg-paper/60">
                <tr>
                  <th className={thCls()}>Student</th><th className={thCls()}>Class</th><th className={thCls()}>Fee</th>
                  <th className={`${thCls()} text-right`}>Total</th><th className={`${thCls()} text-right`}>Paid</th><th className={`${thCls()} text-right`}>Remaining</th>
                  <th className={thCls()}>Paid via</th><th className={thCls()}>Status</th><th className={thCls()}>Last payment</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-mist/70">
                {d.rows.map((r) => (
                  <tr key={r.fee_id} className="transition-colors hover:bg-pine-50/40">
                    <td className={`${tdCls()} whitespace-nowrap`}><p className="font-semibold text-ink">{r.student_name}</p><p className="text-[10.5px] text-soft">{r.reg_no}</p></td>
                    <td className={`${tdCls()} whitespace-nowrap`}>{r.class_name ?? "—"}</td>
                    <td className={tdCls()}>{r.label}</td>
                    <td className={`${tdCls()} text-right tabular-nums`}>{money(r.amount)}</td>
                    <td className={`${tdCls()} text-right tabular-nums`}>{money(r.paid)}</td>
                    <td className={`${tdCls()} text-right font-semibold tabular-nums ${r.remaining > 0 ? "text-rust-700 dark:text-ember-300" : "text-soft"}`}>{money(r.remaining)}</td>
                    <td className={`${tdCls()} whitespace-nowrap`}>{methodLabel(r.last_method)}{r.payments > 1 ? <span className="ml-1 text-[10.5px] text-soft">+{r.payments - 1}</span> : null}</td>
                    <td className={tdCls()}><Chip tone={STATUS_TONE[r.status]}>{r.status}</Chip></td>
                    <td className={`${tdCls()} whitespace-nowrap text-soft`}>{r.last_date ? fmtDate(r.last_date.slice(0, 10)) : "—"}</td>
                  </tr>
                ))}
                {d.rows.length === 0 && <tr><td colSpan={9}><EmptyState icon={<Receipt className="h-5 w-5" />} title="No fee records" body="Try a different class, status, payment method or search." /></td></tr>}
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
