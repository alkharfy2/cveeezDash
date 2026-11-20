VERDICT: major-rework

### F1 [critical] Proposed reuse bypasses the paid-provider boundary

**Where:** §1.2 S6; Phases A, E and G.

**Problem:** The boundary protects calls made through it. Existing CV and transcription functions call other providers directly; reusing them can disclose customer data despite S6 passing.

**Evidence:** `src/ai/gateway.ts:223` enters the general fallback ladder; `src/lib/cv-v2/ai/structured-fallback.ts:286` calls Groq; `src/lib/audio-transcribe.ts:110` tries Groq first. The boundary merely trusts `provider.tier` at `src/lib/sanad/llm/types.ts:69`.

**Fix:** Add: “Before E/G integration, implement paid-only text, image/PDF and audio adapters. Sanad must not call existing provider-calling flows directly. Verify configured accounts’ paid status and test that primary failure makes zero requests to Groq, Zen or NVIDIA.”

### F2 [critical] Fact IDs do not establish that a claim is true

**Where:** §1.2 S1; Phase G.

**Problem:** Existing employers, dates, titles and numbers can be recombined into invented claims while every token references a valid fact. Neither 50 planted cases nor ten inspected pairs establishes semantic correctness.

**Evidence:** G3 describes traceability of individual fields; it does not define validation of their relationships or the final attachment.

**Fix:** Replace G3 with: “Validate complete claims, including employer–role–date relationships, quantities and qualifiers. Prefer selection/reordering of confirmed clauses; unverified paraphrases or translations require review. Validate the final email and PDF, persist their hashes and fact versions, and invalidate validation and approval whenever content changes.”

### F3 [critical] Test and dogfood isolation is only a promise

**Where:** §3 L1–L6; Phase J.

**Problem:** No task implements the staff allowlist or redirect enforcement. Redirecting email alone leaves WhatsApp exposed. Ambient production credentials or a replayed customer webhook could escape the test flow.

**Evidence:** `src/lib/sanad/config.ts:41` enables the module globally; it has no staff restriction. `scripts/run-tests.mjs:16` runs every suite without a filter, although the plan acknowledges network-capable suites.

**Fix:** Add: “Automated tests reject non-loopback service endpoints and production credentials. Use `npm test -- sanad-`. Dogfood requires an enforced customer/WhatsApp-recipient allowlist at every entry and send boundary. Email redirection replaces every To/Cc/Bcc recipient, fails closed when absent, and never falls back to the original destination.”

### F4 [critical] Allocation counters do not necessarily cap actual sends

**Where:** §1.2 S2; Phases F and H.

**Problem:** The plan does not define reservation, consumption or release semantics. Yesterday’s scheduled allocations plus today’s new allocations can exceed today’s send cap; cancellation or failure can incorrectly free already-used capacity.

**Evidence:** F owns transactional allocation; H separately owns sending. Neither specifies one durable reservation shared by both.

**Fix:** Add: “Define reservation states keyed by application ID. Atomically authorize each send against current Cairo-day, rolling-seven-day, job and reapplication limits. Specify release rules for cancellation, definite failure and ambiguous delivery. Test deferred sends, midnight rollover, duplicate reservations and concurrent allocation plus dispatch.”

### F5 [critical] Timeout handling omits crash-induced duplicates

**Where:** Phase C3; Phase H tests; §8 blue/green risk.

**Problem:** A worker can die after Gmail accepts an email but before the success write. An expired lease must not make that application sendable again. WhatsApp has the same remote-acceptance gap.

**Evidence:** C3 covers an observed ambiguous exception; H promises “idempotent” sending and an L2 retry test. Firestore cannot atomically commit a remote transport’s acceptance.

**Fix:** Add: “An abandoned `sending` attempt becomes `needs_review`, never automatically retryable. Fence stale workers and verify transport SDK retry settings. Test acceptance followed by process death, failed success persistence, lease expiry and overlapping workers. Apply an explicit ambiguity policy to WhatsApp too.”

