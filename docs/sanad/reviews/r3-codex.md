VERDICT: needs-changes
READY FOR PHASE B: no — its freshness rule changes the supply being measured, and its live parser/OCR prerequisites need to be defined.

## Unresolved from round 1

- **F17** — The seat rule now uses relaxed freshness, so its supply evidence no longer measures the brief’s requirement; see R4.

A complete F1–F30 regression certification is unavailable: §10 records aggregate acceptance without preserving the original finding texts. I cannot assign missing IDs reliably; see R11.

## New findings

### R1 [major] The “verbatim” check can manufacture a different mailbox

**Where:** `src/lib/sanad/jobs/verify.ts:15`, `:23`, `:35`; `PLAN.md:52`, `:115`.

**Problem:** The email regex accepts suffixes of larger mailbox tokens. De-obfuscation does not fix this existing recipient-selection defect.

**Evidence:** Reading the regex, a post containing `jobs!hr@example.com` produces the candidate `hr@example.com`. `isEmailVerbatim()` then accepts that candidate because it uses the same extractor. MX verification cannot distinguish these mailboxes.

**Fix:** Add to B2:

> “Email extraction validates complete mailbox tokens with explicit boundaries. Unsupported or malformed syntax blocks selection; it must never yield a shorter mailbox. Add negative cases for `jobs!hr@example.com` and `a@b.com@c.org`, and apply identical validation during intake and dispatch.”

### R2 [major] The 99 cutover freezes sales too late

**Where:** `PLAN.md:171–175`.

**Problem:** Pairing and logout precede freezing queues and installing sales exclusions. Active sales work can therefore attempt sends against a session being disconnected, while both linked devices temporarily receive messages.

**Evidence:** E7 explicitly places “**Then:** freeze 99’s sales queues” after pairing and logout. `src/app/api/waha/send/route.ts:84–97` sends using the session stored on an existing conversation. The sales webhook also starts deferred media and AI work at `src/app/api/waha/webhook/route.ts:133–161`.

**Fix:** Replace E7’s operational sequence with:

> “Before pairing or logging out 99, deploy and verify its sales exclusions, freeze its queues, and drain already-authorised sales sends and deferred webhook work. Block history import, healing and session-management paths. Then stop and explicitly log out the sales session, pair GOWS, and verify Sanad routing. Rollback must stop and drain Sanad before sales exclusions are removed.”

### R3 [major] The spend reservation is not a worst-case bill

**Where:** `PLAN.md:152–157`.

**Problem:** `maxTokens × tariff` omits input charges and does not describe audio billing. Hidden SDK retries can create additional billable attempts under one reservation.

**Evidence:** `src/lib/sanad/jobs/parse.ts:79–84` supplies prompt input separately from `maxTokens: 1_500`. Usage already distinguishes input and output tokens in `llm/types.ts:29–34`. The reused Groq client is constructed without retry settings at `src/lib/audio-transcribe.ts:50`; its installed SDK defaults to two retries at `node_modules/groq-sdk/src/core.ts:198`.

**Fix:** Replace D3’s reservation formula with:

> “Atomically reserve an upper bound for every billable unit: complete input, bounded output and reasoning, image/PDF charges, and validated audio duration or provider minimum charges. Disable SDK retries; every explicit retry and fallback needs a separate reservation. Unknown bounds or expired tariffs fail closed. Settlement is idempotent per attempt; ambiguous attempts retain their reservation.”

### R4 [major] Working-day freshness silently weakens the supply requirement

**Where:** `PLAN.md:32`, `:125–129`.

**Problem:** Pausing post age over weekends and holidays admits jobs older than 72 actual hours as “fresh.” That inflates Phase B’s seat calculation. No owner decision changes this requirement.

**Evidence:** The brief requires posts “less than 72 hours ago” at `SANAD_BRIEF.md:88` and caps post age at ten days at `:250`. The plan instead says Friday, Saturday and holidays “don’t age a post.” B6’s query over the last ten days also becomes inconsistent with a working-day age calculation.

**Fix:** Replace O1’s age qualification and B5’s final sentence with:

> “Fresh means fewer than 72 elapsed hours since the evidenced posting time. Maximum eligibility age is ten elapsed calendar days. Weekends and holidays affect dispatch schedules, never vacancy age. Date-only evidence uses a documented conservative timestamp.”

Add weekend and holiday boundary cases to B’s tests.

### R5 [major] O4’s denominator defeats the day-14 stop rule

**Where:** `PLAN.md:26`, `:35`, `:43`.

**Problem:** At the day-14 checkpoint, almost no sends have completed a fourteen-day observation window. If first applications go out after activation day, the denominator can be zero despite substantial sending.

**Evidence:** O4 includes only sends “whose 14-day window has closed,” while the early stop must operate “at day 14.”

**Fix:** Replace O4’s denominator and checkpoint wording with:

> “At each predefined activation cohort’s day-14 cutoff, denominator = all actual sends by that cohort through the cutoff; numerator = distinct sent applications with a customer-reported call or reply attributable to that application by the cutoff. No report counts as no response. Unresolved attribution stays outside the numerator. A zero denominator holds autopilot and triggers review. A separate matured-window metric may be reported but cannot replace this checkpoint.”

### R6 [major] Failover can send to an unverified destination

**Where:** `PLAN.md:168–170`, `:184`.

**Problem:** Customer-level opt-in does not authorise a different person’s phone or email. Asking for a backup phone allows a typo or deliberately supplied third-party destination to pass the existing customer’s active-opt-in check.

**Evidence:** F3 collects a phone; E6 allows “phone/email fallback.” Neither requires verified ownership of that destination or destination-bound consent.

**Fix:** Add to E6:

> “Every fallback destination requires verified ownership and explicit channel consent. A WhatsApp destination must be bound through a verified same-account LID/phone mapping or an inbound proof-of-control flow. Dispatch checks opt-in for the actual destination and channel. Customer-entered contact details alone are insufficient; without verification, hold delivery and alert staff.”

### R7 [minor] Phase B’s production provider path is unspecified

**Where:** `PLAN.md:115`, `:143–160`, `:279`.

**Problem:** B requires operational parsing and screenshot OCR, but adapters, spend enforcement and the network guard are scheduled for D. The Anthropic key arrives later, and the existing fake provider is refused in production. Manual intake could avoid this dependency, but the plan does not choose that route.

**Evidence:** `src/lib/sanad/llm/types.ts:68` rejects production fakes. L0 is explicitly “Built in Phase D.”

**Fix:** Insert before B2:

> “B0: Specify the public-only production parser/OCR adapter, or use manual field entry while providers are unavailable. Bring L0 and the shared spend guard forward before B’s first live provider request. This does not require the Anthropic key or enable customer transports.”

### R8 [minor] Bilingual facts need a source-of-truth rule

**Where:** `PLAN.md:182–183`, `:211–215`.

**Problem:** Both language forms are generated during extraction, but English review is explicitly limited to the first three CVs. It remains unclear whether subsequent validation trusts generated `valueEn` merely because its fact ID was confirmed.

**Evidence:** F1 says, “The English form is checked in the first-3-CV review.” F2 does not specify which language or version the customer confirms.

**Fix:** Add to F1 and I3:

> “The confirmed source-language claim is authoritative; `valueEn` remains a proposed rendering. Every English claim must be checked against that confirmed source claim and its relationships, otherwise its translation version requires bilingual review before use. This applies after the first three CVs. Translation edits invalidate dependent validation and approval.”

### R9 [minor] Day-0 mixes preview ranking with allocation

**Where:** `PLAN.md:199–206`.

**Problem:** H5 depends on H3, which reserves vacancy slots, but says previews count against no cap. H1 also blocks unknown requirements, whereas a newly extracted CV may leave them unanswered. These rules do not define one implementable preview path.

**Evidence:** H3 says “reserve top ≤ 3”; H5 says “confirmation isn’t required” and “counts against no cap.”

**Fix:** Replace H5’s dependency and cap statements with:

> “Preview uses a read-only ranking path and never calls H3’s reservation operation. Extracted facts are provisional; unknown eligibility is shown explicitly and never treated as passed. Within five minutes, return available provisional matches or explain which information is missing. Previews consume no application allocation slots; opt-in, provider and spend safeguards still apply.”

### R10 [minor] Confirmed digest delivery lacks a transport contract

**Where:** `PLAN.md:167`, `:221`.

**Problem:** Autopilot’s cancellation clock depends on confirmed delivery, but the plan does not specify how GOWS supplies that confirmation. Reusing the existing session configuration would provide no delivery acknowledgements.

**Evidence:** `src/app/api/waha/sessions/route.ts:122–126` explicitly omits `message.ack`. `src/lib/gateway/waha-client.ts:323–335` returns API acceptance and a message ID, which do not establish recipient delivery.

**Fix:** Add to E3 and J2:

> “Subscribe to and handle GOWS delivery acknowledgements, correlated by session, recipient and message ID. Only a verified delivered/read acknowledgement starts cancellation time; HTTP acceptance does not. Test duplicate, delayed, wrong-session and absent acknowledgements. Confirm this behaviour in the GOWS live gate.”

### R11 [minor] The review log cannot support the requested regression audit

**Where:** `PLAN.md:322–327`.

**Problem:** Acceptance totals do not establish which original requirements were fixed, rejected or subsequently regressed. Most F1–F30 descriptions are absent.

**Evidence:** Round 1 records “28 in full” and names only F26 and F30 in its disposition column; scattered references identify only a few additional findings.

**Fix:** Append:

> “§10.1 Round-1 traceability: preserve the original text of F1–F30. For each finding, record its disposition, the resolving plan section, and the implementation or acceptance test that demonstrates resolution. Preserve rejected findings and their reasons.”