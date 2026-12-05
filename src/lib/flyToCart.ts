/** "Added to cart" animation: a small book cover arcs from the button you pressed into the floating cart. */
/** Resolves when the cover lands (immediately if there is nothing to animate) — add to the cart then, so the number changes on arrival. */
export function flyToCart(from: Element | null, cover: string | null): Promise<void> {
  if (typeof document === "undefined" || !from || !("animate" in HTMLElement.prototype)) return Promise.resolve();
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return Promise.resolve();

  const a = from.getBoundingClientRect();
  const fab = document.querySelector("[data-cart-fab]")?.getBoundingClientRect();
  const sx = a.left + a.width / 2, sy = a.top + a.height / 2;
  // The cart button doesn't exist yet for the first book, so aim where it will appear (bottom right).
  const tx = fab ? fab.left + 34 : window.innerWidth - 120;
  const ty = fab ? fab.top + fab.height / 2 : window.innerHeight - 108;

  const el = document.createElement("div");
  el.setAttribute("aria-hidden", "true");
  Object.assign(el.style, {
    position: "fixed", left: "0", top: "0", width: "46px", height: "62px", zIndex: "9999", pointerEvents: "none",
    borderRadius: "7px", boxShadow: "0 10px 26px -6px rgba(0,0,0,.45), 0 0 0 2px rgba(255,255,255,.85)",
    background: cover ? `center / cover no-repeat url("${cover}")` : "linear-gradient(135deg,#2f8f6b,#14573f)",
    willChange: "transform, opacity",
  });
  document.body.appendChild(el);

  const at = (x: number, y: number, s: number, r: number) => `translate(${x - 23}px, ${y - 31}px) scale(${s}) rotate(${r}deg)`;
  const mx = (sx + tx) / 2 - (tx - sx) * 0.1, my = Math.min(sy, ty) - 90;   // arc peak above both points
  const anim = el.animate([
    { transform: at(sx, sy, 0.6, -8), opacity: 0.2, offset: 0 },
    { transform: at(sx + (mx - sx) * 0.35, sy + (my - sy) * 0.6, 1.15, -4), opacity: 1, offset: 0.25 },
    { transform: at(mx, my, 1, 6), opacity: 1, offset: 0.5 },
    { transform: at(tx, ty, 0.22, 18), opacity: 0.35, offset: 1 },
  ], { duration: 720, easing: "cubic-bezier(.45,.05,.35,1)" });
  return new Promise((done) => { anim.onfinish = anim.oncancel = () => { el.remove(); done(); }; });
}
