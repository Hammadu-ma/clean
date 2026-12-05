/* Excel export for purchase slips: three linked sheets with live formulas.
 *   Items      — one row per material; Line total = Count × Unit price + Additional
 *   Slips      — one row per slip; Materials / Total count / Total amount are
 *                SUMIFS over Items, so editing a count or price updates everything
 *   By requester — slips and spend per person, SUMIFS over Slips
 * Voided slips stay visible (greyed, struck through) but are left out of every total. */

export interface XlsxBookEntry {
  slip_no: string; slip_date: string; requester_name: string; buyer_name: string | null; notes: string | null;
  voided: boolean; void_reason: string | null; recorded_by: string | null; payment_status?: string;
  lines: { material: string; qty: number; unit_price: number; additional?: number; line_total: number }[];
}

const PAY: Record<string, string> = { cash_paid: "Cash Paid", bank_transfer: "Bank Transfer", loan: "Loan" };
const GREEN = "FF16352A";
const GREY = "FF8A8A8A";
const MONEY = "#,##0.00";
const QTY = "#,##0.##";
const DATE = "dd-mmm-yyyy";

const toDate = (d: string) => { const [y, m, day] = d.split("-").map(Number); return new Date(Date.UTC(y, m - 1, day)); };
const r2 = (v: number) => Math.round(v * 100) / 100;

