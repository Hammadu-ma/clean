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
    "To hand in": "Kan dhiyeessuu qabdu",
    "My timetable today": "Sagantaa sa'aatii koo har'aa",
    "My teachers": "Barsiisota koo",
    "My circle": "Namoota koo",
    "Latest results": "Bu'aa haaraa",
    "In progress": "Adeemsa irra",
    "Complete": "Xumurameera",
    "Homework due": "Hojii manaa yeroon isaa ga'e",
    "pending submission": "ergamuu eegaa jira",
    "all handed in": "hundi ergameera",
    "Full grades": "Qabxiiwwan guutuu",
    "All grades": "Qabxiiwwan hunda",
    "Fees outstanding": "Kaffaltii hafe",
    "Clear": "Hin hafne",
    "Class & section": "Kutaa fi damee",
    "Nothing pending — nice work.": "Wanti eegu hin jiru — hojii gaarii!",
    "No lessons today — enjoy the day!": "Har'a barnoonni hin jiru — guyyaa gammachuu!",
    "No published results yet this term.": "Yeroo kana bu'aan ifa baafame hin jiru.",
    "No enrollment on record.": "Galmeen galmeessaa hin jiru.",
    "No children linked yet": "Ijoolleen walqabate hin jiru",
    "No children linked": "Ijoolleen walqabate hin jiru",
    "No linked student record was found.": "Galmeen barataa walqabate hin argamne.",
    "Your account isn't linked to a student record. Ask the front office to connect it.": "Akaawuntiin kee galmee barataa waliin hin walqabatne. Akka walqabsiisu ofiisii fuulduraa gaafadhu.",
    "You don't have permission to view fees.": "Kaffaltii ilaaluuf hayyama hin qabdu.",
    "The front office connects guardian accounts to student records. Once linked, your children appear here instantly.": "Ofiisiin fuulduraa akaawuntii kunuunsaa galmee barattootaa waliin walqabsiisa. Erga walqabsiifamee booda ijoolleen kee as battalumatti mul'atu.",
    "Contact the school office if this doesn't look right.": "Kun sirrii yoo hin fakkaanne ofiisii mana barumsaa quunnamaa.",
    "Homework set by your teachers will appear here.": "Hojiin manaa barsiisonni kee kennan as mul'ata.",
    "Homework set by teachers will appear here.": "Hojiin manaa barsiisonni kennan as mul'ata.",
    "Pending homework": "Hojii manaa eegu",
    "Pending": "Eegaa jira",
    "All": "Hundumaa",
    "Mark done": "Raawwatame jedhii mallatteessi",
    "All handed in": "Hundi ergameera",
    "All handed in.": "Hundi ergameera",
    "Calendar": "Kaalaandarii",
    "Gregorian": "Gregoorii",
    "Ethiopian": "Itoophiyaa",
    "Preferences": "Filannoo",
    "Today": "Har'a",
    "Yesterday": "Kaleessa",
    "Staff attendance": "Argama hojjettootaa",
    "Staff check-in": "Galmeessa hojjettootaa",
    "Daily QR": "QR guyyaa guyyaa",
    "Register": "Galmee",
    "Summary": "Cuunfaa",
    "Checked in": "Galmaa'aniiru",
    "Not scanned": "Hin iskaanne",
    "Excused": "Hayyamameera",
    "Manual": "Harkaan",
    "How": "Akkamitti",
    "Mark manually": "Harkaan mallatteessi",
    "Show full screen": "Iskiriina guutuutti agarsiisi",
    "Copy link": "Geessituu waraabi",
    "New code": "Koodii haaraa",
    "How it works": "Akkamitti hojjata",
    "Scan to check in": "Galmaa'uuf iskaan godhi",
    "Could not check you in": "Si galmeessuun hin danda'amne",
    "You're checked in": "Galmaa'tee jirta",
    "You're already checked in today": "Har'a duraanuu galmaa'tee jirta",
    "Not checked in yet today": "Har'a hin galmaa'in",
    "Checking you in…": "Si galmeessaa jira…",
    "My last 30 days": "Guyyoota 30 darbanii koo",
    "No check-ins recorded yet.": "Galmeen hin jiru.",
    "Loading…": "Fe'aa jira…",
    "Days": "Guyyoota",
    "From": "Irraa",
    "To": "Hanga",
    "Generate a new QR code?": "QR haaraa uumamu?",
    "Generate new code": "Koodii haaraa uumi",
    "Open your phone camera and point it at the QR code shown by the admin office.": "Kaameraa bilbila kee bantee QR ofiisii bulchiinsaa agarsiise irratti kaa'i.",
    "Scan the QR code shown by the admin office to mark yourself present for today.": "QR ofiisii bulchiinsaa agarsiisu iskaan godhii har'a argamuu kee mirkaneessi.",
    "Scan QR code": "QR iskaan godhi",
    "Scan the check-in QR": "QR galmeessaa iskaan godhi",
    "Point the camera at the QR code shown by the admin office.": "Kaameraa QR ofiisii bulchiinsaa agarsiise irratti kaa'i.",
    "That QR code isn't a check-in code.": "QR kun koodii galmeessaa miti.",
    "No camera was found on this device.": "Kaameraan meeshaa kana irratti hin argamne.",
    "Camera access was blocked. Allow the camera for this site in your browser settings, then try again.": "Kaameraa fayyadamuun dhorkameera. Sirna biraawuzarii keessatti saayitii kanaaf hayyami, ergasii deebi'ii yaali.",
    "Could not start the camera. Close other apps that may be using it and try again.": "Kaameraa jalqabuun hin danda'amne. Appii kaameraa fayyadamu cufiitii deebi'ii yaali.",
    "This browser can't open the camera. Scan the code with your phone's camera app instead.": "Biraawuzariin kun kaameraa banuu hin danda'u. Bakka isaa appii kaameraa bilbila keetiin iskaan godhi.",
    "Existing people": "Namoota duraan jiran",
    "Add logins for existing people": "Namoota duraan jiraniif seensa dabali",
    "Guardians": "Kunuunsitoota",
    "Select all": "Hunda filadhu",
    "selected": "filatameera",
    "Details": "Bal'ina",
    "All classes": "Kutaalee hunda",
    "Set login": "Seensa kenni",
    "Nobody to show": "Namni agarsiifamu hin jiru",
    "Next: usernames & passwords": "Itti aanu: maqaa fayyadamaa fi jecha iccitii",
    "New passwords": "Jechoota iccitii haaraa",
    "Download Excel": "Eksel buufadhu",
    "Type": "Gosa",
    "Created": "Uumameera",
    "of": "kan",
    "logins created": "seensi uumameera",
    "Already taken": "Duraanuu fudhatameera",
    "Used twice in this list": "Tarree kana keessatti altokko fayyadamameera",
    "Password needs 6+ characters": "Jechi iccitii qubee 6+ barbaachisa",
    "3–64 characters: letters, numbers, dot, underscore, hyphen": "Qubee 3–64: qubee, lakkoofsa, tuqaa, sarara",
    "Only people without a login are listed. Tick the ones you want, then set their usernames and passwords.": "Namoonni seensa hin qabne qofa tarreeffamaniiru. Warra barbaaddu filadhu, ergasii maqaa fi jecha iccitii kenni.",
    "Usernames are made from each person's name and passwords are generated for you. You can edit any of them before creating the logins.": "Maqaan fayyadamaa maqaa nama tokkoo irraa hojjetama, jechi iccitii ofumaan uumama. Seensa uumuu dura kamiyyuu gulaaluu dandeessa.",
    "Passwords can't be looked up later. Download the Excel sheet and keep it somewhere safe.": "Jechi iccitii booda ilaaluun hin danda'amu. Eksel buufatii iddoo nageenya qabu kaa'i.",
    "The Excel sheet with usernames and passwords was downloaded. If it didn't open, use “Download Excel” below.": "Eksel maqaa fayyadamaa fi jecha iccitii qabu buufameera. Yoo hin banamne gadii “Eksel buufadhu” fayyadami.",
    "Everyone here already has a login, or nothing matches your search.": "Hundi as jiru duraanuu seensa qaba, ykn barbaachisaan wal hin simne.",
    "Search name or details…": "Maqaa ykn bal'ina barbaadi…",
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
    "To hand in": "የሚያስረክቡት",
    "My timetable today": "የዛሬ የክፍለ ጊዜ ሰንጠረዥ",
    "My teachers": "መምህራኖቼ",
    "My circle": "የእኔ ሰዎች",
    "Latest results": "የቅርብ ውጤቶች",
    "In progress": "በሂደት ላይ",
    "Complete": "ተጠናቋል",
    "Homework due": "የሚደርስ የቤት ሥራ",
    "pending submission": "ለማስገባት በመጠባበቅ ላይ",
    "all handed in": "ሁሉም ገብቷል",
    "Full grades": "ሙሉ ውጤቶች",
    "All grades": "ሁሉም ውጤቶች",
    "Fees outstanding": "ቀሪ ክፍያዎች",
    "Clear": "ቀሪ የለም",
    "Class & section": "ክፍል እና ንዑስ ክፍል",
    "Nothing pending — nice work.": "ምንም የሚጠብቅ ነገር የለም — መልካም ሥራ!",
    "No lessons today — enjoy the day!": "ዛሬ ትምህርት የለም — ቀኑን ይደሰቱ!",
    "No published results yet this term.": "በዚህ ወቅት እስካሁን ይፋ የተደረገ ውጤት የለም።",
    "No enrollment on record.": "የተመዘገበ ምዝገባ የለም።",
    "No children linked yet": "ገና የተገናኘ ልጅ የለም",
    "No children linked": "የተገናኘ ልጅ የለም",
    "No linked student record was found.": "የተገናኘ የተማሪ መዝገብ አልተገኘም።",
    "Your account isn't linked to a student record. Ask the front office to connect it.": "መለያዎ ከተማሪ መዝገብ ጋር አልተገናኘም። የፊት ጽ/ቤቱ እንዲያገናኘው ይጠይቁ።",
    "You don't have permission to view fees.": "ክፍያዎችን ለማየት ፈቃድ የለዎትም።",
    "The front office connects guardian accounts to student records. Once linked, your children appear here instantly.": "የፊት ጽ/ቤቱ የአሳዳጊ መለያዎችን ከተማሪ መዝገቦች ጋር ያገናኛል። ከተገናኘ በኋላ ልጆችዎ እዚህ ወዲያውኑ ይታያሉ።",
    "Contact the school office if this doesn't look right.": "ይህ ትክክል ካልመሰለ የትምህርት ቤቱን ጽ/ቤት ያነጋግሩ።",
    "Homework set by your teachers will appear here.": "በመምህራንዎ የተሰጠ የቤት ሥራ እዚህ ይታያል።",
    "Homework set by teachers will appear here.": "በመምህራን የተሰጠ የቤት ሥራ እዚህ ይታያል።",
    "Pending homework": "በመጠባበቅ ላይ ያለ የቤት ሥራ",
    "Pending": "በመጠባበቅ ላይ",
    "All": "ሁሉም",
    "Mark done": "እንደተጠናቀቀ ምልክት አድርግ",
    "All handed in": "ሁሉም ገብቷል",
    "All handed in.": "ሁሉም ገብቷል",
    "Calendar": "የቀን መቁጠሪያ",
    "Gregorian": "ግሪጎሪያን",
    "Ethiopian": "ኢትዮጵያዊ",
    "Preferences": "ምርጫዎች",
    "Today": "ዛሬ",
    "Yesterday": "ትናንት",
    "Staff attendance": "የሠራተኞች መገኘት",
    "Staff check-in": "የሠራተኞች ተገኝነት ምዝገባ",
    "Daily QR": "ዕለታዊ QR",
    "Register": "መዝገብ",
    "Summary": "ማጠቃለያ",
    "Checked in": "የገቡ",
    "Not scanned": "አልተቃኘም",
    "Excused": "ፈቃድ ያለው",
    "Manual": "በእጅ",
    "How": "እንዴት",
    "Mark manually": "በእጅ ምልክት አድርግ",
    "Show full screen": "ሙሉ ማያ አሳይ",
    "Copy link": "ሊንኩን ቅዳ",
    "New code": "አዲስ ኮድ",
    "How it works": "እንዴት እንደሚሰራ",
    "Scan to check in": "ለመግባት ይቃኙ",
    "Could not check you in": "መመዝገብ አልተቻለም",
    "You're checked in": "ተመዝግበዋል",
    "You're already checked in today": "ዛሬ አስቀድመው ተመዝግበዋል",
    "Not checked in yet today": "ዛሬ ገና አልተመዘገቡም",
    "Checking you in…": "እየተመዘገቡ ነው…",
    "My last 30 days": "ያለፉት 30 ቀኖቼ",
    "No check-ins recorded yet.": "እስካሁን ምንም ምዝገባ የለም።",
    "Loading…": "በመጫን ላይ…",
    "Days": "ቀናት",
    "From": "ከ",
    "To": "እስከ",
    "Generate a new QR code?": "አዲስ QR ኮድ ይፈጠር?",
    "Generate new code": "አዲስ ኮድ ፍጠር",
    "Open your phone camera and point it at the QR code shown by the admin office.": "የስልክዎን ካሜራ ከፍተው በአስተዳደር ጽ/ቤት የሚታየውን QR ኮድ ይቃኙ።",
    "Scan the QR code shown by the admin office to mark yourself present for today.": "ዛሬ መገኘትዎን ለማመልከት በአስተዳደር ጽ/ቤት የሚታየውን QR ኮድ ይቃኙ።",
    "Scan QR code": "QR ኮድ ቃኝ",
    "Scan the check-in QR": "የመግቢያ QR ኮድን ቃኝ",
    "Point the camera at the QR code shown by the admin office.": "ካሜራውን በአስተዳደር ጽ/ቤት ወደሚታየው QR ኮድ ያመልክቱ።",
    "That QR code isn't a check-in code.": "ይህ QR የመግቢያ ኮድ አይደለም።",
    "No camera was found on this device.": "በዚህ መሣሪያ ላይ ካሜራ አልተገኘም።",
    "Camera access was blocked. Allow the camera for this site in your browser settings, then try again.": "የካሜራ መዳረሻ ታግዷል። በአሳሽዎ ቅንብር ለዚህ ጣቢያ ካሜራን ፈቅደው እንደገና ይሞክሩ።",
    "Could not start the camera. Close other apps that may be using it and try again.": "ካሜራውን ማስጀመር አልተቻለም። ካሜራውን የሚጠቀሙ ሌሎች መተግበሪያዎችን ዘግተው እንደገና ይሞክሩ።",
    "This browser can't open the camera. Scan the code with your phone's camera app instead.": "ይህ አሳሽ ካሜራን መክፈት አይችልም። በምትኩ የስልክዎን የካሜራ መተግበሪያ ይጠቀሙ።",
    "Existing people": "ነባር ሰዎች",
    "Add logins for existing people": "ለነባር ሰዎች መግቢያ ጨምር",
    "Guardians": "አሳዳጊዎች",
    "Select all": "ሁሉንም ምረጥ",
    "selected": "ተመርጠዋል",
    "Details": "ዝርዝር",
    "All classes": "ሁሉም ክፍሎች",
    "Set login": "መግቢያ አዘጋጅ",
    "Nobody to show": "የሚታይ ሰው የለም",
    "Next: usernames & passwords": "ቀጣይ፦ የተጠቃሚ ስም እና የይለፍ ቃል",
    "New passwords": "አዲስ የይለፍ ቃሎች",
    "Download Excel": "ኤክሴል አውርድ",
    "Type": "አይነት",
    "Created": "ተፈጥሯል",
    "of": "ከ",
    "logins created": "መግቢያዎች ተፈጥረዋል",
    "Already taken": "አስቀድሞ ተወስዷል",
    "Used twice in this list": "በዚህ ዝርዝር ሁለት ጊዜ ተጠቅሷል",
    "Password needs 6+ characters": "የይለፍ ቃል 6+ ቁምፊዎች ያስፈልጋል",
    "3–64 characters: letters, numbers, dot, underscore, hyphen": "3–64 ቁምፊዎች፦ ፊደል፣ ቁጥር፣ ነጥብ፣ ቅንጣት ሰረዝ",
    "Only people without a login are listed. Tick the ones you want, then set their usernames and passwords.": "መግቢያ የሌላቸው ሰዎች ብቻ ተዘርዝረዋል። የሚፈልጓቸውን ምልክት አድርገው የተጠቃሚ ስም እና የይለፍ ቃል ያዘጋጁ።",
    "Usernames are made from each person's name and passwords are generated for you. You can edit any of them before creating the logins.": "የተጠቃሚ ስሞች ከእያንዳንዱ ሰው ስም ይሠራሉ፣ የይለፍ ቃሎች በራስ-ሰር ይፈጠራሉ። መግቢያዎቹን ከመፍጠርዎ በፊት ማንኛውንም ማስተካከል ይችላሉ።",
    "Passwords can't be looked up later. Download the Excel sheet and keep it somewhere safe.": "የይለፍ ቃሎች በኋላ ማየት አይቻልም። የኤክሴል ሉህን አውርደው በደህና ቦታ ያስቀምጡ።",
    "The Excel sheet with usernames and passwords was downloaded. If it didn't open, use “Download Excel” below.": "የተጠቃሚ ስም እና የይለፍ ቃል ያለው ኤክሴል ወርዷል። ካልተከፈተ ከታች “ኤክሴል አውርድ”ን ይጠቀሙ።",
    "Everyone here already has a login, or nothing matches your search.": "እዚህ ያሉ ሁሉም መግቢያ አላቸው፣ ወይም ከፍለጋዎ ጋር የሚዛመድ የለም።",
    "Search name or details…": "ስም ወይም ዝርዝር ፈልግ…",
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

export function getLang(): Lang { return current; }
/** Non-hook translate for plain helper functions (re-evaluated on next render). */
export function tr(s: string): string { return current === "en" ? s : DICT[current][s] ?? s; }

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
