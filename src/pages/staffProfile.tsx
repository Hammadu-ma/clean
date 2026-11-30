import { useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Activity, ArrowLeft, BookOpen, CalendarCheck2, CreditCard, Info, Landmark, Layers, Package, UserRound, Wallet } from "lucide-react";
import { Btn, Chip, EmptyState, Panel, SkeletonRows, Stat, Tabs, tdCls, thCls } from "../ui";
import { fmtDate, fmtStamp, useApp } from "../store";
import { hasPermission } from "../rbac";
import { DAYS } from "../data/seed";
import { useStaffProfile, type StaffProfile } from "../lib/api";
import { StaffAvatar, StaffIdCardsModal } from "./staffIdCards";

const n = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);
const money = (v: unknown) => `${n(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ETB`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const attTone = (s: string) => (s === "present" ? "pine" : s === "late" ? "gold" : s === "excused" ? "steel" : "rust") as "pine" | "gold" | "steel" | "rust";
const human = (action: string) => cap(action.replace(/[._]/g, " "));

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-mist/70 py-2 last:border-0">
      <span className="text-[12px] font-semibold text-soft">{label}</span>
      <span className="min-w-0 break-words text-right text-[13px] font-semibold text-ink">{children || "—"}</span>
    </div>
  );
}

/** One staff member: a teacher (with or without a login) or any other staff account. The server returns only the
 *  sections this viewer may see (`access`), and only those tabs are shown. */
