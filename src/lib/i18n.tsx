import { useSyncExternalStore, type ReactNode } from "react";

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

    // buttons & actions
    "Cancel": "Dhiisi", "Close": "Cufi", "Save": "Olkaa'i", "Save changes": "Jijjiirama olkaa'i",
    "Restore": "Deebisi", "Publish": "Ifa baasi", "Edit": "Gulaali", "Done": "Raawwatameera",
    "Archive": "Kuusi", "Retry": "Irra deebi'i yaali", "Go back": "Deebi'i", "Resolve": "Furi",
    "Dismiss": "Kuffisi", "Delete": "Haqi", "Add": "Dabali", "Search": "Barbaadi", "Submit": "Ergi",
    "Confirm": "Mirkaneessi", "Back": "Duubatti", "Next": "Itti aanu", "Print": "Maxxansi",
    "Download": "Buufadhu", "Export": "Ala baasi", "Reset": "Haaromsi", "Apply": "Hojiirra oolchi",
    "Create": "Uumi", "Update": "Haaromsi", "View": "Ilaali", "Remove": "Baasi", "Yes": "Eeyyee", "No": "Lakkii",
    "Show all subjects": "Gosoota barnootaa hunda agarsiisi",
    // fields & table headers
    "Section": "Damee", "Class": "Kutaa", "Grade": "Giraadii", "Subject": "Gosa barnootaa", "Reason": "Sababa",
    "Title": "Mataduree", "Phone": "Bilbila", "Name": "Maqaa", "Middle name": "Maqaa abbaa",
    "Last name": "Maqaa akaakayyuu", "First name": "Maqaa jalqabaa", "Full name": "Maqaa guutuu",
    "Guardian phone": "Bilbila kunuunsaa", "Guardian name": "Maqaa kunuunsaa", "Guardian": "Kunuunsaa",
    "Description": "Ibsa", "Child": "Daa'ima", "Term": "Yeroo barnootaa", "Temporary password": "Jecha iccitii yeroo",
    "Teacher": "Barsiisaa", "Previous school": "Mana barumsaa duraanii", "Present": "Jira", "Absent": "Hin jiru",
    "Late": "Baree", "Outstanding": "Hafe", "New password": "Jecha iccitii haaraa", "Gender": "Saala",
    "Email": "Imeelii", "Due date": "Guyyaa xumuraa", "Date": "Guyyaa", "Date of birth": "Guyyaa dhaloota",
    "Category": "Gosa", "Billed": "Herregame", "Average grade": "Giddugaleessa qabxii",
    "Admission date": "Guyyaa galmeessaa", "Weight %": "Ulfaatina %", "Unmarked": "Hin galmoofne",
    "Paid": "Kaffalame", "Amount": "Hanga", "Status": "Haala", "Student": "Barataa", "Role": "Gahee",
    "Total": "Waliigala", "Score": "Qabxii", "Rank": "Sadarkaa", "Max": "Olaanaa", "Remark": "Yaada",
    "Period": "Sa'aatii", "When": "Yoom", "Item": "Wanta", "User": "Fayyadamaa", "Users": "Fayyadamtoota",
    "Submitted": "Ergame", "Permissions": "Hayyamawwan",
    // kickers & titles
    "Results": "Bu'aa", "Finance": "Faayinaansii", "System": "Sirna", "Teacher workspace": "Iddoo hojii barsiisaa",
    "Student workspace": "Iddoo hojii barataa", "Family workspace": "Iddoo hojii maatii",
    "Examination": "Qormaata", "Report card": "Kaardii bu'aa", "Academic calendar": "Kaalaandarii barnootaa",
    "School calendar": "Kaalaandarii mana barumsaa", "Admin only": "Bulchaa qofa", "Working days": "Guyyoota hojii",
    "Receipt": "Ragaa kaffaltii", "Periods": "Sa'aatiiwwan", "Teacher assignments": "Ramaddii barsiisotaa",
    "No students match": "Barattoonni wal hin simne", "No classes yet": "Kutaan tokko iyyuu hin jiru",
    "No homework yet": "Hojiin manaa hin jiru", "No teachers yet": "Barsiisaan hin jiru",
    "No subjects yet": "Gosti barnootaa hin jiru", "Nothing to review": "Wanti ilaalamu hin jiru",
    "Select a conversation": "Haasaa filadhu", "Results unavailable": "Bu'aan hin argamu",
    // status chips
    "pending": "eegaa jira", "Overdue": "Yeroon darbe", "Available": "Argama", "Pinned": "Maxxanfame",
    "not started": "hin jalqabamne",
    // placeholders
    "Search chats…": "Haasaawwan barbaadi…", "Message…": "Ergaa…", "Search name or student ID…": "Maqaa ykn ID barataa barbaadi…",
    "Student name…": "Maqaa barataa…", "Optional details…": "Bal'ina filannoo…", "Bank name": "Maqaa baankii",
    "Search by name or username…": "Maqaa ykn maqaa fayyadamaa barbaadi…", "Write the announcement…": "Beeksisa barreessi…",
    "Your school name": "Maqaa mana barumsaa kee", "Your school motto": "Jecha qajeelchaa mana barumsaa kee",
    // short descriptions
    "this year": "waggaa kana", "Upcoming events and key dates.": "Taateewwan dhufan fi guyyoota ijoo.",
    "Only published results are shown here.": "Bu'aan ifa baafame qofa as agarsiifama.",
    "Fee ledgers for your registered children.": "Galmee kaffaltii ijoollee galmaa'an keetii.",
    "Official school notices, presented clearly for every audience.": "Beeksisoota mana barumsaa seera qabeessa, hunda biratti ifatti dhiyaatan.",
    "Mark it done once you've submitted it in class.": "Kutaa keessatti erga ergitee booda raawwatameera jedhii mallatteessi.",
    "What's been set for your child's class.": "Kutaa ijoollee keetiif wanta kenname.",
    "Set homework for a class & subject, and track who's submitted.": "Kutaa fi gosa barnootaatiif hojii manaa kenni, eenyutu akka ergee hordofi.",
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

    "Cancel": "ተው", "Close": "ዝጋ", "Save": "አስቀምጥ", "Save changes": "ለውጦችን አስቀምጥ",
    "Restore": "መልስ", "Publish": "ይፋ አድርግ", "Edit": "አርትዕ", "Done": "ተጠናቋል",
    "Archive": "በማህደር አስቀምጥ", "Retry": "እንደገና ሞክር", "Go back": "ተመለስ", "Resolve": "ፍታ",
    "Dismiss": "ውድቅ አድርግ", "Delete": "ሰርዝ", "Add": "ጨምር", "Search": "ፈልግ", "Submit": "አስገባ",
    "Confirm": "አረጋግጥ", "Back": "ተመለስ", "Next": "ቀጣይ", "Print": "አትም",
    "Download": "አውርድ", "Export": "ላክ", "Reset": "ዳግም አስጀምር", "Apply": "ተግብር",
    "Create": "ፍጠር", "Update": "አዘምን", "View": "እይ", "Remove": "አስወግድ", "Yes": "አዎ", "No": "አይ",
    "Show all subjects": "ሁሉንም የትምህርት ዓይነቶች አሳይ",
    "Section": "ንዑስ ክፍል", "Class": "ክፍል", "Grade": "ደረጃ", "Subject": "የትምህርት ዓይነት", "Reason": "ምክንያት",
    "Title": "ርዕስ", "Phone": "ስልክ", "Name": "ስም", "Middle name": "የአባት ስም",
    "Last name": "የአያት ስም", "First name": "የመጀመሪያ ስም", "Full name": "ሙሉ ስም",
    "Guardian phone": "የአሳዳጊ ስልክ", "Guardian name": "የአሳዳጊ ስም", "Guardian": "አሳዳጊ",
    "Description": "መግለጫ", "Child": "ልጅ", "Term": "የትምህርት ወቅት", "Temporary password": "ጊዜያዊ የይለፍ ቃል",
    "Teacher": "መምህር", "Previous school": "የቀድሞ ትምህርት ቤት", "Present": "ተገኝቷል", "Absent": "ቀርቷል",
    "Late": "ዘግይቷል", "Outstanding": "ቀሪ", "New password": "አዲስ የይለፍ ቃል", "Gender": "ጾታ",
    "Email": "ኢሜይል", "Due date": "የመጨረሻ ቀን", "Date": "ቀን", "Date of birth": "የትውልድ ቀን",
    "Category": "ምድብ", "Billed": "የተጠየቀ", "Average grade": "አማካይ ውጤት",
    "Admission date": "የመግቢያ ቀን", "Weight %": "ክብደት %", "Unmarked": "ያልተመዘገበ",
    "Paid": "ተከፍሏል", "Amount": "መጠን", "Status": "ሁኔታ", "Student": "ተማሪ", "Role": "ሚና",
    "Total": "ጠቅላላ", "Score": "ነጥብ", "Rank": "ተራ", "Max": "ከፍተኛ", "Remark": "አስተያየት",
    "Period": "ክፍለ ጊዜ", "When": "መቼ", "Item": "ንጥል", "User": "ተጠቃሚ", "Users": "ተጠቃሚዎች",
    "Submitted": "ገብቷል", "Permissions": "ፈቃዶች",
    "Results": "ውጤቶች", "Finance": "ፋይናንስ", "System": "ሲስተም", "Teacher workspace": "የመምህር የሥራ ቦታ",
    "Student workspace": "የተማሪ የሥራ ቦታ", "Family workspace": "የቤተሰብ የሥራ ቦታ",
    "Examination": "ፈተና", "Report card": "የውጤት ካርድ", "Academic calendar": "የትምህርት ዘመን ቀን መቁጠሪያ",
    "School calendar": "የትምህርት ቤት ቀን መቁጠሪያ", "Admin only": "ለአስተዳዳሪ ብቻ", "Working days": "የሥራ ቀናት",
    "Receipt": "ደረሰኝ", "Periods": "ክፍለ ጊዜዎች", "Teacher assignments": "የመምህራን ምደባ",
    "No students match": "ምንም ተማሪ አልተገኘም", "No classes yet": "ገና ምንም ክፍል የለም",
    "No homework yet": "ገና ምንም የቤት ሥራ የለም", "No teachers yet": "ገና ምንም መምህር የለም",
    "No subjects yet": "ገና ምንም የትምህርት ዓይነት የለም", "Nothing to review": "የሚገመገም ነገር የለም",
    "Select a conversation": "ውይይት ይምረጡ", "Results unavailable": "ውጤቶች አይገኙም",
    "pending": "በመጠባበቅ ላይ", "Overdue": "ጊዜው አልፏል", "Available": "ይገኛል", "Pinned": "ተሰክቷል",
    "not started": "አልተጀመረም",
    "Search chats…": "ውይይቶችን ፈልግ…", "Message…": "መልዕክት…", "Search name or student ID…": "ስም ወይም የተማሪ መታወቂያ ፈልግ…",
    "Student name…": "የተማሪ ስም…", "Optional details…": "አማራጭ ዝርዝር…", "Bank name": "የባንክ ስም",
    "Search by name or username…": "በስም ወይም በተጠቃሚ ስም ፈልግ…", "Write the announcement…": "ማስታወቂያውን ጻፍ…",
    "Your school name": "የትምህርት ቤትዎ ስም", "Your school motto": "የትምህርት ቤትዎ መሪ ቃል",
    "this year": "በዚህ ዓመት", "Upcoming events and key dates.": "የሚመጡ ዝግጅቶች እና ቁልፍ ቀናት።",
    "Only published results are shown here.": "እዚህ የሚታዩት ይፋ የተደረጉ ውጤቶች ብቻ ናቸው።",
    "Fee ledgers for your registered children.": "ለተመዘገቡ ልጆችዎ የክፍያ መዝገቦች።",
    "Official school notices, presented clearly for every audience.": "ይፋዊ የትምህርት ቤት ማስታወቂያዎች፣ ለሁሉም ሰው በግልጽ የቀረቡ።",
    "Mark it done once you've submitted it in class.": "በክፍል ውስጥ ካስገቡ በኋላ እንደተጠናቀቀ ምልክት ያድርጉ።",
    "What's been set for your child's class.": "ለልጅዎ ክፍል የተሰጠው።",
    "Set homework for a class & subject, and track who's submitted.": "ለክፍል እና ለትምህርት ዓይነት የቤት ሥራ ስጥ፣ ማን እንዳስገባ ተከታተል።",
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

/** Like useT, plus tx() which translates plain-string nodes (and strings inside arrays) and leaves other nodes untouched. */
export function useTx() {
  const { t, lang } = useT();
  const tx = (n: ReactNode): ReactNode => {
    if (typeof n === "string") {
      const core = n.trim();
      if (!core) return n;
      const out = t(core);
      return out === core ? n : n.replace(core, out);
    }
    if (Array.isArray(n)) return n.map((c) => tx(c));
    return n;
  };
  return { t, tx, lang };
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