### F6 [major] Moving 99 does not retire its sales paths

**Where:** Phase D3/D5; §6.

**Problem:** An inbound webhook deny-list does not stop existing sales sends, session healing or history imports involving 99. Moving the session can also break replies to its existing sales conversations.

**Evidence:** `src/app/api/waha/send/route.ts:84` derives the old session from conversations; `src/lib/gateway/campaign-engine.ts:128` uses stored campaign sessions; `src/app/api/cron/gateway-history-sync/route.ts:35` reads gateway sessions independently.

**Fix:** Add a cutover task: “Before moving 99, freeze its sales queues, exclude it from all sales send/heal/import/session-management paths, preserve its conversation history, and define the operator response for old conversations. Confirm 38 works, then move 99 with separate storage and a rollback procedure.”

### F7 [major] Opt-out and queued-send authorization are missing

**Where:** §1.2 S3; Phase D4/D5; Phases E–H.

**Problem:** An opt-in check at enqueue time cannot protect messages queued before STOP, consent withdrawal or account deletion. STOP has no assigned implementation task.

**Evidence:** D tests initial opt-in refusal and code reuse, not withdrawal after enqueue. Decision #2 also authorizes one specific non-subscriber redirect, contradicting S3’s absolute wording.

**Fix:** Add: “Implement STOP/resume commands and recheck active opt-in, consent and customer status immediately before transport invocation. Withdrawal cancels pending work. Test withdrawal racing dispatch. S3 permits only Decision #2’s inbound-triggered sales redirect, deduplicated across webhook retries.”

### F8 [major] The kill-switch test contradicts the runtime cache

**Where:** Phase A completion claim; Phase I tests.

**Problem:** The runtime document can remain stale for 30 seconds per process. “Stops dispatch mid-run” is undefined, and the existing tests exercise only the pure resolver.

**Evidence:** `src/lib/sanad/config.ts:51` sets a 30-second cache; `src/lib/sanad/config.ts:62` returns it. `src/lib/__tests__/sanad-config.test.ts:2` imports only `resolveSanadRuntime`.

**Fix:** Add: “Each transport invocation performs an authoritative runtime and customer-kill check. Define the acknowledged stop latency and treatment of requests already in flight. Test runtime-document changes, read failures and both blue/green processes; resolver tests alone do not satisfy this gate.”

### F9 [major] Private document storage disappeared from the plan

**Where:** Phases D, E, G and I.

**Problem:** There is no task for private storage of CVs, recordings or tailored PDFs. Reusing the gateway media helper publishes them.

**Evidence:** `AUDIT.md` §C3.5 requires private storage. `src/lib/gateway/waha-client.ts:255` sets public caching and `src/lib/gateway/waha-client.ts:258` returns a public URL.

**Fix:** Add before E: “Provision Sanad storage with public access disabled. Download media through the authenticated Sanad WAHA client; serve documents through authorized, expiring access. Test anonymous access denial and deletion of original, derived and WAHA-local media. Do not reuse the public gateway upload path.”

### F10 [major] Public endpoints lack an authorization contract

**Where:** Phases B–E, H and I.

**Problem:** Signed state and browser-denied Firestore rules do not establish customer ownership, replay protection or API authorization.

**Evidence:** `src/lib/mcp/registry.ts:5` explicitly states that Admin SDK access bypasses rules. The plan specifies one moderator capability but no complete API capability/ownership matrix.

**Fix:** Add: “List authorization for every route. Use expiring, high-entropy, atomically consumed opt-in/OAuth tokens bound to the intended customer and onboarding session; bind OAuth state to PKCE and browser state. Test replay, cross-customer access and privilege escalation. Status links expire and rotate. Explicitly hard-block `sanad_oauth` from both MCP servers.”

