import type { ReceiptReading } from "./lib/receiptOcr";

/** "Read from the receipt" summary shared by every payment form: what was read, how sure, and what to double-check. */
export function ReceiptNote({ r, warnings = [], money }: { r: ReceiptReading; warnings?: string[]; money: (n: number) => string }) {
  const low = (k: "amount" | "reference" | "date") => r.conf[k] === "low";
  const all = [...r.warnings, ...warnings];
  const cell = (label: string, v: string | undefined, k?: "amount" | "reference" | "date", mono = false) =>
    v ? <span key={label} className="mr-3 inline-block"><span className="text-soft">{label} </span><b className={mono ? "font-mono" : ""}>{v}</b>{k && low(k) ? <span className="ml-1 font-semibold text-rust-700 dark:text-ember-300">(unsure — type it)</span> : null}</span> : null;
  return (
    <div className="mt-1.5 rounded-lg bg-pine-50 px-3 py-2 text-[12px] leading-relaxed text-pine-800 dark:text-mint-100">
      <p>
        {cell("Amount", r.amount ? money(r.amount) : undefined, "amount")}
        {cell("Ref", r.reference, "reference", true)}
        {cell("Date", r.date ? `${r.date}${r.time ? " " + r.time : ""}` : undefined, "date")}
        {cell("Bank", r.bank)}
        {cell("From", r.payer)}
        {cell("To", r.receiver)}
        {cell("Reason", r.reason)}
      </p>
      <p className="mt-0.5">Filled in automatically — please check it is right.</p>
      {all.map((w) => <p key={w} className="mt-0.5 font-semibold text-rust-700 dark:text-ember-300">{w}</p>)}
    </div>
  );
}
