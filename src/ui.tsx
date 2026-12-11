import { createContext, useCallback, useContext, useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { DateField, DateTimeField, MonthField, SelectField, TimeField, optionsFromChildren, synthChange } from "./pickers";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import type { Role, Student, User } from "./types";
import { initials } from "./store";
import { useSignedUrl } from "./lib/storage";
import { useTx } from "./lib/i18n";

/* ================= primitives ================= */
/* Button hierarchy (use the named variants in new code):
 *   primary   — gold         : the main action on a screen or dialog (Save, Create, Add, Confirm)
 *   secondary — solid green  : supporting actions (Print, Export, Download, Try again)
 *   tertiary  — soft green   : low-emphasis actions (Cancel, Edit, Previous/Next)
 * The older names gold / solid / soft are the same three styles and remain valid. */
const PRIMARY_STYLE = "bg-gold-400 text-pine-950 hover:bg-gold-300 active:bg-gold-500 shadow-sm";
const SECONDARY_STYLE = "bg-pine-800 text-mint-50 hover:bg-pine-700 active:bg-pine-900 shadow-sm";
const TERTIARY_STYLE = "bg-pine-100 text-pine-800 dark:text-mint-100 hover:bg-pine-200";
const btnVariants: Record<string, string> = {
  primary: PRIMARY_STYLE,
  secondary: SECONDARY_STYLE,
  tertiary: TERTIARY_STYLE,
  solid: SECONDARY_STYLE,
  gold: PRIMARY_STYLE,
  soft: TERTIARY_STYLE,
  outline: "border border-mist bg-card text-ink hover:border-pine-400 hover:bg-pine-50",
  ghost: "text-soft hover:bg-pine-100/70 hover:text-pine-800 dark:hover:text-mint-100",
  danger: "bg-rust-600 text-white hover:bg-rust-500 shadow-sm",
  dangerSoft: "bg-rust-100 text-rust-700 dark:text-ember-300 hover:bg-rust-200",
};
const btnSizes: Record<string, string> = {
  sm: "text-[12.5px] px-2.5 py-1.5 gap-1.5",
  md: "text-[13.5px] px-3.5 py-2 gap-2",
  lg: "text-[14.5px] px-5 py-2.5 gap-2",
};

export function Btn({
  variant = "solid",
  size = "md",
  className = "",
  busy = false,
  disabled,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof btnVariants; size?: keyof typeof btnSizes; busy?: boolean }) {
  const { tx } = useTx();
  return (
    <button
      className={`relative inline-flex min-h-9 items-center justify-center rounded-lg font-semibold leading-none tracking-tight transition-all duration-150 disabled:opacity-45 disabled:pointer-events-none cursor-pointer whitespace-nowrap ${btnVariants[variant]} ${btnSizes[size]} ${className}`}
      disabled={disabled || busy}
      aria-busy={busy}
      {...props}
    >
      {busy && <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent opacity-80" />}
      <span className={`inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap leading-none ${busy ? "opacity-80" : ""}`}>{tx(children)}</span>
    </button>
  );
}

const chipTones: Record<string, string> = {
  pine: "bg-pine-100 text-pine-800 dark:text-mint-100 border-pine-200",
  gold: "bg-gold-100 text-gold-700 dark:text-gold-300 border-gold-200",
  rust: "bg-rust-100 text-rust-700 dark:text-ember-300 border-rust-200",
  steel: "bg-steel-100 text-steel-700 dark:text-sky-300 border-steel-100",
  gray: "bg-paper text-soft border-mist",
  dark: "bg-pine-900 text-mint-100 border-pine-800",
};
export function Chip({ tone = "gray", className = "", children }: { tone?: keyof typeof chipTones; className?: string; children: ReactNode }) {
  const { tx } = useTx();
  return (
    <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-semibold tracking-wide whitespace-nowrap ${chipTones[tone]} ${className}`}>
      {tx(children)}
    </span>
  );
}

export const ROLE_META: Record<Role, { label: string; tone: keyof typeof chipTones; dot: string }> = {
  admin: { label: "Administrator", tone: "dark", dot: "bg-gold-400" },
  teacher: { label: "Teacher", tone: "pine", dot: "bg-pine-500" },
  student: { label: "Student", tone: "steel", dot: "bg-steel-500" },
  guardian: { label: "Guardian", tone: "gold", dot: "bg-gold-500" },
};

export function RoleBadge({ role, full }: { role: Role; full?: boolean }) {
  const m = ROLE_META[role];
  return (
    <Chip tone={m.tone}>
      <span className={`w-1.5 h-1.5 rounded-full ${m.dot}`} />
      {full ? m.label : m.label.slice(0, 5)}
    </Chip>
  );
}

export const inputCls =
  "w-full rounded-lg border border-mist bg-card px-3 py-2 text-[13.5px] text-ink placeholder:text-soft/60 outline-none transition-shadow focus:border-pine-500 focus:ring-2 focus:ring-pine-500/20 disabled:cursor-not-allowed disabled:bg-paper disabled:text-soft";

/** Checkbox look shared by every form (pair with <input type="checkbox">). */
export const checkboxCls = "h-4 w-4 shrink-0 cursor-pointer rounded border-mist accent-pine-700";

/**
 * Builds the one shared field style. A caller's className is *added* to it
 * (e.g. "pl-8", "w-40"); where it sets its own width or background, the
 * default width/background is dropped so the two never fight.
 */
function fieldCls(className = "", extra = "") {
  let base = inputCls;
  if (/(^|\s)w-/.test(className)) base = base.replace("w-full ", "");
  if (/(^|\s)bg-/.test(className)) base = base.replace("bg-card ", "");
  return `${base} ${extra} ${className}`.replace(/\s+/g, " ").trim();
}

type FieldSize = "md" | "lg";
const sizeCls: Record<FieldSize, string> = { md: "min-h-[38px]", lg: "min-h-[44px] px-3.5! py-2.5! text-[14px]!" };

export function TextInput({ fieldSize = "md", className, placeholder, ...rest }: InputHTMLAttributes<HTMLInputElement> & { fieldSize?: FieldSize }) {
  const { t } = useTx();
  const cls = fieldCls(className, sizeCls[fieldSize]);
  const ty = rest.type;
  // Dates / times / months use the app's own pickers instead of the browser's native popups.
  if (ty === "date" || ty === "time" || ty === "datetime-local" || ty === "month") {
    const Picker = ty === "date" ? DateField : ty === "time" ? TimeField : ty === "month" ? MonthField : DateTimeField;
    return (
      <Picker
        value={rest.value == null ? "" : String(rest.value)} cls={cls} disabled={rest.disabled} required={rest.required}
        id={rest.id} ariaLabel={rest["aria-label"]} title={rest.title}
        min={rest.min == null ? undefined : String(rest.min)} max={rest.max == null ? undefined : String(rest.max)}
        placeholder={placeholder ? t(placeholder) : undefined}
        onPick={(v) => rest.onChange?.(synthChange(v, { name: rest.name, id: rest.id }) as never)}
      />
    );
  }
  if (ty === "number") return <NumberInput {...rest} cls={cls} placeholder={placeholder ? t(placeholder) : "0"} />;
  return <input {...rest} className={cls} placeholder={placeholder ? t(placeholder) : placeholder} />;
}
/**
 * Every number field in the app: a plain text box with a number keypad. No spinner arrows, no
 * wheel/arrow-key stepping, letters are ignored, and a zero shows as an empty box (its placeholder)
 * while you are not typing in it — the same feel as the mark entry cells.
 */
function NumberInput({ cls, value, onChange, onFocus, onBlur, type: _type, step: _step, ...rest }: InputHTMLAttributes<HTMLInputElement> & { cls: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const raw = value == null ? "" : String(value);
  const shown = draft ?? (raw === "0" ? "" : raw);
  const allowNeg = rest.min == null || Number(rest.min) < 0;
  const ok = allowNeg ? /^-?\d*\.?\d*$/ : /^\d*\.?\d*$/;
  return (
    <input
      {...rest} type="text" inputMode="decimal" autoComplete="off" className={cls} value={shown}
      onFocus={(e) => { setDraft(raw === "0" ? "" : raw); onFocus?.(e); }}
      onBlur={(e) => { setDraft(null); onBlur?.(e); }}
      onChange={(e) => {
        const v = e.target.value.replace(",", ".");
        if (!ok.test(v)) return;
        setDraft(v);
        if (v !== e.target.value) e.target.value = v;
        onChange?.(e);
      }}
    />
  );
}
export function TextArea({ className, placeholder, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const { t } = useTx();
  return <textarea {...rest} className={fieldCls(className, "min-h-[84px]")} placeholder={placeholder ? t(placeholder) : placeholder} />;
}
export function Select({ className, children, value, defaultValue, onChange, disabled, id, name, title, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  // The app's own dropdown (same <option> children API as a native select).
  const [inner, setInner] = useState(defaultValue == null ? "" : String(defaultValue));
  const current = value !== undefined ? String(value) : inner;
  return (
    <SelectField
      value={current} options={optionsFromChildren(children)} cls={fieldCls(className, sizeCls.md)}
      disabled={disabled} id={id} name={name} title={title} ariaLabel={rest["aria-label"]}
      onPick={(v) => { setInner(v); onChange?.(synthChange(v, { name, id }) as never); }}
    />
  );
}

export function Field({ label, required, hint, children, className = "" }: { label: string; required?: boolean; hint?: string; children: ReactNode; className?: string }) {
  const { t } = useTx();
  return (
    <label className={`block ${className}`}>
      <span className="mb-1.5 flex items-baseline justify-between">
        <span className="text-[11.5px] font-bold uppercase tracking-[0.08em] text-soft">
          {t(label)} {required && <span className="text-rust-500 dark:text-ember-400">*</span>}
        </span>
        {hint && <span className="text-[11px] text-soft/70">{t(hint)}</span>}
      </span>
      {children}
    </label>
  );
}

export function Modal({
  title,
  kicker,
  onClose,
  children,
  footer,
  wide,
  zClass = "z-50",
  closeOnBackdrop = true,
  closeOnEscape = true,
}: {
  title: ReactNode;
  kicker?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  zClass?: string;
  /** Set false for forms where a stray tap outside the box must not discard input. */
  closeOnBackdrop?: boolean;
  closeOnEscape?: boolean;
}) {
  const { t, tx } = useTx();
  useEffect(() => {
    if (!closeOnEscape) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose, closeOnEscape]);
  // Portalled to <body>: a `fixed` element inside an animated/transformed parent (e.g. the ledger inside
  // another Modal card) is positioned against that parent, so it would sit inside it instead of overlaying the screen.
  return createPortal(
    <div className={`fixed inset-0 ${zClass} flex items-center justify-center p-4 sm:p-8`} role="dialog" aria-modal>
      <div className="absolute inset-0 bg-pine-950/55 backdrop-blur-[2px]" onClick={closeOnBackdrop ? onClose : undefined} />
      <div className={`anim-pop relative flex max-h-[92vh] w-full flex-col overflow-hidden rounded-xl border border-pine-900/20 bg-card shadow-2xl ${wide ? "max-w-4xl" : "max-w-lg"}`}>
        <div className="flex items-start justify-between gap-4 border-b border-mist px-5 py-4">
          <div>
            {kicker && <p className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-gold-600 dark:text-gold-400">{t(kicker)}</p>}
            <h3 className="font-display text-lg font-bold tracking-tight text-ink">{tx(title)}</h3>
          </div>
          <button onClick={onClose} className="cursor-pointer rounded-md p-1.5 text-soft transition-colors hover:bg-paper hover:text-ink" aria-label="Close">
            <X className="h-4.5 w-4.5" />
          </button>
        </div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-mist bg-paper/60 px-5 py-3.5">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/**
 * A dialog that always overlays the WHOLE screen, even when opened from inside
 * another modal (e.g. the report card). Differences from Modal:
 *  - portalled to <body>: a `fixed` element inside the animated Modal card is
 *    positioned against that card, not the viewport, so it would sit inside it;
 *  - z-[65]: above Modal (z-50) but below toasts (z-[70]);
 *  - Escape closes only the sheet, never the modal underneath it;
 *  - bottom sheet on phones, centred card from `sm` up.
 */
export function Sheet({ title, kicker, icon, onClose, children, footer }: {
  title: ReactNode;
  kicker?: string;
  icon?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const { t, tx } = useTx();
  useEffect(() => {
    // Capture phase on window runs before Modal's bubble listener, so stopping
    // propagation here keeps the report card open behind the sheet.
    const h = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-[65] flex items-end justify-center sm:items-center sm:p-6" role="dialog" aria-modal onClick={(e) => e.stopPropagation()}>
      <div className="absolute inset-0 bg-pine-950/60 backdrop-blur-[3px]" onClick={onClose} />
      <div className="anim-sheet relative flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-3xl border border-pine-900/15 bg-card shadow-2xl sm:max-w-[500px] sm:rounded-2xl">
        <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-mist sm:hidden" />
        <div className="flex items-center gap-3 px-5 pb-3 pt-4">
          {icon && <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-pine-600 to-pine-900 text-gold-400 shadow-sm">{icon}</span>}
          <div className="min-w-0 flex-1">
            {kicker && <p className="truncate text-[10.5px] font-bold uppercase tracking-[0.14em] text-gold-600 dark:text-gold-400">{t(kicker)}</p>}
            <h3 className="truncate font-display text-[17px] font-extrabold tracking-tight text-ink">{tx(title)}</h3>
          </div>
          <button onClick={onClose} className="cursor-pointer rounded-md p-1.5 text-soft transition-colors hover:bg-paper hover:text-ink" aria-label="Close">
            <X className="h-4.5 w-4.5" />
          </button>
        </div>
        <div className="overflow-y-auto px-5 pb-5">{children}</div>
        {footer && <div className="flex items-center gap-2 border-t border-mist bg-paper/60 px-5 pt-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export interface ConfirmOptions {
  title: ReactNode;
  body: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: keyof typeof btnVariants;
}

type ConfirmRequest = {
  options: ConfirmOptions;
  resolve: (confirmed: boolean) => void;
};

const ConfirmContext = createContext<{ confirm: (options: ConfirmOptions) => Promise<boolean> } | null>(null);

/**
 * Native-to-the-app confirmation modal. This intentionally replaces browser
 * confirm() dialogs so destructive actions remain inside the application's
 * visual language, work consistently on mobile, and never block the browser's
 * main thread with a native prompt.
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<ConfirmRequest | null>(null);
  const activeRef = useRef<ConfirmRequest | null>(null);
  const queueRef = useRef<ConfirmRequest[]>([]);

  const finish = useCallback((confirmed: boolean) => {
    const current = activeRef.current;
    if (!current) return;
    current.resolve(confirmed);
    const next = queueRef.current.shift() ?? null;
    activeRef.current = next;
    setActive(next);
  }, []);

  const confirm = useCallback((options: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      const request = { options, resolve };
      if (activeRef.current) {
        queueRef.current.push(request);
        return;
      }
      activeRef.current = request;
      setActive(request);
    });
  }, []);

  return (
    <ConfirmContext.Provider value={{ confirm }}>
      {children}
      {active && (
        <Modal
          title={active.options.title}
          kicker="Please confirm"
          onClose={() => finish(false)}
          zClass="z-[120]"
          footer={
            <>
              <Btn variant="soft" onClick={() => finish(false)}>{active.options.cancelLabel ?? "Cancel"}</Btn>
              <Btn variant={active.options.variant ?? "danger"} onClick={() => finish(true)}>{active.options.confirmLabel ?? "Confirm"}</Btn>
            </>
          }
        >
          <div className="space-y-2 text-[13px] leading-relaxed text-soft">{active.options.body}</div>
        </Modal>
      )}
    </ConfirmContext.Provider>
  );
}

export function useConfirm() {
  const ctx = useContext(ConfirmContext);
  if (!ctx) throw new Error("useConfirm must be used inside <ConfirmProvider>");
  return ctx.confirm;
}

export function Tabs({ tabs, active, onChange }: { tabs: { id: string; label: ReactNode; icon?: ReactNode }[]; active: string; onChange: (id: string) => void }) {
  const { tx } = useTx();
  return (
    <div className="flex flex-wrap gap-1 rounded-lg border border-mist bg-paper p-1">
      {tabs.map((t) => (
        <button
          key={t.id}
          onClick={() => onChange(t.id)}
          className={`flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px] font-semibold transition-all duration-150 ${
            active === t.id ? "bg-pine-800 text-mint-50 shadow-sm" : "text-soft hover:bg-card hover:text-ink"
          }`}
        >
          {t.icon}
          {tx(t.label)}
        </button>
      ))}
    </div>
  );
}

export function Panel({ className = "", children }: { className?: string; children: ReactNode }) {
  return <div className={`rounded-xl border border-mist bg-card shadow-[0_1px_2px_rgba(13,33,26,0.05)] ${className}`}>{children}</div>;
}

/* ================= loading skeletons =================
 * Shown while a page's lazy-loaded feature group(s) are still in flight
 * (see useLazyGroups in store.tsx) so an empty array mid-fetch never
 * reads as "no records" — the skeleton fills the same slot the real
 * content will occupy once the group finishes loading. */
export function Skel({ className = "" }: { className?: string }) {
  return <div className={`skel rounded-md ${className}`} />;
}

/** Drop-in replacement for a data table's <tbody> while its rows are loading. */
export function SkeletonRows({ rows = 5, cols = 4 }: { rows?: number; cols?: number }) {
  return (
    <>
      {Array.from({ length: rows }).map((_, r) => (
        <tr key={r} className="border-t border-mist/70">
          {Array.from({ length: cols }).map((__, c) => (
            <td key={c} className={tdCls()}>
              <Skel className={`h-3.5 ${c === 0 ? "w-28" : "w-16"}`} />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

/** A small grid of shimmering stat/card placeholders (dashboards, summaries). */
export function SkeletonCards({ n = 4 }: { n?: number }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {Array.from({ length: n }).map((_, i) => (
        <Panel key={i} className="p-4">
          <Skel className="mb-2 h-3 w-16" />
          <Skel className="h-6 w-12" />
        </Panel>
      ))}
    </div>
  );
}

/** Full-panel loading placeholder for whichever page section is still
 *  waiting on its lazy group — a list of shimmering rows inside a Panel,
 *  standing in for whatever the real content (table, list, cards) will be. */
export function SkeletonPanel({ rows = 5, bare = false }: { rows?: number; bare?: boolean }) {
  const list = (
    <div className="flex flex-col gap-3">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-3">
          <Skel className="h-9 w-9 shrink-0 rounded-lg" />
          <div className="flex-1">
            <Skel className="mb-1.5 h-3 w-1/3" />
            <Skel className="h-2.5 w-1/5" />
          </div>
        </div>
      ))}
    </div>
  );
  /** `bare`: rows only, no card — use inside a container that is already a Panel
   *  so the loader isn't a card nested in a card. */
  return bare ? list : <Panel className="p-4">{list}</Panel>;
}

/** Table-shaped loader: a header row plus rows of cells, for pages that are tables
 *  (books, loans, store items, fee records, marks, reports). `bare` = no card. */
export function SkeletonTable({ rows = 5, cols = 4, bare = false }: { rows?: number; cols?: number; bare?: boolean }) {
  const grid = { gridTemplateColumns: `1.6fr repeat(${Math.max(cols - 1, 1)}, minmax(0, 1fr))` };
  const body = (
    <div>
      <div className="grid gap-4 border-b border-mist/70 px-4 py-3" style={grid}>
        {Array.from({ length: cols }).map((_, c) => <Skel key={c} className="h-2.5 w-14" />)}
      </div>
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className="grid items-center gap-4 border-t border-mist/70 px-4 py-3.5 first:border-t-0" style={grid}>
          {Array.from({ length: cols }).map((__, c) => <Skel key={c} className={`h-3.5 ${c === 0 ? "w-3/4" : c === cols - 1 ? "w-12 rounded-full" : "w-2/3"}`} />)}
        </div>
      ))}
    </div>
  );
  return bare ? body : <Panel className="overflow-hidden">{body}</Panel>;
}

/** Profile-page loader: dark identity banner (avatar, name, chips), the stat strip,
 *  the tab bar, then a row of detail cards — mirrors the staff / student profile. */
export function SkeletonProfile({ tiles = 4, tabs = 4 }: { tiles?: number; tabs?: number }) {
  const onDark = "animate-pulse rounded-md bg-white/15";
  return (
    <div className="anim-rise">
      <Panel className="overflow-hidden">
        <div className="bg-pine-900 px-4 py-4 sm:px-6 sm:py-5">
          <div className="flex flex-wrap items-center gap-3 sm:gap-4">
            <div className="h-14 w-14 shrink-0 animate-pulse rounded-full bg-white/15 ring-4 ring-pine-700" />
            <div className="min-w-0">
              <div className={`${onDark} h-6 w-48 sm:w-64`} />
              <div className="mt-2.5 flex gap-1.5">
                <div className={`${onDark} h-5 w-16 !rounded-full`} />
                <div className={`${onDark} h-5 w-20 !rounded-full`} />
                <div className={`${onDark} h-5 w-14 !rounded-full`} />
              </div>
            </div>
            <div className={`${onDark} ml-auto hidden h-8 w-24 sm:block`} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-px bg-mist sm:grid-cols-4">
          {Array.from({ length: tiles }).map((_, i) => (
            <div key={i} className="bg-card px-4 py-3.5">
              <Skel className="mb-2 h-2.5 w-20" />
              <Skel className="h-6 w-14" />
            </div>
          ))}
        </div>
      </Panel>
      <div className="mt-4 flex gap-2 overflow-hidden">
        {Array.from({ length: tabs }).map((_, i) => <Skel key={i} className="h-8 w-24 shrink-0 !rounded-lg" />)}
      </div>
      <div className="mt-4 grid gap-4 md:grid-cols-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <Panel key={i} className="p-4">
            <Skel className="mb-4 h-3.5 w-24" />
            <div className="space-y-3">
              {Array.from({ length: 3 }).map((__, j) => (
                <div key={j} className="flex items-center justify-between gap-3">
                  <Skel className="h-2.5 w-16" />
                  <Skel className="h-3 w-28" />
                </div>
              ))}
            </div>
          </Panel>
        ))}
      </div>
    </div>
  );
}

/** Conversation loader: alternating incoming / outgoing message bubbles. */
export function SkeletonChat({ rows = 6 }: { rows?: number }) {
  const w = ["w-2/3", "w-1/2", "w-3/5", "w-2/5", "w-3/4", "w-1/2"];
  return (
    <div className="space-y-3">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className={`flex ${i % 3 === 1 ? "justify-end" : "justify-start"}`}>
          <Skel className={`h-10 max-w-[85%] !rounded-2xl ${w[i % w.length]}`} />
        </div>
      ))}
    </div>
  );
}

/** Weekly timetable loader: weekday headers over period rows of lesson cells. */
export function SkeletonGrid({ rows = 6, cols = 5 }: { rows?: number; cols?: number }) {
  const grid = { gridTemplateColumns: `3rem repeat(${cols}, minmax(0, 1fr))` };
  return (
    <Panel className="p-3">
      <div className="grid gap-2" style={grid}>
        <div />
        {Array.from({ length: cols }).map((_, c) => <Skel key={c} className="mx-auto h-3 w-12" />)}
        {Array.from({ length: rows }).map((_, r) => (
          <div key={r} className="contents">
            <Skel className="mx-auto h-3 w-6 self-center" />
            {Array.from({ length: cols }).map((__, c) => <Skel key={c} className="h-14 !rounded-lg" />)}
          </div>
        ))}
      </div>
    </Panel>
  );
}

/** Form loader: label + input pairs. */
export function SkeletonForm({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-3">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i}>
          <Skel className="mb-1.5 h-2.5 w-24" />
          <Skel className="h-9 w-full !rounded-lg" />
        </div>
      ))}
    </div>
  );
}

export function EmptyState({ icon, title, body, action }: { icon: ReactNode; title: string; body: string; action?: ReactNode }) {
  const { t } = useTx();
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
      <div className="mb-1 flex h-12 w-12 items-center justify-center rounded-xl bg-pine-100 text-pine-700 dark:text-mint-200">{icon}</div>
      <p className="font-display text-[15px] font-bold text-ink">{t(title)}</p>
      <p className="max-w-sm text-[13px] leading-relaxed text-soft">{t(body)}</p>
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Ring({ pct, size = 54, stroke = 5, color = "var(--color-pine-600)", label }: { pct: number; size?: number; stroke?: number; color?: string; label?: string }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const off = c - (Math.min(100, Math.max(0, pct)) / 100) * c;
  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--color-mist)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={off} style={{ transition: "stroke-dashoffset .8s cubic-bezier(.22,.9,.3,1)" }} />
      </svg>
      <span className="tnum absolute font-display text-[12px] font-bold text-ink">{label ?? `${Math.round(pct)}%`}</span>
    </div>
  );
}

export function SchoolLogo({ settings, size = 40, className = "" }: { settings: { schoolName?: string; logos?: { key: string; name: string }[]; activeLogoKey?: string; publicLogoKey?: string; publicLogoUrl?: string }; size?: number; className?: string }) {
  const active = settings.activeLogoKey || settings.logos?.[0]?.key;
  // On the login page there is no authenticated session yet, so the normal
  // private R2 signer cannot be used. The public branding endpoint supplies
  // a short-lived URL for exactly the currently-active school logo.
  const publicUrl = settings.publicLogoKey && settings.publicLogoKey === active ? settings.publicLogoUrl : undefined;
  const signedUrl = useSignedUrl("school_logo", "school-1", publicUrl ? undefined : active);
  const url = publicUrl || signedUrl;
  if (url) {
    return <img src={url} alt="School logo" className={`shrink-0 rounded-xl bg-white object-contain p-1 ring-1 ring-pine-700/40 ${className}`} style={{ width: size, height: size }} />;
  }
  return <img src={size > 64 ? "/logo-512.webp" : "/logo.webp"} srcSet="/logo.webp 1x, /logo-512.webp 2x" alt={settings.schoolName || "MATIF Mati Academy"} className={`shrink-0 object-contain ${className}`} style={{ width: size, height: size }} />;
}

const avatarColors = ["#2c654c", "#3a6b8c", "#96543f", "#55618f", "#337a77", "#b07e24", "#557d3b", "#8a3325"];
export function Avatar({ student, size = 36, className = "" }: { student: Student; size?: number; className?: string }) {
  const photoUrl = useSignedUrl("student_photo", student.id, student.photo);
  if (photoUrl) {
    return (
      <img
        src={photoUrl}
        alt=""
        className={`inline-block shrink-0 rounded-full object-cover ring-2 ring-white/70 ${className}`}
        style={{ width: size, height: size }}
      />
    );
  }
  const color = avatarColors[(student.id.charCodeAt(2) || 0) % avatarColors.length];
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-display font-bold text-white ring-2 ring-white/70 ${className}`}
      style={{ width: size, height: size, background: `linear-gradient(135deg, ${color}, ${color}dd)`, fontSize: size * 0.36 }}
    >
      {initials(student)}
    </span>
  );
}

