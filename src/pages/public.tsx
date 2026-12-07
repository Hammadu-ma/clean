import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight, BookOpen, Check, ClipboardList, Copy, GraduationCap, HeartHandshake, Loader2, Mail, MapPin, Phone, Search, ShieldCheck, Users,
} from "lucide-react";
import { apiPublicSchoolBranding, type PublicSchoolBranding } from "../lib/http";
import { Btn, Field, Select, TextArea, TextInput } from "../ui";

/* ------------------------------------------------------------------ data */

interface SiteContent {
  admissionsOpen?: boolean;
  about?: string;
  highlights?: { title: string; body: string }[];
  contact?: { phone?: string; email?: string; address?: string };
}
interface SiteMeta {
  school: { name: string; motto: string | null; siteContent: SiteContent | null } | null;
  classes: { id: string; name: string }[];
}

const DEFAULT_HIGHLIGHTS = [
  { title: "Caring teachers", body: "Small, supportive classrooms where every student is known by name." },
  { title: "Strong academics", body: "A structured curriculum with regular assessment and clear progress reports." },
  { title: "Partnership with families", body: "Parents follow attendance, results and fees online through the school portal." },
];

function usePublicSite() {
  const [meta, setMeta] = useState<SiteMeta | null>(null);
  const [branding, setBranding] = useState<PublicSchoolBranding | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    fetch("/api/public-apply?meta=1", { credentials: "same-origin" })
      .then((r) => r.json())
      .then((j) => { if (live && j?.ok) setMeta({ school: j.school ?? null, classes: j.classes ?? [] }); else if (live) setFailed(true); })
      .catch(() => { if (live) setFailed(true); });
    apiPublicSchoolBranding().then((b) => { if (live) setBranding(b); });
    return () => { live = false; };
  }, []);
  const name = meta?.school?.name || branding?.schoolName || "Our School";
  const motto = meta?.school?.motto || branding?.motto || "";
  const content: SiteContent = meta?.school?.siteContent ?? {};
  return { meta, name, motto, content, logoUrl: branding?.logoUrl, classes: meta?.classes ?? [], loading: !meta && !failed, failed };
}

/* ---------------------------------------------------------------- layout */

function PublicShell({ name, logoUrl, children }: { name: string; logoUrl?: string; children: ReactNode }) {
  useEffect(() => { document.title = name; }, [name]);
  return (
    <div className="min-h-screen bg-paper text-ink">
      <header className="sticky top-0 z-30 border-b border-mist bg-paper/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
          <Link to="/welcome" className="flex min-w-0 items-center gap-2.5">
            {logoUrl ? <img src={logoUrl} alt="" className="h-9 w-9 rounded-lg object-contain" /> : <GraduationCap className="h-8 w-8 text-pine-700" />}
            <span className="truncate text-[15px] font-bold tracking-tight text-pine-900">{name}</span>
          </Link>
          <nav className="flex items-center gap-2">
            <Link to="/login"><Btn variant="outline" size="sm">Login</Btn></Link>
            <Link to="/apply"><Btn variant="gold" size="sm">Apply now</Btn></Link>
          </nav>
        </div>
      </header>
      {children}
      <footer className="border-t border-mist bg-card">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-5 text-[12.5px] text-soft">
          <span>© {new Date().getFullYear()} {name}</span>
          <span className="flex gap-4"><Link to="/apply" className="hover:text-pine-700">Apply</Link><Link to="/apply/status" className="hover:text-pine-700">Check application</Link><Link to="/login" className="hover:text-pine-700">Portal login</Link></span>
        </div>
      </footer>
    </div>
  );
}

/* --------------------------------------------------------------- landing */

