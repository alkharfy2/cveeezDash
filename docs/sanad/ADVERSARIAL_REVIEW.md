# Adversarial review of Sanad, Dec 2026 (owner decision #98)

Codex runs a hostile, read-only review in 4 stages. Claude verifies every finding against the code,
drops the ones a guard already covers, and sends the real ones back to Codex to fix. Claude reviews
the fix and the tests run before the next merge. If Codex hits its usage limit, the review waits for
the reset and continues from the same stage.

| Stage | Scope | State |
|---|---|---|
| 1 | Customer journey and master CV: funnel, onboarding, Phase M interview, master build/edit/approve, storage | fixed, live (PR #45) |
| 2 | Jobs: sources, normalisation, roles, dedupe, matching, allocation, QA/review, free preview, refresh crons | fixed (branch `fix/sanad-adv-stage2`) |
| 3 | Applying and delivery: daily digest/summary, Gmail send, kits, reminders, gateway dispatch/worker | fixed (branch `fix/sanad-adv-stage3`) |
| 4 | Data, security, money: plans/activation/subscriptions, erasure/retention, API routes and auth, dashboard pages, LLM budget | fixed (branch `fix/sanad-adv-stage3`); 3 owner decisions |

Briefs: the common rules ask for a quoted code line, a concrete reproduction, impact, a minimal fix, a
severity (P0–P3) and a confidence for every finding. Each one has to survive an attempt to disprove it.

## Stage 1: 8 findings, 7 fixed
| # | Sev | Finding | Fix |
|---|---|---|---|
| 1 | P0 | After a CV replacement, the CV's new current employer was not excluded. Onboarding's answer from the old CV won. | `toMatchProfile` also excludes the profile's current employer. |
| 2 | P1 | A customer who erased and later paid again never got jobs: `erasureRequestedAtMs` stayed set and every service guard treated it as erased forever. | `freshStartAtMs` (state and gateway), set on fresh consent; the `erasureActive` / `gatewayErasureActive` helpers replace the raw checks. Purge timing and stale-input fences are unchanged; a later erasure blocks again. |
| 3 | P1 | A double-tapped «1» could approve the next suggestion before the customer saw it. | `promptAtMs`. A choice within `SUGGESTION_GRACE_MS` (5 s) of the prompt, or quoting a different known message, re-shows the prompt. |
| 4 | P1 | An invented English name passed as the first word of a suggestion line ("Acme accountant …"). | The first word must be a CV word or a common opener (all simple forms: Prepare/Prepared/Preparing). |
| 5 | P1→limit | A translation of an Arabic interview answer for an English CV could add an English name. | Not fixed: code cannot tell a transliterated name the customer gave from an invented one. The customer reviews the whole PDF before approval. |
| 6 | P1 | Card corrections of an old CV replayed over a replacement CV. | Successful extraction clears `profileCorrections`. |
| 7 | P1 | A crash after saving the first interview draft skipped the interview on retry. | A never-rendered `interviewDraft` resumes. |
| 8 | P2 | A retired subject's master blocked the fresh start until the daily purge (3 failures → human). | A build for the current subject replaces a retired subject's master with a clean version-1 doc. |

Claude's corrections to the Codex fix: quoted replies with an unknown prompt reference are accepted
(same rule as master approval; WhatsApp swipe-replies are normal); the 5-second grace covers a
double tap that arrives while the first turn runs; opener inflections; CRLF restored in one test file.

## Stage 2: 9 findings, 9 fixed

All 9 verified by Claude against the code before fixing. Focused regression tests added for each.

| # | Sev | File | Fix |
|---|---|---|---|
| 1 | P0 | `match/requirements.ts`, `match/job.ts`, `jobs/store.ts` | Confidential postings still exclude current/excluded employers evident in title, description or a corporate apply domain. |
| 2 | P0→P2 | `sources/apify.ts`, `jobs/collect-apify.ts` | Failed/unconfirmed aborts retain the full reserved cost and log the provider run id. |
| 3 | P1 | `cv/job-brief.ts`, `cv/application.ts` | Preserve fee/scam flags and block both preparation channels with `job_unsafe`, without changing the brief version. |
| 4 | P2 | `sources/{apify,tanqeeb,linkedin,indeed}.ts`, `jobs/normalize.ts` | Keep up to four times the model bound at intake, flag truncation before slicing, and scan the retained full text for fees. |
| 5 | P1 | `jobs/requirements-extract.ts` | Recognise weak gender modifiers next to occupations at title edges; preserve prose and product/possessive guards. |
| 6 | P1 | `jobs/roles.ts` | Exclude IT-context bare architects and their engineering signal unless building context is present. |
| 7 | P2 | `sources/tanqeeb.ts`, `jobs/collect-tanqeeb.ts`, `jobs/store.ts` | Carry closed ids to bounded transactional posting closure and recompute vacancy eligibility. |
| 8 | P2 | `api/cron/sanad-allocate/route.ts`, `api/sanad/allocations/route.ts` | Read the owner's calendar once per request and pass it through allocation scheduling. |
| 9 | P2 | `jobs/roles.ts`, `jobs/collect-apify.ts`, `funnel/preview.ts` | Add interior, automation and industrial searches to JSearch/Wuzzuf and allow their budgeted preview top-ups. |

Finding 2 is P2, not P0: Apify's `maxTotalChargeUsd` already caps each run's bill at the reserved worst
case, so the gap was the ledger under-recording a stray run, not an unbounded bill.

Claude's corrections to the Codex fix: «Technical Office Architect» stays a building architect (the IT
context excludes `technical` only when not followed by `office`); `closePosting` skips a posting that is
already closed since its last sighting, so a closed id still listed is not rewritten every run; the
vacancy doc stores the description only for confidential vacancies (the only ones that need it), so the
1,500-vacancy match pool does not load every posting's full text; one Tanqeeb test assumed every closed
posting had a vacancy.

