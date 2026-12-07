import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  ArrowRight, BarChart3, BookOpen, CalendarCheck2, Check, ClipboardList, Copy, GraduationCap, HeartHandshake, Loader2, Mail, MapPin,
  Phone, Search, ShieldCheck, Sparkles, Star, Users, Wallet,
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
interface SiteStats { students: number; teachers: number; classes: number; subjects: number }
interface SiteMeta {
  school: { name: string; motto: string | null; siteContent: SiteContent | null } | null;
  classes: { id: string; name: string }[];
  stats: SiteStats | null;
}

const LOGO = "/logo-512.webp";

const DEFAULT_HIGHLIGHTS = [
  { title: "Caring teachers", body: "Supportive classrooms where every student is known by name and encouraged to grow." },
  { title: "Strong academics", body: "A structured curriculum with regular assessment and clear, honest progress reports." },
  { title: "Parents stay close", body: "Follow attendance, results and fees from your phone through the school portal." },
  { title: "Safe & organised", body: "Digital records, secure accounts and a school that runs on time." },
];
const HIGHLIGHT_ICONS = [HeartHandshake, BookOpen, Users, ShieldCheck, Sparkles, Star];

function usePublicSite() {
  const [meta, setMeta] = useState<SiteMeta | null>(null);
  const [branding, setBranding] = useState<PublicSchoolBranding | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    fetch("/api/public-apply?meta=1", { credentials: "same-origin" })
      .then((r) => r.json())
      .then((j) => { if (live && j?.ok) setMeta({ school: j.school ?? null, classes: j.classes ?? [], stats: j.stats ?? null }); else if (live) setFailed(true); })
      .catch(() => { if (live) setFailed(true); });
    apiPublicSchoolBranding().then((b) => { if (live) setBranding(b); });
    return () => { live = false; };
  }, []);
  const name = meta?.school?.name || branding?.schoolName || "Matif Mati Academy";
  const motto = meta?.school?.motto || branding?.motto || "";
  const content: SiteContent = meta?.school?.siteContent ?? {};
  return { name, motto, content, classes: meta?.classes ?? [], stats: meta?.stats ?? null, loading: !meta && !failed };
}

/* ---------------------------------------------------------- small pieces */

function Reveal({ children, delay = 0, className = "" }: { children: ReactNode; delay?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") { setOn(true); return; }
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setOn(true); io.disconnect(); } }, { threshold: 0.12 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      style={{ transitionDelay: `${delay}ms` }}
      className={`transition-all duration-700 ease-out motion-reduce:translate-y-0 motion-reduce:opacity-100 motion-reduce:transition-none ${on ? "translate-y-0 opacity-100" : "translate-y-7 opacity-0"} ${className}`}
    >
      {children}
    </div>
  );
}

function CountUp({ to }: { to: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const run = () => {
      const t0 = performance.now();
      const tick = (t: number) => {
        const p = Math.min(1, (t - t0) / 1200);
        setN(Math.round(to * (1 - Math.pow(1 - p, 3))));
        if (p < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    };
    if (typeof IntersectionObserver === "undefined") { setN(to); return; }
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { io.disconnect(); run(); } });
    io.observe(el);
    return () => io.disconnect();
  }, [to]);
  return <span ref={ref}>{n.toLocaleString()}</span>;
}

const CTA_PRIMARY = "inline-flex items-center justify-center gap-2 rounded-full bg-gold-400 px-6 py-3 text-[14.5px] font-bold text-ind-950 shadow-[0_8px_24px_-6px_rgba(238,183,63,0.7)] transition hover:-translate-y-0.5 hover:bg-gold-300 active:translate-y-0";
const CTA_GHOST = "inline-flex items-center justify-center gap-2 rounded-full border border-white/30 px-6 py-3 text-[14.5px] font-semibold text-white transition hover:bg-white/10";

/* ---------------------------------------------------------------- layout */

