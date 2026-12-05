import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MoreVertical, Pencil, Trash2 } from "lucide-react";

/** The admin "⋯" menu on a book card: keeps the card to a single main button (Add to cart). */
export function BookMenu({ onEdit, onRemove, busy }: { onEdit: () => void; onRemove: () => void; busy?: boolean }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const close = () => setPos(null);

  useEffect(() => {
    if (!pos) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", k);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => { window.removeEventListener("keydown", k); window.removeEventListener("scroll", close, true); window.removeEventListener("resize", close); };
  }, [pos]);

  const toggle = () => {
    if (pos) return close();
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const w = 176, h = 92;
    setPos({ left: Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w)), top: r.bottom + h + 8 > window.innerHeight ? r.top - h - 6 : r.bottom + 6 });
  };
  const item = "flex w-full cursor-pointer items-center gap-2.5 px-3 py-2.5 text-left text-[13px] font-semibold transition";

  return (
    <>
      <button ref={btn} type="button" onClick={toggle} disabled={busy} aria-label="More actions" aria-haspopup="menu" aria-expanded={!!pos}
        className="ml-auto flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-mist text-soft transition hover:bg-pine-50 hover:text-ink disabled:opacity-50">
        <MoreVertical className="h-4 w-4" />
      </button>
      {pos && createPortal(
        <div className="fixed inset-0 z-[60]" onClick={close}>
          <div role="menu" style={{ top: pos.top, left: pos.left, width: 176 }} onClick={(e) => e.stopPropagation()}
            className="anim-pop absolute overflow-hidden rounded-xl border border-mist bg-card py-1 shadow-xl">
            <button role="menuitem" type="button" className={`${item} text-ink hover:bg-pine-50`} onClick={() => { close(); onEdit(); }}><Pencil className="h-4 w-4 text-soft" /> Edit book</button>
            <button role="menuitem" type="button" className={`${item} text-rust-700 hover:bg-rust-100`} onClick={() => { close(); onRemove(); }}><Trash2 className="h-4 w-4" /> Remove book</button>
          </div>
        </div>, document.body)}
    </>
  );
}
