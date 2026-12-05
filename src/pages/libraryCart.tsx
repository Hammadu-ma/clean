import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ScanOverlay, type ScanPhase } from "../ScanOverlay";
import { ArrowLeft, ArrowRight, Banknote, BookOpen, Check, Clock, Copy, Landmark, Minus, Plus, ShoppingCart, Trash2, Upload, X } from "lucide-react";
import { useApp } from "../store";
import { useStudents } from "../lib/api";
import { useLibraryActions, useLibraryMyStudents, useOrderAmounts } from "../lib/library";
import type { LibTx } from "../lib/library";
import { canReadReceipt, readReceipt } from "../lib/receiptOcr";
import type { CartLine, useLibraryCart } from "../lib/libraryCart";
import { getDownloadUrl, isStorageConfigured, uploadFile } from "../lib/storage";
import { Btn, Chip, Field, Modal, Select, TextArea, TextInput } from "../ui";

type Cart = ReturnType<typeof useLibraryCart>;
type Person = { id: string; name: string };

const money = (n: number) => `ETB ${Number(n || 0).toLocaleString()}`;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" }) : "—");
const errMsg = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong. Please try again.");
const maxCopies = (l: CartLine, mgr: boolean) => Math.max(1, Math.min(mgr ? 20 : 5, l.book.copiesAvailable));

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

function Cover({ src, title, className = "" }: { src: string | null; title: string; className?: string }) {
  return src ? <img src={src} alt={title} className={`object-cover ${className}`} /> : (
    <div className={`flex items-center justify-center bg-pine-100 text-pine-700 dark:text-mint-200 ${className}`}><BookOpen className="h-5 w-5" /></div>
  );
}

/** How a purchase was (or will be) paid, as one short label. */
export function payLabel(t: LibTx) {
  if (t.payMode === "loan") return "Loan (pay later)";
  if (t.receiptPath) return "Bank transfer · receipt sent";
  return "Cash";
}

/* ================= Floating cart button ================= */
export function CartFab({ cart, onClick }: { cart: Cart; onClick: () => void }) {
  const [pulse, setPulse] = useState(false);
  const prev = useRef(cart.count);
  useEffect(() => {
    if (cart.count <= prev.current) { prev.current = cart.count; return; }
    prev.current = cart.count;
    let off: ReturnType<typeof setTimeout>;
    const on = setTimeout(() => { setPulse(true); off = setTimeout(() => setPulse(false), 650); }, 0);
    return () => { clearTimeout(on); clearTimeout(off); };
  }, [cart.count]);
  if (cart.count === 0) return null;
  return (
    <div data-cart-fab className="anim-rise fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] right-4 z-40 sm:right-5 lg:bottom-6">
      <button type="button" onClick={onClick} aria-label="Open cart"
        className={`flex cursor-pointer items-center gap-3 rounded-full bg-pine-800 py-2.5 pl-4 pr-5 text-mint-50 shadow-xl ring-1 ring-pine-950/10 transition hover:-translate-y-0.5 hover:bg-pine-700 ${pulse ? "anim-cart-bump" : ""}`}>
        <span className="relative">
          <ShoppingCart className="h-5 w-5" />
          <span key={cart.count} className="anim-pop absolute -right-2.5 -top-2.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-gold-400 px-1 text-[11px] font-extrabold text-pine-950">{cart.count}</span>
        </span>
        <span className="text-left leading-tight"><span className="block text-[11px] opacity-80">View cart</span><span className="block text-[13.5px] font-extrabold">{money(cart.total)}</span></span>
      </button>
    </div>
  );
}

