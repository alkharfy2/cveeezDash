# Sanad — decision log

Owner's answers to `AUDIT.md` §G, 2026-11-19. A longer English memo was pasted in the same message. Where it differs from these answers (items 2, 5, 6), **these answers are followed** until the owner says otherwise.

## Blocking decisions

| # | Topic | Decision | What it changes |
|---|---|---|---|
| 1 | LLM | **Paid Gemini.** Billing goes on in the dashboard's existing GCP project, with a monthly cap. The owner also asked for a cheaper strong alternative (proposal below). | Customer data must never reach a free tier: Google's pricing page says free-tier content is "used to improve our products". This applies to the **whole dashboard today**, not only Sanad. |
| 2 | WhatsApp infra | **A second WAHA container on the same VPS**, not a separate VPS. **The Sanad number is the company number ending 99** (`gw_cveeez_9b887060`, brand `cveeez`). | Measurements and the conditions it needs are under "Capacity" below. |
| 3 | Payment | For the pilot, keep the **current static Kashier page**. A moderator confirms by hand, then activates the plan. | T-activation is a button that issues the single-use code. No Kashier changes. |
| 4 | CV length | **One page up to 5 years of experience, two pages at most above that.** | The PDF gate takes `maxPages` from experience. Checks are re-implemented on `pdf-parse`. |
| 5 | Git | **Push straight to `main`**, the repo's normal flow. Sanad stays behind `SANAD_ENABLED=false` (default) with `DRY_RUN` on. | No `feature/sanad` branch. Every push deploys, so each commit must leave Sanad inert unless enabled. |
| 6 | Token encryption | **AES-256-GCM**, with the key in the VPS `.env` (`SANAD_TOKEN_KEY`, 32 random bytes, base64). | T5 uses `node:crypto` only; no KMS dependency. |
| 7 | Google | **A new GCP project only for Sanad's Gmail OAuth, plus a separate dev project** for tests. Domain: **`sanad.cveeez.net`** on the VPS (Caddy). | The DNS record and Search Console steps go to the owner before T6 goes live. |

## Correction

The gateway numbers are **company numbers**, not moderators' personal accounts. `AUDIT.md` §A3 is corrected. The header comment in `src/lib/gateway/gateway-autosend.ts` is still wrong.

## Capacity check for decision 2 (VPS, 2026-11-19 21:35 UTC)

| Resource | Value |
|---|---|
| RAM | 7.9 GB total, **2.09 GB available**. Swap is already in use: 1.6 of 4 GB. |
| `waha` (WEBJS) | 4.9 GB for 8 session folders, about 0.6 GB per number on average |
| App slot | 0.63 GB, capped at 1.75 GB. During every deploy both slots run for about 40 s. |
| CPU | 4 cores, load 1.2–1.7 |
| Disk | 27 GB free. The 99 session folder is 1.4 GB. |
| OOM kills, last 14 days | 0 |

**Verdict.** A WEBJS container with two numbers (primary + backup) needs about 1.2–1.4 GB. That would leave about 0.7 GB, and close to zero during a deploy. **It does not fit safely.** It fits if:

- the Sanad container uses a **browserless engine (GOWS or NOWEB)** with a hard `--memory` cap of about 768 MB. The footprint must be measured, and polls and `@lid` behaviour tested, before go-live; or
- RAM is freed or added: the logged-out sessions 38 and 501 are probably still holding a browser each, or the VPS gets an upgrade.

## Number 99

- Today 99 is one of only **two WORKING CVeeez gateway numbers** (63 and 99). 38 and 501 are in `SCAN_QR_CODE`, which means logged out. Moving 99 leaves CVeeez gateway sales on 63 alone **unless 38 or 501 is re-scanned first**.
- Existing 99 customers will keep messaging it. After the move, the Sanad webhook answers a non-subscriber **once** with the sales number and saves nothing else.
- 99 is not the attendance or alert number.
- Sanad still needs a **backup number** (§7.6). It is not chosen yet.

## LLM alternative

Prices are USD per 1M input / output tokens, from the official pricing pages on 2026-11-19.

| Model | Price now | Note |
|---|---|---|
| Gemini 3.6 / 3.8 Flash | 0.75 / 3.75 | **Doubles to 1.50 / 7.50 on 2027-01-01** |
| **Claude Haiku 5.5** | **0.10 / 0.50** | Prompts ≤ 100K tokens (Sanad prompts are about 10K). Batch is half price. |
| OpenAI gpt-6-luna | 0.10 / 0.50 | Higher price above 272K tokens |
| DeepSeek V4.1 Flash | 0.30 / 1.20 (half off-peak) | Processed in China. **Not for CVs** (PDPL cross-border transfer). |

At about 1,500 applications a month, each using roughly 10K input and 2K output tokens:

| Model | Monthly cost |
|---|---|
| Gemini Flash | ~$22 now, **~$45 from January** |
| Haiku 5.5 or gpt-6-luna | **~$3** |

Gemini "thinking" tokens could raise its figure further *(unverified)*.

**Quality is not proven by price.** Before switching, run a bake-off on Sanad's fixtures: 15 job posts plus 5 CVs through Haiku 5.5, gpt-6-luna and Gemini Flash, scored on field accuracy, Arabic quality and fact-validator misses. It costs under $1, but it needs a funded key.

**Proposal:** primary Claude Haiku 5.5, fallback paid Gemini. Both are paid tiers, so neither trains on the data. Owner to decide.

## Side findings (not Sanad)

- **WAHA port 3000 is public.** It listens on `0.0.0.0:3000` and `[::]:3000`, and `ufw` is inactive. The app reaches WAHA through the public IP (`WAHA_BASE_URL=http://169.58.4.4:3000`), so closing the port first needs the app moved to the Docker network.
- **`ATTENDANCE_WAHA_SESSION=gw_cveeez_45f977a6` has no session folder in WAHA.** WhatsApp alerts from `alert.sh` and attendance messages over WAHA are probably not being sent; the local alert log still records them. *(Not verified by a send.)*

## Round 2, 2026-11-20

| # | Topic | Decision |
|---|---|---|
| 8 | LLM | **Claude Haiku 5.5 primary, paid Gemini fallback, after the bake-off.** The Anthropic key comes **last**, once the owner has actually funded it. Until then everything is built and tested against a fake provider. |
| 9 | Sanad WAHA engine | **GOWS** (browserless) with a hard `--memory 768m`. Measure the real footprint and test polls and `@lid` before go-live. |
| 10 | Numbers | The owner re-links **38** using «إعادة ربط» (reconnect), which keeps the session name `gw_cveeez_e895cf80` so its history stays attached. **501 is retired for good** (access lost): the owner deletes it from the dashboard, and the guarded delete archives its record to `gateway_sessions_archive`. 99 moves to Sanad after 38 is WORKING. |
| 11 | Backup number | The owner will send it later. |
| 12 | Pasted English memo | **Not the owner's decisions.** It was copied from another Claude session without being read. Only the owner's own answers count. Anything from it comes back only as a new question. |

**Engineering rule that follows from #1 and #8:** Sanad sends customer data (CVs, profiles, voice, matching, tailoring) **only to paid providers**: Haiku 5.5 and paid Gemini. It never sends it to the free Groq/Zen/NVIDIA steps of `runStructuredWithFallback`. Public job posts may use the existing ladder.

## Round 3, 2026-11-20 (goals for `PLAN.md`)

| # | Topic | Decision |
|---|---|---|
| 13 | VPS memory headroom (safety goal S5) | **≥ 0.5 GB available on the host at peak**, measured during a deploy with concurrent PDF rendering. |
| 14 | Monthly LLM cap (S7) | **30 USD a month** for all Sanad calls, fallbacks included. Enforced before each call. |
| 15 | PDPL (S8) | **The pilot may start while the PDPL licence and cross-border permit filings are in progress.** The owner takes the legal risk; this is not legal advice. |
| 16 | Supply measurement | The owner proposed measuring supply by searching the internet and job sites. A public Telegram sample was done (`PLAN.md` §0). LinkedIn/Facebook automation is ruled out: it breaks the brief's non-goals and LinkedIn's terms. Moderators reading by hand is fine. |

## Round 4, 2026-11-20

| # | Topic | Decision |
|---|---|---|
| 17 | Voice transcription | **Groq Whisper stays the transcriber** for Sanad voice notes. Groq's services agreement (per third-party summaries) forbids training on inputs, and by default it keeps no inference data. Recommended: turn on Zero Data Retention in the Groq console. Zen, NVIDIA and free-tier Gemini remain excluded for customer data. |
| 18 | Scope and pilot size | **Full scope before the first real customer** (no reduced pilot): autopilot, Day-0 and the status page all ship. **The owner delegated pilot size and the decisive metric to Claude**, to be fixed after Phase B: seats per track from the seat rule, engineers only if accountants fail it, decisive metric O2 ≥ 40% at day 30, early stop on O4 < 4% at day 14. Revenue per conversation (O5) is post-pilot. |
| 19 | Reviewers | **آيات (primary) and آية (backup)**, 10:00–18:00 Cairo on working days. Primary/backup order follows the owner's message. |
| 20 | Deletion | «امسح بياناتي» → purge after **30 days**; only a log without personal data (hashed ids) is kept as proof. |

