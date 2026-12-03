import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle, ArrowRightLeft, BookMarked, BookOpen, Check, ImagePlus, Library as LibraryIcon, Pencil, Plus,
  Search, ShoppingCart, Trash2, Undo2, Users, Wallet, X,
} from "lucide-react";
import { useApp } from "../store";
import { hasPermission } from "../rbac";
import { useStudents } from "../lib/api";
import {
  GRADES, fileToThumbnail, useLibraryActions, useLibraryBooks, useFeeSourceStats, useLibraryFamilies, useLibraryHistoryPeople, useLibraryPersonBooks, useLibraryMyStudents, useLibraryStaff, useLibrarySummary, useLibraryTransactions,
} from "../lib/library";
import type { Book, Family, HistPerson, HistView, LibKind, LibTx, StaffMember } from "../lib/library";
import {
  Btn, Chip, EmptyState, Field, Modal, PageHead, Panel, Select, SkeletonCards, SkeletonPanel, Stat, Tabs, TextArea, TextInput, useConfirm,
} from "../ui";
import { AccessDenied } from "./Auth";

const money = (n: number) => `ETB ${Number(n || 0).toLocaleString()}`;
const isoIn = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" }) : "—");
const errMsg = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong. Please try again.");

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

function Cover({ src, title, className = "" }: { src: string | null; title: string; className?: string }) {
  return src ? (
    <img src={src} alt={title} loading="lazy" className={`object-cover ${className}`} />
  ) : (
    <div className={`flex items-center justify-center bg-pine-100 text-pine-700 dark:text-mint-200 ${className}`}><BookOpen className="h-6 w-6" /></div>
  );
}

/** Librarians see exact stock; families only see "Out of stock" (never the counts). */
function StockChip({ book, mgr = false }: { book: Book; mgr?: boolean }) {
  if (book.copiesAvailable <= 0) return <Chip tone="rust">Out of stock</Chip>;
  if (!mgr) return null;
  return <Chip tone={book.copiesAvailable <= 2 ? "gold" : "pine"}>{book.copiesAvailable} of {book.copiesTotal} available</Chip>;
}

const STATUS_TONE: Record<string, "pine" | "gold" | "rust" | "steel" | "gray"> = {
  requested: "gold", borrowed: "steel", returned: "pine", lost: "rust", purchased: "pine", gifted: "pine", rejected: "rust", cancelled: "gray",
};
const STATUS_LABEL: Record<string, string> = {
  requested: "Pending", borrowed: "On loan", returned: "Returned", lost: "Lost", purchased: "Purchased", gifted: "Given", rejected: "Declined", cancelled: "Cancelled",
};

/* ================================================================== */

function Pager({ page: p, pageCount, setPage: sp }: { page: number; pageCount: number; setPage: (n: number) => void }) {
  return pageCount > 1 ? (
    <div className="mt-4 flex items-center justify-center gap-3 text-[12.5px] text-soft">
      <Btn size="sm" variant="outline" disabled={p === 0} onClick={() => sp(p - 1)}>Previous</Btn>
      <span>Page {p + 1} of {pageCount}</span>
      <Btn size="sm" variant="outline" disabled={p + 1 >= pageCount} onClick={() => sp(p + 1)}>Next</Btn>
    </div>
  ) : null;
}

/**
 * Collapsed by default. "Details" reveals billed / collected / outstanding for
 * library fees, other school fees, and the grand total. Used on the Fees page
 * and in the Library, so both show the same numbers.
 */