export function LandingPage() {
  const { name, motto, content, logoUrl, classes, loading } = usePublicSite();
  const open = content.admissionsOpen !== false;
  const highlights = content.highlights?.length ? content.highlights : DEFAULT_HIGHLIGHTS;
  const contact = content.contact ?? {};
  const hasContact = Boolean(contact.phone || contact.email || contact.address);

  return (
    <PublicShell name={name} logoUrl={logoUrl}>
      <section className="bg-pine-900 text-white">
        <div className="mx-auto grid max-w-6xl gap-8 px-4 py-14 md:grid-cols-[1.3fr_1fr] md:py-20">
          <div>
            {motto && <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-gold-300">{motto}</p>}
            <h1 className="mt-3 text-4xl font-extrabold leading-[1.1] tracking-tight md:text-5xl">{loading ? "\u00a0" : name}</h1>
            <p className="mt-4 max-w-xl text-[15.5px] leading-relaxed text-pine-100">
              {content.about || "A school community that helps every child learn, grow and succeed. Apply online in a few minutes and our admissions team will be in touch."}
            </p>
            <div className="mt-7 flex flex-wrap gap-3">
              {open ? (
                <Link to="/apply"><Btn variant="gold" size="lg">Apply for admission <ArrowRight className="h-4 w-4" /></Btn></Link>
              ) : (
                <span className="rounded-lg bg-pine-800 px-4 py-2.5 text-[13.5px] font-semibold text-pine-100">Admissions are currently closed</span>
              )}
              <Link to="/apply/status"><Btn variant="outline" size="lg" className="!border-pine-300 !text-white hover:!bg-pine-800">Check my application</Btn></Link>
            </div>
          </div>
          <div className="hidden items-center justify-center md:flex">
            {logoUrl ? <img src={logoUrl} alt="" className="max-h-56 object-contain drop-shadow-lg" /> : <GraduationCap className="h-40 w-40 text-pine-600" />}
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-12">
        <h2 className="text-2xl font-bold tracking-tight text-pine-900">Why families choose us</h2>
        <div className="mt-6 grid gap-4 md:grid-cols-3">
          {highlights.slice(0, 6).map((h, i) => {
            const Icon = [BookOpen, Users, HeartHandshake][i % 3];
            return (
              <div key={i} className="rounded-xl border border-mist bg-card p-5 shadow-[0_1px_2px_rgba(13,33,26,0.05)]">
                <span className="grid h-10 w-10 place-items-center rounded-lg bg-pine-100 text-pine-700"><Icon className="h-5 w-5" /></span>
                <h3 className="mt-3 text-[16px] font-bold text-pine-900">{h.title}</h3>
                <p className="mt-1 text-[13.5px] leading-relaxed text-soft">{h.body}</p>
              </div>
            );
          })}
        </div>
      </section>

      {classes.length > 0 && (
        <section className="border-y border-mist bg-card">
          <div className="mx-auto max-w-6xl px-4 py-12">
            <h2 className="text-2xl font-bold tracking-tight text-pine-900">Classes we offer</h2>
            <div className="mt-5 flex flex-wrap gap-2">
              {classes.map((c) => (
                <span key={c.id} className="rounded-full border border-pine-200 bg-pine-50 px-4 py-1.5 text-[13.5px] font-semibold text-pine-800">{c.name}</span>
              ))}
            </div>
          </div>
        </section>
      )}

      <section className="mx-auto max-w-6xl px-4 py-12">
        <h2 className="text-2xl font-bold tracking-tight text-pine-900">How admission works</h2>
        <ol className="mt-6 grid gap-4 md:grid-cols-3">
          {[
            { icon: ClipboardList, title: "1. Apply online", body: "Fill in the short form with your child's and guardian's details." },
            { icon: ShieldCheck, title: "2. We review", body: "The admissions office reviews your application and contacts the guardian." },
            { icon: Check, title: "3. Registration", body: "Once approved, your child is registered and you receive portal access." },
          ].map((s) => (
            <li key={s.title} className="rounded-xl border border-mist bg-card p-5">
              <s.icon className="h-6 w-6 text-gold-600" />
              <h3 className="mt-2 text-[15px] font-bold text-pine-900">{s.title}</h3>
              <p className="mt-1 text-[13.5px] leading-relaxed text-soft">{s.body}</p>
            </li>
          ))}
        </ol>
        {open && <div className="mt-7"><Link to="/apply"><Btn variant="solid" size="lg">Start your application <ArrowRight className="h-4 w-4" /></Btn></Link></div>}
      </section>

      {hasContact && (
        <section className="border-t border-mist bg-card">
          <div className="mx-auto grid max-w-6xl gap-4 px-4 py-10 md:grid-cols-3">
            {contact.phone && <p className="flex items-center gap-2.5 text-[14px]"><Phone className="h-4 w-4 text-pine-700" /><a href={`tel:${contact.phone}`}>{contact.phone}</a></p>}
            {contact.email && <p className="flex items-center gap-2.5 text-[14px]"><Mail className="h-4 w-4 text-pine-700" /><a href={`mailto:${contact.email}`}>{contact.email}</a></p>}
            {contact.address && <p className="flex items-center gap-2.5 text-[14px]"><MapPin className="h-4 w-4 text-pine-700" />{contact.address}</p>}
          </div>
        </section>
      )}
    </PublicShell>
  );
}

/* ----------------------------------------------------------------- apply */

const EMPTY = {
  first_name: "", middle_name: "", last_name: "", gender: "", dob: "", previous_school: "",
  guardian_name: "", guardian_relation: "Father", guardian_phone: "", mother_name: "", email: "", address: "",
  applying_class_id: "", note: "", website: "",
};
type Form = typeof EMPTY;
const STEPS = ["Student", "Guardian", "Placement", "Review"];

async function postApplication(f: Form, elapsedMs: number): Promise<{ refNo: string; duplicate: boolean }> {
  const res = await fetch("/api/public-apply", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...f, elapsedMs }),
  });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j?.ok) throw new Error(j?.error?.message || "Could not submit your application. Please try again.");
  return { refNo: j.refNo, duplicate: Boolean(j.duplicate) };
}

