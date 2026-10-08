> Recon report (read-only code audit, 2026-10-08). Source model: GPT-6.1 via Codex (read-only sandbox). Claims were spot-checked by Claude; treat unchecked items as leads, not facts.

## 1. Inventory

| Files | Responsibility |
|---|---|
| `src/lib/api-auth.ts:80` | Bearer-token verification, user-document lookup, role/activation guards; internal-secret and task-actor exceptions. |
| `src/firebase/auth/use-user.tsx:120` | Live user profile merged with Firebase identity; cached profile fallback. |
| `src/lib/types/user.ts:54`, `src/lib/users.ts:10` | Fixed user schema; shared activation semantics. |
| `src/lib/provision-user.ts:25` | Shared Auth/Firestore provisioner, used by academy activation; admin creation still duplicates provisioning (`src/app/api/academy/admin/activate/route.ts:65`, `src/app/api/admin/create-user/route.ts:77`). |
| `src/app/dashboard/users/page.tsx:543`, `src/app/dashboard/users/[id]/edit/page.tsx:177` | Activation/deletion UI; direct Firestore edits of roles, brand scope, pay and designer settings. |
| `src/components/dashboard/sidebar.tsx:319` | Cosmetic navigation filtering by fixed roles. |
| `firestore.rules:11` | Browser-access authorization through user-document lookups. |
| `src/lib/whatsapp/brand-access.ts:29`, `src/lib/whatsapp/distribution.ts:10` | Brand eligibility and moderator distribution. |
| `src/lib/service-routing.ts:46`, `src/lib/task-assignment.ts:44` | Service ownership and designer recommendations. |
| **WIP:** `src/app/api/dashboard/task-list/route.ts:42`, `src/lib/task-list.ts:73` | New authenticated task-list API and role-based resource scoping. |

**Roles:** seven account roles, fixed in `User.role`; separately, MCP has `admin`/`viewer` (`src/lib/types/user.ts:59`, `src/lib/mcp/oauth.ts:31`). AI transcript roles are separate concepts.

**Count methodology:** matching non-comment lines containing quoted role literals across `src/**/*.ts(x)` and rules, excluding tests/locales; includes declarations, queries and assignments. These are reproducible search counts, **not independent authorization-check counts**: shared guards and named arrays conceal additional checks.

| Role | API lines | TSX lines | Other TS lines | Rules lines | Files |
|---|---:|---:|---:|---:|---:|
| admin | 63 | 115 | 45 | 2 | 127 |
| moderator | 19 | 84 | 49 | 2 | 78 |
| designer | 7 | 62 | 32 | 2 | 44 |
| client | 4 | 18 | 17 | 2 | 21 |
| team_leader | 21 | 62 | 19 | 4 | 66 |
| designer_manager | 1 | 39 | 16 | 2 | 31 |
| moderator_manager | 22 | 57 | 21 | 4 | 66 |

Complete per-file census below; vectors follow the table’s role order. References point to the first matching line. **Working-tree census includes WIP.**

<details>
<summary>Per-file literal counts</summary>

