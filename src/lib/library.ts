import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { callRpc, callWrite } from "./http";

/**
 * Library inventory data layer (migration 0090).
 *
 * All stock changes happen server-side under a row lock; this file only calls
 * the RPCs and refreshes what's on screen afterwards, so the numbers the user
 * sees are always the database's numbers.
 */

export interface Book {
  id: string;
  title: string;
  author: string | null;
  isbn: string | null;
  grade: string | null;
  subject: string | null;
  description: string | null;
  price: number;
  copiesTotal: number;
  copiesAvailable: number;
  thumbnail: string | null;
  status: "active" | "archived";
}

export type LibKind = "borrow" | "purchase" | "gift";
export type LibStatus = "requested" | "borrowed" | "returned" | "lost" | "purchased" | "gifted" | "rejected" | "cancelled";

export interface LibTx {
  id: string;
  bookId: string;
  bookTitle: string;
  thumbnail: string | null;
  grade: string | null;
  studentId: string | null;
  staffId?: string | null;
  studentName: string;
  kind: LibKind;
  payMode?: "cash" | "loan" | null;
  /** For purchases charged to Fees: whether that fee is fully paid, and what is still owed. */
  feePaid?: boolean;
  feeBalance?: number | null;
  status: LibStatus;
  qty: number;
  unitPrice: number;
  total: number;
  dueDate: string | null;
  overdue: boolean;
  feeItemId: string | null;
  note: string | null;
  adminNote: string | null;
  createdAt: string;
  decidedAt: string | null;
  returnedAt: string | null;
  /** Cart orders: lines bought together share an orderId; receipt/bank are set when paid up front. */
  orderId?: string | null;
  orderPending?: number | null;
  orderTotal?: number | null;
  receiptPath?: string | null;
  receiptName?: string | null;
  bankName?: string | null;
  reference?: string | null;
  additional?: number;
  amountPaid?: number | null;
}

export interface LibSummary {
  titles: number; copies: number; available: number; onLoan: number; overdue: number; pending: number; stockValue: number;
}

export interface FamilyChild { id: string; name: string; onLoan: number; owned: number }
export interface Family { id: string; name: string; phone: string | null; children: FamilyChild[] }

export interface StaffMember { id: string; name: string; role: string; phone: string | null; onLoan: number }

export type HistView = "borrowed" | "sold";
export interface HistPerson { key: string; name: string; type: "student" | "staff"; books: number; copies: number; amount: number; onLoan: number; overdue: number; lastAt: string }
export interface HistBook { id: string; bookId: string; bookTitle: string; thumbnail: string | null; author: string | null; qty: number; status: LibStatus; unitPrice: number; total: number; dueDate: string | null; overdue: boolean; createdAt: string; returnedAt: string | null }

interface Paged<T> { total: number; rows: T[] }

export const GRADES = [
  "Nursery", "KG", "Grade 1", "Grade 2", "Grade 3", "Grade 4", "Grade 5", "Grade 6",
  "Grade 7", "Grade 8", "Grade 9", "Grade 10", "Grade 11", "Grade 12", "All grades",
];

const rpc = <T,>(fn: string, args: Record<string, unknown> = {}) => callRpc<T>(fn, args);
const write = <T,>(fn: string, args: Record<string, unknown> = {}) => callWrite<T>(fn, args);

export function useLibraryBooks(f: { search?: string; grade?: string; includeArchived?: boolean; page?: number; pageSize?: number } = {}) {
  const pageSize = f.pageSize ?? 24;
  const page = f.page ?? 0;
  const q = useQuery({
    queryKey: ["library", "books", f.search ?? "", f.grade ?? "", !!f.includeArchived, page, pageSize],
    staleTime: 15_000,
    refetchOnWindowFocus: true,    // refreshes on focus, no timer
    placeholderData: keepPreviousData,
    queryFn: () => rpc<Paged<Book>>("library_list_books", {
      p_search: f.search?.trim() || null, p_grade: f.grade || null, p_include_archived: !!f.includeArchived,
      p_limit: pageSize, p_offset: page * pageSize,
    }),
  });
  return { ...q, rows: q.data?.rows ?? [], total: q.data?.total ?? 0, page, pageSize, pageCount: Math.max(1, Math.ceil((q.data?.total ?? 0) / pageSize)) };
}

export function useLibraryTransactions(f: { status?: string; studentId?: string; bookId?: string; page?: number; pageSize?: number } = {}, enabled = true) {
  const pageSize = f.pageSize ?? 30;
  const page = f.page ?? 0;
  const q = useQuery({
    queryKey: ["library", "tx", f.status ?? "", f.studentId ?? "", f.bookId ?? "", page, pageSize],
    enabled, staleTime: 10_000, refetchOnWindowFocus: true, placeholderData: keepPreviousData,
    queryFn: () => rpc<Paged<LibTx>>("library_list_transactions", {
      p_status: f.status || null, p_student_id: f.studentId || null, p_book_id: f.bookId || null,
      p_limit: pageSize, p_offset: page * pageSize,
    }),
  });
  return { ...q, rows: q.data?.rows ?? [], total: q.data?.total ?? 0, page, pageSize, pageCount: Math.max(1, Math.ceil((q.data?.total ?? 0) / pageSize)) };
}

