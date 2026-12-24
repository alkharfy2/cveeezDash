# Sanad (سند): AI job assistant inside the CVeeez dashboard

**Brief for Claude Code** · v1 · 19 Nov 2026 · Owner: Dr. Khalifa (CVeeez)

Put this file at `docs/sanad/SANAD_BRIEF.md`. Unzip `cveeez_autoapply_audit_code.zip` into `docs/sanad/reference/`.

---

## 0. Start here

You are in the CVeeez dashboard repo (Next.js + Firestore). The dashboard already does four things:

- runs our WhatsApp automation;
- stores every customer conversation;
- calls Claude and Gemini;
- runs on our server.

We are adding a new product inside it: **Sanad**. It is a WhatsApp assistant that finds verified, matching jobs for each customer every day. It applies to them from the customer's own Gmail, with a CV and email tailored to each job.

**Your task right now is Phase 0 only (section 14).** Read the codebase and compare what exists against this brief. Write the result to `docs/sanad/AUDIT.md`, summarize it for me, then stop. Don't change application code, don't write to Firestore, and don't send anything.

### Rules for working with me (all phases)

1. **Language.** Talk to me in Egyptian Arabic. Write code, identifiers, comments, commit messages and docs in English. Customer-facing WhatsApp copy is in Egyptian Arabic (section 4).
2. **Phase gates.** When a phase is done, show me what changed and how you tested it. Then wait for my go-ahead. Plan before any change that touches more than a few files.
3. **Git.** Work on `feature/sanad`, in small commits, with one PR per milestone. Never push to `main`.
4. **Production safety.**
   - Nothing you run may send a real WhatsApp message or email. Every sender defaults to `DRY_RUN=true` outside production, and tests use fakes.
   - You may only read production Firestore, never write to it. During Phase 0, reads use `limit`. Writes, deletes and migrations need my approval. Use the emulator for development.
   - Never use or touch the sales numbers' sessions: the official 011 number on the Cloud API, and the gateway numbers. Sanad gets its own sessions.
   - Never message the existing customer base in bulk (9,422 records). Sanad only messages people who opted in through a Sanad link.
5. **Secrets.** Keep secrets in env or a secret manager only. Never commit, log or print tokens.
6. **Isolation.** Sanad has its own:
   - module or folder;
   - Firestore collections (`sanad_*`);
   - WhatsApp sessions.

   It sits behind a feature flag `SANAD_ENABLED`, which is off in production by default, and it has a global kill switch.
7. **Conflicts.** If the code contradicts this brief, don't quietly pick one. List it under "Conflicts" in the audit and ask me.

## 1. Problem

Customers write to CVeeez asking «في شغل؟» ("Any jobs?"). They want jobs, not only CVs. New conversations and sales fell by more than half in five weeks. We have weeks, not months, to ship something our ads can sell.

Most jobs our customers can get are «ابعت الـ CV على الإيميل» ("send your CV by email") posts. They appear in:

- Facebook groups;
- LinkedIn posts;
- Telegram channels;
- recruitment offices.

They aren't on job boards. Competing tools work inside a single job board or only on a computer, so they don't reach these posts:

- Simplify is a desktop browser extension.
- BaytGPT applies only inside Bayt.
- The Wuzzuf app applies only inside Wuzzuf.

Sanad's edge has three parts:

- a verified base of these email-apply jobs;
- applications sent from the customer's own email, from a phone;
- the audience CVeeez already has.

