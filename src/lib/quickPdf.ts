import type { TableStat } from "./tablePdf";
import type { Settings } from "../types";

export interface QuickCol { label: string; w: number; align?: "left" | "center" | "right"; bold?: boolean; wrap?: number }

/** One-call list PDF in the shared school look (header, stat boxes, zebra table, footer). Rows are plain arrays in column order. */
export async function saveQuickPdf(o: {
  settings: Settings; title: string; subtitle: string; fileName: string;
  cols: QuickCol[]; rows: (string | number)[][]; foot?: (string | number)[]; stats?: TableStat[]; landscape?: boolean;
}) {
  const [{ buildTablePdf }, { loadSchoolLogo }] = await Promise.all([import("./tablePdf"), import("./pdfLogo")]);
  const cols = o.cols.map((c, i) => ({ key: `c${i}`, label: c.label, w: c.w, align: c.align, bold: c.bold, wrap: c.wrap }));
  const rec = (r: (string | number)[]) => Object.fromEntries(cols.map((c, i) => [c.key, String(r[i] ?? "")]));
  const { doc } = await buildTablePdf(cols, o.rows.map(rec), {
    stats: o.stats,
    totalRow: o.foot ? rec(o.foot) : undefined,
    meta: {
      schoolName: o.settings.schoolName ?? "", motto: o.settings.motto ?? "", logo: await loadSchoolLogo(o.settings),
      title: o.title, subtitle: o.subtitle, generatedText: new Date().toISOString().slice(0, 10),
      pageLabel: "Page", generatedLabel: "Generated", orientation: o.landscape === false ? "portrait" : "landscape",
    },
  });
  doc.save(o.fileName);
}