function PublicShell({ name, children, floatingApply = false }: { name: string; children: ReactNode; floatingApply?: boolean }) {
  useEffect(() => { document.title = name; }, [name]);
  return (
    <div className="min-h-screen bg-[#faf9ff] text-ink">
      <header className="sticky top-0 z-30 border-b border-ind-100 bg-white/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-2.5">
          <Link to="/welcome" className="flex min-w-0 items-center gap-2.5">
            <img src={LOGO} alt="" className="h-10 w-10 shrink-0 object-contain" />
            <span className="truncate font-display text-[16px] font-extrabold tracking-tight text-ind-900">{name}</span>
          </Link>
          <nav className="flex shrink-0 items-center gap-1 sm:gap-2">
            <Link to="/login" className="whitespace-nowrap rounded-full px-3 py-2 text-[13.5px] font-semibold text-ind-700 transition hover:bg-ind-50 sm:px-4"><span className="sm:hidden">Login</span><span className="hidden sm:inline">Portal login</span></Link>
            <Link to="/apply" className="whitespace-nowrap rounded-full bg-ind-600 px-3.5 py-2 text-[13.5px] font-bold text-white transition hover:bg-ind-700 sm:px-4">Apply<span className="hidden sm:inline">&nbsp;now</span></Link>
          </nav>
        </div>
      </header>
      {children}
      <footer className="bg-ind-950 text-ind-200">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-6 text-[12.5px]">
          <span className="flex items-center gap-2"><img src={LOGO} alt="" className="h-7 w-7 rounded-full bg-white p-0.5" />© {new Date().getFullYear()} {name}</span>
          <span className="flex gap-5"><Link to="/apply" className="hover:text-white">Apply</Link><Link to="/apply/status" className="hover:text-white">Check application</Link><Link to="/login" className="hover:text-white">Portal login</Link></span>
        </div>
      </footer>
      {floatingApply && (
        <Link to="/apply" className="fixed inset-x-4 bottom-4 z-30 flex items-center justify-center gap-2 rounded-full bg-gold-400 py-3.5 text-[15px] font-bold text-ind-950 shadow-[0_10px_30px_-8px_rgba(19,15,53,0.7)] sm:hidden">
          Apply for admission <ArrowRight className="h-4 w-4" />
        </Link>
      )}
    </div>
  );
}

/* --------------------------------------------------------------- landing */

