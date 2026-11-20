VERDICT: needs-changes
READY FOR PHASE B: no — B includes customer forwards despite its public-data-only boundary, and its recipient-selection and vacancy-identity rules need resolving before implementation.

## Leftovers from v1.0

- `src/lib/sanad/jobs/parse.ts:21–43,112–118` still assigns ambiguous addresses and failed parsing to moderators or manual entry; corresponding test comments retain those destinations.
- `src/lib/sanad/jobs/fingerprint.ts:19–20,74–81` retains a 30-day duplicate window and raw-text merging without employer/email; B5 specifies neither the window nor that fallback.
- F4 measures five minutes from confirmation (`PLAN.md:343`), while O7 measures CV receipt → preview (`:68`). Define both clocks explicitly.
- No active requirement remains for moderator job intake/approval, “never auto-merge,” the old email-only O1, or Day-0 implementation in H5. Historical review texts are not active requirements.

## New findings

### W1 [major] Phase B admits customer data before its protections exist

**Where:** B1, B7, B9 exit; Phase D.

**Problem:** Customer forwards can contain private captions, sender details or screenshots of private conversations. They enter the public parser and shared pool before D’s provider, storage and redaction controls. B’s exit also permits real staff profiles before D.

**Evidence:** `PLAN.md:200,247,273,304`; `src/lib/sanad/jobs/parse.ts:88–89` unconditionally labels parser input `public`.

**Fix:** Add: “Phase B accepts public-source posts and synthetic profile fixtures only. Customer forwards activate after D and F consent handling exist. Forwarded content defaults to customer data; private wrappers are removed before any separately validated public job extract enters the shared pool. Real staff profiles require D.”

### W2 [major] Automatic checks establish deliverability, not recruitment authority

**Where:** B6, S11, §8 fake-job risk.

**Problem:** A fabricated vacancy naming a real employer and using an attacker’s working corporate-looking domain passes verbatim, MX, freshness and free-mail checks. A single address can also be a privacy or general-contact address rather than an application destination. Neither first-five approval nor random sampling establishes authenticity for later autopilot sends.

**Evidence:** B6’s complete checklist is `PLAN.md:232–241`; `parse.ts:126–130` selects the sole address even when the model proposes none.

**Fix:** Add: “Automatic email sending requires evidence that the address is an application destination and belongs to the named employer or a recognised recruiter. Store that evidence with the posting version. An unverified relationship requires explicit per-job customer approval with the uncertainty disclosed. MX and verbatim presence alone never establish recruitment authority.”

### W3 [major] B4 can bypass the parser’s existing ambiguity safeguards

**Where:** B4 apply-channel classification; B6 failure handling.

**Problem:** “Exactly one valid address” is weaker than the existing parser rule. One valid address plus another malformed address or handle can become an email job under B4. B6 also gives no exhaustive disposition for `truncated`, `parse_failed`, `email_not_verbatim` or other flags. Its blanket email/MX checks conflict with site jobs.

**Evidence:** `PLAN.md:222–223,239–242`; `parse.ts:16–31,125–130`.

**Fix:** Replace B4’s classification with: “Email eligibility uses the parser’s complete recipient decision, including malformed-token and other-@ exclusions. No downstream step reconstructs eligibility from emailCandidates. Publish an exhaustive flag-to-disposition table. Failed or truncated parsing blocks customer delivery until successfully resolved. Site jobs require a valid application URL; email/MX checks are not applicable to them. Missing or ambiguous email alone does not manufacture a site job.”

### W4 [major] An unrelated “no” suppresses a positive fee request

**Where:** Existing money detection reused by B6.

**Problem:** The detector removes punctuation, then treats any recognised negation in the preceding 24 characters as negating a fee request. Static inspection shows that “No experience. Pay a fee of 300 EGP.” suppresses the positive payment demand. A schema-valid model answer saying no fee leaves this uncovered.

**Evidence:** `src/lib/sanad/jobs/verify.ts:245,251,258–265`; current tests cover direct negation but not unrelated preceding negation.

**Fix:** Add to B6: “Fee negation must apply to the fee phrase itself within the same clause. Preserve sentence boundaries during this decision. Add negative cases for unrelated preceding negations, including ‘No experience. Pay a fee of 300 EGP.’ A model’s negative answer cannot override a positive code finding.”