```text
src/app/api/academy/admin/activate/route.ts:10 1,1,0,0,1,0,1
src/app/api/academy/admin/candidates/route.ts:17 1,0,0,0,1,0,1
src/app/api/academy/admin/exam-detail/route.ts:8 1,0,0,0,1,0,1
src/app/api/academy/admin/extract-personas/route.ts:9 1,0,0,0,1,0,1
src/app/api/academy/admin/retake/route.ts:9 1,0,0,0,1,0,1
src/app/api/academy/admin/review/route.ts:9 1,0,0,0,1,0,1
src/app/api/admin/conversations-export/route.ts:57 1,0,0,0,0,0,0
src/app/api/admin/create-user/route.ts:29 2,1,1,1,1,1,1
src/app/api/admin/delete-user/route.ts:15 1,0,0,0,0,0,0
src/app/api/admin/reassign-orphaned/route.ts:32 1,0,0,0,0,0,0
src/app/api/admin/set-user-active/route.ts:22 1,0,0,0,0,0,0
src/app/api/cron/attendance-summary/route.ts:33 0,1,0,0,1,0,1
src/app/api/cron/conversation-qc/route.ts:48 1,1,0,0,1,0,1
src/app/api/dashboard/admin-overview/route.ts:9 1,0,0,0,0,0,0
src/app/api/funnel/ai-edit/route.ts:23 1,0,0,0,0,0,0
src/app/api/funnel/diagnose/route.ts:36 1,0,0,0,0,0,0
src/app/api/funnel/flows/route.ts:31 1,0,0,0,0,0,0
src/app/api/funnel/kill-switch/route.ts:40 1,0,0,0,0,0,0
src/app/api/funnel/reset-test/route.ts:27 1,0,0,0,0,0,0
src/app/api/funnel/test-send/route.ts:86 1,0,0,0,0,0,0
src/app/api/list-templates/seed/route.ts:162 2,0,0,0,0,0,0
src/app/api/list-templates/route.ts:7 1,1,0,0,1,0,1
src/app/api/mcp-admin/mcp/route.ts:22 1,0,0,0,0,0,0
src/app/api/mcp-oauth/authorize/route.ts:99 4,0,0,0,0,0,0
src/app/api/media-library/folders/route.ts:41 1,0,0,0,0,0,0
src/app/api/media-library/upload/route.ts:10 1,1,0,0,1,0,1
src/app/api/media-library/route.ts:10 2,1,0,0,1,0,1
src/app/api/moderator/heartbeat/route.ts:45 0,1,0,0,1,0,1
src/app/api/moderator-ratings/route.ts:20 1,0,0,0,1,0,1
src/app/api/moderators/attendance/override/route.ts:13 1,0,0,0,1,0,1
src/app/api/moderators/attendance/route.ts:23 0,1,0,0,1,0,1
src/app/api/moderators/cockpit/route.ts:14 3,0,0,0,1,0,1
src/app/api/moderators/live/route.ts:20 0,1,0,0,1,0,1
src/app/api/my-earnings/route.ts:33 0,2,3,0,0,0,0
src/app/api/profile-upload/route.ts:23 1,0,0,0,0,0,0
src/app/api/quality/scores/route.ts:12 1,3,0,0,1,0,1
src/app/api/quality/settings/route.ts:19 1,0,0,0,0,0,0
src/app/api/tasks/deliver/route.ts:43 1,0,1,0,0,0,0
src/app/api/tasks/unlink-payment/route.ts:14 1,0,0,0,0,0,0
src/app/api/waha/brands/route.ts:23 1,0,0,0,0,0,0
src/app/api/waha/campaigns/[id]/build/route.ts:20 1,0,0,0,0,0,0
src/app/api/waha/campaigns/[id]/route.ts:22 3,0,0,0,0,0,0
src/app/api/waha/campaigns/preview/route.ts:27 1,0,0,0,0,0,0
src/app/api/waha/campaigns/upload-image/route.ts:28 1,0,0,0,0,0,0
src/app/api/waha/campaigns/route.ts:22 2,0,0,0,0,0,0
src/app/api/waha/server/restart/route.ts:22 1,0,0,0,0,0,0
src/app/api/waha/sessions/pairing/route.ts:11 1,0,0,0,0,0,0
src/app/api/waha/sessions/qr/route.ts:11 1,0,0,0,0,0,0
src/app/api/waha/sessions/reconnect/route.ts:28 1,0,0,0,0,0,0
src/app/api/waha/sessions/refresh-webhook/route.ts:15 1,0,0,0,0,0,0
src/app/api/waha/sessions/route.ts:13 1,0,0,0,0,0,0
src/app/api/whatsapp/conversations/route.ts:9 1,0,0,0,1,0,1
src/app/api/whatsapp/customer-export/route.ts:122 0,0,0,1,0,0,0
src/app/api/whatsapp/experiment-settings/route.ts:22 1,0,0,0,0,0,0
src/app/api/whatsapp/quality-check/route.ts:194 2,0,0,0,0,0,1
src/app/api/whatsapp/send-from-library/route.ts:9 1,1,0,0,1,0,1
src/app/api/whatsapp/task-comment/route.ts:15 0,2,2,2,0,0,0
src/app/api/whatsapp/transcribe-message/route.ts:121 1,0,0,0,0,0,0
src/app/api/whatsapp/webhook/handlers/ai-handler.ts:1925 0,1,0,0,0,0,0
src/app/dashboard/academy/page.tsx:11 1,0,0,0,1,0,1
src/app/dashboard/accounting/page.tsx:117 1,7,10,0,0,1,0
src/app/dashboard/attendance/page.tsx:43 1,2,2,0,2,2,2
src/app/dashboard/campaigns/page.tsx:113 1,0,0,0,0,0,0
src/app/dashboard/clients/page.tsx:144 1,1,1,0,1,1,1
src/app/dashboard/conversations-export/page.tsx:13 3,1,0,0,1,0,1
src/app/dashboard/daily-profits/page.tsx:100 1,2,5,0,0,0,0
src/app/dashboard/designer-capacity/page.tsx:51 0,0,1,0,0,0,0
src/app/dashboard/follow-up/page.tsx:122 1,1,0,0,1,0,1
src/app/dashboard/invoices/page.tsx:63 2,1,0,0,1,1,1
src/app/dashboard/moderator-performance/_components/cockpit-tabs.tsx:31 1,0,0,0,1,0,1
src/app/dashboard/moderator-performance/page.tsx:57 1,1,0,0,0,0,0
src/app/dashboard/moderators-live/page.tsx:10 1,0,0,0,1,0,1
src/app/dashboard/my-tasks/page.tsx:92 0,2,2,0,2,2,2
src/app/dashboard/quality/page.tsx:24 2,3,0,0,1,0,1
src/app/dashboard/receivables/page.tsx:63 1,0,0,0,0,0,0
src/app/dashboard/reports/page.tsx:128 2,2,2,0,2,0,0
src/app/dashboard/settings/funnel/page.tsx:218 1,0,0,0,0,0,0
src/app/dashboard/settings/notifications/page.tsx:269 1,0,0,0,0,0,0
src/app/dashboard/shifts/page.tsx:45 3,1,0,0,0,0,0
src/app/dashboard/sms-payments/page.tsx:157 1,1,0,0,0,0,0
src/app/dashboard/tasks/[id]/_components/DetailsTab.tsx:174 0,0,6,0,0,0,0
src/app/dashboard/tasks/[id]/edit/page.tsx:180 1,1,1,0,0,0,0
src/app/dashboard/tasks/[id]/page.tsx:363 9,6,7,2,6,5,6
src/app/dashboard/tasks/page.tsx:158 2,3,1,0,2,2,2
src/app/dashboard/unverified-payments/page.tsx:120 1,0,0,0,0,0,0
src/app/dashboard/users/[id]/edit/page.tsx:53 2,9,7,3,5,5,6
src/app/dashboard/users/add/page.tsx:34 2,2,2,2,2,2,2
src/app/dashboard/users/page.tsx:82 3,2,2,3,2,2,2
src/app/dashboard/whatsapp/campaigns/page.tsx:280 3,0,0,0,0,0,0
src/app/dashboard/whatsapp/catalog/page.tsx:40 4,0,0,0,0,0,0
src/app/dashboard/whatsapp/experiment/page.tsx:63 4,0,0,0,0,0,0
src/app/dashboard/whatsapp/follow-up-settings/page.tsx:15 1,0,0,0,1,0,1
src/app/dashboard/whatsapp/numbers/page.tsx:56 3,0,0,0,0,0,0
src/app/dashboard/whatsapp/queue/page.tsx:16 1,1,0,0,1,0,1
src/app/dashboard/whatsapp/settings/page.tsx:101 3,0,0,0,0,0,0
src/app/dashboard/whatsapp/page.tsx:20 6,9,0,0,1,0,1
src/app/dashboard/whatsapp-broadcast/page.tsx:47 2,0,0,0,1,1,1
src/app/dashboard/layout.tsx:64 1,1,0,0,1,0,1
src/app/dashboard/page.tsx:73 1,2,2,1,1,1,1
src/components/dashboard/admin-dashboard.tsx:328 1,0,0,0,1,0,0
src/components/dashboard/bottom-navigation.tsx:20 1,1,0,0,1,1,1
src/components/dashboard/designer-dashboard.tsx:277 0,0,1,0,0,0,0
src/components/dashboard/moderator-dashboard.tsx:262 0,1,0,0,0,0,0
src/components/dashboard/sidebar.tsx:62 29,12,3,0,18,9,15
src/components/dashboard/team-leader-dashboard.tsx:66 0,1,1,0,0,1,0
src/components/qc-checklist/qc-checklist-tab.tsx:69 1,1,1,0,1,1,1
src/components/tasks/SmartAssignment.tsx:62 0,2,0,0,0,0,0
src/components/tasks/TaskComments.tsx:67 3,2,2,6,1,1,1
src/components/tasks/TransferTaskDialog.tsx:74 0,0,3,0,0,0,0
src/components/whatsapp/chat-panel.tsx:191 1,0,0,0,1,0,1
src/components/whatsapp/conversation-list.tsx:997 0,1,0,0,0,0,0
src/components/whatsapp/list-message-builder.tsx:60 1,0,0,0,0,0,0
src/components/whatsapp/media-library.tsx:266 1,0,0,0,0,0,0
src/components/whatsapp/transfer-dialog.tsx:52 1,1,0,0,1,0,1
src/contexts/QuickCreateContext.tsx:24 1,1,0,0,1,1,1
src/contexts/translations.ts:626 1,1,1,1,0,0,0
src/firebase/auth/use-user.tsx:138 0,0,0,1,0,0,0
src/hooks/use-qc-checklist.ts:37 1,1,1,0,1,1,1
src/lib/academy/persona-extractor.ts:66 0,2,0,0,0,0,0
src/lib/attendance/employee-checkin.ts:61 2,4,3,0,3,3,3
src/lib/attendance/employee-config.ts:118 0,1,1,0,0,0,0
src/lib/attendance/monthly-deductions.ts:26 0,1,0,0,1,0,1
src/lib/attendance/settings-types.ts:13 1,0,0,0,1,1,1
src/lib/funnel/revision.ts:230 1,0,0,0,0,0,0
src/lib/funnel/unlock-core.ts:697 1,0,0,0,0,0,0
src/lib/mcp/generic-tools.ts:546 3,0,0,0,0,0,0
src/lib/mcp/oauth.ts:31 5,0,0,0,0,0,0
src/lib/mcp/read-tools.ts:68 2,2,2,3,2,2,2
src/lib/mcp/registry.ts:509 1,2,1,2,1,1,1
src/lib/mcp/server.ts:40 4,0,0,0,0,0,0
src/lib/quality/conversation-evidence.ts:17 1,1,0,0,1,0,1
src/lib/quality/review-contract.ts:112 0,1,0,0,0,0,0
src/lib/server/admin-overview.ts:145 0,1,2,0,0,0,0
src/lib/server/moderator-cockpit.ts:202 0,5,5,0,0,0,0
src/lib/server/moderator-stats.ts:176 0,2,0,0,0,0,0
src/lib/server/quality-review-store.ts:28 1,1,1,0,1,1,1
src/lib/server/task-list-store.ts:45 1,1,2,2,1,1,1
src/lib/types/academy.ts:131 0,1,0,0,0,0,0
src/lib/types/financial.ts:108 0,0,0,0,0,1,1
src/lib/types/user.ts:59 1,1,1,1,1,2,2
src/lib/whatsapp/brand-access.ts:13 1,0,0,0,1,0,1
src/lib/whatsapp/distribution.ts:23 0,4,0,0,0,0,0
src/lib/whatsapp/ownership.ts:28 1,0,0,0,1,0,1
src/lib/whatsapp/reassign-orphaned.ts:110 0,1,0,0,0,0,0
src/lib/whatsapp/shift-checkin.ts:184 1,0,0,0,0,0,0
src/lib/whatsapp/team-alerts.ts:489 0,2,1,2,0,0,0
src/lib/activity-logger.ts:50 0,0,0,1,0,0,0
src/lib/admin-utils.ts:33 1,0,0,0,0,0,0
src/lib/ai-holding-reply.ts:139 1,0,0,0,0,0,0
src/lib/api-auth.ts:7 6,2,2,1,2,1,2
src/lib/escalation-service.ts:156 1,2,0,0,0,0,0
src/lib/moderator-alerts.ts:156 0,1,0,0,0,0,0
src/lib/night-sale.ts:459 1,0,0,0,0,0,0
src/lib/notification-prefs.ts:56 1,0,0,0,0,0,0
src/lib/notifications.ts:266 0,1,2,3,0,0,0
src/lib/payment-analyzer.ts:434 1,0,0,0,0,0,0
src/lib/payment-reminders.ts:107 1,1,0,0,0,0,0
src/lib/payroll.ts:248 0,1,2,0,0,0,0
src/lib/push-fcm.ts:22 1,0,0,0,0,0,0
src/lib/service-routing.ts:25 0,4,2,0,0,0,0
src/lib/shift-service.ts:101 0,1,0,0,0,0,0
src/lib/task-assignment.ts:51 0,0,1,0,0,0,0
src/lib/task-list.ts:12 2,1,2,1,2,2,2
firestore.rules:20 2,2,2,2,4,2,4
```

