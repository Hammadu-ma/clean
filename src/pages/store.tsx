import { useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRightLeft, Boxes, Check, CheckCheck, ClipboardList, History, Inbox, MapPin, MoreHorizontal, PackageCheck, PackagePlus,
  FileDown, Pencil, Plus, Printer, Search, Send, Undo2, Users, X,
} from "lucide-react";
import { fmtDate, useApp } from "../store";
import { hasPermission } from "../rbac";
import { callRpc } from "../lib/http";
import { saveQuickPdf } from "../lib/quickPdf";
import { Btn, Chip, EmptyState, Field, Modal, PageHead, Panel, Select, SkeletonRows, Tabs, TextInput, UserAvatar, useConfirm } from "../ui";
import { AccessDenied } from "./Auth";

/* ------------------------------------------------------------------ types */
type Kind = "returnable" | "consumable";
interface StoreItem {
  id: string; name: string; category: string; location: string | null; kind: Kind;
  qty_total: number; low_stock_level: number; notes: string | null; active: boolean; qty_out: number; qty_available: number;
}
type LoanStatus = "requested" | "issued" | "returned" | "rejected" | "cancelled";
interface Loan {
  id: string; item_id: string; item_name: string; item_kind: Kind; borrower_id: string; borrower_name: string;
  qty: number; purpose: string | null; status: LoanStatus; consumed: boolean; requested_at: string; due_date: string | null;
  issued_at: string | null; returned_at: string | null; return_condition: "good" | "damaged" | "lost" | null;
  return_note: string | null; decision_note: string | null; overdue: boolean; days_overdue: number;
}
interface Summary {
  items: number; out_units: number; borrowers: number; overdue: number; pending: number; low_stock: number;
  mine_out: number; mine_overdue: number; mine_pending: number;
}
interface Move { id: number; kind: string; qty: number; total_after: number; note: string | null; created_at: string; person_name: string | null; by_name: string | null }
interface Staff { id: string; name: string; role: string }

/* ---------------------------------------------------------------- helpers */
const n = (v: unknown) => Number(v ?? 0) || 0;
const todayStr = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10); // Ethiopia is UTC+3
const addDays = (iso: string, days: number) => {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d + days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
};
const day = (ts: string | null) => (ts ? fmtDate(ts.slice(0, 10)) : "—");

function useDebounced<T>(value: T, ms = 350) {
  const [v, setV] = useState(value);
  useEffect(() => { const id = setTimeout(() => setV(value), ms); return () => clearTimeout(id); }, [value, ms]);
  return v;
}

function useRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).startsWith("store-") });
}

/** One mutation helper: runs an RPC, toasts the result, refreshes every store list. */
function useAct<V>(fn: (v: V) => Promise<unknown>, ok: string, done?: () => void) {
  const { toast } = useApp();
  const refresh = useRefresh();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => { toast(ok); refresh(); done?.(); },
    onError: (e: Error) => toast(e.message, "warn"),
  });
}

function loanChip(l: Loan) {
  if (l.status === "requested") return <Chip tone="gold">Waiting for approval</Chip>;
  if (l.status === "issued" && l.consumed) return <Chip tone="steel">Handed out</Chip>;
  if (l.status === "issued") return l.overdue ? <Chip tone="rust">Overdue · {l.days_overdue}d</Chip> : <Chip tone="pine">Out</Chip>;
  if (l.status === "returned") return l.return_condition === "lost" ? <Chip tone="rust">Lost</Chip> : l.return_condition === "damaged" ? <Chip tone="gold">Returned damaged</Chip> : <Chip tone="pine">Returned</Chip>;
  if (l.status === "rejected") return <Chip tone="rust">Declined</Chip>;
  return <Chip tone="steel">Cancelled</Chip>;
}

/** Small "⋯" menu for the less-used actions on a row. */
function RowMenu({ items }: { items: { label: string; icon?: ReactNode; onClick: () => void; danger?: boolean }[] }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  return (
    <div className="relative">
      <Btn size="sm" variant="soft" aria-label="More actions" onClick={() => setOpen((v) => !v)}><MoreHorizontal className="h-4 w-4" /></Btn>
      {open && (<>
        <button aria-label="Close menu" className="fixed inset-0 z-40 cursor-default" onClick={() => setOpen(false)} />
        <div role="menu" className="anim-pop absolute right-0 top-full z-50 mt-1.5 w-44 rounded-xl border border-mist bg-card p-1.5 shadow-2xl">
          {items.map((it) => (
            <button key={it.label} role="menuitem" onClick={() => { setOpen(false); it.onClick(); }}
              className={`flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] font-semibold hover:bg-paper ${it.danger ? "text-rust-700 dark:text-ember-300" : "text-ink"}`}>
              {it.icon && <span className="text-soft">{it.icon}</span>}{it.label}
            </button>
          ))}
        </div>
      </>)}
    </div>
  );
}

