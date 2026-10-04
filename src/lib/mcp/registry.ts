/**
 * MCP Firestore collection registry.
 *
 * This is the ONLY security boundary for the two MCP servers.
 * The Firebase **Admin SDK bypasses `firestore.rules` entirely**, so nothing in
 * `firestore.rules` protects an MCP tool call. Every read/write restriction the
 * project relies on is re-implemented here, in code, and enforced by
 * `assertReadable` / `assertWritable` / `assertFieldsWritable`.
 *
 * Discovery date: 2026-07-23 (multi-agent code scan + `firestore.rules` +
 * `firestore.indexes.json`). See `MCP_DATA_MODEL.md` at the repo root for the
 * human-readable version of this table.
 *
 * 91 live Firestore paths were discovered (84 top-level + 7 subcollection
 * paths). They are represented by 90 entries below: the three `notes`
 * subcollections (`whatsapp_conversations`, `sales_whatsapp_conversations`,
 * `gateway_conversations`) share one registry entry because they are written by
 * one parametrized helper and registry names must be unique.
 *
 * NOT in this registry, deliberately: `whatsapp_sales_conversations`. It is a
 * dead typo — `src/app/api/whatsapp/webhook-sales/route.ts:120` reads it, but
 * every writer uses `sales_whatsapp_conversations`, so the collection is
 * permanently empty. Exposing it would only produce confusing empty results.
 */

import { McpToolError } from './errors';

export type McpSensitivity = 'INT' | 'PII' | 'FIN' | 'AUTH';

export interface McpCollectionMeta {
  /** exact Firestore collection id */
  name: string;
  scope: 'top' | 'sub';
  /** for sub, e.g. 'tasks/{taskId}/deliveryOverrides' */
  pattern?: string;
  /** one line */
  purpose: string;
  /** fieldName -> type string */
  keyFields: Record<string, string>;
  sensitivity: McpSensitivity[];
  /** false => NEVER exposed by any tool */
  readable: boolean;
  write: 'open' | 'locked';
  /** REQUIRED when write === 'locked' */
  lockReason?: string;
  /** fields that may never be written even when write==='open' */
  lockedFields?: string[];
  /** fields stripped from every read result */
  secretFields?: string[];
  /** field used by read tools when caller gives none */
  defaultOrderBy?: string;
  /** human-readable composite indexes that exist */
  indexedQueries?: string[];
}

/**
 * The MCP server's own OAuth credential store. Never readable, never writable,
 * never listed — an MCP tool must not be able to mint or read its own tokens.
 */
export const MCP_OAUTH_COLLECTIONS: readonly string[] = [
  'mcp_oauth_clients',
  'mcp_oauth_codes',
  'mcp_oauth_tokens',
];

