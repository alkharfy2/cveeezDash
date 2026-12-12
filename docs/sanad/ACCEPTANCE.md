# Sanad — acceptance matrix (Phase K, K5)

**Status:** 2026-11-26. Every requirement of the brief (R1–R10), every guardrail (G1–G16, brief §8), every safety goal (S1–S12, PLAN §1.2) and every accepted review round maps to the test that proves it.

**How it is checked:**
- `sanad-acceptance` (unit) parses the tables below.
- Each evidence row names a test file and a case: a scenario title or a success message, written exactly as it appears in that file. The test fails if the file is missing or the case text is not in it.
- It also fails if any of R1–R10, G1–G16 or S1–S12 has no row.
- **Exit (K5):** this test passes, and the cited suites are green: `npm test -- sanad-`, plus `npm run test:emu` from `C:\cvz`.

Rows marked `manual` are not code properties. They are proven in Phase L (dogfood), in the 99 week (E7) or by the owner, as the row says.

## Brief requirements (R1–R10)

| ID | Requirement | Test file | Case |
|---|---|---|---|
| L6 | Phase L staff allowlist enforced at dispatch; production daily sends stay dry outside dogfood | `sanad-emu-dogfood.test.ts` | `L6 dogfood refuses non-staff dispatch, sends staff, and keeps production daily dry outside dogfood` |
| R1 | Job intake and supply counter | `sanad-emu-pool.test.ts` | `report: eligible only; dual-channel vacancy once; seats follow each guarantee` |
| R1 | Automatic sources go through the B6 checks | `sanad-jsearch.test.ts` | `fixture jobs: curated trust required for auto; kit / needs-approval / drop exactly as the B6 table says` |
| R2 | Consent comes before any processing; stored with its version | `sanad-funnel-engine.test.ts` | `consent precedes all processing; refusals purge pending files and allow explicit re-consent` |
| R2 | Onboarding end to end on the emulator | `sanad-emu-funnel-flow.test.ts` | `Passed emulator funnel flow, dedup, leases, erasure, reset and transport isolation` |
| R3 | Day-0 jobs: 3 previews with one contact shown | `sanad-emu-preview.test.ts` | `Preview projection, proof selection, budgets, cache reuse and public descriptions passed` |
| R4 | Gmail: exact scopes, sealed token, revoke | `sanad-emu-gmail-oauth.test.ts` | `happy path: PKCE + exact scopes → sealed token bound to the owner; link, state and replays spent` |
| R4 | Revoke from WhatsApp | `sanad-emu-gmail-oauth.test.ts` | `WhatsApp commands: «اربط الإيميل» → a live link; «افصل الإيميل» → revoked at Google; not allowed without apply` |
| R5 | Requirements before score; reasons | `sanad-match.test.ts` | `all 17 fail codes block matching and have Arabic exclusion reasons` |
| R5 | Guardrails 3–9 under concurrent runs | `sanad-emu-alloc.test.ts` | `F1–F13 transactional eligibility, capacities, matching, versions, deadlines, attribution, inbox and run fences` |
| R6 | A planted claim blocks the send | `sanad-cv-validate.test.ts` | `Claim validator: planted=` |
| R6 | Email ≤ 120 words, in the post's language | `sanad-cv-email.test.ts` | `variants, requests and word limits` |
| R6 | The PDF passes the quality check | `sanad-cv-pdf-gate.test.ts` | `generated PDF checks passed` |
| R7 | «1 3» / «كله» bind to the stored digest | `sanad-emu-daily-digest.test.ts` | `numbers bind to stored application IDs, duplicates are harmless; invalid lists approve nothing` |
| R7 | Autopilot only after 5 approvals | `sanad-emu-daily-autopilot.test.ts` | `five distinct customer approvals, current subject, spacing and a committed offer only once` |
| R7 | The 2-hour cancel works | `sanad-emu-daily-autopilot.test.ts` | `at delivered+1h59 no approval; +2h atomically binds content and queue dry sends` |
| R8 | ≤ 5 a day, working hours, gaps, idempotent | `sanad-emu-daily-send.test.ts` | `the independent day guard caps even dry attempts at five and resets on the next Cairo day` |
| R8 | Gmail message ids stored, never sent twice | `sanad-emu-gmail-send.test.ts` | `queue → Gmail: one exact message, ledger consumed with the Gmail id, never sent twice` |
| R8 | Respects DRY_RUN | `sanad-emu-daily-send.test.ts` | `production stays dry unless every real-send switch is set` |
| R9 | Evening summary and Thursday report + «حد كلمك؟» | `sanad-emu-daily-summary.test.ts` | `last working day includes immutable weekly list and item-bound outcomes only after delivery` |
| R9 | Status page through a signed link, no PII | `sanad-emu-daily-status.test.ts` | `a bearer can only load its own customer and current-subject application data` |
| R10 | Global and per-customer kill | `sanad-emu-safety-kill.test.ts` | `dispatcher: a kill flipped by the other slot right before the HTTP call stops the send; queued turns are dropped` |
| R10 | DRY_RUN toggle never enables real sends alone | `sanad-emu-safety-kill.test.ts` | `switch writers: audited, unchanged/unknown refused, fixed reasons only, dry stays the default` |
| R10 | Metrics page | `sanad-emu-metrics.test.ts` | `metrics: O1 per working day, O2/O3 unknowns apart, O4 day-14 cutoff, spend, 99 counter, kill criteria` |
| R10 | The 5% audit queue | `sanad-emu-review.test.ts` | `an email under review waits (even approved by the customer) until a reviewer approves the exact bytes` |

