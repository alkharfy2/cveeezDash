# fi.md review (3 passes, 27 Nov) — verdicts and actions

Source: `docs/fi.md` (about 360 finding IDs, written against d87b06d, before PR #6). Verified against main a52cac6.

## Method
- Six read-only Codex lanes (gpt-6.1-sol, high) verified every non-OK item against the current code and against PR #6 (`nov27-brief-verdicts.md`), applying DECISIONS #23/#33 (rare edge cases closed).
- Gemini 3.8 Flash cross-checked the 25 highest-risk claims with the code inlined: 20 agreed with Codex, 1 was already fixed by PR #6 (DIG-4), 1 could not be judged (CHK-3, judged by Codex), and 2 Gemini answers were wrong when checked by hand (SEC-S2: `r2-private.ts:14-15` does fall back to the shared keys; SEC-F1: `firestore.rules` contains no "sanad" string).
- A3 checked locally: no `"use cache"` in `src/`; `"use server"` in 25 files under `src/ai/flows` (Server Actions exist).
- Fixes: Codex, one commit per group of related items in six lane worktrees, each gated by `npx tsc --noEmit` and the matching unit suites; five cross-lane owner decisions were implemented on the merged branch (tail items). Dependency bumps by Claude (lockfile only, then a full `next build`).

## Owner decisions taken (owner: «نفذ كل الاقتراحات في القرارات», 27 Nov) — reply to change any of them
| # | Question | Option taken | Result |
|---|---|---|---|
| 1 | MCP-3: may MCP expose Sanad customer records? | a) neither server | Done: MCPSAN `7b541609` (+ MCPCACHE `ac9a0d09`, MCPBUDGET `8e230a65`) |
| 2 | MCP-5: may MCP expose protected Sanad threads? | a) neither server | Done: MCPSAN `7b541609` |
| 3 | SEC-M1 / PAY-1,2: proof for a live paid activation | b) unmatched/manual payment needs a second (admin) approval | Done: PAYAPPROVE `98a0e9cf` — a moderator's live activation waits for an admin (not the requester); the sale stays credited to the moderator; an unanswered request lapses after 24 hours and never blocks expiry (AWAITEXP `0b7dc146`) |
| 4 | RTE-3: reviewer-access log retention | a) 30 days | Done: RTE3 `3a897814` — `sanad_review_accesses` (who, which application, when), deleted after 30 days by the daily purge |
| 5 | COL-6: job-collection retention | a) keep and document the durations | Done: COL6 `f50948c2` — durations written in DATA_INVENTORY.md (kept indefinitely; no TTL change) |
| 6 | CHK-3 / #15 / #18: which employer domains may get automatic emails | a) curated verified domains only; all others need the customer's approval | Done: CHK3 `0a69ca46` |
| 7 | POOL-2: who owns canonical employer aliases | a) verified evidence, with an audited conflict path | **Deferred** — a large change to the employer pool; its own phase. Until then CHK-3 a keeps unverified domains out of automatic sends |
| 8 | PROV-3: model order | b) pinned evaluated model (recommended) | **Not taken** — kept alias-first (a). Pinned Gemini models are retired without notice and break the pipeline (memory rule: never pin `model:`; ladders end in moving aliases) |
| 9 | CRON-3 / SEC-S2: shared credentials | a) dedicated credentials, then require them | **Owner changed it 28-Nov:** no Sanad-only R2 token and no key rotation (the owner is sure the key never leaked). `ebaa4890` reverted: private files use the Sanad keys when set, else the shared R2 keys, as before. The private-bucket isolation (never the public media bucket) is unchanged |
| 10 | FN-1: Cloud Functions runtime | a) keep and migrate (Node 22) | Done: MISC `a1c23e36` — `functions/package.json` engines node 22 (functions are deployed manually; nothing deployed) |
| 11 | N4: rollout memory headroom | a) refuse the rollout without measured headroom | Done: ROLL `54b5a101` + ROLLFIX `1267a8ea` (floor configurable, default 800 MiB; measured slot peak ~435 MB) |
| 12 | N5: migration backups on the VPS | a) root-only for 7 days, then delete | Done 28-Nov on the VPS: `/root/cveeez-dash-generated-secrets.txt` deleted after checking all 5 values are in the live `.env`; the 2 `.env` backups older than 7 days deleted; the other 9 are root-only (600). New cron line in `cveeez-dash.cron` deletes `.env.bak*` 7 days after the copy was made (applies after merge). `scripts/bridge-check.mts` now reads the secret from the live `.env` |
| 13 | ALERT-1: alert path independent of WAHA | a) external HTTP monitoring with email | Done 28-Nov without a new account: Google Cloud Monitoring in `cveeezdashfinal` checks `https://dash.cveeez.net/api/health` (expects `"ok":true`) every 5 min from 3 regions; failure from 2+ regions emails the project owner account. Uptime checks and uptime alerting are inside the free allowance |
| 14 | WAHA-V1: WAHA image | a) document and pin the verified current image | Done 28-Nov: `/opt/waha/VERIFIED_IMAGE.txt` records `devlikeapro/waha:latest-2026.10.1` @ `sha256:2fc1787d…4e24779`, kept locally as `devlikeapro/waha:verified-20261128` for rollback. Not hard-pinned: `selfheal.sh` must stay free to pull a newer image after a WhatsApp Web break. Port 3000 checked from outside: closed; `waha-fw.sh status`: IPv4 and IPv6 blocked |
| 15 | S-04: who may read Sanad conversations from the client | a) admin + reviewers only | **Deferred** — Firestore rules are not filters, so this rule alone breaks every inbox list query. Needs a separate phase that moves Sanad message bodies to a server-only collection. MCP is already closed (1, 2) |
| 16 | S-09 / BOUNCE-1: bounce report scope | c) per customer until staff confirm a global block | Done: BOUNCE `6dd8ef2e` — the reporting customer is held at once; a global block needs an admin «تأكيد» on the daily page |
| 17 | S-22 Qalyubia residency | a) keep the town-level rule | No change |
| 18 | S-26 unknown-location jobs in the preview | a) keep hidden | No change |
| 19 | S-28 experience tolerances | a) keep in code | No change |
| 20 | S-41 tracks | a) accounting + engineering only | No change |
| 21 | S-49 free-preview pool | a) admin-editable ceilings | Done: PREVCAP `fce7d15c` — ceilings editable on the plans page |
| 22 | S-50 "20 sends with no reply" | a) keep the cohort rule | No change |
| 23 | S-51 same job to 3 customers | a) keep 3 and watch | No change |
| 24 | R-01 Arabic CV font | a) compare Cairo / Amiri / Noto Kufi first | Not code: needs a side-by-side render the owner looks at; Cairo stays |
| 25 | R-05 guarantee wording | c) no public guarantee in the pilot | Done: R05 `d8107fc2` — terms page says plainly there is no interview/job guarantee; internal extension logic unchanged |
| 26 | BUD-3 tariffs expiring 2027-07-01 | extend + alert | Done: BUD `61f9c91b` |
| 27 | DATE-1 holidays | holiday override used everywhere; the owner confirms the list | Done: DATE `05c8e552` — the job collection, the job report and the collection cron all read the owner holiday doc (built-in list as fallback); a warning after 2027-10-06. The owner must confirm the dates |
| 28 | #15 autopilot breaker thresholds | keep the plan values (4 % reply floor, 20 sends) | No change |

## Lead review of the fix commits (Claude)
Every lane commit was read before merging. Problems found were sent back to Codex as follow-up items, never patched by the lead:

| Follow-up | Problem found in | What was wrong |
|---|---|---|
| STOPFIX | STOP `d439415b` | A short message containing an explicit opt-out phrase no longer stopped (the shared `isOptOutMessage` call had been dropped); erasure mentions in short messages got no confirmation question |
| AUTHFIX | AUTH `1e52c565` | The revocation cache was keyed by user only, so one device's newer login locked out the user's other valid session; a transient Auth error was cached as "revoked" |
| MCPCACHE | MCPSAN `7b541609` | The Sanad visibility check read the parent conversation once per document instead of once per tool call |
| ROLLFIX | ROLL `54b5a101` | The 1500 MiB memory floor was presented as an owner choice and could block every rollout; now configurable, default 800 MiB |
| COLFIX | COL `3e6bdb82` | A search refused by our own budget (no provider request) was deferred 12 hours for every customer and both pools |
| WAHAFIX | WAHA `03c62798` | One Firestore transaction per number on every `GET /api/sessions`; held container recovery only logged (no alert); dashboard showed "HTTP 409" instead of the reason |
| MASTERJSON | CVSMALL `06bdc4ce` | The CV moved into a JSON field but the extraction prompt did not say so |
| AWAITEXP | PAYAPPROVE `98a0e9cf` | A request waiting for approval kept `pendingActivationId`, so expiry skipped that customer indefinitely |
| MCPBUDGET | MCPSAN `7b541609` | A protected-only range made MCP pagination read the whole collection |
| EMUFIX | PAYAPPROVE `98a0e9cf` | An admin's own activation stored `approvedBy` with an extra `role` field (type mismatch); the purge emulator test did not expect the new review-access counter |

Lead fixes to tests and docs only (code was right, the guard was stale): `e7537b0a` (Caddy log matcher, renamed B6 test, Telegram cursor in the inventory), `f2556fbb` (emulator suites follow MS-4 / PRF-1 / SUM-1), the G10 acceptance row in `d8107fc2`.

## Final review
- Codex (high, read-only) over the whole diff: 3 findings — 2 fixed (AWAITEXP, MCPBUDGET); 1 accepted as a known limit (below). No finding in auth, the shared opt-out helper, bounce suppression, job collection, the deploy path or the funnel.
- Gemini 3.8 Flash spec check of the five riskiest diffs (WAHA client, timelock, opt-out, auth, activation): 3 of 5 "meets spec"; its 2 findings were wrong when checked — simulator activations are always test activations (`activate.ts:171`), and the revocation check is opt-in on the Sanad data routes by design (`checkRevoked: true` on daily, gmail, plans, review, safety).

## Known limits (accepted)
- **WAHA timelock lifted early:** when WhatsApp lifts a reach-out timelock before its announced end, `gateway_number_health.haltedUntilMs` keeps the original end, so that number stays out of automated sends until then. WhatsApp normally lifts it at the announced time; holding longer is the safe side.
- **Bounce suppressions written before this branch** have no `status` and no longer block anyone (Sanad has not sent live mail, so production has none).
- **Revocation checks** run only on the Sanad customer-data routes; other dashboard routes keep the existing deactivation lockout.

## Owner replies (28-Nov)
- **Indexes:** deployed to `cveeezdashfinal` by Claude on 28-Nov (additive; the 3 indexes that exist only in production were left alone).
- **R2 / rotation:** no new token, no rotation (row 9).
- **VPS:** done (rows 12 and 14).
- **External monitor:** done (row 13).
- **R-04 consent wording (interim until the lawyer replies):** `CONSENT_NOTICE_V1` now also says data is stored and processed outside Egypt for this purpose only, that Sanad sends WhatsApp job messages and «وقف» stops them, that nothing is charged without the customer agreeing to a paid plan, and that backups are deleted 30 days after an erasure. It asks for «موافق» or 1. New consents are stored as `consent-v2`; old ones keep `consent-v1`. The accepted replies did not change (G1 stays with the lawyer).

## Needs the owner
- Confirm the holiday dates (built-in list ends 2027-10-06; no owner override doc `sanad_config/holidays` exists yet).
- Lawyer: PDPL licence/DPO/transfer permit and the Labour Law questions (PDPL-1, LAB-1); final consent wording (R-04, G1).
- Google OAuth verification (GMAIL-G1, steps in `docs/sanad/GOOGLE_VERIFICATION.md`); until "Publish app" Gmail connections expire after 7 days.
- Cloud Functions on Node 22 need a manual `firebase deploy --only functions` after merge.

## Test results (branch fix/sanad-fi-review, Windows)
- `npx tsc --noEmit`: exit 0.
- Unit suites (`npm test`): 232/235 pass. The 3 failures (`ds-lint`, `no-delete-guard`, `western-digits-guard`) fail the same way on main a52cac6 and are outside Sanad.
- Sanad unit suites after the last commit: 112/112; MCP suites pass.
- `next build` (dummy `NEXT_PUBLIC_*` values): compiled successfully.
- Emulator suites (`npm run test:emu`): 35/37 on the full run; the 2 failures (`funnel-purge`, `plans-sale`) were stale expectations fixed in `1ce16494`, then the plans, funnel, review and erasure groups were rerun after the last commits: all pass. The week simulation (`daily-week`, ~59 min) passed with the holiday changes.

## Verdicts per lane

### Lane A — Security perimeter (MCP, rules, auth, routes, logs)

