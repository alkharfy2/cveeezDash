> Recon report (read-only code audit, 2026-10-08). Source model: GPT-6.1 via Codex (read-only sandbox). Claims were spot-checked by Claude; treat unchecked items as leads, not facts.

## 1. Inventory

**WIP** below means modified/untracked working-tree code verified against `git status` and tracked-file diffs. **HEAD** citations refer to committed versions; neither establishes what is deployed.

| Files | Responsibility |
|---|---|
| `src/ai/flows/conversation-score.ts:52`; `src/lib/quality/score-model.ts:68` | AI rubric and deterministic weighted totals. |
| **WIP:** `src/lib/quality/conversation-evidence.ts:77`; `review-contract.ts:10`; `review-summary.ts:50`; `review-display.ts:14` | Sender attribution, channel/schema contract, coverage/aggregation, inbox links. |
| **WIP:** `src/lib/server/conversation-review-worker.ts:55`; `quality-review-store.ts:20`; `src/app/api/cron/conversation-qc/route.ts:28` | Transcript loading, review execution, shared listeners, durable scanning/retries. |
| `src/app/api/quality/settings/route.ts:16`; **WIP:** `scores/route.ts:26`; `src/app/dashboard/quality/page.tsx:66` | Admin weights; scoped review API; evidence/coverage UI. |
| `src/lib/academy/exam.ts:23`; `sim.ts:60`; `grading.ts:36`; `thresholds.ts:61`; `src/app/dashboard/academy/page.tsx:73` | Theory examination, simulation progression, grading/calibration, manager console. |
| **WIP:** `src/lib/server/moderator-cockpit.ts:193`; `src/app/dashboard/moderator-performance/page.tsx:143` | Monthly company/comparison/individual cockpit. |
| `src/app/dashboard/moderators-live/page.tsx:36`; `src/app/dashboard/my-performance/page.tsx:44` | Live/attendance tabs versus designer task-performance page. |

Removal-specific inventory appears in §5.

## 2. Data model

| Collections/key fields | Writers → readers |
|---|---|
| **HEAD:** `conversation_scores/{conversationId}`: moderator, criteria, sold, total, weights, version, scoring/activity timestamps | Cron `scoreOne` → quality API. `src/app/api/cron/conversation-qc/route.ts:168` **HEAD**; `src/app/api/quality/scores/route.ts:43` **HEAD**. |
| **WIP:** `conversation_reviews/{channel__conversation__uid}`: attribution, status, evidence IDs, quality/commercial totals, source revision, timestamps | Worker produces documents; cron publishes; review store reads. `src/lib/quality/review-contract.ts:20`; `src/lib/server/conversation-review-worker.ts:68`; `src/app/api/cron/conversation-qc/route.ts:145`; `src/lib/server/quality-review-store.ts:25`. |
| **WIP:** `conversation_review_coverage`: revision, participant IDs, aggregate status; `conversation_review_jobs`: attempts/retry time; `conversation_review_worker/v3`: cursors/lease | Cron transactions; coverage additionally feeds UI. `src/app/api/cron/conversation-qc/route.ts:35,81,97,152`; `src/lib/server/quality-review-store.ts:26`. |
| `conversation_score_settings/config`: five weights, outcome, editor/time | Admin PUT → scorer/store. `src/app/api/quality/settings/route.ts:19,27`; `src/app/api/cron/conversation-qc/route.ts:47`. |
| `conversation_quality`: moderator, six-check `scores`, optional client rating | Legacy quality-check still writes; payroll, ratings API and feedback analytics read/update. `src/app/api/whatsapp/quality-check/route.ts:164`; `src/lib/attendance/monthly-deductions.ts:345`; `src/app/api/moderator-ratings/route.ts:40`; `src/lib/whatsapp/analytics.ts:303`. |
| `academy_users`: credentials, stage/status, promoted UID; `academy_exams`: questions/answers; `academy_sim`: turns/persona/grade | Candidate/admin APIs → candidate/admin APIs. `src/lib/types/academy.ts:12`; `src/app/api/academy/exam/start/route.ts:29`; `sim/start/route.ts:50`; `admin/candidates/route.ts:75`. |
| `academy_personas`, `academy_results`, `academy_coaching`, `academy_exam_session`, `academy_review`, `academy_audit`, `academy_config/thresholds` | Extractor, exam/simulation/review APIs → simulation/admin/calibration readers. `src/lib/academy/persona-extractor.ts:95`; `src/app/api/academy/sim/end/route.ts:102,110,128,203,210`; `admin/review/route.ts:18,72`; `src/lib/academy/thresholds.ts:63`. |
| Cockpit sources: tasks/payments, four conversation collections, users, employee attendance, salaries/payroll entries, daily moderator rollups | Cockpit reads; rollup cron writes `moderator_daily_stats`. `src/lib/server/moderator-cockpit.ts:200`; `src/app/api/cron/moderator-daily-rollup/route.ts:70`. Live uses presence/activity records instead. `src/app/api/moderators/live/route.ts:38,97`. |

