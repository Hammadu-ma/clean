import { Fragment, createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Suspense } from "react";
import { NavLink, Navigate, Outlet, useLocation, useNavigate } from "react-router-dom";
import { BarChart3,
  Banknote, Bell, CalendarCheck2, QrCode, ScanLine, Smartphone, CalendarDays, CalendarRange, Settings2, ClipboardList, Clock as ClockIcon, FileBarChart2, GraduationCap,
  HeartHandshake, History, Inbox, KeyRound, LayoutDashboard, Layers, Megaphone, Menu,
  ShieldAlert, ShieldCheck, Table2, Users, X, Search, Contact, FileSpreadsheet,
  AlertTriangle, Check, User, BookOpen, Library as LibraryIcon, Baby, PenLine, Wallet, Receipt, Coins, Boxes, UserMinus,
} from "lucide-react";
import { SelectField } from "./pickers";
import { fmtYear, homePathFor, timeAgo, useApp, useLazyGroups } from "./store";
import { useAdminPendingFeePayments, useHasLinkedChildren } from "./lib/api";
import { useGlobalStaffScan } from "./lib/staffScan";
import { hasPermission, notificationBelongsToUser, notificationDestination, totalUnreadMessages, unreadNotifications } from "./rbac";
import { MfaNudge } from "./pages/TwoFactor";
import { Chip, RoleBadge, SchoolLogo, SkeletonCards, SkeletonPanel, UserAvatar } from "./ui";
import { peekSession } from "./lib/session";
import { useT } from "./lib/i18n";
import { PreferencesMenu } from "./lib/PreferencesMenu";
import { BottomNav } from "./BottomNav";
import { formatCalendarDate, useCalendar } from "./lib/calendar";
import type { AppNotification, Role, User as AppUser } from "./types";

/** Lets a page fold the desktop sidebar into a slim icon rail and open a second panel beside it while `active` is true. */
const SideCollapseCtx = createContext<{ setActive: (v: boolean) => void; panelEl: HTMLElement | null }>({ setActive: () => {}, panelEl: null });
/** DOM slot of the second panel that opens beside the rail while `useSideCollapse(true)` is active (desktop). */
export function useSidePanelEl() { return useContext(SideCollapseCtx).panelEl; }
export function useSideCollapse(active: boolean) {
  const { setActive } = useContext(SideCollapseCtx);
  useEffect(() => { setActive(active); return () => setActive(false); }, [active, setActive]);
}

interface NavItem {
  to: string;
  label: string;
  icon: ReactNode;
  /** Optional Level-1 permission gate — the item is hidden without it. */
  perm?: string;
  /** Extra path prefixes that should keep this item highlighted. */
  match?: string[];
}
interface NavGroup {
  group: string;
  items: NavItem[];
}

/* Sidebar scroll memory. The menu list remembers where you stopped scrolling, so
 * opening the drawer (phones/tablets) or moving between pages never snaps it back
 * to the top. Kept in module scope so it survives the drawer being unmounted on
 * every navigation, and mirrored to sessionStorage so it survives a refresh. */
const NAV_SCROLL_KEY = "sms.navScroll";
let navScrollTop = (() => {
  try { return Number(sessionStorage.getItem(NAV_SCROLL_KEY)) || 0; } catch { return 0; }
})();
let navScrollSaveTimer: ReturnType<typeof setTimeout> | undefined;

function rememberNavScroll(top: number) {
  navScrollTop = top;
  clearTimeout(navScrollSaveTimer);
  navScrollSaveTimer = setTimeout(() => {
    try { sessionStorage.setItem(NAV_SCROLL_KEY, String(Math.round(top))); } catch { /* ignore */ }
  }, 150);
}

/** Scrolls the menu list just enough to show the current page's item (no-op when already visible). */
function revealActiveNavItem(nav: HTMLElement) {
  const a = nav.querySelector<HTMLElement>('a[aria-current="page"]');
  if (!a) return;
  const nr = nav.getBoundingClientRect();
  const ar = a.getBoundingClientRect();
  if (ar.top < nr.top + 8) nav.scrollTop -= nr.top + 8 - ar.top;
  else if (ar.bottom > nr.bottom - 8) nav.scrollTop += ar.bottom - (nr.bottom - 8);
}

// Messages, Notifications, Announcements and Events live under one hub with
// its own tab bar (see CommShell in pages/communication.tsx) — the sidebar
// only needs a single entry that stays highlighted on any of them.
const COMM_PATHS = ["/messages", "/notifications", "/announcements", "/events"];
const COMM_ITEMS: NavItem[] = [
  { to: "/messages", label: "Inbox & updates", icon: <Inbox className="h-4 w-4" />, perm: "communication.view", match: COMM_PATHS },
];

