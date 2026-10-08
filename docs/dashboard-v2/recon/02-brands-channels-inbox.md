> Recon report (read-only code audit, 2026-10-08). Source model: GPT-6.1 via Codex (read-only sandbox). Claims were spot-checked by Claude; treat unchecked items as leads, not facts.

## 1. Inventory

| Files | Responsibility |
|---|---|
| `src/lib/channel-config.ts:34`, `src/lib/whatsapp/official-line.ts:23` | Fixed transport routes, collections, colours, task/sale capabilities, and two official-number identities. |
| `src/lib/gateway/brands.ts:8`, `src/lib/gateway/use-gateway-brands.ts:15` | Seed brands plus Firestore overrides; display resolution and AI flags. |
| `src/app/api/waha/sessions/route.ts:69`, `src/lib/gateway/save.ts:87` | Admin session creation, session-to-brand mapping, gateway ingestion. |
| `src/lib/messenger/pages.ts:44`, `src/lib/messenger/save-message.ts:38` | Page registry, credentials, branded Messenger persistence. |
| `src/lib/media-library.ts:30`, `src/lib/gateway/media-folders.ts:20`, `src/lib/whatsapp/starred-replies.ts:141` | Scoped media, image folders, quick replies. |
| `src/components/whatsapp/chat-panel.tsx:186`, `src/app/dashboard/whatsapp/page.tsx:336` | Shared chat controls and separate transport listeners. |
| `src/components/whatsapp/register-sale-dialog.tsx:50`, `src/app/dashboard/create-task/page.tsx:583` | Fixed sale form and CV-oriented fulfillment form. |
| `src/lib/funnel/runtime.ts:742`, `src/lib/pricing-config.ts:116` | cveeez automation, payment instructions, service catalogue. |

**WIP:** Gateway/official message saves add update timestamps and first-human-reply tracking; Messenger outbound saves add automated-evidence classification. These are uncommitted changes verified against HEAD, not established deployed behavior. (`src/lib/gateway/save.ts:225`, `src/lib/gateway/save.ts:698`, `src/lib/whatsapp/messages.ts:655`, `src/lib/messenger/save-message.ts:158`)

## 2. Data model

### Brands and channel mappings

**The brand registry is hybrid, not a universal `brands` collection.** Code seeds are `cveeez`, `promptmaster`, `makkah-store`, and `wazaef`; `gateway_brands/{id}` overrides/adds entries. Shape: `id`, `label`, hex `color`, `bubbleClass`, `badgeClass`, `aiEnabled`, optional `autoSendEnabled`, `officialChannel`, creation metadata. It has no pause state or feature/form configuration. (`src/lib/gateway/brands.ts:8`, `src/lib/types/gateway.ts:24`, `src/app/api/waha/brands/route.ts:13`)

| Transport | Mapping, tagging, identity | Writers / readers / editing |
|---|---|---|
| Official WhatsApp | Fixed `cveeez` and `promptmaster`; environment number IDs select separate conversation/message collections. Brand is inferred from channel/collection, rather than persisted in the inspected message payload. Message metadata includes `phoneNumberId`. | Shared saver writes; inbox listens separately. Mapping changes require code/environment work. Credentials likewise have two fixed environment namespaces. (`src/lib/whatsapp/official-line.ts:23`, `src/lib/whatsapp/messages.ts:135`, `src/lib/whatsapp/brand-access.ts:16`, `src/app/dashboard/whatsapp/page.tsx:369`, `src/lib/whatsapp-sales-api.ts:9`) |
| WAHA | `gateway_sessions/{sessionName}` carries `brandId`, label, engine, status, phone/JID and timestamps. Ingestion prefers this mapping, falls back to webhook metadata, then `unknown`. Messages and conversations carry `transport`, `brandId`, `channelNumberId`; IDs include session and customer identity. | Admin creates sessions from the numbers page; webhook saves; gateway inbox reads. (`src/lib/types/gateway.ts:45`, `src/lib/gateway/save.ts:109`, `src/lib/gateway/save.ts:226`, `src/lib/gateway/normalize.ts:49`, `src/app/dashboard/whatsapp/numbers/page.tsx:114`, `src/app/api/waha/sessions/route.ts:72`) |
| Messenger | Primary environment page is always cveeez. Extra mappings live in `messenger_meta/pages.extra[]`: `pageId`, `brandId`, name. Conversations use PSID; messages carry brand and page metadata; conversations carry `pageId` and `brandId`. | Registry script is a verified mapping writer; webhook/poll ingest; inbox reads. Sends resolve the conversation’s page. Extra-page tokens use an explicit environment token or system-user token lookup. (`src/lib/messenger/pages.ts:36`, `scripts/messenger-pages.mts:116`, `src/lib/messenger/save-message.ts:72`, `src/app/dashboard/whatsapp/page.tsx:613`, `src/app/api/messenger/send/route.ts:47`, `src/lib/messenger/pages.ts:86`) |

