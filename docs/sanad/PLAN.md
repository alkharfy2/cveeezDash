# Sanad — delivery plan

**Status:** v1.2 · 2026-11-21 · **draft for owner approval.**

What changed since v1.0:
- **v1.1** applied owner decisions #24–#29:
  - automatic job sources;
  - the funnel right after supply;
  - no moderator job review;
  - apply kits;
  - an honest pitch.
- **v1.2** applies #30–#31: **Sanad runs inside the dashboard's existing WhatsApp, on number 99**, with the handoff in the same conversation. It also applies review round 10 (Codex W1–W15, Gemini X1–X12; see §10).

Phase letters are kept so review findings still map to them (§10.1). **The execution order is in §5.**

**Inputs:**
- `SANAD_BRIEF.md`: what to build.
- `AUDIT.md`: what exists.
- `DECISIONS.md`: owner decisions, which override the brief where they differ.

**Review loop:** Codex `gpt-6.1-sol` (xhigh) and Gemini 3.8 Flash (high) review in turn, and Claude reconciles. The loop runs until a round finds no new critical or major issue, and every round is logged in §10.

---

## 0. Evidence so far

**Supply sample 1 — public Telegram, 2026-11-20.**
- **Method:** the public previews (`t.me/s/…`) of 8 channels, read with no login.
- **What counts:** an accountant or engineer job in Cairo or Giza that takes applications by **email**.
- **Result:** about **5 engineers and 0.3 accountants per day.** Nearly all of it came from one channel, Engineering_Jobs19.

**Supply sample 2 — JSearch API, 2026-11-21.**
- **Method:** 32 of the 200 free monthly requests, spread over 15 queries with `country=eg` and `date_posted=week`.
- **Raw output:** 176 job ids. Results with the same normalised title and employer count as one vacancy.

| | Accounting | Engineering |
|---|---|---|
| Distinct vacancies in the week | 65 | 78 |
| Posted ≤ 72 h (calendar) | 37 | 39 |
| **With an apply email in the description** | **1 (≈ 2%)** | **9 (≈ 12%)**, ≈ 4 fresh after dedup |
| Main publishers | Trabajo, ACCA, Wuzzuf, BeBee, Tanqeeb, وظائف العرب | Wuzzuf (34), LinkedIn, Trabajo, BeBee |

**Quirks in the JSearch data:**
- The posted date is only a relative Arabic label («قبل يومين», «قبل ١٠ ساعات»).
- `job_country` and `job_city` are usually empty. The location is Arabic free text.
- The same vacancy comes back from several publishers.
- Wuzzuf and Tanqeeb jobs already arrive through JSearch.

