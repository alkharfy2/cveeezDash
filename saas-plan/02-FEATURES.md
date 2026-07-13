# FILE 2 — Features: Current Inventory, Multi-Tenant Evolution & Differentiators

> **How to read this file.** Every feature below is a *proven, shipping* module in the existing single-tenant cveeez dashboard. For each one we state (a) **what it is**, (b) **how it works today** with the real files that implement it, (c) **how to evolve it** into the multi-tenant white-label SaaS, and (d) **concrete implementation notes** (data-model changes, per-tenant scoping, plan gating). Business model, pricing philosophy, GTM and the phased roadmap live in `01-OVERVIEW.md` — this file only covers *features* and (at the end) the *plan-tier mapping table* and the *differentiators*.
>
> **One cross-cutting rule applies to every feature.** The current app has **no tenant dimension** anywhere — ~60 flat global Firestore collections, role-only security rules, and all external credentials read from process-wide `process.env`. The universal evolution pattern is therefore identical for all modules and is stated once here so we don't repeat it twelve times:
>
> - **Tenant anchor.** Introduce a first-class `organizations/{orgId}` entity. Anchor tenant data under org-scoped paths (`organizations/{orgId}/<collection>/...`) rather than the flat global collections. Stamp `orgId` on every record for query filters and index leading-key.
> - **Auth.** Put `orgId` + a coarse `role` in the **Firebase Auth custom-claims JWT** so security rules and API guards read tenant + role from the token with **zero extra document reads** (the current code does a billed `get(users/{uid})` on almost every rules evaluation — a standing cost problem this fixes).
> - **Rules.** Every collection gated by `request.auth.token.orgId == orgId && hasRole(...)`; deny-by-default; rules unit tests in CI prove cross-tenant isolation.
> - **Credentials.** Move every `process.env` credential (WhatsApp tokens, Meta app secret, AI keys, Kashier, R2, Airtable) into a **per-tenant, envelope-encrypted secret record** (Google Cloud KMS KEK per tenant, DEK per secret, `orgId` bound into the KMS encryption context). Resolve at request time by tenant, never at module load.
> - **Config.** The global singleton config docs (`whatsapp_settings/ai`, `/distribution`, etc.) become per-tenant docs under the org path.
> - **Plan gating.** Every feature is wrapped by an entitlement check (`entitlements` doc per tenant, driven by subscription webhooks) that runs *independently* of the RBAC check. Both must pass.
> - **Migration / "tenant zero."** The rebuild is **not greenfield data**: the existing LIVE cveeez production data is backfilled as the first tenant `organizations/{cveeezOrgId}`. Every (c) section below assumes org-scoped paths; the concrete backfill/cutover sequence is FILE 1 roadmap scope (see `01-OVERVIEW.md`).

---

## 1. Feature Inventory

### 1.1 WhatsApp Inbox — Official Cloud API channel

**(a) What it is.** A shared team inbox on a Meta WhatsApp Cloud API (BSP) number: inbound messages verified, deduped, persisted and rendered as live chat threads; moderators reply, assign, tag, resolve, and pause AI per conversation. A second "sales" line (PromptMaster) runs the same stack on a separate number.

