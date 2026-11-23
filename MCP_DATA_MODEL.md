# MCP Data Model — نموذج بيانات خوادم MCP

> **الملف التنفيذي المقابل:** `src/lib/mcp/registry.ts` — كل ما في هذا المستند مطبَّق هناك في الكود.
> **تاريخ الاكتشاف:** 2026-07-23
> **عدد المسارات:** 144 مسار حي (135 مجموعة top-level + 9 مسارات subcollection)، مُمثَّلة بـ **142 مدخلًا** في `MCP_COLLECTIONS` (تحديث Sanad: 2026-11-23).

---

## ١. كيف تم اكتشاف هذا النموذج

لم يُكتب هذا الجدول يدويًا ولا من الذاكرة. تم بناؤه من مسح متعدّد الوكلاء على الكود نفسه في 2026-07-23، من أربعة مصادر مستقلة ثم دمجها وإزالة التكرار:

| المصدر | ماذا أعطى |
|---|---|
| مسح `src/app/api/**` (165 ملف) + الـ helpers في `src/lib/**` التي تستدعيها | أسماء المجموعات الفعلية، الحقول المكتوبة/المقروءة، ونوع العملية (read / write / delete) لكل route |
| مسح `src/lib/types/**` وواجهات TypeScript | الأنواع الدقيقة لكل حقل (`Task`, `WhatsAppConversation`, `MonthlySalary`, `AcademyUser`, …) |
| `firestore.rules` | **القائمة المرجعية** لمن يقرأ ومن يكتب، وأي مجموعة server-only، وأي مجموعة `read: false` |
| `firestore.indexes.json` | كل الفهارس المركّبة الموجودة فعليًا (وأنه **لا يوجد أي فهرس collection-group**) |
| مسح `src/app/**` (بدون api) + `src/components/**` | أشكال الاستعلامات التي يطلقها المتصفّح (Client SDK) |

**ملاحظة على العدّ:** `firestore.rules` لا يحتوي على `match /{document=**}` عام. أي مجموعة بلا block صريح فيه = **ممنوعة تمامًا على Client SDK، ومفتوحة بالكامل على Admin SDK** — أي مفتوحة بالكامل لخادم MCP. لذلك عمود المصدر أدناه يميّز بين `rules` (مؤكَّد من قواعد Firestore) و`code` (مستنتج من الكود وحده).

**مستثنى عمدًا:** `whatsapp_sales_conversations` — خطأ إملائي ميت (اسمها الصحيح `sales_whatsapp_conversations`). تُقرأ في مكان واحد فقط، والمجموعة فارغة دائمًا. لم تُدرَج حتى لا تُنتِج نتائج فارغة مضلِّلة.

**لماذا 142 مدخلًا لـ 144 مسارًا:** مجموعة `notes` الفرعية مشتركة بين ثلاث مجموعات أب (`whatsapp_conversations`, `sales_whatsapp_conversations`, `gateway_conversations`) لأنها تُكتب من helper واحد بمعامل — وأسماء السجل يجب أن تكون فريدة، فأُدرجت مرة واحدة بنمط يغطّي الثلاثة.

**رموز الحساسية:** `PII` بيانات شخصية لعملاء/موظفين · `FIN` مال · `AUTH` بيانات اعتماد/توكنات/مفاتيح إجابات · `INT` تشغيلي داخلي.

**سياسة الكتابة عبر MCP:** `open` = قابلة للكتابة · `locked` = قراءة فقط، لا كتابة ولا حذف من أي أداة · `field-locked` = المجموعة مفتوحة لكن حقول محدّدة ممنوعة إلى الأبد · `NO READ` = محجوبة كليًا عن الخادمين.

---

## ٢. الجدول الكامل — 144 مسارًا

### Core business (13)

| # | Collection | Scope | Purpose | Key fields | Sens. | MCP write policy | Source |
|---|---|---|---|---|---|---|---|
| 1 | `tasks` | top | The hub: every CV/service order | clientName, clientPhone, services[], status, designerId, moderatorId, financial*, paymentStatus, dueDate, conversationId | PII+FIN | **field-locked** (delivery + financial fields) | rules |
| 2 | `deliveryOverrides` | sub — `tasks/{taskId}/deliveryOverrides` | Audit of a manager overriding the payment→delivery gate | by, byName, reason, paid, total, ratio, at | FIN | **locked** | code |
| 3 | `clients` | top | Customer master record | name, phone, email, totalSpent, tier, tags[], campaignId | PII+FIN | open | rules |
| 4 | `leads` | top | Sales pipeline (official channel) | clientName, clientPhone, stage, source, assignedModerator, expectedAmount, followUpCount | PII | open | rules |
| 5 | `sales_leads` | top | Same pipeline, PromptMaster/sales channel | conversationId, clientName, clientPhone, assignedModerator, stage, channel | PII | open | code |
| 6 | `sales` | top | Registered sale → revenue + Meta CAPI Purchase | clientPhone, packageId, originalPrice, finalAmount, discount, paymentStatus, createdBy | PII+FIN | **locked** | code |
| 7 | `rejections` | top | Designer/QC rejection log | taskId, designerId, category, reason, previousStatus, newStatus, createdAt | INT | open | rules |
| 8 | `taskComments` | top | Per-task discussion (2-way WhatsApp) | taskId, userId, userName, text, attachments[], parentId, resolved | INT | open | rules |
| 9 | `taskCommentAlertState` | top | Throttle/digest state for comment alerts | lastSentAt, pending[], updatedAt | INT | **locked** | code |
| 10 | `timeEntries` | top | Designer time tracking (camelCase name) | taskId, userId, startTime, endTime, duration, isRunning | INT | open | rules |
| 11 | `campaigns` | top | CTWA ad-campaign definitions | name, welcomeMessage, whatsappSource, isActive, createdBy | INT | open | rules |
| 12 | `cv-templates` | top (doc `approvals`) | Which CV templates are approved | approved{}, updatedAt, updatedBy | INT | open | rules |
| 13 | `messageTemplates` | top | Canned staff message snippets | title, content, category, variables[], usageCount | INT | open | rules |

### Money / payroll (7)

| # | Collection | Scope | Purpose | Key fields | Sens. | MCP write policy | Source |
|---|---|---|---|---|---|---|---|
| 14 | `sms_payments` | top | Incoming payment SMS/gateway records + matcher state | sender, message, extractedAmount, payerPhone, reference, provider, isMatched, matchStatus, matchedTaskId | PII+FIN | **locked** | rules |
| 15 | `invoices` | top | Issued invoices | invoiceNumber, clientName, items[], subtotal, taxAmount, total, paidAmount, status | PII+FIN | **locked** | rules |
| 16 | `salaries` | top (`{YYYY-MM}`) | Monthly payroll run | advertisingCost, adjustments{}, designerPayouts{}, moderatorPayouts{}, finalized | FIN | **locked** | rules |
| 17 | `auditLog` | sub — `salaries/{monthKey}/auditLog` | Append-only payroll audit | actorUid, actorName, action, targetUid, before, after | FIN | **locked** | rules |
| 18 | `payroll_entries` | top | Advances / penalties / bonuses | userId, monthKey, type, amount, reason, source, waived | FIN | **locked** | rules |
| 19 | `payment_verifications` | top | OCR'd payment-screenshot extractions | conversationId, messageId, imageUrl, clientPhone, extractedAmount, confidence | PII+FIN | **locked** | rules |
| 20 | `instapay_comparisons` | top | InstaPay reconciliation runs (admin-only) | createdAt | FIN | open | rules |

### Identity / auth / staff (13)

| # | Collection | Scope | Purpose | Key fields | Sens. | MCP write policy | Source |
|---|---|---|---|---|---|---|---|
| 21 | `users` | top (`{uid}`) | Staff + client accounts, capabilities, pay config, brand scope and activation/archive state | uid, email, name, role, isActive, phoneNumber, allowedBrands, customPercentage, salaryType, fixedSalary, attendanceProfile, shiftSchedule, presetId, grants, revokes, services, payrollPolicyVersion, payrollPolicyEffectiveFrom, salaryTypeEffectiveFrom, prevSalaryType, prevFixedSalary, managerType, serviceExpertise, isTrainee, maxDailyTasks, priorityWeight, archivedAt, createdAt, lastLoginAt | PII+FIN+AUTH | **field-locked** (full list below) | rules + code |
| 22 | `devices` | sub — `users/{uid}/devices` | FCM push tokens per device | token, platform, userAgent, lastSeenAt | AUTH | open | rules |
| 23 | `prefs` | sub — `users/{uid}/prefs` (doc `notifications`) | Per-user notification prefs | pushEnabled, events{} | INT | open | rules |
| 24 | `moderator_presence` | top (`{uid}`) | Live heartbeat / online state | status, lastHeartbeatAt, currentPage, scheduledShift, activeConversationId | INT | open | rules |
| 25 | `activities` | top | App-wide activity/audit log (+ work-session source) | type, userId, userName, entityType, entityId, createdAt | INT | **locked** | rules |
| 26 | `notifications` | top | In-app bell | userId, title, message, isRead ⚠, link, type, taskId | INT | open | rules |
| 27 | `employee_attendance` | top (`{YMD}_{uid}`) | Daily check-in / absence | uid, ymd, status, late, lateMinutes, source, history[] | PII | **locked** | rules |
| 28 | `attendance_daily` | top (`{YYYY-MM-DD}`) | Precomputed roster snapshot | date, generatedAt, roster[], overrides{} | PII | **locked** | rules |
| 29 | `shift_settings` | top (doc `config`) | Shift hours + escalation config | morning/evening/night{}, timezone, escalationMinutes, adminAlertThreshold | INT | open | rules |
| 30 | `shift_checkins` | top (`{ymd}_{shift}_{uid}`) | Shift check-in prompts/replies | uid, date, shift, status, sentAt | INT | open | code |
| 31 | `shift_alerts` | top (doc `ai_overload`) | AI-overload alert counter | consecutiveCount, lastAlertAt | INT | open | rules |
| 32 | `alert_throttle` | top (`{key}`) | Generic alert de-dup | firedAt ⚠, severity, key | INT | **locked** | rules |
| 33 | `moderator_daily_stats` | top (`{YYYY-MM-DD}`) | Nightly performance rollup | date, generatedAt, mods{}, cells{} | INT | open | code |