export function LandingPage() {
  const { name, motto, content, classes, stats, loading } = usePublicSite();
  const open = content.admissionsOpen !== false;
  const highlights = content.highlights?.length ? content.highlights : DEFAULT_HIGHLIGHTS;
  const contact = content.contact ?? {};
  const hasContact = Boolean(contact.phone || contact.email || contact.address);
  const statItems = stats
    ? ([["Students", stats.students], ["Teachers", stats.teachers], ["Classes", stats.classes], ["Subjects", stats.subjects]] as [string, number][]).filter(([, v]) => v > 0)
    : [];

  return (
    <PublicShell name={name} floatingApply={open}>
      {/* HERO */}
      <section className="relative overflow-hidden bg-gradient-to-br from-ind-950 via-ind-800 to-ind-600 text-white">
        <div aria-hidden className="lp-drift absolute -left-24 top-10 h-72 w-72 rounded-full bg-ind-400/30 blur-3xl" />
        <div aria-hidden className="lp-drift absolute -right-20 bottom-0 h-80 w-80 rounded-full bg-gold-400/20 blur-3xl" style={{ animationDelay: "-6s" }} />
        <div aria-hidden className="absolute inset-0 opacity-[0.08]" style={{ backgroundImage: "radial-gradient(#fff 1px, transparent 1px)", backgroundSize: "22px 22px" }} />
        <div className="relative mx-auto grid max-w-6xl items-center gap-10 px-4 pb-24 pt-12 md:grid-cols-[1.15fr_1fr] md:pb-32 md:pt-20">
          <div>
            <p className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3.5 py-1.5 text-[11.5px] font-bold uppercase tracking-[0.18em] text-gold-300">
              <Sparkles className="h-3.5 w-3.5" /> {motto || "Education is Life"}
            </p>
            <h1 className="mt-5 font-display text-[40px] font-extrabold leading-[1.05] tracking-tight sm:text-5xl md:text-6xl">
              {loading ? "\u00a0" : name}
            </h1>
            <p className="mt-5 max-w-xl text-[16px] leading-relaxed text-ind-100">
              {content.about || "A school where every child is known, challenged and cared for. Apply online in a few minutes, track your application, and stay close to your child's progress through our parent portal."}
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              {open ? (
                <Link to="/apply" className={CTA_PRIMARY}>Apply for admission <ArrowRight className="h-4 w-4" /></Link>
              ) : (
                <span className="rounded-full bg-white/10 px-5 py-3 text-[14px] font-semibold text-ind-100">Admissions are currently closed</span>
              )}
              <Link to="/apply/status" className={CTA_GHOST}>Check my application</Link>
            </div>
            <ul className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-[13px] text-ind-200">
              {["Apply online in minutes", "Track your application", "Parent portal for results & fees"].map((t) => (
                <li key={t} className="flex items-center gap-1.5"><Check className="h-4 w-4 text-gold-300" />{t}</li>
              ))}
            </ul>
          </div>

          <div className="relative mx-auto grid aspect-square w-[78%] max-w-[420px] place-items-center md:w-full">
            <div aria-hidden className="lp-spin absolute inset-0 rounded-full border-2 border-dashed border-gold-300/60" />
            <div aria-hidden className="lp-spin-rev absolute inset-[9%] rounded-full border border-white/25" />
            <div aria-hidden className="absolute inset-[16%] rounded-full bg-gold-300/25 blur-2xl" />
            <div className="lp-float relative grid h-[68%] w-[68%] place-items-center rounded-full bg-white shadow-[0_30px_80px_-20px_rgba(10,6,40,0.8)] ring-8 ring-white/15">
              <img src={LOGO} alt={`${name} logo`} className="h-[88%] w-[88%] object-contain" />
            </div>
          </div>
        </div>
        <svg aria-hidden viewBox="0 0 1440 60" className="absolute bottom-[-1px] left-0 w-full text-[#faf9ff]" preserveAspectRatio="none"><path fill="currentColor" d="M0 60h1440V20C1200 55 960 0 720 18S240 58 0 20z" /></svg>
      </section>

      {/* STATS */}
      {statItems.length > 0 && (
        <section className="relative z-10 mx-auto -mt-6 max-w-5xl px-4">
          <Reveal>
            <div className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl bg-ind-100 shadow-[0_20px_50px_-20px_rgba(54,43,130,0.45)] md:grid-cols-4">
              {statItems.map(([label, value]) => (
                <div key={label} className="bg-white px-4 py-6 text-center">
                  <p className="font-display text-4xl font-extrabold text-ind-600"><CountUp to={value} /></p>
                  <p className="mt-1 text-[12px] font-bold uppercase tracking-[0.16em] text-soft">{label}</p>
                </div>
              ))}
            </div>
          </Reveal>
        </section>
      )}

      {/* WHY US */}
      <section className="mx-auto max-w-6xl px-4 py-16">
        <Reveal>
          <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-gold-700">Why families choose us</p>
          <h2 className="mt-2 max-w-xl font-display text-3xl font-extrabold tracking-tight text-ind-900 md:text-4xl">A school that grows with your child</h2>
        </Reveal>
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {highlights.slice(0, 8).map((h, i) => {
            const Icon = HIGHLIGHT_ICONS[i % HIGHLIGHT_ICONS.length];
            return (
              <Reveal key={i} delay={i * 80}>
                <div className="group h-full rounded-2xl border border-ind-100 bg-white p-5 transition duration-300 hover:-translate-y-1.5 hover:border-ind-300 hover:shadow-[0_18px_40px_-18px_rgba(80,64,184,0.45)]">
                  <span className="grid h-11 w-11 place-items-center rounded-xl bg-ind-50 text-ind-600 transition group-hover:bg-ind-600 group-hover:text-white"><Icon className="h-5 w-5" /></span>
                  <h3 className="mt-4 font-display text-[17px] font-bold text-ind-900">{h.title}</h3>
                  <p className="mt-1.5 text-[13.5px] leading-relaxed text-soft">{h.body}</p>
                </div>
              </Reveal>
            );
          })}
        </div>
      </section>

      {/* PARENT PORTAL */}
      <section className="bg-ind-50">
        <div className="mx-auto grid max-w-6xl items-center gap-10 px-4 py-16 md:grid-cols-2">
          <Reveal>
            <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-gold-700">Parent portal</p>
            <h2 className="mt-2 font-display text-3xl font-extrabold tracking-tight text-ind-900 md:text-4xl">Your child's school life, in your pocket</h2>
            <p className="mt-3 text-[15px] leading-relaxed text-soft">See attendance, published results, homework, announcements and fee payments any time, and message teachers directly. Once your child is admitted, you receive your login.</p>
            <ul className="mt-5 space-y-2.5 text-[14px] font-medium text-ind-900">
              {["Daily attendance & timetable", "Results the moment they are published", "Fee status and payment requests", "Announcements and events"].map((t) => (
                <li key={t} className="flex items-center gap-2.5"><span className="grid h-5 w-5 place-items-center rounded-full bg-ind-600 text-white"><Check className="h-3 w-3" /></span>{t}</li>
              ))}
            </ul>
            <Link to="/login" className="mt-6 inline-flex items-center gap-2 rounded-full bg-ind-600 px-5 py-2.5 text-[14px] font-bold text-white transition hover:bg-ind-700">Parent / student login <ArrowRight className="h-4 w-4" /></Link>
          </Reveal>

          <Reveal delay={120}>
            <div className="mx-auto w-full max-w-sm rounded-[28px] border border-ind-200 bg-white p-4 shadow-[0_30px_70px_-25px_rgba(54,43,130,0.5)]">
              <div className="flex items-center justify-between px-1 pb-3">
                <span className="flex items-center gap-2 text-[13px] font-bold text-ind-900"><img src={LOGO} alt="" className="h-6 w-6" />My child</span>
                <span className="rounded-full bg-ind-50 px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wider text-ind-600">Sample view</span>
              </div>
              {[
                { icon: CalendarCheck2, label: "Attendance", value: "96%", bar: 96, tone: "bg-emerald-500" },
                { icon: BarChart3, label: "Term average", value: "84%", bar: 84, tone: "bg-ind-500" },
                { icon: Wallet, label: "Fees paid", value: "75%", bar: 75, tone: "bg-gold-400" },
              ].map((r) => (
                <div key={r.label} className="mb-2.5 rounded-2xl bg-[#faf9ff] p-3.5">
                  <div className="flex items-center justify-between text-[13px] font-semibold text-ind-900">
                    <span className="flex items-center gap-2"><r.icon className="h-4 w-4 text-ind-500" />{r.label}</span><span>{r.value}</span>
                  </div>
                  <div className="mt-2 h-2 overflow-hidden rounded-full bg-ind-100"><div className={`h-full rounded-full ${r.tone}`} style={{ width: `${r.bar}%` }} /></div>
                </div>
              ))}
              <p className="px-1 pt-1 text-center text-[11px] text-soft">Illustration only. Real data appears after login.</p>
            </div>
          </Reveal>
        </div>
      </section>

      {/* CLASSES */}
      {classes.length > 0 && (
        <section className="mx-auto max-w-6xl px-4 py-16">
          <Reveal>
            <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-gold-700">Classes</p>
            <h2 className="mt-2 font-display text-3xl font-extrabold tracking-tight text-ind-900 md:text-4xl">Find the right class</h2>
          </Reveal>
          <div className="mt-7 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {classes.map((c, i) => (
              <Reveal key={c.id} delay={(i % 4) * 70}>
                <Link
                  to={open ? `/apply?class=${encodeURIComponent(c.id)}` : "/welcome"}
                  className="group flex items-center justify-between gap-2 rounded-2xl border border-ind-100 bg-white px-4 py-4 transition hover:border-ind-400 hover:bg-ind-600 hover:shadow-lg"
                >
                  <span className="flex items-center gap-2.5 text-[14.5px] font-bold text-ind-900 group-hover:text-white"><GraduationCap className="h-4 w-4 text-gold-600 group-hover:text-gold-300" />{c.name}</span>
                  {open && <ArrowRight className="h-4 w-4 -translate-x-1 text-ind-400 opacity-0 transition group-hover:translate-x-0 group-hover:text-white group-hover:opacity-100" />}
                </Link>
              </Reveal>
            ))}
          </div>
        </section>
      )}

      {/* HOW IT WORKS */}
      <section className="mx-auto max-w-6xl px-4 pb-16">
        <Reveal>
          <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-gold-700">Admission</p>
          <h2 className="mt-2 font-display text-3xl font-extrabold tracking-tight text-ind-900 md:text-4xl">Three simple steps</h2>
        </Reveal>
        <ol className="mt-8 grid gap-4 md:grid-cols-3">
          {[
            { icon: ClipboardList, title: "Apply online", body: "Fill in the short form with your child's and guardian's details. It takes about three minutes." },
            { icon: ShieldCheck, title: "We review", body: "The admissions office reviews your application and contacts the guardian. Track it with your reference number." },
            { icon: Check, title: "Welcome to school", body: "Once approved, your child is registered, placed in a class, and you receive portal access." },
          ].map((s, i) => (
            <Reveal key={s.title} delay={i * 100}>
              <li className="relative h-full list-none rounded-2xl border border-ind-100 bg-white p-6">
                <span className="absolute -top-3 left-5 grid h-7 w-7 place-items-center rounded-full bg-gold-400 font-display text-[13px] font-extrabold text-ind-950">{i + 1}</span>
                <s.icon className="mt-2 h-7 w-7 text-ind-500" />
                <h3 className="mt-3 font-display text-[17px] font-bold text-ind-900">{s.title}</h3>
                <p className="mt-1.5 text-[13.5px] leading-relaxed text-soft">{s.body}</p>
              </li>
            </Reveal>
          ))}
        </ol>
      </section>

      {/* CTA BAND */}
      {open && (
        <section className="px-4 pb-16">
          <Reveal>
            <div className="relative mx-auto max-w-6xl overflow-hidden rounded-3xl bg-gradient-to-r from-ind-700 to-ind-500 px-6 py-12 text-center text-white md:px-12">
              <img aria-hidden src={LOGO} alt="" className="lp-spin pointer-events-none absolute -right-16 -top-16 h-64 w-64 opacity-10" />
              <h2 className="relative font-display text-3xl font-extrabold tracking-tight md:text-4xl">Ready to join the Matif Mati family?</h2>
              <p className="relative mx-auto mt-3 max-w-lg text-[15px] text-ind-100">Applications take just a few minutes. Start today and we will take it from there.</p>
              <Link to="/apply" className={`${CTA_PRIMARY} relative mt-6`}>Start your application <ArrowRight className="h-4 w-4" /></Link>
            </div>
          </Reveal>
        </section>
      )}

      {/* CONTACT */}
      {hasContact && (
        <section className="border-t border-ind-100 bg-white">
          <div className="mx-auto grid max-w-6xl gap-5 px-4 py-10 md:grid-cols-3">
            {contact.phone && <a href={`tel:${contact.phone}`} className="flex items-center gap-3 text-[14.5px] font-medium text-ind-900"><span className="grid h-10 w-10 place-items-center rounded-full bg-ind-50 text-ind-600"><Phone className="h-4 w-4" /></span>{contact.phone}</a>}
            {contact.email && <a href={`mailto:${contact.email}`} className="flex items-center gap-3 text-[14.5px] font-medium text-ind-900"><span className="grid h-10 w-10 place-items-center rounded-full bg-ind-50 text-ind-600"><Mail className="h-4 w-4" /></span>{contact.email}</a>}
            {contact.address && <p className="flex items-center gap-3 text-[14.5px] font-medium text-ind-900"><span className="grid h-10 w-10 place-items-center rounded-full bg-ind-50 text-ind-600"><MapPin className="h-4 w-4" /></span>{contact.address}</p>}
          </div>
        </section>
      )}
      <div className="h-16 bg-ind-950 sm:hidden" aria-hidden />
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
  const { name, content, classes } = usePublicSite();
  const [sp] = useSearchParams();
  const open = content.admissionsOpen !== false;
  const [f, setF] = useState<Form>(() => ({ ...EMPTY, applying_class_id: sp.get("class") ?? "" }));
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
      <PublicShell name={name}>
        <main className="mx-auto max-w-xl px-4 py-14 text-center">
          <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-ind-100 text-ind-600"><Check className="h-7 w-7" /></span>
          <h1 className="mt-4 text-2xl font-bold text-ind-900">{done.duplicate ? "Application already received" : "Application received"}</h1>
          <p className="mt-2 text-[14px] text-soft">Keep this reference number. You will need it, with the guardian's phone number, to check progress.</p>
          <div className="mx-auto mt-5 flex w-fit items-center gap-3 rounded-xl border border-mist bg-card px-5 py-3">
            <span className="font-mono text-xl font-bold tracking-wider text-ind-900">{done.refNo}</span>
            <button type="button" aria-label="Copy reference" className="text-soft hover:text-ind-600"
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
    <PublicShell name={name}>
      <main className="mx-auto max-w-2xl px-4 py-10">
        <h1 className="text-2xl font-bold tracking-tight text-ind-900">Apply for admission</h1>
        <p className="mt-1 text-[13.5px] text-soft">Takes about three minutes. Fields marked * are required.</p>

        {!open ? (
          <div className="mt-6 rounded-xl border border-mist bg-card p-6 text-[14px]">Admissions are currently closed. Please check back later or contact the school office.</div>
        ) : (
          <>
            <ol className="mt-6 flex gap-2" aria-label="Progress">
              {STEPS.map((s, i) => (
                <li key={s} className={`flex-1 rounded-lg px-2 py-1.5 text-center text-[12px] font-semibold ${i === step ? "bg-ind-600 text-white" : i < step ? "bg-ind-100 text-ind-800" : "bg-card text-soft border border-mist"}`}>{s}</li>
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
  const { name } = usePublicSite();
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

  const tone = res?.status === "approved" ? "bg-ind-100 text-ind-800" : res?.status === "rejected" ? "bg-red-50 text-red-700" : "bg-gold-100 text-gold-700";
  const label = res?.status === "approved" ? "Approved" : res?.status === "rejected" ? "Not accepted" : "Under review";

  return (
    <PublicShell name={name}>
      <main className="mx-auto max-w-md px-4 py-12">
        <h1 className="text-2xl font-bold tracking-tight text-ind-900">Check your application</h1>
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
