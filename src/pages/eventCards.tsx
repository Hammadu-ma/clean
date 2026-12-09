import { useEffect, useMemo, useState } from "react";
import { getLang } from "../lib/i18n";
import { formatCalendarDate } from "../lib/calendar";
import { useQueryClient } from "@tanstack/react-query";
import { Printer, Save, Trash2, Users } from "lucide-react";
import { Btn, Field, Modal, Select, TextArea, TextInput } from "../ui";
import { useApp } from "../store";
import { hasPermission } from "../rbac";
import { deleteEventCard, saveEventCard, useEventCards, type EventCardContent } from "../lib/api";
import { loadSchoolLogo } from "../lib/pdfLogo";
import { CARD_CSS, CARD_TEMPLATES, cardHtml, printEventCard, templateCard, type CardContext } from "../lib/eventCards";
import { BulkFamilyCardsModal } from "./familyCardsBulk";
import type { SchoolEvent } from "../types";

/** The family card of one event. Everyone who can see the event can view and print it;
 *  people who manage events can write and edit it. The date, time and place always come from the event. */
export function EventCardModal({ event, onClose }: { event: SchoolEvent; onClose: () => void }) {
  const { db, currentUser, toast } = useApp();
  const qc = useQueryClient();
  const cards = useEventCards();
  const canManage = hasPermission(db, currentUser, "events.manage");
  const saved = cards.data?.get(event.id);
  const [card, setCard] = useState<EventCardContent>(() => saved ?? templateCard("year-end"));
  const [logo, setLogo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const set = (patch: Partial<EventCardContent>) => setCard((c) => ({ ...c, ...patch }));

  useEffect(() => {
    let live = true;
    void loadSchoolLogo(db.settings).then((l) => { if (live) setLogo(l?.dataUrl ?? null); }).catch(() => undefined);
    return () => { live = false; };
  }, [db.settings]);

  const ctx: CardContext = useMemo(() => ({
    school: db.settings.schoolName,
    motto: db.settings.motto,
    event: event.title,
    date: formatCalendarDate(new Date(event.date + "T00:00:00"), { weekday: "long", day: true, month: "long", year: true }, getLang()),
    time: event.time,
    place: event.location,
    // A family sees their own name; staff see the generic wording.
    family: currentUser?.role === "guardian" ? currentUser.name : "Family",
    students: currentUser?.role === "guardian"
      ? db.students.filter((s) => currentUser.childrenIds?.includes(s.id)).map((s) => s.firstName).join(", ") || undefined
      : undefined,
  }), [db.settings, db.students, event, currentUser]);
  const html = cardHtml(card, ctx, logo);

  const save = async () => {
    if (!card.heading.trim() || !card.message.trim()) { toast("Add a heading and a message first.", "warn"); return; }
    setBusy(true);
    try {
      await saveEventCard(event.id, card);
      await qc.invalidateQueries({ queryKey: ["event-cards"] });
      toast("Family card saved.");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't save the card.", "warn");
    } finally { setBusy(false); }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await deleteEventCard(event.id);
      await qc.invalidateQueries({ queryKey: ["event-cards"] });
      toast("Family card removed.");
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't remove the card.", "warn");
    } finally { setBusy(false); }
  };

  const print = () => { if (!printEventCard(html)) toast("Allow pop-ups for this site to print the card.", "warn"); };

  return (
    <Modal title="Family card" kicker={event.title} onClose={onClose} wide
      footer={<>
        <Btn variant="soft" onClick={onClose}>Close</Btn>
        <span className="flex-1" />
        {canManage && saved && <Btn variant="dangerSoft" disabled={busy} onClick={() => void remove()}><Trash2 className="h-4 w-4" /> Remove</Btn>}
        {canManage && <Btn variant="soft" onClick={() => setBulkOpen(true)}><Users className="h-4 w-4" /> All families</Btn>}
        <Btn variant="soft" onClick={print}><Printer className="h-4 w-4" /> Print / PDF</Btn>
        {canManage && <Btn variant="gold" disabled={busy} onClick={() => void save()}><Save className="h-4 w-4" /> {busy ? "Saving…" : "Save card"}</Btn>}
      </>}>
      <style>{CARD_CSS}</style>
      <div className={canManage ? "grid gap-5 lg:grid-cols-2" : ""}>
        {canManage && (
          <div className="space-y-3">
            <Field label="Start from" hint="Replaces the text below">
              <Select value={card.template} onChange={(e) => setCard(templateCard(e.target.value))}>
                {CARD_TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </Select>
            </Field>
            <Field label="Heading" required>
              <TextInput value={card.heading} maxLength={160} onChange={(e) => set({ heading: e.target.value })} />
            </Field>
            <Field label="Message" required hint="Leave a blank line between paragraphs">
              <TextArea rows={8} maxLength={1500} value={card.message} onChange={(e) => set({ message: e.target.value })} />
            </Field>
            <Field label="Closing line">
              <TextInput value={card.closing} maxLength={300} onChange={(e) => set({ closing: e.target.value })} />
            </Field>
            <label className="flex cursor-pointer items-center gap-2 text-[12.5px] text-ink">
              <input type="checkbox" checked={card.show_details} onChange={(e) => set({ show_details: e.target.checked })} />
              Show the event's date, time and place on the card
            </label>
            <p className="rounded-lg bg-paper px-3 py-2 text-[11.5px] leading-relaxed text-soft">
              You can use <span className="font-mono">{"{family}"}</span> <span className="font-mono">{"{students}"}</span> <span className="font-mono">{"{school}"}</span> <span className="font-mono">{"{event}"}</span> <span className="font-mono">{"{date}"}</span> <span className="font-mono">{"{time}"}</span> <span className="font-mono">{"{place}"}</span> in any text. They are filled in for each family. The date, time and place come from the event — change them by editing the event.
            </p>
          </div>
        )}
        <div className={canManage ? "" : "mx-auto max-w-[520px]"}>
          {/* All card text is escaped in cardHtml(), so this only renders the card's own markup. */}
          <div dangerouslySetInnerHTML={{ __html: html }} />
        </div>
      </div>
      {bulkOpen && <BulkFamilyCardsModal event={event} card={card} ctx={ctx} logo={logo} onClose={() => setBulkOpen(false)} />}
    </Modal>
  );
}
