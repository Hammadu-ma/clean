import { useCallback, useEffect, useState } from "react";
import { Check, ClipboardList, Search, X } from "lucide-react";
import { fmtDate, useApp } from "../store";
import { hasPermission } from "../rbac";
import { callRpc } from "../lib/http";
import { Btn, EmptyState, Field, Modal, PageHead, Panel, Select, Tabs, TextArea, TextInput } from "../ui";
import { AccessDenied } from "./Auth";

interface Application {
  id: string; ref_no: string; status: "pending" | "approved" | "rejected";
  first_name: string; middle_name: string | null; last_name: string; gender: string; dob: string;
  phone: string | null; email: string | null; address: string | null;
  guardian_name: string; guardian_relation: string | null; guardian_phone: string; guardian_address: string | null;
  mother_name: string | null; previous_school: string | null;
  applying_class_id: string | null; class_name: string | null; note: string | null;
  reject_reason: string | null; student_id: string | null; reg_no?: string | null; created_at: string;
}
interface Listing { counts: Record<string, number>; rows: Application[] }

const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");
const fullName = (a: Application) => [a.first_name, a.middle_name, a.last_name].filter(Boolean).join(" ");
const TONE: Record<string, string> = {
  pending: "bg-gold-100 text-gold-700", approved: "bg-pine-100 text-pine-800", rejected: "bg-red-50 text-red-700",
};

