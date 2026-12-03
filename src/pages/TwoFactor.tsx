import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import QRCode from "qrcode";
import { ShieldAlert, ShieldCheck, Loader2 } from "lucide-react";
import { useApp } from "../store";
import { isSuperAdmin } from "../rbac";
import { mfaCall } from "../lib/http";
import { Btn, Chip, Panel, TextInput } from "../ui";

type AdminRow = { id: string; name: string; username: string; enrolled: boolean; self: boolean };
const clean = (v: string) => v.replace(/[^\d]/g, "").slice(0, 6);
const msg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");

/** Slim reminder for admins who haven't set up 2FA yet. Shown after sign-in. */
export function MfaNudge() {
  const { currentUser } = useApp();
  const [show, setShow] = useState(() => {
    try { return sessionStorage.getItem("mfa_nudge") === "1"; } catch { return false; }
  });
  if (!show || currentUser?.role !== "admin") return null;
  const dismiss = () => { try { sessionStorage.removeItem("mfa_nudge"); } catch { /* ignore */ } setShow(false); };
  return (
    <div className="mx-4 mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-[12.5px] font-semibold text-amber-900 sm:mx-6 lg:mx-8">
      <ShieldAlert className="h-4 w-4 shrink-0" />
      <span className="flex-1">Secure your admin account: turn on two-factor authentication.</span>
      <Link to="/profile" onClick={dismiss} className="underline">Set up now</Link>
      <button type="button" onClick={dismiss} className="cursor-pointer opacity-70 hover:opacity-100">Later</button>
    </div>
  );
}

/** Profile-page card: enable / disable authenticator-app 2FA, and (Super Admin) reset other admins. */
export function TwoFactorPanel() {
  const { db, currentUser, toast } = useApp();
  const [enrolled, setEnrolled] = useState<boolean | null>(null);
  const [setup, setSetup] = useState<{ factorId: string; qr: string; secret: string } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [admins, setAdmins] = useState<AdminRow[]>([]);
  const isSuper = isSuperAdmin(db, currentUser);

  const loadAdmins = () => {
    if (isSuper) mfaCall<{ admins: AdminRow[] }>({ action: "admins" }).then((r) => setAdmins(r.admins)).catch(() => {});
  };
  useEffect(() => {
    mfaCall<{ enrolled: boolean }>({ action: "status" }).then((r) => setEnrolled(r.enrolled)).catch(() => setEnrolled(false));
    loadAdmins();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (e) { toast(msg(e), "warn"); } finally { setBusy(false); }
  };

  const start = () => run(async () => {
    const r = await mfaCall<{ factorId: string; uri: string; secret: string }>({
      action: "enroll",
      issuer: db.settings.schoolName?.trim() || "Matif Mati Academy",
    });
    const qr = await QRCode.toDataURL(r.uri, { margin: 1, width: 360 });
    setSetup({ factorId: r.factorId, secret: r.secret, qr }); setCode("");
  });
  const confirm = () => run(async () => {
    await mfaCall({ action: "verify-enroll", factorId: setup!.factorId, code });
    try { sessionStorage.removeItem("mfa_nudge"); } catch { /* ignore */ }
    setSetup(null); setCode(""); setEnrolled(true); loadAdmins();
    toast("Two-factor authentication is on. Your other sessions were signed out.");
  });
  const disable = () => run(async () => {
    await mfaCall({ action: "disable", code });
    setCode(""); setEnrolled(false); loadAdmins();
    toast("Two-factor authentication turned off.");
  });
  const reset = (a: AdminRow) => run(async () => {
    if (!window.confirm(`Remove 2FA for ${a.name}? They will set it up again after their next sign-in.`)) return;
    await mfaCall({ action: "reset", userId: a.id });
    loadAdmins();
    toast(`2FA reset for ${a.name}.`);
  });

  return (
    <Panel className="anim-rise p-5 md:col-span-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-display text-[15px] font-bold">Two-factor authentication</h3>
        {enrolled === null ? <Loader2 className="h-4 w-4 animate-spin" /> : enrolled
          ? <Chip tone="pine"><ShieldCheck className="h-3 w-3" /> On</Chip>
          : <Chip tone="rust">Off</Chip>}
      </div>
      <p className="mt-1 text-[12.5px] text-soft">
        Use an authenticator app (Google Authenticator, Microsoft Authenticator, Authy). You'll enter a 6-digit code every time you sign in.
      </p>

      {enrolled === false && !setup && (
        <Btn variant="gold" className="mt-4" onClick={start} disabled={busy}><ShieldCheck className="h-4 w-4" /> Set up 2FA</Btn>
      )}

      {setup && (
        <div className="mt-4 grid gap-4 sm:grid-cols-[180px_1fr]">
          <img src={setup.qr} alt="2FA QR code" className="h-44 w-44 rounded-lg border border-mist bg-white p-2" />
          <div className="space-y-3">
            <p className="text-[12.5px]">Scan the QR code with your app, or type this key in manually:</p>
            <code className="block break-all rounded bg-mist/50 px-2 py-1.5 font-mono text-[12px]">{setup.secret}</code>
            <TextInput inputMode="numeric" value={code} onChange={(e) => setCode(clean(e.target.value))} placeholder="6-digit code" className="max-w-[200px] font-mono tracking-widest" autoComplete="one-time-code" />
            <div className="flex gap-2">
              <Btn variant="gold" onClick={confirm} disabled={busy || code.length !== 6}>Confirm and turn on</Btn>
              <Btn variant="outline" onClick={() => { setSetup(null); setCode(""); }}>Cancel</Btn>
            </div>
          </div>
        </div>
      )}

      {enrolled && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <TextInput inputMode="numeric" value={code} onChange={(e) => setCode(clean(e.target.value))} placeholder="Current code" className="max-w-[160px] font-mono tracking-widest" autoComplete="one-time-code" />
          <Btn variant="outline" onClick={disable} disabled={busy || code.length !== 6}>Turn off 2FA</Btn>
        </div>
      )}

      {isSuper && admins.length > 0 && (
        <div className="mt-6 border-t border-mist pt-4">
          <h4 className="mb-2 text-[13px] font-bold">Admins' 2FA status</h4>
          <ul className="divide-y divide-mist text-[13px]">
            {admins.map((a) => (
              <li key={a.id} className="flex items-center gap-3 py-2">
                <span className="flex-1">{a.name} <span className="text-soft">@{a.username}</span></span>
                <Chip tone={a.enrolled ? "pine" : "rust"}>{a.enrolled ? "On" : "Off"}</Chip>
                {a.enrolled && !a.self && <Btn size="sm" variant="outline" onClick={() => reset(a)} disabled={busy}>Reset</Btn>}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11.5px] text-soft">Reset is for a lost phone. The admin signs in with their password and sets 2FA up again.</p>
        </div>
      )}
    </Panel>
  );
}
