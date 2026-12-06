# Sanad — Phase 0 audit

> **⚠️ HISTORICAL SNAPSHOT — 2026-11-19.** This audit describes the codebase as it was on 2026-11-19. Many findings have since been fixed or superseded by later DECISIONS.md entries and the 2026-12-05 audit (`docs/sanad/reviews/MUSE_AUDIT_2026-12-05.md`). Do not treat any statement here as current without checking the code. *(Banner added 2026-12-05, audit item B17.)*


**Date:** 2026-11-19 · **Scope:** read-only review of `cveeezDash-main` against `SANAD_BRIEF.md` v1 · **Branch at audit time:** `main` (clean except untracked `docs sanad/`, `pasted-text.txt`)

**How this was produced.** I read the code, the deploy files and the reference package. I made **no production Firestore reads**, no writes and no sends. I did not run `npm test` or `tsc`, because some suites may touch the network. Package licences and release dates come from the npm registry and Docker Hub on 2026-11-19. Anything I could not verify from the repo is marked *(unverified)* and repeated in section G.

**Bottom line**

1. **Extend the dashboard.** Build Sanad as a module inside it. The hosting, the scheduler pattern, the CV renderer, the transcription, the structured-LLM helper and the role/capability system are all there and reusable.
2. **One thing must not be shared: the WAHA instance.** Today every unofficial number runs in one WAHA container on the same 8 GB VPS as the app. They all post to one webhook with one HMAC key, and that webhook feeds the sales pipeline. Sanad's numbers need their own WAHA instance, ideally on a separate small VPS. This is the only §13 trigger that is true, and fixing it is an infrastructure change, not a separate service.
3. **Two facts break the brief's assumptions:**
   - **There is no Claude in the code any more.** Gemini runs on what the code describes as the free tier, with Groq, Zen and NVIDIA as fallbacks.
   - **WAHA mostly can't tell us the customer's phone number:** 399 of 400 gateway customers arrive as `@lid` with no phone.

   Both need a decision before Phase 1 (section G).

---

## A. What exists

### A1. Stack and deployment

| Item | Value | Where |
|---|---|---|
| Framework | Next.js **15.5.9**, React 18.3.1, TypeScript 5 (strict), Tailwind 3 | `package.json`, `node_modules/next/package.json` |
| Runtime | Node **22** (bookworm-slim) in Docker, `output: 'standalone'` | `Dockerfile` |
| Data | Firestore via `firebase-admin` **13.8.0** (server) and `firebase` 11 (browser); project `cveeezdashfinal` | `.firebaserc`, `src/lib/firebase-admin.ts` |
| Files | Cloudflare R2 (S3 SDK), **public** bucket URL | `src/lib/r2.ts`, `NEXT_PUBLIC_R2_PUBLIC_URL` |
| Hosting | **A server only.** Contabo VPS (8 GB), Docker, Caddy (TLS), blue/green app slots `app_a`/`app_b`, each capped at 1792 MB. Vercel was retired on 2026-09-18 | `deploy/vps/docker-compose.yml:14-16,43`, `deploy/vps/CUTOVER.md`, repo `CLAUDE.md` |
| Deploy | Push to `main` → GitHub Actions builds the image → `docker save` streamed over SSH → `rollout.sh` blue/green. `docs/**`, `firestore.rules` and `firestore.indexes.json` are path-ignored, so rules and indexes are deployed by hand | `.github/workflows/deploy-vps.yml:20-31` |
| Mobile | Capacitor Android shell (customer/staff app), FCM push | `capacitor.config.ts`, `android/` |

### A2. Processes that keep running

| Process | Where it runs | Notes |
|---|---|---|
| Next.js server | Docker slot a or b on the VPS | Long-lived Node process, so `after()` post-response work, in-memory caches and the in-memory API rate limiter (`src/lib/rate-limiter.ts`) all work. During a rollout **both slots run for a short time**, so a timer in one process is not a singleton. |
| WAHA | Container `waha` on **the same VPS**, started with `docker run`, not compose. Sessions volume `/opt/waha/sessions` | `docker-compose.waha.yml:25-30` is only the reference spec. WAHA takes about 4.7 GB of RAM with no limit (`deploy/vps/docker-compose.yml:14`). |
| Scheduler | System cron `/etc/cron.d/cveeez-dash` → `cron.sh` → `GET /api/cron/*` with `Bearer CRON_SECRET` on loopback. `flock` per route means no overlap. Requests can run up to 600 s | `deploy/vps/cveeez-dash.cron`, `deploy/vps/cron.sh`. **The VPS clock is UTC and the cron has no `CRON_TZ`** (`cveeez-dash.cron:98-103`). |
| Ops guards | `alert.sh` every 5 min (WhatsApp alert through the attendance WAHA session), `waha-guard.sh` every 2 min (restarts stuck sessions or **the whole container**), and `/opt/waha/selfheal.sh` (not in the repo) | `deploy/vps/alert.sh`, `deploy/vps/waha-guard.sh` |
| Queues | **No queue system** (no Redis, BullMQ or Cloud Tasks). Firestore-backed queues: `scheduled_messages` (`/api/cron/process-scheduled` every 10 min) and the campaign pacer `gateway_campaign_pacer` | `src/lib/whatsapp/process-scheduled.ts`, `src/lib/gateway/campaign-engine.ts` |
| Cloud Functions | Legacy v1 scheduled and trigger functions (`checkOverdueTasks`, `generateDailyReport`, …) | `functions/src/index.ts`. *(Whether they are deployed is unverified.)* |

### A3. WhatsApp

**Two transports:**

1. **Official Meta Cloud API.** Graph `v22.0` by default.
   - The CVeeez line (`WHATSAPP_PHONE_NUMBER_ID` → `whatsapp_conversations` / `whatsapp_messages`, webhook `/api/whatsapp/webhook`).
   - The PromptMaster line (`SALES_WHATSAPP_*` → `sales_whatsapp_*`, webhook `/api/whatsapp/webhook-sales`).
   - Files: `src/lib/whatsapp-api.ts`, `src/lib/whatsapp-sales-api.ts`, `src/lib/whatsapp/official-line.ts`. **Sanad must never import these.**
