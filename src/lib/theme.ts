/* Colour themes. "pine" is the original green; "indigo" matches the school logo.
   The theme is applied by setting data-theme on <html>; src/index.css overrides
   the palette variables for each non-default theme. */
export type ThemeId = "pine" | "indigo";

export const THEMES: { id: ThemeId; name: string; blurb: string; swatches: string[]; meta: string }[] = [
  { id: "pine", name: "Pine Green", blurb: "The original green look.", swatches: ["#16352a", "#2c654c", "#93bba4", "#eeb73f"], meta: "#173f34" },
  { id: "indigo", name: "Royal Indigo", blurb: "Matches the school logo: a calm, softer indigo with gold.", swatches: ["#272545", "#4c4784", "#a29dcb", "#eeb73f"], meta: "#272545" },
];

const KEY = "school_theme";

export function getStoredTheme(): ThemeId {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "indigo" || v === "pine") return v;
  } catch { /* storage unavailable */ }
  return "pine";
}

export function applyTheme(id: ThemeId): void {
  const root = document.documentElement;
  if (id === "pine") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", id);
  const meta = THEMES.find((t) => t.id === id)?.meta ?? "#173f34";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", meta);
}

export function setTheme(id: ThemeId): void {
  try { localStorage.setItem(KEY, id); } catch { /* storage unavailable */ }
  applyTheme(id);
}
