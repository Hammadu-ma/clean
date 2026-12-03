import { useEffect, useRef, useState } from "react";
import { Globe, Check, Sun, Moon, MonitorSmartphone } from "lucide-react";
import { LANGS, setLang, useT } from "./i18n";
import { setCalendar, useCalendar, type Calendar } from "./calendar";
import { setThemePref, useThemePref, type ThemePref } from "./theme";

const THEMES: { id: ThemePref; label: string; icon: typeof Sun }[] = [
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon },
  { id: "auto", label: "Auto", icon: MonitorSmartphone },
];

const CALENDARS: { id: Calendar; label: string; short: string }[] = [
  { id: "gregorian", label: "Gregorian", short: "GC" },
  { id: "ethiopian", label: "Ethiopian", short: "EC" },
];

/** Globe button (icon-only on phones) opening a small Language + Calendar menu. */
export function PreferencesMenu() {
  const { t, lang } = useT();
  const cal = useCalendar();
  const themePref = useThemePref();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const row = (active: boolean) =>
    `flex w-full cursor-pointer items-center justify-between gap-3 rounded-md px-2.5 py-2 text-left text-[13px] font-semibold transition-colors ${
      active ? "bg-pine-50 text-pine-800 dark:text-mint-100" : "text-ink hover:bg-paper"
    }`;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${t("Language")} / ${t("Calendar")}`}
        title={`${t("Language")} / ${t("Calendar")}`}
        className="flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-mist px-2.5 text-soft transition-colors hover:border-pine-300 hover:bg-pine-50 hover:text-pine-700 dark:hover:text-mint-200"
      >
        <Globe className="h-4 w-4" />
        <span className="hidden font-mono text-[11px] font-bold uppercase sm:inline">{lang} · {cal === "ethiopian" ? "EC" : "GC"}</span>
      </button>
      {open && (
        <div role="menu" className="anim-pop absolute right-0 top-full z-50 mt-2 w-60 max-w-[calc(100vw-1.5rem)] rounded-xl border border-mist bg-card p-2 shadow-2xl ring-1 ring-black/5">
          <p className="px-2.5 pb-1 pt-1 text-[10px] font-bold uppercase tracking-[0.16em] text-soft">{t("Language")}</p>
          {LANGS.map((l) => (
            <button key={l.code} type="button" role="menuitemradio" aria-checked={lang === l.code} onClick={() => setLang(l.code)} className={row(lang === l.code)}>
              <span>{l.label}</span>{lang === l.code && <Check className="h-4 w-4" />}
            </button>
          ))}
          <div className="my-1.5 h-px bg-mist" />
          <p className="px-2.5 pb-1 pt-1 text-[10px] font-bold uppercase tracking-[0.16em] text-soft">{t("Calendar")}</p>
          {CALENDARS.map((c) => (
            <button key={c.id} type="button" role="menuitemradio" aria-checked={cal === c.id} onClick={() => setCalendar(c.id)} className={row(cal === c.id)}>
              <span>{t(c.label)} <span className="font-mono text-[10.5px] font-bold text-soft">({c.short})</span></span>
              {cal === c.id && <Check className="h-4 w-4" />}
            </button>
          ))}
          <div className="my-1.5 h-px bg-mist" />
          <p className="px-2.5 pb-1 pt-1 text-[10px] font-bold uppercase tracking-[0.16em] text-soft">{t("Appearance")}</p>
          <div className="grid grid-cols-3 gap-1 px-0.5 pb-0.5">
            {THEMES.map(({ id, label, icon: Icon }) => (
              <button key={id} type="button" role="menuitemradio" aria-checked={themePref === id} onClick={() => setThemePref(id)}
                className={`flex cursor-pointer flex-col items-center gap-1 rounded-md px-1 py-2 text-[11.5px] font-semibold transition-colors ${themePref === id ? "bg-pine-50 text-pine-800 dark:text-mint-100 ring-1 ring-pine-300" : "text-soft hover:bg-paper"}`}>
                <Icon className="h-4 w-4" />{t(label)}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