2. **Unofficial gateway: WAHA** (`devlikeapro/waha`, WEBJS engine). The reference pin is `latest-2026.7.1`. The code mentions running 2026.8.2 in September (`src/lib/gateway/waha-client.ts:371`). The latest upstream is `latest-2026.10.1` (2026-10-28), Apache-2.0. *(The live tag and the edition, Core or Plus, are unverified.)*

**WAHA details:**

- **Sessions.**
  - Sessions are WAHA sessions, one per number. `gateway_sessions/{session}` maps a session to a `brandId` and label (`src/lib/gateway/save.ts:112-128`).
  - Admin routes: `src/app/api/waha/sessions/*` (QR, pairing, reconnect, refresh-webhook).
  - Health: `session.status` webhook → `gateway_sessions.status` and `needsAttention`, plus admin alerts (`src/lib/gateway/session-alerts.ts`, `session-heal.ts`).
  - Gateway numbers are **company WhatsApp numbers** that moderators work on (owner correction, 2026-11-19; the header comment in `src/lib/gateway/gateway-autosend.ts:4-12` calling them personal accounts is wrong). A separate attendance session (`ATTENDANCE_WAHA_SESSION`) is configured, but on 2026-11-19 it had no session folder in WAHA (see `DECISIONS.md`).
- **Client.**
  - `src/lib/gateway/waha-client.ts` reads **one** `WAHA_BASE_URL` / `WAHA_API_KEY` at module load (`:8-9`), so it can't talk to a second WAHA instance without a small refactor.
  - `sendWahaText` paces sends like a human: seen + typing, a 600–1800 ms dwell, then send (`:306-343`). `sendWahaMedia` sends by URL (`:350-386`).
- **Webhook.**
  - `POST /api/waha/webhook`: one endpoint for **all** sessions, one global HMAC-SHA512 key, fail-closed (`src/app/api/waha/webhook/route.ts:31-45`).
  - Every inbound message is saved to `gateway_conversations` / `gateway_messages`. After the 200, it runs:
    - an AI draft (`:161`);
    - auto-assignment to a moderator (`:169`);
    - heat classification;
    - campaign opt-out handling, which **sends a confirmation** (`:173-197`).
  - There is already one precedent for routing by session before that pipeline: the attendance intercept (`:62-75`).
- **Addressing.**
  - In production, 399 of 400 gateway customers arrive as `@lid` and WAHA returns `pn: null` (`src/lib/gateway/save.ts:139-147`).
  - Conversations are keyed by lid when the phone is unknown. Unresolvable senders are quarantined (`gateway_quarantine`).
- **Rate limits** (all keyed by session):
  - `claimNumberSendSlot`: a transactional per-number daily cap of min(requested, **80**), a minimum gap, a 6 h halt after 3 failures, and **fail-closed**. It is shared by the AI, campaigns and follow-ups (`src/lib/gateway/gateway-autosend.ts:34,95-136`).
  - A 45 s per-conversation cooldown for the AI auto-send.
  - Campaign pacing: `perNumberDailyCap` 30 by default, a minimum gap, allowed hours, first-contact cap ≤ 10/day, and a 30-day campaign cooldown (`src/lib/gateway/campaign-store.ts`, `campaign-audience.ts:36`).
  - **The media limit** is `gateway_media_throttle`: a 1.5 s gap per conversation that **fails open** (`src/app/api/waha/send-media/route.ts:75-87`). For Sanad, the stronger pattern to copy is `claimNumberSendSlot`, not this one.
  - Opt-out detection for «قف» / STOP: `src/lib/whatsapp/opt-out.ts`, `src/lib/gateway/campaign-replies.ts`.
- **Polls.** No poll sending, and the webhook doesn't subscribe to `poll.vote` (events today: `message`, `message.any`, `message.ack`, `session.status`).

### A4. AI integration

- **Claude: none.** Commit `1f036f2` says "remove Claude/Anthropic entirely; migrate sales pipeline to Gemini". Comments: `src/lib/sales-ai-service.ts:3` ("no balance") and `src/lib/follow-up-ai.ts:11`. `src/ai/flows/claude-closing.ts`, which the repo `CLAUDE.md` names, no longer exists. `ANTHROPIC_API_KEY` is still in the production env but unused.
- **Gemini through Genkit** (`genkit` 1.25, `@genkit-ai/google-genai`).
  - Primary model `gemini-3.6-flash`, fallback `gemini-flash-latest`, both overridable by env (`src/ai/genkit.ts:21-22`).
  - Key pool: `GEMINI_API_KEY`, `GEMINI_API_KEY_n` (`src/lib/gemini-keys.ts`). Rotation: `src/ai/gemini-rotation.ts`.
- **Quota.** The code says this project runs on the **Gemini free tier**: "FIVE calls per day PER MODEL" (`src/lib/cv-v2/ai/structured-fallback.ts:4-10`) and "Enabling billing is what unlocks … a workable daily volume" (`src/lib/cv-v2/ai/models.ts:33-39`). *(Whether billing is on now is unverified.)*
- **Structured output.** `ai.definePrompt` with zod schemas, and `runStructuredWithFallback`, which goes Gemini → Groq → Zen → NVIDIA. It re-validates against the **same zod schema**, retries once and fails closed (`src/lib/cv-v2/ai/structured-fallback.ts`, `src/ai/gateway.ts`). This is the right base for the Sanad parser and tailor. `ai` (Vercel AI SDK 6) is in `package.json` but unused.
- **Multimodal.**
  - CV from a PDF or image: `src/ai/flows/cv-import-from-file.ts`, `cv-from-document.ts`.
  - Voice: `src/lib/audio-transcribe.ts` (Gemini, then Groq Whisper), `src/lib/transcribe-message.ts`.
- **Cost logging: none.** No token usage is written anywhere; there are only `maxTokens` settings. This has to be built (brief §10).
- **"AI Salesperson" pieces:**
  - `src/ai/flows/whatsapp-ai.ts` (official-line replies) and `src/app/api/whatsapp/webhook/handlers/ai-handler.ts`;
  - `src/lib/gateway/gateway-ai.ts` (gateway drafts) and `gateway-autosend.ts`;
  - `src/lib/brands/brand-ai.ts`, `src/lib/sales-ai-service.ts`, `src/lib/smart-follow-up-engine.ts`;
  - policy: `src/lib/whatsapp/ai-policy-gate.ts`;
  - `src/lib/hallucination-guard.ts`, which **checks prices only**.
