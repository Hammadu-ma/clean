/**
 * The app's own dropdown / date / time pickers — they replace the browser's
 * native popups so every screen looks the same on every device.
 *
 *  • SelectField      custom listbox (search box once a list is long, keyboard
 *                     navigation, type-ahead). Used by <Select> in ui.tsx.
 *  • DateField        month-grid calendar in the ACTIVE calendar (Gregorian or
 *                     Ethiopian), 3-level month/year navigation, min/max, Today.
 *  • TimeField        hour / minute / AM-PM columns.
 *  • DateTimeField    calendar + time columns (type="datetime-local").
 *  • MonthField       month + year picker (type="month").
 *
 * On phones every picker opens as a bottom sheet; on larger screens as a
 * popover anchored to the field. Values keep the exact native formats
 * ("YYYY-MM-DD", "HH:mm", "YYYY-MM-DDTHH:mm", "YYYY-MM") so no caller changes.
 * This file must not import ui.tsx (ui.tsx imports it).
 */
import {
  Children, Fragment, isValidElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type ChangeEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Calendar as CalendarIcon, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, Search, X } from "lucide-react";
import {
  ethiopianMonthNames, ethiopianToDate, formatCalendarDate, toEthiopian, useCalendar, weekdayShortNames,
  type Calendar,
} from "./lib/calendar";
import { useT } from "./lib/i18n";

/* ------------------------------------------------------------------ utils */

/** Builds the object callers expect from a native onChange: only `target.value` (and name/id) are ever read. */
export function synthChange(value: string, extra: { name?: string; id?: string } = {}) {
  const target = { value, name: extra.name ?? "", id: extra.id ?? "", type: "picker" };
  return { target, currentTarget: target } as unknown as ChangeEvent<HTMLInputElement & HTMLSelectElement>;
}

const pad = (n: number) => String(n).padStart(2, "0");
const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function parseISO(s?: string | null): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s ?? "");
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
function parseHM(s?: string | null): { h: number; m: number } | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(s ?? "");
  return m ? { h: Math.min(23, Number(m[1])), m: Math.min(59, Number(m[2])) } : null;
}
const fmtTime12 = (h: number, m: number) => `${pad(h % 12 === 0 ? 12 : h % 12)}:${pad(m)} ${h >= 12 ? "PM" : "AM"}`;

interface YMD { y: number; m: number; d: number }
const toCal = (dt: Date, cal: Calendar): YMD => {
  if (cal === "gregorian") return { y: dt.getFullYear(), m: dt.getMonth() + 1, d: dt.getDate() };
  const e = toEthiopian(dt);
  return { y: e.year, m: e.month, d: e.day };
};
const fromCal = (p: YMD, cal: Calendar): Date => (cal === "gregorian" ? new Date(p.y, p.m - 1, p.d) : ethiopianToDate(p.y, p.m, p.d));
const monthsIn = (cal: Calendar) => (cal === "gregorian" ? 12 : 13);
const daysIn = (y: number, m: number, cal: Calendar) => (cal === "gregorian" ? new Date(y, m, 0).getDate() : m < 13 ? 30 : y % 4 === 3 ? 6 : 5);

function useIsMobile() {
  const [mobile, setMobile] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 639px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const h = () => setMobile(mq.matches);
    mq.addEventListener("change", h);
    return () => mq.removeEventListener("change", h);
  }, []);
  return mobile;
}

/* ---------------------------------------------------------------- popover */