MCP `viewer`: `src/app/api/mcp-oauth/authorize/route.ts:100` = 2; `src/app/api/mcp-viewer/mcp/route.ts:24` = 1; `src/lib/mcp/oauth.ts:31` = 3.

</details>

**Security checks:** API guards, route predicates and rules. Operators are admin/moderator/team_leader/moderator_manager; staff additionally includes designer/designer_manager. Rules expand `isTeamLeader()` to both manager roles (`src/lib/api-auth.ts:7`, `src/lib/api-auth.ts:12`, `firestore.rules:31`). **Cosmetic:** sidebar/page redirects; query filters control retrieval but require matching server/rules enforcement (`src/components/dashboard/sidebar.tsx:319`, `src/app/dashboard/whatsapp/page.tsx:296`).

## 2. Data model

| Store | Fields; writers/readers |
|---|---|
| `users/{uid}` | Identity, role, `isActive`, timestamps, pay, designer expertise/capacity, attendance profile. Admin creation writes; edit page updates; guards and live profile read (`src/app/api/admin/create-user/route.ts:85`, `src/app/dashboard/users/[id]/edit/page.tsx:195`, `src/lib/api-auth.ts:54`, `src/firebase/auth/use-user.tsx:120`). `allowedBrands` exists operationally but is absent from `User` (`src/app/dashboard/users/[id]/edit/page.tsx:139`, `src/lib/types/user.ts:54`). |
| Firebase Auth | Email/password/displayName/phone; creation and activation APIs write (`src/app/api/admin/create-user/route.ts:77`, `src/app/api/admin/set-user-active/route.ts:53`). |
| `admins/{uid}` | Document existence independently grants server admin status in the older guard (`src/lib/admin-utils.ts:29`). |
| `gateway_brands` | Admin-added brands merged with code seeds; API reads/writes (`src/app/api/waha/brands/route.ts:9`, `src/app/api/waha/brands/route.ts:39`). |
| `tasks` | `designerId`, `moderatorId`, services/status/timestamps; creation UI writes, assignment scorer reads (`src/components/tasks/QuickCreateModal.tsx:192`, `src/lib/task-assignment.ts:65`). |
| `rejections` | Designer, rejecting actor, category/reason/status transition/date; rejection helper writes, assignment scorer reads (`src/lib/types/task.ts:216`, `src/lib/rejection-service.ts:47`, `src/lib/task-assignment.ts:83`). |

