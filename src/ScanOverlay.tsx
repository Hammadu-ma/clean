import type { CSSProperties } from "react";
import { createPortal } from "react-dom";

export type ScanPhase = "scanning" | "success" | "fail";

/** Full-screen receipt scan. `scanning`: the photo is swept by a laser — everything the laser has
 *  passed turns into a crisp document scan, with a wide glowing band trailing the bar and the text
 *  shining as it passes. `success` / `fail`: a full-screen result animation shown before the
 *  checkout is revealed again. Render it only while a scan is running or its result is showing;
 *  motion stops for people who prefer reduced motion. */
export function ScanOverlay({ src, label = "Scanning receipt", phase = "scanning", detail }: { src?: string | null; label?: string; phase?: ScanPhase; detail?: string }) {
  if (typeof document === "undefined") return null;
  if (phase !== "scanning") {
    const ok = phase === "success";
    return createPortal(
      <div className={`scan-overlay scan-result ${ok ? "scan-ok" : "scan-bad"}`} role="status" aria-live="assertive">
        <div className="scan-burst" aria-hidden="true">
          {Array.from({ length: 16 }, (_, i) => (
            <span key={i} style={{ "--a": `${i * (360 / 16)}deg`, "--d": `${120 + (i % 3) * 34}px`, "--s": `${5 + (i % 4) * 2}px` } as CSSProperties} />
          ))}
        </div>
        <span className="scan-ring" aria-hidden="true" /><span className="scan-ring scan-ring-2" aria-hidden="true" />
        <svg className="scan-badge" viewBox="0 0 120 120" aria-hidden="true">
          <circle className="scan-badge-circle" cx="60" cy="60" r="52" />
          {ok ? <path className="scan-badge-mark" d="M37 62 L54 79 L85 43" /> : <><path className="scan-badge-mark" d="M42 42 L78 78" /><path className="scan-badge-mark scan-badge-mark-2" d="M78 42 L42 78" /></>}
        </svg>
        <p className="scan-result-title">{ok ? "Receipt scanned" : "Couldn't read this receipt"}</p>
        <p className="scan-result-detail">{detail || (ok ? "Details filled in for you." : "No problem — type the details yourself.")}</p>
      </div>,
      document.body,
    );
  }
  return createPortal(
    <div className="scan-overlay" role="status" aria-live="polite" aria-label={label}>
      <div className="scan-grid" />
      {src ? (
        <div className="scan-frame">
          <img src={src} alt="" className="scan-img scan-img-dim" />
          <img src={src} alt="" className="scan-img scan-img-clear" />
          <div className="scan-trail"><i /></div>
          <img src={src} alt="" className="scan-img scan-img-shine" />
          <div className="scan-laser" />
        </div>
      ) : <div className="scan-laser" />}
      <span className="scan-corner scan-tl" /><span className="scan-corner scan-tr" />
      <span className="scan-corner scan-bl" /><span className="scan-corner scan-br" />
      <span className="scan-tag"><i />{label}</span>
    </div>,
    document.body,
  );
}
