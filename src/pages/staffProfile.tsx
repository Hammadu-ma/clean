import { useState, type ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Activity, BookOpen, CalendarCheck2, CreditCard, Info, Landmark, Layers, Package, UserRound, Wallet } from "lucide-react";
import { Btn, Chip, EmptyState, Panel, SkeletonPanel, Tabs, tdCls, thCls } from "../ui";
import { fmtDate, fmtStamp, useApp } from "../store";
import { hasPermission } from "../rbac";
import { DAYS } from "../data/seed";
import { useStaffProfile, type StaffProfile } from "../lib/api";
import { StaffAvatar, StaffIdCardsModal } from "./staffIdCards";
import { StaffChildrenCard } from "./staffChildren";

const n = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);
const money = (v: unknown) => `${n(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ETB`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const attTone = (s: string) => (s === "present" ? "pine" : s === "late" ? "gold" : s === "excused" ? "steel" : "rust") as "pine" | "gold" | "steel" | "rust";
const human = (action: string) => cap(action.replace(/[._]/g, " "));
const darkChip = "!border-pine-700 !bg-pine-800 !text-mint-200";

/** Label / value, in the same style as the family and student profile cards. */
function Detail({ label, children }: { label: string; children?: ReactNode }) {
  return (
    <div>
      <dt className="text-[10.5px] font-bold uppercase tracking-wider text-soft">{label}</dt>
      <dd className="break-words font-semibold text-ink">{children || "—"}</dd>
    </div>
  );
}

function Card({ title, children, className = "" }: { title: string; children: ReactNode; className?: string }) {
  return (
    <Panel className={`p-5 ${className}`}>
      <h3 className="mb-3 font-display text-[14px] font-bold">{title}</h3>
      {children}
    </Panel>
  );
}

function TablePanel({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <Panel className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-mist px-5 py-3.5">
        <h3 className="font-display text-[15px] font-bold">{title}</h3>
        {aside}
      </div>
      {children}
    </Panel>
  );
}

/** Small figure tile used in strips (same look as the student profile's strip). */
function Tile({ label, value, tone = "pine", sub }: { label: string; value: ReactNode; tone?: "pine" | "rust" | "gold" | "ink"; sub?: string }) {
  const color = tone === "rust" ? "text-rust-700 dark:text-ember-300" : tone === "gold" ? "text-gold-700 dark:text-gold-300" : tone === "ink" ? "text-ink" : "text-pine-800 dark:text-mint-100";
  return (
    <div className="bg-card px-3.5 py-3 sm:px-4">
      <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.12em] text-soft">{label}</p>
      <span className={`font-display text-[20px] font-extrabold sm:text-[24px] ${color}`}>{value}</span>
      {sub && <p className="mt-0.5 truncate text-[11px] text-soft">{sub}</p>}
    </div>
  );
}

/** Staff profiles hold sensitive information: only people with a staff_profile.* permission (Super Admin by
 *  default), or the person themself, can open one. The server re-checks every section. */
export function canOpenStaffProfile(db: Parameters<typeof hasPermission>[0], user: Parameters<typeof hasPermission>[1], targetAccountId?: string | null) {
  if (!user) return false;
  if (targetAccountId && targetAccountId === user.id) return true;
  return ["overview", "attendance", "payroll", "library", "store", "activity"].some((x) => hasPermission(db, user, `staff_profile.${x}`));
}

/** One staff member: a teacher (with or without a login) or any other staff account. The server returns only the
 *  sections this viewer may see (`access`), and only those tabs are shown. */