## 3. Flows

**Identity/authorization**

1. Email/password login checks the user’s activation flag; dashboard profile subsequently streams (`src/app/login/page.tsx:50`, `src/app/login/page.tsx:57`, `src/firebase/auth/use-user.tsx:120`).
2. `apiFetch()` attaches authentication and retries only marked pre-action 401s (`src/lib/api-client.ts:67`, `src/lib/api-client.ts:74`).
3. Guards verify token → read cached user document → reject explicit `isActive:false` → check fixed roles. Cache TTL is 60 seconds (`src/lib/api-auth.ts:40`, `src/lib/api-auth.ts:85`, `src/lib/api-auth.ts:90`).
4. Browser rules independently fetch `users/{uid}.role`; sidebar filtering grants nothing (`firestore.rules:11`, `src/components/dashboard/sidebar.tsx:319`).
5. Task-actor guard admits every operator, otherwise the assigned `designerId`; it does not require the actor’s role to be designer (`src/lib/api-auth.ts:207`, `src/lib/api-auth.ts:215`).
6. **WIP:** `requireAuthenticatedUser()` includes clients; task-list scoping gives designers/client accounts their matching tasks and broad roles all tasks (`src/lib/api-auth.ts:133`, `src/lib/task-list.ts:73`).

**`allowedBrands`**

