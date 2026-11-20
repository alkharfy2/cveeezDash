# Sanad — delivery plan

**Status:** v1.0 · 2026-11-21 · **for owner approval**. Nine review rounds (Codex ×7, Gemini ×2) are logged in §10. All owner questions are answered (`DECISIONS.md` #1–#23).
**Inputs:** `SANAD_BRIEF.md` (what to build), `AUDIT.md` (what exists), `DECISIONS.md` (owner decisions; they override the brief where they differ).
**Review loop:** Codex `gpt-6.1-sol` (xhigh) ↔ Gemini 3.8 Flash (high) ↔ Claude, until a round finds no new critical or major issue. Every round is logged in §10.

---

## 0. Evidence so far

**Supply sample, 2026-11-20.** Public Telegram previews (`t.me/s/…`), no login, 8 channels. Qualifying = accountant or engineer job, Cairo/Giza, apply by **email**.

| Source | Window read | Qualifying / day |
|---|---|---|
| Engineering_Jobs19 | 16–19 Nov 2026 (60 posts, dates from page HTML) | ≈ 5 (all engineers, all < 72 h) |
| jobsforegyptian | 9–19 Nov (113 ads in daily roundups) | ≈ 0.45 (0.27 accountant) |
| EngEg_com, jobs4engineers, egyincs, m7asbah, egypt_job | mostly stale, Saudi-only, or link-apply | ≈ 0 |
| **Total** | | **≈ 5 engineers + ≈ 0.3 accountants per day** |

**What it means:** public Telegram alone covers a small fraction of what a pilot needs (§1, O1). Accountant email-apply supply on Telegram is close to zero. The main sources in the brief are Facebook groups and LinkedIn posts, which moderators read by hand; Phase B measures those. **Not measured yet:** Facebook groups, LinkedIn posts, recruitment offices. LinkedIn and Facebook are never scraped or browsed by automation (brief §3 non-goals; LinkedIn's terms ban automated access).

---

## 1. Goals

Every goal names its owner, cohort, clock, denominator and data source. For O2 and O3, "unknown" outcomes are reported separately and never counted as success or failure. **O4 is the exception:** a send with no reported outcome by the cohort's day-14 cutoff counts as no response, which is what the brief's kill criterion intends.

### 1.1 Pilot outcome goals

| ID | Goal | Target | Denominator · clock | Source | Owner |
|---|---|---|---|---|---|
| O1 | Fresh matching supply | ≥ 3 eligible, matching email-apply jobs per subscriber per working day, each posted < 72 hours ago **counting working days only**: Friday, Saturday and public holidays don't age a post (DECISIONS #21) | Active subscribers that day · Cairo working day | Allocation report (Phase H) | Owner (weekly review) |
| O2 | Interviews | ≥ 40% get a call or interview invite | Subscribers who reached day 30 · from activation | Outcome reports (poll + customer messages, deduplicated) | Owner |
| O3 | Renewal | ≥ 30% renew | Subscribers at day 30 not reported hired · day 30 | Payments + activation records | Owner |
| O4 | Early signal | ≥ 4% of sends lead to a reported call or reply | Per activation cohort, at its day-14 cutoff: **all sends by that cohort through the cutoff**. No report = no response. A send whose attribution is still unresolved stays out of the numerator. Zero sends → autopilot holds and the cohort is reviewed | Outcome reports: the customer names the company or role (HR in Egypt calls from unknown numbers and never quotes an id); matched to that customer's sends of the last 30 days, a moderator resolves ties. Poll coverage is shown separately | Owner (weekly review) |
| O5 | Revenue per new conversation | 16 → 30 EGP | New conversations in the ad cohort · 30-day window | Existing sales reports | Owner — post-pilot, not a pilot gate (DECISIONS #18) |
| O6 | Unit cost | ≤ 250 EGP per subscriber per month | Active subscribers · monthly projection from weekly actuals | Token ledger + moderator-minute log | Owner (weekly review) |

**Pilot size and decisive metric (owner delegated to Claude, DECISIONS #18):**
- Seats per track and city come from the Phase B seat rule.
- The pilot starts with the tracks that pass that rule. If accountants don't pass, the pilot is engineers only and accountant marketing waits.
- Decisive metric: O2 ≥ 40% at day 30.
- Early stop: O4 < 4% at day 14 turns autopilot off and triggers a CV and targeting review (brief §12).

### 1.2 Safety goals (hard; any breach pauses Sanad)

| ID | Goal | Enforced by | Proven by |
|---|---|---|---|
| S1 | Zero invented claims reach an employer | Claim-level validator on the final email and PDF (Phase I) | Red-team suite, model evals, first-3-CV review, 5% audit |
| S2 | Zero cap breaches (G3–G9) | One reservation ledger authorises every send (Phase H) | Emulator races incl. allocation + dispatch, midnight rollover |
| S3 | No message to anyone without an active opt-in | Re-check immediately before every transport call | Tests incl. STOP racing dispatch. **Only exception:** the one inbound-triggered reply to a non-subscriber on 99 pointing to the sales number (DECISIONS #10), deduplicated |
| S4 | No email to an address not verbatim in the post | Parser rule + re-check at send. "Verbatim" is checked after a **fixed, code-only de-obfuscation** of the post (`[at]`, `(at)`, ` at `, `[dot]`, spaces around `@` and `.`). The moderator sees which transform applied, and can't type an address | Tests (done; de-obfuscation cases added in B2) + send-time test |
| S5 | Sanad never degrades sales WhatsApp | Separate container + network + webhook, memory cap, Sanad pauses first under pressure | **Host keeps ≥ 0.5 GB available at peak, measured during a deploy with concurrent PDF rendering** (owner answer, 2026-11-20) |
| S6 | Customer data only reaches providers that contractually don't train on it: Anthropic, **paid** Gemini, and Groq for audio transcription (DECISIONS #17) | Sanad-only adapters on an allowlist; Sanad never calls the dashboard's AI ladders | Tests: primary failure makes **zero** requests to Zen, NVIDIA or free-tier Gemini; import-boundary test (D6) |
| S7 | LLM spend ≤ **30 USD/month** (owner answer, 2026-11-20) | Worst-case cost reserved before every provider attempt; admin alerts at 50% and 80%; provider-console limits as a second layer where the provider has one | Concurrent-exhaustion test + weekly spend report |
| S8 | Legal | Owner files the PDPL licence and the cross-border permit; **the pilot may start while filing is in progress** (owner answer, 2026-11-20) | Owner confirms filing |
| S9 | No commit can switch Sanad on | Defaults off + dry; real sends need four conditions; test-env guard | Tests (done) + guard test |

### 1.3 Delivery goals

| ID | Goal | Target |
|---|---|---|
| D1 | Moderators using the intake screen | End of Phase B |
| D2 | Google verification submitted | When a staff end-to-end application send works (during Phase J), so the demo video shows the real use of `gmail.send`. The pilot runs unverified, under the 100-user lifetime cap |
| D3 | Dogfood passes all of S1–S9 | End of Phase L |
| D4 | First real pilot customer | After the full scope passes dogfood (owner chose full scope, DECISIONS #18). Re-forecast after Phase B from measured velocity |
| D5 | Brief §18 holds for the pilot cohort for 7 days | Phase M exit |

### 1.4 Non-goals

As brief §3. Also out until after the pilot: CVeeez jobs-site feed, Telegram channel integration (manual reading by moderators is fine), automatic payment activation.

---

## 2. Principles

1. **Risk first.** Supply is measured before anything customer-facing ships. The validator is built and red-teamed before any real send.
2. **Inert by default.** Every commit lands on `main` and deploys (DECISIONS #5). Sanad does nothing unless enabled; real sends need four conditions; a test-env guard blocks real endpoints in tests.
3. **Fakes before live services.** Live services connect in this order: WAHA container → Google projects → Anthropic key (last, DECISIONS #8).
4. **Gates.** Each phase ends with a demo, test results and the owner's go. Pure-logic work and staff-only preparation may run ahead of a gate; nothing customer-facing does.
5. **One authority per rule.** One reservation ledger for caps, one pre-transport check for permission to send, one provider gate for data class. No second copy of a rule.
6. **Small steps.** Tasks ≤ 1 day, own commit, own tests.

---

## 3. Test strategy

| Level | What | Notes |
|---|---|---|
| L0 Guard | Test runs refuse non-loopback service URLs and production credentials. Sanad suites run as `npm test -- sanad-`. An import-boundary test fails if any file in `src/lib/sanad/**` imports a dashboard AI ladder (`src/ai/gateway.ts`, `src/lib/cv-v2/ai/**`, `runStructuredWithFallback`). No exceptions | Built in B0 |
| L1 Unit | Pure logic: parsers, caps arithmetic, time windows, grammar | Every commit |
| L2 Emulator | Transactions, ledger, leases, races, rules for `sanad_*` | `cd C:\cvz; npm run test:emu` |
| L3 Contract | Our code against local fake WAHA, Gmail/OAuth and LLM servers: request shape, signatures, retries, crash windows | Every integration commit |
| L4a Post-processing | Code that handles a model's answer, fed fixed answers. **These prove handling, not model quality.** The current parser suites are L4a. | Every commit |
| L4b Model evals | Funded providers on independently annotated, synthetic or anonymised posts, screenshots, PDFs and Egyptian-Arabic audio. Pass thresholds per field (§4 I5). Recorded outputs become regression fixtures. | When the key is funded, then on every prompt change |
| L5 Live smoke | One real call per integration, by staff, approved per run | Phase gates |
| L6 Dogfood | Staff only, enforced allowlist; every email recipient (To/Cc/Bcc) replaced by a test inbox, fail-closed | Phase L |

**Always:** `npx tsc --noEmit` clean, Sanad suites green, deploy green, and rules/indexes deployed by hand when changed (CI path-ignores them).
**Proposal (owner OK needed):** a CI step running `tsc` + `npm test -- sanad-` before the deploy step.

---

## 4. Phases

Status: ✅ done · 🟡 in progress · ⬜ not started · ⏸ waiting on owner. Sizes: S ≤ 1 day, M 2–3, L 4–6 (engineering days, human-equivalent).

### Phase A — Foundations ✅

Decision log; docs moved; runtime switches; emulator; job schema; LLM boundary; parser; verification; fingerprint. Commits 682e2d6, f3d6fc7. **Carried forward from review:** runtime check at transport time (E4, K1); parser suites relabelled L4a (F21).

### Phase B — Supply: intake + measurement (R1) · M+M

- B1 `sanad.jobs.review` capability + "Sanad moderator" preset.
- B0 **Public-post provider path + spend guard** (reviews R7, H3).
  - Parsing and screenshot OCR make **one direct Gemini call** per post, with SDK retries off. Sanad does not use the dashboard's ladder, because it walks many keys and models, and each attempt may be billed once billing is on (DECISIONS #1).
  - The spend guard (D3) is built here and wraps every call, so Phase B already charges against the 30 USD cap.
  - Cap reached, or no answer → the moderator types the fields by hand.
  - The L0 test guard is built here, before the first live provider request.
- B2 Intake API: text or screenshot → parse → verify → duplicate candidates. Links stored, never fetched. Screenshot OCR runs through the B0 path only. Adds the code-only email de-obfuscation (S4), with tests for `hr [at] x [dot] com` and Arabic-script variants. Emails: **tokenise, then validate the whole token** (done in code: `scanEmails` / `parseMailbox` in `verify.ts`, after reviews R1, V1 and round 6 broke a find-anywhere regex eight ways). The text is split only at characters that can never be inside an unquoted mailbox. Only edge invisibles, trailing sentence punctuation and matched wrapper pairs are peeled. The token must then be a strict ASCII mailbox from its first to its last character. No NFKC and no removal of interior characters. Anything address-like that fails is flagged `malformed_email`, yields nothing, and blocks auto-fill. The recipient is always the post's own token (local part as written), never the model's spelling. 27 attack inputs are regression tests. The same validation runs at intake and at dispatch.
- B3 Moderator screen: editable fields; badges (duplicate, verbatim, MX, fee, scam); pick the apply email when there are several; approve/reject with a mandatory reason.
- B4 **Canonical vacancy:** duplicate *candidates* = same fingerprint **or** same apply inbox within 30 days, shown side by side to the moderator.
  - **Never merged automatically.** Big employers use one inbox for many roles, so different roles that share an inbox stay separate vacancies. They still share the 10-per-inbox-per-7-days cap.
  - The moderator merges true aliases (for example Arabic and English copies of one post), and every cap counts the vacancy, not the post.
- B5 **Dates:** a real calendar date or null, with provenance:
  - `stated`: written in the post;
  - `source`: the post time Facebook, LinkedIn or Telegram shows, confirmed by the moderator;
  - `capture`: when we entered it.

  Only `stated` and `source` count toward freshness. Freshness counts working hours only: Friday, Saturday and public holidays (a config list) don't age a post (DECISIONS #21). A date with no time counts from 00:00 Cairo of that day (the older reading). Maximum age is 10 calendar days. Tests cover weekend and holiday boundaries.
- B6 **Supply report** computed from `sanad_jobs` over the last 10 days (bounded query or a daily rollup that rebuilds, never increment-only). Shows < 72 h, < 10 days, by track/city/discipline/seniority, plus unapprovals and merges.
- **Tests:** L1 field rules, date validation (impossible/future dates); L2 approval, merge, unapprove under concurrency; rules deny browsers; L4a ≥ 15 anonymised posts.
- **Demo:** a moderator enters 5 posts incl. a bilingual duplicate and a fee request.
- **Exit gate:** 5 working days of moderator entry → supply report. **Seat rule:** for N seats in one track/city, need ≥ N distinct fresh matching vacancies per working day (each subscriber needs 3/day; each vacancy serves ≤ 3), checked against real staff/sample profiles after all caps (F17). The 30-applications/month guarantee is reported separately (needs ≈ 10·N vacancies/month).

### Phase C — Gmail + Google verification (R4) · L

Staff-only preparation may run in parallel with B (F27).

- C1 Token crypto: AES-256-GCM, `SANAD_TOKEN_KEY`, key id stored with each ciphertext.
- C2 OAuth: the landing page detects embedded in-app browsers (Facebook, Instagram, Messenger, TikTok and other WebViews that Google blocks with `disallowed_useragent`). It shows "copy the link and open it in Chrome" on Android, or "open it in Safari" on iOS. System browsers are not blocked. Real-device check: Android and iOS, with the link opened from WhatsApp and from Facebook. Scopes: exactly `gmail.send` + `openid` + `email` (DECISIONS #22). `gmail.send` alone can't tell us the customer's address (`users.getProfile` needs a read scope); the identity scopes are non-sensitive. Gmail fills `From` with the account's own address. Always `access_type=offline`, `prompt=consent`; PKCE; `state` single-use, expiring, bound to the onboarding session and the PKCE verifier; callback rejects any other scope set; revoke calls Google and deletes the token.
- C3 Sender library: MIME + PDF, subject per post. `sending` is written with a fencing token before the call, and message/thread ids after it. **A `sending` attempt that is ambiguous, or abandoned because its lease expired → `needs_review`, never retried automatically.** SDK auto-retry is off. `invalid_grant` → disconnected.
- C4 `sanad.cveeez.net`: Caddy site block + TLS, exact OAuth redirect URIs (prod + dev project).
- C5 Verification pack: privacy policy (send-only), scope justification, demo-video script, homepage checklist, DNS + Search Console steps for the owner. **Submission waits for a real staff end-to-end send (D2)**, so the video shows the product's real use of the scope.
- **Tests:** L1 crypto tamper, no token or PII in logs (planted values); L3 fake OAuth (wrong scopes, state replay, CSRF, cross-customer state) and fake Gmail (accept then process death, success write fails, lease expiry with overlapping workers → exactly one send, rest `needs_review`).
- **Exit gate:** a staff account connects on a phone and sends one email to a staff inbox (L5); the verification pack is ready.

### Phase D — Customer-data foundations · M (before any customer data is processed)

- D1 Private storage for Sanad (CVs, voice, tailored PDFs): public access off, served only through authorised expiring links; never the gateway's public upload path.
- D2 Allowlisted AI adapters (S6) for text, image/PDF and audio:
  - **Audio:** Groq Whisper (DECISIONS #17). It reuses the existing Groq call, **without** that file's Gemini fallback until Gemini billing is confirmed. The owner turns on Zero Data Retention in the Groq console.
  - **Text and image:** Anthropic first, then paid Gemini.
  - Sanad never calls `src/ai/gateway.ts`, `runStructuredWithFallback` or `cv-import-from-file.ts`.
  - Verify each account's tier and each model's modalities.
  - The provider gate's `tier` field in `src/lib/sanad/llm/types.ts` changes to mean "may train on inputs".
- D3 Spend guard (built in B0; Phase D extends it to audio and image billing), one Firestore counter per month:
  - before each provider attempt, atomically reserve an upper bound for **every billable unit**: the whole input, bounded output and reasoning, image/PDF charges, and audio duration or the provider's minimum charge;
  - **SDK auto-retries are disabled** (the Groq SDK retries twice by default); every explicit retry or fallback reserves again;
  - unknown bounds or an expired tariff fail closed;
  - after the attempt, settle once per attempt using reported usage; an ambiguous attempt keeps its reservation;
  - hard stop at the cap, with alerts at 50% and 80%;
  - record the tariff version;
  - set provider-console limits as a second layer where the provider has one.
- D4 Authorization matrix: every Sanad route listed with its guard (capability, signed token, HMAC). MCP: `sanad_*` read-only, `sanad_oauth` hard-blocked on both servers.
- D5 Redaction: provider errors and logs scrubbed (planted secrets/PII tests).
- D6 L0 test guard + import-boundary test.
- **Tests:** zero requests to free providers on primary failure; anonymous storage access denied; concurrent spend exhaustion; cross-customer access refused.

### Phase E — WhatsApp channel + infrastructure (R2 transport) · L ⏸ needs 38 re-linked

- E1 `createWahaClient({baseUrl, apiKey})`; existing exports unchanged (snapshot tests).
- E2 Sanad WAHA container: GOWS, `--memory 768m`, own key + HMAC, own volumes. A private Docker network `sanad-net` is attached to both app slots in `deploy/vps/docker-compose.yml` and kept by `rollout.sh`. No public port; own guard script. The owner runs the host commands.
- E3 `/api/sanad/wa/webhook` (own HMAC; inbound message ids consumed once); the sales webhook drops Sanad sessions. The Sanad session subscribes to **`message.ack`** (the sales session config omits it). Delivery acks are matched by session, recipient and message id; HTTP acceptance is not delivery. Tests: duplicate, delayed, wrong-session and missing acks.
- E4 Outbox + dispatcher: idempotency key; ≤ 2 proactive/customer/Cairo day; random gaps; wording variants; per-session slot; Firestore lease + fencing. **Immediately before each transport call, an uncached check of runtime switches, customer kill, opt-in, consent and status.** Ambiguous WhatsApp acceptance → no auto-resend. Leases last ≤ 90 s with a heartbeat. On SIGTERM a worker takes no new work. An in-flight send is never released: it ends as sent or `needs_review`. **Clarification and eligibility questions are never standalone proactive messages** (review H6): they ride in the 09:00 digest, or go as a reply right after an inbound customer message, so they never use up the 2-per-day allowance.
- E5 Opt-in: per-client single-use, expiring, high-entropy codes bound to the client; capacity assignment ≤ 150; **STOP/resume** commands cancel pending work; the one redirect reply to non-subscribers, deduplicated through `sanad_redirects {addressHash, at}` (no message content kept).
- E6 Failover: health events, independent admin alert, atomic move of customers + pending outbox to the backup (caps and idempotency kept), capacity check. Drill: simulated primary ban, then backup failure.
  - **Every fallback destination is verified, never just typed in.**
    - WhatsApp: F3 sends a `wa.me/<backup>?text=VERIFY-<single-use token>` link. Receiving that message from the customer's own WhatsApp proves control, binds the destination and opens the chat. A same-account LID/phone mapping also counts.
    - If the backup number isn't live yet, WhatsApp failover is marked unconfigured for that customer.
    - Email: only the address Google returns for the connected account (`email` scope, C2).
  - Dispatch checks opt-in for the **actual destination and channel**. An unverified destination → hold and alert staff.
- E7 **99 cutover.**
  - **Precondition:** 38 has stayed WORKING and carried real sales traffic for **48 hours**.
  - **Order (review R2):**
    1. Deploy and verify the sales exclusions for 99: every sales send/heal/history-import/session path (`waha/send` derives the session from the conversation; `gateway-history-sync` reads all sessions).
    2. Freeze 99's sales queues (campaigns, follow-ups, scheduled), and drain already-authorised sales sends and deferred webhook work (AI drafts, media).
    3. Stop the sales WEBJS session for 99 and **log it out**. WhatsApp allows several linked devices, so pairing GOWS would **not** unlink it on its own.
    4. Pair 99 in the Sanad GOWS container by **QR scan from the phone that holds 99**. GOWS can't read the WEBJS session folder.
    5. Verify that the sales webhook receives nothing from 99, and that Sanad routing works.
  - Keep 99's conversation history readable, and decide the operator response for old threads.
  - **Rollback:** stop and drain Sanad first; only then remove the sales exclusions.
- E8 **Memory gate (S5):** measure with the final topology (38, 63, 99-in-Sanad, backup) during a deploy and concurrent staff + Sanad PDF rendering; record host/app/container peaks, swap, restarts, sales send latency vs a baseline taken before. Sanad rendering concurrency = 1; under pressure Sanad pauses first.
- **Live unknowns to verify:** GOWS footprint; GOWS Lids API resolving `@lid` → phone (changelog 2026.8.1). **No polls in the pilot:** every question is a numbered text reply, which the brief allows. WAHA has open poll bugs (e.g. issue #2363).
- **Tests:** L1 opt-in refusal, 3rd proactive refused, STOP racing dispatch; L2 two dispatchers + both blue/green slots → one send; L3 fake WAHA (signature, wrong key 401, sales webhook never saves Sanad sessions).

### Phase F — Onboarding (R2 content) · M

- F1 CV (PDF, photo, voice) → profile + facts `{id, type, valueAr, valueEn, source}` through the D2 adapters. Most posts want an English CV, while many customers describe themselves in Arabic, so each fact gets both forms at extraction. **The confirmed source-language claim is the truth; `valueEn` is only a proposed rendering.** It is checked in the first-3-CV review, and after that every English claim is still checked against its confirmed source claim (I3).
- F2 Confirmation card «1 صح / 2 عدّل»; a fact counts only once the customer confirms it.
- F3 Questions: residency, military status, notice, salary floor, excluded companies; current employer auto-excluded. **Backup number:** a `wa.me` verify link (E6) instead of a typed phone number.
- F4 Consent: inbound message id + reply text + immutable consent-text record `{version, textSha256}` + time. Gmail connect refused before consent.
- F5 Eligibility facts are `known` / `unknown`; unknown required facts trigger a question (Phase H blocks allocation until answered).
- **Tests:** L1 reply parsing (Arabic-Indic digits, «صح», voice transcript); L4a synthetic CVs; L3 flow from opt-in to consent on fake WAHA. **Exit:** a staff member onboards in < 5 min (dry run).

### Phase G — Activation + plans · S–M (DECISIONS #3)

- G1 Moderator "Activate Sanad" (plan 990 or 750) after confirming the Kashier payment by hand → single-use code + handover message; audited.
- G2 Plans as config; seat reservation per track/city with a waitlist; expiry, renewal, extensions.
- G3 Guarantee 1 (30 applications) auto-extends; guarantee 2 (15 approved sends, no interview) flagged for ops with a one-click grant.
- G4 Free preview (Day-0 jobs) separated from the paid sending entitlement.
- **Tests:** duplicate activation, expiry/renewal races, seat over-booking (L2).

### Phase H — Match + allocate (R5) · M–L

- H1 Hard requirements → pass / fail / unknown. Unknown blocks allocation and triggers a question. A confidential employer needs moderator resolution before the current-employer exclusion can pass.
- H2 Score 0–100 with plain reasons. The minimum threshold is set after Phase B from the score distribution (delegated, DECISIONS #18).
- H3 **Batch allocation per vacancy:** eligibility snapshot → descending score → deterministic tie-break → reserve top ≤ 3 (F16).
- H4 **Reservation ledger** keyed by application id. States: reserved → authorised-at-send → consumed / released. Every send is authorised atomically against the Cairo-day, rolling-7-day HR inbox, vacancy and 60-day re-apply limits. Release rules for cancel, definite failure, and `needs_review` (an ambiguous send keeps its slot). **Digest reservations expire** (review H4): if the digest has no delivered ack by 13:00 Cairo, its autopilot reservations are released; any digest item still unapproved at the end of the working day is released too. A late «1 3» after release gets a clarifying reply (J1), never a send.
- H5 **Day-0 preview (R3), moved here from J.**
  - Within 5 minutes **of CV receipt**: 3 matching vacancies with reasons and contacts hidden. If there are none, an honest "none this week" message; if information is missing, it says which.
  - A **read-only ranking path**: it never calls H3's reservation and uses no allocation slot.
  - Extracted facts are provisional. Unknown eligibility is shown as unknown, never treated as passed.
  - Opt-in, provider and spend safeguards still apply. It needs B, F, H1 and H2; no Gmail and no tailoring.
- **Tests:** L1 one negative test per guardrail; L2 allocation + dispatch racing, deferred sends, midnight rollover, duplicate reservations; shuffled input selects the highest scores.

### Phase I — Tailor + validate + PDF (R6) · L (highest product risk)

- I1 Tailoring prefers **selecting and reordering confirmed clauses**; new paraphrase or translation is allowed only if the validator can trace every claim, otherwise it goes to moderator review.
- I2 Email ≤ 120 words, the post's language, its subject instruction and requested fields; the unknown-answer question goes to the customer.
- I3 **Claim-level validator** on the final email text and the final PDF text: employer–role–date relationships, quantities, qualifiers, skills. Each claim maps to confirmed fact ids. Artifact hashes and fact versions stored; any edit invalidates validation and approval. An English claim passes only if it matches its **confirmed source-language claim** and that claim's relationships; otherwise the translation goes to bilingual review. A translation edit invalidates dependent validation and approval.
- I4 PDF gate: the **normalised** extracted text (whitespace, line breaks, bullet glyphs and Arabic presentation forms normalised) must contain every approved claim and section, with nothing added or missing; exact string equality is not used (review H5); Arabic shaping and clipping checked by rendering fixtures; page rule 1 page ≤ 5 years, max 2; readable minimum font size; a non-empty text layer alone never passes. The font check method is spiked first.
- I5 Model evals (L4b): parser field accuracy ≥ 95% on critical fields (role, city; apply email = 100%); validator **0 misses** on ≥ 50 planted cases; **false-block rate ≤ 10%** on 30 Arabic-profile / English-post pairs (a higher rate floods the review queue).
- **Exit gate:** the owner reads 10 tailored pairs from staff profiles and finds no invented claim.

### Phase J — Daily loop (R7, R8, R3, R9) · L

- J1 Digest 09:00 Cairo with an immutable numbered mapping to application versions. «1 3» / «كله» bind to that digest only; stale or ambiguous replies get a clarifying question; inbound ids consumed once; each manual approval counted once.
- J2 Autopilot after 5 distinct approvals, score ≥ 80. The 2-hour cancel window starts at a **verified delivered or read ack** for the digest (E3), not at HTTP acceptance. No ack → autopilot holds.
- J3 Sender: working hours + gaps + ≤ 5/day through the ledger (H4) and the crash-safe Gmail path (C3).
- J4 Bounce: «الإيميل رجع» on a sent application → one accepted report suppresses that inbox globally and cancels its queued applications; MX + suppression re-checked before every send.
- J5 Evening summary 19:00. Thursday report + «حد كلمك؟» as a numbered text question. Outcome reports stored with company/role, the matched application when one is found (O4), and employment status.
- J6 (Day-0 moved to H5.)
- J7 Status page: signed, expiring, rotatable link; no PII in the URL. In the pilot (owner chose full scope, DECISIONS #18).
- **Tests:** L1 grammar, DST, thresholds; L2 cancel-vs-dispatch race, content edit after approval; L3 simulated week on fakes with an injected clock.

### Phase K — Admin + safety (R10, G12, G15) · M

- K1 Global + per-customer kill: checked uncached before each transport call; stop latency defined (≤ 1 dispatch cycle); in-flight requests finish or go to `needs_review`. Tested across both slots.
- K2 Metrics page with §1 goals, unknowns shown separately.
- K3 Review operations: reviewers **آيات (primary) and آية (backup)**, 10:00–18:00 Cairo on working days (DECISIONS #19); first 3 CVs and the 5% sample are held until approved; no reviewer on duty → those sends pause.
- K4 Deletion: inventory of every location (Firestore, private storage, WAHA media, logs, backups); «امسح بياناتي» → soft delete → purge after **30 days** (DECISIONS #20); Gmail revoked; only hashed proof kept. The confirmation message says plainly that emails already sent stay in the customer's own Gmail Sent folder, because send-only access can't delete them.
- K5 Acceptance matrix R1–R10 × G1–G16 × S1–S9, each row linked to its test. It also lists every accepted review finding (`docs/sanad/reviews/`, §10.1) with the test that proves it.
- **Exit gate:** the matrix passes.

### Phase L — Dogfood · 5 working days

Staff only (allowlist enforced at every entry and send boundary); all email recipients replaced by a test inbox (fail-closed). Drills: kill switch, STOP, revoke, deletion, primary ban/failover, crash during send, spend cap hit. **Exit:** zero breaches of S1–S9; the owner approves removing the redirect.

### Phase M — Pilot

Past engineer/accountant buyers invited one by one (no bulk). Seats per track/city from the Phase B seat rule. Daily S1–S9 review; kill criteria from brief §12. More than ~80 lifetime Gmail users needs Google verification done.

---

## 5. Critical path and sizes

| Phase | Size | Needs before start | Owner/outside dependency |
|---|---|---|---|
| B | M+M | A | Moderators named |
| C | L | A (staff-only, parallel with B) | GCP projects, DNS, Search Console (video and submission later, D2) |
| D | M | A | Paid-tier status of accounts |
| E | L | D | 38 re-linked, container commands, 99 move, backup number |
| F | M | D, E | — |
| G | S–M | F | — |
| H | M–L (incl. Day-0) | B data, F | — |
| I | L | D, H | Anthropic key funded (evals) |
| J | L | C, E, H, I | Owner records the verification video and submits |
| K | M | J | — (reviewers and purge delay decided) |
| L | 5 days | K | Staff volunteers |
| M | — | L, seat rule | Legal filing in progress (S8) |

**Rough total: ≈ 40–48 engineering days before dogfood.** Dates are re-forecast after Phase B from measured velocity. Pilot dates are conditional on supply, provider evals, legal filing and infrastructure readiness.

---

## 6. Dependencies on the owner and outside parties

| Item | Blocks |
|---|---|
| Re-link 38 («إعادة ربط»), delete 501 | E7 (99 move) |
| Sanad WAHA container commands | E live |
| Backup number | E6 exit |
| GCP projects, DNS `sanad.cveeez.net`, Search Console | C exit |
| Demo video + verification submission | During J (D2) |
| Google verification (third-party estimates 2–6 weeks; no official timeline) | > 100 lifetime Gmail users |
| Anthropic key funded | I5 evals, live F/I |
| Groq Zero Data Retention switched on (console) | F voice notes |
| Gemini billing confirmed | Paid Gemini fallback |
| Moderators for intake (reviewers decided: آيات, آية) | B |
| The phone that holds 99, for the QR scan | E7 |
| **PDPL** | S8 |

**PDPL (to verify with counsel):** per law-firm summaries, Egypt's Law 151/2020 became fully enforceable around 1 Nov 2026, after the executive regulations (Decree 816/2025) and a one-year grace period. Controllers need a PDPC licence, and transfers of personal data outside Egypt need a separate licence/permit plus the data subject's explicit consent. Sources: A&O Shearman; Shehata & Partners. Processing locations to record: Firestore `nam5` (US multi-region, per earlier read-cost work; confirm in the console), R2, the LLM providers. Owner decision: the pilot may start while filing is in progress.

---

## 7. Questions for the owner

Asked in chat; answers go to `DECISIONS.md`.

All goal questions are answered (DECISIONS #13–#23). None open.

---

## 8. Risks

| Risk | Phase | Mitigation |
|---|---|---|
| Supply too low, esp. accountants (Telegram ≈ 0.3/day) | B | Measure all sources; seats from the seat rule; start with the track that passes |
| Validator misses a recombined claim | I | Claim-level validation, selection over paraphrase, evals, human review |
| Sales WAHA harmed by Sanad | E | Separate network/container, memory gate under deploy, Sanad pauses first |
| 99 still used by sales paths after the move (WhatsApp keeps both linked devices) | E7 | Explicit logout of the sales session + a "no inbound from 99" check, then freeze, exclusion, rollback |
| Duplicate send after a crash | C3, E4 | Fencing + `needs_review`, never auto-retry an ambiguous send |
| Google verification slow | C | Submit early; pilot under 100 users |
| Customer data reaches a free tier through reused flows | D2 | Sanad-only adapters; zero-request test |
| LLM cost overrun | D3 | Reservation before each attempt, hard stop at 30 USD |
| Legal | M | Owner filing; counsel |

---

## 9. Open items not yet decided

- Minimum match score (H2).
- Parser accuracy threshold (I5, proposed 95%).
- CI test step before deploy (proposal).

---

## 10. Review log

| Round | Reviewer | Verdict | Findings (C/M/m) | Accepted | Rejected or adjusted | Result |
|---|---|---|---|---|---|---|
| 1 | Codex gpt-6.1-sol, xhigh | major-rework | 30 (5/24/1) | 28 in full | F26: already a pending owner question; reworded so any scope cut needs an explicit decision. F30: sources and a counsel check added; facts kept as "to verify". | v0.2 |
| 2 | Gemini 3.8 Flash, high | needs-changes | 18 (4/9/5) + 5 cuts | G1, G2, G5–G9, G11–G18 and cut 5 (no polls). G4 accepted with a correction: pairing GOWS does **not** unlink the WEBJS session (WhatsApp allows several linked devices), so the sales session is logged out explicitly. G11: submission moved later; the pilot runs unverified under the cap. G13: code-only transform, not moderator typing. | G3: already candidates-only, clarified. G10: leases kept with TTL and SIGTERM rules, but in-flight sends are never released. Cuts 1, 2, 4 contradict owner decisions (full scope; Haiku). Cut 3: provider consoles don't hard-stop everywhere, so a simpler counter stays. | v0.3 |
| 3 | Codex gpt-6.1-sol, xhigh | needs-changes; not ready for Phase B | 11 (0/6/5) | All 11. R1 was a real code defect, fixed in `verify.ts` with tests. R4 reverted the working-day freshness from round 2: it changed the brief's promise without an owner decision, so it is now an owner question, and Phase B reports both views. | — | v0.4 |
| 4 | Gemini 3.8 Flash, high | needs-changes; **ready for Phase B: yes** | 7 (1/4/2) + R7, R11 not fully fixed | H1 (as an owner question: identity scope), H2, H3 + R7 (spend guard moved into B0; B0 now makes one direct call instead of using the ladder), H4, H5, H6. | H7/R11: original texts already preserved in `reviews/`; per-finding test links belong in K5, where the tests exist, rather than in a 60-row table now. | v0.5 |
| 5 | Codex gpt-6.1-sol, xhigh (final pass) | needs-changes; 1 new major | 1 (0/1/0) | V1: a second email-salvage defect (`hr@example.com..evil.org`), fixed in `verify.ts` with regression tests. All six other round-4 changes judged OK. | — | v0.5 |
| 6 | Codex, high (narrow: email extractor) | 8 new majors | 8 (0/8/3) | All. The regex approach was replaced by tokenise-then-validate; local-part case is kept; every attack input is a test. | — | v0.5 |
| 7–9 | Codex, high (narrow: email extractor) | 4, 5, 5 majors, each rarer | 14 | All: RFC specials-only splitting, explicit spaces (not JS `\s`), quote-before-@ blocks the whole post, openers peeled only at the start and closers only at the end, auto-fill needs exactly one `@` in the post. 48 regression cases. | Round 8 first run was refused by OpenAI's cyber filter; re-asked as a correctness review. **Owner closed this review on 2026-11-21 (DECISIONS #23).** | **v1.0** |

### 10.1 Traceability

The full text of every review and its prompt is kept in `docs/sanad/reviews/` (`r1-codex.md`, `r2-gemini.md`, `r3-codex.md`). Finding ids map to plan sections:

| Ids | Resolved in |
|---|---|
| F1, F14, G14 | S6, D2, L0 / B0 |
| F2, G7, R8 | S1, F1, I1, I3, I5 |
| F3 | L0, L6, Phase L |
| F4, F16 | S2, H3, H4 |
| F5, G10 | C3, E4 |
| F6, R2, G4, G8 | E7 |
| F7, G17 | S3, E4, E5 |
| F8 | E4, K1 |
| F9 | D1 |
| F10 | C2, D4, E5 |
| F11 | Phase G |
| F12, R10 | E3, J1, J2 |
| F13 | J4 |
| F15, G3 | B4 |
| F17, R4, G5, G12 | O1, B5, B6 exit gate, pilot-size rule |
| F18 | B5, B6 |
| F19, G18, R3 | S7, D3 |
| F20, G1, G6, R5 | §1 preface, O1–O6 |
| F21 | L4a/L4b, I5 |
| F22 | I4 |
| F23 | S5, E8 |
| F24, G16 | C4, E2 |
| F25, R6 | E6 |
| F26 | Owner decision #18 (full scope) |
| F27 | §5 |
| F28 | K3, K5, Phase L |
| F29, G15 | F4, K4, D5 |
| F30 | §6 PDPL paragraph |
| G2, R9 | H5 |
| G9 | C2 |
| G11 | D2, C5 |
| G13, R1, V1 | S4, B2 |
| R7, H3 | B0, D3 |
| R11, H7 | this section + K5 |
| H1 | C2, E6, open question |
| H2 | E6, F3 |
| H4 | H4 (digest reservation expiry) |
| H5 | I4 |
| H6 | E4 |