- **Sender inventory guard.** `src/lib/automation-registry.ts` plus its test lists every file that sends to customers. A new sender fails the guard until it is registered, which is useful for Sanad's outbox.

### A5. Firestore

- **Size.** 121 collection paths are catalogued in the MCP registry (`src/lib/mcp/registry.ts:14-17`). There are 130 composite indexes (`firestore.indexes.json`) and about 1,100 lines of rules (`firestore.rules`).
- **Core collections:**
  - `clients`: name, phone, email, totalSpent, tier, …;
  - `tasks`, `sales`, `sms_payments`, `payment_verifications`, `invoices`, and the `money_*` ledger;
  - `whatsapp_*`, `sales_whatsapp_*`, `gateway_*`, `messenger_*`;
  - `users`.
- **Rules.**
  - There is no catch-all match, so **any collection without a rule is denied** to browsers. New `sanad_*` collections start closed.
  - `clients`: staff, or the customer's own record (`firestore.rules:104-108`). Staff means any non-`client` role (`:53-55`).
  - Conversations: `isPiiReader()` (admin, moderator, team_leader, moderator_manager) for official channels, `isGatewayReader()` for the gateway.
  - **Per-brand scoping is not enforced** for the gateway, by design (`firestore.rules:576-583`).
  - Most money, KPI and inventory collections are `if false` (Admin SDK only).
- **Admin SDK bypasses the rules.** Every API route checks access in code (`src/lib/api-auth.ts`), and so does the MCP registry (`src/lib/mcp/registry.ts:4-8`).
- **Cost history.** Read cost has been a recurring incident: `src/lib/firestore-errors.ts` handles quota exhaustion, there is a read meter in `src/instrumentation.ts`, and recent commits cut about 120k reads a day. A billing block in July 2026 prompted `FIREBASE_REMIGRATION_PLAN.md`.

### A6. Auth, roles, payments

- **Auth.** Firebase Auth. Roles: `admin`, `moderator`, `designer`, `client`, `team_leader`, `designer_manager`, `moderator_manager` (`src/lib/types/user.ts:62`).
- **API guards.** `requireOperator`, `requireStaff`, `requireAuthenticatedUser`, and `requireOperatorOrSecret` (which accepts `INTERNAL_API_SECRET` or `CRON_SECRET`) in `src/lib/api-auth.ts:9-176`.
- **Capabilities.** A capability system with presets, grants and revokes (`src/lib/access/capabilities.ts:304-315`). Sanad's moderator rights (`sanad.jobs.review`, `sanad.cv.review`, `sanad.admin`) fit here without a new role.
- **Kashier** (`src/app/api/kashier/webhook/route.ts`):
  - It verifies an HMAC over `signatureKeys`, with a trusted-IP fallback that records the payment as *unverified*.
  - It writes to `sms_payments`, and `runAutoMatch` matches payments **to tasks by phone** (`src/lib/server/payment-matcher.ts`).
  - Customers pay on **one static Kashier payment page** (`src/lib/pricing-config.ts:35`). There is no per-order link and no plan entitlement.
  - Site payments arrive through the HMAC bridge `src/app/api/bridge/payment-confirmed/route.ts`. The site cveeez.net is a **separate Firebase project and repo** (`src/lib/bridge/client.ts:4-8`).

### A7. MCP servers

- `/api/mcp-admin/mcp` (read, write, soft delete, `send_reply`) and `/api/mcp-viewer/mcp` (read only). Shared factory: `src/lib/mcp/server.ts`. OAuth and bearer auth: `src/lib/mcp/oauth.ts`, `auth.ts`.
- The registry is an allowlist. Unknown collections throw (`assertReadable`, `src/lib/mcp/registry.ts:2241`), and there is a hard block on the OAuth credential store.
- **Sanad tools can be added.** Add registry entries, and optionally a `registerSanadReadTools`. `sanad_oauth` must be blocked the same way as `MCP_OAUTH_COLLECTIONS`. Start read-only.

### A8. CV generation

- **The CV builder (cv-v2) is in this repo:** `src/lib/cv-v2/**`.
  - zod `ProfileSchema` / `DocumentSchema` (`src/lib/cv-v2/schema`);
  - an ATS scorer (`cv-v2/ats-score`) and lint (`cv-v2/lint`);
  - DOCX export;
  - AI flows: enrich, enhance bullet, summary, cover letter, ATS match, translate (`src/ai/flows/cv-v2-*.ts`).
- **It can render a CV from data to a PDF on the server.** `renderCvPdf({profile, document, language, atsMode})` in `src/lib/cv-v2/render/render-cv-pdf.ts`:
  - Puppeteer with the distro Chromium, embedded CID fonts and a real text layer, so Arabic shapes correctly and an ATS can read it;
  - a fit pass that re-renders tighter only when that saves a page;
  - a returned page count.
- **Limits:**
  - Chromium concurrency is `CV_MAX_CONCURRENT_BROWSERS` (default **2**), per process and shared with staff exports (`launch-browser.ts:110`).
  - The HTTP route `/api/cv-v2/render-pdf` is staff-only, so Sanad should call the function directly.

### A9. Tests, CI, lint, secrets, logging

- **Tests.** 121 standalone `tsx` suites in `src/lib/__tests__`, run by `npm test` (`scripts/run-tests.mjs`). They include `firestore-rules-intent`, `mcp-registry` and the sender-inventory guard. **No Firestore emulator** is set up: there's no `emulators` block in `firebase.json`, no `firebase-tools` dependency, and no test uses `FIRESTORE_EMULATOR_HOST`.
- **CI.** Only `deploy-vps.yml`. **Tests never run in CI.** Type checking happens inside `next build` (`next.config.ts:128-129`, `ignoreBuildErrors: false`).
- **Lint.** `ignoreDuringBuilds: false`, but there is no ESLint config and `eslint` isn't installed, so in practice there is no lint.
- **Secrets.**
  - `.env*` is gitignored. The runtime `.env` lives on the VPS (`/opt/cveeez-dash/.env`, bootstrapped by `deploy/vps/bootstrap-secrets.ps1`). `NEXT_PUBLIC_*` values come from GitHub secrets as build args.
  - `fix-r2-env.ps1`, which carried **live R2 credentials**, was committed on 2026-03-20 (`ede2257`) and deleted on 2026-09-13 (`e7c41f3`), so **it is still in git history**.
