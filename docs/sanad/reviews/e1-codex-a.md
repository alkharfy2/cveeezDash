VERDICT: needs-changes

## Findings

### A1 [critical] Phone media bypasses Sanad privacy

**Where:** `src/lib/gateway/save.ts:530`, `src/app/api/waha/webhook/route.ts:114`.

**Input:** A phone-originated CV or voice note arrives while the conversation belongs to Sanad.

**Wrong result:** The message is created without `privacy:'sanad'`, retains `mediaPending:true`, and triggers the public R2 upload. Changing ownership to human in the same save does not protect the media. Recognized Sanad echoes are also initially untagged.

**Fix:** Determine message privacy before changing ownership. Tag protected phone messages atomically and route their media exclusively through private storage.

### A2 [major] An unresolved LID can become a new Sanad conversation despite existing sales history

**Where:** `src/lib/sanad/gateway/inventory.ts:48`, `src/lib/gateway/save.ts:320`, `src/lib/sanad/gateway/ownership.ts:27`.

**Input:** Inventory knows an existing sales customer's phone, but `/lids` is unavailable. Inventory nevertheless completes. That customer subsequently sends from an unresolved, unrecorded LID.

**Wrong result:** The LID thread and alias are absent, so the ownership parser treats missing identity information as proof of newness and assigns Sanad.

**Fix:** Default unresolved identity/history to human ownership. Do not certify complete alias coverage when LID inventory is unavailable without an equivalent verified source.

### A3 [major] STOP and erasure are ignored while routing is off

**Where:** `src/lib/gateway/save.ts:304`, `src/lib/gateway/save.ts:326`.

**Input:** Disable Sanad or set the session mode off; an already protected customer sends STOP or «امسح بياناتي».

**Wrong result:** The webhook acknowledges the message without recording cancellation, revocation, or durable control work. Re-enabling the session can send previously queued replies. The text-only condition also leaves control requests in media captions without the synchronous barrier.

**Fix:** Handle controls for protected conversations independently of runtime/session routing, including captions. Persist suppression and deletion obligations before acknowledging.

### A4 [major] Older pending inputs can generate replies that pass the STOP barrier

**Where:** `src/lib/sanad/funnel/store.ts:115`, `src/lib/sanad/gateway/dispatch.ts:165`.

**Input:** Save an ordinary inbound, then STOP before its worker runs. Process both afterward.

**Wrong result:** The older input's reply receives the worker's current `createdAtMs`, which is later than `stopRequestedAtMs`. Dispatch therefore permits it despite `optedOut:true`. An in-memory reproduction sent the consent notice followed by the STOP confirmation.

**Fix:** Fence replies using the triggering inbound's sequence and an explicit control-confirmation designation. Cancel pre-control pending turns before generating ordinary replies.

### A5 [major] Erasure can block behind a revoked CV and then be discarded

**Where:** `src/lib/gateway/save.ts:339`, `src/lib/sanad/gateway/worker.ts:97`, `src/lib/sanad/gateway/worker.ts:69`.

**Input:** In an established Sanad conversation, send a CV followed immediately by erasure, before the debounced worker starts.

**Wrong result:** Erasure revokes the subject synchronously. The worker first attempts to store the older CV, receives `subject_revoked`, and returns without processing erasure. Retries repeat this until the six-hour rule skips both items. The erasure transition never runs and its purge remains unscheduled.

**Fix:** Cancel earlier revoked work and process the control request. Persist the purge obligation synchronously and never discard deletion work as stale.

### A6 [major] Human-owned erasure still enters the sales AI path

**Where:** `src/lib/gateway/save.ts:333`, `src/app/api/waha/webhook/route.ts:152`, `src/lib/gateway/gateway-ai.ts:307`.

**Input:** A protected conversation has completed a normal CV handoff to sales. During the eligible night window, with no moderator active, the customer requests erasure.

**Wrong result:** Erasure sets neither `optedOut` nor an equivalent sales-send barrier. Because ownership is human, the webhook schedules sales generation and classification. A qualifying model response finishing before Sanad's confirmation can send an ordinary sales reply after erasure.

**Fix:** Route recognized controls outside ordinary sales post-processing and enforce their durable suppression barrier in sales send guards.

### A7 [major] Work ordering uses arbitrary hashes and limits before sorting

**Where:** `src/lib/sanad/gateway/worker.ts:33`.