export function FeeSourceDetails({ yearId, only }: { yearId?: string | null; only?: "library" }) {
  const { db, currentUser } = useApp();
  const allowed = hasPermission(db, currentUser, "fees.analysis");   // payment analysis: super admin by default
  const [open, setOpen] = useState(false);
  const q = useFeeSourceStats(yearId, open && allowed);
  if (!allowed) return null;
  const rows: { key: "library" | "school" | "total"; label: string }[] = only === "library"
    ? [{ key: "library", label: "Library fees" }]
    : [{ key: "library", label: "Library fees" }, { key: "school", label: "Other school fees" }, { key: "total", label: "Total" }];
  return (
    <div className="mb-4">
      <Btn size="sm" variant="soft" onClick={() => setOpen((v) => !v)}>{open ? "Hide details" : "Details"}</Btn>
      {open && (
        <Panel className="anim-rise mt-2 overflow-x-auto p-3">
          {q.isPending ? <SkeletonPanel rows={3} /> : q.isError || !q.data ? (
            <p className="text-[12.5px] text-rust-600 dark:text-ember-400">{errMsg(q.error)}</p>
          ) : (
            <table className="w-full text-[13px]">
              <thead><tr className="text-left text-[11px] font-bold uppercase tracking-[0.08em] text-soft">
                <th className="py-1 pr-3"> </th><th className="px-3 py-1 text-right">Billed</th><th className="px-3 py-1 text-right">Collected</th><th className="pl-3 py-1 text-right">Outstanding</th>
              </tr></thead>
              <tbody>
                {rows.map((r) => {
                  const v = q.data![r.key];
                  return (
                    <tr key={r.key} className={`border-t border-mist ${r.key === "total" ? "font-extrabold" : ""}`}>
                      <td className="py-1.5 pr-3 font-semibold text-ink">{r.label}</td>
                      <td className="px-3 py-1.5 text-right font-mono">{money(v.billed)}</td>
                      <td className="px-3 py-1.5 text-right font-mono text-pine-700 dark:text-mint-200">{money(v.collected)}</td>
                      <td className={`pl-3 py-1.5 text-right font-mono ${v.outstanding > 0 ? "text-rust-600 dark:text-ember-400" : "text-soft"}`}>{money(v.outstanding)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Panel>
      )}
    </div>
  );
}

export function LibraryPage() {
  const { db, currentUser, toast, yearId } = useApp();
  const nav = useNavigate();
  const confirm = useConfirm();
  const actions = useLibraryActions();

  const mgr = hasPermission(db, currentUser, "library.manage");
  const canRequest = hasPermission(db, currentUser, "library.request");
  const canView = hasPermission(db, currentUser, "library.view") || mgr;

  const [tab, setTab] = useState("catalog");
  const [search, setSearch] = useState("");
  const q = useDebounced(search);
  const [grade, setGrade] = useState("");
  const [page, setPage] = useState(0);
  const [showArchived, setShowArchived] = useState(false);
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [txPage, setTxPage] = useState(0);
  const [histView, setHistView] = useState<"all" | HistView>("all");
  const [famSearch, setFamSearch] = useState("");
  const famQ = useDebounced(famSearch);
  const [famPage, setFamPage] = useState(0);
  const [giveFamily, setGiveFamily] = useState<Family | null>(null);
  const [staffSearch, setStaffSearch] = useState("");
  const staffQ = useDebounced(staffSearch);
  const [staffPage, setStaffPage] = useState(0);
  const [lendTo, setLendTo] = useState<StaffMember | null>(null);

  const [editBook, setEditBook] = useState<Book | "new" | null>(null);
  const [requestFor, setRequestFor] = useState<{ book: Book; kind: "borrow" | "purchase" } | null>(null);
  const [transferBook, setTransferBook] = useState<Book | null>(null);
  const [review, setReview] = useState<{ tx: LibTx; decision: "approve" | "reject" } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => { setPage(0); }, [q, grade, showArchived]);
  useEffect(() => { setFamPage(0); }, [famQ]);
  useEffect(() => { setStaffPage(0); }, [staffQ]);
  useEffect(() => { setTxPage(0); }, [tab, overdueOnly]);

  const books = useLibraryBooks({ search: q, grade, includeArchived: mgr && showArchived, page });
  const summary = useLibrarySummary(mgr);
  const txStatus = tab === "requests" ? "requested" : tab === "loans" ? (overdueOnly ? "overdue" : "borrowed") : "";
  const txEnabled = tab !== "catalog" && tab !== "families" && tab !== "staff" && !(tab === "history" && histView !== "all");
  const staffList = useLibraryStaff({ search: staffQ, page: staffPage }, mgr && tab === "staff");
  const families = useLibraryFamilies({ search: famQ, page: famPage }, mgr && tab === "families");
  const txs = useLibraryTransactions({ status: txStatus, page: txPage }, txEnabled);

  if (!canView) return <AccessDenied required="library.view" />;

  const tabs = mgr
    ? [
        { id: "catalog", label: "Catalog", icon: <LibraryIcon className="h-3.5 w-3.5" /> },
        { id: "families", label: "Families", icon: <Users className="h-3.5 w-3.5" /> },
        { id: "staff", label: "Staff" },
        { id: "requests", label: <>Requests{(summary.data?.pending ?? 0) > 0 && <span className="ml-1.5 rounded-full bg-gold-400 px-1.5 text-[10.5px] font-bold text-pine-950">{summary.data?.pending}</span>}</> },
        { id: "loans", label: <>On loan{(summary.data?.overdue ?? 0) > 0 && <span className="ml-1.5 rounded-full bg-rust-600 px-1.5 text-[10.5px] font-bold text-white">{summary.data?.overdue}</span>}</> },
        { id: "history", label: "History" },
      ]
    : [
        { id: "catalog", label: "Catalog", icon: <LibraryIcon className="h-3.5 w-3.5" /> },
        { id: "mine", label: "My books", icon: <BookMarked className="h-3.5 w-3.5" /> },
      ];

  const run = async (id: string, fn: () => Promise<unknown>, ok: string) => {
    setBusyId(id);
    try { await fn(); toast(ok, "ok"); } catch (e) { toast(errMsg(e), "warn"); } finally { setBusyId(null); }
  };

  const removeBook = async (b: Book) => {
    const yes = await confirm({
      title: `Remove “${b.title}”?`,
      body: "Books with borrow/purchase history are archived instead of deleted. Copies currently out are unaffected.",
      confirmLabel: "Remove book", variant: "danger",
    });
    if (!yes) return;
    await run(b.id, async () => { const r = await actions.deleteBook(b.id); if (r?.archived) toast("Book has history — archived instead.", "ok"); }, "Book removed.");
  };

  const markReturned = (t: LibTx) => run(t.id, () => actions.giveBack(t.id, "returned"), "Returned — stock updated.");
  const markLost = async (t: LibTx) => {
    const yes = await confirm({
      title: "Mark as lost?",
      body: `${t.bookTitle} ×${t.qty} won't return to stock, and a fee of ${money(t.unitPrice * t.qty)} is added to ${t.studentName}'s Fees.`,
      confirmLabel: "Mark lost & charge", variant: "danger",
    });
    if (yes) await run(t.id, () => actions.giveBack(t.id, "lost"), "Marked lost — fee added.");
  };
  const cancelReq = async (t: LibTx) => {
    const yes = await confirm({ title: "Cancel this request?", body: t.bookTitle, confirmLabel: "Cancel request", variant: "danger" });
    if (yes) await run(t.id, () => actions.cancel(t.id), "Request cancelled.");
  };

  /* ---------------- transaction row ---------------- */
  const TxRow = ({ t }: { t: LibTx }) => (
    <div className="flex flex-wrap items-center gap-3 border-b border-mist px-4 py-3 last:border-b-0">
      <Cover src={t.thumbnail} title={t.bookTitle} className="h-14 w-11 shrink-0 rounded-md" />
      <div className="min-w-[160px] flex-1">
        <p className="text-[13.5px] font-bold text-ink">{t.bookTitle} <span className="font-semibold text-soft">×{t.qty}</span></p>
        <p className="text-[12px] text-soft">
          {t.studentName} · {t.kind === "borrow" ? "Borrow" : t.kind === "purchase" ? "Purchase" : "Gift"}
          {t.kind === "purchase" && ` · ${money(t.total)}`} · {when(t.createdAt)}
        </p>
        {t.note && <p className="mt-0.5 text-[12px] italic text-soft">“{t.note}”</p>}
        {t.adminNote && <p className="mt-0.5 text-[12px] text-soft">Librarian: {t.adminNote}</p>}
      </div>
      <div className="flex flex-col items-end gap-1">
        <Chip tone={t.overdue ? "rust" : STATUS_TONE[t.status]}>{t.overdue ? "Overdue" : STATUS_LABEL[t.status]}</Chip>
        {t.status === "borrowed" && t.dueDate && <span className="text-[11.5px] text-soft">Due {when(t.dueDate)}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {mgr && t.status === "requested" && (<>
          <Btn variant="gold" size="sm" onClick={() => setReview({ tx: t, decision: "approve" })}><Check className="h-3.5 w-3.5" /> Approve</Btn>
          <Btn size="sm" variant="dangerSoft" onClick={() => setReview({ tx: t, decision: "reject" })}><X className="h-3.5 w-3.5" /> Decline</Btn>
        </>)}
        {mgr && t.status === "borrowed" && (<>
          <Btn size="sm" variant="soft" busy={busyId === t.id} onClick={() => markReturned(t)}><Undo2 className="h-3.5 w-3.5" /> Returned</Btn>
          <Btn size="sm" variant="dangerSoft" onClick={() => markLost(t)}><AlertTriangle className="h-3.5 w-3.5" /> Lost</Btn>
        </>)}
        {!mgr && t.status === "requested" && <Btn size="sm" variant="soft" busy={busyId === t.id} onClick={() => cancelReq(t)}>Cancel</Btn>}
        {!mgr && currentUser?.role === "guardian" && t.feeItemId && (
          <Btn size="sm" variant="gold" onClick={() => nav("/guardian/fees")}><Wallet className="h-3.5 w-3.5" /> Pay in Fees</Btn>
        )}
      </div>
    </div>
  );

  const s = summary.data;

  return (
    <div className="mx-auto max-w-6xl">
      <PageHead kicker="School" title="Library" sub={mgr ? "Manage books and stock, lend, sell or give books to students and families." : "Browse the school library — borrow or buy books for your child."}>
        {mgr && <Btn variant="gold" onClick={() => setEditBook("new")}><Plus className="h-4 w-4" /> Add book</Btn>}
      </PageHead>

      {mgr && (
        <div className="anim-rise mb-4 grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-3 lg:grid-cols-4">
          {summary.isPending ? <div className="col-span-full"><SkeletonCards n={4} /></div> : (<>
            <Stat relaxed label="Titles" value={s?.titles ?? 0} sub={`${s?.copies ?? 0} copies owned`} tone="steel" icon={<LibraryIcon className="h-4.5 w-4.5" />} />
            <Stat relaxed label="On the shelf" value={s?.available ?? 0} sub={`${money(s?.stockValue ?? 0)} stock value`} tone="pine" icon={<BookOpen className="h-4.5 w-4.5" />} />
            <Stat relaxed label="On loan" value={s?.onLoan ?? 0} sub={`${s?.overdue ?? 0} overdue`} tone={(s?.overdue ?? 0) > 0 ? "rust" : "gold"} icon={<BookMarked className="h-4.5 w-4.5" />} />
            <Stat relaxed label="Pending requests" value={s?.pending ?? 0} tone="gold" icon={<ShoppingCart className="h-4.5 w-4.5" />} onClick={() => setTab("requests")} />
          </>)}
        </div>
      )}

      {mgr && <FeeSourceDetails yearId={yearId} />}

      <div className="mb-4"><Tabs tabs={tabs} active={tab} onChange={setTab} /></div>

      {tab === "catalog" && (<>
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
            <TextInput className="pl-9" placeholder="Search title, author or ISBN…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <Select className="w-auto" value={grade} onChange={(e) => setGrade(e.target.value)}>
            <option value="">All grades</option>
            {GRADES.map((g) => <option key={g} value={g}>{g}</option>)}
          </Select>
          {mgr && <label className="flex cursor-pointer items-center gap-1.5 text-[12.5px] font-semibold text-soft"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived</label>}
        </div>

        {books.isPending ? <SkeletonPanel rows={4} /> : books.isError ? (
          <Panel><EmptyState icon={<AlertTriangle className="h-5 w-5" />} title="Couldn't load the library" body={errMsg(books.error)} action={<Btn onClick={() => books.refetch()}>Try again</Btn>} /></Panel>
        ) : books.rows.length === 0 ? (
          <Panel><EmptyState icon={<LibraryIcon className="h-5 w-5" />} title="No books found" body={mgr ? "Add your first book to start building the catalog." : "Nothing matches your search."} action={mgr ? <Btn variant="gold" onClick={() => setEditBook("new")}><Plus className="h-4 w-4" /> Add book</Btn> : undefined} /></Panel>
        ) : (
          <div className="anim-rise grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {books.rows.map((b) => (
              <Panel key={b.id} className={`flex gap-3 p-3 ${b.status === "archived" ? "opacity-60" : ""}`}>
                <Cover src={b.thumbnail} title={b.title} className="h-32 w-24 shrink-0 rounded-lg" />
                <div className="flex min-w-0 flex-1 flex-col">
                  <p className="line-clamp-2 text-[14px] font-bold leading-snug text-ink">{b.title}</p>
                  {b.author && <p className="truncate text-[12px] text-soft">{b.author}</p>}
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {b.grade && <Chip tone="steel">{b.grade}</Chip>}
                    {b.status === "archived" && <Chip>Archived</Chip>}
                  </div>
                  <p className="mt-1.5 text-[14px] font-extrabold text-pine-800 dark:text-mint-100">{money(b.price)}</p>
                  <div className="mt-1"><StockChip book={b} mgr={mgr} /></div>
                  <div className="mt-auto flex flex-wrap gap-1.5 pt-2">
                    {canRequest && !mgr && b.status === "active" && (<>
                      <Btn variant="gold" size="sm" disabled={b.copiesAvailable < 1} onClick={() => setRequestFor({ book: b, kind: "purchase" })}>Buy</Btn>
                    </>)}
                    {mgr && (<>
                      <Btn variant="gold" size="sm" disabled={b.copiesAvailable < 1 || b.status !== "active"} onClick={() => setTransferBook(b)}><ArrowRightLeft className="h-3.5 w-3.5" /> Sell</Btn>
                      <Btn size="sm" variant="outline" onClick={() => setEditBook(b)}><Pencil className="h-3.5 w-3.5" /></Btn>
                      <Btn size="sm" variant="dangerSoft" busy={busyId === b.id} onClick={() => removeBook(b)}><Trash2 className="h-3.5 w-3.5" /></Btn>
                    </>)}
                  </div>
                </div>
              </Panel>
            ))}
          </div>
        )}
        <Pager page={books.page} pageCount={books.pageCount} setPage={setPage} />
      </>)}

      {tab === "families" && mgr && (<>
        <div className="relative mb-4">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
          <TextInput className="pl-9" placeholder="Search a parent or child name…" value={famSearch} onChange={(e) => setFamSearch(e.target.value)} />
        </div>
        {families.isPending ? <SkeletonPanel rows={4} /> : families.isError ? (
          <Panel><EmptyState icon={<AlertTriangle className="h-5 w-5" />} title="Couldn't load families" body={errMsg(families.error)} action={<Btn onClick={() => families.refetch()}>Try again</Btn>} /></Panel>
        ) : families.rows.length === 0 ? (
          <Panel><EmptyState icon={<Users className="h-5 w-5" />} title="No families found" body="Guardians appear here once they are linked to students." /></Panel>
        ) : (
          <div className="anim-rise grid grid-cols-1 gap-3 md:grid-cols-2">
            {families.rows.map((f) => (
              <Panel key={f.id} className="p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-bold text-ink">{f.name}</p>
                    {f.phone && <p className="text-[12px] text-soft">{f.phone}</p>}
                  </div>
                  <Btn variant="gold" size="sm" disabled={f.children.length === 0} onClick={() => setGiveFamily(f)}><Plus className="h-3.5 w-3.5" /> Sell books</Btn>
                </div>
                <ul className="mt-2 space-y-1">
                  {f.children.map((c) => (
                    <li key={c.id} className="flex items-center justify-between rounded-lg bg-pine-50 px-2.5 py-1.5 text-[12.5px]">
                      <span className="font-semibold text-ink">{c.name}</span>
                      <span className="text-soft">{c.onLoan} on loan · {c.owned} owned</span>
                    </li>
                  ))}
                </ul>
              </Panel>
            ))}
          </div>
        )}
        <Pager page={families.page} pageCount={families.pageCount} setPage={setFamPage} />
      </>)}

      {tab === "staff" && mgr && (<>
        <div className="relative mb-4">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
          <TextInput className="pl-9" placeholder="Search a teacher or staff member…" value={staffSearch} onChange={(e) => setStaffSearch(e.target.value)} />
        </div>
        {staffList.isPending ? <SkeletonPanel rows={4} /> : staffList.isError ? (
          <Panel><EmptyState icon={<AlertTriangle className="h-5 w-5" />} title="Couldn't load staff" body={errMsg(staffList.error)} action={<Btn onClick={() => staffList.refetch()}>Try again</Btn>} /></Panel>
        ) : staffList.rows.length === 0 ? (
          <Panel><EmptyState icon={<Users className="h-5 w-5" />} title="No staff found" body="Teachers and admins appear here." /></Panel>
        ) : (
          <div className="anim-rise grid grid-cols-1 gap-3 md:grid-cols-2">
            {staffList.rows.map((m) => (
              <Panel key={m.id} className="flex items-center justify-between gap-2 p-3">
                <div className="min-w-0">
                  <p className="truncate text-[14px] font-bold text-ink">{m.name}</p>
                  <p className="text-[12px] capitalize text-soft">{m.role} · {m.onLoan} on loan</p>
                </div>
                <Btn variant="gold" size="sm" onClick={() => setLendTo(m)}><Plus className="h-3.5 w-3.5" /> Lend books</Btn>
              </Panel>
            ))}
          </div>
        )}
        <Pager page={staffList.page} pageCount={staffList.pageCount} setPage={setStaffPage} />
      </>)}

      {tab === "history" && mgr && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {([["all", "All activity"], ["borrowed", "Borrowed"], ["sold", "Sold"]] as const).map(([id, label]) => (
            <Btn key={id} size="sm" variant={histView === id ? "soft" : "outline"} onClick={() => setHistView(id)}>{label}</Btn>
          ))}
        </div>
      )}
      {tab === "history" && mgr && histView !== "all" && <HistoryPeople view={histView} />}

      {tab !== "catalog" && tab !== "families" && tab !== "staff" && !(tab === "history" && histView !== "all") && (<>
        {tab === "loans" && (
          <div className="mb-3 flex items-center gap-2 text-[12.5px]">
            <Btn size="sm" variant={overdueOnly ? "outline" : "soft"} onClick={() => setOverdueOnly(false)}>All on loan</Btn>
            <Btn size="sm" variant={overdueOnly ? "soft" : "outline"} onClick={() => setOverdueOnly(true)}>Overdue only</Btn>
          </div>
        )}
        <Panel>
          {txs.isPending ? <div className="p-4"><SkeletonPanel rows={4} /></div> : txs.isError ? (
            <EmptyState icon={<AlertTriangle className="h-5 w-5" />} title="Couldn't load" body={errMsg(txs.error)} action={<Btn onClick={() => txs.refetch()}>Try again</Btn>} />
          ) : txs.rows.length === 0 ? (
            <EmptyState icon={<BookMarked className="h-5 w-5" />} title={tab === "requests" ? "No pending requests" : tab === "loans" ? "Nothing on loan" : "No activity yet"} body={tab === "mine" ? "Books you borrow or buy for your children appear here." : "Activity will show up here."} />
          ) : txs.rows.map((t) => <TxRow key={t.id} t={t} />)}
        </Panel>
        <Pager page={txs.page} pageCount={txs.pageCount} setPage={setTxPage} />
      </>)}

      {giveFamily && <FamilyBooksModal family={giveFamily} onClose={() => setGiveFamily(null)} />}
      {lendTo && <FamilyBooksModal staff={lendTo} onClose={() => setLendTo(null)} />}
      {editBook && <BookModal book={editBook === "new" ? null : editBook} onClose={() => setEditBook(null)} />}
      {requestFor && <RequestModal book={requestFor.book} kind={requestFor.kind} onClose={() => setRequestFor(null)} />}
      {transferBook && <TransferModal book={transferBook} onClose={() => setTransferBook(null)} />}
      {review && <ReviewModal tx={review.tx} decision={review.decision} onClose={() => setReview(null)} />}
    </div>
  );
}

/* ================= Add / edit book ================= */
function BookModal({ book, onClose }: { book: Book | null; onClose: () => void }) {
  const { db, toast } = useApp();
  const [pickSubject, setPickSubject] = useState(false);
  const [fromSubject, setFromSubject] = useState<string | null>(null);
  const actions = useLibraryActions();
  const [f, setF] = useState({
    title: book?.title ?? "", author: book?.author ?? "", isbn: book?.isbn ?? "", grade: book?.grade ?? "", subject: book?.subject ?? "",
    description: book?.description ?? "", price: String(book?.price ?? ""), copies: String(book?.copiesTotal ?? 1), status: book?.status ?? "active",
  });
  const [thumb, setThumb] = useState<string | null>(book?.thumbnail ?? null);
  const [thumbTouched, setThumbTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const out = book ? book.copiesTotal - book.copiesAvailable : 0;
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));

  const pick = async (file?: File) => {
    if (!file) return;
    try { setThumb(await fileToThumbnail(file)); setThumbTouched(true); } catch (e) { toast(errMsg(e), "warn"); }
  };

  const save = async () => {
    if (!f.title.trim()) { toast("Title is required.", "warn"); return; }
    const copies = Math.floor(Number(f.copies));
    const price = Number(f.price || 0);
    if (!Number.isFinite(copies) || copies < 0) { toast("Copies must be 0 or more.", "warn"); return; }
    if (copies < out) { toast(`${out} cop${out === 1 ? "y is" : "ies are"} out — total can't be below that.`, "warn"); return; }
    if (!Number.isFinite(price) || price < 0) { toast("Enter a valid price.", "warn"); return; }
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        id: book?.id ?? null, title: f.title, author: f.author, isbn: f.isbn, grade: f.grade, subject: f.subject,
        description: f.description, price, copiesTotal: copies, status: f.status,
      };
      if (!book || thumbTouched) payload.thumbnail = thumb ?? "";
      await actions.saveBook(payload);
      toast(book ? "Book updated." : "Book added.", "ok");
      onClose();
    } catch (e) { toast(errMsg(e), "warn"); } finally { setSaving(false); }
  };

  return (
    <Modal title={book ? "Edit book" : "Add book"} kicker="Library" onClose={onClose} closeOnBackdrop={false}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant="gold" busy={saving} onClick={save}>{book ? "Save changes" : "Add book"}</Btn></>}>
      <div className="space-y-3">
        <div className="flex items-start gap-3">
          <Cover src={thumb} title="Cover" className="h-28 w-20 shrink-0 rounded-lg" />
          <div className="flex-1">
            <p className="mb-1.5 text-[11.5px] font-bold uppercase tracking-[0.08em] text-soft">Thumbnail</p>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-mist bg-card px-3 py-2 text-[12.5px] font-semibold text-ink hover:border-pine-400">
              <ImagePlus className="h-4 w-4" /> {thumb ? "Change image" : "Upload image"}
              <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
            </label>
            {thumb && <Btn size="sm" variant="soft" className="ml-2" onClick={() => { setThumb(null); setThumbTouched(true); }}>Remove</Btn>}
            <p className="mt-1.5 text-[11.5px] text-soft">Resized automatically to a small thumbnail.</p>
          </div>
        </div>
        {!book && (
          <div className="rounded-lg border border-dashed border-pine-300 bg-pine-50 p-2.5">
            {fromSubject ? (
              <div className="flex items-center justify-between text-[12.5px] font-semibold text-pine-900 dark:text-mint-50">
                <span>From subject: {fromSubject}</span>
                <Btn size="sm" variant="soft" onClick={() => { setFromSubject(null); setPickSubject(true); }}>Change</Btn>
              </div>
            ) : pickSubject ? (
              <Select value="" onChange={(e) => {
                const sub = db.subjects.find((x) => x.id === e.target.value);
                if (sub) { setF((p) => ({ ...p, title: sub.name, subject: sub.name })); setFromSubject(sub.name); setPickSubject(false); }
              }}>
                <option value="">Choose a subject…</option>
                {db.subjects.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </Select>
            ) : (
              <Btn size="sm" variant="soft" onClick={() => setPickSubject(true)}><Plus className="h-3.5 w-3.5" /> Add from existing subject</Btn>
            )}
            <p className="mt-1.5 text-[11.5px] text-soft">The subject name becomes the book title; then just add the thumbnail.</p>
          </div>
        )}
        <Field label="Title" required><TextInput value={f.title} onChange={set("title")} maxLength={200} /></Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Author"><TextInput value={f.author} onChange={set("author")} maxLength={200} /></Field>
          <Field label="ISBN"><TextInput value={f.isbn} onChange={set("isbn")} maxLength={40} /></Field>
          <Field label="Grade">
            <Select value={f.grade} onChange={set("grade")}><option value="">Not set</option>{GRADES.map((g) => <option key={g} value={g}>{g}</option>)}</Select>
          </Field>
          <Field label="Subject"><TextInput value={f.subject} onChange={set("subject")} maxLength={80} /></Field>
          <Field label="Price (ETB)"><TextInput type="number" min={0} step="0.01" value={f.price} onChange={set("price")} /></Field>
          <Field label="Copies owned" hint={out > 0 ? `${out} currently out` : undefined}><TextInput type="number" min={out} step={1} value={f.copies} onChange={set("copies")} /></Field>
        </div>
        <Field label="Description"><TextArea rows={3} value={f.description} onChange={set("description")} maxLength={1000} /></Field>
        {book && (
          <Field label="Status">
            <Select value={f.status} onChange={set("status")}><option value="active">Active — visible to families</option><option value="archived">Archived — hidden</option></Select>
          </Field>
        )}
      </div>
    </Modal>
  );
}

