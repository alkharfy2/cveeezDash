VERDICT: needs-changes
SAFE FOR THE OWNER TO TRY IN THE SIMULATOR: no — Synthetic corrections can send real CV text to a training provider, and simulated activation can bypass processing consent.

## Findings

### F1 [critical] Synthetic corrections accept customer data as public data

**Where** [engine.ts:195](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/engine.ts:195), lines 47 and 399–412.

**Input** Configure Gemini without `SANAD_GEMINI_PAID=true`. In a synthetic conversation, submit a built-in fixture, reach the card, then paste a real CV or personal employment details as a correction.

**Wrong result** The fixture restriction applies only during intake. Corrections reach `applyCorrection` with `dataClass: 'public'`, allowing the non-paid Gemini provider whose `trainsOnInputs` is true. The engine test at lines 203–207 explicitly asserts this unsafe classification.

**Fix** Classify arbitrary corrections as customer data, including in synthetic conversations, or restrict corrections to verified built-in fixtures.

### F2 [critical] Activation creates a path to AI processing without processing consent

**Where** [engine.ts:282](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/engine.ts:282), lines 432–446.

**Input** Start a real-data conversation with a greeting, then click activation before granting processing consent. Complete onboarding with `القاهرة`, `1`, `2`, `1`, `0`, `لا`, `لا`, `1`. Upload a real CV image after reaching `active`.

**Wrong result** Activation skips the processing-consent stage. The active image handler calls `recordForward`, which sends the image to AI although `state.consent` is null. Consent to apply does not supply the missing processing notice and consent record.

**Fix** Require processing consent before activating AI-capable stages, and independently enforce it before forward processing.

### F3 [major] Verbatim checking does not prove the customer’s wrapper was removed

**Where** [forwards.ts:83](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/forwards.ts:83), lines 84–91.

**Input** A paid customer forwards a valid accountant advertisement followed by `أنا أحمد، مرتبي الحالي ١٢٠٠٠ جنيه، قدّملي عليها`. The model returns `isJobPost: true` and copies the complete message into `postText`.

**Wrong result** The complete message passes the substring check. With an eligible application email, it enters `sanad_postings.description`, including the private salary and name. Erasure subsequently deletes private forward records but preserves this shared posting. Existing tests supply an already-clean model extract.

**Fix** Require independently verifiable evidence that the promoted span contains only the public advertisement. Otherwise retain the forward privately.

### F4 [major] Erasure commits before its file-access barrier

**Where** [runner.ts:65](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/runner.ts:65), lines 72–74.

**Input** Submit `امسح بياناتي` after uploading a CV. Let the turn commit succeed, then terminate the process—or fail the first subject-barrier write—before `revokeSubjectFiles` completes.

**Wrong result** Erasure is committed and de-duplicated, but the old subject’s files remain active and readable. Revocation failures are swallowed; retrying the same inbound returns `duplicate` without retrying revocation. Existing signed links can continue working until revocation or expiry.

**Fix** Write the old subject’s revocation barrier atomically with the erasure state and subject rotation. Bulk file updates can follow that barrier.

### F5 [major] A failed turn can consume a preview that was never returned

**Where** [engine.ts:214](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/engine.ts:214), and [runner.ts:65](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/runner.ts:65).

**Input** Confirm the card. Allow `markPreviewUsed` to commit, then fail or terminate before `commitTurn`. Retry the same inbound.

**Wrong result** The conversation remains at the card and has no processed-inbound record, while the number’s preview is already terminal. The retry rebuilds the preview, fails to mark it again, and hands off without returning the original preview.

**Fix** Commit preview consumption, conversation state, inbound de-duplication and replies together. Make extraction reservations recoverable by turn identity as well.

### F6 [major] The lease can expire during supported voice intake

**Where** [store.ts:47](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/store.ts:47), lines 48–55.

**Input** Submit a valid voice CV. Groq takes 59.9 seconds; the first extraction’s two providers each time out after 60 seconds; the retry’s first provider times out and its fallback succeeds after 59.9 seconds. Storage and Firestore operations add ordinary latency. Send another inbound after five minutes.

**Wrong result** Provider time alone reaches 299.8 seconds. The unrenewed 300-second lease expires while the turn still runs, allowing the second inbound to acquire it. The first result cannot commit, although its attempt counters and provider spending already changed.

**Fix** Renew the lease throughout processing, fence associated mutations, and abort work when ownership is lost.

### F7 [major] Payment and subscription intents become profile corrections

**Where** [engine.ts:399](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/engine.ts:399), lines 405–412.

**Input** At the profile card, send `اشترك` or `ازاي ادفع`. Alternatively, send `دفعت` during onboarding.

**Wrong result** Card-stage requests reach `applyCorrection`, spend an edit round and invoke AI. Onboarding treats payment messages as answers or invalid answers. Neither path performs the required immediate human handoff. Payment interception exists only in paywall and active stages.