## Round 5, 2026-11-21

| # | Topic | Decision |
|---|---|---|
| 21 | Freshness | **Friday, Saturday and Egyptian public holidays don't age a post.** "Fresh" = posted less than 72 hours ago, counting working days only; the 10-day maximum stays in calendar days. Customer-facing copy says «وظايف جديدة من آخر 3 أيام شغل». |
| 22 | Gmail scopes | **`gmail.send` + `openid` + `email`.** The identity scopes are non-sensitive; they let Sanad store the connected address and use it as the verified email fallback. The callback rejects any other scope set. |
| 23 | Email extractor review | **Closed by the owner** after 9 rounds: rare RFC syntax (quoted local parts, comments, obsolete forms) is out of scope for now. Safety rests on: strict whole-token extraction (48 regression cases), auto-fill only with exactly one valid address and no other `@` in the post, and moderator approval of every job. |

## Round 6, 2026-11-21 (PLAN v1.0 Phase B rejected)

The owner rejected PLAN v1.0 Phase B (moderators type jobs in by hand) as not automatic enough. The owner set the customer flow:

1. CV.
2. Profile card «انت: …» with the roles that fit.
3. Confirm or edit.
4. 3 matching jobs.
5. «تحب تشترك؟»
6. A moderator handles payment.
7. Sanad marks the number as paid. Until then Sanad answers very briefly and does nothing else.

Jobs come from search APIs, and search results are cached.

| # | Topic | Decision |
|---|---|---|
| 24 | Job sources | **JSearch is the primary source.** The other sources are SerpApi as backup, public Telegram channels, customer forwards, and **Apify scrapers for Wuzzuf, Bayt and Tanqeeb**. **No LinkedIn Job Search API.** The owner accepts the risk that Wuzzuf's terms allow its content for personal, non-commercial use only. This replaces the brief's rule that jobs come from moderator entry. |
| 25 | Jobs with no apply email | Sanad sends an **apply kit**: a CV tailored to the job plus the link, and the customer applies. The job is labelled that way from the first message. |
| 26 | Free preview | Sanad shows 3 jobs. **Contact details are hidden on two and shown on one** as proof. Each number gets one free preview. |
| 27 | Moderator job review | **None: jobs are checked by code only.** This replaces the brief's "moderators check every job in v1". Default compensating controls, set by Claude: <br>• the existing code checks: verbatim email, MX, fee and scam detection, freshness, duplicates; <br>• a job whose apply address is on a free-mail domain (gmail, yahoo, hotmail, outlook) is never sent automatically, and the customer approves it; <br>• the customer approves the first 5 applications (brief §4); <br>• a random audit. |
| 28 | Non-subscriber data | Deleted **90 days** after the last message. The owner wrote "4-ب" twice; the second one is read as 5-ب. |
| 29 | The paid promise | One honest pitch for every track: «بدوّرلك كل يوم وبفصّل CV لكل وظيفة. اللي بالإيميل بقدّم عليها بنفسي، واللي على المواقع ببعتلك الملف واللينك وتدوس تقديم». Sanad never says "I'll apply for you" about a job that has no apply email. |

**JSearch spike (2026-11-21, 32 of the 200 free requests):**

- **Queries:** 15, run with `country=eg` and `date_posted=week`.
- **Raw results:** 176 job ids. After merging the same title and employer, **65 distinct accounting vacancies and 78 engineering**.
- **Fresh (≤ 72 h, calendar):** 37 accounting and 39 engineering.
- **With an apply email in the description:** **1 accounting (≈2%) and 9 engineering (≈12%).** After duplicates: about 4 fresh engineering email vacancies in 72 h and 1 accounting.
- **Publishers:** Wuzzuf 41, Trabajo 23, LinkedIn 20, BeBee 17, Tanqeeb 10, and others. Wuzzuf and Tanqeeb jobs already arrive through JSearch.
- **Data quirks:**
  - the posted date is only a relative Arabic string («قبل يومين»), precise to the day;
  - `job_country` and `job_city` are usually empty, and the location is Arabic free text;
  - the same vacancy appears under several publishers, for example one job three times.
- **Meaning:** JSearch gives enough jobs for the free preview and for apply kits. But jobs Sanad can apply to by email are rare: about 1–2 a day for engineers and close to none for accountants. Email-apply supply still comes mostly from Telegram and Facebook posts (`PLAN.md` §0).

## Round 7, 2026-11-21 (Sanad inside the existing WhatsApp)

The owner proposed running Sanad on the dashboard's existing WhatsApp instead of a separate number and container. Sanad owns the conversation. If the customer asks for a CV to be made, the conversation goes to a moderator; otherwise Sanad asks and continues. No number is removed.

| # | Topic | Decision |
|---|---|---|
| 30 | Where Sanad runs | **On the existing gateway (WAHA) session of number 99, which stays a sales number too.** There is no Sanad container, no GOWS, no 99 cutover and no backup number. This supersedes #2 (second container), #9 (GOWS) and the 99 move in #10. 38 still gets re-linked for sales, but Sanad no longer waits for it. After a measured week on 99, other gateway numbers are a new owner decision. The official 011 line is out for now: it allows proactive messages outside 24 h only through paid, Meta-approved templates. |
| 31 | Handoff | **Inside the same conversation, in the existing inbox.** A request to make a CV goes to the normal sales flow, **"as today"**: <br>• a moderator when one is active; <br>• the sales AI only inside its existing window when no moderator is active. Per `ai-policy.ts`, that window is **00:00–09:00 Cairo**, set by the owner on 8 Oct 2026. <br>The subscription payment is handled the same way. This answers PLAN v1.1 §7 Q1. **Correction:** when Claude asked, it misquoted the AI hours as 16:00–08:00 from an old note. The owner's choice was "as today", so the real policy applies. |
| | | **Amended by #120 on Dec 18, 2026** for Sanad CV handoffs and unanswered queues. |

| 32 | Guarantee by track | **Engineers:** the brief's guarantee stays, 30 Gmail applications in 30 days or the plan is extended; kits don't count. **Accountants:** a separate guarantee, «30 وظيفة مناسبة بملف مفصّل لكل واحدة», which counts delivered kits that passed the validator plus successful email sends, **possibly at a different price**. The accountant price is open, and the owner sets it before sale. |

| 33 | Phase B code review | **Closed by the owner after 4 Codex rounds and 1 Gemini round** («الحالات النادره فكك منها»). <br>• **Findings:** 27, then 13, then 3, then 2. Every critical and major one was fixed and has a test. <br>• **Deferred:** the remaining rare cases and the limits listed in `PLAN.md` §9 are closed before allocation (Phase H). <br>• **Go-live:** the daily dry collection is enabled on production, as the owner approved. |

**Engineering consequences** (Claude, from the code, 2026-11-21):
- **One shared send counter:** gateway sends share one per-number daily counter (`claimNumberSendSlot`, 80 a day), which the AI and campaigns already share. Sanad's replies and digests claim from the same counter, under a Sanad sub-cap.
- **Sales AI stays silent:** the sales AI already skips conversations marked `escalated`, `optedOut` or `aiPaused` (`gateway-ai.ts:292`). A Sanad-owned conversation must be skipped the same way by the AI draft and by heat classification. Classification calls an LLM on the text.
- **Private media:** inbound gateway media is stored on R2 under a **public** URL (`waha-client.ts:247–258`). This affects every gateway CV today, not only Sanad. Media in Sanad-owned conversations must go to private storage instead.

## Round 8, 2026-11-21 (manual run + how phases are built)

| # | Topic | Decision |
|---|---|---|
| 34 | Manual collection | **Admin button «شغّل التجميع دلوقتي»** on `/dashboard/sanad/supply` (d07a535), so testing doesn't wait for the cron. Same run as the cron minus the working-day gate; the cap, the provider quota and the per-day search cache still apply (the first press in a Cairo day costs ≤ 20 JSearch requests; later presses that day are free). |
| 35 | How phases are built | **One phase per Claude conversation; Codex implements; Codex + Gemini review; Claude leads** (plans, writes briefs, checks every diff, runs tests, triages findings, commits, deploys, reports). Gemini reviews only and never writes fixes. Details: `WORKFLOW.md`. |

## Round 9, 2026-11-22 (Phase G)

