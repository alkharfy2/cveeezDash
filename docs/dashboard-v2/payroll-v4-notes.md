# Payroll v4 preview notes

The reviewer corrections and DASHBOARD_V2_PLAN sections 5.1–5.4 and 8 govern this implementation.

## Verified data sources

- Ad spend: accounting saves the pre-VAT amount in salaries/{YYYY-MM}.advertisingCost. The inaugural preview uses salaries/2026-10 as-is, explicitly labeled as an accounting-month exception; missing fields remain missing. Payroll applies VAT once at 1.18. No Facebook/network fetch is performed.
- Refunds: tasks use cancelled as the non-revenue status (payroll.ts, NON_REVENUE_TASK_STATUSES). Orders have cancelled/returned/refunded statuses. Neither provides a reliable monetary refund amount and cycle date. Returned/refunded orders are excluded from conversion/cross-sell; payroll's refunds dependency remains missing. Approval saves a preview snapshot, including the missing dependency, and never pays or writes payroll_entries.
- Quick create: QuickCreateModal sets financialPaid equal to financialTotal, hasUnlinkedPayment true, empty payment1Urls/payment2Urls and null linkedSmsPaymentId/2. There is no persisted source marker. That signature is flagged as possible_quick_create_fully_paid, never treated as a certain attribution.
- Receipt plus SMS: task receipts are payment1Urls/payment2Urls; bank links are linkedSmsPaymentId/linkedSmsPaymentId2, as used in create-task and unlink-payment. A task with both is flagged.
- Task conversation link: conversationId (conversation-link.ts and create-task/QuickCreate). It does not persist collection. Credit only a unique matching kpi_daily customer key; ambiguous same-ID collection matches are not credited. Orders persist conversation.collection/id and assistUids.
- Order verification: there is no top-level paymentVerifiedAt. Actual payment evidence is payments[].verified/verifiedAt/amount. Cycle collections sum the verified payments in the cycle, avoiding inclusion of installments outside it. Conversion uses the first verified payment; bought customers are intersected with the cycle's customer union.
- Attendance: computeEmployeeMonthSummary supplies day classifications, including schedule, start date, off/future days. computeMonthDeductions is reused across the cycle and retains ATTENDANCE_RULES_V4_FROM historical behavior. Present status names are present_online/present_offline. Approved leave defaults to leave_planned or excused day records.
- Policy version: no active v4 policy field existed. Added explicit users.payrollPolicyVersion = 4 and optional payrollPolicyEffectiveFrom (YYYY-MM, default 2026-10). No migration or user writes occur here. SalaryType/fixedSalary do not determine v4 eligibility or v4 base salary. These fields are protected from employee self-edits. The cron skips all legacy writes for eligible users and voids live auto/attendance_auto/rating_auto entries from eligible months >= 2026-10, preserving history and auditing each void. Existing finalized-month protection remains.

## Review and validation

- /dashboard/kpi/statement offers the moderator cycle manual form, scorecard, payroll lines, provenance and suspicious sales. Blank manual fields remain absent; defaults apply only to baseSalary and pmTargetPerDay.
- Manual writes and approval snapshots have atomic audit records. Approvals recompute on the server and create a new versions/{autoId}; supplied snapshots are ignored. No overwrite of an approval version, deletes, or payroll writes occur in these APIs.
- Server-only deny rules cover kpi_manual and payroll_statements/versions. APIs use requireStaff and explicit admin checks; actor UID comes from the token.
- Cycle tasks, orders updated since the cycle start, KPI daily metrics and the two PR timestamp windows are loaded once for the roster. Daily, PR and manual payroll records are grouped in memory. Manual KPI documents are read by ID. A userId/monthKey payroll_entries index supports bounded cron reconciliation.
- Monetary components and the day rate round to cents before the final sum, matching the requested worked example (5041.53); full-precision intermediate summing would produce 5041.52.
- Run npx tsc --noEmit and npm test. In restricted Windows environments, esbuild process spawning may fail with EPERM; an isolated in-process TypeScript fallback was used for validation and removed afterward.

Validation: npx tsc --noEmit passed. npm test hit esbuild spawn EPERM; the in-process TypeScript fallback passed all 45 suites. Source tests also prove advances subtract, AI collections participate in ad allocation, and absent days cannot contribute payroll time metrics.

## Fix-round behavior

Cross-source task/order matches use normalized phone, equal cycle-paid amounts and a payment within 72 hours of task creation. Orders take precedence in both employee and company revenue; excluded tasks remain flagged in sales rows. Manual payroll accepts explicit cycleKey, or overlapping monthKey with an in-cycle createdAt/date. PR evidence compares instants, including Cairo midnight boundaries. Attendance passes complete original day inputs. Cron batches at 450 writes (225 entries including audit records). Admin user edits expose the October policy-4 switch with an atomic server audit; the statement warns about moderators without the flag.

Reads for eight moderators: T + O + D + Pc + Pd + Ec + Em + approximately 523–538 fixed reads for inaugural October (488 attendance day lookups, 16 SLA counters, 8 users, 8 manual KPI docs, salary/settings and 1–16 shift-settings reads). Empty queries have a minimum read charge; explicit cycle entries also matching a month query are read twice. Example: T=1000, O=500, D=264, Pc=100, Pd=20, Ec=0, Em=20 gives about 2,428–2,443 reads. Actual counts depend on matching documents and configuration caches.
