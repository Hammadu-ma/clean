/* Timetable generator. Places each section's weekly lessons into its free
   slots so no teacher is in two places at once (real times, since grades can
   use different time formats). Soft goals: spread a subject across the week,
   heavy subjects earlier in the day. Runs several randomised attempts and
   keeps the best. */

export type Span = [number, number];
export interface GenSlot { day: number; period: number; order: number; span: Span }
export interface GenFiller { subjectId: string; teacherId?: string; weight: number }
/** `fill`: subjects that may take extra lessons so no open slot is left empty. */
export interface GenSection { classId: string; sectionId: string; label: string; slots: GenSlot[]; fill?: GenFiller[] }
export interface GenDemand { classId: string; sectionId: string; subjectId: string; subjectName: string; teacherId?: string; teacherName?: string; count: number }
export interface GenFixed { classId: string; sectionId: string; day: number; period: number; subjectId: string; teacherId?: string; span: Span | null }
export interface GenLesson { classId: string; sectionId: string; day: number; period: number; subjectId: string }
export interface GenResult { placed: GenLesson[]; unplaced: { demand: GenDemand; missing: number; reason: string }[]; score: number; extra: number; empty: number }

const overlap = (a: Span, b: Span) => a[0] < b[1] && b[0] < a[1];

function rng(seed: number) {
  return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
}

