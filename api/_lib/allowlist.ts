/**
 * The allowlist.
 *
 * This is the single most important file in the backend. The browser can no
 * longer reach PostgREST, so the ONLY database operations that exist as far
 * as the internet is concerned are the ones named below. A function that
 * isn't here cannot be called, whatever the client sends.
 *
 * Two things this buys beyond RLS:
 *
 *   - No table surface. Previously the anon key gave the browser the full
 *     PostgREST API: every table, every column, every filter operator, bounded
 *     only by policy correctness. One policy with a gap was one exposed table.
 *     Now there is no `from('students').select('*')` to get wrong.
 *
 *   - Enforced bounds. `p_limit` is clamped here as well as in SQL, so a
 *     client asking for a million rows gets 200 regardless of what the
 *     function would have allowed.
 *
 * Every entry declares its arguments. Anything not declared is DROPPED before
 * the call — not rejected, dropped — so an extra field in a request body can
 * never become an extra argument to a SQL function.
 */

type ArgType = "string" | "number" | "boolean" | "date" | "timestamp" | "string[]" | "json";

interface ArgSpec {
  type: ArgType;
  optional?: boolean;
  /** Clamp for numeric arguments — the server's own ceiling. */
  max?: number;
  min?: number;
  /** Cap on string length, so a search term can't be used to burn CPU. */
  maxLength?: number;
  /** For `json`: maximum number of keys, so a payload can't be unbounded. */
  maxKeys?: number;
}

interface RpcSpec {
  args: Record<string, ArgSpec>;
  /** GET-safe reads are cheap to retry and can be prefetched. */
  read: boolean;
  /** Per-minute ceiling per user for this specific function. */
  rateLimit?: number;
}

const ID: ArgSpec = { type: "string", optional: true, maxLength: 128 };
const SEARCH: ArgSpec = { type: "string", optional: true, maxLength: 100 };
const LIMIT: ArgSpec = { type: "number", optional: true, min: 1, max: 200 };
const OFFSET: ArgSpec = { type: "number", optional: true, min: 0, max: 100_000 };