| id | verdict | size | priority | fix now | owner | reason |
|---|---|---|---|---|---|---|
| MCP-1 | PARTLY | S | P3 | fix-now y | owner n | Credential duplication/terminal output confirmed; authenticated remote MCP and CORS are not an auth bypass. |
| MCP-2 | PARTLY | S | P1 | fix-now y | owner n | Protected threads lack an MCP send guard; ordinary STOP already sets the generic opt-outs. |
| MCP-3 | PARTLY | M | P1 | fix-now n | owner y | Customer metadata is readable; conversation/subject IDs themselves are HMAC/random, and MCP visibility needs a decision. |
| MCP-4 | PARTLY | M | P1 | fix-now y | owner n | Protected documents permit mutation/archive; removing their map does not remove message-level privacy redaction. |
| MCP-5 | CONFIRMED | M | P1 | fix-now n | owner y | Names, phones and identifying gateway paths survive preview masking; agree MCP visibility policy. |
| MCP-6 | DUPLICATE MCP-4 | M | P1 | fix-now y | owner n | Soft deletion is another protected-document mutation lacking the same Sanad guard. |
| SEND-DASH-1 | PARTLY | S | P1 | fix-now y | owner n | Direct send lacks STOP/resource checks; manual human takeover is an existing intended feature. |
| SEC-F1 | OWNER-ONLY | M | P1 | fix-now n | owner y | already asked as S-04; firestore.rules:609,616 still grants gateway-reader access without a Sanad condition. |
| RULES-2 | DUPLICATE SEC-F1 | M | P1 | fix-now n | owner y | Same browser-read policy, already asked as S-04. |
| SEC-R1 | NOT REPRODUCED | S | P3 | fix-now n | owner n | safety/route.ts:30-45 requires admin authorization; the literal is a confirmation, with environment gates retained. |
| SEC-R2 | NOT REPRODUCED | S | P3 | fix-now n | owner n | api-auth.ts:84-85 authenticates an explicit bearer header rather than an ambient cookie. |
| SEC-R3 | NOT REPRODUCED | S | P3 | fix-now n | owner n | collect-now uses sanadLog; redact.ts:23-77 scrubs its error input before output. |
| SEC-A1 | DUPLICATE AUTH-2 | M | P1 | fix-now y | owner n | Same missing verifyIdToken revocation check. |
| AUTH-1 | CONFIRMED | S | P3 | fix-now y | owner n | api-auth.ts retains ordinary comparisons and a module-captured internal secret despite the new cron helper. |
| AUTH-2 | CONFIRMED | M | P1 | fix-now y | owner n | Auth-only disable/revocation is not checked by privileged token verification. |
| RTE-5 | DUPLICATE AUTH-2 | M | P1 | fix-now y | owner n | Same token-revocation issue; reviewer membership itself is read fresh. |
| SEC-S1 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Audience is a signed intended-use label on bearer capabilities; no caller-identity boundary is established, and file paths are log-skipped. |
| SEC-S2 | OWNER-ONLY | M | P1 | fix-now n | owner y | already asked as S-03; r2-private.ts:14-15 retains shared-key fallback; current credential validity was not inspected. |
| SEC-S4 | CONFIRMED | S | P1 | fix-now y | owner n | Main-host /s bearer paths are included in the configured access log. |
| SEC-U1 | CONFIRMED | S | P3 | fix-now y | owner n | Both gateway eligibility GET handlers reveal session membership before authentication. |
| SEC-P1 | NOT REPRODUCED | S | P3 | fix-now n | owner n | subscription.ts:45-47 retains extension actor/reason; expire.ts:60-61 retains end actor/time. |
| SEC-M1 | CONFIRMED | M | P1 | fix-now n | owner y | Live sales trust operator payment confirmation; payment evidence/approval policy is undecided. |
| SEC-M1b | DUPLICATE SEC-M1 | M | P1 | fix-now n | owner y | Paid-sale and Purchase-event pollution follow from the same self-confirmed activation. |
| PAY-1 | NOT REPRODUCED | S | P1 | fix-now n | owner n | Unverified IP-fallback receipts cannot auto-match; shown direct-facing Caddy configuration prevents forwarded-header spoofing. |
| PAY-2 | DUPLICATE SEC-M1 | M | P1 | fix-now n | owner y | Same missing independent payment evidence. |
| ACT-3 | PARTLY | S | P2 | fix-now y | owner n | Test isolation is intentional; document ending an active test entitlement before fresh live activation. |
| ACT-4 | DUPLICATE SEC-M1 | M | P1 | fix-now n | owner y | Saga/idempotency controls exist; its remaining payment claim is SEC-M1. |
| FILE-1 | PARTLY | S | P3 | fix-now n | owner n | Failed uploads remain pending until subject cleanup; no independent age-based sweep exists. |
| FILE-2 | PARTLY | S | P3 | fix-now n | owner n | Image bytes are unchecked; PDFs/audio already have parsing checks and no execution exploit was established. |
| GM-2 | NOT REPRODUCED | S | P3 | fix-now n | owner n | gmail/notify.ts:27-29 already passes the connected address through the normal customer confirmation turn. |
| GM-3 | SKIP-RARE | S | P3 | fix-now n | owner n | Prolonged external revocation failure/alerting falls under #23/#33; pending credentials are locally unusable. |
| ID-1 | NOT REPRODUCED | S | P3 | fix-now n | owner n | ids.ts:7-11 fails closed in production; Dockerfile:73 sets NODE_ENV=production. |
| KEY-1 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Phone pseudonyms use SANAD_ID_PEPPER; deriveFromLinkKey is used for Gmail PKCE, not phone aliases. |
| LINK-2 | CONFIRMED | S | P3 | fix-now y | owner n | Shared signing-key rotation needs a documented seven-day overlap across both slots. |
| MW-1 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Absence of central middleware is not a bypass; sanad-authz.test.ts:91-116 checks route inventory and guards. |
| HDR-1 | PARTLY | M | P3 | fix-now n | owner n | CSP is absent; this is hardening requiring compatibility checks, without a demonstrated injection path. |
| CADDY-2 | PARTLY | S | P3 | fix-now y | owner n | Main-host OAuth metadata logging is confirmed; an incoming authorization-code query and need for extra edge auth are unproven. |
| RL-1 | PARTLY | S | P3 | fix-now y | owner n | Proxy comment is wrong; a live CDN bucket-sharing problem was not established. |
| LOG-1 | CONFIRMED | S | P1 | fix-now y | owner n | Configured monitor flow sends WAHA_API_KEY in a custom header that the logger does not redact. |
| HOOK-2 | SKIP-RARE | S | P3 | fix-now n | owner n | Status replay requires a captured valid signed payload; defer under #23/#33. |
| HOOK-3 | NOT REPRODUCED | S | P3 | fix-now n | owner n | gateway-ai.ts:252-255 checks dynamic brand enablement before conversation/model work; registry reads are cached for five minutes. |
| HOOK-4 | SKIP-RARE | S | P3 | fix-now n | owner n | Transient database-failure retries are intentional; READ/PLAYED also establish delivery in acks.ts:69-70. |
| HOOK-5 | CONFIRMED | S | P2 | fix-now y | owner n | Explicit Sanad webhook branches still emit raw errors. |
| STAT-1 | PARTLY | S | P3 | fix-now n | owner n | Expired rows lack independent cleanup but are covered by subject purge. |
| STAT-2 | CONFIRMED | M | P2 | fix-now n | owner n | Every valid view scans full allocation history; optimize while preserving recent outcomes on old jobs. |
| STAT-3 | CONFIRMED | S | P3 | fix-now y | owner n | Expected invalid-token requests each generate a warning. |
| STAT-5 | DUPLICATE SEC-S4 | S | P3 | fix-now y | owner n | Same status-origin observation; log exclusion is actionable, while a separate-origin exploit was not established. |
| RTE-1 | CONFIRMED | S | P3 | fix-now n | owner n | Admin views recompute history-wide count aggregates; current pilot usage does not justify caching yet. |
| RTE-2 | NOT REPRODUCED | S | P3 | fix-now n | owner n | allocations/page.tsx:222 already confirms the run; allocation lease protects concurrent runs. |
| RTE-3 | CONFIRMED | M | P2 | fix-now n | owner y | Authorized CV-detail retrieval has no caller-access audit; decide minimal retention first. |
| RTE-4 | CONFIRMED | S | P3 | fix-now y | owner n | Review POST validates input before authentication. |
| SIM-1 | CONFIRMED | S | P3 | fix-now y | owner n | Simulator polling reads every handoff/event and returns handoffs without a cap. |
| SIM-3 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Admin-only simulation uses production budget-wrapped providers; no uncapped paid-model path was established. |
| PDFG-2 | CONFIRMED | S | P3 | fix-now y | owner n | Full token-bearing PDF diagnostics are persisted; retain a codes-only projection. |
| ADM-1 | DUPLICATE SEC-R1 | S | P3 | fix-now n | owner n | Same fixed confirmation literal; actual admin/environment authorization remains enforced. |
| SEC-B1 | PARTLY | S | P3 | fix-now y | owner n | Bootstrap consumes an existing source and cleans its temp file; document secure source disposal separately from root-account migration. |

OK/Info entries skipped: 8

### Lane B — Customer funnel, stop/erasure, onboarding, Gmail outcomes

