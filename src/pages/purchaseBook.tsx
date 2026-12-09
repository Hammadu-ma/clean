import { useEffect, useMemo, useState } from "react";
import { getLang } from "../lib/i18n";
import { formatCalendarDate } from "../lib/calendar";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Ban, ChevronLeft, ChevronRight, ClipboardList, Eye, FileDown, FileSpreadsheet, Pencil, Plus, Printer,
  Receipt, Search, TrendingUp, User, Wallet, X,
} from "lucide-react";
import { useApp } from "../store";
import { hasPermission } from "../rbac";
import { callRpc } from "../lib/http";
import { loadSchoolLogo, type PdfLogo } from "../lib/pdfLogo";
import { printPdf } from "../lib/printPdf";
import { buildPurchaseBookXlsx } from "../lib/purchaseBookXlsx";
import { downloadBlob } from "../lib/tabular";
import { amountInWords, buildSlipPdf, MAX_SLIP_LINES, renderSlipPreview, type SlipData } from "../lib/purchaseSlipPdf";
import { Btn, Chip, EmptyState, Field, Modal, PageHead, Panel, Select, SkeletonRows, Stat, TextInput, tdCls, thCls } from "../ui";
import { AccessDenied } from "./Auth";

/* ------------------------------------------------------------------ types */
interface SlipRow {
  id: string; slip_no: string; slip_date: string; requester_name: string; buyer_name: string | null; notes: string | null;
  item_count: number; total_qty: number; total_additional: number | null; total_amount: number; voided: boolean; void_reason: string | null;
  account_name: string | null; account_no: string | null; payment_status: string; source?: string;
  recorded_by: string | null; created_at: string;
  lines: { material: string; qty: number; unit_price: number; additional?: number; line_total: number; paid?: number }[];
}
interface Summary {
  month_count: number; month_amount: number; year_count: number; year_amount: number;
  year_additional: number; year_loan_amount: number; year_loan_count: number; year_voided: number; top_requester?: string; top_requester_amount?: number;
}
type PrintMode = "single" | "sheet";
type Range = "all" | "month" | "year" | "custom";