export const RPC_ALLOWLIST: Record<string, RpcSpec> = {
  /* ---------- session & reference ---------- */
  get_bootstrap: { read: true, args: { p_year_id: ID } },
  get_bootstrap_v3: { read: true, args: { p_year_id: ID } },
  get_reference: { read: true, args: { p_year_id: ID } },
  my_scope: { read: true, args: { p_year_id: ID } },
  my_permissions: { read: true, args: {} },
  /* tiny "has anything changed?" fingerprints (0123_egress_pulse_functions.sql) */
  pending_fee_payments_count: { read: true, args: { p_year_id: ID } },
  notifications_pulse: { read: true, args: { p_year_id: ID } },
  messaging_pulse: { read: true, args: { p_year_id: ID } },
  thread_pulse: { read: true, args: { p_conversation_id: { type: "string", maxLength: 128 } } },
  get_year_grade_flags: { read: true, args: {} },

  /* ---------- students ---------- */
  list_students: {
    read: true,
    args: {
      p_year_id: ID,
      p_class_id: ID,
      p_section_id: ID,
      p_status: { type: "string", optional: true, maxLength: 20 },
      p_search: SEARCH,
      p_sort: { type: "string", optional: true, maxLength: 10 },
      p_limit: LIMIT,
      p_offset: OFFSET,
    },
  },
  teacher_section_counts: { read: true, args: { p_year_id: ID } },
  section_student_counts: { read: true, args: { p_year_id: ID } },
  staff_directory: { read: true, args: {} },
  get_staff_profile: { read: true, rateLimit: 120, args: { p_key: { type: "string", maxLength: 64 } } },
  get_student_results: { read: true, args: { p_student_id: ID, p_year_id: ID, p_published_only: { type: "boolean", optional: true } } },
  get_class_report: { read: true, args: { p_year_id: ID, p_class_id: { type: "string", maxLength: 128 }, p_section_id: ID, p_published_only: { type: "boolean", optional: true } } },
  get_student_detail: {
    read: true,
    args: { p_student_id: { type: "string", maxLength: 128 }, p_year_id: ID },
  },
  list_users: {
    read: true,
    args: {
      p_year_id: ID,
      p_role: { type: "string", optional: true, maxLength: 20 },
      p_status: { type: "string", optional: true, maxLength: 20 },
      p_search: SEARCH,
      p_class_id: ID,
      p_section_id: ID,
      p_limit: LIMIT,
      p_offset: OFFSET,
    },
  },

  /* ---------- academics ---------- */
  get_marksheet: { read: true, args: { p_structure_id: { type: "string", maxLength: 128 } } },
  get_register: {
    read: true,
    args: { p_year_id: ID, p_class_id: ID, p_section_id: ID, p_day: { type: "date" } },
  },
  get_attendance_summary: {
    read: true,
    args: {
      p_year_id: ID,
      p_class_id: ID,
      p_section_id: ID,
      p_from: { type: "date", optional: true },
      p_to: { type: "date", optional: true },
    },
  },
  get_attendance_summary_page: {
    read: true,
    args: {
      p_year_id: ID,
      p_class_id: ID,
      p_section_id: ID,
      p_from: { type: "date", optional: true },
      p_to: { type: "date", optional: true },
      p_search: SEARCH,
      p_limit: LIMIT,
      p_offset: OFFSET,
    },
  },
  list_assessment_structures: { read: true, args: { p_year_id: ID } },
  get_marksheet_page: {
    read: true,
    args: {
      p_structure_id: { type: "string", maxLength: 128 },
      p_section_id: ID,
      p_search: SEARCH,
      p_limit: LIMIT,
      p_offset: OFFSET,
    },
  },

  /* ---------- fees ---------- */
  list_fees: {
    read: true,
    args: {
      p_year_id: ID,
      p_class_id: ID,
      p_section_id: ID,
      p_only_outstanding: { type: "boolean", optional: true },
      p_search: SEARCH,
      p_limit: LIMIT,
      p_offset: OFFSET,
    },
  },
  list_fee_student_summary: {
    read: true,
    args: {
      p_year_id: ID, p_class_id: ID, p_section_id: ID, p_search: SEARCH,
      p_limit: LIMIT, p_offset: OFFSET,
    },
  },
  get_fee_ledger: { read: true, args: { p_year_id: ID, p_student_id: ID } },
  get_fee_records: {
    read: true,
    args: {
      p_year_id: ID, p_class_id: ID, p_search: SEARCH,
      p_status: { type: "string", optional: true, maxLength: 20 },
      p_method: { type: "string", optional: true, maxLength: 60 },
      p_kind: { type: "string", optional: true, maxLength: 10 },
      p_receiver: { type: "string", optional: true, maxLength: 120 },
      p_student_id: ID,
      p_limit: LIMIT, p_offset: OFFSET,
    },
  },
  list_fee_payment_requests: {
    read: true,
    args: {
      p_year_id: ID,
      p_status: { type: "string", optional: true, maxLength: 20 },
      p_search: SEARCH,
      p_receipt_only: { type: "boolean", optional: true },
      p_limit: LIMIT, p_offset: OFFSET,
    },
  },

  /* ---------- communication ---------- */
  list_conversations: { read: true, args: { p_year_id: ID, p_limit: LIMIT, p_offset: OFFSET } },
  get_message_report_context: { read: true, rateLimit: 60, args: { p_report_id: { type: "string", maxLength: 128 } } },
  list_message_reports: { read: true, rateLimit: 60, args: { p_status: { type: "string", optional: true, maxLength: 20 }, p_limit: LIMIT, p_offset: OFFSET } },
  list_messages: {
    read: true,
    args: {
      p_conversation_id: { type: "string", maxLength: 128 },
      p_before: { type: "timestamp", optional: true },
      p_limit: LIMIT,
    },
  },
  list_notifications: {
    read: true,
    args: {
      p_before: { type: "timestamp", optional: true },
      p_limit: LIMIT,
      p_unread_only: { type: "boolean", optional: true },
    },
  },
  list_audit: {
    read: true,
    args: { p_year_id: ID, p_before: { type: "timestamp", optional: true }, p_limit: LIMIT },
  },
  clear_fee_receipt: {
    read: false,
    args: { p_request_id: { type: "string", maxLength: 128 } },
  },
  clear_audit_log: {
    read: false,
    rateLimit: 10,
    args: {},
  },
  clear_audit_log_v2: {
    read: false,
    rateLimit: 10,
    args: {},
  },
  delete_audit_entry: {
    read: false,
    rateLimit: 30,
    args: { p_id: { type: "string", maxLength: 64 } },
  },

  /* ---------- writes ---------- */
  save_student_marks: {
    read: false,
    rateLimit: 240, // mark entry is bursty by nature — a teacher tabs through a class
    args: {
      p_structure_id: { type: "string", maxLength: 128 },
      p_student_id: { type: "string", maxLength: 128 },
      p_values: { type: "json", maxKeys: 100 },
    },
  },
  export_marksheet: {
    read: true,
    rateLimit: 30,
    args: { p_structure_id: { type: "string", maxLength: 128 } },
  },
  bulk_save_marks: {
    read: false,
    rateLimit: 30,
    args: { p_structure_id: { type: "string", maxLength: 128 }, p_payload: { type: "json", maxKeys: 2 } },
  },
  save_marks_batch: {
    read: false,
    rateLimit: 60,
    args: { p_structure_id: { type: "string", maxLength: 128 }, p_payload: { type: "json", maxKeys: 1 } },
  },
  save_register: {
    read: false,
    rateLimit: 60,
    args: {
      p_year_id: { type: "string", maxLength: 128 },
      p_class_id: { type: "string", maxLength: 128 },
      p_section_id: { type: "string", maxLength: 128 },
      p_day: { type: "date" },
      p_marks: { type: "json", maxKeys: 500 }, // a section's register
    },
  },
  send_message: {
    read: false,
    rateLimit: 60,
    args: {
      p_conversation_id: { type: "string", maxLength: 128 },
      p_body: { type: "string", maxLength: 4000 },
      p_id: { type: "string", optional: true, maxLength: 128 },
    },
  },
  /* ---------- staff attendance (QR check-in) ---------- */
  get_staff_checkin_token: { read: false, rateLimit: 60, args: {} },
  regenerate_staff_checkin_token: { read: false, rateLimit: 10, args: {} },
  staff_check_in: { read: false, rateLimit: 20, args: { p_token: { type: "string", maxLength: 128 } } },
  staff_scan_check_in: { read: false, rateLimit: 240, args: { p_staff_no: { type: "string", maxLength: 40 } } },
  get_staff_attendance_day: { read: true, args: { p_day: { type: "date" } } },
  set_staff_attendance: {
    read: false,
    rateLimit: 240,
    args: {
      p_profile_id: { type: "string", maxLength: 64 },
      p_day: { type: "date" },
      p_status: { type: "string", maxLength: 20 },
      p_note: { type: "string", optional: true, maxLength: 300 },
    },
  },
  get_staff_attendance_summary: { read: true, args: { p_from: { type: "date" }, p_to: { type: "date" } } },
  get_my_staff_attendance: {
    read: true,
    args: { p_from: { type: "date", optional: true }, p_to: { type: "date", optional: true } },
  },
  get_staff_attendance_settings: { read: true, args: {} },
  set_staff_attendance_settings: { read: false, rateLimit: 20, args: {
      p_reset_time: { type: "string", optional: true, maxLength: 8 },
      p_scan_start: { type: "string", optional: true, maxLength: 8 },
      p_scan_end: { type: "string", optional: true, maxLength: 8 },
      p_late_end: { type: "string", optional: true, maxLength: 8 },
    },
  },
  /* Staff payroll (0097) */
  get_payroll_staff: { read: true, args: {} },
  set_staff_pay: {
    read: false,
    rateLimit: 60,
    args: { p_profile_id: { type: "string", maxLength: 64 }, p_base_salary: { type: "number", min: 0, max: 100_000_000 } },
  },
  set_staff_bank: {
    read: false,
    rateLimit: 60,
    args: {
      p_profile_id: { type: "string", maxLength: 64 },
      p_bank_name: { type: "string", optional: true, maxLength: 80 },
      p_account_number: { type: "string", optional: true, maxLength: 60 },
      p_account_holder: { type: "string", optional: true, maxLength: 120 },
    },
  },
  add_payroll_item: {
    read: false,
    rateLimit: 60,
    args: {
      p_profile_id: { type: "string", maxLength: 64 },
      p_kind: { type: "string", maxLength: 20 },
      p_label: { type: "string", maxLength: 80 },
      p_amount: { type: "number", min: 0, max: 100_000_000 },
    },
  },
  delete_payroll_item: { read: false, rateLimit: 60, args: { p_id: { type: "string", maxLength: 64 } } },
  create_payroll_run: { read: false, rateLimit: 10, args: { p_period: { type: "string", maxLength: 7 } } },
  get_payroll_runs: { read: true, args: {} },
  get_payroll_run: { read: true, args: { p_run_id: { type: "string", maxLength: 64 } } },
  update_payroll_line: {
    read: false,
    rateLimit: 120,
    args: {
      p_line_id: { type: "string", maxLength: 64 },
      p_extra_deduction: { type: "number", min: 0, max: 100_000_000 },
      p_note: { type: "string", optional: true, maxLength: 200 },
    },
  },
  mark_payroll_run_paid: { read: false, rateLimit: 10, args: { p_run_id: { type: "string", maxLength: 64 } } },
  delete_payroll_run: { read: false, rateLimit: 10, args: { p_run_id: { type: "string", maxLength: 64 } } },
  get_my_payslips: { read: true, args: {} },
  /* Purchase slips (0127) */
  get_purchase_slips: {
    read: true,
    rateLimit: 120,
    args: {
      p_from: { type: "date", optional: true },
      p_to: { type: "date", optional: true },
      p_search: SEARCH,
      p_include_void: { type: "boolean", optional: true },
      p_limit: LIMIT,
      p_offset: OFFSET,
    },
  },
  add_purchase_slip: {
    read: false,
    rateLimit: 30,
    args: {
      p_date: { type: "date" },
      p_requester: { type: "string", maxLength: 120 },
      p_buyer: { type: "string", optional: true, maxLength: 120 },
      p_notes: { type: "string", optional: true, maxLength: 300 },
      p_payload: { type: "json", maxKeys: 2 },
      p_account_name: { type: "string", optional: true, maxLength: 120 },
      p_account_no: { type: "string", optional: true, maxLength: 60 },
    },
  },
  get_purchase_slip_summary: { read: true, rateLimit: 120, args: {} },
  void_purchase_slip: { read: false, rateLimit: 30, args: { p_id: { type: "string", maxLength: 64 }, p_reason: { type: "string", maxLength: 200 } } },
  /* Purchase book (0149) */
  get_purchase_books: {
    read: true,
    rateLimit: 120,
    args: {
      p_from: { type: "date", optional: true },
      p_to: { type: "date", optional: true },
      p_search: SEARCH,
      p_include_void: { type: "boolean", optional: true },
      p_limit: LIMIT,
      p_offset: OFFSET,
    },
  },
  add_purchase_book: {
    read: false,
    rateLimit: 30,
    args: {
      p_date: { type: "date" },
      p_requester: { type: "string", maxLength: 120 },
      p_buyer: { type: "string", optional: true, maxLength: 120 },
      p_notes: { type: "string", optional: true, maxLength: 300 },
      p_payload: { type: "json", maxKeys: 2 },
      p_account_name: { type: "string", optional: true, maxLength: 120 },
      p_account_no: { type: "string", optional: true, maxLength: 60 },
      p_payment_status: { type: "string", maxLength: 20 },
    },
  },
  get_purchase_book_summary: { read: true, rateLimit: 120, args: {} },
  get_purchase_book_settings: { read: true, rateLimit: 120, args: {} },
  set_purchase_book_settings: { read: false, rateLimit: 30, args: { p_group_days: { type: "number", min: 0, max: 31 } } },
  void_purchase_book: { read: false, rateLimit: 30, args: { p_id: { type: "string", maxLength: 64 }, p_reason: { type: "string", maxLength: 200 } } },
  /* School expenses (0104) */
  get_expenses: {
    read: true,
    rateLimit: 240,
    args: {
      p_from: { type: "date", optional: true },
      p_to: { type: "date", optional: true },
      p_category: { type: "string", optional: true, maxLength: 60 },
      p_search: SEARCH,
      p_include_void: { type: "boolean", optional: true },
      p_limit: LIMIT,
      p_offset: OFFSET,
    },
  },
  get_expense_summary: {
    read: true,
    rateLimit: 120,
    args: {
      p_from: { type: "date", optional: true },
      p_to: { type: "date", optional: true },
      p_category: { type: "string", optional: true, maxLength: 60 },
      p_search: SEARCH,
    },
  },
  add_expense: {
    read: false,
    rateLimit: 60,
    args: {
      p_date: { type: "date" },
      p_category: { type: "string", maxLength: 60 },
      p_description: { type: "string", maxLength: 200 },
      p_amount: { type: "number", min: 0.01, max: 1_000_000_000 },
      p_payee: { type: "string", optional: true, maxLength: 120 },
      p_method: { type: "string", optional: true, maxLength: 40 },
      p_reference: { type: "string", optional: true, maxLength: 80 },
      p_notes: { type: "string", optional: true, maxLength: 500 },
    },
  },
  update_expense: {
    read: false,
    rateLimit: 60,
    args: {
      p_id: { type: "string", maxLength: 64 },
      p_date: { type: "date" },
      p_category: { type: "string", maxLength: 60 },
      p_description: { type: "string", maxLength: 200 },
      p_amount: { type: "number", min: 0.01, max: 1_000_000_000 },
      p_payee: { type: "string", optional: true, maxLength: 120 },
      p_method: { type: "string", optional: true, maxLength: 40 },
      p_reference: { type: "string", optional: true, maxLength: 80 },
      p_notes: { type: "string", optional: true, maxLength: 500 },
    },
  },
  get_expense_categories: { read: true, rateLimit: 120, args: { p_include_inactive: { type: "boolean", optional: true } } },
  add_expense_category: { read: false, rateLimit: 30, args: { p_name: { type: "string", maxLength: 60 } } },
  rename_expense_category: { read: false, rateLimit: 30, args: { p_id: { type: "string", maxLength: 64 }, p_name: { type: "string", maxLength: 60 } } },
  set_expense_category_active: { read: false, rateLimit: 30, args: { p_id: { type: "string", maxLength: 64 }, p_active: { type: "boolean" } } },
  delete_expense_category: { read: false, rateLimit: 30, args: { p_id: { type: "string", maxLength: 64 } } },
  void_expense: { read: false, rateLimit: 30, args: { p_id: { type: "string", maxLength: 64 }, p_reason: { type: "string", maxLength: 200 } } },

  /* School store (0114) */
  get_store_items: {
    read: true, rateLimit: 240,
    args: { p_search: SEARCH, p_category: { type: "string", optional: true, maxLength: 60 }, p_include_inactive: { type: "boolean", optional: true } },
  },
  get_store_summary: { read: true, rateLimit: 120, args: {} },
  get_store_loans: {
    read: true, rateLimit: 240,
    args: {
      p_scope: { type: "string", optional: true, maxLength: 20 }, p_mine: { type: "boolean", optional: true },
      p_search: SEARCH, p_limit: LIMIT, p_offset: OFFSET,
    },
  },
  get_store_movements: { read: true, rateLimit: 120, args: { p_item: { type: "string", maxLength: 64 }, p_limit: LIMIT } },
  get_store_staff: { read: true, rateLimit: 60, args: {} },
  get_store_borrowers: { read: true, rateLimit: 120, args: { p_search: SEARCH, p_limit: LIMIT, p_offset: OFFSET } },
  get_store_history: {
    read: true, rateLimit: 120,
    args: {
      p_outcome: { type: "string", optional: true, maxLength: 20 }, p_days: { type: "number", optional: true, min: 1, max: 3650 },
      p_search: SEARCH, p_limit: LIMIT, p_offset: OFFSET,
    },
  },
  save_store_item: {
    read: false, rateLimit: 60,
    args: {
      p_id: { type: "string", optional: true, maxLength: 64 }, p_name: { type: "string", maxLength: 120 },
      p_category: { type: "string", optional: true, maxLength: 60 }, p_location: { type: "string", optional: true, maxLength: 120 },
      p_kind: { type: "string", maxLength: 20 }, p_qty: { type: "number", min: 0, max: 1_000_000 },
      p_low: { type: "number", optional: true, min: 0, max: 1_000_000 }, p_notes: { type: "string", optional: true, maxLength: 500 },
    },
  },
  set_store_item_active: { read: false, rateLimit: 60, args: { p_id: { type: "string", maxLength: 64 }, p_active: { type: "boolean" } } },
  receive_store_stock: {
    read: false, rateLimit: 60,
    args: { p_item: { type: "string", maxLength: 64 }, p_qty: { type: "number", min: 1, max: 1_000_000 }, p_note: { type: "string", optional: true, maxLength: 300 } },
  },
  request_store_item: {
    read: false, rateLimit: 60,
    args: {
      p_item: { type: "string", maxLength: 64 }, p_qty: { type: "number", min: 1, max: 1_000_000 },
      p_purpose: { type: "string", optional: true, maxLength: 200 }, p_due: { type: "date", optional: true },
    },
  },
  cancel_store_request: { read: false, rateLimit: 60, args: { p_id: { type: "string", maxLength: 64 } } },
  decide_store_request: {
    read: false, rateLimit: 120,
    args: { p_id: { type: "string", maxLength: 64 }, p_approve: { type: "boolean" }, p_note: { type: "string", optional: true, maxLength: 300 } },
  },
  issue_store_item: {
    read: false, rateLimit: 120,
    args: {
      p_item: { type: "string", maxLength: 64 }, p_borrower: { type: "string", maxLength: 64 }, p_qty: { type: "number", min: 1, max: 1_000_000 },
      p_purpose: { type: "string", optional: true, maxLength: 200 }, p_due: { type: "date", optional: true },
    },
  },
  return_store_item: {
    read: false, rateLimit: 120,
    args: { p_id: { type: "string", maxLength: 64 }, p_condition: { type: "string", optional: true, maxLength: 12 }, p_note: { type: "string", optional: true, maxLength: 300 } },
  },
  /* Library inventory (0090) */
  library_list_books: { read: true, rateLimit: 240, args: { p_search: SEARCH, p_grade: { type: "string", optional: true, maxLength: 40 }, p_include_archived: { type: "boolean", optional: true }, p_limit: LIMIT, p_offset: OFFSET } },
  library_list_transactions: { read: true, rateLimit: 240, args: { p_status: { type: "string", optional: true, maxLength: 20 }, p_student_id: { type: "string", optional: true, maxLength: 128 }, p_book_id: { type: "string", optional: true, maxLength: 64 }, p_limit: LIMIT, p_offset: OFFSET } },
  library_summary: { read: true, rateLimit: 120, args: {} },
  library_my_students: { read: true, rateLimit: 120, args: {} },
  library_save_book: { read: false, rateLimit: 60, args: { p_payload: { type: "json", maxKeys: 20 } } },
  library_delete_book: { read: false, rateLimit: 30, args: { p_book_id: { type: "string", maxLength: 64 } } },
  library_request: { read: false, rateLimit: 30, args: { p_book_id: { type: "string", maxLength: 64 }, p_student_id: { type: "string", maxLength: 128 }, p_kind: { type: "string", maxLength: 20 }, p_qty: { type: "number", optional: true, min: 1, max: 5 }, p_note: { type: "string", optional: true, maxLength: 500 }, p_pay_mode: { type: "string", optional: true, maxLength: 10 } } },
  library_cancel_request: { read: false, rateLimit: 60, args: { p_id: { type: "string", maxLength: 64 } } },
  library_review: { read: false, rateLimit: 120, args: { p_id: { type: "string", maxLength: 64 }, p_decision: { type: "string", maxLength: 20 }, p_note: { type: "string", optional: true, maxLength: 500 }, p_due_date: { type: "date", optional: true }, p_paid: { type: "boolean", optional: true } } },
  library_transfer: { read: false, rateLimit: 120, args: { p_book_id: { type: "string", maxLength: 64 }, p_student_id: { type: "string", maxLength: 128 }, p_kind: { type: "string", maxLength: 20 }, p_qty: { type: "number", optional: true, min: 1, max: 100 }, p_due_date: { type: "date", optional: true }, p_note: { type: "string", optional: true, maxLength: 500 }, p_paid: { type: "boolean", optional: true } } },
  library_list_families: { read: true, rateLimit: 120, args: { p_search: SEARCH, p_limit: LIMIT, p_offset: OFFSET } },
  library_checkout: { read: false, rateLimit: 30, args: { p_student_id: { type: "string", maxLength: 128 }, p_pay_mode: { type: "string", maxLength: 10 }, p_payload: { type: "json", maxKeys: 2 }, p_note: { type: "string", optional: true, maxLength: 500 }, p_bank_account_id: { type: "string", optional: true, maxLength: 128 }, p_bank_name: { type: "string", optional: true, maxLength: 120 }, p_reference: { type: "string", optional: true, maxLength: 120 }, p_receipt_path: { type: "string", optional: true, maxLength: 600 }, p_receipt_name: { type: "string", optional: true, maxLength: 300 } } },
  library_sell_many: { read: false, rateLimit: 60, args: { p_student_id: { type: "string", maxLength: 128 }, p_payload: { type: "json", maxKeys: 2 }, p_amount_paid: { type: "number", optional: true, min: 0, max: 100000000 }, p_note: { type: "string", optional: true, maxLength: 500 } } },
  library_checkout_paid: { read: false, rateLimit: 30, args: { p_student_id: { type: "string", maxLength: 128 }, p_pay_mode: { type: "string", maxLength: 10 }, p_payload: { type: "json", maxKeys: 2 }, p_note: { type: "string", optional: true, maxLength: 500 }, p_bank_account_id: { type: "string", optional: true, maxLength: 128 }, p_bank_name: { type: "string", optional: true, maxLength: 120 }, p_reference: { type: "string", optional: true, maxLength: 120 }, p_receipt_path: { type: "string", optional: true, maxLength: 600 }, p_receipt_name: { type: "string", optional: true, maxLength: 300 }, p_amount_paid: { type: "number", optional: true, min: 0, max: 100000000 } } },
  library_review_order_paid: { read: false, rateLimit: 120, args: { p_order_id: { type: "string", maxLength: 64 }, p_decision: { type: "string", maxLength: 20 }, p_note: { type: "string", optional: true, maxLength: 500 }, p_paid: { type: "boolean", optional: true } } },
  library_order_amounts: { read: true, rateLimit: 240, args: { p_order_id: { type: "string", maxLength: 64 } } },
  library_review_order: { read: false, rateLimit: 120, args: { p_order_id: { type: "string", maxLength: 64 }, p_decision: { type: "string", maxLength: 20 }, p_note: { type: "string", optional: true, maxLength: 500 }, p_paid: { type: "boolean", optional: true } } },
  library_transfer_many: { read: false, rateLimit: 60, args: { p_student_id: { type: "string", maxLength: 128 }, p_kind: { type: "string", maxLength: 20 }, p_payload: { type: "json", maxKeys: 2 }, p_due_date: { type: "date", optional: true }, p_note: { type: "string", optional: true, maxLength: 500 }, p_paid: { type: "boolean", optional: true } } },
  get_payment_analytics: { read: true, rateLimit: 60, args: { p_year_id: { type: "string", optional: true, maxLength: 128 }, p_from: { type: "date", optional: true }, p_to: { type: "date", optional: true } } },
  fee_source_stats: { read: true, rateLimit: 120, args: { p_year_id: { type: "string", optional: true, maxLength: 128 } } },
  library_history_people: { read: true, rateLimit: 120, args: { p_view: { type: "string", maxLength: 12 }, p_search: SEARCH, p_limit: LIMIT, p_offset: OFFSET } },
  library_history_person_books: { read: true, rateLimit: 240, args: { p_person: { type: "string", maxLength: 140 }, p_view: { type: "string", maxLength: 12 } } },
  library_list_staff: { read: true, rateLimit: 120, args: { p_search: SEARCH, p_limit: LIMIT, p_offset: OFFSET } },
  library_lend_staff: { read: false, rateLimit: 60, args: { p_staff_id: { type: "string", maxLength: 64 }, p_payload: { type: "json", maxKeys: 2 }, p_due_date: { type: "date", optional: true }, p_note: { type: "string", optional: true, maxLength: 500 } } },
  library_return: { read: false, rateLimit: 120, args: { p_id: { type: "string", maxLength: 64 }, p_outcome: { type: "string", optional: true, maxLength: 20 }, p_note: { type: "string", optional: true, maxLength: 500 } } },

  /* Fee editing + billing whitelist (0098) */
  update_fee_item: { read: false, rateLimit: 60, args: { p_fee_item_id: { type: "string", maxLength: 128 }, p_label: { type: "string", maxLength: 200 }, p_amount: { type: "number", min: 0, max: 100_000_000 }, p_due_date: { type: "date", optional: true }, p_due_from: { type: "date", optional: true }, p_penalty_per_day: { type: "number", optional: true, min: 0, max: 1_000_000 }, p_set_window: { type: "boolean", optional: true } } },
  list_fee_groups: { read: true, rateLimit: 120, args: { p_year_id: { type: "string", optional: true, maxLength: 128 } } },
  list_fee_group_students: { read: true, rateLimit: 120, args: { p_year_id: { type: "string", optional: true, maxLength: 128 }, p_label: { type: "string", maxLength: 200 }, p_amount: { type: "number", min: 0, max: 100_000_000 }, p_due_date: { type: "date", optional: true }, p_due_from: { type: "date", optional: true }, p_penalty_per_day: { type: "number", optional: true, min: 0, max: 1_000_000 } } },
  update_fee_group: { read: false, rateLimit: 30, args: { p_year_id: { type: "string", optional: true, maxLength: 128 }, p_label: { type: "string", maxLength: 200 }, p_amount: { type: "number", min: 0, max: 100_000_000 }, p_due_date: { type: "date", optional: true }, p_new_label: { type: "string", maxLength: 200 }, p_new_amount: { type: "number", min: 0, max: 100_000_000 }, p_new_due: { type: "date", optional: true }, p_fee_item_ids: { type: "string[]", optional: true }, p_due_from: { type: "date", optional: true }, p_penalty_per_day: { type: "number", optional: true, min: 0, max: 1_000_000 }, p_new_due_from: { type: "date", optional: true }, p_new_penalty_per_day: { type: "number", optional: true, min: 0, max: 1_000_000 }, p_set_window: { type: "boolean", optional: true } } },
  remove_fee_from_students: { read: false, rateLimit: 30, args: { p_fee_item_ids: { type: "string[]" }, p_whitelist: { type: "boolean", optional: true }, p_reason: { type: "string", optional: true, maxLength: 300 } } },
  fee_whitelist_list: { read: true, rateLimit: 120, args: { p_search: SEARCH, p_limit: LIMIT, p_offset: OFFSET } },
  fee_whitelist_add: { read: false, rateLimit: 30, args: { p_student_ids: { type: "string[]" }, p_reason: { type: "string", optional: true, maxLength: 300 }, p_year_id: { type: "string", optional: true, maxLength: 128 }, p_waive_unpaid: { type: "boolean", optional: true } } },
  fee_whitelist_remove: { read: false, rateLimit: 60, args: { p_id: { type: "string", maxLength: 64 } } },

  mark_notifications_read: {
    read: false,
    args: { p_ids: { type: "string[]", optional: true } },
  },
  delete_notification: {
    read: false,
    rateLimit: 120,
    args: { p_notification_id: { type: "string", maxLength: 128 } },
  },
  clear_notifications: {
    read: false,
    rateLimit: 30,
    args: {},
  },
  delete_message: {
    read: false,
    rateLimit: 120,
    args: { p_message_id: { type: "string", maxLength: 128 } },
  },
  mark_message_read: {
    read: false,
    rateLimit: 120,
    args: { p_conversation_id: { type: "string", maxLength: 128 } },
  },
  mark_announcement_read: {
    read: false,
    rateLimit: 120,
    args: { p_announcement_id: { type: "string", maxLength: 128 } },
  },
  record_fee_payment: {
    read: false,
    rateLimit: 60,
    args: {
      p_fee_item_id: { type: "string", maxLength: 128 },
      p_amount: { type: "number", min: 0, max: 100_000_000 },
      p_method: { type: "string", optional: true, maxLength: 20 },
      p_reference: { type: "string", optional: true, maxLength: 120 },
      p_bank: { type: "string", optional: true, maxLength: 120 },
      p_note: { type: "string", optional: true, maxLength: 500 },
      p_payment_id: { type: "string", optional: true, maxLength: 128 },
    },
  },
  /* Fee window + late fee (0109) */
  create_fee_item_v2: {
    read: false,
    rateLimit: 60,
    args: {
      p_student_id: { type: "string", maxLength: 128 },
      p_label: { type: "string", maxLength: 200 },
      p_amount: { type: "number", min: 0, max: 100_000_000 },
      p_due_date: { type: "date", optional: true },
      p_year_id: ID,
      p_id: { type: "string", optional: true, maxLength: 128 },
      p_due_from: { type: "date", optional: true },
      p_penalty_per_day: { type: "number", optional: true, min: 0, max: 1_000_000 },
    },
  },
  bulk_create_fee_items_v2: {
    read: false,
    rateLimit: 30,
    args: {
      p_year_id: ID,
      p_label: { type: "string", maxLength: 200 },
      p_amount: { type: "number", min: 0, max: 100_000_000 },
      p_due_date: { type: "date", optional: true },
      p_class_id: ID,
      p_section_id: ID,
      p_due_from: { type: "date", optional: true },
      p_penalty_per_day: { type: "number", optional: true, min: 0, max: 1_000_000 },
    },
  },
  get_student_fee_windows: { read: true, rateLimit: 240, args: { p_student_id: { type: "string", maxLength: 128 } } },
  bulk_create_fee_items: { read: false, args: { p_year_id: ID, p_class_id: ID, p_section_id: ID, p_label: { type: "string", maxLength: 200 }, p_amount: { type: "number", min: 0 }, p_due_date: { type: "string", maxLength: 32 } } },
  create_fee_item: {
    read: false,
    rateLimit: 60,
    args: {
      p_id: { type: "string", optional: true, maxLength: 128 },
      p_student_id: { type: "string", maxLength: 128 },
      p_label: { type: "string", maxLength: 200 },
      p_amount: { type: "number", min: 0, max: 100_000_000 },
      p_due_date: { type: "date", optional: true },
      p_year_id: ID,
    },
  },
  list_fee_requests: { read: true, rateLimit: 120, args: { p_status: { type: "string", optional: true, maxLength: 16 } } },
  review_fee_request: { read: false, rateLimit: 60, args: { p_id: { type: "string", maxLength: 64 }, p_decision: { type: "string", maxLength: 16 }, p_note: { type: "string", optional: true, maxLength: 500 } } },
  delete_fee_item: {
    read: false,
    rateLimit: 60,
    args: { p_fee_item_id: { type: "string", maxLength: 128 } },
  },
  set_submission_status: {
    read: false,
    args: {
      p_structure_id: { type: "string", maxLength: 128 },
      p_status: { type: "string", maxLength: 20 },
      p_reason: { type: "string", optional: true, maxLength: 500 },
    },
  },
  request_marks_reopen: {
    read: false,
    rateLimit: 20,
    args: {
      p_structure_id: { type: "string", maxLength: 128 },
      p_reason: { type: "string", maxLength: 1000 },
    },
  },
  review_marks_reopen: {
    read: false,
    rateLimit: 30,
    args: {
      p_structure_id: { type: "string", maxLength: 128 },
      p_decision: { type: "string", maxLength: 20 },
      p_note: { type: "string", optional: true, maxLength: 1000 },
    },
  },

  save_student: {
    read: false,
    rateLimit: 120,
    args: { p_payload: { type: "json", maxKeys: 40 }, p_year_id: ID },
  },
  list_applications: {
    read: true,
    rateLimit: 60,
    args: { p_status: { type: "string", optional: true, maxLength: 20 }, p_search: SEARCH, p_limit: LIMIT, p_offset: OFFSET },
  },
  get_admission_fee: { read: true, args: {} },
  set_admission_fee: { read: false, rateLimit: 20, args: { p_enabled: { type: "boolean" }, p_amount: { type: "number", min: 0, max: 1_000_000 } } },
  review_application: {
    read: false,
    rateLimit: 60,
    args: {
      p_id: { type: "string", maxLength: 128 },
      p_decision: { type: "string", maxLength: 20 },
      p_reason: { type: "string", optional: true, maxLength: 300 },
      p_class_id: ID, p_section_id: ID, p_year_id: ID,
    },
  },
  bulk_save_students: {
    read: false,
    rateLimit: 30,
    args: { p_year_id: ID, p_payload: { type: "json", maxKeys: 2 } },
  },
  export_students: {
    read: true,
    rateLimit: 20,
    args: { p_year_id: ID, p_status: { type: "string", optional: true, maxLength: 20 } },
  },
  drop_student: {
    read: false,
    rateLimit: 60,
    args: { p_student_id: { type: "string", maxLength: 128 }, p_reason: { type: "string", optional: true, maxLength: 300 } },
  },
  reactivate_student: {
    read: false,
    rateLimit: 60,
    args: { p_student_id: { type: "string", maxLength: 128 }, p_class_id: ID, p_section_id: ID },
  },
  list_dropped_students: {
    read: true,
    rateLimit: 60,
    args: { p_search: SEARCH, p_limit: LIMIT, p_offset: OFFSET },
  },
  set_student_status: {
    read: false,
    args: {
      p_student_id: { type: "string", maxLength: 128 },
      p_status: { type: "string", maxLength: 20 },
    },
  },

  register_file: {
    read: false,
    rateLimit: 60,
    args: {
      p_owner_type: { type: "string", maxLength: 40 },
      p_owner_id: { type: "string", maxLength: 128 },
      p_storage_key: { type: "string", maxLength: 400 },
      p_original_name: { type: "string", optional: true, maxLength: 200 },
      p_mime_type: { type: "string", optional: true, maxLength: 120 },
      p_size_bytes: { type: "number", optional: true, min: 0, max: 100_000_000 },
      p_kind: { type: "string", optional: true, maxLength: 60 },
    },
  },
  unregister_file: {
    read: false,
    args: { p_storage_key: { type: "string", maxLength: 400 } },
  },

  save_role: { read: false, rateLimit: 30, args: { p_payload: { type: "json", maxKeys: 20 } } },
  delete_role: { read: false, rateLimit: 30, args: { p_role_id: { type: "string", maxLength: 64 } } },

  /* ---------- school structure ---------- */
  save_class: { read: false, rateLimit: 60, args: { p_payload: { type: "json", maxKeys: 10 } } },
  delete_class: { read: false, rateLimit: 30, args: { p_class_id: { type: "string", maxLength: 128 } } },
  save_subject: { read: false, rateLimit: 60, args: { p_payload: { type: "json", maxKeys: 10 } } },
  delete_subject: { read: false, rateLimit: 30, args: { p_subject_id: { type: "string", maxLength: 128 } } },
  save_teacher: { read: false, rateLimit: 60, args: { p_payload: { type: "json", maxKeys: 10 } } },
  set_staff_photo: { read: false, rateLimit: 60, args: { p_user_id: { type: "string", maxLength: 64 }, p_photo_path: { type: "string", maxLength: 400 } } },
  delete_teacher: { read: false, rateLimit: 30, args: { p_teacher_id: { type: "string", maxLength: 128 } } },
  save_assignment: { read: false, rateLimit: 60, args: { p_payload: { type: "json", maxKeys: 10 } } },
  delete_assignment: { read: false, rateLimit: 30, args: { p_assignment_id: { type: "string", maxLength: 128 } } },
  get_class_subjects: { read: true, args: {} },
  get_timetable_teachers: { read: true, args: { p_year_id: ID } },
  ensure_staff_teacher: { read: false, rateLimit: 30, args: { p_user_id: { type: "string", maxLength: 64 } } },
  set_class_subjects: { read: false, rateLimit: 30, args: { p_class_id: { type: "string", maxLength: 128 }, p_payload: { type: "json", maxKeys: 1 } } },
  copy_assignments: { read: false, rateLimit: 5, args: { p_from_year: { type: "string", maxLength: 128 }, p_to_year: { type: "string", maxLength: 128 } } },

  /* ---------- homework / timetable ---------- */
  copy_timetable: { read: false, rateLimit: 20, args: { p_class_id: { type: "string", maxLength: 128 }, p_section_id: { type: "string", maxLength: 128 }, p_payload: { type: "json", maxKeys: 2 } } },
  save_homework: { read: false, rateLimit: 60, args: { p_payload: { type: "json", maxKeys: 10 } } },
  delete_homework: { read: false, rateLimit: 30, args: { p_homework_id: { type: "string", maxLength: 128 } } },
  toggle_homework_submission: {
    read: false,
    rateLimit: 120,
    args: {
      p_homework_id: { type: "string", maxLength: 128 },
      p_student_id: { type: "string", maxLength: 128 },
    },
  },
  save_timetable_entry: { read: false, rateLimit: 120, args: { p_payload: { type: "json", maxKeys: 10 } } },
  remap_timetable_periods: { read: false, rateLimit: 40, args: { p_map: { type: "json", maxKeys: 40 }, p_class_ids: { type: "string[]", optional: true } } },
  save_bell_formats: { read: false, rateLimit: 20, args: { p_payload: { type: "json", maxKeys: 1 } } },
  swap_timetable_slots: { read: false, rateLimit: 60, args: { p_class_id: { type: "string", maxLength: 128 }, p_section_id: { type: "string", maxLength: 128 }, p_payload: { type: "json", maxKeys: 4 } } },
  set_weekly_lessons: { read: false, rateLimit: 20, args: { p_payload: { type: "json", maxKeys: 1 } } },
  apply_generated_timetable: { read: false, rateLimit: 10, args: { p_payload: { type: "json", maxKeys: 3 } } },
  get_mark_blank_reasons: { read: true, rateLimit: 120, args: { p_structure_id: { type: "string", maxLength: 128 } } },
  set_mark_blank_reason: { read: false, rateLimit: 240, args: { p_structure_id: { type: "string", maxLength: 128 }, p_payload: { type: "json", maxKeys: 3 } } },
  delete_timetable_entry: {
    read: false,
    rateLimit: 120,
    args: {
      p_class_id: { type: "string", maxLength: 128 },
      p_section_id: { type: "string", maxLength: 128 },
      p_day: { type: "number", min: 0, max: 6 },
      p_period: { type: "number", min: 1, max: 12 },
    },
  },

  /* ---------- assessment setup ---------- */
  save_assessment_structure: { read: false, rateLimit: 30, args: { p_payload: { type: "json", maxKeys: 10 } } },
  delete_assessment_structure: {
    read: false,
    rateLimit: 30,
    args: { p_structure_id: { type: "string", maxLength: 128 } },
  },
  save_structure: { read: false, rateLimit: 30, args: { p_payload: { type: "json", maxKeys: 8 } } },
  copy_structure: { read: false, rateLimit: 20, args: { p_structure_id: { type: "string", maxLength: 128 }, p_payload: { type: "json", maxKeys: 1 } } },
  get_grade_bands: { read: true, args: { p_year_id: ID } },

  /* ---------- communication ---------- */
  save_announcement: { read: false, rateLimit: 30, args: { p_payload: { type: "json", maxKeys: 15 } } },
  delete_announcement: { read: false, rateLimit: 30, args: { p_announcement_id: { type: "string", maxLength: 128 } } },
  save_event: { read: false, rateLimit: 30, args: { p_payload: { type: "json", maxKeys: 15 } } },
  list_event_cards: { read: true, args: {} },
  save_event_card: { read: false, rateLimit: 30, args: { p_event_id: { type: "string", maxLength: 128 }, p_card: { type: "json", maxKeys: 8 } } },
  delete_event_card: { read: false, rateLimit: 30, args: { p_event_id: { type: "string", maxLength: 128 } } },
  delete_event: { read: false, rateLimit: 30, args: { p_event_id: { type: "string", maxLength: 128 } } },
  start_conversation: {
    read: false,
    rateLimit: 30,
    args: {
      p_other_profile_id: { type: "string", maxLength: 64 },
      p_related_student_id: ID,
      p_related_class_id: ID,
      p_related_section_id: ID,
      p_related_subject_id: ID,
    },
  },
  set_conversation_status: {
    read: false,
    rateLimit: 60,
    args: {
      p_conversation_id: { type: "string", maxLength: 128 },
      p_status: { type: "string", maxLength: 20 },
    },
  },
  file_message_report: {
    read: false,
    rateLimit: 20,
    args: {
      p_message_id: { type: "string", maxLength: 64 },
      p_conversation_id: { type: "string", maxLength: 128 },
      p_reason: { type: "string", maxLength: 300 },
      p_detail: { type: "string", optional: true, maxLength: 2000 },
    },
  },
  review_message_report: {
    read: false,
    rateLimit: 30,
    args: {
      p_report_id: { type: "string", maxLength: 64 },
      p_status: { type: "string", maxLength: 20 },
    },
  },

  /* ---------- fees ---------- */
  review_fee_payment_request: {
    read: false,
    rateLimit: 30,
    args: {
      p_request_id: { type: "string", maxLength: 128 },
      p_status: { type: "string", maxLength: 20 },
      p_note: { type: "string", optional: true, maxLength: 500 },
    },
  },
  submit_fee_payment_request: {
    read: false,
    rateLimit: 20,
    args: {
      p_id: { type: "string", optional: true, maxLength: 128 },
      p_student_id: { type: "string", maxLength: 128 },
      p_fee_item_id: { type: "string", maxLength: 128 },
      p_amount: { type: "number", min: 0, max: 100_000_000 },
      p_bank_account_id: { type: "string", maxLength: 128 },
      p_bank_name: { type: "string", maxLength: 200 },
      p_reference: { type: "string", optional: true, maxLength: 200 },
      p_receipt_path: { type: "string", optional: true, maxLength: 500 },
      p_receipt_name: { type: "string", optional: true, maxLength: 300 },
    },
  },

  /* ---------- settings ---------- */
  update_school_settings: {
    read: false,
    rateLimit: 20,
    args: {
      p_name: { type: "string", optional: true, maxLength: 200 },
      p_motto: { type: "string", optional: true, maxLength: 300 },
      p_bank_accounts: { type: "string", optional: true, maxLength: 20_000 },
      p_working_days: { type: "string", optional: true, maxLength: 2_000 },
      p_periods: { type: "string", optional: true, maxLength: 5_000 },
      p_logo_keys: { type: "string", optional: true, maxLength: 20_000 },
      p_active_logo_key: { type: "string", optional: true, maxLength: 500 },
    },
  },

  my_children: { read: true, args: { p_year_id: ID } },
  staff_children: { read: true, args: { p_profile: { type: "string", maxLength: 64 } } },
  set_staff_children: {
    read: false,
    rateLimit: 60,
    args: { p_profile: { type: "string", maxLength: 64 }, p_children: { type: "string[]" }, p_relation: { type: "string", optional: true, maxLength: 40 } },
  },

  update_user_account: {
    read: false,
    rateLimit: 60,
    args: { p_payload: { type: "json", maxKeys: 20 } },
  },

  /* ----------------------------------------------------------------------
     DEPRECATED compatibility entry. `get_app_snapshot` returns the entire
     database in one response — the thing 0023 exists to replace. It stays
     published only so pages that haven't been migrated to the paged hooks
     keep working (see the legacy read path in src/lib/backend.ts). Its rate
     limit is deliberately low: it should be called once per session at
     most, never in a loop. Delete this entry once no page needs it.
     ---------------------------------------------------------------------- */
  get_app_snapshot: { read: true, rateLimit: 10, args: { p_year_id: ID } },
  get_app_group: { read: true, rateLimit: 60, args: { p_group: { type: "string", maxLength: 40 }, p_year_id: ID } },
  /** Several get_app_group() results in one request (0133). The SQL ignores
   *  unknown names and reads at most 13 distinct groups. */
  get_app_groups: { read: true, rateLimit: 60, args: { p_groups: { type: "string[]" }, p_year_id: ID } },

  /* ----------------------------------------------------------------------
     Also deprecated, and the reason the app reported itself unable to
     connect: hydrateCore() in src/lib/backend.ts calls get_app_bootstrap on
     the boot path, and it was never published here — so the very first
     request of every session came back 404 "Unknown operation". Publishing
     it restores the fast boot path. It goes away with the legacy read path.
     ---------------------------------------------------------------------- */
  get_app_bootstrap: { read: true, rateLimit: 30, args: { p_year_id: ID } },

  /* Used by the notification write path in backend.ts. */
  notify_users: {
    read: false,
    rateLimit: 60,
    args: {
      p_ids: { type: "string[]" },
      p_type: { type: "string", maxLength: 40 },
      p_title: { type: "string", maxLength: 200 },
      p_body: { type: "string", maxLength: 2000 },
    },
  },

  /* ---------- year lifecycle (admin) ---------- */
  create_academic_year: {
    read: false,
    rateLimit: 10,
    args: {
      p_id: { type: "string", maxLength: 64 },
      p_name: { type: "string", maxLength: 120 },
      p_start: { type: "date" },
      p_end: { type: "date" },
      p_terms: { type: "string[]", optional: true },
    },
  },
  set_active_year: { read: false, rateLimit: 10, args: { p_year_id: { type: "string", maxLength: 64 } } },
  close_year: { read: false, rateLimit: 10, args: { p_year_id: { type: "string", maxLength: 64 } } },
  update_academic_year: {
    read: false,
    rateLimit: 20,
    args: {
      p_year_id: { type: "string", maxLength: 64 },
      p_name: { type: "string", maxLength: 120 },
      p_start: { type: "date" },
      p_end: { type: "date" },
    },
  },
  delete_academic_year: { read: false, rateLimit: 10, args: { p_year_id: { type: "string", maxLength: 64 } } },
  save_term: { read: false, rateLimit: 30, args: { p_payload: { type: "json", maxKeys: 6 } } },
  delete_term: { read: false, rateLimit: 20, args: { p_term_id: { type: "string", maxLength: 64 } } },
  set_year_grade_visibility: { read: false, rateLimit: 20, args: { p_year_id: { type: "string", maxLength: 64 }, p_show_grade: { type: "boolean" } } },
  save_grade_band: { read: false, rateLimit: 60, args: { p_payload: { type: "json", maxKeys: 8 } } },
  delete_grade_band: { read: false, rateLimit: 30, args: { p_grade_band_id: { type: "string", maxLength: 128 } } },
  rollover_year: {
    read: false,
    rateLimit: 5,
    args: {
      p_from_year: { type: "string", maxLength: 64 },
      p_to_year: { type: "string", maxLength: 64 },
      p_copy_assignments: { type: "boolean", optional: true },
      p_copy_timetable: { type: "boolean", optional: true },
      p_copy_structures: { type: "boolean", optional: true },
      p_copy_fees: { type: "boolean", optional: true },
    },
  },
  promote_students: {
    read: false,
    rateLimit: 5,
    args: {
      p_from_year: { type: "string", maxLength: 64 },
      p_to_year: { type: "string", maxLength: 64 },
      p_class_id: ID,
      p_graduate_top: { type: "boolean", optional: true },
    },
  },
  apply_fee_template: { read: false, rateLimit: 20, args: { p_template_id: { type: "string", maxLength: 128 } } },

  /* ---------- user administration ---------- */
  create_user_account: {
    read: false,
    rateLimit: 30,
    args: {
      p_username: { type: "string", maxLength: 64 },
      p_password: { type: "string", maxLength: 200 },
      p_full_name: { type: "string", maxLength: 200 },
      p_role: { type: "string", maxLength: 20 },
      p_role_def_id: { type: "string", maxLength: 64 },
      p_teacher_id: ID,
      p_student_id: ID,
      p_email: { type: "string", optional: true, maxLength: 200 },
      p_phone: { type: "string", optional: true, maxLength: 40 },
    },
  },
  /* ---------- devices ---------- */
  list_my_devices: { read: true, args: {} },
  terminate_my_device: { read: false, rateLimit: 30, args: { p_session_id: { type: "string", maxLength: 64 } } },
  terminate_other_devices: { read: false, rateLimit: 10, args: {} },
  admin_list_devices: {
    read: true,
    args: {
      p_user_id: { type: "string", optional: true, maxLength: 64 },
      p_status: { type: "string", optional: true, maxLength: 10 },
      p_search: { type: "string", optional: true, maxLength: 100 },
      p_limit: LIMIT,
      p_offset: OFFSET,
    },
  },
  admin_list_device_users: {
    read: true,
    args: {
      p_status: { type: "string", optional: true, maxLength: 10 },
      p_search: { type: "string", optional: true, maxLength: 100 },
      p_limit: LIMIT,
      p_offset: OFFSET,
    },
  },
  admin_terminate_device: { read: false, rateLimit: 60, args: { p_session_id: { type: "string", maxLength: 64 } } },
  admin_remove_device: { read: false, rateLimit: 60, args: { p_session_id: { type: "string", maxLength: 64 } } },
  admin_terminate_user_devices: { read: false, rateLimit: 20, args: { p_user_id: { type: "string", maxLength: 64 } } },
  bulk_create_user_accounts: { read: false, rateLimit: 20, args: { p_payload: { type: "json", maxKeys: 2 } } },
  delete_impact: { read: true, args: { p_kind: { type: "string", maxLength: 16 }, p_id: { type: "string", maxLength: 128 } } },
  force_delete: { read: false, rateLimit: 20, args: { p_kind: { type: "string", maxLength: 16 }, p_id: { type: "string", maxLength: 128 } } },
  delete_user_account: { read: false, rateLimit: 20, args: { p_id: { type: "string", maxLength: 64 } } },
  delete_student: { read: false, rateLimit: 20, args: { p_student_id: { type: "string", maxLength: 128 } } },
  change_user_password: {
    read: false,
    rateLimit: 30,
    args: {
      p_id: { type: "string", maxLength: 128 },
      p_password: { type: "string", maxLength: 200 },
    },
  },
  update_my_profile: {
    read: false,
    rateLimit: 20,
    args: {
      p_username: { type: "string", maxLength: 64 },
      p_current_password: { type: "string", optional: true, maxLength: 200 },
      p_new_password: { type: "string", optional: true, maxLength: 200 },
      p_full_name: { type: "string", optional: true, maxLength: 200 },
    },
  },
};