| id | verdict | size | priority | fix now | owner | reason |
|---|---|---|---|---|---|---|
| GR-1 | CONFIRMED | M | P1 | fix-now y | owner n | Embedded erasure phrases revoke and clear data without disambiguation. |
| OPT-1 | PARTLY | M | P1 | fix-now y | owner n | Pasted phrase matches can permanently stop service; automatic re-opt-in is separate. |
| OPT-2 | CONFIRMED | S | P1 | fix-now y | owner n | Common explicit commands fail the shared detector; non-Sanad callers also depend on it. |
| ENG-1 | PARTLY | S | P2 | fix-now y | owner n | Service-boundary errors are silent, although provider exceptions already have logging. |
| ENG-2 | CONFIRMED | L | P3 | fix-now n | owner n | Large stateful engine is hard to maintain; broad refactoring has little immediate benefit. |
| ENG-4 | SKIP-RARE | S | P3 | fix-now n | owner n | Transcript controls exist; hallucination-triggered destruction is unproven and falls under #23/#33. |
| E-V1 | CONFIRMED | S | P1 | fix-now y | owner n | Consented active-stage voice notes receive no response or control interpretation. |
| E-2 | CONFIRMED | S | P3 | fix-now y | owner n | Unavailable/no-provider corrections consume edit rounds. |
| E-3 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Activation does not use the captured free pool for a later model call; master builds explicitly use paid. |
| E-4 | DUPLICATE ENG-1 | S | P2 | fix-now y | owner n | Same service-boundary catch and lost exception context. |
| R2 | SKIP-RARE | S | P3 | fix-now n | owner n | Gmail notices lack dedupe, but duplicate internal notification/recovery is a rare replay case. |
| CO | NOT REPRODUCED | S | P3 | fix-now n | owner n | Root-clause deletion cascades intentionally; reused IDs are fenced by master version/content hash. |
| RUN-1 | SKIP-RARE | M | P2 | fix-now n | owner n | commitTurn already stores revocation and durable purge state; remaining outage delay matches best-effort #71. |
| PUR-1 | PARTLY | M | P3 | fix-now n | owner n | Never-messaged metadata persists; ordinary CV/master leakage through this path was not established. |
| PUR-2 | DUPLICATE DI-1 | M | P2 | fix-now n | owner y | Linkable retained application records are part of the same retention/legal-basis decision. |
| PUR-3 | CONFIRMED | M | P3 | fix-now n | owner n | Sequential acknowledgement/entry deletion is inefficient only at larger volume. |
| PURGE-2 | DUPLICATE PUR-1 | M | P3 | fix-now n | owner n | Same nonnumeric lastGenuineInboundMs discovery and retention guard. |
| PURGE-3 | CONFIRMED | S | P3 | fix-now y | owner n | Existing tests do not require deletion coverage for every erased inventory entry. |
| PURGE-4 | CONFIRMED | S | P3 | fix-now y | owner n | Already-purged message content and timestamps are rewritten. |
| FWD-1 | CONFIRMED | M | P2 | fix-now y | owner n | New inbound forwards invoke paid extraction without a customer/day allowance. |
| FWD-F2 | DUPLICATE FWD-1 | M | P2 | fix-now y | owner n | Same missing per-customer forward extraction limit. |
| FWD-F3 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Storage enforces the 5 MB limit before forwarded image bytes reach extraction. |
| SCR-1 | SKIP-RARE | S | P3 | fix-now n | owner n | Deliberate conservative digit scrubbing; year-range collateral matches the rare S-27 case. |
| SCRUB-2 | SKIP-RARE | S | P3 | fix-now n | owner n | Unlisted bare two-label suffixes are a minor edge case under #23/#33. |
| EXT-1 | CONFIRMED | M | P2 | fix-now y | owner n | Unshown model demographics become trusted and can bypass military onboarding. |
| EXT-2 | PARTLY | M | P2 | fix-now n | owner n | Allowed output can exceed 4,000 tokens; actual long-CV truncation still needs reproduction. |
| ONB-1 | CONFIRMED | S | P3 | fix-now y | owner n | Common unemployment/nonanswer replies are stored as employer names. |
| ONB-2 | CONFIRMED | S | P3 | fix-now y | owner n | “لا شكرا” becomes an excluded employer; later-pass correction overrides the earlier OK entry. |
| ONB-3 | CONFIRMED | S | P2 | fix-now y | owner n | Latest claim is military negation; salary lower-bound storage is intentional and tested. |
| ONB-4 | CONFIRMED | S | P2 | fix-now y | owner n | Negated notice periods become positive availability commitments. |
| ONB-5 | SKIP-RARE | S | P3 | fix-now n | owner n | Conjunction inside one company name is an edge case; removing the tested separator breaks normal lists. |
| ONB-6 | DUPLICATE ONB-1 | S | P3 | fix-now y | owner n | Same employer parser accepting conversational nonanswers. |
| ONB-7 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Conservative certificate completeness and absent salary matching are intentional product limitations. |
| PRF-1 | CONFIRMED | S | P3 | fix-now y | owner n | Staff handoff note uses customer-addressed “انت”. |
| PLAN-1 | SKIP-RARE | M | P2 | fix-now n | owner n | Extension until target follows #32; the real period_limit wedge requires 60 periods. |
| PLAN-2 | SKIP-RARE | S | P2 | fix-now n | owner n | Invalid stored config falls back, but reaching it requires bypassing validated saves/manual corruption. |
| PLAN-3 | SKIP-RARE | S | P3 | fix-now n | owner n | Infinite expiry delivery retries require a missing/unrecoverable transport identity. |
| OAUTH-1 | SKIP-RARE | S | P3 | fix-now n | owner n | Missing-Origin compatibility is explicit; the residual old-browser scenario is already documented. |
| GM-1 | CONFIRMED | M | P2 | fix-now y | owner n | Definite Gmail quota refusals permanently release approved items. |
| AUD-1 | NOT REPRODUCED | S | P3 | fix-now n | owner n | engine.ts:160 already replies with VOICE_FORMAT, explicitly requesting a normal WhatsApp voice note. |
| PRE-1 | NOT REPRODUCED | S | P2 | fix-now n | owner n | Preview claims bound access; complete daily search results are reused and tested without repeat spending. |
| REP-4 | CONFIRMED | M | P3 | fix-now n | owner n | Interleaved reply routing is a maintenance concern without a demonstrated behavioural failure. |
| REP-5 | PARTLY | S | P2 | fix-now y | owner n | Dedicated report flags truncation; the seven-day metrics consumer does not. |
| COPY-1 | ALREADY FIXED | S | P2 | fix-now n | owner n | Digest/summary times use configured values and off-shift copy no longer promises a fixed hour. |
| COPY-2 | CONFIRMED | M | P1 | fix-now y | owner n | Customer approval/autopilot digest does not show the actual destination domain. |
| COPY-4 | CONFIRMED | S | P3 | fix-now y | owner n | Display redaction and whitespace cleanup leave bidi controls intact. |
| COPY-5 | DUPLICATE PREV-1 | M | P2 | fix-now n | owner y | One real preview contact is intentional; multi-number harvesting is the S-49 question. |
| PREV-1 | OWNER-ONLY | M | P2 | fix-now n | owner y | Already asked as S-49; the free pool already has a separate monthly ceiling. |
| PREV-2 | SKIP-RARE | S | P3 | fix-now n | owner n | Double release is not idempotent, but current callers require a rare repeated internal release to exploit it. |
| MS-2 | PARTLY | S | P3 | fix-now y | owner n | Staff handoffs and disagreement logs exist; complete per-gate-code telemetry does not. |
| MS-3 | CONFIRMED | M | P3 | fix-now n | owner n | Master build/correction rereads leased funnel state; small savings do not justify plumbing changes now. |
| MS-4 | CONFIRMED | S | P2 | fix-now y | owner n | Raw cvSource survives approval; erasure and retention eventually clear it. |
| OPS-4 | PARTLY | S | P3 | fix-now y | owner n | Cron comment says 24 hours; code and owner decision #73 correctly specify 72. |
| BKP-1 | OWNER-ONLY | S | P3 | fix-now n | owner y | Backup survival is documented internally but omitted from customer erasure/privacy wording; counsel owns that disclosure. |
| DI-1 | OWNER-ONLY | M | P2 | fix-now n | owner y | Retained proof/business records and “without personal data” wording need owner/counsel retention decisions. |
| G1 | OWNER-ONLY | S | P2 | fix-now n | owner y | Consent-wording sufficiency is legal work, already asked as R-04. |
| GMAIL-G1 | CONFIRMED | M | P2 | fix-now y | owner n | invalid_grant disconnects silently; approved items wait unspent until reconnection or their ordinary deadline. |

OK/Info entries skipped: 5

### Lane C — Daily digest/summary/send, autopilot, ledger, budget, metrics