Not changed, by decision #95: the three added JSearch searches use part of the 200-request free monthly
quota that the other roles also share.

## Stage 3: 7 findings, 7 fixed

All 7 verified by Claude against the code before fixing. Focused regression tests added for each.

| # | Sev | Finding | Fix |
|---|---|---|---|
| 1 | P1 | A bare reply could approve today's digest before dispatch. | Require dispatch/delivery proof and reject an inbound older than `sentAtMs`; dispatch stamps that time with `messageRef`. Simulator commits already record delivery proof. |
| 2 | P1 | A queued kit could deliver an obsolete master CV or a closed posting. | Both transactional transport gates read the current conversation-keyed master and source posting; require the approved master hash and an available posting. |
| 3 | P1 | Compound subject instructions were sent literally or only partly filled. | A subject is a template when it names the applicant, or when only reference phrases and separators remain; a pure template composes title/code/name, a template mixed with other words is held. «Job Title Specialist», «Ref 2231 Accountant» stay literal. |
| 4 | P2 | An immediate kit's submission number could bind to an older summary job. | A bare number resolves to an immediate kit only with outbox proof it was sent outside a summary; a number shared with a summary kit asks the customer to reply to the PDF itself. Immediate PDF/cover references are stored in the digest's `kitRefs` and resolve quotes. |
| 5 | P2 | The evening summary could queue an immediate kit a second time before its ack. | Share the existing outbox claim check between immediate kit selection and summary building. |
| 6 | P2 | A held same-day digest could dispatch after its acknowledgement deadline. | Apply the allocation config's Cairo acknowledgement cutoff at every digest transport gate and suppress stale lists without another customer message. |
| 7 | P2 | Summaries and autopilot ignored the owner's holiday calendar. | Pass the request-cached holidays to both cron services and load them for simulator calendar calculations. |

Claude's corrections to the Codex fix: a kit delivered by the evening summary carries a different number than its
digest item, so it no longer counts as an immediate kit, and a number both lists use is never guessed; the first
subject rule turned real titles such as «Job Title Specialist» into placeholders (an existing test caught it).

## Stage 4: 8 findings, 5 fixed, 3 owner decisions