export async function buildPurchaseBookXlsx(slips: XlsxBookEntry[], schoolName: string): Promise<Blob> {
  const mod: any = await import("exceljs");
  const ExcelJS = mod.default ?? mod;
  const wb = new ExcelJS.Workbook();
  wb.created = new Date();
  /* created in the order they should open */
  const sl = wb.addWorksheet("Slips", { properties: { tabColor: { argb: GREEN } } });
  const items = wb.addWorksheet("Items");
  const by = wb.addWorksheet("By requester");

  const HEAD = 4;                       // header row on every sheet
  const FIRST = HEAD + 1;               // first data row

  const frame = (ws: any, title: string, sub: string, headers: string[], widths: number[], center: number[] = []) => {
    ws.views = [{ state: "frozen", ySplit: HEAD, showGridLines: false }];
    ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
    ws.mergeCells(1, 1, 1, headers.length);
    ws.getCell(1, 1).value = title;
    ws.getCell(1, 1).font = { bold: true, size: 15, color: { argb: GREEN } };
    ws.mergeCells(2, 1, 2, headers.length);
    ws.getCell(2, 1).value = sub;
    ws.getCell(2, 1).font = { size: 10, color: { argb: GREY } };
    ws.getRow(1).height = 24;
    const head = ws.getRow(HEAD);
    headers.forEach((h, i) => { head.getCell(i + 1).value = h; });
    head.height = 22;
    head.eachCell((c: any) => {
      c.font = { bold: true, color: { argb: "FFFFFFFF" } };
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN } };
      c.alignment = { vertical: "middle", horizontal: center.includes(Number(c.col)) ? "center" : "left" };
    });
    widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  };
  const totalRow = (ws: any, row: number, cols: number) => {
    for (let c = 1; c <= cols; c++) {
      const cell = ws.getCell(row, c);
      cell.font = { bold: true };
      cell.border = { top: { style: "medium", color: { argb: GREEN } } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF2EE" } };
    }
  };
  const grey = (ws: any, row: number, cols: number) => {
    for (let c = 1; c <= cols; c++) ws.getCell(row, c).font = { color: { argb: GREY }, strike: true };
  };

  const stamp = new Date().toISOString().slice(0, 10);
  const sub = `Exported ${stamp}  ·  Voided slips are greyed out and excluded from all totals`;

  /* ------------------------------------------------------------------ Items */
  frame(items, `${schoolName || "School"} — Purchase book items`, sub,
    ["Slip no.", "Date", "Requested by", "Book", "Count", "Unit price (ETB)", "Additional (ETB)", "Line total (ETB)", "Status"],
    [15, 14, 26, 40, 10, 17, 17, 18, 12], [2, 9]);
  let ir = FIRST;
  for (const s of slips) {
    for (const l of s.lines) {
      const row = items.getRow(ir);
      row.getCell(1).value = s.slip_no;
      row.getCell(2).value = toDate(s.slip_date); row.getCell(2).numFmt = DATE; row.getCell(2).alignment = { horizontal: "center" };
      row.getCell(3).value = s.requester_name;
      row.getCell(4).value = l.material;
      row.getCell(5).value = Number(l.qty); row.getCell(5).numFmt = QTY;
      row.getCell(6).value = Number(l.unit_price); row.getCell(6).numFmt = MONEY;
      row.getCell(7).value = Number(l.additional ?? 0); row.getCell(7).numFmt = MONEY;
      row.getCell(8).value = { formula: `ROUND(E${ir}*F${ir},2)+ROUND(G${ir},2)`, result: Number(l.line_total) }; row.getCell(8).numFmt = MONEY;
      row.getCell(9).value = s.voided ? "Voided" : "Issued"; row.getCell(9).alignment = { horizontal: "center" };
      if (s.voided) grey(items, ir, 9);
      ir++;
    }
  }
  const iLast = Math.max(FIRST, ir - 1);
  const issuedLines = slips.filter((s) => !s.voided).flatMap((s) => s.lines);
  const iTot = iLast + 1;
  items.getCell(iTot, 1).value = "Total (issued)";
  items.getCell(iTot, 5).value = { formula: `SUMIFS(E${FIRST}:E${iLast},I${FIRST}:I${iLast},"Issued")`, result: issuedLines.reduce((a, l) => a + Number(l.qty), 0) };
  items.getCell(iTot, 5).numFmt = QTY;
  items.getCell(iTot, 7).value = { formula: `SUMIFS(G${FIRST}:G${iLast},I${FIRST}:I${iLast},"Issued")`, result: r2(issuedLines.reduce((a, l) => a + Number(l.additional ?? 0), 0)) };
  items.getCell(iTot, 7).numFmt = MONEY;
  items.getCell(iTot, 8).value = { formula: `SUMIFS(H${FIRST}:H${iLast},I${FIRST}:I${iLast},"Issued")`, result: r2(issuedLines.reduce((a, l) => a + Number(l.line_total), 0)) };
  items.getCell(iTot, 8).numFmt = MONEY;
  totalRow(items, iTot, 9);
  if (ir > FIRST) items.autoFilter = { from: { row: HEAD, column: 1 }, to: { row: iLast, column: 9 } };

  /* ------------------------------------------------------------------ Slips */
  frame(sl, `${schoolName || "School"} — Purchase book`, sub,
    ["Slip no.", "Date", "Requested by", "Bought by", "Books", "Total count", "Total amount (ETB)", "Status", "Void reason", "Saved by", "Note", "Payment"],
    [15, 14, 26, 22, 11, 13, 20, 12, 26, 22, 34, 16], [2, 8]);
  let sr = FIRST;
  for (const s of slips) {
    const cnt = s.lines.length;
    const qty = s.lines.reduce((a, l) => a + Number(l.qty), 0);
    const amt = r2(s.lines.reduce((a, l) => a + Number(l.line_total), 0));
    const row = sl.getRow(sr);
    row.getCell(1).value = s.slip_no;
    row.getCell(2).value = toDate(s.slip_date); row.getCell(2).numFmt = DATE; row.getCell(2).alignment = { horizontal: "center" };
    row.getCell(3).value = s.requester_name;
    row.getCell(4).value = s.buyer_name ?? "";
    row.getCell(5).value = { formula: `COUNTIFS(Items!$A$${FIRST}:$A$${iLast},A${sr})`, result: cnt };
    row.getCell(6).value = { formula: `SUMIFS(Items!$E$${FIRST}:$E$${iLast},Items!$A$${FIRST}:$A$${iLast},A${sr})`, result: qty }; row.getCell(6).numFmt = QTY;
    row.getCell(7).value = { formula: `SUMIFS(Items!$H$${FIRST}:$H$${iLast},Items!$A$${FIRST}:$A$${iLast},A${sr})`, result: amt }; row.getCell(7).numFmt = MONEY;
    row.getCell(8).value = s.voided ? "Voided" : "Issued"; row.getCell(8).alignment = { horizontal: "center" };
    row.getCell(9).value = s.void_reason ?? "";
    row.getCell(10).value = s.recorded_by ?? "";
    row.getCell(11).value = s.notes ?? "";
    row.getCell(12).value = PAY[s.payment_status ?? ""] ?? "Cash Paid"; row.getCell(12).alignment = { horizontal: "center" };
    if (s.voided) grey(sl, sr, 12);
    sr++;
  }
  const sLast = Math.max(FIRST, sr - 1);
  const issued = slips.filter((s) => !s.voided);
  const sTot = sLast + 1;
  sl.getCell(sTot, 1).value = "Total (issued)";
  sl.getCell(sTot, 3).value = { formula: `COUNTIF(H${FIRST}:H${sLast},"Issued")&" slips"`, result: `${issued.length} slips` };
  sl.getCell(sTot, 5).value = { formula: `SUMIFS(E${FIRST}:E${sLast},H${FIRST}:H${sLast},"Issued")`, result: issued.reduce((a, s) => a + s.lines.length, 0) };
  sl.getCell(sTot, 6).value = { formula: `SUMIFS(F${FIRST}:F${sLast},H${FIRST}:H${sLast},"Issued")`, result: issued.reduce((a, s) => a + s.lines.reduce((b, l) => b + Number(l.qty), 0), 0) };
  sl.getCell(sTot, 6).numFmt = QTY;
  sl.getCell(sTot, 7).value = { formula: `SUMIFS(G${FIRST}:G${sLast},H${FIRST}:H${sLast},"Issued")`, result: r2(issued.reduce((a, s) => a + s.lines.reduce((b, l) => b + Number(l.line_total), 0), 0)) };
  sl.getCell(sTot, 7).numFmt = MONEY;
  totalRow(sl, sTot, 12);
  if (sr > FIRST) sl.autoFilter = { from: { row: HEAD, column: 1 }, to: { row: sLast, column: 12 } };

  /* ----------------------------------------------------------- By requester */
  frame(by, `${schoolName || "School"} — Spending by requester`, sub, ["Requested by", "Slips", "Total count", "Total amount (ETB)", "Share of total"], [30, 10, 13, 20, 15]);
  const people = new Map<string, string>();
  for (const s of issued) { const k = s.requester_name.trim().toLowerCase(); if (!people.has(k)) people.set(k, s.requester_name.trim()); }
  const names = [...people.values()].sort((a, b) => a.localeCompare(b));
  const spend = (name: string) => issued.filter((s) => s.requester_name.trim().toLowerCase() === name.toLowerCase());
  let br = FIRST;
  const bLast = Math.max(FIRST, FIRST + names.length - 1);
  const bTot = bLast + 1;
  const grand = r2(issued.reduce((a, s) => a + s.lines.reduce((b, l) => b + Number(l.line_total), 0), 0));
  for (const name of names) {
    const mine = spend(name);
    const amt = r2(mine.reduce((a, s) => a + s.lines.reduce((b, l) => b + Number(l.line_total), 0), 0));
    const row = by.getRow(br);
    row.getCell(1).value = name;
    row.getCell(2).value = { formula: `COUNTIFS(Slips!$C$${FIRST}:$C$${sLast},A${br},Slips!$H$${FIRST}:$H$${sLast},"Issued")`, result: mine.length };
    row.getCell(3).value = { formula: `SUMIFS(Slips!$F$${FIRST}:$F$${sLast},Slips!$C$${FIRST}:$C$${sLast},A${br},Slips!$H$${FIRST}:$H$${sLast},"Issued")`, result: mine.reduce((a, s) => a + s.lines.reduce((b, l) => b + Number(l.qty), 0), 0) };
    row.getCell(3).numFmt = QTY;
    row.getCell(4).value = { formula: `SUMIFS(Slips!$G$${FIRST}:$G$${sLast},Slips!$C$${FIRST}:$C$${sLast},A${br},Slips!$H$${FIRST}:$H$${sLast},"Issued")`, result: amt };
    row.getCell(4).numFmt = MONEY;
    row.getCell(5).value = { formula: `IF($D$${bTot}=0,0,D${br}/$D$${bTot})`, result: grand ? amt / grand : 0 };
    row.getCell(5).numFmt = "0.0%";
    br++;
  }
  by.getCell(bTot, 1).value = "Total";
  by.getCell(bTot, 2).value = { formula: `SUM(B${FIRST}:B${bLast})`, result: issued.length };
  by.getCell(bTot, 3).value = { formula: `SUM(C${FIRST}:C${bLast})`, result: issued.reduce((a, s) => a + s.lines.reduce((b, l) => b + Number(l.qty), 0), 0) };
  by.getCell(bTot, 3).numFmt = QTY;
  by.getCell(bTot, 4).value = { formula: `SUM(D${FIRST}:D${bLast})`, result: grand };
  by.getCell(bTot, 4).numFmt = MONEY;
  totalRow(by, bTot, 5);

  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