export function generate(sections: GenSection[], demands: GenDemand[], fixed: GenFixed[], days: number[], seed: number): GenResult {
  const rand = rng(seed);
  const key = (c: string, s: string) => `${c}|${s}`;
  const secBy = new Map(sections.map((s) => [key(s.classId, s.sectionId), s]));
  // Teacher bookings per day.
  const teacherBusy = new Map<string, { day: number; span: Span }[]>();
  const book = (tid: string | undefined, day: number, span: Span) => {
    if (!tid) return;
    teacherBusy.set(tid, [...(teacherBusy.get(tid) ?? []), { day, span }]);
  };
  const teacherFree = (tid: string | undefined, day: number, span: Span) =>
    !tid || !(teacherBusy.get(tid) ?? []).some((b) => b.day === day && overlap(b.span, span));
  const taken = new Set<string>();
  const subjDay = new Map<string, number>(); // class|section|subject|day -> count
  const sdKey = (c: string, s: string, subj: string, d: number) => `${c}|${s}|${subj}|${d}`;

  for (const f of fixed) {
    if (f.span) book(f.teacherId, f.day, f.span);
    if (secBy.has(key(f.classId, f.sectionId))) {
      taken.add(`${key(f.classId, f.sectionId)}|${f.day}|${f.period}`);
      const k = sdKey(f.classId, f.sectionId, f.subjectId, f.day);
      subjDay.set(k, (subjDay.get(k) ?? 0) + 1);
    }
  }

  // Hardest first: busiest teachers, then subjects with most lessons.
  const load = new Map<string, number>();
  for (const d of demands) if (d.teacherId) load.set(d.teacherId, (load.get(d.teacherId) ?? 0) + d.count);
  const units = demands.flatMap((d) => Array.from({ length: d.count }, () => d))
    .map((d) => ({ d, w: (d.teacherId ? load.get(d.teacherId)! : 0) * 2 + d.count + rand() * 3 }))
    .sort((a, b) => b.w - a.w).map((u) => u.d);

  const placed: GenLesson[] = [];
  const missing = new Map<GenDemand, number>();
  let score = 0;
  for (const d of units) {
    const sec = secBy.get(key(d.classId, d.sectionId));
    if (!sec) { missing.set(d, (missing.get(d) ?? 0) + 1); continue; }
    const cap = Math.ceil(d.count / days.length);
    let best: GenSlot | null = null, bestScore = Infinity;
    for (const sl of sec.slots) {
      if (taken.has(`${key(d.classId, d.sectionId)}|${sl.day}|${sl.period}`)) continue;
      if (!teacherFree(d.teacherId, sl.day, sl.span)) continue;
      const same = subjDay.get(sdKey(d.classId, d.sectionId, d.subjectId, sl.day)) ?? 0;
      let sc = same >= cap ? 50 + same * 20 : same * 8;
      if (d.count >= days.length) sc += sl.order * 0.6; // heavy subjects earlier
      sc += rand() * 2;
      if (sc < bestScore) { bestScore = sc; best = sl; }
    }
    if (!best) { missing.set(d, (missing.get(d) ?? 0) + 1); continue; }
    taken.add(`${key(d.classId, d.sectionId)}|${best.day}|${best.period}`);
    book(d.teacherId, best.day, best.span);
    const k = sdKey(d.classId, d.sectionId, d.subjectId, best.day);
    subjDay.set(k, (subjDay.get(k) ?? 0) + 1);
    placed.push({ classId: d.classId, sectionId: d.sectionId, day: best.day, period: best.period, subjectId: d.subjectId });
    score += bestScore;
  }

  // Top up the remaining open slots, sharing extras in proportion to weekly lessons.
  let extra = 0, empty = 0;
  const given = new Map<string, number>(); // class|section|subject -> extra lessons
  const open = sections.filter((s) => s.fill?.length).flatMap((sec) => sec.slots.map((sl) => ({ sec, sl, w: rand() })))
    .sort((a, b) => a.w - b.w);
  for (const { sec, sl } of open) {
    const sk = key(sec.classId, sec.sectionId);
    if (taken.has(`${sk}|${sl.day}|${sl.period}`)) continue;
    let pick: GenFiller | null = null, pickScore = Infinity;
    for (const f of sec.fill!) {
      if (!teacherFree(f.teacherId, sl.day, sl.span)) continue;
      const same = subjDay.get(sdKey(sec.classId, sec.sectionId, f.subjectId, sl.day)) ?? 0;
      const sc = same * 100 + ((given.get(`${sk}|${f.subjectId}`) ?? 0) + 1) / f.weight * 10 + rand();
      if (sc < pickScore) { pickScore = sc; pick = f; }
    }
    if (!pick) { empty++; continue; }
    taken.add(`${sk}|${sl.day}|${sl.period}`);
    book(pick.teacherId, sl.day, sl.span);
    const k = sdKey(sec.classId, sec.sectionId, pick.subjectId, sl.day);
    subjDay.set(k, (subjDay.get(k) ?? 0) + 1);
    given.set(`${sk}|${pick.subjectId}`, (given.get(`${sk}|${pick.subjectId}`) ?? 0) + 1);
    placed.push({ classId: sec.classId, sectionId: sec.sectionId, day: sl.day, period: sl.period, subjectId: pick.subjectId });
    extra++;
  }

  // Explain what couldn't be placed.
  const unplaced = [...missing.entries()].map(([d, n]) => {
    const sec = secBy.get(key(d.classId, d.sectionId));
    const secDemand = demands.filter((x) => x.classId === d.classId && x.sectionId === d.sectionId).reduce((a, x) => a + x.count, 0);
    const fixedHere = fixed.filter((f) => f.classId === d.classId && f.sectionId === d.sectionId).length;
    let reason = "No time when both the class and the teacher are free.";
    if (sec && secDemand + fixedHere > sec.slots.length) reason = `This class needs ${secDemand + fixedHere} lessons but has only ${sec.slots.length} slots a week.`;
    else if (d.teacherId) {
      const total = demands.filter((x) => x.teacherId === d.teacherId).reduce((a, x) => a + x.count, 0)
        + fixed.filter((f) => f.teacherId === d.teacherId && !secBy.has(key(f.classId, f.sectionId))).length;
      const maxSlots = Math.max(...sections.map((s) => s.slots.length));
      if (total > maxSlots) reason = `${d.teacherName ?? "The teacher"} has ${total} lessons a week but there are only about ${maxSlots} slots.`;
    }
    return { demand: d, missing: n, reason };
  });
  return { placed, unplaced, extra, empty, score: score + empty * 100 + unplaced.reduce((a, u) => a + u.missing * 1000, 0) };
}

/** Runs several attempts and keeps the best one. */
export function generateBest(sections: GenSection[], demands: GenDemand[], fixed: GenFixed[], days: number[], seed: number, tries = 40): GenResult {
  let best: GenResult | null = null;
  for (let i = 0; i < tries; i++) {
    const r = generate(sections, demands, fixed, days, seed * 1000 + i + 1);
    if (!best || r.score < best.score) best = r;
  }
  return best!;
}