function Popover({ anchor, onClose, width, title, children }: {
  anchor: RefObject<HTMLElement | null>; onClose: () => void; width: number; title: string; children: ReactNode;
}) {
  const mobile = useIsMobile();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (mobile) return;
    const place = () => {
      const a = anchor.current?.getBoundingClientRect();
      const el = ref.current;
      if (!a || !el) return;
      const w = el.offsetWidth, h = el.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
      const left = Math.min(Math.max(8, a.left), Math.max(8, vw - w - 8));
      let top = a.bottom + 6;
      if (top + h > vh - 8) top = a.top - h - 6 > 8 ? a.top - h - 6 : Math.max(8, vh - h - 8);
      setPos({ top, left });
    };
    place();
    const ro = typeof ResizeObserver !== "undefined" && ref.current ? new ResizeObserver(place) : null;
    if (ro && ref.current) ro.observe(ref.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => { ro?.disconnect(); window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [anchor, mobile]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation(); // never let Escape also close the modal underneath
      onClose();
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor.current?.contains(t)) return;
      if (!mobile) onClose();
    };
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown, true);
    return () => { window.removeEventListener("keydown", onKey, true); document.removeEventListener("pointerdown", onDown, true); };
  }, [onClose, anchor, mobile]);

  const shadow = "shadow-[0_14px_44px_-10px_rgba(13,33,26,0.38)]";
  return createPortal(
    mobile ? (
      <div className="fixed inset-0 z-[80]">
        <div className="absolute inset-0 bg-pine-950/45 backdrop-blur-[2px]" onClick={onClose} />
        <div ref={ref} className={`anim-rise absolute inset-x-0 bottom-0 flex max-h-[82vh] flex-col rounded-t-2xl border-t border-mist bg-card ${shadow}`} style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
          <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-mist" />
          <div className="flex shrink-0 items-center justify-between px-4 py-2">
            <p className="text-[13px] font-bold text-ink">{title}</p>
            <button type="button" onClick={onClose} className="cursor-pointer rounded-md p-1.5 text-soft hover:bg-paper hover:text-ink" aria-label="Close"><X className="h-4 w-4" /></button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">{children}</div>
        </div>
      </div>
    ) : (
      <div ref={ref} className={`anim-rise fixed z-[80] overflow-hidden rounded-xl border border-mist bg-card ${shadow}`} style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, width }}>
        {children}
      </div>
    ),
    document.body,
  );
}

/** Shared trigger button shell for all fields. */
function Trigger({ cls, open, disabled, icon, label, placeholder, id, ariaLabel, title, onClick, onKeyDown, btnRef }: {
  cls: string; open: boolean; disabled?: boolean; icon?: ReactNode; label: string; placeholder: boolean; id?: string;
  ariaLabel?: string; title?: string; onClick: () => void; onKeyDown?: (e: ReactKeyboardEvent<HTMLButtonElement>) => void;
  btnRef: RefObject<HTMLButtonElement>;
}) {
  return (
    <button
      ref={btnRef} type="button" id={id} disabled={disabled} onClick={onClick} onKeyDown={onKeyDown}
      aria-haspopup="dialog" aria-expanded={open} aria-label={ariaLabel} title={title}
      className={`${cls} flex cursor-pointer items-center justify-between gap-2 text-left ${open ? "border-pine-500 ring-2 ring-pine-500/20" : ""}`}
    >
      {icon}
      <span className={`min-w-0 flex-1 truncate ${placeholder ? "text-soft/70" : ""}`}>{label}</span>
      <ChevronDown className={`h-4 w-4 shrink-0 text-soft transition-transform ${open ? "rotate-180" : ""}`} />
    </button>
  );
}

/* ----------------------------------------------------------------- select */

export interface SelectOption { value: string; label: string; disabled?: boolean; group?: string }

function nodeText(n: ReactNode): string {
  if (n == null || typeof n === "boolean") return "";
  if (typeof n === "string" || typeof n === "number") return String(n);
  if (Array.isArray(n)) return n.map(nodeText).join("");
  if (isValidElement(n)) return nodeText((n.props as { children?: ReactNode }).children);
  return "";
}

/** Turns <option>/<optgroup>/fragments/arrays (as children of the old <select>) into a flat list. */
export function optionsFromChildren(children: ReactNode, group?: string, out: SelectOption[] = []): SelectOption[] {
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    const props = child.props as { value?: unknown; disabled?: boolean; label?: string; children?: ReactNode };
    if (child.type === "option") {
      const label = nodeText(props.children);
      out.push({ value: props.value != null ? String(props.value) : label, label, disabled: props.disabled, group });
    } else if (child.type === "optgroup") {
      optionsFromChildren(props.children, props.label, out);
    } else if (child.type === Fragment || props.children) {
      optionsFromChildren(props.children, group, out);
    }
  });
  return out;
}