Admin can add gateway brands and toggle their AI drafting/autosend flags in settings. Brand creation only accepts ID/label/colour and writes AI disabled plus no official mapping. Moderator brand assignments live in `users.allowedBrands`; empty means all, and manager roles bypass scoping. (`src/app/api/waha/brands/route.ts:23`, `src/app/api/waha/brands/route.ts:39`, `src/app/dashboard/whatsapp/settings/page.tsx:197`, `src/app/dashboard/users/[id]/edit/page.tsx:205`, `src/lib/whatsapp/brand-access.ts:29`)

### Shared resources and commerce

- **Media:** `media_library` stores name, tags, R2 URL/key, MIME/size, uploader, timestamp, optional `brandScope` and `folderId`. Missing scope means global. Upload API writes; library API/composer reads. Official lines and cveeez Messenger use global; gateway and other Messenger brands use their brand scope. (`src/lib/media-library.ts:6`, `src/app/api/media-library/upload/route.ts:108`, `src/app/api/media-library/route.ts:53`, `src/components/whatsapp/chat-panel.tsx:207`)
- **“Catalogue”:** `gateway_media_folders` stores name, scope, cover, item count and creator—not prices, variants or stock. Folder APIs write; admin catalogue/composer read. (`src/lib/gateway/media-folders.ts:10`, `src/app/api/media-library/folders/route.ts:33`, `src/app/dashboard/whatsapp/catalog/page.tsx:75`)
- **Quick replies:** `whatsapp_settings/quick_replies` globally; `quick_replies__{brand}` privately. Each document holds an array of `id/title/text/category/shortcut`. Any operator passing the route guard can replace the array. (`src/lib/whatsapp/starred-replies.ts:141`, `src/lib/whatsapp/starred-replies.ts:153`, `src/app/api/whatsapp/quick-replies/route.ts:18`)
- **Three template systems:** dashboard `messageTemplates`; global interactive `list_templates` with triggers/sections and `list_template_sent_log` cooldowns; approved Meta templates fetched by official channel. These are separate stores/workflows. (`src/app/dashboard/templates/page.tsx:53`, `src/lib/list-templates.ts:23`, `src/lib/list-templates.ts:140`, `src/app/api/whatsapp/templates/route.ts:23`)
- **Sales:** API writes `sales` with customer/conversation, channel/brand, package, original/discount/final amounts, currency, payment status/method, notes and supplied creator. **Tasks:** browser writes `tasks` with client/CV data, services, designer/moderator, financial totals/paid/remaining, attachments, deadlines and conversation link. (`src/app/api/whatsapp/register-sale/route.ts:51`, `src/app/dashboard/create-task/page.tsx:583`, `src/app/dashboard/create-task/page.tsx:640`)

## 3. Flows

1. **Inbound → brand:** official webhook chooses its fixed line; WAHA resolves session metadata before transactional message/conversation persistence; Messenger resolves the incoming page and passes its brand to the saver. (`src/app/api/whatsapp/webhook-sales/route.ts:103`, `src/lib/gateway/save.ts:118`, `src/lib/gateway/save.ts:286`, `src/app/api/messenger/webhook/route.ts:72`)
2. **Inbox → colour:** official/Messenger badges use channel colours—blue/orange/purple. Gateway resolves brand classes; runtime additions use inline hex tint. Gateway **incoming** bubbles use brand tint; outgoing bubbles mostly use fixed green/orange or AI/system colours. Messenger brand changes its label, not the brand-colour treatment. (`src/lib/channel-config.ts:39`, `src/lib/channel-config.ts:63`, `src/lib/channel-config.ts:84`, `src/components/whatsapp/conversation-list.tsx:993`, `src/components/whatsapp/chat-panel.tsx:201`, `src/components/whatsapp/chat-panel.tsx:2798`)
3. **Reply → transport:** gateway derives session/address from the stored conversation; Messenger derives page and optionally uses SendPulse for the primary page; official endpoints are selected through channel config. (`src/app/api/waha/send/route.ts:63`, `src/app/api/messenger/send/route.ts:47`, `src/app/api/messenger/send/route.ts:57`, `src/lib/channel-config.ts:47`)
4. **Sale → record:** fixed catalogue selection or custom gateway amount → `sales.add()` → best-effort ownership lock → Purchase event for any positive amount. Task creation is a separate workflow. Chat prefill transfers text/name/phone without explicit brand/channel/conversation ID. (`src/components/whatsapp/register-sale-dialog.tsx:86`, `src/app/api/whatsapp/register-sale/route.ts:125`, `src/app/api/whatsapp/register-sale/route.ts:145`, `src/components/whatsapp/chat-panel.tsx:3182`)