Admin edit fetches brand choices, exposes checkboxes only for moderators, and writes `[]` for other roles (`src/app/dashboard/users/[id]/edit/page.tsx:87`, `src/app/dashboard/users/[id]/edit/page.tsx:383`, `src/app/dashboard/users/[id]/edit/page.tsx:205`). Empty/missing means all; supervising roles always bypass scope (`src/lib/whatsapp/brand-access.ts:13`, `src/lib/whatsapp/brand-access.ts:33`).

Distribution/escalation filter eligible moderators by brand; omitted brand skips enforcement (`src/lib/whatsapp/distribution.ts:28`, `src/lib/escalation-service.ts:219`). Inbox listeners fetch unscoped channel data, then filter lists and clear prohibited selections (`src/app/dashboard/whatsapp/page.tsx:369`, `src/app/dashboard/whatsapp/page.tsx:677`, `src/app/dashboard/whatsapp/page.tsx:888`, `src/app/dashboard/whatsapp/page.tsx:935`). Import/transcription enforce brand server-side (`src/app/api/waha/import-conversation/route.ts:71`, `src/app/api/whatsapp/transcribe-message/route.ts:112`).

**Deactivation**

UI confirmation → POST `{uid,isActive}` → admin-only/self-deactivation check → user document `{isActive}` → Auth `disabled:!isActive` → refresh-token revocation → conversation reassignment → open-task/pay warnings (`src/app/dashboard/users/page.tsx:543`, `src/app/dashboard/users/page.tsx:581`, `src/app/api/admin/set-user-active/route.ts:22`, `src/app/api/admin/set-user-active/route.ts:38`, `src/app/api/admin/set-user-active/route.ts:49`, `src/app/api/admin/set-user-active/route.ts:53`, `src/app/api/admin/set-user-active/route.ts:83`, `src/app/api/admin/set-user-active/route.ts:107`).