### F11 [major] Paid activation and subscription lifecycle have no phase

**Where:** Phases D–K; §6.

**Problem:** Opt-in is implemented, but payment confirmation, activation, expiry, renewal, waitlisting and guarantees are not. The existing payment flow cannot supply Sanad entitlements automatically.

**Evidence:** Decision #3 requires a manual activation button. `src/lib/server/payment-matcher.ts:51` searches tasks, not Sanad subscriptions. Brief §10 defines prices, extensions and a free-month guarantee.

**Fix:** Add a phase before H: “Implement audited manual payment-to-plan activation per Decision #3, including its single-use code, configured prices/duration, seat reservation, expiry and renewal. Separate free previews from paid sending entitlement. Implement both guarantees and test duplicate activation, expiry and renewal races.”

### F12 [major] Approvals are not bound to immutable applications

**Where:** Phase H.

**Problem:** A delayed “1 3” can refer to yesterday’s digest; duplicate webhook delivery can inflate approval counts. The two-hour window has no defined starting event.

**Evidence:** H specifies grammar and thresholds but no digest identity, job mapping, content version or duplicate-message handling.

**Fix:** Add: “Persist each digest’s immutable numbered mapping and application versions. Consume inbound message IDs once; reject stale or ambiguous approvals. Count each distinct manual approval once. Start cancellation eligibility from confirmed digest delivery, hold autopilot sends when notification fails, and test cancel-versus-dispatch races and later content edits.”

### F13 [major] Bounce suppression is completely uncovered

**Where:** Phases C, F and H.

**Problem:** G10 has no implementation or negative test. MX success does not show that a particular mailbox accepts email.

**Evidence:** Brief G10 requires removal for every customer; brief §9 explicitly says send-only Gmail cannot observe bounce notices. No phase assigns customer bounce reporting or global suppression.

**Fix:** Add: “Implement a bounce-report command tied to a sent application. One accepted report globally suppresses the normalized inbox and cancels its queued applications. Recheck suppression and MX before sending. Test concurrent reporting and dispatch; do not add Gmail read scopes.”

### F14 [major] Unknown eligibility has no safe disposition

**Where:** Phases E and F.

**Problem:** Hard filters require facts onboarding may not collect. Confidential employers also make the current-employer exclusion impossible to establish without further review.

**Evidence:** F filters nationality, gender and certificates; E’s questions do not explicitly obtain missing values. `src/lib/sanad/jobs/schema.ts:23` permits unknown nationality; `src/lib/sanad/jobs/schema.ts:34` permits an unknown employer.

**Fix:** Add: “Use pass/fail/unknown results for every hard requirement. Unknown required customer facts trigger questions and block allocation. Unknown employer identity requires moderator resolution before exclusion checks pass. Add tests for missing, contradictory and subsequently changed facts.”

### F15 [major] Known duplicate gaps defeat the per-job cap

**Where:** Phase A fingerprint claim; Phases B and F.

**Problem:** Arabic/English variants can create different job identities and receive three customers each. The 60-day per-customer rule does not protect against allocating different customers to those copies.

**Evidence:** `src/lib/sanad/jobs/fingerprint.ts:12` acknowledges cross-language duplicates. `src/lib/sanad/jobs/fingerprint.ts:78` hashes normalized title and city directly.

**Fix:** Add: “Require moderator-approved canonical vacancy, employer and role identities before allocation; merge alias posts into one cap ledger. Cover bilingual titles/employers, city aliases, confidential/revealed reposts and contact edits. Per-customer reapplication checks are not a substitute for vacancy deduplication.”

### F16 [major] Winning a counter race is not highest-match allocation

**Where:** Phase F.

**Problem:** The phase omits the brief’s “highest scores first” rule. Concurrent first-come claims can fill all three places with weaker candidates.

**Evidence:** Brief §2 requires highest-match allocation. The existing emulator example at `src/lib/__tests__/sanad-emu-cap.test.ts:24` claims capacity without scores.

