import { useEffect, useMemo, useRef, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import jsQR from "jsqr";
import { Camera, CalendarCheck2, CheckCircle2, Clock, Copy, ExternalLink, FileDown, Maximize2, QrCode, RefreshCw, ScanLine, UserCheck, UserX, Users, AlertTriangle } from "lucide-react";
import { fmtDate, isWorkingDay, useApp } from "../store";
import { hasPermission } from "../rbac";
import { callRpc } from "../lib/http";
import { useT } from "../lib/i18n";
import { Btn, Chip, EmptyState, Modal, PageHead, Panel, Stat, Tabs, TextInput, tdCls, thCls, useConfirm } from "../ui";
import { AccessDenied } from "./Auth";

/* ------------------------------------------------------------------ types */
type Status = "present" | "late" | "excused" | "absent";
interface DayRow {
  profile_id: string; full_name: string; role: string; status: Status; recorded: boolean;
  method: "qr" | "manual" | null; checked_in_at: string | null; note: string | null;
}
interface SummaryRow {
  profile_id: string; full_name: string; role: string; present: number; late: number;
  excused: number; absent: number; total_days: number; pct: number;
}
interface MyRow { day: string; status: Status; method: "qr" | "manual"; checked_in_at: string | null }
interface TokenInfo { day: string; token: string | null; state?: "open" | "before" | "closed" | "off"; opens_at?: string | null; closes_at?: string | null }
interface CheckInResult { status: Status; checked_in_at: string | null; already: boolean }
/** The admin-set daily reset: when each attendance day starts, and which day that makes "today". */
interface ResetSettings { reset_time: string; scan_start: string | null; scan_end: string | null; late_end: string | null; checkin_state?: "open" | "before" | "closed"; opens_at?: string | null; closes_at?: string | null; timezone: string; today: string; next_reset_at: string; now: string }

const PENDING_KEY = "pending_checkin";

/** Midnight-based fallback (Ethiopia is UTC+3, no DST) — only used until the server has answered. */
const midnightToday = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);

/**
 * The school day is decided by the SERVER from the admin's daily reset time, never from the
 * device clock — otherwise a screen could think it is still yesterday (or already tomorrow).
 * When the reset time passes this refetches on its own, so the screen starts fresh without a
 * manual refresh: new day, new QR code, everyone back to "not scanned".
 */
function useSchoolDay(enabled: boolean) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["staff-att-settings"],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: () => callRpc<ResetSettings>("get_staff_attendance_settings"),
  });
  const s = q.data;
  const fetchedAt = q.dataUpdatedAt;
  // server clock minus device clock, so a wrong phone clock can't shift the countdown
  const skew = s ? Date.parse(s.now) - fetchedAt : 0;
  const msUntilReset = () => (s ? Date.parse(s.next_reset_at) - (Date.now() + skew) : null);

  useEffect(() => {
    if (!s) return;
    const wait = Math.max((Date.parse(s.next_reset_at) - (Date.now() + skew)), 0) + 1500;
    const id = window.setTimeout(() => {
      for (const k of ["staff-att-settings", "staff-att-token", "staff-att-day", "staff-att-summary", "staff-att-mine"]) {
        void qc.invalidateQueries({ queryKey: [k] });
      }
    }, wait);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s?.next_reset_at, fetchedAt]);

  return { settings: s, today: s?.today ?? midnightToday(), msUntilReset, settingsUnavailable: q.isError };
}

/** "3 h 12 min" / "45 min" */
function fmtLeft(ms: number): string {
  const mins = Math.max(Math.ceil(ms / 60_000), 0);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}
const timeOf = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "");
const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Please try again.");

const STATUS_TONE: Record<Status, "pine" | "gold" | "steel" | "rust"> = { present: "pine", late: "gold", excused: "steel", absent: "rust" };
const STATUS_LABEL: Record<Status, string> = { present: "Present", late: "Late", excused: "Excused", absent: "Absent" };

/* ------------------------------------------------------------ QR drawing */
function QrCanvas({ value, size }: { value: string; size: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!ref.current || !value) return;
    void QRCode.toCanvas(ref.current, value, { width: size, margin: 2, errorCorrectionLevel: "M", color: { dark: "#0d211a", light: "#ffffff" } }).catch(() => {});
  }, [value, size]);
  return <canvas ref={ref} width={size} height={size} className="rounded-lg border border-mist bg-white" style={{ width: size, height: size, maxWidth: "100%" }} />;
}

/* ------------------------------------------------ check-in times (admin) */
const closedText = (state: string | undefined, opens?: string | null, closes?: string | null) =>
  state === "off" ? "Today is not a working day, so there is no check-in QR. Change working days in Settings → Working days."
  : state === "before" ? `Check-in opens at ${opens ?? "the set time"}.` : `Check-in is closed${closes ? ` (it ended at ${closes})` : ""}. The QR code is hidden until check-in opens again.`;

