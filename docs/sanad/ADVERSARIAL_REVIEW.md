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