| id | verdict | size | priority | fix now | owner | reason |
|---|---|---|---|---|---|---|
| ACK-1 | CONFIRMED | S | P3 | fix-now y | owner n | Unknown acknowledgements read Firestore before the inflight check. |
| ACK-2 | SKIP-RARE | M | P2 | fix-now n | owner n | Losing an early acknowledgement requires cross-process timing before index registration. |
| INV-1 | SKIP-RARE | S | P2 | fix-now n | owner n | No age gate, but existing gateway conversations bypass new-owner classification; harm needs unseen history/identity circumstances. |
| ACT-1 | CONFIRMED | S | P3 | fix-now y | owner n | Failed first transfer fabricates a human_reply reason. |
| ACT-2 | SKIP-RARE | M | P2 | fix-now n | owner n | The uncovered ownership/turn gap requires process death between the two operations. |
| SEND-1 | PARTLY | M | P2 | fix-now y | owner n | Dry revisits cost three reads each; working hours and persistent cursor correct the original estimate. |
| SEND-2 | PARTLY | S | P3 | fix-now n | owner n | Normal live success makes three expensive checks; caching safety fences offers little pilot benefit. |
| AP-1 | CONFIRMED | M | P2 | fix-now n | owner n | Eligible customers repeat subscription and digest reads throughout working hours. |
| AP-2 | CONFIRMED | M | P2 | fix-now n | owner n | Local cursor plus 2,000/time caps repeatedly omit later customers. |
| AP-3 | DUPLICATE S-50 | M | P2 | fix-now n | owner y | Outcome circuit-breaker policy is already asked as S-50. |
| AP-4 | DUPLICATE AP-2 | M | P2 | fix-now n | owner n | Same reset cursor and repeated autopilot-prefix scan. |
| S-50 | OWNER-ONLY | M | P2 | fix-now n | owner y | Five approvals are enforced; outcome holds are already asked as S-50—keep cohort reporting recommended. |
| DIG-1 | PARTLY | M | P2 | fix-now n | owner n | Today-only capped discovery repeats reads; complete per-customer sets are fetched separately. |
| DIG-2 | DUPLICATE DIG-1 | M | P2 | fix-now n | owner n | Same allocation-prefix cap and page-local digest rereads; read arithmetic is in DIG-1. |
| DIG-3 | PARTLY | S | P2 | fix-now y | owner n | Sequential preparation is real; production gives 28 seconds and throughput is unmeasured. |
| DIG-4 | ALREADY FIXED | S | P2 | fix-now n | owner n | store.ts:94–96 separates awaiting review; PR #6 tests cover it; remaining hash-change race is rare. |
| DIG-5 | PARTLY | S | P3 | fix-now y | owner n | Reads occur only with autopilot enabled; shared policy can be loaded once. |
| DIG-7 | CONFIRMED | S | P3 | fix-now y | owner n | Builder catch discards safe error class/code. |
| SUM-1 | CONFIRMED | M | P2 | fix-now y | owner n | Completed summaries still cost four customer-related reads per scan; cursor resets. |
| SUM-2 | PARTLY | S | P3 | fix-now n | owner n | Days are sequential, but each pair already uses getAll and batching saves no document reads. |
| SUM-3 | DUPLICATE DIG-7 | S | P3 | fix-now n | owner n | Same lost builder-error diagnostics; include summary.ts in that fix. |
| SUM-4 | NOT REPRODUCED | S | P3 | fix-now n | owner n | runner.ts:52–63 deduplicates summary turns; emulator summary:259–278 verifies busy-turn recovery without duplicate output. |
| SUMD-1 | SKIP-RARE | M | P3 | fix-now n | owner n | Starvation needs a large persistently failing pending prefix; orderBy alone would not solve it. |
| LED-1 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Current autopilot eligibility/deadline guards exclude the later refusal paths before the tailored write. |
| ALLOC-1 | PARTLY | M | P2 | fix-now n | owner n | Planning precedes budget enforcement, but input is bounded; expiry/retry-loop claims are unproved. |
| BUD-1 | PARTLY | S | P2 | fix-now y | owner n | Store failures become total_cap; contention severity and a fixed write-rate ceiling are unproved. |
| BUD-2 | CONFIRMED | S | P3 | fix-now n | owner n | Settled reservation documents have no repo-defined expiry. |
| BUD-3 | CONFIRMED | S | P1 | fix-now y | owner n | All configured LLM/audio tariffs stop matching just after 2027-07-01 00:00 UTC. |
| BUD-4 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Byte bounds are deliberate worst-case reservations; actual usage refunds the difference; proposed bytes/3 lacks a safety proof. |
| BUD-5 | PARTLY | S | P2 | fix-now y | owner n | Generic 5xx errors settle at zero; actual provider billing on those errors is not established. |
| COST-T1 | PARTLY | M | P3 | fix-now n | owner n | Demo batch lacks deadline/continuation, but model calls already use budgeted providers. |
| BNC-1 | OWNER-ONLY | M | P2 | fix-now n | owner y | Global single-report suppression is real and already asked as S-09; staff confirmation recommended before real sends. |
| BNC-2 | NOT REPRODUCED | S | P2 | fix-now n | owner n | Required range indexes exist at firestore.indexes.json:1517–1520; messageRef equality can use index merging; deployment is unverified. |
| BOUNCE-1 | DUPLICATE BNC-1 | M | P2 | fix-now n | owner y | Same permanent global suppression policy, already asked as S-09. |
| BOUNCE-2 | OWNER-ONLY | L | P2 | fix-now n | owner y | Automated DSN reading expands the send-only Gmail scope; keep customer reports recommended for the pilot. |
| DCF-2 | CONFIRMED | M | P2 | fix-now y | owner n | Invalid config fails closed but appears as ordinary disabled settings. |
| ADM-3 | PARTLY | S | P3 | fix-now n | owner n | There are 38 uncached aggregations, but the page has no automatic polling loop. |
| ADM-4 | ALREADY FIXED | S | P2 | fix-now n | owner n | PR #6 added the index/rules deploy warning; live drift checks and startup probes would be additional work. |
| MET-1 | CONFIRMED | M | P2 | fix-now y | owner n | Sequential subscriber-history queries permit over half a million document reads per load. |
| MET-2 | CONFIRMED | S | P2 | fix-now y | owner n | Subscription, allocation and history caps lack incomplete-result flags. |
| MET-3 | PARTLY | S | P3 | fix-now y | owner n | Cap 80 is duplicated but agrees today; wrong-session behavior is not demonstrated. |
| REV-1 | PARTLY | M | P3 | fix-now n | owner n | Bounded review loading is expensive; posting masks already exist and revocation checks must remain fresh. |
| S-08 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Five daily sends versus more reservations is intentional; ledger.ts:379 enforces the configured send cap. |

OK/Info entries skipped: 11

### Lane D — Job collection pipeline and matching