export function useLibrarySummary(enabled: boolean) {
  return useQuery({
    queryKey: ["library", "summary"], enabled, staleTime: 10_000, refetchOnWindowFocus: true,
    queryFn: () => rpc<LibSummary>("library_summary"),
  });
}

export function useLibraryFamilies(f: { search?: string; page?: number; pageSize?: number } = {}, enabled = true) {
  const pageSize = f.pageSize ?? 30;
  const page = f.page ?? 0;
  const q = useQuery({
    queryKey: ["library", "families", f.search ?? "", page, pageSize],
    enabled, staleTime: 30_000, placeholderData: keepPreviousData,
    queryFn: () => rpc<Paged<Family>>("library_list_families", { p_search: f.search?.trim() || null, p_limit: pageSize, p_offset: page * pageSize }),
  });
  return { ...q, rows: q.data?.rows ?? [], total: q.data?.total ?? 0, page, pageSize, pageCount: Math.max(1, Math.ceil((q.data?.total ?? 0) / pageSize)) };
}

export function useLibraryStaff(f: { search?: string; page?: number; pageSize?: number } = {}, enabled = true) {
  const pageSize = f.pageSize ?? 30;
  const page = f.page ?? 0;
  const q = useQuery({
    queryKey: ["library", "staff", f.search ?? "", page, pageSize],
    enabled, staleTime: 30_000, placeholderData: keepPreviousData,
    queryFn: () => rpc<Paged<StaffMember>>("library_list_staff", { p_search: f.search?.trim() || null, p_limit: pageSize, p_offset: page * pageSize }),
  });
  return { ...q, rows: q.data?.rows ?? [], total: q.data?.total ?? 0, page, pageSize, pageCount: Math.max(1, Math.ceil((q.data?.total ?? 0) / pageSize)) };
}

export function useLibraryHistoryPeople(f: { view: HistView; search?: string; page?: number; pageSize?: number }) {
  const pageSize = f.pageSize ?? 30;
  const page = f.page ?? 0;
  const q = useQuery({
    queryKey: ["library", "history-people", f.view, f.search ?? "", page, pageSize],
    staleTime: 15_000, placeholderData: keepPreviousData,
    queryFn: () => rpc<Paged<HistPerson>>("library_history_people", { p_view: f.view, p_search: f.search?.trim() || null, p_limit: pageSize, p_offset: page * pageSize }),
  });
  return { ...q, rows: q.data?.rows ?? [], total: q.data?.total ?? 0, page, pageSize, pageCount: Math.max(1, Math.ceil((q.data?.total ?? 0) / pageSize)) };
}

export function useLibraryPersonBooks(person: string, view: HistView, enabled: boolean) {
  return useQuery({
    queryKey: ["library", "history-person-books", person, view], enabled, staleTime: 10_000,
    queryFn: () => rpc<HistBook[]>("library_history_person_books", { p_person: person, p_view: view }),
  });
}

export function useLibraryMyStudents(enabled: boolean) {
  return useQuery({
    queryKey: ["library", "my-students"], enabled, staleTime: 5 * 60_000,
    queryFn: () => rpc<{ id: string; name: string }[]>("library_my_students"),
  });
}

