VERDICT: needs-changes
SAFE TO ENABLE IN DRY MODE FOR STAFF: no — Dry mode still permits incorrect approval binding and can permanently strand later queue items.

## Findings

### A1 [critical] Replies to an older digest can approve today’s different application

**Where:** `src/lib/sanad/daily/store.ts:47`; `src/lib/sanad/gateway/worker.ts:134`.

**Input:** Monday’s delivered digest lists application A as item 1. Tuesday’s delivered digest lists B as item 1. On Tuesday morning, the customer uses WhatsApp’s reply function on Monday’s digest and writes `1`.

**Wrong result:** The worker passes no quoted-message identity. Approval selects Tuesday’s digest using the new message’s timestamp, approves B and binds B’s content hash. The queue can send B although the customer selected A.

The “tomorrow cannot approve yesterday” test at `sanad-emu-daily-digest.test.ts:213` creates no competing digest for tomorrow, so it misses this case.

**Fix:** Carry quoted-message context through the worker and resolve it to its original list. Reject an older digest explicitly. Test with both days’ digests present.

### A2 [major] Gmail performs asynchronous work after the final withdrawal check

**Where:** `src/lib/sanad/daily/send.ts:210`; `src/lib/sanad/gmail/sender.ts:97`.

**Input:** An approved application passes the queue’s final check. Inside `gmailMailSender.send`, execution waits for token access or creation of the attempt document. During that wait, STOP commits to the conversation and gateway. The awaited operation finishes.

**Wrong result:** The sender calls Gmail at line 109 without checking withdrawal again. An email reaches Gmail after STOP was persisted, although no Gmail request had started when STOP arrived. Autopilot withdrawal and customer kills have the same window.

**Fix:** Pass a final authorization callback into the sender and invoke it after token access and attempt persistence, immediately before the HTTP request. Treat an aborted request as definitely unsent.

### A3 [major] A bare “no” reports cancellation while an authorised email remains sendable

**Where:** `src/lib/sanad/daily/store.ts:62`; `src/lib/sanad/funnel/copy.ts:120`.

**Input:** The queue authorises an approved item, then pauses before its final check. The customer replies `لا`. The reply turn completes before the queue resumes.

**Wrong result:** The decline handler silently skips every allocation outside `reserved`, including this `authorised` item. It returns a successful decline with no refusals. Nothing records the cancellation, so the queue’s final check passes and sends the email.

**Fix:** Persist a cancellation request for authorised items without releasing their in-flight reservations. Check that request before transport, and distinguish already-sent or genuinely in-flight items in the reply.

### A4 [major] An undelivered bounce question can turn a digest approval into global suppression

**Where:** `src/lib/sanad/daily/replies.ts:57`, `:82`.

**Input:** Today’s digest is visible. Yesterday’s delivered summary contains two sent emails. At 10:00 the customer reports `الإيميل رجع`; the clarification reply remains queued. Before receiving that question, the customer sends `1` to approve today’s digest item 1.

**Wrong result:** `bounceClarify` became active before its question was delivered. The bare number selects yesterday’s summary item 1, suppresses that inbox globally for a live allocation, and releases other customers’ reservations. Today’s application is not approved.

**Fix:** Bind clarification state to its outbound question and delivery evidence. Do not consume bare numbers before that question arrives; invalidate the binding when another numbered list takes precedence.

### A5 [major] Autopilot compares the reservation’s old score against the current threshold

**Where:** `src/lib/sanad/alloc/ledger.ts:296`; `src/lib/sanad/daily/autopilot-policy.ts:17`; `src/lib/sanad/alloc/ledger.ts:111`.

**Input:** An eligible job scores 90: primary role 35, unspecified experience band 20, same governorate 15, matching skills 20. Its delivered digest marks it automatic. Before delivered+2h, vacancy matching metadata changes to skills the customer lacks, reducing the current score to 70. Hard requirements still pass; the source posting and application content remain unchanged.

**Wrong result:** Autopilot approves using stored `a.score = 90`. Send authorization recomputes matching but requires only the allocation minimum, normally 60. The application therefore sends automatically below `autopilotMinScore = 80`.

**Fix:** Recompute the current match score during automatic approval and send authorization. Apply the autopilot threshold to that result. Existing score tests change the stored score or threshold, rather than changing the underlying match.

### A6 [major] A cancelled kit survives in an already-built summary

**Where:** `src/lib/sanad/daily/summary.ts:201`; `src/lib/sanad/daily/summary-store.ts:30`; `src/lib/sanad/gateway/dispatch.ts:203`.

**Input:** At 19:00 a summary containing an approved kit is built, but its funnel turn is busy, leaving `turnCommittedAtMs` unset. The customer then sends `الغي 2`; cancellation succeeds and releases that kit. On the next tick, the stored summary resumes.

**Wrong result:** Resuming the summary does not revalidate its kit allocations. Dispatch checks conversation and file availability, but not the kit’s allocation or approval. The cancelled PDF and cover are still queued and delivered—or recorded as dry delivery. Subsequent ledger consumption refuses the released allocation.

**Fix:** Revalidate kit allocation, version, review status and approval before committing the summary and before dispatching each kit. Cancel its document and accompanying cover together when invalid.

### A7 [major] A temporary handoff permanently discards a delivered-kit acknowledgement

**Where:** `src/lib/sanad/daily/summary-delivery.ts:30`; `src/lib/sanad/alloc/ledger.ts:465`.

**Input:** A kit arrives and its acknowledgement creates `kitDeliveryPending`. Processing stops before ledger consumption. A moderator takes over the conversation. Recovery calls `deliverKit`, which returns `refused: funnel_paused`. The conversation later returns to Sanad.

**Wrong result:** Recovery clears the pending marker for every refusal, including this temporary pause. The acknowledgement is never retried. The delivered kit remains reserved until expiry, then can be released as `kit_undelivered` and offered again, losing delivery accounting and guarantee progress.

**Fix:** Preserve pending work for transient refusals. Reconcile the verified delivery fact without treating a later handoff as evidence that delivery never occurred.

### A8 [major] Four hundred retained rows permanently block all later queue items

**Where:** `src/lib/sanad/daily/send.ts:23`, `:79`, `:97`.

**Input:** The oldest 400 approved, reserved email rows have already been dry-recorded, or remain held for review. A newer sendable application is approved.

**Wrong result:** Every tick starts from the beginning, scans at most 400 rows and skips them. Its cursor is discarded. The newer item is never reached. Dry completions remain in this query indefinitely, making this failure cumulative.

The starvation test at `sanad-emu-daily-send.test.ts:289` supplies only 130 blockers, below the actual stopping boundary.

**Fix:** Persist scan progress or query work that is eligible for processing. Add a regression case with more than `SEND_SCAN_CAP` retained blockers.

### A9 [minor] Dry success bypasses ledger sendability checks

**Where:** `src/lib/sanad/daily/send.ts:188`; `src/lib/sanad/alloc/ledger.ts:379`.

**Input:** An application is reserved and approved. Before its queue turn, other applications fill that scope’s HR-inbox seven-day cap. Its content remains unchanged. Run the queue with the dry sender.

**Wrong result:** Dry mode skips `authoriseSend` and never evaluates its inbox-cap check. It records “would send”; the wet path would defer the identical application. Other authorization-only checks differ similarly, so dry success cannot validate wet eligibility.

**Fix:** Extract shared, read-only authorization validation and use it in both paths, while keeping reservation consumption exclusive to wet authorization.