import { useEffect, useState } from "react";
import { getLang } from "../lib/i18n";
import { formatCalendarDate } from "../lib/calendar";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Check, Coins, Download, FileDown, Pencil, Plus, Receipt, Settings2, Trash2, Undo2, X } from "lucide-react";
import { useApp } from "../store";
import { hasPermission } from "../rbac";
import { callRpc } from "../lib/http";
import { saveQuickPdf } from "../lib/quickPdf";
import { buildXlsx, downloadBlob } from "../lib/tabular";
import { Btn, Chip, EmptyState, Field, Modal, PageHead, Panel, Select, Stat, TextInput, tdCls, thCls, useConfirm } from "../ui";
import { AccessDenied } from "./Auth";

/* ------------------------------------------------------------------ types */
interface ExpenseRow {
  id: string; expense_date: string; category: string; description: string; amount: number;
  payee: string | null; payment_method: string; reference: string | null; notes: string | null;
  voided: boolean; void_reason: string | null; recorded_by: string | null; created_at: string;
}
interface Category { id: string; name: string; active: boolean; used_count: number }
interface Summary { total: number; count: number; by_category: { category: string; total: number; count: number }[] }

/* ---------------------------------------------------------------- helpers */
const n = (v: unknown) => Number(v ?? 0) || 0;
const money = (v: unknown) => `${n(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ETB`;
const todayStr = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10); // Ethiopia is UTC+3
const fmtDate = (d: string) => {
  const [y, m, day] = d.split("-").map(Number);
  return formatCalendarDate(new Date(y, m - 1, day), { day: true, month: "short", year: true }, getLang());
};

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

