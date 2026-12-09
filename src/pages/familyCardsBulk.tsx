import { useEffect, useMemo, useState } from "react";
import { CheckSquare, Download, Printer, Search, Square } from "lucide-react";
import { Btn, Modal, Select, TextInput } from "../ui";
import { useApp, useLazyGroups } from "../store";
import { buildFamilies, type Family } from "../lib/families";
import { cardHtml, fillCard, needsUnicodePrint, printEventCardsBulk, type CardContext } from "../lib/eventCards";
import { buildFamilyCardSheets, FAMILY_CARDS_PER_SHEET } from "../lib/familyCardPdf";
import type { EventCardContent } from "../lib/api";
import type { SchoolEvent } from "../types";

const MAX_CARDS = 800;

/** One personalised card per family (greeting uses the guardian's name and the children's names),
 *  two per A4 landscape sheet. Download as a PDF or print them all at once. */
export function BulkFamilyCardsModal({ event, card, ctx, logo, onClose }: {
  event: SchoolEvent; card: EventCardContent; ctx: CardContext; logo: string | null; onClose: () => void;
}) {
  const { db, ensureGroup, toast } = useApp();
  const loaded = useLazyGroups("people");
  useEffect(() => { if (!loaded) ensureGroup("people"); }, [loaded]); // eslint-disable-line react-hooks/exhaustive-deps
  const families = useMemo(() => buildFamilies(db).filter((f) => f.children.length > 0), [db.students, db.users]); // eslint-disable-line react-hooks/exhaustive-deps

  const [q, setQ] = useState("");
  const [classId, setClassId] = useState("");
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [busy, setBusy] = useState(false);

  const term = q.trim().toLowerCase();
  const shown = families.filter((f) =>
    (!classId || f.children.some((c) => c.enrollment?.classId === classId)) &&
    (!term || f.name.toLowerCase().includes(term) || f.children.some((c) => `${c.firstName} ${c.lastName}`.toLowerCase().includes(term))));
  const sel = picked ?? new Set(families.map((f) => f.key));
  const toggle = (k: string) => setPicked(() => { const n = new Set(sel); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const chosen = families.filter((f) => sel.has(f.key));

  const ctxFor = (f: Family): CardContext => ({
    ...ctx,
    family: f.name && f.name !== "Guardian not recorded" ? f.name : "Family",
    students: f.children.map((c) => c.firstName).join(", "),
  });

  const unicode = needsUnicodePrint(
    card.heading, card.message, card.closing, ctx.school, ctx.motto, ctx.date, ctx.place ?? "", ctx.event, ctx.time ?? "",
    ...chosen.flatMap((f) => [f.name, ...f.children.map((c) => c.firstName)]),
  );

  const run = (mode: "download" | "print") => {
    if (chosen.length === 0) return;
    if (chosen.length > MAX_CARDS) { toast(`Choose at most ${MAX_CARDS} families at a time.`, "warn"); return; }
    if (!card.heading.trim() || !card.message.trim()) { toast("Write the card first.", "warn"); return; }
    setBusy(true);
    void (async () => {
      try {
        if (unicode) {
          // Characters the PDF fonts can't draw: use the browser's print (works for every script).
          if (!printEventCardsBulk(chosen.map((f) => cardHtml(card, ctxFor(f), logo)))) toast("Allow pop-ups for this site to print the cards.", "warn");
          return;
        }
        const { loadSchoolLogo } = await import("../lib/pdfLogo");
        const pdfLogo = await loadSchoolLogo(db.settings);
        const doc = await buildFamilyCardSheets(chosen.map((f) => ({ card, ctx: ctxFor(f) })), pdfLogo);
        if (mode === "download") {
          doc.save(`Family-cards-${event.title.replace(/[^\w]+/g, "-").slice(0, 40)}-${chosen.length}.pdf`);
          toast(`Downloaded ${chosen.length} card${chosen.length === 1 ? "" : "s"} (${Math.ceil(chosen.length / FAMILY_CARDS_PER_SHEET)} sheets).`);
        } else {
          const url = URL.createObjectURL(doc.output("blob"));
          if (!window.open(url, "_blank")) toast("Allow pop-ups for this site, then press Print again.", "warn");
          window.setTimeout(() => URL.revokeObjectURL(url), 120_000);
        }
      } catch (e) {
        toast(e instanceof Error ? e.message : "Couldn't create the cards.", "warn");
      } finally { setBusy(false); }
    })();
  };

  const preview = chosen[0] ? fillCard(card.message, ctxFor(chosen[0])).split("\n")[0] : "";

  return (
    <Modal title="Family cards — all families" kicker={`${chosen.length} selected`} onClose={onClose} wide
      footer={<>
        <Btn variant="soft" onClick={onClose}>Close</Btn>
        <span className="flex-1" />
        {!unicode && <Btn variant="gold" disabled={busy || chosen.length === 0} onClick={() => run("download")}><Download className="h-4 w-4" /> {busy ? "Working…" : "Download PDF"}</Btn>}
        <Btn variant={unicode ? "gold" : "soft"} disabled={busy || chosen.length === 0} onClick={() => run("print")}><Printer className="h-4 w-4" /> {unicode ? "Print / Save as PDF" : "Print"}</Btn>
      </>}>
      <p className="mb-2 text-[12px] text-soft">
        One card per family, written with the guardian's and children's names. {FAMILY_CARDS_PER_SHEET} cards per A4 landscape sheet — cut along the dashed line.
        {preview && <> First card starts: <i>“{preview.slice(0, 60)}”</i></>}
      </p>
      {unicode && (
        <p className="mb-2 rounded-lg bg-gold-100/70 px-3 py-2 text-[11.5px] text-ink">
          This card uses letters the PDF file can't hold, so it opens the print window instead. Choose <b>Save as PDF</b> there to get one PDF.
        </p>
      )}
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
          <TextInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search guardian or child…" className="!pl-9" />
        </div>
        <Select value={classId} onChange={(e) => setClassId(e.target.value)} className="!w-40">
          <option value="">All grades</option>
          {db.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
        <Btn size="sm" variant="soft" onClick={() => setPicked(new Set([...sel, ...shown.map((f) => f.key)]))}>Select shown</Btn>
        <Btn size="sm" variant="soft" onClick={() => setPicked(new Set([...sel].filter((k) => !shown.some((f) => f.key === k))))}>Clear shown</Btn>
      </div>
      <div className="grid max-h-[44vh] gap-1.5 overflow-y-auto rounded-lg border border-mist p-2 sm:grid-cols-2">
        {shown.map((f) => {
          const on = sel.has(f.key);
          return (
            <button key={f.key} type="button" onClick={() => toggle(f.key)}
              className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-all ${on ? "border-gold-400 bg-gold-100/60" : "border-mist bg-card hover:border-pine-300"}`}>
              {on ? <CheckSquare className="h-4 w-4 shrink-0 text-pine-700 dark:text-mint-200" /> : <Square className="h-4 w-4 shrink-0 text-soft" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-bold text-ink">{f.name}</span>
                <span className="block truncate text-[10.5px] text-soft">{f.children.map((c) => c.firstName).join(", ")}</span>
              </span>
            </button>
          );
        })}
        {shown.length === 0 && <p className="col-span-full py-6 text-center text-[12px] text-soft">{loaded ? "No families match." : "Loading families…"}</p>}
      </div>
    </Modal>
  );
}