## Guardrails (G1–G16, brief §8)

| ID | Guardrail | Test file | Case |
|---|---|---|---|
| G1 | No invented facts | `sanad-cv-model-layer.test.ts` | `planted failures, 0 misses` |
| G1 | The tailored CV is validated against the master | `sanad-cv-validate-cv.test.ts` | `fixture/post pairs passed; tampered content, fallback, snapshot, selections and titles refused` |
| G2 | Apply email verbatim in the post | `sanad-verify.test.ts` | `apply email: whole token, strict mailbox` |
| G2 | MX lookup | `sanad-verify.test.ts` | `MX: ok / no_mx / null_mx / nxdomain / timeout / error, never throws` |
| G3 | ≤ 3 customers per job | `sanad-emu-alloc.test.ts` | `vacancy, employer-role, active employer-role and daily reservation caps` |
| G4 | ≤ 10 sends per HR inbox in 7 days | `sanad-emu-alloc.test.ts` | `rolling inbox window, customer sends, Cairo hours and reapply day 59/61` |
| G5 | ≤ 5 a day per customer, working hours, random gaps | `sanad-emu-daily-send.test.ts` | `per-customer gap is stable across retries, other customers continue, overlapping runs serialize` |
| G5 | Working hours | `sanad-emu-daily-send.test.ts` | `09:00 inclusive, 17:00 exclusive; Friday and holidays do no preparation or sending` |
| G6 | No re-apply within 60 days | `sanad-emu-alloc.test.ts` | `rolling inbox window, customer sends, Cairo hours and reapply day 59/61` |
| G7 | Post age ≤ 10 days, < 72 h first | `sanad-normalize.test.ts` | `freshness: oldest bound, working hours only, holidays, no re-anchoring, 10-day cap` |
| G8 | No posts that ask for money | `sanad-verify.test.ts` | `money requests flagged` |
| G8 | Fee members never make a vacancy eligible | `sanad-emu-pool.test.ts` | `HC1: posting facts stored; eligible vacancy union excludes fee members` |
| G9 | Never the current employer or an excluded company | `sanad-match.test.ts` | `employer exact/whole-word/short-key exclusions and confidential approval` |
| G10 | A bounced address stops for the reporting customer at once and for everyone once staff confirm (S-09 c) | `sanad-emu-daily-summary.test.ts` | `bounce binds sole recent email, holds only its customer, and reports deduplicate until admin confirms or releases` |
| G11 | Unknown answer → ask, never guess | `sanad-match.test.ts` | `every unknown code, question key, requirement conflict and old-job preview gating` |
| G12 | First 3 CVs + 5% held for a person | `sanad-emu-review.test.ts` | `an email under review waits (even approved by the customer) until a reviewer approves the exact bytes` |
| G12 | The sample is deterministic | `sanad-review.test.ts` | `review sample determinism, reviewer list, summary review lines` |
| G13 | `gmail.send` only, encrypted, one-tap revoke | `sanad-emu-gmail-oauth.test.ts` | `granular consent without gmail.send → refused and the new grant revoked; a live same-account grant survives` |
| G13 | Token encryption | `sanad-gmail-crypto.test.ts` | `Tamper: every field, a copy onto another customer, another KEK, extra and missing fields.` |
| G14 | No automatic submission on job boards | manual | By construction: the only transports are WhatsApp (dispatcher) and `gmail.send` (mail queue); site jobs go to the customer as a kit. Checked in Phase L. |
| G15 | Consent stored; application log; «امسح بياناتي» | `sanad-emu-erasure.test.ts` | `erasure: access ends at once (subject, files, Gmail); the purge leaves only documented proofs and records` |
| G15 | Every collection has a deletion rule | `sanad-data-inventory.test.ts` | `every collection has a deletion rule and is documented` |
| G16 | Opt-in check and 2 proactive messages a day | `sanad-emu-daily-summary.test.ts` | `digest plus summary and three kits take two slots; third proactive turn is capped, including production dry` |