export function UserAvatar({ name, role, size = 36, className = "" }: { name: string; role: Role; size?: number; className?: string }) {
  const parts = name.replace(/^(Mr\.|Ms\.|Mrs\.)\s*/i, "").split(" ");
  const ini = `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
  const color = ROLE_META[role].dot.replace("bg-", "");
  const bg = { "gold-400": "#b07e24", "pine-500": "#2c654c", "steel-500": "#3a6b8c" }[color] ?? "#1d4334";
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-display font-bold text-white ${className}`}
      style={{ width: size, height: size, background: `linear-gradient(135deg, ${bg}, ${bg}cc)`, fontSize: size * 0.34 }}
    >
      {ini}
    </span>
  );
}

export function PageHead({ kicker, title, sub, children }: { kicker: string; title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  const { t, tx } = useTx();
  return (
    <div className="anim-rise mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="text-[10.5px] font-bold uppercase tracking-[0.16em] text-gold-600 dark:text-gold-400">{t(kicker)}</p>
        <h1 className="font-display text-[21px] font-extrabold leading-tight tracking-tight text-ink sm:text-[26px]">{tx(title)}</h1>
        {sub && <p className="mt-0.5 max-w-2xl text-[13px] text-soft">{tx(sub)}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

export const thCls = () => "px-3 py-2.5 text-left text-[10.5px] font-bold uppercase tracking-[0.1em] text-soft";
export const tdCls = () => "px-3 py-2.5 text-[13px]";

/* ================= username conflict resolution =================
   Shown instead of a flat "username already taken" toast wherever a login
   is created (student registration, guardian, quick-add, admin users page).
   Lets the admin pick how to resolve it rather than just bouncing them
   back to retype something. */
export function UsernameConflictModal({
  existing, username, password, onCancel, onReplace, onUseNew,
}: {
  existing: User;
  username: string;
  password: string;
  onCancel: () => void;
  onReplace: () => Promise<void> | void;
  onUseNew: (username: string, password: string) => Promise<void> | void;
}) {
  const [u, setU] = useState(username);
  const [p, setP] = useState(password);
  const [busy, setBusy] = useState<"replace" | "useNew" | null>(null);
  const valid = u.trim().length > 0 && p.trim().length >= 6 && u.trim().toLowerCase() !== username.toLowerCase();

  const runUseNew = async () => {
    setBusy("useNew");
    try { await onUseNew(u.trim().toLowerCase(), p.trim()); } finally { setBusy(null); }
  };
  const runReplace = async () => {
    setBusy("replace");
    try { await onReplace(); } finally { setBusy(null); }
  };

  return (
    <Modal title="Username already taken" kicker="Choose how to resolve it" onClose={() => { if (!busy) onCancel(); }}>
      <div className="space-y-4">
        <p className="text-[13px] text-soft">
          <span className="rounded bg-paper px-1.5 py-0.5 font-mono font-bold text-ink">@{username}</span> is already used by{" "}
          <span className="font-bold text-ink">{existing.name}</span>{" "}
          <span className="text-[11.5px]">({existing.role}{existing.status === "disabled" ? ", disabled" : ""})</span>.
        </p>

        <div className="rounded-lg border border-mist bg-card p-3.5">
          <p className="mb-2 text-[11.5px] font-bold uppercase tracking-[0.08em] text-soft">Use a different username or password instead</p>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <Field label="New username">
              <TextInput value={u} onChange={(e) => setU(e.target.value)} className="font-mono" autoFocus disabled={!!busy} />
            </Field>
            <Field label="New password" hint="min. 6 characters">
              <TextInput value={p} onChange={(e) => setP(e.target.value)} className="font-mono" disabled={!!busy} />
            </Field>
          </div>
          <Btn variant="gold" size="sm" className="mt-3 w-full" disabled={!valid || !!busy} busy={busy === "useNew"} onClick={runUseNew}>
            Save with these credentials
          </Btn>
        </div>

        <div className="rounded-lg border border-rust-200 bg-rust-50 p-3.5">
          <p className="text-[11.5px] font-bold uppercase tracking-[0.08em] text-rust-700 dark:text-ember-300">Replace the existing account</p>
          <p className="mt-1 text-[12px] text-rust-700/85 dark:text-ember-300/85">
            Permanently removes {existing.name}'s login and creates this one with <span className="font-mono font-bold">@{username}</span> in its place. Only do this if that account is stale or unused — {existing.name} will lose access immediately.
          </p>
          <Btn variant="danger" size="sm" className="mt-3 w-full" disabled={!!busy} busy={busy === "replace"} onClick={runReplace}>
            Replace @{existing.username} with this account
          </Btn>
        </div>

        <Btn variant="soft" size="sm" className="w-full" disabled={!!busy} onClick={onCancel}>Cancel — don't create a login</Btn>
      </div>
    </Modal>
  );
}

export function Stat({ label, value, sub, icon, tone = "pine", onClick, relaxed = false, delay = 0, className = "" }: { label: string; value: ReactNode; sub?: string; icon?: ReactNode; tone?: "pine" | "gold" | "rust" | "steel"; onClick?: () => void; relaxed?: boolean | "always"; delay?: number; className?: string }) {
  const { t } = useTx();
  const tones = {
    pine: "text-pine-700 dark:text-mint-200 bg-pine-100",
    gold: "text-gold-600 dark:text-gold-400 bg-gold-100",
    rust: "text-rust-600 dark:text-ember-400 bg-rust-100",
    steel: "text-steel-500 bg-steel-100",
  };
  // Numbers/money (at most one short currency word, e.g. "ETB 1,234,567") must never split
  // across lines, so they stay on one line and step down in size as they get longer instead.
  // Real text (a category name…) wraps onto up to 3 lines instead of being squeezed.
  const text = typeof value === "string" || typeof value === "number" ? String(value) : "";
  const numeric = typeof value === "number" || (text !== "" && /^[^\p{L}]*\p{L}{0,4}[^\p{L}]*$/u.test(text));
  const valueSize = !numeric ? "text-[20px]" : text.length > 16 ? "text-[15px]" : text.length > 12 ? "text-[18px]" : "text-[22px]";
  // Full literal class strings on purpose: Tailwind only generates classes it can read as whole words.
  const mode = relaxed === "always" ? "always" : relaxed ? "mobile" : "none";
  const rowCls = {
    always: "flex flex-wrap items-center justify-between gap-x-3 gap-y-1",
    mobile: "max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:justify-between max-sm:gap-x-3 max-sm:gap-y-1",
    none: "",
  }[mode];
  const valueRel = {
    always: "order-2 ml-auto text-right",
    mobile: "max-sm:order-2 max-sm:ml-auto max-sm:text-right",
    none: "",
  }[mode];
  const labelRel = {
    always: "order-1 mt-0 min-w-[6.5rem] flex-1 whitespace-normal break-words text-[13px] leading-snug",
    mobile: "max-sm:order-1 max-sm:mt-0 max-sm:min-w-[6.5rem] max-sm:flex-1 max-sm:whitespace-normal max-sm:text-[13px] max-sm:leading-snug sm:whitespace-normal sm:break-words sm:line-clamp-2 sm:leading-snug",
    none: "whitespace-normal break-words line-clamp-2 leading-snug",
  }[mode];
  return (
    <button
      onClick={onClick}
      disabled={!onClick}
      className={`anim-rise flex min-w-0 max-w-full items-center gap-3.5 whitespace-normal rounded-xl border border-mist bg-card px-4 py-3.5 text-left shadow-[0_1px_2px_rgba(13,33,26,0.05)] transition-all duration-200 ${onClick ? "cursor-pointer hover:-translate-y-0.5 hover:border-pine-300 hover:shadow-md" : "cursor-default"} ${className}`}
      style={{ animationDelay: `${delay}ms` }}
    >
      {icon && <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${tones[tone]}`}>{icon}</span>}
      <span className={`min-w-0 flex-1 ${rowCls}`}>
        <span className={`block max-w-full font-display ${valueSize} font-extrabold leading-[1.1] tracking-tight tabular-nums text-ink ${numeric ? "whitespace-nowrap" : "line-clamp-3 break-words"} ${valueRel}`}>{value}</span>
        <span className={`mt-1 block text-[11.5px] font-bold text-soft ${labelRel}`}>{t(label)}{sub ? <span className="font-medium text-soft/70"> · {t(sub)}</span> : null}</span>
      </span>
    </button>
  );
}