## 3. Flows

### Conversation scoring

**Committed v2:** hourly cron selects official WhatsApp threads quiet ≥12 hours within seven days, reads newest 360, then processes ≤60 assigned/non-AI/unscored threads. It loads the **first** 150 messages; fewer than four textual messages/no moderator line receive a permanent skip marker. Attribution is the stored `assignedModerator`, regardless of actual sender. (`src/app/api/cron/conversation-qc/route.ts:32,50,57,122,125,148` **HEAD**.)

The rubric awards 0–20 for discovery, value/objections, closing/follow-up, responsiveness, and policy compliance. Defaults give each criterion weight 1 and sale outcome 0.25:

`100 × [Σ(weight × score/20) + outcomeWeight × sold] / Σweights`.

Sale means owner lock or `completed` tag in HEAD—not verified collection. (`src/ai/flows/conversation-score.ts:61`; `src/lib/quality/score-model.ts:30,68`; cron `route.ts:153` **HEAD**.)

**WIP v3:** scans official, sales, gateway and Messenger; interleaves eight fresh/eight archive documents per channel, queues revisions, processes ≤40 jobs with a four-minute outer budget and transaction lease. This is a rotating inventory sweep, **not random sampling**. (`src/lib/quality/review-contract.ts:10`; cron `route.ts:19,51,78,97,101`.)

It loads up to 5,001 documents to detect truncation; >5,000 messages or >140,000 estimated characters prevent numeric grading. Verified staff senders each receive a separate review; automation/colleagues remain contextual. Unanswered, unattributed, automated, insufficient and failed cases remain nonnumeric. Quotes must match that employee’s message IDs. (`src/lib/server/conversation-review-worker.ts:9,20,63,77`; `src/lib/quality/conversation-evidence.ts:38,84,105,126`.)

Displayed quality excludes sale outcome and renormalizes applicable criteria. Moderator score is the rounded arithmetic mean of scored participations; criterion averages exclude unavailable criteria. Global coverage counts threads once, whereas averages/sold counts count participations. Trend compares the last seven days with the preceding seven, using source activity dates. (`src/lib/quality/score-model.ts:90`; `src/lib/quality/review-summary.ts:27,87,108,118`.)

**Model/cost:** scoring uses rotating Gemini pools; defaults are `gemini-3.6-flash`, then `gemini-flash-latest`, environment-overridable. (`src/ai/flows/conversation-score.ts:100`; `src/ai/genkit.ts:22`; `src/ai/gemini-rotation.ts:81`.) **INFERENCE:** exact EGP/run cannot be established: configured model, billing tier and token usage were not verified. WIP permits one model operation per scorable participant, including retries—not merely 40 calls. Discovery reads ≤64 candidate documents plus staff/settings, queue/transaction reads and potentially thousands of transcript documents per job. (`worker.ts:67,79`; cron `route.ts:48,59,83,117,137`.)

### Academy

Candidates use separate password/HMAC-cookie authentication, not dashboard Firebase identity. (`src/lib/academy/auth.ts:24,51`; `guard.ts:11`.) Stage 1 serves 40 authored questions with shuffled options; server grading requires 80%. (`question-bank.ts:25,27,154`; `exam.ts:23,53`.)

Stage 2 rotates personas, generates AI customer turns, records server-clock latency, grades six dimensions with deterministic hard-fails, produces periodic coaching and unlocks Stage 3. Defaults: ≥20 simulations; last ten average ≥70, ≥50% closes, zero hard-fail conversations. (`src/app/api/academy/sim/start/route.ts:70`; `turn/route.ts:33`; `end/route.ts:80`; `src/lib/academy/thresholds.ts:9`.)

Stage 3 uses a persisted adaptive battery, normally 12–25 conversations; AI recommends, manager decides, then activation provisions a moderator account. (`thresholds.ts:18`; `sim/end/route.ts:174`; `admin/review/route.ts:61`; `admin/activate/route.ts:65`.) Theory references training files; this is not course-completion tracking. (`src/app/academy/welcome/page.tsx:83`.)