| id | verdict | size | priority | fix now | owner | reason |
|---|---|---|---|---|---|---|
| COL-1 | PARTLY | M | P2 | fix-now y | owner n | Full rewrites recur; smaller updates alone do not reduce billed write counts. |
| COL-2 | CONFIRMED | L | P2 | fix-now n | owner n | Embedded membership is unbounded; safe restructuring exceeds pilot needs. |
| COL-3 | CONFIRMED | M | P2 | fix-now y | owner n | Partial/failed searches immediately re-lease and can repeat paid fetches. |
| COL-4 | PARTLY | S | P2 | fix-now y | owner n | Rate limits do not stop subsequent pairs; zero billing is unproven. |
| COL-5 | SKIP-RARE | S | P3 | fix-now n | owner n | Cross-process overlap is rare; paid searches have transactional leases/fences. |
| COL-6 | PARTLY | M | P3 | fix-now n | owner y | Retention duration is unspecified; deployed TTL cannot be determined from code. |
| COLL-7 | NOT REPRODUCED | S | P2 | fix-now n | owner n | Telegram lacks authority metadata and cannot become email_auto through its adapter. |
| COLL-8 | PARTLY | M | P2 | fix-now y | owner n | Two normalizations and sequential MX remain; per-run caching already exists. |
| COLL-9 | DUPLICATE COL-1 | M | P2 | fix-now y | owner n | Re-observing unchanged Telegram messages causes the same repeated processing/writes. |
| COLL-11 | SKIP-RARE | S | P3 | fix-now n | owner n | Busy leases last 120 seconds, not all day; crash/overlap gap falls under #23/#33. |
| CHK-1 | SKIP-RARE | S | P3 | fix-now n | owner n | Shared-root authority plus matching usable inbox is a narrow authority edge. |
| CHK-2 | NOT REPRODUCED | S | P3 | fix-now n | owner n | List omissions alone do not prove a misrouted inbox; config migration is optional scope. |
| CHK-3 | CONFIRMED | M | P1 | fix-now n | owner y | JSearch poster-derived website/options can qualify a first domain for opted-in autopilot. |
| CHK-4 | DUPLICATE CHK-3 | M | P1 | fix-now n | owner y | Lookalike domains exploit the same missing independent domain-trust boundary. |
| CHK-5 | PARTLY | S | P2 | fix-now y | owner n | Some free-mail aliases are absent; invented regional variants should not be added. |
| PARSE-2 | ALREADY FIXED | S | P3 | fix-now n | owner n | Lazy briefs have versioned caching, 30-minute retry delay and three attempts/day. |
| PARSE-3 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Production buildJobBrief does not propagate model scamSignals into posting disposition. |
| PARSE-4 | PARTLY | M | P3 | fix-now n | owner n | Same-post caching exists; only cross-posting-ID reuse is missing. |
| TEL-1 | PARTLY | S | P2 | fix-now y | owner n | HTTP 200 with no parsed messages lacks diagnostics; channel overrides already exist. |
| TG-1 | SKIP-RARE | S | P3 | fix-now n | owner n | Out-of-range numeric entities can throw; malformed upstream HTML is a rare parser edge. |
| TG-2 | NOT REPRODUCED | S | P2 | fix-now n | owner n | Correction holds: Telegram supplies null website and empty apply options. |
| TG-3 | OWNER-ONLY | M | P3 | fix-now n | owner y | Additional accounting channels are source/product scope and require source authorization decisions. |
| TG-4 | DUPLICATE TEL-1 | S | P2 | fix-now y | owner n | Silent empty parsing after markup changes is the same observability gap. |
| TG-5 | PARTLY | M | P2 | fix-now n | owner n | Experience/street exceptions exist; uncued client-background mentions can still suppress jobs. |
| JS-2 | DUPLICATE CHK-3 | M | P1 | fix-now n | owner y | JSearch imports the unverified website/options used as authority evidence. |
| JS-3 | OWNER-ONLY | M | P2 | fix-now n | owner y | One-page/today coverage is intentional; expanding windows/pages needs supply and budget scope. |
| JS-4 | PARTLY | S | P3 | fix-now y | owner n | bad_response is reported, but safe structural diagnostics are missing. |
| JS-5 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Raw response memory exists, but no normal-size failure is established; stored descriptions are capped. |
| JS-1b | PARTLY | S | P2 | fix-now y | owner n | Scheme/IP validation exists; web destinations remain unverified. |
| VER-2 | PARTLY | M | P1 | fix-now y | owner n | S-39 fixed Fawry/commission; explicit course/equipment payment wording still has gaps. |
| VER-3 | CONFIRMED | S | P3 | fix-now y | owner n | Coordinated “no registration or training fees” defeats local negation. |
| VER-4 | CONFIRMED | S | P2 | fix-now y | owner n | Bare InstaPay mentions can remove legitimate salary-payment posts. |
| VER-5 | DUPLICATE CHK-3 | M | P1 | fix-now n | owner y | Existing demotions cover part of the idea; independent employer trust is the remaining central issue. |
| VER-6 | DUPLICATE COLL-8 | M | P2 | fix-now y | owner n | Per-run MX caching exists; cross-run reuse belongs with MX processing improvements. |
| VER-7 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Scans precede normalization's stored-text slice, but the claimed quadratic quote attack is unproven. |
| ROLE-1 | CONFIRMED | M | P2 | fix-now y | owner n | Bare disciplines classify technician/foreman titles as engineering roles. |
| ROLE-3 | OWNER-ONLY | L | P3 | fix-now n | owner y | Multiple roles per vacancy require a product/schema expansion beyond current primary-role behavior. |
| ROLE-4 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Senior markers precede assistant markers; Assistant Accounting Manager is senior. |
| ROLE-5 | OWNER-ONLY | L | P3 | fix-now n | owner y | Additional specializations are demand-led product and search-budget work. |
| PLACE-2 | PARTLY | M | P2 | fix-now n | owner n | Ambiguous district aliases can conflict with explicit cities or medical prose. |
| PLACE-3 | PARTLY | S | P2 | fix-now y | owner n | Some variants are missing; several claimed districts and generic Giza matching already work. |
| PLACE-4 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Unknown customer location creates a city question; onboarding rejects unresolved residency. |
| DATE-1 | PARTLY | M | P2 | fix-now y | owner n | Override helper exists, but intake, collection gating and supply reporting bypass it. |
| DATE-2 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Oldest-bound, strictly-under-72-hour freshness is deliberate and already tested under #21. |
| DATE-4 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Friday/Saturday exclusion is explicitly documented and required by #21. |
| RUN-2 | DUPLICATE DATE-1 | M | P2 | fix-now y | owner n | Collection's working-day gate bypasses the same holiday override. |
| RUN-3 | CONFIRMED | S | P3 | fix-now y | owner n | Seed exceptions prevent returning the completed Telegram summary. |
| RUN-4 | DUPLICATE COL-5 | S | P3 | fix-now n | owner n | Same per-process running flag and rare cross-process overlap. |
| FP-1 | NOT REPRODUCED | S | P2 | fix-now n | owner n | Parser fingerprint does not key current pool vacancies; forwards stay private. |
| FP-2 | SKIP-RARE | S | P3 | fix-now n | owner n | A real company containing a confidentiality marker is a conservative rare-name edge. |
| FP-3 | SKIP-RARE | S | P3 | fix-now n | owner n | Noise-word namesake collision is conservative normalization covered by the closed edge-case policy. |
| POOL-2 | CONFIRMED | L | P2 | fix-now n | owner y | Unverified name/domain alias claims can obstruct later legitimate identity resolution. |
| POOL-3 | DUPLICATE COL-2 | L | P2 | fix-now n | owner n | Same unbounded embedded vacancy membership. |
| POOL-4 | DUPLICATE COL-1 | M | P2 | fix-now y | owner n | Same unconditional posting/vacancy rewrites. |
| POOL-5 | DUPLICATE COL-3 | M | P2 | fix-now y | owner n | Same partial/failed search re-fetch and missing backoff. |
| POOL-6 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Random IDs are compatible with atomic employer/alias writes; described crash duplicate does not follow. |
| REQ-1 | OWNER-ONLY | S | P2 | fix-now n | owner y | Temporary exemption/postponement deliberately fail; changing accepted military status is policy. |
| REQ-2 | NOT REPRODUCED | S | P2 | fix-now n | owner n | Confidential employers require customer approval and are excluded from autopilot. |
| REQ-3 | PARTLY | S | P3 | fix-now y | owner n | Conservative whole-phrase employer containment deserves an explicit documentation caveat. |
| POL-1 | NOT REPRODUCED | S | P3 | fix-now n | owner n | sanadLog redacts error details; a single uncached policy read is not an established correctness defect. |
| REQX-1 | CONFIRMED | S | P3 | fix-now y | owner n | Alias tokenization/sorting and qualifications construction repeat unnecessarily. |
| REQX-2 | CONFIRMED | M | P2 | fix-now y | owner n | Bare PLC/P6 lacks technical-context disambiguation. |
| REQX-3 | OWNER-ONLY | S | P2 | fix-now n | owner y | Bare young-staff claim is refuted; cue-adjacent weak-gender terms still impose a hard policy. |
| NORM-1 | ALREADY FIXED | S | P2 | fix-now n | owner n | S-39 added the specifically missing Fawry/applicant-commission handling; residual gaps are VER-2. |
| NORM-2 | CONFIRMED | S | P3 | fix-now y | owner n | Extraction header contradicts retained public descriptions; inventory already identifies public job data. |
| MATCH-1 | PARTLY | M | P2 | fix-now n | owner n | Bounded reloads exist; per-customer allocation reload and claimed live cost are overstated/unverified. |
| MATCH-2 | CONFIRMED | S | P2 | fix-now n | owner n | Newest 1,500 selection silently hides older rows once supply exceeds the cap. |
| MATCH-3 | CONFIRMED | S | P3 | fix-now n | owner n | Pair hashes are eager, but no pilot CPU bottleneck justifies ordering-path changes. |
| RPT-1 | CONFIRMED | S | P2 | fix-now n | owner n | Vacancy/search caps lack completeness indicators; effect is beyond current pilot supply. |
| ADV-1 | DUPLICATE CHK-3 | M | P1 | fix-now n | owner y | Poisoned JSearch employer metadata can reach autopilot; first-domain review is not guaranteed. |
| ADV-2 | NOT REPRODUCED | S | P3 | fix-now n | owner n | No concrete superlinear regex/input pair is established by code inspection. |
| SRC-1 | OWNER-ONLY | L | P1 | fix-now n | owner y | Telegram licensing, aggregator terms and employer-contact legal treatment require owner/counsel. |

