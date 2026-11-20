VERDICT: needs-changes
READY FOR PHASE B: no. Phase B cannot proceed until the JSearch request quota is upgraded or strictly partitioned, the Greater Cairo gazetteer scope is broadened, and a publisher support-email blocklist is added to prevent poisoning the supply pool.

## Findings

### X1 [critical] Accounting track is economically unviable (≈2% email jobs) yet sold as auto-apply for 990 EGP, violating Decision #18 and the Brief's Guarantee
**Where**: PLAN.md §0, §1.1 (O1, O6), §4 Phase B (Exit gate), Phase G (G3), Phase F (F5); DECISIONS.md #18, #25, #29; SANAD_BRIEF.md §10.
**Problem**: In §0, JSearch yielded only 1 accounting vacancy with an apply email in a week (≈2%), and Telegram yielded 0.3/day. Greater Cairo accounting vacancies are almost exclusively hosted on job boards (Wuzzuf, Tanqeeb). Yet PLAN.md §4 G3 quietly alters Guarantee 1 from the brief ("at least 30 email applications; apply kits don't count") to "(30 applications, kits included)". Charging an Egyptian accountant 990 EGP/month (~20–30% of a junior salary) for an "auto-apply" service that in reality delivers ~28 manual Wuzzuf links and only 1–2 automated emails breaks the core value proposition, guarantees zero renewals (killing O3 ≥ 30%), and triggers payment disputes. Furthermore, Decision #18 explicitly instructed: "seats per track from the seat rule, engineers only if accountants fail it", which the plan fails to enforce as an entry gate.
**Fix**: 
1. In PLAN.md §1.1 and §4 Phase B Exit Gate, add an explicit gating rule: "If the Phase B 5-day dry run confirms fresh email-apply accounting supply is < 3 jobs/seat/working day, the Accounting track is frozen for the pilot, and the pilot launches as Engineering only (enforcing DECISIONS #18)."
2. In §4 G3, restore the brief's guarantee distinction: "Guarantee 1 applies only to email-apply applications. Apply kits do not satisfy the 30 auto-application guarantee for a 990 EGP subscription. If apply kits are offered to tracks with low email supply, they must be sold under a separate, lower-priced plan."

### X2 [critical] Shared $30/mo LLM cap and 200-request JSearch tier allow non-paying free preview traffic to starve paying subscribers
**Where**: PLAN.md §1.2 (S7), §4 Phase B (B0, B2), Phase F (F4), §6; DECISIONS.md #14.
**Problem**: S7 mandates a hard $30/month LLM cap across all Sanad operations, and B2 operates on JSearch's 200 free monthly requests. Phase F exposes a free Day-0 preview (F4) to any WhatsApp user who sends a CV. At standard WhatsApp ad conversion rates in Egypt (5–10%), 90–95% of users who request previews will never subscribe. If 150 non-buyers send multi-page CVs, photos, or voice notes, their intake parsing, fact extraction, and preview matching will completely consume the $30 LLM cap and 200 JSearch requests within days. Because S7 enforces a hard stop without quota isolation, paying subscribers (who paid 990 EGP) will have their daily morning digests, tailoring, and Gmail dispatch completely blocked.
**Fix**:
In PLAN.md §1.2 (S7) and §4 Phase B (B0), partition LLM and search budgets:
"Sub-budgets are strictly segregated: non-subscriber free previews are capped at a maximum of $5/month of LLM spend and 40 JSearch requests/month. If the preview sub-budget is reached, free previews fail gracefully with an honest message ('عفواً، اكتمل عدد المعاينات المجانية لليوم') or fall back strictly to existing cached vacancies, and NEVER consume quota reserved for active subscribers. In §6, upgrade JSearch to the Pro plan ($25/mo) as a prerequisite for Phase F rather than Phase M."

### X3 [critical] Missing publisher support-email blocklist causes job-board helpdesks to be targeted by Autopilot from customer Gmails
**Where**: PLAN.md §1.2 (S4, S11), §4 Phase B (B4, B6), Phase J (J2); DECISIONS.md #23, #27.
**Problem**: B4 classifies a job's apply channel as `email` "when the description holds exactly one valid address (scanEmails, after the code-only de-obfuscation, S4)". Aggregated postings from Google for Jobs / JSearch (originating from Wuzzuf, Tanqeeb, BeBee, Trabajo, ACCA) frequently strip direct applicant links but retain publisher support or contact emails in the footer/boilerplate (e.g., `support@trabajo.org`, `abuse@tanqeeb.com`, `info@wuzzuf.net`). If an aggregated post contains no other `@`, B4 marks it as a direct `email` apply job. Under J2, once a subscriber passes 5 approvals, Autopilot will automatically email a tailored CV and cover letter to a job-board support desk from the customer's personal Gmail without human moderation. This triggers abuse reports, spam flagging, and Gmail OAuth token suspension.
**Fix**:
In PLAN.md §4 B4 and B6, add a mandatory Publisher Domain and Non-HR Prefix Blocklist:
"B6: Extracted email addresses must be checked against a hard blocklist of known publisher/aggregator domains (`*@wuzzuf.net`, `*@tanqeeb.com`, `*@trabajo.*`, `*@bebee.com`, `*@linkedin.com`, `*@acca.*`) and generic prefixes (`support@`, `info@`, `help@`, `abuse@`, `contact@`, `sales@`, `billing@`). If matched, the job CANNOT be classified as an email-apply vacancy; it must revert to `site` (apply kit) or be dropped."

