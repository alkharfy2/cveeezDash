> Recon report (read-only code audit, 2026-10-08). Source model: Gemini. Claims were spot-checked by Claude; treat unchecked items as leads, not facts.

## 1. COLLECTION INVENTORY

*   **`clients`**: `Client` (`types/task.ts:143`). Client directory. Key: `phone`, `totalSpent`, `tier`. Read: Staff/Owner (`firestore.rules:66`). Write: Admin/Moderator/TeamLeader.
*   **`users`**: `User` (`types/user.ts:46`). Staff/client accounts. Key: `role`, `salaryType`. Read: Staff/Owner (`firestore.rules:87`). Write: Admin (Owner can update non-privileged).
*   **`users/{uid}/devices` & `prefs`**: Un-typed. Push tokens/preferences. Read/Write: Owner (`firestore.rules:100`).
*   **`activities`**: Un-typed. Activity log. Read: Staff (`firestore.rules:113`). Write: Staff (Create only).
*   **`tasks`**: `Task` (`types/task.ts:279`). Orders. Key: `status`, `financialPaid`, `services`. Read: Assigned/Owner/Admin (`firestore.rules:172`). Write: Assigned staff (delivery/financials locked to Admin SDK).
*   **`notifications`**: `Notification` (`types/task.ts:267`). Read: Owner/Admin (`firestore.rules:206`). Write: Staff (Create).
*   **`taskComments`**: Un-typed. Task discussion. Read: Staff (`firestore.rules:237`). Write: Staff.
*   **`salaries`**: `MonthlySalary` (`types/financial.ts:98`). Payroll sheets. Read/Write: Admin (`firestore.rules:278`).
*   **`salaries/{id}/auditLog`**: Un-typed. Read/Create: Admin (`firestore.rules:292`).
*   **`payroll_entries`**: `PayrollEntry` (`types/financial.ts:63`). Deductions/bonuses. Read: Admin/Owner (`firestore.rules:302`). Write: Admin.
*   **`invoices`**: `Invoice` (`types/financial.ts:128`). Read/Write: Admin/Moderator/TeamLeader (Owner reads) (`firestore.rules:308`).
*   **`timeEntries`**: `TimeEntry` (`types/user.ts:74`). Time tracking. Read: Staff (`firestore.rules:334`). Write: Staff owner/Admin.
*   **`messageTemplates`**: `MessageTemplate` (`types/task.ts:6`). Canned responses. Read/Write: Admin/Moderator (`firestore.rules:358`).
*   **`campaigns`**: `Campaign` (`types/task.ts:175`). Ad campaigns. Read: Staff (`firestore.rules:386`). Write: Admin.
*   **`instapay_comparisons`**: `InstapayComparisonRecord` (`types/financial.ts:233`). Read/Write: Admin (`firestore.rules:403`).
*   **`sms_payments`**: `SmsPayment` (`types/financial.ts:182`). Read/Update: Admin/Moderator (`firestore.rules:418`). Create: Server only.
*   **`rejections`**: `Rejection` (`types/task.ts:249`). QC failures. Read/Create: Staff (`firestore.rules:434`). Write: Admin.
*   **`daily-reports`**: Un-typed. Read/Update: Admin/TeamLeader (`firestore.rules:456`). Create: Server only.
*   **`leads`**: `Lead` (`types/whatsapp.ts:22`). CRM. Read/Write: Admin/Moderator/TeamLeader (`firestore.rules:479`).
*   **`cv-templates`**: `CvTemplate` (`types/cv.ts:133`). Read: Authenticated (`firestore.rules:500`). Write: Admin/TeamLeader.
*   **`gateway_brands`**: `GatewayBrand` (`types/gateway.ts:21`). Read: PII Readers (`firestore.rules:533`). Write: Server only.
*   **`gateway_sessions`**: `GatewaySession` (`types/gateway.ts:39`). Read: PII Readers (`firestore.rules:541`). Write: Server only.
*   **`gateway_conversations` & `gateway_messages`**: `GatewayConversation`, `GatewayMessage` (`types/gateway.ts:66`). Read: PII Readers. Write: Server only.
*   **`gateway_ai_suggestions`**: `GatewayAiSuggestion` (`types/gateway.ts:71`). Read: PII Readers. Write: Server only.
*   **`gateway_lid_map` & `gateway_campaign_pacer`**: `GatewayLidMapping` (`types/gateway.ts:83`). Server only (`firestore.rules:555`).
*   **`gateway_campaigns`**: `GatewayCampaign` (`types/gateway-campaigns.ts:101`). Read: Admin (`firestore.rules:560`). Write: Server only.
*   **`gateway_quarantine`**: `GatewayQuarantinedMessage` (`types/gateway.ts:94`). Read: Admin (`firestore.rules:573`). Write: Server only.
*   **`whatsapp_conversations`**: `WhatsAppConversation` (`types/whatsapp.ts:61`). Official WA. Read/Write: PII Readers (`firestore.rules:582`).
*   **`whatsapp_messages`**: `WhatsAppMessage` (`types/whatsapp.ts:39`). Official WA. Read/Write: PII Readers (`firestore.rules:598`).
*   **`whatsapp_ai_suggestions`**: Un-typed. Read: PII Readers (`firestore.rules:613`). Write: Server only.
*   **`whatsapp_settings` & `shift_settings`**: Admin write (`firestore.rules:620`). `shift_settings` readable by Authenticated.
*   **`attendance_daily` & `employee_attendance`**: Read: Staff (`firestore.rules:633`). Write: Server only.
*   **`moderator_presence`**: `ModeratorPresence` (`types/moderator-presence.ts:7`). Read: Admin/TeamLeader/Owner (`firestore.rules:648`). Write: Server only.
*   **`alert_throttle` & `shift_alerts`**: Server only / Admin read (`firestore.rules:658`).
*   **`ai_message_ratings`**: Read: Admin/TeamLeader (`firestore.rules:671`). Write: Server only.
*   **`successful_sales_examples` & `negative_examples`**: Read: Admin (`firestore.rules:680`). Write: Server only.
*   **`broadcasts`**: `Broadcast` (`types/whatsapp.ts:182`). Read: Admin/TeamLeader (`firestore.rules:690`). Write: Admin.
*   **`broadcast_optouts`**: `BroadcastOptout` (`types/whatsapp.ts:219`). Read: Admin/Moderator/TeamLeader (`firestore.rules:701`). Write: Server only.
*   **`escalations`**: `Escalation` (`types/whatsapp.ts:237`). Read: PII Readers (`firestore.rules:709`). Update: PII Readers. Create: Server only.
*   **`conversation_scores` & `conversation_score_settings`**: `StoredConversationQuality` (`types/whatsapp.ts:262`). Scores read: Owner/Admin/TeamLeader (`firestore.rules:727`). Settings read: Staff. Write: Admin.
*   **`conversation_quality`**: `ConversationQcResult` (`types/task.ts:236`). Read: Admin/TeamLeader (`firestore.rules:738`). Write: Server only.
*   **`payment_verifications`**: `PaymentVerificationLog` (`types/financial.ts:6`). Read/Update: PII Readers (`firestore.rules:752`). Create: Server only.
*   **`sales_whatsapp_*` & `messenger_*`**: PII Readers read (`firestore.rules:769`). Server/PII writers.
*   **`media_library` & `list_templates`**: Admin/Moderator/TeamLeader read/write (`firestore.rules:811`).
*   **Academy (`academy_*`)**: `types/academy.ts`. Admin/TeamLeader read (`firestore.rules:830`). Server write.
*   **Funnel (`funnel_flows`, `funnel_runtime`)**: `ConversationFunnelState` (`types/whatsapp.ts:133`). Admin read (`firestore.rules:874`). Server write. (Runtime is deny-by-default for clients).
*   **`bridge_nonces`, `attendance_settings`, `sla_violations`, `leave_requests`**: Server only. Deny-by-default fallback (`firestore.rules:889`).
*   **`cv_documents`**: Read: Staff (`firestore.rules:920`). Write: Server only.

