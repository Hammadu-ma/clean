import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownRight, ArrowUpRight, Banknote, Clock, PiggyBank, Scale } from "lucide-react";
import {
  Bar, BarChart, CartesianGrid, Cell, ComposedChart, Line, Pie, PieChart,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { useApp } from "../store";
import { hasPermission } from "../rbac";
import { callRpc } from "../lib/http";
import { useYearId } from "../lib/yearContext";
import { EmptyState, Field, PageHead, Panel, Stat, TextInput } from "../ui";
import { AccessDenied } from "./Auth";

/* ------------------------------------------------------------------ types */
interface Analytics {
  year_id: string; from: string; to: string;
  fees: null | {
    totals: {
      billed: number; collected: number; outstanding: number;
      school_billed: number; school_collected: number; library_billed: number; library_collected: number;
      collected_in_range: number; payments_in_range: number;
    };
    monthly: { month: string; school: number; library: number }[];
    by_method: { method: string; total: number; count: number }[];
    by_class: { class: string; billed: number; collected: number }[];
    by_fee: { label: string; billed: number; collected: number }[];
    aging: { not_due: number; d1_30: number; d31_60: number; d60_plus: number };
    students_with_balance: number;
  };
  expenses: null | {
    total: number; count: number;
    monthly: { month: string; total: number }[];
    by_category: { category: string; total: number; count: number }[];
    by_method: { method: string; total: number }[];
  };
  payroll: null | {
    paid_total: number; draft_total: number; gross_paid: number; deductions_paid: number;
    runs: { period: string; status: "draft" | "paid"; net: number; gross: number; deductions: number; staff: number }[];
  };
}

/* ---------------------------------------------------------------- helpers */
const n = (v: unknown) => Number(v ?? 0) || 0;
const etb = (v: unknown) => `${n(v).toLocaleString("en-US", { maximumFractionDigits: 0 })} ETB`;
const compact = (v: number) => {
  const a = Math.abs(v);
  if (a >= 1e6) return `${+(v / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${+(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
};
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0);
const todayStr = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10); // Ethiopia is UTC+3
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthLabel = (ym: string) => { const [y, m] = ym.split("-").map(Number); return `${MON[m - 1]} ${String(y).slice(2)}`; };
const METHOD_NAMES: Record<string, string> = {
  cash: "Cash", telebirr: "Telebirr", cbe_birr: "CBE Birr", bank_transfer: "Bank transfer", cheque: "Cheque",
};
const methodName = (m: string) => METHOD_NAMES[m.toLowerCase()] ?? m;

function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m += 1; if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

type Preset = "6m" | "12m" | "year" | "custom";
function rangeFor(p: Preset): { from: string; to: string } {
  const t = todayStr();
  const [y, m] = t.split("-").map(Number);
  const back = (k: number) => {
    const d = new Date(Date.UTC(y, m - 1 - k, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
  };
  if (p === "6m") return { from: back(5), to: t };
  if (p === "year") return { from: `${y}-01-01`, to: t };
  return { from: back(11), to: t };
}

/* ---------------------------------------------------------------- palette */
const C = {
  pine: "#2c654c", pineSoft: "#93bba4", gold: "#e2a21d", goldSoft: "#eeb73f",
  rust: "#c2503d", steel: "#3a6b8c", grid: "#e6e9e6", text: "#5f6f67", slate: "#8a94a0",
};
const DONUT = [C.pine, C.steel, C.gold, C.rust, C.pineSoft, C.slate];

/* ------------------------------------------------------- shared chart bits */
interface TipPayload { name?: string; value?: number; color?: string; fill?: string }
function Tip({ active, payload, label }: { active?: boolean; payload?: TipPayload[]; label?: string | number }) {
  if (!active || !payload?.length) return null;
  const title = label ?? payload[0]?.name;
  return (
    <div className="rounded-lg border border-mist bg-white px-3 py-2 text-xs shadow-lg">
      {title !== undefined && <div className="mb-1 font-semibold text-pine-900">{title}</div>}
      {payload.map((p, i) => (
        <div key={i} className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-pine-800/80">
            <span className="h-2 w-2 rounded-full" style={{ background: p.color ?? p.fill }} />
            {p.name}
          </span>
          <span className="font-medium tabular-nums text-pine-900">{etb(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-pine-800/80">
      {items.map((i) => (
        <span key={i.label} className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: i.color }} />{i.label}
        </span>
      ))}
    </div>
  );
}

function ChartCard({ title, sub, legend, children, className = "" }: {
  title: string; sub?: string; legend?: { label: string; color: string }[]; children: ReactNode; className?: string;
}) {
  return (
    <Panel className={`p-4 sm:p-5 ${className}`}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-pine-900">{title}</h3>
          {sub && <p className="mt-0.5 text-xs text-pine-800/70">{sub}</p>}
        </div>
        {legend && <Legend items={legend} />}
      </div>
      {children}
    </Panel>
  );
}

const axisProps = { tick: { fontSize: 11, fill: C.text }, tickLine: false, axisLine: false } as const;

function Donut({ data, center, centerSub }: { data: { name: string; value: number; color: string }[]; center: string; centerSub: string }) {
  const total = data.reduce((s, d) => s + d.value, 0);
  return (
    <div className="grid items-center gap-4 sm:grid-cols-[180px_1fr]">
      <div className="relative mx-auto h-[180px] w-[180px]">
        <ResponsiveContainer>
          <PieChart>
            <Pie data={data} dataKey="value" nameKey="name" innerRadius={58} outerRadius={84} paddingAngle={2} stroke="none">
              {data.map((d, i) => <Cell key={i} fill={d.color} />)}
            </Pie>
            <Tooltip content={<Tip />} />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-2xl font-semibold text-pine-900">{center}</span>
          <span className="text-[11px] text-pine-800/70">{centerSub}</span>
        </div>
      </div>
      <ul className="space-y-1.5 text-sm">
        {data.map((d) => (
          <li key={d.name} className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 text-pine-800/90">
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: d.color }} />{d.name}
            </span>
            <span className="tabular-nums text-pine-900">
              {etb(d.value)} <span className="text-xs text-pine-800/60">· {pct(d.value, total)}%</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const NoData = ({ text = "No data for this period." }: { text?: string }) => (
  <div className="flex h-[200px] items-center justify-center text-sm text-pine-800/60">{text}</div>
);

/* ------------------------------------------------------------------- page */
export function PaymentAnalysisPage() {
  const { db, currentUser } = useApp();
  const yearId = useYearId();
  const allowed = hasPermission(db, currentUser, "fees.view")
    || hasPermission(db, currentUser, "expenses.view")
    || hasPermission(db, currentUser, "payroll.manage");

  const [preset, setPreset] = useState<Preset>("12m");
  const [from, setFrom] = useState(() => rangeFor("12m").from);
  const [to, setTo] = useState(() => rangeFor("12m").to);

  const choose = (p: Preset) => {
    setPreset(p);
    if (p !== "custom") { const r = rangeFor(p); setFrom(r.from); setTo(r.to); }
  };

  const valid = !!from && !!to && from <= to;
  const q = useQuery({
    queryKey: ["payment-analytics", yearId, from, to],
    queryFn: () => callRpc<Analytics>("get_payment_analytics", { p_year_id: yearId || undefined, p_from: from, p_to: to }),
    enabled: allowed && valid,
    staleTime: 60_000,
  });

  const d = q.data;
  const fees = d?.fees ?? null;
  const exps = d?.expenses ?? null;
  const pay = d?.payroll ?? null;

  /* month-by-month cash flow, with empty months filled in */
  const flow = useMemo(() => {
    if (!valid) return [];
    const inc = new Map((fees?.monthly ?? []).map((r) => [r.month, n(r.school) + n(r.library)]));
    const ex = new Map((exps?.monthly ?? []).map((r) => [r.month, n(r.total)]));
    const pr = new Map((pay?.runs ?? []).filter((r) => r.status === "paid").map((r) => [r.period, n(r.net)]));
    return monthsBetween(from, to).map((m) => {
      const income = inc.get(m) ?? 0;
      const expenses = ex.get(m) ?? 0;
      const payroll = pr.get(m) ?? 0;
      return { month: m, label: monthLabel(m), income, expenses, payroll, outflow: expenses + payroll, net: income - expenses - payroll };
    });
  }, [valid, from, to, fees, exps, pay]);

  if (!allowed) return <AccessDenied required="fees.view, expenses.view or payroll.manage permission" />;

  const income = n(fees?.totals.collected_in_range);
  const outflow = n(exps?.total) + n(pay?.paid_total);
  const hasOut = !!exps || !!pay;
  const net = income - outflow;
  const rate = pct(n(fees?.totals.collected), n(fees?.totals.billed));

  const methodData = (fees?.by_method ?? []).map((m, i) => ({ name: methodName(m.method), value: n(m.total), color: DONUT[i % DONUT.length] }));
  const classData = (fees?.by_class ?? []).map((c) => ({ name: c.class, Collected: n(c.collected), Outstanding: Math.max(n(c.billed) - n(c.collected), 0) }));
  const feeData = (fees?.by_fee ?? []).map((f) => ({ name: f.label.length > 22 ? `${f.label.slice(0, 21)}…` : f.label, Collected: n(f.collected), Outstanding: Math.max(n(f.billed) - n(f.collected), 0) }));
  const agingData = fees ? [
    { name: "Not yet due", value: n(fees.aging.not_due), color: C.pineSoft },
    { name: "1–30 days late", value: n(fees.aging.d1_30), color: C.gold },
    { name: "31–60 days late", value: n(fees.aging.d31_60), color: "#d9793a" },
    { name: "Over 60 days", value: n(fees.aging.d60_plus), color: C.rust },
  ] : [];
  const catData = (exps?.by_category ?? []).slice(0, 8).map((c) => ({ name: c.category, Spent: n(c.total) }));
  const payData = (pay?.runs ?? []).map((r) => ({
    label: monthLabel(r.period), Paid: r.status === "paid" ? n(r.net) : 0, Draft: r.status === "draft" ? n(r.net) : 0,
  }));
  const spendSplit = hasOut ? [
    ...(pay && n(pay.paid_total) > 0 ? [{ name: "Payroll", value: n(pay.paid_total), color: C.steel }] : []),
    ...(exps?.by_category ?? []).slice(0, 4).map((c, i) => ({ name: c.category, value: n(c.total), color: [C.gold, C.rust, C.pine, C.pineSoft][i] })),
  ] : [];

  const anyFlow = flow.some((r) => r.income || r.outflow);

  return (
    <div className="space-y-5">
      <PageHead kicker="Finance" title="Payment analysis" sub="Everything the school collects and spends, in one place: fees, library sales, expenses and payroll.">
        <div className="flex flex-wrap items-end gap-2">
          <div className="inline-flex overflow-hidden rounded-lg border border-mist bg-white text-sm">
            {([["6m", "6 months"], ["12m", "12 months"], ["year", "This year"], ["custom", "Custom"]] as [Preset, string][]).map(([k, label]) => (
              <button key={k} onClick={() => choose(k)}
                className={`px-3 py-1.5 transition-colors ${preset === k ? "bg-pine-700 text-white" : "text-pine-800 hover:bg-pine-50"}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </PageHead>

      {preset === "custom" && (
        <Panel className="flex flex-wrap items-end gap-3 p-4">
          <Field label="From"><TextInput type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="To"><TextInput type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></Field>
        </Panel>
      )}

      {!valid && <EmptyState icon={<Scale className="h-5 w-5" />} title="Pick a valid date range" body="The start date must be on or before the end date." />}
      {valid && q.isLoading && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => <div key={i} className="h-24 animate-pulse rounded-xl border border-mist bg-pine-50/60" />)}
        </div>
      )}
      {valid && q.isError && <EmptyState icon={<Scale className="h-5 w-5" />} title="Could not load the analysis" body={(q.error as Error)?.message ?? "Please try again."} />}

      {valid && d && (
        <>
          {/* ---------- headline numbers ---------- */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {fees && <Stat label="Collected" value={etb(income)} sub={`${fees.totals.payments_in_range} payments in period`} icon={<ArrowUpRight className="h-4 w-4" />} tone="pine" />}
            {hasOut && <Stat label="Spent" value={etb(outflow)} sub={pay ? `Payroll ${etb(pay.paid_total)} · Expenses ${etb(exps?.total)}` : `${exps?.count ?? 0} expenses`} icon={<ArrowDownRight className="h-4 w-4" />} tone="rust" />}
            {fees && hasOut && <Stat label="Net cash flow" value={`${net < 0 ? "−" : ""}${etb(Math.abs(net))}`} sub={net >= 0 ? "Surplus for the period" : "Spent more than collected"} icon={<Scale className="h-4 w-4" />} tone={net >= 0 ? "steel" : "gold"} />}
            {fees && <Stat label="Still owed" value={etb(fees.totals.outstanding)} sub={`${fees.students_with_balance} students with a balance`} icon={<Clock className="h-4 w-4" />} tone="gold" />}
          </div>

          {/* ---------- cash flow ---------- */}
          {(fees || hasOut) && (
            <ChartCard title="Cash flow by month" sub="Money in versus money out. The line is what is left each month."
              legend={[{ label: "Collected", color: C.pine }, ...(hasOut ? [{ label: "Spent", color: C.rust }, { label: "Net", color: C.steel }] : [])]}>
              {anyFlow ? (
                <div className="h-[280px]">
                  <ResponsiveContainer>
                    <ComposedChart data={flow} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                      <CartesianGrid stroke={C.grid} vertical={false} />
                      <XAxis dataKey="label" {...axisProps} interval="preserveStartEnd" />
                      <YAxis {...axisProps} tickFormatter={compact} width={48} />
                      <Tooltip content={<Tip />} cursor={{ fill: "rgba(44,101,76,0.06)" }} />
                      {fees && <Bar dataKey="income" name="Collected" fill={C.pine} radius={[4, 4, 0, 0]} maxBarSize={26} />}
                      {hasOut && <Bar dataKey="outflow" name="Spent" fill={C.rust} radius={[4, 4, 0, 0]} maxBarSize={26} />}
                      {fees && hasOut && <Line dataKey="net" name="Net" stroke={C.steel} strokeWidth={2} dot={false} type="monotone" />}
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              ) : <NoData />}
            </ChartCard>
          )}

          {/* ---------- income ---------- */}
          {fees && (
            <>
              <div className="flex items-center gap-2 pt-2 text-xs font-semibold uppercase tracking-wider text-pine-800/70">
                <Banknote className="h-4 w-4" /> Income
              </div>
              <div className="grid gap-4 lg:grid-cols-2">
                <ChartCard title="Fee collection rate" sub="Share of everything billed this academic year that has been paid.">
                  {n(fees.totals.billed) > 0 ? (
                    <Donut center={`${rate}%`} centerSub="collected"
                      data={[{ name: "Collected", value: n(fees.totals.collected), color: C.pine }, { name: "Outstanding", value: n(fees.totals.outstanding), color: C.gold }]} />
                  ) : <NoData text="No fees billed this year yet." />}
                  {n(fees.totals.library_billed) > 0 && (
                    <div className="mt-4 grid grid-cols-2 gap-3 border-t border-mist pt-3 text-xs">
                      <div><div className="text-pine-800/60">School fees</div><div className="font-medium text-pine-900">{pct(n(fees.totals.school_collected), n(fees.totals.school_billed))}% paid · {etb(fees.totals.school_collected)}</div></div>
                      <div><div className="text-pine-800/60">Library</div><div className="font-medium text-pine-900">{pct(n(fees.totals.library_collected), n(fees.totals.library_billed))}% paid · {etb(fees.totals.library_collected)}</div></div>
                    </div>
                  )}
                </ChartCard>

                <ChartCard title="How people pay" sub="Payments received in the period, by method.">
                  {methodData.length ? <Donut data={methodData} center={String(fees.totals.payments_in_range)} centerSub="payments" /> : <NoData />}
                </ChartCard>

                <ChartCard title="Collection by class" sub="Paid versus still owed, per class." legend={[{ label: "Collected", color: C.pine }, { label: "Outstanding", color: C.gold }]}>
                  {classData.length ? (
                    <div className="h-[260px]">
                      <ResponsiveContainer>
                        <BarChart data={classData} margin={{ top: 4, right: 8, left: -8, bottom: 0 }}>
                          <CartesianGrid stroke={C.grid} vertical={false} />
                          <XAxis dataKey="name" {...axisProps} interval={0} />
                          <YAxis {...axisProps} tickFormatter={compact} width={48} />
                          <Tooltip content={<Tip />} cursor={{ fill: "rgba(44,101,76,0.06)" }} />
                          <Bar dataKey="Collected" stackId="a" fill={C.pine} maxBarSize={30} />
                          <Bar dataKey="Outstanding" stackId="a" fill={C.gold} radius={[4, 4, 0, 0]} maxBarSize={30} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  ) : <NoData text="No enrolled students with fees yet." />}
                </ChartCard>

                <ChartCard title="Unpaid fees by age" sub="How long the outstanding balance has been overdue.">
                  {n(fees.totals.outstanding) > 0 ? (
                    <div className="h-[260px]">
                      <ResponsiveContainer>
                        <BarChart data={agingData} margin={{ top: 4, right: 8, left: -8, bottom: 0 }}>
                          <CartesianGrid stroke={C.grid} vertical={false} />
                          <XAxis dataKey="name" {...axisProps} interval={0} />
                          <YAxis {...axisProps} tickFormatter={compact} width={48} />
                          <Tooltip content={<Tip />} cursor={{ fill: "rgba(44,101,76,0.06)" }} />
                          <Bar dataKey="value" name="Owed" radius={[4, 4, 0, 0]} maxBarSize={46}>
                            {agingData.map((a, i) => <Cell key={i} fill={a.color} />)}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  ) : <NoData text="Nothing outstanding. Every fee is paid." />}
                </ChartCard>
              </div>

              {feeData.length > 0 && (
                <ChartCard title="By fee type" sub="The largest school fees: collected versus still owed." legend={[{ label: "Collected", color: C.pine }, { label: "Outstanding", color: C.gold }]}>
                  <div style={{ height: Math.max(180, feeData.length * 38) }}>
                    <ResponsiveContainer>
                      <BarChart data={feeData} layout="vertical" margin={{ top: 0, right: 8, left: 0, bottom: 0 }}>
                        <CartesianGrid stroke={C.grid} horizontal={false} />
                        <XAxis type="number" {...axisProps} tickFormatter={compact} />
                        <YAxis type="category" dataKey="name" {...axisProps} width={130} />
                        <Tooltip content={<Tip />} cursor={{ fill: "rgba(44,101,76,0.06)" }} />
                        <Bar dataKey="Collected" stackId="a" fill={C.pine} maxBarSize={20} />
                        <Bar dataKey="Outstanding" stackId="a" fill={C.gold} radius={[0, 4, 4, 0]} maxBarSize={20} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </ChartCard>
              )}
            </>
          )}

          {/* ---------- spending ---------- */}
          {hasOut && (
            <>
              <div className="flex items-center gap-2 pt-2 text-xs font-semibold uppercase tracking-wider text-pine-800/70">
                <PiggyBank className="h-4 w-4" /> Spending
              </div>
              <div className="grid gap-4 lg:grid-cols-2">
                {spendSplit.length > 0 && (
                  <ChartCard title="Where the money goes" sub="Paid payroll and the biggest expense categories.">
                    <Donut data={spendSplit} center={compact(outflow)} centerSub="ETB spent" />
                  </ChartCard>
                )}

                {exps && (
                  <ChartCard title="Expenses by category" sub="Voided entries are left out.">
                    {catData.length ? (
                      <div style={{ height: Math.max(200, catData.length * 36) }}>
                        <ResponsiveContainer>
                          <BarChart data={catData} layout="vertical" margin={{ top: 0, right: 8, left: 0, bottom: 0 }}>
                            <CartesianGrid stroke={C.grid} horizontal={false} />
                            <XAxis type="number" {...axisProps} tickFormatter={compact} />
                            <YAxis type="category" dataKey="name" {...axisProps} width={110} />
                            <Tooltip content={<Tip />} cursor={{ fill: "rgba(194,80,61,0.06)" }} />
                            <Bar dataKey="Spent" fill={C.rust} radius={[0, 4, 4, 0]} maxBarSize={20} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    ) : <NoData text="No expenses recorded in this period." />}
                  </ChartCard>
                )}

                {pay && (
                  <ChartCard title="Payroll by month" sub={`Net salaries. ${etb(pay.gross_paid)} gross, ${etb(pay.deductions_paid)} deducted.`}
                    legend={[{ label: "Paid", color: C.steel }, { label: "Draft", color: C.goldSoft }]}>
                    {payData.length ? (
                      <div className="h-[240px]">
                        <ResponsiveContainer>
                          <BarChart data={payData} margin={{ top: 4, right: 8, left: -8, bottom: 0 }}>
                            <CartesianGrid stroke={C.grid} vertical={false} />
                            <XAxis dataKey="label" {...axisProps} />
                            <YAxis {...axisProps} tickFormatter={compact} width={48} />
                            <Tooltip content={<Tip />} cursor={{ fill: "rgba(58,107,140,0.06)" }} />
                            <Bar dataKey="Paid" stackId="p" fill={C.steel} maxBarSize={30} />
                            <Bar dataKey="Draft" stackId="p" fill={C.goldSoft} radius={[4, 4, 0, 0]} maxBarSize={30} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    ) : <NoData text="No payroll runs in this period." />}
                  </ChartCard>
                )}
              </div>
            </>
          )}

          <p className="pb-2 text-center text-xs text-pine-800/60">
            Collections count payments by the date they were recorded. Fee totals, collection rate and ageing cover the whole current academic year. Spending uses the selected dates; payroll counts only runs marked paid.
          </p>
        </>
      )}
    </div>
  );
}
