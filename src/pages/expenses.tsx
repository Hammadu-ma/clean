import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Coins, Download, Pencil, Plus, Receipt } from "lucide-react";
import { useApp } from "../store";
import { hasPermission } from "../rbac";
import { callRpc } from "../lib/http";
import { buildXlsx, downloadBlob } from "../lib/tabular";
import { Btn, Chip, EmptyState, Field, Modal, PageHead, Panel, Select, Stat, TextInput, tdCls, thCls } from "../ui";
import { AccessDenied } from "./Auth";

/* ------------------------------------------------------------------ types */
interface ExpenseRow {
  id: string; expense_date: string; category: string; description: string; amount: number;
  payee: string | null; payment_method: string; reference: string | null; notes: string | null;
  voided: boolean; void_reason: string | null; recorded_by: string | null; created_at: string;
}
interface Summary { total: number; count: number; by_category: { category: string; total: number; count: number }[] }

/* ---------------------------------------------------------------- helpers */
const n = (v: unknown) => Number(v ?? 0) || 0;
const money = (v: unknown) => `${n(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ETB`;
const todayStr = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10); // Ethiopia is UTC+3
const fmtDate = (d: string) => {
  const [y, m, day] = d.split("-").map(Number);
  return new Date(y, m - 1, day).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" });
};

const CATEGORIES = [
  "Utilities (water, electricity)", "Rent", "Internet & communication", "Maintenance & repairs",
  "Stationery & office supplies", "Teaching materials", "Furniture & equipment", "Cleaning & security",
  "Fuel & transport", "Food & refreshments", "Events & activities", "Taxes, licences & fees",
  "Staff welfare", "Other",
];
const METHODS = ["Cash", "Bank transfer", "Telebirr", "Cheque", "Other"];
const PAGE_SIZE = 50;

type Preset = "month" | "last" | "year" | "all" | "custom";
function rangeFor(p: Preset): { from: string; to: string } {
  const t = todayStr();
  const [y, m] = t.split("-").map(Number);
  const pad = (v: number) => String(v).padStart(2, "0");
  if (p === "month") return { from: `${y}-${pad(m)}-01`, to: t };
  if (p === "last") {
    const ly = m === 1 ? y - 1 : y;
    const lm = m === 1 ? 12 : m - 1;
    const last = new Date(ly, lm, 0).getDate();
    return { from: `${ly}-${pad(lm)}-01`, to: `${ly}-${pad(lm)}-${pad(last)}` };
  }
  if (p === "year") return { from: `${y}-01-01`, to: t };
  return { from: "", to: "" };
}

function useDebounced<T>(value: T, ms = 350) {
  const [v, setV] = useState(value);
  useEffect(() => { const id = setTimeout(() => setV(value), ms); return () => clearTimeout(id); }, [value, ms]);
  return v;
}