All 8 verified by Claude against the code before fixing. Focused failing-before regression tests cover findings 3–7.

| # | Sev | Finding | Fix |
|---|---|---|---|
| 1 | P0 | Moderators can read Sanad conversations directly through Firestore. | Owner decision: [DECISIONS.md #99](DECISIONS.md) moves the inbox's browser reads to scoped server APIs in a separate phase. |
| 2 | P0 | One receipt can back multiple paid activations. | Owner decision: [DECISIONS.md #100](DECISIONS.md) builds #42 G5a payment consumption as its own phase after the review. |
| 3 | P0 | Revoked page capabilities did not revoke API access. | Fixed: non-admin reviewers need both `inbox.view` and reviewer-list membership; dashboard-only admin APIs also require `settings.funnel`. Caller audit below. |
| 4 | P0 | Revoked Firebase sessions still reached Sanad APIs. | Fixed: every `requireOperator` call under `api/sanad` now passes `{ checkRevoked: true }`, retaining the existing 60-second cache. |
| 5 | P0 | A forged WAV byte rate understated duration and transcription cost. | Fixed: validate PCM format, channels, sample rate, bit depth, block alignment and byte-rate consistency. Invalid headers return `null`; the budget guard refuses them before reservation or transcription. |
| 6 | P0 | Legacy conversations without `purge` escaped retention. | Fixed: the cron candidate filter uses `purge != null`, allowing both absent and null fields through the existing leased retention checks. No migration. |
| 7 | P0 | Simulator reset orphaned private application data and Gmail grants. | Fixed: reuse purge's subject collection inventory and outbox/index cleanup; remove the status-link head and end Gmail access with the existing erasure helper before deleting the conversation. Revocation retry/proof records retain the existing helper's behavior. |
| 8 | P2 | Simulator list reads all conversations before displaying 50. | Owner decision: [DECISIONS.md #101](DECISIONS.md), left as is. |

Finding 3 caller audit: searched every `/api/sanad/` path across `src/app` and `src/components`.
The following routes now require `settings.funnel` alongside their existing admin check. Paths in
the browser-caller column are relative to `src/app/dashboard/sanad/`; these were their only browser callers.

| API path (under `/api/sanad/`) | Browser caller |
|---|---|
| `allocations` | `allocations/page.tsx` |
| `collect-now`, `match-preview`, `supply-report` | `supply/page.tsx` |
| `daily` | `daily/page.tsx` |
| `funnel-report`, `sim`, `sim/action` | `sim/page.tsx` |
| `gmail` | `gmail/page.tsx` |
| `metrics` | `metrics/page.tsx` |
| `plans` | `plans/page.tsx` (no inbox caller) |
| `safety` | `safety/page.tsx` |
| `tailor` | `tailor/page.tsx` |
| `telegram` | `supply/telegram-channels.tsx` |

| API path left without `settings.funnel` | Reason |
|---|---|
| `gateway/activate`, `gateway/conversation` | Inbox callers: `src/components/whatsapp/chat-panel/sanad-activate.tsx` and `sanad-controls.tsx`; retain conversation/brand guards. |
| `gateway/session` | Explicit gateway exclusion for this finding; caller is `dashboard/sanad/gateway/page.tsx`; retains its admin guard. |
| `review` | Separate review permission: non-admin reviewers need `inbox.view` and reviewer-list membership; admins retain their existing access. |
| `qa` | No browser caller in either searched tree; retains its admin or cron-secret authorization. |
| `files/[token]`, `oauth/start`, `oauth/callback` | Signed-file and OAuth flows, rather than admin dashboard APIs; retain their existing authorization. |

Validation: `sanad-authz`, `sanad-plumbing` and `sanad-funnel-purge-route` suites; `npx tsc --noEmit`.
The suites use the existing `scripts/test-typescript-fallback.cjs` because esbuild cannot spawn in this sandbox.


## Stage 5 — adversarial review (2026-12-11)

Review baseline: `16a95c57`. The table below preserves Codex's verdicts on all 28 items before stage 5a; “—” means no remaining defect under that claim.

| ID | verdict | our severity | scope | one-line reason |
|---|---|---|---|---|
| D5-01 | PARTLY | P2 | Shared | Exclusion reads fail open, but independent recipient checks substantially narrow exposure. |
| D5-02 | REAL | P1 | Shared + Sanad boundary | Suppression fields and checks differ across customer send paths. |
| D5-03 | PARTLY | P1 | Shared | Manual media bypasses even Sanad STOP; manual text has partial protection. |
| D5-05 | PARTLY | P1 | Sanad/shared | Protected human-owned inbound can enter public media processing; normal 99 history sync is excluded. |
| D8-01 | REAL | P1 | Shared MCP | Untagged messages escape the protected-parent boundary. |
| D1-05 | REAL | P2 | Sanad | Separator-formatted phones survive scrubbing; preview display fields lack length caps. |
| D1-01 | REAL | P1 | Sanad | Card/apply approvals lack delivery binding; processing consent permits an unsent-notice fallback. |
| D1-02 | REAL | P2 | Sanad | Preview consumption precedes committed delivery and has no terminal-failure compensation. |
| D1-36 | FIXED | — | Sanad | Stage 1 distinguishes historical erasure from fresh consent. |
| D1-07 | PARTLY | P2 | Sanad | Pre-commit side effects remain, but commit and transport fencing already exist. |
| D2-12 | REAL | P2 | Sanad | Common payment requests evade the regex; the LLM preparation gate reduces downstream risk. |
| D2-13 | PARTLY | P2 | Sanad | Stage 2 fixes new parses, but unchanged cache versions preserve pre-fix briefs. |
| D2-14 | PARTLY | P2 | Sanad | Correlated fee evidence is ignored across members; indiscriminately poisoning every vacancy is unjustified. |
| D2-04 | PARTLY | P2 | Sanad | Stored descriptions are skipped; Tanqeeb listing closures were fixed in stage 2. |
| D2-01 | REAL | P2 | Sanad | Production judging never supplies the trust flag required for autopilot eligibility. |
| D2-19 | PARTLY | P2 | Sanad | Unverified identity claims can affect aliases/caps, but conflict checks prevent several claimed merges. |
| D2-05 | PARTLY | P2 | Sanad | Scraper exists contrary to the recorded restriction, but is disabled by default. |
| D2-06 | REAL | P2 | Sanad | Third-party app key and Indeed app impersonation are present; source is disabled by default. |
| D4-01 | PARTLY | P2 | Sanad | Returning eligibility is unenforced; inactive founders/bundle plans are owner decisions. |
| D4-03 | DECISION | — | Sanad | Owner explicitly retained send-count semantics and approved the two-extension cap. |
| D4-05 | REAL | P2 | Sanad | Delayed completion can backdate paid periods and consume expired extension days. |
| D4-07 | PARTLY | P2 | Sanad | Recovery exists, but irrecoverable `sale_recorded` records lack escalation and sale-content validation. |
| D4-08 | REAL | P2 | Sanad | Malformed stored pricing falls back to sellable defaults and substitutes those defaults into audit history. |
| D3-M2 | PARTLY | P2 | Sanad | Number reassignment and omitted claims pass; automatic review itself is authorized. |
| D5-07 | REAL | P2 | Shared | Two cron routes admit unauthenticated calls when their secret is absent. |
| D5-08 | PARTLY | P2 | Shared | Refresh replaces incomplete configuration; delete reports false success; ACK claim is overstated. |
| D5-09 | PARTLY | P2 | Shared + Sanad | Nested enforcement/capping fields are missed; recognized timelocks already reach the shared halt. |
| D7-M2 | PARTLY | P3 | Sanad/process | Incident readiness is incomplete; dedicated-number and completed-Google-verification gates contradict decisions. |

Stage 5a fixes D1-01, D5-05, D8-01, D5-02 and D5-03, including D5-01 exclusion failure handling. DECISIONS #104–#105 set this scope. No source-removal, pricing-eligibility, scopes or reviewer-page changes are included here.

- Consent/card/onboarding proof is stamped by real and dry-run dispatch; committed simulator replies stamp equivalent proof. An early or mismatched reply reasks without recording consent. Processing consent has no creation-time fallback. A pre-deploy card/onboarding question with its proof field entirely absent accepts one unquoted answer; explicit null/new queued proof never qualifies. The first reask installs proof and ends that exception.
- Durable protection masks previews and tags new messages across ownership changes. Public upload/transcription resolve the parent and fail closed. Human handoff media uses the existing private store, a 60-second signed staff token, and existing conversation visibility/brand checks at issuance and each download. Access is recorded without content, phone or token. Sanad-owned media stays locked. Handoff attachments retain the gateway's 30 MB inbound bound (16 MB for inbox uploads) and are served as attachments with no-sniff/no-store headers; Sanad CV processing keeps its existing 5 MB/MIME limits.
- MCP resolves protected parents before returning gateway messages/files, including generic projections and collection groups. Serialization refuses gateway messages without a completed parent check.
- One fresh suppression boundary combines Sanad STOP, campaign/generic flags and shared phone opt-outs. Staff/non-campaign automation can reply only after a newer genuine inbound. Missing opt-out timestamps remain strictly blocked. Official inbound clocks come from the provider-derived service-window expiry; gateway uses `lastInboundAt`. Campaigns never reopen. Unavailable exclusions leave recipients pending for retry, partial sets never enter the cache, scan truncation is logged, and replacement sessions claim their own number/first-contact slots.
- Backfill: `npx tsx scripts/backfill-sanad-message-privacy.mts` (dry-run); add `--apply` to write. It is paginated, batched and idempotent, and prints counts only. Original protection is recovered from the new durable `protectionStartedAtMs`, or the earliest existing funnel start/creation, tagged message, or initial Sanad ownership clock. Unknown boundaries are counted and skipped; messages before protection remain unchanged under #67.

Stage 5b takes the P2 batches in this order (P3 operational completion follows separately):

| Priority | Batch | Items | Size |
|---|---|---|---|
| P2 | Repair legacy safety caches and fee detection | D2-12, remaining D2-13, narrow D2-14 | M |
| P2 | Preview delivery accounting, replay safety and scrubbing | D1-02, D1-07, D1-05 | M |
| P2 | Translation fidelity | Remaining D3-M2 | M |
| P2 | Job revalidation, identity evidence and trusted autopilot supply | D2-04, D2-19, D2-01 | L |
| P2 | Subscription timing, activation recovery and invalid-config handling | Real portions of D4-01, D4-05, D4-07, D4-08 | M |
| P2 | Gateway lifecycle/enforcement; fail-closed cron auth | D5-07, D5-08, D5-09 | M |
| P2 | Remove dormant unauthorized source machinery/embedded credential | D2-05, D2-06 | S |
| P3 | Complete and link incident/launch evidence | Real portion of D7-M2 | S |

Stage 5a validation in this worktree: `npx tsc --noEmit` passed. `node scripts/run-tests.mjs sanad` and every changed/new standalone suite were attempted, but esbuild failed before test execution with `spawn EPERM` in the sandbox. The runner was not modified. The named attempts were `sanad-stage5a-consent`, `sanad-stage5a-privacy`, `sanad-stage5a-suppression`, `sanad-stage5a-campaign`, `sanad-emu-gateway-save`, `sanad-emu-gateway-dispatch`, `sanad-funnel-engine`, `sanad-funnel-master`, and `mcp-registry`. Runtime/emulator assertions still need execution in an environment that permits the runner's child process. The backfill was not applied to a live database.

### 5b pass 1 (2026-12-12)

- D2-12 — fixed: recognize amount-transfer requests, salary-derived recruitment commissions, refundable deposits and colloquial uniform costs, retaining attached-negation and employer-benefit controls.
- D2-13 — fixed (remaining portion): a separate safety revision invalidates pre-fix successful briefs without changing `brief-v1`/`parse-v1`; stage 2's fee/scam preparation block already needed no change.
- D2-14 — fixed (narrow portion): retain member safety flags/reasons and exact apply routes; quarantine only fee/scam-correlated routes in aggregation, preview, allocation/email authorization and final kit transport, including legacy dropped-posting evidence. Unrelated routes and generic drops do not poison a vacancy.
- D1-02 — fixed: queue the preview marker atomically with its turn; consume the claim on device acknowledgement (including early ACKs), successful dry-run dispatch or simulator commit. Definite terminal failures permit a fresh card/preview; ambiguous sends never replay automatically.
- D1-07 — fixed (remaining portion): extraction reservations use inbound/attempt keys and the current turn lease, releases are idempotent, long turns renew the lease, and expired/taken-over leases cannot publish. Existing master/transport fences remain in place.
- D1-05 — fixed: scrub Latin/Arabic phone digits across slash, underscore and comma separators, preserve standalone ISO-style dates, cap preview fields and the composed message, and omit oversized contact routes intact.
- D3-M2 — fixed (remaining portion): a separate budgeted semantic review checks bidirectional claim equivalence and number-to-fact/date-endpoint associations before automatic approval; exact source/output hashes bind cached verdicts. The same fidelity gate covers interview translations. Automatic review remains authorized under #75/#90; the stale human-only prompt is corrected.

Legacy rules: briefs missing safety revision 2 reparse lazily under the existing retry/attempt cap (an unavailable parse stays blocked). Old vacancy members need no bulk migration: preview and delivery gates also read dropped postings, with bounded evidence reads. Extraction counters without keys retain their usage; new keys are additive. Historical `shown` preview claims remain consumed, except the same conversation's legacy pre-commit marker while its stored state is still a card with no preview; that exact crash window recovers lazily at commit. New undelivered claims stay reserved to the same conversation. Legacy automatic translations without exact fidelity proof are withheld on reads and rechecked lazily by the existing ensure path; human-reviewed translations retain their review path. Missing, malformed or unavailable semantic verdicts stay pending without spending a repair attempt. Verdict failures use the existing bounded repair flow.

Regression coverage uses synthetic data only, including shared in-memory/emulator cases for commit failure, extraction replay and lease takeover, preview cancellation/rejection/ACK timing, legacy safety caches, route conflicts, number reassignment, omitted duties, reversed date endpoints and legitimate translation reordering. No live migration is required or applied.

5b pass 1 validation: `npx tsc --noEmit` passed. `node scripts/run-tests.mjs sanad` attempted all 178 suites; esbuild failed before assertions with `spawn EPERM`. All 19 changed/new suites were also attempted individually by name with the same failure: `sanad-aggregate`, `sanad-cv-brief`, `sanad-cv-translate`, `sanad-cv-translation-retries`, `sanad-emu-alloc`, `sanad-emu-cv-application`, `sanad-emu-cv-brief`, `sanad-emu-funnel-flow`, `sanad-emu-gateway-dispatch`, `sanad-emu-preview-claim`, `sanad-emu-preview`, `sanad-emu-translation-recovery`, `sanad-funnel-engine`, `sanad-funnel-scrub`, `sanad-interview`, `sanad-production-dec03`, `sanad-verify`, `sanad-stage5b-preview` and `sanad-stage5b-translation`. The runner was not changed. Runtime/emulator assertions, including before/after execution of the regressions, remain unverified in this sandbox.

### 5b pass 2 (2026-12-12)

- D2-05 — fixed: remove the LinkedIn collector, registration, flags, manual/cron routes, supply controls, tests and fixtures under binding decision #106; authorised-feed publisher metadata and legacy posting labels remain readable.
- D2-06 — fixed: remove the Indeed collector together with its embedded third-party app key and app-identity headers, and the same enablement machinery; old stored flags have no reader or execution path.
- D2-04 — fixed: Tanqeeb refetches at most five recently eligible stored details per run (within the existing detail cap), prioritising reserved/authorised allocations and rotating the oldest successful checks after a six-hour interval; stored postings absent from listings are included. Changed descriptions reuse normalisation, the existing budgeted public-post fee/scam parser and eligibility checks; missing parses hold and retry. Explicit status/expiry or 404/410 closes stored eligibility. Apify already upserts its returned details rather than skipping existing ids, so that path needs no change.
- D2-19 — fixed: source-reported websites and same-domain apply links remain provisional. Only the existing independent `curatedKnown` signal permits a new authoritative domain/name binding or provisional alias/ledger merge; established-domain conflicts stay ambiguous. Existing established pairs keep reading and historical merges are not reversed.
- D2-01 — fixed (withhold option): no production curated-authority configuration/source exists, so live autopilot offers and legacy-offer activation confirmations are withheld; public service/privacy copy promises approval per email job. Build/commit/read/transport guards also withhold queued legacy offers. Manual approval, existing consent/withdrawal handling and synthetic/simulator paths remain intact.

Legacy/source audit: no postings or `sanad_config` documents are deleted. The removed collectors' shared board wrapper served no other source, so it and its unused role queries were removed; the common collection/store helpers and all authorised collectors remain. Case-insensitive searches covered every reference in `src/`, `scripts/`, `docs/sanad/` (excluding DECISIONS) and the environment examples, plus deployment wiring. The funnel-settings page, runtime config reader and `.env.example` contained no enablement for these sources and needed no change. Kept references are: supply-page legacy labels/fallbacks; publisher-domain safety blocklists and their tests; JSearch/Tanqeeb publisher metadata, fixtures and duplicate/location tests (no request to those publishers); OAuth in-app-browser detection; historical reviews, prohibition/measurement documents and the reference SQL schema; removal/legacy-read regression tests; and unrelated LinkedIn profile-writing, CV fields/import/rendering, sales/pricing and SLA/backfill features. The historical MUSE review now explicitly records #106 removal rather than suggesting conditional enablement.

Production index definitions added: `sanad_postings(source, disposition, lastSeenMs)`, its parser-retry variant with `flags` array membership, and `sanad_allocations(state, sourcePostingId)`. They must be deployed through the normal infrastructure flow before the revalidation queries can run. No live database, backfill, deployment or historical identity rewrite was performed.

5b pass 2 validation: `npx tsc --noEmit` passed. `node scripts/run-tests.mjs sanad` attempted 180 suites; all failed before assertions with esbuild `spawn EPERM` in this sandbox. Named attempts hit the same block: `sanad-stage5b-supply`, `sanad-stage5b-autopilot`, `sanad-stage5b-sources`, `sanad-tanqeeb`, `sanad-daily-autopilot`, `sanad-specialties`, `sanad-emu-pool`, `sanad-emu-alloc` (also matches `sanad-emu-alloc-run`) and `sanad-emu-daily-autopilot`. The runner was not changed. New synthetic-only unit cases and shared pool/employer-ledger emulator cases cover forged claims, corroborated promotion, established conflicts, bounded/priority/legacy-URL detail revalidation, fee/scam/closure changes, unavailable-parser recovery, pending-kit withholding and live-offer/legacy-source compatibility; runtime assertions and before/after execution remain unverified here.


### 5b pass 3 (2026-12-12)

The cited Stage 5 findings were checked against this branch's current activation/config/subscription, gateway lifecycle/enforcement, cron and incident/launch code before changes. DECISIONS.md is unchanged.

- D4-01 / #107 — fixed: returning activation and approval require an earlier non-test paid Sanad period or paid Sanad sale for the same conversation; the current activation cannot qualify itself. Staff's existing picker filters returning plans and gives an Arabic reason. Renewals can still buy the configured 750 plan; prices are unchanged. No change needed to founders/bundle eligibility: those plans remain inactive under #79/#87.
- D4-05 — fixed: paid entitlement starts at the successful subscription transition's clock; free extensions start at max(previous end, now). No change needed to the expiry counter: it increments in the same transaction only after a period is actually appended; full-ledger expiry leaves it unchanged.
- D4-07 — fixed: validate deterministic sale activation/plan/amount plus paid/currency/conversation correspondence before entitlement. Deterministic damaged-subscription/sale transitions aged two hours enter terminal needs_review and use the existing deduplicated Sanad owner/admin alert and plans view. Financial evidence and pending fences stay intact; transient exceptions remain resumable by cron. Unrecorded abandoned reservations retain their previous seat-release recovery.
- D4-08 — fixed: only an absent config permits initial defaults; invalid existing config exposes no sellable plans and activation/approval return plans_config_invalid with Arabic staff copy. Repair audits retain the actual prior document (32 KiB bound with an explicit truncated JSON prefix for oversized data), preserving recoverable plan identities rather than substituting defaults.
- D5-07 — fixed: all 23 discovered fail-open cron guards use isCronAuthorized; missing, empty, whitespace and wrong secrets fail closed. Coverage exercises every supported GET/POST, including both methods on the named gateway routes.
- D5-08 — fixed: refresh requires one intended session, GETs its full config, merges the managed webhook while preserving proxy/engine/other hooks, and makes no PUT when equivalent. Enrollment reconciles ACKs before enabling routing. Delete requires successful/idempotent WAHA removal and a confirming 404 before atomic local archive; WAHA, verification and archive failures report their outcomes and retain the local record.
- D5-09 — fixed: normalize nested payload.data, /me and rejection enforcement/capping shapes, including numeric/string/ISO cycle deadlines and nested 475 codes. Provider deadlines beyond the fallback remain authoritative. Provider events, send rejections and the Sanad breaker persist into the existing shared number-health halt used by AI/campaigns/follow-ups; Sanad's existing reply/probe policy remains.
- D7-M2 — fixed (requested docs scope): add the empty OWNER checklist in INCIDENT.md and link it from PLAN.md's launch checklist. Names, deployed stop procedure, approved notifications, tabletop and dated Article-43 counsel disposition are not invented; #30/#46/#15 remain in force. Operational completion remains owner work.

Cron routes fixed (all under src/app/api/cron/<name>/route.ts): ai-distribution, airtable-reconcile, attendance-auto-checkout, attendance-monthly, attendance-summary, attendance-sweep, cross-sell, follow-up, gateway-campaign-tick, gateway-history-sync, gateway-media-retry, gateway-quarantine, moderator-daily-rollup, ownership-handoff, pattern-alerts, presence-sweep, process-scheduled, shift-checkin, shift-escalation, sla-violations, smart-follow-up, task-due-soon, task-start-now.

Synthetic regression coverage: unit and existing emulator plans suites share pricing, delayed completion, invalid-config repair, wrong sales, missing/changed subscriptions, transient recovery and late-expiry cases; the existing WA-restrictions emulator also runs the new normalization/shared-health cases. Gateway lifecycle tests use fake provider/admin APIs and test proxy preservation, no-op updates, enrollment and independent failure outcomes. Cron tests isolate environments and assert that unauthorized requests do no downstream work. No live service, customer or financial document was changed.

Validation: npx tsc --noEmit passed. The full node scripts/run-tests.mjs sanad run reported 77/181 suites passed: 103 suites were blocked by esbuild spawn EPERM before assertions; sanad-boundary also failed on its child-process spawnSync EPERM assertion. Named attempts: sanad-stage5b-plans, sanad-emu-plans (also matches the real-sale suite), sanad-plans, sanad-wa-restrictions, sanad-emu-wa-restrictions, gateway-enforcement-stage5b, gateway-session-lifecycle, cron-auth (also matches the existing auth suite), sanad-gateway-transport and sanad-emu-gateway-dispatch. Every changed/new suite was blocked by esbuild spawn EPERM; the existing cron-auth suite passed, while the changed real-sale emulator suite was also blocked before assertions. The runner was not modified or bypassed. New runtime/emulator assertions and before/after regression execution remain unverified in this sandbox.

Stage 5 complete (implementation): open — D7-M2 operational OWNER entries, verified line-99 containment/tabletop and counsel disposition require owner evidence; runtime/emulator and fail-before/pass-after verification require a sandbox permitting child processes. Prior deployment follow-through (pass-2 indexes and the stage-5a privacy backfill) was not applied here. No other Stage 5 code item remains open; D4-03 stays the approved owner decision, and D1-36 was already fixed.
