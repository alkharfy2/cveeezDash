# Sanad — delivery plan

**Status:** v1.4 · 2026-11-21 · **for owner approval.** Codex judged it ready for Phase B in round 12.

What changed since v1.0:
- **v1.1** applied owner decisions #24–#29:
  - automatic job sources;
  - the funnel right after supply;
  - no moderator job review;
  - apply kits;
  - an honest pitch.
- **v1.2** applies #30–#31: **Sanad runs inside the dashboard's existing WhatsApp, on number 99**, with the handoff in the same conversation. It also applies review round 10 (Codex W1–W15, Gemini X1–X12; see §10).
- **v1.3** applies review round 11 (Codex Y1–Y12, checked against the real gateway code), which mostly changes Phase E, and the accountant guarantee (#32).
- **v1.4** applies review round 12 (Codex W2; Gemini V1–V8):
  - funnel replies are separated from the proactive cap;
  - ad leads and «معنديش CV» go straight to CV sales;
  - payment never goes to the sales AI;
  - Phase B has a seed list, seniority and discipline, and Telegram employers.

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
| S11 | No job reaches a customer's Gmail without passing the automatic checks **and showing recruitment authority** (DECISIONS #27; W2, X3) | B6 checks are re-run at send. Auto-send needs the apply domain to belong to the canonical employer, **with corroboration from outside the posting**: either a job page on the same domain, or the curated known-employer list (B6). Anything else needs per-job customer approval with the doubt stated. | L1 negative test per check; L3 send-time re-check |
| **S12** | **CVs and voice notes in Sanad-owned conversations are never stored at a public URL** (X9) | Media for Sanad-owned conversations goes to D1 private storage, never to the gateway's public R2 path. The WAHA media lifetime is set short. | L3 webhook test; storage audit |

### 1.3 Delivery goals

| ID | Goal | Target |
|---|---|---|
| D1 | Automatic job feed running (dry), with a supply report | End of Phase B |
| D2 | Google verification submitted | When a staff end-to-end send works (during Phase J). The pilot runs unverified, under the 100-user lifetime cap. **Done: Google approved `gmail.send` for `cveeez-sanad` on 2026-12-22; the cap and the warning screen are gone.** |
| D3 | Dogfood passes all of S1–S12 | End of Phase L |
| D4 | First real pilot customer | After the full scope passes dogfood (DECISIONS #18). Re-forecast after Phase B. |
| D5 | Brief §18 holds for the pilot cohort for 7 days | Phase M exit |
| D6 | The owner tries the whole funnel in the simulator with a real CV | End of Phase F |
| D7 | The 99 week reviewed by the owner against pre-approved thresholds (E7) | First controlled week of Phase M; blocks expansion |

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
| L4b Model evals | Funded providers on annotated posts, screenshots, PDFs and Egyptian-Arabic audio, with thresholds per field (I5) | When the key is funded, then on every prompt change. The sales answers have a gate in the deploy job (DECISIONS #152) |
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

### Phase B — Automatic job supply · L (DECISIONS #24, #27) 🟡 live, dry

**Status 2026-11-21:**
- **Built:** commits 21024bd → 37c2a94.
- **Reviewed:** 4 Codex rounds + 1 Gemini round, then closed by the owner (#33).
- **Enabled on production at 11:44 UTC:**
  - `.env` has `SANAD_ENABLED=true`, `SANAD_JOBS_COLLECT=true` and `JSEARCH_API_KEY`;
  - a backup was kept as `.env.bak-sanad-20261121T114203Z`;
  - rollout went to slot b.
- **Smoke test:**
  - the cron route answers `skipped: not_a_working_day` (Saturday);
  - unauthenticated calls get 401;
  - the provider count is 176 of 200 requests left, resetting on 2026-12-20 23:27 UTC.
- **First real run:** Sunday 22 Nov, 08:30 Cairo (06:30 UTC), then every working day.
- **Exit gate:** after 5 working days, the supply report at `/dashboard/sanad/supply`.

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
- **Billing:** each page of up to 10 results costs 1 request. The provider's period runs from the subscription instant; the free tier resets at 2026-12-20 23:27 UTC, which is 21 Dec 01:27 Cairo.
- **Provider count first:** each run reads the provider's own remaining count from `/usage`, which is free, and stops when it reaches it. That count includes requests made outside the ledger, such as the 32 used in the spike. If `/usage` can't be read, the run spends nothing (code review B2).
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
- **Phase B dry-run seed** (V5): there are no subscribers yet, so the refresh runs a fixed seed list of canonical pairs with `greater_cairo` and `alexandria`:
  - **accounting:** general accountant, cost accountant, auditor;
  - **engineering:** civil, architect, mechanical, electrical, site, technical office, sales.
  JSearch stays on these original 10 roles × 2 metros = 20 pairs while its existing free quota lasts, one page each with `date_posted=today`, or 20 requests per working day. The 5-day run uses about 100 requests, inside the 168 left on the free tier.
  - The technical-office role was added on 2026-11-21 after the spike's titles were classified: 81 of 186 were unmapped before, and 53 after. QS and planning now have their own canonical roles.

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
- **Seniority and discipline** (V6):
  - **Seniority** goes into an enum: `fresh_grad`, `junior_1_3`, `mid_3_5`, `senior_5_plus`, `unspecified`. Code extracts it first (years patterns such as `\d+ (سنوات|سنين|years)`, «حديث التخرج», "senior"), and the parser's `minYears`/`maxYears` fill it when parsed.
  - **Discipline** maps the title to the `roleId` taxonomy.
  - Anything unparseable becomes `unspecified`. It is never guessed.
- **Apply channel** (W3):
  - **Email:** the parser's complete recipient decision (`scanEmails` plus parse flags: one valid address, no other `@`, nothing malformed, not truncated). Nothing downstream rebuilds it.
  - **Site:** needs a valid application URL from `apply_options`. A missing or ambiguous email alone never makes a site job.
  - **Links:** stored, **never fetched** by the server.

**B5 Canonical vacancy** (automatic; W5, X6)
- **Canonical employers `sanad_employers`** (W5): one record per employer, with an **alias index** linking its domain keys (`employer_website` and apply domains) to its normalised Arabic and English names (`normalizeCompany`). Pairs are added only on code-verifiable evidence (a shared domain), never by guessing.
- **Plain-text posts** (Telegram, forwards; V7): when the apply email is on a corporate domain (not free-mail and not a publisher), that domain becomes the `domainKey`. If no canonical employer has it, a **provisional** one is created, linking the domain to the extracted company name, and later posts on that domain merge into it. A free-mail or name-only post gets a provisional employer keyed by its normalised name. It is flagged, and allocation needs customer approval (B6).
- **Canonical roles:** the controlled `roleId` vocabulary (S10) now has 25 roles (10 accounting, 15 engineering), with Arabic and English aliases. Only canonical English titles reach search providers; Apify uses ten canonical Wuzzuf queries and one Bayt run with all 25 search URLs, while JSearch keeps the original 10-role seed.
- **Merge rule:** postings merge on canonical employer id + `roleId` + governorate.
  - An inbox match never overrides conflicting known employers or cities.
  - **Ambiguous identity → the vacancy may be shown but not allocated.**
  - Merges consolidate reserved and consumed slots atomically.
  - Application fields come from one identified posting version. Conflicting contacts or requirements are never combined.
- **Backstop:** ≤ 3 Sanad customers per (canonical employer id, `roleId`) per 30 days, whatever the vacancy record says. A posting whose employer can't be linked to a canonical id is never allocated. The existing 30-day fingerprint window is replaced by this rule.

**B6 Automatic checks** (replace moderator approval, DECISIONS #27; S11)

Every parser flag has a written disposition:

| Flag / condition | Disposition |
|---|---|
| `fee_request`, `scam_signals` | Drop |
| `truncated`, `parse_failed` | No customer delivery until resolved |
| `email_not_verbatim`, `malformed_email`, `multiple_emails`, `other_at_signs` | No email channel. The job is a site job if it has a valid URL; otherwise drop. |
| Apply address on a **publisher or aggregator domain** (wuzzuf, tanqeeb, bebee, trabajo, linkedin, bayt, acca, …) or a **role address** (support@, abuse@, noreply@, billing@, help@) | No email channel (X3) |
| `info@` / `contact@`, a free-mail domain, a confidential employer, or **no recruitment authority** | Customer approval per job, with the doubt stated. Never autopilot. |

**Recruitment authority** (W2, S11) needs **corroboration that doesn't come from the posting itself.** A fake posting controls its own `employer_website`, and syndicated copies repeat it, so the number of publishers never counts (review round 12). Authority holds only when the apply domain belongs to the canonical employer **and** one of these is true:
- **a job page hosted on that same domain** lists the role. This means an `apply_options` link whose host is the apply domain, such as a careers page Google indexed;
- the domain is on a curated list of known employers and recruiters, which grows from K3 audits and customer outcome reports.

The evidence is stored with the posting version. Without it, the job needs per-job customer approval. MX and verbatim presence never establish authority.
| Stale (> 10 days) or no defensible date | Not shown as fresh; never auto-sent |

Checks run at intake and again at send. Every decision is logged with its reason, for the random audit (K3).

**B7 Telegram intake:** an allowlisted set of public channels, read through their `t.me/s/` previews, at most N fetches a day, no login. ≥ 15 anonymised posts become L4a fixtures.

**B8 Apify (Wuzzuf, Bayt, Tanqeeb)**
- Wuzzuf receives ten separate canonical `query` runs (`WUZZUF_QUERY_ROLE_IDS`); its broad accountant query also covers accounting specialties. `SANAD_APIFY_WUZZUF_MAX_PER_QUERY` defaults to 30 items per query (1–200). Bayt keeps one run with all 25 canonical `{ url }` entries in `startUrls`, with `SANAD_APIFY_MAX_RESULTS_PER_SITE` defaulting to 250 total items (1–1000). At most three actors run concurrently; reserve each run's start fee plus its full item limit, settle against returned items, and stop remaining queued runs on cap refusal.
- Switched on only when the B9 report shows coverage JSearch misses.
- It has its own budget and kill switch, and is recorded as owner-accepted terms risk (#24).
- It feeds apply kits only, because the actors return no recruiter emails.

**B9 Supply report**
- **Source data:** computed from `sanad_vacancies` over the last 10 days, through a bounded query or a daily rebuilding rollup.
- **Shows:**
  - vacancies < 72 working hours and < 10 days;
  - by track, metro area, discipline, seniority, channel and source;
  - **guarantee capacity per track** (W8, #32): eligible email vacancies for engineers; email and kit vacancies for accountants;
  - search and LLM spend.

**Tests**
- **L1:** dates and intervals; gazetteer; alias and dedup keys; the disposition table; the blocklist; recruitment authority; the query builder.
- **L2:** budget exhaustion (free vs paid); cache-lease races; merge-with-reservations.
- **L3:** fake JSearch and SerpApi (pagination, 429, quota zero, failover).
- **L4a:** fixtures.

**Demo:** a staff page shows the pool, a search for «مهندس مدني – القاهرة الكبرى», a vacancy merged from three publishers, a support@ address demoted to site, and a fee post dropped.

**Exit gate**
- 5 working days of dry collection → supply report.
- **Seat rule, per track:** N seats in a track need ≥ N distinct fresh matching vacancies per working day, after all caps, checked against sample profiles (F17).
  - **Engineers:** counted on email vacancies for the guarantee.
  - **Accountants:** counted on email and kit vacancies (#32).
  - **A track that fails waits; the other track starts** (DECISIONS #18; Gemini X1).

### Phase C — Gmail + Google verification (R4) · L 🟡 Google approved 2026-12-22; only the real-device in-app browser check is open

Staff-only preparation; it may run in parallel from B onward (F27).

**Build plan 2026-11-24** (DECISIONS #58–#60: Claude writes, Gemini reviews each task, Codex xhigh reviews C + J after 2026-11-29). Code lives in `src/lib/sanad/gmail/`; one commit per task; everything stays inert (no client id configured → no route works; production keeps the dry mail sender until every real-send condition holds).

| Task | What |
|---|---|
| C-T0 ✅ | GCP projects, billing, Gmail API, KMS key `refresh-token-kek`, KMS-only service account (#59). Owner steps in `GOOGLE_SETUP.md`. |
| C-T1 ✅ | **Token crypto (C1, #47).** Envelope: a fresh AES-256-GCM data key per token, wrapped by Cloud KMS (REST + service-account JWT, no SDK); AAD binds purpose + conversation. Fake KEK for tests. |
| C-T2 ✅ | **OAuth (C2).** Signed connect link (24 h, one live per conversation) → `sanad.cveeez.net/connect` (in-app browser detection) → start (PKCE S256, single-use 10-min state bound to a `__Host-` cookie) → callback (exact scope set, id_token checks, encrypt + store) → revoke. Fake Google for L3. |
| C-T3 ✅ | **Gmail sender (C3).** MIME + PDF; `preflight` gets the access token **before** `authoriseSend` (a token failure never burns an allocation); one create-once attempt doc per `applicationId`; no retries; 5xx/timeout → `ambiguous` → review; `invalid_grant` → disconnected. Plugged into `selectMailSender`; the queue holds items of customers with no live Gmail. Phase J limits fixed (`attempts` per day, holidays into `inWorkingHours`). |
| C-T4 ✅ | **`sanad.cveeez.net` (C4).** Caddy site that serves only the public Sanad pages and OAuth routes; home, privacy and terms pages. |
| C-T5 ✅ | **Funnel + admin.** The connect link after apply consent and on request; Gmail status on the admin page; staff L5 smoke (admin-only, staff test inbox allowlist). |
| C-T6 ✅ | **Verification pack (C5)** `GOOGLE_VERIFICATION.md`: scope justification, video script, homepage checklist, Search Console steps. |

**Status 2026-11-24** (the handoff; built in one conversation, inert until the VPS has a Gmail client + KMS key):
- **Code** (`src/lib/sanad/gmail/`): `google-sa.ts` + `kms.ts` + `token-crypto.ts` (C1), `oauth.ts` + `config.ts` + `notify.ts` (C2), `mime.ts` + `sender.ts` (C3), `commands.ts` (customer commands), `smoke.ts` (L5). Routes: `/connect/[token]`, `/connect/done`, `/api/sanad/oauth/{start,callback}`, `/api/sanad/gmail` + `/dashboard/sanad/gmail` (admin). Public pages `/sanad`, `/sanad/privacy`, `/sanad/terms` (served at `sanad.cveeez.net/`, `/privacy`, `/terms` by the Caddy site). `signed-link.ts` is now shared by the status link and the connect link.
- **Rules later phases rely on:**
  - The only mail transport is still `SanadMailSender`. The daily cron passes `gmailMailSender` when `readGmailConfig()` is non-null; `selectMailSender` records dry sends unless the runtime allows real sends (four conditions, `config.ts`).
  - `preflight` runs **before** `authoriseSend`: no Gmail, a revoked grant, KMS or Google down → the item waits (`gmailHeld`), nothing is spent. After authorisation, one create-once `sanad_mail_attempts/{applicationId}` → at most one Gmail call per application, ever; 5xx/408/timeout/dropped = `ambiguous` (review), other 4xx = `failed_definite`.
  - Test-scope items go only to `SANAD_GMAIL_TEST_INBOXES[0]`, else held (#62).
  - Google revokes per account: a token is never revoked while another owner (or the live connection) uses the same account (#63). A replaced account's grant is queued in `sanad_oauth_retired` in the same commit and revoked by the purge cron if Google/KMS was down.
  - One completion per connect link at a time (`completing` claim, 2 min): a second tab gets «busy», never a parallel exchange.
  - Erasure revokes Gmail (K4, `endGmailForErasure` in purge); «افصل الإيميل» revokes from any stage (#64).
- **Fixed from Phase J:** `sanad_send_state` counters reset per Cairo day; holidays come from `sanad_config/holidays {dates}` (built-in list otherwise) for the queue and `authoriseSend`.
- **Reviews:** Gemini ×3 (`c1`/`c2`/`c3` in the session scratchpad): crypto R1/R3/R4/R5 fixed (a disabled KMS key version no longer looks like tampering); OAuth R1–R4 fixed (parallel callbacks, lost revoke of a replaced account, revoke vs reconnect, PKCE across key rotation); refuted: `/connect/done` routing (static segment wins), localhost `__Host-` cookies. Sender (c3, Gemini low; high ran out of output): R6 fixed (403 `insufficientPermissions` → disconnected); rejected by design: 429/403-quota and post-authorisation token failures are `failed_definite` (nothing was sent; ≤ 5 a day never meets Gmail quotas), RFC 2231/2047 claims (refuted by the round-trip test), yesterday's last attempt pacing today (sends are 09–17). **Owed:** Codex xhigh review of C (and J) after 2026-11-29 13:08.
- **Known limits:** «افصل الإيميل» only reaches Sanad from stages the funnel processes (a STOPped conversation revokes silently); the digest does not yet remind a customer whose email jobs wait for a Gmail connection (they see «اربط الإيميل» after apply consent); ~~the unverified-app screen shows until Google verification (D2)~~ (approved 2026-12-22, `SANAD_GMAIL_APP_VERIFIED=true` in production since 2026-12-24).
- **LIVE 2026-11-26** (commits 27a8c73 → 571d711, deploy run 45709682324 green):
  - The DNS record `A sanad` is set; HTTPS works with a valid certificate.
  - The owner created the consent screens + Web clients in both projects (Testing mode).
  - Claude created one KMS service-account key per project and checked both against the real KMS: the token round-trips, and a copy under another owner is refused.
  - The VPS `.env` now has `SANAD_GOOGLE_CLIENT_ID/SECRET` (prod client), `SANAD_KMS_KEY_NAME`, `SANAD_KMS_SA_JSON`, `SANAD_GMAIL_TEST_INBOXES=alkharfy@outlook.com,…` and `SANAD_CONTACT_EMAIL`. Backup `.env.bak-sanad-c-20261125T221823Z`; rollout → slot b.
  - The local `.env.local` has the **dev** client and dev KMS, with origin `http://localhost:9002`.
  - Checked on production:
    - `/`, `/privacy` (Limited Use + contact email) and `/terms` return 200; `/dashboard` and `/api/health` on the sanad host return 404.
    - Google's auth endpoint accepts both clients with their redirect URIs, and a wrong redirect is rejected.
    - Callback without a session → `invalid`; cross-site start → `invalid`; the admin API needs a login (401).
    - Connect pages are `no-store` + `noindex`. No Sanad errors in the logs.
  - **Not done yet: the staff L5 send.** It needs a person to sign in to Google; the Chrome extension wasn't connected, and Claude does not sign in to the owner's account.
  - **Fix 99866af (2026-11-26):** the owner's first real try (desktop + phone) always ended on «افتح اللينك من نفس المتصفح». Cause: under `Referrer-Policy: no-referrer` the browser sends `Origin: null` on the page's own form POST, and the start route refused it. Fixes:
    - The connect page now uses `strict-origin`.
    - `sameOriginForm()` accepts `null` only when the browser-set `Sec-Fetch-Site` is `same-origin`.
    - Checked on prod: `null` + same-origin is accepted; `null` alone, `null` + cross-site, a foreign origin and same-site (dash) are refused.
    - Lesson: every test before this one used curl, which never sends `Origin: null`.
  - **Staff L5 ✅ 2026-11-26 10:03 (Cairo).** The owner connected alkharfy.khalifa2@gmail.com from the dashboard link and pressed «إرسال تجريبي». The email + `Sanad-test.pdf` arrived at alkharfy@outlook.com and show in the Gmail Sent folder. No Sanad errors in the logs.
    - ⚠️ Outlook.com put it in **Junk**, and Outlook blocks attachments in Junk. Message source checked:
      - SPF, DKIM (d=gmail.com), DMARC and compauth all **pass**; BCL 0.
      - **SCL 5** from the content/reputation filter (`OFR:SpamFilterAuthJ`). So authentication is clean, and the cause is content or first contact.
      - The smoke email says "test" and "Gmail API", carries a 924-byte PDF, and is the first message ever between the two addresses. Gmail rewrote the MIME (its own boundary) and added the standard `gmailapi.google.com … HTTPREST` Received line.
      - If the owner marks it "Not junk", later tests to that inbox stop being a fair placement test.
    - Phase J pilot must measure where real applications land (Junk vs Inbox) before scaling.
  - Still open: the real-device in-app browser check (WhatsApp/Facebook on Android, iPhone). «Publish app» and Google verification are done (2026-12-22).
- **Exit check (staff, L5):** on `/dashboard/sanad/gmail` «لينك ربط حسابي» → open on an Android phone from WhatsApp and from Facebook (expect «افتح في Chrome»), and on an iPhone → connect → «إرسال تجريبي» → the email + PDF arrive in the staff test inbox and show in the sender's Sent folder. Then submit verification (`GOOGLE_VERIFICATION.md`).

**Start note 2026-11-24** (owner: start C in a new conversation):
- Codex is at its weekly cap until **2026-11-29 13:08**. Ask the owner first: wait for Codex, or Claude writes and Gemini reviews (the «ب» arrangement used for the Phase J fixes). The Codex xhigh review of Phase J is also owed after that date (`reviews/prompt-j1-codex-{a,b}.md`).
- Owner-side prerequisites to list on day one: a GCP project + OAuth consent screen for `gmail.send`, DNS for `sanad.cveeez.net`, and the Google verification submission (waits for a real staff send, D2).
- Hook point: `selectMailSender` in `src/lib/sanad/daily/sender.ts` (one commented line); nothing else may call a transport (Phase J status).
- Fix before the first real send: `sanad_send_state.attempts` carries over across days, and the ledger's `inWorkingHours` gets no holiday set (Phase J known limits).

- **C1 Token crypto:** AES-256-GCM envelope; each data key is wrapped by Cloud KMS (DECISIONS #47, replacing `SANAD_TOKEN_KEY`); the KEK id is stored with each ciphertext.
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

### Phase D — Customer-data foundations · M (before any customer data, including in the simulator) ✅ built, inert

**Status 2026-11-21** (the handoff to the next phase):
- **Built** (Codex implemented from Claude's briefs; Claude reviewed every diff and ran every suite):
  - 7f186be — D5/D6: `sanad/redact.ts` (`redactForLog`, `sanadLog`; the only Sanad file allowed to call `console`); L0 guard on fetch, http/https, net/tls and `Socket.connect`; import boundary.
  - acc8abe — D2/D3: `llm/providers/` (Anthropic Haiku 5.5, paid Gemini, Groq Whisper), `trainsOnInputs` + `testOnly` + `CUSTOMER_DATA_PROVIDERS`, `budget/tariffs.ts`, `llm/budgeted.ts`, 50%/80% alerts in `sanad_alerts`.
  - c7a602c — D1: `storage/` (private R2 bucket, `sanad_files`, HMAC links ≤ 15 min, `GET /api/sanad/files/[token]`).
  - 7f0f275 — D4: `sanad/authz-matrix.ts` + `sanad-authz.test.ts`; MCP: `sanad_*` read-only, `sanad_oauth*` hard-blocked.
  - 4b63699, e0d7d5d — review fixes (below).
- **Reviewed:** Codex xhigh round 1 → 15 findings (13 major), all fixed. Codex round 2 → 5 reopened + 1 new major (downloads ignored the subject barrier), all fixed. Gemini 3.8 Flash medium (the high model ran out of output twice; one run was blocked by its filter) → 7 findings: 2 duplicates, 3 minor fixed, 2 rejected by design (a file link is the capability itself; missing usage keeps the whole reservation). Codex round 3 (narrow) → 1 major (Ogg/Vorbis read as 48 kHz Opus) + 2 small leftovers (a numeric-string socket port, a `%40` email after `path=`), all fixed by Claude with tests. **Loop closed after round 3**: the findings had shrunk to narrow edge cases, the same rule as #23/#33. The owner may ask for another round.
- **Adversarial review (owner request, 2026-11-21):**
  - **Reviewers:** three parallel Codex xhigh reviewers (AI and spend, files and links, logs/isolation/access) plus Gemini Flash low, split in two (high and medium ran out of output 5 times).
  - **Findings:** 25 from Codex, of which 23 were accepted; 15 from Gemini, of which 3 were new and accepted.
  - **Rejected** (§10): a delayed reservation across month-end (rare); MCP errors echoing the caller's own id; Gemini's `net.connect(port, {host})` claim (Node ignores that object); redaction of IPs and 8-digit ids (over-redaction is acceptable in logs); and a few by-design points.
  - **Fixed:**
    - images always count as customer data;
    - production refusal also reads the real `process.env`;
    - malformed caps deny;
    - empty answers are no answer;
    - schema snapshot before pricing;
    - Gemini image and thinking bounds raised;
    - files: public-bucket check against the real env, best-effort delete when a PUT fails, re-check after the blob read, `Uint8Array` only, links valid for exactly ≤ 900 s;
    - Workbox `NetworkOnly` for `/api/sanad/` and Caddy `log_skip` for file links;
    - redaction of credential fields, bare query strings, `-0101…` and `/` phones;
    - test guard: env allowlist; dgram, DNS and child-process blocks; a custom `lookup` is checked; every Sanad suite must import the guard first (`sanad-emu-cap` didn't);
    - MCP: `assertPathAllowed` on every parent, cursor and document path, and no `/` in caller ids;
    - raw adapters may only be imported by `providers/index.ts`.
  - **Claude reverted one Codex change:** a collection-group `countOnly` had become a full read of every document, a Firestore cost regression across the dashboard, and is a server aggregate again.
- **Audio rule (Claude's default; the owner may override):** Sanad transcribes only audio whose length it can bound exactly: a WhatsApp voice note (Ogg/Opus with its BOS `OpusHead` and EOS page) or WAV. mp3, m4a, webm and other Ogg streams are refused before any spend, and the funnel (F2) asks for a voice note or text instead.
- **Rules for Phase C:** Gmail tokens are flat `sanad_oauth…` documents with **no subcollections** (MCP group counts stay aggregates and can't see paths).
- **To verify at L5 with a funded key:** whether Gemini's `maxOutputTokens` caps thinking tokens. If it does, drop `extraOutputTokenBound` (24,576), which reserves about 0.18 USD per Gemini call.
- **Dashboard side finding (not Sanad):** in `next.config.ts` the Workbox rule `urlPattern: /^\/api\//` is matched against the **full** URL, so it never matches. API responses whose URL ends in an image or `.js/.css` extension (for example `/api/whatsapp/media-proxy?url=…jpg`, customer media) are cached by the service worker for up to 7 days. The fix is a `({url}) => url.pathname.startsWith('/api/')` matcher. It is left to the owner because it changes how dashboard media is cached.
- **Tests:** `npx tsc --noEmit` clean; 20/20 `npm test -- sanad`; `mcp-registry` green; 5/5 emulator suites (`cd C:\cvz; npm run test:emu`).
- **How later phases must use it:**
  - AI: `getSanadLlmProviders(env, { db, pool })` / `getSanadTranscribers(env, { db, pool })` return budgeted providers only, then `callStructured` / `transcribeAudio`. `pool` is `'free'` for the funnel and `'paid'` for subscribers. `budget_exhausted` → canned reply, no provider call (S7).
  - Files: `storeFile` → `mintFileToken` → `fileLinkUrl`. Use `revokeSubjectFiles` for «امسح بياناتي» (it sets the `sanad_file_subjects` barrier first) and `purgeFile` for the 30/90-day purges.
  - New Sanad routes need a row in `authz-matrix.ts`, otherwise `sanad-authz.test.ts` fails. The Gmail token collection (Phase C) must be named `sanad_oauth…` so the MCP block covers it.
- **Not live:** nothing calls the adapters or the storage yet. The download route answers 404 unless Sanad is enabled **and** the bucket and link key are configured.
- **Setup before real customer data** (none blocks the next phase, which runs on fakes):
  1. ✅ **Done by Claude, 2026-11-21** (the owner gave a Cloudflare key for development):
     - private R2 bucket **`sanad-private`** (WEUR): r2.dev off, no custom domain;
     - an account API token scoped to that bucket only (object read + write). A real round trip worked (put/get/delete), and the token gets 403 on `cveeez-files`;
     - `SANAD_R2_BUCKET`, `SANAD_R2_ACCESS_KEY_ID`, `SANAD_R2_SECRET_ACCESS_KEY` and `SANAD_R2_S3_ENDPOINT` are in the VPS `.env` (backup `.env.bak-sanad-d-20261121T203946Z`), mirrored in the local `.env.production.local`;
     - rolled out with `rollout.sh cveeezdash:latest` (slot a).
  2. ✅ `SANAD_FILE_LINK_KEY` (32 random bytes) + `SANAD_FILE_LINK_KEY_ID=k1`, set the same way.
  3. Groq: **the owner postponed ZDR until development ends.** `SANAD_GROQ_API_KEY` is the dashboard's existing Groq key (verified 200).
  4. Gemini: **free key for now** (owner, 2026-11-21): `SANAD_GEMINI_API_KEY` = the server's `GEMINI_API_KEY_3` (verified 200). `SANAD_GEMINI_PAID` is **not** set, so Gemini counts as `trainsOnInputs` and the D2 guard refuses it any customer data; it may only see synthetic or public data. Billing → set `SANAD_GEMINI_PAID=true`.
  5. Anthropic last (#8): `SANAD_ANTHROPIC_API_KEY`.
- **Known limits:**
  - Tariffs expire on 2027-07-01 and then deny by design, so they must be re-checked before then.
  - The Gemini price row uses the 2027 price now, because `gemini-flash-latest` is a moving alias.
  - A file token is not bound to an audience or subject.
  - The runtime kill switch is cached for 30 s (K1 tightens it).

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

### Phase H-core — Requirements + score (H1, H2) · M (moved before F; X4) ✅ built, inert

**Status 2026-11-22** (the handoff to the next phase):
- **Built** (Codex implemented from Claude's briefs; Claude reviewed every diff and ran every suite):
  - af4f689 — HC1: `jobs/vocab.ts` (skill and certificate ids, `JobRequirementsSchema`) + `jobs/requirements-extract.ts`. Hard requirements are extracted **by code at intake** (gender, military service, nationality, experience min/max, certificate any-of groups + preferred, residency, unmapped wording as questions, conflicts), because the raw post text is not stored. Each posting stores its own; each vacancy stores an order-independent union over its eligible members (`aggregateMembers`), plus `skills`, `employerNameKeys`, `confidential`, `nonEgypt`, `placeConflict`.
  - 46dcae1 — HC2: `match/` (pure):
    - `SanadMatchProfileSchema` — **the contract Phase F fills from confirmed CV facts**;
    - `matchJobFromVacancy`;
    - H1 `evaluateRequirements` → pass / fail / unknown, with questions and confidential-employer approval;
    - H2 `scoreMatch` 0–100 (role 35, experience 30, location 15, skills 20) with Egyptian-Arabic reasons;
    - `rankJobsForProfile` (`preview` / `allocation`) and `rankProfilesForJob`, deterministic, with a hash tie-break.
  - 6e56223 — 9 extractor fixes from Claude's diff review.
  - f9a3b5b — HC3 demo: admin-only `GET /api/sanad/match-preview` + a «تجربة المطابقة — عملاء وهميين» card on `/dashboard/sanad/supply`. It runs 5 synthetic profiles against the live pool: one bounded projected read per click, no writes, no messages.
  - 6b0730e, a5f9821, cb5139f — review fixes (below). The extractor is now `req-v2`.
- **Rules later phases rely on:**
  - **Location** matches the metro area unless the profile sets `restrictToGovernorate` (X8).
  - **Unknown** blocks allocation but not the free preview. The preview needs `job_open`, `role` and `location` to pass, and a score ≥ `minScore`.
  - **Experience:** the free preview allows 1 year below a minimum and 3 above a maximum; **allocation needs the stated range.**
  - **Hidden employer:** a confidential or name-less employer always returns `approval: ['confidential_employer']`.
  - **Exclusions:** the current and excluded employers are matched by normalised key, by whole-word containment, and by short brands (PwC, EY). Generic words (contracting, misr, …) never match on their own. Over-exclusion is the accepted direction.
  - **Residency** at district level («من سكان مدينة نصر») is a verbatim question; Greater Cairo is metro-level.
- **Policy:** `sanad_config/match` `{minScore, autopilotMinScore}`; defaults 60 / 80, clamped to [50, 95] / [80, 100]. **The minimum score is calibrated on the B9 data with the demo card** (§9).
- **Reviewed:**
  - Codex xhigh round 1: 15 major, all accepted.
  - Gemini 3.8 Flash low, split into parser and matching: 16 findings, of which 6 were new and accepted.
  - Codex xhigh round 2, narrow: 6 of round 1's findings fixed and 9 partly fixed, plus 9 new; 14 accepted. N6 was rejected: a two-letter brand over-excludes, which is the safe direction.
  - Codex high round 3, narrow: 15 of 17 fixed, plus 4 new regressions, all fixed. **Loop closed after round 3**: what remained was phrase-level edge cases (#23/#33 rule). The owner may ask for another round.
  - Full list in §10 and `docs/sanad/reviews/h1-*.md`, `h2-codex.md`.
- **Tests:** `npx tsc --noEmit` clean; 24/24 `npm test -- sanad` (634 requirement cases, 715 match assertions); 6/6 emulator suites (`cd C:\cvz; npm run test:emu`).
- **For Phase F:**
  - Build `SanadMatchProfile` only from **confirmed** facts. `null` means unknown, and H1 then asks.
  - Answers to H1 questions go into `profile.answers` keyed by `question.key`.
  - Use `questionAr` for the wording.
  - **The raw post text is not stored on `sanad_postings`.** The B0 LLM parse (`mergeParsedRequirements`) and Phase I tailoring need it, so F must store the public description (≤ 12k chars) or refetch it.
- **Known limits:**
  - Requirements wording outside the rules above is missed, not guessed. The B0 LLM parse adds a second pass for shown jobs.
  - Vacancies seen before HC1 have no requirements until a posting is re-observed (daily while fresh).
  - Nationality is modelled for Egyptian users: an Arab nationality, or mixed mapped and unmapped alternatives, is not a restriction.
  - `sanad-emu-llm-budget` (Phase D) failed once in a full emulator run, with a reservation left unsettled after its 20-way race. It passed 3 times out of 3 on its own. Under contention a failed settle keeps its reservation, which is the fail-safe direction. The assertion expects exactly zero, so the test is flaky rather than the ledger being wrong.

- **H1 Hard requirements** → pass, fail or unknown.
  - Unknown blocks allocation and triggers a question.
  - A confidential employer always needs the customer's approval before a send.
- **H2 Score** 0–100 with plain reasons. The threshold is set after Phase B (delegated, #18).
- **Location matching:** a profile's city matches its **metro area** unless the customer restricts it (X8).
- **Tests:** one negative test per requirement. Shuffled input still ranks the same.

### Phase F — Funnel + onboarding · L (DECISIONS #25–#31) ✅ built, inert (exit gate D6 waits for a funded provider)

**Status 2026-11-22** (the handoff to the next phase):
- **Built** (Codex implemented from Claude's briefs; Claude reviewed every diff and ran every suite):
  - 361cb41 — F1+F2: `funnel/types.ts` (the contract), `engine.ts` (pure state machine: routing, consent, intake, card, preview, paywall, onboarding, STOP / erasure), `grammar.ts`, `copy.ts` (all customer Arabic), `profile.ts` (confirmed facts → `SanadMatchProfile`), `onboarding.ts`; PDFs as a model input (≤ 1 document, 1–4 pages, always customer data, reserved per page); `cv-input.ts` (kinds, page count, hidden-text PDFs → scrubbed text); `extract.ts` (CV extraction + correction, strict wire schema, code post-processing); `preview-claim.ts` (`sanad_previews`, one preview per number).
  - ce150d7 — F3: `preview.ts` (≤ 3 items, exactly one checked contact, items built field by field, free-pool JSearch top-up through `collectSeed`), `scrub.ts`, `match/pool.ts`; **postings now store the public post text** (≤ 12k chars) for the B0 parse and Phase I.
  - 04eda10, c5f4d74 — F4: `ids.ts` (HMAC ids; production needs `SANAD_ID_PEPPER`), `store.ts` (one fenced transaction per turn), `services.ts`, `runner.ts`, the staff simulator (`/api/sanad/sim`, `/dashboard/sanad/sim`).
  - 053e974 — F5: `purge.ts` (F8) + `/api/cron/sanad-purge` (daily 02:45 UTC) and `report.ts` (F10) + `/api/sanad/funnel-report`, a card on the simulator page.
  - 3911a44 — F6: customer forwards (F9, `forwards.ts`, `sanad_forwards`); `/dashboard/sanad/*` in the access map; Sanad's legal deletes listed in the no-delete guard.
  - b474ab3, 6562bef, 1911770, 6e9a1e3 — review fixes (below).
- **Decisions taken in this phase (Claude, from the reviews):**
  - **Forwards never enter the shared pool in Phase F.** A verbatim check can't prove the customer's own words were removed (W1), so forwards stay private to the customer; fee/scam posts are rejected. Phase H may use a customer's private forwards for that customer only.
  - **The purge cron runs even when Sanad is disabled or killed**: deletion obligations (#20, #28) outlive the switch. It only deletes.
  - **Synthetic simulator conversations** accept only the built-in fake CVs as CV text (they use the `public` data class); corrections are always customer data.
  - **Payment intents come before forward detection** in `active`: a forward that mentions «فيزا» goes to a human (the cheap mistake).
  - **Erasure while a moderator holds the chat** keeps the moderator as owner (data is still erased at once); «رجّع لسند» then gives a silent fresh start.
  - **Job-post B0 LLM parse is deferred to Phase H/I.** The preview works on the code-extracted fields; the stored post text is ready for it.
- **Rules later phases rely on:**
  - **Phase E must pass an opaque inbound id** (a keyed hash of the WhatsApp message id, never the raw id, which can contain the phone number): dedup markers and consent records keep it. Written on `InboundMessage.id`.
  - Phase E implements `FunnelServices.moderatorActive` from the shift data (`ai-policy.ts`), routes `HandoffEvent`s (`sanad_handoffs`, `status: 'pending'`) and sends `StepResult.replies` through the E4 outbox. The simulator's `sim` transport is the reference.
  - G1 «تفعيل سند» feeds the engine `{ kind: 'activated', activationId }` (idempotent); «رجّع لسند» feeds `{ kind: 'returned_to_sanad' }`.
  - Subscriber retention (paid conversations) is not purged yet; it belongs to a later phase.
- **Reviewed:**
  - Codex xhigh round 1 (fresh, read-only): 15 findings (2 critical, 13 major), all accepted — consent before activation, synthetic corrections, wrapper leak in forwards, erasure barrier, crash windows, payment intents at the card, spoken STOP / erasure, purge pagination and switch, claim before transcription, conflicting uploads, routing phrases.
  - Gemini 3.8 Flash low, split in two (medium ran out of output): 9 + 8 findings → 8 new and accepted (button text on the card, human-owned erasure, decorated STOP, captions, `preview_failed`, PDF page precheck, dedup markers, upload cleanup). Rejected: a place field from a fixed label list, files already forced to customer data at the boundary, the 2nd claim on retry (by design), invisible-character regex (false), short hotlines, one number = one conversation.
  - Codex xhigh round 2 (narrow): 16 of 23 fixed, 5 partly, plus 5 new → 6 fixed inline by Claude (Codex was at its usage limit). **Loop closed after round 2**: what remained were rare edge cases (#23/#33 rule). The owner may ask for another round.
  - Full texts: `docs/sanad/reviews/f1-*.md`, `f2-codex.md`.
- **Tests:** `npx tsc --noEmit` clean; 41/41 `npm test -- sanad`; 11/11 emulator suites (`cd C:\cvz; npm run test:emu`); `access-routes` green. Pre-existing, non-Sanad guard failures remain (`no-delete-guard`: sendpulse; `western-digits-guard`: sendpulse page; `ds-lint`: entity-drawer).
- **Not live:** the simulator needs Sanad enabled on the server (it is, dry) and answers 404 otherwise; nothing sends a message to anyone. ✅ **`SANAD_ID_PEPPER` set by Claude on 2026-11-22** (48 random chars, owner's choice 1-أ): VPS `.env` (backup `.env.bak-sanad-f-20261122T110728Z`), mirrored in the local `.env.production.local`, rolled out to slot b (image 0464e40). **Never rotate it**: every conversation and number id is derived from it. Owner's choice 2-أ: try the funnel with «بيانات وهمية» until a customer-data provider is funded.
- **Production test, 2026-11-22** (owner, then Claude in the browser, synthetic CVs only): the whole flow works end to end — routing, consent, card, preview, «اشترك» handoff, simulated activation, onboarding, active; CV request, «امسح بياناتي» and decorated STOP while a moderator holds the chat. Found and fixed:
  - eb74f1f — a provider outage burned both free attempts and handed off; explicit provider refusals (429/5xx except 504) are now settled at 0 in the ledger.
  - 9b32138 — «مش معايه سيفي» not read as no-CV; activation before any CV never asked for the CV (now: onboarding → CV on the paid budget → card → active, no free preview); «سوهاج» unknown → all 27 governorates.
  - 8ccdcc4 — `gemini-flash-latest` and `gemini-3.8-flash` answered 503 to every request; the default Gemini ladder is now the alias, then `gemini-3.6-flash` (~50 s for a CV extraction on the free key).
  - **Open:** the preview is usually «none» for now — the first real collection (22 Nov) gave 18 vacancies, 2 of them accounting. An extraction retry after a timeout can make the customer wait up to ~4 min before «فيه ضغط»; retrying only on `invalid_output` is the fix (engine.ts, after Phase E's current edit lands). The simulator's conversation list shows the stage but not «مع الفريق».
- **Exit gate (D6):** the owner sends their own CV in the simulator and gets a preview in < 5 minutes. **This needs a funded customer-data provider** (Anthropic key, or Gemini billing + `SANAD_GEMINI_PAID=true`). Until then: «بيانات وهمية» conversations with the built-in fake CVs on the free Gemini key.
- **Known limits:**
  - A crash between a free-attempt claim and the turn's commit can leave that attempt consumed (rare).
  - Bare domains with an unlisted TLD and only two labels (`acme.museum`) are not scrubbed from titles.
  - The purge handles up to 500 conversations a run inside 240 s; a backlog of more than about 1,000 due the same day would finish a day late.
  - Grammar covers the listed phrasings; other wording reaches the "unclear" path (re-ask, then a human) rather than a wrong action.

The conversation engine is a transport-free state machine. **Its first transport is a staff-only simulator** (`sanad.sim`), and the second is gateway 99 (Phase E).

**F1 Entry, routing, consent** (W6, V3)
- **Ad leads are never Sanad's:** a conversation that starts from a CVeeez ad goes straight to sales (`owner: 'human'`), with no Sanad message. Ad leads are recognised by the ad's prefilled text or a campaign tag.
- **Routing first:** the first message asks one routing question: «حضرتك بتدوّر على شغل ولا عايز تعمل CV؟». If the customer's own message already says which, Sanad skips the question. **CV → handoff at once** (E3).
- **These also go to CV sales at once (E3), with a note for the moderator:**
  - «الاتنين»;
  - «معنديش CV»;
  - «بكام»;
  - any mix of job seeking and CV interest.
  Sanad needs a CV to work, so a job seeker without one is a CV customer first.
- **Consent before processing:** for job seekers, Sanad sends a versioned notice:
  - the CV is analysed with AI, including by providers outside Egypt;
  - it is kept 90 days if they don't subscribe;
  - «امسح بياناتي» stops all use at once and deletes it within 30 days (W7).
- **An affirmative reply** («موافق» / «1») is recorded with the reply, inbound id, time and notice version. **A CV that arrives before that reply is not analysed.** Sanad asks for consent first. A refusal means no processing.

**F2 CV → profile + facts** (D2 adapters)
- **Before the first paid call** (W10):
  - the number's preview attempt is claimed atomically;
  - the CV's limits are enforced: PDF ≤ 5 MB and ≤ 4 pages, ≤ 3 photos, voice ≤ 2 min;
  - within the claimed attempt: **≤ 2 extraction attempts and ≤ 1 replacement upload**; after that, a canned reply and no provider call.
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
- **Payment intents** (V4): «دفعت», «ازاي ادفع», «محدش رد», a question about a payment method, or an image that may be a receipt. Each one **runs the E3 handoff at once**:
  - the owner becomes `human`;
  - Sanad sends one reassuring line and then stays silent;
  - the conversation stays with the moderator until «تفعيل سند» or «رجّع لسند».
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

### Phase G — Activation + plans · S–M ✅ built, inert

**Status 2026-11-22** (the handoff to the next phase):
- **Built** (Codex implemented T1 and T2 from Claude's briefs; T3 (UI) was built by Claude because Codex hit its usage limit — owner's choice; Claude reviewed every diff and ran every suite):
  - 3c32b27 — T1 `src/lib/sanad/plans/`: plans config `sanad_config/plans` (validated, audited in `sanad_config_audit`, archive-never-delete, a plan can't change track), subscriptions `sanad_subscriptions/{convId}` with periods (new / renewal / extension_guarantee / extension_manual / guarantee2), seats `sanad_seats/{track}`, waitlist `sanad_waitlist`, guarantee progress `recordGuaranteeProgress`, the idempotent activation saga `sanad_activations` (reserve → sale → subscribe + ownership flip → funnel turn; resume / abandon), silent expiry + guarantee extension + end-now. Engine: `activated` (renewal), `expired`, "entitled" = paid and not expired, one expiry notice in paywall, the price text built from the plans for the customer's track.
  - f9dad9c — T2: `/api/sanad/gateway/activate` (conversation-access; the sale goes through the unchanged `register-sale-core`: authenticated seller, buyer lock, commission, Meta Purchase as today; `sales/sanad_<activationId>` created once at the configured price), `/api/sanad/plans` (admin), `/api/cron/sanad-subscriptions` every 10 min, simulator wiring, MCP read-only entries, indexes. API contract: `docs/sanad/G-T2-API.md`.
  - a86f857 — T3: `/dashboard/sanad/plans` «باقات سند»; the inbox «تفعيل سند» / «تجديد سند» dialog in the «سند» row; simulator plan picker + «انهي الاشتراك».
  - 57c1d98 — review fixes (below).
- **Decisions taken in this phase:**
  - **Owner (DECISIONS #36): prices are config the owner edits on «باقات سند»;** the activation snapshots the price into the activation and the sale. Unpriced plan = not sellable. Seeds: engineers 990 / 750 (renewal or past buyer) from the brief; accountants empty. This closes the "accountant price" item.
  - Claude: seats 20 per track (editable); guarantee targets 30 / 30, extension step 7 days, guarantee-2 at 15 approved sends without an interview (all editable).
  - **While Sanad is dry**, «تفعيل سند» is admin-only and a test: no sale, no seat, no guarantee, nothing sent to the customer. The simulator is always test.
  - **The moderator can't type an amount.** The dialog asks for the plan, the payment method and «اتأكدت إن الفلوس وصلت».
  - **A renewal** (while active, same track) stacks a period on `endsAtMs`; after expiry it is a new term (takes a seat again).
  - **Expiry sends no message** (S3). The customer's next message gets one «اشتراكك خلص…» notice, then the normal paywall. `state.paid` stays set, so the F8 90-day purge never deletes a lapsed subscriber (subscriber retention is still a later phase).
  - **Only the original seller can re-trigger a failed sale** on «كمّل»; anyone else only finishes the steps after a recorded sale. A failed sale keeps its seat up to 2 h for that retry, then the cron abandons it.
- **Rules later phases rely on:**
  - Phases I/J call `recordGuaranteeProgress(db, convId, { kind: 'email_send' | 'kit_delivered' | 'approved_send' | 'interview_reported', atMs })` — kits count only for accountants.
  - "Paying now" = `sanad_subscriptions.status === 'active'` (or the engine's entitled); proactive digests (J) go only to those.
  - The cron `sanad-subscriptions` is in `deploy/vps/cveeez-dash.cron` (auto-synced by the deploy).
- **Reviewed:** Gemini 3.8 Flash low on the back end: 7 findings → 3 accepted and fixed (57c1d98: resume never falls back to another operator's sale recorder; a 'subscribed' activation with an unresolvable conversation finishes after 2 h; waitlist removal only touches waiting entries), 1 kept as a known limit (early renewal, below), 3 not supported by the code. Codex xhigh (fresh, read-only, after its usage limit reset): 6 findings, all real → 4 fixed inline by Claude (expiry no longer lifts STOP / erasure; an overdue renewal starts now, never in the past; the dialog closes and takes a fresh key after «كمّل» or a pending activation; the plans page refuses non-numeric fields instead of saving them as "no limit"), 2 kept as known limits (below). **Loop closed**: nothing critical or major left open in code that runs today.
- **Tests:** `npx tsc --noEmit` clean; 57/57 `npm test -- sanad-` (new: `sanad-plans`, `sanad-subscriptions-route`); 19/19 emulator suites (new: `sanad-emu-plans` — duplicate/concurrent activation, last-seat race, renewal stacking, expiry vs renewal, guarantee extension, guarantee-2, sale failure + retry, resume/abandon; `sanad-emu-plans-sale` — the real sale path, price change between activations, a later CV sale on the same chat, dry = no sale, unpriced = refused); access-routes, mcp, sanad-authz green. Pre-existing guard failures unchanged (sendpulse, entity-drawer).
- **Visual check:** «باقات سند» on production at 1366 and 1900 px, view only (nothing saved): loads the seed config, unpriced accountant plans flagged, no console errors. **The inbox «تفعيل سند» dialog was not looked at yet**: it renders only for a session on `SANAD_GATEWAY_SESSIONS`.
- **Live:** code deployed (inert). Firestore indexes deployed by Claude on 2026-11-22 (additive; 3 old indexes not in the file were left alone). Nothing changes for anyone until 99 is allowlisted.
- **Staff testing on 99 — started 2026-11-23 (owner approved; prices 990 / 750 approved as seeded):**
  - `SANAD_GATEWAY_SESSIONS=gw_cveeez_9b887060` added to the VPS `.env` (backup `.env.bak-sanad-99-20261123T002520Z`), rollout → slot b, healthy.
  - Inventory complete on `/dashboard/sanad/gateway`: 2772 chats, 10047 ids (lids included) — all existing chats stay sales. Mode **transfer_only** (live stays disabled while dry).
  - Visual check on production (view only, nothing pressed): the «سند» row shows «مع الفريق · حوّل لسند · تفعيل سند» on a 99 chat with an inbound in the last 24 h, and nothing on an older one (`inbound_too_old`, by design). The «تفعيل سند» dialog opens with the test notice, the plan list and «فاضل 20 مكان»; closed without activating. The browser could not be made wider than about 1570 px, so the 1900 px check is still open. Fix shipped: the plan option no longer repeats «30 يوم» when the label already says it.
  - **«تحديث الويب هوك» deliberately NOT pressed:** the route re-PUTs the config of EVERY gateway session, and WAHA restarts a running session on a config update, which would bounce all sales numbers. Acks matter only once real sends start, so this waits for Phase L, done for 99 alone.
  - **Left for the team (needs a staff phone):** a staff member messages 99 from their own phone → an admin presses «حوّل لسند» on that chat → the funnel runs dry (replies appear as «تجربة – ما اتبعتش») → «تفعيل سند» (test activation). Never on a real customer's chat: while dry, a transferred customer hears nothing.
- **Known limits:**
  - An **early renewal** (before the current period ends) moves `endsAtMs` forward, so the current period's unmet guarantee is never auto-extended; ops use «مدّ أيام».
  - Seat caps are per track only (the brief's per-city split is not built).
  - The waitlist is a list for staff; nobody is notified when a seat frees up.
  - If the expiry turn finds the conversation busy, it is retried at the next cron run (≤ 10 min); a message in that window is still answered as a subscriber (Codex G-2, rare).
  - **Guarantee-2 can't be granted once the subscription has lapsed** (Codex G-4). Nothing sets it to "due" yet (approved sends come in Phase J); Phase J/K must grant it before expiry or support a grant that reactivates.

- **G1 Mark paid:** the moderator handles payment in the same conversation and presses **«تفعيل سند»** in the conversation panel.
  - **Sale reference** (Y12): activation points to one manually verified Sanad payment, recorded through the existing sale path (`register-sale-core`) with the authenticated seller and the product id. It has an idempotent activation id.
  - Moderator ownership, buyer locks and commission attribution are kept as today.
  - Sanad sends the handover message, the number leaves paywall mode, and the action is audited.
  - No code is needed, because it is the same conversation.
  - **Tests:** duplicate activation; a later CV sale in the same conversation.
- **G2 Plans** as config, with seats per track and a waitlist. Expiry, renewal, extensions.
- **G3 Guarantees by track** (W8, X1, DECISIONS #32)
  - **Engineers:** guarantee 1 counts 30 successful Gmail applications in 30 days, or the plan is extended. Kits don't count (brief §10).
  - **Accountants:** «30 وظيفة مناسبة بملف مفصّل لكل واحدة». It counts each kit delivered after passing the validator (I3), plus each successful email send. A kit counts once, on delivery; the customer's own submission is not required.
  - **Plan config:** the plan stores its track, guarantee type and price. **The accountant price is set by the owner before sale** (§9).
  - Guarantee 2 (15 approved sends, no interview) is flagged for ops.
- **G4** The free preview is kept separate from the paid entitlement.
- **Tests:** duplicate activation, expiry/renewal races, seat over-booking (L2).

### Phase E — Sanad on gateway number 99 · L (DECISIONS #30, #31; review round 11) ✅ built, inert

**Status 2026-11-22** (the handoff to the next phase):
- **Built** (Codex implemented from Claude's briefs; Claude reviewed every diff and ran every suite):
  - 5b3d2f1 — E4 shared claimant: `claimNumberSendSlot` kinds `ai | campaign | followup | sanad_proactive | sanad_reply` in one transaction (80 automated total, Sanad proactive sub-cap 30, Sanad replies their own 300 throttle, one `lastSendAt`), and the halt moved to a stable `gateway_number_health/{session}` + `gateway_number_health_events` (**fixes the pre-existing midnight-clears-the-halt bug for the AI and campaigns too**).
  - 89dd8ba — E1/E2/S12: `src/lib/sanad/gateway/` (gate off | transfer_only | live, keyed-hash ids, ownership rules, work items); ownership decided in the first live save's transaction; `privacy: 'sanad'` on every Sanad message; public media paths refuse private messages.
  - 7e03f52 — E2/E3/E5: worker (`gateway/worker.ts`) runs funnel turns in message order under the turn lease; commitTurn writes the ownership mirror + fenced `sanad_outbox` entries + work completion atomically; CVs go to private storage only; STOP / «امسح بياناتي» take effect inside the save transaction; `/api/cron/sanad-gateway-tick` every 2 min.
  - 05d5627 — F8 on the gateway: purge tombstones private gateway messages (dedup ids kept, so a backfill can't recreate them).
  - dbf7130 — E4 dispatcher (`gateway/dispatch.ts`) + delivery acks (`gateway/acks.ts`; `message.ack` registered only for allowlisted sessions); dry runs are mirrored into the inbox with a «تجربة» badge and never sent.
  - e0e892c — E3 handoff routing (`gateway/sanad-handoff.ts`), AI readers drop `privacy: 'sanad'` messages (draft, manual suggestion, classification, AI stage, quality scoring, CV harvest, transcription, MCP), E5 campaigns / first-contact / «بيفكر» exclude Sanad chats.
  - f6e3ccd — «حوّل لسند» / «رجّع لسند» (`/api/sanad/gateway/conversation`), the pre-go-live inventory + modes (`/api/sanad/gateway/session`), `/dashboard/sanad/gateway`, inbox labels.
  - 0871ed3, 945ec6c, and the round-2 commit after it — authz matrix row; review fixes (below).
- **Decisions taken in this phase (Claude, from the code and the reviews):**
  - **New chats Sanad does NOT take** (they stay with sales, no Sanad message): ad leads, numbers in the inventory, messages older than go-live, **a file sent first** (most often a CV-writing customer), and a first message that is a CV request / «بكام» / «معنديش CV» / «الاتنين».
  - **The sales AI keeps minGap 0** on the shared counter (a denied draft has no retry, so pacing it would slow night sales); it still writes `lastSendAt`, so Sanad and campaigns pace against it.
  - **STOP in a chat the team holds** is confirmed by the existing sales opt-out handler; Sanad records the stop and sends only the erasure confirmation there.
  - **While Sanad is dry, only admins can press «حوّل لسند» / «رجّع لسند»** (a dry Sanad only records its replies — a real customer would hear nothing).
  - **'live' needs** a complete inventory **including WAHA's lid list**, a go-live time and real sends; otherwise the gate degrades to transfer_only.
  - A sales-AI handoff that did not actually reply becomes a visible queue item (escalated `sanad:<reason>`).
- **Rules later phases rely on:**
  - Outbox entries carry `ownerSeq`, `triggerAtMs`, `control`; the dispatcher is the only sender. Phase J digests use `kind: 'proactive'` (paid + consent + ≤ 2 a customer a Cairo day, sub-cap 30).
  - G1 «تفعيل سند» on the gateway is **not built yet** (Phase G): activation still exists only in the simulator.
- **Reviewed:** Codex xhigh ×3 by area (A inbound, B sending, C handoff/readers/actions) + Gemini 3.8 Flash low ×2 → 37 + 15 findings; 19 fixes (945ec6c). Gemini's 15 did not hold up against the code (partial context, or by design). Codex round 2 (narrow): 7 new majors, 5 fixed inline, the rest rare → **loop closed**. Full texts `docs/sanad/reviews/e1-*.md`, `e2-codex.md`.
- **Tests:** `npx tsc --noEmit` clean; 53/53 `npm test -- sanad-`; 17/17 emulator suites; campaign, stage-follow-up, ai-stage, quality, mcp, brand-ai, phase5c, access-routes green.
- **Not live:** no session is in `SANAD_GATEWAY_SESSIONS`, so nothing on production changes (the inbox control renders nothing; every Sanad path returns before reading). **To start staff testing on 99** (owner approval needed): `SANAD_GATEWAY_SESSIONS=gw_cveeez_9b887060` in the VPS `.env` + rollout → «تحديث الويب هوك» (adds `message.ack` for 99) → `/dashboard/sanad/gateway`: run the inventory, mode transfer_only → an admin presses «حوّل لسند» on a test chat (dry: replies appear in the inbox as «تجربة – ما اتبعتش»). Real sends stay off until Phase L.
- **Owner decision 2026-11-22:** staff testing on 99 **waits until Phase G** (G1 «تفعيل سند» in the inbox) — do not add 99 to `SANAD_GATEWAY_SESSIONS` before then. The two pre-existing campaign issues below are **left as they are for now** (not part of any Sanad phase).
- **Known limits / open:**
  - The inbox «سند» row was not checked visually yet (it renders nothing until 99 is allowlisted) — check at 1366 and 1900 px when staff testing starts.
  - A STOP during an in-progress campaign or follow-up send to a plain sales chat is still caught only by the final re-read.
  - Early delivery acks are kept only by the process that sent (one VPS app; a deploy's slot switch can lose one ack — telemetry only).
  - Pre-existing, outside Sanad (reported to the owner): the campaign fallback to a replacement session sends without claiming that session's slot; campaign/follow-up crash recovery can resend an accepted message.

**E1 Ownership** (Y3)
- **Field:** `gateway_conversations/{id}.sanad = {owner: 'sanad' | 'human', since, reason, decidedBy}`.
- **Pre-go-live inventory:** a complete, checkpointed inventory of 99's existing chats and their phone/LID aliases. It paginates past the walker's default 300 chats. **Unknown history defaults to sales ownership.**
- **Sanad owns a conversation only if:**
  - its first live inbound message arrives after go-live, and the inventory and alias map show no earlier chat; or
  - a moderator presses «حوّل لسند»; or
  - the customer sends a Sanad invite code (Phase M).
- **Where the decision is made:** **in the same transaction as the first live inbound save**, and returned to routing.
- **What can't change it:** history sync, duplicates and identity resolution never create newness or overwrite ownership.
- **It never takes over an existing conversation by itself.**

**E2 Inbound routing**, only for sessions on `SANAD_GATEWAY_SESSIONS` (99)
- **Durable work** (Y5): the inbound transaction writes a uniquely keyed Sanad work item next to the message and the ownership decision.
  - A fenced worker processes items in conversation order and commits state transitions and outbox entries atomically.
  - **A duplicate webhook resumes unfinished work**, instead of being skipped as today (`save.ts` returns `duplicate`).
  - STOP and deletion take effect before the webhook is acknowledged.
- **Skipped for Sanad-owned conversations:** the sales AI draft, the manual suggestion endpoint (`/api/waha/ai`), heat classification, distribution, and conversation-quality scoring (S6).
- **Voice notes** are transcribed through Groq, which is allowed.
- **One private-media router** (Y2, S12): every media entry point uses it, so Sanad media never enters the public R2 path or the public retry queue. The entry points are:
  - the webhook;
  - phone echoes;
  - history sync and import;
  - the media-retry cron (`gateway-media-retry`);
  - manual transcription.
  Each message carries an immutable privacy tag from creation. Backfill can't recreate purged content (deletion tombstones).
- **Delivery acks** (Y9):
  - 99's webhook is re-registered to include `message.ack` (through the existing `refresh-webhook` route).
  - Acks are authenticated and stored durably. They are matched by session and provider message id to the Sanad outbox entry and digest version, deduplicated, and moved forward only.
  - Acks for non-Sanad messages are dropped cheaply.
- **Conversations Sanad doesn't own** behave exactly as today.

**E3 Handoff** (#31, Y7)
- **What triggers it:** a CV request, «اشترك», or anything Sanad can't classify.
- **The event:** an idempotent handoff event with the triggering inbound id and the reason.
  - **A worker routes it the way sales works today** (`ai-policy.ts`): to a moderator when one is active, or to the sales AI only inside its window (now 00:00–09:00) when no moderator is active.
  - The worker retries incomplete routing.
  - If nobody is eligible, a visible, timed queue item stays in the inbox, and Sanad tells the customer when the team will reply.
- **Subscription and payment never go to the sales AI** (V2), because it sells CVs and knows nothing about Sanad.
  - With no moderator active, Sanad tells the customer the team will confirm at 10:00.
  - A high-priority «سند – اشتراك» item waits in the inbox.
  - Only CV requests follow the sales AI's window.
- **Sanad leaves an internal note** with the profile, the preview and the reason, then stays silent until «رجّع لسند» or activation (G1).
- **Processing limits stay attached to Sanad data** (Y1): Sanad-origin messages and derived data keep their restriction after handoff, expiry, disablement and deletion requests.
  - Every AI history reader enforces it before calling a provider: the gateway draft, manual suggestions, scoring, classification.
  - In mixed histories, protected content is either excluded or handled through D2 adapters.
  - **A change of owner never authorises the dashboard's fallback ladder.**

**E4 Outbox + dispatcher**
- **Shared claimant** (Y4, V1): `claimNumberSendSlot` is extended with `kind: 'ai' | 'campaign' | 'sanad_proactive' | 'sanad_reply'`. One transaction enforces:
  - **proactive sends** (digests, summaries) count in the total automated cap of ≤ 80 a day, and Sanad's share is ≤ its proactive sub-cap (default 30);
  - **replies** to a customer's own inbound message have their own Sanad throttle (default ≤ 300 a day). They don't consume the proactive caps, so a busy funnel never blocks digests or the AI;
  - one shared pacing timestamp, and the session's failure halt, apply to every kind.
  AI claims move to the same path. Sanad replies don't depend on the AI-shift window, but keep every Sanad transport guard. A denied Sanad send is queued or handed off, never sent. The defaults are tuned from the 99 week.
- **Health record** (Y8): failure streak, `haltedUntil` and number health move to a stable per-session record, separate from the daily counters.
  - Midnight never clears a halt. Today the halt lives in the day's document, which is a pre-existing bug that also affects the AI and campaigns.
  - Every automated claimant reads it transactionally.
  - Halt events are appended to a log with attribution.
- **Sender identity** (Y12): every Sanad outbound is mirrored with `sentBy: 'sanad-system'` and `automated: true`. It never counts as a moderator response or changes ownership.
- **Pacing:** ≤ 2 proactive messages per customer per Cairo day, random gaps, an idempotency key, and a Firestore lease with fencing.
- **Immediately before each transport call:** an uncached check of the switches, kill, opt-in, ownership, health and status.
- **Ambiguous acceptance:** no resend. Leases last ≤ 90 s, and in-flight sends end as sent or `needs_review`.
- **Clarification questions** ride in the digest or in replies, never as standalone proactive messages (H6).

**E5 Opt-in and STOP** (Y6)
- **Proactive recipients:** only paid, consented subscribers.
- **One durable STOP handler** runs before product routing.
  - It records Sanad cancellation and the existing suppression state (`optedOut`, `campaignOptedOut`, `broadcast_optouts`).
  - It cancels pending Sanad, campaign and follow-up work.
- **Campaigns and follow-ups exclude Sanad-owned conversations,** both at audience selection and at final dispatch.
- **Restoration:** handoff and resubscription have explicit rules for restoring a conversation. Activation never clears an opt-out silently.

**E6 99 down:** the existing session alerts fire. Sanad pauses for its subscribers, holds their digests, and resumes when 99 is re-linked. There is no backup number (#30). Subscribers get one message on resume.

**E7 The 99 week (gate D7; Y10)**
- **When:** the **first controlled week of Phase M**, after staff dogfood. Staff traffic can't show the effect on real leads.
- **Before exposure:**
  - check baseline coverage;
  - record metric definitions, minimum sample, and **numeric thresholds approved by the owner**.
- **Measured:**
  - **sales on 99:** CV revenue separate from Sanad revenue, handoff → first human response, first-response time;
  - **sending health:** counter use, failures and halts from the append-only events;
  - **the funnel:** O7.
- **Gate:** missing evidence fails it. D7 blocks cohort expansion and any proposal for other numbers.

**E8 Memory:** there is no new container. PDF rendering concurrency is 1, and the S5 headroom is measured during a deploy.

**Tests**
- **L1:** the ownership rules (an inventory hit, a phone/LID alias, unknown history → sales); handoff grammar.
- **L2:**
  - Sanad, the AI and a campaign claiming 99's counter at once (total cap and sub-cap);
  - a halt at 23:59 still denies sends after midnight;
  - live save racing a backfill.
- **L3 fake webhook:**
  - a Sanad-owned conversation produces no AI draft, manual suggestion, classification or public upload, on every media path;
  - a crash after the save and during the engine resumes on a duplicate;
  - acks arriving early, late, repeated or out of order;
  - STOP racing dispatch, campaigns and follow-ups;
  - a non-Sanad conversation on 99 is unchanged.

### Phase H — Allocate (H3, H4) · M ✅ built, inert

**Status 2026-11-23** (the handoff to the next phase):
- **Built** (Codex implemented from Claude's briefs; Claude reviewed every diff and ran every suite):
  - b02ac72 — H4 ledger `src/lib/sanad/alloc/` + H3 batch:
    - `sanad_allocations/{allocId}`, one per scope + customer + vacancy, with a versioned `applicationId`.
    - Email items: reserved → digest delivered → approved → `authoriseSend` (fenced 90 s lease) → `completeSend` (sent / failed_definite / ambiguous → `needsReview`, never resent) or `resolveReview`.
    - Kits: reserved → `deliverKit` (consumes) → `reportKitSubmission` («قدّمت N», idempotent, no slot) → `recordOutcome`.
    - Cap docs: `sanad_alloc_vacancy`, `sanad_alloc_employer` (backstop + re-apply map), `sanad_alloc_inbox` (7-day sends + customers), `sanad_alloc_customer_day`.
    - Planner: `batch.ts` (deterministic global greedy: fresh first, then score, tie-break, ≤ 1 per customer per employer+role). Loader: `snapshot.ts`. Fenced daily run: `run.ts`, recorded in `sanad_alloc_runs/{digestYmd}`.
    - Cron `/api/cron/sanad-allocate` every 10 min (sweep + the daily run between `runAtLocal` 08:45 and the 12:30 cut-off on working days). Admin API `/api/sanad/allocations`.
  - 9d102bd — H-T3: the admin page `/dashboard/sanad/allocations` «توزيع الوظائف» (status, «خطة تجريبية» = plan without writing, «وزّع دلوقتي», settings, reservations with «إلغاء الحجز» / «اتبعت» / «ما اتبعتش»), plus nav links on the other Sanad pages.
  - 3a0b8b4, 5e81a98 — review fixes, rounds 1 and 2 (below).
- **Decisions taken in this phase (Claude):**
  - **Caps (brief §8):**
    - 3 per vacancy.
    - 3 per canonical employer + role in 30 days, counted from the application time.
    - 10 per HR inbox in any 7 days.
    - 5 sends per customer per Cairo day.
    - 60-day re-apply, per canonical employer + role AND per apply inbox, so the same job reaching the pool twice (an inbox-keyed Telegram post and a website post, PLAN §9) can't be applied to twice.
    - Config `sanad_config/alloc` may lower a cap, never raise it. Every cap is checked at reservation AND again at the moment of applying (send / kit delivery), so an employer merge or a lowered cap can't overshoot.
  - **Test (simulator / dry) subscriptions** allocate in a separate 'test' scope: they never use live capacity.
  - **Deadlines:**
    - The digest day is today before 12:30 on a working day, otherwise the next working day.
    - An item expires at 13:00 with no delivered ack (an approval counts as one), or at the end of the working day (17:00) if not approved. A kit expires at the end of its day.
    - Released for ack timeout, kit not delivered, subscription inactive, or a cap reached at the moment of applying (`over_cap` / `merged_over_cap`, which an in-flight send may cause) → may be offered again (version + 1; reservation re-checks every cap). Any other release is final for that customer + vacancy.
    - A late approval can't revive an item past 13:00 without a delivered ack. A failed send frees the customer's claim on that inbox, but its 7-day count stays.
  - **Re-check at reserve, send and kit delivery:** subscription, STOP / erasure / apply consent (a temporary hand-off to the team only waits), source posting and its single inbox, canonical employer, the current match (policy + canonical aliases) and the 10-day age limit.
  - **An in-flight send is never released blindly:** staff answer «اتبعت» / «ما اتبعتش».
  - **Merges:** an employer fold consolidates the employer ledgers in the same transaction (closes §9 B3-R7). Guarantee progress is counted in the same transaction as the send or delivery, at the send time.
  - **Off by default:** `sanad_config/alloc.enabled = false`. While off, the cron does 1 read per tick; when on and idle, about 6.
- **Rules later phases rely on:**
  - Phase J (digest) lists only `reserved` items of the day; it must pass the `applicationId` to `markDigestDelivered`, `markApproved` and `deliverKit`, and use `authoriseSend` → `completeSend` around every Gmail send (Phase C sender).
  - Customer replies («1 3», «كله», «قدّمت 2») map to `applicationId`s of that digest only.
  - Allocation needs funnel stage 'active' (onboarding done) and, for email, `applyConsent` granted.
- **Reviewed:**
  - Gemini 3.8 Flash low: 5 findings, all rejected after checking the code. The "read after write" isn't there, scopes are separate by design, and DST only touches midnight.
  - Codex xhigh: 14 findings (13 major), all accepted and fixed in 3a0b8b4 (full text `docs/sanad/reviews/halloc1-*.md`).
  - Codex round 2 (narrow, on the fix commit): 10 of 14 confirmed fixed. 4 incomplete plus 2 new, all real and fixed inline by Claude: late approval past 13:00, the exact 30-minute config boundary, a late completion restarting the 30/60-day clocks, `over_cap` made re-offerable, a failed send's inbox claim, test kits while test scope is off. Each has a test (`halloc2-codex.md`). **Loop closed:** nothing critical or major is open in code that runs today.
  - Claude's own fixes before the review: a hand-off pauses instead of cancelling; an authorised item can't be released; the vacancy loader runs 20 at a time.
- **Tests:** `npx tsc --noEmit` clean; all `npm test -- sanad-` suites; 21/21 Sanad emulator suites (new: `sanad-emu-alloc` — every cap, races, midnight, merges, kits, versions, deadlines; `sanad-emu-alloc-run` — plan writes nothing, run = plan, fenced concurrent runs, partial / stale runs). `sanad-emu-gateway-dispatch` failed once under full-suite load and passed alone (Phase E code, untouched; known flake). `sanad-emu-alloc` failed once in four runs (passed the other three).
- **Visual check:** «توزيع الوظائف» on production at 1366 px (view and «خطة تجريبية» only; nothing saved or run): status «تجربة – مفيش إرسال», switch «موقوف», plan 0 subscribers / 0 proposals, no console errors. Number inputs fixed to western digits.
- **Live:** code deployed, inert; indexes deployed 2026-11-23 (additive).
- **Known limits:**
  - The snapshot ranks on the vacancy's own names; canonical aliases are checked at reservation (a refused item just loses that run's slot).
  - A released reservation still counts toward that day's reservation count.
  - Kit delivery isn't gated on working hours (kits go with the 19:00 summary).
  - Proposals are computed for at most 200 vacancies a run.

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

### Phase I — Tailor + validate + PDF (R6) · L (highest product risk) ✅ built, inert (exit gate: the owner reads 10 pairs)

**Status 2026-11-24** (the handoff to the next phase):
- **Built** (Codex implemented from Claude's briefs; Claude reviewed every diff and ran every suite):
  - 1b35672 I-T1 master CV · f39e381 I-T2 job brief + code tailoring · 6eabef1 I-T3 validator + PDF gate · 00bed77 I-T3b poppler engine · cb39530 I-T4 email, kit, application record · 1aabb97 I-T5 model layer + translation (off) · d5162f2 I-T6 master approval in the funnel + private PDF replies · 1e5eff2 I-T7 «تفصيل السيرة» + evals.
  - d11f019, e485ac4 — **production fix:** pdf.js never loaded in the Next server bundle (missing traced files, then webpack compiling `createRequire().resolve` to `(void 0)`), so every live render failed closed as `pdfjs:unreadable`. Found only by trying the page on production. Fixed with `process.getBuiltinModule('module')`, `serverExternalPackages` and `SANAD_PDF_TRACED_FILES`.
  - 33a932c review round 1 · 5f535ef review round 2.
- **Decisions:** #37 automatic master CV, #38 two layers (code first, validated model layer), #43 two PDF engines.
- **Rules later phases rely on:**
  - **Send only what `prepareApplication` returns right before sending.** `readTailored` is display-only. Send a record only when its status is `ready` (or `needs_review` after a reviewer approves) and `approval.contentHash === contentHash`.
  - `needs_review` reasons: `first_three`, `master_unverified`, `translation`, `requested_field_unverified`, `subject_unresolved`. K3 reviewers clear them; until K3, those records are not sent.
  - A master is usable only when the customer's «1 تمام» came after the review PDF for that exact version was dispatched (`state.master.offered`). Allocation also needs `state.master.status = 'approved'`; `prepareApplication` re-checks the master document.
  - Every PDF passes both engines (pdf.js geometry + poppler text). Missing poppler or a disagreement fails closed.
  - Model layer: `sanad_config/tailor.modelLayer` (default false). Each piece falls back to the customer's own text on any doubt (negation, new words, unsafe notation, seniority/degree words not in a title field).
- **Reviewed:**
  - Round 1: Codex xhigh ×3 (40 findings) + Gemini 3.8 flash ×2 (18). Claude verified each against the code: 41 accepted and fixed (33a932c). Rejected or dropped as not reaching an employer or rare (#23/#33 rule): Gemini G3, G4, G6, G9 (the model word check already rejects these, or there is no such template), G7 (generic framing words; negation now handled), G8, G10, H01, H02, H06, H07, H08; Codex B4, B6 (the PDF comes from Sanad's own renderer after a field-level mapping check), B13 (translations go to a bilingual reviewer by design), A13 (a fresh start after erasure, before the nightly purge). Full texts: `docs/sanad/reviews/i1-*.md`.
  - Round 2 (Codex xhigh, narrow, `i2-codex.md`): 25 of 33 items fixed. Six real gaps fixed in the round-2 commit: N1, N2, N3, N4, N7, F3. Dropped: N5 (allocation on stale funnel approval; `prepareApplication` blocks it, so only a slot is wasted), N6 (a crash in a millisecond window leaves a private subject-owned PDF until the subject purge), N8 (concurrent parse retries).
- **Tests:** `npx tsc --noEmit` clean; 85/85 `npm test -- sanad-` suites; 24/24 emulator suites; real renders 10/10 on both engines; planted cases 0 misses. The CI `checks` job now gates every deploy (J-T0).
- **Visual check (production, 1366 px; the 1900 px window does not fit this screen):** «تجربة» renders a two-page PDF «سليم» for a six-year profile; «جهّز 10 أزواج» returns all 10 (6 «سليم», 4 «يحتاج مراجعة» for missing approved translations). Nothing saved.
- **Live:** deployed, inert. `poppler-utils` in the image. The model layer is off by default. 2026-11-24: a paid Gemini key (`SANAD_GEMINI_PAID=true`) is installed; the earlier `provider_error` was Gemini 3.x spending the whole `maxOutputTokens` on thinking (fixed in 71ffe05: `thinkingBudget` 512 on top of the answer budget).
- **Exit gate check by Claude (owner asked Claude to do it, 2026-11-24):** two production runs of «جهّز 10 أزواج». Every phrase in the emails and kit covers maps to a master clause, the posting, an onboarding answer or a computed value (experience years 6/3/4/8 recomputed from the dates); 0 invented claims. The model layer had produced only 3 accepted pieces (all faithful: a summary without «Mechanical», «General Accountant» from the customer's own title, a whyMe built from title + degree + field) because of the thinking-budget bug; a re-run after 71ffe05 is the remaining check of the model layer itself.
- **Known limits:**
  - Chromium writes Arabic in visual-order presentation forms; pdf.js accepts it with a warning, and poppler gives the strict check (§9).
  - DECISIONS #40 per-provider caps are not built; evals need a funded provider.
  - An interrupted master build can leave a draft PDF until the purge.
  - Subject «Subject: …» found on the live demo was fixed in round 1 (F3).
- **Exit gate (owner):** read the 10 pairs in «تفصيل السيرة» → «جهّز 10 أزواج» and confirm no invented claim.

**Build plan 2026-11-23** (DECISIONS #37, #38). Code lives in `src/lib/sanad/cv/`; one commit per task.

| Task | What |
|---|---|
| I-T1 | **Master CV.** Copy-only extraction from the customer's own CV, using the paid budget and Sanad providers only. Every text leaf is a clause `{id, lang, text, kind, verbatim}`, checked by code against the CV's text layer. Stored in `sanad_cv_masters` (versioned and hashed). Mapped to a cv-v2 Profile + Document and rendered by `renderCvPdf` (ATS preset, no photo, Sanad concurrency 1). The page rule comes from years. The PDF goes to private storage. Covered by purge, erasure and the authz matrix. |
| I-T2 | **Job brief + code tailoring.** A cached brief per posting: the `parse.ts` fields (language, subject instruction, requested fields) plus code keywords (roles, skills, certificates, post terms). Code-layer selection: the best of the customer's own titles; experiences stay reverse-chronological; bullets, skills and certificates are ordered by relevance; trimmed to the page budget. ATS coverage before and after, via `computeAtsScore` with `ctx.jd`. |
| I-T3 | **Claim validator (I3) + PDF gate (I4).** A provenance validator: each segment must be a template, a clause, a job field or an answer, plus an independent scan for numbers, dates, contacts, Latin tokens, vocab, employers, degrees and seniority words. At least 50 planted cases, with 0 misses. The PDF gate runs on the extracted text: every clause and section is present and nothing is added; no presentation-form glyphs; the page rule; a minimum font size; no clipping. |
| I-T3b | **Second gate engine (DECISIONS #43).** poppler (`pdfinfo` + `pdftotext`, `poppler-utils` in the Docker runner) runs the strict text checks: Arabic in logical order, nothing missing or extra, no presentation forms, page count. pdf.js keeps the geometry checks. Both must pass; a disagreement or a missing binary fails closed. |
| I-T4 | **Email + kit + record.** A code-template email, ≤ 120 words, in the post's language, with the exact subject instruction and the requested fields from onboarding answers; a missing answer → `needs_answer`. Kit text. The `sanad_tailored/{applicationId}` record: versions and hashes, and any change invalidates validation and approval. `prepareApplication()` for Phase J. |
| I-T5 | **Model layer.** A tailored summary, up to 6 bullet rewrites and one "why me" email sentence. Each cites clause ids and is validated; a failed piece falls back to the original. Translation per master version and language, held for one bilingual review. |
| I-T6 | **Master approval in the funnel.** After apply consent → stage `cv_review` → PDF to the customer → «1 تمام» → `active`, or «2 عدّل» → correction (≤ 3 rounds). A `document` reply kind for the simulator and the gateway, sent as private bytes and never by URL (S12). |
| I-T7 | **Admin page «تفصيل السيرة»** + I5 eval scripts. Synthetic CVs × real pool posts: the master, the tailored PDF, the email, the kit, validator results, ATS before and after, model changes vs fallbacks; translation and master review actions. This is the tool for the exit gate. |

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

### Phase J — Daily loop · L ✅ built, inert (all switches off; production forced dry)

**Status 2026-11-24** (the handoff to the next phase):
- **Built** (Codex implemented J-T0..J-T6 from Claude's briefs; Claude reviewed every diff and ran every suite):
  - 7cf9a1b, e9abcec J-T0 CI gate · 8b9b8c4 J-T1 digest · 841fbe5 J-T2 send queue + dry sender · 70e7cf5 J-T4 summary, kits, bounce, weekly · 9cd33b3 J-T3 autopilot · 6e562b9 J-T5 status page · 81a4783 J-T6 simulated week, admin «متابعة اليوم», simulator day.
  - 71ffe05 Gemini thinking budget (model layer returned nothing) · e327592 KPI query limits (outside Sanad: «اليوم» money sources were failing on limit 20001).
  - c69b97f review round 1 fixes — **written by Claude**: Codex hit its weekly cap (back 2026-11-29 13:08); the owner chose Claude-written fixes reviewed by Gemini over waiting.
- **Switches** (`sanad_config/daily`, admin page `/dashboard/sanad/daily`, each flip audited): `enabled`, `sendEnabled`, `autopilotEnabled`, `statusPageEnabled`, `testScope`. All default false. Production also forces the dry mail sender (until Phase C) and dry WhatsApp for digest/summary/kit entries.
- **Rules later phases rely on:**
  - **The only mail boundary is `SanadMailSender`.** Phase C replaces `dryMailSender` in `selectMailSender` (one commented line) with the Gmail sender; nothing else may call a transport. The queue re-prepares each item and sends only `ready` + `approval.contentHash === contentHash` + the hash the digest listed.
  - **Consent words:** only «1» bound to a delivered autopilot offer (or «شغّل التلقائي» after one) turns autopilot on; «تمام/اه/موافق» never do (#55). The offer never rides in a weekly summary, so «1» is never two things.
  - **One open number list:** a pending bounce question (one number, same day, 2 h) → today's digest until the 19:00 summary turn → the weekly list after it on the last working day.
  - **Proactive cap counts turns:** the digest and the summary are the 2 a day; all entries of one turn share a slot.
  - **Suppression is scoped:** a live bounce writes `sanad_suppressed_inboxes/<inboxKey>` (blocks every scope); a staff test bounce writes `test__<inboxKey>` (test allocations only).
  - **Kit delivery** is recorded from a delivered ack, applied by `deliverKit` in its own transaction, retried by the cron.
  - **Status link:** HMAC on the file-link keys with domain separation, 7 days, one live link per customer, every request re-checks runtime, switches, revocation, subject and STOP/erasure.
- **Reviewed:** Codex reviews were blocked by the cap. Claude's own pass + Gemini ×3 (`j1-gemini*.md`, 37 findings) + Gemini on the fix diff (`j2-gemini.md`, 3). Claude verified each: 11 confirmed and fixed in c69b97f; refuted by reading or probing the code: Arabic-Indic digits (already normalised), «لأ»/«لاء» (normalised), summary id mismatch (`summaryIdFor` = `digestIdFor`), the offer's `offeredAtMs` (set at commit), the dry path "starving" (fixed by paging, not by state changes: dry must never touch the ledger), the STOP gate in dispatch (time-ordered by design, and proactive entries are separately refused on a stopped/erased funnel stage), purge paging (a `startAfter` snapshot cursor is a field-value position, valid after the document is deleted), and others in the review files. **Owed:** a Codex xhigh review of Phase J after 2026-11-29 (`prompt-j1-codex-{a,b}.md` are ready).
- **Tests:** `npx tsc --noEmit` clean; 98/98 unit suites; 31/31 emulator suites (the digest and dispatch suites each flaked once under full load and pass alone, 3/3).
- **Live:** deployed, inert. The CI `checks` job gates every deploy.
- **Known limits:**
  - Holidays come from `DEFAULT_EG_HOLIDAYS` in code; the ledger's working-hours check does not receive a holiday set from config.
  - Before real sends (Phase C): the send state document keeps yesterday's `attempts` (only the gap draw uses it; the day cap uses `attemptsToday`).
- **Exit check (owner):** in `/dashboard/sanad/sim`, «جهّز وظايف وهمية» → «القائمة دلوقتي» → reply «1» → «الملخص دلوقتي», and read the messages.

**Build plan 2026-11-24** (DECISIONS #53–#57). Code lives in `src/lib/sanad/daily/`; one commit per task. Phase C (Gmail) is not built, so every send goes through a `SanadMailSender` interface whose only implementation until Phase C is **dry** (#53).

| Task | What |
|---|---|
| J-T0 ✅ 7cf9a1b, e9abcec | **CI gate (#49).** A `checks` job (tsc + Sanad unit suites) in the deploy workflow; reports first, then the deploy `needs` it once it is green on Linux. |
| J-T1 ✅ 8b9b8c4 | **Digest (J1).** At 09:00 Cairo on working days, after the 08:45 allocation run: one digest per active customer from that day's `reserved` items, each prepared with `prepareApplication`. A `digest` funnel input runs through the existing runner and lease; its reply goes to the outbox as `proactive`. An immutable `sanad_digests/{convId}_{ymd}` maps numbers → `applicationId`s. Delivered/read ack → `markDigestDelivered`. Replies «1 3» / «كله» / «لا» map to that digest only (`markApproved`); a reply to an older digest gets a clarifying question. |
| J-T2 ✅ (this commit) | **Send queue (J3).** A cron picks approved email items inside working hours, re-runs `prepareApplication` right before each send (F10), re-checks MX + suppression, then `authoriseSend` → sender → `completeSend`. Random 8–25 min gap per customer, ≤ 5 a day (H4). Kill switch `sanad_config/daily`. |
| J-T3 ✅ (this commit; ran after J-T4) | **Autopilot (J2).** Its offer and held-items notice ride in the 19:00 summary, after the day's digest has closed, so a bare «1» can never mean both "job 1" and "turn autopilot on" (it would be Gmail-send consent). Offered once a customer has 5 distinct approvals; on only after an explicit «1» (#55). Email items with `needsApproval = false` and score ≥ 80 are listed as «هيتبعت تلقائي الساعة …»; the cancel window is 2 h from a delivered/read ack of that digest; no ack → held to the next digest; 2 days with no ack → staff alert. |
| J-T4 ✅ (this commit) | **Bounce + evening + weekly (J4, J5).** «الإيميل رجع» suppresses that inbox for everyone and cancels its queue. 19:00 summary: sent today, held items waiting for «كله» or numbers, and the day's approved kits (`deliverKit`). Thursday report + «حد كلمك؟» → `recordOutcome`. |
| J-T5 ✅ (this commit) | **Status page (J7).** A signed, expiring, rotatable link with no PII in the URL: today's items, sent, held, kits, outcomes. |
| J-T6 ✅ (this commit) | **Simulated week (L3)** on fakes across DST and holidays, plus the admin view of digests and the send queue. |

- **J1 Digest at 09:00 Cairo:** numbered items, each labelled email or kit, with an immutable mapping. «1 3» and «كله» bind to that digest only, and stale replies get a clarifying question.
- **J2 Autopilot**
  - **Eligible jobs:** **email jobs with recruitment authority only** (S11). It starts after 5 distinct approvals, for a score ≥ 80.
  - **Cancel window:** 2 hours from a verified delivered or read ack. No ack → autopilot holds.
  - Gemini's X10, which proposed dispatching anyway, is rejected: the customer must have seen the digest.
  - **Nothing is dropped silently** (V8):
    - held items move to the next digest;
    - the 19:00 summary tells the customer, inside the 2-message allowance, that today's jobs are waiting for their «كله» or numbers;
    - no ack for 2 days in a row raises a staff alert, because it may be a webhook fault.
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

### Phase K — Admin + safety · M ✅ built, inert (K-R done: Codex reviews of C, J, K fixed)

Operational response: [suspected data breach runbook](INCIDENT.md) (owner contacts and counsel validation pending).

**Status 2026-11-26** (the handoff; built by Claude in one conversation, because Codex was capped, #65):
- **Built:** 73295fe K-T1 kill switches · d53ebe3 K-T2 quality review · 0667aa9 K-T3 deletion · 01f6185 K-T4 metrics · K-T5 acceptance matrix (with the fix for the metrics date column).
- **Pages (admin):**
  - «أمان سند» `/dashboard/sanad/safety`
  - «مراجعة جودة سند» `/dashboard/sanad/review`, for admins and the configured reviewers
  - «أرقام سند» `/dashboard/sanad/metrics`
  - All three are linked from «متابعة اليوم».
- **Rules later phases rely on:**
  - **Kill.** A new transport or proactive path must call `readCustomerKill` (uncached) in its final check, next to `readSanadRuntimeFresh`. Kill state lives only in Firestore, so both blue/green slots see a flip on their next check.
  - **Review holds reuse `status === 'ready'`.** A new path that sends or delivers must require `ready` plus a matching approval hash. First-3 and sampled items then wait for a person with no extra code.
  - **The reviewer's verdict is bound to `contentHash`** (`sanad_tailored.review`). New bytes need a new review.
  - **A new `sanad_*` collection** goes in `safety/data-inventory.ts` and `DATA_INVENTORY.md` (`sanad-data-inventory` fails otherwise). If it holds customer data, it also goes in the purge.
  - **A new requirement or accepted finding** gets a row in `ACCEPTANCE.md` that names a test case verbatim. `sanad-acceptance` fails on a missing file or case.
- **Reviewed:** Gemini ×3 (`reviews/k1-gemini.md`, `k2-gemini.md`, `k34-gemini.md`). Claude checked every finding against the code:
  - **K-T1:** 6 findings, none real.
    - A kill landing during preparation is caught by the final transport check.
    - A re-kill resets the lift fields by design; every flip is audited.
    - The 200 cap is shown on the page.
    - The route already validates its input.
  - **K-T2:** all 6 fixed before the commit:
    - a separate `review` field, so an earlier customer approval can't hide the reviewer's verdict and a re-preparation can't lose it;
    - held kits that were rejected are now counted;
    - a guard for an empty subject id;
    - two stronger tests.
  - **K-T3/K-T4:** 4 fixed.
    - `find` no longer fails the script under `pipefail` when a file vanishes.
    - Today isn't counted before its allocation run.
    - Shared figures are labelled as shared.
    - The oldest-review age is marked approximate past 200.
  - **K-T3/K-T4, refuted:**
    - the waitlist purge being "inverted": it keeps an entry made after the request, by design;
    - `env` undefined in the runner;
    - `requestMs` undefined;
    - a UTC `dayKey`: it is Cairo;
    - an inventory "missing" collection.
  - **K-R (2026-11-26):** Codex's weekly cap reset early, so the owed xhigh reviews of C, J (a + b) and K ran the same day: 46 findings in total.
    - **Triage:** Claude checked each one against the code (`reviews/ckj-codex-triage.md`, DECISIONS #72–#74).
    - **Fixed by Codex**, in tasks F1–F7: the quoted reply to an older list; grammar (negative emoji, invisible marks, «وقّف التلقائي.», «قدّمت N», «قدمت على 2»); kits revalidated before transport, with the link in the PDF caption; Thursday kits in the outcome list; a final authorisation inside the Gmail sender, so a late kill or a Gmail failure returns the email to `reserved` with its approval; a persistent queue scan; `grantInUse`; Gmail disconnect as a control input; the atomic waitlist delete; strict Phase K inputs; the simulator kept out of live metrics; a stricter acceptance test; media prune age 72 h.
    - **Fix diff re-reviewed** by Codex xhigh and Gemini (`reviews/ckj-fix-*.md`). Its follow-ups were fixed in F6–F7.
    - **Deferred:** 21 rare races and edge cases, each listed with its reason.
  - **Rules added by K-R:**
    - **Quoted replies.** A WhatsApp "Reply" carries a hashed `quotedRef`. Digests, summaries, kit messages and the bounce question record theirs at dispatch (`messageRef`, `kitRefs`, `bounceClarify.messageRef`). A quoted reply binds only to the list it quotes; anything else gets «تقصد أنهي؟».
    - **Mail senders.** They return `aborted` for anything that fails before the HTTP request. The queue then returns the item to `reserved` with its approval (`cancelAuthorisation`), unless a STOP, erasure or subscription end makes the release final.
- **Tests:**
  - `npx tsc --noEmit` is clean.
  - 110/110 unit suites pass.
  - 37/37 emulator suites pass in one full run. The simulated-week suite takes about 50 minutes.
  - Acceptance matrix: 38 ids, 90 evidence rows found verbatim in their tests, 3 manual (G14; S5, the 99 week; S8, legal).
- **Live:** deployed (all K deploys green) and inert: the runtime is dry, and real sends need all four conditions.
  - Tried on production: the three pages load.
  - The «آخر 5 أيام» date was stuck to the next column; fixed in K-T5.
  - The window could not go below the screen's 1568 px, so 1366 wasn't checked.
  - VPS: the prune script and its cron are installed. Its first run deleted 1780 of 99's cached files (815 MB → 4.4 MB).
- **Known limits:**
  - **No reviewer is configured yet.** Every first-3 or sampled item waits until an admin ticks the reviewers in «مراجعة جودة سند».
  - **Metrics gaps:**
    - Moderator minutes (O6) aren't recorded.
    - The review-queue age is approximate past 200 items.
    - LLM cost per subscriber is computed for live customers only.
  - **Backups:** a purged row can survive up to 60 days after a request (30-day purge plus 30-day backups). `DATA_INVENTORY.md` says so.
  - **Quoted replies are tested on fakes only.** WAHA's quoted id (`replyTo.id`) and its send result (`true_<chat>_<key>`) are expected to share the message key, and the hash strips the prefix. Confirm with one real quoted reply during the staff test. A mismatch is safe: the customer gets «تقصد أنهي؟», and nothing is approved.
  - **The global kill stalls erasure.** While the global kill is on, the worker does not process erasure, so Gmail revocation and the purge request wait for the lift (Codex K6, deferred). Erasure has 30 days.
- **Exit check (owner):**
  1. In «مراجعة جودة سند», open the settings and tick آيات/آية as reviewers.
  2. In «أمان سند», check that dry mode is on. The per-customer kill can be tried once a test subscriber exists (none today): kill, then lift, and check the audit.
  3. Read the manual rows in `ACCEPTANCE.md` (G14, S5, S8).

**Build plan 2026-11-26** (Claude). One commit per task; everything stays inert. New code lives in `src/lib/sanad/safety/`, `src/lib/sanad/review/` and `src/lib/sanad/metrics/`.

**Already in the code (checked 2026-11-26):**
- **Global kill.** `SANAD_KILL` (env) and `sanad_config/runtime.killed` are read uncached (`readSanadRuntimeFresh`) right before both transports: the WhatsApp dispatcher (`gateway/dispatch.ts` `check()`, re-run inside `beforeSend`) and the mail queue (`daily/send.ts` `blocked()`, before `authoriseSend` and again before `sender.send`). **Missing:** no dashboard control writes `killed` or `dryRun`, and there is no per-customer kill.
- **Erasure.** «امسح بياناتي» rotates the subject and revokes its files at once (`funnel/runner.ts`). The purge runs at 30 days (`funnel/purge.ts`) and is also the 89-day retention path. **Missing:** Gmail is revoked only at the purge, not at the request; `ERASED` does not say that sent emails stay in the Sent folder; nothing lists every place the data lives.
- **Holds.** The ledger's `needsReview` exists only for content changed after approval and for ambiguous sends. Brief G12 (hold 5% + each customer's first 3 CVs for a person) is not built.

| Task | What |
|---|---|
| K-T1 ✅ | **Kill switches (K1, R10).** Page «أمان سند» `/dashboard/sanad/safety` (admin): global kill (`sanad_config/runtime.killed`), the dry switch (`runtime.dryRun`; it lists the four real-send conditions, and leaving dry needs typed confirmation), and a per-customer kill (`sanad_customer_kills/{convId}`, fixed reasons only). Every flip is audited in `sanad_config_audit`. `readCustomerKill` is uncached and sits in the same final checks as the global kill: the dispatcher `check()` cancels that customer's entries (`customer_killed`, other customers unaffected), the mail queue skips before preparation and blocks pre + final, and digest, summary, autopilot and the allocation snapshot skip the customer (#68). Kits need no extra gate: they ride in the summary, whose dispatch is blocked. Test `sanad-emu-safety-kill` uses two slot instances, with kills flipped between claim and transport. |
| K-T2 ✅ | **Review operations (K3, G12, R10 audit queue).** Config `sanad_config/review` (admin edits it on the page): reviewer uids, on-duty hours 10:00–18:00, `samplePct` 5, `jobSamplePct` 5. Preparation already held the customer's first 3 (`first_three`, Phase I); it now also adds `sample` (deterministic hash of the application id). The verdict lives in `sanad_tailored.review {verdict, contentHash}`: approve → `ready` + `approval.by = 'reviewer'`; it survives a re-preparation of the same bytes, new bytes need a new review, and a rejection of the same bytes sticks. **Holds** come from the existing gates: the queue, autopilot and the summary send or deliver only `ready` records, so nothing goes unreviewed, and with no reviewer items wait. A kit still under review at 19:00 keeps its slot once, until the next working day's summary (`kitHeldForYmd`); the summary says «لسه بيراجعها فريقنا». **Reject** (fixed reasons) → record blocked + allocation released (`review_rejected`; the mail queue finishes a release that did not land) and the summary counts it. Log `sanad_review_log` (ids and enums only). Page «مراجعة جودة سند» `/dashboard/sanad/review`: the API admits admins and the configured reviewers only. It shows the post, the PDF (5-min staff link), the email or kit, and the customer's own clauses. B6 audit: a non-blocking 5% sample of the last 7 days' job decisions, marked ok / wrong + reason (`sanad_job_audits`). |
| K-T3 ✅ | **Deletion (K4).** Built: `DATA_INVENTORY.md` + `safety/data-inventory.ts`, where every `sanad_*` collection has a rule (unit test `sanad-data-inventory` fails on a new unlisted one). Gmail is now revoked at the request (#71). The `ERASED` reply has the Sent-folder sentence. The purge also deletes the waitlist entry. The `deploy/vps/waha-media-prune.sh` cron deletes 99's WAHA media after 72 h (#66, #73). Backups: managed 30 days + export bucket lifecycle 30 days (checked). Test `sanad-emu-erasure`. Plan as written: |
| K-T3 (plan) | **Deletion (K4).** `docs/sanad/DATA_INVENTORY.md`: every collection, bucket, host folder, log and backup that can hold Sanad data, who deletes it and when. Code: Gmail revoked at the erasure request (purge retries); `ERASED` copy gains the Sent-folder sentence; any collection the inventory finds outside `purge.ts` is added. Emulator test: seed every Sanad collection for one customer → erase → purge → only the documented proofs remain (consents, hashed events, tombstones). Ops: a host job deletes 99's cached WAHA media older than 1 h, without a WAHA restart (#66). Earlier public R2 copies from the sales era stay with sales (#67). |
| K-T4 ✅ | **Metrics (K2, R10).** Built as «أرقام سند» `/dashboard/sanad/metrics` + `metrics/view.ts`, live/test switch. Spend, 99's counter, the review queue and kills are shared by both scopes and labelled so. Today counts only after its allocation run is complete. Test `sanad-emu-metrics`. Plan as written: |
| K-T4 (plan) | **Metrics (K2, R10).** `/dashboard/sanad/metrics` (admin), one bounded route: O1 per working day (email and kit apart), O2, O3, O4 by activation cohort at day 14 (unresolved apart; < 20 sends → owner review), O6 (LLM ledger + JSearch requests; moderator minutes shown as unknown), O7 (reuses the funnel report), 99's counter today (`gateway_autosend_limits` by kind vs caps, halt), spend vs caps (per provider, free sub-budget, 50/80 %), the review queue and its age, kills in force. Every metric shows its unknowns separately; the two brief §12 kill criteria are flagged. |
| K-T5 ✅ | **Acceptance matrix (K5).** Built: `ACCEPTANCE.md` + unit test `sanad-acceptance` (every id R1–R10, G1–G16, S1–S12 covered; each row's case text must appear verbatim in the named test file; manual only for G14, S5, S8, and S5/S8 also need a coded row). Plan as written: |
| K-T5 (plan) | **Acceptance matrix (K5).** `docs/sanad/ACCEPTANCE.md`: R1–R10, G1–G16, S1–S12 and every accepted review finding → the test file and case that prove it. A unit test checks that every referenced file and case exists; gaps get tests. Exit = the matrix's suites are green. |
| K-R ✅ | **Phase review** (Codex xhigh after its cap, with the owed C + J reviews; Gemini low per task). Gemini ×3; Codex C, J-a, J-b, K (46 findings) → F1–F7 fixes, fix diff re-reviewed by Codex + Gemini. |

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

**Runbook: [PHASE_L.md](PHASE_L.md)** (prepared 2026-11-28: owner inputs, switch-on order, day plan, drills, daily S1–S12 check, rollback, log).

- **Staff only,** on 99 through the ownership allowlist (`SANAD_DOGFOOD_IDS`, task L-C).
- **Email recipients** are replaced by a test inbox, failing closed.
- **Drills:** kill switch, STOP, revoke, deletion, 99 halt and resume, crash during send, LLM and search caps hit, a CV request handed off by day and at night.
- **Exit:** zero breaches of S1–S12.

### Phase M — Pilot

- [ ] Before wider launch: complete the [Owner entries required before wider launch](INCIDENT.md#owner-entries-required-before-wider-launch), with restricted evidence for assigned incident roles, stopping only shared line 99, notification approval, a tabletop and dated Article-43 counsel disposition. This does not replace the pilot exceptions in decisions #46 and #15 or require a dedicated number (#30).

- [ ] With the owner's explicit go: move staff ids from SANAD_DOGFOOD_IDS to SANAD_STAFF_TESTER_IDS (empty the dogfood list), then set VPS .env SANAD_LIVE_DELIVERY=true + rollout. Testers keep test subscriptions/test-scope lists; active, unexpired, non-test paying subscribers get live lists.
- [ ] **Before the first real activation:** inventory gateway subscriptions marked `test`, distinguishing staff/simulator fixtures from accounts retained for live use. End any active test entitlement on each retained account before a fresh live activation with a new activation key and the normal payment controls. Active test subscriptions cannot renew into live subscriptions; do not convert them by changing the test flag.
- **Enrolment** (Y11): past buyers hear about Sanad only through a channel where their permission is recorded:
  - an ad;
  - a reply inside a conversation they started;
  - a status post.
- **Sanad sends no unsolicited invitation.** Enrolment starts when the customer sends the invite code. Sanad records that inbound event, then asks separately for processing consent and proactive-message consent.
- **The first week is the 99 week (E7, D7).** Its thresholds are approved by the owner before exposure, and D7 blocks any expansion.
- Seats come from the Phase B seat rule, and the guarantee follows the track (#32).
- S1–S12 are reviewed daily, and the kill criteria come from brief §12.
- ~~More than about 80 lifetime Gmail users needs Google verification done.~~ Done 2026-12-22: no Google user cap any more.

---

## 5. Execution order, critical path and sizes

**Order:** A ✅ → **B** → **D** → **H-core** → **F + G** (simulator) → **E** (99) → **H** → **I** → **J** → **K** → **L** → **M** (its first week is the 99 week).

C (Gmail) runs in parallel from B.

| Phase | Size | Needs before start | Owner/outside dependency |
|---|---|---|---|
| B | L | A | JSearch key reset; Telegram list |
| C | L | A (parallel) | GCP projects, DNS, Search Console |
| D | M | A | Paid-tier status of accounts |
| H-core | M | B | — |
| F + G | L + S | B, D, H-core | A funded paid provider for D6 |
| E | L | F, G | 99 webhook re-registered with `message.ack`; moderators briefed on «تفعيل سند» / «رجّع لسند» / «حوّل لسند» |
| H | M | E | — |
| I | L | D, H | Anthropic key funded (evals) |
| J | L | C, E, H, I | Verification video + submission |
| K | M | J | — |
| L | 5 days | K | Staff volunteers |
| M | — | L, seat rule, E7 thresholds approved | Legal filing in progress; JSearch paid plan; accountant price (#32) |

**Rough total: ≈ 40–48 engineering days before dogfood.**
- The container and the 99 cutover are gone.
- Safe sharing of 99 with sales (E1–E5) costs back about 2–3 days of that saving.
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
| ~~Google verification (2–6 weeks, third-party estimates)~~ approved 2026-12-22 | ~~> 100 lifetime Gmail users~~ no longer blocked |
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

None open. Q1, the guarantee for accountants, was answered as option B on 2026-11-21 (DECISIONS #32): a separate guarantee for accountants in which kits count. The accountant price is in §9.

---

## 8. Risks

| Risk | Phase | Mitigation |
|---|---|---|
| **A ban on 99 hits sales too** (it is a sales number) | E | Shared counter + Sanad sub-cap; proactive messages only to subscribers; Sanad pauses on the failure halt; the 99 week before expanding |
| **CV sales on 99 drop** because Sanad answers first | E | One routing question, CV → handoff at once, the E7 baseline comparison, the owner's review before expansion |
| Sanad grabs a live sales conversation | E1 | Pre-go-live chat inventory; unknown history → sales; ownership decided in the first save's transaction |
| Sanad data reaches a free AI after handoff | E3 | Restrictions stay attached to Sanad-origin data; every AI history reader enforces them |
| Campaigns or follow-ups hit Sanad customers | E5 | Excluded at selection and dispatch; one STOP handler |
| Email-apply supply is very low | B, F | Honest pitch (#29), kits, Telegram, forwards; email share reported; guarantee by track (#32) |
| A fake job or wrong inbox gets a CV from a customer's Gmail | B6, J | S11 recruitment authority, blocklist, approvals, autopilot only after 5 approvals, audit |
| Free previews eat the budget | F | Sub-budgets, one preview per number, input limits, cache-only fallback |
| Public media URLs for CVs | E2, K4 | S12 private path; old public copies in the K4 inventory |
| Source terms (Wuzzuf via Apify) | B8 | Off until a measured gap; kill switch |
| Single upstream (JSearch and SerpApi both use Google for Jobs) | B | Telegram, forwards, Apify |
| Validator misses a recombined claim | I | Claim-level validation, evals, human review |
| Duplicate send after a crash | C3, E4 | Fencing + `needs_review` |
| ~~Google verification is slow~~ (approved 2026-12-22). Changing scopes or the consent screen needs a new review | C | Do not touch the scopes, name, logo or domains of `cveeez-sanad` without planning a re-review |
| Legal | M | Owner filing; counsel |

---

## 9. Open items not yet decided

> **Note (2026-12-05, audit item B17):** this list is historical — several items below have since been decided or superseded (see DECISIONS.md, including #79 on the 2026-12-01 pricing and #80 closing the R2 item). Check DECISIONS.md before treating any item here as still open.


- Minimum match score (H2): default 60 in `sanad_config/match`; Claude calibrates it with the «تجربة المطابقة» card once the B9 report has 5 working days of data.
- Parser accuracy threshold (I5, proposed 95%).
- CI test step before deploy.
- Search cap and when to leave the free JSearch plan (after B9).
- Sanad's sub-cap on 99 (default 30/day, set from E7).
- Telegram allowlist.
- Other gateway numbers after the 99 week.
- **Arabic PDF text layer (found in Phase I, 2026-11-23).** The cv-v2 renderer (Chromium) stores Arabic as presentation-form glyphs in visual order. The page looks right, but copied or ATS-extracted Arabic comes out letter-reversed, with some words in logical order. This affects every Arabic CVeeez PDF, not only Sanad's. Sanad's PDF gate tolerates it (token-level matching, warning `arabic_visual_text_layer`). A real fix needs a renderer change in both repos (e.g. a ToUnicode/ActualText post-process); this is an owner decision.
- ~~Accountant plan price (DECISIONS #32)~~ — closed by #36: every price is set by the owner on «باقات سند»; accountant plans can't be sold until priced.

**Known limits of the Phase B pool, to close before allocation (Phase H)** — from code reviews B1–B3 (`docs/sanad/reviews/b*-codex.md`):
- **Cross-source double count.** A Telegram post with no employer name is keyed by its apply inbox, and is never matched to a website employer, because an agency's inbox says nothing about the client (B3-R1). So the same job on Telegram and JSearch can count twice in the supply report until the Phase F LLM parse supplies the employer name.
  - *Phase H mitigation (2026-11-23):* allocation never lets one customer apply to the same apply inbox twice within the re-apply window, and each inbox has its own 7-day cap, so a double-counted job can't double-apply a customer. The vacancy cap (3) can still be reached twice across the two records until the employer is named.
- ~~**Folded employers.** When a provisional employer is folded into another (`mergedInto`), the report counts its old vacancies once. Stored postings, vacancies and round pointers keep the old id, so allocation must resolve `mergedInto` before reserving any slot (B3-R7).~~ — closed by Phase H: every ledger operation resolves `mergedInto`, and an employer fold consolidates the allocation ledgers in the same transaction.
- **Soft deadline.** The run deadline is checked between steps. A single slow Firestore transaction can overrun it, which is harmless for a dry run (B3-R5).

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
| — | **Owner** | Sanad inside the existing WhatsApp, on 99 | — | #30, #31 | — | v1.2 |
| 11 | Codex gpt-6.1-sol, xhigh (on v1.2, against the gateway code) | needs-changes; not ready for B | 12 (0/11/1) + W2, W5 unresolved; W7, W10 partly | All. Y4 and Y8 also exposed **pre-existing gateway issues**: the halt is cleared at midnight, and the per-number counter can't separate kinds. Y7 corrected Claude's misquote of the AI window (#31 fixed: the real window is 00:00–09:00 with no active moderator). | — | v1.3 |
| — | **Owner** | Accountant guarantee | — | #32 | — | v1.3 |
| 12 | Codex gpt-6.1-sol, xhigh (narrow, on v1.3) | needs-changes; **ready for Phase B: yes** | 0 new; W2 partly open | W2: publisher count dropped as evidence; authority now needs a job page on the same domain or the curated list | — | v1.4 |
| 12 | Gemini 3.8 Flash, high (on v1.3) | needs-changes; ready for B: no | 8 (2/5/1) + X1, X10 | V1 (replies vs proactive cap), V2 (payment never to the sales AI), V3 (ad leads and no-CV → CV sales), V4 (payment intent → handoff), V5 (dry-run seed), V6 (seniority and discipline), V7 (Telegram employers), X1 (per-track seat rule). V8/X10 adjusted: there is still no dispatch without a seen digest, but nothing is dropped silently. | X10's "dispatch anyway" stays rejected | **v1.4** |

| D-1 | Codex gpt-6.1-sol, xhigh (Phase D code) | needs-changes; funnel-safe: no | 15 (0/13/2) | All 15 (4b63699) | — | fixed |
| D-1 | Gemini 3.8 Flash, medium (Phase D code at 7f0f275) | needs-changes | 7 (2/4/1) | G1–G3 as minor fixes; G5, G6 duplicates of Codex F2, F13 | G4 (bind links to a subject/audience: the signed random link is the capability, and the gateway fetches anonymously); G7 (estimate spend when usage is missing: an ambiguous attempt keeps its reservation, B0) | fixed (e0d7d5d) |
| D-2 | Codex, xhigh (narrow, on 4b63699) | needs-changes | 5 reopened + 1 new major | All (e0d7d5d) | — | fixed |
| D-3 | Codex, high (narrow, on e0d7d5d) | needs-changes | 1 major + 2 reopened | All, fixed by Claude with tests | — | **loop closed** (edge cases only) |
| D-adv | Codex ×3, xhigh, adversarial by area (on 987a6e5) | needs-changes ×3 | 25 (0/24/1): A1–A10, F1–F6, G1–G9 | 23 (A1–A8 except A9, A10, F1–F6, G1, G2, G4–G9) | A9 (delayed reservation across month-end: rare); G3 (an MCP error echoing the caller's own id is not a leak) | fixed (Codex ×2 in parallel + Claude) |
| D-adv | Gemini 3.8 Flash low, split in two (on 987a6e5) | needs-changes ×2 | 15 | New and accepted: image/thinking bounds (X2, X5), link life ≤ 900 s (F07). Duplicates of Codex: X1, X6, F03, F05, F06 | X3 (an unsettled reservation stays counted: fail-safe); X4 (URL claims false); F01, F08 (by design); F02 (Node ignores an options object after a port); F04 (over-redaction is acceptable); F09 (double scrub is harmless) | fixed |
| H-1 | Codex gpt-6.1-sol, xhigh (H-core at f9a3b5b) | needs-changes; preview-safe: no | 15 (0/15/0) P1–P15 | All 15. P12 adjusted: the stated minimum binds allocation; the free preview keeps a 1-year tolerance | — | fixed (6b0730e) |
| H-1 | Gemini 3.8 Flash low, split into parser (A) and matching (B) | needs-changes ×2 | 16 | New and accepted: A-X1 (spelled 11–20), A-X2 (comma split lost the anchor), A-X5 (weak gender words), A-X8 («بدبي»), B-C2 (generic employer words), B-M4 («11–15 سنة»). Duplicates of Codex: A-X6, B-C1 | A-X3 (a vacancy's ranges intersect: conservative by design); A-X4 (false: the regex has the space after «مدينه»); A-X7, A-X9 (no effect for Egyptian users); B-M1 (stable sort over canonical order); B-M2 (missing `ambiguousIdentity` fails closed by design, and the field is always written); B-M3 (cosmetic, near-impossible input); B-M5 (approval is per send, H4/J) | fixed (6b0730e) |
| H-2 | Codex, xhigh (narrow, on 6b0730e) | needs-changes | 6 fixed, 9 partly + 9 new (0/9/0) | P3, P5, P6, P7, P10, P11, P12, P14, P15 leftovers; N1–N5, N7–N9 | N6 (a two-letter brand over-excludes: the safe direction, from the customer's own list) | fixed (a5f9821) |
| H-3 | Codex, high (narrow, on a5f9821) | needs-changes | 15 of 17 fixed + 4 new (0/4/0) | R1 (a per-item cue inside a run), R2 (shared negation over an OR run), R3 (a company's "20 years of experience"), R4 (OR experience routes take the smallest) | N8/P7 again (a non-Egyptian alternative nationality: Sanad's users are Egyptian) | fixed (cb5139f); **loop closed** (phrase-level edge cases only, #23/#33 rule) |
| F-1 | Codex gpt-6.1-sol, xhigh (Phase F at 3911a44) | needs-changes; simulator-safe: no | 15 (2/13/0) | All 15 (6562bef). F3 changed the design: forwards stay private | — | fixed |
| F-1 | Gemini 3.8 Flash low, split in two (medium ran out of output) | needs-changes ×2 | 17 | 8 new: card button text, human-owned erasure, decorated STOP, captions, `preview_failed`, PDF precheck, dedup markers, upload cleanup (1911770) | Fixed-label place field; files already customer data at the boundary; 2nd claim on retry (by design); invisible-character regex (false); short hotlines; one number = one conversation; collecting fallback (by design) | fixed |
| F-2 | Codex, xhigh (narrow, on 1911770) | needs-changes | 16 fixed, 5 partly + 5 new | N1–N5, F7 rest (6e9a1e3, by Claude: Codex at its usage limit) | F5 crash window, F10 rare TLDs, F11 1,000-a-day backlog (rare, §9 limits) | **loop closed** |
| E-1 | Codex gpt-6.1-sol xhigh ×3 by area (on f6e3ccd) | needs-changes ×3 | 37 (1/34/2), heavy overlap | 19 distinct fixes (945ec6c): STOP fence by triggering message, guard right before the HTTP send, halt + pepper in the final check, phone echo privacy, controls with the gate off, lid-list for 'live', input sequence, erasure barrier, controls-only mode off, media retry, campaign/follow-up final re-read, handoff never sales AI while dry, unanswered AI → queue, purge notes, zero-read eligibility, UI refresh | B9 AI minGap 0 (by design); B8, B12 pre-existing campaign/follow-up issues (reported); B10 page split, B11 early acks across processes, B13/A13 mirror replay, C4 erasure during slow AI generation (rare) | fixed |
| E-1 | Gemini 3.8 Flash low, split in two | needs-changes ×2 | 15 | 0 new (the real ones duplicated Codex: phone echo, lid inventory) | G1 reply throttle (by design, V1), AI reader (filter in a file it wasn't given), stale shift-window comment, worker concurrency (lease + order hold), history-created chats stay sales (E1 by design), mirror fence (the dispatcher fences) | — |
| E-2 | Codex, xhigh (narrow, on 945ec6c) | needs-changes | 19 fixes: 9 fixed, 10 partly + 7 new (0/7/0) | Fixed inline by Claude: N1 moderator-action replies floored to WhatsApp's second; N2 erasure barrier by input sequence; N4 control work items even with the gate off (subject rotation + purge scheduling); N6 a failed campaign re-read never skips for good; N7 an erasure purge keeps newer notes | N3 >100 pending while off, N5 staff phone media in a Sanad chat (shown locked, it's on the phone), campaign typing-dwell window and handoff generation window (rare), the accepted per-reminder / per-voice-note reads | **loop closed** (rare edge cases, #23/#33 rule) |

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
| W8, X1 | G3, B9, DECISIONS #32 |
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
| Y1 | E3 (restrictions follow Sanad data) |
| Y2 | E2 private-media router, K4 |
| Y3 | E1 |
| Y4 | E4 shared claimant |
| Y5 | E2 durable work |
| Y6 | E5 |
| Y7 | E3, DECISIONS #31 correction |
| Y8 | E4 health record |
| Y9 | E2 acks, J2 |
| Y10 | E7, D7, Phase M |
| Y11 | Phase M enrolment |
| Y12 | E4 sender identity, G1 |
| W2 (r11) | B6 recruitment authority, S11 |
| W5 (r11) | B5 canonical employers |
| W2 (r12) | B6 recruitment authority (outside the posting) |
| V1 | E4 shared claimant (reply vs proactive) |
| V2 | E3 |
| V3 | F1 |
| V4 | F6 |
| V5 | B3 dry-run seed |
| V6 | B4 seniority and discipline |
| V7 | B5 plain-text posts |
| V8 | J2 |
