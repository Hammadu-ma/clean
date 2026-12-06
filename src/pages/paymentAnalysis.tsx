import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowDownRight, ArrowLeft, ArrowUpRight, Banknote, ChevronRight, Clock, Download, ExternalLink, FileDown, PiggyBank, Scale } from "lucide-react";
import {
  Bar, BarChart, CartesianGrid, Cell, ComposedChart, Line, Pie, PieChart,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { useApp } from "../store";
import { hasPermission } from "../rbac";
import { callRpc } from "../lib/http";
import { useYearId } from "../lib/yearContext";
import { buildXlsx, downloadBlob } from "../lib/tabular";
import { saveQuickPdf } from "../lib/quickPdf";
import type { Settings } from "../types";
import { Btn, EmptyState, Field, PageHead, Panel, Stat, TextInput, tdCls, thCls } from "../ui";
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
/** Percentage for display. Whole numbers from 10% up; one decimal below 10% so a small but real
 *  amount (e.g. 2,200 of 689,001 = 0.3%) never rounds to a misleading "0%". Shows 0 only when nothing is paid. */
const pct = (a: number, b: number) => {
  if (!(b > 0) || !(a > 0)) return 0;
  const r = (a / b) * 100;
  return r >= 10 ? Math.round(r) : Math.max(0.1, Math.round(r * 10) / 10);
};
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
  rust: "#c2503d", steel: "#3a6b8c", grid: "var(--color-mist)", text: "var(--color-soft)", slate: "#8a94a0",
};
const DONUT = [C.pine, C.steel, C.gold, C.rust, C.pineSoft, C.slate];

