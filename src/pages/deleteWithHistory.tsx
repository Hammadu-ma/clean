import { useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { Btn, Modal, checkboxCls } from "../ui";
import { useApp } from "../store";
import { fetchDeleteImpact, forceDelete, type DeleteImpact, type DeleteKind } from "../lib/api";

const effectText: Record<string, { label: string; cls: string }> = {
  kept: { label: "Kept, name removed", cls: "bg-pine-50 text-pine-700 dark:text-mint-200" },
  deleted: { label: "Deleted", cls: "bg-rust-50 text-rust-700 dark:text-ember-300" },
  disabled: { label: "Disabled", cls: "bg-gold-100 text-gold-700 dark:text-gold-300" },
};

/** Delete a record after showing everything attached to it. If it has history,
 *  the person sees each item (kept or deleted) and must confirm clearing it. */
export function DeleteWithHistory({ kind, id, title, onClose, onDone }: {
  kind: DeleteKind; id: string; title: string; onClose: () => void; onDone?: () => void;
}) {
  const { toast, reconnect } = useApp();
  const [impact, setImpact] = useState<DeleteImpact | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    fetchDeleteImpact(kind, id)
      .then((r) => { if (live) setImpact(r); })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : "Couldn't check this record's history."); });
    return () => { live = false; };
  }, [kind, id]);

  const items = impact?.items ?? [];
  const hasHistory = items.length > 0;
  const canDelete = !!impact && !busy && (!hasHistory || agree);

  const run = async () => {
    if (!canDelete) return;
    setBusy(true);
    try {
      await forceDelete(kind, id);
      toast(`${impact?.name ?? title} was deleted${hasHistory ? " and its history cleared" : ""}.`);
      await reconnect();
      onDone?.();
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't delete this record.", "warn");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Delete ${impact?.name ?? title}?`} kicker="Delete" onClose={onClose}
      footer={<>
        <Btn variant="soft" onClick={onClose}>Cancel</Btn>
        <Btn variant="danger" busy={busy} disabled={!canDelete} onClick={() => void run()}>
          <Trash2 className="h-4 w-4" /> {hasHistory ? "Clear history and delete" : "Delete"}
        </Btn>
      </>}>
      {error ? (
        <p className="rounded-lg border border-rust-200 bg-rust-50 px-3 py-2 text-[12.5px] font-semibold text-rust-700 dark:text-ember-300">{error}</p>
      ) : !impact ? (
        <p className="text-[13px] text-soft">Checking what is attached to this record…</p>
      ) : !hasHistory ? (
        <p className="text-[13px] text-ink">Nothing else is attached to this record. It will be deleted permanently.</p>
      ) : (
        <div className="space-y-3">
          <p className="text-[13px] text-ink">This record has history. Deleting it will clear the following:</p>
          <div className="divide-y divide-mist rounded-xl border border-mist">
            {items.map((it) => {
              const e = effectText[it.effect] ?? effectText.deleted;
              return (
                <div key={it.label} className="flex items-center gap-3 px-3.5 py-2.5 text-[13px]">
                  <span className="min-w-0 flex-1 text-ink">{it.label}</span>
                  <span className="font-mono text-[12.5px] font-semibold text-ink">{it.count.toLocaleString()}</span>
                  <span className={`w-36 shrink-0 rounded-full px-2 py-0.5 text-center text-[11px] font-semibold ${e.cls}`}>{e.label}</span>
                </div>
              );
            })}
          </div>
          {items.some((i) => i.effect === "kept") && (
            <p className="text-[12px] text-soft">"Kept" records stay so students' marks and attendance are not lost — they just no longer show who entered them.</p>
          )}
          <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-rust-200 bg-rust-50 px-3 py-2 text-[12.5px] font-semibold text-rust-700 dark:text-ember-300">
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className={`${checkboxCls} mt-0.5`} />
            I understand this history will be cleared and it can't be undone.
          </label>
        </div>
      )}
    </Modal>
  );
}