### WhatsApp — official channel (12)

| # | Collection | Scope | Purpose | Key fields | Sens. | MCP write policy | Source |
|---|---|---|---|---|---|---|---|
| 34 | `whatsapp_conversations` | top (`{phoneDigits}`) | Main inbox thread state (~60 fields) | clientName, clientPhone, lastMessageAt, unreadCount, status, assignedModerator, tags[], leadLevel, optedOut, serviceWindowExpiresAt | PII | open | rules |
| 35 | `notes` | sub — `whatsapp_conversations/{id}/notes` | Moderator notes on a thread | text, createdBy, createdByName, isPinned, createdAt | PII | open | code |
| 36 | `whatsapp_messages` | top (`{wamid}`) | Every message body | conversationId, from, to, direction, type, content{}, status, sentBy, timestamp | PII | **locked** | rules |
| 37 | `whatsapp_settings` | top (9 fixed docs) | AI / distribution / follow-up / A-B / template config | ai.aiEnabled, ai.autoSendEnabled, distribution.*, ab_experiments.*, smart_follow_up.* | INT | **locked** | rules |
| 38 | `whatsapp_stats` | top (docs `follow_up`, `follow_up_last_run`) | Follow-up counters | peopleReplied, segmentsReplied{}, segmentsSent{}, updatedAt | INT | open | code |
| 39 | `whatsapp_ai_suggestions` | top (`{messageId}`) | AI draft reply per inbound message | conversationId, suggestedReply, intent, confidence, shouldAutoSend, status | PII | open | rules |
| 40 | `whatsapp_feedback` | top | Post-sale CSAT | conversationId, clientPhone, rating, ratingLabel, assignedModerator | PII | open | code |
| 41 | `escalations` | top | AI → human handoff records | conversationId, reason, aiSummary, assignedModerator, clientPhone, status | PII | open | rules |
| 42 | `conversation_quality` | top | QC scoring of a conversation | conversationId, moderatorId, moderatorName, scores{}, createdAt | INT | open | rules |
| 43 | `conversion_events` | top (`{convId}_{stage}`) | Idempotent funnel stage tracker | conversationId, stage, triggerText, at | PII | open | code |
| 44 | `scheduled_messages` | top | Delayed/templated outbound queue | conversationId, to, type, content{}, scheduledAt, status, taskId, triggerStatus | PII | **locked** | code |
| 45 | `pattern_alerts` | top (`{topic}`) | Recurring-topic alert counters | topic, count, createdAt | INT | **locked** | code |

### AI training / quality corpus (5)

| # | Collection | Scope | Purpose | Key fields | Sens. | MCP write policy | Source |
|---|---|---|---|---|---|---|---|
| 46 | `successful_sales_examples` | top | Winning-reply corpus fed to the live sales AI | intent, clientMessage, winningReply, conversationId, salePrice | PII | **locked** | rules |
| 47 | `negative_examples` | top | Anti-example corpus | clientMessage, badReply, reason, createdAt | PII | **locked** | rules |
| 48 | `ai_message_ratings` | top (`{messageId}`) | 👍/👎 on AI replies | conversationId, rating, reason, ratedBy, aiReply, triggerMessage | PII | open | rules |
| 49 | `ai_starred_replies` | top | Starred human replies | conversationId, messageId, clientMessage, moderatorReply, channel, starredAt | PII | open | code |
| 50 | `ai_health_events` | top | LLM provider failures | severity, provider, stage, message (≤500), createdAt ⚠ JS Date | INT | open | code |

### WhatsApp — sales (PromptMaster) channel (4)