export function ApplicationsPage() {
  const { db, currentUser, yearId, toast, reconnect } = useApp();
  const allowed = hasPermission(db, currentUser, "admissions.manage");
  const [tab, setTab] = useState("pending");
  const [search, setSearch] = useState("");
  const [data, setData] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<Application | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await callRpc<Listing>("list_applications", { p_status: tab === "all" ? null : tab, p_search: search.trim() || null, p_limit: 100 }, { unique: true }));
    } catch (e) { toast(errMsg(e), "warn"); } finally { setLoading(false); }
  }, [tab, search, toast]);

  useEffect(() => {
    if (!allowed) return;
    const t = setTimeout(() => { void load(); }, search ? 300 : 0);
    return () => clearTimeout(t);
  }, [allowed, load, search]);

  if (!allowed) return <AccessDenied required="admissions.manage permission" />;

  const c = data?.counts ?? {};
  return (
    <div>
      <PageHead kicker="People" title="Applications" sub="Public admission applications waiting for review." />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Tabs
          active={tab}
          onChange={setTab}
          tabs={[
            { id: "pending", label: `Pending${c.pending ? ` (${c.pending})` : ""}` },
            { id: "approved", label: `Approved${c.approved ? ` (${c.approved})` : ""}` },
            { id: "rejected", label: `Rejected${c.rejected ? ` (${c.rejected})` : ""}` },
            { id: "all", label: "All" },
          ]}
        />
        <div className="relative ml-auto w-full sm:w-72">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
          <TextInput className="pl-8" placeholder="Search name, reference or phone" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>

      <Panel>
        {loading && !data ? (
          <div className="p-8 text-center text-soft">Loading…</div>
        ) : !data?.rows.length ? (
          <EmptyState icon={<ClipboardList className="h-8 w-8" />} title="No applications" body="New applications from the public form appear here." />
        ) : (
          <ul className="divide-y divide-mist">
            {data.rows.map((a) => (
              <li key={a.id}>
                <button type="button" onClick={() => setOpen(a)} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-paper">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-semibold text-ink">{fullName(a)}</span>
                    <span className="block text-[12px] text-soft">{a.ref_no} · {a.class_name || "No class chosen"} · {a.guardian_name} · {a.guardian_phone}</span>
                  </span>
                  <span className="text-[12px] text-soft">{fmtDate(a.created_at)}</span>
                  <span className={`rounded-full px-2.5 py-0.5 text-[11.5px] font-bold capitalize ${TONE[a.status]}`}>{a.status}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {open && (
        <ReviewModal
          app={open}
          yearId={yearId}
          onClose={() => setOpen(null)}
          onDone={async (msg) => { toast(msg, "ok"); setOpen(null); await Promise.all([load(), reconnect()]); }}
          onError={(e) => toast(errMsg(e), "warn")}
        />
      )}
    </div>
  );
}

function ReviewModal({ app, yearId, onClose, onDone, onError }: {
  app: Application; yearId: string | null; onClose: () => void; onDone: (msg: string) => Promise<void>; onError: (e: unknown) => void;
}) {
  const { db } = useApp();
  const [classId, setClassId] = useState(app.applying_class_id ?? "");
  const [sectionId, setSectionId] = useState("");
  const [reason, setReason] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const sections = db.classes.find((c) => c.id === classId)?.sections ?? [];
  const pending = app.status === "pending";

  const run = async (decision: "approve" | "reject") => {
    setBusy(true);
    try {
      const res = await callRpc<{ regNo?: string }>("review_application", {
        p_id: app.id, p_decision: decision,
        p_reason: decision === "reject" ? reason.trim() : null,
        p_class_id: decision === "approve" ? classId : null,
        p_section_id: decision === "approve" ? sectionId : null,
        p_year_id: yearId,
      }, { unique: true });
      await onDone(decision === "approve" ? `${fullName(app)} registered${res?.regNo ? ` with student ID ${res.regNo}` : " as a student"}.` : "Application rejected.");
    } catch (e) { onError(e); } finally { setBusy(false); }
  };

  const rows: [string, string | null][] = [
    ["Reference", app.ref_no], ["Gender", app.gender], ["Date of birth", app.dob ? fmtDate(app.dob.slice(0, 10)) : app.dob], ["Previous school", app.previous_school],
    ["Guardian", `${app.guardian_name}${app.guardian_relation ? ` (${app.guardian_relation})` : ""}`], ["Guardian phone", app.guardian_phone],
    ["Mother", app.mother_name], ["Email", app.email], ["Address", app.address], ["Applied for", app.class_name], ["Note", app.note],
  ];

  return (
    <Modal
      title={fullName(app)}
      kicker="Application"
      onClose={onClose}
      wide
      footer={pending ? (
        rejecting ? (
          <>
            <Btn variant="outline" onClick={() => setRejecting(false)} disabled={busy}>Back</Btn>
            <Btn variant="danger" onClick={() => run("reject")} busy={busy} disabled={!reason.trim()}><X className="h-4 w-4" /> Confirm reject</Btn>
          </>
        ) : (
          <>
            <Btn variant="outline" onClick={() => setRejecting(true)} disabled={busy}>Reject</Btn>
            <Btn variant="solid" onClick={() => run("approve")} busy={busy} disabled={!classId || !sectionId}><Check className="h-4 w-4" /> Approve &amp; register</Btn>
          </>
        )
      ) : undefined}
    >
      <dl className="divide-y divide-mist text-[13.5px]">
        {rows.filter(([, v]) => v).map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 py-1.5"><dt className="text-soft">{k}</dt><dd className="text-right font-semibold">{v}</dd></div>
        ))}
      </dl>

      {!pending && (
        <p className="mt-4 text-[13px] text-soft">
          {app.status === "approved" ? `Registered as student ${app.reg_no ?? app.student_id}.` : `Rejected: ${app.reject_reason ?? ""}`}
        </p>
      )}

      {pending && !rejecting && (
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <Field label="Class" required>
            <Select value={classId} onChange={(e) => { setClassId(e.target.value); setSectionId(""); }}>
              <option value="">Select…</option>
              {db.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="Section" required>
            <Select value={sectionId} onChange={(e) => setSectionId(e.target.value)} disabled={!classId}>
              <option value="">Select…</option>
              {sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
        </div>
      )}

      {pending && rejecting && (
        <Field label="Reason (shown to the applicant)" required className="mt-5">
          <TextArea rows={3} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
        </Field>
      )}
    </Modal>
  );
}