/** Printable count sheet: every active item with its expected numbers and blank columns to fill in. */
function printStockSheet(items: StoreItem[]) {
  const esc = (v: unknown) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
  const rows = [...items].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name)).map((it) =>
    `<tr><td>${esc(it.name)}</td><td>${esc(it.category)}</td><td>${esc(it.location ?? "")}</td><td>${it.kind === "returnable" ? "Returnable" : "Consumable"}</td>
     <td class="n">${it.qty_total}</td><td class="n">${it.kind === "returnable" ? it.qty_out : "—"}</td><td class="n">${it.kind === "returnable" ? it.qty_available : it.qty_total}</td><td></td><td></td></tr>`).join("");
  const w = window.open("", "_blank", "width=1000,height=800");
  if (!w) return;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Store count sheet</title><style>
    body{font:12px system-ui,sans-serif;margin:24px;color:#111}h1{font-size:18px;margin:0 0 4px}p{margin:0 0 14px;color:#555}
    table{width:100%;border-collapse:collapse}th,td{border:1px solid #bbb;padding:6px 8px;text-align:left}th{background:#f1f1f1}
    td.n{text-align:right}td:nth-child(8),td:nth-child(9){min-width:70px}</style></head><body>
    <h1>Store count sheet</h1><p>Printed ${fmtDate(new Date().toISOString())} · ${items.length} items</p>
    <table><thead><tr><th>Item</th><th>Category</th><th>Location</th><th>Type</th><th>Total</th><th>Out</th><th>Should be on shelf</th><th>Counted</th><th>Note</th></tr></thead>
    <tbody>${rows}</tbody></table><script>window.onload=()=>window.print()</script></body></html>`);
  w.document.close();
}

/* ------------------------------------------------------------------- page */
type TabId = "items" | "requests" | "out" | "borrowers" | "mine" | "history";

interface Borrower {
  borrower_id: string; name: string; role_name: string; staff_no: string | null; units_out: number; overdue: number;
  pending: number; total: number; last_activity: string | null; items_out: string | null;
}
type Outcome = "returned" | "damaged" | "lost" | "handed_out" | "declined" | "cancelled";
interface HistRow {
  id: string; item_name: string; item_kind: Kind; borrower_id: string; borrower_name: string; qty: number; purpose: string | null;
  outcome: Outcome; requested_at: string; issued_at: string | null; returned_at: string | null; due_date: string | null;
  return_condition: string | null; return_note: string | null; decision_note: string | null;
  issued_by_name: string | null; returned_by_name: string | null; decided_by_name: string | null; closed_at: string;
}
interface History { counts: Partial<Record<Outcome, number>>; rows: HistRow[] }
const OUTCOMES: { id: Outcome; label: string }[] = [
  { id: "returned", label: "Returned" }, { id: "damaged", label: "Damaged" }, { id: "lost", label: "Lost" },
  { id: "handed_out", label: "Handed out" }, { id: "declined", label: "Declined" }, { id: "cancelled", label: "Cancelled" },
];
const PERIODS: { id: string; label: string }[] = [
  { id: "", label: "All time" }, { id: "30", label: "Last 30 days" }, { id: "90", label: "Last 90 days" }, { id: "365", label: "Last year" },
];

export function StorePage() {
  const { db, currentUser } = useApp();
  const canView = hasPermission(db, currentUser, "store.view");
  const canRequest = hasPermission(db, currentUser, "store.request");
  const canManage = hasPermission(db, currentUser, "store.manage");

  const [tab, setTab] = useState<TabId>("items");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [itemModal, setItemModal] = useState<StoreItem | "new" | null>(null);
  const [requestFor, setRequestFor] = useState<StoreItem | null>(null);
  const [issueFor, setIssueFor] = useState<StoreItem | null>(null);
  const [receiveFor, setReceiveFor] = useState<StoreItem | null>(null);
  const [historyFor, setHistoryFor] = useState<StoreItem | null>(null);
  const [returnFor, setReturnFor] = useState<Loan | null>(null);
  const [declineFor, setDeclineFor] = useState<Loan | null>(null);
  const [page, setPage] = useState(0);
  const [outcome, setOutcome] = useState<"" | Outcome>("");
  const [period, setPeriod] = useState("");
  const [onlyLow, setOnlyLow] = useState(false);
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  const [approvingAll, setApprovingAll] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const { toast } = useApp();
  const refresh = useRefresh();
  const nav = useNavigate();
  const confirm = useConfirm();
  const q = useDebounced(search);
  // Opens the staff member's profile focused on what they borrowed (Store and Library tabs only).
  const openBorrower = (id: string) => nav(`/admin/staff/${id}?focus=borrowing`);

  const summary = useQuery({ queryKey: ["store-summary"], queryFn: () => callRpc<Summary>("get_store_summary", {}), enabled: canView, staleTime: 30_000, refetchOnWindowFocus: true });
  const items = useQuery({
    queryKey: ["store-items", q, category, showArchived],
    queryFn: () => callRpc<StoreItem[]>("get_store_items", { p_search: q || undefined, p_category: category || undefined, p_include_inactive: showArchived }),
    enabled: canView,
  });
  const allItems = useQuery({ queryKey: ["store-items", "", "", false], queryFn: () => callRpc<StoreItem[]>("get_store_items", { p_include_inactive: false }), enabled: canView });
  const scope = tab === "requests" ? "pending" : tab === "out" ? "out" : "all";
  const loanTab = tab === "requests" || tab === "out" || tab === "mine";
  const loans = useQuery({
    queryKey: ["store-loans", scope, tab === "mine", q, page],
    queryFn: () => callRpc<Loan[]>("get_store_loans", { p_scope: scope, p_mine: tab === "mine", p_search: q || undefined, p_limit: 50, p_offset: page * 50 }),
    enabled: canView && loanTab,
  });
  const borrowers = useQuery({
    queryKey: ["store-borrowers", q],
    queryFn: () => callRpc<Borrower[]>("get_store_borrowers", { p_search: q || undefined, p_limit: 200 }),
    enabled: canView && canManage && tab === "borrowers",
  });
  const history = useQuery({
    queryKey: ["store-history", outcome, period, q, page],
    queryFn: () => callRpc<History>("get_store_history", { p_outcome: outcome || "all", p_days: period ? Number(period) : undefined, p_search: q || undefined, p_limit: 50, p_offset: page * 50 }),
    enabled: canView && canManage && tab === "history",
  });

  const approve = useAct((id: string) => callRpc("decide_store_request", { p_id: id, p_approve: true }), "Approved — item handed over");
  const cancel = useAct((id: string) => callRpc("cancel_store_request", { p_id: id }), "Request cancelled");
  const archive = useAct((v: { id: string; active: boolean }) => callRpc("set_store_item_active", { p_id: v.id, p_active: v.active }), "Item updated");

  if (!canView) return <AccessDenied required="store.view permission" />;

  const s = summary.data;
  const categories = [...new Set((allItems.data ?? []).map((i) => i.category))].sort();
  const tabs: { id: TabId; label: string; icon: JSX.Element }[] = canManage
    ? [
        { id: "items", label: "Items", icon: <Boxes className="h-3.5 w-3.5" /> },
        { id: "requests", label: s?.pending ? `Requests (${s.pending})` : "Requests", icon: <Inbox className="h-3.5 w-3.5" /> },
        { id: "out", label: s?.overdue ? `Out now (${s.overdue} overdue)` : "Out now", icon: <ArrowRightLeft className="h-3.5 w-3.5" /> },
        { id: "borrowers", label: "Borrowers", icon: <Users className="h-3.5 w-3.5" /> },
        { id: "history", label: "History", icon: <History className="h-3.5 w-3.5" /> },
      ]
    : [
        { id: "items", label: "Items", icon: <Boxes className="h-3.5 w-3.5" /> },
        { id: "mine", label: s?.mine_overdue ? `My borrowings (${s.mine_overdue} overdue)` : "My borrowings", icon: <ClipboardList className="h-3.5 w-3.5" /> },
      ];
  const go = (t: TabId, f?: "low" | "overdue") => { setTab(t); setPage(0); setSearch(""); setOnlyLow(f === "low"); setOnlyOverdue(f === "overdue"); };
  const isLow = (it: StoreItem) => it.active && it.low_stock_level > 0 && it.qty_available <= it.low_stock_level;
  const shownItems = (items.data ?? []).filter((it) => !onlyLow || isLow(it));
  const shownLoans = (loans.data ?? []).filter((l) => !onlyOverdue || l.overdue);
  const approveAll = async () => {
    const pend = shownLoans.filter((l) => l.status === "requested");
    const ok = await confirm({ title: `Approve all ${pend.length} requests?`, body: "Each item is handed over to the person who asked for it. Requests for items that are no longer available will be skipped.", confirmLabel: "Approve all" });
    if (!ok) return;
    setApprovingAll(true);
    let done = 0, failed = 0;
    for (const l of pend) {
      try { await callRpc("decide_store_request", { p_id: l.id, p_approve: true }); done++; } catch { failed++; }
    }
    setApprovingAll(false);
    refresh();
    toast(failed ? `${done} approved · ${failed} could not be approved` : `${done} approved — items handed over`, failed ? "warn" : undefined);
  };
  const attention: { label: string; tone: string; onClick: () => void }[] = canManage
    ? [
        n(s?.overdue) > 0 && { label: `${n(s?.overdue)} overdue`, tone: "text-rust-700 dark:text-ember-300", onClick: () => go("out", "overdue") },
        n(s?.pending) > 0 && { label: `${n(s?.pending)} waiting for approval`, tone: "text-gold-700 dark:text-gold-300", onClick: () => go("requests") },
        n(s?.low_stock) > 0 && { label: `${n(s?.low_stock)} running low`, tone: "text-gold-700 dark:text-gold-300", onClick: () => go("items", "low") },
      ].filter(Boolean) as { label: string; tone: string; onClick: () => void }[]
    : [
        n(s?.mine_overdue) > 0 && { label: `${n(s?.mine_overdue)} overdue — please return`, tone: "text-rust-700 dark:text-ember-300", onClick: () => go("mine") },
        n(s?.mine_pending) > 0 && { label: `${n(s?.mine_pending)} waiting for approval`, tone: "text-gold-700 dark:text-gold-300", onClick: () => go("mine") },
      ].filter(Boolean) as { label: string; tone: string; onClick: () => void }[];

  const onArchive = async (it: StoreItem) => {
    const ok = await confirm({
      title: `Archive “${it.name}”?`, body: "It will no longer appear in the store or accept requests. Its history is kept and you can restore it any time.",
      confirmLabel: "Archive", variant: "danger",
    });
    if (ok) archive.mutate({ id: it.id, active: false });
  };

  const exportStockPdf = async () => {
    const items = allItems.data ?? [];
    if (!items.length) return;
    setPdfBusy(true);
    try {
      const low = items.filter((i) => i.qty_available <= i.low_stock_level);
      await saveQuickPdf({
        settings: db.settings, title: "School Store — Stock", subtitle: `${items.length} items`,
        fileName: `school-store-${new Date().toISOString().slice(0, 10)}.pdf`,
        cols: [
          { label: "Item", w: 42, bold: true, wrap: 2 }, { label: "Category", w: 22 }, { label: "Type", w: 16 }, { label: "Location", w: 22 },
          { label: "Total", w: 12, align: "right" }, { label: "Out", w: 12, align: "right" }, { label: "Available", w: 14, align: "right" }, { label: "Status", w: 16 },
        ],
        rows: items.map((i) => [i.name, i.category, i.kind, i.location ?? "", i.qty_total, i.qty_out, i.qty_available, i.qty_available <= 0 ? "Out of stock" : i.qty_available <= i.low_stock_level ? "Low stock" : "OK"]),
        stats: [
          { value: String(items.length), label: "Items", accent: "gold" },
          { value: String(items.reduce((s, i) => s + i.qty_total, 0)), label: "Units in total", accent: "pine" },
          { value: String(items.reduce((s, i) => s + i.qty_out, 0)), label: "Units out", accent: "pine" },
          { value: String(low.length), label: "Low / out of stock", accent: "rose" },
        ],
      });
    } catch (e) { toast((e as Error).message || "Could not create the PDF.", "warn"); } finally { setPdfBusy(false); }
  };

  return (
    <div>
      <PageHead kicker="Resources" title="School store" sub="Borrow school materials and bring them back. Consumables like markers are handed out and not returned.">
        <Btn variant="soft" disabled={!allItems.data?.length} onClick={exportStockPdf} busy={pdfBusy}><FileDown className="h-4 w-4" /> PDF</Btn>
        {canManage && <Btn variant="soft" disabled={!allItems.data?.length} onClick={() => printStockSheet(allItems.data ?? [])}><Printer className="h-4 w-4" /> Count sheet</Btn>}
        {canManage && <Btn variant="gold" onClick={() => setItemModal("new")}><Plus className="h-4 w-4" /> Add item</Btn>}
      </PageHead>

      {s && (
        <p className="mb-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-soft">
          {canManage
            ? <span>{n(s.items)} items · {n(s.out_units)} out with {n(s.borrowers)} people</span>
            : <span>You have {n(s.mine_out)} borrowed</span>}
          {attention.map((a) => (
            <span key={a.label} className="inline-flex items-center gap-1.5">
              <span aria-hidden>·</span>
              <button type="button" onClick={a.onClick} className={`cursor-pointer font-semibold underline-offset-2 hover:underline ${a.tone}`}>{a.label}</button>
            </span>
          ))}
          {!attention.length && <span className="inline-flex items-center gap-1.5"><span aria-hidden>·</span><span className="font-semibold text-pine-700 dark:text-mint-200">Nothing needs attention</span></span>}
        </p>
      )}

      <div className="mb-3"><Tabs tabs={tabs} active={tab} onChange={(id) => go(id as TabId)} /></div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
          <TextInput className="pl-9" value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} placeholder={tab === "items" ? "Search items, category or location" : tab === "borrowers" ? "Search a person" : "Search item or person"} />
        </div>
        {tab === "items" && (
          <>
            <Select value={category} onChange={(e) => setCategory(e.target.value)} className="w-44" aria-label="Category">
              <option value="">All categories</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
            <label className="flex cursor-pointer items-center gap-2 text-[12.5px] font-semibold text-soft">
              <input type="checkbox" className="h-4 w-4 cursor-pointer accent-pine-700" checked={onlyLow} onChange={(e) => setOnlyLow(e.target.checked)} /> Running low
            </label>
            {canManage && (
              <label className="flex cursor-pointer items-center gap-2 text-[12.5px] font-semibold text-soft">
                <input type="checkbox" className="h-4 w-4 cursor-pointer accent-pine-700" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived
              </label>
            )}
          </>
        )}
        {tab === "out" && (
          <label className="flex cursor-pointer items-center gap-2 text-[12.5px] font-semibold text-soft">
            <input type="checkbox" className="h-4 w-4 cursor-pointer accent-pine-700" checked={onlyOverdue} onChange={(e) => setOnlyOverdue(e.target.checked)} /> Overdue only
          </label>
        )}
        {tab === "requests" && canManage && shownLoans.some((l) => l.status === "requested") && (
          <Btn variant="gold" busy={approvingAll} onClick={approveAll}><CheckCheck className="h-4 w-4" /> Approve all</Btn>
        )}
      </div>

      {/* ------------------------------------------------------------ items */}
      {tab === "items" && (
        items.isLoading ? <Panel><SkeletonRows rows={4} /></Panel>
        : !shownItems.length ? (
          <Panel>
            <EmptyState icon={<Boxes className="h-5 w-5" />} title={q || category || onlyLow ? "No items match" : "The store is empty"}
              body={onlyLow ? "Nothing is running low." : q || category ? "Try a different search or category." : canManage ? "Add the first item to start tracking school materials." : "No items have been added to the store yet."}
              action={canManage && !q && !category && !onlyLow ? <Btn variant="gold" onClick={() => setItemModal("new")}><Plus className="h-4 w-4" /> Add item</Btn> : undefined} />
          </Panel>
        ) : (
          <Panel className="anim-rise">
            <ul className="divide-y divide-mist/70">
              {shownItems.map((it) => {
                const low = isLow(it);
                const none = it.qty_available <= 0;
                const more = canManage ? [
                  ...(it.active ? [{ label: "Add stock", icon: <PackagePlus className="h-4 w-4" />, onClick: () => setReceiveFor(it) }] : []),
                  { label: "History", icon: <History className="h-4 w-4" />, onClick: () => setHistoryFor(it) },
                  { label: "Edit", icon: <Pencil className="h-4 w-4" />, onClick: () => setItemModal(it) },
                  ...(it.active && canRequest ? [{ label: "Request for me", icon: <Send className="h-4 w-4" />, onClick: () => setRequestFor(it) }] : []),
                  it.active
                    ? { label: "Archive", icon: <X className="h-4 w-4" />, onClick: () => onArchive(it), danger: true }
                    : { label: "Restore", icon: <Undo2 className="h-4 w-4" />, onClick: () => archive.mutate({ id: it.id, active: true }) },
                ] : [];
                return (
                  <li key={it.id} className={`flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-5 ${it.active ? "" : "opacity-60"}`}>
                    <div className="min-w-0 flex-1 basis-56">
                      <p className="break-words text-[14px] font-bold leading-snug text-ink">
                        {it.name}
                        {it.kind === "consumable" && <span className="ml-2 align-middle text-[11px] font-semibold text-gold-700 dark:text-gold-300">Consumable</span>}
                      </p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-soft">
                        <span>{it.category}</span>
                        {it.location && <span className="inline-flex items-center gap-1"><MapPin className="h-3 w-3" />{it.location}</span>}
                        {it.notes && <span className="truncate">· {it.notes}</span>}
                      </p>
                    </div>
                    <div className="flex w-full items-center gap-2 sm:w-52">
                      <Chip tone={none ? "rust" : low ? "gold" : "pine"}>
                        {it.kind === "returnable" ? `${it.qty_available} of ${it.qty_total}` : `${it.qty_total} left`}
                      </Chip>
                      <span className="text-[12px] text-soft">
                        {!it.active ? "Archived" : none ? "None available" : low ? "Running low" : it.kind === "returnable" && it.qty_out > 0 ? `${it.qty_out} out` : ""}
                      </span>
                    </div>
                    <div className="ml-auto flex items-center gap-1.5">
                      {it.active && canManage && <Btn size="sm" variant="outline" disabled={none} onClick={() => setIssueFor(it)}><ArrowRightLeft className="h-3.5 w-3.5" /> Hand out</Btn>}
                      {it.active && !canManage && canRequest && <Btn size="sm" disabled={none} onClick={() => setRequestFor(it)}><Send className="h-3.5 w-3.5" /> {none ? "Unavailable" : "Request"}</Btn>}
                      <RowMenu items={more} />
                    </div>
                  </li>
                );
              })}
            </ul>
          </Panel>
        )
      )}

      {/* --------------------------------------------------------- borrowers */}
      {tab === "borrowers" && canManage && (
        borrowers.isLoading ? <Panel><SkeletonRows rows={4} /></Panel>
        : !borrowers.data?.length ? (
          <Panel>
            <EmptyState icon={<Users className="h-5 w-5" />} title={q ? "No one matches" : "Nobody has borrowed yet"}
              body={q ? "Try a different name." : "Staff who borrow from the store will be listed here, with what they have out."} />
          </Panel>
        ) : (
          <Panel className="anim-rise overflow-hidden">
            <ul className="divide-y divide-mist/70">
              {borrowers.data.map((b) => (
                <li key={b.borrower_id} onClick={() => openBorrower(b.borrower_id)}
                  className="flex cursor-pointer flex-wrap items-center gap-3 px-4 py-3 transition-colors hover:bg-pine-50/60 sm:px-5">
                  <UserAvatar name={b.name} role="teacher" size={38} />
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="truncate text-[14px] font-bold text-ink">{b.name}</p>
                    <p className="truncate text-[11.5px] text-soft">
                      {[b.staff_no, b.role_name].filter(Boolean).join(" · ")}
                    </p>
                    {b.items_out && <p className="mt-0.5 truncate text-[12px] text-ink">Has: {b.items_out}</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {b.units_out > 0 ? <Chip tone="steel">{b.units_out} out</Chip> : <Chip tone="gray">Nothing out</Chip>}
                    {b.overdue > 0 && <Chip tone="rust">{b.overdue} overdue</Chip>}
                    {b.pending > 0 && <Chip tone="gold">{b.pending} requested</Chip>}
                    <span className="text-[11.5px] text-soft">{b.total} in total{b.last_activity ? ` · last ${day(b.last_activity)}` : ""}</span>
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        )
      )}

      {/* ----------------------------------------------------------- history */}
      {tab === "history" && canManage && (
        <HistoryView data={history.data} loading={history.isLoading} outcome={outcome} period={period} page={page}
          onOutcome={(o) => { setOutcome(o); setPage(0); }} onPeriod={(v) => { setPeriod(v); setPage(0); }}
          onPage={setPage} onOpen={openBorrower} />
      )}

      {/* ------------------------------------------------------------ loans */}
      {loanTab && (
        loans.isLoading ? <Panel><SkeletonRows rows={4} /></Panel>
        : !shownLoans.length ? (
          <Panel>
            <EmptyState icon={<PackageCheck className="h-5 w-5" />}
              title={onlyOverdue ? "Nothing is overdue" : tab === "requests" ? "No pending requests" : tab === "out" ? "Nothing is out right now" : "You haven't borrowed anything"}
              body={onlyOverdue ? "Everything that is out is still within its due date." : tab === "requests" ? "New requests from staff will appear here." : tab === "out" ? "Items that are handed out and not yet returned show here." : "Open the Items tab and request what you need."} />
          </Panel>
        ) : (
          <Panel className="anim-rise">
            <ul className="divide-y divide-mist/70">
              {shownLoans.map((l) => (
                <li key={l.id} className={`flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-5 ${l.overdue ? "bg-rust-50/60" : ""}`}>
                  <div className="min-w-0 flex-1 basis-64">
                    <p className="break-words text-[14px] font-bold leading-snug text-ink">
                      {l.qty} × {l.item_name}
                      {tab !== "mine" && (
                        <span className="font-normal text-soft"> · {canManage
                          ? <button type="button" onClick={() => openBorrower(l.borrower_id)} className="cursor-pointer font-semibold text-ink underline-offset-2 hover:text-pine-700 hover:underline dark:hover:text-mint-200">{l.borrower_name}</button>
                          : <b className="font-semibold text-ink">{l.borrower_name}</b>}</span>
                      )}
                    </p>
                    <p className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] text-soft">
                      {l.purpose && <span className="break-words">{l.purpose}</span>}
                      <span>Requested {day(l.requested_at)}</span>
                      {l.status === "issued" && !l.consumed && <span className={l.overdue ? "font-semibold text-rust-700 dark:text-ember-300" : ""}>Due {day(l.due_date)}</span>}
                      {l.returned_at && <span>Returned {day(l.returned_at)}</span>}
                      {(l.return_note || l.decision_note) && <span className="break-words italic">“{l.return_note || l.decision_note}”</span>}
                    </p>
                  </div>
                  <span className="shrink-0">{loanChip(l)}</span>
                  <div className="ml-auto flex flex-wrap items-center gap-1.5">
                    {l.status === "requested" && canManage && tab !== "mine" && (
                      <>
                        <Btn variant="gold" size="sm" onClick={() => approve.mutate(l.id)} busy={approve.isPending && approve.variables === l.id} disabled={approvingAll}><Check className="h-3.5 w-3.5" /> Approve</Btn>
                        <Btn size="sm" variant="outline" disabled={approvingAll} onClick={() => setDeclineFor(l)}><X className="h-3.5 w-3.5" /> Decline</Btn>
                      </>
                    )}
                    {l.status === "requested" && (tab === "mine" || l.borrower_id === currentUser?.id) && (
                      <Btn size="sm" variant="soft" busy={cancel.isPending && cancel.variables === l.id} onClick={() => cancel.mutate(l.id)}>Cancel request</Btn>
                    )}
                    {l.status === "issued" && !l.consumed && canManage && tab !== "mine" && (
                      <Btn variant="gold" size="sm" onClick={() => setReturnFor(l)}><Undo2 className="h-3.5 w-3.5" /> Receive return</Btn>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        )
      )}
      {loanTab && (page > 0 || (loans.data?.length ?? 0) === 50) && (
        <div className="mt-3 flex items-center justify-center gap-2">
          <Btn size="sm" variant="outline" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>Previous</Btn>
          <span className="text-[12.5px] text-soft">Page {page + 1}</span>
          <Btn size="sm" variant="outline" disabled={(loans.data?.length ?? 0) < 50} onClick={() => setPage((p) => p + 1)}>Next</Btn>
        </div>
      )}

      {itemModal && <ItemModal item={itemModal === "new" ? null : itemModal} categories={categories} onClose={() => setItemModal(null)} />}
      {requestFor && <RequestModal item={requestFor} onClose={() => setRequestFor(null)} />}
      {issueFor && <IssueModal item={issueFor} onClose={() => setIssueFor(null)} />}
      {receiveFor && <ReceiveModal item={receiveFor} onClose={() => setReceiveFor(null)} />}
      {historyFor && <HistoryModal item={historyFor} onClose={() => setHistoryFor(null)} />}
      {returnFor && <ReturnModal loan={returnFor} onClose={() => setReturnFor(null)} />}
      {declineFor && <DeclineModal loan={declineFor} onClose={() => setDeclineFor(null)} />}
    </div>
  );
}

/* ----------------------------------------------------------------- modals */
function ItemModal({ item, categories, onClose }: { item: StoreItem | null; categories: string[]; onClose: () => void }) {
  const [name, setName] = useState(item?.name ?? "");
  const [category, setCategory] = useState(item?.category ?? "");
  const [location, setLocation] = useState(item?.location ?? "");
  const [kind, setKind] = useState<Kind>(item?.kind ?? "returnable");
  const [qty, setQty] = useState(item ? String(item.qty_total) : "1");
  const [low, setLow] = useState(item ? String(item.low_stock_level) : "0");
  const [notes, setNotes] = useState(item?.notes ?? "");
  const q = Number(qty);
  const valid = name.trim().length > 0 && Number.isInteger(q) && q >= 0;
  const save = useAct(
    () => callRpc("save_store_item", { p_id: item?.id, p_name: name.trim(), p_category: category.trim() || "General", p_location: location.trim() || undefined, p_kind: kind, p_qty: q, p_low: Math.max(0, Math.floor(Number(low) || 0)), p_notes: notes.trim() || undefined }),
    item ? "Item updated" : "Item added", onClose,
  );
  return (
    <Modal title={item ? "Edit item" : "Add item"} kicker="Store" onClose={onClose} closeOnBackdrop={false}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant="gold" onClick={() => save.mutate(undefined)} disabled={!valid} busy={save.isPending}>{item ? "Save changes" : "Add item"}</Btn></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Item name" required className="sm:col-span-2"><TextInput value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="e.g. Projector, Football, Whiteboard markers" autoFocus /></Field>
        <Field label="Type" required className="sm:col-span-2" hint={kind === "returnable" ? "Borrowed and brought back" : "Handed out, not returned"}>
          <div className="grid grid-cols-2 gap-2">
            {(["returnable", "consumable"] as const).map((k) => (
              <button key={k} type="button" onClick={() => setKind(k)}
                className={`cursor-pointer rounded-lg border px-3 py-2.5 text-left transition-colors ${kind === k ? "border-pine-600 bg-pine-50 text-pine-800 dark:text-mint-100" : "border-mist bg-card text-ink hover:bg-paper"}`}>
                <span className="block text-[13px] font-bold">{k === "returnable" ? "Returnable" : "Consumable"}</span>
                <span className="block text-[11.5px] text-soft">{k === "returnable" ? "Projector, laptop, keys…" : "Markers, paper, chalk…"}</span>
              </button>
            ))}
          </div>
        </Field>
        <Field label="Category" className="sm:col-span-2">
          <TextInput value={category} maxLength={60} onChange={(e) => setCategory(e.target.value)} placeholder="e.g. Electronics, Sports, Stationery" />
          {categories.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {categories.map((c) => <button key={c} type="button" onClick={() => setCategory(c)} className="cursor-pointer rounded-full border border-mist bg-paper px-2.5 py-1 text-[11.5px] font-semibold text-soft hover:bg-pine-50 hover:text-pine-800 dark:hover:text-mint-100">{c}</button>)}
            </div>
          )}
        </Field>
        <Field label="Where is it kept?" className="sm:col-span-2"><TextInput value={location} maxLength={120} onChange={(e) => setLocation(e.target.value)} placeholder="e.g. Store room, shelf B" /></Field>
        <Field label={kind === "returnable" ? "Units the school owns" : "Units in stock"} required>
          <TextInput type="number" inputMode="numeric" min={0} step={1} value={qty} onChange={(e) => setQty(e.target.value)} />
        </Field>
        <Field label="Low-stock level" hint="0 = no warning"><TextInput type="number" inputMode="numeric" min={0} step={1} value={low} onChange={(e) => setLow(e.target.value)} /></Field>
        <Field label="Notes" className="sm:col-span-2"><TextInput value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} placeholder="Optional — model, condition, who to ask" /></Field>
      </div>
      {item && <p className="mt-3 text-[12px] text-soft">Changing the total is recorded in the item's history. To add newly bought units, use “Stock” on the item instead.</p>}
    </Modal>
  );
}

function RequestModal({ item, onClose }: { item: StoreItem; onClose: () => void }) {
  const [qty, setQty] = useState("1");
  const [purpose, setPurpose] = useState("");
  const [due, setDue] = useState(addDays(todayStr(), 7));
  const q = Number(qty);
  const valid = Number.isInteger(q) && q >= 1 && q <= item.qty_available && (item.kind === "consumable" || !!due);
  const save = useAct(() => callRpc("request_store_item", { p_item: item.id, p_qty: q, p_purpose: purpose.trim() || undefined, p_due: item.kind === "returnable" ? due : undefined }), "Request sent to the storekeeper", onClose);
  return (
    <Modal title={`Request ${item.name}`} kicker="Store" onClose={onClose} closeOnBackdrop={false}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant="gold" onClick={() => save.mutate(undefined)} disabled={!valid} busy={save.isPending}>Send request</Btn></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="How many?" required hint={`${item.qty_available} available`}><TextInput type="number" inputMode="numeric" min={1} max={item.qty_available} step={1} value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
        {item.kind === "returnable" && <Field label="Return by" required><TextInput type="date" value={due} min={todayStr()} onChange={(e) => setDue(e.target.value)} /></Field>}
        <Field label="What is it for?" className="sm:col-span-2"><TextInput value={purpose} maxLength={200} onChange={(e) => setPurpose(e.target.value)} placeholder="e.g. Grade 3 science lesson" /></Field>
      </div>
      <p className="mt-3 text-[12px] text-soft">The storekeeper will approve and hand it over. You'll get a notification.</p>
    </Modal>
  );
}

function IssueModal({ item, onClose }: { item: StoreItem; onClose: () => void }) {
  const staff = useQuery({ queryKey: ["store-staff"], queryFn: () => callRpc<Staff[]>("get_store_staff", {}) });
  const [who, setWho] = useState("");
  const [qty, setQty] = useState("1");
  const [purpose, setPurpose] = useState("");
  const [due, setDue] = useState(addDays(todayStr(), 7));
  const q = Number(qty);
  const valid = !!who && Number.isInteger(q) && q >= 1 && q <= item.qty_available && (item.kind === "consumable" || !!due);
  const save = useAct(() => callRpc("issue_store_item", { p_item: item.id, p_borrower: who, p_qty: q, p_purpose: purpose.trim() || undefined, p_due: item.kind === "returnable" ? due : undefined }), "Handover recorded", onClose);
  return (
    <Modal title={`Hand out ${item.name}`} kicker="Store" onClose={onClose} closeOnBackdrop={false}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant="gold" onClick={() => save.mutate(undefined)} disabled={!valid} busy={save.isPending}>Record handover</Btn></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Who is taking it?" required className="sm:col-span-2">
          <Select value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">{staff.isLoading ? "Loading staff…" : "Choose a staff member…"}</option>
            {(staff.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <Field label="How many?" required hint={`${item.qty_available} available`}><TextInput type="number" inputMode="numeric" min={1} max={item.qty_available} step={1} value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
        {item.kind === "returnable" && <Field label="Return by" required><TextInput type="date" value={due} min={todayStr()} onChange={(e) => setDue(e.target.value)} /></Field>}
        <Field label="What is it for?" className="sm:col-span-2"><TextInput value={purpose} maxLength={200} onChange={(e) => setPurpose(e.target.value)} placeholder="Optional" /></Field>
      </div>
    </Modal>
  );
}

function ReceiveModal({ item, onClose }: { item: StoreItem; onClose: () => void }) {
  const [qty, setQty] = useState("1");
  const [note, setNote] = useState("");
  const q = Number(qty);
  const save = useAct(() => callRpc("receive_store_stock", { p_item: item.id, p_qty: q, p_note: note.trim() || undefined }), "Stock added", onClose);
  return (
    <Modal title={`Add stock · ${item.name}`} kicker="Store" onClose={onClose} closeOnBackdrop={false}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant="gold" onClick={() => save.mutate(undefined)} disabled={!Number.isInteger(q) || q < 1} busy={save.isPending}>Add stock</Btn></>}>
      <div className="grid grid-cols-1 gap-3">
        <Field label="Units received" required hint={`Now ${item.qty_total}`}><TextInput type="number" inputMode="numeric" min={1} step={1} value={qty} onChange={(e) => setQty(e.target.value)} autoFocus /></Field>
        <Field label="Note"><TextInput value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="Optional — supplier, delivery note" /></Field>
      </div>
    </Modal>
  );
}

function ReturnModal({ loan, onClose }: { loan: Loan; onClose: () => void }) {
  const [cond, setCond] = useState<"good" | "damaged" | "lost">("good");
  const [note, setNote] = useState("");
  const save = useAct(() => callRpc("return_store_item", { p_id: loan.id, p_condition: cond, p_note: note.trim() || undefined }), "Return recorded", onClose);
  const opts = [
    { id: "good", label: "Good", hint: "Back in stock", on: "border-pine-600 bg-pine-50 text-pine-800 dark:text-mint-100" },
    { id: "damaged", label: "Damaged", hint: "Written off", on: "border-gold-500 bg-gold-100 text-gold-700 dark:text-gold-300" },
    { id: "lost", label: "Lost", hint: "Written off", on: "border-rust-500 bg-rust-100 text-rust-700 dark:text-ember-300" },
  ] as const;
  return (
    <Modal title="Receive return" kicker="Store" onClose={onClose} closeOnBackdrop={false}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant="gold" onClick={() => save.mutate(undefined)} busy={save.isPending}>Record return</Btn></>}>
      <p className="mb-3 break-words text-[13.5px] text-ink"><b>{loan.qty} × {loan.item_name}</b> from {loan.borrower_name}</p>
      <Field label="Condition" required>
        <div className="grid grid-cols-3 gap-2">
          {opts.map((o) => (
            <button key={o.id} type="button" onClick={() => setCond(o.id)}
              className={`cursor-pointer rounded-lg border px-2 py-2.5 text-center transition-colors ${cond === o.id ? o.on : "border-mist bg-card text-ink hover:bg-paper"}`}>
              <span className="block text-[13px] font-bold">{o.label}</span>
              <span className="block text-[11px] text-soft">{o.hint}</span>
            </button>
          ))}
        </div>
      </Field>
      <div className="mt-3"><Field label="Note"><TextInput value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder={cond === "good" ? "Optional" : "What happened?"} /></Field></div>
    </Modal>
  );
}

function DeclineModal({ loan, onClose }: { loan: Loan; onClose: () => void }) {
  const [note, setNote] = useState("");
  const save = useAct(() => callRpc("decide_store_request", { p_id: loan.id, p_approve: false, p_note: note.trim() || undefined }), "Request declined", onClose);
  return (
    <Modal title="Decline request" kicker="Store" onClose={onClose} closeOnBackdrop={false}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant="danger" onClick={() => save.mutate(undefined)} busy={save.isPending}>Decline</Btn></>}>
      <p className="mb-3 break-words text-[13.5px] text-ink"><b>{loan.qty} × {loan.item_name}</b> for {loan.borrower_name}</p>
      <Field label="Reason" hint="Shown to the requester"><TextInput value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Already booked for that day" autoFocus /></Field>
    </Modal>
  );
}

const MOVE_LABEL: Record<string, { label: string; tone: "pine" | "gold" | "rust" | "steel" }> = {
  received: { label: "Received", tone: "pine" }, issued: { label: "Handed out", tone: "steel" }, returned: { label: "Returned", tone: "pine" },
  damaged: { label: "Damaged", tone: "gold" }, lost: { label: "Lost", tone: "rust" }, adjust: { label: "Corrected", tone: "steel" },
};

function HistoryModal({ item, onClose }: { item: StoreItem; onClose: () => void }) {
  const moves = useQuery({ queryKey: ["store-moves", item.id], queryFn: () => callRpc<Move[]>("get_store_movements", { p_item: item.id, p_limit: 100 }) });
  return (
    <Modal title={item.name} kicker="Item history" onClose={onClose} footer={<Btn variant="soft" onClick={onClose}>Close</Btn>}>
      {moves.isLoading ? <SkeletonRows rows={3} />
        : !moves.data?.length ? <p className="py-6 text-center text-[13px] text-soft">Nothing recorded for this item yet.</p>
        : (
          <ul className="divide-y divide-mist">
            {moves.data.map((m) => {
              const meta = MOVE_LABEL[m.kind] ?? { label: m.kind, tone: "steel" as const };
              return (
                <li key={m.id} className="flex flex-col gap-1 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-2"><Chip tone={meta.tone}>{meta.label}</Chip><b className="text-[13.5px] text-ink">× {m.qty}</b></span>
                    <span className="text-[12px] text-soft">{day(m.created_at)}</span>
                  </div>
                  <p className="break-words text-[12.5px] text-soft">
                    {m.person_name ? `${m.person_name} · ` : ""}{m.by_name ? `by ${m.by_name} · ` : ""}total after: {m.total_after}
                  </p>
                  {m.note && <p className="break-words text-[12.5px] text-soft">{m.note}</p>}
                </li>
              );
            })}
          </ul>
        )}
    </Modal>
  );
}

/* ----------------------------------------------------------- history view */
function outcomeChip(o: Outcome) {
  switch (o) {
    case "returned": return <Chip tone="pine">Returned</Chip>;
    case "damaged": return <Chip tone="gold">Returned damaged</Chip>;
    case "lost": return <Chip tone="rust">Lost</Chip>;
    case "handed_out": return <Chip tone="steel">Handed out</Chip>;
    case "declined": return <Chip tone="rust">Declined</Chip>;
    default: return <Chip tone="steel">Cancelled</Chip>;
  }
}

function HistoryView({ data, loading, outcome, period, page, onOutcome, onPeriod, onPage, onOpen }: {
  data: History | undefined; loading: boolean; outcome: "" | Outcome; period: string; page: number;
  onOutcome: (o: "" | Outcome) => void; onPeriod: (v: string) => void; onPage: (fn: (p: number) => number) => void; onOpen: (id: string) => void;
}) {
  const counts = data?.counts ?? {};
  const total = Object.values(counts).reduce((a, b) => a + (b ?? 0), 0);
  const rows = data?.rows ?? [];
  const pill = (active: boolean) =>
    `cursor-pointer rounded-full border px-3 py-1 text-[12px] font-semibold transition-colors ${active ? "border-pine-700 bg-pine-800 text-white" : "border-mist bg-card text-ink hover:border-pine-300"}`;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={pill(outcome === "")} onClick={() => onOutcome("")}>All · {total}</button>
        {OUTCOMES.filter((o) => (counts[o.id] ?? 0) > 0 || outcome === o.id).map((o) => (
          <button key={o.id} type="button" className={pill(outcome === o.id)} onClick={() => onOutcome(o.id)}>{o.label} · {counts[o.id] ?? 0}</button>
        ))}
        <Select value={period} onChange={(e) => onPeriod(e.target.value)} className="ml-auto w-40" aria-label="Period">
          {PERIODS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </Select>
      </div>

      {loading ? <Panel><SkeletonRows rows={4} /></Panel>
      : rows.length === 0 ? (
        <Panel>
          <EmptyState icon={<History className="h-5 w-5" />} title="No history for this filter"
            body="Returned, lost, handed-out, declined and cancelled records appear here." />
        </Panel>
      ) : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {rows.map((r) => (
            <Panel key={r.id} className={`anim-rise flex min-w-0 flex-col gap-2 p-4 ${r.outcome === "lost" ? "border-rust-300" : ""}`}>
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 break-words text-[14.5px] font-bold leading-snug text-ink">{r.qty} × {r.item_name}</p>
                <span className="shrink-0">{outcomeChip(r.outcome)}</span>
              </div>
              <p className="break-words text-[12.5px] text-soft">
                <button type="button" onClick={() => onOpen(r.borrower_id)} className="cursor-pointer font-semibold text-ink underline-offset-2 hover:text-pine-700 dark:hover:text-mint-200 hover:underline">{r.borrower_name}</button>
                {r.purpose ? ` · ${r.purpose}` : ""}
              </p>
              <ol className="space-y-0.5 border-l-2 border-mist pl-3 text-[12px] text-soft">
                <li>Requested {day(r.requested_at)}</li>
                {r.decided_by_name && r.outcome === "declined" && <li>Declined {r.decided_by_name ? `by ${r.decided_by_name}` : ""}</li>}
                {r.issued_at && <li>{r.outcome === "handed_out" ? "Handed out" : "Issued"} {day(r.issued_at)}{r.issued_by_name ? ` by ${r.issued_by_name}` : ""}{r.due_date && r.outcome !== "handed_out" ? ` · due ${day(r.due_date)}` : ""}</li>}
                {r.returned_at && <li>Received back {day(r.returned_at)}{r.returned_by_name ? ` by ${r.returned_by_name}` : ""}</li>}
              </ol>
              {(r.return_note || r.decision_note) && <p className="break-words rounded-lg bg-paper px-3 py-2 text-[12.5px] text-soft">{r.return_note || r.decision_note}</p>}
            </Panel>
          ))}
        </div>
      )}

      {(page > 0 || rows.length === 50) && (
        <div className="flex items-center justify-center gap-2">
          <Btn size="sm" variant="outline" disabled={page === 0} onClick={() => onPage((p) => Math.max(0, p - 1))}>Previous</Btn>
          <span className="text-[12.5px] text-soft">Page {page + 1}</span>
          <Btn size="sm" variant="outline" disabled={rows.length < 50} onClick={() => onPage((p) => p + 1)}>Next</Btn>
        </div>
      )}
    </div>
  );
}