- **Logging and monitoring.**
  - `console` → Docker json-file logs (20 MB × 5); Caddy JSON access log; `/var/log/cveeez-cron.log`;
  - `alert.sh` (WhatsApp push), `gateway_health_alerts`, `ai_health_events`, the read meter, `/api/client-errors`;
  - no external error tracker or APM.

---

## B. Component table

Kinds: **Reuse** (as-is) · **Extend** (existing code changed or wrapped) · **New** (build new) · **OSS** (open-source package).

Sizes: S ≤ 1 day · M 2–3 days · L 4–5 days.

| # | Component (brief §) | Kind | Builds on | Size | Main risk |
|---|---|---|---|---|---|
| 1 | Moderator job-intake screen: paste text, screenshot or link; editable parsed fields (§5.1, R1) | New + Extend | Dashboard UI kit; image input like `cv-import-from-file.ts` | M | Moderators' speed decides supply; the UX must be fast |
| 2 | Post parser → strict JSON (§5.2) | Extend | `runStructuredWithFallback` + zod | M | **Gemini quota** (free tier); invented fields (blocked by the verbatim-email rule) |
| 3 | Verbatim email + MX check (§5.3, G2) | New + OSS | Node `dns.promises.resolveMx` (built-in) | S | Gmail/Yahoo HR addresses always pass MX; catch-all domains |
| 4 | De-duplication (§5.3) | OSS (attached) | `fingerprint.ts` (from the reference package) | S | **Confidential posts aren't de-duplicated** across pastes (see E8), which defeats the 3-per-job cap |
| 5 | Moderator approve/reject with reason + decision log (§5.3) | New | Capabilities (`src/lib/access`) | S | — |
| 6 | Supply counter by track, city and age (R1) | New | Aggregate counter docs updated in the approval transaction | S | Read cost if done with queries; use counters |
| 7 | Customer forwards (P1) | Extend | Parser #2 + inbound router #12 | S | Prompt injection in forwarded text |
| 8 | CVeeez jobs-site feed (§5.1) | Extend | HMAC bridge `src/lib/bridge/*` | M | The site is another repo and Firebase project; needs work there |
| 9 | Telegram channels (§5.1, P2) | New (design only) | Telegram Bot API for channels where we're admin | — | Permission per channel |
| 10 | Sanad WAHA instance + `sanad_wa_sessions` (§7) | Extend + infra | `waha-client.ts`, refactored to take the instance as a parameter; session admin routes | M | **Ban; shared RAM/container if co-located** (D) |
| 11 | Sanad webhook `/api/sanad/wa/webhook` with its own HMAC key (§7) | Extend | The `/api/waha/webhook` pattern | S | Leak into the sales pipeline if Sanad sessions hit the shared webhook |
| 12 | Inbound router: «1 3», «كله», «امسح بياناتي», «الإيميل رجع», STOP, forwards, voice (§4) | New | `opt-out.ts` normaliser | S | Ambiguous Arabic replies; ask back, never guess |
| 13 | Opt-in through a wa.me code `SANAD-XXXX`, assigned by capacity (§7.2-3, R2) | New | — | S | **lid-only customers**: opt-in and identity must key on the WhatsApp address, and link to the client through the code |
| 14 | Outbox: opt-in check, `DRY_RUN`, idempotency key, 2 proactive/day, random gaps, varied wording (§6, §7, R2) | New | `claimNumberSendSlot` pattern, `sendWahaText`, `automation-registry.ts` | M | Double send during a blue/green overlap, so lease in Firestore |
| 15 | Session health + move to backup in one step (§7.6) | Extend | `session-alerts.ts`, `waha-guard.sh` (container name `waha` is hard-coded) | M | Backup may not reach lid-only customers without a phone; capture the phone at onboarding |
| 16 | Polls with a number fallback (§4) | New | WAHA `sendPoll` + `poll.vote` subscription | S | Poll reliability on WEBJS (unverified) |
| 17 | Voice notes → text (§4) | Reuse | `audio-transcribe.ts`, `transcribe-message.ts` | S | Gemini quota (Groq fallback exists) |
| 18 | CV (PDF/photo/voice) → profile + **facts with ids**, confirmed by number (R2) | Extend | `cv-import-from-file.ts`, `ProfileSchema` | M | Extraction errors, so every fact needs confirmation |
| 19 | Onboarding flow: confirmation card, numbered questions, versioned consent (§4) | New | — | M | Drop-off; keep it under 5 minutes |
| 20 | Requirement filter + 0–100 score with reasons (§5.4) | New | Ideas from `cv-v2-ats-match.ts`, `ats-score` | M | Arabic/English title matching quality |
| 21 | Allocator + caps G3–G9: 3/job, 10/HR inbox per rolling 7 days, 5/customer/day, 60-day re-apply, excluded companies, post age, money requests (§8, R5) | New | Firestore transactions, `sanad_counters` | M | Races; needs emulator tests with concurrent runs |
| 22 | CV tailoring from confirmed facts only (§5.6) | Extend | cv-v2 write/enhance flows + `renderCvPdf` | L | Invented content; LLM quota |
| 23 | Email ≤ 120 words, in the post's language, following the subject instruction (§5.6) | Extend | `cv-v2-generate-cover-letter.ts` | S | — |
| 24 | **Fact validator** that blocks the send (G1, R6) | New | Nothing reusable (`hallucination-guard.ts` checks prices only) | L | **Highest product risk.** False negatives reach employers |
| 25 | PDF render | Reuse | `renderCvPdf` | S | RAM; Chromium slots shared with staff (2) |
| 26 | PDF quality gate (§16) | OSS (attached), adapted | `qa/pdf_check.ts` logic on `pdf-parse` (already a dependency) instead of poppler | S | See E7 |
| 27 | Unknown-answer questions / answer memory (G11) | New | Port `knowledge_answers` and `pending_questions` from `cveeez_schema_v2.sql` | M | — |
| 28 | Morning digest, approvals, autopilot (≥ 5 approvals, ≥ 80), 2-hour cancel (R7) | New | — | M | Parsing; time zones |
| 29 | Schedule ticks: 09:00 and 19:00 Cairo, Thursday, working hours (§4, §8) | Extend | `cveeez-dash.cron` + `cron.sh` + `src/lib/tz.ts` | S | The cron is UTC, so tick every minute and decide due times in `Africa/Cairo` inside the app |
| 30 | Gmail OAuth: send scope only, Chrome-only landing page with in-app browser detection (§7.8, §9, R4) | New + OSS | `googleapis` (Apache-2.0, latest **190.0.0**, 2026-11-12) and `google-auth-library` (Apache-2.0, **11.3.4**, 2026-11-09). Both are only **transitive** today (137.1.0 / 9.15.1), so add them explicitly | M | Google verification; the **100-user cap counts every user over the project's lifetime** |
| 31 | Token encryption, KMS envelope (§6, G13) | New + OSS | `@google-cloud/kms` (Apache-2.0, **6.3.0**, 2026-10-12), or AES-256-GCM with a key in env | M | Key management (question G-B6) |
| 32 | Gmail sender: MIME + PDF, subject, ids stored, `invalid_grant` handling (§9, R8) | New | `googleapis` | M | **No idempotency key in Gmail**, and send-only scope can't check Sent, so ambiguous failures must not auto-retry (C4) |
| 33 | Revoke from WhatsApp or the status page; also revokes at Google (G13) | New | — | S | — |
| 34 | Evening summary, Thursday report + poll (R9) | New | — | M | Monotony; template variations |
| 35 | Status page through a signed link with no personal data in the URL (R9) | New | HMAC pattern from `src/lib/bridge/verify.ts` | M | PII leak if the link is forwarded; expiry + rotation |
| 36 | Apply kits, interview prep pack, review after 20 sends with no reply (P1) | New | — | S each | — |
| 37 | `SANAD_ENABLED`, global and per-customer kill switches, `DRY_RUN` toggle (R10) | New | Env break-glass pattern (`GATEWAY_AUTOSEND_DISABLED`) + a runtime config doc | S | Default must be **off/dry**; test it |
| 38 | Metrics page + `sanad_metrics_daily` (§12, R10) | New | `recharts` (already a dependency) | M | — |
| 39 | 5% audit queue + review of each customer's first 3 CVs (G12, §4) | New | — | M | Moderator load |
| 40 | Moderator capabilities | Extend | `src/lib/access/capabilities.ts` | S | — |
| 41 | Firestore rules + indexes for `sanad_*` | Extend | Rules deny by default; deploy by hand | S | Forgetting to deploy rules/indexes (path-ignored in CI) |
| 42 | MCP exposure (read-only) | Extend | `src/lib/mcp/registry.ts` | S | Never expose `sanad_oauth` |
| 43 | Plans, guarantees, seat caps + waitlist as config (§10) | New | Config doc `sanad_config/*` | M | — |
| 44 | Payment → plan activation (§10) | Extend | Kashier webhook + `payment-matcher.ts` | M | Matches **tasks by phone**, and many Sanad customers will be lid-only (E9) |
| 45 | PDPL: consent store; «امسح بياناتي» soft delete → purge + revoke (G15) | New | — | M | Retention vs keeping the application log (G-NB) |
| 46 | LLM token + moderator-minute logging per customer (§10) | New | — | S | None exists today |
| 47 | `sanad_audit_log`, bounce list | New | — | S | — |