/* ================= Guardian: request borrow / buy ================= */
function RequestModal({ book, kind, onClose }: { book: Book; kind: "borrow" | "purchase"; onClose: () => void }) {
  const { toast } = useApp();
  const actions = useLibraryActions();
  const kids = useLibraryMyStudents(true);
  const [studentId, setStudentId] = useState("");
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const list = kids.data ?? [];
  const sid = studentId || list[0]?.id || "";
  const maxQty = Math.max(1, Math.min(5, book.copiesAvailable));

  const submit = async () => {
    if (!sid) { toast("Choose who the book is for.", "warn"); return; }
    setSaving(true);
    try {
      await actions.request({ bookId: book.id, studentId: sid, kind, qty, note });
      toast("Request sent. You'll be notified when it's approved.", "ok");
      onClose();
    } catch (e) { toast(errMsg(e), "warn"); } finally { setSaving(false); }
  };

  return (
    <Modal title={kind === "borrow" ? "Borrow this book" : "Buy this book"} kicker={book.title} onClose={onClose}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant="gold" busy={saving} disabled={!sid} onClick={submit}>{kind === "borrow" ? "Request to borrow" : `Request to buy · ${money(book.price * qty)}`}</Btn></>}>
      <div className="space-y-3">
        <div className="flex gap-3">
          <Cover src={book.thumbnail} title={book.title} className="h-24 w-[68px] shrink-0 rounded-lg" />
          <div><p className="text-[13.5px] font-bold text-ink">{book.title}</p><p className="text-[12px] text-soft">{book.author}</p><div className="mt-1"><StockChip book={book} /></div></div>
        </div>
        <Field label="For">
          {kids.isPending ? <p className="text-[12.5px] text-soft">Loading…</p> : list.length === 0 ? <p className="text-[12.5px] text-rust-700 dark:text-ember-300">No linked student found on your account.</p> : (
            <Select value={sid} onChange={(e) => setStudentId(e.target.value)}>{list.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</Select>
          )}
        </Field>
        <Field label="Copies"><Select value={qty} onChange={(e) => setQty(Number(e.target.value))}>{Array.from({ length: maxQty }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}</Select></Field>
        <Field label="Note (optional)"><TextArea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
        <p className="rounded-lg bg-pine-50 px-3 py-2 text-[12px] text-pine-800 dark:text-mint-100">
          {kind === "borrow" ? "The library will confirm your request and set a return date." : "When approved, the price is added to your child’s Fees — you can pay it from the Fees page."}
        </p>
      </div>
    </Modal>
  );
}

/* ================= Admin: transfer / lend / sell / give ================= */
function TransferModal({ book, onClose }: { book: Book; onClose: () => void }) {
  const { toast } = useApp();
  const actions = useLibraryActions();
  const kind: LibKind = "purchase";
  const [paid, setPaid] = useState(false);
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState("");
  const [find, setFind] = useState("");
  const term = useDebounced(find);
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const students = useStudents({ search: term, pageSize: 6 });
  const after = Math.max(0, book.copiesAvailable - qty);

  const submit = async () => {
    if (!picked) { toast("Choose a student.", "warn"); return; }
    if (qty < 1 || qty > book.copiesAvailable) { toast(`Only ${book.copiesAvailable} available.`, "warn"); return; }
    setSaving(true);
    try {
      const r = await actions.transfer({ bookId: book.id, studentId: picked.id, kind, qty, dueDate: null, note, paid });
      toast(`Done — ${r?.copiesAvailable ?? after} left on the shelf.`, "ok");
      onClose();
    } catch (e) { toast(errMsg(e), "warn"); } finally { setSaving(false); }
  };



  return (
    <Modal title="Sell book" kicker={book.title} onClose={onClose} closeOnBackdrop={false}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant="gold" busy={saving} disabled={!picked} onClick={submit}>Sell {qty} cop{qty === 1 ? "y" : "ies"}</Btn></>}>
      <div className="space-y-3">
        <div className="flex items-center gap-3 rounded-lg bg-pine-50 px-3 py-2">
          <Cover src={book.thumbnail} title={book.title} className="h-12 w-9 shrink-0 rounded" />
          <div className="flex-1 text-[12.5px]"><p className="font-bold text-ink">{book.title}</p><p className="text-soft">{book.copiesAvailable} on the shelf → <b className="text-pine-800 dark:text-mint-100">{after}</b> after this transfer</p></div>
        </div>
        <Field label="To (student / family)" required>
          {picked ? (
            <div className="flex items-center justify-between rounded-lg border border-pine-300 bg-pine-50 px-3 py-2 text-[13px] font-semibold text-pine-900 dark:text-mint-50">
              {picked.name}<Btn size="sm" variant="soft" onClick={() => setPicked(null)}>Change</Btn>
            </div>
          ) : (<>
            <TextInput placeholder="Search student name or reg. no…" value={find} onChange={(e) => setFind(e.target.value)} />
            <div className="mt-1.5 max-h-44 overflow-auto rounded-lg border border-mist">
              {students.isPending ? <p className="p-3 text-[12.5px] text-soft">Searching…</p> : students.rows.length === 0 ? <p className="p-3 text-[12.5px] text-soft">No students found.</p> : students.rows.map((s) => (
                <button key={s.student_id} type="button" onClick={() => setPicked({ id: s.student_id, name: s.full_name })}
                  className="flex w-full cursor-pointer items-center justify-between border-b border-mist px-3 py-2 text-left text-[13px] last:border-b-0 hover:bg-pine-50">
                  <span className="font-semibold text-ink">{s.full_name}</span><span className="text-[11.5px] text-soft">{s.reg_no}</span>
                </button>
              ))}
            </div>
          </>)}
        </Field>
        <p className="rounded-lg bg-pine-50 px-3 py-2 text-[12.5px] text-soft">Sale — total <b className="text-pine-800 dark:text-mint-100">{money(book.price * qty)}</b>.</p>
        <Field label="Payment">
          <div className="grid grid-cols-2 gap-2">
            {([[true, "Cash paid"], [false, "Loan"]] as const).map(([v, label]) => (
              <button key={label} type="button" onClick={() => setPaid(v)}
                className={`cursor-pointer rounded-lg border px-2 py-2 text-center text-[12.5px] font-bold transition ${paid === v ? "border-pine-600 bg-pine-100 text-pine-900 dark:text-mint-50" : "border-mist bg-card text-soft hover:border-pine-300"}`}>{label}</button>
            ))}
          </div>
          <p className="mt-1 text-[11.5px] text-soft">{paid ? "Cash received — recorded as already paid." : "Added to the family's Fees to be paid later."}</p>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Copies"><TextInput type="number" min={1} max={book.copiesAvailable} value={qty} onChange={(e) => setQty(Math.max(1, Math.min(book.copiesAvailable, Math.floor(Number(e.target.value) || 1))))} /></Field>
        </div>
        <Field label="Note (optional)"><TextArea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
      </div>
    </Modal>
  );
}

