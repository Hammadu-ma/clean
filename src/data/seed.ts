import type { DB } from "../types";
import { DEFAULT_PERMISSIONS } from "../permissions";

export const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
/** Fixed, stable name for each of the 7 possible weekday indices a
 *  timetable entry's `day` can hold (0=Monday..6=Sunday — see
 *  0039_configurable_working_days.sql for why Monday-first, not
 *  JS's Sunday-first Date.getDay()). Settings.workingDays is a subset of
 *  these 7 indices; this is what turns an index back into a label. Not
 *  itself configurable — schools choose which of these seven days are
 *  "working days", not what the seven days are. */
export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const PERIODS = [
  { period: 1, time: "08:00" },
  { period: 2, time: "09:00" },
  { period: 3, time: "10:30" },
  { period: 4, time: "11:30" },
  { period: 5, time: "13:30" },
  { period: 6, time: "14:30" },
];

/**
 * Empty starting state for the app.
 *
 * There is NO demo data here on purpose: years, terms, classes, subjects,
 * teachers, students, users, fees, announcements, etc. all come from Supabase
 * (created in the admin dashboard). This only provides the empty shape the
 * store merges server rows into, plus the built-in role definitions and a
 * default grading scale that the admin can edit.
 */
export function buildSeed(): DB {
  const roles: DB["roles"] = [
    { id: "superadmin", name: "Super Admin", description: "Full system access, including role & permission management.", permissions: ["*"], status: "active", system: true, appliesTo: ["admin"] },
    { id: "admin", name: "School Administrator", description: "School-wide administration across all modules.", permissions: [...(DEFAULT_PERMISSIONS.admin ?? [])], status: "active", system: true, appliesTo: ["admin"] },
    { id: "coordinator", name: "Academic Coordinator", description: "Manages academic activities and results, without user/role administration.", permissions: [...(DEFAULT_PERMISSIONS.coordinator ?? [])], status: "active", system: false, appliesTo: ["admin", "teacher"] },
    { id: "teacher", name: "Teacher", description: "Academic and communication access for assigned classes and students.", permissions: [...(DEFAULT_PERMISSIONS.teacher ?? [])], status: "active", system: true, appliesTo: ["teacher"] },
    { id: "student", name: "Student", description: "Access to own academic information and permitted communication.", permissions: [...(DEFAULT_PERMISSIONS.student ?? [])], status: "active", system: true, appliesTo: ["student"] },
    { id: "guardian", name: "Parent / Family", description: "Access to registered children and their communication.", permissions: [...(DEFAULT_PERMISSIONS.guardian ?? [])], status: "active", system: true, appliesTo: ["guardian"] },
  ];

  return {
    users: [],
    years: [],
    terms: [],
    classes: [],
    subjects: [],
    teachers: [],
    assignments: [],
    students: [],
    timetable: [],
    homework: [],
    structures: [],
    assessmentMarks: {},
    submissions: [],
    grading: [
      { min: 90, max: 100, grade: "A+", remark: "Outstanding" },
      { min: 80, max: 89.99, grade: "A", remark: "Excellent" },
      { min: 70, max: 79.99, grade: "B", remark: "Very good" },
      { min: 60, max: 69.99, grade: "C", remark: "Good" },
      { min: 50, max: 59.99, grade: "D", remark: "Fair" },
      { min: 0, max: 49.99, grade: "F", remark: "Needs improvement" },
    ],
    attendance: [],
    fees: [],
    paymentRequests: [],
    roles,
    announcements: [],
    conversations: [],
    messages: [],
    reports: [],
    notifications: [],
    events: [],
    audit: [],
    settings: {
      schoolName: "",
      motto: "",
      logos: [],
      activeLogoKey: undefined,
      bankAccounts: [],
      workingDays: [0, 1, 2, 3, 4],
      periods: PERIODS,
    },
  };
}
