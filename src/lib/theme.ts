import { useSyncExternalStore } from "react";

/** Light / dark / follow-the-device. The choice is stored per device; index.html applies it
 *  before first paint so there is no white flash. */
export type ThemePref = "light" | "dark" | "auto";
const KEY = "theme";
const THEME_COLOR = { light: "#173f34", dark: "#0b1410" } as const;

const mq = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
const listeners = new Set<() => void>();

export function getThemePref(): ThemePref {
  try { const v = localStorage.getItem(KEY); if (v === "light" || v === "dark") return v; } catch { /* storage blocked */ }
  return "auto";
}
export function resolveTheme(pref: ThemePref = getThemePref()): "light" | "dark" {
  return pref === "auto" ? (mq?.matches ? "dark" : "light") : pref;
}

function apply(theme: "light" | "dark") {
  const root = document.documentElement;
  root.setAttribute("data-theme", theme);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLOR[theme]);
}
function emit() { listeners.forEach((l) => l()); }

export function setThemePref(pref: ThemePref) {
  try { if (pref === "auto") localStorage.removeItem(KEY); else localStorage.setItem(KEY, pref); } catch { /* storage blocked */ }
  apply(resolveTheme(pref));
  emit();
}

if (typeof window !== "undefined") {
  apply(resolveTheme());
  mq?.addEventListener("change", () => { if (getThemePref() === "auto") { apply(resolveTheme()); emit(); } });
  // Paper copies are always light, whatever the screen is showing.
  let before: string | null = null;
  window.addEventListener("beforeprint", () => { before = document.documentElement.getAttribute("data-theme"); document.documentElement.setAttribute("data-theme", "light"); });
  window.addEventListener("afterprint", () => { if (before) document.documentElement.setAttribute("data-theme", before); before = null; });
}

const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
/** The theme currently on screen ("light" | "dark"). */
export function useTheme(): "light" | "dark" { return useSyncExternalStore(subscribe, () => resolveTheme(), () => "light"); }
export function useThemePref(): ThemePref { return useSyncExternalStore(subscribe, () => getThemePref(), () => "auto"); }