/* ================= Admin: approve / decline a request ================= */
function ReviewModal({ tx, decision, onClose }: { tx: LibTx; decision: "approve" | "reject"; onClose: () => void }) {
  const { toast } = useApp();
  const actions = useLibraryActions();
  const [note, setNote] = useState("");
  const [due, setDue] = useState(isoIn(14));
  const [saving, setSaving] = useState(false);
  const approve = decision === "approve";

  const submit = async () => {
    setSaving(true);
    try {
      await actions.review({ id: tx.id, decision, note, dueDate: approve && tx.kind === "borrow" ? due : null });
      toast(approve ? "Approved — stock updated." : "Request declined.", "ok");
      onClose();
    } catch (e) { toast(errMsg(e), "warn"); } finally { setSaving(false); }
  };

  return (
    <Modal title={approve ? "Approve request" : "Decline request"} kicker={tx.bookTitle} onClose={onClose}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant={approve ? "solid" : "danger"} busy={saving} onClick={submit}>{approve ? "Approve" : "Decline"}</Btn></>}>
      <div className="space-y-3">
        <p className="text-[13px] text-ink"><b>{tx.studentName}</b> — {tx.kind === "borrow" ? "borrow" : "buy"} ×{tx.qty}{tx.kind === "purchase" && ` (${money(tx.total)})`}</p>
        {approve && tx.kind === "borrow" && <Field label="Return by"><TextInput type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>}
        {approve && tx.kind === "purchase" && <p className="rounded-lg bg-pine-50 px-3 py-2 text-[12px] text-pine-800 dark:text-mint-100">{money(tx.total)} will be added to the student’s Fees for the family to pay.</p>}
        <Field label={approve ? "Note (optional)" : "Reason (shown to the family)"}><TextArea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
      </div>
    </Modal>
  );
}