function CheckInTimesCard({ settings, unavailable }: { settings: ResetSettings | undefined; unavailable: boolean }) {
  const { toast } = useApp();
  const { t } = useT();
  const qc = useQueryClient();
  const sStart = settings?.scan_start ?? "", sEnd = settings?.scan_end ?? "", sLate = settings?.late_end ?? "";
  const [start, setStart] = useState(sStart);
  const [end, setEnd] = useState(sEnd);
  const [late, setLate] = useState(sLate);
  useEffect(() => { setStart(sStart); setEnd(sEnd); setLate(sLate); }, [sStart, sEnd, sLate]);

  const save = useMutation({
    mutationFn: () => callRpc<ResetSettings>("set_staff_attendance_settings", { p_scan_start: start, p_scan_end: end, p_late_end: late }),
    onSuccess: (data) => {
      qc.setQueryData(["staff-att-settings"], data);
      for (const k of ["staff-att-token", "staff-att-day", "staff-att-summary"]) void qc.invalidateQueries({ queryKey: [k] });
      toast("Check-in times saved.", "ok");
    },
    onError: (e) => toast(errText(e), "warn"),
  });

  const re = /^([01]?\d|2[0-3]):[0-5]\d$/;
  const valid = [start, end, late].every((x) => x === "" || re.test(x));
  const dirty = valid && (start !== sStart || end !== sEnd || late !== sLate) && !unavailable;

  return (
    <Panel className="p-4">
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-pine-100 text-pine-700 dark:text-mint-200"><Clock className="h-4 w-4" /></span>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold text-ink">{t("Check-in times")}</p>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
        <div>
          <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-soft">{t("Check-in starts")}</label>
          <TextInput type="time" value={start} onChange={(e) => setStart(e.target.value)} />
        </div>
        <div>
          <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-soft">{t("On-time ends")}</label>
          <TextInput type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
        </div>
        <div>
          <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-soft">{t("Late ends")}</label>
          <TextInput type="time" value={late} onChange={(e) => setLate(e.target.value)} disabled={!end} />
        </div>
      </div>
      <div className="mt-3"><Btn variant="gold" size="sm" busy={save.isPending} disabled={!dirty} onClick={() => save.mutate()}>{t("Save")}</Btn></div>

      {unavailable && (
        <p className="mt-3 flex items-start gap-2 rounded-lg border border-gold-300 bg-gold-100/50 px-3 py-2 text-[12px] text-gold-700 dark:text-gold-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{t("The check-in times need the latest database update (0102).")}</span>
        </p>
      )}

      {settings && (
        <p className="mt-3 text-[12px] text-soft">
          {t("Today")}: <b className="text-ink">{fmtDate(settings.today)}</b>
          {settings.checkin_state && <> · <b className={settings.checkin_state === "open" ? "text-pine-700 dark:text-mint-200" : "text-rust-700 dark:text-ember-300"}>{settings.checkin_state === "open" ? t("Check-in is open") : settings.checkin_state === "before" ? t("Not open yet") : t("Closed for today")}</b></>}
        </p>
      )}
    </Panel>
  );
}