### W5 [major] Canonicalisation cannot support the claimed vacancy cap

**Where:** B5; H3/H4.

**Problem:** Separate duplicate records each obtain three slots; the inbox and per-customer reapplication caps do not prevent six different customers reaching one vacancy. Conversely, inbox + title can merge different employers using one recruiter. There is no specified policy for conflicting fields or consolidation of existing reservations.

**Evidence:** `PLAN.md:227–229,454–458`; `fingerprint.ts:12–13` explicitly acknowledges missed cross-language duplicates.

**Fix:** Replace B5’s fallback claim with: “All allocations use a transactional canonical vacancy and alias index. Inbox matching cannot override conflicting known employers or cities. Define bilingual role/employer aliases and vacancy lifetime. Ambiguous identity blocks allocation until code resolves it. Merges consolidate consumed and reserved slots atomically. Application fields come from one identified posting version; conflicting contacts or requirements are never silently combined.”

### W6 [major] Preview consent does not implement the plan’s explicit-consent requirement

**Where:** F1/F2; §6 PDPL paragraph.

**Problem:** F1 treats uploading a CV as consent, while §6 requires explicit consent for cross-border processing. It also leaves the initial-message CV case undefined: the file may arrive before any notice. This concerns processing consent, independently of the owner’s accepted filing risk.

**Evidence:** `PLAN.md:325–332,600`.

**Fix:** Replace F1’s consent rule with: “Before AI processing or transfer to a processing provider, obtain an affirmative reply accepting the versioned preview-processing and cross-border notice. Record reply, inbound ID, time and notice version. A CV arriving before acceptance is not analysed; request consent first. Refusal permits no preview processing. Application consent remains separate.”

### W7 [major] The shared deletion path can turn 90 days into 120

**Where:** F8; K4.

**Problem:** F8 promises purge at 90 days but invokes K4, whose path waits another 30 days after soft deletion. The notice also omits that explicit deletion requests take 30 days. Neither deadline is tested.

**Evidence:** `PLAN.md:327–328,368,527`.

**Fix:** Replace the timing text with: “Non-subscriber content and derived data are physically purged no later than 90 days after the last genuine inbound customer message, without a further grace period. Explicit deletion requests revoke access immediately and purge within 30 days. Outbound messages, acknowledgements and webhook duplicates do not reset retention. Implement and clock-test both paths before real CV processing in F.”

### W8 [major] G3 changes an owner-unmodified guarantee

**Where:** G3; B9 seat calculation.

**Problem:** Decisions #25 and #29 introduce kits and honest wording; they do not replace the brief’s explicit email-only guarantee. Counting kits can end an extension despite fewer than 30 email applications.

**Evidence:** `PLAN.md:388`: “30 applications, kits included.” `SANAD_BRIEF.md:299`: “30 email applications… apply kits don't count.”

**Fix:** Replace G3’s first guarantee with: “Guarantee 1 counts 30 successful Gmail applications; kits do not count. Any replacement guarantee requires a separate recorded owner decision before sale.” Amend B9: “Monthly guarantee capacity is calculated from eligible email vacancies separately from O1’s combined opportunity supply.”

### W9 [major] Kits lack a counting lifecycle and can mask failed email autopilot

**Where:** O4; H3/H4; I2; J5.

**Problem:** The ledger does not distinguish kit delivery from customer-reported submission. A generic “submitted” reply cannot safely identify multiple kits. Outcome attribution searches only sends. Combining kit successes with email results can also hide an email response rate below the autopilot stop threshold.

**Evidence:** `PLAN.md:65,454–458,474,502–504`. For example, zero responses from 100 emails plus ten from twenty kits produces 8.3% overall.

**Fix:** Add: “A kit has a versioned application ID and separate delivered, submission-reported and outcome states. Delivery consumes the customer/vacancy allocation; submission acknowledgement is item-bound and idempotent, and never consumes another slot. Outcome matching includes kits. Report email and kit response rates separately; the email rate governs email-autopilot stopping. Deliver kits through the existing proactive-message allowance.”

### W10 [major] One preview per number does not bound free processing costs

**Where:** F2–F4; S7; §8 preview-cost risk.