### Performance pages

- **Cockpit:** company economics, moderator comparison/drill-down, previous-month comparison; management-only, pay admin-only. **WIP:** four-channel sender-based reply totals. (`src/app/dashboard/moderator-performance/page.tsx:72,143`; `src/app/api/moderators/cockpit/route.ts:14,67`; `src/lib/server/moderator-cockpit.ts:432`.)
- **Live:** presence, page/shift, reconstructed sessions/replies/customers; **WIP:** shared listeners and visible-tab minute polling. Attendance tab adds day/range adherence and overrides. (`src/app/api/moderators/live/route.ts:147`; `src/app/dashboard/moderators-live/live-board.tsx:119`; `attendance-panel.tsx:84,112`.)
- **My-performance:** designer tasks, completion/overdue/on-time/delivery duration and rejections—not moderator KPIs. (`src/app/dashboard/my-performance/page.tsx:46,62,99`.)

## 4. Defects & inaccuracies

| Severity | Evidence and consequence |
|---|---|
| **High: competing quality systems** | “Legacy no longer written” comments are inaccurate: `/api/whatsapp/quality-check` remains callable and appends records, including repeated single-thread checks. Payroll still consumes those records. Chat separately calls the six-point scorer. `src/app/api/whatsapp/quality-check/route.ts:58,164`; `src/lib/attendance/monthly-deductions.ts:345`; `src/components/whatsapp/chat-panel.tsx:1495`. |
| **High: committed selection/attribution bias** | Already-scored newest threads can occupy the 360-document window; older work drops outside seven days. Reopened/skipped threads never reevaluate; first-150 truncation omits later closes; all human replies go to current owner. Cron `route.ts:50,60,122,128,149` **HEAD**. |
| **High: response speed is the wrong KPI** | HEAD excludes waits >6h and uses upper-middle median. WIP quality includes all waits but neither shift clipping nor AI-first exclusion. WIP stats measure successive unanswered bursts, partitioned by day—not first reply only—and “late” means >30 minutes. Cron `route.ts:99` **HEAD**; `conversation-evidence.ts:56`; `moderator-stats.ts:34,263,273,295`. |
| **High: WIP history deletion** | Reevaluation overwrites review documents and deletes previous participants’ reviews; academy retakes delete examination/session documents. Both conflict with preserving historical evidence. Cron `route.ts:147,149`; `src/app/api/academy/admin/retake/route.ts:38`. |
| **Medium: score comparability** | One observable criterion can produce 100; mixed applicable criteria/weights/models are averaged without minimum evidence or uncertainty. Review schema records no actual model/token provenance. `score-model.ts:90`; `review-summary.ts:38`; `review-contract.ts:53`. |
| **Medium: WIP coverage/sales bias** | Missing `lastMessageAt` disappears from ranged inventory; changed role can remove historical participants. Owner lock/tags/positive payment mark every participant “sold,” including helpers. `quality-review-store.ts:21,27`; `review-summary.ts:72`; `conversation-review-worker.ts:48,72`. |
| **Medium: WIP cost amplification** | Any included `updatedAt`/ownership/tag change invalidates reviews; failed jobs retry indefinitely. Even a self/14-day request initially subscribes to 90 days of all-channel inventory/reviews. `review-contract.ts:40`; worker `reviewRetryDelay:31`; cron `route.ts:154`; `scores/route.ts:42`; `quality-review-store.ts:23`. |
| **High: attendance/privacy mismatch** | Live counts openings/AI observation and bridges 30-minute gaps; it does not require a reply within ten minutes. All staff receive colleagues’ detailed activity. `src/lib/moderator-sessions.ts:11,46,78`; `src/app/api/moderators/live/route.ts:153,186`. |
| **Medium: cockpit economics** | Calendar-month/new-thread cohorts, current cumulative task payments, ownership and cross-channel phone dedupe cannot represent 9th-cycle collected-sales/closer attribution reliably. `moderator-cockpit.ts:170,203,256,297,309,411`. |
| **Medium: academy accuracy** | Grader outage becomes a zero-dimensional formative grade; simulation scans cap at 500; thresholds accept any finite number. Hard-fails embed CV prices/policies. `sim/end/route.ts:83,91`; `grading.ts:40`; `thresholds.ts:69`; `hard-fails.ts:22,26`. |

