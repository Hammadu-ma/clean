import { lazy, Suspense, type ReactNode } from "react";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
import { Compass } from "lucide-react";
import { AppProvider, homePathFor, useApp } from "./store";
import { AcademicYearProvider } from "./lib/yearContext";
import type { Role } from "./types";
import { AppShell, ShellContentLoading } from "./Layout";
import { isStaleChunkError, reloadForNewVersion } from "./lib/chunkRecovery";
import { AccessDenied, LoginPage } from "./pages/Auth";
import { ConfirmProvider, SkeletonCards, SkeletonPanel } from "./ui";

/**
 * Route-level code splitting: only the login screen + shell are in the.
 * initial bundle. Everything below (including the heavy recharts/jspdf/
 * dnd-kit-using academics page) is fetched on first navigation to a route
 * that needs it, not before — this is what actually gates first paint.
 *
 * Each page module is dynamic-import()'d once per named export below, but
 * the bundler/browser dedupes repeat import() calls to the same resolved
 * chunk, so e.g. all seven `./pages/people` exports still cost one fetch.
 */
function named<M extends Record<string, any>>(loader: () => Promise<M>) {
  const loadWithRecovery = async () => {
    try {
      return await loader();
    } catch (error) {
      // Stale tab after a redeploy: reload once (time-guarded) to pick up the new build.
      if (isStaleChunkError(error) && reloadForNewVersion()) {
        return await new Promise<M>(() => { /* the page is being replaced */ });
      }
      throw error;
    }
  };

  return new Proxy({} as { [K in keyof M]: M[K] }, {
    get: (_t, key: string) => lazy(() => loadWithRecovery().then((m) => ({ default: m[key] }))),
  });
}

const dashboards = named(() => import("./pages/dashboards"));
const { AdminDashboard, GuardianDashboard, StudentDashboard, TeacherDashboard } = dashboards;

const people = named(() => import("./pages/people"));
const { DroppedStudentsPage, FamiliesPage, FamilyProfilePage, GuardianFeesPage, ProfilePage, StudentProfilePage, StudentsPage, TeachersPage, UsersPage } = people;

const publicPages = named(() => import("./pages/public"));
const { LandingPage, ApplyPage, ApplicationStatusPage } = publicPages;
const admissions = named(() => import("./pages/admissions"));
const { ApplicationsPage } = admissions;

const bulkImport = named(() => import("./pages/bulkImport"));
const { BulkStudentsPage } = bulkImport;
const bulkMarks = named(() => import("./pages/bulkMarks"));
const { BulkMarksPage } = bulkMarks;

const academics = named(() => import("./pages/academics"));
const {
  AssignmentsPage, AttendancePage, AcademicYearsPage, ClassesPage, FeesPage, HomeworkPage, MarkEntryPage, ReportsPage, TimetablePage,
} = academics;

const staffAttendance = named(() => import("./pages/staffAttendance"));
const { StaffAttendancePage, StaffCheckInPage, StaffQrFullscreenPage, StaffScannerFullscreenPage } = staffAttendance;

const staffProfile = named(() => import("./pages/staffProfile"));
const { StaffProfilePage } = staffProfile;

const myChildren = named(() => import("./pages/myChildren"));
const { MyChildrenPage } = myChildren;

const payroll = named(() => import("./pages/payroll"));
const { PayrollPage, MyPayslipsPage } = payroll;
const expenses = named(() => import("./pages/expenses"));
const { ExpensesPage } = expenses;
const purchaseSlips = named(() => import("./pages/purchaseSlips"));
const { PurchaseSlipsPage } = purchaseSlips;
const purchaseBook = named(() => import("./pages/purchaseBook"));
const { PurchaseBookPage } = purchaseBook;
const store = named(() => import("./pages/store"));
const { StorePage } = store;
const paymentAnalysis = named(() => import("./pages/paymentAnalysis"));
const { PaymentAnalysisPage, PaymentDetailPage } = paymentAnalysis;
const devices = named(() => import("./pages/devices"));
const { DevicesPage } = devices;

const communication = named(() => import("./pages/communication"));
const { AnnouncementsPage, CommShell, EventsPage, MessagesPage, ModerationPage, NotificationsPage } = communication;

const library = named(() => import("./pages/library"));
const { LibraryPage } = library;

