import { lazy, Suspense, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { GraduationCap, LogIn, ShieldAlert, ShieldCheck, Eye, EyeOff, ArrowLeft, Loader2, Database } from "lucide-react";
import { homePathFor, useApp } from "../store";
import { useBootstrap } from "../lib/api";
import { Btn, RoleBadge, SchoolLogo, TextInput } from "../ui";
import { useT } from "../lib/i18n";
import { PreferencesMenu } from "../lib/PreferencesMenu";

// Lazy: pulls in ~160KB of raw migration SQL text (see lib/migrations.ts),
// needed only for the rare "schema not applied yet" case — never on a
// normal login. Keeping it out of this page's own chunk is what makes the
// login screen itself fast to load.
const SetupConsole = lazy(() => import("./SetupConsole"));

export function LoginPage() {
  const { db, login, toast, mode } = useApp();
  const { t } = useT();
  const nav = useNavigate();
  const bootstrap = useBootstrap();
  const [connected, setConnected] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [needCode, setNeedCode] = useState(false);
  const [code, setCode] = useState("");
  const [shake, setShake] = useState(0);

  useEffect(() => {
    document.title = db.settings.schoolName?.trim() || "MATIF Mati Academy";
  }, [db.settings.schoolName]);

  const doLogin = async (u: string, p: string, c?: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await login(u, p, c);
      if (res.mfaRequired) {
        setNeedCode(true);
        setCode("");
        return;
      }
      if (!res.ok) {
        setError(res.error ?? "Sign-in failed.");
        setShake((s) => s + 1);
        return;
      }
      if (res.user) {
        toast(`Welcome back, ${res.user.name.split(" ")[0]} — signed in as ${res.user.role}.`);
        const pending = (() => { try { return sessionStorage.getItem("pending_checkin"); } catch { return null; } })();
        nav(pending && (res.user.role === "admin" || res.user.role === "teacher") ? "/check-in" : homePathFor(res.user.role), { replace: true });
      }
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (needCode) {
      if (!/^\d{6}$/.test(code.replace(/\s/g, ""))) {
        setError("Enter the 6-digit code from your authenticator app.");
        setShake((s) => s + 1);
        return;
      }
      doLogin(username, password, code.replace(/\s/g, ""));
      return;
    }
    if (!username.trim() || !password) {
      setError("Enter both username and password.");
      setShake((s) => s + 1);
      return;
    }
    doLogin(username, password);
  };

  return (
    <div className="flex min-h-screen">
      {/* branded panel */}
      <div className="auth-panel relative hidden w-[46%] flex-col justify-between overflow-hidden p-10 text-mint-100 lg:flex">
        <div className="pointer-events-none absolute -right-24 -top-24 h-96 w-96 rounded-full border-[26px] border-pine-800/60" />
        <div className="pointer-events-none absolute -bottom-16 -left-16 h-72 w-72 rounded-full border-[20px] border-pine-900/80" />
        <div className="pointer-events-none absolute right-16 top-1/2 h-24 w-24 rounded-full border-[10px] border-gold-500/25" />

        <div className="relative flex items-center gap-3">
          <SchoolLogo settings={db.settings} size={48} />
          <span>
            <span className="font-display block text-[19px] font-extrabold leading-none tracking-tight text-white">{db.settings.schoolName}</span>
            <span className="mt-1 block text-[10px] font-semibold uppercase tracking-[0.22em] text-mint-300">{db.settings.motto}</span>
          </span>
        </div>

        <div className="relative max-w-md">
          <span className="inline-flex items-center rounded-full border border-pine-700 bg-pine-900/70 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.16em] text-gold-300">{t("Secure school portal")}</span>
          <h1 className="font-display mt-4 text-[42px] font-extrabold leading-[1.05] tracking-tight text-white">
            Welcome to<br />MATIF Mati Academy.
          </h1>
          <p className="mt-4 max-w-md text-[14px] leading-relaxed text-mint-200">
            Sign in to continue to your school workspace. Your available pages and actions are loaded securely from your account.
          </p>
        </div>
      </div>

      {/* form panel */}
      <div className="flex flex-1 items-center justify-center px-5 py-10">
        <div className="anim-rise w-full max-w-md">
          <div className="mb-7 flex items-center gap-3 lg:hidden">
            <SchoolLogo settings={db.settings} size={44} className="!ring-pine-900/20" />
            <div>
              <p className="font-display text-[16px] font-extrabold leading-none text-ink">{db.settings.schoolName}</p>
              <p className="mt-0.5 max-w-[220px] truncate text-[10px] font-semibold uppercase tracking-[0.18em] text-soft">{db.settings.motto || "School portal"}</p>
            </div>
          </div>

          <div className="mb-4 flex justify-end"><PreferencesMenu /></div>
          <p className="text-[10.5px] font-bold uppercase tracking-[0.2em] text-gold-600 dark:text-gold-400">{t("Sign in")}</p>
          <h2 className="font-display mt-1 text-[28px] font-extrabold tracking-tight text-ink">{t("Who's signing in today?")}</h2>
          <p className="mt-1 text-[13px] text-soft">{t("Your school workspace loads automatically after authentication.")}</p>

          {mode !== "live" && !connected && (
            <div className="mt-5">
              <Suspense fallback={<div className="h-16 animate-pulse rounded-xl bg-pine-900/40" />}>
                <SetupConsole onConnected={() => setConnected(true)} />
              </Suspense>
            </div>
          )}

          <fieldset disabled={mode !== "live" && !connected} className="disabled:opacity-40">
            <form key={shake} onSubmit={submit} className={`mt-6 space-y-4 ${shake ? "anim-shake" : ""}`}>
              {needCode ? (
                <div>
                  <label className="mb-1.5 block text-[11.5px] font-bold uppercase tracking-[0.08em] text-soft">{t("Authenticator code")}</label>
                  <TextInput
                    fieldSize="lg"
                    autoFocus
                    inputMode="numeric"
                    maxLength={7}
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/[^\d\s]/g, ""))}
                    placeholder="123456"
                    autoComplete="one-time-code"
                    className="text-center font-mono tracking-[0.4em]"
                  />
                  <p className="mt-2 text-[12px] text-soft">{t("Open your authenticator app and enter the current 6-digit code.")}</p>
                  <button type="button" onClick={() => { setNeedCode(false); setCode(""); setError(null); }} className="mt-2 cursor-pointer text-[12px] font-semibold text-soft hover:text-ink">
                    {t("Use a different account")}
                  </button>
                </div>
              ) : (<>
              <div>
                <label className="mb-1.5 block text-[11.5px] font-bold uppercase tracking-[0.08em] text-soft">{t("Username")}</label>
                <TextInput
                  fieldSize="lg"
                  autoFocus
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="e.g. chala"
                  autoComplete="username"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[11.5px] font-bold uppercase tracking-[0.08em] text-soft">{t("Password")}</label>
                <div className="relative">
                  <TextInput
                    fieldSize="lg"
                    type={showPw ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    autoComplete="current-password"
                    className="pr-11"
                  />
                  <button type="button" onClick={() => setShowPw((v) => !v)} className="absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer text-soft transition-colors hover:text-ink" aria-label="Toggle password visibility">
                    {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              </>)}

              {error && (
                <div className="anim-rise flex items-center gap-2 rounded-lg border border-rust-200 bg-rust-100 px-3.5 py-2.5 text-[12.5px] font-semibold text-rust-700 dark:text-ember-300">
                  <ShieldAlert className="h-4 w-4 shrink-0" /> {error}
                </div>
              )}

              <Btn variant="gold" type="submit" size="lg" className="w-full" disabled={busy}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogIn className="h-4 w-4" />}
                {busy ? t("Authenticating…") : t("Sign in")}
              </Btn>
            </form>
            <p className="mt-5 text-center text-[12.5px] text-soft">
              {t("New family?")} <Link to="/apply" className="font-semibold text-pine-700 hover:underline">{t("Apply for admission")}</Link>
              {" · "}<Link to="/welcome" className="font-semibold text-pine-700 hover:underline">{t("About the school")}</Link>
            </p>
          </fieldset>
        </div>
      </div>
    </div>
  );
}