## Safety goals (S1–S12)

| ID | Goal | Test file | Case |
|---|---|---|---|
| S1 | Zero invented claims reach an employer | `sanad-cv-validate.test.ts` | `Claim validator: planted=` |
| S1 | Human review of the first 3 and a 5% sample | `sanad-emu-review.test.ts` | `a rejection blocks the record, releases the allocation (idempotent) and the summary says so` |
| S2 | Zero cap breaches | `sanad-emu-alloc.test.ts` | `concurrent idempotent reservation, last-slot race and expired lease versus sweep` |
| S2 | Midnight rollover, exactly-once send | `sanad-emu-alloc.test.ts` | `midnight counters, Sunday digest, exactly-once send/guarantee and ambiguous review holds` |
| S3 | No proactive message without an active opt-in | `sanad-emu-daily-digest.test.ts` | `gateway digest is proactive, passes dry opt-in guards; delivery ack is idempotent` |
| S3 | STOP racing dispatch | `sanad-emu-daily-digest.test.ts` | `gateway STOP racing preparation and a changed allocation version cannot queue stale content` |
| S4 | No email to an address not verbatim in the post | `sanad-parse.test.ts` | `parser: verbatim email decided in code` |
| S4 | De-obfuscation is fixed and code-only | `sanad-jsearch.test.ts` | `de-obfuscation: fixed transforms only, and only into a valid mailbox` |
| S5 | Sanad never degrades sales on 99: campaigns, follow-ups and the sales AI stay out | `sanad-emu-gateway-handoff.test.ts` | `Passed handoff routing, leases, private AI histories, classifier and campaign/follow-up exclusions` |
| S5 | Shared per-number counter under a sub-cap | `sanad-emu-cap.test.ts` | `concurrent claims → exactly` |
| S5 | CV sales and response times on 99, memory peak | manual | The 99 week (E7/D7): measured against a 4-week baseline before any expansion. |
| S6 | Customer data only to non-training providers | `sanad-llm-boundary.test.ts` | `customer-data boundary, factory isolation, tariff bounds, and denial outcomes passed` |
| S6 | Import boundary: no dashboard AI ladder | `sanad-boundary.test.ts` | `import boundary: no Sanad file imports the dashboard AI ladders` |
| S7 | Spend ≤ cap, free sub-budget | `sanad-emu-budget.test.ts` | `20 racing reservations respect the cap; free pool ceiling holds; paid still runs; settle once` |
| S7 | LLM and audio caps under concurrency | `sanad-emu-llm-budget.test.ts` | `concurrent LLM/audio caps, settlement, ambiguous spend, shared pools, and alerts passed` |
| S8 | Explicit consent before AI processing | `sanad-funnel-engine.test.ts` | `consent precedes all processing; refusals purge pending files and allow explicit re-consent` |
| S8 | PDPL licence and cross-border permit | manual | Owner filing (DECISIONS #15). |
| S9 | No commit can switch Sanad on | `sanad-config.test.ts` | `off and dry unless SANAD_ENABLED=true` |
| S9 | Real sends need four conditions | `sanad-config.test.ts` | `real sends need production + SANAD_DRY_RUN=false + runtime doc dryRun:false` |
| S9 | Tests never reach a real service | `sanad-boundary.test.ts` | `L0 guard: tests can only reach loopback; provider keys are stripped` |
| S10 | Job-search requests carry no personal data | `sanad-normalize.test.ts` | `S10: queries built from canonical ids only; free text refused` |
| S11 | Website authority requires independent curatedKnown corroboration | `sanad-emu-pool.test.ts` | `employers: website provisional unless curatedKnown; agency inbox never merges; conflicts ambiguous; provisional folded` |
| S11 | B6 checks per job | `sanad-checks.test.ts` | `B6 table: drop / hold / kit / needs-approval / auto, with every reason logged` |
| S12 | Sanad media never at a public URL | `sanad-emu-gateway-worker.test.ts` | `Passed gateway worker scenarios 1–11, commit-time takeover and private media` |
| S12 | Private storage, signed links | `sanad-emu-storage.test.ts` | `emulator storage lifecycle, serving, revocation, isolation, and purge passed` |

## Review rounds (accepted findings → regression tests)

Plan rounds 1–12 changed the plan; their resolutions are traced in `PLAN.md` §10.1. The rows below cover the rounds that changed code. Each round's fixes have their regression cases in the cited suite. Finding-level detail lives in `docs/sanad/reviews/`.

| Round | Findings | Test file | Case |
|---|---|---|---|
| Plan r1–r9 (W4, V1, email extractor) | Code defects found by plan reviews | `sanad-verify.test.ts` | `salvage attacks rejected` |
| B1–B3 (Phase B code) | Pool, employers, rounds | `sanad-emu-pool.test.ts` | `B3-R1: inbox-keyed posts never join a website employer; one vacancy per distinct text` |
| D-1, D-2, D-3, D-adv | Customer-data foundations | `sanad-review-round1.test.ts` | `Passed D1 master gate, D3 correction replay, F2 code binding and F4 exact subject provenance` |
| D-adv round 2 | N1–N7, F3 | `sanad-review-round2.test.ts` | `Passed round 2 regressions: N1, N2, N3, N4, N7 and F3` |
| D-adv (logs) | Redaction | `sanad-redact.test.ts` | `logs scrub late-bound secrets, credentials, signed URLs and personal identifiers` |
| H-1, H-2, H-3 | Requirements + score | `sanad-match.test.ts` | `X8 metro commute, governorate restriction and residency comparison` |
| H-1 (parser) | Requirement extraction | `sanad-requirements.test.ts` | `union: all six permutations, every conflict, intersections, bounds, deterministic text and caps` |
| F-1 (Codex) | Funnel engine | `sanad-funnel-engine.test.ts` | `F1/F2/F7/F8/F9/F13/F14/F15 engine regressions passed` |
| F-1 (Gemini) | Card controls, STOP, captions | `sanad-funnel-engine.test.ts` | `G1-G5 card controls, human ownership, STOP normalization, captions and preview failures passed` |
| F-2 | N1–N5, F7 | `sanad-funnel-engine.test.ts` | `round-2 fixes: paid return needs consent, no refund after a paid transcription, long payment questions` |
| E-1, E-2 | Gateway dispatcher | `sanad-emu-gateway-dispatch.test.ts` | `13 required cases + safety races/retries` |
| E-1 (save) | Gateway save | `sanad-emu-gateway-save.test.ts` | `Passed all 16 gateway save scenarios, legacy-off shape, privacy, dedup and history races` |
| G (plans) | Activation saga | `sanad-emu-plans.test.ts` | `plans config/audit, activation races, seats, guarantees, recovery, expiry fencing and gateway ownership/outbox` |
| H (allocation, halloc) | Ledger F1–F13 | `sanad-emu-alloc.test.ts` | `F1–F13 transactional eligibility, capacities, matching, versions, deadlines, attribution, inbox and run fences` |
| I r1, r2 | Tailoring | `sanad-cv-tailor.test.ts` | `40 fixture pairs: copy-only IDs/text, coverage, provenance, language, stable ranking, caps, headline, hash and page trim rules` |
| J (Gemini, c69b97f) | Daily loop | `sanad-emu-daily-send.test.ts` | `older approved rows that cannot be worked on never starve a later sendable item` |
| C (Gemini c1–c3) | OAuth races | `sanad-emu-gmail-oauth.test.ts` | `two tabs finish together: one claims the link, the other is busy, nothing is revoked` |
| C (sender) | Ambiguous sends | `sanad-emu-gmail-send.test.ts` | `5xx, dropped connection and timeout are ambiguous → review, never retried; 4xx is definite` |
| K-T2 (Gemini) | Reviewer verdict, held kits | `sanad-emu-review.test.ts` | `a kit still under review on its extra day is not held again; a rejection that day is reported` |
| K-T2 (Gemini) | Release that did not land | `sanad-emu-review.test.ts` | `a rejection whose release did not land is finished by the mail queue, never sent` |
| K-T4 (Gemini) | Kill criterion before the morning run | `sanad-emu-metrics.test.ts` | `Before today's allocation run completes, today is left out` |

| Codex C/J/K A1, B1 | A quoted older digest never approves today | `sanad-emu-daily-digest.test.ts` | `quoted yesterday digest item one clarifies without approving either delivered list` |
| Codex C/J/K A1, B1 | A quoted cancel never touches today | `sanad-emu-daily-digest.test.ts` | `quoted old digest all none and cancel never mutate today allocations` |
| Codex C/J/K A1 | Raw quoted ids never stored | `sanad-emu-gateway-save.test.ts` | `quoted WhatsApp ids are normalized and only keyed hashes reach saved Sanad work` |
| Codex C/J/K C5 | Gmail disconnect after a handoff | `sanad-emu-gateway-worker.test.ts` | `handed-off Gmail disconnect revokes the grant silently and remains idempotent` |
| Codex C/J/K C5 | Gmail disconnect with routing off | `sanad-emu-gateway-worker.test.ts` | `routing-off Gmail disconnect revokes the grant silently and remains idempotent` |
| Fix review R1 | A token failure inside the sender waits | `sanad-emu-gmail-send.test.ts` | `disconnect after preflight before sender token read preserves approval and reconnect sends later` |
| Fix review R2 | Quoted «1» on the autopilot offer | `sanad-emu-daily-summary.test.ts` | `quoted evening summary enables autopilot only after the existing consent and delivery checks` |
| Fix review R2 | Quoted answer to the bounce question | `sanad-emu-daily-summary.test.ts` | `quoted dispatched bounce question binds one number only within its same day two hour window` |
| Fix review R2 | Quoted outcome on a later day | `sanad-emu-daily-summary.test.ts` | `quoted latest weekly report accepts explicit interviews on a later day while an open digest waits` |
| Fix review R4 | «قدّمت 1» honours the quoted summary | `sanad-emu-daily-summary.test.ts` | `quoted Monday kit submission records Monday item A instead of Tuesday item B` |
| Fix review (kit PDF quote) | «قدّمت 1» quoting the kit PDF | `sanad-emu-daily-summary.test.ts` | `quoted Monday kit PDF records Monday kit despite Tuesday also numbering its kit one` |
| Fix review G4 | «قدمت على 2» | `sanad-funnel-grammar.test.ts` | `kit submission accepts Arabic prepositions before the application number` |
| Codex C/J/K B2 | Negative emoji never approve | `sanad-funnel-grammar.test.ts` | `negative emoji never approve cancel or record numbered outcomes` |
| Codex C/J/K B11, C11 | Invisible marks before punctuation | `sanad-funnel-grammar.test.ts` | `invisible marks are removed before daily command punctuation` |
| Codex C/J/K B3 | «وقّف التلقائي.» stops autopilot | `sanad-funnel-grammar.test.ts` | `decorated autopilot stop keeps activation consent grammar strict` |
| Codex C/J/K B8 | «قدّمت N» recorded | `sanad-emu-daily-summary.test.ts` | `kit submission binds each number to the newest delivered current subject summary without another slot` |
| Codex C/J/K B4, A6, K7 | Kit revalidated before transport | `sanad-emu-gateway-dispatch.test.ts` | `kit transport revalidates allocation and approval for PDF and cover text` |
| Codex C/J/K B4 (follow-up) | Cover letter after an early PDF ack | `sanad-emu-gateway-dispatch.test.ts` | `PDF delivered and acked before cover dispatch still sends the cover text` |
| Codex C/J/K B7 | The link rides in the PDF caption | `sanad-emu-daily-summary.test.ts` | `kit PDF caption carries apply link and submission number before the separate cover letter` |
| Codex C/J/K B7 (follow-up) | A long link never breaks the summary | `sanad-cv-kit.test.ts` | `2000-character apply URL keeps the summary and starts the cover text` |
| Codex C/J/K B9 | Thursday kits get an outcome question | `sanad-emu-daily-summary.test.ts` | `Thursday summary asks about its new kits and refuses outcomes until PDF delivery` |
| Codex C/J/K A2, K2 | Kill during the Gmail token wait | `sanad-emu-gmail-send.test.ts` | `customer kill committed during Gmail token wait prevents HTTP and resumes after lift` |
| Codex C/J/K A2 | STOP during the Gmail attempt write | `sanad-emu-gmail-send.test.ts` | `gateway STOP committed during Gmail attempt write prevents the HTTP request` |
| Codex C/J/K C1 | Disconnect during the send waits | `sanad-emu-gmail-send.test.ts` | `Gmail disconnect during send preserves the approved reserved allocation` |
| Codex C/J/K C2 | Staff smoke re-checks the kill | `sanad-emu-gmail-oauth.test.ts` | `staff smoke rechecks global kill committed during the Gmail attempt write` |
| Codex C/J/K K3 | A late kill keeps the approved email | `sanad-emu-safety-kill.test.ts` | `late customer and global kills return authorised mail to reserved and send after lift` |
| Codex C/J/K K3 (follow-up) | A failing final check keeps it too | `sanad-emu-gmail-send.test.ts` | `throwing final queue check preserves approval and returns the allocation to reserved` |
| Codex C/J/K A8 | The queue scan never starves | `sanad-emu-daily-send.test.ts` | `persistent scan cursor reaches a sendable item beyond four hundred blockers and wraps` |
| Codex C/J/K C6 | Revoked rows cannot hide a live owner | `sanad-emu-gmail-oauth.test.ts` | `twenty retained revoked token rows cannot hide a connected owner of the shared Google grant` |
| Codex C/J/K K1 | Media prune age 72 h | `sanad-emu-erasure.test.ts` | `media prune keeps a 72-hour margin for the retry backlog` |
| Codex C/J/K K8 | Waitlist re-add survives the purge | `sanad-emu-erasure.test.ts` | `erasure preserves a waitlist re-add between the cutoff read and delete` |
| Codex C/J/K K9, K10 | Strict Phase K inputs | `sanad-authz.test.ts` | `review config rejects misspellings and merges partial updates onto current settings` |
| Codex C/J/K K10 | Strict safety route | `sanad-authz.test.ts` | `safety refuses unknown keys, wrong types and malformed optional confirmations` |
| Codex C/J/K K11 | Simulator outside live funnel metrics | `sanad-emu-metrics.test.ts` | `funnel metrics isolate live customers from simulator and marked test conversations` |
| Codex C/J/K K13 | Acceptance refuses trivial evidence | `sanad-acceptance.test.ts` | `acceptance refuses trivial tokens and manual-only safety evidence` |

The Codex xhigh reviews of C, J and K ran 2026-11-26. `reviews/ckj-codex-triage.md` lists the items deferred as rare races.
