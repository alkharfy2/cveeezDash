# Sanad findings brief (26 Nov) — verdicts and actions, 27 Nov 2026

Branch `fix/sanad-review-nov27` (PR, not merged; main untouched). Verification: 5 read-only Codex passes against main d87b06d (Phase K and K-R were already in, so the brief's "K not started" was stale). Fixes: Codex, one commit per item, each checked by `npx tsc --noEmit` plus the matching unit suites before commit. Branch review: Codex (4 findings, 3 real, all fixed) and Gemini (5 findings, 1 real, fixed).

Verdicts: CONFIRMED / PARTLY / NOT REPRODUCED / ALREADY FIXED / OWNER (needs the owner or VPS access).

## Fixed on this branch

| id | verdict | action | tests |
|---|---|---|---|
| S-02 | PARTLY | acknowledgement now separates "approved, will be sent" from "approved, waits for our team's review"; customer approval never clears review | sanad-daily-digest, sanad-emu-review |
| S-05 | CONFIRMED | new workflow `tests-emulator.yml` runs the 37 emulator suites on PRs touching Sanad (not a deploy gate — see owner list) | — |
| S-06 | PARTLY | send queue and sweeper take an injectable elapsed-time clock for their budget; `budgetExhausted` reported; exact-count emulator cases no longer depend on machine speed | sanad-emu-daily-send, sanad-emu-alloc |
| S-07 | CONFIRMED | per-suite timeout in `scripts/run-tests.mjs` (10 min, emulator suites 90 min, env overrides), kills the process tree, prints `TIMEOUT <file>` | test-runner |
| S-10 | CONFIRMED | CV provider errors keep the HTTP status and error class (never bodies) | sanad-cv-model-provider |
| S-14 | PARTLY | DATA_INVENTORY.md corrected (OAuth heads/events are retained, not deleted) and the kek_mismatch revoke limit documented; other OAuth edges skipped as rare (#23/#33) | — |
| S-16 | PARTLY | worker retries ordinary items with backoff (30 s, 2 m, 10 m, 30 m), then after 5 failures hands off to a human, cancels queued replies, pins one staff note and escalates (`sanad:worker_failed`); STOP/erasure/disconnect stay retryable; erasure fence runs before stale expiry | sanad-emu-gateway-worker |
| S-18 | CONFIRMED | `firebase-rules-reminder.yml` prints a warning with the manual deploy command when rules/indexes change; README note | — |
| S-19 | CONFIRMED | Workbox `/api/*` rule matches `url.pathname` (the regex never matched, so media-proxy `.png` URLs could be cached 7 days) | sanad-config |
| S-21 | CONFIRMED | residency list built from the 27-governorate gazetteer (was 15); town restrictions unchanged; S-22 rule pinned by tests | sanad-requirements, sanad-match |
| S-29 | PARTLY | daily summary labels the email, kit and weekly lists and says which list each reply refers to | sanad-daily-summary |
| S-30 | PARTLY | military question in reports lists the same 5 choices as onboarding | sanad-match |
| S-31 | PARTLY | digest/summary copy shows the configured times (default text unchanged) | sanad-daily-digest, sanad-daily-summary |
| S-36 | CONFIRMED | WAHA send failures classified by numeric HTTP status, not by reply text | sanad-emu-gateway-dispatch |
| S-39 | PARTLY | money detector catches Fawry transfers and applicant-paid commission; employer-paid commission and sales commission are not flagged | sanad-verify |
| S-42 | CONFIRMED | `.env.example` documents every SANAD_* variable + JSEARCH_API_KEY, safe defaults, empty secrets | — |
| S-43 | PARTLY | CLAUDE.md AI-stack lines match the current code | — |
| S-44 | CONFIRMED | six Sanad cron routes use a constant-time bearer check (`src/lib/server/cron-auth.ts`) | cron-auth |
| S-46 | PARTLY | «وظيفتين مناسبين» dual form; malformed 200 JSON is a parse error (timeouts stay timeouts); rest skipped (cosmetic) | sanad-funnel-engine, sanad-llm-providers |
| R-03 | CONFIRMED | `docs/sanad/INCIDENT.md` breach runbook (names/channel left for the owner and counsel) | — |
| R-07 | PARTLY | connect page explains Google's unverified-app screen until `SANAD_GMAIL_APP_VERIFIED=true` | sanad-gmail-oauth |
| S-03 | OWNER | `docs/sanad/R2_KEY_ROTATION.md` checklist only; nothing rotated | — |
| G-01 | new | `no-delete-guard` exempted Sanad Gmail grant deletion (privacy deletes); it still fails on `src/lib/messenger/sendpulse.ts`, which is not Sanad | no-delete-guard |

## Not changed

| id | verdict | reason |
|---|---|---|
| S-01 | ALREADY FIXED | K3 review path exists (`review/decide.ts`, `/api/sanad/review`), tested end to end |
| S-08 | NOT REPRODUCED | 5 sends/day vs 10 reservations is intended; send cap is enforced at authorise time |
| S-11 | NOT REPRODUCED | mp3/m4a are rejected before the budget; the customer gets the "send a normal voice note" reply |
| S-12 | PARTLY | unproven without a recorded long-CV response; raising limits costs money |
| S-13 | CONFIRMED | hidden-text scan is partial; extra concealment cases skipped (#23/#33) |
| S-15 | PARTLY | dry mode limit is documented; admin transfer already exercises the funnel |
| S-17 | PARTLY | needs a lost provider id plus an overwrite; rare, skipped |
| S-23, S-24 | PARTLY | need concurrent changes / persistent DB failure; rare, skipped |
| S-25 | NOT REPRODUCED | email_auto strictness is by design; K3 now handles the approval route |
| S-27 | PARTLY | 7-digit display scrub is deliberate (phones); rare |
| S-32 | CONFIRMED | not changed: the 2,000-row scan cap means grouping can't guarantee complete per-customer sets without a pagination change; performance only |
| S-33, S-34 | PARTLY | cosmetic; skipped |
| S-35 | NOT REPRODUCED | all four modules have callers |
| S-37 | PARTLY | ordering/latency; deferred case already listed in PLAN §9 |
| S-38 | PARTLY | implicit MX is a rare edge case; transient DNS retention is intended |
| S-45 | NOT REPRODUCED | private-only QC already makes zero model calls (tested) |
| S-47 | PARTLY | real count: 230 runner suites = 73 Sanad unit + 37 Sanad emulator + 120 other (233 .test.ts files incl. 3 not discovered); the 110 "unit" in PLAN mixes both |
| S-48 | ALREADY FIXED | Phase K built (K1–K5) |
| S-31 note | — | the digest's deadline is the delivery-ack cutoff, as before; email items stay approvable until their approval deadline (Codex minor, unchanged semantics) |

## Needs the owner (code waits)

1. **S-04** Firestore rules: who may read Sanad conversations from the client — a) admin + reviewers only (recommended), b) + assigned staff, c) all gateway readers (today). Needs a coordinated inbox-query change and a manual rules deploy.
2. **S-09** one customer's bounce report suppresses an employer inbox for everyone — a) keep, b) per customer, c) staff confirms before a global block (recommended).
3. **S-22** Qalyubia without a metro → residency "unknown" — a) keep town-level rule (recommended), b) all Qalyubia = Greater Cairo.
4. **S-26** preview hides jobs with unknown location — a) keep (recommended), b) show them labelled.
5. **S-28** experience tolerances fixed in code — a) keep (recommended), b) make configurable.
6. **S-41** only accounting + engineering tracks — a) keep until supply exists (recommended).
7. **S-49** free-preview pool can be drained by many numbers — a) editable ceilings (recommended), b) daily free cap, c) stronger identity.
8. **S-50** "20 sends with no reply → human review" is not in code (20 is a cohort sample size) — a) keep cohort rule (recommended), b) add a per-customer hold, c) alert only.
9. **S-51** same job to 3 customers with similar openings — a) keep 3 and watch (recommended), b) cap 1.
10. **S-05** make deploys wait for emulator suites (~60 min) — today the new workflow only reports.
11. **S-03** rotate the R2 key, then plan the history scrub (`R2_KEY_ROTATION.md`).
12. **S-20 / R-02** check from outside that port 3000 is closed; confirm WAHA API key length and dashboard auth on the VPS. Topology conflict is already settled by #30 (number 99 inside the existing gateway).
13. **S-40** confirm the Gemini key's project is really paid (`SANAD_GEMINI_PAID=true` is trusted).
14. **R-01** Arabic CV font (Cairo today) — a) compare Cairo / Amiri / Noto Kufi first (recommended), b) tighten the PDF gate now, c) add DOCX.
15. **R-04** consent copy lacks a stop word and "no charge before agreement"; proactive messages ride on processing consent — wording needs owner/lawyer text.
16. **R-05** guarantee 2 is tied to "no interview reported" — the research warns against this; a) keep, b) activity-only, c) no public guarantee in the pilot (recommended). Commercial terms — not changed.
17. **R-06** K2 metrics gaps (paid-customer Gmail completion, bounce/subject-error rates, supervision minutes, 300-send marker) — choose scope.
18. **R-03** fill the names and counsel-confirmed channel in INCIDENT.md.

## Test results on the final branch (27 Nov, Windows, worktree `D:\cveeez-wt\sanadfix`)

| command | result |
|---|---|
| `npx tsc --noEmit` | exit 0 |
| `npm test` (all 233 runner suites) | 230/233 pass. Failing: `ds-lint` (`src/components/ds/entity-drawer.tsx`), `western-digits-guard` (`src/app/dashboard/whatsapp/sendpulse/page.tsx:39`), `no-delete-guard` (`src/lib/messenger/sendpulse.ts:150`). All three fail on main d87b06d as well and are outside Sanad. |
| `npm test -- sanad-` | included above; all Sanad unit suites pass |
| `npm run test:emu` | 37/37 pass in 80 min, including `sanad-emu-daily-send` (the suite the owner saw fail under load; S-06) |

Main before the branch: 110/110 Sanad unit suites pass; full run 227/230 with the same three non-Sanad failures plus the Sanad Gmail case of `no-delete-guard` (fixed by G-01).
