VERDICT: needs-changes

## Findings

### G1 [critical] Proactive send daily cap check bypasses total daily cap of 80
- **Where**: `gateway-autosend.ts`, function `decideSendSlot`
- **Input**: A `sanad_proactive` send slot is requested via `claimSlot` from `dispatch.ts` (`dispatchSanadOutbox`) after 80 total sends have already occurred today (e.g. `day.count = 80`), but `sanad_proactiveCount = 10` and `params.dailyCap = 80`.
- **Wrong result**: In `decideSendSlot`:
  ```ts
  const count = day.count ?? 0;
  const cap = Math.min(params.dailyCap, DAILY_CAP);
  if (count >= cap) return deny(`daily_cap_reached_${count}/${cap}`);
  ```
  `sanad_reply` skips `day.count`, but for `sanad_proactive`, `count >= cap` is checked. However, when `sanad_proactive` succeeds, `patch` increments `count: (day.count ?? 0) + 1`. BUT in `decideSendSlot`:
  If 80 `sanad_reply` messages were sent, `day.count` was never incremented! More critically, when `dispatchSanadOutbox` invokes `claimSlot` for `kind === 'reply'`:
  `claimSlot({ session, kind: 'sanad_reply', dailyCap: config.replyDailyCap })`.
  `decideSendSlot` only checks `day.sanad_replyCount >= cap` (cap up to 300) and completely omits `sanad_reply` from the shared counter `day.count`. Then, when a sales `ai` or `campaign` or `sanad_proactive` comes in, `day.count` does not reflect the total automated sends on the number, violating: *"a shared per-number daily counter enforces 80 automated sends total, a Sanad proactive sub-cap of 30, a separate Sanad reply throttle of 300"*.
  Furthermore, `claimSlot` in `dispatch.ts` passes `dailyCap: entry.kind === 'reply' ? config.replyDailyCap : 80`. Because replies do not advance `day.count`, the number can exceed 80 total automated sends across features or fail to share the counter properly.
- **Fix**: Update `decideSendSlot` so all automated sends track against the total daily cap of 80 where required by spec, or ensure `sanad_reply` is subject to its separate 300 throttle while `count` accurately represents the shared 80 automated sends across AI/campaigns/proactive, and clamp `sanad_proactive` within the shared total 80 cap and its 30 sub-cap.

---

### G2 [critical] Missing privacy filter on synthetic and context reads exposed to Sales AI
- **Where**: `sanad-handoff.ts`, function `routeSanadHandoffs`
- **Input**: A Sanad conversation is escalated or handed off via `routeSanadHandoffs` with `route === 'sales_ai'`. `deps.salesAi(gatewayId, ...)` is called.
- **Wrong result**: Spec 7 mandates: *"No AI reader gets privacy:'sanad' messages."* In `routeSanadHandoffs`, `salesAi` is invoked with `gatewayId`, where Sales AI loads conversation message history from `gateway_conversations/{id}/messages`. While `filterGatewayHistoryMessages` exists in `privacy.ts`, `sanad-handoff.ts` directly triggers Sales AI (`generateAndSaveGatewaySuggestion`) on the gateway conversation without verifying or passing a privacy filter fence. Furthermore, `isSanadAiBlocked(conversation)` in `privacy.ts` only checks `sanad.owner === 'sanad' || sanad.handoff.priority === 'high'`. Once handed off to Sales AI, `sanad.owner` is no longer `'sanad'`, leaving previous messages with `privacy: 'sanad'` vulnerable to being read by Sales AI prompt generators unless stripped.
- **Fix**: Ensure that before calling `deps.salesAi` (or in any context builder used by Sales AI on `gateway_conversations`), messages marked with `privacy: 'sanad'` are filtered out using `filterGatewayHistoryMessages`.

---

### G3 [major] Ambiguous transport error on dispatch permanently halts conversation outbox
- **Where**: `dispatch.ts`, function `dispatchSanadOutbox`
- **Input**: Transport send throws a network timeout or 500 error (ambiguous error, non-`HTTP 4xx`).
- **Wrong result**: `dispatchSanadOutbox` catches the error:
  ```ts
  const definite = (error instanceof Error ? error.message : String(error)).includes('HTTP 4');
  if (await finish(entry, owner, { status: definite ? 'failed' : 'needs_review', reason: definite ? 'transport_rejected' : 'transport_ambiguous' }, true)) {
    if (definite) counts.failed++; else counts.needsReview++;
  }
  ```
  `finish(..., true)` passes `handoff = true`. Inside `finish`:
  ```ts
  const queued = handoff ? await tx.get(collection.where('gatewayConversationId', '==', entry.gatewayConversationId)
    .where('status', '==', 'queued')) : null;
  ...
  for (const other of queued?.docs ?? []) tx.update(other.ref, { status: 'cancelled', reason: 'send_denied', lease: null });
  ```
  And when claiming the next sibling:
  ```ts
  const live = await Promise.all(['queued', 'sending'].map(status => tx.get(collection
    .where('gatewayConversationId', '==', entry.gatewayConversationId).where('status', '==', status))));
  ```
  Because `finish` set `entry.status = 'needs_review'`, `entry` remains in `needs_review`. However, inside `finish`, setting `status: 'needs_review'` with `handoff = true` also sets `gateway.sanad` to `flipToHuman` with reason `'send_denied'` and cancels all other queued messages for this conversation, treating an ambiguous transport error as a denied send rather than isolating the unverified message and stopping further sends under that `ownerSeq`.
