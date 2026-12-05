import { useEffect, useSyncExternalStore } from "react";
import type { Book } from "./library";

/**
 * Library shopping cart. Lives in this browser (localStorage, one cart per signed-in user) — nothing
 * is reserved until checkout, and the server re-checks stock, prices and permissions on every order.
 */
export type CartBook = Pick<Book, "id" | "title" | "author" | "price" | "thumbnail" | "grade" | "copiesAvailable">;
export interface CartLine { book: CartBook; qty: number }

let key = "library.cart.v1.anon";
let lines: CartLine[] = [];
const subs = new Set<() => void>();

const valid = (l: unknown): l is CartLine => {
  const x = l as CartLine;
  return !!x && typeof x.qty === "number" && x.qty >= 1 && !!x.book && typeof x.book.id === "string" && typeof x.book.title === "string";
};
function load(): CartLine[] {
  try {
    const raw = localStorage.getItem(key);
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter(valid) : [];
  } catch { return []; }
}
function persist() {
  try {
    let json = JSON.stringify(lines);
    // Covers are small data URLs; if the cart gets heavy, drop them rather than hit the storage quota.
    if (json.length > 600_000) json = JSON.stringify(lines.map((l) => ({ ...l, book: { ...l.book, thumbnail: null } })));
    localStorage.setItem(key, json);
  } catch { /* storage full or blocked: the cart still works for this visit */ }
}
function emit() { persist(); subs.forEach((f) => f()); }
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const snapshot = () => lines;

const clampQty = (qty: number, max: number) => Math.max(1, Math.min(max, Math.floor(qty) || 1));

export const cartActions = {
  add(book: CartBook, max: number, qty = 1) {
    const i = lines.findIndex((l) => l.book.id === book.id);
    if (i >= 0) lines = lines.map((l, j) => (j === i ? { book, qty: clampQty(l.qty + qty, max) } : l));
    else lines = [...lines, { book, qty: clampQty(qty, max) }];
    emit();
  },
  setQty(id: string, qty: number, max: number) { lines = lines.map((l) => (l.book.id === id ? { ...l, qty: clampQty(qty, max) } : l)); emit(); },
  remove(id: string) { lines = lines.filter((l) => l.book.id !== id); emit(); },
  removeMany(ids: string[]) { const s = new Set(ids); lines = lines.filter((l) => !s.has(l.book.id)); emit(); },
  clear() { lines = []; emit(); },
};

export function useLibraryCart(userId: string | undefined) {
  const want = `library.cart.v1.${userId ?? "anon"}`;
  // Switch carts synchronously when a different person signs in on the same device.
  if (want !== key) { key = want; lines = load(); }
  useEffect(() => { subs.forEach((f) => f()); }, [want]);
  const current = useSyncExternalStore(subscribe, snapshot);
  const count = current.reduce((n, l) => n + l.qty, 0);
  const total = current.reduce((n, l) => n + l.qty * l.book.price, 0);
  return {
    lines: current, count, total,
    qtyOf: (id: string) => current.find((l) => l.book.id === id)?.qty ?? 0,
    ...cartActions,
  };
}