const NAV: Record<Role, NavGroup[]> = {
  admin: [
    { group: "Front office", items: [{ to: "/admin/dashboard", label: "Dashboard", icon: <LayoutDashboard className="h-4 w-4" /> }] },
    {
      group: "People",
      items: [
        { to: "/admin/students", label: "Students", icon: <Users className="h-4 w-4" />, perm: "students.view" },
        { to: "/admin/applications", label: "Applications", icon: <ClipboardList className="h-4 w-4" />, perm: "admissions.manage" },
        { to: "/admin/students/dropped", label: "Dropped students", icon: <UserMinus className="h-4 w-4" />, perm: "students.view" },
        { to: "/admin/import-export", label: "Import & export", icon: <FileSpreadsheet className="h-4 w-4" />, perm: "students.view" },
        { to: "/admin/staff", label: "Staff", icon: <Contact className="h-4 w-4" />, perm: "teachers.view" },
        { to: "/admin/families", label: "Families", icon: <HeartHandshake className="h-4 w-4" />, perm: "families.view" },
      ],
    },
    {
      group: "Academics",
      items: [
        { to: "/admin/academic-years", label: "Academic years", icon: <CalendarRange className="h-4 w-4" />, perm: "academics.manage_years" },
        { to: "/admin/classes", label: "Classes & sections", icon: <Layers className="h-4 w-4" />, perm: "academics.view" },
        { to: "/admin/timetable", label: "Timetable", icon: <ClockIcon className="h-4 w-4" />, perm: "academics.view" },
        { to: "/admin/marks", label: "Mark entry", icon: <Table2 className="h-4 w-4" />, perm: "exams.view" },
        { to: "/admin/marks-import", label: "Marks import", icon: <FileSpreadsheet className="h-4 w-4" />, perm: "exams.view" },
        { to: "/admin/assignments", label: "Assignments", icon: <ClipboardList className="h-4 w-4" />, perm: "assignments.view" },
        { to: "/admin/homework", label: "Homework", icon: <PenLine className="h-4 w-4" />, perm: "homework.view" },
        { to: "/admin/reports", label: "Reports", icon: <FileBarChart2 className="h-4 w-4" />, perm: "reports.view" },
      ],
    },
    {
      group: "Administration",
      items: [
        { to: "/admin/attendance", label: "Students Attendance", icon: <CalendarCheck2 className="h-4 w-4" />, perm: "attendance.view" },
        { to: "/admin/staff-attendance", label: "Staff attendance", icon: <QrCode className="h-4 w-4" />, perm: "staff_attendance.manage" },
        { to: "/check-in", label: "Staff check-in", icon: <ScanLine className="h-4 w-4" />, perm: "staff_attendance.checkin" },
        { to: "/admin/payroll", label: "Payroll", icon: <Wallet className="h-4 w-4" />, perm: "payroll.manage" },
        { to: "/my-payslips", label: "My payslips", icon: <Receipt className="h-4 w-4" />, perm: "payroll.view_self" },
        { to: "/admin/payment-analysis", label: "Payment analysis", icon: <BarChart3 className="h-4 w-4" />, perm: "fees.view" },
        { to: "/admin/fees", label: "Fees", icon: <Banknote className="h-4 w-4" />, perm: "fees.view" },
        { to: "/admin/expenses", label: "Expenses", icon: <Coins className="h-4 w-4" />, perm: "expenses.view" },
        { to: "/admin/purchase-slips", label: "Invoice", icon: <ClipboardList className="h-4 w-4" />, perm: "purchase_slips.view" },
        { to: "/admin/purchase-book", label: "Purchase book", icon: <ClipboardList className="h-4 w-4" />, perm: "purchase_books.view" },
        { to: "/library", label: "Library", icon: <LibraryIcon className="h-4 w-4" />, perm: "library.view" },
        { to: "/store", label: "Store", icon: <Boxes className="h-4 w-4" />, perm: "store.view" },
        { to: "/admin/users", label: "Users & roles", icon: <ShieldCheck className="h-4 w-4" />, perm: "users.manage" },
        { to: "/admin/roles", label: "Roles & permissions", icon: <KeyRound className="h-4 w-4" />, perm: "roles.manage" },
        { to: "/admin/audit", label: "Audit log", icon: <History className="h-4 w-4" />, perm: "audit.view" },
        { to: "/admin/settings", label: "School settings", icon: <Settings2 className="h-4 w-4" />, perm: "settings.manage" },
      ],
    },
    { group: "Communication", items: [...COMM_ITEMS, { to: "/moderation", label: "Moderation", icon: <ShieldAlert className="h-4 w-4" />, perm: "communication.moderate" }] },
    { group: "Account", items: [{ to: "/profile", label: "My profile", icon: <User className="h-4 w-4" /> }, { to: "/devices", label: "Devices", icon: <Smartphone className="h-4 w-4" /> }] },
  ],
  teacher: [
    { group: "Overview", items: [{ to: "/teacher/dashboard", label: "Dashboard", icon: <LayoutDashboard className="h-4 w-4" /> }] },
    {
      group: "Teaching",
      items: [
        { to: "/teacher/classes", label: "My classes", icon: <Layers className="h-4 w-4" />, perm: "academics.view" },
        { to: "/admin/timetable", label: "Timetable", icon: <ClockIcon className="h-4 w-4" />, perm: "academics.view" },
        { to: "/teacher/students", label: "My students", icon: <Users className="h-4 w-4" />, perm: "students.view_assigned" },
        { to: "/teacher/attendance", label: "Students Attendance", icon: <CalendarCheck2 className="h-4 w-4" />, perm: "attendance.view" },
        { to: "/check-in", label: "Staff check-in", icon: <ScanLine className="h-4 w-4" />, perm: "staff_attendance.checkin" },
        { to: "/my-payslips", label: "My payslips", icon: <Receipt className="h-4 w-4" />, perm: "payroll.view_self" },
        { to: "/teacher/marks", label: "Mark entry", icon: <Table2 className="h-4 w-4" />, perm: "exams.view" },
        { to: "/teacher/marks-import", label: "Marks import", icon: <FileSpreadsheet className="h-4 w-4" />, perm: "exams.view" },
        { to: "/teacher/assignments", label: "Assignments", icon: <ClipboardList className="h-4 w-4" />, perm: "assignments.view" },
        { to: "/teacher/homework", label: "Homework", icon: <PenLine className="h-4 w-4" />, perm: "homework.view" },
        { to: "/library", label: "Library", icon: <LibraryIcon className="h-4 w-4" />, perm: "library.view" },
        { to: "/store", label: "Store", icon: <Boxes className="h-4 w-4" />, perm: "store.view" },
      ],
    },
    { group: "Communication", items: COMM_ITEMS },
    { group: "Account", items: [{ to: "/profile", label: "My profile", icon: <User className="h-4 w-4" /> }, { to: "/devices", label: "Devices", icon: <Smartphone className="h-4 w-4" /> }] },
  ],
  student: [
    { group: "Overview", items: [{ to: "/student/dashboard", label: "Dashboard", icon: <LayoutDashboard className="h-4 w-4" /> }] },
    {
      group: "Learning",
      items: [
        { to: "/student/classes", label: "My classes", icon: <BookOpen className="h-4 w-4" />, perm: "academics.view" },
        { to: "/admin/timetable", label: "Timetable", icon: <ClockIcon className="h-4 w-4" />, perm: "academics.view" },
        { to: "/student/grades", label: "My grades", icon: <FileBarChart2 className="h-4 w-4" />, perm: "results.view_self" },
        { to: "/student/attendance", label: "My attendance", icon: <CalendarCheck2 className="h-4 w-4" />, perm: "attendance.view" },
        { to: "/student/assignments", label: "My assignments", icon: <PenLine className="h-4 w-4" />, perm: "assignments.view" },
        { to: "/student/homework", label: "My homework", icon: <ClipboardList className="h-4 w-4" />, perm: "homework.view" },
        { to: "/library", label: "Library", icon: <LibraryIcon className="h-4 w-4" />, perm: "library.view" },
      ],
    },
    { group: "Communication", items: COMM_ITEMS },
    { group: "Account", items: [{ to: "/profile", label: "My profile", icon: <User className="h-4 w-4" /> }, { to: "/devices", label: "Devices", icon: <Smartphone className="h-4 w-4" /> }] },
  ],
  guardian: [
    { group: "Overview", items: [{ to: "/guardian/dashboard", label: "Dashboard", icon: <LayoutDashboard className="h-4 w-4" /> }] },
    {
      group: "Family",
      items: [
        { to: "/guardian/children", label: "My children", icon: <Baby className="h-4 w-4" />, perm: "students.view_children" },
        { to: "/admin/timetable", label: "Timetable", icon: <ClockIcon className="h-4 w-4" />, perm: "academics.view" },
        { to: "/guardian/grades", label: "Grades", icon: <FileBarChart2 className="h-4 w-4" />, perm: "results.view_children" },
        { to: "/guardian/attendance", label: "Students Attendance", icon: <CalendarCheck2 className="h-4 w-4" />, perm: "attendance.view_children" },
        { to: "/guardian/fees", label: "Fees", icon: <Banknote className="h-4 w-4" />, perm: "fees.view_children" },
        { to: "/library", label: "Library", icon: <LibraryIcon className="h-4 w-4" />, perm: "library.view" },
        { to: "/guardian/assignments", label: "Assignments", icon: <PenLine className="h-4 w-4" />, perm: "assignments.view" },
        { to: "/guardian/homework", label: "Homework", icon: <ClipboardList className="h-4 w-4" />, perm: "homework.view" },
      ],
    },
    { group: "Communication", items: COMM_ITEMS },
    { group: "Account", items: [{ to: "/profile", label: "My profile", icon: <User className="h-4 w-4" /> }, { to: "/devices", label: "Devices", icon: <Smartphone className="h-4 w-4" /> }] },
  ],
};

