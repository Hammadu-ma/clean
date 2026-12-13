import { useQuery, useQueryClient } from "@tanstack/react-query";
import { callRpc, callWrite } from "./http";

/** Fees added by someone without "Approve added fees" wait here until approved (migration 0195). */
export interface FeeRequest {
  id: string; kind: "single" | "bulk"; summary: string; status: "pending" | "approved" | "rejected"; note: string | null;
  requestedAt: string; decidedAt: string | null; requestedBy: string | null; decidedBy: string | null; mine: boolean;
}

/** True when the server kept the fee as a pending request instead of creating it. */
export const isPendingFee = (r: unknown): boolean => Boolean((r as { pending?: boolean } | null)?.pending);

export function useFeeRequests(status: "pending" | "approved" | "rejected" | null = "pending", enabled = true) {
  return useQuery({
    queryKey: ["fee-requests", status ?? "all"], enabled, staleTime: 5_000,
    queryFn: () => callRpc<FeeRequest[]>("list_fee_requests", { p_status: status }),
  });
}

export function useFeeRequestActions() {
  const qc = useQueryClient();
  return {
    review: async (id: string, decision: "approve" | "reject", note?: string) => {
      const r = await callWrite("review_fee_request", { p_id: id, p_decision: decision, p_note: note ?? null });
      void qc.invalidateQueries({ predicate: (q) => /fee/i.test(String(q.queryKey[0])) });
      return r;
    },
    refresh: () => { void qc.invalidateQueries({ queryKey: ["fee-requests"] }); },
  };
}
