> Recon report (read-only code audit, 2026-10-08). Source model: GPT-6.1 via Codex (read-only sandbox). Claims were spot-checked by Claude; treat unchecked items as leads, not facts.

## 1. Inventory — files → responsibility

| Area | Relevant implementation |
|---|---|
| Order/sale entry | Task creation, selected moderator, price/deposit: `src/app/dashboard/create-task/page.tsx:603`. Quick-create assumes full payment: `src/components/tasks/QuickCreateModal.tsx:204`. |
| Money mutations | Additional payments: `src/app/api/tasks/add-payment/route.ts:34`; receipt auto-credit: `src/lib/payment-analyzer.ts:398`; SMS auto-credit: `src/lib/server/payment-matcher.ts:129`; website payment callback: `src/app/api/bridge/payment-confirmed/route.ts:65`. |
| Reconciliation | SMS inbox: `src/app/dashboard/sms-payments/page.tsx:192`; receipt review: `src/app/dashboard/unverified-payments/page.tsx:219`; combined tabs: `src/app/dashboard/payment-verification/page.tsx:8`. |
| Reporting/payroll | Daily profits: `src/app/dashboard/daily-profits/page.tsx:252`; accounting: `src/app/dashboard/accounting/page.tsx:234`; shared payroll: `src/lib/payroll.ts:268`; employee salary endpoint: `src/app/api/my-earnings/route.ts:46`. |
| Receivables/invoices | Debt aging: `src/app/dashboard/receivables/page.tsx:89`; invoice generation: `src/lib/invoice-service.ts:285`. |

**WIP:** tasks now use an uncommitted server-backed list (`src/app/dashboard/tasks/page.tsx:152`); its totals sum filtered price and remaining balance (`src/lib/task-list.ts:194`). The analyzer’s money logic is existing code; its uncommitted change adds message `updatedAt` (`src/lib/payment-analyzer.ts:239`). Cairo boundary helpers also contain uncommitted fixes (`src/lib/tz.ts:43`). These distinctions were checked against `git diff HEAD`.

## 2. Data model — collections, writers, readers

| Collection | Key fields; writers → readers |
|---|---|
| `tasks` | `financialTotal`, `financialPaid`, `financialRemaining`, `paymentStatus`, `moderatorId`, `designerId`, receipt URLs, SMS links. Browser creation writes them (`src/app/dashboard/create-task/page.tsx:603`); server payment writers update totals (`src/app/api/tasks/add-payment/route.ts:50`). Daily profits/accounting read these totals (`src/app/dashboard/daily-profits/page.tsx:254`; `src/app/dashboard/accounting/page.tsx:236`). |
| `sales` | Package, original price, discount, `finalAmount`, status, `createdBy`, channel/brand. Manual registration writes it (`src/app/api/whatsapp/register-sale/route.ts:51`); night/funnel flows also write it (`src/lib/night-sale.ts:349`; `src/lib/funnel/unlock-core.ts:437`). Purchase attribution reads it (`src/lib/whatsapp/purchase-capi.ts:29`). |
| `sms_payments` | Extracted amount/currency, reference, provider, payer, timestamps, `isMatched`, `matchStatus`, matched task. SMS/Kashier ingestion writes it (`src/app/api/sms-payments/route.ts:238`; `src/app/api/kashier/webhook/route.ts:224`); inbox and matching helpers read it (`src/app/dashboard/sms-payments/page.tsx:201`; `src/lib/sms-matching-service.ts:29`). |
| `payment_verifications` | Screenshot/OCR evidence, transaction ID, matched task, `autoApplied`. Analyzer writes it (`src/lib/payment-analyzer.ts:459`); night-sale replay checks read it (`src/lib/night-sale.ts:237`). |
| `salaries/{YYYY-MM}` | Costs, adjustments, base payout maps, revenue/services, finalization metadata. Accounting writes it (`src/app/dashboard/accounting/page.tsx:706`); earnings reads it (`src/app/api/my-earnings/route.ts:86`). |
| `payroll_entries` | User/month, bonus/penalty/advance, amount, source, waiver. Accounting/manual and attendance cron write it (`src/app/dashboard/accounting/page.tsx:949`; `src/lib/attendance/monthly-deductions.ts:267`); accounting/earnings read it (`src/app/dashboard/accounting/page.tsx:194`; `src/app/api/my-earnings/route.ts:87`). |
| `users`, attendance/config | Salary settings and mirrored monthly earnings (`src/app/dashboard/accounting/page.tsx:530`); attendance inputs/config feed deductions (`src/lib/attendance/monthly-deductions.ts:117`; `src/lib/attendance/settings-service.ts:27`). |
| `invoices` | Independent totals, paid/remaining amounts, task reference. Client helper writes copies (`src/lib/invoice-service.ts:122`); overview reads them separately (`src/lib/server/admin-overview.ts:154`). |