/* ------------------------------------------------------------------- page */
export function ExpensesPage() {
  const { db, currentUser } = useApp();
  const canView = hasPermission(db, currentUser, "expenses.view");
  const canManage = hasPermission(db, currentUser, "expenses.manage");

  const [preset, setPreset] = useState<Preset>("month");
  const [from, setFrom] = useState(() => rangeFor("month").from);
  const [to, setTo] = useState(() => rangeFor("month").to);
  const [category, setCategory] = useState("");
  const [search, setSearch] = useState("");
  const [showVoid, setShowVoid] = useState(false);
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<ExpenseRow | "new" | null>(null);
  const [voiding, setVoiding] = useState<ExpenseRow | null>(null);
  const [exporting, setExporting] = useState(false);
  const { toast } = useApp();

  const dsearch = useDebounced(search.trim());
  useEffect(() => { setPage(0); }, [from, to, category, dsearch, showVoid]);

  const filters = { p_from: from || undefined, p_to: to || undefined, p_category: category || undefined, p_search: dsearch || undefined };

  const summary = useQuery({
    queryKey: ["expenses-summary", from, to, category, dsearch],
    queryFn: () => callRpc<Summary>("get_expense_summary", filters),
    enabled: canView,
  });
  const list = useQuery({
    queryKey: ["expenses", from, to, category, dsearch, showVoid, page],
    queryFn: () => callRpc<ExpenseRow[]>("get_expenses", { ...filters, p_include_void: showVoid, p_limit: PAGE_SIZE, p_offset: page * PAGE_SIZE }),
    placeholderData: (prev) => prev,
    enabled: canView,
  });

  if (!canView) {
    return <AccessDenied required="expenses.view" reason="Your role doesn't include this permission. Ask an administrator to grant it in Roles & permissions." />;
  }

  const rows = list.data ?? [];
  const sum = summary.data;
  const cats = sum?.by_category ?? [];
  const maxCat = Math.max(1, ...cats.map((c) => n(c.total)));
  const topCat = cats[0];

  const pickPreset = (p: Preset) => {
    setPreset(p);
    if (p !== "custom") { const r = rangeFor(p); setFrom(r.from); setTo(r.to); }
  };

  const exportXlsx = async () => {
    setExporting(true);
    try {
      const all: ExpenseRow[] = [];
      for (let off = 0; off < 20_000; off += 200) {
        const chunk = await callRpc<ExpenseRow[]>("get_expenses", { ...filters, p_include_void: showVoid, p_limit: 200, p_offset: off });
        all.push(...chunk);
        if (chunk.length < 200) break;
      }
      const live = all.filter((r) => !r.voided);
      const blob = await buildXlsx([{
        name: "Expenses",
        header: ["Date", "Category", "Description", "Paid to", "Method", "Reference", "Amount (ETB)", "Status", "Recorded by", "Notes"],
        rows: [
          ...all.map((r) => [r.expense_date, r.category, r.description, r.payee ?? "", r.payment_method, r.reference ?? "", n(r.amount), r.voided ? `Voided: ${r.void_reason ?? ""}` : "Recorded", r.recorded_by ?? "", r.notes ?? ""]),
          ["Total", "", "", "", "", "", live.reduce((s, r) => s + n(r.amount), 0), "", "", ""],
        ],
      }]);
      downloadBlob(`expenses-${from || "start"}_to_${to || "today"}.xlsx`, blob);
    } catch (e) {
      toast((e as Error).message, "warn");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHead kicker="Finance" title="School expenses" sub="Every amount the school spends is recorded here. Mistaken entries are voided with a reason, never deleted, so the record stays complete.">
        <div className="flex flex-wrap gap-2">
          <Btn variant="ghost" onClick={exportXlsx} busy={exporting}><Download className="h-4 w-4" /> Export</Btn>
          {canManage && <Btn onClick={() => setEditing("new")}><Plus className="h-4 w-4" /> Add expense</Btn>}
        </div>
      </PageHead>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 sm:gap-3">
        <Stat relaxed label="Total spent" value={money(sum?.total)} icon={<Coins className="h-4.5 w-4.5" />} tone="rust" sub={preset === "all" ? "All time" : from && to ? `${fmtDate(from)} – ${fmtDate(to)}` : undefined} />
        <Stat relaxed label="Expenses recorded" value={sum?.count ?? 0} icon={<Receipt className="h-4.5 w-4.5" />} />
        <Stat relaxed label="Biggest category" value={topCat ? topCat.category : "—"} tone="gold" sub={topCat ? money(topCat.total) : "Nothing recorded"} />
      </div>

      <Panel className="space-y-3 p-3 sm:p-4">
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Period" className="w-full sm:w-44">
            <Select value={preset} onChange={(e) => pickPreset(e.target.value as Preset)}>
              <option value="month">This month</option>
              <option value="last">Last month</option>
              <option value="year">This year</option>
              <option value="all">All time</option>
              <option value="custom">Custom range</option>
            </Select>
          </Field>
          {preset === "custom" && (
            <>
              <Field label="From" className="w-[calc(50%-4px)] sm:w-40"><TextInput type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></Field>
              <Field label="To" className="w-[calc(50%-4px)] sm:w-40"><TextInput type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></Field>
            </>
          )}
          <Field label="Category" className="w-full sm:w-56">
            <Select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">All categories</option>
              {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Search" className="min-w-[180px] flex-1">
            <TextInput value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Description, payee or reference" maxLength={100} />
          </Field>
        </div>
        <label className="flex w-fit cursor-pointer items-center gap-2 text-[12.5px] text-soft">
          <input type="checkbox" checked={showVoid} onChange={(e) => setShowVoid(e.target.checked)} /> Show voided entries
        </label>
      </Panel>

      {cats.length > 0 && (
        <Panel className="space-y-2 p-3 sm:p-4">
          <p className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-soft">Spending by category</p>
          {cats.map((c) => (
            <button key={c.category} type="button" className="block w-full cursor-pointer text-left" onClick={() => setCategory(c.category === category ? "" : c.category)}>
              <div className="flex items-baseline justify-between gap-2 text-[12.5px]">
                <span className={`truncate ${category === c.category ? "font-bold text-ink" : "font-semibold"}`}>{c.category}</span>
                <span className="shrink-0 text-soft">{money(c.total)} · {c.count}</span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-mist/60">
                <div className="h-full rounded-full bg-pine-500" style={{ width: `${Math.max(2, (n(c.total) / maxCat) * 100)}%` }} />
              </div>
            </button>
          ))}
        </Panel>
      )}

      <Panel className="overflow-x-auto">
        {list.isLoading ? (
          <p className="p-4 text-sm text-soft">Loading…</p>
        ) : list.isError ? (
          <p className="p-4 text-sm text-rust-700">{(list.error as Error).message}</p>
        ) : rows.length === 0 ? (
          <EmptyState icon={<Coins className="h-5 w-5" />} title="No expenses found" body={canManage ? "Nothing matches these filters. Use “Add expense” to record one." : "Nothing matches these filters."}
            action={canManage ? <Btn onClick={() => setEditing("new")}><Plus className="h-4 w-4" /> Add expense</Btn> : undefined} />
        ) : (
          <table className="w-full min-w-[860px]">
            <thead>
              <tr>
                <th className={thCls()}>Date</th><th className={thCls()}>Category</th><th className={thCls()}>Description</th>
                <th className={thCls()}>Paid to</th><th className={thCls()}>Method</th><th className={`${thCls()} text-right`}>Amount</th><th className={thCls()} />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={`border-t border-mist ${r.voided ? "opacity-60" : ""}`}>
                  <td className={`${tdCls()} whitespace-nowrap`}>{fmtDate(r.expense_date)}</td>
                  <td className={tdCls()}><Chip>{r.category}</Chip></td>
                  <td className={tdCls()}>
                    <div className={`font-semibold ${r.voided ? "line-through" : ""}`}>{r.description}</div>
                    {(r.reference || r.recorded_by) && (
                      <div className="text-[11.5px] text-soft">{[r.reference && `Ref ${r.reference}`, r.recorded_by && `by ${r.recorded_by}`].filter(Boolean).join(" · ")}</div>
                    )}
                    {r.voided && <div className="text-[11.5px] text-rust-700">Voided: {r.void_reason}</div>}
                  </td>
                  <td className={tdCls()}>{r.payee || "—"}</td>
                  <td className={tdCls()}>{r.payment_method}</td>
                  <td className={`${tdCls()} whitespace-nowrap text-right font-semibold ${r.voided ? "line-through" : ""}`}>{money(r.amount)}</td>
                  <td className={`${tdCls()} whitespace-nowrap text-right`}>
                    {r.voided ? <Chip tone="gold">Voided</Chip> : canManage && (
                      <>
                        <Btn size="sm" variant="ghost" onClick={() => setEditing(r)}><Pencil className="h-3.5 w-3.5" /> Edit</Btn>
                        <Btn size="sm" variant="ghost" onClick={() => setVoiding(r)}><Ban className="h-3.5 w-3.5" /> Void</Btn>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {(page > 0 || rows.length === PAGE_SIZE) && (
          <div className="flex items-center justify-between gap-2 border-t border-mist p-3 text-[12.5px] text-soft">
            <Btn size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>Previous</Btn>
            <span>Page {page + 1}</span>
            <Btn size="sm" variant="ghost" disabled={rows.length < PAGE_SIZE} onClick={() => setPage((p) => p + 1)}>Next</Btn>
          </div>
        )}
      </Panel>

      {editing && <ExpenseModal expense={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      {voiding && <VoidModal expense={voiding} onClose={() => setVoiding(null)} />}
    </div>
  );
}

/* ------------------------------------------------------------ add / edit */
function useRefreshExpenses() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ["expenses"] });
    qc.invalidateQueries({ queryKey: ["expenses-summary"] });
  };
}

function ExpenseModal({ expense, onClose }: { expense: ExpenseRow | null; onClose: () => void }) {
  const { toast } = useApp();
  const refresh = useRefreshExpenses();
  const [date, setDate] = useState(expense?.expense_date ?? todayStr());
  const [cat, setCat] = useState(expense?.category ?? "");
  const [desc, setDesc] = useState(expense?.description ?? "");
  const [amount, setAmount] = useState(expense ? String(n(expense.amount)) : "");
  const [payee, setPayee] = useState(expense?.payee ?? "");
  const [method, setMethod] = useState(expense?.payment_method ?? "Cash");
  const [ref, setRef] = useState(expense?.reference ?? "");
  const [notes, setNotes] = useState(expense?.notes ?? "");

  const amt = Number(amount);
  const valid = !!date && !!cat && desc.trim().length > 0 && Number.isFinite(amt) && amt > 0;

  const save = useMutation({
    mutationFn: () => {
      const body = {
        p_date: date, p_category: cat, p_description: desc.trim(), p_amount: amt,
        p_payee: payee.trim() || undefined, p_method: method, p_reference: ref.trim() || undefined, p_notes: notes.trim() || undefined,
      };
      return expense ? callRpc("update_expense", { p_id: expense.id, ...body }) : callRpc("add_expense", body);
    },
    onSuccess: () => { toast(expense ? "Expense updated" : "Expense recorded"); refresh(); onClose(); },
    onError: (e: Error) => toast(e.message, "warn"),
  });

  return (
    <Modal
      title={expense ? "Edit expense" : "Add expense"} kicker="Expenses" onClose={onClose} closeOnBackdrop={false}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
          <Btn onClick={() => save.mutate()} disabled={!valid} busy={save.isPending}>{expense ? "Save changes" : "Record expense"}</Btn>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Date" required><TextInput type="date" value={date} max={todayStr()} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Amount (ETB)" required><TextInput type="number" inputMode="decimal" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" /></Field>
        <Field label="Category" required className="sm:col-span-2">
          <Select value={cat} onChange={(e) => setCat(e.target.value)}>
            <option value="">Choose a category…</option>
            {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </Select>
        </Field>
        <Field label="What was it for?" required className="sm:col-span-2"><TextInput value={desc} maxLength={200} onChange={(e) => setDesc(e.target.value)} placeholder="e.g. Electricity bill for October" /></Field>
        <Field label="Paid to"><TextInput value={payee} maxLength={120} onChange={(e) => setPayee(e.target.value)} placeholder="Supplier or person" /></Field>
        <Field label="Payment method">
          <Select value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m} value={m}>{m}</option>)}</Select>
        </Field>
        <Field label="Receipt / reference no." className="sm:col-span-2"><TextInput value={ref} maxLength={80} onChange={(e) => setRef(e.target.value)} placeholder="Optional" /></Field>
        <Field label="Notes" className="sm:col-span-2"><TextInput value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" /></Field>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ void */
function VoidModal({ expense, onClose }: { expense: ExpenseRow; onClose: () => void }) {
  const { toast } = useApp();
  const refresh = useRefreshExpenses();
  const [reason, setReason] = useState("");
  const doVoid = useMutation({
    mutationFn: () => callRpc("void_expense", { p_id: expense.id, p_reason: reason.trim() }),
    onSuccess: () => { toast("Expense voided"); refresh(); onClose(); },
    onError: (e: Error) => toast(e.message, "warn"),
  });
  return (
    <Modal
      title="Void this expense?" kicker="Expenses" onClose={onClose} closeOnBackdrop={false}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
          <Btn onClick={() => doVoid.mutate()} disabled={reason.trim().length < 3} busy={doVoid.isPending}>Void expense</Btn>
        </>
      }
    >
      <p className="mb-3 text-sm">
        <span className="font-semibold">{expense.description}</span> — {money(expense.amount)} on {fmtDate(expense.expense_date)}.
        It stays in the record but no longer counts toward totals, and can't be edited afterwards.
      </p>
      <Field label="Reason" required><TextInput value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Entered twice by mistake" /></Field>
    </Modal>
  );
}
