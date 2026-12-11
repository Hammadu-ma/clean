import { HeartHandshake } from "lucide-react";
import { Chip, EmptyState, PageHead, Panel, SkeletonPanel } from "../ui";
import { useApp } from "../store";
import { useMyChildren, type MyChild } from "../lib/api";

const money = (v: number) => `${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ETB`;

function ChildCard({ c }: { c: MyChild }) {
  const { db } = useApp();
  const cls = db.classes.find((x) => x.id === c.classId);
  const sec = cls?.sections.find((x) => x.id === c.sectionId);
  const balance = Math.max(0, c.feesTotal - c.feesPaid);
  const pct = c.feesTotal > 0 ? Math.min(100, Math.round((c.feesPaid / c.feesTotal) * 100)) : 0;
  const days = c.present + c.absent + c.excused;
  const attPct = days > 0 ? Math.round(((c.present + c.excused) / days) * 100) : null;
  const initials = c.name.split(" ").map((w) => w[0]).slice(0, 2).join("");

  return (
    <Panel className="anim-rise overflow-hidden">
      <div className="flex items-center gap-3 border-b border-mist px-5 py-4">
        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-pine-800 font-display text-[13px] font-bold text-white">{initials}</span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-[15px] font-bold text-ink">{c.name}</p>
          <p className="text-[11.5px] text-soft">
            {cls ? `${cls.name}${sec ? ` · ${sec.name}` : ""}` : "Not enrolled this year"}
            {c.rollNumber ? ` · Roll ${c.rollNumber}` : ""} · {c.regNo}
          </p>
        </div>
        <Chip tone="gray">{c.relation}</Chip>
      </div>

      <div className="grid gap-4 p-5 sm:grid-cols-2">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider text-soft">Fees this year</p>
          <p className="mt-1 font-display text-[18px] font-extrabold text-ink">{balance > 0 ? money(balance) : "Fully paid"}</p>
          <p className="text-[11.5px] text-soft">{balance > 0 ? "outstanding" : "no balance"} · {money(c.feesPaid)} of {money(c.feesTotal)}</p>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-mist">
            <div className={`h-full rounded-full ${balance > 0 ? "bg-gold-500" : "bg-pine-600"}`} style={{ width: `${pct}%` }} />
          </div>
        </div>

        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider text-soft">Attendance this year</p>
          <p className="mt-1 font-display text-[18px] font-extrabold text-ink">{attPct == null ? "—" : `${attPct}%`}</p>
          <div className="mt-1 flex flex-wrap gap-1.5">
            <Chip tone="pine">{c.present} present</Chip>
            <Chip tone="rust">{c.absent} absent</Chip>
            <Chip tone="steel">{c.excused} excused</Chip>
          </div>
        </div>
      </div>
    </Panel>
  );
}

/** Staff (teachers and other staff) who are also parents: their own children at the school. */
export function MyChildrenPage() {
  const q = useMyChildren(true);
  const kids = q.data ?? [];
  return (
    <div className="mx-auto max-w-5xl">
      <PageHead
        kicker="Family"
        title="My children"
        sub="Your children at this school — class, fees and attendance. Linked by the school office; your staff role and access are unchanged."
      />
      {q.isLoading ? (
        <SkeletonPanel rows={3} />
      ) : kids.length === 0 ? (
        <EmptyState icon={<HeartHandshake className="h-5 w-5" />} title="No children linked" body="If your child studies here, ask the school office to link them to your staff account." />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">{kids.map((c) => <ChildCard key={c.studentId} c={c} />)}</div>
      )}
    </div>
  );
}