**Fix:** Add: “Define an eligibility snapshot, minimum match threshold, descending-score ordering and deterministic tie-breaker before transactional reservations. Test that the selected customers are the highest eligible scores under shuffled input and concurrent runs, not merely that three claims win.”

### F17 [major] The supply gate tests the weaker promise

**Where:** §1.1 O1; Phase B exit gate.

**Problem:** Fourteen jobs/day supports the 30-applications/month guarantee, not three new matching jobs per subscriber every working day.

**Evidence:** For 30 subscribers, O1 needs 90 eligible opportunities/day. At three subscribers/job, the theoretical minimum is 30 distinct jobs/day; 14 yields at most 42 opportunities before other restrictions.

**Fix:** Replace the gate with: “Report monthly-guarantee capacity separately from O1 coverage. Pilot seats pass only when actual profile-level allocation demonstrates three fresh eligible opportunities per subscriber/day after all caps and prior applications. Global job counts alone cannot authorize seats.”

### F18 [major] Supply age buckets become stale immediately

**Where:** Phase B5; §1.1 O1; Phase F.

**Problem:** Incrementing an approval-day age bucket does not age jobs out, reverse rejected approvals or handle corrected dates. Missing dates cannot establish freshness.

**Evidence:** B5 specifies only an approval increment. `src/lib/sanad/jobs/schema.ts:46` accepts null and any string matching the date pattern, including impossible dates.

**Fix:** Add: “Validate calendar dates and store publication-time provenance and uncertainty. Unknown publication age cannot count toward freshness guarantees. Derive bounded current-age aggregates or maintain expiry/reversal events. Test aging, edits, unapproval, duplicate merges, future dates and Cairo DST boundaries.”

### F19 [major] A post-call spend counter cannot enforce a hard cap

**Where:** §1.2 S7; Phase I.

**Problem:** Concurrent calls and fallback attempts can exceed the budget before usage is recorded. Budget enforcement arrives after Phase B starts making real calls.

**Evidence:** `src/lib/sanad/llm/types.ts:39` makes usage optional; exceptions at `src/lib/sanad/llm/types.ts:93` produce no usage record.

**Fix:** Move spend protection before the first live LLM call: “Atomically reserve a conservative maximum cost before every provider attempt, including retries/fallbacks. Settle known usage; retain conservative reservations for uncertain charges. Include all Sanad calls and test concurrent exhaustion. Record the approved cap and tariff version.”

### F20 [major] Outcome goals lack valid denominators and human owners

**Where:** §1.1 O1–O6.

**Problem:** “Measured by” names tools, not accountable people. Subscriber polls cannot directly yield replies-per-send; missing reports do not mean no response or not hired. Revenue attribution is undefined.

**Evidence:** O4 divides polls/reports by sends. O3 requires employment status, but no collection step records it. Gmail replies are invisible under the chosen scope.

**Fix:** Add: “For every goal, name a human owner, cohort, clock start, denominator, source event and review date. Store deduplicated outcome reports with optional application attribution and employment status. Report unknowns and response coverage separately. Define O5’s revenue/conversation attribution window and O6’s monthly projection.”

### F21 [major] Fake parser tests cannot prove extraction quality

**Where:** Phase A completion claim; §3 L4/L5; Phases E and G.

**Problem:** The fixtures supply the model’s answer. They test handling of that answer, not extraction accuracy or resistance to an actual model following injected instructions. The bake-off has no pass thresholds.

**Evidence:** `src/lib/__tests__/sanad-parse.test.ts:47` returns a supplied fake reply. The injection case at `src/lib/__tests__/sanad-parse.test.ts:92` similarly supplies the attack outcome.