**There is no unified source of truth for collected money:** financial reporting uses mutable task totals, while bank evidence, screenshots, sale prices and invoices remain separate records (`src/app/dashboard/accounting/page.tsx:236`; `src/lib/payment-analyzer.ts:459`; `src/lib/invoice-service.ts:151`).

## 3. Flows and exact formulas

### Recording and collecting

1. Create-task records agreed price, initial paid amount and `remaining = total − paid`; status becomes unpaid/partial/paid. Payroll credit follows the selected `moderatorId`, independently of creator (`src/app/dashboard/create-task/page.tsx:567`; `src/app/dashboard/accounting/page.tsx:314`).
2. It creates the task before linking SMS evidence; a second SMS payment is subsequently added through another request (`src/app/dashboard/create-task/page.tsx:640`; `src/app/dashboard/create-task/page.tsx:696`).
3. Additional-payment API transaction adds a positive amount, rejects overpayment, recomputes remaining/status, and optionally accumulates `paymentAmount2` (`src/app/api/tasks/add-payment/route.ts:40`).
4. Screenshot analysis can automatically add OCR money; SMS matching can separately credit bank evidence (`src/lib/payment-analyzer.ts:393`; `src/lib/server/payment-matcher.ts:145`).
5. Delivery normally requires 50% paid, configurable by environment (`src/app/api/tasks/deliver/route.ts:25`).
6. Separate chat-sale registration stores **price** in `finalAmount` and accepts attribution through request `createdBy`; it does not populate task collections (`src/app/api/whatsapp/register-sale/route.ts:51`).
7. **INFERENCE:** no complete monetary refund/clawback workflow was located. A refunded sale status exists, but task revenue filtering only excludes cancelled tasks, and Kashier ignores non-SUCCESS events (`src/lib/types/whatsapp.ts:376`; `src/lib/payroll.ts:73`; `src/app/api/kashier/webhook/route.ts:177`).

### Headline formulas

Let `R = Σ financialPaid` for positive-paid, non-cancelled tasks **created in the selected period**; rejected tasks still qualify (`src/lib/payroll.ts:83`; `src/app/dashboard/accounting/page.tsx:175`).

- **Daily profits:** customers = distinct phone-or-name; tasks = qualifying task count; ads = fetched Facebook spend, otherwise manual input; cost pool `C = ads × 1.18 + additionalCosts`, with additional costs included only in month mode. Net profit `R − C`. Designer/moderator shares come from `buildUserPayout`; fixed bases are included only in month mode. Owner profit is `net − shares − fixed bases`, except loss periods return net alone (`src/app/dashboard/daily-profits/page.tsx:254`; `src/app/dashboard/daily-profits/page.tsx:319`).
- **Payment-method totals:** method two receives stored `paymentAmount2`, capped at paid; missing amount falls back to half. Method one receives the remainder; counts represent task/method entries, not bank transactions (`src/app/dashboard/daily-profits/page.tsx:368`).
- **Receivables:** query unpaid/partial tasks; exclude cancelled; prefer stored remaining, otherwise `max(0,total−paid)`. Age uses `taskDate || createdAt`; buckets are 0–30, 31–60, 61–90, 90+. Total/buckets sum remaining; count counts orders (`src/app/dashboard/receivables/page.tsx:74`; `src/app/dashboard/receivables/page.tsx:97`).
- **Accounting:** services = sum service-array lengths; tasks = qualifying count; `C = entered/saved ads × (1+vatRate) + additionalCosts`; net `R−C`. Additional costs are forced to zero before June 2026. Frozen snapshots can replace revenue/services/base payouts (`src/app/dashboard/accounting/page.tsx:222`; `src/app/dashboard/accounting/page.tsx:245`; `src/app/dashboard/accounting/page.tsx:341`).
- **Accounting salaries:** sum final designer, moderator and historic manager payouts. Owner profit subtracts adjusted payroll **excluding advances**. Salary percentage compares non-fixed base salaries, excluding rating bonuses, against assigned-task net revenue; target is policy `targetPct` (`src/app/dashboard/accounting/page.tsx:369`; `src/app/dashboard/accounting/page.tsx:1025`; `src/app/dashboard/accounting/page.tsx:1113`).
- **Employee salary:** rounded shared payout after adjustment and posted entries; previous/trend values come from user salary mirrors. Today’s share approximates today’s task revenue × monthly margin × percentage (`src/app/api/my-earnings/route.ts:179`; `src/app/api/my-earnings/route.ts:197`; `src/app/api/my-earnings/route.ts:220`).

