import { useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, BookOpen, CalendarCheck2, CreditCard, Eye, EyeOff, Landmark, Layers, Laptop, Package, UserRound, Wallet } from "lucide-react";
import { Btn, Chip, EmptyState, Panel, SkeletonRows, Stat, Tabs, tdCls, thCls } from "../ui";
import { fmtDate, fmtStamp, useApp } from "../store";
import { hasPermission } from "../rbac";
import { useStaffProfile, type StaffProfile } from "../lib/api";
import { StaffAvatar, StaffIdCardsModal } from "./staffIdCards";

const n = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);
const money = (v: unknown) => `${n(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ETB`;
const attTone = (s: string) => (s === "present" ? "pine" : s === "late" ? "gold" : s === "excused" ? "steel" : "rust") as "pine" | "gold" | "steel" | "rust";
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-mist/70 py-2 last:border-0">
      <span className="text-[12px] font-semibold text-soft">{label}</span>
      <span className="min-w-0 break-words text-right text-[13px] font-semibold text-ink">{children || "—"}</span>
    </div>
  );
}

/** One staff account (administrator, teacher, other staff role) with everything the school keeps about them.
 *  The server only sends the sections the viewer is allowed to see, and only those tabs are shown. */
export function StaffProfilePage() {
  const { id } = useParams();
  const nav = useNavigate();
  const { db, currentUser } = useApp();
  const q = useStaffProfile(id);
  const [tab, setTab] = useState("overview");
  const [cardOpen, setCardOpen] = useState(false);
  const [showAcct, setShowAcct] = useState(false);

  if (q.isPending) return <div className="mx-auto max-w-5xl p-3"><SkeletonRows rows={6} /></div>;
  if (q.isError || !q.data) {
    return (
      <div className="mx-auto max-w-3xl">
        <Btn variant="ghost" onClick={() => nav(-1)}><ArrowLeft className="h-4 w-4" /> Back</Btn>
        <EmptyState icon={<UserRound className="h-5 w-5" />} title="Staff profile not available" body="This account may not be staff, or your role doesn't include access to it." />
      </div>
    );
  }
  const d: StaffProfile = q.data;
  const o = d.overview;
  const openLoans = (d.library ?? []).filter((b) => b.open);
  const openItems = (d.store ?? []).filter((s) => s.open);
  const activeDevices = (d.devices ?? []).filter((x) => x.active).length;
  const att = d.attendance?.counts ?? {};
  const latest = d.payroll?.payslips?.[0];

  const tabs = [
    { id: "overview", label: "Overview", icon: <UserRound className="h-3.5 w-3.5" /> },
    ...(o.teacher_id || d.teaching.assignments.length ? [{ id: "teaching", label: "Teaching", icon: <Layers className="h-3.5 w-3.5" /> }] : []),
    ...(d.attendance ? [{ id: "attendance", label: "Attendance", icon: <CalendarCheck2 className="h-3.5 w-3.5" /> }] : []),
    ...(d.payroll ? [{ id: "payroll", label: "Payroll", icon: <Wallet className="h-3.5 w-3.5" /> }] : []),
    ...(d.library ? [{ id: "library", label: "Library", icon: <BookOpen className="h-3.5 w-3.5" /> }] : []),
    ...(d.store ? [{ id: "store", label: "Store", icon: <Package className="h-3.5 w-3.5" /> }] : []),
    ...(d.devices ? [{ id: "devices", label: "Devices", icon: <Laptop className="h-3.5 w-3.5" /> }] : []),
  ];
  const active = tabs.some((t) => t.id === tab) ? tab : "overview";

  const acct = d.payroll?.bank?.account_number ?? "";
  const maskedAcct = acct.length > 4 ? `${"•".repeat(acct.length - 4)}${acct.slice(-4)}` : acct;

  return (
    <div className="mx-auto max-w-5xl">
      <Btn variant="ghost" size="sm" onClick={() => nav(-1)} className="mb-3"><ArrowLeft className="h-4 w-4" /> Back</Btn>

      <Panel className="anim-rise mb-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-4">
          <StaffAvatar id={o.id} name={o.full_name} role={o.role} photoKey={o.photo_path} size={72} />
          <div className="min-w-0 flex-1">
            <h1 className="break-words font-display text-[22px] font-extrabold leading-tight tracking-tight text-ink">{o.full_name}</h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {o.staff_no && <Chip tone="dark" className="font-mono">{o.staff_no}</Chip>}
              <Chip tone="pine">{o.role_name}</Chip>
              <Chip tone={o.status === "active" ? "pine" : "rust"}>{o.status === "active" ? "Active" : "Disabled"}</Chip>
              {o.specialty && <Chip tone="gray">{o.specialty}</Chip>}
            </div>
            <p className="mt-1.5 break-words text-[12.5px] text-soft">{[o.phone, o.email].filter(Boolean).join(" · ") || "No contact details"}</p>
          </div>
          {(hasPermission(db, currentUser, "users.manage") || currentUser?.id === o.id) && (
            <Btn variant="soft" onClick={() => setCardOpen(true)}><CreditCard className="h-4 w-4" /> ID card</Btn>
          )}
        </div>
      </Panel>

      <div className="mb-4"><Tabs tabs={tabs} active={active} onChange={setTab} /></div>

      {active === "overview" && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {d.attendance && <Stat label="Present (60 days)" value={n(att.present) + n(att.late)} sub={`${n(att.absent)} absent`} icon={<CalendarCheck2 className="h-4.5 w-4.5" />} onClick={() => setTab("attendance")} />}
            {d.library && <Stat label="Library books out" value={openLoans.length} icon={<BookOpen className="h-4.5 w-4.5" />} tone="gold" onClick={() => setTab("library")} />}
            {d.store && <Stat label="Store items out" value={openItems.length} icon={<Package className="h-4.5 w-4.5" />} tone="steel" onClick={() => setTab("store")} />}
            {d.payroll && <Stat label="Latest net pay" value={latest ? money(latest.net) : "—"} sub={latest?.period} icon={<Wallet className="h-4.5 w-4.5" />} tone="pine" onClick={() => setTab("payroll")} />}
            {d.devices && !d.payroll && <Stat label="Signed-in devices" value={activeDevices} icon={<Laptop className="h-4.5 w-4.5" />} tone="steel" onClick={() => setTab("devices")} />}
          </div>
          <Panel className="p-4">
            <h2 className="mb-1 text-[13px] font-bold text-ink">Account</h2>
            <Row label="Username">{o.username}</Row>
            <Row label="Staff ID">{o.staff_no}</Row>
            <Row label="Role">{o.role_name}</Row>
            <Row label="Status">{o.status === "active" ? "Active" : "Disabled"}</Row>
            <Row label="Phone">{o.phone}</Row>
            <Row label="Email">{o.email}</Row>
            <Row label="Account created">{fmtDate(o.created_at)}</Row>
            {o.last_active !== undefined && <Row label="Last active">{o.last_active ? fmtStamp(o.last_active) : "Never"}</Row>}
          </Panel>
        </div>
      )}

      {active === "teaching" && (
        <Panel className="p-4">
          <h2 className="mb-2 text-[13px] font-bold text-ink">Classes and subjects{d.teaching.year ? ` · ${d.teaching.year}` : ""}</h2>
          {d.teaching.assignments.length === 0 ? (
            <EmptyState icon={<Layers className="h-5 w-5" />} title="Nothing assigned this year" body="Assign classes and subjects to this teacher from the Teachers page." />
          ) : (
            <div className="grid gap-1.5 sm:grid-cols-2">
              {d.teaching.assignments.map((a, i) => (
                <div key={i} className="flex items-center justify-between gap-2 rounded-lg border border-mist px-3 py-2">
                  <span className="text-[13px] font-bold text-ink">{a.subject}</span>
                  <Chip tone="pine">{a.class} · {a.section}</Chip>
                </div>
              ))}
            </div>
          )}
        </Panel>
      )}

      {active === "attendance" && d.attendance && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {(["present", "late", "excused", "absent"] as const).map((s) => <Chip key={s} tone={attTone(s)}>{cap(s)}: {n(att[s])}</Chip>)}
            <span className="self-center text-[11.5px] text-soft">last 60 days</span>
          </div>
          <Panel className="overflow-hidden">
            {d.attendance.recent.length === 0 ? (
              <EmptyState icon={<CalendarCheck2 className="h-5 w-5" />} title="No attendance recorded yet" body="Check-ins and manual marks will appear here." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[460px]">
                  <thead className="border-b border-mist bg-paper/60"><tr><th className={thCls()}>Day</th><th className={thCls()}>Status</th><th className={thCls()}>How</th><th className={thCls()}>Checked in</th></tr></thead>
                  <tbody className="divide-y divide-mist/70">
                    {d.attendance.recent.map((r) => (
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
          {d.can.manage_payroll && (
            <div className="grid gap-4 md:grid-cols-2">
              <Panel className="p-4">
                <h2 className="mb-1 text-[13px] font-bold text-ink">Pay</h2>
                <Row label="Base salary">{d.payroll.base_salary == null ? <Chip tone="gold">Not set</Chip> : money(d.payroll.base_salary)}</Row>
                {(d.payroll.items ?? []).map((it, i) => (
                  <Row key={i} label={`${it.kind === "allowance" ? "+" : "−"} ${it.label}`}>{money(it.amount)}</Row>
                ))}
                {(d.payroll.items ?? []).length === 0 && <p className="pt-2 text-[12px] text-soft">No recurring allowances or deductions.</p>}
              </Panel>
              <Panel className="p-4">
                <div className="mb-1 flex items-center justify-between">
                  <h2 className="text-[13px] font-bold text-ink">Bank account</h2>
                  {acct && <button type="button" onClick={() => setShowAcct((v) => !v)} className="flex cursor-pointer items-center gap-1 text-[11.5px] font-semibold text-pine-700">{showAcct ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}{showAcct ? "Hide" : "Show"}</button>}
                </div>
                {d.payroll.bank ? (
                  <>
                    <Row label="Bank">{d.payroll.bank.bank_name}</Row>
                    <Row label="Account holder">{d.payroll.bank.account_holder}</Row>
                    <Row label="Account number"><span className="font-mono">{showAcct ? acct : maskedAcct}</span></Row>
                  </>
                ) : (
                  <p className="flex items-center gap-2 pt-2 text-[12.5px] text-soft"><Landmark className="h-4 w-4" /> No bank account on file.</p>
                )}
              </Panel>
            </div>
          )}
          <Panel className="overflow-hidden">
            <h2 className="border-b border-mist px-4 py-3 text-[13px] font-bold text-ink">{d.can.manage_payroll ? "Payslips" : "My payslips"}</h2>
            {d.payroll.payslips.length === 0 ? (
              <EmptyState icon={<Wallet className="h-5 w-5" />} title="No payslips yet" body={d.can.manage_payroll ? "They appear once a monthly payroll run includes this person." : "Paid payslips appear here."} />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px]">
                  <thead className="border-b border-mist bg-paper/60"><tr><th className={thCls()}>Period</th><th className={thCls()}>Basic</th><th className={thCls()}>Allowances</th><th className={thCls()}>Deductions</th><th className={thCls()}>Net</th><th className={thCls()}>Status</th></tr></thead>
                  <tbody className="divide-y divide-mist/70">
                    {d.payroll.payslips.map((p) => (
                      <tr key={p.period}>
                        <td className={`${tdCls()} font-bold`}>{p.period}</td>
                        <td className={tdCls()}>{money(p.base_salary)}</td>
                        <td className={tdCls()}>{money(p.allowances)}</td>
                        <td className={tdCls()}>{money(n(p.deductions) + n(p.extra_deduction))}</td>
                        <td className={`${tdCls()} font-bold`}>{money(p.net)}</td>
                        <td className={tdCls()}><Chip tone={p.status === "paid" ? "pine" : "gold"}>{p.status === "paid" ? (p.paid_at ? `Paid ${fmtDate(p.paid_at.slice(0, 10))}` : "Paid") : "Draft"}</Chip></td>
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
        <Panel className="overflow-hidden">
          {d.library.length === 0 ? (
            <EmptyState icon={<BookOpen className="h-5 w-5" />} title="No library activity" body="Books lent to this person will appear here." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px]">
                <thead className="border-b border-mist bg-paper/60"><tr><th className={thCls()}>Book</th><th className={thCls()}>Borrowed</th><th className={thCls()}>Due</th><th className={thCls()}>Status</th></tr></thead>
                <tbody className="divide-y divide-mist/70">
                  {d.library.map((b, i) => {
                    const overdue = b.open && !!b.due_date && b.due_date < new Date().toISOString().slice(0, 10);
                    return (
                      <tr key={i}>
                        <td className={tdCls()}><span className="block font-bold text-ink">{b.title}</span>{b.author && <span className="text-[11px] text-soft">{b.author}</span>}</td>
                        <td className={`${tdCls()} text-soft`}>{b.borrowed_at ? fmtDate(b.borrowed_at.slice(0, 10)) : "—"}</td>
                        <td className={`${tdCls()} text-soft`}>{b.due_date ? fmtDate(b.due_date) : "—"}</td>
                        <td className={tdCls()}>{b.open ? <Chip tone={overdue ? "rust" : "gold"}>{overdue ? "Overdue" : "On loan"}</Chip> : <Chip tone="gray">{b.returned_at ? `Returned ${fmtDate(b.returned_at.slice(0, 10))}` : cap(b.status)}</Chip>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {active === "store" && d.store && (
        <Panel className="overflow-hidden">
          {d.store.length === 0 ? (
            <EmptyState icon={<Package className="h-5 w-5" />} title="No store activity" body="Items borrowed or requested from the store will appear here." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px]">
                <thead className="border-b border-mist bg-paper/60"><tr><th className={thCls()}>Item</th><th className={thCls()}>Qty</th><th className={thCls()}>Purpose</th><th className={thCls()}>Due</th><th className={thCls()}>Status</th></tr></thead>
                <tbody className="divide-y divide-mist/70">
                  {d.store.map((s, i) => {
                    const overdue = s.open && !!s.due_date && s.due_date < new Date().toISOString().slice(0, 10);
                    return (
                      <tr key={i}>
                        <td className={`${tdCls()} font-bold`}>{s.item}</td>
                        <td className={tdCls()}>{s.qty}</td>
                        <td className={`${tdCls()} text-soft`}>{s.purpose || "—"}</td>
                        <td className={`${tdCls()} text-soft`}>{s.due_date ? fmtDate(s.due_date) : "—"}</td>
                        <td className={tdCls()}>
                          {s.open ? <Chip tone={overdue ? "rust" : "gold"}>{overdue ? "Overdue" : "Out"}</Chip>
                            : s.consumed ? <Chip tone="gray">Used up</Chip>
                            : s.status === "returned" ? <Chip tone="pine">Returned</Chip>
                            : <Chip tone={s.status === "requested" ? "steel" : "gray"}>{cap(s.status)}</Chip>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {active === "devices" && d.devices && (
        <Panel className="divide-y divide-mist/70 overflow-hidden">
          {d.devices.length === 0 && <EmptyState icon={<Laptop className="h-5 w-5" />} title="No devices yet" body="Devices appear after this person signs in." />}
          {d.devices.map((x, i) => (
            <div key={i} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-[13px] font-bold text-ink">{x.device_name || "Unknown device"}</p>
                <p className="truncate text-[11.5px] text-soft">{[x.os, x.browser, [x.city, x.country].filter(Boolean).join(", ")].filter(Boolean).join(" · ")}</p>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[11.5px] text-soft">{fmtStamp(x.last_active_at)}</span>
                <Chip tone={x.active ? "pine" : "gray"}>{x.active ? "Signed in" : "Ended"}</Chip>
              </div>
            </div>
          ))}
        </Panel>
      )}

      {cardOpen && <StaffIdCardsModal onClose={() => setCardOpen(false)} onlyId={o.id} />}
    </div>
  );
}