## 2. RULES ANALYSIS

**Helper Functions & Role Resolution:**
Roles are checked via `getUserRole()`, which performs a `get(/databases/$(database)/documents/users/$(request.auth.uid))` (`firestore.rules:12`).
**Cost:** *Every* client-side write/read evaluating these rules incurs +1 document read cost because of the inline `get()`.
- `isStaff()`: `role != 'client'`
- `isPiiReader()`: Explicit string match (`admin`, `moderator`, `team_leader`, `moderator_manager`). Purposely excludes `designer_manager` (`firestore.rules:46`).
- `touchesPrivilegedFields()`: Locks `role`, `salary`, `permissions`, etc. from self-edits (`firestore.rules:55`).

**Too Open Rules:**
- `users`: `isStaff()` read allows any team member to see all staff push tokens, device IDs, and salary types (`firestore.rules:87`).
- `shift_settings`, `cv-templates`: `isAuthenticated()` read exposes internal templates and shift timings to logged-in customers (`firestore.rules:500`, `626`).

**Blocking Configurable Permissions:**
Helpers hardcode exact strings (`getUserRole() == 'admin'`). A dynamic permissions model would require massive rewrites of `firestore.rules` because they rely strictly on `role` strings. Relying on a `get()` call scales poorly for granular permissions.

**Deny-By-Default (Client Blocked):**
`funnel_runtime`, `attendance_settings`, `sla_violations`, `leave_requests`, `bridge_nonces` have explicit `allow read, write: if false;` or rely on omission, safely routing entirely through the Admin SDK.

## 3. INDEX ANALYSIS

**Duplicates:**
- `whatsapp_conversations`: `(lastMessageAt ASC, unreadCount ASC)` and `(assignedModerator ASC, lastMessageAt DESC)` duplicate composite prefixes.
- `tasks`: Numerous overlapping index patterns on `moderatorId`, `status`, `createdAt`, `dueDate`.
- `messenger_messages` and `gateway_messages`: Both have `(conversationId ASC, timestamp ASC)` and `DESC` variants which are heavily redundant.