**(b) How it works today.**
- Inbound: `src/app/api/whatsapp/webhook/route.ts` — GET verifies against `WHATSAPP_VERIFY_TOKEN`; POST validates the `X-Hub-Signature-256` HMAC with `META_APP_SECRET`, logs raw body to R2, then runs the synchronous fast-path (`handlers/fast-path.ts`) and schedules async work via Next `after()`.
- Dedup + persistence: `src/lib/whatsapp/messages.ts` uses the Meta `wamid` as the Firestore doc id in `whatsapp_messages` (idempotency against Meta's redelivery-until-200), sets the 24h service window + 72h CTWA window, and clears follow-up flags.
- Conversation ops: `src/lib/whatsapp/conversations.ts` — get/list, `markRead`, `assignModerator`, `aiPaused` toggle, tags/status, `linkToClient`, plus a per-conversation internal-notes subcollection.
- Outbound: `src/app/api/whatsapp/send/route.ts` → `src/lib/whatsapp-api.ts` (`callWhatsAppApi` hits `graph.facebook.com/{WHATSAPP_API_VERSION}/{WHATSAPP_PHONE_NUMBER_ID}/messages` with `Bearer WHATSAPP_ACCESS_TOKEN`); supports text, image/document/media, interactive buttons/lists, reactions, typing indicator, templates.
- Second line: `src/lib/whatsapp-sales-api.ts` + `sales_whatsapp_*` collections — a fixed second global number, implemented by **code duplication** (this is the tell that "a second brand today = forking files").
- Settings/UI: `src/lib/whatsapp/settings.ts` (Firestore singletons under `whatsapp_settings`) + `src/app/dashboard/whatsapp/settings/page.tsx`.

**(c) How to evolve it.** Route inbound **by number, not by assumption**. The Meta payload already carries `metadata.phone_number_id`; today it is captured but never used to select credentials. Build a `channel_numbers` registry mapping `phone_number_id → { orgId, credentials-ref, brandId }`, and have one shared webhook resolve tenant + credentials from that map. Kill the copy-paste "sales line" — a second number is a *row in the registry*, not a forked file. Onboard numbers through Meta **Embedded Signup** so each tenant brings its own WABA + number + payment method (the Tech-Provider architecture itself is described in `01-OVERVIEW.md` / `03-BUILD-PROMPT.md`).

**(d) Implementation notes.**
- Data model: `whatsapp_conversations`/`whatsapp_messages` → `organizations/{orgId}/conversations` + `.../messages`, each carrying `orgId`, `channelNumberId`, `brandId`. Message doc id stays `wamid` (preserve the dedup guarantee — do not change the keying, or double-sends return).
- Credentials: `WHATSAPP_ACCESS_TOKEN` / `_PHONE_NUMBER_ID` / `_BUSINESS_ACCOUNT_ID` move into the per-tenant encrypted secret record, resolved by the incoming `phone_number_id`.
- **Webhook signature / verify (get this right — it is the core official-channel multi-tenancy mechanic).** The Tech Provider owns **one Meta app**, so there is exactly **one `META_APP_SECRET` + one verify token**, both configured **once** on the app's callback URL (the GET handshake). Every tenant's WABA is subscribed to that single app via Embedded Signup; the per-inbound tenant is resolved from `metadata.phone_number_id` through the `channel_numbers` registry. There is **no** per-tenant app secret and **no** per-number verify token — per-session webhook secrets are a WAHA-gateway concept (§1.2), not an official-channel one. Move R2 logging fully into `after()` so fast-path Firestore work stays under Meta's webhook timeout at multi-tenant load.
- Plan gating: number of connected official numbers = a hard plan limit enforced at registry-insert time.

---

### 1.2 WhatsApp Inbox — WAHA Gateway (unofficial / personal-number) channel

**(a) What it is.** QR-linked WhatsApp-Web sessions that mirror moderators' *personal* numbers into the same inbox, hosting **many dynamic brands on one transport** — the closest thing to multi-tenancy that already exists in the codebase.

**(b) How it works today.**
- Transport: `src/lib/gateway/waha-client.ts` (WAHA REST client — QR fetch, media download, session API; global `WAHA_BASE_URL`/`WAHA_API_KEY`).
- Provisioning: `src/app/api/waha/sessions/route.ts` creates sessions with per-brand metadata + a per-session webhook (`WAHA_HOOK_URL`, `WAHA_WEBHOOK_HMAC_KEY`), persisting to `gateway_sessions`; admin UI at `src/app/dashboard/whatsapp/numbers/page.tsx`.
- Persistence: `src/lib/gateway/save.ts` — conversation id `${session}__${phone}`, message id `waha:${session}:${id}` (Admin-SDK dedup writes).
- Brand model: `src/lib/types/gateway.ts` (`GatewayBrand`, `GatewaySession`, `GatewayMessage/Conversation` add `transport`+`brandId`+`channelNumberId`); seeds in `src/lib/gateway/brands.ts` (`cveeez`, `promptmaster`, `makkah-store`, `wazaef`).

**(c) How to evolve it.** This subsystem is the **backbone for both multi-tenant number onboarding AND the "unofficial channel" product story.** Generalize `gateway_sessions` from "one company's brands" to "one *tenant's* connected personal numbers." Keep it strictly **reply-first / human-in-the-loop** and opt-in — proactive outreach on unofficial gateways bans at **15–30%/yr**, reply-only at **<2%/yr** (market research). Isolate the transport per tenant (WAHA base URL / API key resolved per tenant, or per-tenant WAHA workspace) so one tenant's ban or rate-limit can't cascade.

**(d) Implementation notes.**
- Data model: `gateway_*` collections → org-scoped; `GatewayBrand.officialChannel` union (`'cveeez'|'promptmaster'`) becomes a free `brandId` reference into the tenant's brand registry (kill the hardcoded literals).
- Credentials: `WAHA_BASE_URL`/`WAHA_API_KEY`/`WAHA_HOOK_URL`/`WAHA_WEBHOOK_HMAC_KEY` → per-tenant secret record.
- **Risk gating is a product-design decision, not a disclaimer.** Because reply-only bans at <2%/yr while proactive outreach bans at 15–30%/yr (§(c)), **reply-first is enforced server-side** — the gateway send path rejects tenant-initiated/outreach sends and only permits replies inside an active human-in-the-loop conversation. Pair that with an explicit at-your-own-risk consent gate and a plan-gated cap on number-of-gateway-sessions.
- Reuse the existing brand-scoping (`allowedBrands[]`) as the seam for per-user tenant/brand membership.

---

### 1.3 AI Auto-Reply Engine & Co-Pilot

**(a) What it is.** The crown-jewel module: an AI that either **auto-sends** replies or **suggests** them (co-pilot) — generated to sell like a low-pressure Egyptian-dialect human moderator, wrapped in a deep safety/dedup guard stack, with multi-provider resilience.

**(b) How it works today.**
- Core pipeline: `src/app/api/whatsapp/webhook/handlers/ai-handler.ts` (~1,543 lines) — assignment, escalation, debounce, context build, generation, auto-send gating, pre-send guards, send.
- Generation: `src/ai/flows/whatsapp-ai.ts` (`generateAutoReply` with pricing/persona prompt, `extractClientInfo`, `summarizeConversation`, `translateMessage`); rotation `src/ai/gemini-rotation.ts` (per-(model,key) failover, quota/503 cooldowns); `src/ai/genkit.ts` + `src/lib/gemini-keys.ts` (Gemini key pool, the **primary** engine and the only one auto-sent by default).
- **Text-reply fallback chain** (`src/lib/ai-fallback.ts`, verified against the real code path): when the Gemini pool is exhausted, `runFallbackChain` goes **Gemini pool → DiffusionGemma → MiniMax-on-OpenCode-Zen → deterministic canned reply**. `generateDiffusionGemmaReply` (imported at `whatsapp-ai.ts`) is a fast local-Arabic model returning clean Egyptian Arabic in ~0.7s and is **TRUSTED for auto-send** (`ai-handler.ts` explicitly auto-sends Gemini + DiffusionGemma + deterministic); MiniMax-on-Zen is **suggestion-only unless `ALLOW_FALLBACK_AUTOSEND`**. **Groq and NVIDIA are NOT in the text-reply waterfall** — Groq powers audio transcription (`src/lib/audio-transcribe.ts`) and payment-screenshot vision (`src/lib/payment-analyzer.ts`); do not conflate them with the reply chain.
- Guard stack (largely tenant-neutral logic, the most reusable asset): opt-out (`src/lib/whatsapp/opt-out.ts`), toxicity filter, PII detection, skip-rules, FAQ cache, 18s debounce with Firestore pending-stamp, hallucination-guard (price/claim validation + Arabic-digit normalization), repeat-loop guard, human-handoff guard, final fresh re-read of escalated/paused/opted-out state.
- Selling knowledge (RAG): `successful_sales_examples` + `negative_examples`, `ai_starred_replies` (starred moderator replies), `src/lib/field-knowledge.ts` (ATS/HR/Gulf, keyword-gated), linkedin-knowledge, objection-playbook, returning-client memory, lead scoring, A/B price-strategy directive.
- Co-pilot (suggestion-only) variants: `src/lib/messenger/ai-suggestion.ts`, plus `gateway_ai_suggestions` / `sales_ai_suggestions` and `whatsapp_ai_suggestions`.
- Auto-send decision: confidence threshold + provider-quality gate (Gemini / DiffusionGemma / deterministic → auto-send; MiniMax-on-Zen → suggestion-only unless `ALLOW_FALLBACK_AUTOSEND`).

**(c) How to evolve it.** The **structure ports as-is**; only the *content* becomes per-tenant. Externalize brand persona, pricing block, payment block, wallet numbers, the hardcoded `'cveeez'` brand (~10 sites in `ai-handler.ts`), and the RAG/knowledge corpora into a per-tenant "AI brain" config. Give each tenant its own knowledge base (`successful_sales_examples`, starred replies, objection playbook, custom instructions). Swap the global key pool for either **per-tenant AI keys** or a **metered shared platform pool with per-tenant quota/accounting** — critical because today's module-global circuit breakers mean one tenant's quota exhaustion trips cooldowns for everyone.

**(d) Implementation notes.**
- Data model: per-tenant AI config doc (`organizations/{orgId}/ai_config`) holding persona, pricing, payment methods, confidence threshold, auto-send flag, knowledge-base refs; per-tenant `successful_sales_examples`/`negative_examples`/`starred_replies`.
- Isolation: partition the gemini-rotation circuit breakers **per tenant** (or per key-owner) so cooldowns don't cross tenants.
- Metering: count AI calls/tokens per tenant and reserve quota **before** the billable call. **Do this stack-native first** — a Firestore transactional distributed-counter (shard the counter to avoid the 1-write/sec hot-doc limit) needs no extra infrastructure and matches the rest of this system. Introduce a Redis/Upstash atomic read-and-reserve counter **only if** per-call pre-reserve latency on the hot inbound path becomes measurable at scale (it is the sole non-Firestore runtime dependency in this plan, so justify it with data, don't adopt it by default). Fail **closed** on hard caps.
- Plan gating: **co-pilot suggestions** available at a lower tier; **auto-send** at higher tiers; **voice replies** and **advanced RAG/knowledge base** at the top tiers. Kill switch per tenant.
- Keep `wamid` dedup + debounce pending-stamp keying intact when re-pathing docs (non-idempotent send path — see risk in code map).

---

### 1.4 CRM — Clients, Dossier, Lead Scoring & Pipeline

**(a) What it is.** Two customer records — a buyer-oriented `clients` record (tier/spend, derived from tasks) and per-conversation threads — plus two lead concepts (a heuristic 0–100 buying-intent **score** and a manual sales **pipeline**), a funnel tracker, and a "client 360" dossier for designers.

**(b) How it works today.**
- Clients: `src/lib/clients-service.ts` (find/create/upsert, `updateClientStats`, `getClientsWithTasks`, `getClientTasks`); `Client` type + tier ladder (`calculateClientTier`) in `src/lib/types/task.ts`.
- Conversation↔client join: fuzzy Egyptian phone reconciliation (0XX ↔ 20XX) in `findClientByPhone` (`src/lib/whatsapp/conversations.ts`).
- Lead **score**: `src/lib/lead-scoring.ts` (last 30 inbound messages vs hardcoded Arabic POSITIVE/NEGATIVE keyword signals + volume/response-speed → cold/warm/hot/on_fire; persisted on the conversation).
- Lead **pipeline**: `leads` collection (`new→in_conversation→thinking→sold→lost`) via `src/lib/whatsapp/pipeline.ts` + `/api/whatsapp/lead-status`; surfaced in `src/components/whatsapp/client-info-panel.tsx` (fed by `/api/whatsapp/client-info`).
- Funnel: `src/lib/funnel-tracker.ts` (idempotent `conversion_events` per conversation+stage; `getFunnelStats` drop-off).
- Dossier: `src/lib/client-dossier.ts` (`loadClientDossier` — reference client, all tasks, deduped attachments, completeness score, totals).

**(c) How to evolve it.** Generic CRM logic — externalize the **market-specific dictionaries** (Arabic keyword lists, Egyptian phone normalization, tier thresholds, funnel-stage regex) into per-tenant config so a non-Egypt tenant isn't stuck with cveeez's keywords. Fix the known UI bug (client-info-panel renders `new/contacted/qualified/proposal/won/lost` while real data is `new/in_conversation/thinking/sold/lost`) during the rebuild. Make lead-status/notes/client-info routes cover *all* channels (they currently only map `cveeez`/`promptmaster`).

**(d) Implementation notes.**
- Data model: `clients`, `leads`, `conversion_events` → org-scoped, `orgId` on every doc; composite indexes get `orgId` as leading key.
- Config: per-tenant `crm_config` (lead-score keyword sets, tier thresholds, funnel-stage rules, phone-format/locale).
- Scale: replace full-collection scans (`getAllClients`, `getClientsWithTasks` load all clients+tasks+users into memory) with tenant-scoped, indexed, paginated queries.
- Plan gating: basic client list = all tiers; **lead scoring + funnel analytics + dossier** at Growth/Pro.

---

### 1.5 Unified Multi-Channel Inbox (WhatsApp + Messenger + Gateway)

**(a) What it is.** One inbox merging **four** channel stacks — cveeez WhatsApp, PromptMaster WhatsApp, Facebook Messenger, and the WAHA gateway — each in its own Firestore collection-pair, reconciled client-side.

**(b) How it works today.**
- Shell: `src/app/dashboard/whatsapp/page.tsx` runs **four independent `onSnapshot` listeners**, tags each doc with a synthetic `channel`, merges + sorts by `lastMessageAt`, with channel/moderator/brand filters + a "my conversations" toggle.
- Channel registry: `src/lib/channel-config.ts` — static map of the 4 channels with fixed collection names, API endpoints (`send`/`ai`/`aiSuggestion`/`upload`/`conversations`/`leadStatus`), colors, feature flags (`enableTasks`, `enableRegisterSale`).
- Messenger: `src/lib/messenger/save-message.ts` (PSID-keyed), `src/app/api/messenger/webhook/route.ts` (HMAC via `META_APP_SECRET`), `src/lib/messenger/ai-suggestion.ts` (suggestion-only), `src/lib/messenger/sendpulse.ts` (SendPulse↔PSID bridge, RESPONSE→HUMAN_AGENT fallback), `/api/messenger/conversations`.
- Access: `ALLOWED_ROLES` + brand-scoped visibility via `conversationBrand()` and `user.allowedBrands`.

**(c) How to evolve it.** Make `CHANNELS` a **per-tenant, data-driven registry** resolved at runtime (collections/endpoints/branding/flags), instead of a compile-time constant. Replace the 4-unbounded-listener client merge (a cost/perf risk — up to ~4×1000 docs re-rendered) with a **server-side unified-inbox query** paginated per tenant. Keep the channel-agnostic `Conversation`/`Message` shape as the canonical multi-tenant thread schema. **Critically for Messenger:** drop the **SendPulse bridge** (`src/lib/messenger/sendpulse.ts`, `SENDPULSE_CLIENT_ID/SECRET/FB_BOT_ID` — a cveeez-specific third-party account) and move to Meta's **native Messenger Send API with a per-page access token per tenant**. SendPulse is not per-tenant provisionable; keeping it would force every customer onto cveeez's own SendPulse bot — the single biggest multi-tenant blocker in this stack.

**(d) Implementation notes.**
- Data model: unify per-channel collections into org-scoped `conversations` carrying a `channel` + `channelNumberId` discriminator (or keep pairs but org-anchored). Add explicit rules for the collections that currently have *none* (`whatsapp_sales_conversations`, `messenger_meta`, etc.) or they silently break under tenant rules.
- Routing: the single official webhook legitimately keeps **one `META_APP_SECRET`** (one Tech Provider app — see §1.1(d)); the change here is **not** a per-tenant secret but adding **`phone_number_id` / `page_id` → tenant resolution** at POST time so one shared webhook fans each inbound to the right org. Messenger resolves tenant by `page_id` + per-page token.
- Plan gating: number of channels enabled (WhatsApp official / gateway / Messenger) by tier.

---

### 1.6 Tasks & Workflow (Work-Order Pipeline)

**(a) What it is.** An order/task pipeline with lifecycle stages, an AI-scored auto-assignment engine, SLA nudges, WhatsApp task alerts, and a payment-gated delivery step — reusable as a generic work-order module for any service agency.

**(b) How it works today.**
- Lifecycle: `new → in_progress → submitted → to_review → done` (+ revision/rejected/cancelled) — `src/components/tasks/WorkflowProgressBar.tsx`; list at `src/app/dashboard/tasks/page.tsx` (role-scoped query, client-side filter/sort/pagination, Arabic job-title synonym search).
- Smart assignment: `src/lib/task-assignment.ts` (score = base 100 + expertise − rejection − load + speed + admin priority; hard blocks on daily cap and "trainee → ATS-only for 2 weeks"); UI `src/components/tasks/SmartAssignment.tsx`.
- Alerts/SLA: `/api/whatsapp/task-assign` (+ task-trigger/review/send/comment/rush/messages family); crons `src/app/api/cron/task-start-now/route.ts` + task-due-soon (dedup via `designerStartNowAlertAt`).
- Conversation link: `src/lib/task-link.ts` → `/api/tasks/link-conversation`.
- Delivery gate: `src/app/api/tasks/deliver/route.ts` (only writer of delivery fields/statuses; enforces paid ratio — see 1.7).

**(c) How to evolve it.** Generalize the CV-specific bits: `ServiceType`/ATS expertise → configurable **skill tags**; trainee/`maxDailyTasks` policy → per-tenant assignment rules; Arabic job-title synonyms → per-tenant/locale. Everything else (scoring load-balancer, lifecycle, alerts) is portable.

**(d) Implementation notes.**
- Data model: `tasks`, `taskComments`, `rejections`, `timeEntries` → org-scoped; denormalized client fields on tasks must be re-keyed consistently to avoid cross-tenant bleed.
- Config: per-tenant `workflow_config` (stages, skill catalog, assignment weights, daily caps, trainee rules).
- Plan gating: tasks/workflow is an **agency/ops** feature — Growth+; smart auto-assignment + SLA alert automations at Pro.

---

### 1.7 Accounting, Payments, Matching, Invoices & Payroll

**(a) What it is.** The finance engine: multi-source payment ingestion (bank/wallet SMS, Kashier card/wallet webhook, WhatsApp payment screenshots analyzed by AI) normalized into one payments collection, an "anchor + evidence + gate" auto-matcher, a **payment-gated delivery** rule, invoicing, and a configurable profit-split **payroll** engine.

**(b) How it works today.**
- Ingestion fan-in → `sms_payments`: `src/app/api/sms-payments/route.ts` (Android forwarder, `SMS_API_KEY`), `src/app/api/kashier/webhook/route.ts` (HMAC-verified card/wallet), `src/lib/payment-analyzer.ts` (Groq+Gemini vision on screenshots). Parsers: `src/lib/payment-sms-parse.ts`.
- Auto-matcher: `src/lib/server/payment-matcher.ts` (payer-phone=40 hard signal, amount=35, name≤15, recency=10; auto-confirm only with a hard signal + single hard candidate + score≥75; else "claimed" for human approval; idempotent via `appliedPaymentRefs`).
- Manual linking: `src/lib/sms-matching-service.ts` → `/api/tasks/link-payment` (Admin-SDK transaction, one-payment-to-one-task); additional payments via `/api/tasks/add-payment`.
- Delivery gate: `/api/tasks/deliver` enforces `paid/total ≥ DELIVERY_MIN_PAID_RATIO` (default 0.5), free tasks and audited admin override allowed.
- Invoices: `src/lib/invoice-service.ts` (`INV-{year}-NNN`, tax/discount, `createInvoiceFromTask`).
- Payroll: `src/lib/payroll.ts` (single versioned formula — designer 30% + moderator 20% + owner 50% of net profit, 18% ad-VAT, rating bonuses, June-2026 model cutoff), consumed identically by `src/app/dashboard/accounting/page.tsx` and `/api/my-earnings`.
- Types/const: `src/lib/types/financial.ts`, `src/lib/constants.ts` (Vodafone Cash wallet numbers), `src/lib/tz.ts` (`Africa/Cairo`).

**(c) How to evolve it.** This is a **major differentiator** (see §3) — nobody bundles accounting/payroll with a WhatsApp inbox. Externalize everything hardcoded to cveeez: VAT rate (0.18), currency (EGP), timezone (Cairo), wallet/receiver numbers, the profit-split constants, the invoice sequence prefix. Turn the SMS-parser regex sets into **provider/region plugins**. Turn payroll into a **per-tenant configurable compensation engine** (roles that earn a share, percentages, fixed salaries, bonus rules). Add pluggable gateway connectors (Kashier + Paymob/Fawry/Stripe-via-MoR) as per-tenant payment connectors following the Kashier "ingest→match" template.

**(d) Implementation notes.**
- Data model: `sms_payments`, `invoices`, `salaries` (currently one whole-company mega-doc per month — must shard per tenant, ideally per employee), `payroll_entries`, `payment_verifications` → org-scoped; invoice numbering per tenant (global sequence would collide across tenants).
- Config: per-tenant `finance_config` (VAT, currency, tz, wallet numbers, delivery ratio, matcher weights/tolerance, `AUTO_MATCH_ENABLED`), per-tenant `payroll_config`.
- Credentials: `SMS_API_KEY`, `KASHIER_PAYMENT_API_KEY`, FB ad-account creds → per-tenant secrets. Replace shared static GET-in-URL SMS key with per-tenant rotating secret.
- Reconcile the two ledgers (task financials vs `invoices`) that currently drift.
- Plan gating: invoicing at Growth; **payment matching + payment-gated delivery + payroll** at Pro/Enterprise.

---

### 1.8 Reports & Financial Dashboards

**(a) What it is.** Decision dashboards derived from authoritative task/payment data: daily/period profit, receivables aging, and an executive summary cockpit.

**(b) How it works today.**
- `src/app/dashboard/daily-profits/page.tsx` — revenue/profit by day/week/month/custom; ad spend from FB or manual; `×1.18` VAT and 0.2/0.3/0.5 split; payment-method breakdown.
- `src/app/dashboard/receivables/page.tsx` — AR aging on `tasks` with `paymentStatus in unpaid/partial`; buckets 0-30/31-60/61-90/90+ (bad debt).
- `src/app/dashboard/reports/page.tsx` — exec KPIs (collected, invoiced, `net = collected − ad×1.18`, ROI, collection %, receivables, overdue, top performers), role-scoped, CSV/PDF.

**(c) How to evolve it.** Reads become tenant-scoped; the `×1.18`/split constants come from `finance_config`. Add per-tenant currency/locale formatting. For scale, feed from **nightly rollup docs** (same pattern as moderator rollups) rather than rescanning tasks.

**(d) Implementation notes.**
- Data model: reports read only org-scoped tasks/payments; add `organizations/{orgId}/daily_rollups` for cheap long ranges.
- Plan gating: basic profit/receivables at Growth; **executive cockpit + exports** at Pro.

---

### 1.9 Moderators — Live Presence, Attendance, Sessions & Performance

**(a) What it is.** A team-operations suite: real-time "who's online" presence, attendance reconstructed from work activity vs shift schedules, work-session logs, coverage/late alerts, and a heavy sales-performance analytics engine (live + nightly rollups).

**(b) How it works today.**
- Presence: `src/app/api/moderator/heartbeat/route.ts` writes `moderator_presence/{uid}`; live status derived at read time (`src/lib/moderator-presence-utils.ts`).
- Live board: `src/app/api/moderators/live/route.ts` (Admin-SDK join of users + presence + today's `activities`, 15s cache + inflight coalescing) → `src/app/dashboard/moderators-live/live-board.tsx`.
- Sessions: `src/lib/moderator-sessions.ts` (reconstruct work day from engagement events, 30-min gap).
- Attendance: `src/lib/attendance-compute.ts`, `src/lib/attendance-daily.ts` (Cairo-absolute, present/partial/absent/off by ≥60% adherence), `src/lib/attendance-snapshot.ts` (durable `attendance_daily/{date}` snapshots), `/api/moderators/attendance` + `/override`.
- Shifts: `src/lib/shift-service.ts`, `src/lib/shift-types.ts` (`DEFAULT_SHIFT_CONFIG`), single global `shift_settings/config` edited at `src/app/dashboard/shifts/page.tsx`; alerts `src/lib/moderator-alerts.ts` (coverage-gap + late-login, throttled via `alert_throttle`).
- Performance: `/api/moderator-performance` + `src/lib/server/moderator-stats.ts` (scans tasks/leads/conversations/messages/feedback into per-moderator KPIs; `BRAND_OFFICIAL` brand→collection map) → `src/app/dashboard/moderator-performance/page.tsx`; nightly `src/app/api/cron/moderator-daily-rollup/route.ts` writes `moderator_daily_stats/{day}`.

**(c) How to evolve it.** The presence/attendance/shift/performance framework is **generic and highly reusable** — parameterize the timezone (`BUSINESS_TZ`), the shift model (single global doc → per-tenant/per-team config), and the activity source. The performance *framework* (one aggregator → live endpoint + nightly rollup + rollup-read scale path) ports directly; only the sales-specific metrics and the `BRAND_OFFICIAL` collection map need to become a per-tenant channel registry. Fix the TZ inconsistency (compute in local tz vs Cairo-absolute) by always using the tenant's configured tz.

**(d) Implementation notes.**
- Data model: `moderator_presence`, `activities`, `attendance_daily`, `moderator_daily_stats`, `shift_settings` → org-scoped; **add the missing `activities` firestore rule** (documented as silently blocking all activity logging) under tenant scope.
- Config: per-tenant `shift_config` + `presence_config` (heartbeat thresholds, adherence %).
- Plan gating: live board + attendance at Pro; **advanced performance analytics + commission** at Pro/Enterprise.

---

### 1.10 Training Academy (Staff Certification Platform)

**(a) What it is.** A walled-off training + certification platform that runs candidates through theory → AI sales-simulation → summative exam, with manager review, then provisions a passing candidate as a real staff account — a standout reusable asset that becomes a **customer-facing feature** (each tenant trains its own staff).

**(b) How it works today.**
- Isolated auth (no Firebase identity — "Approach B"): `src/lib/academy/auth.ts` (scrypt + HMAC-signed cookie tokens, `ACADEMY_TOKEN_SECRET`), `src/lib/academy/guard.ts`.
- Candidate lifecycle: `/api/academy/admin/candidates` (mint username + one-time password + invite link), `/api/academy/admin/activate` (`provisionStaffUser`, idempotent + audited).
- Stages: `/api/academy/exam/start` (theory), `/api/academy/sim/turn` (AI-customer simulation, 24-turn cap); grading `src/lib/academy/grading.ts` (weighted rapport/discovery/value/product/objection/close) + `src/lib/academy/hard-fails.ts` (deterministic violations) + `src/lib/academy/thresholds.ts` (PROVISIONAL cut scores, `academy_config/thresholds` no-redeploy tuning, Stage-3 shadow mode).
- Personas from real data: `src/lib/academy/persona-extractor.ts` (from `purchased`-tagged conversations) + `src/lib/academy/redact.ts` (PII redaction before any LLM); `src/lib/academy/question-bank.ts`.
- UIs: `src/app/dashboard/academy/page.tsx` (manager), `src/app/academy/welcome/page.tsx` (candidate). Types `src/lib/types/academy.ts`.

**(c) How to evolve it.** The **engine** (isolated candidate auth, staged exam→sim→summative, LLM-graded role-play with deterministic guardrails, PII redaction, adaptive-stopping, shadow-mode-with-human-approval, post-pass provisioning) is fully reusable. What must become per-tenant is the **domain content**: question bank, hard-fail rules (currently hardcode cveeez prices/guarantees), grading dimensions, and persona source (each tenant's own `purchased` conversations). The candidate cookie namespace and `provisionStaffUser` must be tenant-scoped.

**(d) Implementation notes.**
- Data model: `academy_*` collections → org-scoped; keep `academy_sessions`/`academy_questions` server-only (never Client SDK). Personas extracted only from the tenant's own conversations.
- Config: per-tenant `academy_config` (questions, hard-fails, thresholds, grading weights).
- Certification is **PROVISIONAL** — carry the same caveat; a tenant enabling "certified" gates must accept the calibration warning.
- Plan gating: premium **Enterprise** feature (or Pro add-on); optional per-seat/per-candidate metering.

---

### 1.11 Notifications (In-App Bell + FCM Push)

**(a) What it is.** In-app notification bell + Firebase Cloud Messaging push for task events, comments, alerts, and staff nudges.

**(b) How it works today.** `notifications` collection written by Cloud Functions (`functions/src/index.ts`) and API routes; FCM registration in `src/app/dashboard/layout.tsx`; per-user `fcmToken` on the user doc; team alerts via `team-alerts.ts` + push-fcm; diagnostics at `/api/notifications/push-diagnostic`.

**(c) How to evolve it.** Notifications become tenant-scoped and per-user; FCM sender credentials are per Firebase project (platform-level) but delivery is filtered by tenant membership. Add per-tenant notification preferences and channels (in-app / push / email / WhatsApp).

**(d) Implementation notes.**
- Data model: `notifications` → `organizations/{orgId}/notifications`, `orgId` + `userId` on every doc; suspend-tenant cascades to silence all its notifications.
- Plan gating: in-app bell all tiers; **push + WhatsApp/email alerting** at Growth+.

---

### 1.12 Customer Follow-Up (In-Window AI + Scheduled)

**(a) What it is.** Automated re-engagement of quiet leads — the newer engine sends **zero-template, in-service-window AI messages** (free under WhatsApp's 24h window), stage-aware and quiet-hours gated — a direct cost wedge against message-markup competitors.

**(b) How it works today.**
- Smart engine: `src/lib/smart-follow-up-engine.ts` (stages cold_silent/details_no_buy/price_ghost/post_sale, in-window only, quiet-hours gated) + `src/lib/follow-up-ai.ts` (per-segment Gemini copy, guarded by `validateAiReply`).
- Crons: `src/app/api/cron/smart-follow-up/route.ts` (hourly, `?dryRun=1`) and legacy `src/app/api/cron/follow-up/route.ts` (static messages for `thinking` leads).
- Scheduled/task-template messages drain opportunistically via `process-scheduled` on every webhook; settings via `getFollowUpSettings`/`getSmartFollowUpSettings`.

**(c) How to evolve it.** Consolidate the two overlapping follow-up systems into one per-tenant engine. Externalize segment briefs, quiet-hours, timezone, and stage rules per tenant. This is where the **in-window free-message** economics become a headline selling point (§3).

**(d) Implementation notes.**
- Data model: `scheduled_messages`, follow-up state on conversations → org-scoped.
- Config: per-tenant `followup_config` (segments, copy, quiet hours, tz, cadence).
- Crons: today one global `CRON_SECRET` runs one company's jobs — shard crons per tenant (iterate tenants) or move to per-tenant scheduled jobs; fan out safely with per-tenant rate limits.
- Plan gating: in-window follow-up at Growth; **smart stage-aware AI follow-up** at Pro.

---

### 1.13 Per-Brand Access Control, Media Libraries & Catalog Folders

**(a) What it is.** Row-level access so moderators only see the brands they're assigned to, plus per-brand media libraries, quick replies, and catalog folders (media albums with paced batch send) on the gateway.

**(b) How it works today.**
- Access: `src/lib/whatsapp/brand-access.ts` (`allowedBrands[]` on the user doc, `canAccessBrand`/`accessibleBrands`; empty = all brands; `conversationBrand` maps channel→brand). Assigned in `src/app/dashboard/users/[id]/edit/page.tsx`.
- Media/quick replies/catalog: `media_library`, gateway per-brand libraries + quick replies, catalog folders (`gateway_media_folders`, `gateway_media_throttle`, `gateway_send_locks`), `list_templates` + `list_template_sent_log`.
- Note (from code map): `allowedBrands` scoping is enforced in **UI only** — not yet in Firestore rules (Phase-2 deferral), so a scoped moderator can still read all brand data at the DB layer.

**(c) How to evolve it.** `allowedBrands[]` is structurally the exact primitive needed for per-user **tenant membership** — generalize "brand" scoping into "tenant + brand" scoping and **enforce it in security rules**, not just the UI (close the documented leak). Media libraries and catalog folders become per-tenant, per-brand, stored in tenant-prefixed R2 paths.

**(d) Implementation notes.**
- Data model: `media_library`, `gateway_media_*`, `list_templates` → org-scoped; storage paths tenant-prefixed in R2 (today one shared bucket, no tenant prefix = cross-tenant file risk).
- Rules: add tenant + brand predicates with a matching `where` filter on list queries (the documented LIST-vs-per-doc trap — a per-doc `brandId in [...]` rule rejects unconstrained list queries).
- Plan gating: media library + quick replies at Growth; **per-brand access control + catalog folders + multi-brand routing** at Pro/Enterprise (the "agency" superpower).

---

## 2. Feature → Plan-Tier Mapping

This table is a pure **feature-unlock** matrix (✅ / — ) plus **relative** channel gating (`1` / `multi` / `custom`). It intentionally carries **no numeric seat/number/quota ceilings** — those live authoritatively in `01-OVERVIEW.md` (the entitlements model) so they never drift between files. Tiers gate: number of WhatsApp numbers, number of seats, official-vs-gateway channel, and which modules unlock.

| Feature | Basic | Growth | Pro | Enterprise |
|---|:---:|:---:|:---:|:---:|
| **Official WhatsApp inbox (Cloud API)** | ✅ 1 | ✅ multi | ✅ multi | ✅ custom (verification-gated) |
| **WAHA gateway (unofficial personal-number)** | — | ✅ risk-gated | ✅ | ✅ |
| **Facebook Messenger channel** | — | ✅ | ✅ | ✅ |
| **Unified multi-channel inbox** | ✅ (single channel) | ✅ | ✅ | ✅ |
| **AI co-pilot (suggestions)** | ✅ | ✅ | ✅ | ✅ |
| **AI auto-reply (auto-send)** | — | ✅ | ✅ | ✅ |
| **AI voice replies + advanced RAG/knowledge base** | — | — | ✅ | ✅ |
| **Per-tenant AI persona / custom instructions** | ✅ | ✅ | ✅ | ✅ + tuning |
| **CRM: clients + tiers** | ✅ | ✅ | ✅ | ✅ |
| **Lead scoring + funnel analytics + client dossier** | — | ✅ | ✅ | ✅ |
| **Tasks & workflow (work-order pipeline)** | — | ✅ | ✅ | ✅ |
| **Smart auto-assignment + SLA alert automations** | — | — | ✅ | ✅ |
| **Invoicing** | — | ✅ | ✅ | ✅ |
| **Payment matching (SMS/wallet/screenshot) + payment-gated delivery** | — | — | ✅ | ✅ |
| **Payroll / compensation engine** | — | — | ✅ | ✅ |
| **Reports: daily profit + receivables** | — | ✅ | ✅ | ✅ |
| **Executive cockpit + exports** | — | — | ✅ | ✅ |
| **Moderators live board + attendance + shifts** | — | — | ✅ | ✅ |
| **Advanced performance analytics + commission** | — | — | ✅ | ✅ |
| **Customer follow-up (in-window AI)** | — | ✅ | ✅ | ✅ |
| **Smart stage-aware AI follow-up** | — | — | ✅ | ✅ |
| **Per-brand access control + multi-brand routing** | — | — | ✅ | ✅ |
| **Media library + quick replies + catalog folders** | — | ✅ | ✅ | ✅ |
| **Training Academy (staff certification)** | — | — | add-on | ✅ |
| **Notifications: in-app bell** | ✅ | ✅ | ✅ | ✅ |
| **Notifications: push + WhatsApp/email alerting** | — | ✅ | ✅ | ✅ |
| **White-label branding (logo/colors/domain)** | — | partial | ✅ | ✅ full |
| **Seats (team members)** | single | team | team | custom |
| **Data residency / dedicated DB isolation** | — | — | — | ✅ |

*All exact number/seat ceilings and AI usage quotas are defined and enforced as hard plan limits in `01-OVERVIEW.md`; this table only shows which features unlock and relative channel scope.*

---

## 3. Key Differentiators (vs Competitors)

Each differentiator is tied to a **named competitor weakness** from the market research.

### 3.1 Arabic / Egyptian-first product (not "also supports Arabic")
The entire UX, templates, and AI reply engine are native Egyptian/Gulf dialect — the app is already RTL-first with dialect-tuned prompts (`whatsapp-ai.ts`, `field-knowledge.ts`).
**Beats:** Wati, Respond.io, Interakt, AiSensy, Gallabox, Trengo, Freshchat — all **English-first with bolt-on Arabic**; the Arabic-native players (WideBot, Arabot, Unifonic, Cequens) are **enterprise chatbot/CPaaS**, not self-serve SMB inbox+CRM suites. This lane is open.

### 3.2 AI that sells like your best human moderator — grounded in real winning chats
Not a generic bot: the reply engine is trained on `successful_sales_examples`, starred moderator replies, and objection playbooks, delivering low-pressure Egyptian-dialect closing (حضرتك/يا فندم, one question at a time, 50/50 deposit, discounts escalated to management), wrapped in a hallucination/PII/toxicity guard stack.
**Beats:** the generic "AI Agents" of **Respond.io / Gallabox / Wati** and the enterprise NLP of **WideBot / Arabot** — none replicate a relatable, dialect-aware human *closer*.

### 3.3 Dual official + unofficial channel, governed in one inbox
One inbox + CRM over both a compliant **BSP official number** AND moderators' **personal (WAHA gateway) numbers**, with human-in-the-loop, reply-first safety and per-brand governance (`gateway_sessions`, `brand-access.ts`).
**Beats:** official BSPs (**Wati, Respond.io, Gallabox, WideBot, Cequens**) that **ignore personal numbers**, and raw unofficial gateways (**Ultramsg, Whapi, WAHA**) that are ungoverned and ban-prone. This combination is genuinely unoccupied.

### 3.4 Built-in accounting + collections + payroll for agencies
WhatsApp sale → CRM → invoicing/collections → **auto-matched payments** (SMS/wallet/Kashier/screenshot) → **payment-gated delivery** → designer/moderator **payroll** — one product (`payment-matcher.ts`, `invoice-service.ts`, `payroll.ts`, `tasks/deliver`).
**Beats:** everyone. **Zoho** comes closest with a *separate* Books; **Bitrix24** has tasks but no real accounting. No competitor ties the WhatsApp conversation to invoicing, collections and payroll in one place.

### 3.5 Per-brand access control + multi-brand routing (agency superpower)
Moderator work-window scoping, `allowedBrands[]` per-brand visibility, per-brand media libraries and catalog folders, and multi-brand routing on one transport — purpose-built for an agency running many client WhatsApp lines.
**Beats:** **Wati, Respond.io, Gallabox, AiSensy** — all **conversation-only** tools with **no per-brand team-ops layer** (no moderator work-window logging, per-brand row-level access, or multi-brand routing). Team-management/operations for multi-brand agencies is a **missing category** in the research; global tools focus on the customer conversation, not agency operations.

### 3.6 A training academy for the customer's own staff
Each tenant certifies its own moderators through theory → AI simulation (from *their own* winning chats) → exam → auto-provision (`academy/*`).
**Beats:** the same inbox vendors — **Wati, Respond.io, Gallabox, AiSensy** — and even the enterprise Arabic NLP vendors **WideBot / Arabot**: none ship a staff training/certification engine. It converts onboarding friction into a retention moat.

### 3.7 In-window AI follow-up (free-message economics)
Zero-template, in-service-window AI follow-ups (`smart-follow-up-engine.ts`) that ride WhatsApp's free 24h window instead of paid templates.
**Beats:** **message-markup fatigue** — Wati (+20%), Freshchat (+20%), Interakt (utility +39%), and Respond.io's **MAC pricing** that punishes contact growth. Our follow-up is cheap by construction, not billed per re-engagement.

### 3.8 Local billing in EGP where global tools force USD
We bill and collect in EGP via local rails, removing the FX/foreign-card friction global tools impose. (The pricing *mechanism* — pass-through vs prepaid credits — lives in `01-OVERVIEW.md`.)
**Beats:** the **local-billing gap** — global tools (Wati / Respond.io / Gallabox) bill in USD (FX/card pain), while only thin local resellers (Quali-D / WhatsTeam) bill in EGP but ship a **shallow feature set** (basic broadcast + inbox, no CRM/finance/team depth). We are the first *feature-rich* product with native local billing.

### 3.9 Operational payment integrity: auto-matcher + payment-gated fulfillment
Server-enforced "no delivery unless paid," idempotent multi-source payment matching with an evidence/gate scoring model, and an audited override path (`tasks/deliver`, `payment-matcher.ts`).
**Beats:** all WhatsApp-inbox competitors, which stop at the conversation and have **no CRM/finance depth** — none prevent unpaid fulfillment or auto-reconcile wallet/bank payments to orders.

### 3.10 Resilient, metered AI with an auto-send-grade Arabic fallback
The reply engine doesn't collapse when one provider is throttled: **Gemini pool (primary, auto-send) → DiffusionGemma — a fast local-Arabic fallback clean enough (~0.7s Egyptian Arabic) that we *trust it to auto-send* → MiniMax-on-OpenCode-Zen (suggestion-only) → deterministic canned reply**, all behind per-key/model circuit breakers (`gemini-rotation.ts`, `ai-fallback.ts`), evolvable into per-tenant metered quotas. (Groq/NVIDIA run separately for audio transcription and payment-screenshot vision — not text replies.)
**Beats:** single-provider bot platforms — most "AI Agent" add-ons degrade to a canned bot or silence under quota/outage, whereas we keep *auto-sending* in-dialect through a fallback tier, with honest per-tenant AI accounting instead of opaque hidden costs.
