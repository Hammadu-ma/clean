import { useRef, useState } from "react";
import { jsPDF } from "jspdf";
import { CheckSquare, Download, Square } from "lucide-react";
import { Btn, Modal, UserAvatar } from "../ui";
import { useApp } from "../store";
import { useStaffDirectory, type StaffMember } from "../lib/api";
import { getDownloadDataUrl, useSignedUrl } from "../lib/storage";
import { loadSchoolLogo } from "../lib/pdfLogo";
import { buildStaffCardSheets, CARDS_PER_SHEET, shrinkPhoto, type StaffCardData } from "../lib/idCardPdf";

/** Round staff photo, or the usual initials avatar when there is no photo. */
export function StaffAvatar({ id, name, role, photoKey, size = 34 }: {
  id: string; name: string; role: "admin" | "teacher"; photoKey?: string | null; size?: number;
}) {
  const url = useSignedUrl("staff_photo", id, photoKey ?? undefined);
  if (url) return <img src={url} alt="" className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />;
  return <UserAvatar name={name} role={role} size={size} />;
}

/** Staff = every login account that is not a student or family account. Pick people, then
 *  download all FRONTS and all BACKS as A4 sheets (2 x 3 cards, true CR80 size). */
export function StaffIdCardsModal({ onClose, onlyId }: { onClose: () => void; onlyId?: string }) {
  const { db, toast } = useApp();
  const dir = useStaffDirectory();
  const staff: StaffMember[] = dir.data?.list ?? [];
  const [picked, setPicked] = useState<Set<string> | null>(onlyId ? new Set([onlyId]) : null);
  const [busy, setBusy] = useState<"" | "front" | "back">("");
  const cache = useRef(new Map<string, StaffCardData>());

  // Default selection: every active staff account (computed once the list has loaded).
  const sel = picked ?? new Set(staff.filter((s) => s.status === "active").map((s) => s.id));
  const toggle = (id: string) => setPicked(() => { const n = new Set(sel); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const list = staff.filter((s) => sel.has(s.id));

  const prepare = async (): Promise<StaffCardData[]> => {
    const out: StaffCardData[] = [];
    for (const s of list) {
      let card = cache.current.get(s.id);
      if (!card) {
        let photo: string | undefined;
        if (s.photo_path) {
          try { photo = await shrinkPhoto(await getDownloadDataUrl("staff_photo", s.id, s.photo_path)); } catch { /* prints with a photo box */ }
        }
        card = {
          name: s.full_name, staffNo: s.staff_no ?? "", title: s.role_name, phone: s.phone ?? undefined, email: s.email ?? undefined,
          school: db.settings.schoolName, motto: db.settings.motto, photo,
        };
        cache.current.set(s.id, card);
      }
      out.push(card);
    }
    return out;
  };

  const download = async (side: "front" | "back") => {
    if (list.length === 0) return;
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
    <Modal title="Staff ID cards" kicker={`${sel.size} selected`} onClose={onClose} wide
      footer={<>
        <Btn variant="ghost" onClick={onClose}>Close</Btn>
        <span className="flex-1" />
        <Btn variant="gold" onClick={() => void download("front")} disabled={!!busy || sel.size === 0}><Download className="h-4 w-4" /> {busy === "front" ? "Working…" : "Download fronts"}</Btn>
        <Btn variant="gold" onClick={() => void download("back")} disabled={!!busy || sel.size === 0}><Download className="h-4 w-4" /> {busy === "back" ? "Working…" : "Download backs"}</Btn>
      </>}>
      <p className="mb-2 text-[12px] text-soft">All accounts except students and families: administrators, teachers and other staff roles.</p>
      <div className="mb-2 flex items-center gap-2 text-[12px]">
        <Btn size="sm" variant="soft" onClick={() => setPicked(new Set(staff.map((s) => s.id)))}>Select all</Btn>
        <Btn size="sm" variant="ghost" onClick={() => setPicked(new Set())}>Clear</Btn>
        <span className="ml-auto text-soft">{CARDS_PER_SHEET} cards per A4 page · 85.60 × 53.98 mm</span>
      </div>
      <div className="grid max-h-[46vh] gap-1.5 overflow-y-auto rounded-lg border border-mist p-2 sm:grid-cols-2">
        {staff.map((s) => {
          const on = sel.has(s.id);
          return (
            <button key={s.id} type="button" onClick={() => toggle(s.id)}
              className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-all ${on ? "border-gold-400 bg-gold-100/60" : "border-mist bg-card hover:border-pine-300"}`}>
              {on ? <CheckSquare className="h-4 w-4 shrink-0 text-pine-700" /> : <Square className="h-4 w-4 shrink-0 text-soft" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-bold text-ink">{s.full_name}{s.status === "disabled" ? " (disabled)" : ""}</span>
                <span className="block truncate font-mono text-[10.5px] text-soft">{s.staff_no ?? "…"} · {s.role_name}{s.photo_path ? "" : " · no photo"}</span>
              </span>
            </button>
          );
        })}
        {staff.length === 0 && <p className="col-span-full py-6 text-center text-[12px] text-soft">{dir.isPending ? "Loading…" : "No staff accounts yet."}</p>}
      </div>
      <p className="mt-3 rounded-lg bg-paper px-3 py-2 text-[11.5px] text-soft">
        Print the <b>fronts</b> file first, then put the same pages back and print the <b>backs</b> — or print both sides (flip on the long edge) at 100% / actual size. The barcode on the back holds the staff ID.
      </p>
    </Modal>
  );
}
