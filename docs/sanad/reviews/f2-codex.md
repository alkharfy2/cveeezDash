VERDICT: needs-changes
SAFE FOR THE OWNER TO TRY IN THE SIMULATOR: no — erasure replay and failed-turn upload cleanup can delete files belonging to fresh data or a persisted forward.

## Round-1 status

- **F1 — fixed:** arbitrary corrections now use `customer`, including synthetic conversations.
- **F2 — fixed:** initial activation asks for processing consent; transcription and forwards independently enforce it.
- **F3 — fixed:** forwards remain private; fee/scam posts are rejected.
- **F4 — fixed:** subject revocation and erasure state now commit atomically.
- **F5 — partly fixed:** preview marking tolerates retry, but extraction claims remain outside turn recovery; after one `not_cv`, crash after the next CV’s claim and retry that inbound—the valid CV is rejected for exhausted attempts.
- **F6 — fixed:** the 600-second lease covers the original supported timeout sequence.
- **F7 — partly fixed:** payment interception skips messages of 80 characters or more; at the card, `I would like to subscribe to Sanad. Please tell me the payment instructions so I can complete it today.` still reaches correction AI.
- **F8 — fixed:** obtained transcripts pass through STOP, erasure and payment handling before stage interpretation.
- **F9 — fixed:** moderator return cannot resume a stopped conversation.
- **F10 — partly fixed:** `careers.acme.finance` is scrubbed, but a title containing `acme.museum` still exposes an additional contact.
- **F11 — partly fixed:** pagination passes paid records, but 1,001 unpaid conversations first due on day 89 require three daily runs at the 500-record cap, leaving one until day 91.
- **F12 — fixed:** deletion runs independently of Sanad’s enabled switch.
- **F13 — partly fixed:** voice intake claims before transcription, but successful transcription followed by extraction `no_provider` refunds that claim; repeated voice uploads bypass the attempt limit (N4).
- **F14 — fixed:** another early PDF replaces the pending bundle; local prechecks release extraction claims.
- **F15 — fixed:** the reported English and Egyptian mixed CV/job requests now route to a human.
- **Gemini A, card button labels — fixed:** printed labels and keycaps confirm or edit without correction AI.
- **Gemini B, human-owned erasure — fixed:** ownership and subsequent silent return follow the accepted decision.
- **Gemini D, decorated STOP — fixed:** tatweel and the reported alef variants are handled.
- **Gemini F, entry captions — fixed:** supported PDF/image captions participate in initial routing.
- **Gemini I, invalid match profile — fixed:** a known track produces `preview_failed`.
- **Gemini B3, PDF page limits — fixed:** invalid page metadata is rejected before file reads.
- **Gemini B4, erasure dedup cleanup — fixed:** markers through the request timestamp are deleted; this introduces N1.
- **Gemini B6, unsuccessful simulator uploads — fixed:** non-OK and throwing turns trigger cleanup; its interaction with persisted forwards introduces N2.

## New findings

### N1 [major] Replaying an erased inbound can erase the fresh subject

**Where** [purge.ts:64](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/purge.ts:64), [runner.ts:47](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/runner.ts:47), [engine.ts:350](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/engine.ts:350).

**Input** Process `erase my data` with inbound ID `erase-1`. Run the erasure purge. Restart the conversation and upload a fresh CV. Redeliver the original `erase-1` inbound.

**Wrong result** Purge deleted the erasure command’s own dedup marker. The replay executes erasure again, clears the fresh profile and revokes the fresh subject’s files.

**Fix** Remove phone-bearing raw IDs while retaining minimal keyed-hash dedup tombstones, and check those tombstones before processing redeliveries.

### N2 [major] Upload cleanup deletes a screenshot already owned by a persisted forward

**Where** [route.ts:103](D:/نهائي/cveeezDash-main/src/app/api/sanad/sim/route.ts:103), [sim-api.ts:31](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/sim-api.ts:31), [forwards.ts:93](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/forwards.ts:93).

**Input** In an active, consented simulator conversation, upload screenshot A. Let `recordForward` commit its private record, then fail `commitTurn`. Retry the same inbound ID with another upload.

**Wrong result** Cleanup purges A although the private forward already references it. The retry finds that forward and returns its existing status without repairing `fileId`; the persisted forward continues pointing at a purged screenshot.

**Fix** Commit forward ownership with the turn, or compensate the forward write before deleting its upload. Retry must reconcile the record’s file reference.

### N3 [major] Moderator return bypasses the new paid consent stage

**Where** [engine.ts:314](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/engine.ts:314), [engine.ts:334](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/engine.ts:334).

**Input** Activate a new conversation before consent. At the consent notice, send `subscribe`, then return ownership from the moderator. Complete onboarding, send a screenshot, and answer the resulting consent reminder with `yes`.

**Wrong result** The paid return branch starts onboarding despite `consent === null`. The customer reaches `active`, where screenshots are refused for missing consent, but `yes` cannot grant it. The paid conversation is stuck without a processing-consent path.

**Fix** Check processing consent before every paid resume branch and return to the versioned consent notice when it is absent.

### N4 [major] Extraction refunds an attempt after paid transcription already ran

**Where** [engine.ts:151](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/engine.ts:151), [engine.ts:193](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/engine.ts:193).

**Input** Configure an available Groq transcriber with no eligible extraction provider. After consent, submit three ordinary voice CVs.

**Wrong result** Each upload claims an attempt and successfully transcribes. Extraction returns `no_provider`, and the engine refunds the attempt. The counter repeatedly returns to zero, allowing more than two billable voice intakes.

**Fix** Track provider activity across the entire intake pipeline. Refund only when neither transcription nor extraction invoked a provider.

### N5 [minor] Multi-label host detection removes ordinary dotted titles

**Where** [scrub.ts:13](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/scrub.ts:13), [preview.ts:82](D:/نهائي/cveeezDash-main/src/lib/sanad/funnel/preview.ts:82).

**Input** A vacancy title is `Sr.Civil.Engineer`, or contains the degree abbreviation `B.Sc.Hons`.

**Wrong result** The new three-label expression treats the entire title or abbreviation as a hostname and removes it. An empty title becomes the generic role label, losing the advertised seniority or specialization.

**Fix** Handle recognized dotted title and degree abbreviations explicitly before applying the broader hostname rule.