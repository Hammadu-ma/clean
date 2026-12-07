import type { BellFormat, BellSlot, DB } from "../types";
import { DEFAULT_PERIODS } from "./backend";

/** All time formats, the default one first. Older schools only have
 *  settings.periods, which becomes the default format. */
export function formatsOf(db: DB): BellFormat[] {
  const saved = db.settings.bellFormats ?? [];
  const def = saved.find((f) => f.id === "default") ?? {
    id: "default", name: "Default", classIds: [],
    slots: [...(db.settings.periods?.length ? db.settings.periods : DEFAULT_PERIODS)]
      .sort((a, b) => a.period - b.period)
      .map((p): BellSlot => ({ kind: "period", period: p.period, time: p.time, end: p.end })),
  };
  return [def, ...saved.filter((f) => f.id !== "default")];
}

export function formatForClass(db: DB, classId: string): BellFormat {
  const all = formatsOf(db);
  return all.find((f) => f.id !== "default" && f.classIds.includes(classId)) ?? all[0];
}

export const periodSlots = (f: BellFormat) =>
  f.slots.filter((s) => s.kind === "period").map((s) => ({ period: s.period!, time: s.time, end: s.end }));

export const blockKey = (day: number, period: number) => `${day}:${period}`;
export const isBlocked = (f: BellFormat, day: number, period: number) => !!f.blocked?.includes(blockKey(day, period));

export function periodTime(db: DB, classId: string, period: number) {
  return periodSlots(formatForClass(db, classId)).find((p) => p.period === period)?.time ?? "";
}

const mins = (t?: string) => { if (!t) return NaN; const [h, m] = t.split(":").map(Number); return h * 60 + m; };

/** Start/end of a lesson in minutes; with no end time, it runs until the next slot (or 40 min). */
export function lessonSpan(db: DB, classId: string, period: number): [number, number] | null {
  const f = formatForClass(db, classId);
  const i = f.slots.findIndex((s) => s.kind === "period" && s.period === period);
  if (i < 0) return null;
  const s = f.slots[i], start = mins(s.time);
  const end = s.end ? mins(s.end) : f.slots[i + 1] ? mins(f.slots[i + 1].time) : start + 40;
  return [start, end > start ? end : start + 40];
}