/* ------------------------------------------------------------ admin page */
export function StaffAttendancePage() {
  const { db, currentUser, toast } = useApp();
  const { t } = useT();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const allowed = hasPermission(db, currentUser, "staff_attendance.manage");
  const [tab, setTab] = useState<"qr" | "scanner" | "register" | "summary">("qr");
  const { settings, today: schoolDay, settingsUnavailable } = useSchoolDay(allowed);
  // A date the admin picked by hand wins; otherwise follow the school day (so it flips at the reset).
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const [pickedFrom, setPickedFrom] = useState<string | null>(null);
  const [pickedTo, setPickedTo] = useState<string | null>(null);
  const day = pickedDay ?? schoolDay;
  // Settings → Working days: no QR / manual marking on days the school isn't open.
  const workToday = isWorkingDay(db, schoolDay);
  const dayOpen = isWorkingDay(db, day);
  const from = pickedFrom ?? schoolDay.slice(0, 8) + "01";
  const to = pickedTo ?? schoolDay;
  const [full, setFull] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);

  const tokenQ = useQuery({
    queryKey: ["staff-att-token"],
    enabled: allowed && workToday,
    staleTime: 60_000,
    queryFn: () => callRpc<TokenInfo>("get_staff_checkin_token"),
  });
  const dayQ = useQuery({
    queryKey: ["staff-att-day", day],
    enabled: allowed,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    refetchInterval: tab === "qr" ? 30_000 : false,
    queryFn: () => callRpc<DayRow[]>("get_staff_attendance_day", { p_day: day }),
  });
  const todayQ = useQuery({
    queryKey: ["staff-att-day", schoolDay],
    enabled: allowed && tab === "qr",
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
    queryFn: () => callRpc<DayRow[]>("get_staff_attendance_day", { p_day: schoolDay }),
  });
  const summaryQ = useQuery({
    queryKey: ["staff-att-summary", from, to],
    enabled: allowed && tab === "summary" && Boolean(from && to),
    queryFn: () => callRpc<SummaryRow[]>("get_staff_attendance_summary", { p_from: from, p_to: to }),
  });

  /** Downloads the table currently on screen (same date range, same numbers) as a PDF. */
  const downloadSummaryPdf = async () => {
    const rows = summaryQ.data ?? [];
    if (!rows.length || pdfBusy) return;
    setPdfBusy(true);
    try {
      // Loaded on demand so the PDF libraries never weigh down the rest of the page.
      const [{ buildAttendanceSummaryPdf }, { loadSchoolLogo }] = await Promise.all([
        import("../lib/attendanceSummaryPdf"),
        import("../lib/pdfLogo"),
      ]);
      const { doc } = await buildAttendanceSummaryPdf(rows, {
        schoolName: db.settings.schoolName ?? "",
        motto: db.settings.motto ?? "",
        logo: await loadSchoolLogo(db.settings),
        title: `${t("Staff attendance")} — ${t("Summary")}`,
        periodText: `${t("From")} ${fmtDate(from)}  —  ${t("To")} ${fmtDate(to)}`,
        generatedText: fmtDate(new Date().toISOString().slice(0, 10)),
        roleLabel: (role) => t(role.charAt(0).toUpperCase() + role.slice(1)),
        labels: {
          no: "#", name: t("Name"), present: t("Present"), late: t("Late"), excused: t("Excused"), absent: t("Absent"), days: t("Days"),
          staff: t("Staff"), schoolDays: t("School days"), average: t("Average attendance"), page: t("Page"), generated: t("Generated"),
        },
      });
      doc.save(`staff-attendance-${from}_to_${to}.pdf`);
    } catch {
      toast(t("Could not create the PDF. Please try again."), "warn");
    } finally {
      setPdfBusy(false);
    }
  };

  const setStatus = useMutation({
    mutationFn: (v: { profileId: string; status: Status }) =>
      callRpc("set_staff_attendance", { p_profile_id: v.profileId, p_day: day, p_status: v.status }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["staff-att-day"] });
      void qc.invalidateQueries({ queryKey: ["staff-att-summary"] });
    },
    onError: (e) => toast(errText(e), "warn"),
  });

  const regenerate = useMutation({
    mutationFn: () => callRpc<TokenInfo>("regenerate_staff_checkin_token"),
    onSuccess: (data) => { qc.setQueryData(["staff-att-token"], data); toast("A new QR code is now active. The old one no longer works.", "ok"); },
    onError: (e) => toast(errText(e), "warn"),
  });

  const link = useMemo(
    () => (tokenQ.data?.token ? `${window.location.origin}${window.location.pathname}#/check-in?t=${tokenQ.data.token}` : ""),
    [tokenQ.data],
  );

  if (!allowed) {
    return <AccessDenied required="staff_attendance.manage" reason="Your role doesn't include this permission. Ask an administrator to grant it in Roles & permissions." />;
  }

  const today = todayQ.data ?? [];
  const checkedIn = today.filter((r) => r.recorded && r.status !== "absent").length;
  const counts = (rows: DayRow[]) => ({
    present: rows.filter((r) => r.status === "present").length,
    late: rows.filter((r) => r.status === "late").length,
    excused: rows.filter((r) => r.status === "excused").length,
    absent: rows.filter((r) => r.status === "absent").length,
  });
  const dc = counts(dayQ.data ?? []);

  const askRegenerate = async () => {
    const ok = await confirm({
      title: "Generate a new QR code?",
      body: "The current code stops working immediately. Anyone who already scanned stays marked present. Use this if the code was shared outside the school.",
      confirmLabel: "Generate new code",
      variant: "gold",
    });
    if (ok) regenerate.mutate();
  };
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(link); toast("Check-in link copied.", "ok"); }
    catch { toast("Could not copy the link.", "warn"); }
  };

  return (
    <div>
      <PageHead kicker="Attendance" title="Staff attendance" sub="Staff scan today's QR code to mark themselves present. Anyone who doesn't scan counts as absent." />

      <div className="mb-4">
        <Tabs
          active={tab}
          onChange={(id) => setTab(id as typeof tab)}
          tabs={[
            { id: "qr", label: "Daily QR", icon: <QrCode className="h-3.5 w-3.5" /> },
            { id: "scanner", label: "ID scanner", icon: <ScanLine className="h-3.5 w-3.5" /> },
            { id: "register", label: "Register", icon: <CalendarCheck2 className="h-3.5 w-3.5" /> },
            { id: "summary", label: "Summary", icon: <Users className="h-3.5 w-3.5" /> },
          ]}
        />
      </div>

      {tab === "qr" && (
        <div className="grid gap-4 lg:grid-cols-[auto_1fr]">
          <Panel className="flex flex-col items-center gap-3 p-5">
            {!workToday ? (
              <div className="grid min-h-[200px] w-full max-w-[280px] place-items-center rounded-lg border border-dashed border-mist px-4 text-center">
                <span>
                  <Clock className="mx-auto mb-2 h-8 w-8 text-soft" />
                  <span className="block text-[13px] font-semibold text-ink">{t(closedText("off"))}</span>
                </span>
              </div>
            ) : tokenQ.isLoading ? (
              <div className="grid h-[280px] w-[280px] place-items-center text-[13px] text-soft">{t("Loading…")}</div>
            ) : tokenQ.isError ? (
              <div className="grid h-[280px] w-[280px] place-items-center px-4 text-center text-[13px] text-rust-700 dark:text-ember-300">{errText(tokenQ.error)}</div>
            ) : tokenQ.data && !tokenQ.data.token ? (
              <div className="grid min-h-[200px] w-full max-w-[280px] place-items-center rounded-lg border border-dashed border-mist px-4 text-center">
                <span>
                  <Clock className="mx-auto mb-2 h-8 w-8 text-soft" />
                  <span className="block text-[13px] font-semibold text-ink">{t(closedText(tokenQ.data.state, tokenQ.data.opens_at, tokenQ.data.closes_at))}</span>
                </span>
              </div>
            ) : (
              <>
                <QrCanvas value={link} size={280} />
                <p className="text-[12px] font-semibold text-soft">{tokenQ.data ? fmtDate(tokenQ.data.day) : ""}</p>
              </>
            )}
            <div className="flex flex-wrap justify-center gap-2">
              <Btn size="sm" variant="gold" onClick={() => setFull(true)} disabled={!link}><Maximize2 className="h-3.5 w-3.5" /> Show full screen</Btn>
              <Btn size="sm" variant="soft" onClick={() => window.open(`${window.location.origin}${window.location.pathname}#/staff-qr`, "_blank", "noopener")} disabled={!link}><ExternalLink className="h-3.5 w-3.5" /> Open in new tab</Btn>
              <Btn size="sm" variant="soft" onClick={() => void copyLink()} disabled={!link}><Copy className="h-3.5 w-3.5" /> Copy link</Btn>
              <Btn size="sm" variant="soft" busy={regenerate.isPending} onClick={() => void askRegenerate()} disabled={!link}><RefreshCw className="h-3.5 w-3.5" /> New code</Btn>
            </div>
          </Panel>

          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-2">
              <Stat relaxed="always" label="Checked in" value={`${checkedIn}/${today.length}`} icon={<UserCheck className="h-4 w-4" />} />
              <Stat relaxed="always" label="Present" value={counts(today).present} icon={<CheckCircle2 className="h-4 w-4" />} />
              <Stat relaxed="always" label="Late" value={counts(today).late} tone="gold" icon={<ScanLine className="h-4 w-4" />} />
              <Stat relaxed="always" label="Not scanned" value={today.length - checkedIn} tone="rust" icon={<UserX className="h-4 w-4" />} />
            </div>
            <CheckInTimesCard settings={settings} unavailable={settingsUnavailable} />
            <Panel className="p-4 text-[13px] leading-relaxed text-soft">
              <p className="font-semibold text-ink">{t("How it works")}</p>
              <ol className="mt-2 list-decimal space-y-1 pl-5">
                <li>{t("Show this code on the admin screen (or project it) each morning. It changes every day.")}</li>
                <li>{t("Staff scan it with their phone camera and sign in if asked. They are marked present with the time.")}</li>
                <li>{t("Staff who don't scan are counted absent. You can fix any record by hand in the Register tab.")}</li>
              </ol>
            </Panel>
          </div>
        </div>
      )}

      {tab === "scanner" && <IdScannerStation onDone={() => { void qc.invalidateQueries({ queryKey: ["staff-att-day"] }); void qc.invalidateQueries({ queryKey: ["staff-att-summary"] }); }} />}

      {tab === "register" && (
        <Panel>
          <div className="flex flex-wrap items-end justify-between gap-3 border-b border-mist p-4">
            <div className="w-44">
              <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-soft">{t("Date")}</label>
              <TextInput type="date" value={day} max={schoolDay} onChange={(e) => e.target.value && setPickedDay(e.target.value)} />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(["present", "late", "excused", "absent"] as Status[]).map((s) => (
                <Chip key={s} tone={STATUS_TONE[s]}>{STATUS_LABEL[s]}: {dc[s]}</Chip>
              ))}
            </div>
          </div>
          {!dayOpen && (
            <p className="border-b border-mist bg-gold-100 px-4 py-2.5 text-[12.5px] font-semibold text-gold-700 dark:text-gold-300">
              {t("This is not a working day, so attendance can't be marked. Change working days in Settings → Working days.")}
            </p>
          )}
          {dayQ.isLoading ? (
            <p className="p-6 text-center text-[13px] text-soft">{t("Loading…")}</p>
          ) : dayQ.isError ? (
            <p className="p-6 text-center text-[13px] text-rust-700 dark:text-ember-300">{errText(dayQ.error)}</p>
          ) : (dayQ.data ?? []).length === 0 ? (
            <EmptyState icon={<Users className="h-6 w-6" />} title="No staff yet" body="Active admin and teacher accounts appear here." />
          ) : (
            <div className="overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch]">
              <table className="w-full min-w-[760px] whitespace-nowrap">
                <thead>
                  <tr className="border-b border-mist">
                    <th className={`${thCls()} sticky left-0 z-10 bg-card`}>{t("Name")}</th>
                    <th className={thCls()}>{t("Status")}</th>
                    <th className={thCls()}>{t("How")}</th>
                    <th className={thCls()}>{t("Mark manually")}</th>
                  </tr>
                </thead>
                <tbody>
                  {(dayQ.data ?? []).map((r) => (
                    <tr key={r.profile_id} className="border-b border-mist/60 last:border-0">
                      <td className={`${tdCls()} sticky left-0 z-10 bg-card`}>
                        <p className="font-semibold text-ink">{r.full_name}</p>
                        <p className="text-[11px] capitalize text-soft">{r.role}</p>
                      </td>
                      <td className={tdCls()}>
                        <Chip tone={!dayOpen && !r.recorded ? "steel" : STATUS_TONE[r.status]}>{!r.recorded ? (!dayOpen ? "No school" : day === schoolDay ? "Not scanned" : "Absent") : STATUS_LABEL[r.status]}</Chip>
                      </td>
                      <td className={`${tdCls()} text-soft`}>
                        {r.recorded ? (r.method === "qr" ? `QR ${timeOf(r.checked_in_at)}` : `${t("Manual")}${r.checked_in_at ? " " + timeOf(r.checked_in_at) : ""}`) : "—"}
                      </td>
                      <td className={tdCls()}>
                        <div className="flex gap-1.5">
                          {(["present", "late", "excused", "absent"] as Status[]).map((s) => {
                            const active = r.recorded && r.status === s;
                            return (
                              <button
                                key={s}
                                disabled={setStatus.isPending || !dayOpen}
                                onClick={() => setStatus.mutate({ profileId: r.profile_id, status: s })}
                                className={`cursor-pointer rounded-md border px-3 py-1.5 text-[11.5px] font-bold transition-all disabled:cursor-not-allowed ${
                                  active
                                    ? s === "present" ? "border-pine-700 bg-pine-700 text-white" : s === "late" ? "border-gold-500 bg-gold-500 text-white" : s === "excused" ? "border-steel-700 bg-steel-700 text-white" : "border-rust-600 bg-rust-600 text-white"
                                    : "border-mist bg-card text-soft hover:border-pine-300"
                                }`}
                              >
                                {t(STATUS_LABEL[s])}
                              </button>
                            );
                          })}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {tab === "summary" && (
        <Panel>
          <div className="flex flex-wrap items-end gap-3 border-b border-mist p-4">
            <div className="w-40">
              <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-soft">{t("From")}</label>
              <TextInput type="date" value={from} max={to} onChange={(e) => e.target.value && setPickedFrom(e.target.value)} />
            </div>
            <div className="w-40">
              <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-soft">{t("To")}</label>
              <TextInput type="date" value={to} min={from} max={schoolDay} onChange={(e) => e.target.value && setPickedTo(e.target.value)} />
            </div>
            <p className="pb-2 text-[11.5px] text-soft">{t("Only working days when the QR was opened or attendance was recorded count as school days.")}</p>
            <Btn variant="secondary" className="ml-auto" busy={pdfBusy} disabled={summaryQ.isLoading || (summaryQ.data ?? []).length === 0} onClick={() => void downloadSummaryPdf()}>
              <FileDown className="h-4 w-4" /> {pdfBusy ? t("Preparing…") : t("Download PDF")}
            </Btn>
          </div>
          {summaryQ.isLoading ? (
            <p className="p-6 text-center text-[13px] text-soft">{t("Loading…")}</p>
          ) : summaryQ.isError ? (
            <p className="p-6 text-center text-[13px] text-rust-700 dark:text-ember-300">{errText(summaryQ.error)}</p>
          ) : (summaryQ.data ?? []).length === 0 ? (
            <EmptyState icon={<CalendarCheck2 className="h-6 w-6" />} title="Nothing to show" body="No staff or no school days in this range." />
          ) : (
            <div className="overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch]">
              <table className="w-full min-w-[680px] whitespace-nowrap">
                <thead>
                  <tr className="border-b border-mist">
                    <th className={`${thCls()} sticky left-0 z-10 bg-card`}>{t("Name")}</th>
                    <th className={thCls()}>{t("Present")}</th>
                    <th className={thCls()}>{t("Late")}</th>
                    <th className={thCls()}>{t("Excused")}</th>
                    <th className={thCls()}>{t("Absent")}</th>
                    <th className={thCls()}>{t("Days")}</th>
                    <th className={thCls()}>%</th>
                  </tr>
                </thead>
                <tbody>
                  {(summaryQ.data ?? []).map((r) => (
                    <tr key={r.profile_id} className="border-b border-mist/60 last:border-0">
                      <td className={`${tdCls()} sticky left-0 z-10 bg-card`}><p className="font-semibold text-ink">{r.full_name}</p><p className="text-[11px] capitalize text-soft">{r.role}</p></td>
                      <td className={tdCls()}>{r.present}</td>
                      <td className={tdCls()}>{r.late}</td>
                      <td className={tdCls()}>{r.excused}</td>
                      <td className={`${tdCls()} ${r.absent ? "font-bold text-rust-700 dark:text-ember-300" : ""}`}>{r.absent}</td>
                      <td className={tdCls()}>{r.total_days}</td>
                      <td className={tdCls()}><Chip tone={r.pct >= 90 ? "pine" : r.pct >= 75 ? "gold" : "rust"}>{Number(r.pct)}%</Chip></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {full && (
        <Modal title="Scan to check in" onClose={() => setFull(false)}>
          <div className="flex flex-col items-center gap-3 py-2">
            {link ? <QrCanvas value={link} size={Math.min(420, Math.floor(window.innerWidth - 80))} /> : <p className="py-10 text-center text-[14px] font-semibold text-soft">{t(closedText(tokenQ.data?.state, tokenQ.data?.opens_at, tokenQ.data?.closes_at))}</p>}
            <p className="text-center text-[13px] font-semibold text-soft">{tokenQ.data ? fmtDate(tokenQ.data.day) : ""}</p>
          </div>
        </Modal>
      )}
    </div>
  );
}



/* ------------------------------------------------- ID-card barcode scanner station */
interface ScanResult { status: Status; checked_in_at: string | null; already: boolean; full_name: string; staff_no: string }
interface ScanLog { id: number; code: string; ok: boolean; name?: string; status?: Status; already?: boolean; msg?: string; at: string }


/** Short tone so the person scanning knows it worked without looking at the screen. */
function scanBeep(ok: boolean) {
  try {
    const AC = window.AudioContext || (window as any).webkitAudioContext;
    const ctx = new AC();
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.frequency.value = ok ? 1200 : 380; g.gain.value = 0.15;
    o.connect(g); g.connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + (ok ? 0.12 : 0.4));
    o.onended = () => void ctx.close();
  } catch { /* audio blocked: silent is fine */ }
}

/** Keeps a gate screen from sleeping while the scanner tab is open. */
function useScreenAwake() {
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    let dead = false;
    const take = async () => {
      try { lock = await (navigator as any).wakeLock?.request("screen"); } catch { /* unsupported or denied */ }
    };
    const onVis = () => { if (document.visibilityState === "visible" && !dead) void take(); };
    void take();
    document.addEventListener("visibilitychange", onVis);
    return () => { dead = true; document.removeEventListener("visibilitychange", onVis); void lock?.release(); };
  }, []);
}

/** USB/Bluetooth 2D scanners behave as a keyboard: they type the card's code, then press Enter.
 *  The input below stays focused so every scan lands in it without clicking. */
function IdScannerStation({ onDone, standalone = false }: { onDone: () => void; standalone?: boolean }) {
  const { t } = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const lastRef = useRef<{ code: string; at: number }>({ code: "", at: 0 });
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<ScanLog[]>([]);
  const last = log[0];
  useScreenAwake();

  const focus = () => inputRef.current?.focus();
  useEffect(() => { focus(); }, []);

  // Keep Chrome from freezing this tab while it sits in the background.
  useEffect(() => { try { void (navigator as any).locks?.request("staff-scanner-keepalive", { mode: "shared" }, () => new Promise(() => {})); } catch { /* ignore */ } }, []);

  const submit = async (raw: string) => {
    const code = raw.trim().toUpperCase();
    setValue("");
    if (!code) return;
    const now = Date.now();
    // Scanners can double-fire; ignore the same card within 2 seconds.
    if (lastRef.current.code === code && now - lastRef.current.at < 2000) return;
    lastRef.current = { code, at: now };
    setBusy(true);
    const at = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    try {
      const r = await callRpc<ScanResult>("staff_scan_check_in", { p_staff_no: code });
      setLog((l) => [{ id: ++seq.current, code, ok: true, name: r.full_name, status: r.status, already: r.already, at }, ...l].slice(0, 30));
      scanBeep(true);
      onDone();
    } catch (e) {
      scanBeep(false);
      setLog((l) => [{ id: ++seq.current, code, ok: false, msg: errText(e), at }, ...l].slice(0, 30));
    } finally { setBusy(false); focus(); }
  };

  // ---- Web Serial: scanner in USB-serial (COM) mode. Works while this tab is in the background.
  const submitRef = useRef(submit); submitRef.current = submit;
  const serialSupported = typeof navigator !== "undefined" && "serial" in navigator;
  const [serialOn, setSerialOn] = useState(false);
  const readerRef = useRef<any>(null);
  const portRef = useRef<any>(null);

  const openPort = async (port: any) => {
    if (portRef.current) return;
    try {
      await port.open({ baudRate: 9600 });
      portRef.current = port; setSerialOn(true);
      const dec = new TextDecoder(); let buf = ""; let flush: ReturnType<typeof setTimeout> | null = null;
      const emit = () => { const c = buf.trim(); buf = ""; if (c) void submitRef.current(c); };
      while (port.readable) {
        const reader = port.readable.getReader(); readerRef.current = reader;
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            const parts = buf.split(/[\r\n]+/); buf = parts.pop() ?? "";
            for (const c of parts) if (c.trim()) void submitRef.current(c);
            if (flush) clearTimeout(flush);
            if (buf) flush = setTimeout(emit, 120); // scanners with no line ending
          }
        } finally { reader.releaseLock(); }
      }
    } catch { /* unplugged or busy */ }
    try { await port.close(); } catch { /* already closed */ }
    portRef.current = null; setSerialOn(false);
  };
  const connectScanner = async () => {
    try { const port = await (navigator as any).serial.requestPort(); await openPort(port); } catch { /* cancelled */ }
  };
  useEffect(() => {
    if (!serialSupported) return;
    const nav = (navigator as any).serial;
    void nav.getPorts().then((ps: any[]) => { if (ps[0]) void openPort(ps[0]); });
    const onConn = (e: any) => { if (e.target) void openPort(e.target); };
    nav.addEventListener("connect", onConn);
    return () => { nav.removeEventListener("connect", onConn); void readerRef.current?.cancel().catch(() => {}); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tone = !last ? "border-mist" : !last.ok ? "border-rust" : last.already ? "border-gold" : "border-emerald-500";
  return (
    <Panel>
      <div className="space-y-4 p-4" onClick={focus}>
        <p className="text-[12.5px] leading-snug text-soft">{t("Scan a staff ID card with the barcode scanner. The person is marked Present (or Late, by the check-in times) straight away. Keep this tab open and focused.")}</p>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => { void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.()); focus(); }} className="rounded-md border border-mist px-2.5 py-1 text-[12px] font-semibold text-soft hover:text-ink"><Maximize2 className="mr-1 inline h-3.5 w-3.5" />{t("Fullscreen gate mode")}</button>
          {!standalone && <button type="button" onClick={() => window.open(`${window.location.origin}${window.location.pathname}#/staff-scanner`, "_blank", "noopener")} className="rounded-md border border-mist px-2.5 py-1 text-[12px] font-semibold text-soft hover:text-ink"><ExternalLink className="mr-1 inline h-3.5 w-3.5" />{t("Open in new tab")}</button>}
          {serialSupported
            ? <button type="button" onClick={() => void connectScanner()} disabled={serialOn} className={`rounded-md border px-2.5 py-1 text-[12px] font-semibold ${serialOn ? "border-emerald-500 text-emerald-700" : "border-mist text-soft hover:text-ink"}`}><ScanLine className="mr-1 inline h-3.5 w-3.5" />{serialOn ? t("Scanner connected (works in background)") : t("Connect USB-serial scanner")}</button>
            : <span className="text-[11.5px] text-soft">{t("Background scanning needs Chrome or Edge.")}</span>}
        </div>
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void submit(value); } }}
          onBlur={() => setTimeout(() => { if (document.activeElement === document.body) focus(); }, 150)}
          placeholder={t("Waiting for scan… (or type STF-0001 and press Enter)")}
          autoComplete="off" autoCapitalize="characters" spellCheck={false} disabled={busy}
          className="w-full rounded-lg border border-mist bg-transparent px-3 py-2.5 text-[15px] font-semibold tracking-wide text-ink outline-none focus:border-gold"
        />
        <div className={`grid min-h-[120px] place-items-center rounded-xl border-2 ${tone} px-4 py-5 text-center`}>
          {!last ? (
            <span className="text-soft"><ScanLine className="mx-auto mb-2 h-10 w-10" /><span className="text-[13px] font-semibold">{t("Ready to scan")}</span></span>
          ) : last.ok ? (
            <span>
              <CheckCircle2 className="mx-auto mb-1 h-9 w-9 text-emerald-600" />
              <span className="block text-[20px] font-bold text-ink">{last.name}</span>
              <span className="block text-[13px] font-semibold text-soft">{last.code} · {STATUS_LABEL[last.status!]}{last.already ? ` · ${t("already checked in")}` : ""}</span>
            </span>
          ) : (
            <span>
              <AlertTriangle className="mx-auto mb-1 h-9 w-9 text-rust" />
              <span className="block text-[15px] font-bold text-ink">{last.msg}</span>
              <span className="block text-[12px] text-soft">{last.code}</span>
            </span>
          )}
        </div>
        {log.length > 1 && (
          <ul className="divide-y divide-mist rounded-lg border border-mist text-[13px]">
            {log.slice(1).map((l) => (
              <li key={l.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="min-w-0 truncate"><b className="text-ink">{l.ok ? l.name : l.code}</b>{!l.ok && <span className="text-soft"> — {l.msg}</span>}</span>
                <span className="shrink-0 text-soft">{l.ok ? STATUS_LABEL[l.status!] : "✕"} · {l.at}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------- in-app QR scanner */
/** Pulls the check-in token out of a scanned link (or a bare token). */
function tokenFromScan(text: string): string | null {
  const m = text.match(/[?&]t=([A-Za-z0-9]{16,128})(?:[&#]|$)/);
  if (m) return m[1];
  return /^[A-Za-z0-9]{16,128}$/.test(text.trim()) ? text.trim() : null;
}

function QrScannerModal({ onToken, onClose }: { onToken: (token: string) => void; onClose: () => void }) {
  const { t } = useT();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let raf = 0;
    let stopped = false;
    let lastScan = 0;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    const stop = () => {
      stopped = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((tr) => tr.stop());
    };

    const tick = (now: number) => {
      if (stopped) return;
      const v = videoRef.current;
      if (v && ctx && v.readyState >= 2 && v.videoWidth > 0 && now - lastScan > 120) {
        lastScan = now;
        // Scan a downscaled frame — plenty for a QR and much lighter on phones.
        const scale = Math.min(1, 640 / v.videoWidth);
        canvas.width = Math.round(v.videoWidth * scale);
        canvas.height = Math.round(v.videoHeight * scale);
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" });
        if (code?.data) {
          const tok = tokenFromScan(code.data);
          if (tok) { stop(); onToken(tok); return; }
          setHint("That QR code isn't a check-in code.");
        }
      }
      raf = requestAnimationFrame(tick);
    };

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError("This browser can't open the camera. Scan the code with your phone's camera app instead.");
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        if (stopped) { stream.getTracks().forEach((tr) => tr.stop()); return; }
        const v = videoRef.current;
        if (!v) return;
        v.srcObject = stream;
        v.setAttribute("playsinline", "true");
        await v.play();
        raf = requestAnimationFrame(tick);
      } catch (e) {
        const name = e instanceof DOMException ? e.name : "";
        setError(
          name === "NotAllowedError" || name === "SecurityError"
            ? "Camera access was blocked. Allow the camera for this site in your browser settings, then try again."
            : name === "NotFoundError"
              ? "No camera was found on this device."
              : "Could not start the camera. Close other apps that may be using it and try again.",
        );
      }
    })();

    return stop;
    // onToken is stable enough for a one-shot scanner; re-running would restart the camera.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Modal title="Scan the check-in QR" onClose={onClose}>
      {error ? (
        <div className="py-6 text-center">
          <AlertTriangle className="mx-auto mb-2 h-9 w-9 text-rust-600 dark:text-ember-400" />
          <p className="mx-auto max-w-sm text-[13px] leading-relaxed text-soft">{t(error)}</p>
        </div>
      ) : (
        <div>
          <div className="relative mx-auto aspect-square w-full max-w-sm overflow-hidden rounded-xl bg-black">
            <video ref={videoRef} muted playsInline className="h-full w-full object-cover" />
            <div className="pointer-events-none absolute inset-[14%] rounded-2xl border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
          </div>
          <p className="mt-3 text-center text-[12.5px] text-soft">{hint ? t(hint) : t("Point the camera at the QR code shown by the admin office.")}</p>
        </div>
      )}
    </Modal>
  );
}

/* ----------------------------------------------------- staff check-in page */
export function StaffCheckInPage() {
  const { db, currentUser } = useApp();
  const { t } = useT();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const allowed = hasPermission(db, currentUser, "staff_attendance.checkin");
  const fired = useRef(false);
  const [scanning, setScanning] = useState(false);

  const urlToken = params.get("t");
  const [token] = useState<string | null>(() => urlToken || (typeof sessionStorage !== "undefined" ? sessionStorage.getItem(PENDING_KEY) : null));

  const { settings: resetSettings, today: schoolDay } = useSchoolDay(allowed);

  const mine = useQuery({
    queryKey: ["staff-att-mine"],
    enabled: allowed,
    queryFn: () => callRpc<MyRow[]>("get_my_staff_attendance"),
  });

  const checkIn = useMutation({
    mutationFn: (tok: string) => callRpc<CheckInResult>("staff_check_in", { p_token: tok }),
    onSettled: () => {
      try { sessionStorage.removeItem(PENDING_KEY); } catch { /* ignore */ }
      if (params.has("t")) setParams({}, { replace: true });
      void qc.invalidateQueries({ queryKey: ["staff-att-mine"] });
    },
  });

  useEffect(() => {
    if (!allowed || !token || fired.current) return;
    fired.current = true;
    checkIn.mutate(token);
  }, [allowed, token, checkIn]);

  if (!allowed) {
    return <AccessDenied required="staff_attendance.checkin" reason="Your account isn't set up for staff check-in. Ask an administrator." />;
  }

  const todayRow = (mine.data ?? []).find((r) => r.day === schoolDay);
  const result = checkIn.data;
  const shownStatus: Status | null = result?.status ?? todayRow?.status ?? null;
  const shownTime = result?.checked_in_at ?? todayRow?.checked_in_at ?? null;

  return (
    <div className="mx-auto max-w-xl">
      <PageHead kicker="Attendance" title="Staff check-in" sub="Scan the QR code shown by the admin office to mark yourself present for today." />

      <Panel className="mb-4 p-6 text-center">
        {checkIn.isPending ? (
          <p className="text-[14px] font-semibold text-soft">{t("Checking you in…")}</p>
        ) : checkIn.isError ? (
          <>
            <AlertTriangle className="mx-auto mb-2 h-10 w-10 text-rust-600 dark:text-ember-400" />
            <p className="text-[15px] font-bold text-rust-700 dark:text-ember-300">{t("Could not check you in")}</p>
            <p className="mx-auto mt-1 max-w-sm text-[13px] text-soft">{errText(checkIn.error)}</p>
          </>
        ) : shownStatus && shownStatus !== "absent" ? (
          <>
            <CheckCircle2 className="mx-auto mb-2 h-12 w-12 text-pine-600 dark:text-mint-300" />
            <p className="text-[16px] font-bold text-ink">
              {result && !result.already ? t("You're checked in") : t("You're already checked in today")}
            </p>
            <p className="mt-1 text-[13px] text-soft">
              {t(STATUS_LABEL[shownStatus])}{shownTime ? ` · ${timeOf(shownTime)}` : ""} · {fmtDate(schoolDay)}
            </p>
          </>
        ) : (
          <>
            <ScanLine className="mx-auto mb-2 h-12 w-12 text-soft" />
            <p className="text-[15px] font-bold text-ink">{t("Not checked in yet today")}</p>
            <p className="mx-auto mt-1 max-w-sm text-[13px] text-soft">{t("Open your phone camera and point it at the QR code shown by the admin office.")}</p>
          </>
        )}
      </Panel>

      {resetSettings && (resetSettings.scan_start || resetSettings.scan_end) && (
        <p className="mb-4 text-center text-[12px] text-soft">
          {<>{t("Check-in")}: <b className="text-ink">{resetSettings.scan_start ?? "—"}–{resetSettings.scan_end ?? "—"}</b>{resetSettings.late_end ? <> · {t("late until")} <b className="text-ink">{resetSettings.late_end}</b></> : null}.</>}</p>
      )}

      {!(shownStatus && shownStatus !== "absent") && (
        <div className="mb-4 flex justify-center">
          <Btn variant="gold" onClick={() => setScanning(true)} disabled={checkIn.isPending}><Camera className="h-4 w-4" /> Scan QR code</Btn>
        </div>
      )}

      <Panel>
        <p className="border-b border-mist px-4 py-3 text-[12px] font-bold uppercase tracking-wider text-soft">{t("My last 30 days")}</p>
        {mine.isLoading ? (
          <p className="p-5 text-center text-[13px] text-soft">{t("Loading…")}</p>
        ) : (mine.data ?? []).length === 0 ? (
          <p className="p-5 text-center text-[13px] text-soft">{t("No check-ins recorded yet.")}</p>
        ) : (
          <ul>
            {(mine.data ?? []).map((r) => (
              <li key={r.day} className="flex items-center justify-between border-b border-mist/60 px-4 py-2.5 text-[13px] last:border-0">
                <span className="font-semibold text-ink">{fmtDate(r.day)}</span>
                <span className="flex items-center gap-2 text-soft">
                  {r.checked_in_at ? timeOf(r.checked_in_at) : ""}
                  <Chip tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Chip>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <div className="mt-4 flex justify-center">
        <Btn variant="soft" onClick={() => nav(-1)}>{t("Back")}</Btn>
      </div>
      {scanning && (
        <QrScannerModal
          onClose={() => setScanning(false)}
          onToken={(tok) => { setScanning(false); checkIn.mutate(tok); }}
        />
      )}
    </div>
  );
}

/* ------------------------------------------- standalone full-screen QR tab */
/**
 * Opened from "Open in new tab": a bare page (no sidebar) that fills the
 * browser tab with today's check-in QR, for projecting on a big screen. It
 * re-reads the code every 30 s, so a "New code" in the admin tab shows up here
 * too, and it can go true full screen with the button (or F11).
 */
/** Stand-alone scanner page — open it in its own tab at the gate (like the QR page). */
export function StaffScannerFullscreenPage() {
  const { db, currentUser, sessionChecked } = useApp();
  const allowed = hasPermission(db, currentUser, "staff_attendance.manage");
  if (!sessionChecked) return <div className="grid min-h-screen place-items-center text-[14px] text-soft">Loading…</div>;
  if (!currentUser) return <Navigate to="/login" replace />;
  if (!allowed) return <AccessDenied required="staff_attendance.manage" reason="Your role doesn't include this permission." />;
  return (
    <div className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-3 p-4">
      <p className="text-center font-display text-[22px] font-extrabold text-ink">{db.settings.schoolName || "MATIF Mati Academy"}</p>
      <IdScannerStation standalone onDone={() => {}} />
    </div>
  );
}

export function StaffQrFullscreenPage() {
  const { db, currentUser, sessionChecked } = useApp();
  const allowed = hasPermission(db, currentUser, "staff_attendance.manage");
  const [box, setBox] = useState(() => Math.min(window.innerWidth, window.innerHeight));
  const [isFull, setIsFull] = useState(Boolean(document.fullscreenElement));
  useEffect(() => {
    const onResize = () => setBox(Math.min(window.innerWidth, window.innerHeight));
    const onFs = () => setIsFull(Boolean(document.fullscreenElement));
    window.addEventListener("resize", onResize);
    document.addEventListener("fullscreenchange", onFs);
    return () => { window.removeEventListener("resize", onResize); document.removeEventListener("fullscreenchange", onFs); };
  }, []);
  const tokenQ = useQuery({
    queryKey: ["staff-att-token"],
    enabled: sessionChecked && allowed,
    staleTime: 15_000,
    refetchInterval: 30_000,
    queryFn: () => callRpc<TokenInfo>("get_staff_checkin_token"),
  });
  const link = tokenQ.data?.token ? `${window.location.origin}${window.location.pathname}#/check-in?t=${tokenQ.data.token}` : "";

  if (!sessionChecked) return <div className="grid min-h-screen place-items-center text-[14px] text-soft">Loading…</div>;
  if (!currentUser) return <Navigate to="/login" replace />;
  if (!allowed) return <AccessDenied required="staff_attendance.manage" reason="Your role doesn't include this permission." />;

  const size = Math.max(220, Math.floor(box - 140));
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen().catch(() => {});
  };
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-white dark:bg-card p-4 text-center">
      <p className="font-display text-[22px] font-extrabold text-ink">{db.settings.schoolName || "MATIF Mati Academy"}</p>
      {tokenQ.isError ? (
        <p className="text-[14px] text-rust-700 dark:text-ember-300">{errText(tokenQ.error)}</p>
      ) : tokenQ.data && !tokenQ.data.token ? (
        <p className="max-w-md text-[18px] font-semibold text-soft">{closedText(tokenQ.data.state, tokenQ.data.opens_at, tokenQ.data.closes_at)}</p>
      ) : !link ? (
        <p className="text-[14px] text-soft">Loading…</p>
      ) : (
        <QrCanvas value={link} size={size} />
      )}
      <p className="text-[16px] font-semibold text-soft">{link ? "Scan to check in" : ""}{tokenQ.data ? ` · ${fmtDate(tokenQ.data.day)}` : ""}</p>
      <Btn size="sm" variant="soft" onClick={toggleFull}><Maximize2 className="h-3.5 w-3.5" /> {isFull ? "Exit full screen" : "Full screen"}</Btn>
    </div>
  );
}