export function ApplyPage() {
  const { name, content, logoUrl, classes } = usePublicSite();
  const open = content.admissionsOpen !== false;
  const [f, setF] = useState<Form>(EMPTY);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ refNo: string; duplicate: boolean } | null>(null);
  const [copied, setCopied] = useState(false);
  const startedAt = useRef(Date.now());
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));

  const phoneOk = /^[0-9+() -]{7,20}$/.test(f.guardian_phone.trim());
  const valid = [
    f.first_name.trim() && f.last_name.trim() && f.gender && f.dob && new Date(f.dob) <= new Date(),
    f.guardian_name.trim() && phoneOk,
    true,
    true,
  ];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (step < STEPS.length - 1) { if (valid[step]) setStep(step + 1); return; }
    setBusy(true); setError(null);
    try { setDone(await postApplication(f, Date.now() - startedAt.current)); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not submit."); }
    finally { setBusy(false); }
  };

  if (done) {
    return (
      <PublicShell name={name} logoUrl={logoUrl}>
        <main className="mx-auto max-w-xl px-4 py-14 text-center">
          <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-pine-100 text-pine-700"><Check className="h-7 w-7" /></span>
          <h1 className="mt-4 text-2xl font-bold text-pine-900">{done.duplicate ? "Application already received" : "Application received"}</h1>
          <p className="mt-2 text-[14px] text-soft">Keep this reference number. You will need it, with the guardian's phone number, to check progress.</p>
          <div className="mx-auto mt-5 flex w-fit items-center gap-3 rounded-xl border border-mist bg-card px-5 py-3">
            <span className="font-mono text-xl font-bold tracking-wider text-pine-900">{done.refNo}</span>
            <button type="button" aria-label="Copy reference" className="text-soft hover:text-pine-700"
              onClick={() => { void navigator.clipboard?.writeText(done.refNo); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
              {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            </button>
          </div>
          <div className="mt-7 flex justify-center gap-3">
            <Link to="/apply/status"><Btn variant="outline">Check status</Btn></Link>
            <Link to="/welcome"><Btn variant="solid">Back to home</Btn></Link>
          </div>
        </main>
      </PublicShell>
    );
  }

  const cls = classes.find((c) => c.id === f.applying_class_id)?.name;
  const rows: [string, string][] = [
    ["Student", [f.first_name, f.middle_name, f.last_name].filter(Boolean).join(" ")],
    ["Gender / Date of birth", `${f.gender} · ${f.dob}`],
    ["Previous school", f.previous_school || "—"],
    ["Guardian", `${f.guardian_name} (${f.guardian_relation})`],
    ["Guardian phone", f.guardian_phone],
    ["Applying for", cls || "—"],
  ];

  return (
    <PublicShell name={name} logoUrl={logoUrl}>
      <main className="mx-auto max-w-2xl px-4 py-10">
        <h1 className="text-2xl font-bold tracking-tight text-pine-900">Apply for admission</h1>
        <p className="mt-1 text-[13.5px] text-soft">Takes about three minutes. Fields marked * are required.</p>

        {!open ? (
          <div className="mt-6 rounded-xl border border-mist bg-card p-6 text-[14px]">Admissions are currently closed. Please check back later or contact the school office.</div>
        ) : (
          <>
            <ol className="mt-6 flex gap-2" aria-label="Progress">
              {STEPS.map((s, i) => (
                <li key={s} className={`flex-1 rounded-lg px-2 py-1.5 text-center text-[12px] font-semibold ${i === step ? "bg-pine-700 text-white" : i < step ? "bg-pine-100 text-pine-800" : "bg-card text-soft border border-mist"}`}>{s}</li>
              ))}
            </ol>

            <form onSubmit={submit} className="mt-5 space-y-4 rounded-xl border border-mist bg-card p-5">
              {/* honeypot — hidden from people, irresistible to bots */}
              <div aria-hidden="true" style={{ position: "absolute", left: "-9999px", width: 1, height: 1, overflow: "hidden" }}>
                <label>Website<input tabIndex={-1} autoComplete="off" value={f.website} onChange={set("website")} /></label>
              </div>

              {step === 0 && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="First name" required><TextInput value={f.first_name} onChange={set("first_name")} maxLength={60} autoComplete="given-name" /></Field>
                  <Field label="Middle name"><TextInput value={f.middle_name} onChange={set("middle_name")} maxLength={60} /></Field>
                  <Field label="Last name" required><TextInput value={f.last_name} onChange={set("last_name")} maxLength={60} autoComplete="family-name" /></Field>
                  <Field label="Gender" required>
                    <Select value={f.gender} onChange={set("gender")}><option value="">Select…</option><option value="Male">Male</option><option value="Female">Female</option></Select>
                  </Field>
                  <Field label="Date of birth" required><TextInput type="date" value={f.dob} max={new Date().toISOString().slice(0, 10)} onChange={set("dob")} /></Field>
                  <Field label="Previous school"><TextInput value={f.previous_school} onChange={set("previous_school")} maxLength={150} /></Field>
                </div>
              )}

              {step === 1 && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Guardian full name" required><TextInput value={f.guardian_name} onChange={set("guardian_name")} maxLength={100} /></Field>
                  <Field label="Relation">
                    <Select value={f.guardian_relation} onChange={set("guardian_relation")}><option>Father</option><option>Mother</option><option>Guardian</option></Select>
                  </Field>
                  <Field label="Guardian phone" required hint={f.guardian_phone && !phoneOk ? "Enter a valid phone number" : undefined}>
                    <TextInput type="tel" value={f.guardian_phone} onChange={set("guardian_phone")} maxLength={20} autoComplete="tel" />
                  </Field>
                  <Field label="Mother's name"><TextInput value={f.mother_name} onChange={set("mother_name")} maxLength={100} /></Field>
                  <Field label="Email"><TextInput type="email" value={f.email} onChange={set("email")} maxLength={120} /></Field>
                  <Field label="Home address"><TextInput value={f.address} onChange={set("address")} maxLength={200} /></Field>
                </div>
              )}

              {step === 2 && (
                <div className="space-y-4">
                  <Field label="Class applying for">
                    <Select value={f.applying_class_id} onChange={set("applying_class_id")}>
                      <option value="">Not sure / decide later</option>
                      {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </Select>
                  </Field>
                  <Field label="Anything else we should know?"><TextArea rows={4} value={f.note} onChange={set("note")} maxLength={500} /></Field>
                </div>
              )}

              {step === 3 && (
                <dl className="divide-y divide-mist text-[14px]">
                  {rows.map(([k, v]) => (
                    <div key={k} className="flex justify-between gap-4 py-2"><dt className="text-soft">{k}</dt><dd className="text-right font-semibold">{v}</dd></div>
                  ))}
                </dl>
              )}

              {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-[13px] font-medium text-red-700">{error}</p>}

              <div className="flex justify-between pt-1">
                <Btn type="button" variant="outline" disabled={step === 0 || busy} onClick={() => setStep(step - 1)}>Back</Btn>
                <Btn type="submit" variant="gold" disabled={!valid[step] || busy}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  {step === STEPS.length - 1 ? "Submit application" : "Continue"}
                </Btn>
              </div>
            </form>
          </>
        )}
      </main>
    </PublicShell>
  );
}

/* ---------------------------------------------------------------- status */

interface AppStatus { refNo: string; status: "pending" | "approved" | "rejected"; applicant: string; submittedAt: string; reason?: string | null }

export function ApplicationStatusPage() {
  const { name, logoUrl } = usePublicSite();
  const [ref, setRef] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [res, setRes] = useState<AppStatus | null>(null);

  const lookup = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null); setRes(null);
    try {
      const r = await fetch(`/api/public-apply?ref=${encodeURIComponent(ref.trim())}&phone=${encodeURIComponent(phone.trim())}`, { credentials: "same-origin" });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok) throw new Error(j?.error?.message || "Could not look that up.");
      setRes(j.application as AppStatus);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not look that up."); }
    finally { setBusy(false); }
  };

  const tone = res?.status === "approved" ? "bg-pine-100 text-pine-800" : res?.status === "rejected" ? "bg-red-50 text-red-700" : "bg-gold-100 text-gold-700";
  const label = res?.status === "approved" ? "Approved" : res?.status === "rejected" ? "Not accepted" : "Under review";

  return (
    <PublicShell name={name} logoUrl={logoUrl}>
      <main className="mx-auto max-w-md px-4 py-12">
        <h1 className="text-2xl font-bold tracking-tight text-pine-900">Check your application</h1>
        <form onSubmit={lookup} className="mt-5 space-y-4 rounded-xl border border-mist bg-card p-5">
          <Field label="Reference number" required><TextInput value={ref} onChange={(e) => setRef(e.target.value)} placeholder="APP-26-ABC123" autoCapitalize="characters" /></Field>
          <Field label="Guardian phone number" required><TextInput type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
          {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-[13px] font-medium text-red-700">{error}</p>}
          <Btn type="submit" variant="solid" className="w-full" disabled={busy || !ref.trim() || !phone.trim()}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} Check status
          </Btn>
        </form>
        {res && (
          <div className="mt-5 rounded-xl border border-mist bg-card p-5">
            <p className="text-[13px] text-soft">{res.applicant} · {res.refNo}</p>
            <span className={`mt-2 inline-block rounded-full px-3 py-1 text-[13px] font-bold ${tone}`}>{label}</span>
            {res.status === "pending" && <p className="mt-3 text-[13.5px] text-soft">Your application was received on {new Date(res.submittedAt).toLocaleDateString()}. We will contact the guardian soon.</p>}
            {res.status === "approved" && <p className="mt-3 text-[13.5px] text-soft">Congratulations. The school office will contact you about registration and portal access.</p>}
            {res.status === "rejected" && res.reason && <p className="mt-3 text-[13.5px] text-soft">Reason: {res.reason}</p>}
          </div>
        )}
      </main>
    </PublicShell>
  );
}
