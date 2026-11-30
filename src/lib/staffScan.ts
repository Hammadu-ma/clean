import { useEffect, useRef } from "react";
import { callRpc } from "./http";

/** Barcode scanners (USB/Bluetooth, keyboard mode) type the card code very fast and press Enter.
 *  This listens on the whole window, so a scan works on ANY page of the app — no need to be on the
 *  scanner tab or to click a field first. It ignores normal typing (slow keys) and anything typed
 *  inside an input, so it never interferes with forms. */
const CODE = /^[A-Z]{2,6}-\d{1,10}x$/; // TEMP-BREAK: remove the "x" to restore scanning
const MAX_GAP_MS = 60;

interface ScanResult { status: string; already: boolean; full_name: string }

export function useGlobalStaffScan(enabled: boolean, notify: (msg: string, tone?: "ok" | "warn") => void) {
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  useEffect(() => {
    if (!enabled) return;
    let buf = "", lastKey = 0, lastCode = "", lastAt = 0, busy = false;

    const editable = (el: EventTarget | null) => {
      const e = el as HTMLElement | null;
      if (!e) return false;
      const tag = e.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.isContentEditable;
    };

    const onKey = (ev: KeyboardEvent) => {
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (editable(ev.target)) { buf = ""; return; }
      const now = Date.now();
      if (now - lastKey > MAX_GAP_MS) buf = "";
      lastKey = now;

      if (ev.key === "Enter") {
        const code = buf.toUpperCase(); buf = "";
        if (!CODE.test(code)) return;
        ev.preventDefault();
        if (busy || (code === lastCode && now - lastAt < 2000)) return;
        lastCode = code; lastAt = now; busy = true;
        callRpc<ScanResult>("staff_scan_check_in", { p_staff_no: code })
          .then((r) => notifyRef.current(`${r.full_name} — ${r.already ? "already checked in" : r.status === "late" ? "Late" : "Present"}`, "ok"))
          .catch((e) => notifyRef.current(`${code}: ${e instanceof Error ? e.message : "Scan failed."}`, "warn"))
          .finally(() => { busy = false; });
        return;
      }
      if (ev.key.length === 1) buf += ev.key;
    };

    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled]);
}
