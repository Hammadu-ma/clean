import type { jsPDF } from "jspdf";

/** Sends a jsPDF document straight to the print dialog — the exact same file the Download button produces.
 *  Desktop: printed from a hidden frame. Phones/tablets (no frame printing): opens the PDF in a tab, or downloads it if pop-ups are blocked. */
export function printPdf(doc: jsPDF, fileName = "document.pdf"): void {
  const url = URL.createObjectURL(doc.output("blob"));
  const mobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
  if (mobile) {
    const w = window.open(url, "_blank");
    if (!w) doc.save(fileName);
    setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
    return;
  }
  const iframe = document.createElement("iframe");
  iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  iframe.src = url;
  iframe.onload = () => {
    try { iframe.contentWindow?.focus(); iframe.contentWindow?.print(); }
    catch { doc.save(fileName); }
    setTimeout(() => { iframe.remove(); URL.revokeObjectURL(url); }, 120_000);
  };
  document.body.appendChild(iframe);
}