### X4 [critical] Phase Execution Order builds the Funnel (Phase F) before Match & Score (Phase H), making F untestable in the simulator
**Where**: PLAN.md §4 Phase F (F4, D6), Phase H (H1–H3), §5 (Execution order table).
**Problem**: §5 defines the execution order as `B → D → F+G → E → H → I → J...`. Phase F builds the customer funnel in a simulator, culminating in F4: "Free preview within 5 minutes... 3 vacancies with reasons... Extracted facts are provisional, and unknown eligibility is shown as unknown." Exit gate D6 requires the owner to run their real CV through the simulator and verify the preview. However, requirement filtering, eligibility verification, scoring (0–100), and matching reasons are all deferred to **Phase H** (`H1 Hard requirements`, `H2 Score 0–100 with plain reasons`, `H3 Batch allocation`). Phase F cannot select matching vacancies, determine eligibility, or output match reasons without Phase H logic, forcing Phase F to rely on throwaway stubs and invalidating D6.
**Fix**:
In PLAN.md §5:
1. Reorder the sequence so Phase H core logic precedes Phase F: `A → B → D → H (Match & Score logic) → F + G (Funnel in simulator) → E (WhatsApp & 99 cutover) → I → J → K → L → M`.
2. Update the Phase F entry dependencies in §5: "Needs before start: B, D, H."

### X5 [major] Two-number WhatsApp payment handoff introduces high funnel friction and leaves users stranded in paywall mode
**Where**: PLAN.md §4 Phase F (F5, F6), Phase G (G1), §7 (Q1).
**Problem**: In §7 Q1 (Option A), when a customer texts «اشترك» on number 99, Sanad sends a `wa.me` link redirecting them to a separate sales WhatsApp number (63 or 38). The customer must initiate a new conversation, wait for a sales rep to send a Kashier link, pay, and wait for a moderator to click "Activate Sanad" in the dashboard. Meanwhile, the customer on number 99 is locked in "Paywall mode" (F6), where any message receives an unhelpful canned line ("the service starts after subscribing"). If an Egyptian user experiences payment anxiety, delayed Kashier confirmation, or has questions, the bot stonewalls them on 99 while they wait for human response on 38. This causes severe drop-off between intent and activation.
**Fix**:
In PLAN.md §7 Q1 and Phase F (F5, F6):
"F5 sends the direct Kashier checkout link inside the 99 chat thread with the customer's phone pre-bound in the URL metadata. In F6, Paywall mode must detect pre-sale objection and status intents («دفعت», «ازاي ادفع», «المبيعات ماردتش», «مش شغال», «نصب») and return a reassuring response with direct contact details and an automated alert to the sales dashboard, instead of a blunt paywall repetition."

### X6 [major] B5 deduplication lacks cross-publisher entity resolution, causing duplicate vacancies and spamming employers
**Where**: PLAN.md §4 Phase B (B5), Phase H (H3).
**Problem**: B5 specifies merging postings into one vacancy on `normalised title + employer + city` or `apply inbox + normalised title`. For site jobs (which comprise 88–98% of supply), there is no apply inbox. Across publishers in JSearch (Wuzzuf, Tanqeeb, BeBee, LinkedIn), company names appear inconsistently in Arabic, English, or transliterated forms (e.g., "Raya Holding", "شركة راية القابضة", "راية", "Raya Group"). Simple string normalisation cannot bridge bilingual company names or legal suffixes (LLC, ش.م.م). Consequently, the same job vacancy listed across multiple job boards will produce 2–4 distinct records in `sanad_vacancies`. When multiple subscribers match, each duplicate vacancy permits up to 3 applicants, resulting in up to 9–12 Sanad applicants targeting the same company, directly violating Guardrail 3 (≤ 3 Sanad customers per vacancy).
**Fix**:
In PLAN.md §4 B5, strengthen canonical vacancy merging for site jobs:
"B5: Normalize employer names using a bilingual corporate alias table and strip legal suffixes ('Holding', 'Group', 'ش.م.م', 'للتجارة', 'LLC'). For site jobs sharing the same normalized title and city, inspect the destination URL; if the job board posting IDs or company domain slugs match, merge them into a single canonical vacancy regardless of publisher-specific employer text variations."