function useCategories(enabled = true) {
  return useQuery({
    queryKey: ["expense-categories"],
    queryFn: () => callRpc<Category[]>("get_expense_categories", { p_include_inactive: true }),
    enabled,
  });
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
  const [managingCats, setManagingCats] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const { toast } = useApp();

  const dsearch = useDebounced(search.trim());
  useEffect(() => { setPage(0); }, [from, to, category, dsearch, showVoid]);

  const filters = { p_from: from || undefined, p_to: to || undefined, p_category: category || undefined, p_search: dsearch || undefined };

  const catsQ = useCategories(canView);
  const allCats = catsQ.data ?? [];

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

  const exportPdf = async () => {
    setPdfBusy(true);
    try {
      const all: ExpenseRow[] = [];
      for (let off = 0; off < 20_000; off += 200) {
        const chunk = await callRpc<ExpenseRow[]>("get_expenses", { ...filters, p_include_void: showVoid, p_limit: 200, p_offset: off });
        all.push(...chunk);
        if (chunk.length < 200) break;
      }
      const live = all.filter((r) => !r.voided);
      const fmt = (v: unknown) => n(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const total = live.reduce((s, r) => s + n(r.amount), 0);
      const byCat = new Map<string, number>();
      live.forEach((r) => byCat.set(r.category, (byCat.get(r.category) ?? 0) + n(r.amount)));
      const top = [...byCat.entries()].sort((a, b) => b[1] - a[1])[0];
      await saveQuickPdf({
        settings: db.settings, title: "School Expenses",
        subtitle: [`${from || "start"} – ${to || "today"}`, category && `Category: ${category}`, dsearch && `Search "${dsearch}"`].filter(Boolean).join("  |  "),
        fileName: `expenses-${from || "start"}_to_${to || "today"}.pdf`,
        cols: [
          { label: "Date", w: 15 }, { label: "Category", w: 20 }, { label: "Description", w: 44, wrap: 2 }, { label: "Paid to", w: 24 },
          { label: "Method", w: 15 }, { label: "Amount (ETB)", w: 20, align: "right", bold: true }, { label: "Status", w: 15 },
        ],
        rows: all.map((r) => [r.expense_date, r.category, r.description, r.payee ?? "", r.payment_method, fmt(r.amount), r.voided ? "Voided" : "Recorded"]),
        foot: ["Total", "", "", "", "", fmt(total), ""],
        stats: [
          { value: String(live.length), label: "Expenses", accent: "gold" },
          { value: fmt(total), label: "Total (ETB)", accent: "pine" },
          ...(top ? [{ value: top[0], label: `Top category · ${fmt(top[1])}`, accent: "pine" as const }] : []),
        ],
      });
    } catch (e) {
      toast((e as Error).message || "Could not create the PDF.", "warn");
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHead kicker="Finance" title="School expenses" sub="Every amount the school spends is recorded here. Mistaken entries are voided with a reason, never deleted, so the record stays complete.">
        <div className="flex flex-wrap gap-2">
          <Btn variant="soft" onClick={exportXlsx} busy={exporting}><Download className="h-4 w-4" /> Export</Btn>
          <Btn variant="soft" onClick={exportPdf} busy={pdfBusy}><FileDown className="h-4 w-4" /> PDF</Btn>
          {canManage && <Btn variant="soft" onClick={() => setManagingCats(true)}><Settings2 className="h-4 w-4" /> Categories</Btn>}
          {canManage && <Btn variant="gold" onClick={() => setEditing("new")}><Plus className="h-4 w-4" /> Add expense</Btn>}
        </div>
      </PageHead>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-3 lg:grid-cols-3">
        <Stat relaxed label="Total spent" value={money(sum?.total)} icon={<Coins className="h-4.5 w-4.5" />} tone="rust" sub={preset === "all" ? "All time" : from && to ? `${fmtDate(from)} – ${fmtDate(to)}` : undefined} />
        <Stat relaxed label="Expenses recorded" value={sum?.count ?? 0} icon={<Receipt className="h-4.5 w-4.5" />} />
        <Stat relaxed className="sm:col-span-2 lg:col-span-1" label="Biggest category" value={topCat ? topCat.category : "—"} tone="gold" sub={topCat ? money(topCat.total) : "Nothing recorded"} />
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
              {allCats.map((c) => <option key={c.id} value={c.name}>{c.name}{c.active ? "" : " (archived)"}</option>)}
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
          <p className="p-4 text-sm text-rust-700 dark:text-ember-300">{(list.error as Error).message}</p>
        ) : rows.length === 0 ? (
          <EmptyState icon={<Coins className="h-5 w-5" />} title="No expenses found" body={canManage ? "Nothing matches these filters. Use “Add expense” to record one." : "Nothing matches these filters."}
            action={canManage ? <Btn variant="gold" onClick={() => setEditing("new")}><Plus className="h-4 w-4" /> Add expense</Btn> : undefined} />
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
                    {r.voided && <div className="text-[11.5px] text-rust-700 dark:text-ember-300">Voided: {r.void_reason}</div>}
                  </td>
                  <td className={tdCls()}>{r.payee || "—"}</td>
                  <td className={tdCls()}>{r.payment_method}</td>
                  <td className={`${tdCls()} whitespace-nowrap text-right font-semibold ${r.voided ? "line-through" : ""}`}>{money(r.amount)}</td>
                  <td className={`${tdCls()} whitespace-nowrap text-right`}>
                    {r.voided ? <Chip tone="gold">Voided</Chip> : canManage && (
                      <>
                        <Btn size="sm" variant="soft" onClick={() => setEditing(r)}><Pencil className="h-3.5 w-3.5" /> Edit</Btn>
                        <Btn size="sm" variant="soft" onClick={() => setVoiding(r)}><Ban className="h-3.5 w-3.5" /> Void</Btn>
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
            <Btn size="sm" variant="soft" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>Previous</Btn>
            <span>Page {page + 1}</span>
            <Btn size="sm" variant="soft" disabled={rows.length < PAGE_SIZE} onClick={() => setPage((p) => p + 1)}>Next</Btn>
          </div>
        )}
      </Panel>

      {editing && <ExpenseModal expense={editing === "new" ? null : editing} categories={allCats} onClose={() => setEditing(null)} />}
      {managingCats && <CategoriesModal onClose={() => setManagingCats(false)} />}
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

function ExpenseModal({ expense, categories, onClose }: { expense: ExpenseRow | null; categories: Category[]; onClose: () => void }) {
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
          <Btn variant="soft" onClick={onClose}>Cancel</Btn>
          <Btn variant="gold" onClick={() => save.mutate()} disabled={!valid} busy={save.isPending}>{expense ? "Save changes" : "Record expense"}</Btn>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Date" required><TextInput type="date" value={date} max={todayStr()} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Amount (ETB)" required><TextInput type="number" inputMode="decimal" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" /></Field>
        <Field label="Category" required className="sm:col-span-2">
          <Select value={cat} onChange={(e) => setCat(e.target.value)}>
            <option value="">Choose a category…</option>
            {categories.filter((c) => c.active || c.name === expense?.category).map((c) => <option key={c.id} value={c.name}>{c.name}{c.active ? "" : " (archived)"}</option>)}
          </Select>
          {categories.every((c) => !c.active) && <p className="mt-1 text-[12px] text-rust-700 dark:text-ember-300">No active categories yet. Close this and use “Categories” to add some.</p>}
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
          <Btn variant="soft" onClick={onClose}>Cancel</Btn>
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

/* ------------------------------------------------------- manage categories */
function CategoriesModal({ onClose }: { onClose: () => void }) {
  const { toast } = useApp();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const q = useCategories();
  const [name, setName] = useState("");
  const [editId, setEditId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["expense-categories"] });
    qc.invalidateQueries({ queryKey: ["expenses"] });
    qc.invalidateQueries({ queryKey: ["expenses-summary"] });
  };
  const onError = (e: Error) => toast(e.message, "warn");

  const add = useMutation({
    mutationFn: () => callRpc("add_expense_category", { p_name: name.trim() }),
    onSuccess: () => { toast("Category added"); setName(""); refresh(); }, onError,
  });
  const rename = useMutation({
    mutationFn: () => callRpc("rename_expense_category", { p_id: editId, p_name: editName.trim() }),
    onSuccess: () => { toast("Category renamed"); setEditId(null); refresh(); }, onError,
  });
  const setActive = useMutation({
    mutationFn: (v: { id: string; active: boolean }) => callRpc("set_expense_category_active", { p_id: v.id, p_active: v.active }),
    onSuccess: (_d, v) => { toast(v.active ? "Category restored" : "Category archived"); refresh(); }, onError,
  });
  const del = useMutation({
    mutationFn: (id: string) => callRpc("delete_expense_category", { p_id: id }),
    onSuccess: () => { toast("Category deleted"); refresh(); }, onError,
  });

  const onDelete = async (c: Category) => {
    const ok = await confirm({ title: `Delete “${c.name}”?`, body: "It has never been used, so nothing is lost.", confirmLabel: "Delete", variant: "rust" });
    if (ok) del.mutate(c.id);
  };
  const onArchive = async (c: Category) => {
    const ok = await confirm({ title: `Archive “${c.name}”?`, body: "It disappears from the “Add expense” list but stays on existing entries. You can restore it any time.", confirmLabel: "Archive" });
    if (ok) setActive.mutate({ id: c.id, active: false });
  };

  const cats = q.data ?? [];
  return (
    <Modal title="Expense categories" kicker="Expenses" onClose={onClose} wide footer={<Btn variant="gold" onClick={onClose}>Done</Btn>}>
      <div className="mb-4 flex items-end gap-2">
        <Field label="New category" className="flex-1">
          <TextInput value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="e.g. Library books"
            onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) add.mutate(); }} />
        </Field>
        <Btn variant="gold" onClick={() => add.mutate()} disabled={!name.trim()} busy={add.isPending}><Plus className="h-4 w-4" /> Add</Btn>
      </div>
      {q.isLoading ? <p className="text-sm text-soft">Loading…</p> : cats.length === 0 ? (
        <p className="text-sm text-soft">No categories yet. Add your first one above.</p>
      ) : (
        <ul className="divide-y divide-mist rounded-lg border border-mist">
          {cats.map((c) => (
            <li key={c.id} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center">
              {editId === c.id ? (
                <>
                  <TextInput className="w-full sm:min-w-[160px] sm:flex-1" value={editName} maxLength={60} autoFocus onChange={(e) => setEditName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter" && editName.trim()) rename.mutate(); if (e.key === "Escape") setEditId(null); }} />
                  <div className="flex items-center gap-2">
                    <Btn variant="gold" size="sm" onClick={() => rename.mutate()} disabled={!editName.trim()} busy={rename.isPending}><Check className="h-3.5 w-3.5" /> Save</Btn>
                    <Btn size="sm" variant="ghost" onClick={() => setEditId(null)}><X className="h-3.5 w-3.5" /></Btn>
                  </div>
                </>
              ) : (
                <>
                  <div className="min-w-0 sm:flex-1">
                    <p className={`break-words text-[13.5px] font-semibold ${c.active ? "" : "text-soft line-through"}`}>{c.name}</p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-soft">
                      <span>{n(c.used_count)} used</span>
                      {!c.active && <Chip tone="gold">Archived</Chip>}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1 sm:shrink-0 sm:justify-end">
                    <Btn size="sm" variant="soft" onClick={() => { setEditId(c.id); setEditName(c.name); }}><Pencil className="h-3.5 w-3.5" /> Rename</Btn>
                    {c.active
                      ? <Btn size="sm" variant="soft" onClick={() => onArchive(c)}><Ban className="h-3.5 w-3.5" /> Archive</Btn>
                      : <Btn size="sm" variant="soft" onClick={() => setActive.mutate({ id: c.id, active: true })}><Undo2 className="h-3.5 w-3.5" /> Restore</Btn>}
                    {n(c.used_count) === 0 && <Btn size="sm" variant="soft" onClick={() => onDelete(c)} aria-label="Delete"><Trash2 className="h-3.5 w-3.5" /> <span className="sm:hidden">Delete</span></Btn>}
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-[12px] text-soft">Renaming a category also updates the expenses already recorded under it.</p>
    </Modal>
  );
}