**Fix:** Add: “Label current parser tests as post-processing tests. Before live use, evaluate funded providers on independently annotated synthetic/anonymized text, screenshots, PDFs and Egyptian-Arabic audio. Specify accuracy, critical-field error, hallucination and latency gates. Verify exact model availability and supported modalities; retain recorded outputs for regression tests.”

### F22 [major] Text extraction is not sufficient PDF quality evidence

**Where:** Phase G4 and its tests.

**Problem:** A PDF can contain extractable text while displaying clipped content, substituted Arabic glyphs or unusable layout. The proposed font assertion lacks an identified inspection mechanism.

**Evidence:** `docs/sanad/reference/qa/pdf_check.ts:15` checks page count, presentation forms and required text; it does not inspect embedded fonts or visual layout.

**Fix:** Add: “Spike and document the font-check mechanism. Compare extracted final-PDF content with approved content and inspect rendered Arabic/English fixtures for clipping, shaping and substitution. Specify readable-size and page-limit criteria. A nonempty text layer alone must not pass the gate.”

### F23 [major] Idle RAM headroom does not establish sales isolation

**Where:** §1.2 S5; Phase D exit gate.

**Problem:** Measuring two WAHA sessions while the app is idle misses deployments, restored sales sessions and simultaneous staff/Sanad PDF rendering.

**Evidence:** Decision capacity figures already show tight headroom. `deploy/vps/docker-compose.yml:42` caps each app slot separately; `src/lib/cv-v2/render/launch-browser.ts:110` limits browsers per process, not across blue/green slots.

**Fix:** Replace the gate with: “Measure the final 38/99/501 topology during a deployment and concurrent staff/Sanad rendering. Record host/app/container memory peaks, swap pressure, restarts and sales latency against an approved baseline. Enforce Sanad rendering concurrency and prove overload pauses Sanad before harming sales.”

### F24 [major] Network and hostname plumbing are unassigned

**Where:** Phases C4 and D2; §6.

**Problem:** A WAHA port bound to host loopback is not automatically reachable from app containers. DNS alone will not configure the new Sanad hostname.

**Evidence:** `deploy/vps/docker-compose.yml:56` runs separate app containers. `deploy/vps/Caddyfile:6` serves only `DASH_DOMAIN`.

**Fix:** Add infrastructure tasks: “Connect both app slots and Sanad WAHA through a private Docker network, with explicit service URLs and separate volumes. Keep administrative host exposure loopback-only. Configure Caddy/TLS and exact OAuth redirect URLs for `sanad.cveeez.net`. Verify connectivity from both slots and public-port denial without sending messages.”

### F25 [major] A backup number is not a failover implementation

**Where:** Phase D; §8 WhatsApp-ban risk.

**Problem:** The risk register promises health monitoring and one-step migration, but D only builds assignment and announces a backup. Phone capture remains conditional and email fallback has no task.

**Evidence:** Brief §7.6 requires health alerts, migration and email fallback. D’s verification says LID resolution “could remove” phone collection; E does not explicitly collect it.

**Fix:** Add D6: “Implement health events, independent admin alerts and atomic failover of customers and pending outbox items. Preserve idempotency and daily caps, verify destination capacity, and require a usable verified contact fallback. Exercise a simulated primary ban and backup failure before D exits.”

### F26 [major] Proposed shortcuts remove unwaived P0 requirements

**Where:** Phase H; §5.

**Problem:** Deferring the status page, reducing R9 to a Thursday poll or postponing Day-0 jobs changes the pilot’s definition. Day-0 timing also moves from CV receipt to CV confirmation.

**Evidence:** Brief R3 requires three jobs within five minutes of a new CV; R9 requires evening summaries, Thursday reports and a signed status page. No owner decision waives them.

**Fix:** Replace the shortcut paragraph with: “R1–R10 remain mandatory for this pilot. Any reduction requires an explicit owner decision updating scope, customer promises and acceptance criteria. Measure Day-0 latency from CV receipt unless that promise is explicitly changed.”

### F27 [major] The timeline ignores its own serial gates