### X7 [major] Unspecified Arabic relative date conversion over weekends and holidays distorts the 72-hour freshness window
**Where**: PLAN.md §1.1 (O1), §4 Phase B (B4); DECISIONS.md #21.
**Problem**: JSearch returns relative Arabic strings (e.g., «قبل يومين», «قبل 3 أيام», «قبل ٢٠ ساعة»). DECISIONS #21 states that Friday, Saturday, and public holidays do not age a post, and fresh means posted < 72 hours ago counting working days only. However, JSearch computes relative age strictly in calendar days. If JSearch reports «منذ 3 أيام» on Sunday morning, the calendar posting was Thursday morning. If Sanad naively converts this to 72 hours calendar time, the job is expired. If Sanad subtracts 3 working days from Sunday, it calculates back to the previous Tuesday. Furthermore, handling of relative units beyond days («أسابيع», «شهر») or unparseable Arabic-Indic strings is not defined. Failing open admits stale jobs; failing closed without precise rules drops fresh jobs.
**Fix**:
In PLAN.md §4 B4, define the exact date conversion algorithm:
"B4: Convert JSearch relative Arabic strings to an absolute calendar timestamp `estimatedPostedAt` using scrape time (e.g., «قبل يومين» at Sunday 10:00 -> Friday 10:00). Then compute working-hour age by stepping backward from `now` to `estimatedPostedAt`, skipping official weekend hours (Thursday 17:00 to Sunday 09:00 Cairo) and configured holiday dates. If working hours elapsed ≤ 72h, `isFresh` is true. Strings containing «شهر» (month), «أسابيع» (weeks), or unparseable tokens fail closed (`postedAt: null`) and are immediately excluded from fresh allocation."

### X8 [major] Strict city matching in the location gazetteer drops Greater Cairo cross-district matches
**Where**: PLAN.md §4 Phase B (B4), Phase F (F7), Phase H (H1).
**Problem**: B4 specifies: "City: taken from the location free text through a gazetteer of Greater Cairo, Giza and Alexandria districts («مدينة نصر», «التجمع», «٦ أكتوبر» → Giza). An unknown place yields `city: null`, which never matches a city filter." In Egypt, Greater Cairo (القاهرة الكبرى) spans both Cairo Governorate (Nasr City, New Cairo, Maadi) and Giza Governorate (6th of October, Sheikh Zayed, Dokki, Smart Village). The vast majority of engineers and accountants commute across the governorate border. If a candidate selects "Cairo" in F7, and an engineering job in 6th of October or Smart Village is mapped strictly to `city: Giza`, strict city matching in H1 will reject it. This will drop 40–50% of otherwise valid matches.
**Fix**:
In PLAN.md §4 B4 and H1:
"B4: The gazetteer must assign a `metroArea` attribute. Districts in Cairo and Giza governorates (including 6th of October, Sheikh Zayed, Smart Village, New Cairo, Obour) map to `metroArea: greater_cairo`. In H1, unless a customer explicitly restricts their profile to a specific district or excludes long commutes, matching against `city: Cairo` or `city: Giza` matches any vacancy within `metroArea: greater_cairo`."

### X9 [major] WAHA Docker container retains inbound media on local disk, breaching the 90-day retention and deletion requirements
**Where**: PLAN.md §1.2 (S8), §4 Phase D (D1), Phase E (E2, E3), Phase F (F8), Phase K (K4); DECISIONS.md #20, #28.
**Problem**: F8 requires purging non-subscriber data after 90 days, and K4 enforces a 30-day purge for «امسح بياناتي». D1 creates private storage with expiring links for processed CVs. However, when a customer uploads a CV (PDF, image, voice note) via WhatsApp, the WAHA container saves raw media directly to its local Docker volume on the host filesystem. Neither E3, F8, nor K4 specifies cleaning the WAHA media cache. With only 27 GB free on the VPS and session 99 already consuming 1.4 GB, accumulating unpurged customer CVs and audio files on disk creates both a PDPL non-compliance liability and a VPS disk exhaustion risk.
**Fix**:
In PLAN.md §4 E3 and K4:
"E3: Configure the WAHA container to stream inbound media directly to D1 private storage and purge local media cache files immediately after upload. K4: The deletion inventory must explicitly include the WAHA media volume path (`/var/lib/docker/volumes/...waha_media`) and execute an automated purge of associated file artifacts upon soft-delete expiry."