const admin = named(() => import("./pages/admin"));
const { AuditPage, RolesPage, SchoolSettingsPage } = admin;

/** Suspense fallback for a lazy page chunk still downloading. Mirrors the
 *  page's eventual layout (a stat row + a content panel) with shimmering
 *  placeholders instead of a spinner, so the shell doesn't jump/reflow once
 *  the real content lands. */
function PageLoading() {
  return (
    <div className="anim-rise p-4 sm:p-6">
      <div className="mb-4">
        <SkeletonCards n={4} />
      </div>
      <SkeletonPanel rows={6} />
    </div>
  );
}

/** Shown briefly while the initial Supabase session check is still in
 *  flight — avoids redirecting an already-signed-in person to /login just
 *  because currentUser hasn't resolved yet on this render. */
function CheckingSession() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-paper">
      <div className="h-8 w-8 animate-spin rounded-full border-[3px] border-pine-200 border-t-pine-700" />
    </div>
  );
}

/** Route-level authorization: checks the signed-in role, blocks everything else. */
function Guard({ roles, required, children }: { roles: Role[]; required?: string; children: ReactNode }) {
  const { currentUser, sessionChecked } = useApp();
  // Inside the shell: keep the sidebar, show skeletons only in the content area.
  if (!sessionChecked) return <ShellContentLoading />;
  if (!currentUser) return <Navigate to="/login" replace />;
  if (!roles.includes(currentUser.role)) {
    return <AccessDenied required={required ?? roles.map((r) => r[0].toUpperCase() + r.slice(1)).join(" / ")} />;
  }
  return <>{children}</>;
}

function HomeRedirect() {
  const { currentUser, sessionChecked } = useApp();
  if (!sessionChecked) return <CheckingSession />;
  if (!currentUser) return <Navigate to="/welcome" replace />;
  return <Navigate to={homePathFor(currentUser.role)} replace />;
}

function NotFound() {
  const { currentUser } = useApp();
  return (
    <AccessDenied
      required="A valid route"
      reason={
        currentUser
          ? "That address doesn't exist in the system. If you followed a link, it may have pointed to a section your role can't reach."
          : "Sign in to reach MATIF Mati Academy."
      }
    />
  );
}