/** Mutations. Each refreshes library data; ones that create a fee also refresh fee screens. */
export function useLibraryActions() {
  const qc = useQueryClient();
  const refresh = (fees = false) => {
    void qc.invalidateQueries({ queryKey: ["library"] });
    if (fees) void qc.invalidateQueries({ predicate: (q) => /fee/i.test(String(q.queryKey[0])) });
  };
  return {
    saveBook: async (payload: Record<string, unknown>) => { const r = await write<{ id: string }>("library_save_book", { p_payload: payload }); refresh(); return r; },
    deleteBook: async (id: string) => { const r = await write<{ deleted?: boolean; archived?: boolean }>("library_delete_book", { p_book_id: id }); refresh(); return r; },
    request: async (a: { bookId: string; studentId: string; kind: "borrow" | "purchase"; qty: number; note?: string; payMode?: "cash" | "loan" }) => {
      const r = await write("library_request", { p_book_id: a.bookId, p_student_id: a.studentId, p_kind: a.kind, p_qty: a.qty, p_note: a.note ?? null, p_pay_mode: a.payMode ?? "cash" }); refresh(); return r;
    },
    /** Guardian cart checkout for ONE student: pay now (cash = bank transfer + receipt) or loan. Stays pending until approved. */
    checkout: async (a: { studentId: string; payMode: "cash" | "loan"; items: { bookId: string; qty: number }[]; note?: string; bankAccountId?: string; bankName?: string; reference?: string; receiptPath?: string; receiptName?: string; amountPaid?: number }) => {
      const r = await write<{ orderId: string; lines: number; total: number }>("library_checkout_paid", {
        p_student_id: a.studentId, p_pay_mode: a.payMode, p_payload: { items: a.items }, p_note: a.note ?? null,
        p_bank_account_id: a.bankAccountId ?? null, p_bank_name: a.bankName ?? null, p_reference: a.reference ?? null,
        p_receipt_path: a.receiptPath ?? null, p_receipt_name: a.receiptName ?? null, p_amount_paid: a.amountPaid ?? null,
      }); refresh(); return r;
    },
    /** Admin cart sale to ONE student: books (+ additional fee each), amount paid now; the rest goes to Fees. */
    sellMany: async (a: { studentId: string; items: { bookId: string; qty: number; additional?: number }[]; amountPaid: number; note?: string }) => {
      const r = await write<{ books: number; total: number; paid: number; remaining: number }>("library_sell_many", { p_student_id: a.studentId, p_payload: { items: a.items }, p_amount_paid: a.amountPaid, p_note: a.note ?? null });
      refresh(true); return r;
    },
    /** Approve or decline a whole cart order at once. paid = payment received (receipt checked / cash in hand). */
    reviewOrder: async (a: { orderId: string; decision: "approve" | "reject"; note?: string; paid?: boolean }) => {
      const r = await write<{ lines: number }>("library_review_order_paid", { p_order_id: a.orderId, p_decision: a.decision, p_note: a.note ?? null, p_paid: !!a.paid }); refresh(true); return r;
    },
    cancel: async (id: string) => { const r = await write("library_cancel_request", { p_id: id }); refresh(); return r; },
    review: async (a: { id: string; decision: "approve" | "reject"; note?: string; dueDate?: string | null; paid?: boolean }) => {
      const r = await write<{ feeItemId?: string | null }>("library_review", { p_id: a.id, p_decision: a.decision, p_note: a.note ?? null, p_due_date: a.dueDate ?? null, p_paid: !!a.paid }); refresh(true); return r;
    },
    transfer: async (a: { bookId: string; studentId: string; kind: LibKind; qty: number; dueDate?: string | null; note?: string; paid?: boolean }) => {
      const r = await write<{ copiesAvailable: number }>("library_transfer", { p_book_id: a.bookId, p_student_id: a.studentId, p_kind: a.kind, p_qty: a.qty, p_due_date: a.dueDate ?? null, p_note: a.note ?? null, p_paid: !!a.paid }); refresh(true); return r;
    },
    transferMany: async (a: { studentId: string; kind: LibKind; items: { bookId: string; qty: number }[]; dueDate?: string | null; note?: string; paid?: boolean }) => {
      const r = await write<{ books: number; fees: number }>("library_transfer_many", { p_student_id: a.studentId, p_kind: a.kind, p_payload: { items: a.items }, p_due_date: a.dueDate ?? null, p_note: a.note ?? null, p_paid: !!a.paid }); refresh(true); return r;
    },
    lendStaff: async (a: { staffId: string; items: { bookId: string; qty: number }[]; dueDate?: string | null; note?: string }) => {
      const r = await write<{ books: number }>("library_lend_staff", { p_staff_id: a.staffId, p_payload: { items: a.items }, p_due_date: a.dueDate ?? null, p_note: a.note ?? null }); refresh(); return r;
    },
    giveBack: async (id: string, outcome: "returned" | "lost", note?: string) => {
      const r = await write("library_return", { p_id: id, p_outcome: outcome, p_note: note ?? null }); refresh(outcome === "lost"); return r;
    },
  };
}

/**
 * Shrinks a picked image to a small thumbnail data URL (≈ 10–40 KB) so it can
 * live in the database row. Output is WebP where supported, else JPEG.
 */
export async function fileToThumbnail(file: File, maxSide = 280): Promise<string> {
  if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) throw new Error("Choose a JPG, PNG or WebP image.");
  if (file.size > 12 * 1024 * 1024) throw new Error("That image is too large (max 12 MB).");
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error("Couldn't read that image.")); i.src = url;
    });
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.width * scale)); c.height = Math.max(1, Math.round(img.height * scale));
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Image processing isn't available in this browser.");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    for (const q of [0.78, 0.65, 0.5, 0.38]) {
      let out = c.toDataURL("image/webp", q);
      if (!out.startsWith("data:image/webp")) out = c.toDataURL("image/jpeg", q);
      if (out.length <= 140_000) return out;
    }
    throw new Error("That image is too detailed — try a smaller one.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Fee totals split by source: library sales vs every other school fee (migration 0094). */
export interface FeeTriple { billed: number; collected: number; outstanding: number }
export interface FeeSourceStats { library: FeeTriple; school: FeeTriple; total: FeeTriple }

export function useFeeSourceStats(yearId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: ["library", "fee-source-stats", yearId ?? ""],
    enabled, staleTime: 20_000, refetchOnWindowFocus: true,
    queryFn: () => rpc<FeeSourceStats>("fee_source_stats", { p_year_id: yearId ?? null }),
  });
}

/** Total / paid / remaining of one cart order (for the reviewer). */
export function useOrderAmounts(orderId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: ["library", "order-amounts", orderId ?? ""], enabled: enabled && !!orderId, staleTime: 10_000,
    queryFn: () => rpc<{ total: number; paid: number; remaining: number }>("library_order_amounts", { p_order_id: orderId }),
  });
}