/* ---------------------------------------------------------------- helpers */
const n = (v: unknown) => Number(v ?? 0) || 0;
const r2 = (v: number) => Math.round(v * 100) / 100;
const num = (v: unknown) => n(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (v: unknown) => `${num(v)} ETB`;
const todayStr = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10); // Ethiopia is UTC+3
const fmtDate = (d: string) => {
  const [y, m, day] = d.split("-").map(Number);
  return formatCalendarDate(new Date(y, m - 1, day), { day: true, month: "short", year: true }, getLang());
};
const fmtStamp = (iso: string) => `${formatCalendarDate(new Date(iso), { day: true, month: "short", year: true }, getLang())}, ${new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?";
const PAGE_SIZE = 30;
const PAY_OPTIONS = [
  { id: "cash_paid", label: "Cash Paid", tone: "pine" },
  { id: "bank_transfer", label: "Bank Transfer", tone: "steel" },
  { id: "loan", label: "Loan", tone: "gold" },
] as const;
const payLabel = (id: string) => PAY_OPTIONS.find((p) => p.id === id)?.label ?? "Cash Paid";
const payTone = (id: string) => PAY_OPTIONS.find((p) => p.id === id)?.tone ?? "pine";
const MODE_KEY = "purchaseBook.printMode";

function rangeDates(r: Range, from: string, to: string): { from?: string; to?: string } {
  const t = todayStr();
  if (r === "month") return { from: `${t.slice(0, 7)}-01`, to: t };
  if (r === "year") return { from: `${t.slice(0, 4)}-01-01`, to: t };
  if (r === "custom") return { from: from || undefined, to: to || undefined };
  return {};
}

function useDebounced<T>(value: T, ms = 350) {
  const [v, setV] = useState(value);
  useEffect(() => { const id = setTimeout(() => setV(value), ms); return () => clearTimeout(id); }, [value, ms]);
  return v;
}

function useLogo() {
  const { db } = useApp();
  return useQuery({ queryKey: ["school-logo-pdf", db.settings.activeLogoKey ?? ""], queryFn: () => loadSchoolLogo(db.settings), staleTime: Infinity });
}

function useSlipPrinter() {
  const { db, toast } = useApp();
  return async (data: SlipData, mode: PrintMode) => {
    try {
      const logo = await loadSchoolLogo(db.settings);
      const doc = await buildSlipPdf(data, { schoolName: db.settings.schoolName, logo }, mode);
      printPdf(doc, `${data.slipNo || "purchase-slip"}.pdf`);
    } catch (e) {
      toast((e as Error).message || "Could not prepare the slip for printing.", "warn");
    }
  };
}

/** Live picture of the printed slip. */
function SlipPreview({ data, className = "" }: { data: SlipData; className?: string }) {
  const { db } = useApp();
  const logo = useLogo();
  const key = JSON.stringify(data);
  const dkey = useDebounced(key, 300);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (logo.isLoading) return;
    let live = true;
    renderSlipPreview(JSON.parse(dkey), { schoolName: db.settings.schoolName, logo: (logo.data as PdfLogo | null) ?? null })
      .then((u) => { if (live) setSrc(u); })
      .catch(() => { /* preview is optional */ });
    return () => { live = false; };
  }, [dkey, logo.isLoading, logo.data, db.settings.schoolName]);
  return (
    <div className={`overflow-hidden rounded-lg border border-mist bg-white shadow-[0_8px_24px_-12px_rgba(13,33,26,0.35)] ${className}`}>
      {src ? <img src={src} alt="Slip preview" className="block w-full" /> : <div className="aspect-[210/148.5] w-full animate-pulse bg-paper" />}
    </div>
  );
}

const toSlipData = (r: SlipRow): SlipData => ({
  slipNo: r.slip_no, date: r.slip_date, requester: r.requester_name, buyer: r.buyer_name ?? "", notes: r.notes ?? "",
  accountName: r.account_name ?? "", accountNo: r.account_no ?? "", paymentStatus: payLabel(r.payment_status),
  lines: r.lines.map((l) => ({ material: l.material, qty: n(l.qty), unit_price: n(l.unit_price), additional: n(l.additional), line_total: n(l.line_total), paid: l.paid == null ? undefined : n(l.paid) })),
});

/* ------------------------------------------------------------------- page */
export function PurchaseBookPage() {
  const { db, currentUser, toast } = useApp();
  const canView = hasPermission(db, currentUser, "purchase_books.view");
  const canManage = hasPermission(db, currentUser, "purchase_books.manage");
  const print = useSlipPrinter();

  const [search, setSearch] = useState("");
  const [range, setRange] = useState<Range>("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [showVoid, setShowVoid] = useState(false);
  const [mode, setModeState] = useState<PrintMode>(() => { try { return (localStorage.getItem(MODE_KEY) as PrintMode) || "single"; } catch { return "single"; } });
  const setMode = (m: PrintMode) => { setModeState(m); try { localStorage.setItem(MODE_KEY, m); } catch { /* ignore */ } };
  const [page, setPage] = useState(0);
  const [viewing, setViewing] = useState<SlipRow | null>(null);
  const [voiding, setVoiding] = useState<SlipRow | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);

  const dsearch = useDebounced(search.trim());
  const dates = rangeDates(range, from, to);
  useEffect(() => { setPage(0); }, [dsearch, showVoid, range, from, to]);

  const params = { p_search: dsearch || undefined, p_include_void: showVoid, p_from: dates.from, p_to: dates.to };
  const list = useQuery({
    queryKey: ["purchase-book", params, page],
    queryFn: () => callRpc<SlipRow[]>("get_purchase_books", { ...params, p_limit: PAGE_SIZE, p_offset: page * PAGE_SIZE }),
    placeholderData: (prev) => prev,
    enabled: canView,
  });
  const settings = useQuery({
    queryKey: ["purchase-book", "settings"],
    queryFn: () => callRpc<{ group_days: number }>("get_purchase_book_settings", {}),
    enabled: canView,
  });
  const qc = useQueryClient();
  const saveGroup = useMutation({
    mutationFn: (d: number) => callRpc("set_purchase_book_settings", { p_group_days: d }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["purchase-book", "settings"] }); toast("Grouping updated. It applies to new sales."); },
    onError: (e) => toast((e as Error).message),
  });
  const summary = useQuery({
    queryKey: ["purchase-book", "summary"],
    queryFn: () => callRpc<Summary>("get_purchase_book_summary", {}),
    enabled: canView,
  });

  if (!canView) {
    return <AccessDenied required="purchase_books.view" reason="Your role doesn't include this permission. Ask an administrator to grant it in Roles & permissions." />;
  }

  const rows = list.data ?? [];
  const s = summary.data;
  const filtered = !!dsearch || range !== "all" || showVoid;
  const pageTotal = rows.filter((r) => !r.voided).reduce((a, r) => a + n(r.total_amount), 0);

  /* Exports every slip that matches the current filters, not just the visible page. */
  const fetchAllSlips = async () => {
    const all: SlipRow[] = [];
    for (let off = 0; off < 20_000; off += 100) {
      const chunk = await callRpc<SlipRow[]>("get_purchase_books", { ...params, p_limit: 100, p_offset: off });
      all.push(...chunk);
      if (chunk.length < 100) break;
    }
    return all;
  };
  const exportXlsx = async () => {
    setExporting(true);
    try {
      const all = await fetchAllSlips();
      if (all.length === 0) { toast("There are no slips to export.", "warn"); return; }
      const blob = await buildPurchaseBookXlsx(all.map((r) => ({ ...r, lines: r.lines.map((l) => ({ ...l, qty: n(l.qty), unit_price: n(l.unit_price), additional: n(l.additional), line_total: n(l.line_total) })) })), db.settings.schoolName);
      downloadBlob(`purchase-book-${todayStr()}.xlsx`, blob);
    } catch (e) {
      toast((e as Error).message, "warn");
    } finally {
      setExporting(false);
    }
  };
  const exportPdf = async () => {
    setExportingPdf(true);
    try {
      const all = await fetchAllSlips();
      if (all.length === 0) { toast("There are no slips to export.", "warn"); return; }
      const [{ buildTablePdf }, { loadSchoolLogo }, { linePaid }] = await Promise.all([import("../lib/tablePdf"), import("../lib/pdfLogo"), import("../lib/purchaseSlipPdf")]);
      const calc = (r: SlipRow) => {
        const loan = /loan/i.test(r.payment_status);
        const total = r2(r.lines.reduce((a, l) => a + n(l.line_total), 0)) || n(r.total_amount);
        const paid = r2(r.lines.reduce((a, l) => a + linePaid({ material: l.material, qty: n(l.qty), unit_price: n(l.unit_price), additional: n(l.additional), line_total: n(l.line_total), paid: l.paid == null ? undefined : n(l.paid) }, loan), 0));
        return { total, paid, left: r2(Math.max(0, total - paid)) };
      };
      const live = all.filter((r) => !r.voided);
      const sums = live.reduce((a, r) => { const c = calc(r); return { total: a.total + c.total, paid: a.paid + c.paid, left: a.left + c.left }; }, { total: 0, paid: 0, left: 0 });
      const scope = [range === "all" ? "All time" : range === "month" ? "This month" : range === "year" ? "This year" : `${from ? fmtDate(from) : "start"} – ${to ? fmtDate(to) : "today"}`, dsearch ? `Search "${dsearch}"` : "", showVoid ? "Including voided" : ""].filter(Boolean).join("  |  ");
      const { doc } = await buildTablePdf(
        [
          { key: "slip", label: "Slip", w: 16, align: "left", bold: true, subKey: "date" },
          { key: "who", label: "Requester", w: 26, align: "left", subKey: "buyer" },
          { key: "items", label: "Book", w: 52, align: "left", wrap: 2 },
          { key: "qty", label: "Qty", w: 9, align: "center" },
          { key: "status", label: "Payment", w: 16, align: "center" },
          { key: "total", label: "Total (ETB)", w: 19, align: "right", bold: true },
          { key: "paid", label: "Paid", w: 17, align: "right" },
          { key: "left", label: "Remaining", w: 17, align: "right" },
        ],
        all.map((r) => {
          const c = calc(r);
          const mats = r.lines.map((l) => `${l.material} ×${n(l.qty).toLocaleString("en-US", { maximumFractionDigits: 2 })}`).join(", ");
          return {
            slip: r.slip_no, date: fmtDate(r.slip_date), who: r.requester_name, buyer: r.buyer_name ? `Bought by ${r.buyer_name}` : "",
            items: mats || "—", qty: String(n(r.total_qty)), status: r.voided ? "VOID" : payLabel(r.payment_status),
            total: r.voided ? "—" : num(c.total), paid: r.voided ? "—" : num(c.paid), left: r.voided ? "—" : c.left > 0 ? num(c.left) : "–",
          };
        }),
        {
          stats: [
            { value: String(live.length), label: "Slips", accent: "gold" },
            { value: num(sums.total), label: "Total (ETB)", accent: "pine" },
            { value: num(sums.paid), label: "Paid (ETB)", accent: "pine" },
            { value: num(sums.left), label: "Remaining (ETB)", accent: "rose" },
          ],
          totalRow: { slip: "TOTAL", date: "", who: "", buyer: "", items: `${live.length} slip${live.length === 1 ? "" : "s"}${all.length > live.length ? ` (${all.length - live.length} voided, not counted)` : ""}`, qty: String(live.reduce((a, r) => a + n(r.total_qty), 0)), status: "", total: num(sums.total), paid: num(sums.paid), left: num(sums.left) },
          meta: {
            schoolName: db.settings.schoolName ?? "", motto: db.settings.motto ?? "", logo: await loadSchoolLogo(db.settings),
            title: "Purchase Book", subtitle: scope, generatedText: fmtDate(todayStr()), pageLabel: "Page", generatedLabel: "Generated", orientation: "landscape",
          },
        },
      );
      doc.save(`purchase-book-${todayStr()}.pdf`);
    } catch (e) {
      toast((e as Error).message, "warn");
    } finally {
      setExportingPdf(false);
    }
  };

  const ranges: { id: Range; label: string }[] = [
    { id: "all", label: "All time" }, { id: "month", label: "This month" }, { id: "year", label: "This year" }, { id: "custom", label: "Custom" },
  ];

  return (
    <div className="space-y-4">
      <PageHead kicker="Finance" title="Purchase book" sub="Record purchases with their payment status (Cash Paid, Bank Transfer or Loan), print a signed copy and hand it to the storekeeper for audit.">
        <Btn variant="soft" onClick={exportXlsx} busy={exporting}><FileSpreadsheet className="h-4 w-4" /> Export Excel</Btn>
        <Btn variant="soft" onClick={exportPdf} busy={exportingPdf}><FileDown className="h-4 w-4" /> Export PDF</Btn>
      </PageHead>

      {/* summary */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 sm:gap-3 xl:grid-cols-4">
        <Stat relaxed icon={<Wallet className="h-5 w-5" />} label="This month" sub={s ? `${s.month_count} slip${n(s.month_count) === 1 ? "" : "s"}` : undefined} value={s ? money(s.month_amount) : "—"} delay={0} />
        <Stat relaxed icon={<TrendingUp className="h-5 w-5" />} tone="gold" label="This year" sub={s ? `${s.year_count} slip${n(s.year_count) === 1 ? "" : "s"}` : undefined} value={s ? money(s.year_amount) : "—"} delay={40} />
        <Stat relaxed icon={<Receipt className="h-5 w-5" />} tone="steel" label="On loan" sub={s ? `${n(s.year_loan_count)} this year` : "this year"} value={s ? money(s.year_loan_amount) : "—"} delay={80} />
        <Stat relaxed icon={<User className="h-5 w-5" />} tone="rust" label="Top requester" sub={s?.top_requester ? `${money(s.top_requester_amount)} this year` : "this year"} value={s?.top_requester ?? "—"} delay={120} />
      </div>

      {/* filters */}
      <Panel className="p-3 sm:p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
            <TextInput className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by slip number, requester or buyer" maxLength={100} />
          </div>
          <div className="flex shrink-0 items-center gap-1 overflow-x-auto rounded-lg border border-mist bg-paper p-1" role="tablist" aria-label="Date range">
            {ranges.map((r) => (
              <button key={r.id} type="button" role="tab" aria-selected={range === r.id} onClick={() => setRange(r.id)}
                className={`cursor-pointer whitespace-nowrap rounded-md px-3 py-1.5 text-[12.5px] font-semibold transition-colors ${range === r.id ? "bg-card text-pine-800 dark:text-mint-100 shadow-sm" : "text-soft hover:text-ink"}`}>
                {r.label}
              </button>
            ))}
          </div>
          <div className="shrink-0 lg:w-52">
            <Select value={mode} onChange={(e) => setMode(e.target.value as PrintMode)} title="Print layout">
              <option value="single">Print: one slip (A5)</option>
              <option value="sheet">Print: 2 slips per A4</option>
            </Select>
          </div>
        </div>
        {range === "custom" && (
          <div className="anim-rise mt-3 grid grid-cols-2 gap-3 sm:max-w-md">
            <Field label="From"><TextInput type="date" value={from} max={to || todayStr()} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="To"><TextInput type="date" value={to} min={from || undefined} max={todayStr()} onChange={(e) => setTo(e.target.value)} /></Field>
          </div>
        )}
        {settings.data && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[12.5px] text-soft">
            <span>Group one person's purchases onto one slip:</span>
            <Select className="w-44" value={settings.data.group_days} disabled={!canManage || saveGroup.isPending}
              onChange={(e) => saveGroup.mutate(Number(e.target.value))} title="Grouping window">
              <option value={0}>Off (one slip per sale)</option>
              <option value={1}>Same day</option>
              {[2, 3, 7, 14, 30].map((d) => <option key={d} value={d}>Within {d} days</option>)}
            </Select>
          </div>
        )}
        <label className="mt-3 flex w-fit cursor-pointer items-center gap-2 text-[12.5px] text-soft">
          <input type="checkbox" className="h-4 w-4 accent-pine-700" checked={showVoid} onChange={(e) => setShowVoid(e.target.checked)} /> Include voided slips
        </label>
      </Panel>

      {/* list */}
      <Panel className="overflow-hidden">
        {list.isLoading ? (
          <table className="w-full"><tbody><SkeletonRows rows={6} cols={5} /></tbody></table>
        ) : list.isError ? (
          <p className="p-4 text-sm text-rust-700 dark:text-ember-300">{(list.error as Error).message}</p>
        ) : rows.length === 0 ? (
          <EmptyState icon={<ClipboardList className="h-5 w-5" />}
            title={filtered ? "No slips match" : "No purchase slips yet"}
            body={filtered ? "Try another search or date range." : canManage ? "Slips appear here automatically when a book is sold in the Library." : "Slips will appear here once they are issued."}/>
        ) : (
          <>
            {/* desktop */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[820px]">
                <thead className="bg-paper/70">
                  <tr>
                    <th className={thCls()}>Slip</th><th className={thCls()}>Requested by</th>
                    <th className={thCls()}>Books</th><th className={`${thCls()} text-right`}>Amount</th><th className={thCls()} />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} onClick={() => setViewing(r)} className={`group cursor-pointer border-t border-mist transition-colors hover:bg-pine-50/60 ${r.voided ? "opacity-60" : ""}`}>
                      <td className={`${tdCls()} whitespace-nowrap`}>
                        <div className="font-mono text-[12.5px] font-semibold text-pine-800 dark:text-mint-100">{r.slip_no}</div>
                        {r.source === "library" && <div className="mt-0.5"><Chip tone="steel">Library sale</Chip></div>}
                        <div className="text-[11.5px] text-soft">{fmtDate(r.slip_date)}</div>
                      </td>
                      <td className={tdCls()}>
                        <div className="flex items-center gap-2.5">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-pine-100 text-[11px] font-bold text-pine-800 dark:text-mint-100">{initials(r.requester_name)}</span>
                          <div className="min-w-0">
                            <div className="truncate font-semibold">{r.requester_name}</div>
                            <div className="truncate text-[11.5px] text-soft">{r.buyer_name ? `Bought by ${r.buyer_name}` : r.recorded_by ? `Saved by ${r.recorded_by}` : ""}</div>
                          </div>
                        </div>
                      </td>
                      <td className={tdCls()}>
                        <div className="flex max-w-[320px] flex-wrap gap-1">
                          {r.lines.slice(0, 3).map((l, i) => <Chip key={i} tone="gray" className="max-w-[150px]"><span className="truncate">{l.material}</span></Chip>)}
                          {r.lines.length > 3 && <Chip tone="pine">+{r.lines.length - 3}</Chip>}
                        </div>
                        {r.voided && <div className="mt-1 text-[11.5px] text-rust-700 dark:text-ember-300">Voided: {r.void_reason}</div>}
                      </td>
                      <td className={`${tdCls()} whitespace-nowrap text-right`}>
                        <div className={`font-display text-[15px] font-bold tabular-nums ${r.voided ? "line-through" : "text-ink"}`}>{money(r.total_amount)}</div>
                        {n(r.total_additional) > 0 && <div className="text-[11px] text-soft">incl. {money(r.total_additional)} additional</div>}
                        <div className="mt-1"><Chip tone={payTone(r.payment_status)}>{payLabel(r.payment_status)}</Chip></div>
                      </td>
                      <td className={`${tdCls()} whitespace-nowrap text-right`} onClick={(e) => e.stopPropagation()}>
                        {r.voided ? <Chip tone="rust">Voided</Chip> : (
                          <div className="flex justify-end gap-1">
                            <Btn size="sm" variant="ghost" onClick={() => setViewing(r)} title="View slip"><Eye className="h-3.5 w-3.5" /></Btn>
                            <Btn size="sm" variant="soft" onClick={() => print(toSlipData(r), mode)}><Printer className="h-3.5 w-3.5" /> Print</Btn>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* mobile */}
            <ul className="divide-y divide-mist md:hidden">
              {rows.map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => setViewing(r)} className={`flex w-full cursor-pointer items-start gap-3 px-4 py-3.5 text-left transition-colors active:bg-pine-50 ${r.voided ? "opacity-60" : ""}`}>
                    <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-pine-100 text-[11.5px] font-bold text-pine-800 dark:text-mint-100">{initials(r.requester_name)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="truncate font-semibold">{r.requester_name}</span>
                        <span className={`shrink-0 font-display text-[14px] font-bold tabular-nums ${r.voided ? "line-through" : ""}`}>{money(r.total_amount)}</span>
                      </span>
                      <span className="mt-0.5 flex items-center justify-between gap-2 text-[11.5px] text-soft">
                        <span className="font-mono">{r.slip_no} · {fmtDate(r.slip_date)}</span>
                        {r.voided && <Chip tone="rust">Voided</Chip>}
                      </span>
                      <span className="mt-1 block truncate text-[12px] text-soft">{r.lines.map((l) => l.material).join(", ")}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-mist bg-paper/50 px-4 py-2.5 text-[12.5px] text-soft">
              <span>{rows.length} slip{rows.length === 1 ? "" : "s"} on this page · <b className="text-ink">{money(pageTotal)}</b> issued</span>
              {(page > 0 || rows.length === PAGE_SIZE) && (
                <div className="flex items-center gap-1">
                  <Btn size="sm" variant="soft" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}><ChevronLeft className="h-3.5 w-3.5" /> Previous</Btn>
                  <span className="px-1">Page {page + 1}</span>
                  <Btn size="sm" variant="soft" disabled={rows.length < PAGE_SIZE} onClick={() => setPage((p) => p + 1)}>Next <ChevronRight className="h-3.5 w-3.5" /></Btn>
                </div>
              )}
            </div>
          </>
        )}
      </Panel>
      {viewing && (
        <SlipModal slip={viewing} canManage={canManage} onClose={() => setViewing(null)}
          onPrint={() => print(toSlipData(viewing), mode)}
          onVoid={() => { setVoiding(viewing); setViewing(null); }} />
      )}
      {voiding && <VoidModal slip={voiding} onClose={() => setVoiding(null)} />}
    </div>
  );
}

/* ------------------------------------------------------------ view a slip */
function SlipModal({ slip, canManage, onClose, onPrint, onVoid }: { slip: SlipRow; canManage: boolean; onClose: () => void; onPrint: () => void; onVoid: () => void }) {
  return (
    <Modal title={slip.slip_no} kicker="Purchase book" onClose={onClose} wide
      footer={
        <>
          {canManage && !slip.voided && <Btn variant="soft" className="mr-auto text-rust-700 dark:text-ember-300" onClick={onVoid}><Ban className="h-4 w-4" /> Void slip</Btn>}
          <Btn variant="soft" onClick={onClose}>Close</Btn>
          {!slip.voided && <Btn onClick={onPrint}><Printer className="h-4 w-4" /> Print</Btn>}
        </>
      }>
      {slip.voided && (
        <div className="mb-3 rounded-lg border border-rust-200 bg-rust-100/60 px-3 py-2 text-[13px] text-rust-700 dark:text-ember-300">
          <b>Voided.</b> {slip.void_reason} — this slip can't be printed again.
        </div>
      )}
      <SlipPreview data={toSlipData(slip)} className={slip.voided ? "opacity-50 grayscale" : ""} />
      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-soft">
        {slip.recorded_by && <span>Saved by <b className="text-ink">{slip.recorded_by}</b></span>}
        <span>Recorded {fmtStamp(slip.created_at)}</span>
        <span>{slip.item_count} book{slip.item_count === 1 ? "" : "s"}</span>
      </div>
    </Modal>
  );
}

/* -------------------------------------------------------------- new slip */
interface DraftLine { key: number; material: string; qty: string; price: string; additional: string }
let lineKey = 1;
const blankLine = (): DraftLine => ({ key: lineKey++, material: "", qty: "1", price: "", additional: "" });

function VoidModal({ slip, onClose }: { slip: SlipRow; onClose: () => void }) {
  const { toast } = useApp();
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const doVoid = useMutation({
    mutationFn: () => callRpc("void_purchase_book", { p_id: slip.id, p_reason: reason.trim() }),
    onSuccess: () => { toast("Slip voided"); qc.invalidateQueries({ queryKey: ["purchase-book"] }); onClose(); },
    onError: (e: Error) => toast(e.message, "warn"),
  });
  const quick = ["Wrong prices entered", "Wrong requester", "Materials not bought", "Duplicate slip"];
  return (
    <Modal
      title="Void this slip?" kicker="Purchase book" onClose={onClose} closeOnBackdrop={false}
      footer={
        <>
          <Btn variant="soft" onClick={onClose}>Cancel</Btn>
          <Btn onClick={() => doVoid.mutate()} disabled={reason.trim().length < 3} busy={doVoid.isPending}><Ban className="h-4 w-4" /> Void slip</Btn>
        </>
      }
    >
      <div className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-mist bg-paper px-3 py-2.5">
        <div>
          <div className="font-mono text-[12.5px] font-semibold text-pine-800 dark:text-mint-100">{slip.slip_no}</div>
          <div className="text-[12.5px] text-soft">{slip.requester_name} · {fmtDate(slip.slip_date)}</div>
        </div>
        <div className="font-display text-[16px] font-bold tabular-nums">{money(slip.total_amount)}</div>
      </div>
      <p className="mb-3 text-[13px] text-soft">
        The slip stays in the record as voided and can't be printed or edited afterwards. Collect the paper copy if it was already handed out.
      </p>
      <Field label="Reason" required><TextInput value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="Why is this slip being voided?" autoFocus /></Field>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {quick.map((q) => (
          <button key={q} type="button" onClick={() => setReason(q)} className="cursor-pointer rounded-full border border-mist px-2.5 py-1 text-[11.5px] text-soft transition-colors hover:border-pine-300 hover:text-pine-800 dark:hover:text-mint-100">{q}</button>
        ))}
      </div>
    </Modal>
  );
}

