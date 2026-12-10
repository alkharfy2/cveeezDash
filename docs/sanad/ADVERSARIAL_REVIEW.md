# Adversarial review of Sanad, Dec 2026 (owner decision #98)

Codex runs a hostile, read-only review in 4 stages. Claude verifies every finding against the code,
drops the ones a guard already covers, and sends the real ones back to Codex to fix. Claude reviews
the fix and the tests run before the next merge. If Codex hits its usage limit, the review waits for
the reset and continues from the same stage.

| Stage | Scope | State |
|---|---|---|
| 1 | Customer journey and master CV: funnel, onboarding, Phase M interview, master build/edit/approve, storage | findings fixed (on `feat/sanad-phase-m`) |
| 2 | Jobs: sources, normalisation, roles, dedupe, matching, allocation, QA/review, free preview, refresh crons | running |
| 3 | Applying and delivery: daily digest/summary, Gmail send, kits, reminders, gateway dispatch/worker | pending |
| 4 | Data, security, money: plans/activation/subscriptions, erasure/retention, API routes and auth, dashboard pages, LLM budget | pending |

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