function Clock() {
  const { lang } = useT();
  const cal = useCalendar();
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="hidden text-right leading-tight md:block">
      <p className="tnum font-mono text-[12.5px] font-semibold text-ink">
        {now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
      </p>
      <p className="text-[10px] font-medium uppercase tracking-[0.1em] text-soft">
        {formatCalendarDate(now, { weekday: "short", day: true, month: "short" }, lang, cal)}
      </p>
    </div>
  );
}

export function AppShell() {
  const { db, currentUser: realUser, sessionChecked, yearId, setYear, ui, dismissToast, update, toast } = useApp();
  const { t, lang } = useT();
  const cal = useCalendar();
  // Notifications are global header state, so keep exactly one live notification
  // loader mounted from the shell rather than creating another SSE stream on the
  // notifications page itself.
  const notificationsLoaded = useLazyGroups("notifications");
  const [incomingNotification, setIncomingNotification] = useState<AppNotification | null>(null);
  const seenNotificationIdsRef = useRef<Set<string>>(new Set());
  const notificationWatcherReadyRef = useRef(false);
  const notificationUserIdRef = useRef<string | null>(null);
  const incomingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Show a polished in-app popup when a genuinely new notification arrives
  // while the app is open. The first hydrated notification batch is marked as
  // seen so existing notifications never flash as if they were new.
  useEffect(() => {
    if (!notificationsLoaded || !realUser) return;
    const uid = realUser.id;
    const storeKey = `sms_seen_notifs_${uid}`;
    const mine = db.notifications.filter((n) => notificationBelongsToUser(n, realUser));

    // Ids already announced to this person. Kept in sessionStorage (ids only,
    // no content) so a refresh, session refresh, year switch or a transient
    // empty/re-hydrated list can never re-announce what they already saw.
    if (notificationUserIdRef.current !== uid) {
      let stored: string[] = [];
      try { stored = JSON.parse(sessionStorage.getItem(storeKey) || "[]"); } catch { /* ignore */ }
      notificationUserIdRef.current = uid;
      seenNotificationIdsRef.current = new Set([...stored, ...mine.map((n) => n.id)]);
      notificationWatcherReadyRef.current = true;
      setIncomingNotification(null);
    }
    if (!notificationWatcherReadyRef.current) {
      seenNotificationIdsRef.current = new Set([...seenNotificationIdsRef.current, ...mine.map((n) => n.id)]);
      notificationWatcherReadyRef.current = true;
      return;
    }

    // Only genuinely new, UNREAD, recent notifications get a popup. Read ones
    // and old ones are recorded as seen and never announced again.
    const RECENT_MS = 3 * 60 * 1000;
    const fresh = mine
      .filter((n) => !seenNotificationIdsRef.current.has(n.id))
      .sort((a, b) => a.at.localeCompare(b.at));

    // Union, never replace: a momentarily shorter list must not forget ids.
    for (const n of mine) seenNotificationIdsRef.current.add(n.id);
    try { sessionStorage.setItem(storeKey, JSON.stringify([...seenNotificationIdsRef.current].slice(-500))); } catch { /* ignore */ }

    const announce = fresh.filter((n) => !n.read && Date.now() - new Date(n.at).getTime() < RECENT_MS);
    if (!announce.length) return;

    const newest = announce[announce.length - 1];
    setIncomingNotification(newest);
    if (incomingTimerRef.current) clearTimeout(incomingTimerRef.current);
    incomingTimerRef.current = setTimeout(() => setIncomingNotification(null), 6500);

    return () => {
      if (incomingTimerRef.current) clearTimeout(incomingTimerRef.current);
    };
  }, [db.notifications, realUser?.id, notificationsLoaded]);
  const nav = useNavigate();
  const loc = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [sideActive, setSideActive] = useState(false);
  const [sidePeek, setSidePeek] = useState(false);
  const [panelEl, setPanelEl] = useState<HTMLElement | null>(null);
  useEffect(() => { if (!sideActive) setSidePeek(false); }, [sideActive]);
  const sideCollapsed = sideActive && !sidePeek;

  // Menu list scroll: restore on every (re)mount, e.g. each time the drawer opens.
  // With nothing remembered yet (first visit) start at the current page, not the top.
  const navElRef = useRef<HTMLElement | null>(null);
  const navRef = useCallback((el: HTMLElement | null) => {
    navElRef.current = el;
    if (!el) return;
    if (navScrollTop > 0) el.scrollTop = navScrollTop;
    else revealActiveNavItem(el);
  }, []);

  // Sidebar search. Filters the menu by item or group name; cleared on navigation.
  const [navQuery, setNavQuery] = useState("");
  // Clearing the search puts the menu back exactly where it was before searching.
  useEffect(() => {
    if (!navQuery && navElRef.current) navElRef.current.scrollTop = navScrollTop;
  }, [navQuery]);

  // any navigation closes the drawer; also scrolls to top
  useEffect(() => {
    setMobileOpen(false);
    setNavQuery("");
    window.scrollTo({ top: 0 });
    // The page content goes back to the top, but the menu keeps its place; it
    // only moves if the new page's item is out of view.
    const id = requestAnimationFrame(() => { if (navElRef.current) revealActiveNavItem(navElRef.current); });
    return () => cancelAnimationFrame(id);
  }, [loc.pathname]);

  useEffect(() => {
    document.title = db.settings.schoolName?.trim() || "MATIF Mati Academy";
  }, [db.settings.schoolName]);

  const toastId = ui.toast?.id;
  useEffect(() => {
    if (!toastId) return;
    const t = setTimeout(dismissToast, 3400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toastId]);

  // While the session check is still in flight, paint the real shell (sidebar +
  // header) from the non-secret hint cookie instead of bouncing to /login or
  // blanking the screen. Only the page content shows loading skeletons. The
  // hint is rendering-only: real access is still decided by the server.
  const hint = !realUser && !sessionChecked ? peekSession() : null;
  // Staff ID-card barcode scanner works on every page for people who can manage staff attendance.
  useGlobalStaffScan(Boolean(realUser) && hasPermission(db, realUser ?? null, "staff_attendance.manage"), toast);
  if (!realUser && !hint) return <Navigate to="/login" replace />;
  const currentUser: AppUser = realUser ?? {
    id: "", name: hint!.name, username: "", password: "", role: hint!.role, roleId: hint!.role,
    status: "active", createdAt: "",
  } as AppUser;

  // Each role's own list first — unchanged from before, so the ordinary
  // case (someone with exactly their role's usual permissions) looks
  // exactly like it always has.
  const ownGroups = NAV[currentUser.role];

  // Additive extras: a custom role can be granted permissions beyond what
  // its base role (admin/teacher/student/guardian) normally has — e.g. a
  // "teacher" profile granted the admin-level students.view. Previously
  // the sidebar only ever showed items from NAV[currentUser.role]'s fixed
  // list, so a scaled-up permission had nothing to attach a link to: it
  // could only ever hide items the role's own list already had, never add
  // one from outside it. This scans every OTHER role's item list (the
  // *only* places those extra pages' links live) for anything not already
  // in ownGroups, and includes it if the permission that gates it is
  // actually held — matched against src/App.tsx's now permission-checked
  // /admin/* routes, so a link that appears here is guaranteed to actually
  // open rather than immediately 403.
  const ownPaths = new Set(ownGroups.flatMap((g) => g.items.map((it) => it.to)));
  // "Additional access" should mean genuinely new capability — a
  // permission this role doesn't normally carry. Several /admin/* pages
  // (attendance, marks, assignments, homework, reports) render 100%
  // identically regardless of which URL reaches them — they branch on
  // currentUser.role internally, never take a `scoped` prop the way
  // ClassesPage/StudentsPage do (checked against src/App.tsx's routes) —
  // and every one of them is gated by the exact same permission string as
  // the matching item already in ownGroups (e.g. attendance.view gates
  // both /teacher/attendance and /admin/attendance). So *every* teacher,
  // with nothing scaled up at all, was seeing these listed as "additional"
  // — not because they'd been granted anything extra, but because their
  // completely ordinary default permission happens to gate both the
  // scoped and unscoped variant. Excluding any permission already used
  // somewhere in ownGroups fixes that false-positive case while still
  // correctly surfacing a real grant — e.g. a teacher given the
  // admin-level students.view (their own bucket only ever uses the
  // different string students.view_assigned) still shows up, since that
  // permission genuinely isn't part of what a teacher normally has.
  const ownPerms = new Set(ownGroups.flatMap((g) => g.items.map((it) => it.perm)).filter((p): p is string => !!p));
  const seenExtra = new Set<string>();
  const extraItems = (Object.keys(NAV) as Role[])
    .filter((r) => r !== currentUser.role)
    .flatMap((r) => NAV[r].flatMap((g) => g.items))
    .filter((it) => {
      if (!it.to.startsWith("/admin/")) return false; // only /admin/* was actually loosened in App.tsx — anything else would 403 regardless
      if (ownPaths.has(it.to) || seenExtra.has(it.to)) return false;
      if (!it.perm || ownPerms.has(it.perm) || !hasPermission(db, currentUser, it.perm)) return false;
      seenExtra.add(it.to);
      return true;
    });
  const baseGroups = extraItems.length ? [...ownGroups, { group: "Additional access", items: extraItems }] : ownGroups;
  // Staff who are also parents get a "My children" link (only when children are linked to them).
  const hasKids = useHasLinkedChildren(currentUser.role === "teacher" || currentUser.role === "admin");
  const familyGroup: NavGroup = { group: "Family", items: [{ to: "/my-children", label: "My children", icon: <HeartHandshake className="h-4 w-4" /> }] };
  const groups: NavGroup[] = hasKids ? [...baseGroups, familyGroup] : baseGroups;

  const unreadMsgs = totalUnreadMessages(db, currentUser);
  const unreadNotifs = unreadNotifications(db, currentUser);
  const pendingFeePayments = useAdminPendingFeePayments(yearId, currentUser?.role === "admin");
  
  // Menu after permission + search filtering. A search matching a group's name
  // shows the whole group; otherwise only the items whose name matches.
  const navQ = navQuery.trim().toLowerCase();
  const navGroups = groups
    .map((g) => {
      const allowed = g.items.filter((it) => !it.perm || hasPermission(db, currentUser, it.perm));
      const groupHit = navQ !== "" && t(g.group).toLowerCase().includes(navQ);
      const items = navQ === "" || groupHit ? allowed : allowed.filter((it) => t(it.label).toLowerCase().includes(navQ));
      return { g, items };
    })
    .filter((x) => x.items.length > 0);

  const fade = (rail: boolean) => `transition-opacity duration-200 ${rail ? "pointer-events-none opacity-0" : ""}`;
  const renderSidebar = (rail: boolean) => (
    <div className="flex h-full w-[240px] flex-col bg-pine-950 text-mint-100"
      style={{ backgroundImage: "repeating-linear-gradient(0deg, rgba(255,255,255,0.018) 0 2px, transparent 2px 4px)" }}>
      <button onClick={() => nav(homePathFor(currentUser.role))} className={`flex cursor-pointer items-center gap-3 pb-4 pt-5 text-left transition-[padding] duration-300 ${rail ? "px-[10px]" : "px-5"}`}>
        <SchoolLogo settings={db.settings} size={40} />
        <span className={`whitespace-nowrap ${fade(rail)}`}>
          <span className="font-display block max-w-[150px] truncate text-[15px] font-extrabold leading-none tracking-tight text-white">{db.settings.schoolName || "School"}</span>
          <span className="mt-1 block max-w-[150px] truncate text-[9.5px] font-semibold uppercase tracking-[0.18em] text-mint-300">{db.settings.motto || "School portal"}</span>
        </span>
      </button>

      <div className={`relative mx-4 overflow-hidden transition-all duration-300 ${rail ? "mb-0 max-h-0 opacity-0" : "mb-3 max-h-12"}`}>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-pine-400" />
        <input
          type="text"
          value={navQuery}
          onChange={(e) => setNavQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setNavQuery("");
            else if (e.key === "Enter" && navGroups[0]?.items[0]) nav(navGroups[0].items[0].to);
          }}
          placeholder={t("Search menu")}
          aria-label={t("Search menu")}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          tabIndex={rail ? -1 : 0}
          enterKeyHint="go"
          className="w-full rounded-lg border border-pine-800 bg-pine-900/70 py-2 pl-8 pr-8 text-base text-white outline-none transition-colors placeholder:text-pine-400 focus:border-gold-400/70 lg:text-[12.5px]"
        />
        {navQuery && (
          <button type="button" onClick={() => setNavQuery("")} aria-label={t("Clear search")} className="absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer rounded-md p-1.5 text-mint-300 hover:bg-pine-800 hover:text-white">
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <nav ref={navRef} onScroll={(e) => { if (!navQuery) rememberNavScroll(e.currentTarget.scrollTop); }} className="flex-1 overflow-y-auto overscroll-contain px-3 pb-4">
        {navQ !== "" && navGroups.length === 0 && (
          <p className="px-3 py-6 text-center text-[12px] text-pine-400">{t("No matching menu items")}</p>
        )}
        {navGroups.map(({ g, items }) => {
          return (
            <div key={g.group} className="mt-3">
              <p className={`overflow-hidden whitespace-nowrap px-2 text-[9.5px] font-bold uppercase tracking-[0.2em] text-pine-400/80 transition-all duration-300 ${rail ? "max-h-0 pb-0 opacity-0" : "max-h-6 pb-1.5"}`}>{t(g.group)}</p>
              {items.map((it) => {
                const badge =
                  it.to === "/messages" && unreadMsgs + unreadNotifs > 0 ? unreadMsgs + unreadNotifs
                  : it.to === "/admin/fees" && pendingFeePayments > 0 ? pendingFeePayments
                  : 0;
                return (
                  <NavLink
                    key={it.to}
                    to={it.to}
                    title={rail ? t(it.label) : undefined}
                    className={({ isActive: routeActive }) => {
                      const isActive = routeActive || (it.match?.some((m) => loc.pathname === m || loc.pathname.startsWith(`${m}/`)) ?? false);
                      return `group relative mb-0.5 flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] font-semibold transition-all duration-150 ${
                        isActive ? "bg-pine-800 text-white shadow-sm" : "text-mint-200/85 hover:bg-pine-900 hover:text-white"
                      }`;
                    }}
                  >
                    {({ isActive: routeActive }) => {
                      const isActive = routeActive || (it.match?.some((m) => loc.pathname === m || loc.pathname.startsWith(`${m}/`)) ?? false);
                      return (
                      <>
                        {isActive && <span className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r bg-gold-400" />}
                        <span className={isActive ? "text-gold-400" : "text-pine-400 group-hover:text-mint-200"}>{it.icon}</span>
                        <span className={`flex-1 whitespace-nowrap ${fade(rail)}`}>{t(it.label)}</span>
                        {badge > 0 && !rail && <span className="live-dot rounded-full bg-gold-400 px-1.5 py-0.5 font-mono text-[9.5px] font-bold text-pine-950">{badge}</span>}
                      </>
                      );
                    }}
                  </NavLink>
                );
              })}
            </div>
          );
        })}
      </nav>

      <div className="border-t border-pine-800/80 p-3">
        <p className={`whitespace-nowrap px-2.5 text-[10px] text-pine-500 ${fade(rail)}`}>{db.settings.schoolName || "School"}</p>
      </div>
    </div>
  );

  return (
    <SideCollapseCtx.Provider value={{ setActive: setSideActive, panelEl }}>
    <div className={`min-h-screen max-w-full overflow-x-clip transition-[padding] duration-300 ease-out motion-reduce:transition-none ${sideActive ? (sideCollapsed ? "lg:pl-[324px]" : "lg:pl-[504px]") : "lg:pl-[240px]"}`}>
      <aside className={`fixed inset-y-0 left-0 z-40 hidden overflow-hidden transition-[width] duration-300 ease-out motion-reduce:transition-none lg:block ${sideCollapsed ? "w-[60px]" : "w-[240px]"}`}>{renderSidebar(sideCollapsed)}</aside>
      {sideActive && (
        <aside ref={setPanelEl} className={`anim-slide-in fixed inset-y-0 z-30 hidden w-[264px] border-r border-mist bg-card transition-[left] duration-300 ease-out motion-reduce:transition-none lg:block ${sideCollapsed ? "left-[60px]" : "left-[240px]"}`} />
      )}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-pine-950/60" onClick={() => setMobileOpen(false)} />
          <div className="anim-rise absolute inset-y-0 left-0">{renderSidebar(false)}</div>
          <button onClick={() => setMobileOpen(false)} className="absolute left-[248px] top-4 cursor-pointer rounded-lg bg-pine-800 p-2 text-white"><X className="h-4 w-4" /></button>
        </div>
      )}

      <header className="sticky top-0 z-30 border-b border-mist bg-card/85 backdrop-blur-md">
        <div className="flex h-14 items-center gap-2 px-3 sm:gap-3 sm:px-6">
          <button onClick={() => setMobileOpen(true)} className="cursor-pointer rounded-lg border border-mist p-2 text-soft transition-colors hover:border-pine-400 hover:text-pine-700 dark:hover:text-mint-200 lg:hidden" aria-label="Open menu">
            <Menu className="h-4 w-4" />
          </button>

          {sideActive && (
            <button onClick={() => setSidePeek((v) => !v)} className="hidden cursor-pointer rounded-lg border border-mist p-2 text-soft transition-colors hover:border-pine-400 hover:text-pine-700 dark:hover:text-mint-200 lg:block" aria-label={sideCollapsed ? "Show menu" : "Hide menu"}>
              <Menu className="h-4 w-4" />
            </button>
          )}

          <div className="flex min-w-0 items-center gap-2">
            <span className="hidden text-[10.5px] font-bold uppercase tracking-[0.14em] text-soft md:block">{t("Academic year")}</span>
            <SelectField
              value={yearId} ariaLabel={t("Academic year")}
              options={db.years.map((y) => ({ value: y.id, label: `${fmtYear(y)}${y.active ? ` · ${t("active")}` : ""}` }))}
              onPick={(v) => setYear(v)}
              cls="min-h-0 w-auto cursor-pointer rounded-lg border border-pine-300 bg-pine-50 py-1.5 pl-2.5 pr-2 font-mono text-[11.5px] font-semibold text-pine-800 dark:text-mint-100 outline-none transition-colors hover:border-pine-500"
            />
          </div>

          <div className="ml-auto flex items-center gap-2 sm:gap-3">
            <PreferencesMenu />
            <Clock />
            <span className="hidden h-6 w-px bg-mist md:block" />
            <NavLink
              to="/notifications"
              aria-label={unreadNotifs > 0 ? `${unreadNotifs} unread notifications` : "Notifications"}
              title={unreadNotifs > 0 ? `${unreadNotifs} unread notifications` : "Notifications"}
              className={({ isActive }) =>
                `relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border transition-colors ${
                  isActive ? "border-pine-300 bg-pine-50 text-pine-700 dark:text-mint-200" : "border-mist text-soft hover:border-pine-300 hover:bg-pine-50 hover:text-pine-700 dark:hover:text-mint-200"
                }`
              }
            >
              <Bell className="h-4 w-4" />
              {unreadNotifs > 0 && (
                <span className="absolute -right-1 -top-1 min-w-[17px] rounded-full bg-rust-500 px-1 text-center font-mono text-[9px] font-extrabold leading-[17px] text-white shadow-sm ring-2 ring-card">
                  {unreadNotifs > 99 ? "99+" : unreadNotifs}
                </span>
              )}
            </NavLink>
          </div>
        </div>
      </header>

      <MfaNudge />
      <main className="px-4 pt-6 pb-[calc(5.75rem+env(safe-area-inset-bottom))] sm:px-6 lg:px-8 lg:pb-6">
        <Suspense fallback={<ShellContentLoading />}>
          <Fragment key={`${lang}-${cal}`}><Outlet /></Fragment>
        </Suspense>
      </main>

      <BottomNav unread={unreadMsgs + unreadNotifs} menuOpen={mobileOpen} onMenu={() => setMobileOpen(true)} />

      {incomingNotification && (
        <div className="pointer-events-none fixed left-4 right-4 top-4 z-[80] sm:left-auto sm:right-5 sm:w-[380px]">
          <button
            type="button"
            onClick={() => {
              const n = incomingNotification;
              void update((d) => {
                const item = d.notifications.find((x) => x.id === n.id && x.userId === currentUser?.id);
                if (item) item.read = true;
              });
              setIncomingNotification(null);
              nav(notificationDestination(db, currentUser, n));
            }}
            className="pointer-events-auto group w-full cursor-pointer rounded-2xl border border-pine-200 bg-card px-4 py-3.5 text-left shadow-2xl ring-1 ring-black/5 transition hover:-translate-y-0.5 hover:shadow-[0_18px_45px_rgba(0,0,0,0.16)]"
            aria-label="Open new notification"
          >
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-pine-900 text-gold-400 shadow-sm">
                <Bell className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-start justify-between gap-3">
                  <span className="text-[10px] font-extrabold uppercase tracking-[0.12em] text-pine-700 dark:text-mint-200">New notification</span>
                  <span className="shrink-0 text-[10px] font-semibold text-soft">{timeAgo(incomingNotification.at)}</span>
                </span>
                <span className="mt-1 block truncate text-[13.5px] font-extrabold text-ink">{incomingNotification.title}</span>
                <span className="mt-0.5 block max-h-10 overflow-hidden text-[12px] leading-relaxed text-soft">{incomingNotification.body}</span>
                <span className="mt-2 block text-[11px] font-bold text-pine-700 dark:text-mint-200 transition-colors group-hover:text-pine-900 dark:group-hover:text-mint-50">Tap to view →</span>
              </span>
            </div>
          </button>
        </div>
      )}

      {ui.toast && (
        <div key={ui.toast.id} className="anim-toast fixed bottom-[calc(5.75rem+env(safe-area-inset-bottom))] left-4 right-4 z-[70] sm:left-auto sm:right-5 lg:bottom-5">
          <div className={`flex items-center gap-2.5 rounded-xl border px-4 py-3 shadow-xl ${ui.toast.tone === "ok" ? "border-pine-800 bg-pine-900 text-mint-50" : "border-rust-700 bg-rust-600 text-white"}`}>
            {ui.toast.tone === "ok" ? <Check className="h-4 w-4 text-gold-400" /> : <AlertTriangle className="h-4 w-4" />}
            <span className="text-[13px] font-semibold">{ui.toast.msg}</span>
          </div>
        </div>
      )}
    </div>
    </SideCollapseCtx.Provider>
  );
}


/** In-content loader: lives inside <main>, so the sidebar and header stay put
 *  while a page chunk or the first data batch is loading. */
export function ShellContentLoading() {
  return (
    <div className="anim-rise">
      <div className="mb-4"><SkeletonCards n={4} /></div>
      <SkeletonPanel rows={6} />
    </div>
  );
}