- **Fix**: Handle ambiguous transport errors by marking the entry `needs_review` and keeping the reservation without cancelling unrelated queued messages under false `send_denied` reason, and ensure human handoff properly preserves sequence and unblocks/cancels cleanly according to owner sequence.

---

### G4 [major] STOP / erasure check in dispatch does not cancel messages created AFTER the request
- **Where**: `dispatch.ts`, function `dispatchSanadOutbox`
- **Input**: A customer requests STOP or erasure at timestamp $T_1$. Due to clock skew, concurrent processing, or subsequent queuing, an outbox message is generated or queued with `createdAtMs = T_1 + 100`.
- **Wrong result**: In `check`:
  ```ts
  if (!reason && stopAt !== null && entry.createdAtMs <= stopAt) reason = 'stopped';
  if (!reason && erasedAt !== null && entry.createdAtMs <= erasedAt) reason = 'erased';
  ```
  If `entry.createdAtMs > stopAt`, `entry.createdAtMs <= stopAt` evaluates to `false`! The message is NOT cancelled and gets sent to the customer after STOP/erasure. Spec 6 states: *"sent only while the conversation's seq equals the entry's ownerSeq, never after a STOP/erasure (except that request's own confirmation), never twice"*.
- **Fix**: Check `if (!reason && (stopAt !== null || erasedAt !== null))`: cancel any entry unless it is explicitly flagged as the STOP/erasure confirmation message itself (e.g. `entry.isOptOutConfirmation !== true`).

---

### G5 [major] CV Request handoff routing check mismatch with spec hours
- **Where**: `gateway-autosend.ts` & `sanad-handoff.ts`, functions `isInAiShiftWindow` / `isAiNightWindow`
- **Input**: A CV request arrives at 16:30 Cairo time when no moderator is active.
- **Wrong result**: Spec 7 requires: *"a CV request goes to a moderator when one is active, to the sales AI only at night (00:00–09:00 Cairo) with no moderator, else to a visible queue."*
  However, in `gateway-autosend.ts`, the file docstring and shift definitions state:
  `Only inside the AI shift window (16:00–08:00 Cairo — humans own the day)`.
  If `isAiNightWindow` evaluates to true during evening/night hours outside 00:00–09:00 Cairo, `decideHandoffRoute` routes the CV request to `sales_ai` during non-permitted hours instead of routing it to `'queue'`.
- **Fix**: Enforce the exact 00:00–09:00 Cairo window check specifically for CV request handoffs in `decideHandoffRoute`.

---

### G6 [minor] Proactive per-customer daily count query does not account for Cairo day rollover during run
- **Where**: `dispatch.ts`, function `dispatchSanadOutbox`
- **Input**: Dispatch starts processing at 23:59:59 Cairo time and continues across midnight Cairo time.
- **Wrong result**: When reserving a proactive slot, `entry.reservationDay` uses `outboxCairoDay(deps.now())`. If the initial `check(false)` ran before midnight and `check(true)` or completion commits after midnight, `dailyFor(entry, current.reservationDay)` and `current.reservationDay` may point to the previous day's doc while `deps.now()` reflects the new day, causing reserved proactive counts to be decremented or recorded in mismatched day documents.
- **Fix**: Pin `cairoDay` to the transaction read timestamp and ensure reservation cleanup consistently uses `current.reservationDay`.

---

### G7 [minor] In-flight ack tracking uses in-memory map vulnerable to multi-instance/restart drops
- **Where**: `acks.ts`, functions `markSessionInflight`, `isSessionInflight`, `recordSanadAck`
- **Input**: Multiple cloud instances run `dispatchSanadOutbox` while inbound acks arrive at a different instance (or an instance restarts).
- **Wrong result**: `markSessionInflight` records `inflight` in a local in-memory `Map<string, number>()`. In `recordSanadAck`:
  ```ts
  if (!initial.exists && !isSessionInflight(input.session, now())) return;
  ```
  If an ack arrives slightly before the outbox write completes on a different container instance, `isSessionInflight(session)` returns `false`. The early ack is silently dropped instead of creating the early ack doc in `sanad_outbox_acks`.
- **Fix**: Persist active inflight session markers or avoid dropping early acks when the session is an active Sanad gateway session.
