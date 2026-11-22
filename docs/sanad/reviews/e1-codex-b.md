VERDICT: needs-changes

## Findings

### B1 [major] STOP fences processing time instead of the triggering input

**Where:** `src/lib/sanad/gateway/dispatch.ts:165`; `src/lib/sanad/funnel/store.ts:115`  
**Input:** Inbound A is followed by STOP before the debounced worker starts. The worker processes A, then STOP, then dispatches their replies.  
**Wrong result:** A’s reply has `createdAtMs > stopRequestedAtMs`, so it passes the fence and is sent after STOP. Erasure has the same defect. Reproduced in memory.  
**Fix:** Persist the triggering inbound sequence/control generation on each entry. After cancellation, permit only an explicitly identified confirmation for that control request.

### B2 [major] The final guard runs before the transport’s typing delay

**Where:** `src/lib/sanad/gateway/dispatch.ts:244`; `src/lib/gateway/sanad-bridge.ts:20`; `src/lib/gateway/waha-client.ts:365`  
**Input:** Dispatch passes its final checks. STOP, an ownership change, or disablement commits during the presence calls or the subsequent 600–1800 ms typing delay.  
**Wrong result:** `/api/sendText` still executes afterward. Calling `deps.send()` immediately does not make its eventual HTTP request immediate. Reproduced with a mocked transport.  
**Fix:** Add a pre-transport guard inside the adapter, after presence/typing and immediately before the message POST. Revalidate cancellation, ownership sequence, runtime, session mode, health and WORKING status there.

### B3 [major] A newly committed number halt is absent from the final check

**Where:** `src/lib/sanad/gateway/dispatch.ts:159`; `src/lib/gateway/gateway-autosend.ts:194`  
**Input:** A slot claim succeeds; another in-flight send then records the third failure and starts a halt before dispatch’s second check.  
**Wrong result:** That check reads runtime, ownership and session status, but never `gateway_number_health`. The message is sent during the halt. Reproduced in memory.  
**Fix:** Include stable number health in the final transport guard; a successful earlier claim must not authorize sending through a later halt.

### B4 [major] Queued sends bypass the required pepper gate

**Where:** `src/lib/sanad/gateway/dispatch.ts:150`; `src/lib/sanad/gateway/dispatch.ts:261`  
**Input:** Production restarts with queued entries and `SANAD_ID_PEPPER` missing, while runtime and session mode remain enabled.  
**Wrong result:** Dispatch sends first, then throws `SanadIdKeyMissing` while constructing the acknowledgement index. The inbound gate’s pepper validation does not protect this path. Reproduced in memory.  
**Fix:** Validate the production ID key before claiming or dispatching outbox work, and fail closed before transport.

### B5 [major] Recognized Sanad echoes are initially saved as unprotected phone messages

**Where:** `src/lib/gateway/save.ts:478`; `src/lib/gateway/save.ts:530`; `src/app/api/waha/webhook/route.ts:114`  
**Input:** A Sanad reply’s `message.any` echo arrives before its outbound mirror.  
**Wrong result:** Even when the echo guard recognizes it, the saved document has `sentBy: 'phone'`, no `automated` flag and no `privacy: 'sanad'`. A crash can leave that representation permanent; after handoff it passes privacy-only history filtering. Phone media also retains the public download/retry path. The text case was reproduced.  
**Fix:** Classify echoes before creating their documents. Persist Sanad identity and privacy atomically, and route media from Sanad-owned chats privately.

### B6 [major] Campaign suppression is checked before subsequent awaited claims

**Where:** `src/lib/gateway/campaign-engine.ts:451`; `src/lib/gateway/campaign-engine.ts:501`; `src/lib/gateway/campaign-engine.ts:536`  
**Input:** Recipient validation passes; STOP or transfer to Sanad commits during the number-slot or first-contact claim.  
**Wrong result:** Delivery proceeds without another ownership/suppression check. STOP cancellation cannot rescue this recipient because it is already `sending`. A transfer during the slot claim reproduced delivery to a Sanad-owned chat.  
**Fix:** Revalidate the recipient and ownership fence after those claims and at the actual transport boundary.

### B7 [major] The follow-up’s final read ignores a newly saved opt-out

**Where:** `src/lib/whatsapp/stage-follow-up-run.ts:165`; `src/lib/whatsapp/stage-follow-up-run.ts:179`; `src/lib/sanad/gateway/ownership.ts:15`  
**Input:** A formerly Sanad-owned chat is human-owned and eligible for a follow-up. STOP commits during the slot claim, setting `optedOut` and `stopRequestedAtMs`; the worker has not yet set `sanad.stopped`.  
**Wrong result:** The final read checks only `isSanadExcluded`, which returns false, and sends the reminder after STOP. Reproduced in memory.  
**Fix:** Apply the complete eligibility/cancellation check to the final snapshot, including immediate STOP/erasure markers and opt-out fields.

### B8 [major] Campaign fallback sends through an unclaimed replacement session

