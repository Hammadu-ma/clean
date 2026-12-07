import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banknote, Check, Copy, Download, FileDown, Pencil, Plus, Receipt, Search, Trash2, Wallet } from "lucide-react";
import { useApp } from "../store";
import { hasPermission } from "../rbac";
import { callRpc } from "../lib/http";
import { buildXlsx, downloadBlob } from "../lib/tabular";
import { Btn, Chip, EmptyState, Field, Modal, PageHead, Panel, Select, Stat, Tabs, TextInput, tdCls, thCls, useConfirm } from "../ui";
import { AccessDenied } from "./Auth";

/* ------------------------------------------------------------------ types */
interface PayItem { id: string; kind: "allowance" | "deduction"; label: string; amount: number }
interface StaffRow { profile_id: string; full_name: string; role: string; base_salary: number | null; items: PayItem[]; bank_name: string | null; account_number: string | null; account_holder: string | null }
interface RunRow { id: string; period: string; status: "draft" | "paid"; paid_at: string | null; staff_count: number; total_net: number }
interface LineItem { kind: "allowance" | "deduction"; label: string; amount: number }
interface LineRow {
  line_id: string; profile_id: string; full_name: string; role: string; period: string; status: "draft" | "paid";
  base_salary: number; allowances: number; deductions: number; extra_deduction: number; net: number;
  note: string | null; items: LineItem[];
  bank_name: string | null; account_number: string | null; account_holder: string | null;
}
interface Payslip {
  period: string; paid_at: string | null; base_salary: number; allowances: number; deductions: number;
  extra_deduction: number; net: number; note: string | null; items: LineItem[];
}

/* ---------------------------------------------------------------- helpers */
const n = (v: unknown) => Number(v ?? 0) || 0;
const money = (v: unknown) => `${n(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ETB`;
const monthLabel = (period: string) => {
  const [y, m] = period.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
};
const thisMonth = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 7); // Ethiopia is UTC+3

const BANKS = [
  "Commercial Bank of Ethiopia", "Awash Bank", "Dashen Bank", "Bank of Abyssinia", "Wegagen Bank", "Abay Bank",
  "Nib International Bank", "Cooperative Bank of Oromia", "Zemen Bank", "Hibret Bank", "Oromia Bank", "Berhan Bank",
  "Bunna Bank", "Lion International Bank", "Enat Bank", "Telebirr",
];

/** Copies text to the clipboard (with a fallback for browsers/contexts that block the async API). */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch { return false; }
  }
}