**No who/when/why audit in this flow:** the user write contains only `isActive`; payload has no reason. Auth failure returns HTTP 200 with a warning and exits before reassignment (`src/app/api/admin/set-user-active/route.ts:26`, `src/app/api/admin/set-user-active/route.ts:49`, `src/app/api/admin/set-user-active/route.ts:63`).

**Designers**

Fixed designer role, expertise strings, trainee flag, daily limit and priority weight (`src/lib/types/user.ts:80`). LinkedIn, ten-job-site preparation and landing pages require designers; “وظيفتك علينا” is split; other services default to moderators (`src/lib/service-routing.ts:34`, `src/lib/service-routing.ts:46`). Main creation uses this routing; moderator executors occupy `designerId` (`src/app/dashboard/create-task/page.tsx:894`, `src/components/tasks/SmartAssignment.tsx:62`).

Recommendations score expertise, rejection rate, load, speed and priority; daily limits/new-trainee ATS restrictions block candidates (`src/lib/task-assignment.ts:148`, `src/lib/task-assignment.ts:163`, `src/lib/task-assignment.ts:170`, `src/lib/task-assignment.ts:182`).

## 4. Defects & inaccuracies

| Severity | Evidence and consequence |
|---|---|
| **High: brand isolation bypass** | Rules deliberately omit brand scope; send APIs check operator identity but not caller brand. Hidden threads remain readable, and arbitrary permitted-channel replies remain possible (`firestore.rules:564`, `firestore.rules:591`, `src/app/api/waha/send/route.ts:19`, `src/app/api/waha/send/route.ts:92`, `src/app/api/messenger/send/route.ts:29`, `src/app/api/whatsapp/send/route.ts:58`). |
| **High: incomplete deactivation** | Rules’ authentication helper ignores activation; API token verification omits revocation checking and caches status. **INFERENCE:** an existing valid token can retain access during these windows; Auth failure leaves browser rules especially exposed (`firestore.rules:7`, `src/lib/api-auth.ts:40`, `src/lib/api-auth.ts:85`, `src/app/api/admin/set-user-active/route.ts:63`). |
| **High: self-editable payroll/attendance** | Own-document updates use a denylist missing `customPercentage`, `salaryType`, historical pay fields, `attendanceProfile` and designer controls. Those inputs change commission, tracking/deductions and recommendations (`firestore.rules:85`, `firestore.rules:134`, `src/lib/payroll.ts:352`, `src/lib/attendance/employee-config.ts:119`, `src/lib/attendance/employee-config.ts:127`). |
| **High: deletion remains available** | Admin API deletes user document and Auth identity; rules also allow user deletion. Secret-protected temp repair deletes old records (`src/app/api/admin/delete-user/route.ts:41`, `src/app/api/admin/delete-user/route.ts:46`, `firestore.rules:137`, `src/app/api/admin/fix-temp-users/route.ts:25`, `src/app/api/admin/fix-temp-users/route.ts:79`). |
| **High: alternate admin bypass** | Older admin guard accepts `admins/{uid}` and never checks activation; template-meta mutations use it (`src/lib/admin-utils.ts:29`, `src/lib/admin-utils.ts:75`, `src/app/api/cv-v2/template-meta/route.ts:35`). |
| **Medium: colleague pay exposure** | All staff may read complete user records containing pay/attendance inputs (`firestore.rules:124`, `src/lib/types/user.ts:67`). |
| **Medium: routing inconsistency** | Quick-create always scores designers, unlike main creation. Expertise adds 30 points rather than enforcing category eligibility (`src/components/tasks/QuickCreateModal.tsx:148`, `src/app/dashboard/create-task/page.tsx:414`, `src/lib/task-assignment.ts:148`). |
| **Medium: misleading capacity** | Missing `isActive` means active elsewhere but scorer requires `true`; “todayTasks” mixes creation-today open tasks with completion-today old tasks, not assignments today. Missing delivery dates contribute zero but remain in the speed denominator (`src/lib/users.ts:10`, `src/lib/task-assignment.ts:52`, `src/lib/task-assignment.ts:111`, `src/lib/task-assignment.ts:136`). |

