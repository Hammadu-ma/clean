import { NavLink, useLocation } from "react-router-dom";
import { BookOpen, CalendarCheck2, GraduationCap, Home, Menu, MessageCircle, ScanLine, Users, Wallet } from "lucide-react";
import type { ReactNode } from "react";
import { homePathFor, useApp } from "./store";
import { hasPermission } from "./rbac";
import { useT } from "./lib/i18n";
import type { Role } from "./types";

/** Mobile-only tab bar (hidden from the `lg` breakpoint up, where the sidebar takes over).
 *  Layout: Home · Chats · [Check in] · quick link · Menu. The raised centre button only
 *  exists for people who can check in; without it the bar gets a second quick link. */

interface Quick { to: string; label: string; icon: ReactNode; perm: string }
const ic = "h-[22px] w-[22px]";

const QUICK: Record<Role, Quick[]> = {
  admin: [
    { to: "/admin/students", label: "Students", icon: <Users className={ic} />, perm: "students.view" },
    { to: "/admin/attendance", label: "Attendance", icon: <CalendarCheck2 className={ic} />, perm: "attendance.view" },
  ],
  teacher: [
    { to: "/teacher/attendance", label: "Attendance", icon: <CalendarCheck2 className={ic} />, perm: "attendance.view" },
    { to: "/teacher/homework", label: "Homework", icon: <BookOpen className={ic} />, perm: "homework.view" },
  ],
  student: [
    { to: "/student/homework", label: "Homework", icon: <BookOpen className={ic} />, perm: "homework.view" },
    { to: "/student/grades", label: "Grades", icon: <GraduationCap className={ic} />, perm: "results.view_self" },
  ],
  guardian: [
    { to: "/guardian/children", label: "Children", icon: <Users className={ic} />, perm: "students.view_children" },
    { to: "/guardian/fees", label: "Fees", icon: <Wallet className={ic} />, perm: "fees.view_children" },
  ],
};

const COMM = ["/messages", "/notifications", "/announcements", "/events"];

function Badge({ n }: { n: number }) {
  if (n <= 0) return null;
  return (
    <span className="absolute -right-0.5 -top-1 flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-pine-700 px-1 text-[10px] font-bold leading-none text-white ring-2 ring-card">
      {n > 99 ? "99+" : n}
    </span>
  );
}

export function BottomNav({ unread, menuOpen, onMenu }: { unread: number; menuOpen: boolean; onMenu: () => void }) {
  const { db, currentUser } = useApp();
  const { pathname } = useLocation();
  const { t } = useT();
  if (!currentUser) return null;

  const home = homePathFor(currentUser.role);
  const canCheckIn = hasPermission(db, currentUser, "staff_attendance.checkin");
  const quick = (QUICK[currentUser.role] ?? []).filter((q) => hasPermission(db, currentUser, q.perm)).slice(0, canCheckIn ? 1 : 2);

  const tab = (key: string, active: boolean, icon: ReactNode, label: string, badge = 0, node: "link" | "button" = "link", to = "", onClick?: () => void) => {
    const inner = (
      <>
        <span className={`relative grid h-8 w-14 place-items-center rounded-full transition-all duration-200 ${active ? "bg-pine-100 text-pine-700 dark:text-mint-200" : "text-soft"}`}>
          <span className={`transition-transform duration-200 ${active ? "scale-110" : ""}`}>{icon}</span>
          <Badge n={badge} />
        </span>
        <span className={`text-[10.5px] leading-none ${active ? "font-bold text-pine-800 dark:text-mint-100" : "font-semibold text-soft"}`}>{t(label)}</span>
      </>
    );
    const cls = "flex w-full cursor-pointer flex-col items-center gap-1 py-1 outline-none transition-transform active:scale-95 focus-visible:ring-2 focus-visible:ring-pine-500/40 rounded-xl";
    return (
      <li key={key} className="flex justify-center">
        {node === "link"
          ? <NavLink to={to} className={cls} aria-current={active ? "page" : undefined}>{inner}</NavLink>
          : <button type="button" onClick={onClick} className={cls} aria-expanded={active}>{inner}</button>}
      </li>
    );
  };

  const items = [
    tab("home", pathname === home, <Home className={ic} />, "Home", 0, "link", home),
    tab("chats", COMM.some((p) => pathname.startsWith(p)), <MessageCircle className={ic} />, "Chats", unread, "link", "/messages"),
  ];

  if (canCheckIn) {
    const active = pathname.startsWith("/check-in");
    items.push(
      <li key="checkin" className="flex justify-center">
        <NavLink to="/check-in" aria-label={t("Check in")} aria-current={active ? "page" : undefined} className="-mt-7 flex w-full cursor-pointer flex-col items-center gap-1 outline-none transition-transform active:scale-95 focus-visible:ring-2 focus-visible:ring-pine-500/40 rounded-2xl">
          <span className={`grid h-[58px] w-[58px] place-items-center rounded-full bg-gradient-to-br from-pine-500 via-pine-600 to-pine-800 text-white shadow-lg shadow-pine-900/30 ring-[5px] ring-card transition-all ${active ? "outline outline-2 outline-offset-2 outline-gold-400" : ""}`}>
            <ScanLine className="h-7 w-7" strokeWidth={2.2} />
          </span>
          <span className="text-[10.5px] font-extrabold leading-none text-pine-800 dark:text-mint-100">{t("Check in")}</span>
        </NavLink>
      </li>,
    );
  }
  for (const q of quick) items.push(tab(q.to, pathname.startsWith(q.to), q.icon, q.label, 0, "link", q.to));
  items.push(tab("menu", menuOpen, <Menu className={ic} />, "Menu", 0, "button", "", onMenu));

  return (
    <nav
      aria-label="Main navigation"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-mist/70 bg-card/90 shadow-[0_-8px_28px_-14px_rgba(0,0,0,0.22)] backdrop-blur-xl lg:hidden"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <ul className="mx-auto grid max-w-lg grid-cols-5 items-end px-1.5 pb-1 pt-1.5">{items}</ul>
    </nav>
  );
}