/** Small copy button: copies `text`, flashes a tick, and tells the user what was copied. */
function CopyBtn({ text, what, label }: { text: string; what: string; label?: string }) {
  const { toast } = useApp();
  const [done, setDone] = useState(false);
  return (
    <button type="button" aria-label={`Copy ${what}`} title={`Copy ${what}`}
      className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border px-1.5 py-1 text-[11.5px] font-semibold transition ${done ? "border-pine-400 bg-pine-100 text-pine-800 dark:text-mint-100" : "border-mist bg-card text-soft hover:border-pine-300 hover:text-ink"}`}
      onClick={async (e) => {
        e.stopPropagation();
        if (await copyText(text)) { setDone(true); toast(`Copied ${what}`); setTimeout(() => setDone(false), 1500); }
        else toast("Couldn't copy — select the text and copy it manually.", "warn");
      }}>
      {done ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}{label}
    </button>
  );
}

/** Bank + account number with a one-tap copy. */
function BankCell({ bank, account, holder }: { bank: string | null; account: string | null; holder?: string | null }) {
  if (!account && !bank) return <Chip tone="gold">Not set</Chip>;
  return (
    <div className="min-w-[170px]">
      <p className="text-[11.5px] text-soft">{bank || "Bank not set"}{holder ? ` · ${holder}` : ""}</p>
      {account ? (
        <div className="mt-0.5 flex items-center gap-1.5">
          <span className="font-mono text-[13px] font-semibold tracking-wide text-ink">{account}</span>
          <CopyBtn text={account} what="account number" />
        </div>
      ) : <Chip tone="gold">No account number</Chip>}
    </div>
  );
}

function sumItems(items: PayItem[], kind: PayItem["kind"]) {
  return items.filter((i) => i.kind === kind).reduce((s, i) => s + n(i.amount), 0);
}

/* ============================================================ admin: payroll */
export function PayrollPage() {
  const { db, currentUser } = useApp();
  const allowed = hasPermission(db, currentUser, "payroll.manage");
  const [tab, setTab] = useState<"salaries" | "runs">("salaries");
  const [editing, setEditing] = useState<string | null>(null);
  const [openRun, setOpenRun] = useState<string | null>(null);

  if (!allowed) {
    return <AccessDenied required="payroll.manage" reason="Your role doesn't include this permission. Ask an administrator to grant it in Roles & permissions." />;
  }

  return (
    <div className="space-y-4">
      <PageHead kicker="Payroll" title="Staff payroll" sub="Set each staff member's monthly salary, then run payroll for a month and mark it paid. Paid payslips appear to staff automatically." />
      <Tabs
        tabs={[
          { id: "salaries", label: "Salaries", icon: <Wallet className="h-4 w-4" /> },
          { id: "runs", label: "Monthly payroll", icon: <Receipt className="h-4 w-4" /> },
        ]}
        active={tab}
        onChange={(id) => setTab(id as "salaries" | "runs")}
      />
      {tab === "salaries" ? <SalariesTab onEdit={setEditing} /> : <RunsTab onOpen={setOpenRun} />}
      {editing && <StaffPayModal profileId={editing} onClose={() => setEditing(null)} />}
      {openRun && <RunModal runId={openRun} onClose={() => setOpenRun(null)} />}
    </div>
  );
}

/* ---------------------------------------------------------- salaries tab */
function SalariesTab({ onEdit }: { onEdit: (id: string) => void }) {
  const { toast, db } = useApp();
  const q = useQuery({ queryKey: ["payroll-staff"], queryFn: () => callRpc<StaffRow[]>("get_payroll_staff") });
  const rows = q.data ?? [];
  const [search, setSearch] = useState("");
  const [pdfBusy, setPdfBusy] = useState(false);
  const term = search.trim().toLowerCase();
  const shown = term
    ? rows.filter((r) => `${r.full_name} ${r.role} ${r.bank_name ?? ""} ${r.account_number ?? ""} ${r.account_holder ?? ""}`.toLowerCase().includes(term))
    : rows;
  const total = rows.reduce((s, r) => s + (r.base_salary == null ? 0 : n(r.base_salary) + sumItems(r.items, "allowance") - sumItems(r.items, "deduction")), 0);
  const missing = rows.filter((r) => r.base_salary == null).length;

  /** Salary list PDF (respects the search): same look as the other list PDFs. */
  const exportPdf = async () => {
    if (pdfBusy) return;
    if (!shown.length) { toast("There is no staff to export.", "warn"); return; }
    setPdfBusy(true);
    try {
      const [{ buildTablePdf }, { loadSchoolLogo }] = await Promise.all([import("../lib/tablePdf"), import("../lib/pdfLogo")]);
      const fmt = (v: unknown) => n(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const calc = (r: StaffRow) => {
        const a = sumItems(r.items, "allowance"), d = sumItems(r.items, "deduction");
        return { a, d, net: r.base_salary == null ? null : n(r.base_salary) + a - d };
      };
      const t = shown.reduce((acc, r) => {
        const c = calc(r);
        return { base: acc.base + n(r.base_salary), a: acc.a + c.a, d: acc.d + c.d, net: acc.net + (c.net ?? 0) };
      }, { base: 0, a: 0, d: 0, net: 0 });
      const { doc } = await buildTablePdf(
        [
          { key: "name", label: "Staff", w: 40, align: "left", bold: true, subKey: "role" },
          { key: "bank", label: "Bank account", w: 38, align: "left", subKey: "account" },
          { key: "base", label: "Base (ETB)", w: 20, align: "right" },
          { key: "allow", label: "Allowances (ETB)", w: 22, align: "right" },
          { key: "ded", label: "Deductions (ETB)", w: 22, align: "right" },
          { key: "net", label: "Net (ETB)", w: 24, align: "right", bold: true },
        ],
        shown.map((r) => {
          const c = calc(r);
          return {
            name: r.full_name, role: r.role,
            bank: r.bank_name ?? "—", account: r.account_number ?? "No account",
            base: r.base_salary == null ? "Not set" : fmt(r.base_salary), allow: fmt(c.a), ded: fmt(c.d),
            net: c.net == null ? "—" : fmt(c.net),
          };
        }),
        {
          totalRow: { name: "Total", role: "", bank: "", account: "", base: fmt(t.base), allow: fmt(t.a), ded: fmt(t.d), net: fmt(t.net) },
          stats: [
            { value: String(shown.length), label: "Staff", accent: "gold" },
            { value: fmt(t.base + t.a), label: "Gross (ETB)", accent: "pine" },
            { value: fmt(t.d), label: "Deductions (ETB)", accent: "rose" },
            { value: fmt(t.net), label: "Monthly net (ETB)", accent: "gold" },
          ],
          meta: {
            schoolName: db.settings.schoolName ?? "", motto: db.settings.motto ?? "",
            logo: await loadSchoolLogo(db.settings),
            title: "Staff Salaries",
            subtitle: ["Monthly salary list", term ? `Search "${search.trim()}"` : ""].filter(Boolean).join("  |  "),
            generatedText: new Date().toISOString().slice(0, 10), pageLabel: "Page", generatedLabel: "Generated", orientation: "landscape",
          },
        },
      );
      doc.save(`staff-salaries-${new Date().toISOString().slice(0, 10)}.pdf`);
    } catch (e) {
      toast((e as Error).message || "Could not create the PDF.", "warn");
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 sm:gap-3">
        <Stat relaxed label="Staff" value={rows.length} icon={<Wallet className="h-4.5 w-4.5" />} />
        <Stat relaxed label="Monthly net total" value={money(total)} icon={<Banknote className="h-4.5 w-4.5" />} />
        <Stat relaxed label="No salary set" value={missing} tone={missing ? "gold" : "pine"} sub={missing ? "Skipped in payroll runs" : "All set"} />
      </div>
      <Panel className="overflow-x-auto">
        <div className="flex flex-wrap items-center gap-2 border-b border-mist px-4 py-3">
          <div className="relative min-w-[200px] flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
            <TextInput value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, role, bank or account…" className="!pl-9" />
          </div>
          <Btn variant="outline" onClick={exportPdf} busy={pdfBusy} disabled={!shown.length}><FileDown className="h-4 w-4" /> PDF</Btn>
        </div>
        {q.isLoading ? (
          <p className="p-4 text-sm text-soft">Loading…</p>
        ) : rows.length === 0 ? (
          <EmptyState icon={<Wallet className="h-5 w-5" />} title="No staff yet" body="Active admin and teacher accounts appear here." />
        ) : shown.length === 0 ? (
          <EmptyState icon={<Search className="h-5 w-5" />} title="No match" body="No staff match your search." />
        ) : (
          <table className="w-full min-w-[820px]">
            <thead>
              <tr>
                <th className={thCls()}>Name</th><th className={thCls()}>Role</th><th className={thCls()}>Bank account</th><th className={thCls()}>Base salary</th>
                <th className={thCls()}>Allowances</th><th className={thCls()}>Deductions</th><th className={thCls()}>Net</th><th className={thCls()} />
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const a = sumItems(r.items, "allowance");
                const d = sumItems(r.items, "deduction");
                return (
                  <tr key={r.profile_id} className="border-t border-mist">
                    <td className={`${tdCls()} font-semibold`}>{r.full_name}</td>
                    <td className={tdCls()}><Chip>{r.role}</Chip></td>
                    <td className={tdCls()}><BankCell bank={r.bank_name} account={r.account_number} holder={r.account_holder} /></td>
                    <td className={tdCls()}>{r.base_salary == null ? <Chip tone="gold">Not set</Chip> : money(r.base_salary)}</td>
                    <td className={tdCls()}>{money(a)}</td>
                    <td className={tdCls()}>{money(d)}</td>
                    <td className={`${tdCls()} font-semibold`}>{r.base_salary == null ? "—" : money(n(r.base_salary) + a - d)}</td>
                    <td className={`${tdCls()} text-right`}>
                      <Btn size="sm" variant="soft" onClick={() => onEdit(r.profile_id)}><Pencil className="h-3.5 w-3.5" /> Edit</Btn>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Panel>
    </div>
  );
}

/* ------------------------------------------------ edit salary + items modal */
function StaffPayModal({ profileId, onClose }: { profileId: string; onClose: () => void }) {
  const { toast } = useApp();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["payroll-staff"], queryFn: () => callRpc<StaffRow[]>("get_payroll_staff") });
  const row = q.data?.find((r) => r.profile_id === profileId);
  const [salary, setSalary] = useState<string | null>(null);
  const [kind, setKind] = useState<"allowance" | "deduction">("allowance");
  const [label, setLabel] = useState("");
  const [amount, setAmount] = useState("");
  const [bank, setBank] = useState<string | null>(null);
  const [acct, setAcct] = useState<string | null>(null);
  const [holder, setHolder] = useState<string | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: ["payroll-staff"] });
  const onError = (e: Error) => toast(e.message, "warn");

  const saveSalary = useMutation({
    mutationFn: () => callRpc("set_staff_pay", { p_profile_id: profileId, p_base_salary: n(salary ?? row?.base_salary) }),
    onSuccess: () => { toast("Salary saved"); setSalary(null); refresh(); },
    onError,
  });
  const saveBank = useMutation({
    mutationFn: () => callRpc("set_staff_bank", {
      p_profile_id: profileId,
      p_bank_name: (bank ?? row?.bank_name ?? "").trim(),
      p_account_number: (acct ?? row?.account_number ?? "").trim(),
      p_account_holder: (holder ?? row?.account_holder ?? "").trim(),
    }),
    onSuccess: () => { toast("Bank account saved"); setBank(null); setAcct(null); setHolder(null); refresh(); },
    onError,
  });
  const addItem = useMutation({
    mutationFn: () => callRpc("add_payroll_item", { p_profile_id: profileId, p_kind: kind, p_label: label, p_amount: n(amount) }),
    onSuccess: () => { setLabel(""); setAmount(""); refresh(); },
    onError,
  });
  const delItem = useMutation({
    mutationFn: (id: string) => callRpc("delete_payroll_item", { p_id: id }),
    onSuccess: refresh,
    onError,
  });

  if (!row) return null;
  const shown = salary ?? (row.base_salary == null ? "" : String(row.base_salary));
  const bankShown = bank ?? row.bank_name ?? "";
  const acctShown = acct ?? row.account_number ?? "";
  const holderShown = holder ?? row.account_holder ?? "";
  const bankDirty = bank !== null || acct !== null || holder !== null;

  return (
    <Modal title={row.full_name} kicker="Salary, bank account & recurring items" onClose={onClose}>
      <div className="space-y-5">
        <div className="flex items-end gap-2">
          <Field label="Monthly base salary (ETB)" className="flex-1">
            <TextInput type="number" inputMode="decimal" min={0} step="0.01" value={shown} onChange={(e) => setSalary(e.target.value)} placeholder="0.00" />
          </Field>
          <Btn variant="gold" busy={saveSalary.isPending} disabled={shown === "" || n(shown) < 0} onClick={() => saveSalary.mutate()}>Save</Btn>
        </div>

        <div className="rounded-lg border border-mist p-3">
          <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.1em] text-soft">Bank account (for paying salary)</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="Bank">
              <TextInput list="payroll-banks" value={bankShown} onChange={(e) => setBank(e.target.value)} placeholder="Choose or type a bank" maxLength={80} />
              <datalist id="payroll-banks">{BANKS.map((b) => <option key={b} value={b} />)}</datalist>
            </Field>
            <Field label="Account holder"><TextInput value={holderShown} onChange={(e) => setHolder(e.target.value)} placeholder={row.full_name} maxLength={120} /></Field>
          </div>
          <div className="mt-2 flex items-end gap-2">
            <Field label="Account number" className="flex-1"><TextInput inputMode="numeric" value={acctShown} onChange={(e) => setAcct(e.target.value)} placeholder="e.g. 1000123456789" maxLength={39} /></Field>
            {acctShown && <CopyBtn text={acctShown} what="account number" label="Copy" />}
            <Btn variant="gold" busy={saveBank.isPending} disabled={!bankDirty} onClick={() => saveBank.mutate()}>Save</Btn>
          </div>
        </div>

        <div>
          <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.1em] text-soft">Allowances & deductions (applied every month)</p>
          {row.items.length === 0 ? (
            <p className="text-sm text-soft">None yet.</p>
          ) : (
            <ul className="divide-y divide-mist rounded-lg border border-mist">
              {row.items.map((i) => (
                <li key={i.id} className="flex items-start justify-between gap-2 px-3 py-2 text-sm">
                  <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                    <Chip tone={i.kind === "allowance" ? "pine" : "rust"}>{i.kind === "allowance" ? "Allowance" : "Deduction"}</Chip>
                    <span className="min-w-0 break-words">{i.label}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2 whitespace-nowrap font-semibold">
                    {i.kind === "deduction" ? "−" : "+"}{money(i.amount)}
                    <button aria-label="Remove" className="text-soft hover:text-rust" onClick={() => delItem.mutate(i.id)}><Trash2 className="h-4 w-4" /></button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-3 grid grid-cols-2 items-end gap-2 sm:grid-cols-[110px_1fr_110px_auto]">
            <div className="max-sm:order-1">
              <Select value={kind} onChange={(e) => setKind(e.target.value as "allowance" | "deduction")} aria-label="Type">
                <option value="allowance">Allowance</option>
                <option value="deduction">Deduction</option>
              </Select>
            </div>
            <div className="col-span-2 max-sm:order-3 sm:col-span-1">
              <TextInput value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Name, e.g. Transport, Loan" aria-label="Allowance or deduction name" maxLength={80} />
            </div>
            <div className="max-sm:order-2">
              <TextInput type="number" inputMode="decimal" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount (ETB)" aria-label="Amount" />
            </div>
            <div className="col-span-2 max-sm:order-4 sm:col-span-1">
              <Btn className="max-sm:w-full" variant="outline" busy={addItem.isPending} disabled={!label.trim() || n(amount) <= 0} onClick={() => addItem.mutate()}><Plus className="h-4 w-4" /><span className="sm:hidden">Add</span></Btn>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}

/* -------------------------------------------------------------- runs tab */
function RunsTab({ onOpen }: { onOpen: (id: string) => void }) {
  const { toast } = useApp();
  const qc = useQueryClient();
  const [period, setPeriod] = useState(thisMonth());
  const q = useQuery({ queryKey: ["payroll-runs"], queryFn: () => callRpc<RunRow[]>("get_payroll_runs") });
  const create = useMutation({
    mutationFn: () => callRpc<{ id: string }>("create_payroll_run", { p_period: period }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["payroll-runs"] }); toast("Payroll created"); if (r?.id) onOpen(r.id); },
    onError: (e: Error) => toast(e.message, "warn"),
  });
  const rows = q.data ?? [];

  return (
    <div className="space-y-4">
      <Panel className="flex flex-wrap items-end gap-2 p-4">
        <Field label="Month" className="w-48">
          <TextInput type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
        </Field>
        <Btn variant="gold" busy={create.isPending} disabled={!period} onClick={() => create.mutate()}><Plus className="h-4 w-4" /> Run payroll</Btn>
        <p className="w-full text-xs text-soft">Uses each person's salary and recurring items as they are now. You can add a one-off deduction per person before marking it paid.</p>
      </Panel>
      <Panel className="overflow-x-auto">
        {rows.length === 0 ? (
          <EmptyState icon={<Receipt className="h-5 w-5" />} title="No payroll yet" body="Pick a month above and press Run payroll." />
        ) : (
          <table className="w-full min-w-[520px]">
            <thead><tr><th className={thCls()}>Month</th><th className={thCls()}>Status</th><th className={thCls()}>Staff</th><th className={thCls()}>Total net</th><th className={thCls()} /></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-mist">
                  <td className={`${tdCls()} font-semibold`}>{monthLabel(r.period)}</td>
                  <td className={tdCls()}><Chip tone={r.status === "paid" ? "pine" : "gold"}>{r.status === "paid" ? "Paid" : "Draft"}</Chip></td>
                  <td className={tdCls()}>{r.staff_count}</td>
                  <td className={tdCls()}>{money(r.total_net)}</td>
                  <td className={`${tdCls()} text-right`}><Btn size="sm" variant="soft" onClick={() => onOpen(r.id)}>Open</Btn></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </div>
  );
}

/* ------------------------------------------------------------- run detail */
function RunModal({ runId, onClose }: { runId: string; onClose: () => void }) {
  const { toast, db } = useApp();
  const [pdfBusy, setPdfBusy] = useState(false);
  const qc = useQueryClient();
  const confirm = useConfirm();
  const q = useQuery({ queryKey: ["payroll-run", runId], queryFn: () => callRpc<LineRow[]>("get_payroll_run", { p_run_id: runId }) });
  const [editLine, setEditLine] = useState<LineRow | null>(null);
  const lines = q.data ?? [];
  const period = lines[0]?.period;
  const draft = lines[0]?.status === "draft";

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["payroll-run", runId] });
    qc.invalidateQueries({ queryKey: ["payroll-runs"] });
  };
  const onError = (e: Error) => toast(e.message, "warn");
  const pay = useMutation({ mutationFn: () => callRpc("mark_payroll_run_paid", { p_run_id: runId }), onSuccess: () => { toast("Marked as paid"); refresh(); }, onError });
  const del = useMutation({ mutationFn: () => callRpc("delete_payroll_run", { p_run_id: runId }), onSuccess: () => { refresh(); onClose(); }, onError });

  const totals = lines.reduce(
    (t, l) => ({ base: t.base + n(l.base_salary), a: t.a + n(l.allowances), d: t.d + n(l.deductions) + n(l.extra_deduction), net: t.net + n(l.net) }),
    { base: 0, a: 0, d: 0, net: 0 },
  );

  const exportXlsx = async () => {
    const blob = await buildXlsx([{
      name: period ?? "Payroll",
      header: ["Name", "Role", "Bank", "Account number", "Account holder", "Base salary", "Allowances", "Deductions", "One-off deduction", "Net pay", "Note"],
      rows: [
        ...lines.map((l) => [l.full_name, l.role, l.bank_name ?? "", l.account_number ?? "", l.account_holder ?? "", n(l.base_salary), n(l.allowances), n(l.deductions), n(l.extra_deduction), n(l.net), l.note ?? ""]),
        ["Total", "", "", "", "", totals.base, totals.a, lines.reduce((s, l) => s + n(l.deductions), 0), lines.reduce((s, l) => s + n(l.extra_deduction), 0), totals.net, ""],
      ],
    }]);
    downloadBlob(`payroll-${period}.xlsx`, blob);
  };

  /** Same look as the student list PDF: school header, totals boxes, zebra table. */
  const exportPdf = async () => {
    if (pdfBusy || !lines.length) return;
    setPdfBusy(true);
    try {
      const [{ buildTablePdf }, { loadSchoolLogo }] = await Promise.all([import("../lib/tablePdf"), import("../lib/pdfLogo")]);
      const fmt = (v: unknown) => n(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const dedAll = (l: LineRow) => n(l.deductions) + n(l.extra_deduction);
      const { doc } = await buildTablePdf(
        [
          { key: "name", label: "Staff", w: 40, align: "left", subKey: "role" },
          { key: "bank", label: "Bank account", w: 38, align: "left", subKey: "account" },
          { key: "base", label: "Base (ETB)", w: 20, align: "right" },
          { key: "allow", label: "Allowances (ETB)", w: 22, align: "right" },
          { key: "ded", label: "Deductions (ETB)", w: 22, align: "right" },
          { key: "net", label: "Net pay (ETB)", w: 24, align: "right", bold: true },
        ],
        lines.map((l) => ({
          name: l.full_name, role: [l.role, l.note].filter(Boolean).join(" · "),
          bank: l.bank_name ?? "—", account: l.account_number ?? "No account",
          base: fmt(l.base_salary), allow: fmt(l.allowances), ded: fmt(dedAll(l)), net: fmt(l.net),
        })),
        {
          totalRow: { name: "Total", role: "", bank: "", account: "", base: fmt(totals.base), allow: fmt(totals.a), ded: fmt(totals.d), net: fmt(totals.net) },
          stats: [
            { value: String(lines.length), label: "Staff paid", accent: "gold" },
            { value: fmt(totals.base + totals.a), label: "Gross (ETB)", accent: "pine" },
            { value: fmt(totals.d), label: "Deductions (ETB)", accent: "rose" },
            { value: fmt(totals.net), label: "Net pay (ETB)", accent: "gold" },
          ],
          meta: {
            schoolName: db.settings.schoolName ?? "", motto: db.settings.motto ?? "",
            logo: await loadSchoolLogo(db.settings),
            title: `Staff Payroll — ${period ? monthLabel(period) : ""}`,
            subtitle: draft ? "Draft payroll" : "Paid payroll",
            generatedText: new Date().toISOString().slice(0, 10), pageLabel: "Page", generatedLabel: "Generated", orientation: "landscape",
          },
        },
      );
      doc.save(`payroll-${period}.pdf`);
    } catch (e) {
      toast((e as Error).message || "Could not create the PDF.", "warn");
    } finally {
      setPdfBusy(false);
    }
  };

  /** Tab-separated list ready to paste into a spreadsheet or banking app. */
  const paymentList = () => lines
    .map((l) => [l.full_name, l.bank_name ?? "", l.account_number ?? "", n(l.net).toFixed(2)].join("\t"))
    .join("\n");
  const missingBank = lines.filter((l) => !l.account_number).length;

  const onPay = async () => {
    const ok = await confirm({
      title: `Mark ${period ? monthLabel(period) : "this"} payroll as paid?`,
      body: "Staff will be able to see their payslips, and the amounts can no longer be changed.",
      confirmLabel: "Mark as paid",
    });
    if (ok) pay.mutate();
  };
  const onDelete = async () => {
    const ok = await confirm({ title: "Delete this draft payroll?", body: "You can run payroll for this month again afterwards.", confirmLabel: "Delete", variant: "rust" });
    if (ok) del.mutate();
  };

  return (
    <Modal
      wide
      title={period ? monthLabel(period) : "Payroll"}
      kicker={draft ? "Draft payroll" : "Paid payroll"}
      onClose={onClose}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Btn variant="outline" onClick={exportPdf} busy={pdfBusy} disabled={!lines.length}><FileDown className="h-4 w-4" /> PDF</Btn>
            <Btn variant="outline" onClick={exportXlsx} disabled={!lines.length}><Download className="h-4 w-4" /> Export Excel</Btn>
            {lines.length > 0 && <CopyBtn text={paymentList()} what="payment list (name, bank, account, amount)" label="Copy payment list" />}
          </div>
          {draft && (
            <div className="flex gap-2">
              <Btn variant="soft" onClick={onDelete} busy={del.isPending}><Trash2 className="h-4 w-4" /> Delete draft</Btn>
              <Btn variant="gold" onClick={onPay} busy={pay.isPending}>Mark as paid</Btn>
            </div>
          )}
        </div>
      }
    >
      {missingBank > 0 && <p className="mb-2 rounded-lg bg-gold-100/60 px-3 py-2 text-[12px] text-gold-800">{missingBank} staff member{missingBank !== 1 ? "s have" : " has"} no bank account yet — add it from the Salaries tab (Edit).</p>}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[820px]">
          <thead>
            <tr>
              <th className={thCls()}>Name</th><th className={thCls()}>Bank account</th><th className={thCls()}>Base</th><th className={thCls()}>Allowances</th>
              <th className={thCls()}>Deductions</th><th className={thCls()}>Net pay</th><th className={thCls()} />
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.line_id} className="border-t border-mist">
                <td className={`${tdCls()} font-semibold`}>{l.full_name}{l.note ? <span className="block text-xs font-normal text-soft">{l.note}</span> : null}</td>
                <td className={tdCls()}><BankCell bank={l.bank_name} account={l.account_number} holder={l.account_holder} /></td>
                <td className={tdCls()}>{money(l.base_salary)}</td>
                <td className={tdCls()}>{money(l.allowances)}</td>
                <td className={tdCls()}>{money(n(l.deductions) + n(l.extra_deduction))}</td>
                <td className={`${tdCls()} font-semibold`}><span className="inline-flex items-center gap-1.5">{money(l.net)}<CopyBtn text={n(l.net).toFixed(2)} what="amount" /></span></td>
                <td className={`${tdCls()} text-right`}>{draft && <Btn size="sm" variant="ghost" onClick={() => setEditLine(l)}><Pencil className="h-3.5 w-3.5" /></Btn>}</td>
              </tr>
            ))}
            <tr className="border-t-2 border-mist font-bold">
              <td className={tdCls()}>Total</td><td className={tdCls()} /><td className={tdCls()}>{money(totals.base)}</td><td className={tdCls()}>{money(totals.a)}</td>
              <td className={tdCls()}>{money(totals.d)}</td><td className={tdCls()}>{money(totals.net)}</td><td className={tdCls()} />
            </tr>
          </tbody>
        </table>
      </div>
      {editLine && <LineModal line={editLine} onClose={() => setEditLine(null)} onSaved={refresh} />}
    </Modal>
  );
}

function LineModal({ line, onClose, onSaved }: { line: LineRow; onClose: () => void; onSaved: () => void }) {
  const { toast } = useApp();
  const [extra, setExtra] = useState(String(n(line.extra_deduction) || ""));
  const [note, setNote] = useState(line.note ?? "");
  const save = useMutation({
    mutationFn: () => callRpc("update_payroll_line", { p_line_id: line.line_id, p_extra_deduction: n(extra), p_note: note }),
    onSuccess: () => { onSaved(); onClose(); },
    onError: (e: Error) => toast(e.message, "warn"),
  });
  const preview = n(line.base_salary) + n(line.allowances) - n(line.deductions) - n(extra);
  return (
    <Modal zClass="z-[60]" title={line.full_name} kicker="One-off deduction" onClose={onClose}
      footer={<Btn variant="gold" busy={save.isPending} disabled={n(extra) < 0} onClick={() => save.mutate()}>Save</Btn>}>
      <div className="space-y-3">
        <Field label="Extra deduction this month (ETB)" hint="For example an advance or unpaid leave. Leave empty for none.">
          <TextInput type="number" inputMode="decimal" min={0} step="0.01" value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="0.00" />
        </Field>
        <Field label="Note (optional)">
          <TextInput value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="Shown on the payslip" />
        </Field>
        <p className="text-sm">Net pay: <b>{money(preview)}</b></p>
      </div>
    </Modal>
  );
}

/* =========================================================== staff: payslips */
export function MyPayslipsPage() {
  const { db, currentUser } = useApp();
  const allowed = hasPermission(db, currentUser, "payroll.view_self");
  const q = useQuery({ queryKey: ["my-payslips"], enabled: allowed, queryFn: () => callRpc<Payslip[]>("get_my_payslips") });

  if (!allowed) {
    return <AccessDenied required="payroll.view_self" reason="Your account can't view payslips. Ask an administrator." />;
  }
  const slips = q.data ?? [];

  return (
    <div className="space-y-4">
      <PageHead kicker="Payroll" title="My payslips" sub="Your payslip for a month appears here once the school marks that month's payroll as paid." />
      {q.isLoading ? (
        <p className="text-sm text-soft">Loading…</p>
      ) : slips.length === 0 ? (
        <Panel><EmptyState icon={<Receipt className="h-5 w-5" />} title="No payslips yet" body="Paid months will show up here." /></Panel>
      ) : (
        slips.map((s) => (
          <Panel key={s.period} className="space-y-3 p-4">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold">{monthLabel(s.period)}</h3>
              <Chip tone="pine">Paid{s.paid_at ? ` · ${new Date(s.paid_at).toLocaleDateString("en-GB")}` : ""}</Chip>
            </div>
            <dl className="space-y-1.5 text-sm">
              <Row label="Base salary" value={money(s.base_salary)} />
              {s.items.map((i, idx) => (
                <Row key={idx} label={i.label} value={`${i.kind === "deduction" ? "−" : "+"}${money(i.amount)}`} muted />
              ))}
              {n(s.extra_deduction) > 0 && <Row label={s.note ? `One-off deduction (${s.note})` : "One-off deduction"} value={`−${money(s.extra_deduction)}`} muted />}
              <div className="mt-2 flex justify-between border-t border-mist pt-2 text-base font-bold"><dt>Net pay</dt><dd>{money(s.net)}</dd></div>
            </dl>
          </Panel>
        ))
      )}
    </div>
  );
}

function Row({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className={`flex justify-between ${muted ? "text-soft" : ""}`}>
      <dt>{label}</dt><dd>{value}</dd>
    </div>
  );
}
