# matifmati — working notes (keep short; update when things change)

School management app. React 18 + Vite + TS + Tailwind 4, TanStack Query, Vercel (`/api` serverless), Supabase (Postgres/Auth/RLS) + R2 storage.

## Layout
- `src/pages/*` UI by area (largest: academics 6k, people 5k lines — grep, don't read whole)
- `src/lib/*` helpers (api, backend, pdf generators, i18n, dbCache, session)
- `src/rbac.ts`, `src/permissions.ts` role/permission model (admin/teacher/student/guardian + role_defs)
- `api/` Vercel functions: auth, rpc (fixed allowlist), storage, push, health
- `supabase/migrations/NNNN_*.sql` apply in order; `supabase/functions/*` edge fns

## Database
Project ref `ydkpnxxgrhknonrgcrgq` (https://ydkpnxxgrhknonrgcrgq.supabase.co). All tables RLS-enabled.
Core: schools, academic_years(status/is_active), terms, classes, sections, subjects, class_subjects, students, enrollments(year-scoped), teachers, teacher_assignments, timetable_entries, profiles(role, role_def_id), role_defs/permissions/role_permissions.
Assessment: assessment_structures/items/marks, mark_submissions(draft→submitted→approved→published), mark_audit, mark_blank_reasons.
Finance: fee_items, fee_templates, fee_payment_requests, fee_whitelist, expenses, payroll_*, purchase_slips/lines.
Other: attendance_registers/entries, staff_attendance(+settings/tokens), library_*, store_*, messages/conversations, announcements, events, notifications, push_*, device_sessions, audit_log, lumen_* (separate, empty).
Most year-scoped tables use `year_id default current_year_id()`.

## Rules
- Never put service-role key in `src/` or `VITE_*`. Secrets live in Vercel env only.
- DB changes = new numbered migration file + apply via Supabase; inspect schema first.
- Verify with `npm run typecheck` before pushing. Push straight to `main`.
- Be terse; edit in place with targeted diffs, don't rewrite big files.

## Public site & admissions (0157)
- Public routes (no login): `/welcome` landing, `/apply` form, `/apply/status` lookup — `src/pages/public.tsx`. Signed-out `/` redirects to `/welcome`.
- `api/public-apply.ts` (edge, service role) -> service_role-only SQL fns `public_submit_application`, `public_application_status`, `public_site_meta`. Table `admission_applications` has RLS with no policies.
- Admin: `/admin/applications` (`admissions.manage`) -> `list_applications` / `review_application` (approve calls `save_student`).
- Landing content: `schools.site_content` jsonb `{admissionsOpen, about, highlights[{title,body}], contact{phone,email,address}}`; defaults used when empty.


## Admission fee (0193)
- `schools.site_content.admissionFee {enabled, amount}`, set on /admin/applications (`set_admission_fee`). When on and a bank account exists, `/apply` adds a Payment step; `api/public-apply.ts` stores the receipt in the private Supabase bucket `admission-receipts` (view: `?receipt=<application id>`).

## Receipt scanner (`src/lib/receiptOcr.ts`)
- On-device only (tesseract.js + jsQR, no AI). Reads amount, reference, date, bank/method, payer, receiver, reason; each key field has a confidence, forms pre-fill only medium/high.
- Cross-checks: QR id, FT… ref encodes date (FT+YY+day-of-year), Awash id starts YYMMDDhhmm, total = amount+comm+VAT, amount in words, 2nd OCR pass merged. `matchSchoolAccount` picks the school bank account from the receiver tail/name.
- Shared UI: `src/ReceiptNote.tsx`; used in academics (RecordPaymentModal), people (guardian pay), libraryCart.
