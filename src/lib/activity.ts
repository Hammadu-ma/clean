/**
 * One shared "is anyone actually using this tab?" signal.
 *
 * Every background refresh (React Query intervals, notification/permission
 * loops) is gated on this: a tab that is hidden, or that nobody has touched
 * for IDLE_MS, makes ZERO network requests. Touching the page again resumes
 * everything and triggers an immediate refresh where the query asks for it.
 * This is what stops forgotten open tabs from polling all day and night.
 */
const IDLE_MS = 5 * 60_000;
let last = Date.now();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((f) => f());

export function isUserActive(): boolean {
  if (typeof document === "undefined") return true;
  return document.visibilityState === "visible" && Date.now() - last < IDLE_MS;
}

/** Calls `cb` whenever activity state may have changed. Returns an unsubscribe. */
export function subscribeActivity(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

if (typeof window !== "undefined") {
  const bump = () => {
    const wasIdle = Date.now() - last >= IDLE_MS;
    last = Date.now();
    if (wasIdle) emit();
  };
  for (const ev of ["pointerdown", "pointermove", "keydown", "touchstart", "scroll", "wheel"]) {
    window.addEventListener(ev, bump, { passive: true });
  }
  document.addEventListener("visibilitychange", emit);
  window.setInterval(() => { if (Date.now() - last >= IDLE_MS) emit(); }, 30_000);
}

/**
 * Web-push bridge: the service worker tells open tabs when a push arrives, so
 * the bell, chat and badges can refresh the moment something actually happens
 * instead of polling for it.
 */
const pushListeners = new Set<() => void>();
export function subscribePush(cb: () => void): () => void {
  pushListeners.add(cb);
  return () => { pushListeners.delete(cb); };
}
if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (e: MessageEvent) => {
    if (e.data && e.data.type === "push-received") pushListeners.forEach((f) => f());
  });
}
