import { useMemo, useRef, useState } from "react";
import { jsPDF } from "jspdf";
import { CheckSquare, Download, Search, Square } from "lucide-react";
import { Btn, Modal, Select, TextInput } from "../ui";
import { getClass, sectionLabel, useApp } from "../store";
import { fetchStudentFull, listStudentRowsAll, useStudents, type StudentRow } from "../lib/api";
import { useAcademicYear } from "../lib/yearContext";
import { getDownloadDataUrl } from "../lib/storage";
import { loadSchoolLogo } from "../lib/pdfLogo";
import { buildCardSheets, CARDS_PER_SHEET, shrinkPhoto, type CardData } from "../lib/idCardPdf";
import { useEffect } from "react";

const MAX_CARDS = 600;

/** Pick students, then download all FRONTS and all BACKS as A4 sheets (2 columns x 3 rows, CR80 size). */
export function BulkIdCardsModal({ onClose }: { onClose: () => void }) {
  const { db, toast } = useApp();
  const { yearId } = useAcademicYear();
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  const [cls, setCls] = useState("");
  const [sec, setSec] = useState("");
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState<Map<string, StudentRow>>(new Map());
  const [busy, setBusy] = useState<"" | "front" | "back" | "all">("");
  const [progress, setProgress] = useState("");
  const cache = useRef(new Map<string, CardData>());

  useEffect(() => { const t = setTimeout(() => { setDq(q.trim()); setPage(0); }, 250); return () => clearTimeout(t); }, [q]);

  const list = useStudents({ classId: cls || undefined, sectionId: sec || undefined, search: dq || undefined, page, pageSize: 50 });
  const activeYear = db.years.find((y) => y.id === yearId) ?? db.years.find((y) => y.active);

  const toggle = (r: StudentRow) => setPicked((m) => { const n = new Map(m); if (n.has(r.student_id)) n.delete(r.student_id); else n.set(r.student_id, r); return n; });
  const addMany = (rows: StudentRow[]) => setPicked((m) => { const n = new Map(m); rows.forEach((r) => n.set(r.student_id, r)); return n; });

  const selectAllMatching = async () => {
    if (!yearId) return;
    setBusy("all");
    try {
      const rows = await listStudentRowsAll(yearId, { classId: cls || undefined, sectionId: sec || undefined, search: dq || undefined });
      addMany(rows);
      toast(`${rows.length} student${rows.length === 1 ? "" : "s"} selected.`);
    } catch { toast("Couldn't load the full list.", "warn"); }
    finally { setBusy(""); }
  };

  /** Class → section → name, so cards come out in register order. */
  const ordered = useMemo(() => {
    const ci = (id: string) => { const i = db.classes.findIndex((c) => c.id === id); return i < 0 ? 999 : i; };
    return [...picked.values()].sort((a, b) =>
      ci(a.class_id) - ci(b.class_id) || a.section_id.localeCompare(b.section_id) || a.full_name.localeCompare(b.full_name));
  }, [picked, db.classes]);

  const prepare = async (): Promise<CardData[]> => {
    const rows = ordered;
    let done = 0;
    const cards: CardData[] = new Array(rows.length);
    let next = 0;
    const worker = async () => {
      while (next < rows.length) {
        const idx = next++;
        const r = rows[idx];
        let card = cache.current.get(r.student_id);
        if (!card) {
          const st = (yearId ? await fetchStudentFull(yearId, r.student_id).catch(() => null) : null) ?? null;
          const student = st ?? {
            id: r.student_id, regId: r.reg_no, firstName: r.first_name, middleName: r.middle_name ?? "", lastName: r.last_name,
            gender: r.gender === "Female" ? "Female" : "Male", dob: r.dob ?? "", status: "active", photo: r.photo_path ?? undefined,
            guardian: { father: "", relation: "Guardian", phone: r.guardian_phone ?? undefined }, admission: { number: "", date: "", type: "" },
            history: [], documents: [],
          } as any;
          const enr = student.history?.find((h: any) => h.yearId === yearId) ?? student.enrollment;
          let photo: string | undefined;
          if (student.photo) {
            try {
              const raw = student.photo.startsWith("data:") ? student.photo : await getDownloadDataUrl("student_photo", student.id, student.photo);
              photo = await shrinkPhoto(raw);
            } catch { /* card prints with a photo box */ }
          }
          card = {
            student, school: db.settings.schoolName, motto: db.settings.motto,
            placement: enr ? sectionLabel(db, enr.classId, enr.sectionId) : `${getClass(db, r.class_id)?.name ?? ""}`,
            yearName: activeYear?.name ?? "", validThru: activeYear?.end ?? "", photo,
          };
          cache.current.set(r.student_id, card);
        }
        cards[idx] = card;
        setProgress(`Preparing ${++done} / ${rows.length}…`);
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    return cards;
  };

  const download = async (side: "front" | "back") => {
    if (ordered.length === 0) return;
    if (ordered.length > MAX_CARDS) { toast(`Please select at most ${MAX_CARDS} students per file.`, "warn"); return; }
    setBusy(side); setProgress("Preparing…");
    try {
      const [cards, logo] = await Promise.all([prepare(), loadSchoolLogo(db.settings)]);
      const doc: jsPDF = buildCardSheets(cards, side, logo);
      doc.save(`ID-cards-${side === "front" ? "FRONT" : "BACK"}-${cards.length}-students.pdf`);
      toast(`${side === "front" ? "Fronts" : "Backs"} downloaded (${Math.ceil(cards.length / CARDS_PER_SHEET)} page${cards.length > CARDS_PER_SHEET ? "s" : ""}).`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't create the ID cards.", "warn");
    } finally { setBusy(""); setProgress(""); }
  };

  const rows = list.rows;
  const pageAllOn = rows.length > 0 && rows.every((r) => picked.has(r.student_id));

  return (
    <Modal title="Bulk ID cards" kicker={`${picked.size} selected`} onClose={onClose} wide
      footer={<>
        <Btn variant="soft" onClick={onClose}>Close</Btn>
        <span className="flex-1 text-[11.5px] font-semibold text-soft">{progress}</span>
        <Btn variant="gold" onClick={() => void download("front")} disabled={!!busy || picked.size === 0}><Download className="h-4 w-4" /> {busy === "front" ? "Working…" : "Download fronts"}</Btn>
        <Btn variant="gold" onClick={() => void download("back")} disabled={!!busy || picked.size === 0}><Download className="h-4 w-4" /> {busy === "back" ? "Working…" : "Download backs"}</Btn>
      </>}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[160px] flex-1">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-soft" />
          <TextInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or student ID…" className="!py-1.5 !pl-8 text-[12.5px]" />
        </div>
        <Select value={cls} onChange={(e) => { setCls(e.target.value); setSec(""); setPage(0); }} className="!w-36 !py-1.5 text-[12.5px]">
          <option value="">All grades</option>
          {db.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
        <Select value={sec} onChange={(e) => { setSec(e.target.value); setPage(0); }} disabled={!cls} className="!w-32 !py-1.5 text-[12.5px]">
          <option value="">All sections</option>
          {getClass(db, cls)?.sections.map((s) => <option key={s.id} value={s.id}>Section {s.name}</option>)}
        </Select>
      </div>

      <div className="mb-2 flex flex-wrap items-center gap-2 text-[12px]">
        <Btn size="sm" variant="soft" onClick={() => pageAllOn ? setPicked((m) => { const n = new Map(m); rows.forEach((r) => n.delete(r.student_id)); return n; }) : addMany(rows)} disabled={rows.length === 0}>
          {pageAllOn ? "Unselect this page" : "Select this page"}
        </Btn>
        <Btn size="sm" variant="soft" onClick={() => void selectAllMatching()} disabled={!!busy || list.total === 0}>
          {busy === "all" ? "Selecting…" : `Select all ${list.total} matching`}
        </Btn>
        {picked.size > 0 && <Btn size="sm" variant="soft" onClick={() => setPicked(new Map())}>Clear selection</Btn>}
        <span className="ml-auto text-soft">{CARDS_PER_SHEET} cards per A4 page · 2 × 3 · 85.60 × 53.98 mm</span>
      </div>

      <div className="grid max-h-[46vh] gap-1.5 overflow-y-auto rounded-lg border border-mist p-2 sm:grid-cols-2">
        {rows.map((r) => {
          const on = picked.has(r.student_id);
          return (
            <button key={r.student_id} type="button" onClick={() => toggle(r)}
              className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-all ${on ? "border-gold-400 bg-gold-100/60" : "border-mist bg-card hover:border-pine-300"}`}>
              {on ? <CheckSquare className="h-4 w-4 shrink-0 text-pine-700 dark:text-mint-200" /> : <Square className="h-4 w-4 shrink-0 text-soft" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-bold text-ink">{r.full_name}</span>
                <span className="block truncate font-mono text-[10.5px] text-soft">{r.reg_no} · {getClass(db, r.class_id)?.name ?? ""}</span>
              </span>
            </button>
          );
        })}
        {rows.length === 0 && <p className="col-span-full py-6 text-center text-[12px] text-soft">{list.isPending ? "Loading…" : "No students match."}</p>}
      </div>

      <div className="mt-2 flex items-center justify-between text-[11.5px] text-soft">
        <Btn size="sm" variant="soft" disabled={page <= 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>Previous</Btn>
        <span className="font-mono">Page {page + 1} / {list.pageCount}</span>
        <Btn size="sm" variant="soft" disabled={page + 1 >= list.pageCount} onClick={() => setPage((p) => p + 1)}>Next</Btn>
      </div>
      <p className="mt-3 rounded-lg bg-paper px-3 py-2 text-[11.5px] text-soft">
        Print the <b>fronts</b> file first, then put the same pages back in the printer and print the <b>backs</b> file — or print both sides (flip on the long edge). Set scale to 100% / actual size. The backs are mirrored by column so each back lands exactly behind its front.
      </p>
    </Modal>
  );
}