**Rough total:** about 45–55 dev-days for P0 + P1. That is tight for 3 weeks unless R3 and R9 stay minimal and P1 slips.

---

## C. Architecture recommendation (rule in §13)

**Recommendation: extend the dashboard. Do not build a separate app service.** Isolate WhatsApp at the infrastructure level with a second WAHA instance.

### C1. The four §13 triggers, checked

| Trigger | Verdict | Evidence |
|---|---|---|
| Hosting can't run a long-running worker and a scheduler | **False** | VPS + system cron + `cron.sh` with `flock`, 600 s request ceiling, long-lived Node server (A2). At MVP scale, a Firestore leasing queue driven by a one-minute cron tick works. |
| The WhatsApp code can't keep Sanad's sessions apart | **False, with small changes** | Everything is keyed by session. Routing by session before the sales pipeline already exists (attendance intercept, `waha/webhook/route.ts:62-75`). The client needs a refactor so it can take a second instance's URL and key (`waha-client.ts:8-9`). |
| A Sanad crash or ban could take sales messaging down | **True if Sanad shares the `waha` container or the VPS** | (a) WEBJS engine breaks hit **all** numbers at once (2026-07-15, `docker-compose.waha.yml` header). (b) `waha-guard.sh` restarts the **whole container** when no number is WORKING. (c) Each WEBJS session is a Chromium on an 8 GB box where WAHA already uses about 4.7 GB unbounded and the app has a history of OOM kills (`deploy/vps/docker-compose.yml:33-43`). (d) A shared webhook would push Sanad customers into `gateway_conversations`, moderator auto-assignment and AI drafts. **Fix: a separate WAHA instance (own container, volume, API key, per-session webhook to `/api/sanad/wa/webhook` with its own HMAC key), ideally on its own small VPS (~4 GB).** |
| The module would need changes to core sales flows in many places | **False** | Sanad touches the shared code in a few places: `waha-client.ts` (parameterise the instance), `automation-registry.ts` (register the sender), `capabilities.ts`, `firestore.rules`, the MCP registry, the cron file and a defensive deny-list in `/api/waha/webhook`. |

### C2. Shape

- **Code layout:**
  - `src/lib/sanad/**`: domain modules (jobs, verify, match, allocate, tailor, validate, outbox, gmail, wa, config, metrics).
  - `src/app/api/sanad/**`: APIs, `tick/*` routes, the webhook, OAuth.
  - `src/app/dashboard/sanad/**`: moderator and admin screens.
  - Public pages for the Gmail landing and the status page.
  - Tests: `src/lib/__tests__/sanad-*.test.ts`.