| # | Topic | Decision |
|---|---|---|
| 36 | Plan prices | **Prices are not fixed.** Every plan's price is config that the owner edits from the dashboard («باقات سند», `/dashboard/sanad/plans`). The activation charges the plan's price at that moment, recorded in the activation and the sale; a later change doesn't touch existing subscriptions. A plan with no price can't be sold. This closes the "accountant price" item (#32, PLAN §9): the owner sets it on the page whenever ready. Seed values: engineers 990 / 750 (renewal or past buyer) from the brief; accountants empty until the owner sets them. |

## Round 10, 2026-11-23 (Phase I)

| # | Topic | Decision |
|---|---|---|
| 37 | Source of the CV Sanad tailors from | **Sanad builds a "master CV" automatically from the customer's own CV** (owner chose option أ). It copies the customer's own wording into an ATS layout; it doesn't write new content. The customer gets it as a PDF on WhatsApp and must approve it («1 تمام / 2 عدّل») before any application. It is stored in the cv-v2 shape, so a designer-made version can replace it later without a rebuild. A designer task per subscriber (option ب) was not chosen. |
| 38 | Tailoring quality | Owner: the CV build must be **strong, fitting and genuinely tailored to each job**; Claude may use the cveeez site's builder or an open-source one if the current one is weak. **Finding:** the dashboard's renderer *is* the cveeez site's cv-v2 engine, vendored and checksum-locked in Aug 2026. Its Arabic shaping and ATS text layer were already measured, and it has a code-only ATS scorer that accepts job keywords. So it is kept. **The work goes into the content, in two layers:** <br>• **Code layer, always on:** pick the customer's own title that fits the job; order bullets, skills and certificates by the job's keywords; fit the page rule; measure ATS keyword coverage before and after. <br>• **Model layer, when a paid provider is funded:** a summary aimed at this job, and rewrites of a few bullets that bring the job's terms forward. Each sentence cites the clauses it rests on, and a code validator rejects anything not in those clauses. A rejected piece falls back to the customer's original line, so the CV still goes out. |

## Round 11, 2026-11-23 (owner's late answers to the AUDIT summary)

The owner answered the original `AUDIT.md` summary point by point and delegated everything else: **"choose the best in everything, not the easiest or the fastest."** #39, #41 and #43–#49 are Claude's choices under that rule. #47 changes an earlier owner decision (#6) and is flagged for veto.

| # | Topic | Decision | What it changes |
|---|---|---|---|
| 39 | Shared WAHA container | Owner reconfirms: **the same container, risk accepted.** #30 stands. | Nothing |
| 40 | LLM funding | The owner funds **Anthropic with 6 USD** of prepaid API credit once development is done, and **paid Gemini with 10 USD**. #8's order is unchanged: build against fakes, add the Anthropic key last. A claude.ai subscription carries no API credit; the credit is bought in console.anthropic.com. | The ledger gets **per-provider caps inside the LLM total**, so a prepaid balance is never hit in the middle of a turn: <br>• Anthropic 5 USD a month; <br>• Gemini 10 USD a month; <br>• total 15 USD, with 5 USD for free previews. <br>The owner raises them after topping up; #14 (30 USD) stays the ceiling. <br>`SANAD_GEMINI_API_KEY` comes from the Sanad GCP project (#7), not from the dashboard's key pool, so the dashboard's own Gemini use can't eat Sanad's 10 USD. That project gets a Cloud Billing budget alert at 10 USD. The alert only warns; the in-code cap is what stops spending. <br>**Estimate:** about 1,200–1,500 applications a month cost about 3 USD on Haiku 5.5, plus previews. 16 USD covers the bake-off (I5) and about the first 1–2 pilot months. |
| 41 | Customer identity (`@lid`) | **The customer is the gateway conversation (phone or LID), never the phone number.** The code already works this way (`src/lib/sanad/gateway/identity.ts`). v1 needs no phone: <br>• staff confirm payment in the same chat; <br>• there is no backup number (#30); <br>• the Gmail link and the status page are bound to the conversation. <br>If WAHA reveals a phone, it is stored only as extra data. | **Evidence** (WAHA docs, Contacts): a LID's phone is known only when "you have the phone number in your contact list", and "you can message anyone using either their LID or their PN". <br>**If a phone is ever needed:** ask the customer, then confirm it by checking that the LID returned by `GET /api/contacts/check-exists?phone=…` equals the sender's LID. No OTP. Spike it then; not needed in v1. |
| 42 | Payment | **Methods: Vodafone Cash, InstaPay and Kashier. Staff confirm against the existing «التحقق من المدفوعات» records.** This refines #3 and Phase G1. | **G5a (link a real payment):** «تفعيل سند» must consume one `sms_payments` record. <br>• It uses the same one-payment-one-target transaction as `/api/tasks/link-payment`. <br>• The amount must equal the plan price. <br>• The dialog lists unmatched candidates from the last 72 h, so no amount is ever typed. <br>• A Sanad payment can never be matched to a CV task or used twice. <br>• `paymentMethod` gains `instapay`. <br>**G5b (Kashier link per subscription):** `POST /v3/payment/sessions` with: <br>• the plan's fixed amount; <br>• `order = sanad_<activationKey>`; <br>• `expireAt` 24 h. <br>The existing Kashier webhook stores the payment with its `merchantOrderId`. It **skips the task auto-matcher for `sanad_*`** and pre-links the payment to the pending activation. The server re-checks it with `GET /v3/payment/sessions/:id/payment`, and staff still press «تفعيل». <br>**Vodafone Cash and InstaPay transfers:** as for CV sales today (SMS feed + receipt). <br>**Why per order:** the static page can't tell who paid for what, the customer can type a wrong amount, and two payments at once are ambiguous. <br>**Needs from the owner:** Kashier secret key, API key and merchant id, for test and live. Sandbox first. <br>**Open:** Kashier's docs only say `wallet`; whether that includes Vodafone Cash is unconfirmed. |
| 43 | PDF gate engine | The owner asked for **poppler**. Decision: **two engines, each doing what it does best.** <br>• **poppler** (`pdftotext`, `pdfinfo`; Debian bookworm `poppler-utils` 22.12, 716 kB + `libpoppler126`) runs the text checks: required strings, extra text, presentation forms and page count. It is the extractor the reference gate validated on Chromium RTL output. <br>• **pdf.js** (today's `src/lib/sanad/cv/pdf-gate.ts`) keeps the geometry checks (font size, clipping, off-page text) and its own text check. <br>A CV passes only when both engines pass. **Disagreement fails closed** and is logged. | **I4 change:** add `poppler-utils` to the Dockerfile runner stage. If the binary is missing, the gate fails closed; it never silently passes. Developers install poppler for Windows. <br>Poppler is GPL and runs as a separate program: nothing is linked or copied into the dashboard, and the owner approved it. <br>**Rejected:** Apache PDFBox/Tika, because it needs a JVM of about 200 MB on a RAM-tight VPS. |
| 44 | Duplicate jobs | **Nothing more to do.** B5 replaced the reference `fingerprint.ts`: <br>• postings merge on canonical employer + `roleId` + governorate; <br>• an ambiguous identity is never allocated; <br>• backstop: ≤ 3 customers per employer and role per 30 days. | Closes `AUDIT.md` §E8: a confidential post pasted twice, and posts captured either side of the week boundary |
| 45 | Git | Push to `main` (#5 reconfirmed). | Nothing |
| 46 | Growing past Google's 100 users | Only verification lifts the cap. Google's page lists it as "100 new users in total", fixed by "Request verification", and after approval "the unverified app screen is removed". <br>• `gmail.send` is **Sensitive, not Restricted**, so there is **no CASA assessment**. <br>• Brand verification takes minutes; the sensitive-scope review "can take up to 10 days". <br>• The first 100 are the "founding members" (brief §10). <br>• **Never spread users over several OAuth projects to dodge the cap.** That is a policy risk to the whole account. | **Phase C:** <br>• the dev project runs in Testing mode with staff test users, so tests never use up the production project's 100; <br>• verification is submitted on the day a staff send works (D2), so it should land before the pilot reaches 100. |
| 47 | Token encryption | **Changed from #6 (AES key in `.env`) to a Cloud KMS envelope**, under the owner's "best, not easiest" rule. **Owner may veto.** <br>Each refresh token gets its own AES-256-GCM data key, wrapped by a KMS key in the Sanad GCP project and unwrapped at send time (about 200 operations a day; the cost is effectively zero). | **Why:** <br>• a Firestore dump or backup export alone can't be decrypted; <br>• every decrypt is audit-logged; <br>• revoking the KMS service account cuts access without re-keying every token. <br>**Cost:** one more service-account key on the VPS. Sends pause while KMS is down, which is acceptable because sends are queued. <br>**C1 changes** (it isn't built yet). Tests use a fake KMS, and the dev project has its own key. |
| 48 | CV length | #4 kept: one page up to 5 years of experience, two pages above. It is the standard practice, not just the easy option. | Nothing |
| 49 | Other risks from the audit | Claude's choices: <br>• **R2 keys** in git history since March (`fix-r2-env.ps1`): the owner rotates them in Cloudflare, then the VPS `.env` is updated. After rotation, rewriting git history isn't needed. <br>• **Public WAHA port 3000:** close it. WAHA moves to the Docker network or loopback, and `WAHA_BASE_URL` becomes internal. This restarts every sales number (sessions persist), so it runs in the night AI window at a time the owner approves. <br>• **Public R2 for gateway CVs** (every sales number, not only Sanad): move gateway inbound media to private storage with signed links. This is a separate task outside Sanad, which the owner schedules. <br>• **CI gate:** a job runs `tsc` and `npm test -- sanad-` and blocks the deploy when red. It is the next small task, before Phase J. | `PLAN.md` picks these up in the next phase conversation (G5a, G5b, I4, C1, the CI gate) |

**Owner actions from round 11:**
1. Create two GCP projects: `cveeez-sanad` (production: billing on, a 10 USD budget alert, the Gemini key, later the OAuth client and the KMS key) and `cveeez-sanad-dev`.
2. Buy 6 USD of Anthropic credit. The key goes into the VPS `.env` only when a phase asks for it (#8).
3. Send the Kashier secret key, API key and merchant id (test and live).
4. Rotate the R2 keys.
5. Choose a night window for closing the WAHA port.

### Round 11 follow-up, 2026-11-23

| # | Topic | Decision |
|---|---|---|
| 50 | Kashier keys | **Live keys only, no sandbox** (owner). Testing means two things: creating payment sessions, which charges nothing, and one staff payment of a few EGP, refunded from the Kashier dashboard. |
| 51 | R2 keys | **Rotation waits until development ends** (owner). Checked on 2026-11-23 without printing the key: the access key in git history (`fix-r2-env.ps1`, `ede2257`) **is still the live key** in the VPS `.env`, and the GitHub repo is private. Claude can't rotate it (it needs the Cloudflare dashboard). It goes on the **pre-pilot checklist: rotate before the first real Sanad customer (Phase L).** |
| 52 | WAHA port window | **03:00 Cairo** (owner). It runs as a one-off systemd timer on **2026-11-24 01:00 UTC** (`cveeez-waha-close.timer`). <br>**How: WAHA is never restarted.** <br>1. `docker network connect` joins it to `cveeez-dash_default` as `waha`. <br>2. The app's `WAHA_BASE_URL` becomes `http://waha:3000`, with a blue/green rollout of the same image. <br>3. A probe from the new slot checks the session list. <br>4. `deploy/vps/waha-fw.sh` drops traffic to 3000 arriving on `eth0` (IPv4 through `DOCKER-USER`, IPv6 through `INPUT`), and the boot unit `cveeez-waha-fw.service` keeps the rule after a reboot. <br>5. `do_update.sh` will publish on 127.0.0.1 only and rejoin the network. <br>**Safety:** steps 1–3 roll back on their own (old `.env`, old slot). The result goes to the admin bell and `/var/log/cveeez-waha-close.log`. Preflight passed on 2026-11-23 (7 sessions, 5 WORKING, 3.1 GB free). <br>**Unknown client:** `169.58.223.101` (Contabo `vmi3679821`) opens TCP connections to :3000. No WAHA session or webhook points to another host, so it looks like a scanner. `cveeez-waha3000-watch` logs paths and sources (never headers) to `/var/log/cveeez-waha3000-watch.log` until the change. |

## Round 12, 2026-11-24 (Phase J — Claude's choices while the owner was away; the owner may veto any)

The owner asked Claude to start the next phase in the same conversation without waiting. These are the defaults Claude took.

| # | Topic | Decision | Why |
|---|---|---|---|
| 53 | J before C | Phase J is built against a `SanadMailSender` interface. **Until Phase C ships, its only implementation is dry:** it records "would send" and never consumes a ledger slot. Everything is behind `sanad_config/daily.enabled = false`. Phase C later plugs in the Gmail sender (C3). | C needs owner steps (GCP projects, OAuth client, KMS #47, DNS). Waiting would idle the build; a dry sender keeps J testable end to end on fakes. |
| 54 | Digest transport | The digest is a **funnel input through the existing runner** (lease, dedup, STOP/erasure checks); its reply is a `proactive` outbox entry and counts in the 2-a-day allowance together with the 19:00 summary. | One path for every message to a customer; nothing bypasses STOP, ownership or the gateway caps. |
| 55 | Autopilot consent | Autopilot is **offered** after 5 distinct approvals and turns on only after the customer's explicit «1». «وقّف التلقائي» turns it off. | It sends from the customer's own Gmail; an explicit yes is safer than switching it on silently. |
| 56 | Send window | Sends follow the allocation config's working hours (09:00–17:00 Cairo, Sun–Thu, holidays), with a random 8–25 min gap between one customer's sends and ≤ 5 a day (H4). | Reuses the hours already enforced by `authoriseSend`; gaps look human to Gmail and to HR inboxes. |
| 57 | Kits | Kits chosen in the digest are delivered with the 19:00 summary (as Phase H assumed). | Matches the H ledger deadlines; keeps the day to two proactive messages. |

## Round 13, 2026-11-24 (Phase C start; the owner accepted all three proposals)

| # | Topic | Decision |
|---|---|---|
| 58 | Who builds C | **Claude writes Phase C now; Gemini reviews each part.** Codex is at its weekly cap until 2026-11-29 13:08 (probed); it then runs the xhigh review of C and of J. Reason: Google's sensitive-scope review can take up to 10 days and can only be submitted after a real staff send (D2), so waiting would delay that clock by 5 days. |
| 59 | Google Cloud setup | **Claude creates it with `gcloud`; the owner does the console-only parts.** Done 2026-11-24 on account `alkharfy.khalifa2`: <br>• projects `cveeez-sanad` (production) and `cveeez-sanad-dev`, both on billing account `cveeez8-1` (the dashboard's); <br>• Gmail API + Cloud KMS enabled on both; <br>• KMS key ring `sanad` (global), key `refresh-token-kek` (symmetric, 90-day rotation); <br>• service account `sanad-token-crypto@<project>` holding only `cloudkms.cryptoKeyEncrypterDecrypter` on that key. Its key file is created when the VPS is wired, never before. <br>**Owner:** consent screen + Web OAuth client in both projects (Google offers no API for external apps), steps in `GOOGLE_SETUP.md`. |
| 60 | DNS | **The owner adds** `A sanad → 169.58.4.4`, DNS only. ✅ Done 2026-11-25 in the Cloudflare account `alkharfy.khalifa2@gmail.com` (the zone's account; GoDaddy is the registrar). Before that, `sanad` fell under the `*` wildcard → 16.171.120.128 (the cveeez.net site). |

**Claude's defaults while building C (the owner may veto any):**

| # | Topic | Decision | Why |
|---|---|---|---|
| 61 | Staff smoke send (C exit, L5) | The admin page `/dashboard/sanad/gmail` sends **one** test email from the admin's **own** connected Gmail to an address on `SANAD_GMAIL_TEST_INBOXES`, at most 5 a day. It runs while customer sends stay dry (it is not a customer send), but needs Sanad enabled and not killed. | The exit gate needs a real send before the four real-send conditions are ever set for customers. |
| 62 | Test-scope recipients | Every **test-scope** allocation sent through Gmail goes to the first `SANAD_GMAIL_TEST_INBOXES` address, never to the employer; none configured → the item is held. | L6 rule ("recipients replaced by a test inbox, failing closed") enforced in the transport itself, from the first real sender. |
| 63 | One Google account, several owners | Google revokes a grant per account, so revoking one owner's connection skips Google while another owner (e.g. staff smoke + a sim customer) is connected with the same account; only our copy is deleted. | Prevents one disconnect from silently killing another live connection. |
| 64 | Customer commands | «اربط الإيميل» returns a fresh 24 h connect link (active subscribers who granted apply consent); «افصل الإيميل» revokes at Google and deletes the token, from any stage. Erasure revokes too (K4). | Matches the privacy policy and the verification video. |

## Round 14, 2026-11-26 (Phase K start)

| # | Topic | Decision |
|---|---|---|
| 65 | Who builds K | **Claude writes Phase K now; Gemini reviews each task** (owner 1-أ). Codex is at its weekly cap until 2026-11-29 13:08 (probed today). It then runs the xhigh review of K, together with the owed reviews of C and J. |
| 66 | WAHA media on the host | **Number 99 only** (owner 2-أ). WAHA keeps every media file forever (`WHATSAPP_FILES_LIFETIME=0`, shared by all numbers). A host cleanup deletes 99's cached media files older than **24 hours** (`deploy/vps/waha-media-prune.sh`, hourly). WAHA is not restarted, and the sales R2 copies are not touched. Claude changed the proposed 1 hour to 24 hours: the dashboard's media-retry cron re-fetches a failed file for up to 50 minutes, and a backlog (a history import queues 25 files per 10 minutes) can keep a file pending for longer, so 1 hour could lose files for good. |
| 67 | Earlier public R2 copies | **Not touched** (owner 3-ج). Files a customer sent in a sales chat before it was handed to Sanad stay with sales. «امسح بياناتي» erases Sanad's own data only. The data inventory lists these copies as out of scope. |

**Claude's defaults while building K (the owner may veto any):**

| # | Topic | Decision | Why |
|---|---|---|---|
| 68 | Per-customer kill | A killed customer gets **no Sanad message, email or kit**. Inbound is still saved, and STOP and erasure are still recorded. WhatsApp messages queued while killed are dropped, so lifting the kill never sends a backlog. Approved emails wait and go after the lift. No digest, summary, autopilot approval or new allocation is made while killed. | R10: "kill" must silence, not hand the customer to the sales AI. |
| 69 | Which items are reviewed | The customer's **first 3 approved applications** (email or kit), plus a deterministic **5% sample** by `applicationId` hash. Test-scope items are reviewed too, so the dogfood exercises the queue. | G12 and K3. A hash, not a random draw, gives the same answer on every retry and in every slot. |
| 70 | Review outcomes | **Reject** → the allocation is released and the evening summary names it. A kit still under review at 19:00 keeps its slot for one more business day, and the summary says it is being checked. Nothing is sent unreviewed when no reviewer is on duty: items wait. | Reviewers work 10–18 and summaries go at 19:00; without the extra day every reviewed kit would be lost. |
| 71 | Gmail at erasure | Revoked **at the request** (best effort); the 30-day purge retries. | The customer was told «وقفنا أي استخدام لبياناتك»; a live refresh token for 30 days contradicts it. |

## Round 15, 2026-11-26 (Codex xhigh reviews of C, J and K)
Codex's weekly cap reset early (the owner said so), so the owed reviews ran the same day. Findings per review:
- C: 11
- J part a: 9
- J part b: 12
- K: 14

The reviews are in `reviews/{c1,j1-codex-a,j1-codex-b,k1}-codex.md`. Claude checked each finding against the code; the verdict on each is in `reviews/ckj-codex-triage.md`.

| # | Topic | Decision | Why |
|---|---|---|---|
| 72 | What gets fixed | **Codex fixes these** (fix tasks F1–F4): quoted replies to an older list; negative emoji; invisible marks; punctuation on «وقّف التلقائي»; «قدّمت N»; kit revalidation before transport; the link in the kit PDF caption; Thursday kits in the outcome list; final authorisation inside the Gmail sender (STOP, kill, disconnect, staff smoke); a late kill returns an approved email to `reserved`; a persistent queue scan; the `grantInUse` query; Gmail disconnect as a control input; an atomic waitlist delete; strict Phase K inputs; the simulator kept out of live metrics; a stricter acceptance test. **Not fixed:** the rest, as rare races and edge cases (owner's rules #23 and #33). The triage file gives the reason for each. | Each fixed item can happen in normal use or breaks a stated rule (#55, #68, consent withdrawal). Each deferred item needs a crash, a millisecond window or an unusual setup, and none of them sends anything the customer did not approve. |
| 73 | Media prune age | #66 amended: **72 hours**, not 24. | Codex K1: a large backlog drains at 25 files per 10 minutes, so 24 hours can delete a file that is still pending. 72 hours leaves a wide margin, and disk use stays small. |
| 74 | Which items are reviewed (#69 wording) | #69 means the customer's **first 3 prepared CVs**, as brief G12 says ("first 3 CVs"), not their first 3 customer approvals. The code holds the first three prepared records for a person. | Codex K5 read #69 as "approved". The reviewer's job is to check the first tailoring a customer gets, and that holds whether or not the customer approves those three. |
| 75 | Who reviews master translations | **Sanad itself** (owner 2026-11-30, «سند هو اللي يراجع»). The morning-list run requests the translation when a prepared item needs it, once per master version, and approves it as `sanad:auto` only when every clause passes the translation checks (digits, percentages, contacts, Latin tokens, no new skill/certificate/degree/seniority, qualifiers kept). A failed check stays pending for an admin in «تفصيل السيرة» → «الترجمات». The first 3 CVs and sampled items are still reviewed by people (#69/#74). | Day-2 finding: the owner's Arabic master never got an English translation (nothing called `requestMasterTranslation`), so all 5 English jobs were dropped and the morning list was skipped silently. Skip reason is now `awaiting_translation` («مستني ترجمة السيرة»). |
| | Dec 3 | Checker false positives fixed; stored pending translations are re-checked, with one repair pass per master hash per language. A translation that still fails stays pending and the dashboard shows «مستني ترجمة السيرة». | |
| 76 | Who reviews applications; empty free preview | (a) **Sanad reviews** (owner 2026-11-30, «خلي المراجعة تتم من سند برده»): `sanad_config/review.humanReview` defaults to off, so the first 3 CVs, voice/photo masters and samples are checked by the validator + PDF gate only; their reasons are still recorded. The owner can switch human review back on in «مراجعة جودة سند». Replaces the blocking part of #69/#74. (b) **The free preview always shows 3 jobs when the track has them** («ال 3 المجانين لازم لازم يظهرله وظايف»): fewer exact matches are topped up with the nearest open jobs of the same track in Egypt, marked «قريبة من مجالك (مش مطابقة 100%)». Another track never fills it; allocation rules are unchanged. | Day 1: the owner as an accountant saw 0 jobs and would not have subscribed. |
| 77 | Daily-list stalls (owner, 2026-12-03) | The owner gets a WhatsApp alert when a subscriber’s daily list stops for a system reason, including preparation failures: once per subscriber per day. An allocation run still incomplete 60 minutes after the digest time alerts once per day for the whole run. No alerts for an empty job market, customer/staff choices, simulations, disabled/killed runtime or dry runs. | Three working days of silent dogfood stalls. |
| 78 | Missing daily-list watchdog (owner, 2026-12-03, «أ») | At the configured digest time + **60 minutes**, a subscriber with today's reserved (not released) allocations and no digest document gets «قايمة النهارده ماطلعتش …» with reason `digest_missing`. Shares #77's once-per-subscriber-per-day claim and owner WhatsApp path, working-day/holiday, test-scope and runtime exclusions. Uses bounded allocation pages and point reads. | A preparation-budget loop could return `partial` on every tick without a skip or failure, leaving #77 silent. |

## Round 16, 2026-12-05 (owner pricing decision of 2026-12-01, recorded by the Muse audit)

| # | Topic | Decision | Why |
|---|---|---|---|
| 79 | Approved pricing & guarantee (owner, 2026-12-01) | **Published price:** 990 EGP/month first time, 750 EGP renewal or returning customer. **Founders cohort (first 50 customers):** first month 490 EGP, then 750 EGP fixed for them. **From month two, the main offer is a 3-month bundle at 1,990 EGP paid upfront.** **Guarantee:** 7 days with no genuinely suitable jobs = a free extension. The founders and 90-day structures now exist in `DEFAULT_SANAD_PLANS` as **inactive** plans; the seats rule and the send-count guarantee in the code are NOT silently changed by this entry. | Recorded from the owner's pricing-council decision of 2026-12-01; until this entry, DECISIONS.md carried none of it and the code defaults contradicted it (audit B2). Activating the founders/90-day plans, any founders-eligibility gate, and re-basing the guarantee from send counts to suitable-job days each need the owner's explicit go-ahead — they are listed as open owner decisions in `reviews/MUSE_AUDIT_2026-12-05.md`. |
| 80 | R2 credentials (owner, 2026-11-28; re-confirmed 2026-12-05) | Sanad **intentionally shares** the dashboard's R2 credentials: the fallback to `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` / `R2_S3_ENDPOINT` / `R2_ACCOUNT_ID` in `storage/r2-private.ts` is approved behaviour. A dedicated Sanad R2 token and any key rotation are **rejected** by the owner. "Still open" item 5 below is closed by this entry. The only storage hardening kept is refusing plain-`http:` endpoints (loopback excepted). | Owner's replies on PR #7 (revert 95d2d9c6). The 2026-12-05 audit's B5 recommendation is recorded as a recommendation only and must not be implemented without a new owner decision. |

## Round 17, 2026-12-06 (owner decisions — manual «تقدّم بنفسك» jobs)

| # | Topic | Decision | Why |
|---|---|---|---|
| 81 | Manual-jobs fix execution | **Owner approved executing the fix inside worktree `muse/sanad-manual-jobs`** (from origin/main), local commits only, no push/deploy/merge. | The diagnosis showed the apply link and the tailored CV both exist, but reach the customer only in the evening summary, after approval. |
| 82 | (أ) Apply link in the morning list | **Kit items in the morning digest show their apply link** («🔗 لينك التقديم») in the list itself. Email items are unchanged. | The customer was asked to approve a «تقدّم بنفسك» item without seeing where it leads. |
| 83 | (ب) Immediate kit delivery on approval | **When the customer approves a kit item, its PDF + link are sent in the same turn**; the delivery ack marks the allocation delivered, and the evening summary never repeats a delivered kit. | Waiting until 19:00 for a file the customer already approved loses the morning. |
| 84 | (ج) Telegram post text with the kit | **Telegram-sourced kits include the stored post text** (the apply instructions/contacts as published, capped at 2000 chars) with the delivery. | A Telegram kit's link is the post itself; the post text is the actual apply route. |
| 85 | (د) Translation stall notice | **Master translation stays a human/Sanad gate**, but a customer whose list is stalled by `awaiting_translation` now gets one delay message per day instead of silence (wording in funnel copy `DIGEST_DELAYED_AR`, owner reviewing). **Not changed:** the `ack_timeout` release of stalled allocations — it is load-bearing (it returns the day's slot; holding the allocation would bar the job from every later digest and keep the slot from others). This sub-part of the original request is documented here as a noted conflict, not implemented. | The customer waited all day with no list and no word; the release behaviour is deliberate design. |
| 86 | (هـ) One re-offer for unapproved kits | **A kit released undelivered (`kit_undelivered`) may be re-offered once** the next day, with its link shown in the list; a second undelivered release is final (`final_release`). | One missed evening should not kill a good job; endless re-offers would spam. |

## Round 18, 2026-12-08 (owner decisions after the Dec-8 merge)
| # | Topic | Decision | Why |
|---|---|---|---|
| 87 | Pricing (confirms #79) | **Owner confirmed** the published price: 990 EGP first time, 750 EGP renewal/returning (already live in `sanad_config/plans`). Founders/90-day structures stay inactive until he says so. | Owner answer «موافق على السعر», 2026-12-08. |
| 88 | Guarantee extension cap | **`guarantee.maxExtensions` = 2** (was 4 in #79/B1). Code default changed; the owner can still edit it in «باقات سند». | Owner answer «خليها 2 مره بس», 2026-12-08. |
| 89 | B3 ratified | **A free preview that showed no jobs keeps the claim**; only a preview that showed jobs uses it up (Muse audit B3, 675d0cd6). | Owner answer «موافق», 2026-12-08. |
| 90 | AI-first operation | **The daily flow runs on AI alone, with the least human intervention possible.** Every point that can stop a subscriber's daily flow gets an automatic resolution (AI retry, provider fallback, AI review in place of a human gate) and, where a human is truly unavoidable (e.g. re-scanning a WhatsApp QR), a loud owner alert, never a silent stall. Supersedes the "human/Sanad gate" wording of #85 for master translations: Sanad's own review decides. Claude leads; Codex and Muse research and implement. | A tester got no jobs on 2026-12-08 because the master translation's automatic checks failed and the flow waited for a human. Owner, 2026-12-08: «عاوز أخلي الموضوع كله بالـAI وبأقل تدخل ممكن من البشر». |

## Round 19, 2026-12-10 (owner decisions after the second Muse test: Phase M, «استكمال الـ CV»)
| # | Topic | Decision | Why |
|---|---|---|---|
| 91 | CV completion interview | **Before the master CV is built, Sanad asks only for what is missing**, one question per message, at most 10 questions. Every question accepts «تخطي», and voice notes are accepted. The checklist: contact (email/phone, never auto-filled from WhatsApp), target title, each job's dates and tasks, education, graduation project and training for fresh graduates, courses/certificates, languages with level, skills/software, projects, summary. The batch-2 contact ask becomes the first question. | Owner, after test 2's master PDF: «مينفعش نبعتله ملف بالشكل ده». The master was verbatim from a thin source, with no step asking for the gaps. Answer «نفذ المقترحات» (1-أ). |
| 92 | Suggested tasks and summary (loosens #38) | **When a job has no tasks or the CV has no summary, Sanad drafts them and asks the customer**: 3–5 typical tasks for that title / a 3–4 line summary from the CV's own facts, answered «1 تمام / 2 عدّل / 3 شيلهم». Nothing drafted enters the CV without that approval. Red line: Sanad never invents a company, date, certificate, grade or number. Approved drafts are stored as customer-approved, distinct from the customer's own words. | Owner: «مسؤليات ولو مفيش تتعمل» (2-أ). #38 kept every line verbatim; this is the only exception, and it is gated on explicit approval. |
| 93 | When the interview runs | **After payment and the onboarding questions, before the master is rendered.** The interview edits a draft. The PDF is rendered once at the end, then the normal review (1 موافق / 2 عدّل) applies. | 3-أ: asking before payment lengthens the path to payment. |
| 94 | CV look | **Stay on the CVeeez cv-v2 engine.** Claude renders 2–3 presets with one complete sample CV and the owner picks one. Sanad does not send a master with a core section missing unless the customer skipped it. | 4-أ: the engine is already the paid-CV engine (#38). The thin look came from thin content. |
| 95 | More engineering specialties | **Add agricultural engineering**, plus the specialties that have real postings in Sanad's own sources. On Dec 10, 583 of 1,925 postings had no role; telecom/electronics 40, interior/finishing 7, automation/mechatronics 7, industrial 6. Each new role adds one search per source run (Bayt start URL; JSearch/Apify queries). | 5-أ: an agricultural CV ended in a `no_track` handoff (Dec 9, 21:09 UTC). |
| 96 | Third Muse test | **Postponed until Phase M ships**, then one run covers batch 1, batch 2 and Phase M. | 6-أ. |
| 97 | Master template | **Template A, `classic-professional`**, the current one. With full content it looks professional. B wastes space, and C/D use the older serif font. | Owner «نفذ المقترح بتاعك», Dec 10. |
| 98 | Adversarial review | **Codex runs a hostile review of all of Sanad in 4 stages**: (1) customer journey and CV, (2) jobs, (3) applying and delivery, (4) data, security and money. Claude verifies every finding and Codex fixes the real ones. Phase M merges after stage 1. If Codex hits its usage limit, the review waits for the reset and continues from the same stage. | Owner, Dec 10. |
| 99 | Inbox reads (stage 4 finding 1) | **A separate phase moves the inbox's `gateway_conversations` / `gateway_messages` reads from the browser to scoped server APIs**, then the Firestore rules deny direct reads. Today any moderator role can read any gateway conversation (Sanad included) straight from Firestore; ownership and brand checks run only in the page. Not Sanad-only, so it is not part of #98. | Owner «موافق» to the (مقترح) option, Dec 11. |
| 100 | Activation payment (stage 4 finding 2) | **Build #42 G5a as its own phase after the review**: «تفعيل سند» consumes one `sms_payments` record in the same one-payment-one-target transaction as task payment linking, amount = plan price. Until then one receipt can back two activations. | Owner «موافق» to the (مقترح) option, Dec 11. |
| 101 | Simulator list reads (stage 4 finding 8) | **Left as is.** The simulator reads all of one admin's sim conversations to show 50; the count stays small and a fix needs a new composite index. | Owner «موافق» to the (مقترح) option, Dec 11. |
| 102 | Muse full re-audit report (D1-D8, 235 items) | **Stage 5 of the adversarial review**: the report audited commit 4eaa554e (before PR #45/#46), so after stages 3+4 ship Codex re-checks only its 28 P1 items against the latest code (read-only), Claude verifies each, and the real ones are fixed the same way as stages 1-4. Items that are owner decisions (#79/#87: founders, 3-month bundle, guarantee semantics) stay decisions, not bugs. | Owner chose option أ, Dec 11. |
| 103 | Google OAuth verification: reviewer access (Google checklist mail, Dec 9) | **A reviewer demo page**: a secret fixed link (generated and rotated by an admin in the dashboard, never logged) opens a public page where a Google reviewer, with no payment, phone or WhatsApp, connects Gmail with the same three scopes, sends one sample application from that Gmail to the same connected address (never any other address), and disconnects (revoked at Google). Reviewer grants are isolated from customers and auto-revoked after 24 h. Built by Codex after stage 4, together with privacy-policy wording fixes and an updated `GOOGLE_VERIFICATION.md` (video on this page; reply draft without the human-review and `profile` claims). | Owner chose option أ («خلي كودكس يصلح كل ده»), Dec 11. |
| 104 | Stage 5 order (#102 results) | **Stage 5a first:** fix the five items Codex re-rated P1 (D1-01 consent binding, D5-05 + D8-01 Sanad privacy during human handoff and MCP, D5-02 + D5-03 opt-out across send paths, with D5-01 fail-closed exclusions) and ship them; **stage 5b** then takes the P2 batches in the order listed in the stage 5 section of `docs/sanad/ADVERSARIAL_REVIEW.md`, which also records Codex's verdict on all 28. | Owner «موافق على كل الاقتراحات», Dec 11. |
| 105 | Manual sends to opted-out customers | **Blocked unless the customer wrote after opting out.** Staff text and file sends (inbox, task send, MCP, official dashboard sends) are refused for anyone who sent Sanad «وقف», a campaign STOP, or is on the shared opt-out list, until that customer sends a new message; the moderator sees the reason. Campaigns stay blocked permanently, as today. | Owner «موافق», Dec 11 (option أ). |
| 106 | LinkedIn and Indeed source code | **Removed.** Both scrapers were disabled; LinkedIn contradicts #16 and the Indeed source impersonated Indeed's iPhone app with its embedded app key. Removing the code removes that key from the repo. | Owner «موافق», Dec 11 (option أ). |
| 107 | Who gets the 750 EGP returning price | **Only a customer with an earlier paid Sanad period**, checked by the system at activation; others get the first-time price. Renewals keep 750 as today. | Owner «موافق», Dec 11 (option أ). |

## Round 20, 2026-12-17 (owner request: «السيرة الذاتية اللي بيعملها سند رائعة»)

| # | Topic | Decision | Source |
|---|---|---|---|
| 108 | Master CV wording (amends #37/#38/#92 for the master only) | **Sanad rewrites the headline, the summary and every job's bullets professionally, from the customer's own facts, once, right before the review PDF.** One model call drafts; code checks every line against the clauses it cites (numbers, dates, names, places, tools, credentials, seniority and leadership verbs, results and praise words, negations, new details); one repair call gets the rejected lines with the reasons; a line that still fails falls back to the customer's original bullet, and no original is ever dropped. The interview no longer drafts a summary (the polish writes it, with the confirmed years). Clause origin `sanad_polished`; the customer approves the PDF as before («1 تمام / 2 عدّل»), and the first review message says the wording was rewritten. Also: the extraction keeps up to 20 bullets per job (12 dropped a senior CV's achievements), the interview asks for a LinkedIn link (skippable) and prints it in the header, and courses print one plain line each. Each polished line remembers what it was built from (the clauses it cites and the customer's original wording); after every customer correction it is re-checked, and a line that no longer holds is fixed literally (a renamed employer) or goes back to the customer's own wording (deleting a PMP certificate removes PMP from the headline). A line that drops part of an achievement is rejected rather than printed beside the original. Found by a full senior-engineer simulation on the live container. Dec 17 read-only check on the stored master CVs: text the extraction could not match word for word in the customer's file is polished too (half the masters were skipped), and a line built from it keeps that flag so the «review carefully» warning stays; a summary sentence may not repeat an earlier one; English «{duration} of … experience» prints «5 years of … experience» once; the PDF check reads a wrapped Arabic paragraph that contains English words. | Owner request Dec 17; details decided by Claude (decide-then-report). |

## Round 21, 2026-12-17 (more tracks: proposed by Claude; owner replied the same day «4-ب، 7-ب، نفذ كل المقترحات الباقية»)
| # | Topic | Decision | Why |
|---|---|---|---|
| 109 | Which tracks | **Six new tracks next to engineering and accounting**: sales, customer service and call center, tech (software/IT/data), marketing and design, HR and administration, procurement/supply chain/warehouses. 72 roles in all. | The owner's request plus the 2026 Egypt demand research: these are the office jobs with the most postings in Sanad's sources. |
| 110 | Telesales | **Customer service track, not sales.** | Telesales is call-center work; the call-center sources and the customers' CVs read that way. |
| 111 | Left out | **Technicians, drivers, healthcare, hospitality and teaching stay outside Sanad** (`other` → `no_track` handoff). **A bare «Project Manager», «Product Manager», «Program Manager» or «Project Coordinator» is administration** (role `adm_project`, HR-and-administration track); a field in the title decides first (IT → `tech_pm`, marketing/sales/supply chain → theirs, construction/site/real estate → not served). «Product Designer» stays unassigned. | Kits and email applying fit office roles. Owner «7-ب», Dec 17 (Claude had proposed leaving the bare titles unassigned). |
| 112 | Plans and seats | **Each new track gets a 30-day plan and a returning plan at the accounting price** (today 990 / 750 EGP): while a track has no plan stored, its plans are priced from the active 30-day accounting plans when the config is read; once staff save «باقات سند» they are stored and priced on their own. **20 seats** and a guarantee target of **30** kits or sends. The stored prod config parses unchanged; new keys default. | Owner «4-ب», Dec 17 (Claude had proposed shipping them unpriced). Prices stay the owner's (#36). |
| 113 | Classification order | **Tech first, then engineering and accounting, then the function tracks.** A title that says engineer reaches a function track only through an alias that says engineer («Procurement Engineer»). Recruitment-agency names are not HR vacancies. | A diff over all 2,660 prod postings: 0 roles lost, 7 changed (to the matching tech role), 117 unclassified titles gained a role. |
| 114 | Sources | **Apify: 12 more Wuzzuf queries and 8 broad Bayt URLs; run budget 240 → 420 s** (about +9 USD a month, under the cap). **Tanqeeb: a second daily wave (05:30 UTC, before the 08:45 Cairo allocation — #115) for the new tracks' pages**, its own report and health key, so engineering and accounting keep their page budget. JSearch seeds unchanged. | Supply for the new tracks without starving the old ones. |
| 115 | Adversarial review of #109–#114 (Codex, Dec 17; fixes decided by Claude under the owner's «نفذ كل المقترحات») | **Money:** inheritance (#112) applies on read only — a save writes exactly the plans staff submitted and is checked against the inherited view, so a stale tab that omits the new-track plans is refused instead of re-adding them at 990/750 over a price staff set; inherited plans copy the accounting plan's on/off too. The activation dialog preselects the customer's own track (its returning plan first) and never another track's plan. **Classification:** guard words are normalised like titles («إنشاءات»); e-mails/links in a title are ignored; drivers, workers and technicians reach a function/tech role only through an alias that names the trade; an accountant or sales-engineer title never becomes a tech role; «Head of HR» is HR (only «for …» names an agency); bare project managers on a construction/engineering project stay unclassified, an upper-case «IT» makes it tech_pm; «مدير حسابات العملاء» is key accounts; phone-sales phrases are telesales; Telegram general channels keep a new-track message only with a vacancy cue. Prod diff over 2,723 postings: 2 changed, engineering/accounting lost 0. **Supply:** Tanqeeb's second wave rotates its 72 pages over two days (40 a run); the newer Wuzzuf queries rotate daily after the original fifteen; the allocation's 200-vacancy cap is shared round-robin by track; job briefs and the supply report use the effective role (title re-classified); the supply page shows the second wave with its own button. | Each was reproduced before fixing. |
| 116 | Language and programming-stack specialisation (review #115, implemented by Codex) | **A vacancy whose title names a working language (not English) in the newer tracks, or a programming stack in tech, matches only a customer whose CV states one of them** (`specialization_missing` otherwise) and is its own vacancy (`|sp:` in the identity key). Never for engineering or accounting, and never English: 12 of the 2,723 stored postings are eng/acc titles naming a language or stack (`Accountant – Fluent English`); gating them would drop current customers (their profiles predate these ids) and move their vacancy ids. Stored today: 5 postings gated (2 multilingual call-center, 3 Java/Python). | German vs French call centers and Java vs Python developers are different jobs. |
| 117 | Focused re-review of #115/#116 (Codex, read-only, 19 findings, all reproduced) | **Fixed:** a stored role an apply-to e-mail once produced is vetoed (the veto reads the raw title); specialisations ignore e-mails, read Arabic prefixes («بالألمانية»), more stack spellings (ReactJS, «فلاتر», Go with a developer word), skip «German is a plus»/«not required» and employer names («German University in Cairo»), and a title naming a language AND a stack needs one of each; the supply report keeps a German and a French vacancy apart; «Financial Analyst – Data Warehouse» stays finance, «Software Engineer – Accounting Systems» stays tech, «مدير حسابات العملاء والموردين» stays accounting; a licence requirement or labour law is not a trade; construction/site project managers stay unclassified (On-site is a work arrangement); links in any case are stripped; Telegram cues accept feminine forms and a mobile number, not a bare «CV»; Tanqeeb rotates by working day (Fri/Sat have no run); the activation dialog falls back to the last subscription's track and preselects nothing when no track is known. **Not changed:** two staff tabs saving at once (no revision check — the same for every «باقات سند» edit since Phase G); a stored config of 29+ eng/acc plans could exceed 40 after inheritance (production has 6); vacancy ids of stored tech/CS postings (none are classified before this release). Prod diff unchanged: 2 of 2,723 changed, eng/acc left their track 0. | Same bar as #115: reproduce, fix, test. |
| 120 | Sanad CV handoff with nobody on | **An active moderator gets the handoff first.** With nobody active, only normal-priority `cv_request`, `both`, `no_cv`, `price_cv` and `mixed` handoffs may use the sales AI at any hour. Only the time window changes. Owner switches, opt-outs, pauses, cooldowns, human presence and all other send checks still apply. High priority and all other reasons stay with humans. | Owner, Dec 18, 2026. If there is no verified AI answer and the handoff queues, or moderator assignment leaves no human, claim one loud escalation push and owner WhatsApp per handoff. |

## Round 22, 2026-12-17 (owner: «بص على التلاته» — the three supply problems reported after #109–#117; fixes decided by Claude, decide-then-report)
| # | Topic | Decision | Why |
|---|---|---|---|
| 118 | Collection times and Tanqeeb | **Every collector runs between 04:00 and ~05:10 UTC** (JSearch + Telegram 04:00, Apify 04:10, Telegram OCR 04:20, Apify retry 05:00), so the vacancies reach the allocation the same morning in winter (first tick 06:50 UTC) and in summer (05:50 UTC). **Tanqeeb's two cron lines are paused** (commented, with the lines to restore); the code, the supply page and the manual button stay. | The allocation claims the day once at its first tick from 08:45 Cairo. Before this, only JSearch landed in time: Apify ended at 06:48:56 UTC on Dec 17, 1 minute before the 06:50 tick, and with #114's 420 s budget it would end after it; Telegram OCR (07:30) and Tanqeeb (07:00) always waited a day. Tanqeeb's AWS firewall answers 403 to the server's IPv4 and IPv6 on every request, with any user agent, and a JS challenge even to a home connection: production stored **0** Tanqeeb postings ever (Wuzzuf 784, Bayt 572, JSearch 418, Telegram 808), and each run raised a «مصدر متوقف» alert. Sanad does not work around a site's bot protection; Tanqeeb can come back only if it allows the server. |
| 119 | Wuzzuf outages | **A breaker and one retry.** In a run, after 3 Wuzzuf actor runs end FAILED/TIMED-OUT with 0 items and none returned items, the remaining Wuzzuf queries are not started (`wuzzuf:site_down`). At 05:00 UTC one retry pass runs only today's Wuzzuf queries that failed or never started, and Bayt if it failed; it skips itself when everything succeeded, when the money cap/budget/runtime stopped the first run, or when it already ran today. Own report `sanad_config/apify_retry_last_run`. | Dec 17: Wuzzuf itself did not answer the actor («WUZ-2010 … try again later»): 10 runs FAILED, each paid the start fee, and the run hit its (then 240 s) deadline; the same actor build worked on Dec 15/16 and the Dec 6 outage cleared by the next day. Wuzzuf is about 60% of the daily supply (336–364 items a day). |
| 121 | Sanad payment binding (#42 G5a, #100) | **«تفعيل سند» consumes one real payment.** Staff pick a receipt from «التحقق من المدفوعات» (SMS or Kashier): unvoided, unmatched, the plan's exact price in EGP, received in the last 72 h. It is bound (`matchedTaskId = sanad_<activationId>`) in the same transaction that creates the activation, so one receipt backs at most one activation or task. Admin approval re-checks it; rejection, the 24 h lapse and the 2 h no-sale abandonment release it; a sold activation keeps it forever and «فك الربط» refuses it (`SANAD_PAYMENT`). The confirmPaid checkbox is gone, InstaPay is a method, test activations skip payment. The sale stores `sanad.paymentId`. | Owner «اعمل البند» (Dec 19) for #100: until now one receipt could back two activations, or none. Built by Codex, reviewed by Claude. |

## Round 23, 2026-12-22 (campaign: 390 leads, no subscriber)
| # | Topic | Decision | Why |
|---|---|---|---|
| 122 | One-week trial and the month's price (amends #79/#87/#112) | **A one-week trial at 250 EGP on every track, beside the 30-day plan, which drops from 990 to 900 EGP.** Renewal/returning stays 750. The trial is sold once, only to a customer with no paid Sanad period (`trial_used` otherwise). Its seven days start when the first job list is sent; until then the subscription stays open up to 7 more days for the CV and the questions. Guarantee: fewer than 7 jobs on its lists extends it one week, once; guarantee 2 does not apply. The offer after the free preview says the price itself. | Owner, Dec 22: «1-أ، 2-أ وخليها بـ900 جنيه علشان يبقى في فرق». Claude had listed the three rules (own guarantee, start on the first list, once per customer) with the proposal. |
| 123 | No message cap on Sanad's line | **The 600-a-day limit is off** for the gateway line; pacing between messages stays. | Owner, Dec 22: «الغي حد الـ600 رسالة». |
| 124 | A handoff nobody takes (amends #90's three-hour return; decided by Claude, reported to the owner) | **On a number with no daily cap, a chat Sanad handed over because it could not read the customer comes back to Sanad after 20 minutes instead of 3 hours**, when no staff member wrote in it, the customer has not reached the offer, and it never came back on its own before. Every other handoff (payment, complaint, CV request, a person writing) keeps its old time. | On the campaign day 27 customers were told «هحوّلك لزميل» and nobody answered for up to 3.3 hours. |
| 125 | No dead end before the offer (amends #111 for a CV or text read after consent, and the card's edit cap; decided by Claude under #90, reported to the owner) | **A CV outside the eight fields is asked «which of these fields would you take?»** (sales, customer service, administration, warehouses) instead of going to staff; the field they searched in before consent is used without asking. Accounting, tech and engineering still need a degree or real work in them. **After three corrections the free card asks to go on** instead of handing over; the card now says «هدوّرلك في إعلانات» and, once corrected, that these are search categories, not their title. Subscribers still go to the team. | On the campaign day a sales director (25 years) and an HR manager (14 years) used up their corrections on category names and waited for staff; a lawyer with call-center work and a warehouse clerk were told their field is not covered. |
| 126 | The model answers the customer's own questions (owner, Dec 22: «نعمل تعليمات محترمة من الخبرة … ونخلي الذكاء الاصطناعي هو اللي يرد، بس يكون في توفير») | **After the analysis consent and before subscribing, a question in the customer's own words is answered by the model** (`funnel/sales-answer.ts`), at the offer and while they are asked to describe their work. It words the answer only from facts the code supplies (`copy.SALES_FACTS`, the owner's prices, the three shown vacancies); an unknown number, a promise, a refund, a discount, a contact or a payment method drops the answer and the fixed text replies. Prices («بكام»), payment details («اشترك»), STOP/erasure, consent and receipts stay fixed. At most 8 model answers per customer in 24 h. Before the consent nothing changes: no AI (F1). | On the campaign evening 55 people saw the 250 EGP offer; most of their questions («أنا اللي هدفع؟», «الأسبوع بـ250 ليه؟», «المكان فين؟») met the same menu line, then a hand-off nobody took. Measured on made-up questions: about 2 s and about $2.5 per 1,000 answers on Gemini Flash; Claude Haiku 5.5 would be about a tenth of that once a key is funded (#8, #40). |
| 127 | The offer: two numbered choices, and what the money buys (follows #122; decided by Claude, reported to the owner) | **The offer lists what the subscription does, then «1️⃣ أسبوع تجربة: 250» and «2️⃣ شهر كامل: 900», then that the money pays for the search and the CV, never for the job.** «1» and «2» choose; a bare «تمام» is asked once which one, and a second one gets the payment details. A bare answer counts only after an offer was delivered (`state.offerQuestion`): one typed for the profile card within three minutes before that is ignored. The payment details open with the chosen plan and its price, and the staff note names it. «شكرا» or «مش دلوقتي» at the offer is asked once for the reason, then gets a goodbye. | Dec 21 to 23: 91 offers, 0 payments. 39 of the first 81 never wrote again; the rest mostly asked who pays and for what. Three customers bought by accident when they confirmed the card twice. |
| 128 | How the model convinces (amends #126; decided by Claude, reported to the owner) | **Prompt v2: direct answer, then one or two concrete facts, no pressure, and the last four questions and answers as history.** Refund questions get a fixed text that leaves the decision to the team; discount and instalments go to a person; «غالي» gets one honest answer before the hand-off. The guard also refuses a price beside the wrong period, success stories, false hurry and money-back wording. Evidence: `PERSUASION.md`. | Owner, Dec 22: «مش يقوله كلام وخلاص». Measured on 40 made-up questions: about $4.5 per 1,000 answers on Gemini Flash, one wrong refusal. Flash-Lite was tried on the same questions and rejected: broken Arabic and one invented amount. |
| 129 | Junior posts for experienced people (follows the internship rule of Dec 21; decided by Claude, reported to the owner) | **A «Junior», «Fresh» or «حديث التخرج» title is shown last from 5 years of experience and is not suggested at all from 8** (`junior_for_experienced` in `match/requirements.ts`). It does not apply when the post itself asks for 3 years or more, or when the title is senior. «Assistant» is not a junior word. The free preview also stops topping up with posts that ask for the other gender or for residents of another city. | 12 of the 57 lists shown to people with 5 to 38 years held a junior post, mostly first, right before the price |
| 130 | The first question is short and open again (decided by Claude, reported to the owner) | **«ممكن أعرف مجال حضرتك وبتدوّر على شغل في أنهي مدينة؟» opens the conversation; the numbered list of fields comes only when the answer needs it.** A city alone gets the field list, an answer with neither gets the list with an example. | Same ad, Dec 22: 87% answered the open question within an hour (100 of 115), 68% the list (235 of 346), 60% in the same hours of the day. Replayed through today's reader, 52% of the real answers to the open question lead straight to jobs and 23% are outside the fields. **Watch:** if fewer than 80% answer after 100 new leads, or fewer than 46% reach the list of jobs, put the list back |
| 131 | No command is quoted in the consent notice or the privacy details (decided by Claude, reported to the owner; consent-v4) | **Same disclosures, other wording: «ولو عايز تفاصيل الخصوصية، اسألني» instead of «للتفاصيل اكتب «خصوصية»», and the ways to stop or erase are named, not quoted.** After the yes, the details end with the step the customer was on. «عايز تمسحوا بياناتي» and «ممكن توقفوا الرسايل» are understood and confirmed first. | Campaign up to Dec 23: 59 of the 331 who answered the notice typed «خصوصية», many right after «موافق», and 14 of them never wrote again. Four of the five who typed «وقف» had just read «لإيقافها اكتب «وقف»». The details sent after the yes ended with how to erase, with no next step |

## Still open

1. The missing attendance session (side finding above).
2. After 2026-11-24 03:00: confirm from outside that port 3000 is closed, and update `deploy/vps/README.md` (WAHA is internal now).
3. ~~Sanad's backup number (#11)~~: superseded by #30 (no backup number).
4. Whether Kashier's `wallet` method includes Vodafone Cash (#42).
5. R2 key rotation before the first real Sanad customer (#51).
