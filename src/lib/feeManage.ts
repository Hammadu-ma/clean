import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { callRpc, callWrite } from "./http";

/** Fee editing, batch removal and the billing whitelist (migration 0098). */

export interface FeeGroup {
  label: string; amount: number; dueDate: string | null; dueFrom: string | null; penaltyPerDay: number;
  students: number; withPayments: number; billed: number; collected: number;
}
export interface FeeGroupStudent { feeItemId: string; studentId: string; name: string; amount: number; paid: number }
export interface WhitelistRow { id: string; studentId: string; name: string; yearId: string | null; reason: string | null; createdAt: string }

const rpc = <T,>(fn: string, args: Record<string, unknown> = {}) => callRpc<T>(fn, args);
const write = <T,>(fn: string, args: Record<string, unknown> = {}) => callWrite<T>(fn, args);

export function useFeeGroups(yearId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: ["fee-groups", yearId ?? ""], enabled: enabled && Boolean(yearId), staleTime: 10_000,
    queryFn: () => rpc<FeeGroup[]>("list_fee_groups", { p_year_id: yearId }),
  });
}

export function useFeeGroupStudents(yearId: string | null | undefined, g: FeeGroup | null) {
  return useQuery({
    queryKey: ["fee-group-students", yearId ?? "", g?.label ?? "", g?.amount ?? 0, g?.dueDate ?? "", g?.dueFrom ?? "", g?.penaltyPerDay ?? 0],
    enabled: Boolean(yearId && g), staleTime: 5_000,
    queryFn: () => rpc<FeeGroupStudent[]>("list_fee_group_students", { p_year_id: yearId, p_label: g!.label, p_amount: g!.amount, p_due_date: g!.dueDate, p_due_from: g!.dueFrom, p_penalty_per_day: g!.penaltyPerDay }),
  });
}

export function useFeeWhitelist(search: string, page: number, pageSize = 50) {
  const q = useQuery({
    queryKey: ["fee-whitelist", search, page, pageSize], staleTime: 5_000, placeholderData: keepPreviousData,
    queryFn: () => rpc<{ total: number; rows: WhitelistRow[] }>("fee_whitelist_list", { p_search: search || null, p_limit: pageSize, p_offset: page * pageSize }),
  });
  return { ...q, rows: q.data?.rows ?? [], total: q.data?.total ?? 0, pageCount: Math.max(1, Math.ceil((q.data?.total ?? 0) / pageSize)) };
}

export function useFeeManageActions() {
  const qc = useQueryClient();
  const refresh = () => { void qc.invalidateQueries({ predicate: (q) => /fee/i.test(String(q.queryKey[0])) }); };
  return {
    updateItem: async (a: { id: string; label: string; amount: number; due: string | null; dueFrom?: string | null; penaltyPerDay?: number }) => {
      const r = await write("update_fee_item", { p_fee_item_id: a.id, p_label: a.label, p_amount: a.amount, p_due_date: a.due, p_due_from: a.dueFrom || null, p_penalty_per_day: a.penaltyPerDay ?? 0, p_set_window: true }); refresh(); return r;
    },
    updateGroup: async (a: { yearId: string; group: FeeGroup; label: string; amount: number; due: string | null; dueFrom?: string | null; penaltyPerDay?: number; feeItemIds?: string[] | null }) => {
      const r = await write<{ updated: number; skippedAlreadyPaidMore: number }>("update_fee_group", {
        p_year_id: a.yearId, p_label: a.group.label, p_amount: a.group.amount, p_due_date: a.group.dueDate,
        p_new_label: a.label, p_new_amount: a.amount, p_new_due: a.due, p_fee_item_ids: a.feeItemIds ?? null,
        p_due_from: a.group.dueFrom, p_penalty_per_day: a.group.penaltyPerDay,
        p_new_due_from: a.dueFrom || null, p_new_penalty_per_day: a.penaltyPerDay ?? 0, p_set_window: true,
      }); refresh(); return r;
    },
    removeFromStudents: async (feeItemIds: string[], whitelist: boolean, reason?: string) => {
      const r = await write<{ removed: number; keptBecausePaid: number; whitelisted: number }>("remove_fee_from_students", { p_fee_item_ids: feeItemIds, p_whitelist: whitelist, p_reason: reason ?? null }); refresh(); return r;
    },
    whitelistAdd: async (a: { studentIds: string[]; reason?: string; yearId?: string | null; waiveUnpaid: boolean }) => {
      const r = await write<{ added: number; waivedUnpaid: number }>("fee_whitelist_add", { p_student_ids: a.studentIds, p_reason: a.reason ?? null, p_year_id: a.yearId ?? null, p_waive_unpaid: a.waiveUnpaid }); refresh(); return r;
    },
    whitelistRemove: async (id: string) => { const r = await write("fee_whitelist_remove", { p_id: id }); refresh(); return r; },
  };
}
