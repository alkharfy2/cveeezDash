VERDICT: needs-changes

## Findings

### G1 [critical] Public R2 Media Leak on First Inbound of Sanad-Owned Conversation
- **Where**: `save.ts` (`saveGatewayInboundMessage`) & `route.ts` (`POST`)
- **Input**: A brand-new customer contacts the session during `live` gate with an image/document/voice note (`firstKind: 'media'`) or an initial media message evaluated before the conversation document exists.
- **Wrong result**: In `save.ts`, `saveGatewayInboundMessage` returns `{ saved: true, needsMedia: isMediaMsg, sanad: { owned: false, ... } }` because a first media message stays with sales (`firstKind === 'media'`). However, consider when a message arrives on a conversation that becomes Sanad-owned or when `res.sanad?.owned` is checked: in `route.ts`, the condition `if (res.saved && !res.duplicate && !res.sanad?.owned)` prevents sales handling, but in `saveGatewayInboundMessage` when `convSnap.exists` and `existing.owner === 'sanad'`, if an inbound media arrives:
In `saveGatewayInboundMessage`:
```ts
if (owned) { savedMessage.privacy = 'sanad'; delete savedMessage.mediaPending; }
```
Yet `const needsMedia = isMediaMsg;` is returned unconditionally as `needsMedia: true`! And in `route.ts`:
```ts
if (res.saved && !res.duplicate && !res.sanad?.owned) { ... after(async () => { needsMedia ? ... downloadWahaMediaToR2 ... }) }
```
Now look at `saveGatewayPhoneOutbound`:
When a phone outbound is saved on a Sanad-owned chat, `saveGatewayPhoneOutbound` returns `needsMedia: isMediaMsg`. In `route.ts`:
```ts
if (event === 'message.any') {
  ...
  if (ores.saved && !ores.duplicate && ores.needsMedia) {
    after(async () => {
      const stored = await downloadWahaMediaToR2(ores.channelNumberId!, ores.providerMessageId!, ores.mediaUrl!, ores.mediaMime!);
      if (stored) await updateGatewayMessageMedia(ores.messageDocId!, stored);
    });
  }
}
```
`saveGatewayPhoneOutbound` does not check or set `privacy: 'sanad'` on `messageData`, and `route.ts` blindly downloads the media to public R2 via `downloadWahaMediaToR2`, violating Specification 3: "Messages of Sanad-owned chats carry privacy:'sanad' and their media never reaches the public storage path."
- **Fix**: In `saveGatewayPhoneOutbound`, check `sanad.owner === 'sanad'` (or `protected === true`), set `privacy = 'sanad'`, and return `needsMedia: false` (or report `sanad.owned`). In `route.ts` on `message.any`, check that the conversation is not owned by Sanad before running `downloadWahaMediaToR2`.

---

### G2 [critical] Double Send / Leak: Campaign Auto-Reply Sends to Sanad Conversations via Out-of-Band WAHA Call
- **Where**: `route.ts` (`POST`)
- **Input**: An inbound text message containing a stop request (or inbound text to a conversation) where `res.sanad?.owned` was true, or where ownership flipped to human, but specifically when `res.sanad?.control === 'stop'` occurs.
- **Wrong result**: In `route.ts`:
```ts
if (res.saved && !res.duplicate) {
  if (res.sanad?.control === 'stop') {
    try { await cancelPendingForConversation(res.conversationId); }
  ...
}
```
If `res.sanad?.owned` was false (e.g. conversation was handed off to human, or control was processed for a protected chat), `!res.sanad?.owned` is TRUE. The block runs `campaign-reply`:
```ts
const mid = await sendWahaText(channelNumberId, address, outcome.confirmationText);
await saveGatewayOutboundMessage({ ... });
```
This directly calls `sendWahaText` bypassing the outbox queue, violating Specification 6: "Outgoing messages come from an outbox: sent only while the conversation's seq equals the entry's ownerSeq, never after a STOP/erasure... never while the number is halted or not WORKING; shared daily counter...". Furthermore, if Sanad also queued/sent its own STOP confirmation (Specification 5 & `commitTurn`), the user receives a double confirmation.
- **Fix**: In `route.ts`, skip `campaign-reply` and any direct `sendWahaText` if `res.sanad?.protected` or `res.sanad?.control` is set, or route all confirmations strictly through the outbox.