/* ================= History grouped by people ================= */
function HistoryPeople({ view }: { view: HistView }) {
  const [search, setSearch] = useState("");
  const term = useDebounced(search);
  const [page, setPage] = useState(0);
  const [openKey, setOpenKey] = useState<string | null>(null);
  useEffect(() => { setPage(0); setOpenKey(null); }, [term, view]);
  const people = useLibraryHistoryPeople({ view, search: term, page });

  return (
    <>
      <div className="relative mb-3">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
        <TextInput className="pl-9" placeholder="Search a name…" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {people.isPending ? <SkeletonPanel rows={4} /> : people.isError ? (
        <Panel><EmptyState icon={<AlertTriangle className="h-5 w-5" />} title="Couldn't load" body={errMsg(people.error)} action={<Btn onClick={() => people.refetch()}>Try again</Btn>} /></Panel>
      ) : people.rows.length === 0 ? (
        <Panel><EmptyState icon={<BookMarked className="h-5 w-5" />} title={view === "borrowed" ? "Nobody has borrowed books yet" : "No books sold yet"} body="People appear here once a book is lent or sold." /></Panel>
      ) : (
        <Panel className="overflow-hidden">
          {people.rows.map((p) => <PersonRow key={p.key} p={p} view={view} open={openKey === p.key} onToggle={() => setOpenKey(openKey === p.key ? null : p.key)} />)}
        </Panel>
      )}
      <Pager page={people.page} pageCount={people.pageCount} setPage={setPage} />
    </>
  );
}