### X10 [minor] Autopilot cancel window relies on WhatsApp delivery receipts (`message.ack`) that can hang indefinitely
**Where**: PLAN.md §4 Phase E (E3), Phase J (J2).
**Problem**: J2 states: "The 2-hour window starts at a verified delivered or read ack for the digest (E3), not at HTTP acceptance. No ack → autopilot holds." On unofficial WhatsApp libraries (WAHA GOWS), `message.ack` callbacks can be dropped, delayed by phone battery-saver modes, or withheld if the recipient has disabled read receipts or is temporarily offline. If a subscriber's phone receives the message but the ack event fails to reach the webhook, Autopilot holds indefinitely, causing the day's application window (Sunday–Thursday 09:00–17:00) to expire without dispatching the jobs.
**Fix**:
In PLAN.md §4 J2:
"If no delivered ack is received within 30 minutes of successful socket send, and the session is healthy, Sanad sends a lightweight heartbeat ping or falls back to an absolute timeout: autopilot dispatches at 12:30 Cairo (providing a minimum 3.5-hour buffer from the 09:00 send) unless an explicit cancel or STOP command was received."

### X11 [minor] Blended denominator in O4 early signal creates noisy kill-switch triggers
**Where**: PLAN.md §1.1 (O4), §4 Phase J (J5).
**Problem**: O4 defines early signal as: "≥ 4% of email sends and submitted apply kits lead to a reported call or reply... A kit counts as submitted when the customer replies «قدّمت»." When Egyptian HR recruiters call candidates, they call from private mobile numbers and almost never cite a tracking ID. Because apply kits are submitted manually on third-party job boards (Wuzzuf, LinkedIn), attributing an incoming interview call to a specific apply kit relies on customer recall. If customers forget to text «قدّمت», the kit is excluded from the denominator, but if they report an interview, attribution becomes arbitrary. Blending manual job-board kits with direct email sends distorts the 4% threshold and risks prematurely triggering an autopilot shutdown.
**Fix**:
In PLAN.md §1.1 (O4):
"O4 early signal must report verified email sends and apply kits as separate sub-metrics. The decisive kill-switch threshold (O4 < 4% at day 14) evaluates email-apply sends where dispatch and recipient are verifiable. Apply-kit interview reports are tracked as secondary product engagement data."

### X12 [minor] Cutting over number 99 via API logout without manual physical phone unpairing risks multi-device sync collisions
**Where**: PLAN.md §4 Phase E (E7); DECISIONS.md #10.
**Problem**: E7 specifies stopping the WEBJS session for 99 and logging it out via WAHA API before pairing GOWS. Because WhatsApp multi-device infrastructure allows multiple active web/desktop sessions, if the WEBJS session was in a zombie or disconnected state on the VPS, the logout call to the WhatsApp servers may fail silently while the physical phone still considers the session linked. Scanning a new QR code into GOWS can hit device limits or trigger WhatsApp sync conflicts where incoming customer messages are routed to the orphaned session.
**Fix**:
In PLAN.md §4 E7 step 3:
"Step 3: After issuing the API logout command to the WEBJS container, the operator must open WhatsApp on the physical handset holding 99, navigate to 'Linked Devices', and manually verify and remove any lingering active sessions before initiating the GOWS QR scan."

---

## Cuts
To ship faster without lowering safety:

1. **Defer B8 (Apify scrapers for Wuzzuf, Bayt, Tanqeeb) to Post-Pilot**:
   - *Why*: JSearch already ingests Wuzzuf, Tanqeeb, and LinkedIn postings (§0 evidence). Apify introduces third-party actor maintenance, brittle scrapers, extra monthly costs, and owner-accepted terms risk (Decision #24). Deferring Apify saves ~3–4 engineering days with zero impact on pilot supply.
2. **Defer English Fact Extraction (`valueEn`) for Arabic-only Jobs (Phase F2, I3)**:
   - *Why*: F2 translates and extracts candidate facts into both Arabic and English during Day-0 onboarding. For accounting and civil engineering positions where the posting and communication are 100% Arabic, translating facts to English upfront wastes LLM tokens and triggers complex bilingual validation checks (I3). Generate English translations lazily only when an English posting is matched.
3. **Defer J7 (Mobile Status Page) to Post-Pilot**:
   - *Why*: Subscribers receive the 09:00 digest, the 19:00 summary, and Thursday reports directly on WhatsApp, and every dispatched email is already visible in their Gmail Sent folder. Building signed, expiring tokenized web status pages with zero PII (J7) adds 2–3 days of frontend development and security testing that duplicates what WhatsApp and Gmail already provide.