---

### G3 [critical] Stale Queue Race: Work Items Processed Out of Order Breaking Sequential Processing
- **Where**: `worker.ts` (`processGatewayConversation`)
- **Input**: Two inbound messages arrive in quick succession (`inbound_1` at t=1, `inbound_2` at t=2). Two worker instances run concurrently (e.g., triggered by webhook `after()` calls or cron).
- **Wrong result**:
In `worker.ts`:
```ts
const pending = await deps.db.collection(SANAD_GATEWAY_WORK_COLLECTION)
  .where('gatewayConversationId', '==', gatewayConversationId).where('status', '==', 'pending').limit(25).get();
const items = pending.docs.sort((a, b) => a.data().atMs - b.data().atMs ...);
for (const workDoc of items) {
  const fresh = await workDoc.ref.get();
  if (fresh.data()?.status !== 'pending') continue;
  ...
  const result = await runFunnelTurn(...);
}
```
Worker A fetches both items and begins processing `inbound_1`.
Worker B starts concurrently. Worker B also reads `pending`. It sees `inbound_1` is still `status: 'pending'` (because Worker A has not committed `runFunnelTurn` yet, which only marks the work `done` in `commitTurn`).
Worker B might acquire the lease or run concurrently, or if Worker A acquires lease for `inbound_1`, Worker B's `fresh.data()?.status !== 'pending'` check passes for `inbound_2`, allowing Worker B to process `inbound_2` or fail with lease error while `inbound_1` is mid-flight. Even worse, if Worker A fails or is slow, there is no lock/lease claiming the pending work item before `runFunnelTurn`. Two workers can process the exact same work item or out-of-order items concurrently, violating Specification 4: "each inbound is processed once, in order."
- **Fix**: Atomically claim the work item in a transaction (set status to `'processing'` or acquire a lease) before running `runFunnelTurn`, and ensure a work item cannot be picked if an earlier `atMs` item for the same conversation is still pending or processing.

---

### G4 [major] History Sync Overwrites Summary and Fails to Guard Against Existing Conversations Being Created
- **Where**: `save.ts` (`saveHistoricalGatewayMessage`)
- **Input**: WAHA runs history sync for an existing customer who reached out via a lid thread or whose conversation doc is absent or was never created before go-live.
- **Wrong result**:
1. In `saveHistoricalGatewayMessage`:
```ts
if (!cSnap.exists) {
  tx.set(convRef, { ...identity, ...summary, clientName: senderName || customerPhone, firstMessageAt: msgTimestamp, createdAt: now, unreadCount: 0, messageCount: 1 });
}
```
Specification 2 states: "Ownership is decided only for a NEW conversation, inside the same transaction as its first live save; ad leads, numbers known before go-live... stay with sales. An existing conversation is never taken over by a save; history sync never creates or changes ownership."
Here, if history sync creates a `gateway_conversations` record, it creates it with no `sanad` field, but when the first live message arrives subsequently, `convSnap.exists` will be true! Because `convSnap.exists` is true, `decideNewConversationOwner` in `saveGatewayInboundMessage` is never called:
```ts
const field = !convSnap.exists ? decideNewConversationOwner(...) : null;
```
As a result, a brand-new customer whose history sync message arrived right before their first live message will NEVER be evaluated for Sanad ownership, permanently keeping them in sales without evaluation.
2. In addition, `saveHistoricalGatewayMessage` sets `clientPhone: +${customerPhone}`, ignoring lid-based historical messages (`isLidJid`), dropping them (`if (!customerPhone) return 'skipped'`).
- **Fix**: If `convSnap` is created during history sync, explicitly mark it as historical/sales known or ensure `decideNewConversationOwner` accounts for history-synced conversations that arrived prior to go-live without blocking valid live routing.

---

