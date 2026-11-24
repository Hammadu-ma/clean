import { Field, TextInput } from "../ui";
import { fmtDate } from "../store";

/** Payment window for a fee: it opens on `from` (optional), the last day to pay
 *  without penalty is `to`, and every day after that adds `penalty` ETB until
 *  the fee is paid (database migration 0109). */
export interface FeeWindowValue { from: string; to: string; penalty: number }

export const emptyWindow = (to = ""): FeeWindowValue => ({ from: "", to, penalty: 0 });

/** Returns an error message, or null when the window is fine. */
export function checkWindow(w: FeeWindowValue): string | null {
  if (w.penalty < 0) return "The late fee can't be negative.";
  if (w.penalty > 0 && !w.to) return "Set a due date to charge a late fee.";
  if (w.from && w.to && w.from > w.to) return "The “from” date must be on or before the due date.";
  return null;
}

/** "01 Nov – 15 Nov 2026" or "15 Nov 2026" */
export function windowText(from: string | null | undefined, to: string | null | undefined): string {
  if (!to) return from ? `From ${fmtDate(from)}` : "No due date";
  return from && from !== to ? `${fmtDate(from)} – ${fmtDate(to)}` : fmtDate(to);
}

export const penaltyText = (rate: number | null | undefined) =>
  rate && rate > 0 ? `Late fee Br ${Number(rate).toLocaleString()}/day after the due date` : "";

export function FeeWindowFields({ value, onChange, className = "" }: { value: FeeWindowValue; onChange: (v: FeeWindowValue) => void; className?: string }) {
  const set = (patch: Partial<FeeWindowValue>) => onChange({ ...value, ...patch });
  return (
    <div className={className}>
      <div className="grid gap-2 sm:grid-cols-3">
        <Field label="Payment from" hint="Optional — when paying opens">
          <TextInput type="date" value={value.from} max={value.to || undefined} onChange={(e) => set({ from: e.target.value })} />
        </Field>
        <Field label="Due date (to)" required hint="Last day without a late fee">
          <TextInput type="date" value={value.to} min={value.from || undefined} onChange={(e) => set({ to: e.target.value })} />
        </Field>
        <Field label="Late fee per day (Br)" hint="0 = no late fee">
          <TextInput type="number" min={0} value={value.penalty} onChange={(e) => set({ penalty: Math.max(0, Number(e.target.value) || 0) })} />
        </Field>
      </div>
      {value.penalty > 0 && (
        <p className="mt-2 rounded-lg bg-gold-100/60 px-3 py-2 text-[12px] text-gold-800">
          From the day after the due date, Br {value.penalty.toLocaleString()} is added for every late day until the fee is fully paid.
          Each student's late fee appears as its own line, and can be waived by deleting it.
        </p>
      )}
    </div>
  );
}