| # | Collection | Scope | Purpose | Key fields | Sens. | MCP write policy | Source |
|---|---|---|---|---|---|---|---|
| 51 | `sales_whatsapp_conversations` | top | Sales-channel inbox threads | mirrors #34 + assignedModeratorId, aiPaused | PII | open | rules |
| 52 | `notes` | sub — `sales_whatsapp_conversations/{id}/notes` | Notes (same helper as #35; also used on `gateway_conversations`) | text, createdBy, isPinned, createdAt | PII | open | code |
| 53 | `sales_whatsapp_messages` | top | Sales-channel message bodies | mirrors #36 + channel:'sales' | PII | **locked** | rules |
| 54 | `sales_ai_suggestions` | top | Sales AI drafts | conversationId, suggestedReply, intent, confidence, channel, status | PII | open | rules |

> ~~`whatsapp_sales_conversations`~~ — dead typo, excluded. See §1.

### Messenger channel (5)

| # | Collection | Scope | Purpose | Key fields | Sens. | MCP write policy | Source |
|---|---|---|---|---|---|---|---|
| 55 | `messenger_conversations` | top (`{psid}`) | FB Messenger threads | clientName, clientPhone ⚠ (holds the PSID), clientAvatar, sendpulseContactId, serviceWindowExpiresAt | PII | open | rules |
| 56 | `messenger_messages` | top (`{mid}`) | Messenger message bodies | conversationId, direction, content{}, metadata{psid,pageId,viaSendpulse}, timestamp | PII | **locked** | rules |
| 57 | `messenger_ai_suggestions` | top (`{messageId}`) | AI drafts | conversationId, suggestedReply, intent, confidence, status | PII | open | rules |
| 58 | `messenger_meta` | top (docs `sendpulse`, `poll_state`) | SendPulse bot binding + poll cursor | botId, botName, **accessToken 🔒**, expiresAt, cursor | AUTH | **locked** + redacted field | code |
| 59 | `sendpulse_contacts` | top (`{contactId}`) | SendPulse contact ↔ PSID map | psid, name, profilePic, createdAt | PII | open | code |

### WAHA gateway — unofficial WhatsApp (12)

| # | Collection | Scope | Purpose | Key fields | Sens. | MCP write policy | Source |
|---|---|---|---|---|---|---|---|
| 60 | `gateway_conversations` | top (`{session}__{phone}`) | Gateway inbox threads | transport, brandId, channelNumberId, clientPhone, lastMessageAt, unreadCount, tags[] | PII | open | rules |
| 61 | `gateway_messages` | top (`{dedupKey}`) | Gateway message bodies | conversationId, brandId, providerMessageId, dedupKey, content{}, mediaPending, timestamp | PII | **locked** | rules |
| 62 | `gateway_sessions` | top (`{sessionName}`) | WAHA session registry | name, brandId, label, engine, status, jid, phone, workerId | PII+INT | open | rules |
| 63 | `gateway_brands` | top (`{brandId}`) | Brand definitions + colours | id, label, color, bubbleClass, badgeClass, aiEnabled, officialChannel | INT | open | rules |
| 64 | `gateway_ai_suggestions` | top (`{conversationId}`) | Gateway AI co-pilot drafts | conversationId, brandId, suggestion, intent, confidence | PII | open | rules |
| 65 | `gateway_lid_map` | top (`{lid}`) | LID ↔ phone resolution cache | lid, pn, phone, session, cachedAt | PII+AUTH | **NO READ · locked** | rules |
| 66 | `gateway_quarantine` | top (`{dedupKey}`) | Dead-letter for unresolvable inbound | session, reason, rawFrom, providerMessageId, payload{} | PII | open | rules |
| 67 | `gateway_sync_state` | top (`{sessionName}`) | History-sync cursor | chatIds[], chatIdx, total, done, lastRunAt | INT | **locked** | code |
| 68 | `gateway_send_locks` | top (`{idempotencyKey}`) | Atomic send idempotency (`.create()`) | conversationId, at | INT | **locked** | code |
| 69 | `gateway_media_throttle` | top (`{convId}`) | 1.5 s media-send gap | lastAt | INT | **locked** | code |
| 70 | `gateway_health_alerts` | top | WAHA version/health alerts | event, message, version, at | INT | open | code |
| 71 | `gateway_media_folders` | top | Per-brand media folders | name, brandScope, coverUrl, itemCount, createdBy | INT | open | code |

### Broadcast / campaigns / media (6)

| # | Collection | Scope | Purpose | Key fields | Sens. | MCP write policy | Source |
|---|---|---|---|---|---|---|---|
| 72 | `broadcasts` | top | Template broadcast campaigns (**costs money**) | name, templateName, targetAudience{}, stats{}, estimatedCost, actualCost, status, currentBatch | FIN+PII | **locked** | rules |
| 73 | `broadcast_recipients` | sub — `broadcasts/{id}/broadcast_recipients` | Per-recipient delivery state | clientName, clientPhone, status, messageId, sentAt, errorCode, pricing{} | PII+FIN | **locked** | rules |
| 74 | `broadcast_optouts` | top | Opt-out list — legal/compliance | phone, clientName, optedOutAt, source | PII | **locked** | rules |
| 75 | `media_library` | top | R2-hosted media assets | name, tags[], r2Url, r2Key, mimeType, sizeBytes, brandScope, folderId | INT | open | rules |
| 76 | `list_templates` | top | WhatsApp interactive-list templates | name, header, body, buttonText, trigger, sections[], enabled | INT | open | rules |
| 77 | `list_template_sent_log` | top (`{conversationId}`) | 24 h per-template cooldown | `Record<templateId, {at}>` | INT | **locked** | rules |

### Academy — isolated training platform (12)

| # | Collection | Scope | Purpose | Key fields | Sens. | MCP write policy | Source |
|---|---|---|---|---|---|---|---|
| 78 | `academy_users` | top | Candidate accounts | name, username, **passwordHash 🔒**, status, currentStage, retakeAllowed, examOutcome, promotedUserUid | AUTH+PII | **locked** + redacted field | rules |
| 79 | `academy_sessions` | top | Session tokens | token, userId, expiresAt | AUTH | **NO READ · locked** | rules |
| 80 | `academy_questions` | top | Exam answer key | question, options[], correctIndex | AUTH | **NO READ · locked** | rules |
| 81 | `academy_exams` | top (`{uid}_stage1`) | Stage-1 MCQ attempt | **questions[] 🔒**, answers{}, score, correct, total, passed | AUTH+INT | **locked** + redacted field | rules |
| 82 | `academy_exam_session` | top (`{uid}`) | Stage-3 battery orchestration | status, order[], servedCount, gradedResults[], aiOutcome, aiDetail{} | INT | open | rules |
| 83 | `academy_sim` | top | AI roleplay transcripts | userId, stage, personaId, archetype, status, turns[], grade | INT | open | rules |
| 84 | `academy_personas` | top | Personas mined from real purchased chats | archetype, sourceMode, difficulty, openingMessage, replayTranscript[], redactedTranscript[] | PII+INT | **locked** | rules |
| 85 | `academy_results` | top | Per-stage results | userId, stage, score, passed, gradedBy{} | INT | open | rules |
| 86 | `academy_coaching` | top (`{uid}_{batch}`) | Coaching feedback batches | perDimensionAvg{}, hardFailFrequency, reachedCloseRate, avgLatencyMs, patternNotes[] | INT | open | rules |
| 87 | `academy_review` | top | Human review queue for borderline exams | userId, examSessionId, reason, aiVerdict, resolved, humanVerdict | INT | open | rules |
| 88 | `academy_audit` | top | Append-only admin audit | action, candidateId, by, at, meta{} | INT | **locked** | rules |
| 89 | `academy_config` | top (doc `thresholds`) | Numeric certification thresholds | stage2MinSims, stage2AvgCut, stage3MinBattery, passMean, passMargin | INT | **locked** | rules |

### Infra / misc (2)

| # | Collection | Scope | Purpose | Key fields | Sens. | MCP write policy | Source |
|---|---|---|---|---|---|---|---|
| 90 | `airtable_sync_state` | top (doc `state`) | Airtable reconcile cursors | `Record<collectionKey, ISO string>` | INT | **locked** | code |
| 91 | `daily-reports` | top | Cloud-Function daily/weekly AI reports (only hyphenated name) | type, aiReport, createdAt | INT | open | rules |

### Dashboard v2 (29 new read-only entries)

All rows below are `readable: true`, `write: locked`. Sources are actual writers under `src/`; only existing composite indexes are listed in the registry.

| Collection | Scope / pattern | Purpose | Key fields (writer types) | Sens. | secretFields | defaultOrderBy | Source |
|---|---|---|---|---|---|---|---|
| `orders` | top | Product and service orders, customer details, payment totals and sales attribution. | `brandId`: string; `kind`: 'product'\|'service'; `status`: string; `customer`: { name; phone; whatsapp?; governorate?; city?; address?; landmark? }; `items`: Array<{ catalogItemId?; name; color?; size?; qty; unitPrice; imageUrl? }>?; `service`: { packageName; email; subscriptionImageUrl?; startDate? }?; `subtotal`: number; `total`: number; `deposit`: number; `shippingFee`: number; `discount`: number; `collected`: number; `collectedVerified`: number; `payments`: object[]; `closerUid`: string; `closerName`: string; `assistUids`: string[]; `involvedUids`: string[]; `crossSell`: boolean; `answersSnapshot`: Array<{ label; value }>; `formVersion`: number; `customAnswers`: Record<string, string>?; `createdBy`: string; `createdAt`: Timestamp; `updatedAt`: Timestamp | PII+FIN | — | `createdAt` | src/lib/orders/server/store.ts:157 |
| `items` | sub — `brand_catalog/{brandId}/items` | Per-brand product/service catalog paired with media folders. | `name`: string; `kind`: 'product'\|'service'; `price`: number; `maxDiscount`: number; `colors`: string[]; `sizes`: string[]; `images`: string[]; `active`: boolean; `sortOrder`: number; `createdAt`: Timestamp; `createdBy`: string; `updatedAt`: Timestamp?; `updatedBy`: string?; `archivedAt`: Timestamp? | INT | — | `sortOrder` | src/lib/catalog/unified-catalog.ts:45; src/lib/catalog/migration.ts:77 |
| `brand_forms` | top | Versioned per-brand order questions. | `version`: number; `questions`: Array<{ id; label; type; options?; required }>; `updatedAt`: Timestamp; `updatedBy`: string | INT | — | `updatedAt` | src/lib/orders/server/form-store.ts:23 |
| `inventory` | top | Stock quantities by brand, catalog item, color and size. | `brandId`: string; `itemId`: string; `color`: string; `size`: string; `qty`: number; `updatedAt`: Timestamp; `updatedBy`: string | INT | — | `updatedAt` | src/lib/orders/server/inventory-store.ts:30 |
| `inventory_movements` | top | Stock movement evidence for adjustments and order transitions. | `brandId`: string; `itemId`: string; `color`: string; `size`: string; `delta`: number; `reason`: string; `note`: string?; `orderId`: string?; `by`: string; `at`: Timestamp | INT | — | `at` | src/lib/orders/server/inventory-store.ts:31 |
| `money_events` | top | Idempotent receipt, refund and reversal ledger events. | `id`: string; `evidenceId`: string; `provider`: string; `amount`: number; `currency`: string; `reference`: string \| null; `recordedAt`: Date \| Timestamp; `originalEventId`: string?; `refundId`: string?; `by`: string?; `reversal`: boolean? | FIN | — | `recordedAt` | src/lib/money/server/receipt.ts:35; src/lib/kpi/server/refunds.ts:72 |
| `money_allocations` | top | Ledger event amounts allocated to tasks or orders. | `eventId`: string; `target`: { type: 'task'\|'order'; id: string }; `amount`: number; `allocatedAt`: Date \| Timestamp; `allocatedBy`: string; `reversal`: boolean?; `operationId`: string? | FIN | — | `allocatedAt` | src/lib/money/server/receipt.ts:36 |
| `refunds` | top | Refunds routed to the applicable payroll cycle, with void history. | `targetId`: string; `targetType`: 'task'\|'order'; `amount`: number; `date`: string; `reason`: string; `method`: string; `at`: Timestamp; `by`: string; `cycleKey`: string; `appliesToCycle`: string; `kind`: 'in_cycle'\|'after_payroll'; `closerUid`: string; `voided`: boolean; `moneyEventId`: string; `createdAt`: Timestamp; `voidedAt`: Timestamp? | FIN | — | `createdAt` | src/lib/kpi/server/refunds.ts:70 |
| `payment_evidence` | top | Raw receipt/provider evidence backing ledger events. | `id`: string; `provider`: string; `rawAmount`: number; `currency`: string; `reference`: string \| null; `recordedAt`: Date \| Timestamp; `payload`: unknown (redacted); `by`: string? | PII+FIN | `payload` | `recordedAt` | src/lib/money/server/receipt.ts:34; src/lib/kpi/server/refunds.ts:71 |
| `ledger_reconciliation` | top | Daily comparison of verified task/order collections against ledger allocations. | `date`: string; `mismatches`: object[]; `touched`: number | FIN | — | `date` | src/lib/money/server/reconcile.ts:50 |
| `ledger_health` | top | Daily ledger shadow-write failure counts (document id = Cairo date). | `failures`: number | FIN | — | `failures` | src/lib/money/server/shadow.ts:52 |
| `receivable_closes` | top | Frozen unpaid receivables total at a write-off cutoff. | `writeOffBefore`: Timestamp; `total`: number; `closedAt`: Timestamp; `closedBy`: string | FIN | — | `closedAt` | src/lib/server/receivables-settings.ts:41 |
| `payroll_statements` | top | Approved cycle-based employee payroll statements (document id = cycleKey__uid). | `uid`: string; `cycleKey`: string; `approved`: boolean; `approvedBy`: string; `approvedAt`: Timestamp; `approvedVersionId`: string; `snapshot`: object | FIN+PII | — | `approvedAt` | src/lib/kpi/server/approve-statement.ts:104 |
| `kpi_cycle` | top | Cycle close/reopen state and payroll sale-review revision (document id = YYYY-MM). | `state`: 'open'\|'closing'\|'closed'?; `closingId`: string?; `closingBy`: string?; `closingAt`: Date?; `versionId`: string?; `closedBy`: string?; `closedAt`: Date?; `reopenedBy`: string?; `reopenedAt`: Date?; `reopenReason`: string?; `saleReviewRevision`: number? | FIN | — | `__name__` | src/lib/kpi/server/cycle-store.ts:36; src/lib/kpi/server/sale-reviews.ts:58 |
| `kpi_daily` | top | Computed daily employee and team reply, availability and work-time metrics. | `uid`: string; `ymd`: string; `cycleKey`: string; `firstReplies`: { count; sumSec; buckets }?; `unanswered`: number; `placeholders`: number; `humanMessages`: number?; `customers`: string[]?; `activeMinutes`: number?; `activeIntervals`: Array<{ s; e }>?; `quietMinutes`: number?; `lateStartMinutes`: number?; `byBrand`: object?; `computedAt`: number (millis); `version`: number | FIN+PII | — | `computedAt` | src/lib/kpi/server/processor.ts:278; src/lib/kpi/server/processor.ts:417 |
| `kpi_policy` | top | Versioned KPI scoring dictionaries and their effective cycles. | `effectiveFrom`: string; `dictionary`: object; `reason`: string; `createdBy`: string; `createdAt`: Date | FIN | — | `createdAt` | src/lib/kpi/server/policy-store.ts:33 |
| `kpi_manual` | top | Manual employee inputs for a cycle (document id = cycle__uid). | `baseSalary`: number \| null?; `pmTargetPerDay`: 2 \| 4 \| null?; `approvedLeaveDays`: number \| null?; `quality`: number \| null?; `courses`: number \| null?; `english`: number \| null?; `typing`: number \| null?; `platformTests`: number \| null?; `provenance`: Record<string, { enteredBy; enteredAt }>?; `updatedBy`: string; `updatedAt`: Date \| Timestamp | FIN+PII | — | `updatedAt` | src/lib/kpi/server/manual-writes.ts:21 |
| `kpi_manual_versions` | top | Append-only before/after history of validated manual KPI inputs. | `cycle`: string; `uid`: string; `changes`: Record<string, { before; after }>; `reason`: string?; `by`: string; `at`: Date \| Timestamp | FIN+PII | — | `at` | src/lib/kpi/server/manual-writes.ts:22 |
| `kpi_sale_reviews` | top | Owner decisions and history for flagged sales in employee payroll statements. | `cycleKey`: string; `uid`: string; `kind`: 'task'\|'order'; `id`: string; `decision`: 'include'\|'exclude'; `note`: string; `decidedBy`: string; `decidedAt`: Timestamp; `history`: Array<{ decision; note; decidedBy; decidedAt }> | FIN+PII | — | `decidedAt` | src/lib/kpi/server/sale-reviews.ts:57 |
| `staff_assessments` | top | Append-only employee test/manual assessment attempts used by KPI scoring. | `uid`: string; `type`: 'english'\|'typing'\|'platforms'\|'course'; `cycleKey`: string; `weekKey`: string?; `courseId`: string?; `contentVersion`: string; `score`: number; `accuracy`: number?; `details`: object? (redacted); `source`: 'manual'\|'test'; `attempt`: number; `gradedBy`: string; `gradedAt`: Date \| Timestamp | FIN+PII | `details` | `gradedAt` | src/lib/kpi/server/assessment-store.ts:28 |
| `staff_assessment_heads` | top | Latest assessment attempt number per employee/type/cycle/course stream. | `attempt`: number | FIN+PII | — | `attempt` | src/lib/kpi/server/assessment-store.ts:27 |
| `reply_events` | top | Computed conversation reply episodes with employee attribution and response timing. | `episodeId`: string; `startMs`: number; `firstInboundMs`: number; `clockStartMs`: number; `replyAtMs`: number \| null; `replierUid`: string \| null; `assigneeUid`: string \| null; `waitSec`: number \| null; `unanswered`: boolean; `placeholders`: number; `placeholderUids`: Record<string, number>; `aiReplied`: boolean; `excluded`: string \| null; `collection`: string; `conversationId`: string; `brand`: string; `channel`: string; `ymd`: string; `cycleKey`: string; `metricUid`: string \| null; `uids`: string[]; `computedAt`: number (millis); `version`: number; `superseded`: boolean; `supersededAt`: number \| null | FIN+PII | — | `computedAt` | src/lib/kpi/server/processor.ts:592 |
| `presence_minutes` | top | Deduplicated employee online/idle/inbox minute marks by Cairo day. | `uid`: string; `ymd`: string; `open`: number[]?; `idle`: number[]?; `inbox`: number[]?; `updatedAt`: Timestamp | PII | — | `updatedAt` | src/app/api/moderator/heartbeat/route.ts:218 |
| `leave_requests` | top | Employee leave and attendance appeal requests with manager decisions. | `userId`: string; `requestedBy`: string; `requestedAt`: number (millis); `userName`: string; `role`: string; `kind`: 'leave'\|'appeal'; `fromYmd`: string; `toYmd`: string; `dayCount`: number; `reason`: string; `status`: 'pending'\|'approved'\|'rejected'; `createdAt`: Timestamp; `updatedAt`: Timestamp; `decidedBy`: string?; `decidedByName`: string?; `decidedAt`: Timestamp?; `decisionNote`: string \| null? | PII | — | `createdAt` | src/app/api/attendance/leave/route.ts:84; src/lib/attendance/employee-checkin.ts:415 |
| `shift_swaps` | top | Employee-to-employee shift swap requests and decisions. | `requesterUid`: string; `colleagueUid`: string; `ymd`: string; `requesterShift`: string; `colleagueShift`: string; `status`: 'pending'\|'accepted'\|'declined'\|'cancelled'; `createdAt`: Date; `decidedAt`: Date \| null | PII | — | `createdAt` | src/app/api/attendance/swaps/route.ts:55 |
| `shift_overrides` | top | Accepted swap shift replacement for a day/employee (document id = ymd__uid). | `shift`: string; `sourceSwapId`: string; `createdAt`: Date | PII | — | `createdAt` | src/app/api/attendance/swaps/route.ts:57 |
| `audit_log` | top | Append-only business, profile and payroll action metadata. | `action`: string; `actorUid`: string; `actorName`: string \| null?; `targetCollection`: string?; `targetId`: string?; `reason`: string \| null?; `before`: unknown (redacted); `after`: unknown (redacted); `changes`: unknown (redacted); `at`: Timestamp \| Date | FIN+PII | `before`, `after`, `changes` | `at` | src/lib/audit/audit-log.ts:27; src/lib/access/profile-handler.ts:55 |
| `distribution_state` | top | Per-brand daily moderator assignment counts and last-assigned times. | `ymd`: string; `counts`: Record<string, number>; `lastAssignedAt`: Record<string, number>; `updatedAt`: Timestamp | INT | — | `updatedAt` | src/lib/whatsapp/assign.ts:116 |
| `pr_contacts` | top | Business outreach contacts and agreement requests/approvals. | `entityName`: string; `entityType`: string; `contactPerson`: string?; `phone`: string?; `channel`: string; `contactedAt`: Timestamp; `notes`: string?; `entityKey`: string; `createdBy`: string; `createdByName`: string; `createdAt`: Timestamp; `agreement`: object? (redacted; includes accountData); `agreementHistory`: object[]? (redacted) | PII | `agreement`, `agreementHistory` | `createdAt` | src/lib/pr/server/store.ts:48; src/lib/pr/server/store.ts:168 |

Concrete write locks:

`sanad_job_briefs` contains public posting data only: no customer CV data and no customer purge requirement. Browser SDK access remains denied.

| Collection | Why a direct write is wrong |
|---|---|
| `sanad_job_briefs` | only the brief builder may save public parser output after verbatim checks under the current posting snapshot fence |
| `orders` | order routes validate catalog prices and transitions, update stock with movement rows, record payment evidence in the ledger and append events/audits; direct writes bypass those transactions |
| `items` | catalog mutations validate the brand kind and discount cap and atomically synchronize the media folder identity and archive state; direct writes leave the catalog and folder inconsistent |
| `brand_forms` | saving a form checks the current version and preserves the previous version in a transaction so historical order answers remain interpretable; direct writes discard that version history |
| `inventory` | stock changes validate variants and nonnegative quantities and append an inventory movement in the same transaction; direct writes bypass stock validation and erase movement provenance |
| `inventory_movements` | movement rows are created atomically with validated stock changes; editing or inventing a row corrupts the stock audit without updating inventory |
| `money_events` | receipt and refund writers derive idempotent event identities and coordinate evidence, allocations and refund limits; direct writes fabricate money outside the ledger workflow |
| `money_allocations` | allocations use deterministic identities tied to receipt/link/reversal operations; direct writes double-credit targets or make ledger balances disagree with verified collections |
| `refunds` | refund transactions enforce collected-money limits, route deductions around approved payroll, create evidence/events and restore stock when needed; direct writes bypass these financial safeguards |
| `payment_evidence` | receipt/refund writers preserve idempotent source evidence alongside ledger events; direct writes forge payment proof or sever its association with the money ledger |
| `ledger_reconciliation` | the reconciliation job scans targets and allocations to calculate discrepancies; direct writes can conceal real ledger mismatches without reconciling any money |
| `ledger_health` | the shadow writer atomically increments this counter on evidence/event/allocation failures; editing it hides failed financial writes or invents ledger incidents |
| `receivable_closes` | the close helper calculates unpaid task balances and freezes the first total in a transaction; direct writes replace an accounting close without recalculating its source receivables |
| `payroll_statements` | approval verifies current evidence and cycle state, freezes a version, replaces payroll entries and appends an audit row atomically; direct writes forge an approved salary without those payroll changes |
| `kpi_cycle` | cycle routes fence concurrent KPI writes, freeze employee snapshots and audit close/reopen decisions; direct writes bypass the freeze and evidence revision guards used by payroll approval |
| `kpi_daily` | the KPI processor recomputes these aggregates from attributed replies, shifts and presence; direct writes fabricate performance and paid work time without recalculating source evidence |
| `kpi_policy` | policy creation validates the dictionary, rejects past/closed cycles, requires confirmation for the current cycle and records an audit; direct writes silently change payroll scoring outside that workflow |
| `kpi_manual` | manual saves enforce the cycle fence and moderator identity and append field provenance, an immutable version and an audit in one transaction; direct writes alter payroll inputs without attribution |
| `kpi_manual_versions` | these versions are appended atomically with manual input/provenance updates; changing them erases who changed the evidence used to calculate employee pay |
| `kpi_sale_reviews` | owner review checks flagged sale evidence and unapproved statements and increments the cycle revision atomically; direct writes change commission eligibility without invalidating stale payroll previews |
| `staff_assessments` | assessment writes validate scores and cycle state, advance a transaction-protected attempt head and append an audit; direct writes forge grades or break attempt ordering used by payroll scoring |
| `staff_assessment_heads` | the assessment transaction advances this head together with an immutable attempt; direct writes cause duplicate or skipped attempt numbers and change which assessment payroll selects |
| `reply_events` | the processor derives episodes from message and assignment timelines and recomputes affected daily aggregates; direct writes forge reply attribution or timing without updating downstream KPI/payroll evidence |
| `presence_minutes` | the authenticated heartbeat validates gaps and unions minute marks to deduplicate tabs; direct writes fabricate availability evidence used by work-time and payroll calculations |
| `leave_requests` | leave decisions reject self-approval and atomically update the affected attendance days and deduction exemptions; direct writes mark a request approved without applying its attendance/payroll effects |
| `shift_swaps` | the swap route validates both schedules and decision authority, creates paired overrides and notifications atomically, and invalidates roster/payroll caches; direct writes bypass consent and scheduling effects |
| `shift_overrides` | paired overrides are created only by the accepted-swap transaction and require roster, attendance and payroll cache invalidation; direct writes silently alter shifts without an accepted swap |
| `audit_log` | dashboard mutations append these rows as evidence of who changed sensitive business records; direct writes forge or erase the audit trail without performing the recorded operation |
| `distribution_state` | AUTO assignment increments fairness counters in the same transaction as conversation ownership; direct writes reset or bias the rotation without making the corresponding assignments |
| `pr_contacts` | PR routes serialize entity ownership, check duplicate approved agreements, enforce approval capabilities and append audits; direct writes bypass agreement approval and can assign an entity to conflicting owners |

Read redaction: `ALWAYS_STRIP` in `serialize.ts` only checks top-level field names. `audit_log.before`, `after`, `changes`, `payment_evidence.payload`, `staff_assessments.details`, and both `pr_contacts.agreement` / `agreementHistory` are therefore hidden as complete containers. The latter can hold free-form `accountData`. `docToJson` replaces each with `[redacted]`; `generic-tools.ts` also rejects filters, ordering and projections on these fields or their descendants, including count queries. Payroll snapshots contain the server-computed statement shape, rather than arbitrary user/provider documents.

`brand_catalog` has no parent-document writer in `src/`: all catalog writes target `brand_catalog/{brandId}/items/{itemId}`. Only the `items` subcollection is exposed; no top-level `items` entry is registered. `kpi_manual_versions` is a real top-level collection, written by `manual-writes.ts:22`.

`kpi_cycle` can be created by a sale review with only `saleReviewRevision` (sale-reviews.ts:58), while close/reopen paths write different state/timestamp fields. Its default is Firestore document name (`__name__`), which exists on every row, to avoid silently dropping revision-only rows.

Payroll v4 is explicit per-user opt-in: `usesPolicy4` (`src/lib/kpi/policy.ts:3`) requires `payrollPolicyVersion === 4` and an effective cycle at least `2026-10`. `cycleBounds` (`src/lib/kpi/cycle.ts:21`) starts the inaugural cycle on **2026-10-01**, including October 1–8, and ends it on November 9. **2026-10-09** is `ATTENDANCE_RULES_V4_FROM` (`src/lib/attendance/deductions.ts:27`), not the cycle start. `get_salary_month` retains its monthly logic and points callers to `payroll_statements` / `kpi_cycle` through the generic read tools.

### Sanad (11 read-only entries)

All rows below are `readable: true`, `write: locked`. Browser SDK access stays closed: `firestore.rules` has no Sanad collection matches. Budget `reservations` subcollections are deliberately excluded.

| Collection | Scope / pattern | Purpose | Key fields (writer types) | Sens. | secretFields | defaultOrderBy | Source |
|---|---|---|---|---|---|---|---|
| `sanad_budget` | top | Per-API billing-period spend and reservation ledger; reservation subcollections are not exposed. | `reserved`: number; `spent`: number; `freeUsed`: number; `total`: number; `freePool`: number; `updatedAt`: Date | INT | — | `updatedAt` | src/lib/sanad/budget/ledger.ts |
| `sanad_alerts` | top | Budget threshold crossings keyed by API, billing period and threshold. | `api`: 'llm'\|'jsearch'\|'serpapi'\|'apify'; `period`: string; `threshold`: number; `usedShare`: number; `at`: Date | INT | — | `at` | src/lib/sanad/budget/ledger.ts |
| `sanad_config` | top | Runtime kill switch and explicit permission to leave dry-run mode (document runtime). | `killed`: boolean?; `dryRun`: boolean? | INT | — | `__name__` | src/lib/sanad/config.ts |
| `sanad_job_briefs` | top | Public job brief cache; no customer CV data. | `postingId`: string; `textHash`: string; `briefVersion`: string; `parseVersion`: string or null; `language`: string; `title`: string; `employerName`: string or null; `confidential`: boolean; `roleIds`: string[]; `track`: string or null; `subjectInstruction`: string or null; `requestedFields`: array; `keywords`: map; `parseOk`: boolean; `flags`: string[]; `updatedAtMs`: number | INT | — | `updatedAtMs` | src/lib/sanad/cv/job-brief.ts |
| `sanad_postings` | top | Latest judged job posting per source and source job id, attached to a canonical vacancy. | `source`: string; `sourceJobId`: string; `title`: string; `roleId`: string \| null; `track`: string \| null; `seniority`: string; `titleSeniority`: string; `governorate`: string \| null; `metro`: string \| null; `nonEgypt`: boolean; `placeConflict`: boolean; `employerName`: string \| null; `employerNameKey`: string \| null; `employerId`: string \| null; `confidential`: boolean; `publisher`: string \| null; `applyUrl`: string \| null; `applyEmail`: string \| null; `applyContext`: 'positive'\|'negative'\|'none'; `deobfuscated`: string[]; `sameDomainJobPage`: boolean; `flags`: string[]; `disposition`: 'email_auto'\|'email_needs_approval'\|'kit'\|'drop'\|'hold'; `channel`: 'email'\|'site'\|null; `reasons`: string[]; `ageLabel`: string \| null; `observedAtMs`: number; `earliestMs`: number \| null; `latestMs`: number \| null; `judgedEarliestMs`: number \| null; `lastSeenMs`: number; `vacancyId`: string \| null; `vacancyBase`: string \| null; `ambiguousIdentity`: boolean; `createdAt`: Date?; `updatedAt`: Date | INT | — | `lastSeenMs` | src/lib/sanad/jobs/store.ts |
| `sanad_employers` | top | Canonical employer names, website authority and provisional apply-domain identities. | `names`: string[]; `domains`: string[]; `applyDomains`: string[]; `provisional`: boolean; `mergedInto`: string?; `createdAt`: Date; `updatedAt`: Date | INT | — | `updatedAt` | src/lib/sanad/jobs/store.ts |
| `sanad_employer_alias` | top | Encoded website-domain, normalized-name and apply-domain aliases pointing to canonical employers. | `employerId`: string; `at`: Date | INT | — | `at` | src/lib/sanad/jobs/store.ts |
| `sanad_vacancy_rounds` | top | Current recruitment-round pointer per employer, role, place and title seniority. | `round`: number; `vacancyId`: string \| null; `lastSeenMs`: number; `updatedAt`: Date | INT | — | `lastSeenMs` | src/lib/sanad/jobs/store.ts |
| `sanad_vacancies` | top | Canonical vacancies whose freshness, channels and eligibility are rebuilt from current posting members. | `employerId`: string; `roleId`: string \| null; `track`: string \| null; `title`: string; `governorate`: string \| null; `metro`: string \| null; `titleSeniority`: string; `seniority`: string; `publishers`: string[]; `members`: Record<string, { disposition: string; channel: 'email'\|'site'\|null; earliestMs: number\|null; lastSeenMs: number; ambiguous: boolean }>; `memberCount`: number; `earliestMs`: number \| null; `lastSeenMs`: number; `dispositions`: string[]; `eligible`: boolean; `eligibleEmail`: boolean; `eligibleKit`: boolean; `ambiguousIdentity`: boolean; `base`: string; `round`: number; `createdAt`: Date?; `updatedAt`: Date | INT | — | `updatedAt` | src/lib/sanad/jobs/store.ts |
| `sanad_searches` | top | Per-day search cache with fenced leases to prevent duplicate paid requests and stale writes. | `state`: 'leased'\|'complete'\|'partial'\|'failed'; `fence`: number; `leaseOwner`: string; `leaseUntilMs`: number \| null; `postingIds`: string[]?; `requests`: number?; `error`: string \| null?; `finishedAt`: Date?; `updatedAt`: Date | INT | — | `updatedAt` | src/lib/sanad/jobs/store.ts |
| `sanad_files` | top | Private customer file metadata and revocation/purge state; blobs remain in private object storage. | `kind`: 'cv'\|'voice'\|'image'\|'pdf'\|'kit'; `subjectKey`: string; `status`: 'pending'\|'active'\|'revoked'\|'purging'\|'purged'; `objectKey`: string?; `contentType`: string?; `bytes`: number?; `sha256`: string?; `createdAt`: Date?; `revokedAt`: Date?; `revokeReason`: string?; `purgedAt`: Date? | PII | — | `__name__` | src/lib/sanad/storage/files.ts |
| `sanad_file_subjects` | top (`{subjectKey}`) | Subject revocation barrier checked before file creation and activation. | `revoked`: boolean; `revokedAt`: Date; `reason`: string | PII | — | `revokedAt` | src/lib/sanad/storage/files.ts |

Concrete write locks:

| Collection | Why a direct write is wrong |
|---|---|
| `sanad_budget` | budget reservations and settlements run in transactions with single-use reservation records; direct writes bypass spend caps and can release money reserved by another attempt |
| `sanad_alerts` | threshold alerts are recorded in the budget reservation transaction; editing them hides or fabricates evidence of spend-cap crossings |
| `sanad_config` | runtime config holds the kill switch and the dry-run gate; direct writes can re-enable processing or permit real sends without the runtime safeguards |
| `sanad_postings` | the collector re-judges postings and atomically updates employer identity, recruitment rounds and vacancy members under a search fence; direct writes bypass eligibility checks and corrupt supply aggregates |
| `sanad_employers` | employer resolution reconciles website and name evidence with alias updates inside a transaction; direct writes can merge unrelated employers or treat an agency inbox as hiring authority |
| `sanad_employer_alias` | aliases are maintained with employer resolution in the same transaction; direct writes redirect postings to the wrong employer without checking conflicting identity evidence |
| `sanad_vacancy_rounds` | the collector advances recruitment rounds only after the sighting-gap check and never moves pointers backwards; direct writes can reopen stale vacancies or split current recruitment rounds |
| `sanad_vacancies` | vacancy aggregates are rebuilt from current posting members in the collector transaction, including detachments; direct writes fabricate fresh eligible supply without valid source postings |
| `sanad_searches` | search claims and completion check the lease state and fencing counter in transactions; direct writes can let stale collectors overwrite postings or repeat paid searches already cached for the day |
| `sanad_files` | file metadata gates customer access on every signed-link request and coordinates upload, revocation and purge with private storage; direct writes can reactivate revoked files or point a valid link at another blob |
| `sanad_file_subjects` | subject barriers prevent in-flight uploads from activating after revocation; direct writes can reopen access to a revoked subject |

`sanad_config` has no common stored timestamp. Purging a `sanad_files` document replaces it with kind, subject, status and purge time, removing `createdAt` and blob metadata. Both collections therefore default to Firestore document name (`__name__`), which exists on every document. Other defaults name fields written by the corresponding ledger or collector.

**الإجمالي: 132 مسارًا / 130 مدخلًا** — 80 مدخلًا مقفولًا للكتابة، 2 field-locked، 3 محجوبة عن القراءة تمامًا. العدّ مبني على السجل التنفيذي الحالي؛ `notes` يمثل ثلاثة مسارات.

---

## ٣. 🔒 لماذا هذه المجموعات مقفولة للكتابة

القفل ليس تحفّظًا نظريًا. كل سطر هنا يذكر **الضرر الحقيقي** الذي يقع لو كتب فيها نموذج لغوي بالخطأ — أو بأمرٍ مدسوس في رسالة عميل (prompt injection).

### أ. مال وأجور

| Collection | ماذا يحدث فعليًا لو كُتب فيها |
|---|---|
| `salaries` | هذا ما يُدفع للناس. رقم خاطئ واحد = موظف حقيقي يستلم أقل أو أكثر. وتبديل `finalized` يفتح أو يجمّد شهرًا من خلف ظهر المحاسب. |
| `payroll_entries` | كل صف يحرّك مالًا فعليًا (سلفة/جزاء/مكافأة)، وتبديل `waived` يلغي جزاء غياب طبّقه الكرون بالفعل. |
| `salaries/{id}/auditLog` | `firestore.rules` تمنع update و delete عمدًا — هو السجل الجنائي الوحيد لتعديلات الأجور؛ تعديله يمحو الأثر. |
| `sms_payments` | هذه هي الأدلة على أن المال وصل. تعديل مبلغ أو حالة مطابقة إمّا يحسب الدفعة مرتين أو يعلّم مهمة غير مدفوعة كمدفوعة. المسار الصحيح `/api/tasks/link-payment` (فيه معاملة تضمن التفرّد). |
| `invoices` | الفاتورة مستند أُرسل للعميل بالفعل وحُسب في الإيراد؛ تغيير الإجمالي أو الترقيم يكسر المطابقة ويُنتج فاتورتين بنفس الرقم. |
| `sales` | صف البيع = إيراد **و** حدث Purchase على Meta Conversions API (`event_id = sale_<id>`). اختلاق أو تعديل صف يفسد الأجور ونموذج الإسناد الإعلاني وتحسين إعلانات فيسبوك بمال غير حقيقي. |
| `payment_verifications` | إيصالات مقروءة آليًا تُستخدم لاعتماد الدفع؛ تعديل المبلغ المستخرَج يمرّر طلبًا غير مدفوع عبر التحقق. |
| `tasks/{id}/deliveryOverrides` | السجل الوحيد لمن تجاوز بوابة "لا تسليم بلا دفع". تعديله يمحو من تحمّل المسؤولية. |

### ب. رسائل تُرسل لعملاء حقيقيين (وتكلّف مالًا)

| Collection | ماذا يحدث فعليًا |
|---|---|
| `broadcast_optouts` | حذف صف opt-out **يعيد إرسال تسويق لشخص ألغى اشتراكه قانونيًا** — مخالفة امتثال، لا مجرّد خطأ بيانات. |
| `broadcasts` | ضبط `status` على `sending` أو تصفير `currentBatch` **يصرف مالًا حقيقيًا** (~3.18 ج.م/رسالة) ويعيد قصف آلاف العملاء. |
| `broadcasts/{id}/broadcast_recipients` | إعادة مستلم إلى `pending` تجعل الباتش يراسله ثانيةً — رسالة تسويقية مدفوعة مكرّرة لعميل حقيقي. |
| `scheduled_messages` | إرجاع صف من `cancelled` إلى `pending`، أو تقديم `scheduledAt`، يجعل الكرون **يرسل قالب واتساب فعليًا** لعميل حقيقي بلا موافقة أحد. |
| `whatsapp_settings` | `aiEnabled` / `autoSendEnabled` يتحكّمان في **الإرسال الذاتي للعملاء**؛ وقواطع A/B تحكم تجربة حيّة. تبديلها يجعل البوت يبدأ (أو يتوقّف عن) مراسلة عملاء حقيقيين بلا إنسان في الحلقة. |
| `list_template_sent_log` | هو مؤقّت التبريد 24 ساعة؛ مسحه يعيد إرسال نفس القائمة التفاعلية لعميل استلمها للتوّ. |

### ج. نسخ محادثات لا تُعدَّل (transcripts)

`whatsapp_messages` · `sales_whatsapp_messages` · `gateway_messages` · `messenger_messages`

هذه هي النصوص الحرفية لمحادثات عملاء حقيقيين. `firestore.rules` تمنع update/delete عليها عمدًا. الكتابة فيها = **تزوير ما قاله عميل أو مشرف** — وهي نفس الأدلة المستخدمة في مراجعات الجودة والنزاعات. بالإضافة إلى ذلك، `gateway_messages.mediaPending` هو طابور عمل كرون إعادة تحميل الوسائط: العبث به إمّا يُفقد المرفقات أو يجعل الكرون يدور بلا نهاية.

### د. سجلّات تدقيق append-only

`activities` (rules تمنع update) · `academy_audit` · `salaries/{id}/auditLog` · `tasks/{id}/deliveryOverrides`

`activities` تحديدًا ليست سجلًا خاملًا: لوحات **moderators-live** و**الحضور** تحسب ساعات عمل حقيقية منها، فإدراج أو تعديل صفوف **يختلق ساعات يُحاسَب عليها موظف**.

### هـ. الحضور والانصراف

| Collection | ماذا يحدث فعليًا |
|---|---|
| `employee_attendance` | الحضور يغذّي جزاء تلقائي 200 ج.م/يوم في الأجور؛ تعليم شخص حاضرًا أو غائبًا هنا **يغيّر راتبه مباشرة**. التصحيحات مكانها واجهة الـ override. |
| `attendance_daily` | لقطة مشتقّة تثق بها لوحة الحضور؛ كتابتها يدويًا تفصلها عن `employee_attendance` وتُخفي غيابات حقيقية عن المديرين. |

### و. كوربوس تدريب الذكاء الاصطناعي (سطح prompt injection)

`successful_sales_examples` · `negative_examples` · `academy_personas`

نص هذه المجموعات **يُحقن حرفيًا في prompt الذكاء الاصطناعي الذي يكلّم عملاء يدفعون**. مثال رديء أو بسعر خاطئ يُفسد بصمت كل محادثة بيع لاحقة. و`academy_personas` هي مادة الامتحان التي يُقيَّم عليها كل مرشّح — تعديلها يغيّر صعوبة وعدالة الشهادة (وهي تحوي نصوص عملاء حقيقيين).

### ز. الأكاديمية والشهادات

| Collection | ماذا يحدث فعليًا |
|---|---|
| `academy_users` | هذه الصفوف تقرّر من ينجح ومن يُرقّى لحساب موظف حقيقي؛ تعديل `status` أو `currentStage` أو `passwordHash` = تزوير درجة أو استيلاء على حساب. |
| `academy_exams` | الكتابة فيها تغيّر درجة امتحان أو تسرّب مفتاح الإجابات المضمّن فيها. |
| `academy_config` | أرقام تقرّر **من ينجح في الشهادة ومن يُوظَّف**؛ تغييرها يسري فورًا بلا نشر وبلا مراجعة. |
| `academy_audit` | append-only — السجل الوحيد لمن رقّى مرشّحًا أو قلب نتيجة رسوب. |

### ح. حالة بنية تحتية (idempotency / throttle / cursors)

| Collection | ماذا يحدث فعليًا |
|---|---|
| `gateway_send_locks` | حذف قفل ⇒ **نفس الرسالة تُرسل للعميل مرتين**. |
| `gateway_media_throttle` | هذا الفاصل 1.5 ث هو ما يمنع البوابة غير الرسمية من قصف الوسائط و**حظر رقم الواتساب الشخصي للمشرف**. |
| `gateway_sync_state` | تصفير المؤشّر يُعيد استيراد مئات المحادثات — صفوف مكرّرة في الإنبوكس وانفجار في تكلفة قراءات/كتابات Firestore على مشروع سبق أن اصطدم بحد الحصة. |
| `airtable_sync_state` | إرجاع المؤشّر يجعل كرون Airtable يعيد دفع التاريخ كاملًا — سجلات مكرّرة وفاتورة قراءات كبيرة. |
| `list_template_sent_log` · `pattern_alerts` · `taskCommentAlertState` · `alert_throttle` | كلها حالة de-dup/throttle؛ مسحها يُطلق دفعة تنبيهات واتساب فورية للمديرين لأشياء عولجت بالفعل. `alert_throttle` أخطر: `firedAt` بنوعين مختلفين، وكتابة النوع الخاطئ **تُعطِّل** `moderator-alerts` لأنه يستدعي `.toMillis()` بلا حماية. |
| `messenger_meta` | يخزّن بيانات اعتماد SendPulse الحيّة ومؤشّر الاستيراد؛ الكتابة فوقهما تكسر قناة Messenger أو تعيد تشغيل كل الرسائل التاريخية. |

---

## ٤. 🚫 المجموعات المحجوبة عن القراءة + الحقول المحجوبة

### ثلاث مجموعات لا يقرأها أي خادم (لا admin ولا viewer)

| Collection | لماذا |
|---|---|
| `gateway_lid_map` | `firestore.rules` تضع **read: false و write: false** معًا. هذا جدول كشف هوية خام: معرّف واتساب مخفي (`@lid`) ← رقم الهاتف الحقيقي. صاحب الكود قرّر ألّا يراه أحد، ولا حتى الأدمن. |
| `academy_sessions` | **read: false و write: false**. توكنات جلسات حيّة — قراءة واحد منها تكفي لانتحال شخصية مرشّح. |
| `academy_questions` | **read: false و write: false**. مفتاح إجابات الامتحان؛ أي تسريب يجعل الشهادة كلها بلا معنى. |

`assertReadable()` يرمي خطأ صريحًا لهذه الثلاث، ولا توجد أداة على أي من الخادمين تستطيع تجاوزه.

### مخازن OAuth محجوبة عن MCP بحكم التصميم

`mcp_oauth_clients` · `mcp_oauth_codes` · `mcp_oauth_tokens` — مخزن بيانات اعتماد خادم MCP نفسه. لا قراءة ولا كتابة: خادم MCP يجب ألّا يستطيع قراءة أو إصدار توكناته الخاصة. (مُدرجة في `MCP_OAUTH_COLLECTIONS` ومرفوضة داخل `assertReadable`/`assertWritable`.)

`sanad_oauth` and every collection starting with `sanad_oauth_` are also hard-blocked before registry lookup in `assertReadable`; `assertWritable` inherits that block. They hold Sanad OAuth/token credentials, including future customer Gmail tokens, and must never be readable, writable or listed by either MCP server. They have their own explicit Sanad credential-store error and no registry entry.

### حقول تعود دائمًا كـ `'[redacted]'`

| Collection | Field | لماذا |
|---|---|---|
| `academy_users` | `passwordHash` | تجزئة scrypt (`salt:hash`) لحساب مرشّح — لا سبب لتصديرها إلى نموذج سحابي. |
| `messenger_meta` | `accessToken` | توكن SendPulse حيّ؛ من يقرأه يستطيع الإرسال باسم الصفحة. |
| `academy_exams` | `questions` | مصفوفة `StoredQuestion[]` تتضمّن **مفتاح الإجابات** داخل كل محاولة امتحان. باقي المستند (الدرجة، النجاح، الإجابات) يعود طبيعيًا. |
| `users` | `fcmToken` + `ALWAYS_STRIP` | حقول بيانات الاعتماد تُحجب عند القراءة؛ قفل صلاحيات وسياسة وأرشفة الحساب مطبّق أيضًا على الكتابة. |

الحجب يتم في `redactSecrets()` (`src/lib/mcp/serialize.ts`) بناءً على `secretFields` في السجل، ويُطبَّق على كل مسار قراءة.

### حقول لا تُكتب أبدًا رغم أن المجموعة مفتوحة

| Collection | Locked fields | لماذا |
|---|---|---|
| `tasks` | `deliveryUrls`, `deliveryLink`, `cvUrls`, `deliveredAt`, `completedAt`, `financialTotal`, `financialPaid`, `financialRemaining`, `paymentStatus`, `linkedSmsPaymentId` | `firestore.rules` تجعلها server-only للجميع (حتى الأدمن) لفرض بوابة "لا تسليم بلا دفع". يجب أن تمر الكتابات عبر `/api/tasks/deliver` و`/api/tasks/add-payment` حتى تعمل البوابة وصف التدقيق وإشعار الواتساب. |
| `users` | `role`, `isActive`, `allowedBrands`, `customPercentage`, `fixedSalary`, `salaryType`, `email`, `uid`, `presetId`, `grants`, `revokes`, `services`, `attendanceProfile`, `shiftSchedule`, `payrollPolicyVersion`, `salaryTypeEffectiveFrom`, `prevSalaryType`, `prevFixedSalary`, `managerType`, `serviceExpertise`, `isTrainee`, `maxDailyTasks`, `priorityWeight`, `payrollPolicyEffectiveFrom`, `archivedAt` | القائمة تجمع الحقول الثمانية الأصلية مع `SENSITIVE_PROFILE_FIELDS` من `src/lib/access/profile.ts` بدون تكرار، وتضيف `payrollPolicyEffectiveFrom` (كاتبها `src/app/api/kpi/policy/route.ts:24`) و`archivedAt` (كاتبها `src/lib/server/user-status.ts:56`, ويطبّقها `ref.update` في السطر 63). صلاحيات وأجور وحالة الحساب لا تتغير خارج مسارات التدقيق وFirebase Auth. |

---

## ٥. الفهارس المركّبة المتاحة (composite indexes)

> ⚠️ **تحذير مهم:** أي استعلام عام خارج هذه الأشكال يفشل بـ
> `FAILED_PRECONDITION: The query requires an index`.
> Firestore يفهرس كل حقل مفرد تلقائيًا، فـ `where(field == X)` وحده — أو `orderBy(field)` وحده — يعمل دائمًا. لكن **دمج فلترين، أو فلتر + `orderBy` على حقل آخر، يحتاج فهرسًا مركّبًا موجودًا مسبقًا**. القائمة أدناه هي كل ما هو موجود فعليًا في `firestore.indexes.json`. لا يمكن إنشاء فهرس جديد من MCP.

> 🆕 **فهرسان أُضيفا لأدوات MCP** (في `firestore.indexes.json`، يحتاجان `firebase deploy --only firestore:indexes`): على `tasks` فهرس تجميعي `createdAt, financialPaid, financialRemaining, financialTotal` (يشغّل مجاميع المال في `get_dashboard_stats`)، وعلى `employee_attendance` فهرس `uid asc, ymd desc` (يشغّل ترتيب حضور شهر بعينه في `get_attendance`). قبل نشرهما يعمل كل شيء عدا هاتين الميزتين.

| Collection | Indexed query shapes |
|---|---|
| `tasks` | `moderatorId == X, status == Y, orderBy dueDate asc`<br>`moderatorId == X, status == Y, orderBy completedAt desc`<br>`moderatorId == X, orderBy createdAt desc`<br>`designerId == X, status == Y, orderBy dueDate asc`<br>`designerId == X, orderBy createdAt desc`<br>`clientPhone == X, orderBy createdAt desc`<br>`status == X, orderBy completedAt asc`<br>🆕 `createdAt + sum(financialPaid, financialRemaining, financialTotal)` — aggregate |
| `employee_attendance` | 🆕 `uid == X, orderBy ymd desc` |
| `notifications` | `userId == X, isRead == Y, orderBy createdAt desc`<br>`userId == X, orderBy createdAt desc` |
| `taskComments` | `taskId == X, orderBy createdAt desc` |
| `activities` | `userId == X, orderBy createdAt desc`<br>`entityType == X, entityId == Y, orderBy createdAt desc`<br>`type == X, orderBy createdAt desc`<br>`entityType == X, orderBy createdAt asc` |
| `sms_payments` | `isMatched == X, orderBy receivedAt desc`<br>`message == X, orderBy receivedAt desc` |
| `rejections` | `taskId == X, orderBy createdAt desc`<br>`designerId == X, orderBy createdAt desc` |
| `daily-reports` | `type == X, orderBy createdAt desc` |
| `whatsapp_messages` | `conversationId == X, orderBy timestamp asc`<br>`conversationId == X, orderBy timestamp desc`<br>`conversationId == X, direction == Y, orderBy timestamp desc`<br>`conversationId == X, direction == Y, type == Z, orderBy timestamp asc`<br>`direction == X, orderBy timestamp desc` |
| `whatsapp_conversations` | `status == X, orderBy lastMessageAt desc`<br>`assignedModerator == X, orderBy lastMessageAt desc`<br>`tags array-contains X, orderBy lastMessageAt desc`<br>`feedbackRating desc, lastMessageAt desc`<br>`status == X, lastMessageDirection == Y, orderBy lastMessageAt asc`<br>`status == X, orderBy serviceWindowExpiresAt asc` |
| `whatsapp_ai_suggestions` | `conversationId == X, status == Y, orderBy createdAt desc` |
| `messenger_messages` | `conversationId == X, orderBy timestamp asc`<br>`conversationId == X, orderBy timestamp desc` |
| `messenger_ai_suggestions` | `conversationId == X, status == Y, orderBy createdAt desc` |
| `gateway_messages` | `conversationId == X, orderBy timestamp asc`<br>`conversationId == X, orderBy timestamp desc` |
| `gateway_ai_suggestions` | `conversationId == X, status == Y, orderBy createdAt desc` |
| `sales_whatsapp_messages` | `conversationId == X, orderBy timestamp asc` |
| `sales_whatsapp_conversations` | `tags array-contains X, orderBy lastMessageAt desc` |
| `sales_ai_suggestions` | `conversationId == X, orderBy createdAt desc` |
| `ai_starred_replies` | `channel == X, orderBy starredAt desc` |
| `broadcasts` | `status == X, orderBy createdAt desc` |
| `broadcast_recipients` | `status == X, orderBy sentAt desc` (COLLECTION scope فقط) |
| `timeEntries` | `taskId == X, orderBy startTime desc` |
| `campaigns` | `isActive == X, orderBy name asc` |
| `scheduled_messages` | `status == X, orderBy scheduledAt asc`<br>`conversationId == X, status == Y, orderBy scheduledAt asc`<br>`status == X, taskId == Y, triggerStatus == Z`<br>`status == X, taskId == Y` |
| `successful_sales_examples` | `intent == X, orderBy createdAt desc` |

**الـ 66 مجموعة الأخرى لا تملك أي فهرس مركّب** — استعلام مفرد فقط.

**لا توجد أي فهارس collection-group.** كل مدخل في `firestore.indexes.json` هو `queryScope: "COLLECTION"`. يعني: **لا يمكن الاستعلام عبر المجموعات الفرعية لعدة آباء** — مثلًا لا يمكن جمع كل `broadcast_recipients` عبر كل الـ broadcasts، ولا كل `notes` عبر كل المحادثات، ولا كل `auditLog` عبر كل الشهور. أي أداة تحتاج ذلك يجب أن تمرّ على الآباء واحدًا واحدًا. (الاستثناء الوحيد في الكود كله هو `db.collectionGroup('devices')` في `/api/notifications/push-diagnostic` — وهو يعمل لأن استعلامه بحقل واحد.)

كذلك `firestore.indexes.json` فيه `"fieldOverrides": []` — لا استثناءات single-field ولا TTL.

---

## ٦. ألغام في نموذج البيانات يجب أن يعرفها مستخدم الأدوات

| اللغم | التفاصيل |
|---|---|
| **`notifications` تُكتب بحقلين مختلفين** | معظم الكُتّاب يكتبون `isRead`، لكن `src/app/api/whatsapp/quality-check/route.ts` يكتب `read`. أي فلترة على واحد منهما **تُفوّت مستندات الآخر**. لا تعتمد على `where('isRead','==',false)` وحدها لعدّ غير المقروء. |
| **`alert_throttle.firedAt` بنوعين** | `number` (millis) في `ai-failure-alert.ts`، و`Timestamp` في `moderator-alerts.ts`. أي مقارنة أو ترتيب عليه غير موثوق، ولذلك لا يوجد له `defaultOrderBy` في السجل. |
| **`messenger_conversations.clientPhone` ليس رقم هاتف** | يحمل الـ **PSID** (Page-Scoped ID) من فيسبوك، لا رقم واتساب. سُمّي كذلك ليعمل مؤلّف الرسائل المشترك. البحث عن عميل برقم هاتفه لن يجده هنا أبدًا. |
| **`whatsapp_sales_conversations` خطأ إملائي ميت** | يُقرأ في `webhook-sales/route.ts:120` فقط؛ الاسم الصحيح `sales_whatsapp_conversations`. المستند لا يوجد أبدًا ⇒ فحص نافذة الإرسال التلقائي في قناة المبيعات ميّت دائمًا. غير مُدرج في السجل. |
| **صفر فهارس collection-group** | راجع §5. استعلامات المجموعات الفرعية عبر آباء متعدّدين مستحيلة تقنيًا هنا. |
| **`WhatsAppConversation.source` أوسع من نوعه** | مُعرَّف كاتحاد من 5 قيم، لكن وقت التشغيل يكتب أيضًا `'ad'` و`'messenger'`. لا تفترض أن الاتحاد شامل. |
| **`ai_health_events.createdAt` هو `Date` وليس `Timestamp`** | يُكتب كـ JS `Date`. الترتيب يعمل، لكن التحويل يختلف عن باقي المجموعات. |
| **حقول حيّة غير معرَّفة في الأنواع** | `whatsapp_conversations` تُكتب فيها `entryPoint`, `latestAiSuggestion`, `latestAiConfidence`, `latestAiAction`, `aiSuggestionAt`, `followUpReplied`, `lastFollowUpSegment` — غير موجودة في واجهة `WhatsAppConversation`. و`User` ينقصه `shiftSchedule` و`allowedBrands` رغم استخدامهما. |
| **`timeEntries` و`taskCommentAlertState` camelCase، و`daily-reports` بشرطة** | باقي المجموعات snake_case. سهل الخطأ في كتابة الاسم. |
| **ثلاثة مخازن "قوالب" مختلفة** | `messageTemplates` (سنيبتات موظفين) ≠ `list_templates` (قوائم واتساب التفاعلية) ≠ `whatsapp_settings/task_templates` (قوالب تغيير حالة المهمة). |
| **`media_library` مخزنان منطقيان في مجموعة واحدة** | عناصر سائبة (بـ `brandScope`) وعناصر داخل مجلدات (بـ `folderId`)، وبيانات المجلد نفسها في `gateway_media_folders`. كما أن `src/lib/media-library.ts` يوثّق أن العرض السائب يفلتر في الذاكرة و**يقطع بصمت بعد ~2000 مستند** — لا تبنِ أداة فوق ذلك المسار. |
| **أنواع يتيمة** | `PaymentVerificationLog` معرَّف ولا يُقرأ ولا يُكتب، وحقوله **لا تطابق** ما يخزّنه `payment_verifications` فعليًا. و`Task.pointsAwarded` ميت (نظام النقاط أُزيل). |
| **حجم النتائج** | `whatsapp_messages` و`gateway_messages` أكبر المجموعات وأقلها قابلية للتلخيص. سقف نتيجة الأداة ~150 ألف حرف؛ كل الأدوات تُقصّ عند `MAX_RESULT_CHARS`. استخدم `limit` + `cursor` دائمًا. |
| **الحذف الناعم** | لا يمكن لـ Firestore التعبير عن «الحقل غائب أو ≠ true»، فأدوات القراءة تجلب أكثر من اللازم وتُصفّي `deleted === true` في الذاكرة ثم تقتطع. عدّاد `count` يعكس ما بعد التصفية، لا ما قرأته Firestore. |

---

## ٧. ⚠️ تحذير جوهري: Admin SDK يتجاوز `firestore.rules` بالكامل

خادما MCP يعملان بـ **Firebase Admin SDK**. الـ Admin SDK **لا يمرّ على قواعد الأمان إطلاقًا**.

هذا يعني أن كل نموذج التصاريح الموثّق في `firestore.rules` — 67 بلوك مجموعة، الكتابات server-only، أقفال حقول التسليم، أقفال الماليات، الثلاث مجموعات `read: false` — **لا يقدّم أي حماية هنا**. صلاحياته كصلاحيات مالك المشروع.

بناءً على ذلك:

1. كل ما في هذا المستند **مفروض في الكود** داخل `src/lib/mcp/registry.ts` عبر `assertReadable` / `assertWritable` / `assertFieldsWritable`، وليس بواسطة Firestore.
2. الفصل بين خادم `admin` وخادم `viewer` هو فصل **مكتوب يدويًا** أيضًا: خادم viewer ببساطة لا يسجّل أي أداة تكتب. لا شيء في Firestore يمنعه لو سُجّلت.
3. القائمة سياسة **allowlist** لا denylist: أي مجموعة جديدة يضيفها أحدهم مستقبلًا **لن تكون مرئية لأي أداة** حتى تُضاف صراحةً إلى `MCP_COLLECTIONS`. هذا هو السلوك المقصود — الفشل يميل إلى المنع.
4. عند إضافة مجموعة جديدة إلى المشروع، أضِفها هنا وفي `registry.ts` معًا، وحدّد `readable` / `write` / `secretFields` / `lockedFields` **قبل** أن تصبح مرئية لأي نموذج.
5. `firestore.rules` تبقى المصدر المرجعي لنيّة المؤلف: لو وضعت قاعدة `write: false` على مجموعة، فالافتراض الصحيح في هذا السجل هو `locked` — ما لم يقرّر المالك صراحةً غير ذلك.

---

*آخر تحديث: 2026-07-23 — مبني على مسح كامل للكود و`firestore.rules` و`firestore.indexes.json`.*