### Current payroll policies

- **Before June 2026:** designer 25%, moderator 15%, target 60%, no ad VAT; costs allocated equally per paid task. **June onward:** 30%/20%, target 50%, VAT 18%, costs allocated by revenue; percentage commission is zero on overall loss (`src/lib/payroll.ts:16`; `src/lib/payroll.ts:53`; `src/lib/payroll.ts:277`).
- Percentage salary = percentage × `max(0,userRevenue−allocatedCosts)`, plus net-profit-based rating adjustment: `1% × (floor(excellent/10)−floor(negative/10))`; salary floors at zero (`src/lib/payroll.ts:352`).
- Fixed salary returns configured fixed amount. Fixed-plus-commission adds commission on **profit after allocated costs**, zero commission on loss. Progressive tiers apply per ordered task; September onward permits slab mode applying the final tier to all task profits. Default tiers start at task 25, rising 1–7% (`src/lib/payroll.ts:294`; `src/lib/payroll.ts:331`; `src/lib/payroll.ts:147`; `src/lib/payroll.ts:195`; `src/lib/attendance/settings-types.ts:213`).
- Adjustment adds signed amount or salary percentage; entries add bonuses and subtract advances/penalties. Each stage floors at zero and records unrecovered deductions (`src/lib/payroll.ts:390`; `src/lib/payroll.ts:410`).
- Attendance monetary deduction = deduction-days × fixed salary / calendar working days excluding configured weekly offs. Daily deductions combine lateness tiers/bank, early leave and proportional screen-time shortfall, capped daily; absence tiers are separate. SLA adds `floor(violations/perUnit) × penaltyAmount` (`src/lib/attendance/deductions.ts:122`; `src/lib/attendance/deductions.ts:198`; `src/lib/attendance/deductions.ts:223`; `src/lib/attendance/monthly-deductions.ts:177`).
- Legacy home-quota penalty = `200 × max(0,homeDays−quota)`; hybrid quota = half calendar working days after Fridays/leave, office-only quota zero. Conversation ratings additionally post `50 × (floor(positive/10)−floor(negative/10))` (`src/lib/attendance/monthly.ts:73`; `src/lib/conversation-rating.ts:125`).

## 4. Defects & inaccuracies

