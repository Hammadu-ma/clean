import { useSyncExternalStore } from "react";

/**
 * Lightweight UI translations (basics only: navigation, sign-in, shell).
 * English strings are the keys; anything without a translation falls back to
 * the English text, so untranslated screens keep working unchanged.
 */
export type Lang = "en" | "om" | "am";

export const LANGS: { code: Lang; label: string }[] = [
  { code: "en", label: "English" },
  { code: "om", label: "Afaan Oromoo" },
  { code: "am", label: "አማርኛ" },
];

const STORAGE_KEY = "app.lang";

const DICT: Record<Exclude<Lang, "en">, Record<string, string>> = {
  om: {
    // nav groups
    "Front office": "Ofiisii fuulduraa", "People": "Namoota", "Academics": "Barnoota",
    "Administration": "Bulchiinsa", "Communication": "Quunnamtii", "Account": "Akaawuntii",
    "Overview": "Walii galtee", "Teaching": "Barsiisuu", "Learning": "Barachuu", "Family": "Maatii",
    "Additional access": "Hayyama dabalataa",
    // nav items
    "Dashboard": "Daashboordii", "Inbox & updates": "Ergaa fi odeeffannoo", "Students": "Barattoota",
    "Teachers": "Barsiisota", "Families": "Maatiiwwan", "Academic years": "Waggoota barnootaa",
    "Grade configuration": "Qindaa'ina madaallii", "Classes & sections": "Kutaalee fi damee",
    "Timetable": "Sagantaa sa'aatii", "Mark entry": "Galmeessa qabxii", "Assignments": "Hojii kenname",
    "Homework": "Hojii manaa", "Reports": "Gabaasota", "Attendance": "Argama", "Fees": "Kaffaltii",
    "Users & roles": "Fayyadamtoota fi gahee", "Roles & permissions": "Gahee fi hayyama",
    "Audit log": "Galmee sakatta'iinsaa", "School settings": "Qindaa'ina mana barumsaa",
    "Moderation": "To'annoo", "My profile": "Piroofaayilii koo", "My classes": "Kutaalee koo",
    "My students": "Barattoota koo", "My grades": "Qabxii koo", "My attendance": "Argama koo",
    "My assignments": "Hojii kenname koo", "My homework": "Hojii manaa koo", "My children": "Ijoollee koo",
    "Grades": "Qabxiiwwan",
    // shell
    "Academic year": "Waggaa barnootaa", "Active": "Hojiirra", "Archived": "Kuusame", "active": "hojiirra",
    "Language": "Afaan", "Notifications": "Beeksisawwan",
    // sign-in
    "Secure school portal": "Poortaalii mana barumsaa amansiisaa", "Sign in": "Seeni",
    "Who's signing in today?": "Har'a eenyutu seenaa jira?",
    "Your school workspace loads automatically after authentication.": "Erga mirkaneeffatee booda iddoon hojii mana barumsaa kee ofumaan banama.",
    "Username": "Maqaa fayyadamaa", "Password": "Jecha iccitii", "Authenticating…": "Mirkaneessaa jira…",
    "Access denied": "Hayyamni hin jiru",
    "This route is protected by role-based authorization.": "Karaan kun hayyama gahee irratti hundaa'een eegameera.",
    "Sign in as another user": "Fayyadamaa biroon seeni",
  },
  am: {
    "Front office": "የፊት ጽ/ቤት", "People": "ሰዎች", "Academics": "ትምህርት",
    "Administration": "አስተዳደር", "Communication": "ግንኙነት", "Account": "መለያ",
    "Overview": "አጠቃላይ እይታ", "Teaching": "ማስተማር", "Learning": "መማር", "Family": "ቤተሰብ",
    "Additional access": "ተጨማሪ መዳረሻ",
    "Dashboard": "ዳሽቦርድ", "Inbox & updates": "መልዕክቶች እና ዝማኔዎች", "Students": "ተማሪዎች",
    "Teachers": "መምህራን", "Families": "ቤተሰቦች", "Academic years": "የትምህርት ዘመናት",
    "Grade configuration": "የውጤት ውቅር", "Classes & sections": "ክፍሎች እና ንዑስ ክፍሎች",
    "Timetable": "የክፍለ ጊዜ ሰንጠረዥ", "Mark entry": "ውጤት ማስገቢያ", "Assignments": "ምደባዎች",
    "Homework": "የቤት ሥራ", "Reports": "ሪፖርቶች", "Attendance": "መገኘት", "Fees": "ክፍያዎች",
    "Users & roles": "ተጠቃሚዎች እና ሚናዎች", "Roles & permissions": "ሚናዎች እና ፈቃዶች",
    "Audit log": "የኦዲት መዝገብ", "School settings": "የትምህርት ቤት ቅንብሮች",
    "Moderation": "ቁጥጥር", "My profile": "መገለጫዬ", "My classes": "ክፍሎቼ",
    "My students": "ተማሪዎቼ", "My grades": "ውጤቴ", "My attendance": "የእኔ መገኘት",
    "My assignments": "ምደባዎቼ", "My homework": "የቤት ሥራዬ", "My children": "ልጆቼ",
    "Grades": "ውጤቶች",
    "Academic year": "የትምህርት ዘመን", "Active": "ንቁ", "Archived": "በማህደር", "active": "ንቁ",
    "Language": "ቋንቋ", "Notifications": "ማሳወቂያዎች",
    "Secure school portal": "ደህንነቱ የተጠበቀ የትምህርት ቤት መግቢያ", "Sign in": "ይግቡ",
    "Who's signing in today?": "ዛሬ ማን እየገባ ነው?",
    "Your school workspace loads automatically after authentication.": "ከማረጋገጫ በኋላ የትምህርት ቤትዎ የሥራ ቦታ በራስ-ሰር ይከፈታል።",
    "Username": "የተጠቃሚ ስም", "Password": "የይለፍ ቃል", "Authenticating…": "በማረጋገጥ ላይ…",
    "Access denied": "መዳረሻ ተከልክሏል",
    "This route is protected by role-based authorization.": "ይህ መንገድ በሚና ላይ በተመሰረተ ፈቃድ ተጠብቋል።",
    "Sign in as another user": "እንደ ሌላ ተጠቃሚ ይግቡ",
  },
};

function readLang(): Lang {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === "om" || v === "am" || v === "en") return v;
  } catch { /* storage unavailable */ }
  return "en";
}

let current: Lang = readLang();
const listeners = new Set<() => void>();
if (typeof document !== "undefined") document.documentElement.lang = current === "om" ? "om" : current;

export function setLang(l: Lang) {
  current = l;
  try { localStorage.setItem(STORAGE_KEY, l); } catch { /* ignore */ }
  if (typeof document !== "undefined") document.documentElement.lang = l;
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Returns a translate function; components re-render when the language changes. */
export function useT() {
  const lang = useSyncExternalStore(subscribe, () => current, () => "en" as Lang);
  return { lang, t: (s: string) => (lang === "en" ? s : DICT[lang][s] ?? s) };
}

export function LanguageSwitch({ className = "" }: { className?: string }) {
  const { lang, t } = useT();
  return (
    <select
      value={lang}
      onChange={(e) => setLang(e.target.value as Lang)}
      aria-label={t("Language")}
      title={t("Language")}
      className={`cursor-pointer rounded-lg border border-pine-300 bg-pine-50 px-2 py-1.5 text-[11.5px] font-semibold text-pine-800 outline-none transition-colors hover:border-pine-500 ${className}`}
    >
      {LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
    </select>
  );
}