- **Data:** `sanad_*` collections, Admin SDK only. Rules deny browsers. Screens read through APIs that check capabilities, with no client listeners on PII.
- **Queue and scheduler:**
  - Firestore leasing on `sanad_outbox` and `sanad_applications` (`leaseUntil`, `attempt`, state).
  - `/api/sanad/tick/*` called every minute by `cron.sh`. `flock` stops overlap on one box, and a Firestore lease doc covers the blue/green overlap.
  - The app works out "is it 09:00 Cairo on a working day?". Cron times never encode Cairo time.
- **No Postgres, no Redis.** Firestore transactions are enough for the caps at ≤ 100 customers. `sanad_counters` holds:
  - per customer per day;
  - per HR inbox, as a bounded list of timestamps for the rolling 7 days;
  - per job;
  - proactive messages per customer per day.

  The reference schema's ideas carry over as documents: the state machine, consent with a text hash, one live credential, answer memory.
- **PDF rendering:** call `renderCvPdf` from the tick with Sanad concurrency 1. If Sanad renders ever cause an OOM, plan B is to run the **same image** as a `sanad-worker` on the Sanad VPS, serving only the Sanad tick routes. Same codebase, different box.

### C3. Design constraints found

1. **Identity.** Key the opt-in and the customer on the WhatsApp address (lid or phone). Link to the `clients` record through the code in the `wa.me` link, which the dashboard generates per client. Collect and confirm the phone during onboarding, because the backup number needs it.
2. **Prompt injection.** Job posts and CVs are untrusted. The LLM's output never chooses a recipient: the apply email must appear verbatim in the post and pass MX. Tailoring prompts quote the post as data.
3. **No link fetching for Facebook or LinkedIn.** Fetching them is scraping (a non-goal), and they sit behind login walls anyway. Store the link as a reference; the moderator pastes the text or a screenshot. Any URL fetch for other sites needs SSRF guards.
4. **Gmail idempotency.** Before calling the API, write `sending`. Store `messageId` on success. If a failure leaves it unclear whether the email went out (for example a timeout after the request), move the application to `failed(needs_review)` and **don't retry automatically**. With `gmail.send` only, we can't check the Sent folder.
5. **Storage.** Inbound gateway media goes to a **public** R2 path (`waha-client.ts:248-258`). Sanad CVs, IDs and tailored PDFs should go to a private bucket or prefix and be served through signed URLs.

---

## D. Risks and quick fixes

