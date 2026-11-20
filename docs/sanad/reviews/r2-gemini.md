VERDICT: needs-changes

### G1 [critical] O4 Denominator & "Unknown" Filter Disables the Day-14 Kill Switch
- **Where**: §1.1 (O4), §1 preface
- **Problem**: O4 defines its denominator as "Sends with an attributed outcome report · day 14", while §1 explicitly mandates: `"Unknown" outcomes are reported separately and never counted as success or failure`. In Egypt, HR silence is the standard rejection mode (>95% of job applications receive no response). Under these rules, any send met with silence has no outcome report, is classified as "unknown", and is excluded from the denominator. If 100 applications go out, 99 meet silence, and 1 applicant reports a phone interview, O4 calculates 1 / 1 = 100%. This completely breaks the brief's primary early-warning kill criterion (Brief §12: < 4% of sends by day 14 halts autopilot and triggers review).
- **Evidence**:
  - PLAN.md §1: `"Unknown" outcomes are reported separately and never counted as success or failure.`
  - PLAN.md §1.1 (O4): `Sends with an attributed outcome report · day 14`
  - SANAD_BRIEF.md §12: `Replies or calls per send: ≥ 4%... Kill criteria: If replies or calls are under 4% of sends by day 14, turn autopilot off and review the CVs and the targeting.`
- **Fix**: In §1.1, change O4 Denominator to: `Total applications sent whose 14-day post-send window has matured · day 14`. Add an explicit exception to §1 preface: "Exception for O4: an application with no reported outcome at day 14 is counted as zero response (failure) in the denominator, not excluded as unknown."

---

### G2 [critical] Day-0 Jobs (R3) Trapped in Phase J, Breaking the Onboarding-to-Payment Funnel
- **Where**: §4 (Phase F, Phase G, Phase J6), §5 (Critical path)
- **Problem**: The brief defines Day-0 matching jobs (R3) as the pre-payment hook delivered within 5 minutes of CV submission to convince the user to pay before connecting Gmail. In PLAN.md, Day-0 matching is placed in task J6 inside Phase J ("Daily loop"). Phase J depends on Phase C (Gmail OAuth) and Phase I (Tailoring and PDF rendering). Deferring Day-0 to Phase J makes it impossible to onboard (Phase F) or activate (Phase G) customers according to the brief's product funnel, and forces recommendations with hidden contacts to depend on Gmail sending and PDF generation systems they do not need.
- **Evidence**:
  - SANAD_BRIEF.md §4: `1. The customer sends a CV... 2. Sanad sends a confirmation card... 3. Sanad sends three free matching jobs with reasons. There's no free tailored CV, so we don't lose CV sales. 4. The customer pays. 5. The customer connects Gmail in Chrome...`
  - PLAN.md §4 (J6): `J6 Day-0: 3 matching jobs within 5 minutes of CV receipt (brief R3), contacts hidden, honest message if none.`
  - PLAN.md §5: `Phase J | Needs before start: C, E, H, I`
- **Fix**: Move Day-0 job generation from Phase J6 into Phase H as task H5: `H5 Day-0 preview: match top 3 active jobs from sanad_jobs with apply email/contacts redacted; returns honest fallback if empty.` Update Phase F and Phase G to invoke H5 upon profile confirmation, decoupling Day-0 from Gmail (Phase C) and PDF Tailoring (Phase I).

---

### G3 [critical] Canonical Vacancy Merging by "Same Inbox" Collapses Distinct Roles into One Vacancy
- **Where**: §4 (Phase B4)
- **Problem**: B4 defines duplicate candidates as `same fingerprint or same apply inbox within 30 days`. In Egypt, major employers and recruitment agencies use a single corporate inbox (e.g., `careers@company.com`, `recruitment@orascom.com`, or `hr.cairo2026@gmail.com`) across dozens of completely different job postings. Under B4, if an employer posts for a "Site Civil Engineer" on Day 1 and a "General Accountant" on Day 10, the second post is flagged as a duplicate candidate and merged into the same canonical vacancy. This caps total applicants across completely different disciplines to 3 and corrupts match allocation.
- **Evidence**:
  - PLAN.md §4 (B4): `B4 Canonical vacancy: duplicate candidates = same fingerprint or same apply inbox within 30 days (catches Arabic/English copies). The moderator merges aliases into one vacancy, and every cap counts the vacancy, not the post.`
  - AUDIT.md §E8: `For Sanad, key confidential posts on the normalised apply email + title (+ city).`
