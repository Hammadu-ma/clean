import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { Chip } from "../ui";
import { useApp } from "../store";
import { hasPermission } from "../rbac";
import { setStaffChildren, useStaffChildren, useStudents } from "../lib/api";

/** Admin card on a staff profile: link the staff member to the children they are a parent of. */
export function StaffChildrenCard({ accountId }: { accountId: string }) {
  const { db, currentUser, toast } = useApp();
  const qc = useQueryClient();
  const allowed = hasPermission(db, currentUser, "users.manage");
  const kids = useStaffChildren(accountId, allowed);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const found = useStudents({ search: q.trim().length >= 2 ? q : undefined, pageSize: 6 });

  if (!allowed) return null;
  const current = kids.data ?? [];
  const ids = current.map((k) => k.studentId);

  const save = async (next: string[]) => {
    setBusy(true);
    try {
      await setStaffChildren(accountId, next);
      await qc.invalidateQueries({ queryKey: ["staff-children", accountId] });
      toast("Children updated.");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not update children.", "warn");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-mist bg-card p-5 md:col-span-3">
      <h3 className="font-display text-[14px] font-bold text-ink">Children at this school</h3>
      <p className="mt-0.5 text-[11.5px] text-soft">For staff who are also parents. They keep their staff role and also get a "My children" page.</p>

      <div className="mt-3 flex flex-wrap gap-2">
        {current.length === 0 && <span className="text-[12px] text-soft">None linked.</span>}
        {current.map((k) => (
          <span key={k.studentId} className="inline-flex items-center gap-1.5 rounded-full bg-pine-100 py-1 pl-3 pr-1.5 text-[12px] font-semibold text-pine-800 dark:text-mint-100">
            {k.name} <span className="font-mono text-[10.5px] text-pine-600 dark:text-mint-300">{k.regNo}</span>
            <button disabled={busy} onClick={() => save(ids.filter((x) => x !== k.studentId))} className="cursor-pointer rounded-full p-0.5 hover:bg-pine-200" aria-label={`Unlink ${k.name}`}>
              <X className="h-3.5 w-3.5" />
            </button>
          </span>
        ))}
      </div>

      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search a student by name or reg. no. to link…"
        className="mt-3 w-full rounded-md border border-mist bg-card px-3 py-2 text-[13px]"
      />
      {q.trim().length >= 2 && (
        <ul className="mt-2 divide-y divide-mist/70 rounded-md border border-mist">
          {found.rows.filter((s) => !ids.includes(s.student_id)).map((s) => (
            <li key={s.student_id} className="flex items-center gap-3 px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink">{s.full_name}</span>
              <Chip tone="gray">{s.reg_no}</Chip>
              <button disabled={busy} onClick={() => { void save([...ids, s.student_id]); setQ(""); }} className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-pine-800 px-2.5 py-1 text-[12px] font-semibold text-white hover:bg-pine-700">
                <Plus className="h-3.5 w-3.5" /> Link
              </button>
            </li>
          ))}
          {!found.isFetching && found.rows.filter((s) => !ids.includes(s.student_id)).length === 0 && (
            <li className="px-3 py-2 text-[12px] text-soft">No matching students.</li>
          )}
        </ul>
      )}
    </div>
  );
}