**Where:** §2.4; Phase B exit gate; §5–6.

**Problem:** C cannot both start after B’s gate and submit in week 1 when B requires development plus five working days of use. G, H and I have no estimates supporting their placement in one week.

**Evidence:** §2.4 prohibits subsequent customer-facing work before the previous gate. The audit estimates 45–55 dev-days for P0+P1; the plan supplies no revised P0 effort breakdown.

**Fix:** Replace the calendar with a task table containing effort, engineer/owner, predecessor and external due date. Explicitly permit isolated staff-only C preparation during B measurement. Make pilot dates conditional on critical-path estimates, funded-provider acceptance and legal/infrastructure readiness.”

### F28 [major] H and I have no release gates or operational ownership

**Where:** Phases H–K; §6.

**Problem:** H and I lack explicit exit gates. J checks only S1–S4, leaving sales isolation, paid-provider enforcement, spending and mandatory review operations outside its acceptance test.

**Evidence:** I lists an audit queue but no reviewer, service level or behavior when nobody reviews. §6 merely requires moderators to be named.

**Fix:** Add: “H/I cannot exit until an R1–R10/G1–G16 acceptance matrix passes. Assign primary/backup operators and review deadlines. First-three and sampled applications remain held until approved. Missing reviewers pause sends. Dogfood must pass S1–S8, alerting, deletion, revocation and failure-recovery drills before redirect removal.”

### F29 [major] Consent evidence and deletion scope are underspecified

**Where:** Phases E4 and I; §6.

**Problem:** A text hash and timestamp omit the customer’s consent reply. “Purge” does not identify recordings, PDFs, WAHA media, logs or backups. Retention decisions are absent from owner dependencies.

**Evidence:** Brief R2 requires the consent reply. E4 stores only `{version, textSha256, at}`. `src/lib/sanad/llm/types.ts:95` logs provider error-message text, which may contain sensitive values.

**Fix:** Add: “Store the inbound consent message ID/reply and an immutable versioned consent-text record. Obtain the owner-approved purge delay and retained-record policy before E. Inventory and purge every primary/derived storage location, define backup expiry, and test secret/PII redaction using planted provider-error payloads.”

### F30 [minor] Legal and residency assumptions are presented as verified facts

**Where:** §1.2 S8; §6 PDPL dependency.

**Problem:** The precise enforceability date, permit requirements and Firestore US location are unsupported here. They may be correct, but they should not become planning facts without verification.

**Evidence:** §6 asserts them without sources. `src/lib/firebase-admin.ts:20` initializes a project; it does not establish the database location.

**Fix:** Replace the factual paragraph with: “Unverified legal and processing-location assumptions. The owner’s counsel verifies applicable dates, permissions and consent requirements against primary official sources; engineering records actual Firestore, storage and provider processing locations. Record the resulting requirements and evidence before nonsynthetic personal-data processing.”

## Questions for the owner

1. **First-pilot scope:** retain all P0 requirements and revise the date; or explicitly approve a reduced scope with revised customer promises?
2. **Initial seats:** 20 in one validated track/city; or 30 split only across cohorts that pass profile-level supply checks?
3. **Review coverage:** named working-hours reviewers with sends held outside coverage; or a wider rota supporting additional sending hours?
4. **Deletion policy:** immediate purge after stopping/revoking access; or a defined soft-delete interval followed by purge, with counsel-approved retained records?
5. **Monthly Sanad LLM cap:** USD 25, USD 50 or USD 100, including public-post parsing and all fallback attempts?

## What is good

- Honors the owner’s main-branch, AES and same-VPS GOWS decisions.
- Measures supply before opening paid pilot seats.
- Keeps Gmail send-only and recognizes ambiguous-send failures.
- Uses emulator concurrency tests and separate WAHA credentials/webhooks.
- Defaults to disabled/dry operation and explicitly tests Cairo DST.