export function StaffProfilePage() {
  const { key } = useParams();
  const nav = useNavigate();
  const { db, currentUser } = useApp();
  const q = useStaffProfile(key);
  const [tab, setTab] = useState("overview");
  const [cardOpen, setCardOpen] = useState(false);

  if (q.isPending) return <div className="mx-auto max-w-5xl p-3"><SkeletonRows rows={6} /></div>;
  if (q.isError || !q.data) {
    return (
      <div className="mx-auto max-w-3xl">
        <Btn variant="ghost" onClick={() => nav(-1)}><ArrowLeft className="h-4 w-4" /> Back</Btn>
        <EmptyState icon={<UserRound className="h-5 w-5" />} title="Staff profile not available" body={q.error instanceof Error ? q.error.message : "This person may not be staff, or your role doesn't include access."} />
      </div>
    );
  }
  const d: StaffProfile = q.data;
  const p = d.person;
  const ac = d.access;
  const att = d.attendance;
  const latest = d.payroll?.payslips?.[0];
  const accountId = p.account_id;
  const canCard = !!accountId && (hasPermission(db, currentUser, "users.manage") || currentUser?.id === accountId);

  const tabs = [
    { id: "overview", label: "Overview", icon: <UserRound className="h-3.5 w-3.5" /> },
    ...(d.teaching ? [{ id: "teaching", label: "Teaching", icon: <Layers className="h-3.5 w-3.5" /> }] : []),
    ...(att ? [{ id: "attendance", label: "Attendance", icon: <CalendarCheck2 className="h-3.5 w-3.5" /> }] : []),
    ...(d.payroll ? [{ id: "payroll", label: "Payroll", icon: <Wallet className="h-3.5 w-3.5" /> }] : []),
    ...(d.library ? [{ id: "library", label: "Library", icon: <BookOpen className="h-3.5 w-3.5" /> }] : []),
    ...(d.store ? [{ id: "store", label: "Store", icon: <Package className="h-3.5 w-3.5" /> }] : []),
    ...(d.activity ? [{ id: "activity", label: "Activity", icon: <Activity className="h-3.5 w-3.5" /> }] : []),
  ];
  const active = tabs.some((t) => t.id === tab) ? tab : "overview";

  // timetable grouped by weekday (day 0 = Monday)
  const byDay = new Map<number, NonNullable<StaffProfile["teaching"]>["schedule"]>();
  for (const s of d.teaching?.schedule ?? []) byDay.set(s.day, [...(byDay.get(s.day) ?? []), s]);

  return (
    <div className="mx-auto max-w-5xl">
      <Btn variant="ghost" size="sm" onClick={() => nav(-1)} className="mb-3"><ArrowLeft className="h-4 w-4" /> Back</Btn>

      <Panel className="anim-rise mb-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-4">
          <StaffAvatar id={accountId ?? p.teacher_id ?? ""} name={p.full_name} role={p.role} photoKey={p.photo_path} size={72} />
          <div className="min-w-0 flex-1">
            <h1 className="break-words font-display text-[22px] font-extrabold leading-tight tracking-tight text-ink">{p.full_name}</h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {p.staff_no && <Chip tone="dark" className="font-mono">{p.staff_no}</Chip>}
              <Chip tone="pine">{p.role_name}</Chip>
              {ac.has_account ? <Chip tone={p.status === "active" ? "pine" : "rust"}>{p.status === "active" ? "Active" : "Disabled"}</Chip> : <Chip tone="gray">No login</Chip>}
              {p.specialty && <Chip tone="gray">{p.specialty}</Chip>}
            </div>
            <p className="mt-1.5 break-words text-[12.5px] text-soft">{[p.phone, p.email].filter(Boolean).join(" · ") || (ac.contact ? "No contact details" : "")}</p>
          </div>
          {canCard && <Btn variant="soft" onClick={() => setCardOpen(true)}><CreditCard className="h-4 w-4" /> ID card</Btn>}
        </div>
      </Panel>

      {!ac.has_account && (
        <p className="mb-4 flex items-start gap-2 rounded-lg bg-gold-100/70 px-3 py-2 text-[12px] text-ink">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-gold-700" />
          This teacher has no login yet, so attendance, payroll, library, store and a staff ID aren't tracked. Give them a login from Users &amp; roles to enable them.
        </p>
      )}

      <div className="mb-4"><Tabs tabs={tabs} active={active} onChange={setTab} /></div>

      {active === "overview" && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {d.teaching && <Stat label="Students taught" value={d.teaching.unique_students} sub={`${d.teaching.assignments.length} class-subjects`} icon={<Layers className="h-4.5 w-4.5" />} onClick={() => setTab("teaching")} />}
            {att && <Stat label="Attendance (30 days)" value={att.pct == null ? "—" : `${att.pct}%`} sub={`${att.absent} absent of ${att.school_days} days`} icon={<CalendarCheck2 className="h-4.5 w-4.5" />} tone={att.pct != null && att.pct < 80 ? "rust" : "pine"} onClick={() => setTab("attendance")} />}
            {d.library && <Stat label="Library books out" value={d.library.borrowed_now} sub={d.library.overdue ? `${d.library.overdue} overdue` : undefined} icon={<BookOpen className="h-4.5 w-4.5" />} tone={d.library.overdue ? "rust" : "gold"} onClick={() => setTab("library")} />}
            {d.store && <Stat label="Store items out" value={n(d.store.out_units)} sub={d.store.overdue ? `${d.store.overdue} overdue` : d.store.pending ? `${d.store.pending} requested` : undefined} icon={<Package className="h-4.5 w-4.5" />} tone={d.store.overdue ? "rust" : "steel"} onClick={() => setTab("store")} />}
            {d.payroll && <Stat label="Latest net pay" value={latest ? money(latest.net) : "—"} sub={latest?.period} icon={<Wallet className="h-4.5 w-4.5" />} onClick={() => setTab("payroll")} />}
          </div>
          <Panel className="p-4">
            <h2 className="mb-1 text-[13px] font-bold text-ink">Details</h2>
            <Row label="Staff ID">{p.staff_no}</Row>
            <Row label="Role">{p.role_name}</Row>
            <Row label="Specialty">{p.specialty}</Row>
            {ac.has_account && <Row label="Status">{p.status === "active" ? "Active" : "Disabled"}</Row>}
            {ac.contact && <Row label="Phone">{p.phone}</Row>}
            {ac.contact && <Row label="Email">{p.email}</Row>}
            {p.joined && <Row label="Account created">{fmtDate(p.joined)}</Row>}
            {p.last_seen !== undefined && <Row label="Last active">{p.last_seen ? fmtStamp(p.last_seen) : "Never"}</Row>}
          </Panel>
        </div>
      )}

      {active === "teaching" && d.teaching && (
        <div className="space-y-4">
          <Panel className="p-4">
            <h2 className="mb-2 text-[13px] font-bold text-ink">Classes and subjects · this year</h2>
            {d.teaching.assignments.length === 0 ? (
              <EmptyState icon={<Layers className="h-5 w-5" />} title="Nothing assigned this year" body="Assign classes and subjects to this teacher from the Teachers page." />
            ) : (
              <div className="grid gap-1.5 sm:grid-cols-2">
                {d.teaching.assignments.map((a, i) => (
                  <div key={i} className="flex items-center justify-between gap-2 rounded-lg border border-mist px-3 py-2">
                    <span className="min-w-0">
                      <span className="block truncate text-[13px] font-bold text-ink">{a.subject_name}</span>
                      <span className="text-[11px] text-soft">{a.students} students</span>
                    </span>
                    <Chip tone="pine">{a.class_name} · {a.section_name}</Chip>
                  </div>
                ))}
              </div>
            )}
          </Panel>
          {byDay.size > 0 && (
            <Panel className="p-4">
              <h2 className="mb-2 text-[13px] font-bold text-ink">Timetable</h2>
              <div className="space-y-2">
                {[...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([day, rows]) => (
                  <div key={day} className="flex flex-wrap items-start gap-2">
                    <span className="w-24 shrink-0 pt-1 text-[12px] font-bold text-ink">{DAYS[day] ?? `Day ${day + 1}`}</span>
                    <div className="flex flex-1 flex-wrap gap-1.5">
                      {rows.map((s, i) => (
                        <span key={i} className="rounded-lg border border-mist bg-paper px-2 py-1 text-[11.5px] text-ink">
                          <b>P{s.period}</b> {s.subject_name} · {s.class_name}-{s.section_name}{s.room ? ` · ${s.room}` : ""}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </Panel>
          )}
          {d.teaching.homework.length > 0 && (
            <Panel className="divide-y divide-mist/70 overflow-hidden">
              <h2 className="px-4 py-3 text-[13px] font-bold text-ink">Recent homework</h2>
              {d.teaching.homework.map((h, i) => (
                <div key={i} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                  <span className="min-w-0 truncate text-[13px] font-semibold text-ink">{h.title}</span>
                  <span className="text-[11.5px] text-soft">{h.subject_name} · {h.class_name}-{h.section_name}{h.due ? ` · due ${fmtDate(h.due)}` : ""}</span>
                </div>
              ))}
            </Panel>
          )}
        </div>
      )}

      {active === "attendance" && att && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            {(["present", "late", "excused", "absent"] as const).map((s) => <Chip key={s} tone={attTone(s)}>{cap(s)}: {att[s]}</Chip>)}
            <span className="text-[11.5px] text-soft">{att.school_days} school days · {fmtDate(att.from)} – {fmtDate(att.to)}</span>
          </div>
          <Panel className="overflow-hidden">
            {att.recent.length === 0 ? (
              <EmptyState icon={<CalendarCheck2 className="h-5 w-5" />} title="No attendance recorded yet" body="Check-ins and manual marks will appear here." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[460px]">
                  <thead className="border-b border-mist bg-paper/60"><tr><th className={thCls()}>Day</th><th className={thCls()}>Status</th><th className={thCls()}>How</th><th className={thCls()}>Checked in</th></tr></thead>
                  <tbody className="divide-y divide-mist/70">
                    {att.recent.map((r) => (
                      <tr key={r.day}>
                        <td className={tdCls()}>{fmtDate(r.day)}</td>
                        <td className={tdCls()}><Chip tone={attTone(r.status)}>{cap(r.status)}</Chip></td>
                        <td className={`${tdCls()} text-soft`}>{r.method ? cap(r.method) : "—"}</td>
                        <td className={`${tdCls()} text-soft`}>{r.checked_in_at ? fmtStamp(r.checked_in_at) : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      )}

      {active === "payroll" && d.payroll && (
        <div className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <Panel className="p-4">
              <h2 className="mb-1 text-[13px] font-bold text-ink">Pay</h2>
              <Row label="Base salary">{d.payroll.base_salary == null ? <Chip tone="gold">Not set</Chip> : money(d.payroll.base_salary)}</Row>
              {d.payroll.items.map((it, i) => <Row key={i} label={`${it.kind === "allowance" ? "+" : "−"} ${it.label}`}>{money(it.amount)}</Row>)}
              {d.payroll.items.length === 0 && <p className="pt-2 text-[12px] text-soft">No recurring allowances or deductions.</p>}
            </Panel>
            <Panel className="p-4">
              <h2 className="mb-1 text-[13px] font-bold text-ink">Bank account</h2>
              {d.payroll.bank ? (
                <>
                  <Row label="Bank">{d.payroll.bank.bank_name}</Row>
                  <Row label="Account holder">{d.payroll.bank.account_holder}</Row>
                  <Row label="Account number"><span className="font-mono">{d.payroll.bank.account_masked}</span></Row>
                </>
              ) : (
                <p className="flex items-center gap-2 pt-2 text-[12.5px] text-soft"><Landmark className="h-4 w-4" /> No bank account on file.</p>
              )}
            </Panel>
          </div>
          <Panel className="overflow-hidden">
            <h2 className="border-b border-mist px-4 py-3 text-[13px] font-bold text-ink">Payslips</h2>
            {d.payroll.payslips.length === 0 ? (
              <EmptyState icon={<Wallet className="h-5 w-5" />} title="No payslips yet" body="They appear once a monthly payroll run includes this person." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px]">
                  <thead className="border-b border-mist bg-paper/60"><tr><th className={thCls()}>Period</th><th className={thCls()}>Basic</th><th className={thCls()}>Allowances</th><th className={thCls()}>Deductions</th><th className={thCls()}>Net</th><th className={thCls()}>Status</th></tr></thead>
                  <tbody className="divide-y divide-mist/70">
                    {d.payroll.payslips.map((s) => (
                      <tr key={s.period}>
                        <td className={`${tdCls()} font-bold`}>{s.period}</td>
                        <td className={tdCls()}>{money(s.base_salary)}</td>
                        <td className={tdCls()}>{money(s.allowances)}</td>
                        <td className={tdCls()}>{money(n(s.deductions) + n(s.extra_deduction))}</td>
                        <td className={`${tdCls()} font-bold`}>{money(s.net)}</td>
                        <td className={tdCls()}><Chip tone={s.status === "paid" ? "pine" : "gold"}>{s.status === "paid" ? (s.paid_at ? `Paid ${fmtDate(s.paid_at.slice(0, 10))}` : "Paid") : "Draft"}</Chip></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      )}

      {active === "library" && d.library && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Chip tone="gold">On loan: {d.library.borrowed_now}</Chip>
            <Chip tone={d.library.overdue ? "rust" : "gray"}>Overdue: {d.library.overdue}</Chip>
            <Chip tone="pine">Returned: {d.library.returned}</Chip>
            {d.library.lost > 0 && <Chip tone="rust">Lost: {d.library.lost}</Chip>}
          </div>
          <Panel className="overflow-hidden">
            {d.library.recent.length === 0 ? (
              <EmptyState icon={<BookOpen className="h-5 w-5" />} title="No library activity" body="Books lent to this person will appear here." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[480px]">
                  <thead className="border-b border-mist bg-paper/60"><tr><th className={thCls()}>Book</th><th className={thCls()}>Borrowed</th><th className={thCls()}>Due</th><th className={thCls()}>Status</th></tr></thead>
                  <tbody className="divide-y divide-mist/70">
                    {d.library.recent.map((b, i) => (
                      <tr key={i}>
                        <td className={`${tdCls()} font-bold`}>{b.title}</td>
                        <td className={`${tdCls()} text-soft`}>{fmtDate(b.created_at.slice(0, 10))}</td>
                        <td className={`${tdCls()} text-soft`}>{b.due_date ? fmtDate(b.due_date) : "—"}</td>
                        <td className={tdCls()}>
                          {b.status === "borrowed" ? <Chip tone={b.overdue ? "rust" : "gold"}>{b.overdue ? "Overdue" : "On loan"}</Chip>
                            : b.status === "returned" ? <Chip tone="pine">{b.returned_at ? `Returned ${fmtDate(b.returned_at.slice(0, 10))}` : "Returned"}</Chip>
                            : <Chip tone="gray">{cap(b.status)}</Chip>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      )}

      {active === "store" && d.store && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Chip tone="steel">Units out: {n(d.store.out_units)}</Chip>
            <Chip tone={d.store.overdue ? "rust" : "gray"}>Overdue: {d.store.overdue}</Chip>
            <Chip tone="gray">Requested: {d.store.pending}</Chip>
          </div>
          <Panel className="overflow-hidden">
            {d.store.recent.length === 0 ? (
              <EmptyState icon={<Package className="h-5 w-5" />} title="No store activity" body="Items borrowed or requested from the store will appear here." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px]">
                  <thead className="border-b border-mist bg-paper/60"><tr><th className={thCls()}>Item</th><th className={thCls()}>Qty</th><th className={thCls()}>Requested</th><th className={thCls()}>Due</th><th className={thCls()}>Status</th></tr></thead>
                  <tbody className="divide-y divide-mist/70">
                    {d.store.recent.map((s, i) => (
                      <tr key={i}>
                        <td className={`${tdCls()} font-bold`}>{s.item_name}</td>
                        <td className={tdCls()}>{s.qty}</td>
                        <td className={`${tdCls()} text-soft`}>{fmtDate(s.requested_at.slice(0, 10))}</td>
                        <td className={`${tdCls()} text-soft`}>{s.due_date ? fmtDate(s.due_date) : "—"}</td>
                        <td className={tdCls()}>
                          {s.status === "issued" && !s.consumed ? <Chip tone={s.overdue ? "rust" : "gold"}>{s.overdue ? "Overdue" : "Out"}</Chip>
                            : s.consumed ? <Chip tone="gray">Used up</Chip>
                            : s.status === "returned" ? <Chip tone="pine">Returned</Chip>
                            : <Chip tone={s.status === "requested" ? "steel" : "gray"}>{cap(s.status)}</Chip>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      )}

      {active === "activity" && d.activity && (
        <Panel className="divide-y divide-mist/70 overflow-hidden">
          {d.activity.length === 0 && <EmptyState icon={<Activity className="h-5 w-5" />} title="No recent activity" body="Actions this person takes in the system will appear here." />}
          {d.activity.map((a, i) => (
            <div key={i} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
              <span className="min-w-0">
                <span className="block text-[13px] font-semibold text-ink">{human(a.action)}</span>
                {a.detail && <span className="block truncate text-[11.5px] text-soft">{a.detail}</span>}
              </span>
              <span className="text-[11.5px] text-soft">{fmtStamp(a.at)}</span>
            </div>
          ))}
        </Panel>
      )}

      {cardOpen && accountId && <StaffIdCardsModal onClose={() => setCardOpen(false)} onlyId={accountId} />}
    </div>
  );
}