### G5 [major] `saveGatewayOutboundMessage` Lacks `ownerSeq` Guard and Outbox Deduplication Check
- **Where**: `save.ts` (`saveGatewayOutboundMessage`)
- **Input**: An automated or moderator message is sent while the conversation owner changed, or after STOP/erasure.
- **Wrong result**: Specification 6 states: "sent only while the conversation's seq equals the entry's ownerSeq, never after a STOP/erasure (except that request's own confirmation), never twice, never while the number is halted or not WORKING".
`saveGatewayOutboundMessage` takes `opts.providerMessageId`, but does not verify `ownerSeq`, does not check if the conversation is stopped/opted out, and does not check whether the number is halted. It unconditionally sets `msgRef` and updates `gateway_conversations`. If an outbox worker calls this or an external process calls this without checking `sanad.seq`, stale replies are recorded and displayed as sent.
- **Fix**: Check `convSnap.data()?.sanad?.seq === opts.ownerSeq` and ensure the conversation is not stopped/erased before committing outbound messages.

---

### G6 [major] Opt-Out / STOP on LID-Only Inbound Fails to Add Phone to `broadcast_optouts`
- **Where**: `save.ts` (`saveGatewayInboundMessage`)
- **Input**: A customer communicating via `@lid` (where `customerPhone` is null and `convSnap.data()?.clientPhone` is null) sends STOP («قف»).
- **Wrong result**: In `save.ts`:
```ts
const stopPhone = control === 'stop' ? normalizePhoneForConversationId(customerPhone ?? convSnap.data()?.clientPhone) : null;
if (stopPhone) tx.set(db.collection('broadcast_optouts').doc(stopPhone), ...);
```
When `customerPhone` is null (which the file comments note happens in 399 out of 400 cases on gateway), `stopPhone` is `null`. No entry is written to `broadcast_optouts` for this customer. If their phone is later resolved or they exist in campaign lists, broadcast campaigns will continue sending messages to them, violating Specification 5: "STOP / «امسح بياناتي» take effect inside the save transaction (opt-out flags, file revocation) before the webhook answers."
- **Fix**: If `customerPhone` is null but `customerLid` is present, record the opt-out under the lid in `broadcast_optouts` or index the opt-out so broadcasts checking the recipient JID/LID also respect the opt-out.

---

### G7 [minor] Hot Path Unbounded Queries in `store.ts` (`listSimConversations`)
- **Where**: `store.ts` (`listSimConversations`)
- **Input**: Calling `listSimConversations` when a staff member has hundreds or thousands of sim conversations.
- **Wrong result**:
```ts
const snap = await db.collection(SANAD_CONVERSATIONS_COLLECTION).where('sim.staffUid', '==', staffUid).get();
return snap.docs.map(d => ...).filter(...).sort(...).slice(0, 50);
```
The query on Firestore is unbounded (`.get()` without `.limit(...)`), fetching all documents across the collection and doing in-memory filtering and slicing. This violates Specification 8: "Firestore cost: no unbounded query on a hot path."
- **Fix**: Add `.where('transport', '==', 'sim').orderBy('updatedAtMs', 'desc').limit(50)` directly on the Firestore query with the appropriate composite index.

---

### G8 [minor] Stale Work Items Incorrectly Flip Sanad Owner Reason to `send_denied`
- **Where**: `worker.ts` (`processGatewayConversation`)
- **Input**: A work item older than 6 hours (`pickedAtMs - item.atMs > 6 * 60 * 60 * 1000`) is picked up by the worker.
- **Wrong result**:
```ts
if (sanad?.owner === 'sanad') tx.set(gatewayRef, { sanad: flipToHuman(sanad,
  { reason: 'send_denied', decidedBy: 'sanad', nowMs: pickedAtMs }) }, { merge: true });
```
The work item was simply stale (timed out while pending), not denied by send throttles or daily caps. Marking reason as `'send_denied'` corrupts ownership audit telemetry and increments `sanad.seq` under false pretenses.
- **Fix**: Use a dedicated reason such as `'stale_timeout'` or `'expired'` rather than `'send_denied'`.