The historical “42/49 scored 3/6” claim is **INFERENCE**, supported only by comments. The current legacy flow already renders transcripts correctly. (`src/ai/flows/conversation-qc.ts:18,44`.)

## 5. Coupling and safe removal

**Classification:** **R** = remove with page; **K** = shared—keep; **D** = dead already. Preserve every collection/document. Shared Firebase/UI/toast/mobile/date/auth utilities stay; their imports are visible in the respective pages/components.

Search **INFERENCE:** no dedicated page API/cron was found for the first six candidates, and no candidate page was dynamically imported. Known inbound navigation must be removed from `src/components/dashboard/sidebar.tsx:94,96,97,107,109,123,135`.

| Candidate | Dependency classification and breakage |
|---|---|
| **designer-capacity** | **R:** page. **K:** `users`, `tasks`, user capacity/expertise fields, assignment engine/SmartAssignment, user editor. Removing fields breaks allocation. Page reads/writes: `src/app/dashboard/designer-capacity/page.tsx:50,58,68,150`; other readers/editor: `src/lib/task-assignment.ts:103,161`; `src/components/tasks/SmartAssignment.tsx:229`; `src/app/dashboard/users/[id]/edit/page.tsx:200`. Rules **K:** `firestore.rules:120,168`; task indexes **K:** `firestore.indexes.json:653`. |
| **reports** | **R:** page and sole report `ExportPDFButton` export. **K:** export module’s task export, Facebook service/API, payroll/cache/date helpers, tasks/users. Other consumers: `src/app/dashboard/tasks/[id]/page.tsx:77`; `accounting/page.tsx:71`; `daily-profits/page.tsx:66`; `sms-payments/page.tsx:53`. API linkage: `src/lib/facebook-ads-service.ts:31`. `daily-reports` is separate—keep rules/index/registry (`firestore.rules:500`; `firestore.indexes.json:371`; `src/lib/mcp/registry.ts:1890`). |
| **templates** | **R:** page, `MessageTemplateCard`/`CreateTemplateDialog`, sole default-template constant after reference cleanup. `src/app/dashboard/templates/page.tsx:19,23,53`; `src/components/dashboard/message-templates.tsx:73,174`. **K:** archived `messageTemplates`/MCP registry/rules (`src/lib/mcp/registry.ts:324`; `firestore.rules:402`). **K:** Meta template API/picker, list-template APIs/builders and scheduled task templates: `src/components/whatsapp/chat-panel.tsx:55`; `template-picker.tsx:98`; `list-message-builder.tsx:109`; `new-conversation-dialog.tsx:155`. **INFERENCE:** no dedicated `messageTemplates` composite index found. |
| **invoices** | **R:** list/detail pages, `InvoicePreview`; invoice-service only **after** removing task action/import. That action currently creates and redirects (`src/app/dashboard/tasks/[id]/page.tsx:76,550,581,1141`). **K:** historical invoices/types/rules and readers: `src/lib/server/admin-overview.ts:154`; `src/components/dashboard/admin-dashboard.tsx:207,748`; `src/components/charts/MonthlyRevenueChart.tsx:28`; `src/lib/mcp/read-tools.ts:781,1192`; `registry.ts:373`; Airtable `schema.ts:142`, `mappers.ts:101`; `firestore.rules:352`. **D:** advertised `/invoices/create` route was not found—INFERENCE (`invoices/page.tsx:192`). |
| **campaigns** | **R:** ad-management page; page-only flat `campaignId+createdAt` index can retire later (`firestore.indexes.json:62`). `isActive+name` index appears unused—**D/INFERENCE** (`:667`; page currently orders all names, `src/app/dashboard/campaigns/page.tsx:118`). **K:** historical campaigns/MCP/rules (`registry.ts:293`; rules `:429`), task attribution/QuickCreate/Airtable (`tasks/[id]/page.tsx:1038`; `QuickCreateModal.tsx:175`; `mappers.ts:58`). **K:** campaign-attribution/write modules and callers: webhook `route.ts:218`, conversations `route.ts:143`, Facebook conversions `route.ts:69,85`. **K:** gateway campaigns, all `/api/waha/campaigns/*`, engine and tick cron; separate working page (`whatsapp/campaigns/page.tsx:287,502`; cron `:38`; rules `:607`). |
| **whatsapp/queue** | **R:** page plus broadcast-page link (`src/app/dashboard/whatsapp-broadcast/page.tsx:809`). **K:** ownership, conversations, lead-scoring/copilot; webhook computes scores and copilot uses them (`ai-handler.ts:1000`; `src/lib/moderator-copilot.ts:162`). Shared status/activity index **K** (`firestore.indexes.json:583`; queue `page.tsx:132`). |
| **follow-up** | **R:** board page, `PipelineBoard`, `LeadCard`, `pipeline-board.ts`; sole consumer chain (`follow-up/page.tsx:30,35`; `PipelineBoard.tsx:4`). **K:** QuickCreate, users, stage derivation, chat, analytics/cockpit/stats (`chat-panel.tsx:52`; `whatsapp/analytics.ts:4`; `moderator-cockpit.ts:25`; `moderator-stats.ts:15`). **K:** smart engine/AI copy/settings/stats/dry-run APIs and hourly cron (`smart-follow-up/route.ts:3`; `follow-up-settings/page.tsx:147,179`; cron `:28`). **D:** old static sender behavior; **K:** remaining `/cron/follow-up` scheduled-message drain (`src/lib/whatsapp/pipeline.ts:60,68`; cron `:23,29`). Archived `leads` remains MCP-readable (`src/lib/mcp/read-tools.ts:831`; rules `:521`). |