export function StaffProfilePage() {
  const { key } = useParams();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const { db, currentUser } = useApp();
  const q = useStaffProfile(key);
  const [tab, setTab] = useState("overview");
  const [cardOpen, setCardOpen] = useState(false);

  if (q.isPending) return <div className="mx-auto max-w-6xl"><SkeletonPanel rows={6} /></div>;
  if (q.isError || !q.data) {
    return (
      <div className="mx-auto max-w-6xl">
        <Panel>
          <EmptyState icon={<UserRound className="h-5 w-5" />} title="Staff profile not available" body={q.error instanceof Error ? q.error.message : "This person may not be staff, or your role doesn't include access."} />
          <div className="pb-6 text-center"><Btn variant="soft" onClick={() => nav(-1)}>Go back</Btn></div>
        </Panel>
      </div>
    );
  }
  const d: StaffProfile = q.data;
  const p = d.person;
  const ac = d.access;
  const att = d.attendance;
  const latest = d.payroll?.payslips?.[0];
  const accountId = p.account_id;
  // Opened from the Store page: show just what they borrowed (Store and Library), whatever else this viewer may see.
  const borrowingOnly = params.get("focus") === "borrowing";
  const canCard = !borrowingOnly && !!accountId && (hasPermission(db, currentUser, "users.manage") || currentUser?.id === accountId);

  /* figures shown in the strip under the header: the most useful four this viewer can see */
  const tiles: { label: string; value: ReactNode; tone?: "pine" | "rust" | "gold" | "ink"; sub?: string }[] = [];
  if (d.teaching && !borrowingOnly) {
    tiles.push({ label: "Students taught", value: d.teaching.unique_students });
    tiles.push({ label: "Class-subjects", value: d.teaching.assignments.length, tone: "ink" });
  }
  if (att && !borrowingOnly) tiles.push({ label: "Attendance · 30 days", value: att.pct == null ? "—" : `${att.pct}%`, tone: att.pct != null && att.pct < 80 ? "rust" : "pine", sub: `${att.absent} absent of ${att.school_days} days` });
  if (d.library) tiles.push({ label: "Library books out", value: d.library.borrowed_now, tone: d.library.overdue ? "rust" : "gold", sub: d.library.overdue ? `${d.library.overdue} overdue` : undefined });
  if (d.store) tiles.push({ label: "Store items out", value: n(d.store.out_units), tone: d.store.overdue ? "rust" : "ink", sub: d.store.overdue ? `${d.store.overdue} overdue` : d.store.pending ? `${d.store.pending} requested` : undefined });
  if (d.payroll && !borrowingOnly) tiles.push({ label: "Latest net pay", value: latest ? money(latest.net) : "—", tone: "ink", sub: latest?.period });
  const strip = tiles.slice(0, 4);
  const stripCols = strip.length >= 4 ? "sm:grid-cols-4" : strip.length === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2";

  const tabs = [
    ...(ac.overview ? [{ id: "overview", label: "Overview", icon: <UserRound className="h-3.5 w-3.5" /> }] : []),
    ...(d.teaching ? [{ id: "teaching", label: "Teaching", icon: <Layers className="h-3.5 w-3.5" /> }] : []),
    ...(att ? [{ id: "attendance", label: "Attendance", icon: <CalendarCheck2 className="h-3.5 w-3.5" /> }] : []),
    ...(d.payroll ? [{ id: "payroll", label: "Payroll", icon: <Wallet className="h-3.5 w-3.5" /> }] : []),
    ...(d.library ? [{ id: "library", label: "Library", icon: <BookOpen className="h-3.5 w-3.5" /> }] : []),
    ...(d.store ? [{ id: "store", label: "Store", icon: <Package className="h-3.5 w-3.5" /> }] : []),
    ...(d.activity ? [{ id: "activity", label: "Activity", icon: <Activity className="h-3.5 w-3.5" /> }] : []),
  ];
  const hasMore = tabs.some((t) => t.id !== "store" && t.id !== "library");
  const shownTabs = borrowingOnly ? tabs.filter((t) => t.id === "store" || t.id === "library") : tabs;
  const active = shownTabs.some((t) => t.id === tab) ? tab : shownTabs[0]?.id ?? "";

  /* timetable grid: periods down the side, weekdays across */
  const sched = d.teaching?.schedule ?? [];
  const periods = [...new Set(sched.map((s) => s.period))].sort((a, b) => a - b);
  const cell = (day: number, period: number) => sched.filter((s) => s.day === day && s.period === period);

  return (
    <div className="mx-auto max-w-6xl">
      <Panel className="anim-rise overflow-hidden">
        <div className="relative bg-pine-900 px-4 py-4 sm:px-6 sm:py-5">
          <div className="pointer-events-none absolute -right-10 -top-14 h-44 w-44 rounded-full border-[18px] border-pine-800/70" />
          <div className="flex flex-wrap items-center gap-3 sm:gap-4">
            <span className="rounded-full ring-4 ring-pine-700">
              <StaffAvatar id={accountId ?? p.teacher_id ?? ""} name={p.full_name} role={p.role} photoKey={p.photo_path} size={56} />
            </span>
            <div className="min-w-0">
              <h1 className="font-display text-[21px] font-extrabold leading-tight tracking-tight text-white sm:text-[25px]">{p.full_name}</h1>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {p.staff_no && <Chip className={`${darkChip} font-mono !text-gold-300`}>{p.staff_no}</Chip>}
                <Chip tone="gold">{p.role_name}</Chip>
                {p.specialty && <Chip className={darkChip}>{p.specialty}</Chip>}
                {ac.has_account
                  ? <Chip tone={p.status === "active" ? "pine" : "rust"}>{p.status === "active" ? "Active" : "Disabled"}</Chip>
                  : <Chip className={darkChip}>No login</Chip>}
              </div>
            </div>
            <div className="ml-auto flex gap-2">
              {canCard && <Btn variant="soft" size="sm" onClick={() => setCardOpen(true)}><CreditCard className="h-3.5 w-3.5" />ID card</Btn>}
            </div>
          </div>
        </div>
        {strip.length > 0 && (
          <div className={`grid grid-cols-2 gap-px bg-mist ${stripCols}`}>
            {strip.map((t) => <Tile key={t.label} {...t} />)}
          </div>
        )}
      </Panel>

      {shownTabs.length > 1 && <div className="anim-rise mt-4"><Tabs tabs={shownTabs} active={active} onChange={setTab} /></div>}

      {borrowingOnly && (
        <p className="anim-rise mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-mist bg-paper px-4 py-2.5 text-[12.5px] text-soft">
          <span>Showing only what this person has borrowed from the store and library.</span>
          {hasMore && <Btn size="sm" variant="soft" onClick={() => setParams({})}>Open full profile</Btn>}
        </p>
      )}

      {borrowingOnly && shownTabs.length === 0 && (
        <Panel className="anim-rise mt-4"><EmptyState icon={<Package className="h-5 w-5" />} title="Nothing borrowed to show" body="This teacher has no login, so store and library borrowing isn't recorded for them." /></Panel>
      )}

      {!ac.has_account && !borrowingOnly && (
        <p className="anim-rise mt-4 flex items-start gap-2 rounded-xl border border-gold-200 bg-gold-100/60 px-4 py-3 text-[12.5px] text-ink">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-gold-700 dark:text-gold-300" />
          This teacher has no login yet, so attendance, payroll, library, store and a staff ID aren't tracked. Give them a login from Users &amp; roles to turn these on.
        </p>
      )}

      <div className="anim-rise mt-4 space-y-4">
        {active === "overview" && (
          <div className="grid gap-4 md:grid-cols-3">
            <Card title="Contact">
              <dl className="space-y-2.5 text-[13px]">
                <Detail label="Phone">{ac.overview ? p.phone : "Hidden"}</Detail>
                <Detail label="Email">{ac.overview ? p.email : "Hidden"}</Detail>
              </dl>
            </Card>
            <Card title="Position">
              <dl className="space-y-2.5 text-[13px]">
                <Detail label="Role">{p.role_name}</Detail>
                <Detail label="Staff ID"><span className="font-mono">{p.staff_no}</span></Detail>
                <Detail label="Specialty">{p.specialty}</Detail>
              </dl>
            </Card>
            <Card title="Account">
              {ac.has_account ? (
                <dl className="space-y-2.5 text-[13px]">
                  <Detail label="Status">{p.status === "active" ? "Active" : "Disabled"}</Detail>
                  <Detail label="Created">{p.joined ? fmtDate(p.joined) : ""}</Detail>
                  {p.last_seen !== undefined && <Detail label="Last active">{p.last_seen ? fmtStamp(p.last_seen) : "Never"}</Detail>}
                </dl>
              ) : (
                <p className="text-[12px] text-soft">No login yet. They are on record as a teacher only.</p>
              )}
            </Card>
            {p.account_id && <StaffChildrenCard accountId={p.account_id} />}
          </div>
        )}

        {active === "teaching" && d.teaching && (
          <>
            <TablePanel title="Classes and subjects · this year">
              {d.teaching.assignments.length === 0 ? (
                <EmptyState icon={<Layers className="h-5 w-5" />} title="Nothing assigned this year" body="Assign classes and subjects to this teacher from the Teachers page." />
              ) : (
                <ul className="divide-y divide-mist/70">
                  {d.teaching.assignments.map((a, i) => (
                    <li key={i} className="flex items-center gap-3 px-5 py-3">
                      <span className="h-8 w-1.5 shrink-0 rounded-full" style={{ background: a.subject_color || "#2f6f55" }} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13.5px] font-bold text-ink">{a.subject_name}</p>
                        <p className="text-[11px] text-soft">{a.students} students</p>
                      </div>
                      <Chip tone="pine">{a.class_name} · {a.section_name}</Chip>
                    </li>
                  ))}
                </ul>
              )}
            </TablePanel>
            {periods.length > 0 && (
              <TablePanel title="Weekly timetable">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px]">
                    <thead className="border-b border-mist bg-paper/60">
                      <tr><th className={thCls()}>Period</th>{DAYS.map((dn) => <th key={dn} className={thCls()}>{dn.slice(0, 3)}</th>)}</tr>
                    </thead>
                    <tbody className="divide-y divide-mist/70">
                      {periods.map((pr) => (
                        <tr key={pr}>
                          <td className={`${tdCls()} font-bold`}>{pr}</td>
                          {DAYS.map((_, di) => {
                            const cs = cell(di, pr);
                            return (
                              <td key={di} className={tdCls()}>
                                {cs.length === 0 ? <span className="text-soft/50">—</span> : cs.map((c, i) => (
                                  <span key={i} className="block text-[12px] leading-snug">
                                    <b className="text-ink">{c.subject_name}</b>
                                    <span className="block text-[11px] text-soft">{c.class_name}-{c.section_name}{c.room ? ` · ${c.room}` : ""}</span>
                                  </span>
                                ))}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </TablePanel>
            )}
            {d.teaching.homework.length > 0 && (
              <TablePanel title="Recent homework">
                <ul className="divide-y divide-mist/70">
                  {d.teaching.homework.map((h, i) => (
                    <li key={i} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
                      <span className="min-w-0 truncate text-[13.5px] font-bold text-ink">{h.title}</span>
                      <span className="flex items-center gap-1.5">
                        <Chip tone="gray">{h.subject_name} · {h.class_name}-{h.section_name}</Chip>
                        {h.due && <Chip tone="gold">Due {fmtDate(h.due)}</Chip>}
                      </span>
                    </li>
                  ))}
                </ul>
              </TablePanel>
            )}
          </>
        )}

        {active === "attendance" && att && (
          <TablePanel title="Recent attendance" aside={<span className="text-[11.5px] text-soft">{att.school_days} school days · {fmtDate(att.from)} – {fmtDate(att.to)}</span>}>
            <div className="grid grid-cols-2 gap-px border-b border-mist bg-mist sm:grid-cols-4">
              <Tile label="Present" value={att.present} />
              <Tile label="Late" value={att.late} tone="gold" />
              <Tile label="Excused" value={att.excused} tone="ink" />
              <Tile label="Absent" value={att.absent} tone={att.absent ? "rust" : "ink"} />
            </div>
            {att.recent.length === 0 ? (
              <EmptyState icon={<CalendarCheck2 className="h-5 w-5" />} title="No attendance recorded yet" body="Check-ins and manual marks will appear here." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[460px]">
                  <thead className="border-b border-mist bg-paper/60"><tr><th className={thCls()}>Day</th><th className={thCls()}>Status</th><th className={thCls()}>How</th><th className={thCls()}>Checked in</th></tr></thead>
                  <tbody className="divide-y divide-mist/70">
                    {att.recent.map((r) => (
                      <tr key={r.day}>
                        <td className={`${tdCls()} font-bold`}>{fmtDate(r.day)}</td>
                        <td className={tdCls()}><Chip tone={attTone(r.status)}>{cap(r.status)}</Chip></td>
                        <td className={`${tdCls()} text-soft`}>{r.method ? cap(r.method) : "—"}</td>
                        <td className={`${tdCls()} text-soft`}>{r.checked_in_at ? fmtStamp(r.checked_in_at) : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </TablePanel>
        )}

        {active === "payroll" && d.payroll && (
          <>
            <div className="grid gap-4 md:grid-cols-2">
              <Card title="Pay">
                <dl className="space-y-2.5 text-[13px]">
                  <Detail label="Base salary">{d.payroll.base_salary == null ? <Chip tone="gold">Not set</Chip> : money(d.payroll.base_salary)}</Detail>
                  {d.payroll.items.map((it, i) => <Detail key={i} label={`${it.kind === "allowance" ? "Allowance" : "Deduction"} · ${it.label}`}>{`${it.kind === "allowance" ? "+" : "−"} ${money(it.amount)}`}</Detail>)}
                </dl>
                {d.payroll.items.length === 0 && <p className="mt-2.5 text-[12px] text-soft">No recurring allowances or deductions.</p>}
              </Card>
              <Card title="Bank account">
                {d.payroll.bank ? (
                  <dl className="space-y-2.5 text-[13px]">
                    <Detail label="Bank">{d.payroll.bank.bank_name}</Detail>
                    <Detail label="Account holder">{d.payroll.bank.account_holder}</Detail>
                    <Detail label="Account number"><span className="font-mono">{d.payroll.bank.account_masked}</span></Detail>
                  </dl>
                ) : (
                  <p className="flex items-center gap-2 text-[12.5px] text-soft"><Landmark className="h-4 w-4" /> No bank account on file.</p>
                )}
              </Card>
            </div>
            <TablePanel title="Payslips">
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
                          <td className={`${tdCls()} font-bold text-pine-800 dark:text-mint-100`}>{money(s.net)}</td>
                          <td className={tdCls()}><Chip tone={s.status === "paid" ? "pine" : "gold"}>{s.status === "paid" ? (s.paid_at ? `Paid ${fmtDate(s.paid_at.slice(0, 10))}` : "Paid") : "Draft"}</Chip></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </TablePanel>
          </>
        )}

        {active === "library" && d.library && (
          <TablePanel title="Library">
            <div className="grid grid-cols-2 gap-px border-b border-mist bg-mist sm:grid-cols-4">
              <Tile label="On loan" value={d.library.borrowed_now} tone="gold" />
              <Tile label="Overdue" value={d.library.overdue} tone={d.library.overdue ? "rust" : "ink"} />
              <Tile label="Returned" value={d.library.returned} />
              <Tile label="Lost" value={d.library.lost} tone={d.library.lost ? "rust" : "ink"} />
            </div>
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
          </TablePanel>
        )}

        {active === "store" && d.store && (
          <TablePanel title="Store">
            <div className="grid grid-cols-3 gap-px border-b border-mist bg-mist">
              <Tile label="Units out" value={n(d.store.out_units)} tone="ink" />
              <Tile label="Overdue" value={d.store.overdue} tone={d.store.overdue ? "rust" : "ink"} />
              <Tile label="Requested" value={d.store.pending} tone="gold" />
            </div>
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
          </TablePanel>
        )}

        {active === "activity" && d.activity && (
          <TablePanel title="Recent activity">
            {d.activity.length === 0 ? (
              <EmptyState icon={<Activity className="h-5 w-5" />} title="No recent activity" body="Actions this person takes in the system will appear here." />
            ) : (
              <ul className="divide-y divide-mist/70">
                {d.activity.map((a, i) => (
                  <li key={i} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
                    <span className="min-w-0">
                      <span className="block text-[13.5px] font-bold text-ink">{human(a.action)}</span>
                      {a.detail && <span className="block truncate text-[11.5px] text-soft">{a.detail}</span>}
                    </span>
                    <Chip tone="gray">{fmtStamp(a.at)}</Chip>
                  </li>
                ))}
              </ul>
            )}
          </TablePanel>
        )}
      </div>

      {cardOpen && accountId && <StaffIdCardsModal onClose={() => setCardOpen(false)} onlyId={accountId} />}
    </div>
  );
}