## 5. Coupling

- Changing role strings breaks operator/staff admission, rules helpers, sidebar and role-filtered staffing queries; designer_manager already belongs to rules’ team leadership but not API operators (`src/lib/api-auth.ts:7`, `firestore.rules:31`, `src/components/dashboard/sidebar.tsx:319`, `src/lib/task-assignment.ts:51`).
- Adding brand rules before constrained queries rejects current listeners; include message queries and direct selections in the transition (`firestore.rules:564`, `src/app/dashboard/whatsapp/page.tsx:677`).
- Removing designer-capacity loses its capacity editor, not the scoring dependency; migrate controls into users/settings first (`src/app/dashboard/designer-capacity/page.tsx:149`, `src/lib/task-assignment.ts:103`).
- Routing feeds SLA calculation and both assignment interfaces (`src/lib/sla.ts:2`, `src/components/tasks/SmartAssignment.tsx:69`, `src/components/tasks/QuickCreateModal.tsx:148`).
- **WIP:** task-list server caches query staff by fixed roles and choose designer/client scope by role; include them in migration (`src/lib/server/task-list-store.ts:44`, `src/lib/server/task-list-store.ts:52`).
- Scheduled handoff/escalation/presence/attendance jobs depend on staffing semantics; schedules are in `deploy/vps/cveeez-dash.cron:30`, `:35`, `:51`, `:57`, `:61`. **WIP:** cron diff changes backup commentary, not those schedules.
- Preserve task/rejection indexes while replacing queries; add scope-compatible indexes before rollout (`firestore.indexes.json:163`, `firestore.indexes.json:357`). **WIP:** indexes also add message-delta composites (`firestore.indexes.json:4`).
- MCP is a separate authority boundary; its user-field locks and raw assignment tools must follow migration. Raw conversation assignment omits brand checking (`src/lib/mcp/registry.ts:525`, `src/lib/mcp/write-tools.ts:621`). “Viewer” also receives reply tools (`src/lib/mcp/server.ts:71`).