**Fix** Intercept payment and subscription intents before CV, correction and onboarding dispatch, while preserving STOP, erasure and human-ownership precedence.

### F8 [major] Spoken STOP and erasure requests bypass the command handlers

**Where** [engine.ts:402](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/engine.ts:402), and lines 128–136.

**Input** After consent, send a voice note saying `امسح بياناتي` or `STOP` while reviewing the profile card.

**Wrong result** Global command checks inspect the empty caption before transcription. The transcript then goes directly into card handling and can reach `applyCorrection`. The conversation continues and private files remain accessible.

**Fix** Run transcribed text through the same control-command and handoff dispatch used for typed text before interpreting stage-specific content.

### F9 [major] Returning a human-owned conversation overrides STOP

**Where** [engine.ts:288](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/engine.ts:288), and lines 314–316.

**Input** Reach paywall, send `اشترك` to transfer ownership to a human, then send `STOP`. Click `رجّع لسند`.

**Wrong result** STOP leaves human ownership and the earlier handoff intact. The return action runs before the stopped-stage guard, restores paywall and immediately sends its menu. Further bot replies resume without a new customer opt-in.

**Fix** Reject return actions for stopped conversations. Require an explicit customer opt-in before clearing the stopped condition.

### F10 [major] Bare domains outside the TLD list leak additional contacts

**Where** [scrub.ts:8](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/scrub.ts:8), and [preview.ts:82](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/preview.ts:82).

**Input** Include an otherwise eligible vacancy titled `Senior Accountant — careers.acme.finance` among the two items without an explicit contact. Another item receives the checked application URL.

**Wrong result** `.finance` is absent from the hard-coded TLD list. The bare hostname survives both scrubbing and the final check because both use the same detector. The returned payload and message expose contacts on more than one vacancy.

**Fix** Detect bare hostnames beyond the listed suffixes, with explicit abbreviation exceptions. Add leakage cases that do not rely solely on `containsContact` as the test oracle.

### F11 [major] The purge query can permanently starve expired non-subscribers

**Where** [purge.ts:114](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/purge.ts:114), lines 115–120.

**Input** Have 100 idle paid conversations older than an expired unpaid conversation, then run the daily purge repeatedly.

**Wrong result** The query repeatedly selects the same 100 paid conversations and skips them after reading. The unpaid conversation is never reached. Independently, 201 unpaid conversations becoming due together require three daily runs, exceeding the 90-day ceiling for the last batch.

**Fix** Query purge-eligible records and paginate beyond skipped records. Drain or resume the backlog with sufficient capacity to meet the retention deadline.

### F12 [major] Disabling Sanad also disables mandatory deletion

**Where** [sanad-purge/route.ts:15](D:/نهائي/cveeezDash-main/src/app/api/cron/sanad-purge/route.ts:15).

**Input** Accept an erasure request, then disable Sanad before the next daily purge. Leave it disabled. The same problem affects existing non-subscriber data approaching its retention deadline.

**Wrong result** Every scheduled purge returns a successful `skipped: disabled` response. Accepted erasure and retention obligations remain pending indefinitely.

**Fix** Run authenticated privacy cleanup independently of the switch controlling conversation processing and provider activity.

### F13 [major] CV transcription happens before the free-attempt claim

**Where** [engine.ts:235](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/engine.ts:235), lines 128–144.

**Input** Repeatedly submit valid, short voice files whose transcription provider returns no answer. Alternatively, exhaust both extraction attempts with `not_cv` results, then submit another voice CV.

**Wrong result** Groq runs before `claimExtraction`. Failed transcriptions never claim or consume the number’s attempt, and an exhausted number incurs another transcription call before rejection. The required claim before the first paid call does not cover voice intake.

**Fix** Reserve and check the CV-intake attempt before transcription. Release it only when no provider actually ran.

### F14 [major] Multiple early PDFs burn an extraction attempt without a provider call

**Where** [engine.ts:362](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/engine.ts:362), and [extract.ts:114](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/extract.ts:114).

**Input** Upload two valid PDFs before consent, then grant consent.

**Wrong result** Both PDFs accumulate in `cvParts`. `runExtraction` claims an attempt, but `extractCvFacts` immediately rejects the bundle because it contains more than one PDF. No provider runs, yet the attempt remains consumed and the pending CV is discarded.

**Fix** Resolve or reject conflicting pending uploads before claiming an attempt. Release claims for failures established entirely before provider invocation.

### F15 [major] An explicit English CV request is routed to job seeking

**Where** [grammar.ts:35](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/grammar.ts:35), lines 36–48.

**Input** Start with `I need a CV and I am looking for a job.` A similar Arabic case is `عايز أظبط CV وادور على شغل`.

**Wrong result** The job-seeking phrase matches, but the CV-creation phrases do not. The engine classifies the mixed request as `job` and starts consent instead of immediately handing it to CV sales.

**Fix** Cover natural English CV requests and common Egyptian CV-editing wording, with mixed-intent regression cases asserting immediate human ownership.