export interface ValidationResult {
  ok: boolean;
  args?: Record<string, unknown>;
  error?: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validates and NORMALISES a request body against a function's declared args.
 *
 * Unknown keys are dropped silently rather than rejected. That's deliberate:
 * rejecting turns "the client sent a stray field" into a hard failure during
 * a deploy where old and new clients overlap, while dropping keeps the
 * guarantee that matters — an undeclared key never reaches the database.
 */
export function validateArgs(fn: string, body: Record<string, unknown>): ValidationResult {
  const spec = RPC_ALLOWLIST[fn];
  if (!spec) return { ok: false, error: "Unknown operation." };

  const out: Record<string, unknown> = {};

  for (const [name, rule] of Object.entries(spec.args)) {
    const raw = body[name];

    if (raw === undefined || raw === null) {
      if (!rule.optional && rule.type !== "string[]") {
        // Required args may still be explicitly null where SQL defaults
        // handle it, but a missing *mandatory* id is a client bug worth
        // surfacing rather than turning into a confusing SQL error.
        if (!("optional" in rule)) return { ok: false, error: `Missing required field: ${name}` };
      }
      out[name] = null;
      continue;
    }

    switch (rule.type) {
      case "string": {
        if (typeof raw !== "string") return { ok: false, error: `${name} must be text.` };
        if (rule.maxLength && raw.length > rule.maxLength) {
          return { ok: false, error: `${name} is too long.` };
        }
        out[name] = raw;
        break;
      }
      case "number": {
        const n = typeof raw === "number" ? raw : Number(raw);
        if (!Number.isFinite(n)) return { ok: false, error: `${name} must be a number.` };
        // Clamp rather than reject: the ceiling is ours to enforce, and a
        // client asking for 10,000 rows should get 200, not an error.
        const clamped = Math.min(Math.max(n, rule.min ?? -Infinity), rule.max ?? Infinity);
        out[name] = clamped;
        break;
      }
      case "boolean": {
        out[name] = raw === true || raw === "true";
        break;
      }
      case "date": {
        if (typeof raw !== "string" || !DATE_RE.test(raw)) {
          return { ok: false, error: `${name} must be a YYYY-MM-DD date.` };
        }
        out[name] = raw;
        break;
      }
      case "timestamp": {
        if (typeof raw !== "string" || Number.isNaN(Date.parse(raw))) {
          return { ok: false, error: `${name} must be a timestamp.` };
        }
        out[name] = raw;
        break;
      }
      case "json": {
        // Passed through to a jsonb parameter. Objects only — an array or a
        // bare scalar where SQL expects an object produces a confusing error
        // deep in plpgsql, so it's rejected here where the message is useful.
        if (typeof raw !== "object" || Array.isArray(raw)) {
          return { ok: false, error: `${name} must be an object.` };
        }
        const keys = Object.keys(raw as Record<string, unknown>);
        if (keys.length > (rule.maxKeys ?? 200)) {
          return { ok: false, error: `${name} has too many entries.` };
        }
        out[name] = raw;
        break;
      }
      case "string[]": {
        if (!Array.isArray(raw) || raw.some((v) => typeof v !== "string")) {
          return { ok: false, error: `${name} must be a list of text values.` };
        }
        if (raw.length > 500) return { ok: false, error: `${name} has too many entries.` };
        out[name] = raw;
        break;
      }
    }
  }

  return { ok: true, args: out };
}

export const isReadOnly = (fn: string) => RPC_ALLOWLIST[fn]?.read === true;
export const rateLimitFor = (fn: string) => RPC_ALLOWLIST[fn]?.rateLimit ?? (isReadOnly(fn) ? 600 : 120);