Ad-page totals also query flat `campaignId`, while attribution writes nested `campaign`; those sales can be omitted. (`src/app/dashboard/campaigns/page.tsx:157`; `src/lib/whatsapp/campaign-write.ts:98`.)

**Removal order:** detach navigation/task invoice action → remove capacity/reports/templates/ad-page/queue leaves → remove follow-up board → remove invoice pages/service/preview → reference/type checks → consider isolated index retirement. Retain archive readers/rules and operational crons. Keep accounting’s daily-profits dynamic import. (`src/app/dashboard/accounting/page.tsx:73`.) Build safety remains **INFERENCE** until permitted type/build checks run.

## 6. Reuse

Reuse—not duplicate:

- **WIP:** `prepareModeratorEvidence`/`validateReviewEvidence` (`conversation-evidence.ts:77,126`), `computeQualityTotal` (`score-model.ts:90`), `buildQualityResponse` (`review-summary.ts:50`), `SharedQueryCache` (`src/lib/server/shared-query-cache.ts:31`).
- `buildStageOne`/`gradeStageOne` (`exam.ts:23,53`), `buildGrade` (`grading.ts:36`), `classifyExam` (`sim.ts:87`), `redactText` (`redact.ts:41`).
- `aggregateModeratorRangeSmart` (`moderator-stats.ts:539`), `resolveSalaryTypeForMonth` (`employee-config.ts:91`), existing activity logger (`src/lib/activity-logger-admin.ts:9`) and Cairo date helpers (`moderator-cockpit.ts:172`).

## 7. Gap vs target: smallest safe steps

1. **Preserve evidence first:** change cron publication and academy `retake.POST` to immutable attempt/revision history; freeze legacy payroll policy rather than rewriting prior cycles. Change points: cron `route.ts:147`; retake `route.ts:38`; `employee-config.ts:91`.
2. **Trustworthy, cheap quality:** retain complete coverage; grade bounded, reproducible samples per brand/moderator plus complaints/refunds/policy incidents. Add human calibration/appeals, minimum evidence, rubric/model/token provenance, daily budget and bounded retries. Change `evaluateConversationReviews` (`worker.ts:55`) and `conversationReviewRevision` (`review-contract.ts:40`).
3. **One KPI definition:** change `aggregateRaw` response pairing (`moderator-stats.ts:263`) to first eligible human reply, shift-aware, AI-first excluded; distinct customer IDs, explicit closer/assist/AI buckets, collection/refund events. Replace activity-gap inference with dashboard activity plus recent human reply (`moderator-sessions.ts:60`).
4. **Academy → KPI:** extend examination types/APIs with versioned English-word tests, four verified course completions, desktop typing WPM/accuracy and platform quizzes; link existing staff via UID rather than provisioning duplicate candidates (`admin/activate/route.ts:65`). Store immutable results and materialize per-cycle summaries. **INFERENCE:** these four assessment types/KPI integration were not found in audited code.
5. **Permissions/cycles:** replace role sets with configurable permissions/brand access; expose self-rank/team aggregate without colleagues’ details; use 9th-to-9th policy-versioned summaries (`scores/route.ts:29`; cockpit `route.ts:14`; `moderator-cockpit.ts:170`).

Owner decisions still needed: four course identities/evidence, English bank/pass mark, typing language/duration/accuracy threshold, quiz content, quality sampling budget/minimum sample, and calibrated quality’s eventual KPI weight.