export default function App() {
  return (
    <AppProvider>
      <AcademicYearProvider>
        <ConfirmProvider>
        <HashRouter>
        <Suspense fallback={<PageLoading />}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/welcome" element={<LandingPage />} />
          <Route path="/apply" element={<ApplyPage />} />
          <Route path="/apply/status" element={<ApplicationStatusPage />} />
          <Route path="/staff-qr" element={<StaffQrFullscreenPage />} />
          <Route path="/staff-scanner" element={<StaffScannerFullscreenPage />} />
          <Route path="/" element={<HomeRedirect />} />

          <Route element={<AppShell />}>
            {/* shared across all authenticated roles — communication (relationship-checked inside) */}
            <Route path="/announcements" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="Any signed-in user"><CommShell tab="announcements"><AnnouncementsPage /></CommShell></Guard>} />
            <Route path="/messages" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="Any signed-in user"><CommShell tab="messages"><MessagesPage /></CommShell></Guard>} />
            <Route path="/messages/:id" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="Any signed-in user"><CommShell tab="messages"><MessagesPage /></CommShell></Guard>} />
            <Route path="/notifications" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="Any signed-in user"><CommShell tab="notifications"><NotificationsPage /></CommShell></Guard>} />
            <Route path="/events" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="Any signed-in user"><CommShell tab="events"><EventsPage /></CommShell></Guard>} />
            <Route path="/moderation" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="communication.moderate permission"><ModerationPage /></Guard>} />
            <Route path="/devices" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="Any signed-in user"><DevicesPage /></Guard>} />
            <Route path="/profile" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="Any signed-in user"><ProfilePage /></Guard>} />

            {/*
              system administration & the /admin/* pages below: guarded here
              by "any signed-in role" rather than roles={["admin"]} — each of
              these components already does its own internal
              hasPermission()/relationship check (verified: roles.manage,
              audit.view, students.view, teachers.view, families.view,
              academics.view/manage_years, exams.view, assignments.view,
              homework.view, results.view, attendance.view, fees.view,
              users.manage), which is the REAL gate. Previously this literal
              roles={["admin"]} wrapper meant a custom role built on "teacher"
              or "guardian" could be granted e.g. students.view directly and
              still never reach the page that permission is for — the
              sidebar (Layout.tsx) only ever showed items from a fixed list
              per base role, and even a fixed sidebar link would have hit
              this exact wall. Scaling a role's permissions up now actually
              unlocks the matching page instead of silently doing nothing.
              /admin/dashboard is deliberately NOT included: AdminDashboard
              has no internal permission check of its own (it's a pure
              aggregate-stats view with no single permission it naturally
              maps to), so loosening it would remove its only access check
              entirely rather than replace it with a better one.
            */}
            <Route path="/admin/roles" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="roles.manage permission"><RolesPage /></Guard>} />
            <Route path="/admin/audit" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="audit.view permission"><AuditPage /></Guard>} />
            <Route path="/admin/settings" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="settings.manage permission"><SchoolSettingsPage /></Guard>} />

            {/* administrator */}
            <Route path="/admin/dashboard" element={<Guard roles={["admin"]} required="Administrator"><AdminDashboard /></Guard>} />
            <Route path="/admin/students" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="students.view permission"><StudentsPage /></Guard>} />
            <Route path="/admin/applications" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="admissions.manage permission"><ApplicationsPage /></Guard>} />
            <Route path="/admin/students/dropped" element={<Guard roles={["admin"]} required="students.view permission"><DroppedStudentsPage /></Guard>} />
            <Route path="/admin/students/:id" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="A relationship to this student, or students.view"><StudentProfilePage /></Guard>} />
            <Route path="/admin/import-export" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="students.view permission"><BulkStudentsPage /></Guard>} />
            <Route path="/my-children" element={<Guard roles={["admin", "teacher"]} required="A child linked to your account"><MyChildrenPage /></Guard>} />
            <Route path="/admin/staff/:key" element={<Guard roles={["admin", "teacher"]} required="Staff account"><StaffProfilePage /></Guard>} />
            <Route path="/admin/teachers" element={<Navigate to="/admin/staff" replace />} />
            <Route path="/admin/staff" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="teachers.view permission"><TeachersPage /></Guard>} />
            <Route path="/admin/families" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="families.view permission"><FamiliesPage /></Guard>} />
            <Route path="/admin/families/:key" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="families.view permission"><FamilyProfilePage /></Guard>} />
            <Route path="/admin/classes" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="academics.view permission"><ClassesPage /></Guard>} />
            <Route path="/admin/academic-years" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="academics.manage_years permission"><AcademicYearsPage /></Guard>} />
            <Route path="/admin/grade-configuration" element={<Navigate to="/admin/academic-years?tab=grading" replace />} />
            <Route path="/admin/timetable" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="academics.view permission"><TimetablePage /></Guard>} />
            <Route path="/admin/marks" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="exams.view permission"><MarkEntryPage /></Guard>} />
            <Route path="/admin/marks-import" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="exams.view permission"><BulkMarksPage /></Guard>} />
            <Route path="/admin/assignments" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="assignments.view permission"><AssignmentsPage /></Guard>} />
            <Route path="/admin/homework" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="homework.view permission"><HomeworkPage /></Guard>} />
            <Route path="/admin/reports" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="reports.view permission"><ReportsPage /></Guard>} />
            <Route path="/admin/staff-attendance" element={<Guard roles={["admin", "teacher"]} required="staff_attendance.manage permission"><StaffAttendancePage /></Guard>} />
            <Route path="/check-in" element={<Guard roles={["admin", "teacher"]} required="staff_attendance.checkin permission"><StaffCheckInPage /></Guard>} />
            <Route path="/admin/payment-analysis" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="fees.view, expenses.view or payroll.manage permission"><PaymentAnalysisPage /></Guard>} />
            <Route path="/admin/payment-analysis/:chart" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="fees.view, expenses.view or payroll.manage permission"><PaymentDetailPage /></Guard>} />
            <Route path="/admin/expenses" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="expenses.view permission"><ExpensesPage /></Guard>} />
            <Route path="/admin/purchase-slips" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="purchase_slips.view permission"><PurchaseSlipsPage /></Guard>} />
            <Route path="/admin/purchase-book" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="purchase_books.view permission"><PurchaseBookPage /></Guard>} />
            <Route path="/store" element={<Guard roles={["admin", "teacher"]} required="store.view permission"><StorePage /></Guard>} />
            <Route path="/admin/payroll" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="payroll.manage permission"><PayrollPage /></Guard>} />
            <Route path="/my-payslips" element={<Guard roles={["admin", "teacher"]} required="payroll.view_self permission"><MyPayslipsPage /></Guard>} />
            <Route path="/admin/attendance" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="attendance.view permission"><AttendancePage /></Guard>} />
            <Route path="/library" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="library.view permission"><LibraryPage /></Guard>} />
            <Route path="/admin/fees" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="fees.view permission"><FeesPage /></Guard>} />
            <Route path="/admin/users" element={<Guard roles={["admin", "teacher", "student", "guardian"]} required="users.manage permission"><UsersPage /></Guard>} />

            {/* teacher — scoped to assigned classes/students inside each page */}
            <Route path="/teacher/dashboard" element={<Guard roles={["teacher"]} required="Teacher"><TeacherDashboard /></Guard>} />
            <Route path="/teacher/classes" element={<Guard roles={["teacher"]} required="Teacher"><ClassesPage scoped /></Guard>} />
            <Route path="/teacher/students" element={<Guard roles={["teacher"]} required="Teacher"><StudentsPage scoped /></Guard>} />
            <Route path="/teacher/students/:id" element={<Guard roles={["teacher"]} required="Teacher"><StudentProfilePage /></Guard>} />
            <Route path="/teacher/attendance" element={<Guard roles={["teacher"]} required="Teacher"><AttendancePage /></Guard>} />
            <Route path="/teacher/marks" element={<Guard roles={["teacher"]} required="Teacher"><MarkEntryPage /></Guard>} />
            <Route path="/teacher/marks-import" element={<Guard roles={["teacher"]} required="Teacher"><BulkMarksPage /></Guard>} />
            <Route path="/teacher/assignments" element={<Guard roles={["teacher"]} required="Teacher"><AssignmentsPage /></Guard>} />
            <Route path="/teacher/homework" element={<Guard roles={["teacher"]} required="Teacher"><HomeworkPage /></Guard>} />

            {/* student — own records only */}
            <Route path="/student/dashboard" element={<Guard roles={["student"]} required="Student"><StudentDashboard /></Guard>} />
            <Route path="/student/classes" element={<Guard roles={["student"]} required="Student"><ClassesPage scoped /></Guard>} />
            <Route path="/student/grades" element={<Guard roles={["student"]} required="Student"><ReportsPage /></Guard>} />
            <Route path="/student/attendance" element={<Guard roles={["student"]} required="Student"><AttendancePage /></Guard>} />
            <Route path="/student/assignments" element={<Guard roles={["student"]} required="Student"><AssignmentsPage /></Guard>} />
            <Route path="/student/homework" element={<Guard roles={["student"]} required="Student"><HomeworkPage /></Guard>} />

            {/* guardian — registered children only */}
            <Route path="/guardian/dashboard" element={<Guard roles={["guardian"]} required="Guardian"><GuardianDashboard /></Guard>} />
            <Route path="/guardian/children" element={<Guard roles={["guardian"]} required="Guardian"><StudentsPage scoped /></Guard>} />
            <Route path="/guardian/children/:id" element={<Guard roles={["guardian"]} required="Guardian"><StudentProfilePage /></Guard>} />
            <Route path="/guardian/grades" element={<Guard roles={["guardian"]} required="Guardian"><ReportsPage /></Guard>} />
            <Route path="/guardian/attendance" element={<Guard roles={["guardian"]} required="Guardian"><AttendancePage /></Guard>} />
            <Route path="/guardian/fees" element={<Guard roles={["guardian"]} required="Guardian"><GuardianFeesPage /></Guard>} />
            <Route path="/guardian/assignments" element={<Guard roles={["guardian"]} required="Guardian"><AssignmentsPage /></Guard>} />
            <Route path="/guardian/homework" element={<Guard roles={["guardian"]} required="Guardian"><HomeworkPage /></Guard>} />

            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
        </Suspense>
        </HashRouter>
        </ConfirmProvider>
      </AcademicYearProvider>
    </AppProvider>
  );
}