/* ================= Cart drawer ================= */
export function CartDrawer({ cart, mgr, onClose, onCheckout }: { cart: Cart; mgr: boolean; onClose: () => void; onCheckout: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-pine-950/45 backdrop-blur-[2px]" onClick={onClose} />
      <aside className="anim-rise relative flex h-full w-full max-w-md flex-col bg-card shadow-2xl" role="dialog" aria-label="Your cart">
        <div className="flex items-center justify-between border-b border-mist px-5 py-4">
          <div>
            <p className="text-[10.5px] font-bold uppercase tracking-wider text-soft">Library</p>
            <h2 className="text-[18px] font-extrabold text-ink">Your cart{cart.count > 0 && <span className="ml-2 text-[13px] font-semibold text-soft">{cart.count} cop{cart.count === 1 ? "y" : "ies"}</span>}</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close cart" className="cursor-pointer rounded-lg p-2 text-soft hover:bg-pine-50"><X className="h-5 w-5" /></button>
        </div>

        {cart.lines.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-8 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-pine-100 text-pine-700 dark:text-mint-200"><ShoppingCart className="h-6 w-6" /></span>
            <p className="text-[15px] font-bold text-ink">Your cart is empty</p>
            <p className="text-[12.5px] text-soft">Add books from the catalog, then check out once for all of them.</p>
            <Btn variant="soft" className="mt-2" onClick={onClose}>Browse books</Btn>
          </div>
        ) : (<>
          <ul className="flex-1 space-y-3 overflow-auto px-5 py-4">
            {cart.lines.map((l) => {
              const max = maxCopies(l, mgr);
              return (
                <li key={l.book.id} className="flex gap-3 rounded-xl border border-mist bg-paper/50 p-2.5">
                  <Cover src={l.book.thumbnail} title={l.book.title} className="h-20 w-14 shrink-0 rounded-lg" />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <p className="line-clamp-2 text-[13.5px] font-bold leading-snug text-ink">{l.book.title}</p>
                    {l.book.author && <p className="truncate text-[11.5px] text-soft">{l.book.author}</p>}
                    <div className="mt-auto flex items-center justify-between pt-1.5">
                      <div className="inline-flex items-center rounded-lg border border-mist bg-card">
                        <button type="button" aria-label="Fewer copies" disabled={l.qty <= 1} onClick={() => cart.setQty(l.book.id, l.qty - 1, max)} className="cursor-pointer px-2 py-1.5 text-soft hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"><Minus className="h-3.5 w-3.5" /></button>
                        <span className="min-w-6 text-center text-[13px] font-bold text-ink">{l.qty}</span>
                        <button type="button" aria-label="More copies" disabled={l.qty >= max} onClick={() => cart.setQty(l.book.id, l.qty + 1, max)} className="cursor-pointer px-2 py-1.5 text-soft hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"><Plus className="h-3.5 w-3.5" /></button>
                      </div>
                      <p className="text-[13.5px] font-extrabold text-pine-800 dark:text-mint-100">{money(l.qty * l.book.price)}</p>
                    </div>
                    {l.qty >= max && <p className="mt-1 text-[10.5px] text-soft">{mgr ? "That's all that's on the shelf." : "Most copies you can order at once."}</p>}
                  </div>
                  <button type="button" aria-label={`Remove ${l.book.title}`} onClick={() => cart.remove(l.book.id)} className="h-fit cursor-pointer rounded-lg p-1.5 text-soft hover:bg-rust-100 hover:text-rust-700"><Trash2 className="h-4 w-4" /></button>
                </li>
              );
            })}
          </ul>
          <div className="space-y-3 border-t border-mist px-5 py-4">
            <div className="flex items-center justify-between"><span className="text-[13px] font-semibold text-soft">Total</span><span className="text-[20px] font-extrabold text-ink">{money(cart.total)}</span></div>
            <Btn variant="gold" className="w-full" onClick={onCheckout}>Checkout</Btn>
            <button type="button" onClick={() => cart.clear()} className="w-full cursor-pointer text-center text-[12px] font-semibold text-soft hover:text-rust-700">Clear cart</button>
          </div>
        </>)}
      </aside>
    </div>
  );
}

