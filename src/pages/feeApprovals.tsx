import { useState } from "react";
import { Check, Clock, X } from "lucide-react";
import { Btn, Chip, Panel } from "../ui";
import { useApp, fmtDate } from "../store";
import { hasPermission } from "../rbac";
import { useFeeRequestActions, useFeeRequests } from "../lib/feeRequests";

/** Fees added without approval rights wait here. Approvers approve/reject; others see their own pending ones. */
export function FeeApprovalsCard() {
  const { db, currentUser, toast } = useApp();
  const canApprove = hasPermission(db, currentUser, "fees.approve");
  const q = useFeeRequests("pending", hasPermission(db, currentUser, "fees.manage") || canApprove);
  const actions = useFeeRequestActions();
  const [busy, setBusy] = useState<string | null>(null);
  const rows = q.data ?? [];
  if (rows.length === 0) return null;

  const act = async (id: string, decision: "approve" | "reject") => {
    setBusy(id);
    try {
      await actions.review(id, decision);
      toast(decision === "approve" ? "Fee approved and added." : "Fee rejected.", decision === "approve" ? "ok" : undefined);
    } catch (e) { toast(e instanceof Error ? e.message : "Couldn't update the request.", "warn"); }
    finally { setBusy(null); }
  };

  return (
    <Panel className="anim-rise mb-4 p-4">
      <div className="mb-2 flex items-center gap-2 text-[13px] font-semibold text-ink"><Clock className="h-4 w-4 text-gold-600" /> Fees waiting for approval <Chip tone="gold">{rows.length}</Chip></div>
      <ul className="divide-y divide-mist">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0">
              <p className="truncate text-[13px] font-medium text-ink">{r.summary}{r.kind === "bulk" && <span className="ml-2 text-[11px] text-soft">bulk</span>}</p>
              <p className="text-[11.5px] text-soft">Added by {r.requestedBy ?? "—"} · {fmtDate(r.requestedAt.slice(0, 10))}{!canApprove && " · not billed until approved"}</p>
            </div>
            {canApprove && (
              <div className="flex gap-2">
                <Btn variant="soft" disabled={busy === r.id} onClick={() => void act(r.id, "reject")}><X className="h-4 w-4" /> Reject</Btn>
                <Btn variant="solid" busy={busy === r.id} onClick={() => void act(r.id, "approve")}><Check className="h-4 w-4" /> Approve</Btn>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
