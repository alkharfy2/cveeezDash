# MCP Data Model — نموذج بيانات خوادم MCP

> **الملف التنفيذي المقابل:** `src/lib/mcp/registry.ts` — كل ما في هذا المستند مطبَّق هناك في الكود.
> **تاريخ الاكتشاف:** 2026-07-23
> **عدد المسارات:** 91 مسار حي (84 مجموعة top-level + 7 مسارات subcollection)، مُمثَّلة بـ **90 مدخلًا** في `MCP_COLLECTIONS`.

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

**لماذا 90 مدخلًا لـ 91 مسارًا:** مجموعة `notes` الفرعية مشتركة بين ثلاث مجموعات أب (`whatsapp_conversations`, `sales_whatsapp_conversations`, `gateway_conversations`) لأنها تُكتب من helper واحد بمعامل — وأسماء السجل يجب أن تكون فريدة، فأُدرجت مرة واحدة بنمط يغطّي الثلاثة.

**رموز الحساسية:** `PII` بيانات شخصية لعملاء/موظفين · `FIN` مال · `AUTH` بيانات اعتماد/توكنات/مفاتيح إجابات · `INT` تشغيلي داخلي.

**سياسة الكتابة عبر MCP:** `open` = قابلة للكتابة · `locked` = قراءة فقط، لا كتابة ولا حذف من أي أداة · `field-locked` = المجموعة مفتوحة لكن حقول محدّدة ممنوعة إلى الأبد · `NO READ` = محجوبة كليًا عن الخادمين.

---

## ٢. الجدول الكامل — 91 مسارًا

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
| 21 | `users` | top (`{uid}`) | Staff + client accounts, roles, pay config, brand scope | email, name, role, isActive, phoneNumber, allowedBrands[], customPercentage, salaryType, fixedSalary | PII+FIN+AUTH | **field-locked** (role, isActive, allowedBrands, pay fields, email, uid) | rules |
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

**الإجمالي: 91 مسارًا** — 39 منها مقفولة للكتابة، 2 منها field-locked، 3 منها محجوبة عن القراءة تمامًا.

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

### أربع مجموعات إضافية محجوبة عن MCP بحكم التصميم

`mcp_oauth_clients` · `mcp_oauth_codes` · `mcp_oauth_tokens` — مخزن بيانات اعتماد خادم MCP نفسه. لا قراءة ولا كتابة: خادم MCP يجب ألّا يستطيع قراءة أو إصدار توكناته الخاصة. (مُدرجة في `MCP_OAUTH_COLLECTIONS` ومرفوضة داخل `assertReadable`/`assertWritable`.)

### حقول تعود دائمًا كـ `'[redacted]'`

| Collection | Field | لماذا |
|---|---|---|
| `academy_users` | `passwordHash` | تجزئة scrypt (`salt:hash`) لحساب مرشّح — لا سبب لتصديرها إلى نموذج سحابي. |
| `messenger_meta` | `accessToken` | توكن SendPulse حيّ؛ من يقرأه يستطيع الإرسال باسم الصفحة. |
| `academy_exams` | `questions` | مصفوفة `StoredQuestion[]` تتضمّن **مفتاح الإجابات** داخل كل محاولة امتحان. باقي المستند (الدرجة، النجاح، الإجابات) يعود طبيعيًا. |
| `users` | — | لا شيء يُحجب. الحماية هنا على **الكتابة** (field-locked)، لا على القراءة. |

الحجب يتم في `redactSecrets()` (`src/lib/mcp/serialize.ts`) بناءً على `secretFields` في السجل، ويُطبَّق على كل مسار قراءة.

### حقول لا تُكتب أبدًا رغم أن المجموعة مفتوحة

| Collection | Locked fields | لماذا |
|---|---|---|
| `tasks` | `deliveryUrls`, `deliveryLink`, `cvUrls`, `deliveredAt`, `completedAt`, `financialTotal`, `financialPaid`, `financialRemaining`, `paymentStatus`, `linkedSmsPaymentId` | `firestore.rules` تجعلها server-only للجميع (حتى الأدمن) لفرض بوابة "لا تسليم بلا دفع". يجب أن تمر الكتابات عبر `/api/tasks/deliver` و`/api/tasks/add-payment` حتى تعمل البوابة وصف التدقيق وإشعار الواتساب. |
| `users` | `role`, `isActive`, `allowedBrands`, `customPercentage`, `fixedSalary`, `salaryType`, `email`, `uid` | تصعيد صلاحيات أو تغيير أجور. و`isActive` له أثر جانبي على **Firebase Auth** (تعطيل الحساب) لا تستطيع كتابة Firestore تكراره — فالكتابة المباشرة تترك المستخدم قادرًا على تسجيل الدخول. |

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