**What it means:**
- There is enough supply for the free preview and for apply kits: about 12 fresh vacancies per track per working day in Greater Cairo, and the sample is only a lower bound.
- Email-apply jobs are rare: about 1–2 a day for engineers, close to none for accountants.
- The pitch therefore never overpromises (DECISIONS #29), and the guarantee question is open (§7).

---

## 1. Goals

Every goal names its owner, cohort, clock, denominator and data source.

For O2 and O3, "unknown" outcomes are reported separately and never counted as success or failure.

**O4 is the exception:** an email send with no reported outcome by the cohort's day-14 cutoff counts as no response, which is what the brief's kill criterion intends.

### 1.1 Pilot outcome goals

| ID | Goal | Target | Denominator · clock | Source | Owner |
|---|---|---|---|---|---|
| O1 | Fresh matching supply | **≥ 3 eligible, matching jobs per subscriber per working day**, email-apply or apply kit (DECISIONS #25, #29).<br>Each is posted < 72 hours ago, **counting working days only** (DECISIONS #21).<br>Email-apply jobs are reported separately. | Active subscribers that day · Cairo working day | Allocation report (Phase H) | Owner (weekly review) |
| O2 | Interviews | ≥ 40% get a call or an interview invite | Subscribers who reached day 30 · from activation | Outcome reports (poll + customer messages, deduplicated) | Owner |
| O3 | Renewal | ≥ 30% renew | Subscribers at day 30 not reported hired · day 30 | Payments + activation records | Owner |
| O4 | Early signal | **Email:** ≥ 4% of email sends lead to a reported call or reply. This rate alone governs the autopilot stop.<br>**Kits:** their response rate is reported separately (review W9, X11). | Per activation cohort at its day-14 cutoff: all email sends through the cutoff.<br>No report counts as no response.<br>A send whose attribution is unresolved stays out of the numerator.<br>A cohort with < 20 email sends by day 14 is reviewed by the owner instead of auto-stopped. | Outcome reports. The customer names the company or role.<br>Reports are matched to that customer's sends **and kits** of the last 30 days, and a moderator resolves ties. | Owner (weekly review) |
| O5 | Revenue per new conversation | 16 → 30 EGP | New conversations in the ad cohort · 30-day window | Existing sales reports | Owner — post-pilot (DECISIONS #18) |
| O6 | Unit cost | ≤ 250 EGP per subscriber per month, **including free previews that didn't convert** | Active subscribers · monthly projection from weekly actuals | Token ledger, search-request ledger, moderator-minute log | Owner (weekly review) |
| O7 | Funnel | Reported only, with no pilot target. Each step is timed on its own clock:<br>• consent → CV received;<br>• CV received → profile card;<br>• card confirmed → preview (**target ≤ 5 min**);<br>• preview → «اشترك»;<br>• «اشترك» → paid;<br>• share of new 99 conversations routed to the CV flow. | Numbers that started the funnel · per week | Funnel events (F10) | Owner |

**Pilot size and decisive metric** (the owner delegated these to Claude, DECISIONS #18):
- Seats per track come from the Phase B seat rule.
- Decisive metric: O2 ≥ 40% at day 30.
- Early stop: an email O4 < 4% at day 14 turns autopilot off and triggers a CV and targeting review (brief §12).

### 1.2 Safety goals (hard; any breach pauses Sanad)

| ID | Goal | Enforced by | Proven by |
|---|---|---|---|
| S1 | Zero invented claims reach an employer, by email or in a kit | Claim-level validator on the final email, PDF and kit text (Phase I) | Red-team suite, model evals, first-3-CV review, 5% audit |
| S2 | Zero cap breaches (G3–G9) | One reservation ledger authorises every send and every kit (Phase H), keyed by canonical vacancy plus an employer-and-title backstop (B5) | Emulator races including allocation and dispatch, merges, midnight rollover |
| S3 | No proactive message without an active opt-in | Funnel messages are only replies to the customer's own inbound messages. Digests and summaries go only to paid subscribers who consented (F7). The opt-in is checked immediately before every transport call. | Tests, including STOP racing dispatch |
| S4 | No email to an address that isn't verbatim in the post | The parser's complete recipient decision (B4), after a **fixed, code-only de-obfuscation**, re-checked at send. Nobody types an address. | Tests (extraction done; de-obfuscation in B4) + send-time test |
| **S5** | **Sanad never degrades sales on 99** (DECISIONS #30) | **Sending limits:**<br>• Sanad claims from the shared per-number counter (`claimNumberSendSlot`) under its own sub-cap;<br>• it pauses on that number's failure halt.<br>**Conversation rules:**<br>• Sanad owns only new conversations or ones handed to it (E1);<br>• a CV request is handed off at once (E3).<br>**Memory:** the host keeps ≥ 0.5 GB available at peak (DECISIONS #13), with PDF rendering concurrency 1. | The 99 week (E7): CV sales and response times on 99 against a 4-week baseline, zero failure halts caused by Sanad, the memory peak during a deploy |
| S6 | Customer data only reaches providers that contractually don't train on it: Anthropic, **paid** Gemini, Groq for audio (DECISIONS #17) | Sanad-only adapters on an allowlist. **The sales AI draft and heat classification skip Sanad-owned conversations (E2).** | Tests: zero requests to Zen, NVIDIA or free-tier Gemini on a primary failure; a Sanad-owned conversation produces no sales-AI or classification call; import-boundary test |
| S7 | LLM spend ≤ **30 USD/month** (DECISIONS #14). Job-search spend ≤ its own cap (§6). **The free funnel has its own sub-budget inside both caps (X2, W10).** | The worst-case cost is reserved before every provider or search attempt. Alerts at 50% and 80%. When the sub-budget is exhausted, Sanad sends a canned message and makes no provider call. | Concurrent-exhaustion test (free and paid), weekly spend report |
| S8 | Legal | The owner files the PDPL licence and the cross-border permit. The pilot may start while filing is in progress (DECISIONS #15). **Explicit consent comes before any AI processing (F1).** | Owner confirms filing; consent records |
| S9 | No commit can switch Sanad on | Off and dry by default; real sends need four conditions; test-environment guard. **The 99 routing is off unless the session is on `SANAD_GATEWAY_SESSIONS`.** | Tests (done) + guard test |
| S10 | Job-search requests carry no personal data | Every provider parameter is generated from canonical `roleId`, `cityId` and window ids. No customer string or identifier passes through. | L1 query builder; L3 fake JSearch records every query |
| S11 | No job reaches a customer's Gmail without passing the automatic checks **and showing recruitment authority** (DECISIONS #27; W2, X3) | B6 checks are re-run at send. Auto-send needs the apply domain to match the employer's own domain, or a recognised recruiter. Anything else needs per-job customer approval with the doubt stated. | L1 negative test per check; L3 send-time re-check |
| **S12** | **CVs and voice notes in Sanad-owned conversations are never stored at a public URL** (X9) | Media for Sanad-owned conversations goes to D1 private storage, never to the gateway's public R2 path. The WAHA media lifetime is set short. | L3 webhook test; storage audit |

### 1.3 Delivery goals

| ID | Goal | Target |
|---|---|---|
| D1 | Automatic job feed running (dry), with a supply report | End of Phase B |
| D2 | Google verification submitted | When a staff end-to-end send works (during Phase J). The pilot runs unverified, under the 100-user lifetime cap. |
| D3 | Dogfood passes all of S1–S12 | End of Phase L |
| D4 | First real pilot customer | After the full scope passes dogfood (DECISIONS #18). Re-forecast after Phase B. |
| D5 | Brief §18 holds for the pilot cohort for 7 days | Phase M exit |
| D6 | The owner tries the whole funnel in the simulator with a real CV | End of Phase F |
| D7 | The 99 week reviewed by the owner (E7) | Before Phase M |

### 1.4 Non-goals

As brief §3, changed by DECISIONS #24–#31.

**In scope:**
- **sources:** JSearch, SerpApi (backup), public Telegram, customer forwards (after D), Apify (B8);
- apply kits;
- **Sanad on gateway number 99.**

**Out:**
- the official 011 line;
- other gateway numbers, until an owner decision after the 99 week;
- the LinkedIn Job Search API, and any LinkedIn or Facebook scraping or automation;
- automatic submission on job boards;
- automatic payment activation;
- the CVeeez jobs-site feed.

---

## 2. Principles

1. **Risk first.** Supply is measured before anything customer-facing ships, and the validator is built and red-teamed before any real send.
2. **Inert by default.** Every commit lands on `main` and deploys (DECISIONS #5).
   - Sanad does nothing unless it is enabled **and** 99 is on its session allowlist.
   - Real sends need four conditions.
   - A test-environment guard blocks real endpoints.
3. **Fakes before live services.** Live services connect in this order: JSearch → Google projects → Anthropic key (last, DECISIONS #8).
4. **One conversation engine, two transports:** first a staff-only simulator, then gateway 99 (Phase E). Sales keeps working on 99 throughout.
5. **Gates.** Each phase ends with a demo, test results and the owner's go.
6. **One authority per rule:**
   - one reservation ledger for caps;
   - one pre-transport check;
   - one provider gate;
   - one budget ledger per paid API;
   - **one shared per-number send counter**.
7. **Small steps.** Tasks ≤ 1 day, each with its own commit and its own tests.

---

## 3. Test strategy

| Level | What | Notes |
|---|---|---|
| L0 Guard | Test runs refuse non-loopback service URLs (JSearch, SerpApi, Apify, Telegram and WAHA included) and production credentials. An import-boundary test fails if any file in `src/lib/sanad/**` imports a dashboard AI ladder. | Built in B0 |
| L1 Unit | Parsers, Arabic relative dates, gazetteer, dedup and alias keys, flag-to-disposition table, caps arithmetic, reply grammar, ownership rules | Every commit |
| L2 Emulator | Transactions, ledgers, leases, races, rules for `sanad_*`. Includes Sanad + sales AI + campaigns claiming 99's counter at once. | `cd C:\cvz; npm run test:emu` |
| L3 Contract | Local fakes for JSearch, SerpApi, the WAHA webhook, Gmail/OAuth and the LLMs: request shape, signatures, quotas, retries, crash windows | Every integration commit |
| L4a Post-processing | Code that handles a model's answer, fed fixed answers. Spike and Telegram fixtures are included. **These prove handling, not model quality.** | Every commit |
| L4b Model evals | Funded providers on annotated posts, screenshots, PDFs and Egyptian-Arabic audio, with thresholds per field (I5) | When the key is funded, then on every prompt change |
| L5 Live smoke | One real call per integration, by staff, approved per run | Phase gates |
| L6 Dogfood | Staff only, with an enforced allowlist. Every email recipient is replaced by a test inbox, failing closed. | Phase L |

**Always:**
- `npx tsc --noEmit` is clean;
- Sanad suites are green;
- the deploy is green;
- rules and indexes are deployed by hand when they change.

**Proposal:** a CI step running `tsc` + `npm test -- sanad-` before the deploy.

---

## 4. Phases

**Status:** ✅ done · 🟡 in progress · ⬜ not started · ⏸ waiting on owner.
**Sizes:** S ≤ 1 day, M 2–3, L 4–6 engineering days.

### Phase A — Foundations ✅

**Done:**
- decision log, runtime switches, emulator;
- job schema, LLM boundary, parser, verification, fingerprint.

Commits 682e2d6, f3d6fc7, 9fb382e, 1b1f73c.

**Review W4 fixed in code:** a fee negation now cancels only the fee phrase it is attached to, inside the same clause. «بدون خبرة، لازم تدفع رسوم ملف» is flagged now, and 9 new cases were added.

### Phase B — Automatic job supply · L (DECISIONS #24, #27)

**Phase B accepts public-source posts and synthetic profile fixtures only** (W1). Customer forwards and real staff profiles wait for Phase D and F consent.

**B0 Provider path, spend guards and test guard**
- **Spend guard:** wraps every LLM call and search request, with one Firestore counter per month per API.
  - Before each attempt, atomically reserve an upper bound for every billable unit. For search, that is **every requested page** (W12).
  - SDK auto-retries are off, and every explicit retry or fallback reserves again.
  - Unknown bounds or an expired tariff fail closed.
  - After each attempt, settle once from reported usage. An ambiguous attempt keeps its reservation.
  - Hard stop at the cap, with alerts at 50% and 80%.
  - Record the tariff version.
  - **Sub-budgets:** the free funnel and the paid service each get their own share (S7), configurable. The pilot defaults are 10 USD of the 30 USD LLM cap and 30% of search requests for the free funnel.
- **Job-post parsing:** **one direct Gemini call** per post, made only for jobs about to be shown or applied to.
  - Parse results are cached by content hash + prompt version.
  - Cap reached or no answer: the job keeps only its code-extracted fields and is never auto-sent.
- **Test guard:** the L0 guard and the import-boundary test are built here.

**B1 Source registry `sanad_sources`**
- **Each record holds:** permitted uses (store, display, retention), cost unit, budget, attribution and a kill switch.
- **Sources:**
  - JSearch is primary.
  - SerpApi is backup. It sits behind the same interface and is contract-tested against a fake. Its trigger: JSearch quota exhausted, or 3 consecutive failed calls in a day. It has the same upstream as JSearch, so it is not diversification.
  - Telegram is on.
  - Forwards are after D.
  - Apify is B8.

**B2 JSearch connector**
- **Pinned before live use:** `GET /jsearch/search-v2` with the `x-api-key` header from env.
- **Billing:** each page of up to 10 results costs 1 request. The period runs from the subscription date (the free tier reset on 2026-12-20).
- **Parameters:** `country=eg`, `date_posted`, `num_pages`, all generated from canonical ids (S10).
- **Errors:** 429, quota exhausted and HTTP errors are recorded and never auto-retried.
- **Testing:** a local fake JSearch replays the recorded spike responses.

**B3 Shared pool + search cache**
- **Postings:** `sanad_postings` is unique on `(source, sourceJobId)`.
- **Searches:** `sanad_searches` is keyed by `(roleId, cityId, windowId)`.
  - Population uses an expiring, fenced lease, with explicit `complete`, `partial` and `failed` states.
  - A hit within the same Cairo working day reuses the result. This is the owner's request: the same search is never paid for twice.
  - A failed or partial entry is retried only by a new lease.
- **Daily refresh:** one search per `(roleId, cityId)` that has active subscribers or recent previews. There is no blind crawl.

**B4 Normalisation**
- **Dates** (W11, X7):
  - Store the original label and the **observation time**.
  - Derive the publication interval. For example, «قبل يومين» observed at T means between T − 3 days and T − 2 days.
  - **Freshness uses the oldest bound.** Working-day age skips Friday, Saturday and the configured holidays (DECISIONS #21).
  - Weeks, months and unparseable labels count as not fresh.
  - Cache reads never re-anchor a label.
  - A vacancy's date is the oldest among its postings, so a repost never resets the age. The maximum age is 10 calendar days.
- **Place** (W15, X8): a district gazetteer stores the **governorate** and the **metro area** separately.
  - Nasr City and Fifth Settlement → Cairo; 6 October and Sheikh Zayed → Giza.
  - Both governorates → `greater_cairo`.
  - Ambiguous or non-Egypt evidence yields `null`.
  - Fixtures cover overlapping names.
- **Apply channel** (W3):
  - **Email:** the parser's complete recipient decision (`scanEmails` plus parse flags: one valid address, no other `@`, nothing malformed, not truncated). Nothing downstream rebuilds it.
  - **Site:** needs a valid application URL from `apply_options`. A missing or ambiguous email alone never makes a site job.
  - **Links:** stored, **never fetched** by the server.

**B5 Canonical vacancy** (automatic; W5, X6)
- **Employer key:** the employer's website domain from JSearch (`employer_website`) when present, otherwise `normalizeCompany`. A bilingual alias table grows from observed pairs.
- **Merge rule:** postings merge on employer key + normalised role + governorate.
  - An inbox match never overrides conflicting known employers or cities.
  - **Ambiguous identity → the vacancy may be shown but not allocated.**
  - Merges consolidate reserved and consumed slots atomically.
  - Application fields come from one identified posting version. Conflicting contacts or requirements are never combined.
- **Backstop:** ≤ 3 Sanad customers per (employer key, normalised role) per 30 days, whatever the vacancy record says. The existing 30-day fingerprint window is replaced by this rule.

**B6 Automatic checks** (replace moderator approval, DECISIONS #27; S11)

Every parser flag has a written disposition:

| Flag / condition | Disposition |
|---|---|
| `fee_request`, `scam_signals` | Drop |
| `truncated`, `parse_failed` | No customer delivery until resolved |
| `email_not_verbatim`, `malformed_email`, `multiple_emails`, `other_at_signs` | No email channel. The job is a site job if it has a valid URL; otherwise drop. |
| Apply address on a **publisher or aggregator domain** (wuzzuf, tanqeeb, bebee, trabajo, linkedin, bayt, acca, …) or a **role address** (support@, abuse@, noreply@, billing@, help@) | No email channel (X3) |
| `info@` / `contact@`, a free-mail domain, a confidential employer, or **no recruitment authority** (the apply domain ≠ the employer domain and the recruiter is not known) | Customer approval per job, with the doubt stated. Never autopilot. |
| Stale (> 10 days) or no defensible date | Not shown as fresh; never auto-sent |

Checks run at intake and again at send. Every decision is logged with its reason, for the random audit (K3).

**B7 Telegram intake:** an allowlisted set of public channels, read through their `t.me/s/` previews, at most N fetches a day, no login. ≥ 15 anonymised posts become L4a fixtures.

**B8 Apify (Wuzzuf, Bayt, Tanqeeb)**
- Switched on only when the B9 report shows coverage JSearch misses.
- It has its own budget and kill switch, and is recorded as owner-accepted terms risk (#24).
- It feeds apply kits only, because the actors return no recruiter emails.

**B9 Supply report**
- **Source data:** computed from `sanad_vacancies` over the last 10 days, through a bounded query or a daily rebuilding rollup.
- **Shows:**
  - vacancies < 72 working hours and < 10 days;
  - by track, metro area, discipline, seniority, channel and source;
  - **eligible email vacancies separately**, which is the guarantee capacity (W8);
  - search and LLM spend.

**Tests**
- **L1:** dates and intervals; gazetteer; alias and dedup keys; the disposition table; the blocklist; recruitment authority; the query builder.
- **L2:** budget exhaustion (free vs paid); cache-lease races; merge-with-reservations.
- **L3:** fake JSearch and SerpApi (pagination, 429, quota zero, failover).
- **L4a:** fixtures.

**Demo:** a staff page shows the pool, a search for «مهندس مدني – القاهرة الكبرى», a vacancy merged from three publishers, a support@ address demoted to site, and a fee post dropped.

**Exit gate**
- 5 working days of dry collection → supply report.
- **Seat rule:** N seats in a track need ≥ N distinct fresh matching vacancies per working day, after all caps, checked against sample profiles (F17).

### Phase C — Gmail + Google verification (R4) · L

Staff-only preparation; it may run in parallel from B onward (F27).

- **C1 Token crypto:** AES-256-GCM with `SANAD_TOKEN_KEY`; the key id is stored with each ciphertext.
- **C2 OAuth**
  - **In-app browsers:** detect the embedded browsers Google blocks (`disallowed_useragent`) and show "open in Chrome" on Android or "open in Safari" on iOS.
  - **Real-device check:** Android and iOS, from WhatsApp and from Facebook.
  - **Scopes:** exactly `gmail.send` + `openid` + `email` (DECISIONS #22).
  - **Flow:**
    - `access_type=offline`, `prompt=consent`, PKCE;
    - `state` is single-use, expiring and bound to the session and the verifier;
    - the callback rejects other scope sets;
    - revoke calls Google and deletes the token.
- **C3 Sender library**
  - MIME + PDF.
  - `sending` is written with a fencing token before the call, and the ids after it.
  - **An ambiguous or lease-expired send goes to `needs_review` and is never retried automatically.**
  - SDK retry is off. `invalid_grant` marks the customer disconnected.
- **C4 `sanad.cveeez.net`:** Caddy site block + TLS, exact redirect URIs (prod and dev).
- **C5 Verification pack:** privacy policy, scope justification, video script, homepage checklist, DNS and Search Console steps. Submission waits for a real staff send (D2).
- **Tests:**
  - L1: crypto tamper, no token or PII in logs.
  - L3 fake OAuth: wrong scopes, state replay, CSRF, cross-customer state.
  - L3 fake Gmail: crash windows, lease expiry → exactly one send.
- **Exit:** a staff account connects on a phone and sends one email to a staff inbox (L5), and the pack is ready.

### Phase D — Customer-data foundations · M (before any customer data, including in the simulator)

- **D1 Private storage** for Sanad's CVs, voice notes, PDFs and kits. Public access is off, and files are served only through authorised, expiring links (S12).
- **D2 Allowlisted adapters (S6)**
  - **Audio:** Groq Whisper (DECISIONS #17), without the Gemini fallback until billing is confirmed. ZDR is turned on.
  - **Text and image:** Anthropic first, then paid Gemini.
  - Sanad never calls `src/ai/gateway.ts`, `runStructuredWithFallback` or `cv-import-from-file.ts`.
  - The `tier` field changes to mean "may train on inputs".
- **D3 Spend guard:** extend B0 to audio and image billing.
- **D4 Authorization matrix:** every route is listed with its guard. On MCP, `sanad_*` is read-only, and `sanad_oauth` is hard-blocked.
- **D5 Redaction:** errors and logs are scrubbed (tests with planted values).
- **D6** The L0 guard and the import-boundary test extended to the new adapters.
- **Tests:** zero free-provider requests on a primary failure; anonymous storage denied; concurrent spend exhaustion; cross-customer access refused.

### Phase H-core — Requirements + score (H1, H2) · M (moved before F; X4)

- **H1 Hard requirements** → pass, fail or unknown.
  - Unknown blocks allocation and triggers a question.
  - A confidential employer always needs the customer's approval before a send.
- **H2 Score** 0–100 with plain reasons. The threshold is set after Phase B (delegated, #18).
- **Location matching:** a profile's city matches its **metro area** unless the customer restricts it (X8).
- **Tests:** one negative test per requirement. Shuffled input still ranks the same.

### Phase F — Funnel + onboarding · L (DECISIONS #25–#31)

The conversation engine is a transport-free state machine. **Its first transport is a staff-only simulator** (`sanad.sim`), and the second is gateway 99 (Phase E).

**F1 Entry, routing, consent** (W6)
- **Routing first:** the first message asks one routing question: «حضرتك بتدوّر على شغل ولا عايز تعمل CV؟». If the customer's own message already says which, Sanad skips the question. **CV → handoff at once** (E3).
- **Consent before processing:** for job seekers, Sanad sends a versioned notice:
  - the CV is analysed with AI, including by providers outside Egypt;
  - it is kept 90 days if they don't subscribe;
  - «امسح بياناتي» deletes it.
- **An affirmative reply** («موافق» / «1») is recorded with the reply, inbound id, time and notice version. **A CV that arrives before that reply is not analysed.** Sanad asks for consent first. A refusal means no processing.

**F2 CV → profile + facts** (D2 adapters)
- **Before the first paid call** (W10):
  - the number's preview attempt is claimed atomically;
  - the CV's limits are enforced: PDF ≤ 5 MB and ≤ 4 pages, ≤ 3 photos, voice ≤ 2 min.
- **Facts** look like `{id, type, valueAr, valueEn?, source}`. **`valueEn` is generated lazily**, only when an English post is matched (Gemini cut 2). The confirmed source-language claim is the truth.
- **Role families** are mapped to canonical `roleId`s (S10).

**F3 Profile card**
- «انت: …», a short summary + suitable roles, then «1 صح / 2 عدّل».
- At most 3 edit rounds. A fact counts only once confirmed.

**F4 Free preview** (the brief's Day-0)
- **Timing:** ≤ 5 minutes from the card's confirmation.
- **Source:** the B3 cache, or a budgeted search per missing `(roleId, cityId)`. If the free sub-budget is exhausted, cached vacancies only.
- **Ranking:** H1 and H2, read-only. It never touches reservations.
- **What the customer sees:** 3 vacancies with reasons, each labelled «هقدّم عليها بنفسي» or «هجهزلك الملف وتدوس تقديم».
- **Contacts** (DECISIONS #26, W14):
  - **exactly one** checked contact is shown — a site link if there is one, otherwise one checked email;
  - the preview is built from a dedicated projection, so the other two carry no email, phone, URL or contact-bearing excerpt in text or payload.
- **No matches:** an honest "none this week" message.
- **One free preview per number** (`sanad_previews`, keyed by number hash).

**F5 Pitch:** the DECISIONS #29 wording, then «تحب تشترك؟». «اشترك» → handoff (E3, #31).

**F6 Paywall mode** (W13, X5)
- **Who is in it:** every unpaid number enters it after the preview. Expiry returns a customer to it unless an extension is active.
- **How it answers:** briefly, from canned replies with intent matching and **no LLM call**.
- **Intents it still handles:** price, how it works, «امسح بياناتي», «وقف».
- **Payment intents** («دفعت», «ازاي ادفع», «محدش رد») get one reassuring line and **an alert to the sales inbox**.
- **New CVs and media are not processed.**

**F7 After payment:** the onboarding questions.
- **Questions:** residency, military status, notice period, salary floor, excluded companies (the current employer always).
- **Consent to apply:** a versioned record. Gmail connect is refused before it.
- **Unknown required facts** trigger a question, and Phase H blocks allocation until they're answered.

**F8 Retention** (W7): non-subscriber content and derived data are **physically purged no later than 90 days after the last genuine inbound message**, with no further grace period.
- Outbound messages, acks and duplicates don't reset the clock.
- An explicit «امسح بياناتي» revokes access at once and purges within 30 days (K4).
- Both paths are clock-tested.

**F9 Customer forwards:** text or a screenshot, after consent. A forward is customer data by default. Private wrappers are removed before a validated public job extract may enter the shared pool (W1).

**F10 Funnel events** for O7.

**Tests**
- **L1:** routing grammar (Arabic-Indic digits, «صح», voice transcripts); consent-before-processing; paywall intents; one preview per number; contact projection (all-email previews, leakage); purge clocks.
- **L4a:** synthetic CVs.
- **L3:** the full flow on the simulator with a fake LLM and a fake JSearch.

**Exit (D6):** the owner sends their own CV in the simulator and gets a preview in < 5 minutes. This needs a funded paid provider; until then, staff use synthetic CVs on fakes.

### Phase G — Activation + plans · S–M

- **G1 Mark paid:** the moderator handles payment in the same conversation and presses **«تفعيل سند»** in the conversation panel (plan 990 or 750).
  - Sanad sends the handover message, the number leaves paywall mode, and the action is audited.
  - No code is needed, because it is the same conversation.
- **G2 Plans** as config, with seats per track and a waitlist. Expiry, renewal, extensions.
- **G3 Guarantees** (W8, X1)
  - **Guarantee 1 counts 30 successful Gmail applications; kits don't count**, as in brief §10.
  - Any other guarantee needs an owner decision before sale (§7).
  - Guarantee 2 (15 approved sends, no interview) is flagged for ops.
- **G4** The free preview is kept separate from the paid entitlement.
- **Tests:** duplicate activation, expiry/renewal races, seat over-booking (L2).

### Phase E — Sanad on gateway number 99 · M (DECISIONS #30, #31)

- **E1 Ownership:** each conversation gets a field `gateway_conversations/{id}.sanad = {owner: 'sanad' | 'human', since, reason}`.
  - **Sanad owns a conversation only if:**
    - its first inbound message arrives on 99 after go-live and it has no earlier messages; or
    - a moderator presses «حوّل لسند»; or
    - the customer sends a Sanad invite code (Phase M).
  - **It never takes over an existing conversation by itself.**
- **E2 Webhook routing** in `/api/waha/webhook`, only for sessions on `SANAD_GATEWAY_SESSIONS` (99).
  - **What happens to a Sanad-owned conversation:**
    - its messages feed the Phase F engine;
    - **the sales AI draft, heat classification and distribution are skipped** (S6);
    - voice notes are transcribed through Groq (allowed);
    - **media is downloaded straight to D1 private storage, never to the public R2 path** (S12).
  - **Conversations Sanad doesn't own** behave exactly as today.
- **E3 Handoff** (#31)
  - **What triggers it:** a CV request, «اشترك», or anything Sanad can't classify.
  - **What it does:**
    - the owner becomes `human` and normal distribution runs: a moderator by day; at night (16:00–08:00) the sales AI, as today;
    - Sanad leaves an internal note for the moderator with the profile, the preview and the reason;
    - Sanad stays silent until a moderator presses «رجّع لسند» or the subscription is activated (G1).
  - **«اشترك» at night:** Sanad says the team will continue at 10:00, and the item is tagged «سند – اشتراك».
- **E4 Outbox + dispatcher**
  - **Every Sanad send** (reply, digest, summary) **claims a slot from 99's shared daily counter** (`claimNumberSendSlot`) under a Sanad sub-cap. The pilot default is 30 a day, measured in E7.
  - **Pacing:** ≤ 2 proactive messages per customer per Cairo day, random gaps, an idempotency key, and a Firestore lease with fencing.
  - **Immediately before each transport call:** an uncached check of the switches, kill, opt-in, ownership and status.
  - **When the number's failure halt trips** (`recordGatewayAutoSendFailure`), Sanad pauses on 99.
  - **Ambiguous acceptance:** no resend.
  - **Leases** last ≤ 90 s, and in-flight sends end as sent or `needs_review`.
  - **Clarification questions** ride in the digest or in replies, never as standalone proactive messages (H6).
- **E5 Opt-in and STOP**
  - Proactive messages go only to paid, consented subscribers.
  - «وقف» / STOP cancels pending work.
  - The existing opt-out detection is respected.
- **E6 99 down:** the existing session alerts fire. Sanad pauses for its subscribers, holds their digests, and resumes when 99 is re-linked. There is no backup number (#30). Subscribers get one message on resume.
- **E7 The 99 week (gate D7)**
  - **Baseline:** 4 weeks of 99's new conversations, CV sales, first-response time, counter use and failure halts.
  - **Comparison:** the same figures for the first week Sanad owns new conversations, plus O7.
  - **Who decides:** the owner reviews the week. Other numbers are a new decision.
- **E8 Memory:** there is no new container. PDF rendering concurrency is 1, and the S5 headroom is measured during a deploy.
- **Tests**
  - **L1:** ownership never takes over an existing conversation; handoff grammar.
  - **L2:** Sanad, the sales AI and a campaign claiming 99's counter at once; a halt pauses Sanad.
  - **L3 fake webhook:** a Sanad-owned conversation produces no AI draft, no classification and no public R2 upload; STOP racing dispatch; a non-Sanad conversation on 99 is unchanged.

### Phase H — Allocate (H3, H4) · M

- **H3 Batch allocation per canonical vacancy:** eligibility snapshot → descending score → deterministic tie-break → reserve the top ≤ 3 (F16). It covers email jobs and kits, and an ambiguous identity is never allocated (B5).
- **H4 Reservation ledger**
  - **States:** reserved → authorised-at-send → consumed or released.
  - **Limits:** each send is authorised atomically against the Cairo day, the 7-day HR inbox, the vacancy, the employer-and-role backstop, and the 60-day re-apply limit.
  - **Kits** (W9) have a versioned application id and the states delivered → submission-reported → outcome.
    - Delivery consumes the allocation.
    - «قدّمت 2» is item-bound and idempotent, and never consumes another slot.
  - **Digest reservations** expire at 13:00 with no delivered ack, or at the end of the working day if unapproved.
- **Tests:**
  - L2: allocation and dispatch racing, merges with reservations, midnight rollover, duplicate reservations.
  - L1: one negative test per cap.

### Phase I — Tailor + validate + PDF (R6) · L (highest product risk)

- **I1 Tailoring:** selecting and reordering confirmed clauses is preferred. New paraphrase or translation only if every claim can be traced; otherwise it goes to reviewer review (K3).
- **I2 Outputs**
  - **Email jobs:** ≤ 120 words, in the post's language, following its subject instruction and requested fields.
  - **Kits:** the tailored PDF, a short cover text, the link, and «قدّمت N».
- **I3 Claim-level validator** on the final email, PDF and kit text.
  - Each claim maps to confirmed fact ids.
  - Hashes and versions are stored, and an edit invalidates validation and approval.
  - English claims must match their confirmed source-language claim; otherwise they go to bilingual review.
- **I4 PDF gate:** the normalised extracted text contains every approved claim and section, with nothing added or missing. Also checked: Arabic shaping, clipping, page rule (1 page ≤ 5 years, 2 at most), minimum font size.
- **I5 Model evals (L4b):**
  - parser critical fields ≥ 95%, and the apply email 100%;
  - the validator has 0 misses on ≥ 50 planted cases;
  - the false-block rate is ≤ 10% on 30 Arabic-profile / English-post pairs.
- **Exit:** the owner reads 10 tailored pairs (emails and kits) and finds no invented claim.

### Phase J — Daily loop · L

- **J1 Digest at 09:00 Cairo:** numbered items, each labelled email or kit, with an immutable mapping. «1 3» and «كله» bind to that digest only, and stale replies get a clarifying question.
- **J2 Autopilot**
  - **Eligible jobs:** **email jobs with recruitment authority only** (S11). It starts after 5 distinct approvals, for a score ≥ 80.
  - **Cancel window:** 2 hours from a verified delivered or read ack. No ack → autopilot holds.
  - Gemini's X10, which proposed dispatching anyway, is rejected: the customer must have seen the digest.
- **J3 Sender:** working hours, gaps, ≤ 5 a day through H4 and C3.
- **J4 Bounce:** «الإيميل رجع» suppresses that inbox globally and cancels its queue. MX and suppression are re-checked before every send.
- **J5 Evening summary and weekly report**
  - The evening summary goes out at 19:00, with the day's kits.
  - On Thursday: the report plus «حد كلمك؟».
  - Outcomes are matched to sends and kits.
- **J7 Status page:** a signed, expiring, rotatable link with no PII in the URL. It ships in the pilot (#18; Gemini cut 3 rejected).
- **Tests:**
  - L1: grammar, DST, thresholds.
  - L2: cancel vs dispatch, edit after approval.
  - L3: a simulated week on fakes.

### Phase K — Admin + safety · M

- **K1 Global and per-customer kill:** checked uncached before each transport call. Stop latency ≤ 1 dispatch cycle. Tested across both slots.
- **K2 Metrics page:** §1 goals, O7, the 99 counter, spend; unknowns shown separately.
- **K3 Review operations**
  - **Reviewers:** آيات and آية, 10:00–18:00 on working days (#19).
  - **What they review:**
    - the first 3 CVs of each customer;
    - a 5% sample of sends and kits;
    - a random sample of B6 job decisions.
  - **Holds:** items awaiting review are held. No reviewer on duty → they pause.
- **K4 Deletion**
  - **Inventory:** Firestore, D1 storage, **the WAHA media files on the host (lifetime set short), the public R2 `gateway-media/` copies of any earlier upload**, logs and backups.
  - **«امسح بياناتي»:** access is revoked at once and data purged within 30 days (#20). The F8 90-day purge uses the same mechanism without an extra grace period.
  - **Gmail** access is revoked, and only hashed proof is kept. The message says sent emails stay in the customer's Sent folder.
- **K5 Acceptance matrix:** R1–R10 × G1–G16 × S1–S12, plus every accepted review finding with its test.
- **Exit:** the matrix passes.

### Phase L — Dogfood · 5 working days

- **Staff only,** on 99 through the ownership allowlist.
- **Email recipients** are replaced by a test inbox, failing closed.
- **Drills:** kill switch, STOP, revoke, deletion, 99 halt and resume, crash during send, LLM and search caps hit, a CV request handed off by day and at night.
- **Exit:** zero breaches of S1–S12.

### Phase M — Pilot

- Past engineer and accountant buyers are invited one by one with an invite code (E1). Never in bulk.
- Seats come from the Phase B seat rule, and the guarantee follows §7.
- S1–S12 are reviewed daily, and the kill criteria come from brief §12.
- More than about 80 lifetime Gmail users needs Google verification done.

---

## 5. Execution order, critical path and sizes

**Order:** A ✅ → **B** → **D** → **H-core** → **F + G** (simulator) → **E** (99) → **H** → **I** → **J** → **K** → **L** (includes the 99 week) → **M**.

C (Gmail) runs in parallel from B.

| Phase | Size | Needs before start | Owner/outside dependency |
|---|---|---|---|
| B | L | A | JSearch key reset; Telegram list |
| C | L | A (parallel) | GCP projects, DNS, Search Console |
| D | M | A | Paid-tier status of accounts |
| H-core | M | B | — |
| F + G | L + S | B, D, H-core | A funded paid provider for D6 |
| E | M | F, G | CVeeez brand night AI as today; moderators know «تفعيل سند» / «رجّع لسند» |
| H | M | E | — |
| I | L | D, H | Anthropic key funded (evals) |
| J | L | C, E, H, I | Verification video + submission |
| K | M | J | — |
| L | 5 days | K | Staff volunteers |
| M | — | L, D7, seat rule, §7 answer | Legal filing in progress; JSearch paid plan |

**Rough total: ≈ 38–46 engineering days before dogfood.**
- The container and the 99 cutover are gone, which saves about a week.
- The funnel is testable in the simulator after about 14–17 days.
- Dates are re-forecast after Phase B.

---

## 6. Dependencies on the owner and outside parties

| Item | Blocks |
|---|---|
| **JSearch key reset** (it was pasted in chat on 2026-11-21) | B live on the VPS |
| **JSearch plan.** Free = 200 requests/month. Pro = 25 USD/month for 10,000 + 0.003 USD per extra request (pricing page, 2026-11-21). The search cap is set with the plan. | Pilot |
| SerpApi account (free = 250 searches/month) | Only on failover |
| Apify account + budget | B8, after the B9 report |
| GCP projects, DNS `sanad.cveeez.net`, Search Console | C exit |
| Demo video + verification submission | During J |
| Google verification (2–6 weeks, third-party estimates) | > 100 lifetime Gmail users |
| Anthropic key funded, or Gemini billing confirmed | F exit with a real CV, I5 |
| Groq Zero Data Retention | F voice notes |
| Moderators briefed on «تفعيل سند» / «رجّع لسند» | E, G |
| Re-link 38, delete 501 (for sales capacity; no longer blocks Sanad) | — |
| **PDPL** | S8 |

**PDPL (to verify with counsel):**
- **Status:** per law-firm summaries (A&O Shearman; Shehata & Partners), Law 151/2020 became fully enforceable around 1 Nov 2026.
- **Licences:** controllers need a PDPC licence, and cross-border transfers need a permit plus explicit consent (F1).
- **Processing locations to record:** Firestore `nam5`, R2, the LLM providers, JSearch (role and city only, S10).
- **Owner decision:** the pilot may start while filing is in progress.

---

## 7. Questions for the owner

**Q1. The guarantee for accountants.**
- **The facts:**
  - the brief's guarantee is 30 email applications in 30 days, or the plan is extended;
  - kits don't count toward it;
  - in the JSearch sample, about 2% of accounting jobs had an apply email.
- **The options:**
  - **A.** The guarantee stays email-only. Accountants join the pilot only if Phase B shows enough email jobs for them (DECISIONS #18); engineers go first. **Proposed.**
  - **B.** Accountants get a separate guarantee: «30 وظيفة مناسبة بملف مفصّل لكل واحدة». Kits count, and the price may differ.
  - **C.** One guarantee for everyone, with kits counting.

---

## 8. Risks

| Risk | Phase | Mitigation |
|---|---|---|
| **A ban on 99 hits sales too** (it is a sales number) | E | Shared counter + Sanad sub-cap; proactive messages only to subscribers; Sanad pauses on the failure halt; the 99 week before expanding |
| **CV sales on 99 drop** because Sanad answers first | E | One routing question, CV → handoff at once, the E7 baseline comparison, the owner's review before expansion |
| Sanad grabs a live sales conversation | E1 | Ownership only for new conversations, an explicit button, or an invite code |
| Email-apply supply is very low | B, F | Honest pitch (#29), kits, Telegram, forwards; email share reported; guarantee question (§7) |
| A fake job or wrong inbox gets a CV from a customer's Gmail | B6, J | S11 recruitment authority, blocklist, approvals, autopilot only after 5 approvals, audit |
| Free previews eat the budget | F | Sub-budgets, one preview per number, input limits, cache-only fallback |
| Public media URLs for CVs | E2, K4 | S12 private path; old public copies in the K4 inventory |
| Source terms (Wuzzuf via Apify) | B8 | Off until a measured gap; kill switch |
| Single upstream (JSearch and SerpApi both use Google for Jobs) | B | Telegram, forwards, Apify |
| Validator misses a recombined claim | I | Claim-level validation, evals, human review |
| Duplicate send after a crash | C3, E4 | Fencing + `needs_review` |
| Google verification is slow | C | Submit early; pilot under 100 users |
| Legal | M | Owner filing; counsel |

---

## 9. Open items not yet decided

- Minimum match score (H2).
- Parser accuracy threshold (I5, proposed 95%).
- CI test step before deploy.
- Search cap and when to leave the free JSearch plan (after B9).
- Sanad's sub-cap on 99 (default 30/day, set from E7).
- Telegram allowlist.
- Other gateway numbers after the 99 week.

---

## 10. Review log

| Round | Reviewer | Verdict | Findings (C/M/m) | Accepted | Rejected or adjusted | Result |
|---|---|---|---|---|---|---|
| 1 | Codex gpt-6.1-sol, xhigh | major-rework | 30 (5/24/1) | 28 in full | F26 reworded; F30 kept as "to verify" | v0.2 |
| 2 | Gemini 3.8 Flash, high | needs-changes | 18 (4/9/5) + 5 cuts | Most; G4 corrected (explicit logout) | G3, G10, cuts 1–4 | v0.3 |
| 3 | Codex, xhigh | needs-changes | 11 (0/6/5) | All 11 (R1 a code defect, fixed) | — | v0.4 |
| 4 | Gemini, high | needs-changes | 7 (1/4/2) | H1–H6 | H7/R11 | v0.5 |
| 5 | Codex, xhigh | needs-changes | 1 | V1 (code defect, fixed) | — | v0.5 |
| 6–9 | Codex, high (email extractor) | majors, each rarer | 22 | All; 48 regression cases | Owner closed the review (#23) | v1.0 |
| — | **Owner** | v1.0 Phase B rejected | — | #24–#29 | — | v1.1 |
| 10 | Codex gpt-6.1-sol, xhigh (on v1.1) | needs-changes; not ready for B | 15 (0/10/5) + 3 leftovers | W1–W9, W11–W15 in full. **W4 was a real code defect** (an unrelated «بدون خبرة» cancelled a fee demand), fixed in `verify.ts` with 9 cases. W10 merged with X2. | — | v1.2 |
| 10 | Gemini 3.8 Flash, high (on v1.1) | needs-changes; not ready for B | 12 (4/5/3) + 3 cuts | X2, X3, X4, X6, X7, X8, X9, X11. X1 is now an owner question (§7). X5 → paywall payment intents. Cuts 1 (Apify stays gated) and 2 (lazy `valueEn`). | **X10** rejected: autopilot without a seen digest breaks consent. **X12** moot: there is no 99 cutover. **Cut 3** rejected: the status page was the owner's choice (#18). | v1.2 |
| — | **Owner** | Sanad inside the existing WhatsApp, on 99 | — | #30, #31 | — | **v1.2** |

### 10.1 Traceability

The full texts are in `docs/sanad/reviews/`. Finding ids map to plan sections:

| Ids | Resolved in |
|---|---|
| F1, F14, G14 | S6, D2, L0 / B0 |
| F2, G7, R8 | S1, F2, I1, I3, I5 |
| F3 | L0, L6, Phase L |
| F4, F16 | S2, H3, H4 |
| F5, G10 | C3, E4 |
| F6, R2, G4, G8 | Superseded by #30 (no 99 cutover); E1–E3 ownership |
| F7, G17 | S3, E4, E5 |
| F8 | E4, K1 |
| F9 | D1, S12 |
| F10 | C2, D4 |
| F11 | Phase G |
| F12, R10 | J1, J2 |
| F13 | J4 |
| F15, G3 | B5 |
| F17, R4, G5, G12 | O1, B4, B9 exit gate |
| F18 | B4, B9 |
| F19, G18, R3 | S7, B0, D3 |
| F20, G1, G6, R5 | §1 preface, O1–O7 |
| F21 | L4a/L4b, I5 |
| F22 | I4 |
| F23 | S5, E8 |
| F24, G16 | C4; E2 superseded (no container) |
| F25, R6 | E6 (no backup number, #30) |
| F26 | #18 |
| F27 | §5 |
| F28 | K3, K5, Phase L |
| F29, G15 | F1, F7, F8, K4, D5 |
| F30 | §6 PDPL |
| G2, R9 | F4 |
| G9 | C2 |
| G11 | D2, C5 |
| G13, R1, V1 | S4, B4 |
| R7, H3 | B0, D3 |
| R11, H7 | this section + K5 |
| H1 | C2 |
| H2 | F7 |
| H4 | H4 |
| H5 | I4 |
| H6 | E4 |
| W1 | B intro, F9 |
| W2, X3 | S11, B6 |
| W3 | B4, B6 table |
| W4 | Phase A (code fix) |
| W5, X6 | B5, H3 |
| W6 | F1, S8 |
| W7 | F8, K4 |
| W8, X1 | G3, B9, §7 Q1 |
| W9, X11 | O4, H4, I2, J5 |
| W10, X2 | S7, B0, F2, F4 |
| W11, X7 | B4 dates |
| W12 | B0, B1, B2, B3 |
| W13, X5 | F6 |
| W14 | F4 |
| W15, X8 | B4 place, H-core |
| X4 | Phase H-core, §5 |
| X9 | S12, E2, K4 |
| X10 | Rejected (J2) |
| X12 | Moot (#30) |