| Area | Finding | Severity | Quick fix |
|---|---|---|---|
| WhatsApp ban spread | Shared `waha` container + shared VPS RAM + shared webhook (C1) | **High** | Separate WAHA instance and webhook. Separate VPS and IP if possible. *(Whether WhatsApp links numbers by shared IP is unverified.)* |
| WhatsApp ban spread | A banned Sanad number can't reach lid-only customers from the backup | Medium | Capture the phone at onboarding, and announce the backup and ask the customer to save it on day 0 |
| Data exposure | Any moderator can read **all** `clients` and conversations (rules are by role, not record; gateway brand scoping deferred, `firestore.rules:576-583`) | Medium | Keep `sanad_*` server-only, expose per-task views and capability checks, and give moderators no client listeners |
| Data exposure | The MCP admin registry is the only boundary for MCP (`registry.ts:4-8`) | Medium | Add `sanad_*` entries explicitly (read-only), and **hard-block `sanad_oauth`** |
| Data exposure | Public R2 for inbound media (customers' CVs) | Medium | Private storage for Sanad |
| Data exposure | Local repo folder holds customer PII exports and plaintext secrets: `conversations_*.xlsx`, `leads-backup-*.json`, KPI xlsx, `.env.production.local`, `MCP_ACCESS.local.md`, `cron-secret-temp.txt`. They're gitignored but readable by every tool run in this folder | Medium | Move them out of the repo folder |
| Secrets | R2 credentials in git history (`fix-r2-env.ps1`, `ede2257`) | **High if not rotated** | Rotate the R2 keys (question G) |
| Secrets | Sanad adds an OAuth client secret, an encryption key or KMS access, a Sanad WAHA key + HMAC key, and a status-link signing key | — | VPS `.env` only, through `bootstrap-secrets.ps1`, never `NEXT_PUBLIC_*`; no token in logs (redact Gmail errors) |
| Secrets | Unused `ANTHROPIC_API_KEY` in production env; `NEXT_PUBLIC_FACEBOOK_ACCESS_TOKEN` is passed as a build arg (`deploy-vps.yml:108`) although `src/` doesn't read it | Low | Remove both |
| Security | `CRON_SECRET` and `INTERNAL_API_SECRET` are compared with `===` (`api-auth.ts:165-176`) | Low | `crypto.timingSafeEqual` |
| Security | Is the WAHA API port public? The reference compose binds `0.0.0.0:3000` (`docker-compose.waha.yml:48`) | Medium *(unverified)* | Bind to loopback or a private network for the Sanad instance |
| Security | OAuth callback CSRF; status-link forwarding | Medium | `state` bound to a signed onboarding token + PKCE; status links expire and can be rotated |
| Firestore rules | Deny by default (good). Rules and indexes deploy **by hand** (path-ignored in CI) | Medium | Add `firebase deploy --only firestore:rules,firestore:indexes` to each milestone's checklist; extend `firestore-rules-intent.test.ts` |
| Firestore cost | Read cost has caused incidents | Medium | Counters and aggregates; no broad listeners; the read meter already exists |
| Google OAuth | The unverified-app cap is **100 users over the project's lifetime**; test accounts count | Medium | Use a separate GCP project for dev and testing |
| Ops | No tests in CI, no lint, no emulator | Medium | Add a CI job for `npm test` + `tsc` on PRs, and an emulator setup for the Sanad transaction tests |

---

## E. Conflicts between the brief and the code

1. **"The dashboard calls Claude and Gemini"** (§0, §16). There is no Claude in the code (commit `1f036f2`), and the repo's `CLAUDE.md` is out of date (it names Claude Haiku and `claude-closing.ts`). Only Gemini is used, with Groq, Zen and NVIDIA as fallbacks. → *Which LLM does Sanad use?* (G-B1)
2. **LLM capacity.** The brief budgets 30–80 EGP of LLM per subscriber, which assumes a paid API. The code says Gemini is on the free tier, at 5–20 requests per model per day per **project** (A4). That's too little for parsing and tailoring at pilot volume. (G-B1)
3. **Git flow.** The brief says to work on `feature/sanad`, never push to `main`, and open one PR per milestone. The repo's `CLAUDE.md` says "after every change: commit + push origin main", and pushing to `main` **deploys to production**. I'll follow the brief. Note that every merged PR goes live straight away, behind `SANAD_ENABLED=false`. (G-B5)
4. **File locations.** The brief should be at `docs/sanad/SANAD_BRIEF.md` with the package in `docs/sanad/reference/`. They are actually in `docs sanad/` (with a space) and `docs sanad/cveeez_autoapply_audit_code (1)/…`. I wrote this audit to `docs/sanad/AUDIT.md` as asked. I propose moving the brief and package in Phase 1, after approval.
5. **"Reuse the library and session code the dashboard already has"** (§7.1) versus Sanad having its own sessions (§6, §13). Same library: yes. Same WAHA container: no. That breaks isolation (C1). A second instance needs approval and a small monthly cost. (G-B2)
6. **Linking the existing client record** (§6) assumes we know the customer's phone. On WAHA, 399 of 400 customers are `@lid` with no phone (`save.ts:139-147`). → Link through the code in the opt-in link, and confirm the phone during onboarding (C3.1).
7. **`qa/pdf_check.ts`** (§16):
   - It runs poppler's `pdfinfo` and `pdftotext`, which aren't in the Docker image (`Dockerfile:66-70`; poppler-utils is GPL-2.0, called as a separate process).
   - Its tests use `playwright-core`, but the dashboard uses `puppeteer-core`.
   - It defaults to **one page**, while the dashboard's renderer keeps 2–3 pages when the content needs them (`render-cv-pdf.ts` fit pass).

   → Re-implement the same checks on `pdf-parse` (Apache-2.0, already a dependency). *Must tailored CVs be one page?* (G-B4)
8. **`fingerprint.ts` "handles confidential employers"** (§16). For confidential posts it uses `source + sourceJobId`. Moderator pastes have no `sourceJobId`, so the same confidential post pasted twice becomes two jobs, and the **3-per-job cap is bypassed**. → For Sanad, key confidential posts on the normalised apply email + title (+ city). Separately, a post with no date falls back to the capture time and an ISO week, so captures on either side of the Sunday/Monday boundary don't merge.
9. **"Use the dashboard's existing Kashier flow"** (§10). The existing flow is one static payment page and a webhook that auto-matches **tasks by phone**. There are no per-plan links and no entitlements. Sanad needs a payment-to-plan activation step, and phone matching will fail for lid-only customers. (G-B3)
10. **"Like the media rate limit the dashboard already runs"** (§7.5). That limit is a 1.5 s per-conversation gap that **fails open**. The fail-closed per-number cap `claimNumberSendSlot` is the right model, so I'll copy that pattern instead.
11. **"Use the emulator for development"** (rule 4). No emulator is configured. Setting it up (firebase-tools + Java) is Phase 1 task T0.
12. **Idempotency "even when a send is retried"** (§9). This can't be guaranteed with `gmail.send` only. → No automatic retry after an ambiguous failure; send it to review instead (C3.4).

---

## F. Phase 1 task list (week 1 of §15: R1, then R4 and R2)

Every task: lands on `feature/sanad`, has tests including negative cases, passes `npx tsc --noEmit` and `npm test`, makes no production writes, and keeps `DRY_RUN` on by default. Riskiest work first: supply measurement (business risk), then Gmail (it gates external verification), then WhatsApp isolation.

| # | Task (≤ 1 day) | Acceptance criteria | Files |
|---|---|---|---|
| T0 | Foundations: branch, move the docs, emulator, flag and kill switch | `feature/sanad` exists. Brief and package moved to `docs/sanad/` and `docs/sanad/reference/`. `firebase.json` has an `emulators` block and `npm run test:emu` runs one sample transactional test. `getSanadRuntime()` returns `{enabled, killed, dryRun}`: off and dry unless `SANAD_ENABLED=true`; `dryRun` can only be false when `NODE_ENV=production` and the runtime doc says so. | `firebase.json`, `package.json`, `src/lib/sanad/config.ts`, `src/lib/__tests__/sanad-config.test.ts`, `docs/sanad/**` |
| T1 | Job schema + parser | A zod `SanadJobParsed` covers every §5.2 field. With 15 real fixture posts (Arabic, English, confidential, fee-requesting, no email), every output validates. A post without an email gets the flag `no_apply_email` and nothing is guessed. Uses `runStructuredWithFallback`. | `src/lib/sanad/jobs/schema.ts`, `parse.ts`, `src/lib/__tests__/sanad-parse.test.ts`, fixtures |
| T2 | Verification | Email verbatim in `rawText` (case-insensitive, normalised), else blocked. MX via `dns.promises.resolveMx` with a 5 s timeout; a failure is shown, not thrown. Money-request detector (AR/EN). The fingerprint port, with confidential posts keyed on apply email + title + city, catches the duplicate pasted twice. | `src/lib/sanad/jobs/verify.ts`, `fingerprint.ts`, tests |
| T3 | Intake API + moderator screen | A moderator with `sanad.jobs.review` pastes text or a screenshot, sees and edits the fields, sees the duplicate, verbatim and MX badges, and approves or rejects **with a mandatory reason**. Writes `sanad_jobs` + `sanad_moderator_reviews` (emulator). Links are stored, not fetched. Rules deny browsers; the MCP entry is read-only. | `src/app/api/sanad/jobs/**`, `src/app/dashboard/sanad/jobs/page.tsx`, `src/lib/access/capabilities.ts`, `firestore.rules`, `src/lib/mcp/registry.ts` |
| T4 | Supply counter | Approving in a transaction increments `sanad_supply/{day}` by track, city and age. The page shows the counts for under 72 hours and under 10 days, plus the per-day need for the seats from §12. No collection scans. | `src/lib/sanad/jobs/supply.ts`, the page in T3, tests |
| T5 | Token crypto | `encryptToken` and `decryptToken` round-trip. Tampering is rejected (GCM tag). The key comes from env or KMS (per G-B6). Tokens never appear in a log line (tested with a spy). | `src/lib/sanad/gmail/crypto.ts`, tests |
| T6 | Gmail OAuth connect + revoke | The landing page detects in-app browsers (FB, IG, Messenger, TikTok UAs) and shows "open in Chrome". The consent URL requests **exactly** `gmail.send`, with `access_type=offline`, `prompt=consent`, PKCE and a signed `state`. The callback rejects any other scope set. `sanad_oauth` is written encrypted. Revoke calls Google's revoke endpoint and deletes the token. Tested with a fake OAuth server. | `src/app/sanad/connect/page.tsx`, `src/app/api/sanad/gmail/{start,callback,revoke}/route.ts`, `src/lib/sanad/gmail/oauth.ts`, `package.json` (`googleapis`, `google-auth-library`) |
| T7 | Google verification pack | Privacy-policy text (send-only), scope justification, demo-video script and a homepage checklist, written as docs | `docs/sanad/google-verification.md` |
| T8 | Parameterised WAHA client | `createWahaClient({baseUrl, apiKey})`. The existing exports behave exactly as before (snapshot tests on the request URLs and headers). The Sanad client reads `SANAD_WAHA_BASE_URL` and `SANAD_WAHA_API_KEY`. | `src/lib/gateway/waha-client.ts`, `src/lib/sanad/wa/client.ts`, tests |
| T9 | Sanad webhook + sales-side deny-list | `/api/sanad/wa/webhook` checks its **own** HMAC key and writes only `sanad_*`. `/api/waha/webhook` drops (200, no save) any session listed in `sanad_wa_sessions`. Tests: a wrong key gets 401; a Sanad session on the sales webhook is never saved to `gateway_*`. | `src/app/api/sanad/wa/webhook/route.ts`, `src/app/api/waha/webhook/route.ts`, tests |
| T10 | Outbox + dispatcher tick | `enqueue()` refuses recipients with no opt-in. Idempotency key unique (`create()`). A third proactive message in one Cairo day is refused. `DRY_RUN` records the message without sending. Random 20–90 s gaps through a per-session transactional slot. Wording variants. Registered in `automation-registry.ts`. Emulator tests, including two dispatchers racing. | `src/lib/sanad/outbox/*.ts`, `src/app/api/sanad/tick/outbox/route.ts`, `src/lib/automation-registry.ts`, `deploy/vps/cveeez-dash.cron` (commented out until approved), tests |
| T11 | Opt-in + session assignment | The dashboard generates a `wa.me/<sanad number>?text=SANAD-XXXX` link per client. An inbound code creates `sanad_customers` (opt-in time, address, `clientId`) and assigns the session with the most free capacity (≤ 150). The backup number is announced. An unknown or reused code gets a polite refusal. Tests. | `src/lib/sanad/onboarding/optin.ts`, `src/app/api/sanad/optin-link/route.ts`, tests |
| T12 | CV → profile + facts | PDF, photo or voice → `ProfileSchema` + `facts[{id,type,value,source}]`. A confirmation card under 4 lines; «1» confirms, «2» edits. Facts are only `confirmedAt` after the customer confirms. | `src/lib/sanad/onboarding/facts.ts`, reuses `cv-import-from-file.ts` / `audio-transcribe.ts`, tests |
| T13 | Onboarding questions + consent | Numbered questions (residency, military status, notice, salary floor, excluded companies); the current employer is excluded automatically. Consent stored as `{version, textSha256, at}`. A test refuses Gmail connection before consent. | `src/lib/sanad/onboarding/flow.ts`, tests |

Estimate: about 11–13 dev-days. R1 (T0–T4) should be in moderators' hands by about day 4. R4 (T5–T7) can be submitted to Google early in week 2. R2 (T8–T13) needs the Sanad WAHA instance and the aged numbers from your side.

---

## G. Questions for you

### Blocking (needed before Phase 1 starts)

1. **LLM for Sanad.** Claude is gone and the code says Gemini is on the free tier. Do I enable Gemini billing on the dashboard's GCP project, bring back Anthropic with a budget, or use both? Is there a monthly cap?
2. **WhatsApp infrastructure.** Do you approve a **separate WAHA instance** for Sanad, preferably on its own small VPS (~4 GB)? Which WAHA edition runs live today (Core or Plus licence)? And when will the aged numbers be ready?
3. **Payment to plan activation.** Separate Kashier payment pages for 990 and 750 with auto-activation, or the current static page with a moderator confirming by hand during the pilot?
4. **Tailored CV length.** Must it always be one page (the reference check), or can engineers with more experience get two?
5. **Git and deploys.** I'll work on `feature/sanad` and never push to `main`. Merging a PR deploys to production with `SANAD_ENABLED=false`. Is that OK, and who merges?
6. **Token encryption.** Cloud KMS (adds `@google-cloud/kms` and a key in the GCP project, safer) or AES-256-GCM with a key in the VPS `.env` (simpler)?
7. **Google project for Gmail OAuth.** Which GCP project and which verified domain and homepage? cveeez.net is another Firebase project and repo. Can I use a separate dev project so tests don't use up the 100-user lifetime cap?

### Non-blocking

1. Were the R2 keys from `fix-r2-env.ps1` (in git history since March) rotated?
2. Is the live WAHA API port public or limited to localhost?
3. Who are the job-checking moderators, and do they get capabilities on their current role, or should there be a "Sanad moderator" preset?
4. What are the v1 tracks (which engineering disciplines; accountant sub-types) and the city list?
5. The CVeeez jobs-site feed needs an endpoint in the site repo. Should I write a spec for it?
6. The Telegram channel list and our permission in each channel.
7. Polls with numbers as the fallback (engineering will test on WAHA).
8. The bounce proposal in §9: OK?
9. Default working days and hours: Sunday–Thursday, 09:00–17:00, overridable per post?
10. How many days between «امسح بياناتي» and the purge, and do we keep a hashed application log for PDPL proof?
11. Seat-cap numbers per track and city for the pilot.
12. Can I delete the unused `ANTHROPIC_API_KEY` and `NEXT_PUBLIC_FACEBOOK_ACCESS_TOKEN`, and move the PII exports out of the repo folder?