OK/Info entries skipped: 7

### Lane E — CV pipeline and LLM providers

| id | verdict | size | priority | fix now | owner | reason |
|---|---|---|---|---|---|---|
| PDF-1 | PARTLY | M | P2 | fix-now n | owner n | Repeated parsing exists; hidden-path source text is already reused; profile before consolidation. |
| APP-1 | CONFIRMED | S | P2 | fix-now y | owner n | Publication reads full lifetime history for a threshold requiring only three earlier ready records. |
| APP-2 | CONFIRMED | S | P2 | fix-now y | owner n | Preparation catches retain generic reasons without safe exception classification. |
| APP-3 | SKIP-RARE | M | P3 | fix-now n | owner n | Two browser slots and bounded renders exist; overlapping work after lease expiry is a rare race. |
| APPL-2 | DUPLICATE TAIL-2 | S | P3 | fix-now n | owner n | Same bounded trimming/render cost. |
| APPL-3 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Reviewer approval sets ready at review/decide.ts:50; sending does not introduce a tailored sent status. |
| APPL-4 | DUPLICATE APP-2 | S | P2 | fix-now y | owner n | Same swallowed preparation exceptions. |
| APPL-5 | DUPLICATE APP-1 | S | P2 | fix-now y | owner n | Same full-history transaction query. |
| PDFG-3 | PARTLY | M | P3 | fix-now n | owner n | Both engines run per gate, but usable prepared PDFs already bypass re-gating. |
| PDFG-4 | PARTLY | S | P3 | fix-now y | owner n | Literal threshold exists; renderer drift is unproven; preserve its value. |
| PP-4 | SKIP-RARE | S | P3 | fix-now n | owner n | A rejected version promise remains cached, but the triggering transient version failure is a rare edge. |
| CHR-1 | PARTLY | M | P3 | fix-now n | owner n | Hardening is absent; no customer-controlled Sanad resource/SSRF path established. |
| DT-1 | CONFIRMED | S | P3 | fix-now y | owner n | Arabic present markers lack Unicode word boundaries. |
| TAIL-2 | PARTLY | S | P3 | fix-now n | owner n | One bullet per trim is real; application already permits at most four render/gate attempts. |
| TAIL-3 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Dates are normalized YYYY-MM, including year-only -00; lexicographic ordering is valid. |
| TAIL-4 | SKIP-RARE | S | P3 | fix-now n | owner n | Current validateMaster call guarantees the referenced clause; concern requires a future relaxation. |
| MAST-1 | PARTLY | M | P2 | fix-now n | owner n | Window checker reconstruction is real; request-thread latency is unmeasured. |
| MAST-3 | PARTLY | S | P3 | fix-now y | owner n | Delimiters are unescaped, while provenance checks limit fabricated output. |
| MAST-4 | PARTLY | M | P3 | fix-now n | owner n | Reuploads can repeat extraction; stale approvals already reuse the authoritative master. |
| MAST-5 | CONFIRMED | S | P3 | fix-now y | owner n | Correct unconditional set insertion shares a line with conditional reporting. |
| MAST-6 | NOT REPRODUCED | S | P3 | fix-now n | Localhost links are printable identifiers; this path does not fetch them. |
| CORR-2 | CONFIRMED | S | P3 | fix-now y | owner n | Ignored data-class argument suggests a caller choice that does not exist. |
| CORR-4 | PARTLY | M | P3 | fix-now n | owner n | Full context is sent; excessive pilot correction cost is unproven. |
| TR-2 | CONFIRMED | M | P2 | fix-now y | owner n | Ordinary English-to-Arabic prose cannot pass without literal English retention. |
| TR-3 | PARTLY | M | P2 | fix-now y | owner n | Vocabulary gaps and qualifier removal remain; senior/manager upgrades are already checked. |
| TR-4 | SKIP-RARE | S | P3 | fix-now n | owner n | All current sort callers supply fresh arrays; mutation harm requires a future caller. |
| TR-6 | CONFIRMED | S | P3 | fix-now y | owner n | Review timestamps use the real clock without injection. |
| REQ-F2 | PARTLY | S | P3 | fix-now y | owner n | MIME prevents header injection and caps subjects; preparation can reject invalid subjects earlier. |
| REQ-F3 | CONFIRMED | S | P3 | fix-now y | owner n | Arabic job-number references are absent from both reference and code detection. |
| RM-2 | PARTLY | S | P3 | fix-now y | owner n | Limits are process-local; document aggregate deployment memory constraints. |
| CVS-2 | CONFIRMED | M | P2 | fix-now y | owner n | Replaced master PDFs remain active until subject-wide cleanup. |
| CVS-3 | NOT REPRODUCED | S | P3 | fix-now n | fi.md corrects this claim; hash-bound reviewed translations should invalidate after master changes. |
| COPS-2 | CONFIRMED | S | P2 | fix-now y | owner n | Whole-item deletion reports only the selected clause. |
| COPS-3 | NOT REPRODUCED | S | P3 | fix-now n | Pruning empty education items is harmless normalization. |
| COPS-4 | PARTLY | S | P2 | fix-now y | owner n | Unknown IDs are rejected later, but unique-kind targeting is insufficiently bound. |
| COPS-5 | SKIP-RARE | S | P3 | fix-now n | owner n | Serial reuse exists; current consumers are bound to master hashes/versions. |
| VAL-1 | PARTLY | M | P2 | fix-now n | owner n | Repeated alias construction is proven; source scans already cache strings and latency is unmeasured. |
| VAL-2 | PARTLY | S | P3 | fix-now y | owner n | Relative ما causes false model rejection; copy-only fallback limits the effect. |
| VAL-4 | NOT REPRODUCED | S | P3 | fix-now n | Limited injection phrases are supplementary to strict provenance enforcement. |
| ML-1 | CONFIRMED | S | P3 | fix-now y | owner n | Configuration-read failure is indistinguishable from intentional model disablement. |
| ML-4 | DUPLICATE APP-3 | M | P3 | fix-now n | owner n | Adapters enforce 60-second request timeouts; aggregate lease overlap is the same rare race. |
| BRF-2 | CONFIRMED | S | P3 | fix-now y | owner n | Kits omit requested-field guidance; add a customer reminder before real delivery. |
| BRF-3 | OWNER-ONLY | S | P3 | fix-now n | owner y | Choose mixed-language fallback; Arabic-majority prose already resolves to Arabic. |
| BRF-4 | DUPLICATE VAL-1 | M | P2 | fix-now n | owner n | Per-token language detection amplifies the same rebuilt alias-table work. |
| PROV-1 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Anthropic-first matches DECISIONS #8/#40 and has a tariff row; live model availability was not established. |
| PROV-2 | PARTLY | M | P3 | fix-now n | owner n | Fixed thinking allowance exists; actual usage, not the full allowance, determines settlement. |
| PROV-3 | PARTLY | S | P3 | fix-now n | owner y | Alias-first is explicit and overridable; changing the default needs evaluated model choice. |
| PROV-5 | CONFIRMED | M | P2 | fix-now n | owner n | Sole-provider transient refusals fail immediately; bounded retry would change the existing contract. |
| PROV-6 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Intake already caps files at 5 MB; an accuracy benefit from forcing Arabic is unproven. |
| PROV-7 | NOT REPRODUCED | S | P3 | fix-now n | owner n | One PDF is capped at 5 MB before encoding, defeating the claimed oversized-PDF path. |
| LLM-1 | PARTLY | S | P3 | fix-now y | owner n | Generic logging preserves arbitrary error prose; current production adapters already sanitize failures. |
| LLM-4 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Dockerfile:73 explicitly sets NODE_ENV=production. |
| SA-2 | OWNER-ONLY | S | P3 | fix-now n | owner y | DECISIONS #59 documents key-scoped IAM; actual rotation, monitoring and VPS permissions require infrastructure verification. |
| SA-3 | SKIP-RARE | S | P3 | fix-now n | owner n | Assertion timestamps use the host clock; substantial host-clock drift is a rare operational edge. |