export function AccessDenied({ required, reason }: { required?: string; reason?: string }) {
  const { currentUser, logout } = useApp();
  const { t } = useT();
  const nav = useNavigate();
  return (
    <div className="anim-rise mx-auto mt-10 max-w-lg">
      <div className="overflow-hidden rounded-xl border border-rust-200 bg-card shadow-lg">
        <div className="border-b border-rust-200 bg-rust-100/70 px-6 py-5">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-rust-600 text-white">
              <ShieldAlert className="h-5 w-5" />
            </span>
            <div>
              <h1 className="font-display text-[20px] font-extrabold tracking-tight text-rust-700 dark:text-ember-300">{t("Access denied")}</h1>
              <p className="text-[12px] font-semibold text-rust-600/80 dark:text-ember-400/80">{t("This route is protected by role-based authorization.")}</p>
            </div>
          </div>
        </div>
        <div className="space-y-3 px-6 py-5">
          <p className="text-[13.5px] leading-relaxed text-ink">
            {reason ?? "Your account doesn't have permission to open this section. The request was blocked by the authorization layer — not just hidden from the menu."}
          </p>
          {required && (
            <p className="rounded-lg bg-paper px-3.5 py-2.5 text-[12.5px] text-soft">
              Required access: <span className="font-bold text-ink">{required}</span>
            </p>
          )}
          {currentUser && (
            <p className="flex items-center gap-2 text-[12.5px] text-soft">
              Signed in as <span className="font-bold text-ink">{currentUser.name}</span> <RoleBadge role={currentUser.role} />
            </p>
          )}
          <div className="flex flex-wrap gap-2 pt-2">
            {currentUser ? (
              <>
                <Btn variant="gold" onClick={() => nav(homePathFor(currentUser.role))}><ArrowLeft className="h-4 w-4" /> Back to my dashboard</Btn>
                <Btn variant="outline" onClick={() => { logout(); nav("/login", { replace: true }); }}>{t("Sign in as another user")}</Btn>
              </>
            ) : (
              <Btn variant="gold" onClick={() => nav("/login")}><LogIn className="h-4 w-4" /> Go to sign in</Btn>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