### Chat feature rendering and proposed settings keys

All locations below are in `src/components/whatsapp/chat-panel.tsx`.

| Feature | Current rendering / proposed key |
|---|---|
| Link/open task | Channel `enableTasks`; header/menu/dialog at `:1999`, `:2360`, `:3435`. Proposed `taskLink`. |
| Create task / CV-data prefill | Composer action at `:3170`, mobile `:3243`; not gated by `enableTasks`. Proposed `taskCreate`. |
| Sale registration | Channel `enableRegisterSale`; desktop `:2248`, mobile `:3607`. Proposed `saleForm`. |
| AI draft/copilot/pause/guard | Header `:2013`, `:2174`; draft `:2535`; guard `:2502`; pause `:2186`. Proposed separate `copilot`, `aiControls`, `messageGuard`. |
| Funnel payment unlock | Appears when `awaitingPaymentReview`, without brand gate, at `:3054`. Proposed `funnelUnlock`. |
| Customer/CV extraction, summary, QC, PDF | Menu `:2380`, `:2389`, `:2398`, `:2418`; extracted CV language at `:2611`. Proposed individual toggles. |
| Client information, notes, transfer/unlock | Header `:2276`, `:2285`, `:2287`, `:2295`. Proposed individual toggles plus permissions. |
| Quick replies, lists, CTA, media | Composer `:3148`, `:3155`, `:3157`, `:3162`; mobile duplicates `:3217`. Proposed individual toggles. |
| Meta templates, attachments, voice, scheduling | `:3116`, `:3137`, `:3357`, `:3390`. Proposed toggles intersected with transport capabilities. |
| Stages, tags/status, reactions, translation, starred examples | `:2233`, `:2318`, `:2429`, `:2994`, `:2931`, `:3014`. Proposed individual toggles. |
| Delete conversation | Menu `:2477`, mobile `:3689`. Replace with audited archive. |

**Proposal:** Resolve one feature policy from brand settings, transport capabilities and user permissions; apply it to desktop/mobile rendering, background queries, handlers and server authorization.

## 4. Defects & inaccuracies