## 6. Reuse

Extend these helpers:

- `api-auth.ts`: existing guards/retry marker/cache (`src/lib/api-auth.ts:26`, `:49`, `:80`, `:181`).
- `users.ts`: `isActiveUser`, `filterActiveUsers` (`src/lib/users.ts:10`, `:20`).
- `provision-user.ts`: `provisionStaffUser`; remove duplicated creation logic (`src/lib/provision-user.ts:25`).
- `brand-access.ts`: `conversationBrand`, `canAccessBrand` (`src/lib/whatsapp/brand-access.ts:16`, `:29`).
- `service-routing.ts`: `serviceOwner`, `taskNeedsDesigner`, SLA helpers (`src/lib/service-routing.ts:46`, `:57`, `:70`, `:80`).
- `task-assignment.ts`: retain scoring after server-side eligibility (`src/lib/task-assignment.ts:44`).
- `reassign-orphaned.ts`: reuse reassignment, but eligibility currently checks any rostered shift rather than current shift (`src/lib/whatsapp/reassign-orphaned.ts:115`, `:190`).

## 7. Gap vs target — smallest safe migration

**PROPOSAL**, anchored to the current change points:

1. **Close existing bypasses first:** server-only privileged user writes; self-profile allowlist; deny deletion; add active checks to every rules path, including owner exceptions; unify `verifyAdminAuth` with common guards (`firestore.rules:134`, `firestore.rules:137`, `src/lib/admin-utils.ts:56`).
2. **Audit activation:** extend `set-user-active:POST` with required reason, actor/time, immutable before/after event and Auth synchronization status; retry partial failures; invalidate guard cache. Preserve records/tasks/pay history (`src/app/api/admin/set-user-active/route.ts:49`).
3. **Keep user documents authoritative initially.** Add configurable role definitions plus server-materialized effective permission map, explicit brand/channel grants, service-category eligibility and `accessVersion`. Rules already perform a user lookup; avoid runtime role-definition joins (`firestore.rules:11`).
4. **Compatibility:** retain fixed `role` alongside new `roleIds`. Legacy accounts derive capabilities from that role; migrated accounts use capabilities exclusively. Keep legacy API guard signatures while replacing their internals. Never translate a custom role into `admin` merely to pass old checks (`src/lib/api-auth.ts:93`).
5. **Claims versus lookups:** start with document lookup. Optional hybrid claims carry only authorization version/coarse identity; compare against the authoritative document. Claims alone are unsuitable for immediate deactivation/scope reductions. **INFERENCE:** hybrid token refresh/version handling adds operational complexity; it must be validated before adoption.
6. **Enforce resource scope everywhere:** shared server `requireCapability`/conversation-access helper before side effects; constrain every inbox/message query, then deploy corresponding rules and indexes. Replace empty-means-all with explicit wildcard grants; preserve existing access during backfill (`src/lib/whatsapp/brand-access.ts:33`, `firestore.rules:564`).
7. **Separate directory from private profile:** expose minimal staffing fields through a directory/API; restrict private user reads. Convert sidebar/page visibility to capabilities (`firestore.rules:124`, `src/components/dashboard/sidebar.tsx:319`).
8. **Designer categories:** stable category IDs mapped to existing service strings; hard eligibility before scoring; enforce assignment server-side; fix quick-create and migrate capacity settings before removing its page (`src/lib/service-routing.ts:46`, `src/lib/task-assignment.ts:148`, `src/components/tasks/QuickCreateModal.tsx:148`).

Owner decisions still needed: the initial permission matrix, channel-level read versus reply grants, and who may override designer-category eligibility. These are proposed configuration decisions, not verified existing behavior.