**Where:** `src/lib/gateway/campaign-engine.ts:501`; `src/lib/gateway/campaign-engine.ts:542`  
**Input:** A recipient belongs to an obsolete session. Sending reports that session missing; a replacement session for the same label is WORKING but halted or already capped.  
**Wrong result:** Only the obsolete session claims a slot. The replacement sends without checking its counter, pacing or halt. Recipient validation also remains attached to the old conversation. The missing replacement claim was reproduced.  
**Fix:** Resolve the actual session and conversation before authorization, or fully revalidate and claim the replacement before fallback delivery.

### B9 [major] Sales AI explicitly bypasses shared number pacing

**Where:** `src/lib/gateway/gateway-autosend.ts:156`; `src/lib/gateway/gateway-autosend.ts:262`  
**Input:** Sanad or a campaign has just claimed/sent on a number; another conversation produces an eligible sales AI reply immediately afterward.  
**Wrong result:** The AI passes `minGapMs: 0`, so the shared timestamp imposes no gap on it. This contradicts E4’s pacing requirement for every kind. Reproduced with the pure decision function.  
**Fix:** Enforce a common minimum number gap for AI claims too; denied drafts can remain suggestions or enter a durable queue.

### B10 [major] Outbox pagination can permanently strand the oldest reply

**Where:** `src/lib/sanad/gateway/dispatch.ts:119`; `src/lib/sanad/gateway/dispatch.ts:139`  
**Input:** One conversation has 201 queued entries; its chronologically oldest entry sorts outside the query’s first 200 document IDs.  
**Wrong result:** Every selected candidate sees the excluded older sibling and refuses its claim. Subsequent ticks select the same page forever. Meanwhile, arbitration reads all live siblings without a limit, so cost grows with backlog. Reproduced in memory.  
**Fix:** Select the durable conversation head using database ordering and a bounded query. Bound cancellation scans as well; sorting only after pagination cannot preserve order.

### B11 [major] Early acknowledgement durability depends on process-local memory

**Where:** `src/lib/sanad/gateway/acks.ts:41`; `src/lib/sanad/gateway/acks.ts:57`; `src/lib/sanad/gateway/dispatch.ts:261`  
**Input:** During a rolling deployment, an old process sends while the new process receives its acknowledgement before the provider-ID index commits.  
**Wrong result:** The new process has no local `inflight` marker, drops the acknowledgement, and returns HTTP 200. The receipt is permanently lost if no later receipt supersedes it.  
**Fix:** Persist the in-flight authorization before transport, or use a bounded durable unmatched-ack buffer. Receipt acceptance must survive process replacement.

### B12 [major] Campaign and follow-up recovery can resend accepted messages

**Where:** `src/lib/gateway/campaign-engine.ts:376`; `src/lib/gateway/campaign-engine.ts:401`; `src/lib/whatsapp/stage-follow-up-run.ts:182`; `src/lib/whatsapp/stage-follow-up-run.ts:235`  
**Input:** The process crashes after WhatsApp accepts a message but before local completion/progress persists.  
**Wrong result:** Campaign recovery can return the recipient to `pending`; follow-ups retain the old step and can repeat it after lock expiry. Campaign recovery can even miss an existing outbound because its five-row sample includes inbound messages—this transition was reproduced.  
**Fix:** Persist a per-message in-flight fence before transport. Recover uncertain sends to `needs_review`; absence of a local mirror must never authorize another send.

### B13 [minor] Outbound mirror replay repeats message accounting and refreshes chronology

**Where:** `src/lib/gateway/save.ts:729`; `src/lib/gateway/save.ts:745`; `src/lib/gateway/save.ts:787`; `src/lib/sanad/gateway/dispatch.ts:94`  
**Input:** An echo already saved the provider message, or the process crashes after mirroring but before recording `mirroredAtMs`.  
**Wrong result:** Mirroring increments `messageCount` again and rewrites the message timestamp and conversation summary using retry time. A delayed retry can also clear unread state for a newer inbound.  
**Fix:** Make mirroring idempotent by provider/outbox ID, preserve the original send timestamp, and update summaries only when chronologically appropriate.

### B14 [major] Follow-ups add Sanad-specific reads when Sanad is unconfigured

**Where:** `src/lib/whatsapp/stage-follow-up-run.ts:179`; `src/lib/whatsapp/stage-follow-up-run.ts:189`  
**Input:** `SANAD_GATEWAY_SESSIONS` is empty and an ordinary sales reminder is sent.  
**Wrong result:** The added Sanad-only checks perform an unconditional extra conversation read, with another on image fallback. Sanad’s production-off path therefore adds reads.  
**Fix:** Move/reuse the existing fresh eligibility read as the final complete guard, and gate any additional Sanad-specific reads on configuration or existing protected state.

## Low

- `src/lib/sanad/gateway/ownership.ts:42`: After a successful null-ID send, a later reply overwrites the single echo hash; a delayed echo of the first reply can then falsely transfer ownership to a human. Track bounded outstanding echo identities instead.