/* ================= Student search (admins) ================= */
function StudentSearch({ onPick }: { onPick: (p: Person) => void }) {
  const [find, setFind] = useState("");
  const term = useDebounced(find);
  const students = useStudents({ search: term, pageSize: 6 });
  return (
    <div className="space-y-1.5">
      <TextInput autoFocus placeholder="Search student name or reg. no…" value={find} onChange={(e) => setFind(e.target.value)} />
      <div className="max-h-44 overflow-auto rounded-lg border border-mist bg-card">
        {students.isPending ? <p className="p-3 text-[12.5px] text-soft">Searching…</p> : students.rows.length === 0 ? <p className="p-3 text-[12.5px] text-soft">No students found.</p> : students.rows.map((s) => (
          <button key={s.student_id} type="button" onClick={() => onPick({ id: s.student_id, name: s.full_name })}
            className="flex w-full cursor-pointer items-center justify-between border-b border-mist px-3 py-2 text-left text-[13px] last:border-b-0 hover:bg-pine-50">
            <span className="font-semibold text-ink">{s.full_name}</span><span className="text-[11.5px] text-soft">{s.reg_no}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/* ================= Checkout ================= */
/* Full-height panel, same shell as the cart (full screen on phones). */
function Screen({ title, kicker, onClose, footer, children }: { title: string; kicker?: string; onClose: () => void; footer: ReactNode; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-pine-950/45 backdrop-blur-[2px]" />
      <section className="anim-rise relative flex h-full w-full max-w-xl flex-col bg-card shadow-2xl" role="dialog" aria-label={title}>
        <div className="flex items-center justify-between border-b border-mist px-5 py-4">
          <div>
            <p className="text-[10.5px] font-bold uppercase tracking-wider text-soft">{kicker ?? "Library"}</p>
            <h2 className="text-[18px] font-extrabold text-ink">{title}</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="cursor-pointer rounded-lg p-2 text-soft hover:bg-pine-50"><X className="h-5 w-5" /></button>
        </div>
        <div className="flex-1 overflow-auto px-5 py-4">{children}</div>
        <div className="flex items-center justify-between gap-2 border-t border-mist px-5 py-4 [&>*:only-child]:ml-auto" style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}>{footer}</div>
      </section>
    </div>
  );
}

export function CheckoutModal({ cart, mgr, onClose }: { cart: Cart; mgr: boolean; onClose: () => void }) {
  const { db, toast } = useApp();
  const actions = useLibraryActions();
  const myStudents = useLibraryMyStudents(!mgr);
  const kids: Person[] = myStudents.data ?? [];

  const [def, setDef] = useState<Person | null>(null);
  const [assign, setAssign] = useState<Record<string, Person>>({});
  const [pickFor, setPickFor] = useState<string | null>(null);      // "all" or a book id (admins)
  const [mode, setMode] = useState<"pay" | "loan">(mgr ? "loan" : "pay");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [step, setStep] = useState<1 | 2>(1);
  const [done, setDone] = useState<{ orders: number; paid: number; remaining: number } | null>(null);
  const [extra, setExtra] = useState<Record<string, string>>({});   // admin: additional fee per book
  const [reading, setReading] = useState(false);
  const [scanPhase, setScanPhase] = useState<ScanPhase | null>(null);
  const [scanDetail, setScanDetail] = useState("");
  const [found, setFound] = useState<{ amount?: number; reference?: string } | null>(null);
  const [paidStr, setPaidStr] = useState("");                         // "" = the full total

  const accounts = db.settings.bankAccounts ?? [];
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [reference, setReference] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const account = accounts.find((a) => a.id === accountId);

  useEffect(() => { if (!mgr && kids.length > 0 && !def) setDef(kids[0]); }, [mgr, kids, def]);
  useEffect(() => () => { if (previewUrl?.startsWith("blob:")) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  const num = (v?: string) => Math.max(0, Math.round((Number(v) || 0) * 100) / 100);
  const studentOf = (bookId: string): Person | null => assign[bookId] ?? def;
  const missing = cart.lines.some((l) => !studentOf(l.book.id));

  const groups = useMemo(() => {
    const m = new Map<string, { student: Person; items: { bookId: string; qty: number; additional: number }[]; total: number }>();
    for (const l of cart.lines) {
      const s = assign[l.book.id] ?? def;
      if (!s) continue;
      const g = m.get(s.id) ?? { student: s, items: [], total: 0 };
      const ad = mgr ? num(extra[l.book.id]) : 0;
      g.items.push({ bookId: l.book.id, qty: l.qty, additional: ad }); g.total += l.qty * l.book.price + ad;
      m.set(s.id, g);
    }
    return [...m.values()];
  }, [cart.lines, assign, def, extra, mgr]);

  const pickFile = (next: File | null) => {
    if (previewUrl?.startsWith("blob:")) URL.revokeObjectURL(previewUrl);
    setFile(next); setPreviewUrl(next ? URL.createObjectURL(next) : null);
    setFound(null);
    if (next && bank && canReadReceipt(next)) void scan(next);
  };
  /** Reads the amount + reference off the receipt photo and pre-fills the empty fields (the person can still edit). */
  const scan = async (f: File) => {
    setReading(true); setScanPhase("scanning");
    const t0 = Date.now();
    let ok = false; let detail = "";
    try {
      const r = await readReceipt(f);
      setFound({ amount: r.amount, reference: r.reference });
      ok = Boolean(r.amount || r.reference);
      detail = [r.amount ? money(r.amount) : "", r.reference ? `ref ${r.reference}` : ""].filter(Boolean).join(" · ");
      if (r.reference) setReference((cur) => (cur.trim() ? cur : r.reference!));
      if (r.amount && r.amount <= total + 0.001) setPaidStr((cur) => (cur.trim() ? cur : String(r.amount)));
    } catch { setFound({}); } finally {
      const rest = 2400 - (Date.now() - t0); if (rest > 0) await new Promise((res) => setTimeout(res, rest));   // keep the scan visible for one full laser pass
      setReading(false); setScanDetail(detail); setScanPhase(ok ? "success" : "fail");
      setTimeout(() => setScanPhase(null), ok ? 2200 : 2400);
    }
  };
  const copyAccount = async () => {
    if (!account) return;
    try { await navigator.clipboard.writeText(account.accountNumber); setCopied(true); setTimeout(() => setCopied(false), 1800); }
    catch { toast("Couldn't copy the account number.", "warn"); }
  };

  const bank = !mgr && mode === "pay";
  const submit = async () => {
    if (cart.lines.length === 0) return;
    if (missing) { toast(mgr ? "Choose the student for every book." : "Choose which child each book is for.", "warn"); return; }
    if (bank) {
      if (!isStorageConfigured) { toast("Receipts can't be uploaded right now — choose Loan or try later.", "warn"); return; }
      if (!account) { toast("Choose the bank account you paid into.", "warn"); return; }
      if (!file) { toast("Upload your payment receipt first.", "warn"); return; }
    }
    if (mode === "pay" && (amountPaid <= 0 || amountPaid > total + 0.001)) { toast(amountPaid > total ? "The amount paid can't be more than the total." : "Enter the amount paid.", "warn"); return; }
    setSaving(true);
    let orders = 0;
    let left = amountPaid;                                   // paid money is spread over the orders in order
    try {
      for (const g of groups) {
        const gPay = Math.min(left, g.total); left = Math.round((left - gPay) * 100) / 100;
        const plain = g.items.map((i) => ({ bookId: i.bookId, qty: i.qty }));
        if (mgr) {
          await actions.sellMany({ studentId: g.student.id, items: g.items, amountPaid: gPay, note });
        } else if (bank && gPay > 0) {
          const up = await uploadFile({ file: file!, ownerType: "fee_receipt", ownerId: g.student.id, kind: "receipt" });
          await actions.checkout({ studentId: g.student.id, payMode: "cash", items: plain, note, bankAccountId: account!.id, bankName: account!.bankName, reference: reference.trim() || undefined, receiptPath: up.key, receiptName: file!.name, amountPaid: gPay });
        } else {
          await actions.checkout({ studentId: g.student.id, payMode: "loan", items: plain, note });
        }
        cart.removeMany(g.items.map((i) => i.bookId));      // only what actually went through leaves the cart
        orders += 1;
      }
      setDone({ orders, paid: amountPaid, remaining });
    } catch (e) {
      toast(errMsg(e), "warn");
      if (orders > 0) toast(`${orders} order${orders === 1 ? " was" : "s were"} sent; the rest are still in your cart.`, "ok");
    } finally { setSaving(false); }
  };

  /* ---------- finished ---------- */
  if (done) {
    return (
      <Screen title={mgr ? "Sale recorded" : "Order sent"} onClose={onClose} footer={<Btn variant="gold" onClick={onClose}>Done</Btn>}>
        <div className="space-y-3 py-2 text-center">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-pine-100 text-pine-700 dark:text-mint-200"><Check className="h-7 w-7" /></span>
          {mgr ? (
            <p className="text-[13.5px] text-ink">{done.orders > 1 ? `${done.orders} sales were` : "The sale was"} recorded and the slip was prepared in the Purchase book. {mode === "pay" ? (done.remaining > 0 ? `Paid ${money(done.paid)}; the remaining ${money(done.remaining)} was added to the family's Fees.` : "Marked as cash paid.") : "The amount was added to the family's Fees."}</p>
          ) : (<>
            <p className="text-[15px] font-extrabold text-ink">Waiting for the library to approve</p>
            <p className="text-[12.5px] text-soft">{mode === "pay" ? (done.remaining > 0 ? `Your receipt for ${money(done.paid)} was sent. Once the library checks it, the remaining ${money(done.remaining)} is added to Fees.` : "Your receipt was sent. Once the library checks it, your books are confirmed and marked paid.") : "When the library approves your order, the amount is added to your child's Fees so you can pay later."}</p>
          </>)}
        </div>
      </Screen>
    );
  }

  const extraTotal = mgr ? cart.lines.reduce((n, l) => n + num(extra[l.book.id]), 0) : 0;
  const total = cart.total + extraTotal;
  const amountPaid = mode === "pay" ? (paidStr.trim() === "" ? total : num(paidStr)) : 0;
  const remaining = Math.max(0, Math.round((total - amountPaid) * 100) / 100);
  const amountBlock = (
            <div className={`space-y-2 ${bank ? "anim-rise" : "mt-3"}`}>
              <Field label="Amount paid">
                <TextInput type="number" inputMode="decimal" min={0} step="0.01" value={paidStr} onChange={(e) => setPaidStr(e.target.value)} placeholder={`${total.toLocaleString()} (full amount)`} />
              </Field>
              <dl className="space-y-1 rounded-xl bg-pine-50 px-4 py-3 text-[12.5px]">
                {extraTotal > 0 && <div className="flex justify-between"><dt className="text-soft">Additional fee</dt><dd className="tabular-nums text-ink">{money(extraTotal)}</dd></div>}
                <div className="flex justify-between font-extrabold text-ink"><dt>Total</dt><dd className="tabular-nums">{money(total)}</dd></div>
                <div className="flex justify-between"><dt className="text-soft">Paid</dt><dd className="tabular-nums font-semibold text-ink">{money(amountPaid)}</dd></div>
                <div className="flex justify-between"><dt className="text-soft">Remaining</dt><dd className={`tabular-nums font-semibold ${remaining > 0 ? "text-rust-700 dark:text-ember-300" : "text-ink"}`}>{money(remaining)}{remaining > 0 ? " → added to Fees" : ""}</dd></div>
              </dl>
            </div>
  );
  return (
    <Screen title="Checkout" kicker={`${cart.count} cop${cart.count === 1 ? "y" : "ies"} · ${money(total)}`} onClose={onClose}
      footer={step === 1
        ? <><Btn variant="soft" onClick={onClose}>Back to cart</Btn><Btn variant="gold" disabled={cart.lines.length === 0 || missing} onClick={() => setStep(2)}>Next: payment <ArrowRight className="h-4 w-4" /></Btn></>
        : <><Btn variant="soft" disabled={saving} onClick={() => setStep(1)}><ArrowLeft className="h-4 w-4" /> Back</Btn><Btn variant="gold" busy={saving} disabled={cart.lines.length === 0 || missing || (bank && (!file || reading || !!scanPhase))} onClick={submit}>{mgr ? (mode === "pay" ? (remaining > 0 ? "Record sale — part paid" : "Record sale — cash paid") : "Record sale — loan") : bank ? "Send order with receipt" : "Send order — pay later"}</Btn></>}>
      <div className="space-y-5">
        <ol className="flex items-center gap-2 text-[12px] font-extrabold">
          {([[1, "Who are the books for?"], [2, "Payment"]] as const).map(([n, label]) => (
            <li key={n} className={`flex flex-1 items-center gap-2 rounded-lg px-3 py-2 ${step === n ? "bg-pine-700 text-mint-50" : step > n ? "bg-pine-100 text-pine-800 dark:text-mint-100" : "bg-paper text-soft"}`}>
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-black/10 text-[11px]">{step > n ? <Check className="h-3 w-3" /> : n}</span>
              <span className="truncate">{label}</span>
            </li>
          ))}
        </ol>

        {/* step 1 — who is each book for */}
        {step === 1 && <section>
          <h3 className="mb-2 text-[12px] font-extrabold uppercase tracking-wider text-soft">Who are the books for?</h3>
          {mgr ? (
            <div className="mb-2">
              {def ? (
                <div className="flex items-center justify-between rounded-lg border border-pine-300 bg-pine-50 px-3 py-2 text-[13px] font-semibold text-pine-900 dark:text-mint-50">
                  <span>Sell to: {def.name}</span><Btn size="sm" variant="soft" onClick={() => setPickFor(pickFor === "all" ? null : "all")}>Change</Btn>
                </div>
              ) : <Btn variant="outline" className="w-full" onClick={() => setPickFor("all")}>Choose the student</Btn>}
              {pickFor === "all" && <div className="mt-2"><StudentSearch onPick={(p) => { setDef(p); setPickFor(null); }} /></div>}
            </div>
          ) : kids.length === 0 && !myStudents.isPending ? (
            <p className="rounded-lg bg-gold-100 px-3 py-2 text-[12.5px] text-gold-700">No student is linked to your account yet, so books can't be ordered.</p>
          ) : null}

          <ul className="divide-y divide-mist overflow-hidden rounded-xl border border-mist">
            {cart.lines.map((l) => {
              const s = studentOf(l.book.id);
              return (
                <li key={l.book.id} className="px-3 py-2.5">
                  <div className="flex items-center gap-3">
                    <Cover src={l.book.thumbnail} title={l.book.title} className="h-12 w-9 shrink-0 rounded" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-bold text-ink">{l.book.title} <span className="font-semibold text-soft">×{l.qty}</span></p>
                      <p className="text-[12px] text-soft">{money(l.qty * l.book.price + (mgr ? num(extra[l.book.id]) : 0))}{mgr && num(extra[l.book.id]) > 0 ? ` (incl. ${money(num(extra[l.book.id]))} additional)` : ""}</p>
                    </div>
                    {mgr && <TextInput type="number" inputMode="decimal" min={0} step="0.01" className="!w-24" placeholder="Additional" aria-label="Additional fee" value={extra[l.book.id] ?? ""} onChange={(e) => setExtra((x) => ({ ...x, [l.book.id]: e.target.value }))} />}
                    {mgr ? (
                      <Btn size="sm" variant={s ? "soft" : "outline"} onClick={() => setPickFor(pickFor === l.book.id ? null : l.book.id)}>{s ? s.name : "Choose student"}</Btn>
                    ) : kids.length > 1 ? (
                      <Select className="w-40" value={s?.id ?? ""} onChange={(e) => { const k = kids.find((x) => x.id === e.target.value); if (k) setAssign((a) => ({ ...a, [l.book.id]: k })); }}>
                        {kids.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
                      </Select>
                    ) : <span className="text-[12px] font-semibold text-ink">{s?.name}</span>}
                  </div>
                  {mgr && pickFor === l.book.id && <div className="mt-2"><StudentSearch onPick={(p) => { setAssign((a) => ({ ...a, [l.book.id]: p })); setPickFor(null); }} /></div>}
                </li>
              );
            })}
          </ul>
          {groups.length > 1 && <p className="mt-1.5 text-[11.5px] text-soft">Books for {groups.length} students are recorded as {groups.length} separate {mgr ? "sales" : "orders"}.</p>}
        </section>}

        {/* step 2 — payment */}
        {step === 2 && <section>
          <ul className="mb-3 divide-y divide-mist overflow-hidden rounded-xl border border-mist bg-paper/40 text-[12.5px]">
            {groups.map((g) => (
              <li key={g.student.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="min-w-0 truncate"><b className="text-ink">{g.student.name}</b> <span className="text-soft">· {g.items.reduce((n, i) => n + i.qty, 0)} cop{g.items.reduce((n, i) => n + i.qty, 0) === 1 ? "y" : "ies"}</span></span>
                <b className="shrink-0 text-ink">{money(g.total)}</b>
              </li>
            ))}
          </ul>
          <h3 className="mb-2 text-[12px] font-extrabold uppercase tracking-wider text-soft">Payment</h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {([
              ["pay", mgr ? "Cash paid" : "Pay now", mgr ? "Cash received, marked paid." : "Bank transfer + receipt.", mgr ? Banknote : Landmark],
              ["loan", "Loan", mgr ? "Added to Fees, paid later." : "Pay later, added to Fees.", Clock],
            ] as const).map(([v, label, hint, Icon]) => (
              <button key={v} type="button" onClick={() => setMode(v)}
                className={`flex min-w-0 cursor-pointer items-start gap-2.5 overflow-hidden rounded-xl border p-3 text-left transition ${mode === v ? "border-pine-600 bg-pine-50 ring-1 ring-pine-600" : "border-mist bg-card hover:border-pine-300"}`}>
                <span className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${mode === v ? "bg-pine-700 text-mint-50" : "bg-pine-100 text-pine-700 dark:text-mint-200"}`}><Icon className="h-4 w-4" /></span>
                <span className="min-w-0"><span className="block truncate text-[13.5px] font-extrabold text-ink">{label}</span><span className="mt-0.5 block break-words text-[11px] leading-snug text-soft">{hint}</span></span>
              </button>
            ))}
          </div>

          {mgr && mode === "pay" && amountBlock}
          {mgr && mode === "loan" && extraTotal > 0 && <p className="mt-3 rounded-lg bg-pine-50 px-3 py-2 text-[12px] text-pine-800 dark:text-mint-100">Total {money(total)} (incl. {money(extraTotal)} additional) is added to the Fees.</p>}
          {bank && (accounts.length === 0 ? (
            <p className="mt-3 rounded-lg bg-gold-100 px-3 py-2 text-[12.5px] text-gold-700">The school has not added a bank account yet. Choose Loan, or ask the school.</p>
          ) : (
            <div className="mt-3 space-y-3">
              <div className="rounded-xl border border-mist bg-paper/60 p-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-soft">Pay {money(amountPaid)} into</p>
                    <p className="mt-0.5 truncate text-[13px] font-bold text-ink">{account?.bankName} · {account?.accountName}</p>
                    <p className="mt-1 font-mono text-[14px] font-extrabold text-ink">{account?.accountNumber}</p>
                  </div>
                  <Btn size="sm" variant={copied ? "soft" : "gold"} onClick={copyAccount}><Copy className="h-3.5 w-3.5" /> {copied ? "Copied" : "Copy"}</Btn>
                </div>
              </div>
              {accounts.length > 1 && (
                <Field label="Bank account"><Select value={accountId} onChange={(e) => setAccountId(e.target.value)}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.bankName} — {a.accountName}</option>)}</Select></Field>
              )}
              <Field label="Receipt" required>
                <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-mist bg-paper/40 px-4 py-5 text-center hover:bg-paper">
                  <Upload className="h-5 w-5 text-soft" />
                  <span className="mt-1.5 text-[12.5px] font-bold text-ink">{file ? "Choose a different file" : "Upload photo or PDF"}</span>
                  <span className="mt-0.5 text-[10.5px] text-soft">Up to 10 MB</span>
                  <input type="file" accept="image/*,.pdf" className="hidden" onChange={(e) => pickFile(e.currentTarget.files?.[0] ?? null)} />
                </label>
                {file && previewUrl && (
                  <div className="mt-2 overflow-hidden rounded-xl border border-mist bg-paper/50 p-2">
                    {file.type === "application/pdf" ? <iframe src={previewUrl} title="Receipt preview" className="h-56 w-full rounded-lg" /> : <><img src={previewUrl} alt="Receipt preview" className="mx-auto max-h-56 w-full rounded-lg object-contain" />{scanPhase && <ScanOverlay src={previewUrl} phase={scanPhase} detail={scanDetail} />}</>}
                    <p className="mt-1 px-1 text-[10.5px] text-soft">{file.name}</p>
                  </div>
                )}
                {file && reading && <p className="mt-1.5 text-[12px] font-semibold text-soft">Reading the receipt…</p>}
                {file && !reading && found && (found.amount || found.reference) && (
                  <p className="mt-1.5 rounded-lg bg-pine-50 px-3 py-2 text-[12px] text-pine-800 dark:text-mint-100">
                    Read from the receipt: {found.amount ? <b>{money(found.amount)}</b> : "no amount"}{found.reference ? <> · ref <b className="font-mono">{found.reference}</b></> : ""}. Please check it is right.
                    {found.amount && found.amount > total + 0.001 ? <span className="block font-semibold text-rust-700 dark:text-ember-300">The receipt amount is more than the order total — type the amount you want to pay.</span> : null}
                  </p>
                )}
                {file && !reading && found && !found.amount && !found.reference && <p className="mt-1.5 text-[12px] text-soft">Couldn't read the amount from this photo — please type it above.</p>}
                {file && !canReadReceipt(file) && <p className="mt-1.5 text-[12px] text-soft">PDF receipts can't be read automatically — please type the amount and reference.</p>}
              </Field>
              {file && !reading && !scanPhase && (
                <div className="anim-rise space-y-3">
                  {amountBlock}
                  <Field label="Reference"><TextInput value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Optional transaction / slip number" /></Field>
                  <Field label="Note (optional)"><TextArea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
                  <p className="rounded-lg bg-pine-50 px-3 py-2 text-[12px] text-pine-800 dark:text-mint-100">Your order stays <b>pending</b> until the library checks the receipt.</p>
                </div>
              )}
            </div>
          ))}
          {!bank && !mgr && <p className="mt-3 rounded-lg bg-pine-50 px-3 py-2 text-[12px] text-pine-800 dark:text-mint-100">Your order stays <b>pending</b>. When it is approved, {money(total)} is added to your child's Fees.</p>}
          {!bank && <Field label="Note (optional)" className="mt-3"><TextArea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>}
        </section>}
      </div>
    </Screen>
  );
}

/* ================= Admin: review a whole order ================= */
function ReceiptLink({ tx }: { tx: LibTx }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  if (!tx.receiptPath || !tx.studentId) return null;
  const open = async () => {
    setBusy(true);
    try { window.open(await getDownloadUrl("fee_receipt", tx.studentId!, tx.receiptPath!), "_blank", "noopener"); }
    catch (e) { toast(`Couldn't open the receipt: ${errMsg(e)}`, "warn"); }
    finally { setBusy(false); }
  };
  return <Btn size="sm" variant="outline" busy={busy} onClick={open}>View receipt</Btn>;
}

export function OrderCard({ rows, onReview }: { rows: LibTx[]; onReview: (d: "approve" | "reject") => void }) {
  const first = rows[0];
  const total = rows.reduce((n, r) => n + r.total, 0);
  const bank = first.payMode !== "loan" && !!first.receiptPath;
  return (
    <div className="border-b border-mist px-4 py-3 last:border-b-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[13.5px] font-extrabold text-ink">{first.studentName} <span className="font-semibold text-soft">· {rows.length} book{rows.length === 1 ? "" : "s"} · {money(total)}</span></p>
          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] text-soft">
            <Chip tone={bank ? "steel" : "gold"}>{bank ? "Pay now · bank transfer" : "Loan"}</Chip>
            {bank && first.bankName && <span>{first.bankName}</span>}
            {bank && first.reference && <span>· ref {first.reference}</span>}
            <span>· {when(first.createdAt)}</span>
          </p>
          {first.note && <p className="mt-0.5 text-[12px] italic text-soft">“{first.note}”</p>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {bank && <ReceiptLink tx={first} />}
          <Btn variant="gold" size="sm" onClick={() => onReview("approve")}><Check className="h-3.5 w-3.5" /> Approve order</Btn>
          <Btn size="sm" variant="dangerSoft" onClick={() => onReview("reject")}><X className="h-3.5 w-3.5" /> Decline</Btn>
        </div>
      </div>
      <ul className="mt-2 space-y-1.5">
        {rows.map((r) => (
          <li key={r.id} className="flex items-center gap-2.5 rounded-lg bg-pine-50 px-2.5 py-1.5">
            <Cover src={r.thumbnail} title={r.bookTitle} className="h-9 w-7 shrink-0 rounded" />
            <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-ink">{r.bookTitle} <span className="text-soft">×{r.qty}</span></span>
            <span className="text-[12px] font-bold text-pine-800 dark:text-mint-100">{money(r.total)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function OrderReviewModal({ rows, decision, onClose }: { rows: LibTx[]; decision: "approve" | "reject"; onClose: () => void }) {
  const { toast } = useApp();
  const actions = useLibraryActions();
  const first = rows[0];
  const total = rows.reduce((n, r) => n + r.total, 0);
  const bank = first.payMode !== "loan" && !!first.receiptPath;
  const approve = decision === "approve";
  const [note, setNote] = useState("");
  const [paid, setPaid] = useState(bank);
  const [saving, setSaving] = useState(false);
  const amounts = useOrderAmounts(first.orderId, approve && bank).data;
  const declared = amounts ? Math.min(amounts.paid, amounts.total) : total;
  const owed = amounts ? Math.max(amounts.total - declared, 0) : 0;

  const submit = async () => {
    if (!first.orderId) return;
    setSaving(true);
    try {
      await actions.reviewOrder({ orderId: first.orderId, decision, note, paid: approve && bank && paid });
      toast(approve ? "Order approved — stock updated." : "Order declined.", "ok");
      onClose();
    } catch (e) { toast(errMsg(e), "warn"); } finally { setSaving(false); }
  };

  return (
    <Modal title={approve ? "Approve order" : "Decline order"} kicker={`${first.studentName} · ${rows.length} book${rows.length === 1 ? "" : "s"} · ${money(total)}`} onClose={onClose}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant={approve ? "solid" : "danger"} busy={saving} onClick={submit}>{approve ? "Approve order" : "Decline order"}</Btn></>}>
      <div className="space-y-3">
        {approve && bank && (<>
          <div className="flex items-center justify-between gap-2 rounded-lg border border-mist bg-paper/60 px-3 py-2 text-[12.5px]">
            <span className="text-soft">Paid {money(declared)} by bank transfer{first.bankName ? ` · ${first.bankName}` : ""}{first.reference ? ` · ref ${first.reference}` : ""}</span><ReceiptLink tx={first} />
          </div>
          <label className="flex items-center gap-2 text-[13px] text-ink"><input type="checkbox" checked={paid} onChange={(e) => setPaid(e.target.checked)} /> I checked the receipt — mark as paid</label>
          <p className="rounded-lg bg-pine-50 px-3 py-2 text-[12px] text-pine-800 dark:text-mint-100">{paid ? `${money(declared)} is recorded as paid by bank transfer${owed > 0 ? `; the remaining ${money(owed)} stays in the student’s Fees.` : "."}` : `${money(total)} will be added to the student’s Fees as unpaid.`}</p>
        </>)}
        {approve && !bank && <p className="rounded-lg bg-pine-50 px-3 py-2 text-[12px] text-pine-800 dark:text-mint-100">Loan — {money(total)} will be added to the student’s Fees for the family to pay later.</p>}
        <Field label={approve ? "Note (optional)" : "Reason (shown to the family)"}><TextArea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
      </div>
    </Modal>
  );
}

/** Splits a page of requests into whole cart orders and single (older, one-by-one) requests. */
export function groupRequests(rows: LibTx[]): ({ kind: "order"; rows: LibTx[] } | { kind: "tx"; t: LibTx })[] {
  const out: ({ kind: "order"; rows: LibTx[] } | { kind: "tx"; t: LibTx })[] = [];
  const idx = new Map<string, number>();
  for (const t of rows) {
    if (t.orderId && t.status === "requested") {
      const at = idx.get(t.orderId);
      if (at === undefined) { idx.set(t.orderId, out.length); out.push({ kind: "order", rows: [t] }); }
      else (out[at] as { kind: "order"; rows: LibTx[] }).rows.push(t);
    } else out.push({ kind: "tx", t });
  }
  return out;
}
