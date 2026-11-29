import { useRef, useState } from "react";
import { jsPDF } from "jspdf";
import { CheckSquare, Download, Square } from "lucide-react";
import { Btn, Modal } from "../ui";
import { useApp } from "../store";
import { useStaffExtras } from "../lib/api";
import { getDownloadDataUrl, useSignedUrl } from "../lib/storage";
import { loadSchoolLogo } from "../lib/pdfLogo";
import { buildStaffCardSheets, CARDS_PER_SHEET, shrinkPhoto, type StaffCardData } from "../lib/idCardPdf";
import type { Teacher } from "../types";

/** Round staff photo, or initials when there is no photo. */
export function StaffAvatar({ teacher, photoKey, size = 40 }: { teacher: Teacher; photoKey?: string | null; size?: number }) {
  const url = useSignedUrl("staff_photo", teacher.id, photoKey ?? undefined);
  if (url) return <img src={url} alt="" className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />;
  const ini = teacher.name.replace(/^(Mr\.|Ms\.|Mrs\.)\s*/i, "").split(" ").map((w) => w[0]).join("").slice(0, 3);
  return (
    <span className="flex shrink-0 items-center justify-center rounded-full bg-pine-800 font-display text-[12px] font-bold text-white" style={{ width: size, height: size }}>
      {ini}
    </span>
  );
}

/** Pick staff, then download all FRONTS and all BACKS as A4 sheets (2 x 3 cards, true CR80 size). */
export function StaffIdCardsModal({ onClose, onlyId }: { onClose: () => void; onlyId?: string }) {
  const { db, toast } = useApp();
  const extras = useStaffExtras();
  const [picked, setPicked] = useState<Set<string>>(new Set(onlyId ? [onlyId] : db.teachers.map((t) => t.id)));
  const [busy, setBusy] = useState<"" | "front" | "back">("");
  const cache = useRef(new Map<string, StaffCardData>());

  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const list = db.teachers.filter((t) => picked.has(t.id));

  const prepare = async (): Promise<StaffCardData[]> => {
    const out: StaffCardData[] = [];
    for (const t of list) {
      let card = cache.current.get(t.id);
      if (!card) {
        const ex = extras.data?.get(t.id);
        let photo: string | undefined;
        if (ex?.photo_path) {
          try { photo = await shrinkPhoto(await getDownloadDataUrl("staff_photo", t.id, ex.photo_path)); } catch { /* prints with a photo box */ }
        }
        card = {
          name: t.name, staffNo: ex?.staff_no ?? "", title: t.specialty ?? "", phone: t.phone, email: t.email,
          school: db.settings.schoolName, motto: db.settings.motto, photo,
        };
        cache.current.set(t.id, card);
      }
      out.push(card);
    }
    return out;
  };

  const download = async (side: "front" | "back") => {
    if (list.length === 0) return;
    if (!extras.data) { toast("Staff IDs are still loading — try again in a moment.", "warn"); return; }
    setBusy(side);
    try {
      const [cards, logo] = await Promise.all([prepare(), loadSchoolLogo(db.settings)]);
      const doc: jsPDF = buildStaffCardSheets(cards, side, logo);
      doc.save(`Staff-ID-cards-${side === "front" ? "FRONT" : "BACK"}-${cards.length}.pdf`);
      toast(`${side === "front" ? "Fronts" : "Backs"} downloaded (${Math.ceil(cards.length / CARDS_PER_SHEET)} page${cards.length > CARDS_PER_SHEET ? "s" : ""}).`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't create the staff ID cards.", "warn");
    } finally { setBusy(""); }
  };

  return (
    <Modal title="Staff ID cards" kicker={`${picked.size} selected`} onClose={onClose} wide
      footer={<>
        <Btn variant="ghost" onClick={onClose}>Close</Btn>
        <span className="flex-1" />
        <Btn variant="gold" onClick={() => void download("front")} disabled={!!busy || picked.size === 0}><Download className="h-4 w-4" /> {busy === "front" ? "Working…" : "Download fronts"}</Btn>
        <Btn variant="gold" onClick={() => void download("back")} disabled={!!busy || picked.size === 0}><Download className="h-4 w-4" /> {busy === "back" ? "Working…" : "Download backs"}</Btn>
      </>}>
      <div className="mb-2 flex items-center gap-2 text-[12px]">
        <Btn size="sm" variant="soft" onClick={() => setPicked(new Set(db.teachers.map((t) => t.id)))}>Select all</Btn>
        <Btn size="sm" variant="ghost" onClick={() => setPicked(new Set())}>Clear</Btn>
        <span className="ml-auto text-soft">{CARDS_PER_SHEET} cards per A4 page · 85.60 × 53.98 mm</span>
      </div>
      <div className="grid max-h-[46vh] gap-1.5 overflow-y-auto rounded-lg border border-mist p-2 sm:grid-cols-2">
        {db.teachers.map((t) => {
          const on = picked.has(t.id);
          const ex = extras.data?.get(t.id);
          return (
            <button key={t.id} type="button" onClick={() => toggle(t.id)}
              className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-all ${on ? "border-gold-400 bg-gold-100/60" : "border-mist bg-card hover:border-pine-300"}`}>
              {on ? <CheckSquare className="h-4 w-4 shrink-0 text-pine-700" /> : <Square className="h-4 w-4 shrink-0 text-soft" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-bold text-ink">{t.name}</span>
                <span className="block truncate font-mono text-[10.5px] text-soft">{ex?.staff_no ?? "…"}{ex?.photo_path ? "" : " · no photo"}</span>
              </span>
            </button>
          );
        })}
        {db.teachers.length === 0 && <p className="col-span-full py-6 text-center text-[12px] text-soft">No staff yet.</p>}
      </div>
      <p className="mt-3 rounded-lg bg-paper px-3 py-2 text-[11.5px] text-soft">
        Print the <b>fronts</b> file first, then put the same pages back and print the <b>backs</b> — or print both sides (flip on the long edge) at 100% / actual size. The barcode on the back holds the staff ID.
      </p>
    </Modal>
  );
}