**Input:** Two messages arrive in the same WAHA timestamp second, such as `hello` followed by `1`.

**Wrong result:** Their order is determined by HMAC lexical order. A reproduction processed both but ended in `routing` instead of `consent`. With more than 25 pending items, the query also selects an arbitrary subset before chronological sorting.

**Fix:** Allocate a monotonic conversation input sequence in the save transaction. Query oldest-first before applying the limit and enforce that sequence when claiming turns.

### A8 [major] The worker processes ordinary turns with session mode off

**Where:** `src/lib/sanad/gateway/worker.ts:26`, `src/lib/gateway/sanad-bridge.ts:35`.

**Input:** Leave Sanad enabled and the session allowlisted, but switch its mode off while work remains pending.

**Wrong result:** The worker checks enabled/allowlisted state but never checks the session mode. It continues media processing, funnel transitions, and eligible paid model calls. An in-memory check completed work and created an outbox reply with mode off.

**Fix:** Enforce the gateway gate before ordinary processing. Keep STOP and deletion obligations executable independently.

### A9 [major] A transient media fetch failure permanently consumes the input

**Where:** `src/lib/gateway/waha-client.ts:280`, `src/lib/sanad/gateway/worker.ts:93`, `src/lib/sanad/funnel/store.ts:118`.

**Input:** A valid CV arrives during intake, but its first WAHA media GET times out or returns a temporary error.

**Wrong result:** The fetch returns `null`; the worker submits the message with no file. The engine replies “unreadable,” and the transaction marks the work done. Duplicates and cron cannot recover it, and its public retry flag was correctly removed.

**Fix:** Distinguish retryable fetch failures from permanent invalid media. Leave retryable work pending with bounded backoff.

### A10 [major] Final send checks precede an awaited typing delay

**Where:** `src/lib/sanad/gateway/dispatch.ts:247`, `src/lib/gateway/waha-client.ts:365`.

**Input:** Dispatch passes its checks; STOP, erasure, takeover, or a session shutdown occurs during `sendWahaText`'s presence requests or typing dwell.

**Wrong result:** `/api/sendText` still executes afterward. The helper introduces awaited operations between the purported final check and the actual message send.

**Fix:** Execute the complete fresh send guard inside the transport helper after presence/dwell, immediately before `/api/sendText`.

### A11 [major] Existing outbox entries can send without the production ID pepper

**Where:** `src/lib/sanad/gateway/dispatch.ts:154`, `src/lib/sanad/gateway/dispatch.ts:247`.

**Input:** Production has queued replies, but a deployment omits `SANAD_ID_PEPPER`; the other runtime/session conditions remain enabled.

**Wrong result:** Dispatch never validates the pepper before sending. It only needs the hash afterward when constructing the acknowledgement index, so the transport can succeed before the missing-key error occurs.

**Fix:** Validate the production ID key before claiming or dispatching any entry, using the same fail-closed gateway prerequisites.

### A12 [major] Trivial sales messages add a Firestore read with Sanad unconfigured

**Where:** `src/lib/gateway/gateway-ai.ts:189`, `src/lib/gateway/gateway-ai.ts:198`.

**Input:** `SANAD_GATEWAY_SESSIONS` is empty and an ordinary sales conversation receives `ok`.

**Wrong result:** The new conversation read occurs before the trivial-message guard. Previously, this input returned before the campaign-context conversation read. This violates the zero-extra-read production default.

**Fix:** Reuse the conversation snapshot already read by `generateAndSaveGatewaySuggestion`, and preserve the early-return read cost.

### A13 [minor] Outbound mirroring reapplies an already saved message

**Where:** `src/lib/gateway/save.ts:745`, `src/lib/gateway/save.ts:787`, `src/lib/sanad/gateway/dispatch.ts:94`.

**Input:** The WAHA echo saves a reply before its outbox mirror, or mirroring succeeds and crashes before recording `mirroredAtMs`.

**Wrong result:** The mirror blindly overwrites the existing message and increments `messageCount` again. A later mirror retry also refreshes the old reply's timestamp and resets unread state.

**Fix:** Make outbound saving idempotent by checking the message document transactionally and preserving newer conversation summaries.

## Low

- `src/lib/gateway/save.ts:549`: A null-ID send followed by a newer reply and a delayed earlier echo can miss the single-message echo hash and spuriously transfer ownership; retain bounded recent outbound identities.