| Severity | Evidence → consequence |
|---|---|
| **Critical** | Screenshot OCR adds money without matching settled bank evidence; idempotency is message-ID-only. SMS uses different reference deduplication. **INFERENCE:** resending receipts or processing screenshot plus SMS can duplicate the same transfer (`src/lib/payment-analyzer.ts:403`; `src/lib/server/payment-matcher.ts:140`). |
| **High** | Add-payment has no payment/request identity: a retry adds again if balance permits. Manual linking validates only the payment record, not task existence, amount or currency (`src/app/api/tasks/add-payment/route.ts:34`; `src/app/api/tasks/link-payment/route.ts:35`). |
| **High** | Task creation can declare collected money; quick-create defaults price entirely to paid. Create rules enforce undelivered status but no financial evidence (`src/components/tasks/QuickCreateModal.tsx:204`; `firestore.rules:226`). |
| **High** | Creation-date reporting backdates later collections and misses today’s collections on old orders; admin edits can rewrite historical totals (`src/app/dashboard/daily-profits/page.tsx:164`; `src/app/dashboard/tasks/[id]/edit/page.tsx:261`). |
| **High** | Invoice copies are added to originating task revenue on admin cards/charts; charts also include cancelled invoices (`src/components/dashboard/admin-dashboard.tsx:210`; `src/components/charts/MonthlyRevenueChart.tsx:30`). |
| **High** | Night-sale tasks can credit an assigned human although sale creator is AI; funnel tasks have no moderator. Sale attribution is client-supplied (`src/lib/night-sale.ts:303`; `src/lib/night-sale.ts:365`; `src/lib/funnel/unlock-core.ts:392`; `src/app/api/whatsapp/register-sale/route.ts:69`). |
| **High** | Daily profits recalculates monthly commission tiers over the selected day/week, uses today’s policy even for historical custom dates, and omits fixed salaries when loss occurs. Its owner profit can therefore overstate profit/understate loss (`src/app/dashboard/daily-profits/page.tsx:285`; `src/app/dashboard/daily-profits/page.tsx:301`; `src/app/dashboard/daily-profits/page.tsx:337`). |
| **High** | History protection is partial: one previous salary configuration, live percentages/tiers, snapshots only for pre-June or finalized periods; posted entries remain separately applied. Rules do not enforce finalization immutability (`src/lib/attendance/employee-config.ts:98`; `src/app/dashboard/accounting/page.tsx:330`; `src/app/dashboard/accounting/page.tsx:358`; `firestore.rules:330`). |
| **High** | Waiver UI recognizes `attendance_`, but current IDs use `att_days_`/`att_sla_`/`rating_`; deletion can be recreated by cron. Carry-forward uses random IDs, allowing repeated deductions (`src/app/dashboard/accounting/page.tsx:966`; `src/lib/attendance/monthly-deductions.ts:29`; `src/app/dashboard/accounting/page.tsx:1043`). |
| **High** | Deactivating/untracking staff deletes automatic deduction/rating entries; zero recalculations also delete entries, destroying financial history (`src/app/api/cron/attendance-monthly/route.ts:145`; `src/lib/attendance/monthly-deductions.ts:285`). |
| **Medium** | Receivables never close/write off; stored status/remaining can hide or misstate debts. Archived tasks remain eligible (`src/app/dashboard/receivables/page.tsx:76`; `src/app/dashboard/receivables/page.tsx:97`). |
| **Medium** | Receipt review compares first screenshot against cumulative paid; second-only receipts cannot be verified. Bank-statement matching uses cumulative task totals whenever either method is InstaPay and matches by amount alone (`src/app/dashboard/unverified-payments/page.tsx:220`; `src/app/dashboard/unverified-payments/page.tsx:266`; `src/app/dashboard/unverified-payments/page.tsx:447`; `src/app/dashboard/unverified-payments/page.tsx:475`). |
| **Medium** | SMS totals combine currencies and include unverified Kashier records; raw evidence can be edited/deleted. Batch verification merely reports skipped tasks as processed (`src/app/dashboard/sms-payments/page.tsx:324`; `src/app/api/kashier/webhook/route.ts:252`; `src/app/dashboard/sms-payments/page.tsx:379`; `src/app/dashboard/sms-payments/page.tsx:414`; `src/app/api/verify-payments-batch/route.ts:57`). |
| **Medium** | Daily versus accounting costs differ; task-method allocation is incomplete for SMS auto-payments. Screen-time deductions use `max(onScreenMinutes,activityMinutes)`, not reply-qualified active time (`src/app/dashboard/daily-profits/page.tsx:270`; `src/lib/server/payment-matcher.ts:148`; `src/lib/attendance/monthly-deductions.ts:149`). |

## 5. Coupling — what breaks

- Payment fields drive delivery, payroll, receivables and reminders; applying a cutoff only to the receivables page leaves old debts in reminders (`src/app/api/tasks/deliver/route.ts:64`; `src/lib/payment-reminders.ts:34`).
- Attendance-monthly runs daily at 18:00 UTC; attendance/SLA jobs feed deductions. Preserve schedules while introducing versioned cycles (`deploy/vps/cveeez-dash.cron:33`; `deploy/vps/cveeez-dash.cron:52`). **WIP:** this cron file’s audited diff changes backup commentary, not payroll cadence.
- Task aggregate and SMS matching queries depend on indexes (`firestore.indexes.json:91`; `firestore.indexes.json:315`). **WIP:** newly added indexes concern chat/handoff queries.
- Financial updates are admin-only in rules, but task creation and destructive financial deletes remain allowed (`firestore.rules:246`; `firestore.rules:250`; `firestore.rules:348`; `firestore.rules:471`).
- `sales-stats` counts conversation tags by **last-message date**, not financial transactions; it must not become a money source (`src/lib/sales-stats.ts:61`).
- **INFERENCE:** no server invoice writer was located. Verified creation is the task-detail client helper; generic server MCP writes are blocked. Removal must also address overview charts, sidebar and MCP readers (`src/app/dashboard/tasks/[id]/page.tsx:563`; `src/lib/mcp/registry.ts:395`; `src/lib/mcp/registry.ts:1968`; `src/components/dashboard/sidebar.tsx:123`; `src/lib/mcp/read-tools.ts:1212`).