**v1 users:** Egypt only; engineers and accountants (Dec 17, 2026: widened to eight white-collar tracks, DECISIONS #109; Dec 24: five worker fields, #146). About 90% of our paying customers are white-collar. Blue-collar customers are sent to CVeeez's free jobs site. The Gulf comes later.

## 2. Decisions already made (the council)

A council of four advisors reviewed the plan in two rounds and cross-checked each other: a recruiter, a conversation designer, a systems engineer and a strategist. Their overall confidence is 65%. Treat these as decisions, and challenge one only with evidence from the code.

| Decision | Why |
|---|---|
| WhatsApp is the only interface. It runs through an unofficial library, on numbers used only by Sanad | Customers apply from their phones, there's no app to install, and the dashboard already runs WhatsApp |
| Applications go out from the customer's own Gmail through the Gmail API, `gmail.send` scope only | HR sees an email from a real person, and every application sits in the customer's Sent folder as proof |
| Email-apply posts come first. Job-board jobs get an "apply kit" the customer submits himself | Job boards ban bots, and email posts are where competitors aren't |
| Everything is automated except checking each job, which moderators do in v1 | One fake or wrong job sent from a customer's email destroys trust. Moderator decisions are logged so this check can be automated step by step |
| At most 3 Sanad customers per job, highest match only. Requirements a candidate must meet are checked before scoring | Sanad picks a few jobs carefully. It never mass-applies |
| The name is «سند». It says plainly that it's an AI assistant supervised by the CVeeez team | Three of the four advisors picked the name independently. CVeeez is not a recruitment agency, so Sanad never presents itself as one and never promises a job |
| 30 days for 990 EGP. All four advisors rejected 60 days for 1,500 EGP | 1,500 EGP is about 6× today's average sale, and second installments often go unpaid. A long guarantee rests on job supply we haven't measured yet. Renewal at day 30 is the truest signal |
| v1 covers Egypt, engineers and accountants. Pilot with 20–30 past buyers, then grow to 100 | Measure supply and results before scaling |

**Biggest risk:** there may not be enough matching email-apply jobs. If supply is short, cut seats or extend the plan, but never lower the match bar.

The first council round advised selling before building. I chose to build, so the work is ordered by risk. The job-intake screen measures supply, so it ships first.

## 3. Goals and non-goals

**Goals (measured in the pilot):**
- Each subscriber gets at least 3 verified, matching email-apply jobs per working day, each posted less than 72 hours ago.
- At least 40% of subscribers get a call or an interview invite within 30 days.
- At least 30% of subscribers who haven't been hired yet renew at day 30.
- Revenue per new WhatsApp conversation rises from about 16 to 30 EGP.
- Zero invented facts reach an employer.
- Zero cap breaches.
- Zero messages go to people who didn't opt in.

**Non-goals for v1:**
- **No automatic submission** on LinkedIn, Wuzzuf, Bayt or any job board. Bots get accounts banned, so customers get apply kits instead.
- **No scraping** of LinkedIn or Facebook. Jobs come from moderator entry, customer forwards and permitted channels.
- **No app-side automation:** no mobile app, no Chrome extension (Chrome on Android has none), no Android Accessibility automation, no OAuth inside a WebView.
- **No Gulf track yet,** because it needs residency, visa and licensing rules.
- **No cheap alerts-only tier.** Sharing job contacts with many people kills the scarcity we sell.
- **No follow-up emails, voice mock interviews or company shortlists yet.** They come later (section 15).

## 4. How Sanad works for the customer

**Day 0 (what the ads promise).** The customer sends a CV. Within 5 minutes Sanad replies with 3 real matching jobs from this week. Each comes with the reason it matches, and the contact details are hidden.

**Onboarding (under 5 minutes):**
1. The customer sends a CV as a PDF or a photo, or a voice note of about a minute if there's no CV.
2. Sanad sends a confirmation card: «فهمت إن حضرتك محاسب 4 سنين، القاهرة ولا السعودية؟ 1 صح / 2 عدّل».
3. Sanad sends three free matching jobs with reasons. There's no free tailored CV, so we don't lose CV sales.
4. The customer pays.
5. The customer connects Gmail in Chrome. First, Sanad sends a screenshot that explains Google's screen: «إذن إرسال بس، مش هنقرا إيميلاتك».
6. The customer replies to give consent. Store the reply with its time and the version of the consent text.

During onboarding, Sanad also asks short numbered questions:
- residency;
- military status;
- notice period;
- salary floor;
- companies to exclude (the current employer is always excluded).

**First 5 applications:** the customer approves each one. A moderator reviews the first 3 tailored CVs before they go out.

**Daily cycle (Africa/Cairo, working days):**
- **09:00, morning digest:** 3–5 jobs, each with its reason. The customer replies «1 3» or «كله» ("all").
- **Sending:** emails go out during the company's working hours, with random gaps between them.
- **After 5 approvals:** Sanad applies by itself to jobs that score 80 or more. Those jobs are listed in the morning digest, and the customer has 2 hours to cancel any of them.
- **19:00, evening summary:** what was sent today (company, role, link to the post), plus apply kits for job-board jobs.
- **Thursday:** a weekly report replaces the evening summary. It has the counts, the jobs Sanad skipped and why, the poll «حد كلمك؟» ("Did anyone call you?"), and one fact about the market, for example «40% من الإعلانات طالبة Odoo».
- **20 sends with no reply:** a person reviews the CV and the targeting and changes them.
- **When a company calls:** that same day, the customer gets an interview prep pack with expected questions and a salary range.
- **Forward any job:** the customer sends any post, as a photo or text. Sanad checks it, tailors the CV and applies under the same rules.

**Who does what:**

| Who | Does |
|---|---|
| Sanad | Reads posts, scores the match, tailors the CV and email, sends, reports |
| Moderator | Collects posts and checks they're real, reviews each customer's first CVs, fixes Gmail connection problems |
| Customer | Approves by number, submits apply kits on job boards, answers calls from unknown numbers (HR in Egypt usually calls and rarely replies by email) |

**Voice:**
- Sanad says «حضرتك» at first, then follows the customer's way of talking.
- Each message is at most 4 lines and asks for one thing.
- Gulf customers get simple Arabic.
- What employers see (the CV and the email) is in the post's language: English or formal Arabic.
- Customers reply with numbers or polls, not buttons, because buttons break on unofficial libraries.
- Voice notes are accepted and transcribed.

**Proof that builds trust:**
- Every application is in the customer's Gmail Sent folder.
- Every application comes with the post's link or screenshot.
- The weekly report lists the jobs Sanad skipped and why.
- A mobile status page lists every application.
- After a week with no replies, the customer gets a frank message with one specific change.
- «امسح بياناتي» ("delete my data") deletes the customer's data.

## 5. System: the 9-step pipeline

| # | Step | What it does |
|---|---|---|
| 1 | Sources | Jobs come from four places: a moderator entry screen (paste text, a screenshot or a link), customer forwards, jobs from the CVeeez site, and permitted Telegram channels. Store the raw text, the source link, and who captured it and when |
| 2 | Parse | An LLM turns the post into strict JSON, validated with a schema. Fields: employer (or "confidential"), role, city, apply email, subject-line instruction, fields the post asks for (expected salary, notice period, a code), requirements a candidate must meet (residency, nationality, gender, military status, years, certificates), posted date, language, fee request, and scam signals. If the JSON is invalid or there's no apply email, flag the post and don't guess |
| 3 | Verify | Remove duplicates. The apply email must appear verbatim in the post text, and its MX lookup must pass. The post must not ask for money. A moderator approves it (v1). Store each moderator decision and reason |
| 4 | Match | Check the requirements first, then give a 0–100 score with plain reasons the customer can read |
| 5 | Allocate | Apply the caps in section 8 and the seat caps |
| 6 | Tailor and check | Write a CV plus an email of at most 120 words, in the post's language, following the subject-line instruction, using only the customer's confirmed facts. The validator blocks the send if anything new appears. If the post asks something the profile doesn't answer, ask the customer. The PDF must pass the quality check |
| 7 | Approve | The customer approves from the morning digest by replying with numbers, or autopilot applies (section 4) |
| 8 | Send | Send through the Gmail API from the customer's account, within the caps and working hours, with random gaps. Store the Gmail message and thread ids |
| 9 | Log and report | Keep the application log and the status page. Send the evening summary and the Thursday report. Run the random human audit and record the metrics |

Under all of this, Sanad's WhatsApp sessions carry the messages, and Firestore records every step. If a number dies, nothing is lost.

## 6. Data model (Firestore, collections prefixed `sanad_`)

This is a starting point. Adapt the names to the repo's conventions, and link to the existing client records instead of copying them.

- `sanad_jobs`
  - source: type, link, capturedBy, capturedAt;
  - rawText;
  - the parsed fields from step 2;
  - the normalized apply email (the HR inbox);
  - fingerprint;
  - mx: ok, checkedAt;
  - verification: status, by, at, reason;
  - allocation count.
- `sanad_customers`
  - a link to the existing client record;
  - whatsapp: session, backupSession, optInCode, optInAt;
  - profile: track, city, residency, nationality, gender, military status, years, certificates;
  - **facts**: a list of {id, type, value, source, confirmedAt};
  - constraints: notice period, salary floor, excluded companies, current employer;
  - plan: code, startAt, endAt, extraDays;
  - approvals count;
  - autopilot: on, threshold;
  - gmail: connected, address, connectedAt, revokedAt;
  - consent: version, text, at.
- `sanad_applications`
  - customer, job, score, reasons;
  - CV version, email body, the fact ids used;
  - validator: ok, violations;
  - state;
  - approval: mode, at, cancelUntil;
  - send: scheduledAt, sentAt, messageId, threadId;
  - outcome: called, interview, at;
  - audit: sampled, by, verdict.
- `sanad_cv_versions`: PDF path, quality-check results.
- `sanad_oauth`: encrypted refresh token (KMS envelope), scope (must equal `gmail.send`), createdAt, revokedAt.
- `sanad_wa_sessions`: number, role (primary or backup), capacity, active subscribers, health (status, lastSeen), bannedAt.
- `sanad_outbox`: recipient, session, type (digest, summary, weekly, reply, kit), body, scheduledAt, sentAt, dryRun, idempotency key.
- `sanad_counters`: update these in transactions. They count:
  - sends per customer per day;
  - sends per HR inbox per 7 days;
  - customers per job;
  - proactive messages per customer per day.
- Logging and metrics: `sanad_moderator_reviews`, `sanad_audit_log`, `sanad_metrics_daily`.

**Application states:**

- The normal path is `drafted → validated → awaiting_approval → approved → scheduled → sent`.
- After `sent`, the application ends as `replied`, `called`, `interview` or `no_response`.
- It can leave the path at any point as `blocked(reason)`, `cancelled` or `failed(retryable)`.

**Reference:** `docs/sanad/reference/cveeez_autoapply_audit_code/cveeez_schema_v2.sql` is a Postgres design from an earlier review. It covers a state machine, a leasing queue, consents, encrypted OAuth with a scope check, and answer memory. Port the ideas, but don't add Postgres unless Firestore can't meet a requirement; if that happens, make the case in the audit. Enforce caps with transactional counters, and run a single dispatcher at MVP scale.

## 7. WhatsApp through an unofficial library

These libraries break WhatsApp's terms, so expect a number to be banned at some point, and design for it.

1. **Numbers just for Sanad.** Keep them separate from sales. Use aged numbers that have been in use before, not new ones. Reuse the library and session code the dashboard already has, and don't add a second library without a strong reason.
2. **The customer starts the chat.** Customers join through a wa.me link with a code (`?text=SANAD-XXXX`) and are asked to save the number. The outbox refuses any recipient without a Sanad opt-in record.
3. **100–150 subscribers per number** at most. Assign new subscribers by capacity.
4. **At most 2 proactive messages per customer per day:** the morning digest and the evening summary. On Thursday the weekly report replaces the summary. Replies to messages from the customer have no cap.
5. **Random gaps and varied wording,** like the media rate limit the dashboard already runs. Never send identical messages in a burst.
6. **A backup number, announced at onboarding, with email as a fallback.** All state lives in Firestore, so a banned number loses nothing. Monitor session health, alert admins, and move a number's subscribers to the backup in one step.
7. **No bulk sends** to the existing customer base from Sanad numbers.
8. **The Gmail link must open in Chrome,** not in Facebook's or any other app's built-in browser. Google blocks sign-in in embedded browsers (`disallowed_useragent`). Detect in-app browsers on the landing page and show the steps to open the link in Chrome.

## 8. Guardrails

Enforce each guardrail in code, and give each one a test that includes negative cases.

1. **No invented facts.** Every claim in the CV and email maps to a confirmed fact id. An employer, title, date, skill or number that isn't in the profile blocks the send.
2. **Apply email.** It appears verbatim in the post and passes an MX lookup.
3. **At most 3** Sanad customers per job, highest scores first.
4. **At most 10** sends to one HR inbox in any 7 days, across all customers.
5. **At most 5** sends per customer per day, during working hours, with random gaps.
6. **No re-applying** to the same company and role within 60 days.
7. **Post age:** 10 days at most. Posts under 72 hours old come first.
8. **No posts that ask applicants for money.**
9. **Never apply to** the customer's current employer or excluded companies.
10. **A bounced address** is removed for every customer.
11. **Unknown answer:** if the post asks something the profile doesn't cover, ask the customer. Never guess.
12. **Random audit:** hold 5% of applications for a person to review before sending. This is on top of each customer's first 3 CVs.
13. **Gmail access:** `gmail.send` only, with tokens encrypted. The customer can revoke access in one tap, by WhatsApp command or on the status page. Revoking also revokes the grant at Google and deletes the token.
14. **No automatic submission** on LinkedIn or job boards.
15. **Data protection (Egypt's PDPL):**
    - Store each customer's consent.
    - Keep a log of every application.
    - «امسح بياناتي» triggers a soft delete, then a purge, and revokes the Gmail token.

    The licence filing is a business task, not code.
16. **WhatsApp:** the opt-in check and the 2-proactive-messages limit from section 7.

**Time:** use the IANA zone `Africa/Cairo`, because Egypt has daylight saving time. Never use a fixed +02:00. Working days and hours are config, defaulting to Sunday–Thursday, 09:00–17:00.

## 9. Gmail sending

- **Scope:** exactly `https://www.googleapis.com/auth/gmail.send`. It's a sensitive scope, not a restricted one, so no CASA security assessment is needed. Never request read scopes.
- **Before verification:** publish the OAuth app **In production** while it's unverified. That allows up to 100 users. Users see Google's "unverified app" warning, which the onboarding screenshot explains. Never use **Testing** mode, because refresh tokens there expire after 7 days.
- **Google verification: approved 2026-12-22.** The "before verification" point above is history. What Google needed:
  - a verified domain;
  - a homepage;
  - a privacy policy that covers send-only use;
  - a justification for the scope;
  - a demo video of the consent screen and one send.

  Submit as soon as the flow works.
- **Expired or revoked access:** handle `invalid_grant` by marking the customer disconnected and asking them to reconnect in the next digest.
- **Message format:** send MIME with the PDF attached and the subject the post asked for.
- **Idempotency:** one application produces one email, even when a send is retried.
- **Open issue: bounces.** With `gmail.send` only, we can't read the bounce notices that land in the customer's inbox. Proposal:
  - run an MX check before every send;
  - the customer reports «الإيميل رجع» ("the email bounced") or forwards the bounce;
  - one report removes the address for every customer.

  Don't add read scopes to solve this.
- **HR replies:** the same limit applies, so we can't see them. Outcomes come from the Thursday poll and customer reports.

## 10. Package, pricing and guarantees

Store all of this as config, not constants.

- **Plans:**
  - `sanad_30d`: 990 EGP for 30 days, including a tailored ATS CV.
  - `sanad_30d_returning`: 750 EGP for past CV buyers and for renewals.
  - `sanad_gulf_30d`: 1,490 EGP. It comes later and is disabled in v1.
- **Guarantee 1:** at least 30 email applications in 30 days; apply kits don't count. If the count isn't reached, the plan extends for free until it is. The number is config; after the pilot it becomes 60% of measured supply.
- **Guarantee 2:** if at least 15 customer-approved sends bring no interview invite, the next month is free. Flag these customers for ops, with a one-click grant.
- **Seat caps:** a limit per track, city and month (for example, 20 accountants in Cairo), with a waitlist. The "first 100 founding members" offer matched Google's 100-user cap before verification; Google approved on 2026-12-22, so that cap is gone.
- **Payments:** use the dashboard's existing Kashier flow. v1 takes a single payment. Plans are data, so this can change later.
- **Cost estimate:** this is the strategist's estimate and hasn't been measured. Per subscriber per month:
  - LLM: 30–80 EGP;
  - moderator time: 100–150 EGP;
  - servers: about 20 EGP;
  - total: 150–250 EGP.

  Log LLM tokens and moderator minutes per customer so we can measure the real cost.

## 11. Requirements

### P0: the pilot can't run without these

**R1 · Job intake and supply counter (build this first).**
- [ ] A moderator pastes text, a screenshot or a link, and the parsed fields appear for editing. The JSON validates against the schema.
- [ ] Duplicates are flagged. The verbatim-email check and the MX check are shown. Approving or rejecting a post requires a reason.
- [ ] A daily count of verified jobs by track, city and age (under 72 hours, under 10 days) is visible.

**R2 · Sanad WhatsApp onboarding.**
- [ ] A wa.me code creates the opt-in record and assigns a session within capacity. The backup number is announced.
- [ ] A CV as a PDF, photo or voice note becomes a profile and a list of facts the customer confirms by number.
- [ ] The consent reply is stored with its time and the version of its text.
- [ ] The outbox refuses recipients without an opt-in. This is tested.

**R3 · Day-0 jobs.** Within 5 minutes of a new CV, the customer gets 3 matching jobs with reasons and no contact details. If there are no matches this week, the customer gets an honest message saying so.

**R4 · Gmail connection.**
- [ ] The consent screen asks only for the send permission.
- [ ] The token is stored encrypted.
- [ ] Revoking from WhatsApp works.
- [ ] Testing mode is never used.

**R5 · Match and allocate.** Requirements are checked before scoring, and every score comes with reasons. Guardrails 3–9 from section 8 hold, including under concurrent runs. This is tested.

**R6 · Tailor and validate.**
- [ ] A test with a planted fake employer, date or skill blocks the send.
- [ ] The email is at most 120 words, in the post's language.
- [ ] The PDF passes the quality check.

**R7 · Digest and approvals.**
- [ ] «1 3» and «كله» parse correctly, and anything else gets a clarifying reply.
- [ ] Autopilot starts only after 5 approvals and only for scores of 80 or more.
- [ ] The 2-hour cancel works.

**R8 · Sender.**
- [ ] At most 5 sends per customer per day.
- [ ] Sends happen only in working hours, with random gaps.
- [ ] Sends are idempotent and respect `DRY_RUN`.
- [ ] Gmail message ids are stored.

**R9 · Customer reporting.**
- [ ] The evening summary goes out.
- [ ] The Thursday report goes out with the «حد كلمك؟» poll.
- [ ] The status page works through a signed per-customer link, with no personal data in the URL.

**R10 · Admin.**
- [ ] A global kill switch and a per-customer kill switch.
- [ ] A `DRY_RUN` toggle.
- [ ] A metrics page with the numbers from section 12.
- [ ] The 5% audit queue.

### P1: fast follows
- Apply kits for job-board jobs: the job link, the PDF, and each answer in its own message so it copies in one tap.
- The interview prep pack, as text.
- Forward any job.
- Human review after 20 sends with no reply.

### P2: design for these, don't build them
- Automated sourcing from permitted sources, with no LinkedIn or Facebook scraping.
- Wider autopilot.
- One follow-up email after 7 days, when the customer confirms there was no reply.
- Voice mock interviews.
- The Gulf track.
- Candidate shortlists for companies (CVeeez for business).

## 12. Metrics and kill criteria

| Metric | Target | Why |
|---|---|---|
| Matching email jobs per subscriber | ≥ 3 per working day, posted less than 72 hours ago | Without enough real matches, keeping the guarantee would mean applying to poor matches |
| Subscribers with a call or interview invite | ≥ 40% within 30 days | It's what the customer pays for |
| Renewal at day 30 | ≥ 30% of subscribers not yet hired | The truest measure of value |
| Revenue per new conversation | 30 EGP (about 16 today) | What makes the ads profitable |
| Replies or calls per send | ≥ 4% | An early warning before day 30 |

**Supply math:** 100 subscribers × 30 applications ÷ 3 customers per job = 1,000 verified jobs a month, about 45 per working day. A 30-person pilot needs 300 a month, about 14 a day. That's why R1 ships first.

**Kill criteria:**
- If verified supply for a niche stays below what its seats need for a week, cut the seats or extend plan days. Never lower the match threshold.
- If replies or calls are under 4% of sends by day 14, turn autopilot off and review the CVs and the targeting.

## 13. Extend, rebuild, or mix: the decision rule

**Default:** extend the dashboard. Build Sanad as a separate module inside it, with its own:

- folder;
- `sanad_*` collections;
- WhatsApp sessions;
- worker or queue;
- feature flag.

Use open source only for standard parts. Don't rebuild what works.

**Recommend a separate service only if at least one of these is true.** The service would still share Firestore and the dashboard's admin screens.

- The current hosting can't run a worker that keeps running in the background and a scheduler.
- The WhatsApp code can't keep Sanad's sessions apart from the sales sessions.
- A Sanad crash or ban could take sales messaging down.
- The module would need changes to core sales flows in many places.

**Recommend rebuilding an existing part only with evidence.** Show concretely that it's unsafe or unmaintainable, and give an estimate showing that rebuilding it costs less than fixing it.

## 14. Phase 0: the audit (do this now)

This phase is read-only, and you may only create files under `docs/sanad/`. Deliver `docs/sanad/AUDIT.md` in English, then send me a summary of at most 10 lines in Egyptian Arabic.

**A. What exists, with file paths:**
- Stack and versions, and how and where it's deployed: Vercel, a server, or both.
- Where processes that keep running live: WhatsApp sessions, cron jobs or schedulers, queues.
- The WhatsApp library and its version, and how it handles:
  - sessions;
  - numbers (the 011 Cloud API number versus the gateway sessions);
  - webhooks;
  - rate limits, including the media limit.
- The AI integration:
  - the Claude and Gemini clients;
  - prompts and structured output;
  - cost logging;
  - the AI Salesperson pieces.
- Firestore: the collections for clients, conversations, payments and tasks; the security rules; the indexes.
- Auth and roles (admin, moderator), and payments (Kashier).
- The MCP servers (cveeez-admin and cveeez-viewer), and whether Sanad tools can be added there.
- CV generation: is the CVeeez CV builder in this repo? Can it render a CV from structured data to a PDF on the server?
- Tests, CI, lint and type checks; secrets handling; logging and monitoring.

**B. Component table.** List every Sanad part from sections 4 to 11. Mark each one as:

- reuse as-is;
- extend;
- build new;
- an open-source package (name, licence, last release).

Give each an effort size (S, M or L) and a risk.

**C. Architecture recommendation.** Use the rule in section 13, with evidence.

**D. Risks and quick fixes.** Cover what you find on:

- security;
- data exposure;
- how far a WhatsApp ban would spread;
- secrets;
- Firestore rules.

**E. Conflicts** between this brief and the code.

**F. Phase 1 task list.** Each task takes a day or less, and riskiest work comes first. Give each task acceptance criteria and the files it touches.

**G. Questions for me,** split into blocking and non-blocking.

Then stop and wait.

## 15. Delivery plan (3 weeks after I approve Phase 0)

**Week 1:**
- R1, job intake and supply counter. Moderators start using it right away.
- R2, onboarding on Sanad's sessions, and R4, the Gmail connection. Prepare Google verification and submit it when the flow works.
- My side, not code: file for Google verification and the data-protection licence, and get aged numbers for Sanad.

**Week 2:**
- R5, match and allocate.
- R6, tailor and validate.
- R7, digest and approvals.
- R8, the sender.
- The kill switch.

**Week 3:**
- R3, Day-0 jobs.
- R9, summaries, report and status page.
- R10, metrics and the audit queue.
- Any P1 items that fit.
- The pilot: 20–30 past engineer and accountant buyers, invited one by one with a Sanad link (no bulk message), then up to 100.

**Later:** the P2 list in section 11.

## 16. Open source: use and avoid

**Use these.** Confirm licence and maintenance in the audit.

| For | Use |
|---|---|
| WhatsApp | The library the dashboard already runs (WAHA, Baileys or whatsapp-web.js). Don't add a second one |
| Gmail and OAuth | The official `googleapis` and `google-auth-library` |
| MX check | Node's `dns.promises.resolveMx` |
| Strict LLM output | `zod`, or the structured output of the AI SDK the dashboard already uses |
| Queue and scheduler | Whichever fits the hosting: BullMQ with Redis on a server, Cloud Tasks and Cloud Scheduler on GCP, or a Firestore leasing queue with transactions at MVP scale |
| Voice notes | A provider already integrated that accepts audio (Gemini does), or a speech-to-text API |
| CV photos | The LLM's image input |
| De-duplication | `fingerprint.ts` from the attached package. It handles Arabic and English names, confidential employers and re-posts |
| PDF quality | `qa/pdf_check.ts` from the attached package, as the one-page and ATS-readability check |

**Avoid these:**
- **Auto-apply bots and scrapers** for LinkedIn, Indeed or job boards. They break terms, get accounts banned, and are built for other markets anyway.
- **Browser automation that submits applications.** Ignore `qa/isolation.ts` in the package; it belonged to the old browser-based plan.
- **GPL or AGPL code** copied into the dashboard without asking me.

## 17. Open questions

**Blocking. Answer these in Phase 0:**
- Where can a worker that keeps running in the background run, next to the dashboard?
- Which WhatsApp library is in use, and can Sanad's sessions be isolated from the sales sessions?
- Can the CV builder render a tailored CV from data to a PDF on the server?
- Do the Firestore rules limit each moderator and customer to the data they should see?

**Non-blocking:**

| Question | Who answers |
|---|---|
| How to handle bounces with send-only access (proposal in section 9) | Engineering and product |
| Do WhatsApp polls work reliably on our library, with numbers as the fallback? | Engineering |
| Working days and hours per company: default Sunday–Thursday 09:00–17:00, overridable per post | Product |
| PDPL licence details and Google verification timing | Dr. Khalifa |

## 18. Definition of done for v1

20 pilot customers run end to end for 7 days, and:
- no invented fact reaches an employer;
- no cap is breached;
- no message goes to anyone who didn't opt in;
- every send is visible in the customer's Gmail Sent folder;
- the kill switch has been tested;
- the metrics page is live;
- `DRY_RUN` is off only in production.

## Attachment

`cveeez_autoapply_audit_code.zip` holds the code from an earlier review, run and tested on 17 Nov 2026. Unzip it into `docs/sanad/reference/`.
- Reuse `fingerprint.ts` and `qa/pdf_check.ts`.
- Read `cveeez_schema_v2.sql` as a reference model only.
- Ignore `qa/isolation.ts`.