/* ------------------------------------------------------- shared chart bits */
interface TipPayload { name?: string; value?: number; color?: string; fill?: string }
function Tip({ active, payload, label }: { active?: boolean; payload?: TipPayload[]; label?: string | number }) {
  if (!active || !payload?.length) return null;
  const title = label ?? payload[0]?.name;
  return (
    <div className="rounded-lg border border-mist bg-card px-3 py-2 text-xs shadow-lg">
      {title !== undefined && <div className="mb-1 font-semibold text-pine-900 dark:text-mint-50">{title}</div>}
      {payload.map((p, i) => (
        <div key={i} className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-pine-800/80 dark:text-mint-100/80">
            <span className="h-2 w-2 rounded-full" style={{ background: p.color ?? p.fill }} />
            {p.name}
          </span>
          <span className="font-medium tabular-nums text-pine-900 dark:text-mint-50">{etb(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-pine-800/80 dark:text-mint-100/80">
      {items.map((i) => (
        <span key={i.label} className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: i.color }} />{i.label}
        </span>
      ))}
    </div>
  );
}

function ChartCard({ title, sub, legend, detail, children, className = "" }: {
  title: string; sub?: string; legend?: { label: string; color: string }[]; detail?: string; children: ReactNode; className?: string;
}) {
  return (
    <Panel className={`p-4 sm:p-5 ${className}`}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-pine-900 dark:text-mint-50">{title}</h3>
          {sub && <p className="mt-0.5 text-xs text-pine-800/70 dark:text-mint-100/70">{sub}</p>}
        </div>
        {detail && (
          <Link to={detail} className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-mist bg-card px-2.5 py-1 text-xs font-medium text-pine-700 dark:text-mint-200 transition-colors hover:border-pine-300 hover:bg-pine-50">
            Details <ChevronRight className="h-3.5 w-3.5" />
          </Link>
        )}
      </div>
      {legend && <div className="mb-3"><Legend items={legend} /></div>}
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
          <span className="text-2xl font-semibold text-pine-900 dark:text-mint-50">{center}</span>
          <span className="text-[11px] text-pine-800/70 dark:text-mint-100/70">{centerSub}</span>
        </div>
      </div>
      <ul className="space-y-1.5 text-sm">
        {data.map((d) => (
          <li key={d.name} className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 text-pine-800/90 dark:text-mint-100/90">
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: d.color }} />{d.name}
            </span>
            <span className="tabular-nums text-pine-900 dark:text-mint-50">
              {etb(d.value)} <span className="text-xs text-pine-800/60 dark:text-mint-100/60">· {pct(d.value, total)}%</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const NoData = ({ text = "No data for this period." }: { text?: string }) => (
  <div className="flex h-[200px] items-center justify-center text-sm text-pine-800/60 dark:text-mint-100/60">{text}</div>
);

/* ---------------------------------------------------- reusable chart blocks */
const cursorFill = "rgba(44,101,76,0.06)";
const margin = { top: 6, right: 8, left: -8, bottom: 0 };

function FlowChart({ flow, hasFees, hasOut, h = 280 }: { flow: FlowRow[]; hasFees: boolean; hasOut: boolean; h?: number }) {
  return (
    <div style={{ height: h }}>
      <ResponsiveContainer>
        <ComposedChart data={flow} margin={margin}>
          <CartesianGrid stroke={C.grid} vertical={false} />
          <XAxis dataKey="label" {...axisProps} interval="preserveStartEnd" />
          <YAxis {...axisProps} tickFormatter={compact} width={48} />
          <Tooltip content={<Tip />} cursor={{ fill: cursorFill }} />
          {hasFees && <Bar dataKey="income" name="Collected" fill={C.pine} radius={[4, 4, 0, 0]} maxBarSize={26} />}
          {hasOut && <Bar dataKey="outflow" name="Spent" fill={C.rust} radius={[4, 4, 0, 0]} maxBarSize={26} />}
          {hasFees && hasOut && <Line dataKey="net" name="Net" stroke={C.steel} strokeWidth={2} dot={false} type="monotone" />}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

function StackedColumns({ data, keys, colors, h = 260 }: { data: Record<string, string | number>[]; keys: string[]; colors: string[]; h?: number }) {
  return (
    <div style={{ height: h }}>
      <ResponsiveContainer>
        <BarChart data={data} margin={margin}>
          <CartesianGrid stroke={C.grid} vertical={false} />
          <XAxis dataKey="name" {...axisProps} interval={0} />
          <YAxis {...axisProps} tickFormatter={compact} width={48} />
          <Tooltip content={<Tip />} cursor={{ fill: cursorFill }} />
          {keys.map((k, i) => <Bar key={k} dataKey={k} stackId="a" fill={colors[i]} radius={i === keys.length - 1 ? [4, 4, 0, 0] : 0} maxBarSize={30} />)}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function HBars({ data, keys, colors, labelWidth = 120 }: { data: Record<string, string | number>[]; keys: string[]; colors: string[]; labelWidth?: number }) {
  return (
    <div style={{ height: Math.max(190, data.length * 38) }}>
      <ResponsiveContainer>
        <BarChart data={data} layout="vertical" margin={{ top: 0, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid stroke={C.grid} horizontal={false} />
          <XAxis type="number" {...axisProps} tickFormatter={compact} />
          <YAxis type="category" dataKey="name" {...axisProps} width={labelWidth} />
          <Tooltip content={<Tip />} cursor={{ fill: cursorFill }} />
          {keys.map((k, i) => <Bar key={k} dataKey={k} stackId="a" fill={colors[i]} radius={i === keys.length - 1 ? [0, 4, 4, 0] : 0} maxBarSize={20} />)}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function AgingChart({ data, h = 260 }: { data: { name: string; value: number; color: string }[]; h?: number }) {
  return (
    <div style={{ height: h }}>
      <ResponsiveContainer>
        <BarChart data={data} margin={margin}>
          <CartesianGrid stroke={C.grid} vertical={false} />
          <XAxis dataKey="name" {...axisProps} interval={0} />
          <YAxis {...axisProps} tickFormatter={compact} width={48} />
          <Tooltip content={<Tip />} cursor={{ fill: cursorFill }} />
          <Bar dataKey="value" name="Owed" radius={[4, 4, 0, 0]} maxBarSize={46}>
            {data.map((a, i) => <Cell key={i} fill={a.color} />)}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/* ------------------------------------------------------------- data hook */
interface FlowRow { month: string; label: string; income: number; expenses: number; payroll: number; outflow: number; net: number }

function usePaymentData(from: string, to: string, enabled: boolean) {
  const yearId = useYearId();
  const valid = !!from && !!to && from <= to;
  const q = useQuery({
    queryKey: ["payment-analytics", yearId, from, to],
    queryFn: () => callRpc<Analytics>("get_payment_analytics", { p_year_id: yearId || undefined, p_from: from, p_to: to }),
    enabled: enabled && valid,
    staleTime: 60_000,
  });
  const d = q.data;
  const fees = d?.fees ?? null;
  const exps = d?.expenses ?? null;
  const pay = d?.payroll ?? null;

  const flow = useMemo<FlowRow[]>(() => {
    if (!valid) return [];
    const inc = new Map((fees?.monthly ?? []).map((r) => [r.month, n(r.school) + n(r.library)]));
    const ex = new Map((exps?.monthly ?? []).map((r) => [r.month, n(r.total)]));
    const pr = new Map((pay?.runs ?? []).filter((r) => r.status === "paid").map((r) => [r.period, n(r.net)]));
    return monthsBetween(from, to).map((m) => {
      const income = inc.get(m) ?? 0, expenses = ex.get(m) ?? 0, payroll = pr.get(m) ?? 0;
      return { month: m, label: monthLabel(m), income, expenses, payroll, outflow: expenses + payroll, net: income - expenses - payroll };
    });
  }, [valid, from, to, fees, exps, pay]);

  const income = n(fees?.totals.collected_in_range);
  const outflow = n(exps?.total) + n(pay?.paid_total);
  const hasOut = !!exps || !!pay;
  const rate = pct(n(fees?.totals.collected), n(fees?.totals.billed));

  const methodData = (fees?.by_method ?? []).map((m, i) => ({ name: methodName(m.method), value: n(m.total), count: m.count, color: DONUT[i % DONUT.length] }));
  const classData = (fees?.by_class ?? []).map((c) => ({ name: c.class, Billed: n(c.billed), Collected: n(c.collected), Outstanding: Math.max(n(c.billed) - n(c.collected), 0) }));
  const feeData = (fees?.by_fee ?? []).map((f) => ({ name: f.label.length > 22 ? `${f.label.slice(0, 21)}…` : f.label, full: f.label, Billed: n(f.billed), Collected: n(f.collected), Outstanding: Math.max(n(f.billed) - n(f.collected), 0) }));
  const agingData = fees ? [
    { name: "Not yet due", value: n(fees.aging.not_due), color: C.pineSoft },
    { name: "1–30 days late", value: n(fees.aging.d1_30), color: C.gold },
    { name: "31–60 days late", value: n(fees.aging.d31_60), color: "#d9793a" },
    { name: "Over 60 days", value: n(fees.aging.d60_plus), color: C.rust },
  ] : [];
  const catAll = (exps?.by_category ?? []).map((c) => ({ name: c.category, Spent: n(c.total), count: c.count }));
  const payData = (pay?.runs ?? []).map((r) => ({ name: monthLabel(r.period), Paid: r.status === "paid" ? n(r.net) : 0, Draft: r.status === "draft" ? n(r.net) : 0 }));
  const spendSplit = [
    ...(pay && n(pay.paid_total) > 0 ? [{ name: "Payroll", value: n(pay.paid_total), color: C.steel }] : []),
    ...catAll.slice(0, 4).map((c, i) => ({ name: c.name, value: c.Spent, color: [C.gold, C.rust, C.pine, C.pineSoft][i] })),
  ];
  return { valid, q, d, fees, exps, pay, flow, income, outflow, hasOut, net: income - outflow, rate, methodData, classData, feeData, agingData, catAll, payData, spendSplit };
}
type PaymentData = ReturnType<typeof usePaymentData>;

const validDate = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const rangeQs = (from: string, to: string) => `?from=${from}&to=${to}`;

/* ------------------------------------------------------------ dashboard page */
export function PaymentAnalysisPage() {
  const { db, currentUser } = useApp();
  const allowed = hasPermission(db, currentUser, "fees.view") || hasPermission(db, currentUser, "expenses.view") || hasPermission(db, currentUser, "payroll.manage");
  const [sp] = useSearchParams();
  const spFrom = validDate(sp.get("from")), spTo = validDate(sp.get("to"));

  const [preset, setPreset] = useState<Preset>(spFrom && spTo ? "custom" : "12m");
  const [from, setFrom] = useState(() => spFrom ?? rangeFor("12m").from);
  const [to, setTo] = useState(() => spTo ?? rangeFor("12m").to);
  const choose = (p: Preset) => {
    setPreset(p);
    if (p !== "custom") { const r = rangeFor(p); setFrom(r.from); setTo(r.to); }
  };

  const D = usePaymentData(from, to, allowed);
  const { toast } = useApp();
  const [pdfBusy, setPdfBusy] = useState(false);
  const { valid, q, d, fees, exps, pay, flow, income, outflow, hasOut, net, rate, methodData, classData, feeData, agingData, catAll, payData, spendSplit } = D;
  if (!allowed) return <AccessDenied required="fees.view, expenses.view or payroll.manage permission" />;

  const base = "/admin/payment-analysis";
  const qs = rangeQs(from, to);
  const link = (id: string) => `${base}/${id}${qs}`;
  const anyFlow = flow.some((r) => r.income || r.outflow);

  const exportOverviewPdf = async () => {
    const spec = ["cashflow", "collection", "expenses", "payroll"].map((id) => buildSpec(id, D)).find((x) => x);
    if (!spec) { toast("There is nothing to export for this period.", "warn"); return; }
    setPdfBusy(true);
    try { await saveSpecPdf(spec, db.settings, from, to, `payment-analysis-${from}-to-${to}.pdf`); }
    catch (e) { toast((e as Error).message || "Could not create the PDF.", "warn"); }
    finally { setPdfBusy(false); }
  };

  return (
    <div className="space-y-5">
      <PageHead kicker="Finance" title="Payment analysis" sub="Everything the school collects and spends, in one place: fees, library sales, expenses and payroll. Tap Details on any chart to go deeper.">
        <div className="flex flex-wrap items-center gap-2">
        <Btn variant="soft" onClick={exportOverviewPdf} busy={pdfBusy} disabled={!d}><FileDown className="h-4 w-4" /> PDF</Btn>
        <div className="inline-flex overflow-hidden rounded-lg border border-mist bg-card text-sm">
          {([["6m", "6 months"], ["12m", "12 months"], ["year", "This year"], ["custom", "Custom"]] as [Preset, string][]).map(([k, label]) => (
            <button key={k} onClick={() => choose(k)}
              className={`px-3 py-1.5 transition-colors ${preset === k ? "bg-pine-700 text-white" : "text-pine-800 dark:text-mint-100 hover:bg-pine-50"}`}>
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
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {fees && <Stat label="Collected" value={etb(income)} sub={`${fees.totals.payments_in_range} payments in period`} icon={<ArrowUpRight className="h-4 w-4" />} tone="pine" />}
            {hasOut && <Stat label="Spent" value={etb(outflow)} sub={pay ? `Payroll ${etb(pay.paid_total)} · Expenses ${etb(exps?.total)}` : `${exps?.count ?? 0} expenses`} icon={<ArrowDownRight className="h-4 w-4" />} tone="rust" />}
            {fees && hasOut && <Stat label="Net cash flow" value={`${net < 0 ? "−" : ""}${etb(Math.abs(net))}`} sub={net >= 0 ? "Surplus for the period" : "Spent more than collected"} icon={<Scale className="h-4 w-4" />} tone={net >= 0 ? "steel" : "gold"} />}
            {fees && <Stat label="Still owed" value={etb(fees.totals.outstanding)} sub={`${fees.students_with_balance} students with a balance`} icon={<Clock className="h-4 w-4" />} tone="gold" />}
          </div>

          {(fees || hasOut) && (
            <ChartCard title="Cash flow by month" sub="Money in versus money out. The line is what is left each month." detail={link("cashflow")}
              legend={[{ label: "Collected", color: C.pine }, ...(hasOut ? [{ label: "Spent", color: C.rust }, { label: "Net", color: C.steel }] : [])]}>
              {anyFlow ? <FlowChart flow={flow} hasFees={!!fees} hasOut={hasOut} /> : <NoData />}
            </ChartCard>
          )}

          {fees && (
            <>
              <SectionLabel icon={<Banknote className="h-4 w-4" />} text="Income" />
              <div className="grid gap-4 lg:grid-cols-2">
                <ChartCard title="Fee collection rate" sub="Share of everything billed this academic year that has been paid." detail={link("collection")}>
                  {n(fees.totals.billed) > 0 ? (
                    <Donut center={`${rate}%`} centerSub="collected"
                      data={[{ name: "Collected", value: n(fees.totals.collected), color: C.pine }, { name: "Outstanding", value: n(fees.totals.outstanding), color: C.gold }]} />
                  ) : <NoData text="No fees billed this year yet." />}
                </ChartCard>

                <ChartCard title="How people pay" sub="Payments received in the period, by method." detail={link("methods")}>
                  {methodData.length ? <Donut data={methodData} center={String(fees.totals.payments_in_range)} centerSub="payments" /> : <NoData />}
                </ChartCard>

                <ChartCard title="Collection by class" sub="Paid versus still owed, per class." detail={link("classes")} legend={[{ label: "Collected", color: C.pine }, { label: "Outstanding", color: C.gold }]}>
                  {classData.length ? <StackedColumns data={classData} keys={["Collected", "Outstanding"]} colors={[C.pine, C.gold]} /> : <NoData text="No enrolled students with fees yet." />}
                </ChartCard>

                <ChartCard title="Unpaid fees by age" sub="How long the outstanding balance has been overdue." detail={link("aging")}>
                  {n(fees.totals.outstanding) > 0 ? <AgingChart data={agingData} /> : <NoData text="Nothing outstanding. Every fee is paid." />}
                </ChartCard>
              </div>

              {feeData.length > 0 && (
                <ChartCard title="By fee type" sub="The largest school fees: collected versus still owed." detail={link("fee-types")} legend={[{ label: "Collected", color: C.pine }, { label: "Outstanding", color: C.gold }]}>
                  <HBars data={feeData} keys={["Collected", "Outstanding"]} colors={[C.pine, C.gold]} labelWidth={130} />
                </ChartCard>
              )}
            </>
          )}

          {hasOut && (
            <>
              <SectionLabel icon={<PiggyBank className="h-4 w-4" />} text="Spending" />
              <div className="grid gap-4 lg:grid-cols-2">
                {spendSplit.length > 0 && (
                  <ChartCard title="Where the money goes" sub="Paid payroll and the biggest expense categories." detail={link("spending")}>
                    <Donut data={spendSplit} center={compact(outflow)} centerSub="ETB spent" />
                  </ChartCard>
                )}
                {exps && (
                  <ChartCard title="Expenses by category" sub="Voided entries are left out." detail={link("expenses")}>
                    {catAll.length ? <HBars data={catAll.slice(0, 8)} keys={["Spent"]} colors={[C.rust]} labelWidth={110} /> : <NoData text="No expenses recorded in this period." />}
                  </ChartCard>
                )}
                {pay && (
                  <ChartCard title="Payroll by month" sub={`Net salaries. ${etb(pay.gross_paid)} gross, ${etb(pay.deductions_paid)} deducted.`} detail={link("payroll")}
                    legend={[{ label: "Paid", color: C.steel }, { label: "Draft", color: C.goldSoft }]}>
                    {payData.length ? <StackedColumns data={payData} keys={["Paid", "Draft"]} colors={[C.steel, C.goldSoft]} h={240} /> : <NoData text="No payroll runs in this period." />}
                  </ChartCard>
                )}
              </div>
            </>
          )}

          <p className="pb-2 text-center text-xs text-pine-800/60 dark:text-mint-100/60">
            Collections count payments by the date they were recorded. Fee totals, collection rate and ageing cover the whole current academic year. Spending uses the selected dates; payroll counts only runs marked paid.
          </p>
        </>
      )}
    </div>
  );
}

function SectionLabel({ icon, text }: { icon: ReactNode; text: string }) {
  return <div className="flex items-center gap-2 pt-2 text-xs font-semibold uppercase tracking-wider text-pine-800/70 dark:text-mint-100/70">{icon} {text}</div>;
}

/* ------------------------------------------------------------ detail pages */
type Fmt = "etb" | "pct" | "int" | "text";
interface Col { h: string; fmt?: Fmt }
type Tone = "pine" | "gold" | "rust" | "steel";
interface Spec {
  title: string; sub: string;
  stats: { label: string; value: string; sub?: string; tone?: Tone }[];
  chart: ReactNode;
  cols: Col[]; rows: (string | number)[][]; foot?: (string | number)[];
  link?: { to: string; label: string };
  extra?: ReactNode;
}
const cellText = (v: string | number, f?: Fmt) =>
  f === "etb" ? etb(v) : f === "pct" ? `${v}%` : f === "int" ? n(v).toLocaleString("en-US") : String(v);
const sum = <T,>(a: T[], f: (x: T) => number) => a.reduce((s, x) => s + f(x), 0);

/** Chart spec -> shared-look PDF (same table + totals the Details page shows). */
async function saveSpecPdf(spec: Spec, settings: Settings, from: string, to: string, fileName: string) {
  const left = (c: Col) => !c.fmt || c.fmt === "text";
  const accent = (t?: Tone) => (t === "rust" ? "rose" : t === "gold" ? "gold" : "pine") as "rose" | "gold" | "pine";
  await saveQuickPdf({
    settings, title: `Payment analysis — ${spec.title}`, subtitle: `Period: ${from} to ${to}`, fileName,
    cols: spec.cols.map((c, i) => ({ label: c.h, w: i === 0 ? 30 : 18, align: left(c) ? "left" : "right", bold: i === 0 })),
    rows: spec.rows.map((r) => r.map((v, i) => cellText(v, spec.cols[i].fmt))),
    foot: spec.foot?.map((v, i) => cellText(v, spec.cols[i].fmt)),
    stats: spec.stats.slice(0, 4).map((s) => ({ value: s.value, label: s.sub ? `${s.label} · ${s.sub}` : s.label, accent: accent(s.tone) })),
  });
}

function buildSpec(id: string, D: PaymentData): Spec | null | undefined {
  const { fees, exps, pay, flow, income, outflow, hasOut, net, rate, methodData, classData, agingData, catAll, payData, spendSplit } = D;
  const none = null; // section not available to this person
  switch (id) {
    case "cashflow": {
      if (!fees && !hasOut) return none;
      const best = [...flow].sort((a, b) => b.income - a.income)[0];
      return {
        title: "Cash flow by month", sub: "Month-by-month money in, money out and what is left.",
        stats: [
          ...(fees ? [{ label: "Collected", value: etb(income), tone: "pine" as Tone }] : []),
          ...(hasOut ? [{ label: "Spent", value: etb(outflow), tone: "rust" as Tone }] : []),
          ...(fees && hasOut ? [{ label: "Net", value: `${net < 0 ? "−" : ""}${etb(Math.abs(net))}`, tone: (net >= 0 ? "steel" : "gold") as Tone }] : []),
          ...(fees && best && best.income > 0 ? [{ label: "Best collection month", value: best.label, sub: etb(best.income), tone: "pine" as Tone }] : []),
        ],
        chart: <FlowChart flow={flow} hasFees={!!fees} hasOut={hasOut} h={360} />,
        cols: [{ h: "Month" }, { h: "Collected", fmt: "etb" }, { h: "Expenses", fmt: "etb" }, { h: "Payroll", fmt: "etb" }, { h: "Net", fmt: "etb" }],
        rows: flow.map((r) => [r.label, r.income, r.expenses, r.payroll, r.net]),
        foot: ["Total", sum(flow, (r) => r.income), sum(flow, (r) => r.expenses), sum(flow, (r) => r.payroll), sum(flow, (r) => r.net)],
      };
    }
    case "collection": {
      if (!fees) return none;
      const t = fees.totals;
      const row = (name: string, b: number, c: number) => [name, n(b), n(c), Math.max(n(b) - n(c), 0), pct(n(c), n(b))];
      return {
        title: "Fee collection rate", sub: "Everything billed this academic year, and how much of it has been paid.",
        stats: [
          { label: "Billed", value: etb(t.billed), tone: "steel" }, { label: "Collected", value: etb(t.collected), tone: "pine" },
          { label: "Outstanding", value: etb(t.outstanding), tone: "gold" }, { label: "Collection rate", value: `${rate}%`, tone: "pine" },
        ],
        chart: <Donut center={`${rate}%`} centerSub="collected" data={[{ name: "Collected", value: n(t.collected), color: C.pine }, { name: "Outstanding", value: n(t.outstanding), color: C.gold }]} />,
        cols: [{ h: "Source" }, { h: "Billed", fmt: "etb" }, { h: "Collected", fmt: "etb" }, { h: "Outstanding", fmt: "etb" }, { h: "Paid", fmt: "pct" }],
        rows: [row("School fees", t.school_billed, t.school_collected), row("Library", t.library_billed, t.library_collected)],
        foot: row("Total", t.billed, t.collected),
        link: { to: "/admin/fees", label: "Open Fees" },
      };
    }
    case "methods": {
      if (!fees) return none;
      const total = sum(methodData, (m) => m.value);
      const top = methodData[0];
      return {
        title: "How people pay", sub: "Payments received in the period, by payment method.",
        stats: [
          { label: "Received", value: etb(total), tone: "pine" }, { label: "Payments", value: String(fees.totals.payments_in_range), tone: "steel" },
          ...(top ? [{ label: "Most used", value: top.name, sub: `${pct(top.value, total)}% of money`, tone: "gold" as Tone }] : []),
        ],
        chart: <Donut data={methodData} center={String(fees.totals.payments_in_range)} centerSub="payments" />,
        cols: [{ h: "Method" }, { h: "Payments", fmt: "int" }, { h: "Amount", fmt: "etb" }, { h: "Share", fmt: "pct" }, { h: "Average payment", fmt: "etb" }],
        rows: methodData.map((m) => [m.name, m.count, m.value, pct(m.value, total), m.count ? Math.round(m.value / m.count) : 0]),
        foot: ["Total", sum(methodData, (m) => m.count), total, 100, fees.totals.payments_in_range ? Math.round(total / fees.totals.payments_in_range) : 0],
        link: { to: "/admin/fees", label: "Open Fees" },
      };
    }
    case "classes": {
      if (!fees) return none;
      const worst = [...classData].filter((c) => c.Billed > 0).sort((a, b) => pct(a.Collected, a.Billed) - pct(b.Collected, b.Billed))[0];
      const row = (c: { name: string; Billed: number; Collected: number; Outstanding: number }) => [c.name, c.Billed, c.Collected, c.Outstanding, pct(c.Collected, c.Billed)];
      const B = sum(classData, (c) => c.Billed), P = sum(classData, (c) => c.Collected);
      return {
        title: "Collection by class", sub: "Billed, paid and still owed for every class this academic year.",
        stats: [
          { label: "Billed", value: etb(B), tone: "steel" }, { label: "Collected", value: etb(P), tone: "pine" },
          ...(worst ? [{ label: "Slowest paying", value: worst.name, sub: `${pct(worst.Collected, worst.Billed)}% paid`, tone: "rust" as Tone }] : []),
        ],
        chart: <StackedColumns data={classData} keys={["Collected", "Outstanding"]} colors={[C.pine, C.gold]} h={340} />,
        cols: [{ h: "Class" }, { h: "Billed", fmt: "etb" }, { h: "Collected", fmt: "etb" }, { h: "Outstanding", fmt: "etb" }, { h: "Paid", fmt: "pct" }],
        rows: classData.map(row), foot: ["Total", B, P, Math.max(B - P, 0), pct(P, B)],
        link: { to: "/admin/fees", label: "Open Fees" },
      };
    }
    case "aging": {
      if (!fees) return none;
      const total = sum(agingData, (a) => a.value);
      return {
        title: "Unpaid fees by age", sub: "How long each unpaid balance has been overdue.",
        stats: [
          { label: "Total owed", value: etb(total), tone: "gold" }, { label: "Students with a balance", value: String(fees.students_with_balance), tone: "steel" },
          { label: "Over 60 days late", value: etb(fees.aging.d60_plus), sub: `${pct(n(fees.aging.d60_plus), total)}% of owed`, tone: "rust" },
        ],
        chart: <AgingChart data={agingData} h={340} />,
        cols: [{ h: "Age" }, { h: "Owed", fmt: "etb" }, { h: "Share", fmt: "pct" }],
        rows: agingData.map((a) => [a.name, a.value, pct(a.value, total)]), foot: ["Total", total, 100],
        link: { to: "/admin/fees", label: "Open Fees" },
      };
    }
    case "fee-types": {
      if (!fees) return none;
      const list = fees.by_fee;
      const B = sum(list, (f) => n(f.billed)), P = sum(list, (f) => n(f.collected));
      return {
        title: "By fee type", sub: "The largest school fees (library items are excluded).",
        stats: [{ label: "Billed", value: etb(B), tone: "steel" }, { label: "Collected", value: etb(P), tone: "pine" }, { label: "Paid", value: `${pct(P, B)}%`, tone: "gold" }],
        chart: <HBars data={D.feeData} keys={["Collected", "Outstanding"]} colors={[C.pine, C.gold]} labelWidth={150} />,
        cols: [{ h: "Fee" }, { h: "Billed", fmt: "etb" }, { h: "Collected", fmt: "etb" }, { h: "Outstanding", fmt: "etb" }, { h: "Paid", fmt: "pct" }],
        rows: list.map((f) => [f.label, n(f.billed), n(f.collected), Math.max(n(f.billed) - n(f.collected), 0), pct(n(f.collected), n(f.billed))]),
        foot: ["Total", B, P, Math.max(B - P, 0), pct(P, B)],
        link: { to: "/admin/fees", label: "Open Fees" },
      };
    }
    case "spending": {
      if (!hasOut) return none;
      const items = [
        ...(pay ? [{ name: "Payroll (paid)", total: n(pay.paid_total) }] : []),
        ...catAll.map((c) => ({ name: c.name, total: c.Spent })),
      ].filter((i) => i.total > 0);
      return {
        title: "Where the money goes", sub: "All spending in the period: paid payroll plus every expense category.",
        stats: [
          { label: "Total spent", value: etb(outflow), tone: "rust" },
          ...(pay ? [{ label: "Payroll", value: etb(pay.paid_total), sub: `${pct(n(pay.paid_total), outflow)}% of spending`, tone: "steel" as Tone }] : []),
          ...(exps ? [{ label: "Expenses", value: etb(exps.total), sub: `${exps.count} entries`, tone: "gold" as Tone }] : []),
        ],
        chart: <Donut data={spendSplit} center={compact(outflow)} centerSub="ETB spent" />,
        cols: [{ h: "Item" }, { h: "Amount", fmt: "etb" }, { h: "Share", fmt: "pct" }],
        rows: items.map((i) => [i.name, i.total, pct(i.total, outflow)]), foot: ["Total", outflow, 100],
      };
    }
    case "expenses": {
      if (!exps) return none;
      const top = catAll[0];
      return {
        title: "Expenses by category", sub: "Every category in the period, with the individual entries below. Voided entries are left out.",
        stats: [
          { label: "Total", value: etb(exps.total), tone: "rust" }, { label: "Entries", value: String(exps.count), tone: "steel" },
          { label: "Average entry", value: etb(exps.count ? exps.total / exps.count : 0), tone: "gold" },
          ...(top ? [{ label: "Biggest category", value: top.name, sub: `${pct(top.Spent, n(exps.total))}% of expenses`, tone: "rust" as Tone }] : []),
        ],
        chart: <HBars data={catAll} keys={["Spent"]} colors={[C.rust]} labelWidth={130} />,
        cols: [{ h: "Category" }, { h: "Entries", fmt: "int" }, { h: "Amount", fmt: "etb" }, { h: "Share", fmt: "pct" }],
        rows: catAll.map((c) => [c.name, c.count, c.Spent, pct(c.Spent, n(exps.total))]), foot: ["Total", n(exps.count), n(exps.total), 100],
        link: { to: "/admin/expenses", label: "Open Expenses" },
        extra: <ExpenseEntries from={D.d?.from ?? ""} to={D.d?.to ?? ""} />,
      };
    }
    case "payroll": {
      if (!pay) return none;
      const paid = pay.runs.filter((r) => r.status === "paid");
      return {
        title: "Payroll by month", sub: "Every payroll run in the period. Only runs marked paid count as spending.",
        stats: [
          { label: "Net paid", value: etb(pay.paid_total), tone: "steel" }, { label: "Draft (not paid yet)", value: etb(pay.draft_total), tone: "gold" },
          { label: "Gross paid", value: etb(pay.gross_paid), tone: "pine" }, { label: "Deductions", value: etb(pay.deductions_paid), tone: "rust" },
        ],
        chart: <StackedColumns data={payData} keys={["Paid", "Draft"]} colors={[C.steel, C.goldSoft]} h={340} />,
        cols: [{ h: "Month" }, { h: "Status" }, { h: "Staff", fmt: "int" }, { h: "Gross", fmt: "etb" }, { h: "Deductions", fmt: "etb" }, { h: "Net", fmt: "etb" }],
        rows: pay.runs.map((r) => [monthLabel(r.period), r.status === "paid" ? "Paid" : "Draft", n(r.staff), n(r.gross), n(r.deductions), n(r.net)]),
        foot: ["Paid total", "", "", sum(paid, (r) => n(r.gross)), sum(paid, (r) => n(r.deductions)), sum(paid, (r) => n(r.net))],
        link: { to: "/admin/payroll", label: "Open Payroll" },
      };
    }
    default: return undefined;
  }
}

/* the individual expense entries behind the category totals */
interface ExpenseLine { id: string; expense_date: string; category: string; description: string; amount: number; payee: string | null; payment_method: string }
function ExpenseEntries({ from, to }: { from: string; to: string }) {
  const LIMIT = 200;
  const q = useQuery({
    queryKey: ["payment-analytics-expenses", from, to],
    queryFn: () => callRpc<ExpenseLine[]>("get_expenses", { p_from: from, p_to: to, p_include_void: false, p_limit: LIMIT, p_offset: 0 }),
    enabled: !!from && !!to,
    staleTime: 60_000,
  });
  const rows = q.data ?? [];
  return (
    <Panel className="overflow-hidden">
      <div className="border-b border-mist px-4 py-3 sm:px-5">
        <h3 className="text-sm font-semibold text-pine-900 dark:text-mint-50">Expense entries</h3>
        <p className="mt-0.5 text-xs text-pine-800/70 dark:text-mint-100/70">{q.isLoading ? "Loading…" : rows.length === LIMIT ? `Showing the latest ${LIMIT}. Open Expenses to see all.` : `${rows.length} entries in this period`}</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px]">
          <thead className="bg-pine-50/60"><tr>
            {["Date", "Category", "Description", "Paid to", "Method", "Amount"].map((h, i) => <th key={h} className={`${thCls()} ${i === 5 ? "text-right" : ""}`}>{h}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-mist">
            {rows.map((r) => (
              <tr key={r.id}>
                <td className={`${tdCls()} whitespace-nowrap`}>{r.expense_date}</td><td className={tdCls()}>{r.category}</td>
                <td className={tdCls()}>{r.description}</td><td className={tdCls()}>{r.payee ?? "—"}</td><td className={tdCls()}>{r.payment_method}</td>
                <td className={`${tdCls()} text-right tabular-nums`}>{etb(r.amount)}</td>
              </tr>
            ))}
            {!q.isLoading && rows.length === 0 && <tr><td colSpan={6} className="px-3 py-8 text-center text-sm text-pine-800/60 dark:text-mint-100/60">No expenses in this period.</td></tr>}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

export function PaymentDetailPage() {
  const { db, currentUser, toast } = useApp();
  const { chart = "" } = useParams();
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const [exporting, setExporting] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const allowed = hasPermission(db, currentUser, "fees.view") || hasPermission(db, currentUser, "expenses.view") || hasPermission(db, currentUser, "payroll.manage");
  const def = rangeFor("12m");
  const from = validDate(sp.get("from")) ?? def.from;
  const to = validDate(sp.get("to")) ?? def.to;
  const D = usePaymentData(from, to, allowed);
  if (!allowed) return <AccessDenied required="fees.view, expenses.view or payroll.manage permission" />;

  const back = `/admin/payment-analysis${rangeQs(from, to)}`;
  const spec = D.d ? buildSpec(chart, D) : undefined;

  const exportXlsx = async () => {
    if (!spec) return;
    setExporting(true);
    try {
      const blob = await buildXlsx([{
        name: spec.title.slice(0, 30), header: spec.cols.map((c) => c.h),
        rows: [...spec.rows, ...(spec.foot ? [spec.foot] : [])],
      }]);
      downloadBlob(`${chart}-${from}-to-${to}.xlsx`, blob);
    } catch (e) {
      toast?.((e as Error).message || "Export failed");
    } finally { setExporting(false); }
  };

  const exportPdf = async () => {
    if (!spec) return;
    setPdfBusy(true);
    try { await saveSpecPdf(spec, db.settings, from, to, `${chart}-${from}-to-${to}.pdf`); }
    catch (e) { toast?.((e as Error).message || "Export failed"); }
    finally { setPdfBusy(false); }
  };

  return (
    <div className="space-y-5">
      <button onClick={() => nav(back)} className="inline-flex items-center gap-1.5 text-sm font-medium text-pine-700 dark:text-mint-200 hover:text-pine-900 dark:hover:text-mint-50">
        <ArrowLeft className="h-4 w-4" /> Payment analysis
      </button>

      {D.q.isLoading && <div className="h-40 animate-pulse rounded-xl border border-mist bg-pine-50/60" />}
      {D.q.isError && <EmptyState icon={<Scale className="h-5 w-5" />} title="Could not load this chart" body={(D.q.error as Error)?.message ?? "Please try again."} />}
      {D.d && spec === undefined && <EmptyState icon={<Scale className="h-5 w-5" />} title="Chart not found" body="This chart does not exist. Go back to Payment analysis and pick one." />}
      {D.d && spec === null && <AccessDenied required="the permission for this part of the finances" />}

      {spec && (
        <>
          <PageHead kicker="Payment analysis" title={spec.title} sub={`${spec.sub} Period: ${from} to ${to}.`}>
            <div className="flex flex-wrap gap-2">
              {spec.link && <Btn variant="ghost" onClick={() => nav(spec.link!.to)}><ExternalLink className="h-4 w-4" /> {spec.link.label}</Btn>}
              <Btn variant="soft" onClick={exportXlsx} busy={exporting}><Download className="h-4 w-4" /> Export</Btn>
              <Btn variant="soft" onClick={exportPdf} busy={pdfBusy}><FileDown className="h-4 w-4" /> PDF</Btn>
            </div>
          </PageHead>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {spec.stats.map((s) => <Stat key={s.label} label={s.label} value={s.value} sub={s.sub} tone={s.tone ?? "pine"} />)}
          </div>

          <Panel className="p-4 sm:p-5">{spec.chart}</Panel>

          <Panel className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px]">
                <thead className="bg-pine-50/60"><tr>
                  {spec.cols.map((c, i) => <th key={i} className={`${thCls()} ${c.fmt && c.fmt !== "text" ? "text-right" : ""}`}>{c.h}</th>)}
                </tr></thead>
                <tbody className="divide-y divide-mist">
                  {spec.rows.map((r, ri) => (
                    <tr key={ri}>{r.map((v, ci) => <td key={ci} className={`${tdCls()} ${spec.cols[ci].fmt && spec.cols[ci].fmt !== "text" ? "text-right tabular-nums" : ""}`}>{cellText(v, spec.cols[ci].fmt)}</td>)}</tr>
                  ))}
                  {spec.rows.length === 0 && <tr><td colSpan={spec.cols.length} className="px-3 py-8 text-center text-sm text-pine-800/60 dark:text-mint-100/60">No data for this period.</td></tr>}
                </tbody>
                {spec.foot && spec.rows.length > 0 && (
                  <tfoot className="border-t-2 border-mist bg-pine-50/60 font-semibold">
                    <tr>{spec.foot.map((v, ci) => <td key={ci} className={`${tdCls()} ${spec.cols[ci].fmt && spec.cols[ci].fmt !== "text" ? "text-right tabular-nums" : ""}`}>{cellText(v, spec.cols[ci].fmt)}</td>)}</tr>
                  </tfoot>
                )}
              </table>
            </div>
          </Panel>

          {spec.extra}
        </>
      )}
    </div>
  );
}