export const MCP_COLLECTIONS: readonly McpCollectionMeta[] = [
  // ── Core business ──────────────────────────────────────────────────────────
  {
    name: 'tasks',
    scope: 'top',
    purpose: 'The hub collection: every CV/service order, its assignment, delivery and money.',
    keyFields: {
      clientName: 'string',
      clientPhone: 'string',
      services: 'Array<{ type; language; deliveryTime; notes? }>',
      status: "'new'|'in_progress'|'submitted'|'to_review'|'done'|'cancelled'|'revision'|'rejected'",
      priority: "'low'|'medium'|'high'",
      designerId: 'string',
      moderatorId: 'string',
      paymentStatus: "'unpaid'|'partial'|'paid'",
      financialTotal: 'number',
      financialPaid: 'number',
      financialRemaining: 'number',
      dueDate: 'Timestamp',
      taskDate: 'Timestamp',
      completedAt: 'Timestamp?',
      createdAt: 'Timestamp',
      conversationId: 'string | null (inbox conv id; digits phone, or "session__phone" for gateway)',
      deliveryUrls: 'string[]?',
      linkedSmsPaymentId: 'string?',
    },
    sensitivity: ['PII', 'FIN'],
    readable: true,
    write: 'open',
    lockedFields: [
      'deliveryUrls',
      'deliveryLink',
      'cvUrls',
      'deliveredAt',
      'completedAt',
      'financialTotal',
      'financialPaid',
      'financialRemaining',
      'paymentStatus',
      'linkedSmsPaymentId',
    ],
    defaultOrderBy: 'createdAt',
    indexedQueries: [
      'moderatorId == X, status == Y, orderBy dueDate asc',
      'moderatorId == X, status == Y, orderBy completedAt desc',
      'moderatorId == X, orderBy createdAt desc',
      'designerId == X, status == Y, orderBy dueDate asc',
      'designerId == X, orderBy createdAt desc',
      'clientPhone == X, orderBy createdAt desc',
      'status == X, orderBy completedAt asc',
    ],
  },
  {
    name: 'deliveryOverrides',
    scope: 'sub',
    pattern: 'tasks/{taskId}/deliveryOverrides',
    purpose: 'Append-only audit of a manager overriding the "no delivery unless paid" gate.',
    keyFields: {
      by: 'string (uid)',
      byName: 'string',
      reason: 'string | null',
      paid: 'number',
      total: 'number',
      ratio: 'number',
      status: 'string | null',
      at: 'Timestamp',
    },
    sensitivity: ['FIN'],
    readable: true,
    write: 'locked',
    lockReason:
      'this is the append-only proof that a human authorised delivering unpaid work; editing or deleting a row erases the only record of who bypassed the payment gate',
    defaultOrderBy: 'at',
  },
  {
    name: 'clients',
    scope: 'top',
    purpose: 'Customer master record (name, phone, lifetime spend, loyalty tier).',
    keyFields: {
      name: 'string',
      phone: 'string',
      email: 'string?',
      totalTasks: 'number',
      completedTasks: 'number',
      totalSpent: 'number',
      tier: "'regular'|'silver'|'gold'|'vip'|'platinum'?",
      tags: 'string[]?',
      birthYear: 'number?',
      campaignId: 'string?',
      lastTaskDate: 'Timestamp?',
      createdAt: 'Timestamp',
    },
    sensitivity: ['PII', 'FIN'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'sales_leads',
    scope: 'top',
    purpose: 'Same pipeline as `leads`, but for the PromptMaster/sales WhatsApp channel.',
    keyFields: {
      conversationId: 'string',
      clientName: 'string',
      clientPhone: 'string',
      assignedModerator: 'string (uid)',
      stage: "'new'|'in_conversation'|'thinking'|'sold'|'lost'",
      lostReason: 'string?',
      channel: "'sales'",
      createdAt: 'Timestamp',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'sales',
    scope: 'top',
    purpose: 'A registered sale — drives revenue reporting AND fires a Meta CAPI Purchase event.',
    keyFields: {
      clientName: 'string',
      clientPhone: 'string',
      conversationId: 'string?',
      packageId: "'basic'|'advanced'|'vip'",
      packageName: 'string',
      originalPrice: 'number',
      discount: 'number?',
      finalAmount: 'number',
      currency: "'EGP'",
      paymentStatus: "'pending'|'paid'|'refunded'",
      createdBy: 'string (uid)',
      createdAt: 'Timestamp',
    },
    sensitivity: ['PII', 'FIN'],
    readable: true,
    write: 'locked',
    lockReason:
      'a sale row is revenue AND a Meta Conversions-API Purchase event (event_id = sale_<id>); inventing or editing one corrupts payroll, the ad-attribution model and Facebook ad optimisation with unreal money',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'rejections',
    scope: 'top',
    purpose: 'Designer/QC rejection log — why a task went back to revision.',
    keyFields: {
      taskId: 'string',
      taskDisplayId: 'string',
      clientName: 'string',
      designerId: 'string',
      designerName: 'string',
      rejectedBy: 'string (uid)',
      category: "'data_error'|'design_issue'|'ats_fail'|'client_request'|'quality'|'other'",
      reason: 'string',
      previousStatus: 'TaskStatus',
      newStatus: "'revision'|'rejected'",
      createdAt: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
    indexedQueries: [
      'taskId == X, orderBy createdAt desc',
      'designerId == X, orderBy createdAt desc',
    ],
  },
  {
    name: 'taskComments',
    scope: 'top',
    purpose: 'Per-task discussion thread, mirrored two ways to WhatsApp.',
    keyFields: {
      taskId: 'string',
      userId: 'string (uid)',
      userName: 'string',
      userRole: 'string?',
      text: 'string',
      attachments: 'string[]?',
      parentId: 'string?',
      sourceMessageId: 'string?',
      resolved: 'boolean?',
      createdAt: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
    indexedQueries: ['taskId == X, orderBy createdAt desc'],
  },
  {
    name: 'taskCommentAlertState',
    scope: 'top',
    purpose: 'Throttle/digest state for task-comment WhatsApp alerts (doc id = `{taskId}_{recipientId}`).',
    keyFields: {
      lastSentAt: 'number (millis)',
      pending: 'string[] (queued comment lines)',
      updatedAt: 'number (millis)',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'locked',
    lockReason:
      'this is send-throttle state; clearing or back-dating it makes the alerter re-send a burst of WhatsApp messages to staff',
    defaultOrderBy: 'updatedAt',
  },
  {
    name: 'timeEntries',
    scope: 'top',
    purpose: 'Designer time tracking per task (note the camelCase collection name).',
    keyFields: {
      taskId: 'string',
      userId: 'string (uid)',
      userName: 'string',
      startTime: 'Timestamp',
      endTime: 'Timestamp?',
      duration: 'number (seconds)',
      isRunning: 'boolean',
      notes: 'string?',
      createdAt: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'startTime',
    indexedQueries: ['taskId == X, orderBy startTime desc'],
  },
  {
    name: 'campaigns',
    scope: 'top',
    purpose: 'Click-to-WhatsApp ad campaign definitions used for attribution.',
    keyFields: {
      name: 'string',
      welcomeMessage: 'string',
      whatsappSource: 'string',
      isActive: 'boolean',
      createdBy: 'string (uid)',
      createdAt: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
    indexedQueries: ['isActive == X, orderBy name asc'],
  },
  {
    name: 'cv-templates',
    scope: 'top',
    purpose: 'Single doc `approvals`: which CV templates are approved for use.',
    keyFields: {
      approved: 'Record<templateId, boolean>',
      updatedAt: 'Timestamp',
      updatedBy: 'string (uid)',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
  },
  {
    name: 'messageTemplates',
    scope: 'top',
    purpose: 'Canned staff message snippets (one of THREE unrelated "template" stores).',
    keyFields: {
      title: 'string',
      content: 'string',
      category: "'greeting'|'status_update'|'payment'|'delivery'|'follow_up'|'custom'",
      variables: 'string[] (e.g. {clientName})',
      isDefault: 'boolean',
      usageCount: 'number',
      createdAt: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
  },

  // ── Money / payroll ────────────────────────────────────────────────────────
  {
    name: 'sms_payments',
    scope: 'top',
    purpose: 'Incoming payment SMS / Kashier gateway records plus the auto-matcher state.',
    keyFields: {
      sender: 'string',
      message: 'string (raw SMS body)',
      extractedAmount: 'number | null',
      payerPhone: 'string | null (strongest identity signal)',
      reference: 'string | null (dedup + match key)',
      provider: "'vodafone'|'instapay'|'bank'|'kashier'|'other'?",
      isMatched: 'boolean',
      matchStatus: "'unmatched'|'claimed'|'confirmed'?",
      matchedTaskId: 'string?',
      matchConfidence: 'number | null?',
      claimedTaskId: 'string | null?',
      receivedAt: 'Timestamp',
    },
    sensitivity: ['PII', 'FIN'],
    readable: true,
    write: 'locked',
    lockReason:
      'these rows are the evidence that money arrived; editing amounts or match state either double-credits a customer or silently marks an unpaid task as paid — go through /api/tasks/link-payment which runs the uniqueness transaction',
    defaultOrderBy: 'receivedAt',
    indexedQueries: [
      'isMatched == X, orderBy receivedAt desc',
      'message == X, orderBy receivedAt desc',
    ],
  },
  {
    name: 'invoices',
    scope: 'top',
    purpose: 'Issued customer invoices.',
    keyFields: {
      invoiceNumber: 'string',
      clientName: 'string',
      clientPhone: 'string',
      items: 'Array<{ description; quantity; unitPrice; total }>',
      subtotal: 'number',
      taxRate: 'number',
      taxAmount: 'number',
      discount: 'number',
      total: 'number',
      paidAmount: 'number',
      remainingAmount: 'number',
      status: "'draft'|'sent'|'paid'|'cancelled'",
      currency: "'EGP'|'USD'|'SAR'",
      issueDate: 'Timestamp',
      createdAt: 'Timestamp',
    },
    sensitivity: ['PII', 'FIN'],
    readable: true,
    write: 'locked',
    lockReason:
      'an invoice is a document already sent to a customer and counted in revenue; changing totals or numbering breaks reconciliation and can produce two different invoices carrying the same number',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'salaries',
    scope: 'top',
    purpose: 'One monthly payroll run per doc (doc id = `YYYY-MM`).',
    keyFields: {
      year: 'number',
      month: 'number',
      advertisingCost: 'number (×1.18 VAT in the profit formula)',
      additionalCosts: 'number?',
      adjustments: "Record<uid, { mode: 'amount'|'percent'; value: number; note? }>?",
      designerPayouts: 'Record<uid, UserPayout>',
      moderatorPayouts: 'Record<uid, UserPayout>',
      managerPayouts: 'Record<uid, ManagerPayout>?',
      finalized: 'boolean? (frozen month)',
      finalizedAt: 'Timestamp?',
      createdAt: 'Timestamp',
    },
    sensitivity: ['FIN'],
    readable: true,
    write: 'locked',
    lockReason:
      'this is what people get paid; a single wrong number under- or over-pays a real employee, and flipping `finalized` re-opens or freezes a month behind the accountant’s back',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'auditLog',
    scope: 'sub',
    pattern: 'salaries/{monthKey}/auditLog',
    purpose: 'Append-only payroll audit trail (who changed which payout, before/after).',
    keyFields: {
      actorUid: 'string',
      actorName: 'string',
      action: 'string',
      targetUid: 'string',
      before: 'unknown',
      after: 'unknown',
      createdAt: 'Timestamp',
    },
    sensitivity: ['FIN'],
    readable: true,
    write: 'locked',
    lockReason:
      'firestore.rules sets update and delete to false on purpose — it is the only forensic record of payroll edits, so rewriting it destroys the audit trail',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'payroll_entries',
    scope: 'top',
    purpose: 'Advances, penalties and bonuses applied on top of the monthly payout.',
    keyFields: {
      userId: 'string (uid)',
      monthKey: "string ('YYYY-MM')",
      type: "'advance'|'penalty'|'bonus'",
      amount: 'number (always positive; sign comes from `type`)',
      reason: 'string?',
      source: "'manual'|'attendance_auto'?",
      waived: 'boolean? (manager exemption; the cron respects it)',
      createdBy: 'string (uid)',
      createdAt: 'Timestamp',
    },
    sensitivity: ['FIN'],
    readable: true,
    write: 'locked',
    lockReason:
      'each row moves real money in or out of an employee’s pay, and flipping `waived` cancels an attendance penalty the monthly cron already applied',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'payment_verifications',
    scope: 'top',
    purpose: 'OCR extractions from customer-sent payment screenshots.',
    keyFields: {
      conversationId: 'string',
      messageId: 'string',
      imageUrl: 'string',
      clientPhone: 'string',
      clientName: 'string',
      extractedAmount: 'number',
      currency: 'string',
      confidence: "'high'|'medium'|'low' (only written when != low)",
      paymentMethod: 'string | null',
    },
    sensitivity: ['PII', 'FIN'],
    readable: true,
    write: 'locked',
    lockReason:
      'these are machine-read receipts used to approve payments; hand-editing an extracted amount lets an unpaid or under-paid order pass verification',
  },
  {
    name: 'instapay_comparisons',
    scope: 'top',
    purpose: 'InstaPay reconciliation runs (admin-only in rules; shape not enumerated in code).',
    keyFields: {
      createdAt: 'Timestamp?',
    },
    sensitivity: ['FIN'],
    readable: true,
    write: 'open',
  },

  // ── Identity / auth / staff ────────────────────────────────────────────────
  {
    name: 'users',
    scope: 'top',
    purpose: 'Staff and client accounts: role, activation, pay configuration, brand scope (doc id = Firebase Auth uid).',
    keyFields: {
      uid: 'string',
      email: 'string',
      name: 'string',
      role: "'admin'|'moderator'|'designer'|'client'|'team_leader'|'designer_manager'|'moderator_manager'",
      isActive: 'boolean (deactivation lockout gate)',
      phoneNumber: 'string? (matched against WhatsApp/WAHA)',
      allowedBrands: 'string[]? (empty/absent = all brands)',
      customPercentage: 'number?',
      salaryType: "'percentage'|'fixed'?",
      fixedSalary: 'number?',
      attendanceProfile: "{ mode: 'office'|'remote'; policy?: 'office_only'|'hybrid' }?",
      shiftSchedule: 'WeekSchedule?',
      createdAt: 'Timestamp',
      lastLoginAt: 'Timestamp?',
    },
    sensitivity: ['PII', 'FIN', 'AUTH'],
    readable: true,
    secretFields: ['fcmToken'],
    write: 'open',
    lockedFields: [
      'role',
      'isActive',
      'allowedBrands',
      'customPercentage',
      'fixedSalary',
      'salaryType',
      'email',
      'uid',
    ],
  },
  {
    name: 'devices',
    scope: 'sub',
    pattern: 'users/{uid}/devices',
    purpose: 'FCM push tokens, one doc per device.',
    keyFields: {
      token: 'string (FCM registration token)  🔒 REDACTED on read',
      platform: 'string?',
      userAgent: 'string?',
      lastSeenAt: 'Timestamp?',
      createdAt: 'Timestamp?',
    },
    sensitivity: ['AUTH'],
    readable: true,
    secretFields: ['token', 'fcmToken'],
    write: 'open',
  },
  {
    name: 'prefs',
    scope: 'sub',
    pattern: 'users/{uid}/prefs (single doc `notifications`)',
    purpose: 'Per-user notification preferences.',
    keyFields: {
      pushEnabled: 'boolean (master kill-switch)',
      events: 'Partial<Record<NotificationEvent, boolean>> (21 event keys)',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
  },
  {
    name: 'moderator_presence',
    scope: 'top',
    purpose: 'Live moderator heartbeat / online state (doc id = uid, overwritten every ~30s).',
    keyFields: {
      uid: 'string',
      name: 'string',
      status: "'online'|'away'|'offline'",
      lastHeartbeatAt: 'Timestamp (90s offline threshold)',
      currentPage: 'string',
      isOnWhatsappPage: 'boolean',
      scheduledShift: "'morning'|'evening'|'night' | null",
      isOnScheduledShift: 'boolean',
      activeConversationId: 'string | null?',
      sessionStartedAt: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'lastHeartbeatAt',
  },
  {
    name: 'activities',
    scope: 'top',
    purpose: 'App-wide activity/audit log; also the raw source of moderator work-session analytics.',
    keyFields: {
      type: 'ActivityType (24-member union, incl. conversation_opened / moderator_reply_sent)',
      title: 'string',
      description: 'string',
      userId: 'string (uid)',
      userName: 'string',
      entityType: "'task'|'client'|'user'|'payment'|'conversation'?",
      entityId: 'string?',
      metadata: 'Record<string, unknown>?',
      createdAt: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'locked',
    lockReason:
      'firestore.rules denies update on purpose: it is an audit log, and the moderators-live / attendance dashboards compute real work sessions from it, so inserting or editing rows fabricates hours somebody gets judged on',
    defaultOrderBy: 'createdAt',
    indexedQueries: [
      'userId == X, orderBy createdAt desc',
      'entityType == X, entityId == Y, orderBy createdAt desc',
      'type == X, orderBy createdAt desc',
      'entityType == X, orderBy createdAt asc',
    ],
  },
  {
    name: 'notifications',
    scope: 'top',
    purpose: 'In-app bell notifications.',
    keyFields: {
      userId: 'string (uid)',
      title: 'string',
      message: 'string',
      isRead: 'boolean  ⚠ some writers use `read` instead — filter on both',
      type: "'task'|'system'|'payment'|'escalation'|'quality'?",
      link: 'string?',
      taskId: 'string?',
      createdAt: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
    indexedQueries: [
      'userId == X, isRead == Y, orderBy createdAt desc',
      'userId == X, orderBy createdAt desc',
    ],
  },
  {
    name: 'employee_attendance',
    scope: 'top',
    purpose: 'Daily check-in / absence record per employee (doc id = `{YYYY-MM-DD}_{uid}`).',
    keyFields: {
      uid: 'string',
      name: 'string',
      ymd: "string ('YYYY-MM-DD', the queried field)",
      status:
        "'pending'|'present_offline'|'present_online'|'leave_planned'|'emergency'|'late_extended'|'absent'",
      expectedMode: "'office'|'remote'",
      late: 'boolean',
      lateMinutes: 'number',
      source: "'wa_text'|'cron_absent'|'manager_override'|…",
      checkInAt: 'Timestamp',
      history: 'Array<{ at; intent; status; text }>',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'locked',
    lockReason:
      'attendance feeds an automatic 200 EGP/day payroll penalty, so marking someone present or absent here directly changes their salary; corrections belong in the attendance override UI',
    defaultOrderBy: 'ymd',
  },
  {
    name: 'attendance_daily',
    scope: 'top',
    purpose: 'Precomputed daily roster snapshot (doc id = `YYYY-MM-DD`).',
    keyFields: {
      date: "string ('YYYY-MM-DD')",
      generatedAt: 'number (millis)',
      tz: 'string (business timezone)',
      roster: 'DayRosterRow[]',
      overrides: "Record<uid, { status; note?; byName?; atMs? }>?",
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'locked',
    lockReason:
      'it is a derived snapshot the attendance dashboard trusts; writing it by hand desynchronises it from employee_attendance and hides real absences from managers',
  },
  {
    name: 'shift_settings',
    scope: 'top',
    purpose: 'Single doc `config`: shift hours, timezone and escalation thresholds.',
    keyFields: {
      morning: '{ startHour: number; endHour: number }',
      evening: '{ startHour: number; endHour: number }',
      night: '{ startHour: number; endHour: number }',
      timezone: "string ('Africa/Cairo')",
      escalationMinutes: 'number (default 10)',
      adminAlertThreshold: 'number (default 3)',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
  },
  {
    name: 'shift_checkins',
    scope: 'top',
    purpose: 'Per-shift check-in prompt + reply (doc id = `{ymd}_{shift}_{uid}`).',
    keyFields: {
      uid: 'string',
      date: "string ('YYYY-MM-DD')",
      shift: "'morning'|'evening'|'night'",
      status: "'pending'|…",
      sentAt: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'sentAt',
  },
  {
    name: 'shift_alerts',
    scope: 'top',
    purpose: 'Single doc `ai_overload`: consecutive-overload counter for shift alerts.',
    keyFields: {
      consecutiveCount: 'number',
      lastAlertAt: 'Timestamp',
      lastIncrementAt: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
  },
  {
    name: 'alert_throttle',
    scope: 'top',
    purpose: 'Generic alert de-duplication state (doc id = throttle key).',
    keyFields: {
      firedAt: 'number | Timestamp  ⚠ inconsistent: number in ai-failure-alert, Timestamp in moderator-alerts',
      severity: 'string?',
      key: 'string?',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'locked',
    lockReason:
      'this is pure de-dup state; clearing a key makes the alerting code immediately re-fire WhatsApp alerts to managers, and writing the wrong type for `firedAt` crashes moderator-alerts which calls .toMillis() unguarded',
  },
  {
    name: 'moderator_daily_stats',
    scope: 'top',
    purpose: 'Nightly performance rollup, one doc per UTC day (doc id = `YYYY-MM-DD`).',
    keyFields: {
      date: "string ('YYYY-MM-DD')",
      generatedAt: 'number (millis)',
      mods: 'Record<uid, ModDayStats> (tasks, revenue, buyers, conversations, msgsReplied, ratings…)',
      cells: 'Record<uid, DailyCell> (trend series)',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'date',
  },

  // ── WhatsApp — official channel ────────────────────────────────────────────
  {
    name: 'whatsapp_conversations',
    scope: 'top',
    purpose: 'Main inbox thread state for the official WhatsApp number (doc id = digits-only phone).',
    keyFields: {
      clientName: 'string',
      clientPhone: 'string',
      lastMessage: 'string (preview)',
      lastMessageAt: 'Timestamp',
      lastMessageDirection: "'inbound'|'outbound'",
      unreadCount: 'number',
      messageCount: 'number',
      status: "'active'|'waiting'|'resolved'",
      assignedModerator: 'string? (uid)',
      tags: "string[]? (purchased, completed, bad_client, lost, spam, followed_up_no_reply)",
      leadLevel: "'cold'|'warm'|'hot'|'on_fire'?",
      leadScore: 'number?',
      optedOut: 'boolean?',
      escalated: 'boolean?',
      serviceWindowExpiresAt: 'Timestamp? (24h free-form window)',
      experimentBucket: "'ai_only'|'control'?",
      campaign: '{ campaignId; campaignName }?',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'lastMessageAt',
    indexedQueries: [
      'status == X, orderBy lastMessageAt desc',
      'assignedModerator == X, orderBy lastMessageAt desc',
      'tags array-contains X, orderBy lastMessageAt desc',
      'feedbackRating desc, orderBy lastMessageAt desc',
      'status == X, lastMessageDirection == Y, orderBy lastMessageAt asc',
      'status == X, orderBy serviceWindowExpiresAt asc',
    ],
  },
  {
    name: 'notes',
    scope: 'sub',
    pattern:
      '{whatsapp_conversations|sales_whatsapp_conversations|gateway_conversations}/{conversationId}/notes',
    purpose: 'Moderator notes pinned to an inbox thread (one shared helper, three parent collections).',
    keyFields: {
      text: 'string',
      createdBy: 'string (uid)',
      createdByName: 'string',
      isPinned: 'boolean',
      createdAt: 'Timestamp',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'whatsapp_messages',
    scope: 'top',
    purpose: 'Every official-channel message body (doc id = wamid). One of the two largest collections.',
    keyFields: {
      conversationId: 'string',
      from: 'string',
      to: 'string',
      direction: "'inbound'|'outbound'",
      type: "'text'|'image'|'document'|'audio'|'video'|'location'|'interactive'|'button'|'reaction'|'sticker'|'contacts'|'template'|'unsupported'|'unknown'",
      content: '{ text?; mediaUrl?; storedMediaUrl?; mimeType?; fileName?; caption?; transcription?; … }',
      status: "'sent'|'delivered'|'read'|'failed'",
      sentBy: "string? ('ai-*' | uid | '*-system')",
      timestamp: 'Timestamp',
      metadata: '{ profileName?; waId?; errorCode?: number; errorMessage? }?',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'locked',
    lockReason:
      'this is the immutable transcript of real customer conversations (rules deny update and delete); writing here forges what a customer or moderator said, and it is the evidence used in quality reviews and disputes',
    defaultOrderBy: 'timestamp',
    indexedQueries: [
      'conversationId == X, orderBy timestamp asc',
      'conversationId == X, orderBy timestamp desc',
      'conversationId == X, direction == Y, orderBy timestamp desc',
      'conversationId == X, direction == Y, type == Z, orderBy timestamp asc',
      'direction == X, orderBy timestamp desc',
    ],
  },
  {
    name: 'whatsapp_settings',
    scope: 'top',
    purpose:
      'Nine fixed config docs: ai, ai_sales, distribution, follow_up, smart_follow_up, task_templates, ab_experiments, quick_replies, copilot_snippets (+ hybridRotation / lastAssigned cursors).',
    keyFields: {
      'ai.aiEnabled': 'boolean',
      'ai.autoSendEnabled': 'boolean (autonomous customer-facing sending)',
      'ai.customInstructions': 'string?',
      'distribution.distributionEnabled': 'boolean',
      'distribution.distributionMode': "'round_robin'|'load_based'|'hybrid'",
      'ab_experiments.aiOnlyEnabled': 'boolean (live A/B kill-switch)',
      'ab_experiments.bucketSizePct': 'number',
      'smart_follow_up.enabled': 'boolean',
      'smart_follow_up.segments': 'Record<segment, boolean>',
      'task_templates.templates': 'Partial<Record<TaskStatus, string>>',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'locked',
    lockReason:
      'these toggles control autonomous customer-facing sending and a live A/B experiment — flipping aiEnabled or autoSendEnabled makes the bot start (or stop) messaging real customers with no human in the loop',
  },
  {
    name: 'whatsapp_stats',
    scope: 'top',
    purpose: 'Follow-up counters (docs `follow_up`, `follow_up_last_run`).',
    keyFields: {
      peopleReplied: 'number',
      segmentsReplied: 'Record<string, number>',
      segmentsSent: 'Record<string, number>',
      updatedAt: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
  },
  {
    name: 'whatsapp_ai_suggestions',
    scope: 'top',
    purpose: 'AI draft reply generated per inbound message (doc id = messageId).',
    keyFields: {
      conversationId: 'string',
      messageId: 'string',
      suggestedReply: 'string',
      intent: 'string',
      suggestedAction: 'string',
      confidence: 'number',
      shouldAutoSend: 'boolean',
      aiProvider: 'string?',
      status: "'auto_sent'|'pending'|'superseded'",
      createdAt: 'Timestamp',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
    indexedQueries: ['conversationId == X, status == Y, orderBy createdAt desc'],
  },
  {
    name: 'whatsapp_feedback',
    scope: 'top',
    purpose: 'Post-sale customer satisfaction ratings.',
    keyFields: {
      conversationId: 'string',
      clientName: 'string',
      clientPhone: 'string',
      assignedModerator: 'string | null',
      rating: 'number',
      ratingLabel: 'string',
      createdAt: 'Timestamp',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'escalations',
    scope: 'top',
    purpose: 'AI → human handoff records with the reason and an AI summary.',
    keyFields: {
      conversationId: 'string',
      reason:
        "'negative_sentiment'|'complex_question'|'payment_issue'|'explicit_request'|'long_conversation'|'high_value'|'vip_client'|'unknown_service'",
      reasonDetails: 'string',
      aiSummary: 'string',
      clientPhone: 'string',
      clientName: 'string?',
      assignedModerator: 'string? (brand-gated)',
      status: "'pending'|'assigned'|'resolved'",
      createdAt: 'Timestamp',
      resolvedAt: 'Timestamp?',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'conversation_quality',
    scope: 'top',
    purpose: 'Quality-control scoring of a moderator conversation.',
    keyFields: {
      conversationId: 'string',
      moderatorId: 'string (uid)',
      moderatorName: 'string',
      scores:
        '{ score: number; responseTime; diagnosticQuestion; rightPackage; valueBeforePrice; downsell; followUp; summary: string }',
      createdAt: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'conversion_events',
    scope: 'top',
    purpose: 'Idempotent sales-funnel stage tracker (doc id = `{conversationId}_{stage}`).',
    keyFields: {
      conversationId: 'string',
      stage:
        "'first_message'|'discovery'|'pricing_inquiry'|'objection'|'commitment'|'purchased'",
      triggerText: 'string? (≤200 chars of the customer message)',
      at: 'Timestamp',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'at',
  },
  {
    name: 'scheduled_messages',
    scope: 'top',
    purpose: 'Queue of delayed/templated outbound WhatsApp messages, drained by a cron.',
    keyFields: {
      conversationId: 'string',
      to: 'string (digits-only phone)',
      type: "'template'",
      content: '{ templateName: string; languageCode: string; components: unknown[] }',
      scheduledAt: 'Timestamp',
      status: "'pending'|'sent'|'cancelled'",
      cancelledReason: "string? ('replaced' | 'task_status_changed')",
      taskId: 'string',
      triggerStatus: 'TaskStatus',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'locked',
    lockReason:
      'flipping a row from cancelled back to pending, or moving scheduledAt into the past, makes the cron immediately send a real WhatsApp template to a real customer — a message nobody approved',
    defaultOrderBy: 'scheduledAt',
    indexedQueries: [
      'status == X, orderBy scheduledAt asc',
      'conversationId == X, status == Y, orderBy scheduledAt asc',
      'status == X, taskId == Y, triggerStatus == Z',
      'status == X, taskId == Y',
    ],
  },
  {
    name: 'pattern_alerts',
    scope: 'top',
    purpose: 'Recurring-topic alert counters (doc id = URL-encoded topic).',
    keyFields: {
      topic: 'string',
      count: 'number',
      createdAt: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'locked',
    lockReason:
      'the counters are the cron’s own de-dup state; resetting them re-fires pattern alerts to managers for topics already handled',
    defaultOrderBy: 'createdAt',
  },

  // ── AI training / quality corpus ───────────────────────────────────────────
  {
    name: 'successful_sales_examples',
    scope: 'top',
    purpose: 'Winning-reply corpus injected into the live sales AI prompt.',
    keyFields: {
      intent:
        "'greeting'|'inquiry'|'pricing'|'service_request'|'follow_up'|'complaint'|'objection'|'closing'|'other'",
      clientMessage: 'string',
      winningReply: 'string',
      conversationId: 'string',
      clientName: 'string?',
      salePrice: 'number?',
      context: 'string?',
      createdAt: 'Timestamp',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'locked',
    lockReason:
      'this text is fed verbatim into the prompt of the AI that talks to paying customers, so a junk or wrong-priced example silently degrades every future sales conversation',
    defaultOrderBy: 'createdAt',
    indexedQueries: ['intent == X, orderBy createdAt desc'],
  },
  {
    name: 'negative_examples',
    scope: 'top',
    purpose: 'Anti-example corpus: replies the AI must never imitate.',
    keyFields: {
      clientMessage: 'string',
      badReply: 'string',
      reason: 'string',
      createdAt: 'Timestamp',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'locked',
    lockReason:
      'same prompt-injection surface as the positive corpus — anything written here is read back into the live customer-facing AI as an instruction about what not to say',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'ai_message_ratings',
    scope: 'top',
    purpose: 'Thumbs up/down given by moderators on AI replies (doc id = messageId).',
    keyFields: {
      messageId: 'string',
      conversationId: 'string',
      rating: "'up'|'down'",
      reason: 'string | null',
      ratedBy: 'string (uid)',
      aiReply: 'string',
      triggerMessage: 'string | null',
      createdAt: 'Timestamp',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'ai_starred_replies',
    scope: 'top',
    purpose: 'Human replies a moderator starred as exemplary.',
    keyFields: {
      conversationId: 'string',
      messageId: 'string',
      clientMessage: 'string',
      moderatorReply: 'string',
      intent: 'string?',
      channel: 'string?',
      starredBy: 'string (uid)',
      starredAt: 'Timestamp',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'starredAt',
    indexedQueries: ['channel == X, orderBy starredAt desc'],
  },
  {
    name: 'ai_health_events',
    scope: 'top',
    purpose: 'LLM provider failure log (Gemini / Claude outages, degraded fallbacks).',
    keyFields: {
      severity: "'critical'|'warning'",
      provider: "'gemini'|'claude'",
      stage: 'string | null',
      conversationId: 'string | null',
      message: 'string (truncated to 500 chars)',
      createdAt: 'Date  ⚠ a JS Date, not a Firestore Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
  },

  // ── WhatsApp — sales (PromptMaster) channel ────────────────────────────────
  {
    name: 'sales_whatsapp_conversations',
    scope: 'top',
    purpose: 'Inbox threads for the PromptMaster sales number (mirrors whatsapp_conversations).',
    keyFields: {
      clientName: 'string',
      clientPhone: 'string',
      lastMessage: 'string',
      lastMessageAt: 'Timestamp',
      unreadCount: 'number',
      messageCount: 'number',
      status: "'active'|'waiting'|'resolved'",
      assignedModeratorId: 'string?',
      tags: 'string[]?',
      aiPaused: 'boolean?',
      serviceWindowExpiresAt: 'Timestamp?',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'lastMessageAt',
    indexedQueries: ['tags array-contains X, orderBy lastMessageAt desc'],
  },
  {
    name: 'sales_whatsapp_messages',
    scope: 'top',
    purpose: 'Message bodies for the sales channel (same shape as whatsapp_messages + channel).',
    keyFields: {
      conversationId: 'string',
      from: 'string',
      to: 'string',
      direction: "'inbound'|'outbound'",
      type: 'WhatsAppMessageType',
      content: '{ text?; mediaUrl?; caption?; transcription?; … }',
      channel: "'sales'",
      status: "'sent'|'delivered'|'read'|'failed'",
      timestamp: 'Timestamp',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'locked',
    lockReason:
      'immutable customer transcript, same as whatsapp_messages (rules deny update and delete) — writing here forges what a customer said',
    defaultOrderBy: 'timestamp',
    indexedQueries: ['conversationId == X, orderBy timestamp asc'],
  },
  {
    name: 'sales_ai_suggestions',
    scope: 'top',
    purpose: 'AI draft replies for the sales channel.',
    keyFields: {
      conversationId: 'string',
      messageId: 'string',
      suggestedReply: 'string',
      intent: 'string',
      confidence: 'number',
      suggestedAction: 'string?',
      channel: "'sales'",
      status: "'pending'",
      createdAt: 'Timestamp',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
    indexedQueries: ['conversationId == X, orderBy createdAt desc'],
  },

  // ── Messenger channel ──────────────────────────────────────────────────────
  {
    name: 'messenger_conversations',
    scope: 'top',
    purpose: 'Facebook Messenger threads (doc id = PSID, or `sp_<contactId>` via SendPulse).',
    keyFields: {
      clientName: 'string (from the Graph profile)',
      clientPhone: 'string  ⚠ actually holds the PSID, NOT a phone number',
      clientAvatar: 'string?',
      sendpulseContactId: 'string?',
      lastMessage: 'string',
      lastMessageAt: 'Timestamp',
      unreadCount: 'number',
      messageCount: 'number',
      source: "'messenger'",
      pageId: "string? — the Facebook Page the thread is on (multi-page); missing = the Cveeez page",
      brandId: "string? — that page's brand, e.g. 'makkah-store'; missing = 'cveeez'",
      serviceWindowExpiresAt: 'Timestamp (+24h)',
      status: "'active'",
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'lastMessageAt',
  },
  {
    name: 'messenger_messages',
    scope: 'top',
    purpose: 'Messenger message bodies (doc id = Meta `mid`).',
    keyFields: {
      conversationId: 'string',
      from: 'string',
      to: 'string (pageId)',
      direction: "'inbound'|'outbound'",
      type: "'text'|…",
      content: '{ text: string }',
      status: "'delivered'|…",
      metadata: '{ psid: string | null; pageId; sendpulseContactId?; viaSendpulse?: boolean }',
      timestamp: 'Timestamp',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'locked',
    lockReason:
      'immutable customer transcript (rules deny all writes); the only writer is the Messenger webhook, so any other write is a forged message',
    defaultOrderBy: 'timestamp',
    indexedQueries: [
      'conversationId == X, orderBy timestamp asc',
      'conversationId == X, orderBy timestamp desc',
    ],
  },
  {
    name: 'messenger_ai_suggestions',
    scope: 'top',
    purpose: 'AI draft replies for Messenger (doc id = messageId).',
    keyFields: {
      conversationId: 'string',
      messageId: 'string',
      suggestedReply: 'string',
      intent: 'string',
      confidence: 'number',
      shouldAutoSend: 'false',
      status: "'pending'",
      createdAt: 'Timestamp',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
    indexedQueries: ['conversationId == X, status == Y, orderBy createdAt desc'],
  },
  {
    name: 'messenger_meta',
    scope: 'top',
    purpose: 'Docs `sendpulse` (bot binding + OAuth token) and `poll_state` (import cursor).',
    keyFields: {
      botId: 'string',
      botName: 'string',
      accessToken: 'string  🔒 REDACTED on read',
      expiresAt: 'Timestamp | number',
      cursor: 'string?',
      lastPolledAt: 'Timestamp?',
      updatedAt: 'Timestamp',
    },
    sensitivity: ['AUTH'],
    readable: true,
    secretFields: ['accessToken'],
    write: 'locked',
    lockReason:
      'it stores the live SendPulse API credential and the Messenger import cursor; overwriting either breaks the Messenger channel or replays every historical message',
  },
  {
    name: 'sendpulse_contacts',
    scope: 'top',
    purpose: 'SendPulse contact id ↔ Messenger PSID map (doc id = SendPulse contact id).',
    keyFields: {
      psid: 'string',
      name: 'string?',
      profilePic: 'string?',
      createdAt: 'Timestamp',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
  },

  // ── WAHA gateway (unofficial WhatsApp) ─────────────────────────────────────
  {
    name: 'gateway_conversations',
    scope: 'top',
    purpose: 'Inbox threads on the moderators’ personal WhatsApp numbers (doc id = `{session}__{phone}`).',
    keyFields: {
      clientName: 'string',
      clientPhone: 'string (stored as "+<digits>")',
      transport: "'gateway'",
      brandId: 'string',
      channelNumberId: 'string (= WAHA session name)',
      channelNumberDisplay: 'string?',
      lastMessage: 'string',
      lastMessageAt: 'Timestamp',
      unreadCount: 'number',
      status: "'active'|'waiting'|'resolved'",
      tags: 'string[]?',
      assignedModerator: 'string?',
      aiPaused: 'boolean?',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'lastMessageAt',
  },
  {
    name: 'gateway_messages',
    scope: 'top',
    purpose: 'Gateway message bodies (doc id = dedupKey `waha:{session}:{id}`). Largest collection alongside whatsapp_messages.',
    keyFields: {
      conversationId: 'string',
      transport: "'gateway'",
      brandId: 'string',
      channelNumberId: 'string',
      direction: "'inbound'|'outbound'",
      type: 'WhatsAppMessageType',
      content: '{ text?; mediaUrl?; storedMediaUrl?; caption?; transcription?; … }',
      providerMessageId: 'string (WAHA payload.id)',
      dedupKey: 'string (also the doc id)',
      mediaPending: 'true | undefined (queried by the media-retry cron)',
      timestamp: 'Timestamp',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'locked',
    lockReason:
      'immutable customer transcript (rules set write=false); it is also the media-retry cron’s work queue, so touching mediaPending either loses attachments or makes the cron loop forever',
    defaultOrderBy: 'timestamp',
    indexedQueries: [
      'conversationId == X, orderBy timestamp asc',
      'conversationId == X, orderBy timestamp desc',
    ],
  },
  {
    name: 'gateway_sessions',
    scope: 'top',
    purpose: 'WAHA session registry — one doc per connected phone number (doc id = session name).',
    keyFields: {
      name: 'string',
      brandId: 'string (authoritative brand source)',
      label: 'string',
      engine: "'WEBJS'|'NOWEB'|'GOWS'",
      status: "'STARTING'|'SCAN_QR_CODE'|'WORKING'|'STOPPED'|'FAILED'",
      jid: 'string | null ("201...@c.us")',
      phone: 'string | null',
      workerId: 'string?',
      lastSeenAt: 'Timestamp?',
    },
    sensitivity: ['PII', 'INT'],
    readable: true,
    write: 'open',
  },
  {
    name: 'gateway_brands',
    scope: 'top',
    purpose: 'Brand definitions: label, colours, AI enablement, official-channel mapping.',
    keyFields: {
      id: 'string',
      label: 'string',
      color: 'string (hex)',
      bubbleClass: 'string (Tailwind)',
      badgeClass: 'string (Tailwind)',
      aiEnabled: 'boolean',
      officialChannel: "'cveeez'|'promptmaster'|null",
      isSeed: 'boolean?',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
  },
  {
    name: 'gateway_ai_suggestions',
    scope: 'top',
    purpose: 'Gateway AI co-pilot drafts (doc id = conversationId; never auto-sent).',
    keyFields: {
      conversationId: 'string',
      brandId: 'string',
      channelNumberId: 'string',
      suggestion: 'string',
      intent: 'string?',
      confidence: 'number?',
      aiProvider: 'string?',
      status: "'superseded'?",
      createdAt: 'Timestamp',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
    indexedQueries: ['conversationId == X, status == Y, orderBy createdAt desc'],
  },
  {
    name: 'gateway_lid_map',
    scope: 'top',
    purpose: 'LID ↔ real phone-number resolution cache (doc id = raw "...@lid").',
    keyFields: {
      lid: 'string',
      pn: 'string ("<phone>@c.us")',
      phone: 'string (normalized digits)',
      session: 'string',
      cachedAt: 'Timestamp',
    },
    sensitivity: ['PII', 'AUTH'],
    readable: false,
    write: 'locked',
    lockReason:
      'firestore.rules sets BOTH read and write to false — it is a raw identity de-anonymisation table (hidden WhatsApp id → real phone number) that nobody, not even an admin, is allowed to read',
    defaultOrderBy: 'cachedAt',
  },
  {
    name: 'gateway_quarantine',
    scope: 'top',
    purpose: 'Dead-letter queue for inbound gateway messages whose sender could not be resolved.',
    keyFields: {
      session: 'string',
      reason: "'unresolved_lid'|'unnormalizable_from'|'other'",
      rawFrom: 'string',
      providerMessageId: 'string',
      payload: 'Record<string, unknown> (raw WAHA payload — contains message text)',
      createdAt: 'Timestamp',
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'gateway_sync_state',
    scope: 'top',
    purpose: 'History-import cursor per WAHA session (doc id = session name).',
    keyFields: {
      chatIds: 'string[]',
      chatIdx: 'number (cursor position)',
      total: 'number',
      done: 'boolean',
      lastRunAt: 'Timestamp',
      diag: 'string?',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'locked',
    lockReason:
      'resetting this cursor makes the history-sync cron re-import hundreds of chats — duplicate inbox rows and a Firestore read/write cost blow-up on a project that has already hit a quota block once',
  },
  {
    name: 'gateway_send_locks',
    scope: 'top',
    purpose: 'Atomic send idempotency locks, written with .create() (doc id = idempotency key).',
    keyFields: {
      conversationId: 'string',
      at: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'locked',
    lockReason:
      'deleting a lock lets the same outbound WhatsApp message be sent to a customer twice',
    defaultOrderBy: 'at',
  },
  {
    name: 'gateway_media_throttle',
    scope: 'top',
    purpose: '1.5s minimum gap between media sends, per conversation (doc id = conversationId).',
    keyFields: {
      lastAt: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'locked',
    lockReason:
      'this throttle is what stops the unofficial gateway from bursting media and getting the moderator’s personal WhatsApp number banned',
    defaultOrderBy: 'lastAt',
  },
  {
    name: 'gateway_health_alerts',
    scope: 'top',
    purpose: 'WAHA version/health alert log.',
    keyFields: {
      event: 'string',
      message: 'string',
      version: 'string | null',
      at: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'at',
  },
  {
    name: 'gateway_media_folders',
    scope: 'top',
    purpose: 'Per-brand folders grouping media_library items.',
    keyFields: {
      name: 'string',
      brandScope: "string (brand id or 'global')",
      coverUrl: 'string | null',
      itemCount: 'number',
      createdBy: 'string (uid)',
      createdAt: 'number (millis)',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
  },

  // ── Broadcast / campaigns / media ──────────────────────────────────────────
  {
    name: 'broadcasts',
    scope: 'top',
    purpose: 'Template broadcast campaigns. Sending costs real money (~3.18 EGP per message).',
    keyFields: {
      name: 'string',
      templateName: 'string',
      templateLanguage: 'string',
      targetAudience: '{ type; source?; recencyDays?; customFilter? }',
      stats: '{ totalRecipients; sent; delivered; read; replied; failed; optedOut; blocked }',
      estimatedCost: 'number (EGP)',
      actualCost: 'number (EGP)',
      status: "'draft'|'scheduled'|'sending'|'paused'|'completed'|'failed'",
      batchSize: 'number',
      currentBatch: 'number',
      createdAt: 'Timestamp',
    },
    sensitivity: ['FIN', 'PII'],
    readable: true,
    write: 'locked',
    lockReason:
      "setting status to 'sending' or resetting currentBatch spends real money and re-blasts thousands of customers with a marketing template",
    defaultOrderBy: 'createdAt',
    indexedQueries: ['status == X, orderBy createdAt desc'],
  },
  {
    name: 'broadcast_recipients',
    scope: 'sub',
    pattern: 'broadcasts/{broadcastId}/broadcast_recipients',
    purpose: 'Per-recipient delivery state for one broadcast.',
    keyFields: {
      clientId: 'string',
      clientName: 'string',
      clientPhone: 'string',
      status: "'pending'|'sent'|'delivered'|'read'|'replied'|'failed'",
      messageId: 'string?',
      sentAt: 'Timestamp?',
      errorCode: 'number?',
      pricing: "{ billable: boolean; category: 'marketing'|'utility'|'authentication'; model: string }?",
    },
    sensitivity: ['PII', 'FIN'],
    readable: true,
    write: 'locked',
    lockReason:
      "resetting a recipient back to 'pending' makes the batch sender message that person again — a duplicate paid marketing message to a real customer",
    indexedQueries: ['status == X, orderBy sentAt desc  (COLLECTION scope only — no collection-group index exists)'],
  },
  {
    name: 'broadcast_optouts',
    scope: 'top',
    purpose: 'Legal/compliance opt-out list: people who asked to stop receiving marketing.',
    keyFields: {
      phone: 'string',
      clientName: 'string?',
      optedOutAt: 'Timestamp',
      source: "'reply'|'manual'",
    },
    sensitivity: ['PII'],
    readable: true,
    write: 'locked',
    lockReason:
      'deleting an opt-out re-sends marketing to someone who legally opted out — a compliance violation, not a data-quality issue',
    defaultOrderBy: 'optedOutAt',
  },
  {
    name: 'media_library',
    scope: 'top',
    purpose: 'Cloudflare-R2-hosted media assets (loose by brandScope, or grouped by folderId).',
    keyFields: {
      name: 'string',
      tags: 'string[]',
      r2Url: 'string',
      r2Key: 'string',
      mimeType: 'string',
      sizeBytes: 'number',
      brandScope: "string? (absent ⇒ 'global')",
      folderId: 'string? (absent ⇒ loose/flat library)',
      uploadedBy: 'string (uid)',
      createdAt: 'number (millis)',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'list_templates',
    scope: 'top',
    purpose: 'WhatsApp interactive-list templates sent to customers on certain intents.',
    keyFields: {
      name: 'string',
      header: 'string',
      body: 'string',
      footer: 'string',
      buttonText: 'string',
      trigger: "'services_inquiry'|'pricing_inquiry'|'delivery_inquiry'|'manual_only'",
      sections: 'Array<{ title: string; rows: Array<{ id; title; description? }> }>',
      enabled: 'boolean',
      createdAt: 'number (millis)',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'list_template_sent_log',
    scope: 'top',
    purpose: '24h per-template cooldown log (doc id = conversationId; each key is a templateId).',
    keyFields: {
      '<templateId>': '{ at: Timestamp }',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'locked',
    lockReason:
      'this log is the 24-hour cooldown; clearing it makes the bot re-send the same interactive list to a customer who just received it',
  },

  // ── Academy (isolated training platform) ───────────────────────────────────
  {
    name: 'academy_users',
    scope: 'top',
    purpose: 'Moderator-academy candidate accounts (separate identity system, no Firebase Auth).',
    keyFields: {
      name: 'string',
      username: 'string',
      passwordHash: 'string (scrypt "salt:hash")  🔒 REDACTED on read',
      status: "'invited'|'in_progress'|'passed'|'failed'|'locked'",
      currentStage: '1|2|3',
      retakeAllowed: 'boolean',
      examOutcome: "'pass'|'fail'|'borderline'? (AI recommendation only)",
      promotedUserUid: 'string? (the real dashboard account created on activation)',
      lastLoginAt: 'Timestamp?',
      createdAt: 'Timestamp',
    },
    sensitivity: ['AUTH', 'PII'],
    readable: true,
    secretFields: ['passwordHash'],
    write: 'locked',
    lockReason:
      'these rows decide who passes certification and gets promoted to a real staff account; editing status, currentStage or passwordHash is either a grade forgery or an account takeover',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'academy_sessions',
    scope: 'top',
    purpose: 'Academy login session tokens.',
    keyFields: {
      token: 'string (session credential)',
      userId: 'string',
      expiresAt: 'Timestamp',
    },
    sensitivity: ['AUTH'],
    readable: false,
    write: 'locked',
    lockReason:
      'firestore.rules sets BOTH read and write to false — these are live session credentials; reading one is enough to impersonate a candidate',
  },
  {
    name: 'academy_questions',
    scope: 'top',
    purpose: 'The stage-1 exam question bank — including the correct answers.',
    keyFields: {
      question: 'string',
      options: 'string[]',
      correctIndex: 'number (the answer key)',
    },
    sensitivity: ['AUTH'],
    readable: false,
    write: 'locked',
    lockReason:
      'firestore.rules sets BOTH read and write to false — this is the exam answer key, and any exposure makes the whole certification meaningless',
  },
  {
    name: 'academy_exams',
    scope: 'top',
    purpose: 'A candidate’s stage-1 MCQ attempt (doc id = `{uid}_stage1`).',
    keyFields: {
      userId: 'string',
      stage: '1',
      status: "'in_progress'|'submitted'",
      questions: 'StoredQuestion[]  🔒 REDACTED on read (embeds the answer key)',
      answers: 'Record<questionId, number>',
      score: 'number',
      correct: 'number',
      total: 'number',
      passed: 'boolean',
      startedAt: 'Timestamp',
    },
    sensitivity: ['AUTH', 'INT'],
    readable: true,
    secretFields: ['questions'],
    write: 'locked',
    lockReason:
      'writing here changes an exam score or leaks the embedded answer key; certification results must only be produced by the grading routes',
  },
  {
    name: 'academy_exam_session',
    scope: 'top',
    purpose: 'Stage-3 exam battery orchestration state (doc id = candidate uid).',
    keyFields: {
      userId: 'string',
      status: "'active'|'finalized'",
      order: 'string[] (persona ids)',
      servedCount: 'number',
      gradedResults: 'ExamGradedEntry[]',
      aiOutcome: "'pass'|'fail'|'borderline'?",
      aiDetail: '{ mean; margin; closeRate; hardFailConvos; n }?',
      startedAt: 'Timestamp?',
      decidedAt: 'Timestamp?',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
  },
  {
    name: 'academy_sim',
    scope: 'top',
    purpose: 'AI roleplay simulation transcripts (stage 2 practice and stage 3 exam).',
    keyFields: {
      userId: 'string',
      stage: '2|3',
      personaId: 'string',
      archetype: 'PersonaArchetype',
      sourceMode: "'replay'|'seeded'|'synthetic'",
      status: "'active'|'graded'",
      turns: "Array<{ role: 'customer'|'trainee'|'moderator'; text: string; at: number }>",
      grade: 'SimGrade?',
      examSessionId: 'string?',
      startedAt: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'startedAt',
  },
  {
    name: 'academy_personas',
    scope: 'top',
    purpose: 'Simulation personas mined from REAL purchased customer conversations.',
    keyFields: {
      archetype: "'objector_bought'|'hesitant_bought'|'urgent'|'gulf'|'upsell'|'direct'",
      sourceMode: "'replay'|'seeded'|'synthetic'",
      label: 'string',
      difficulty: '1|2|3|4|5',
      openingMessage: 'string',
      replayTranscript: 'PersonaTurn[] (raw customer text)',
      redactedTranscript: 'PersonaTurn[] (prefer this one)',
      closeReference: 'string[]',
      sourceConversationId: 'string?',
      createdAt: 'Timestamp',
    },
    sensitivity: ['PII', 'INT'],
    readable: true,
    write: 'locked',
    lockReason:
      'personas are the exam material every candidate is graded against, and they embed real customer transcripts — editing one silently changes the difficulty and fairness of the certification',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'academy_results',
    scope: 'top',
    purpose: 'Per-stage result rows for a candidate.',
    keyFields: {
      userId: 'string',
      stage: '1|2|3',
      score: 'number',
      correct: 'number?',
      total: 'number?',
      passed: 'boolean',
      gradedBy: '{ model: string; version: string }',
      gradedAt: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'gradedAt',
  },
  {
    name: 'academy_coaching',
    scope: 'top',
    purpose: 'Batched coaching feedback for a candidate (doc id = `{uid}_{batchIndex}`).',
    keyFields: {
      userId: 'string',
      batchIndex: 'number',
      perDimensionAvg: 'Record<string, number>',
      hardFailFrequency: 'number',
      reachedCloseRate: 'number',
      avgLatencyMs: 'number',
      patternNotes: 'string[]',
      createdAt: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
  },
  {
    name: 'academy_review',
    scope: 'top',
    purpose: 'Human review queue for borderline / disputed exam outcomes.',
    keyFields: {
      userId: 'string',
      examSessionId: 'string',
      reason: "'borderline'|'ai_fail'|'ai_pass'|'grader_error'",
      aiVerdict: "'pass'|'fail'|'borderline'",
      resolved: 'boolean',
      humanVerdict: "'pass'|'fail'?",
      reviewedBy: 'string?',
      at: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'at',
  },
  {
    name: 'academy_audit',
    scope: 'top',
    purpose: 'Append-only admin audit for the academy (activate / review_resolve / retake).',
    keyFields: {
      action: "'activate'|'review_resolve'|'retake'",
      candidateId: 'string',
      userUid: 'string?',
      by: 'string (uid)',
      byName: 'string?',
      meta: 'Record<string, unknown>?',
      at: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'locked',
    lockReason:
      'append-only by design — it is the only record of who promoted a candidate to real staff or overturned a failing exam',
    defaultOrderBy: 'at',
  },
  {
    name: 'academy_config',
    scope: 'top',
    purpose: 'Single doc `thresholds`: the numeric certification cut-offs (no-redeploy tuning lever).',
    keyFields: {
      stage2MinSims: 'number',
      stage2AvgCut: 'number',
      stage3MinBattery: 'number',
      stage3MaxBattery: 'number',
      coachingCadence: 'number',
      passMean: 'number',
      passMargin: 'number',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'locked',
    lockReason:
      'these numbers decide who passes certification and therefore who gets hired; changing one takes effect immediately, with no deploy and no review',
  },

  // ── Infra / misc ───────────────────────────────────────────────────────────
  {
    name: 'airtable_sync_state',
    scope: 'top',
    purpose: 'Single doc `state`: last-reconciled ISO timestamp per synced collection.',
    keyFields: {
      '<collectionKey>': 'string (last-run ISO timestamp)',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'locked',
    lockReason:
      'rewinding a cursor makes the Airtable reconcile cron re-push the entire history — duplicate Airtable records plus a large Firestore read bill',
  },
  {
    name: 'daily-reports',
    scope: 'top',
    purpose: 'Cloud-Function-generated daily and weekly AI business reports (the only hyphenated collection name).',
    keyFields: {
      type: "'daily'|'weekly'",
      aiReport: 'string',
      createdAt: 'Timestamp',
    },
    sensitivity: ['INT'],
    readable: true,
    write: 'open',
    defaultOrderBy: 'createdAt',
    indexedQueries: ['type == X, orderBy createdAt desc'],
  },
];

/**
 * Why specific fields are locked even though the collection itself is writable.
 * Internal only — surfaced through `assertFieldsWritable` error messages.
 */
const LOCKED_FIELD_REASONS: Record<string, string> = {
  tasks:
    'firestore.rules makes the delivery and financial fields server-only for everyone (including admins) to enforce the "no delivery unless paid" gate; route these through /api/tasks/deliver and /api/tasks/add-payment so the gate, the audit row and the WhatsApp notification all run',
  users:
    'these fields are privilege escalation or payroll changes, and `isActive` additionally disables the Firebase Auth account — a side effect a Firestore write cannot replicate, so writing it here leaves the user still able to log in',
};

const BY_NAME: ReadonlyMap<string, McpCollectionMeta> = new Map(
  MCP_COLLECTIONS.map((meta) => [meta.name, meta]),
);

/** Up to 3 registry names that look like what the caller asked for. */
function suggestNames(name: string): string[] {
  const needle = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!needle) return [];
  const out: string[] = [];
  for (const meta of MCP_COLLECTIONS) {
    const hay = meta.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (hay.includes(needle) || needle.includes(hay)) {
      out.push(meta.name);
      if (out.length === 3) break;
    }
  }
  return out;
}

function unknownCollectionError(name: string): McpToolError {
  const hints = suggestNames(name);
  const tail = hints.length
    ? ` Did you mean: ${hints.join(', ')}?`
    : ' Call list_collections to see every collection this server exposes.';
  return new McpToolError(
    `Collection "${name}" is not in the MCP registry, so no tool can touch it.${tail}`,
  );
}

export function getCollectionMeta(name: string): McpCollectionMeta | undefined {
  return BY_NAME.get(name);
}

/** throws McpToolError if unknown or readable===false */
export function assertReadable(name: string): McpCollectionMeta {
  if (MCP_OAUTH_COLLECTIONS.includes(name)) {
    throw new McpToolError(
      `Collection "${name}" is the MCP server's own OAuth credential store and is never readable or writable through MCP. There is no override; nothing useful to you lives there.`,
    );
  }
  const meta = BY_NAME.get(name);
  if (!meta) throw unknownCollectionError(name);
  if (!meta.readable) {
    throw new McpToolError(
      `Collection "${name}" is never readable via MCP: ${meta.lockReason ?? 'it holds credentials or an exam answer key'}. No tool on either server can return it — do not retry with a different tool.`,
    );
  }
  return meta;
}

/** throws McpToolError if unknown, unreadable, or write==='locked' */
export function assertWritable(name: string): McpCollectionMeta {
  const meta = assertReadable(name);
  if (meta.write === 'locked') {
    throw new McpToolError(
      `Collection "${name}" is write-locked via MCP: ${meta.lockReason ?? 'writes here cause real-world side effects'}. Read it freely, but make this change in the dashboard UI where the safeguards run.`,
    );
  }
  return meta;
}

/** throws McpToolError listing any locked field present in the payload */
export function assertFieldsWritable(
  meta: McpCollectionMeta,
  data: Record<string, unknown>,
): void {
  const locked = meta.lockedFields;
  if (!locked || locked.length === 0) return;
  const offenders = locked.filter((field) =>
    Object.prototype.hasOwnProperty.call(data, field),
  );
  if (offenders.length === 0) return;
  const reason =
    LOCKED_FIELD_REASONS[meta.name] ??
    'these fields have server-side side effects that a direct Firestore write cannot reproduce';
  throw new McpToolError(
    `Field(s) ${offenders.map((f) => `"${f}"`).join(', ')} on collection "${meta.name}" can never be written via MCP: ${reason}. Remove ${offenders.length === 1 ? 'that field' : 'those fields'} from the payload and retry; the rest of the update is allowed.`,
  );
}