function PersonRow({ p, view, open, onToggle }: { p: HistPerson; view: HistView; open: boolean; onToggle: () => void }) {
  const books = useLibraryPersonBooks(p.key, view, open);
  return (
    <div className="border-b border-mist last:border-b-0">
      <button type="button" onClick={onToggle} className="flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-3 text-left hover:bg-pine-50">
        <div className="min-w-0">
          <p className="truncate text-[14px] font-bold text-ink">{p.name} <span className="ml-1 text-[11px] font-semibold uppercase text-soft">{p.type}</span></p>
          <p className="text-[12px] text-soft">
            {p.copies} cop{p.copies === 1 ? "y" : "ies"} · {p.books} title{p.books === 1 ? "" : "s"}
            {view === "borrowed" ? ` · ${p.onLoan} on loan${p.overdue > 0 ? ` · ${p.overdue} overdue` : ""}` : ` · ${money(p.amount)}`}
          </p>
        </div>
        <span className="shrink-0 text-[12px] font-semibold text-pine-700 dark:text-mint-200">{open ? "Hide books" : "Show books"}</span>
      </button>
      {open && (
        <div className="space-y-2 bg-pine-50/60 px-3.5 pb-3 pt-1">
          {books.isPending ? <p className="py-2 text-[12.5px] text-soft">Loading…</p> : books.isError ? <p className="py-2 text-[12.5px] text-rust-700 dark:text-ember-300">{errMsg(books.error)}</p> : (books.data ?? []).map((b) => (
            <div key={b.id} className="flex items-center gap-3 rounded-lg bg-card p-2">
              <Cover src={b.thumbnail} title={b.bookTitle} className="h-14 w-10 shrink-0 rounded" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-semibold text-ink">{b.bookTitle}{b.qty > 1 ? ` ×${b.qty}` : ""}</p>
                <p className="text-[11.5px] text-soft">
                  {view === "sold" ? `${money(b.total)} · sold ${when(b.createdAt)}` : b.status === "borrowed" ? `Due ${when(b.dueDate)}` : `${STATUS_LABEL[b.status]} ${when(b.returnedAt)}`}
                </p>
              </div>
              <Chip tone={b.overdue ? "rust" : STATUS_TONE[b.status]}>{b.overdue ? "Overdue" : STATUS_LABEL[b.status]}</Chip>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ================= Add several books to one family ================= */
function FamilyBooksModal({ family, staff, onClose }: { family?: Family; staff?: StaffMember; onClose: () => void }) {
  const { toast } = useApp();
  const actions = useLibraryActions();
  const isStaff = !!staff;
  const [paid, setPaid] = useState(false);
  const [childId, setChildId] = useState(family?.children[0]?.id ?? "");
  const [due, setDue] = useState(isoIn(14));
  const [note, setNote] = useState("");
  const [find, setFind] = useState("");
  const term = useDebounced(find);
  const [page, setPage] = useState(0);
  useEffect(() => { setPage(0); }, [term]);
  const [sel, setSel] = useState<Record<string, { book: Book; qty: number }>>({});
  const [saving, setSaving] = useState(false);
  const books = useLibraryBooks({ search: term, page, pageSize: 8 });

  const chosen = Object.values(sel);
  const total = chosen.reduce((n, x) => n + x.book.price * x.qty, 0);
  const toggle = (b: Book) => setSel((p) => { const n = { ...p }; if (n[b.id]) delete n[b.id]; else n[b.id] = { book: b, qty: 1 }; return n; });
  const setQty = (b: Book, qty: number) => setSel((p) => ({ ...p, [b.id]: { book: b, qty: Math.max(1, Math.min(b.copiesAvailable, qty || 1)) } }));

  const submit = async () => {
    if (!isStaff && !childId) { toast("Choose a child.", "warn"); return; }
    if (chosen.length === 0) { toast("Choose at least one book.", "warn"); return; }
    setSaving(true);
    try {
      const items = chosen.map((x) => ({ bookId: x.book.id, qty: x.qty }));
      const r = staff
        ? await actions.lendStaff({ staffId: staff.id, items, dueDate: due, note })
        : await actions.transferMany({ studentId: childId, kind: "purchase", items, dueDate: null, note, paid });
      toast(`${r?.books ?? chosen.length} book${chosen.length === 1 ? "" : "s"} ${isStaff ? "lent" : paid ? "sold — cash paid" : "sold — added to Fees"}.`, "ok");
      onClose();
    } catch (e) { toast(errMsg(e), "warn"); } finally { setSaving(false); }
  };

  return (
    <Modal title={isStaff ? "Lend books to staff" : "Sell books to family"} kicker={staff?.name ?? family?.name} onClose={onClose} closeOnBackdrop={false}
      footer={<><Btn variant="soft" onClick={onClose}>Cancel</Btn><Btn variant="gold" busy={saving} disabled={chosen.length === 0} onClick={submit}>{isStaff ? "Lend" : "Sell"} {chosen.length || ""} book{chosen.length === 1 ? "" : "s"}</Btn></>}>
      <div className="space-y-3">
        {family && (
          <Field label="For which child?" required>
            <div className="flex flex-wrap gap-2">
              {family.children.map((c) => (
                <button key={c.id} type="button" onClick={() => setChildId(c.id)}
                  className={`cursor-pointer rounded-lg border px-3 py-1.5 text-[12.5px] font-bold transition ${childId === c.id ? "border-pine-600 bg-pine-100 text-pine-900 dark:text-mint-50" : "border-mist bg-card text-soft hover:border-pine-300"}`}>{c.name}</button>
              ))}
            </div>
            <p className="mt-1 text-[11.5px] text-soft">Sale only.</p>
          </Field>
        )}
        {!isStaff && <Field label="Payment">
          <div className="grid grid-cols-2 gap-2">
            {([[true, "Cash paid"], [false, "Loan"]] as const).map(([v, label]) => (
              <button key={label} type="button" onClick={() => setPaid(v)}
                className={`cursor-pointer rounded-lg border px-2 py-2 text-center text-[12.5px] font-bold transition ${paid === v ? "border-pine-600 bg-pine-100 text-pine-900 dark:text-mint-50" : "border-mist bg-card text-soft hover:border-pine-300"}`}>{label}</button>
            ))}
          </div>
          <p className="mt-1 text-[11.5px] text-soft">{paid ? "Cash received — recorded as already paid." : "Added to the family's Fees to be paid later."}</p>
        </Field>}
        {isStaff && <Field label="Return by"><TextInput type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>}
        <Field label={`Books${chosen.length ? ` — ${chosen.length} selected${isStaff ? "" : ` · ${money(total)}`}` : ""}`}>
          <TextInput placeholder="Search books…" value={find} onChange={(e) => setFind(e.target.value)} />
          <div className="mt-1.5 max-h-64 overflow-auto rounded-lg border border-mist">
            {books.isPending ? <p className="p-3 text-[12.5px] text-soft">Loading…</p> : books.rows.length === 0 ? <p className="p-3 text-[12.5px] text-soft">No books found.</p> : books.rows.map((b) => {
              const on = !!sel[b.id]; const out = b.copiesAvailable < 1;
              return (
                <div key={b.id} className={`flex items-center gap-2.5 border-b border-mist px-2.5 py-2 last:border-b-0 ${on ? "bg-pine-50" : ""} ${out ? "opacity-50" : ""}`}>
                  <input type="checkbox" checked={on} disabled={out} onChange={() => toggle(b)} />
                  <Cover src={b.thumbnail} title={b.title} className="h-10 w-8 shrink-0 rounded" />
                  <div className="min-w-0 flex-1"><p className="truncate text-[13px] font-semibold text-ink">{b.title}</p><p className="text-[11.5px] text-soft">{b.copiesAvailable} left · {money(b.price)}</p></div>
                  {on && <TextInput type="number" min={1} max={b.copiesAvailable} className="!w-16" value={sel[b.id].qty} onChange={(e) => setQty(b, Math.floor(Number(e.target.value)))} />}
                </div>
              );
            })}
          </div>
          <Pager page={books.page} pageCount={books.pageCount} setPage={setPage} />
        </Field>
        <Field label="Note (optional)"><TextArea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
      </div>
    </Modal>
  );
}