OK/Info entries skipped: 8

### Lane F — Infra, CI, dependencies, VPS scripts, WAHA

| id | verdict | size | priority | fix now | owner | reason |
|---|---|---|---|---|---|---|
| N1 | PARTLY | S | P1 | fix-now y | owner n | Old Next/sharp confirmed; Server Actions exposure established; SVG RCE path unproven. |
| DEP-1 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Locked pdfjs-dist 5.4.296 is outside the supplied affected range. |
| DEP-3 | PARTLY | S | P3 | fix-now y | owner n | OS refresh gap exists; installed vulnerability and uploaded-PDF-to-Poppler path are unproven. |
| DEP-4 | PARTLY | S | P2 | fix-now y | owner n | protobufjs 7.5.4 remains; attacker-controlled schema reachability is unproven. |
| DEP-5 | PARTLY | S | P3 | fix-now n | owner n | Old SheetJS is export-only; pdf2json does process Sanad input. |
| DEP-6 | PARTLY | S | P2 | fix-now y | owner n | Old forge/undici remain; undici has a direct MCP runtime caller, but reported interceptor use is absent. |
| NEXT-3 | PARTLY | S | P3 | fix-now n | owner n | Hosts lack static callers; dynamic stored-image use needs checking before removal. |
| NEXT-4 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Only next.config.ts exists; latest fi.md correction is correct. |
| CI-1 | OWNER-ONLY | M | P2 | fix-now n | owner y | deploy-vps.yml:142 uses root SSH; account/key migration requires VPS administration. |
| CI-2 | OWNER-ONLY | S | P2 | fix-now n | owner y | Emulator reporting exists; deployment gating is already asked as S-05. |
| CI-3 | ALREADY FIXED | S | P3 | fix-now n | owner n | S-18 added the explicit manual-deployment reminder; automatic rules deployment remains deliberately absent. |
| CI-4 | CONFIRMED | S | P3 | fix-now y | owner n | Existing Actions use mutable release tags. |
| CI-5 | CONFIRMED | S | P3 | fix-now y | owner n | Unused public-prefixed Facebook token is passed into the build. |
| CI-7 | DUPLICATE N4 | M | P2 | fix-now n | owner y | Same shared-VPS memory pressure; capacity and restart visibility belong together. |
| CI-F | CONFIRMED | S | P2 | fix-now y | owner n | Whole-workflow cancellation includes the SSH rollout; tag pinning covered by CI-4. |
| CI-GATE-1 | CONFIRMED | S | P2 | fix-now y | owner n | Literal sanad- filter excludes MCP and shared gateway/auth perimeter suites. |
| CRON-1 | ALREADY FIXED | S | P3 | fix-now n | owner n | All six routes use isCronAuthorized with timingSafeEqual. |
| CRON-2 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Self-hosted server has no demonstrated 60-second maxDuration kill; supplied platform-failure premise does not apply. |
| CRON-3 | PARTLY | S | P2 | fix-now n | owner y | Shared credential fallback remains, but bucket isolation prevents the claimed arbitrary shared-bucket deletion. |
| CRON-5 | PARTLY | M | P2 | fix-now y | owner n | First 100 pending rows are filtered after selection, without chronological fairness. |
| CRON-6 | NOT REPRODUCED | S | P3 | fix-now n | owner n | UTC requirement is explicit in cveeez-dash.cron:3 and the VPS runbooks. |
| CRON-8 | PARTLY | S | P2 | fix-now y | owner n | curl write-out can log failures; alerting still ignores transport completion failures. |
| CRON-9 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Shared wrapper serves 240-second purge work and 300-second routes; a blanket 90-second timeout is unsafe. |
| FN-1 | PARTLY | M | P2 | fix-now n | owner y | Node 20 configuration confirmed; live usage and claimed decommission/deploy failure remain unverified. |
| N4 | PARTLY | M | P2 | fix-now n | owner y | Normal rollout has no capacity preflight; 700 MB check belongs to the migration script. |
| N5 | PARTLY | S | P3 | fix-now n | owner y | Migration backups persist; port-closure verification is already asked as S-20. |
| ROLL-1 | CONFIRMED | S | P2 | fix-now y | owner n | Reload failure is ignored and old slot retires without a distinguishable proxy-path probe. |
| ROLL-2 | CONFIRMED | S | P2 | fix-now y | owner n | Same-image rerolls overwrite :previous. |
| ROLL-3 | NOT REPRODUCED | S | P3 | fix-now n | owner n | Legacy branch is conditional compatibility handling; its presence alone is not a correctness defect. |
| ROLL-4 | PARTLY | M | P2 | fix-now n | owner n | Grace is already 60 seconds, but short pre-stop drain and documented early SIGTERM exit remain. |
| ALERT-1 | CONFIRMED | M | P2 | fix-now n | owner y | WAHA/VPS failures can also remove the sole alert-delivery path. |
| ALERT-2 | PARTLY | S | P3 | fix-now n | owner n | Whole current log is scanned, but Caddy already bounds it at approximately 20 MB. |
| ALERT-3 | PARTLY | M | P2 | fix-now y | owner n | Budget alerts and worker escalation exist; broader delivery and body-level failure coverage are incomplete. |
| ALERT-4 | SKIP-RARE | S | P3 | fix-now n | owner n | Backslash/newline failures require future or unusual message values; percent is already passed through %s safely. |
| ALERT-5 | SKIP-RARE | S | P3 | fix-now n | owner n | Fallback runs only when the key file is unavailable; Docker-group access does not establish a new privilege boundary. |
| GUARD-2 | DUPLICATE ALERT-1 | M | P2 | fix-now n | owner y | Same need for alert delivery independent of the failed service. |
| GUARD-3 | SKIP-RARE | S | P3 | fix-now n | owner n | Requires corrupted/truncated local state; fi.md’s suggested cat fallback also misses an empty existing file. |
| GUARD-4 | CONFIRMED | S | P2 | fix-now y | owner n | Persistent non-STARTING human-action statuses have no independent polling alert. |
| FW-1 | SKIP-RARE | S | P3 | fix-now n | owner n | Interface drift/multihoming is an edge case; actual public-port exposure is already asked as S-20. |
| PRUNE-1 | NOT REPRODUCED | S | P3 | fix-now n | owner n | DECISIONS #66 explicitly restricts pruning to number 99; broadening it would change the approved scope. |
| PRUNE-2 | SKIP-RARE | S | P3 | fix-now n | owner n | More-than-72-hour backlog is the deferred edge; #73 deliberately set this margin and Sanad uses its private worker. |
| WAHA-1 | CONFIRMED | M | P2 | fix-now y | owner n | GET/POST timers end at headers while body consumption continues. |
| WAHA-3 | OWNER-ONLY | S | P2 | fix-now n | owner y | Module-load configuration is intentional; actual internal URL/port verification is already asked as S-20. |
| BRG-1 | PARTLY | S | P3 | fix-now y | owner n | Bridge catch lacks correlation; worker persistence/escalation now supplies part of the missing diagnosis. |
| WA-1 | PARTLY | M | P2 | fix-now y | owner n | Passkey sessions already hold; timelock/463 handling and specific human guidance are absent. |
| WAHA-V1 | PARTLY | S | P2 | fix-now n | owner y | Live version and SSRF applicability are unknown; passkey/timelock implementation covered by WA-1. |
| TEST-1 | PARTLY | S | P3 | fix-now y | owner n | Timeout and summary fixed; shallow discovery remains, with no currently omitted suite demonstrated. |
| TEST-2 | NOT REPRODUCED | S | P3 | fix-now n | owner n | All 37 current emulator suites match the filter and the new CI job invokes them. |
| ROOT-1 | PARTLY | S | P3 | fix-now n | owner n | Root planning clutter remains; duplicate Next config claim is false. |
| A7 | CONFIRMED | S | P3 | fix-now y | owner n | Caddy comment reverses getClientIp’s actual header precedence. |

OK/Info entries skipped: 7