## 6. Reuse — mandatory helpers

Reuse `countsAsRevenue`, `buildUserPayout`, `applyAdjustment`, `applyEntries` for legacy policies (`src/lib/payroll.ts:83`, `:268`, `:390`, `:415`); `resolveSalaryTypeForMonth` (`src/lib/attendance/employee-config.ts:91`); `computeEmployeeMonthSummary`/`dayValue` for legacy deductions (`src/lib/attendance/monthly-deductions.ts:89`; `src/lib/attendance/deductions.ts:122`).

Reuse receipt extraction, phone/reference parsing and matcher candidate logic, separating them from posting money (`src/lib/payment-analyzer.ts:140`; `src/lib/payment-sms-parse.ts:25`; `src/lib/server/payment-matcher.ts:41`). Reuse ad-spend fetching (`src/lib/facebook-ads-service.ts:26`) and **WIP** Cairo boundaries (`src/lib/tz.ts:95`).

## 7. Gap vs target — smallest safe steps

1. **Stop destructive financial actions:** replace deletes with audited reversals/waivers; fix automatic-entry detection and deterministic carry-forward IDs at `AccountingPage.handleDeleteEntry`/`handleCarryForward` (`src/app/dashboard/accounting/page.tsx:963`, `:1034`).

2. **Introduce an append-only collection ledger:** proposed receipt/refund/allocation events carry stable provider identity, amount/currency, effective/recorded dates, order, brand/channel, closer, actor, evidence and reversal reference. Post through one transaction used by all existing payment writers; retain task totals as compatibility projections. Refunds create negative events and commission clawbacks, never overwrite receipts. Start with reconciliation before changing reports (`src/app/api/tasks/add-payment/route.ts:34`; `src/lib/payment-analyzer.ts:398`).

3. **Write-off without falsifying collection:** proposed `receivable_closes/{closeId}` records the Cairo cutoff after 2026-10-08, actor/reason and frozen outstanding balances, with immutable per-order write-off allocations. Subsequent recovery becomes separately identified recovery cash. Monthly closes reclassify unpaid balances into arrears, controlled by settings; they do not manufacture payments or erase debts. Apply the same projection to receivables and reminders (`src/app/dashboard/receivables/page.tsx:101`; `src/lib/payment-reminders.ts:53`).

4. **Version payroll by cycle:** preserve legacy functions and existing snapshots. Add immutable policy versions and payroll runs for `[9th, next 9th)`, effective 2026-10-09. New formula: `3000 + 3% eligible collected − refund clawbacks ± KPI adjustments − deductions`; no advertising deduction from its commission base. Snapshot policy, employee configuration, inputs and results. Add cumulative 180-minute lateness and 300-minute missing-active-time buckets; stop using current daily tiers for new cycles (`src/lib/payroll.ts:268`; `src/lib/attendance/deductions.ts:223`).

5. **One payments inbox:** extract shared components from current wrapper; display bank/SMS/Kashier and screenshot evidence with separate evidence, settlement and allocation statuses. Review each installment; dedupe references; show unmatched/ambiguous/reversed items; approve/post on the server. Replace lifetime listeners with bounded queries and cached summaries (`src/app/dashboard/payment-verification/page.tsx:8`; `src/app/dashboard/unverified-payments/page.tsx:123`).

6. **Keep daily profits; retire invoice operations:** move daily profits to collection-date ledger aggregates and payroll accruals. Remove invoice create/delete buttons and navigation, retain historical read access, and remove invoice additions from task revenue (`src/app/dashboard/tasks/[id]/page.tsx:1141`; `src/components/charts/MonthlyRevenueChart.tsx:35`).

**Owner decisions still needed:** treatment of October 1–8; deduction day-value divisor and remainder carry; late refunds after payroll payment; historical closer/AI attribution where evidence is missing; recovery treatment for written-off debt. **INFERENCE:** deployed revision, live settings and actual erroneous balances were not established by this code-only audit.
