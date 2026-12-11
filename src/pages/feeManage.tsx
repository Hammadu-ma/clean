import { useEffect, useMemo, useState } from "react";
import { Ban, Pencil, Save, Search, ShieldCheck, Trash2, UserMinus, X } from "lucide-react";
import { useApp } from "../store";
import { useStudents } from "../lib/api";
import { callRpc } from "../lib/http";
import type { StudentRow } from "../lib/api";
import { useFeeGroups, useFeeGroupStudents, useFeeManageActions, useFeeWhitelist } from "../lib/feeManage";
import type { FeeGroup } from "../lib/feeManage";
import { Btn, Chip, EmptyState, Field, Modal, Select, SkeletonPanel, TextInput, useConfirm } from "../ui";
import type { FeeItem } from "../types";
import { FeeWindowFields, checkWindow, windowText } from "./feeWindow";
import type { FeeWindowValue } from "./feeWindow";

const money = (n: number) => `Br ${Number(n || 0).toLocaleString()}`;
const errMsg = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong. Please try again.");
function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

/* ============ Edit one student's fee (used from the ledger) ============ */
export function EditFeeItemModal({ item, studentName, onClose, onSaved }: { item: FeeItem; studentName: string; onClose: () => void; onSaved?: () => void }) {
  const { toast } = useApp();
  const actions = useFeeManageActions();
  const [label, setLabel] = useState(item.label);
  const [amount, setAmount] = useState(item.amount);
  const [win, setWin] = useState<FeeWindowValue>({ from: item.dueFrom ? item.dueFrom.slice(0, 10) : "", to: item.due ? item.due.slice(0, 10) : "", penalty: item.penaltyPerDay ?? 0 });
  const [busy, setBusy] = useState(false);
  const isLate = item.id.startsWith("pen-");

  const save = async () => {
    if (!label.trim() || amount <= 0) { toast("Give the fee a label and a positive amount.", "warn"); return; }
    const bad = checkWindow(win);
    if (bad) { toast(bad, "warn"); return; }
    if (amount < item.paid) { toast(`Amount can't be below what's already paid (${money(item.paid)}).`, "warn"); return; }
    setBusy(true);
    try { await actions.updateItem({ id: item.id, label: label.trim(), amount, due: win.to || null, dueFrom: win.from || null, penaltyPerDay: win.penalty }); toast("Fee updated."); onSaved?.(); onClose(); }
    catch (e) { toast(errMsg(e), "warn"); } finally { setBusy(false); }
  };

  return (
    <Modal title="Edit fee" kicker={studentName} onClose={onClose}
      footer={<><Btn variant="soft" onClick={onClose} disabled={busy}>Cancel</Btn><Btn variant="gold" onClick={save} busy={busy}><Save className="h-4 w-4" /> Save changes</Btn></>}>
      <div className="space-y-3">
        <Field label="Label" required><TextInput value={label} onChange={(e) => setLabel(e.target.value)} maxLength={200} /></Field>
        <Field label="Amount" required hint={item.paid > 0 ? `Paid: ${money(item.paid)}` : undefined}><TextInput type="number" min={item.paid} value={amount} onChange={(e) => setAmount(Number(e.target.value) || 0)} /></Field>
        {isLate
          ? <p className="rounded-lg bg-gold-100/60 px-3 py-2 text-[12px] text-gold-800">This is a late fee. It is calculated automatically from the original fee. To waive it, delete the line from the ledger.</p>
          : <FeeWindowFields value={win} onChange={setWin} />}
        {item.paid > 0 && <p className="rounded-lg bg-gold-100/60 px-3 py-2 text-[12px] text-gold-800">This fee already has payments, so it can be edited but not set below the amount paid.</p>}
      </div>
    </Modal>
  );
}