| Severity | Evidence and consequence |
|---|---|
| **Critical: brand access is not a security boundary** | Inbox filters after reading; gateway/Messenger rules permit broad operator reads. Gateway/Messenger send routes do not enforce `allowedBrands`; quick-reply/media APIs accept scopes without brand authorization. Restricted moderators can access other-brand data through direct calls. (`src/app/dashboard/whatsapp/page.tsx:888`, `firestore.rules:590`, `firestore.rules:851`, `src/app/api/waha/send/route.ts:19`, `src/app/api/messenger/send/route.ts:29`, `src/app/api/whatsapp/quick-replies/route.ts:20`, `src/app/api/media-library/route.ts:45`) |
| **High: cveeez sender inherited by PromptMaster** | Sale policy excludes only gateway, then calls cveeez send and writes cveeez conversation. Official media-library sends also always use cveeez helpers. Wrong number/history can be used. (`src/components/whatsapp/register-sale-dialog.tsx:140`, `src/components/whatsapp/register-sale-dialog.tsx:155`, `src/components/whatsapp/media-library.tsx:112`, `src/app/api/whatsapp/send-from-library/route.ts:67`) |
| **High: wrong product/AI inherited** | Enabled sale dialogs use CV packages. Gateway AI—including PromptMaster—uses cveeez settings/prompt. Messenger likewise drafts as cveeez and checks seed flags without runtime overrides. Official PromptMaster AI describes an interactive book and `AI56` discount, not the target course. (`src/components/whatsapp/register-sale-dialog.tsx:86`, `src/lib/gateway/gateway-ai.ts:185`, `src/ai/flows/whatsapp-ai.ts:535`, `src/app/api/messenger/webhook/route.ts:139`, `src/lib/sales-ai-service.ts:9`) |
| **High: copilot reads wrong history** | Every channel renders the same copilot; request omits channel. Context loader reads `whatsapp_messages`. Other-channel chats can receive no context or another official thread’s context. (`src/components/whatsapp/copilot-panel.tsx:41`, `src/app/api/whatsapp/copilot/route.ts:53`, `src/lib/whatsapp/conversations.ts:33`) |
| **High: financial attribution/events unreliable** | Sale creator, brand and amounts are client supplied; displayed creator name comes from stored conversation owner. Purchase fires even for pending payments; lookup distinguishes only gateway versus cveeez, missing PromptMaster. Retry creates another random sale. Daily profits reads tasks, so sale-only records are omitted there. (`src/app/api/whatsapp/register-sale/route.ts:14`, `src/components/whatsapp/chat-panel.tsx:2266`, `src/app/api/whatsapp/register-sale/route.ts:145`, `src/lib/whatsapp/purchase-capi.ts:10`, `src/app/dashboard/daily-profits/page.tsx:163`) |
| **High: task identity loses channel** | Link stores bare conversation ID; task send assumes non-gateway means cveeez. PromptMaster links can retrieve/reply through the wrong official line. (`src/app/api/tasks/link-conversation/route.ts:52`, `src/app/api/whatsapp/task-send/route.ts:38`) |
| **High: distribution/autosend violates target** | Rotation cursors are global and nontransactional; load mode counts cveeez even for other channels. Hybrid can include AI. Gateway autosend allows 16:00–08:00 and lacks a global human-active veto. (`src/lib/whatsapp/distribution.ts:193`, `src/lib/whatsapp/distribution.ts:215`, `src/lib/whatsapp/distribution.ts:256`, `src/lib/gateway/gateway-autosend.ts:59`, `src/lib/gateway/gateway-ai.ts:278`) |
| **High: destructive controls remain** | Media/folder deletion removes documents and R2 assets; conversation deletion removes messages/conversation. These conflict with retention requirements. (`src/app/api/media-library/route.ts:77`, `src/lib/gateway/media-folders.ts:100`, `src/app/api/whatsapp/delete-conversation/route.ts:54`) |
| **Medium: inconsistent resources and cost** | Messenger slash shortcuts use global while picker uses page brand. Loose-media queries fetch capped windows then filter, potentially hiding items. Brand hook caches indefinitely within the module. (`src/components/whatsapp/chat-panel.tsx:827`, `src/components/whatsapp/chat-panel.tsx:3152`, `src/lib/media-library.ts:39`, `src/lib/gateway/use-gateway-brands.ts:19`) |

**WIP:** New AI-distribution cron passes `data.brand`, although official branding is inferred from collection; new post-reply alerts use `WAHA_DEFAULT_SESSION || 'default'`. Neither route appears in the inspected cron file. **INFERENCE:** actual deployment/scheduling is unverified. (`src/app/api/cron/ai-distribution/route.ts:61`, `src/app/api/cron/post-reply-alerts/route.ts:262`, `deploy/vps/cveeez-dash.cron:22`)

## 5. Coupling

- Transport/collection changes affect four inbox listeners, task messages/sends, copilot, Purchase lookup, and brand statistics; preserve adapters and explicit conversation references before moving data. (`src/app/dashboard/whatsapp/page.tsx:755`, `src/app/api/whatsapp/task-messages/route.ts:30`, `src/lib/whatsapp/purchase-capi.ts:10`; **WIP:** `src/lib/server/moderator-stats.ts:647`)
- Removing `/dashboard/templates` does not remove interactive lists or Meta templates: list builder and official AI import `list-templates`; retain those dependencies unless separately replaced. (`src/app/dashboard/templates/page.tsx:53`, `src/components/whatsapp/list-message-builder.tsx:109`, `src/app/api/whatsapp/webhook/handlers/ai-handler.ts:1835`)
- Crons retain follow-up, scheduled sends, ownership/escalation, campaigns, gateway recovery and Messenger polling. Removing pages alone leaves automation running. (`deploy/vps/cveeez-dash.cron:23`, `:28`, `:35`, `:38`, `:57`, `:58`, `:70`)
- Query/rule changes must ship together. Existing composites support transport histories; **WIP** adds official/gateway message delta indexes. (`firestore.rules:564`, `firestore.indexes.json:399`, `firestore.indexes.json:473`, `firestore.indexes.json:5`)