**Missing Indexes (Types suggest queries):**
- `Task` (`types/task.ts:358`): `delayAlertLevel` and `isDelayed` are critical for SLAs but unindexed.
- `WhatsAppConversation` (`types/whatsapp.ts:121`): `leadLevel`, `smartFollowUpCount` are unindexed, forcing client-side sorting.
- `Broadcast` (`types/whatsapp.ts:172`): `targetAudience.type` filtering has no index.

**Expensive Scans:**
- `gateway_messages`: Lacking a `brandId` index means fetching conversations loads cross-brand messages and filters client-side (`firestore.rules:529` notes this is a Phase-1 technical debt).
- `tasks`: `(clientPhone ASC, createdAt DESC)` suggests a highly inefficient text search workaround.
- `whatsapp_conversations`: `tags CONTAINS` + `lastMessageAt DESC` can become expensive on a large chat volume.

## 4. PROPOSED ADDITIONS

### (a) Configurable Permissions
**Shape:** `CustomClaims { roleId: string, version: number, permissions: string[] }` (Stored on Auth Token).
**Rule Sketch:** `allow read: if request.auth.token.permissions.hasAny(['view_tasks']);`
**Write-cost Notes:** 0 reads! The version stamp allows immediate invalidation by bumping a `claimsVersion` on the user doc, tracked by a background Firebase Function to force a token refresh.

### (b) Brands as Data
**Shape:**
```typescript
interface Brand {
  id: string; name: string; color: string;
  channels: { type: 'waha'|'official'|'messenger', externalId: string }[];
  features: { mediaLibrary: boolean, autoReplies: boolean };
  formSchema: Record<string, unknown>;
  allowedUsers: string[];
}
```
**Indexes:** `isActive ASC`
**Rule Sketch:** `match /brands/{id} { allow read: if isStaff(); allow write: if isAdmin(); }`

### (c) Brand Catalogue & Orders
**Shape:**
```typescript
interface Product { id: string, brandId: string, name: string, price: number, variants: string[], maxDiscount: number }
interface Order { id: string, brandId: string, customerId: string, items: { productId: string, qty: number }[], deposit: number, status: 'confirmed'|'shipped'|'returned', history: Audit[], returnReason?: string, channelSource: string, moderatorId: string }
```
**Indexes:** `Product`: `(brandId ASC, price ASC)`. `Order`: `(brandId ASC, status ASC, createdAt DESC)`.
**Rule Sketch:** `match /orders/{id} { allow read: if isPiiReader(); allow write: if false; /* Admin SDK */ }`

### (d) Service-Sale Records
**Shape:**
```typescript
interface ServiceSale { id: string, taskId: string, email: string, plan: string, credentialsCipher: string, screenshotUrl: string }
```
**Security Implications:** Passwords MUST NOT be stored in plain text. Store them encrypted (KMS) or ideally utilize Firebase Auth password reset links so the company never handles plain text credentials.
**Rule Sketch:** Admin SDK only for creation.

### (e) KPI Rollups
**Shape:**
```typescript
interface KpiRollup { id: string; /* YYYY_MM_DD_UID */ date: string; uid: string; activeHours: number; closedTasks: number; conversions: number; }
```
**Write-cost Notes:** Pre-computed by Cron/Triggers. Dashboard reads drop from O(Tasks) to O(Users), massively reducing read bills.

### (f) PR-Outreach Log
**Shape:**
```typescript
interface OutreachEntry { id: string; /* Hash(EntityURI) */ entityName: string; contactedBy: string; platform: string; date: Timestamp; outcome: string; }
```
**Indexes:** `(entityName ASC)` to enforce cross-user de-duplication.

### (g) Audit Log
**Shape:**
```typescript
interface SystemAudit { id: string; action: string; uid: string; targetCollection: string; targetId: string; diff: Record<string, any>; timestamp: Timestamp; }
```
**Rule Sketch:** `allow create: if isStaff(); allow update, delete: if false;` (Append-only).

### (h) Payroll Policy
**Shape:**
```typescript
interface PayrollPolicy { id: string; /* YYYY-MM */ effectiveMonth: string; commissionTiers: CommissionTierBreakdown[]; writeOffCutoff: number; closed: boolean; }
```
**Write-cost:** Minimal. Monthly close state naturally aligns with `MonthlySalary.finalized`.

## 5. RISKS

1. **Denormalization Drift:** `clientName` and `clientPhone` are explicitly copied across `tasks`, `leads`, `invoices`, and `whatsapp_conversations`. If a client profile updates, data immediately splinters across collections.
2. **Overloaded `Task.status`:** Merges workflow state (`in_progress`), QA (`to_review`), and delivery into one field, heavily complicating the delivery-gate logic inside `firestore.rules`.
3. **Array Type Rigidity:** `Task.services` uses localized hardcoded strings (`'سيرة ذاتية (ATS)'`). Moving to a Catalogue model (`productId`) will clash massively with existing historical data parsing.
4. **Conversation Bloat:** `whatsapp_conversations` currently holds support, leads, funnel bots, and random chatter. Segmenting into "Orders" and "Brands" will fight against the tightly coupled unified `WhatsAppConversation` design.