- **Fix**: In Phase B4, change the duplicate candidate definition to: `duplicate candidates = same fingerprint OR (same normalised apply email AND normalised title AND city within 30 days). Distinct job titles sharing an HR inbox are maintained as separate vacancies (subject to the 10 sends/7 days inbox cap in H4, never merged into one vacancy).`

---

### G4 [critical] GOWS Engine Cannot Import 99's 1.4 GB WEBJS Session, Requiring Manual Physical QR Re-scan
- **Where**: §4 (Phase E2, E7), §5
- **Problem**: E7 treats moving 99 to Sanad as an infrastructure and queue cutover. However, sales WAHA runs the WEBJS engine (Chromium profile storing LocalStorage/IndexedDB, where 99's folder is 1.4 GB), whereas Sanad runs GOWS (Go `whatsmeow`, which stores SQLite/protobuf cryptographic tokens). GOWS cannot import or read WEBJS session directories. Migrating 99 to GOWS inevitably terminates 99's active session in sales WAHA and requires physical access to the device holding the 99 SIM to scan a fresh QR code.
- **Evidence**:
  - AUDIT.md §A3: `Unofficial gateway: WAHA (devlikeapro/waha, WEBJS engine)... The 99 session folder is 1.4 GB.`
  - DECISIONS.md #9: `Sanad WAHA engine: GOWS (browserless) with a hard --memory 768m.`
  - PLAN.md §4 (E7): `99 cutover: freeze 99's sales queues... exclude it from every sales send/heal/history-import/session path... keep its conversation history readable... rollback plan. Only after 38 is WORKING.`
- **Fix**: Add to E7: `Acknowledge that GOWS cannot parse WEBJS session storage; session migration is impossible. Cutover requires re-authenticating 99 via a fresh QR scan directly into the Sanad GOWS container. Schedule physical access to the SIM device during off-hours, recognizing that scanning into GOWS will instantly terminate 99's connection on sales WAHA.`

---

### G5 [major] Egyptian Weekend Breaks the 72-Hour Freshness Requirement on Sunday Mornings
- **Where**: §1.1 (O1), §4 (B5, B6)
- **Problem**: In Egypt, the working week runs Sunday through Thursday. Friday and Saturday are the official weekend; recruitment offices and corporate HR post virtually no vacancies on those days. A vacancy posted Thursday at 11:00 AM is 70 hours old by Sunday at 09:00 AM; a vacancy posted Wednesday afternoon is > 88 hours old. Because Friday and Saturday yield no fresh postings, Sunday digests will consistently fail O1 (< 72 h freshness) despite Sunday being Egypt's primary working day.
- **Evidence**:
  - PLAN.md §1.1 (O1): `≥ 3 eligible, matching email-apply jobs per subscriber per working day, each posted < 72 h`
  - SANAD_BRIEF.md §8: `Working days and hours are config, defaulting to Sunday–Thursday, 09:00–17:00.`
- **Fix**: Update O1 and B5 to state: `Freshness window is 72 working hours (3 business days), which pauses over the Egyptian weekend (Friday and Saturday) and statutory holidays. A post from Thursday morning remains fresh on Sunday morning.`

---

### G6 [major] Egyptian HR Phone Calls Cannot Be Attributed by Application ID
- **Where**: §1.1 (O4), §4 (J5)
- **Problem**: O4 requires outcome reports to contain an `application id`. In Egypt, recruiters call candidates directly on mobile phones from personal/unlisted numbers and almost never cite application IDs, vacancy reference codes, or formal corporate parent names. When a subscriber reports «شركة كلمتني للمقابلة» ("A company called me for an interview"), they cannot supply an `application_id`. Forcing `application_id` on phone outcomes discards valid interview calls and distorts early signal tracking.
- **Evidence**:
  - PLAN.md §1.1 (O4): `Source: Outcome reports with application id`
  - SANAD_BRIEF.md §4: `Customer answers calls from unknown numbers (HR in Egypt usually calls and rarely replies by email)`
- **Fix**: Amend O4 and J5: `Outcome reports accept either an exact application_id (from email replies) OR a reported company name / role from the customer's sends in the preceding 14 days, matched to the application record via moderator resolution.`

---

### G7 [major] Claim-Level Validator False-Block Cascade on Arabic-to-English Profiles
- **Where**: §4 (Phase I1, I3, I5)
- **Problem**: In Egypt, candidates submit voice notes or profiles in Egyptian Arabic, but over 90% of engineering and accounting vacancies mandate an English CV and email. Plan I1 dictates: `new paraphrase or translation is allowed only if the validator can trace every claim, otherwise it goes to moderator review`. Exact fact-ID mapping cannot deterministically verify semantic translation equivalents (e.g., mapping «إشراف على صب وتنفيذ خرسانات» to "Supervised structural concrete pouring and formwork inspection"). This will cause the validator to false-block nearly all English applications generated from Arabic source facts, flooding the human review queue and halting dispatch.
- **Evidence**:
  - PLAN.md §4 (I1): `new paraphrase or translation is allowed only if the validator can trace every claim, otherwise it goes to moderator review.`
  - PLAN.md §4 (I5): `validator 0 misses on ≥ 50 planted cases; false-block rate reported.`
- **Fix**: In Phase I, implement a structured bilingual translation lexicon for verified profile facts (roles, skills, certifications). In I5, establish a mandatory pass gate for false-blocks: `false-block rate must be ≤ 10% on a bilingual fixture of 30 Arabic-profile/English-post pairs before exiting Phase I.`

---

### G8 [major] 38 Re-connection Lacks a Stability Soak Gate Before Freezing 99, Endangering Sales
- **Where**: §4 (Phase E7), §1.2 (S5)
- **Problem**: DECISIONS #10 permits moving 99 only after 38 is "WORKING". Session 38 has been stuck in `SCAN_QR_CODE` for weeks. WhatsApp sessions reconnected after prolonged dormancy frequently disconnect, fail message sync, or suffer rapid bans under sudden traffic. Transitioning 99 as soon as 38 momentarily displays `WORKING` risks leaving sales messaging solely on number 63 if 38 drops under load, violating S5.
- **Evidence**:
  - DECISIONS.md #10: `99 moves to Sanad after 38 is WORKING.`
  - AUDIT.md §A3: `Today 99 is one of only two WORKING CVeeez gateway numbers (63 and 99). 38 and 501 are in SCAN_QR_CODE... Moving 99 leaves CVeeez gateway sales on 63 alone unless 38 or 501 is re-scanned first.`
- **Fix**: Update Phase E7 prerequisites: `38 must maintain a continuous WORKING state, pass automated health checks, and process live sales traffic without disconnection for at least 48 continuous hours before 99's sales queues are frozen.`

---

### G9 [major] In-App Browser Landing Page Breaks iOS Safari / WhatsApp Webview Users
- **Where**: §4 (Phase C2), §6
- **Problem**: Phase C2 specifies a "Chrome-only landing with in-app-browser detection". On iOS devices, WhatsApp opens web links inside `SFSafariViewController` or in-app Safari. Chrome is not installed on all iOS devices, and web pages cannot force-launch Chrome without app-specific custom schemes. Furthermore, Google OAuth does NOT block `SFSafariViewController` on iOS or Chrome Custom Tabs on Android; it only blocks embedded webviews (e.g., inside Facebook or Instagram). Forcing "Chrome-only" strands iOS subscribers.
- **Evidence**:
  - PLAN.md §4 (C2): `OAuth: Chrome-only landing with in-app-browser detection; exactly gmail.send`
  - SANAD_BRIEF.md §7.8: `The Gmail link must open in Chrome, not in Facebook's or any other app's built-in browser. Google blocks sign-in in embedded browsers (disallowed_useragent).`
- **Fix**: Update C2: `Landing page detects restricted embedded WebViews (FB/IG/TikTok) and provides a 'Copy Link' button + OS-specific instructions: Chrome on Android, system Safari on iOS. Do not enforce Chrome-only on iOS.`

---

### G10 [major] Blue/Green Deploy Kills Active Firestore Leases, Stalling the Sanad Scheduler
- **Where**: §4 (Phase E4), AUDIT.md A1-A2
- **Problem**: During VPS deploys, `app_a` and `app_b` overlap for ~40s. The system cron triggers ticks every minute. If an active tick on `app_a` acquires a Firestore lease on `sanad_outbox` or application dispatching and is terminated by `rollout.sh` (`docker stop`), the lease remains locked until `leaseUntil` expires. If the lease TTL is several minutes, all Sanad outbound messaging freezes after every production deploy.
- **Evidence**:
  - AUDIT.md §A1: `During every deploy both slots run for about 40 s.`
  - PLAN.md §4 (E4): `Firestore lease + fencing...`
- **Fix**: Add to E4: `Register a SIGTERM signal handler in the Next.js standalone server to immediately release any held Firestore leases on sanad_outbox and dispatcher docs during graceful shutdown. Bound lease TTL to 90 seconds maximum with a 30-second renewal heartbeat.`

---

### G11 [major] Google Verification Submission Requires a Demo Video Showing Non-Existent Features in Phase C
- **Where**: §4 (Phase C5), §1.3 (D2), §5
- **Problem**: Phase C exit gate mandates: `verification submitted`. Google OAuth Trust & Safety requires an unedited video demonstrating the user initiating the OAuth flow, the client ID in the address bar, the consent screen, and the application actively utilizing the requested scope (`gmail.send`) in its production context. At the end of Phase C, Matching (H), Tailoring (I), WhatsApp UI (E, F), and Outbox (E4) do not exist. Submitting an artificial mock video risks immediate rejection by Google reviewers and a multi-week review lockout.
- **Evidence**:
  - PLAN.md §4 (C5, Exit gate): `Exit gate: a staff account connects in Chrome on a phone and sends one email to a staff inbox (L5); verification submitted.`
  - SANAD_BRIEF.md §9: `Google verification: prepare it in week 1... Submit as soon as the flow works.`
- **Fix**: Split C5 into preparation and submission: `C5 prepares verification assets (send-only privacy policy, Search Console verification, domain setup). Move 'verification submitted' to the Phase L (Dogfood) exit gate, using video footage of an authentic end-to-end tailored application send.`

---

### G12 [major] No Plan Branch / Kill Contingency for Accountant Track Supply Failure
- **Where**: §0, §4 (Phase B exit gate), §4 (Phase M)
- **Problem**: §0 proves that public Telegram channels yield only ~0.3 accountant jobs/day. If Phase B manual intake reveals that Facebook/LinkedIn also fail to yield the required ≥ 10 fresh email-apply accountant jobs/day, the plan provides no contingency. Phase M blindly specifies inviting past engineer and accountant buyers without a conditional branch.
- **Evidence**:
  - PLAN.md §0: `Accountant email-apply supply on Telegram is close to zero... Total ≈ 5 engineers + ≈ 0.3 accountants per day.`
  - PLAN.md §4 (Phase B exit gate): `Seat rule: for N seats in one track/city, need ≥ N distinct fresh matching vacancies per working day...`
- **Fix**: Add an explicit decision gate to Phase B exit: `If accountant supply after 5 days of manual intake remains < N seats/day, suspend the Accountant track for the pilot. Proceed to Phase M exclusively with the Engineering track, and notify the owner to delay accountant marketing.`

---

### G13 [major] Verbatim Email Rule (S4) Blocks Postings with Common Anti-Spam Obfuscation
- **Where**: §1.2 (S4), §4 (B3)
- **Problem**: Egyptian HR posters regularly obfuscate email addresses to deter scrapers (e.g., `careers [at] company.com`, `hr@company .com`, or `jobs AT company DOT com`). S4 states: `No email to an address not verbatim in the post`. If a moderator de-obfuscates an email in the intake screen, send-time validation detects that the address is not verbatim in `rawText` and blocks the send.
- **Evidence**:
  - PLAN.md §1.2 (S4): `No email to an address not verbatim in the post. Parser rule + re-check at send.`
  - PLAN.md §4 (B3): `Moderator screen: editable fields; badges (duplicate, verbatim, MX, fee, scam); pick the apply email when there are several`
- **Fix**: Amend S4 and B3: `The apply email must match verbatim in rawText OR match a moderator-approved de-obfuscation transform (stripping spaces, resolving [at]/[dot]) logged with moderator ID and signature.`

---

### G14 [minor] Missing Static Architecture Guard to Prevent Egress to Free LLM Tiers in Shared Dashboard Code
- **Where**: §1.2 (S6), §4 (D2, D6)
- **Problem**: The dashboard contains legacy AI pathways (`src/ai/gateway.ts`, `audio-transcribe.ts`, `runStructuredWithFallback`) that fall back to free tiers (Groq, Zen, NVIDIA). While D2 creates Sanad-specific paid adapters, nothing prevents a developer from importing legacy helper routines into Sanad code.
- **Evidence**:
  - AUDIT.md §A4: `runStructuredWithFallback, which goes Gemini → Groq → Zen → NVIDIA.`
  - PLAN.md §4 (D2): `Sanad never calls audio-transcribe.ts (Groq first, :110), cv-import-from-file.ts or src/ai/gateway.ts.`
- **Fix**: Add to D6: `Implement an ESLint or dependency-cruiser boundary rule in CI that fails the build if any file in src/lib/sanad/** imports from src/ai/gateway.ts, src/lib/audio-transcribe.ts, or src/lib/cv-v2/ai/**.`

---

### G15 [minor] Deletion Flow («امسح بياناتي») Cannot Purge Emails from Customer's Sent Mailbox
- **Where**: §4 (Phase K4), §8 (Guardrail 15)
- **Problem**: Phase K4 defines data deletion for «امسح بياناتي». Customers may assume deleting their data purges outgoing job applications. Because Sanad requests only `gmail.send`, it cannot delete emails from the customer's Gmail Sent folder.
- **Evidence**:
  - PLAN.md §4 (K4): `K4 Deletion: inventory of every location... «امسح بياناتي» → soft delete → purge... Gmail revoked; only hashed proof kept.`
  - SANAD_BRIEF.md §9: `Scope: exactly https://www.googleapis.com/auth/gmail.send... Never request read scopes.`
- **Fix**: Add to K4: `Customer WhatsApp reply to «امسح بياناتي» must state clearly in Egyptian Arabic that while all CVeeez data and tokens are purged, previously sent emails remain in their personal Gmail Sent folder and must be deleted manually if desired.`

---

### G16 [minor] Next.js Docker Container Lacks Private Network Bridge to Sanad WAHA
- **Where**: §4 (Phase E2), AUDIT.md A1, D
- **Problem**: E2 creates the Sanad WAHA container on a private Docker network with no public port. However, `app_a` and `app_b` in `deploy/vps/docker-compose.yml` run on the default host bridge network. The app cannot reach Sanad WAHA without modifying the compose file and deployment script.
- **Evidence**:
  - PLAN.md §4 (E2): `Sanad WAHA container: GOWS, --memory 768m, own key + HMAC, own volumes; a private Docker network shared with both app slots; no public port...`
  - AUDIT.md §A1: `Contabo VPS (8 GB), Docker, Caddy (TLS), blue/green app slots app_a/app_b... deploy/vps/docker-compose.yml`
- **Fix**: Add to E2: `Update deploy/vps/docker-compose.yml and rollout.sh to define the sanad-net external bridge network and attach both app_a and app_b containers during container initialization.`

---

### G17 [minor] Inbound Deduplication on 99 for Old Sales Customers Lacks Persistence Specification
- **Where**: §1.2 (S3), §4 (E4, E7), DECISIONS.md #10
- **Problem**: DECISIONS #10 states that after moving 99, non-subscribers messaging 99 get answered "once with the sales number and saves nothing else". If Sanad literally "saves nothing else", it retains no memory of having responded, causing it to spam the sales redirection message on every subsequent inbound message from that customer.
- **Evidence**:
  - DECISIONS.md #10: `After the move, the Sanad webhook answers a non-subscriber once with the sales number and saves nothing else.`
  - PLAN.md §1.2 (S3): `Only exception: the one inbound-triggered reply to a non-subscriber on 99 pointing to the sales number (DECISIONS #10), deduplicated`
- **Fix**: Clarify in E5/E7: `Persist non-subscriber redirects in a low-overhead Firestore collection sanad_redirects holding {phoneHash, redirectedAt} with a 30-day TTL to enforce single-reply deduplication without retaining personal identifiers.`

---

### G18 [minor] Lack of Warning Threshold Before $30 LLM Monthly Hard Stop
- **Where**: §1.2 (S7), §4 (D3)
- **Problem**: S7 enforces a hard stop at $30/month. If 25 paying pilot subscribers are active, an unannounced hard stop instantly halts all application dispatching without operational warning.
- **Evidence**:
  - PLAN.md §1.2 (S7): `LLM spend ≤ 30 USD/month (owner answer, 2026-11-20)... Hard stop at the cap.`
- **Fix**: Add to D3: `Emit high-priority admin WhatsApp alerts at 70% ($21) and 85% ($25.50) of the monthly spend cap to allow the owner to review usage or increase quota before the hard stop suspends subscriber services.`

---

## Cuts

1. **Cut Phase J7 (Customer Web Status Page)**
   - *What to cut*: Drop the dedicated Next.js public web status page with HMAC-signed expiring links.
   - *Safety argument*: Subscribers already receive daily morning digests, evening summaries, weekly Thursday reports on WhatsApp, and possess proof in their own Gmail Sent folders. Removing the status page eliminates PII leakage risks via forwarded links and saves ~3 engineering days without impacting safety goals S1–S9.

2. **Cut Phase J2 (Autopilot Dispatch Mode)**
   - *What to cut*: Defer automated background dispatching (auto-send after 5 approvals for scores ≥ 80 with a 2-hour cancel window).
   - *Safety argument*: Requiring explicit WhatsApp manual approval («1 3» or «كله») for all sends during the 20–30 customer pilot is strictly safer. It eliminates race conditions between cancellation and dispatch, removes dependency on unverified WhatsApp delivery ACKs, and guarantees direct user consent for every application.

3. **Cut Phase D3 (Two-Phase Commit LLM Tariff Reservation Ledger)**
   - *What to cut*: Replace micro-cost reservations and token ledger rollbacks with provider console hard caps ($30) combined with a simple cumulative Firestore spend counter.
   - *Safety argument*: Provider-level spending limits in the Google Cloud / Anthropic consoles physically prevent cost overruns at the network boundary. Complex transactional software reservation ledgers add failure modes for a pilot projected to spend < $15 total.

4. **Cut Dual-Provider AI Bake-Off & Live Multi-Tier Fallback (Phase D2 / DECISIONS #8)**
   - *What to cut*: Defer Anthropic integration and live model switching for the pilot; execute the pilot solely on paid Gemini Flash.
   - *Safety argument*: The dashboard already has production Genkit bindings for Gemini. Enabling billing on the dashboard's existing GCP project satisfies S6 (paid tier; no model training on customer data) immediately, avoiding divergent prompt behaviors, dual billing adapters, and the external blocker of funding an Anthropic key.

5. **Cut WAHA Native Polls (Phase E / J5)**
   - *What to cut*: Drop WAHA interactive polls (`sendPoll`, `poll.vote`) in favor of plain-text numbered replies («حد كلمك؟ 1 اه / 2 لاء»).
   - *Safety argument*: WAHA documentation indicates interactive polls on browserless GOWS frequently suffer webhook dropouts or compatibility regressions across mobile clients. Standard text numbers share the tested inbound parser (Phase F) and eliminate silent data loss.

---

## Questions for the owner

1. **Accountant Track Viability**
   *Context*: Telegram supply yielded only ~0.3 accountant jobs/day vs ~5 for engineers. If Phase B manual intake confirms accountant email-apply supply in Cairo is insufficient for 10 subscribers:
   - **Option A (Recommended)**: Launch the pilot as an Engineering-only cohort; defer Accountants until job-board apply kits (P1) are built.
   - **Option B**: Cap Accountant pilot seats at 3–5 users and extend the 30-application guarantee window from 30 days to 60 days.
   - **Option C**: Broaden qualification criteria for accountants to include remote and hybrid roles across Egypt.

2. **Autopilot vs. Full Manual Approval for Pilot**
   *Context*: Autopilot creates asynchronous 2-hour cancellation timers that depend on WhatsApp delivery receipts, which are brittle on unofficial gateways.
   - **Option A (Recommended)**: Require explicit customer approval («1 3» or «كله») for all pilot sends; launch autopilot only in v1.1.
   - **Option B**: Keep autopilot as planned (auto-sending scores ≥ 80 after 5 manual approvals with a 2-hour cancellation window).

3. **LLM Provider for Pilot Launch**
   *Context*: DECISIONS #8 specifies Claude Haiku 5.5 primary with paid Gemini fallback, but the Anthropic key is unfunded and requires new adapters. Genkit Gemini is already integrated.
   - **Option A (Recommended)**: Enable billing on the existing GCP project with a $30 cap and run the pilot entirely on paid Gemini Flash; integrate Claude post-pilot.
   - **Option B**: Fund the Anthropic key immediately and build the dual-provider integration before launching Phase F.