**Problem:** Unlimited uploads and profile-edit loops can spend money before `preview_sent` exists. Many legitimate non-buyers can also exhaust the shared $30 budget and halt paid service. The global cap prevents overspend, but provides no capacity allocation between free and paid work.

**Evidence:** `PLAN.md:332,340,351,625`; no extraction/edit allowance or free-funnel budget is specified.

**Fix:** Add: “Atomically claim the number’s preview attempt before the first paid operation. Set bounded upload size, page count, audio duration, extraction attempts and edit attempts. Configure a free-funnel sub-budget within the $30 total, preserving a paid-service allocation. Cache job parses by content hash and prompt version. Exhaustion produces a canned explanation without another provider attempt.”

### W11 [minor] Relative dates lack an immutable observation anchor

**Where:** B3/B4/B5.

**Problem:** The plan does not say when a relative age is anchored, whether cache reads reparse it, or how publisher disagreement affects the canonical date. Reinterpreting yesterday’s “two days ago” today can rejuvenate the posting. Midnight rounding is not necessarily conservative for rounded elapsed-age labels.

**Evidence:** `PLAN.md:211,215–219,227`.

**Fix:** Add: “Store the original age label, source observation time and derived publication-time interval. Cache reads never re-anchor relative ages. Document each source’s rounding semantics and use the oldest defensible bound for eligibility. Unknown or contradictory age is ineligible for freshness guarantees. Reposts and merges cannot reset publication age.”

### W12 [minor] Search budgeting, cache recovery and backup behaviour remain underspecified

**Where:** B1–B3; §6; §9.

**Problem:** The files do not establish the precise endpoint contract, multi-page billing, billing-period reset, or treatment of failed cache claims. SerpApi is named as backup without a connector or activation contract. “Similar profile” is also not an implementable cache key.

**Evidence:** `PLAN.md:198,204–212,590,642`.

**Fix:** Add: “Before live requests, pin endpoint, authentication, billing period, page-credit rules and numeric caps. Reserve every requested page before a multi-page call. Canonical roleId, cityId and window IDs generate all provider parameters; no customer strings or identifiers pass through. Cache population uses an expiring fenced lease and explicit complete/partial/failed states. Implement and contract-test budgeted SerpApi failover with defined triggers.”

### W13 [minor] Paywall entry and expiry are not a complete state rule

**Where:** F5/F6; G2.

**Problem:** Paywall mode is entered only after purchase intent, leaving the post-preview non-buyer state undefined. “Until G1 marks paid” also does not explain re-entry after expiry or how newly uploaded media is rejected before processing.

**Evidence:** `PLAN.md:355–360,383–386`.

**Fix:** Replace F6’s entry rule with: “After the preview and pitch, every unpaid number enters paywall mode; purchase intent triggers the payment handoff within that mode. Expiry returns the customer to paywall mode unless an extension is active. Reject premium media processing before provider invocation. STOP, deletion and revocation commands remain available in every state.”

### W14 [minor] The shown-contact rule lacks fallback and complete redaction

**Where:** F4.

**Problem:** The preferred site-link proof has no defined fallback when all three jobs are email jobs. Hiding structured contact fields does not prevent an address or URL appearing in generated reasons, titles or source excerpts.

**Evidence:** `PLAN.md:346–351`.

**Fix:** Add: “Expose exactly one checked application contact: prefer a site link, otherwise one checked apply email. Build previews from a dedicated projection. The other two items contain no email, phone, application URL or contact-bearing excerpt in either rendered text or client payload. Test all-email previews and contact leakage through every displayed field.”

### W15 [minor] The gazetteer example assigns Cairo districts to Giza

**Where:** B4 city normalisation.

**Problem:** The example groups Nasr City, the Fifth Settlement and 6 October under Giza. The first two belong under Cairo. Following it corrupts city matching, cache reuse and seat reporting. Country conflicts are also unspecified despite unreliable source country fields.

**Evidence:** `PLAN.md:220`; `DECISIONS.md:143` records usually empty country/city fields.

**Fix:** Replace the example with: “Nasr City and the Fifth Settlement map to Cairo; 6 October maps to Giza. Store governorate and metropolitan area separately. Use explicit district aliases and reject ambiguous or conflicting country/location evidence. Add fixtures for these mappings, overlapping names and non-Egypt locations.”