/* ============ Manage added fees: edit a batch / remove from some ============ */
export function FeeGroupsModal({ onClose }: { onClose: () => void }) {
  const { yearId } = useApp();
  const groups = useFeeGroups(yearId);
  const [open, setOpen] = useState<FeeGroup | null>(null);

  if (open) return <GroupDetailModal group={open} onClose={() => setOpen(null)} onCloseAll={onClose} />;

  return (
    <Modal title="Manage added fees" kicker="Edit a fee for everyone it was added to, or remove it from some students" onClose={onClose} wide
      footer={<Btn variant="soft" onClick={onClose}>Close</Btn>}>
      {groups.isPending ? <SkeletonPanel rows={4} /> : groups.isError ? (
        <p className="py-6 text-center text-[13px] text-rust-700 dark:text-ember-300">{errMsg(groups.error)}</p>
      ) : (groups.data ?? []).length === 0 ? (
        <EmptyState icon={<Pencil className="h-5 w-5" />} title="No fees added yet" body="Fees you add (one by one or in bulk) will be listed here." />
      ) : (
        <div className="space-y-2">
          {(groups.data ?? []).map((g) => (
            <div key={`${g.label}|${g.amount}|${g.dueDate}|${g.dueFrom}|${g.penaltyPerDay}`} className="flex flex-wrap items-center gap-3 rounded-lg border border-mist bg-card p-3">
              <div className="min-w-[160px] flex-1">
                <p className="text-[13.5px] font-bold text-ink">{g.label}</p>
                <p className="text-[11.5px] text-soft">{money(g.amount)} each · {g.dueFrom ? "pay" : "due"} {windowText(g.dueFrom, g.dueDate)}{g.penaltyPerDay > 0 ? ` · late fee ${money(g.penaltyPerDay)}/day` : ""}</p>
              </div>
              <div className="text-right text-[12px] text-soft">
                <p><b className="text-ink">{g.students}</b> student{g.students !== 1 ? "s" : ""}{g.withPayments > 0 && ` · ${g.withPayments} paying`}</p>
                <p>{money(g.collected)} of {money(g.billed)} collected</p>
              </div>
              <Btn size="sm" variant="soft" onClick={() => setOpen(g)}><Pencil className="h-3.5 w-3.5" /> Edit / remove</Btn>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

function GroupDetailModal({ group, onClose, onCloseAll }: { group: FeeGroup; onClose: () => void; onCloseAll: () => void }) {
  const { yearId, toast } = useApp();
  const confirm = useConfirm();
  const actions = useFeeManageActions();
  const students = useFeeGroupStudents(yearId, group);
  const [label, setLabel] = useState(group.label);
  const [amount, setAmount] = useState(group.amount);
  const [win, setWin] = useState<FeeWindowValue>({ from: group.dueFrom ? group.dueFrom.slice(0, 10) : "", to: group.dueDate ? group.dueDate.slice(0, 10) : "", penalty: group.penaltyPerDay ?? 0 });
  const [picked, setPicked] = useState<Set<string> | null>(null);   // null = everyone
  const [find, setFind] = useState("");
  const [busy, setBusy] = useState(false);

  const all = students.data ?? [];
  const shown = useMemo(() => all.filter((s) => s.name.toLowerCase().includes(find.trim().toLowerCase())), [all, find]);
  const sel = picked ?? new Set(all.map((s) => s.feeItemId));
  const selIds = all.filter((s) => sel.has(s.feeItemId)).map((s) => s.feeItemId);
  const toggle = (id: string) => { const n = new Set(sel); if (n.has(id)) n.delete(id); else n.add(id); setPicked(n); };
  const edited = label.trim() !== group.label || amount !== group.amount || (win.to || null) !== (group.dueDate ? group.dueDate.slice(0, 10) : null) || (win.from || null) !== (group.dueFrom ? group.dueFrom.slice(0, 10) : null) || win.penalty !== (group.penaltyPerDay ?? 0);

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    try { toast(await fn()); await students.refetch(); } catch (e) { toast(errMsg(e), "warn"); } finally { setBusy(false); }
  };

  const applyEdit = () => {
    if (!label.trim() || amount <= 0) { toast("Give the fee a label and a positive amount.", "warn"); return; }
    if (selIds.length === 0) { toast("Select at least one student.", "warn"); return; }
    const bad = checkWindow(win);
    if (bad) { toast(bad, "warn"); return; }
    void run(async () => {
      const r = await actions.updateGroup({ yearId: yearId!, group, label: label.trim(), amount, due: win.to || null, dueFrom: win.from || null, penaltyPerDay: win.penalty, feeItemIds: selIds.length === all.length ? null : selIds });
      return `Updated ${r.updated} fee${r.updated !== 1 ? "s" : ""}${r.skippedAlreadyPaidMore ? ` — ${r.skippedAlreadyPaidMore} skipped (already paid more than the new amount)` : ""}.`;
    }).then(() => { if (selIds.length === all.length) onClose(); });
  };

  const remove = async (whitelist: boolean) => {
    if (selIds.length === 0) { toast("Select at least one student.", "warn"); return; }
    const paying = all.filter((s) => sel.has(s.feeItemId) && s.paid > 0).length;
    const ok = await confirm({
      title: whitelist ? `Remove from ${selIds.length} and stop billing them?` : `Remove "${group.label}" from ${selIds.length} student${selIds.length !== 1 ? "s" : ""}?`,
      body: `${paying > 0 ? `${paying} already ${paying === 1 ? "has" : "have"} payments and will be kept. ` : ""}${whitelist ? "The rest are added to the billing whitelist, so future fees won't be charged to them." : "Their unpaid fee is deleted."}`,
      confirmLabel: whitelist ? "Remove & whitelist" : "Remove fee", variant: "danger",
    });
    if (!ok) return;
    void run(async () => {
      const r = await actions.removeFromStudents(selIds, whitelist, whitelist ? `Removed from ${group.label}` : undefined);
      return `Removed from ${r.removed}${r.keptBecausePaid ? `, ${r.keptBecausePaid} kept (payments recorded)` : ""}${r.whitelisted ? `, ${r.whitelisted} whitelisted` : ""}.`;
    });
  };

  return (
    <Modal title={group.label} kicker="Edit this fee or remove it from some students" onClose={onClose} wide
      footer={<><Btn variant="soft" onClick={onClose} disabled={busy}>Back</Btn><Btn variant="soft" onClick={onCloseAll} disabled={busy}>Close</Btn>
        <Btn variant="gold" onClick={applyEdit} busy={busy} disabled={!edited}><Save className="h-4 w-4" /> Apply edit to {selIds.length}</Btn></>}>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Label"><TextInput value={label} onChange={(e) => setLabel(e.target.value)} maxLength={200} /></Field>
        <Field label="Amount"><TextInput type="number" min={0} value={amount} onChange={(e) => setAmount(Number(e.target.value) || 0)} /></Field>
      </div>
      <FeeWindowFields className="mt-2" value={win} onChange={setWin} />

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
          <TextInput className="pl-9" placeholder="Find student…" value={find} onChange={(e) => setFind(e.target.value)} />
        </div>
        <Btn size="sm" variant="outline" onClick={() => setPicked(new Set(all.map((s) => s.feeItemId)))}>Select all</Btn>
        <Btn size="sm" variant="outline" onClick={() => setPicked(new Set())}>None</Btn>
        <span className="text-[12px] text-soft">{selIds.length} of {all.length} selected</span>
      </div>

      <div className="mt-2 max-h-[40vh] overflow-auto rounded-lg border border-mist">
        {students.isPending ? <div className="p-3"><SkeletonPanel bare rows={4} /></div> : shown.length === 0 ? (
          <p className="p-4 text-center text-[12.5px] text-soft">No students.</p>
        ) : shown.map((s) => (
          <label key={s.feeItemId} className="flex cursor-pointer items-center gap-3 border-b border-mist px-3 py-2 last:border-b-0 hover:bg-pine-50/60">
            <input type="checkbox" checked={sel.has(s.feeItemId)} onChange={() => toggle(s.feeItemId)} />
            <span className="flex-1 text-[13px] font-semibold text-ink">{s.name}</span>
            {s.paid > 0 ? <Chip tone={s.paid >= s.amount ? "pine" : "gold"}>{s.paid >= s.amount ? "Paid" : `Paid ${money(s.paid)}`}</Chip> : <Chip tone="rust">Unpaid</Chip>}
          </label>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Btn size="sm" variant="dangerSoft" disabled={busy || selIds.length === 0} onClick={() => remove(false)}><Trash2 className="h-3.5 w-3.5" /> Remove from selected</Btn>
        <Btn size="sm" variant="dangerSoft" disabled={busy || selIds.length === 0} onClick={() => remove(true)}><Ban className="h-3.5 w-3.5" /> Remove & whitelist</Btn>
        <p className="text-[11.5px] text-soft">Fees with payments are never deleted.</p>
      </div>
    </Modal>
  );
}

/* ============ Billing whitelist ============ */
export function FeeWhitelistModal({ onClose }: { onClose: () => void }) {
  const { yearId, toast } = useApp();
  const confirm = useConfirm();
  const actions = useFeeManageActions();
  const [view, setView] = useState<"list" | "add">("list");
  const [search, setSearch] = useState("");
  const q = useDebounced(search);
  const list = useFeeWhitelist(q, 0, 100);

  const [find, setFind] = useState("");
  const term = useDebounced(find);
  const { db } = useApp();
  const [classId, setClassId] = useState("");
  const [sectionId, setSectionId] = useState("");
  const [spage, setSpage] = useState(0);
  const PAGE = 50;
  const students = useStudents({ search: term, classId: classId || undefined, sectionId: sectionId || undefined, page: spage, pageSize: PAGE });
  const cls = db.classes.find((c) => c.id === classId);
  useEffect(() => { setSpage(0); }, [term, classId, sectionId]);
  const [picked, setPicked] = useState<Map<string, string>>(new Map());
  const [loadingAll, setLoadingAll] = useState(false);

  /** Select every student matching the current search/class/section, across all pages. */
  const selectAllMatching = async () => {
    setLoadingAll(true);
    try {
      const next = new Map(picked);
      for (let off = 0; off < 5000; off += 200) {
        const rows = await callRpc<StudentRow[]>("list_students", {
          p_year_id: yearId, p_class_id: classId || null, p_section_id: sectionId || null, p_status: "active",
          p_search: term.trim() || null, p_sort: "name", p_limit: 200, p_offset: off,
        });
        rows.forEach((r) => next.set(r.student_id, r.full_name));
        if (rows.length < 200) break;
      }
      if (next.size > 500) { toast("You can whitelist up to 500 students at once — narrow by class or section.", "warn"); return; }
      setPicked(next);
    } catch (e) { toast(errMsg(e), "warn"); } finally { setLoadingAll(false); }
  };
  const selectPage = () => setPicked((p) => { const n = new Map(p); students.rows.forEach((r) => n.set(r.student_id, r.full_name)); return n; });
  const [reason, setReason] = useState("");
  const [scope, setScope] = useState<"all" | "year">("all");
  const [waive, setWaive] = useState(false);
  const [busy, setBusy] = useState(false);

  const toggle = (id: string, name: string) => setPicked((p) => { const n = new Map(p); if (n.has(id)) n.delete(id); else n.set(id, name); return n; });

  const add = async () => {
    if (picked.size === 0) { toast("Choose at least one student.", "warn"); return; }
    setBusy(true);
    try {
      const r = await actions.whitelistAdd({ studentIds: [...picked.keys()], reason, yearId: scope === "year" ? yearId : null, waiveUnpaid: waive });
      toast(`Whitelisted ${r.added} student${r.added !== 1 ? "s" : ""}${r.waivedUnpaid ? ` · ${r.waivedUnpaid} unpaid fee${r.waivedUnpaid !== 1 ? "s" : ""} removed` : ""}.`);
      setPicked(new Map()); setReason(""); setWaive(false); setView("list");
    } catch (e) { toast(errMsg(e), "warn"); } finally { setBusy(false); }
  };

  const remove = async (id: string, name: string) => {
    const ok = await confirm({ title: `Bill ${name} again?`, body: "They'll be charged by future bulk fees. Existing fees are not changed.", confirmLabel: "Remove from whitelist" });
    if (!ok) return;
    try { await actions.whitelistRemove(id); toast("Removed from whitelist."); } catch (e) { toast(errMsg(e), "warn"); }
  };

  return (
    <Modal title="Billing whitelist" kicker="Students here are never billed — bulk fees and new fees skip them" onClose={onClose} wide
      footer={view === "list"
        ? <><Btn variant="soft" onClick={onClose}>Close</Btn><Btn variant="gold" onClick={() => setView("add")}><ShieldCheck className="h-4 w-4" /> Add students</Btn></>
        : <><Btn variant="soft" onClick={() => setView("list")} disabled={busy}>Back</Btn><Btn variant="gold" onClick={add} busy={busy} disabled={picked.size === 0}><ShieldCheck className="h-4 w-4" /> Whitelist {picked.size || ""} student{picked.size === 1 ? "" : "s"}</Btn></>}>
      {view === "list" ? (<>
        <div className="relative mb-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
          <TextInput className="pl-9" placeholder="Search whitelisted students…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {list.isPending ? <SkeletonPanel rows={4} /> : list.rows.length === 0 ? (
          <EmptyState icon={<ShieldCheck className="h-5 w-5" />} title="Nobody is whitelisted" body="Add students who shouldn't be billed — for example staff children or scholarship students." />
        ) : (
          <div className="space-y-2">
            <p className="text-[12px] text-soft">{list.total} student{list.total !== 1 ? "s" : ""} not billed</p>
            {list.rows.map((w) => (
              <div key={w.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-mist bg-card px-3 py-2.5">
                <div className="min-w-[140px] flex-1">
                  <p className="text-[13px] font-bold text-ink">{w.name}</p>
                  <p className="text-[11.5px] text-soft">{w.reason || "No reason noted"}</p>
                </div>
                <Chip tone={w.yearId ? "gold" : "steel"}>{w.yearId ? "This year only" : "All years"}</Chip>
                <Btn size="sm" variant="soft" onClick={() => remove(w.id, w.name)}><UserMinus className="h-3.5 w-3.5" /> Remove</Btn>
              </div>
            ))}
          </div>
        )}
      </>) : (
        <div className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-3">
            <Field label="Class"><Select value={classId} onChange={(e) => { setClassId(e.target.value); setSectionId(""); }}><option value="">All classes</option>{db.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            <Field label="Section"><Select value={sectionId} onChange={(e) => setSectionId(e.target.value)} disabled={!classId}><option value="">All sections</option>{cls?.sections.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
            <Field label="Search"><TextInput placeholder="Name or reg. no…" value={find} onChange={(e) => setFind(e.target.value)} /></Field>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Btn size="sm" variant="outline" onClick={selectPage} disabled={students.rows.length === 0}>Select this page</Btn>
            <Btn size="sm" variant="soft" onClick={selectAllMatching} busy={loadingAll} disabled={students.total === 0}>Select all {students.total || ""} matching</Btn>
            <Btn size="sm" variant="soft" onClick={() => setPicked(new Map())} disabled={picked.size === 0}>Clear</Btn>
            <span className="text-[12px] text-soft">{picked.size} selected</span>
          </div>
          {picked.size > 0 && picked.size <= 12 && (
            <div className="flex flex-wrap gap-1.5">
              {[...picked.entries()].map(([id, name]) => (
                <button key={id} type="button" onClick={() => toggle(id, name)} className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-pine-100 px-2.5 py-1 text-[12px] font-semibold text-pine-900 dark:text-mint-50">{name} <X className="h-3 w-3" /></button>
              ))}
            </div>
          )}
          <div className="max-h-[34vh] overflow-auto rounded-lg border border-mist">
            {students.isPending ? <p className="p-3 text-[12.5px] text-soft">Loading students…</p> : students.rows.length === 0 ? <p className="p-3 text-[12.5px] text-soft">No students found.</p> : students.rows.map((s) => (
              <label key={s.student_id} className="flex cursor-pointer items-center gap-3 border-b border-mist px-3 py-2 last:border-b-0 hover:bg-pine-50/60">
                <input type="checkbox" checked={picked.has(s.student_id)} onChange={() => toggle(s.student_id, s.full_name)} />
                <span className="flex-1 text-[13px] font-semibold text-ink">{s.full_name}</span>
                <span className="text-[11.5px] text-soft">{s.reg_no}</span>
              </label>
            ))}
          </div>
          {students.pageCount > 1 && (
            <div className="flex items-center justify-center gap-3 text-[12px] text-soft">
              <Btn size="sm" variant="outline" disabled={spage === 0} onClick={() => setSpage(spage - 1)}>Previous</Btn>
              <span>Page {spage + 1} of {students.pageCount} · {students.total} students</span>
              <Btn size="sm" variant="outline" disabled={spage + 1 >= students.pageCount} onClick={() => setSpage(spage + 1)}>Next</Btn>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Reason (optional)"><TextInput value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="e.g. Staff child, scholarship" /></Field>
            <Field label="Applies to"><Select value={scope} onChange={(e) => setScope(e.target.value as "all" | "year")}><option value="all">All academic years</option><option value="year">This academic year only</option></Select></Field>
          </div>
          <label className="flex cursor-pointer items-start gap-2 text-[12.5px] text-ink">
            <input type="checkbox" className="mt-0.5" checked={waive} onChange={(e) => setWaive(e.target.checked)} />
            <span>Also remove their existing <b>unpaid</b> fees. Fees with payments are always kept.</span>
          </label>
        </div>
      )}
    </Modal>
  );
}