export function SelectField({ value, options, onPick, cls, disabled, id, ariaLabel, title, name, placeholder }: {
  value: string; options: SelectOption[]; onPick: (v: string) => void; cls: string; disabled?: boolean;
  id?: string; ariaLabel?: string; title?: string; name?: string; placeholder?: string;
}) {
  const { t } = useT();
  const mobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(-1);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const typed = useRef({ s: "", t: 0 });

  const selected = options.find((o) => o.value === value);
  const searchable = options.length >= 10;
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? options.filter((o) => o.label.toLowerCase().includes(needle)) : options;
  }, [options, q]);

  const close = useCallback(() => { setOpen(false); setQ(""); btn.current?.focus({ preventScroll: true }); }, []);
  const pick = (o: SelectOption) => { if (o.disabled) return; onPick(o.value); close(); };

  useEffect(() => {
    if (!open) return;
    setActive(Math.max(0, shown.findIndex((o) => o.value === value)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => { if (open) setActive(shown.length ? Math.min(Math.max(active, 0), shown.length - 1) : -1); /* eslint-disable-next-line */ }, [q]);
  useEffect(() => {
    if (open) panel.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);
  useEffect(() => { if (open && !searchable) panel.current?.focus({ preventScroll: true }); }, [open, searchable]);

  const move = (dir: 1 | -1) => {
    if (!shown.length) return;
    let i = active;
    for (let n = 0; n < shown.length; n++) { i = (i + dir + shown.length) % shown.length; if (!shown[i].disabled) break; }
    setActive(i);
  };
  const onListKey = (e: ReactKeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    else if (e.key === "Home") { e.preventDefault(); setActive(0); }
    else if (e.key === "End") { e.preventDefault(); setActive(shown.length - 1); }
    else if (e.key === "Enter") { e.preventDefault(); if (shown[active]) pick(shown[active]); }
    else if (e.key === "Tab") close();
    else if (!searchable && e.key.length === 1 && !e.ctrlKey && !e.metaKey) { // type-ahead
      const now = Date.now();
      typed.current.s = now - typed.current.t > 700 ? e.key.toLowerCase() : typed.current.s + e.key.toLowerCase();
      typed.current.t = now;
      const i = shown.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(typed.current.s));
      if (i >= 0) setActive(i);
    }
  };

  const label = selected ? selected.label : placeholder ?? t("Select…");
  const isPlaceholder = !selected || selected.value === "";
  const width = Math.max(btn.current?.offsetWidth ?? 0, 200);
  let lastGroup: string | undefined;

  return (
    <>
      <Trigger
        btnRef={btn} cls={cls} open={open} disabled={disabled} id={id} ariaLabel={ariaLabel} title={title}
        label={label} placeholder={isPlaceholder} onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (["ArrowDown", "ArrowUp"].includes(e.key)) { e.preventDefault(); setOpen(true); } }}
      />
      {name && <input type="hidden" name={name} value={value} />}
      {open && (
        <Popover anchor={btn} onClose={close} width={width} title={ariaLabel || title || t("Select")}>
          <div ref={panel} tabIndex={-1} onKeyDown={onListKey} className="flex flex-col outline-none">
            {searchable && (
              <div className="relative border-b border-mist p-2">
                <Search className="pointer-events-none absolute left-4 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-soft" />
                <input
                  autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Search…")}
                  className="w-full rounded-lg border border-mist bg-paper py-1.5 pl-7 pr-2 text-[13px] text-ink outline-none focus:border-pine-500 focus:ring-2 focus:ring-pine-500/20"
                />
              </div>
            )}
            <div role="listbox" className={`overflow-y-auto p-1 ${mobile ? "" : "max-h-64"}`}>
              {shown.length === 0 && <p className="px-3 py-4 text-center text-[12.5px] text-soft">{t("No matches")}</p>}
              {shown.map((o, i) => {
                const header = o.group && o.group !== lastGroup ? o.group : null;
                lastGroup = o.group;
                const isSel = o.value === value;
                return (
                  <Fragment key={`${o.value}-${i}`}>
                    {header && <p className="px-3 pb-1 pt-2 text-[10.5px] font-bold uppercase tracking-[0.1em] text-soft">{header}</p>}
                    <button
                      type="button" role="option" aria-selected={isSel} data-i={i} disabled={o.disabled}
                      onClick={() => pick(o)} onMouseEnter={() => setActive(i)}
                      className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 ${mobile ? "py-3" : "py-2"} text-left text-[13.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                        i === active ? "bg-pine-50" : ""
                      } ${isSel ? "font-semibold text-pine-800 dark:text-mint-100" : "text-ink"}`}
                    >
                      <span className={`min-w-0 flex-1 ${o.value === "" ? "text-soft" : ""}`}>{o.label || "—"}</span>
                      {isSel && <Check className="h-4 w-4 shrink-0 text-pine-700 dark:text-mint-200" />}
                    </button>
                  </Fragment>
                );
              })}
            </div>
          </div>
        </Popover>
      )}
    </>
  );
}

/* --------------------------------------------------------------- calendar */

function monthName(m: number, cal: Calendar, lang: ReturnType<typeof useT>["lang"]) {
  if (cal === "ethiopian") return ethiopianMonthNames(lang)[m - 1] ?? String(m);
  return formatCalendarDate(new Date(2000, m - 1, 1), { month: "long" }, lang, "gregorian");
}

const navBtn = "grid h-8 w-8 cursor-pointer place-items-center rounded-lg text-soft transition-colors hover:bg-paper hover:text-ink disabled:cursor-not-allowed disabled:opacity-30";

function CalendarPanel({ value, min, max, cal, onPick }: { value: string; min?: string; max?: string; cal: Calendar; onPick: (iso: string) => void }) {
  const { t, lang } = useT();
  const today = new Date();
  const sel = parseISO(value);
  const seed = toCal(sel ?? today, cal);
  const [view, setView] = useState<{ y: number; m: number }>({ y: seed.y, m: seed.m });
  const [mode, setMode] = useState<"days" | "months" | "years">("days");
  const [yearPage, setYearPage] = useState(Math.floor(seed.y / 12) * 12);
  const todayISO = isoOf(today);
  const out = (iso: string) => (min && iso < min) || (max && iso > max);

  const step = (dir: 1 | -1) => setView((v) => {
    let m = v.m + dir, y = v.y;
    if (m < 1) { m = monthsIn(cal); y -= 1; } else if (m > monthsIn(cal)) { m = 1; y += 1; }
    return { y, m };
  });

  const first = fromCal({ y: view.y, m: view.m, d: 1 }, cal);
  const lead = (first.getDay() + 6) % 7; // Monday-first
  const total = daysIn(view.y, view.m, cal);
  const cells: (number | null)[] = [...Array(lead).fill(null), ...Array.from({ length: total }, (_, i) => i + 1)];
  const heads = [1, 2, 3, 4, 5, 6, 0].map((d) => { const n = weekdayShortNames(lang)[d]; return lang === "am" ? n.slice(0, 1) : n.slice(0, 2); });

  const headerBtn = "cursor-pointer rounded-lg px-2 py-1 text-[13.5px] font-bold text-ink transition-colors hover:bg-paper";

  return (
    <div className="p-3">
      {mode === "days" && (
        <>
          <div className="mb-2 flex items-center justify-between">
            <button type="button" className={navBtn} onClick={() => step(-1)} aria-label="Previous month"><ChevronLeft className="h-4 w-4" /></button>
            <button type="button" className={headerBtn} onClick={() => setMode("months")}>{monthName(view.m, cal, lang)} {view.y}</button>
            <button type="button" className={navBtn} onClick={() => step(1)} aria-label="Next month"><ChevronRight className="h-4 w-4" /></button>
          </div>
          <div className="grid grid-cols-7 gap-y-1 text-center">
            {heads.map((h, i) => <span key={i} className="pb-1 text-[10.5px] font-bold uppercase tracking-wider text-soft">{h}</span>)}
            {cells.map((d, i) => {
              if (d == null) return <span key={`b${i}`} />;
              const dt = fromCal({ y: view.y, m: view.m, d }, cal);
              const iso = isoOf(dt);
              const isSel = iso === value, isToday = iso === todayISO, off = !!out(iso);
              return (
                <button
                  key={d} type="button" disabled={off} onClick={() => onPick(iso)}
                  className={`mx-auto grid h-9 w-9 cursor-pointer place-items-center rounded-full text-[13px] tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-30 ${
                    isSel ? "bg-pine-700 font-bold text-white shadow-sm" : isToday ? "font-bold text-pine-800 dark:text-mint-100 ring-1 ring-inset ring-pine-500 hover:bg-pine-50" : "text-ink hover:bg-pine-50"
                  }`}
                >{d}</button>
              );
            })}
          </div>
        </>
      )}
      {mode === "months" && (
        <>
          <div className="mb-2 flex items-center justify-between">
            <button type="button" className={navBtn} onClick={() => setView((v) => ({ ...v, y: v.y - 1 }))} aria-label="Previous year"><ChevronLeft className="h-4 w-4" /></button>
            <button type="button" className={headerBtn} onClick={() => { setYearPage(Math.floor(view.y / 12) * 12); setMode("years"); }}>{view.y}</button>
            <button type="button" className={navBtn} onClick={() => setView((v) => ({ ...v, y: v.y + 1 }))} aria-label="Next year"><ChevronRight className="h-4 w-4" /></button>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {Array.from({ length: monthsIn(cal) }, (_, i) => i + 1).map((m) => (
              <button key={m} type="button" onClick={() => { setView((v) => ({ ...v, m })); setMode("days"); }}
                className={`cursor-pointer truncate rounded-lg px-1 py-2.5 text-[12.5px] font-semibold transition-colors ${m === view.m ? "bg-pine-700 text-white" : "text-ink hover:bg-pine-50"}`}>
                {monthName(m, cal, lang)}
              </button>
            ))}
          </div>
        </>
      )}
      {mode === "years" && (
        <>
          <div className="mb-2 flex items-center justify-between">
            <button type="button" className={navBtn} onClick={() => setYearPage((p) => p - 12)} aria-label="Earlier years"><ChevronLeft className="h-4 w-4" /></button>
            <span className="text-[13.5px] font-bold text-ink">{yearPage} – {yearPage + 11}</span>
            <button type="button" className={navBtn} onClick={() => setYearPage((p) => p + 12)} aria-label="Later years"><ChevronRight className="h-4 w-4" /></button>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {Array.from({ length: 12 }, (_, i) => yearPage + i).map((y) => (
              <button key={y} type="button" onClick={() => { setView((v) => ({ ...v, y })); setMode("months"); }}
                className={`cursor-pointer rounded-lg py-2.5 text-[13px] font-semibold tabular-nums transition-colors ${y === view.y ? "bg-pine-700 text-white" : "text-ink hover:bg-pine-50"}`}>{y}</button>
            ))}
          </div>
        </>
      )}
      <div className="mt-2 flex items-center justify-between border-t border-mist pt-2">
        <button type="button" disabled={!!out(todayISO)} onClick={() => onPick(todayISO)}
          className="cursor-pointer rounded-lg px-2.5 py-1.5 text-[12.5px] font-bold text-pine-700 dark:text-mint-200 transition-colors hover:bg-pine-50 disabled:cursor-not-allowed disabled:opacity-40">{t("Today")}</button>
        <span className="text-[11px] text-soft">{cal === "ethiopian" ? t("Ethiopian calendar") : ""}</span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------- time */

function TimePanel({ value, onPick, onDone }: { value: string; onPick: (hm: string) => void; onDone?: () => void }) {
  const { t } = useT();
  const cur = parseHM(value);
  const h12 = cur ? (cur.h % 12 === 0 ? 12 : cur.h % 12) : null;
  const pm = cur ? cur.h >= 12 : false;
  const emit = (h: number, m: number, isPm: boolean) => onPick(`${pad((h % 12) + (isPm ? 12 : 0))}:${pad(m)}`);
  const hoursRef = useRef<HTMLDivElement>(null), minsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    hoursRef.current?.querySelector<HTMLElement>("[data-sel='1']")?.scrollIntoView({ block: "center" });
    minsRef.current?.querySelector<HTMLElement>("[data-sel='1']")?.scrollIntoView({ block: "center" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const col = "h-48 overflow-y-auto rounded-lg border border-mist bg-paper/40 p-1";
  const item = (on: boolean) => `mb-0.5 block w-full cursor-pointer rounded-md py-1.5 text-center text-[13.5px] tabular-nums transition-colors ${on ? "bg-pine-700 font-bold text-white" : "text-ink hover:bg-pine-50"}`;
  return (
    <div className="p-3">
      <div className="grid grid-cols-[1fr_1fr_64px] gap-2">
        <div ref={hoursRef} className={col}>
          {Array.from({ length: 12 }, (_, i) => i + 1).map((h) => (
            <button key={h} type="button" data-sel={h === h12 ? 1 : 0} className={item(h === h12)} onClick={() => emit(h, cur?.m ?? 0, pm)}>{pad(h)}</button>
          ))}
        </div>
        <div ref={minsRef} className={col}>
          {Array.from({ length: 60 }, (_, m) => m).map((m) => (
            <button key={m} type="button" data-sel={cur && m === cur.m ? 1 : 0} className={item(!!cur && m === cur.m)} onClick={() => emit(h12 ?? 8, m, pm)}>{pad(m)}</button>
          ))}
        </div>
        <div className="flex flex-col gap-1.5">
          {(["AM", "PM"] as const).map((p) => (
            <button key={p} type="button" className={`${item(!!cur && (p === "PM") === pm)} border border-mist py-3`} onClick={() => emit(h12 ?? 8, cur?.m ?? 0, p === "PM")}>{p}</button>
          ))}
        </div>
      </div>
      <div className="mt-2 flex items-center justify-between border-t border-mist pt-2">
        <button type="button" className="cursor-pointer rounded-lg px-2.5 py-1.5 text-[12.5px] font-bold text-pine-700 dark:text-mint-200 transition-colors hover:bg-pine-50"
          onClick={() => { const n = new Date(); onPick(`${pad(n.getHours())}:${pad(n.getMinutes())}`); }}>{t("Now")}</button>
        {onDone && <button type="button" className="cursor-pointer rounded-lg bg-gold-400 px-3.5 py-1.5 text-[12.5px] font-bold text-pine-950 transition-colors hover:bg-gold-300" onClick={onDone}>{t("Done")}</button>}
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------- fields */

interface BaseProps {
  value: string; onPick: (v: string) => void; cls: string; disabled?: boolean; required?: boolean;
  id?: string; ariaLabel?: string; title?: string; placeholder?: string; min?: string; max?: string;
}

function ClearRow({ show, onClear }: { show: boolean; onClear: () => void }) {
  const { t } = useT();
  if (!show) return null;
  return <div className="border-t border-mist px-3 py-2"><button type="button" onClick={onClear} className="cursor-pointer text-[12.5px] font-semibold text-rust-700 dark:text-ember-300 hover:underline">{t("Clear")}</button></div>;
}

export function DateField({ value, onPick, cls, disabled, required, id, ariaLabel, title, placeholder, min, max }: BaseProps) {
  const { t, lang } = useT();
  const cal = useCalendar();
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const dt = parseISO(value);
  const label = dt ? formatCalendarDate(dt, { day: true, month: "short", year: true }, lang, cal) : placeholder ?? t("Select date");
  const close = useCallback(() => { setOpen(false); btn.current?.focus({ preventScroll: true }); }, []);
  return (
    <>
      <Trigger btnRef={btn} cls={cls} open={open} disabled={disabled} id={id} ariaLabel={ariaLabel} title={title} label={label} placeholder={!dt}
        icon={<CalendarIcon className="h-4 w-4 shrink-0 text-pine-600 dark:text-mint-300" />} onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); } }} />
      {open && (
        <Popover anchor={btn} onClose={close} width={304} title={ariaLabel || title || t("Select date")}>
          <CalendarPanel value={value} min={min} max={max} cal={cal} onPick={(iso) => { onPick(iso); close(); }} />
          <ClearRow show={!required && !!value} onClear={() => { onPick(""); close(); }} />
        </Popover>
      )}
    </>
  );
}

export function TimeField({ value, onPick, cls, disabled, required, id, ariaLabel, title, placeholder }: BaseProps) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const hm = parseHM(value);
  const label = hm ? fmtTime12(hm.h, hm.m) : placeholder ?? t("Select time");
  const close = useCallback(() => { setOpen(false); btn.current?.focus({ preventScroll: true }); }, []);
  return (
    <>
      <Trigger btnRef={btn} cls={cls} open={open} disabled={disabled} id={id} ariaLabel={ariaLabel} title={title} label={label} placeholder={!hm}
        icon={<Clock className="h-4 w-4 shrink-0 text-pine-600 dark:text-mint-300" />} onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); } }} />
      {open && (
        <Popover anchor={btn} onClose={close} width={256} title={ariaLabel || title || t("Select time")}>
          <TimePanel value={value} onPick={onPick} onDone={close} />
          <ClearRow show={!required && !!value} onClear={() => { onPick(""); close(); }} />
        </Popover>
      )}
    </>
  );
}

export function DateTimeField({ value, onPick, cls, disabled, required, id, ariaLabel, title, placeholder, min, max }: BaseProps) {
  const { t, lang } = useT();
  const cal = useCalendar();
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const [datePart, timePart = ""] = value.split("T");
  const dt = parseISO(datePart);
  const hm = parseHM(timePart);
  const label = dt
    ? `${formatCalendarDate(dt, { day: true, month: "short", year: true }, lang, cal)}${hm ? ` · ${fmtTime12(hm.h, hm.m)}` : ""}`
    : placeholder ?? t("Select date & time");
  const close = useCallback(() => { setOpen(false); btn.current?.focus({ preventScroll: true }); }, []);
  const join = (d: string, tm: string) => (d ? `${d}T${tm || "08:00"}` : "");
  return (
    <>
      <Trigger btnRef={btn} cls={cls} open={open} disabled={disabled} id={id} ariaLabel={ariaLabel} title={title} label={label} placeholder={!dt}
        icon={<CalendarIcon className="h-4 w-4 shrink-0 text-pine-600 dark:text-mint-300" />} onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); } }} />
      {open && (
        <Popover anchor={btn} onClose={close} width={304} title={ariaLabel || title || t("Select date & time")}>
          <CalendarPanel value={datePart} min={min?.slice(0, 10)} max={max?.slice(0, 10)} cal={cal} onPick={(iso) => onPick(join(iso, timePart))} />
          <div className="border-t border-mist"><TimePanel value={timePart} onPick={(hmv) => onPick(join(datePart || isoOf(new Date()), hmv))} onDone={close} /></div>
          <ClearRow show={!required && !!value} onClear={() => { onPick(""); close(); }} />
        </Popover>
      )}
    </>
  );
}

export function MonthField({ value, onPick, cls, disabled, id, ariaLabel, title, placeholder }: BaseProps) {
  const { t, lang } = useT();
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const m = /^(\d{4})-(\d{2})/.exec(value);
  const [year, setYear] = useState(m ? Number(m[1]) : new Date().getFullYear());
  const label = m ? `${monthName(Number(m[2]), "gregorian", lang)} ${m[1]}` : placeholder ?? t("Select month");
  const close = useCallback(() => { setOpen(false); btn.current?.focus({ preventScroll: true }); }, []);
  return (
    <>
      <Trigger btnRef={btn} cls={cls} open={open} disabled={disabled} id={id} ariaLabel={ariaLabel} title={title} label={label} placeholder={!m}
        icon={<CalendarIcon className="h-4 w-4 shrink-0 text-pine-600 dark:text-mint-300" />} onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); } }} />
      {open && (
        <Popover anchor={btn} onClose={close} width={288} title={ariaLabel || title || t("Select month")}>
          <div className="p-3">
            <div className="mb-2 flex items-center justify-between">
              <button type="button" className={navBtn} onClick={() => setYear((y) => y - 1)} aria-label="Previous year"><ChevronLeft className="h-4 w-4" /></button>
              <span className="text-[13.5px] font-bold text-ink">{year}</span>
              <button type="button" className={navBtn} onClick={() => setYear((y) => y + 1)} aria-label="Next year"><ChevronRight className="h-4 w-4" /></button>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {Array.from({ length: 12 }, (_, i) => i + 1).map((mo) => {
                const on = m && Number(m[1]) === year && Number(m[2]) === mo;
                return (
                  <button key={mo} type="button" onClick={() => { onPick(`${year}-${pad(mo)}`); close(); }}
                    className={`cursor-pointer rounded-lg py-2.5 text-[12.5px] font-semibold transition-colors ${on ? "bg-pine-700 text-white" : "text-ink hover:bg-pine-50"}`}>
                    {monthName(mo, "gregorian", lang).slice(0, 3)}
                  </button>
                );
              })}
            </div>
          </div>
        </Popover>
      )}
    </>
  );
}