## 6. Reuse

Reuse and extend these boundaries:

- Brand resolution/access: `resolveBrand`, `canAccessBrand`, `conversationBrand`. (`src/lib/gateway/brands.ts:74`, `src/lib/whatsapp/brand-access.ts:16`)
- Identity/dedup/send address: `buildGatewayConversationId`, `gatewayDedupKey`, `gatewaySendAddress`, `officialSendAddress`; page/token resolution. (`src/lib/gateway/normalize.ts:49`, `:94`, `:104`, `src/lib/whatsapp/identity.ts`, `src/lib/messenger/pages.ts:78`)
- Media and replies: `listMediaLibrary`, `addMediaLibraryItem`, `listMediaFolders`, `getQuickReplies`, `saveQuickReplies`. (`src/lib/media-library.ts:30`, `:71`, `src/lib/gateway/media-folders.ts:20`, `src/lib/whatsapp/starred-replies.ts:146`)
- Clients, payments, eligibility/cache: `upsertClient`, `linkSmsPaymentToTask`, `recordSmsPaymentAmount`, `getOnShiftModeratorSet`, `cachedGet`. (`src/lib/clients-service.ts:226`, `src/lib/sms-matching-service.ts:230`, `:271`, `src/lib/shift-service.ts:128`, `src/lib/client-cache.ts:20`)
- Form versioning should adapt `saveFlow`/`listVersions` patterns, excluding destructive pruning. (`src/lib/funnel/store.ts:120`, `:203`, `:288`)

## 7. Gap vs target

**Recommended sequence:**

1. Harden `requireOperator` callers with resource/brand/channel permissions; derive sale actor and brand server-side. Fix sale-policy, media, copilot and task-reference routing first. Replace delete handlers with archive/audit.
2. Introduce canonical `brands` and `channels` registries through adapters over existing mappings. Extend brand POST/settings PATCH with pause state, colours, features, media/reply scopes and form selection; preserve historical IDs.
3. Make `ChatPanelImpl` consume resolved feature policy. Keep the cveeez CV funnel explicitly attached to cveeez; parameterize AI knowledge/catalogue/payment instructions before enabling other brands.
4. Make `findBestModerator` use transactional per-brand rotation and channel eligibility. Centralize autosend authorization: after midnight **and** no active human anywhere. Separate staff notification sender from attendance interception; existing attendance/SLA sender resolves attendance environment configuration. (`src/lib/attendance/resolve-session.ts:19`, `src/lib/attendance/sla.ts:224`)
5. Generalize service intake; add product orders alongside tasks. Existing tasks remain fulfillment work, not clothing stock/order records. (`src/app/dashboard/create-task/page.tsx:598`, `src/lib/gateway/media-folders.ts:10`)

**Proposed model:**

- `brands/{id}`: Arabic label, status, colour, features, active form version, payment/AI policy, audited changes.
- `channels/{id}`: transport, brand, provider number/session/page, credential reference, status; user permissions specify allowed brand/channel IDs.
- `brand_catalogue/{id}`: brand, product/service kind, model/plan, price, maximum discount, media IDs; variants carry SKU/colour/size.
- `brand_form_schemas/{id}/versions/{v}`: immutable typed fields, validation, conditions, defaults; money/lifecycle remain validated domain fields.
- `orders/{id}`: brand/channel/customer/conversation reference, schema version, answers, item price snapshots, shipping, deposit, verified collections/refunds, closer, assists, cross-sell, linked tasks; audited ordered→confirmed→shipped→delivered→returned transitions.
- `inventory_movements/{id}`: SKU, quantity, order/return reference, reason, actor, idempotency key. Returned stock changes only after disposition.
- Retain `sales` as an explicitly linked financial projection; prevent duplicate recognition across orders/tasks/sales. Prompt Master answers add email, plan, subscription screenshot and delivery details; temporary credentials require restricted storage.

**Owner decisions still needed:** AI overnight end time; stock reservation point; return/restock/refund policy; Prompt Master plans and credential expiry; per-brand payment destinations. Choose these before implementing lifecycle validation.
