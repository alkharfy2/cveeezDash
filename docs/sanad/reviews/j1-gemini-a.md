VERDICT: needs-changes
SAFE TO ENABLE IN DRY MODE FOR STAFF: no ΓÇö dry-sent allocations are never transitioned out of the reserved state, which causes `runSendQueue` to repeatedly re-fetch them and permanently starve subsequent allocations, while evening summaries report zero sent emails.

## Findings

### A1 [critical] Dry run sender never transitions allocations, causing queue starvation and broken summaries
**Where**: `send.ts:76-88`, `send.ts:149-152`, `summary.ts:66-77`
**Input**: In dry mode (`sender.kind === 'dry'`), `runSendQueue` processes approved allocation `A1`. `sender.send()` records the send in `DRY_SENDS` and executes `continue;` without calling `completeSend` or transitioning `A1` out of `state: 'reserved'`.
**Wrong result**: `A1` remains in `sanad_allocations` with `state: 'reserved'` and `approvedAtMs != null`. On every subsequent cron tick, `runSendQueue` queries `where('state', '==', 'reserved').where('approvedAtMs', '!=', null).orderBy('approvedAtMs').limit(config.maxPerRun)`. Because `A1` retains its original `approvedAtMs`, it stays at the front of the query indefinitely, hits line 88 (`exists` in `DRY_SENDS`), and is skipped. Once `maxPerRun` allocations are dry-sent, the send queue is completely blocked from processing any newer customer allocations. Additionally, `summary.ts` filters for `a.state === 'consumed'`, so the 19:00 summary reports 0 sent emails to staff testers.
**Fix**: In dry mode, update the allocation (e.g. set `drySentAtMs: now()` and transition state, or record dry completion on the allocation document) and update the query filter to exclude dry-sent allocations.

### A2 [critical] Send queue authorises sends and consumes daily/inbox quotas before validating fresh conversation state
**Where**: `send.ts:97-142`, `ledger.ts:327-335`
**Input**: An allocation is approved by autopilot (`approvalMode === 'autopilot'`). The customer turns autopilot off (`status = 'off'`). Before `releaseAutopilotReservations` runs, `runSendQueue` picks up the allocation. Line 97 calls `authoriseSend()`, which does not inspect `conv.state.autopilot`, sets `state: 'authorised'`, increments `day.sends` in `CustomerDayLedger`, and records the send in `InboxLedger`. Lines 118ΓÇô140 then perform fresh document reads, detect `!autopilotEffective`, and execute `counts.skipped++; continue;`.
**Wrong result**: The allocation is abandoned in `state: 'authorised'` without sending. The customer loses one of their 5 daily send slots (`day.sends` is not refunded), the inbox 7-day quota is permanently decremented, and the allocation remains stuck until lease expiry flags it for manual `needsReview`.
**Fix**: Validate `conv.state`, `autopilotEffective`, subscription status, and inbox suppressions before invoking `authoriseSend`, and enforce autopilot validity inside `authoriseSend`'s transaction.

### A3 [critical] Object spread in `send.ts` overrides default reset, corrupting send state and gap calculations
**Where**: `send.ts:84-86`
**Input**: A customer who had send activity on a previous day (`s` exists in `sanad_send_state` with `ymd: '2026-11-23'`, `attemptsToday: 5`, `attempts: 5`) has a new send today (`2026-11-24`).
`tx.set(stateRef, { attempts: 0, lastAttemptAtMs: null, ymd: businessYmd(now()), attemptsToday: 0, ...s, lease: { token, untilMs: now() + 5 * 60_000 } })`.
**Wrong result**: In JavaScript, `...s` placed after the default properties overwrites `ymd: businessYmd(now())` with yesterday's `s.ymd` and `attempts: 0` with `s.attempts`. `s.attempts` is never reset across days and accumulates indefinitely, altering the pseudo-random draw in `sendGapMs(convId, s.attempts, c)`.
**Fix**: Reset daily fields explicitly:
```ts
const isNewDay = !s || s.ymd !== businessYmd(now());
tx.set(stateRef, {
  ...s,
  attempts: isNewDay ? 0 : (s?.attempts ?? 0),
  attemptsToday: isNewDay ? 0 : (s?.attemptsToday ?? 0),
  ymd: businessYmd(now()),
  lease: { token, untilMs: now() + 5 * 60_000 },
});
```

### A4 [critical] Simulator bounce reports suppress inboxes globally across all live customers
**Where**: `bounce.ts:41-53`, `bounce.ts:10`
**Input**: A staff tester reports a bounce in the simulator for a test vacancy/allocation (`scope: 'test'`). `reportBounce` writes to `sanad_suppressed_inboxes/${a.inboxKey}` without checking allocation scope, and calls `releaseSuppressedInbox(db, a.inboxKey)`.
**Wrong result**: `sanad_suppressed_inboxes` is unscoped. The simulator bounce creates a global suppression record that causes `releaseSuppressedInbox` to cancel all live customer reservations sharing that inbox key and causes `send.ts` (line 77) to drop all live sends to that employer.
**Fix**: Prevent test/simulator allocations from creating records in `sanad_suppressed_inboxes`, or scope suppressions by `scope: 'test' | 'live'`.

### A5 [major] Approving a `needs_review` digest item confirms success to the customer but silently abandons sending
**Where**: `store.ts:68-82`, `digest.ts:82`, `send.ts:74`
**Input**: `digest.ts` includes an allocation whose tailored record has status `'needs_review'` (allowed by `digest.ts:82`). The customer replies ┬½1┬╗. `replyToDigest` calls `markApproved()` (which does not check `record.status`), sets `a.approvedAtMs`, and returns `approved: [1]`. However, line 77 in `store.ts` requires `record.status === 'ready'`, so `record.approval` is not written to `sanad_tailored`.
**Wrong result**: The customer receives confirmation that their application was approved. When `runSendQueue` reaches this item, line 74 rejects it because `record.approval` is absent and `record.status !== 'ready'`. The application is never sent and cannot be re-approved.
**Fix**: Exclude `needs_review` allocations from `digest.ts`, or refuse customer approval in `store.ts` and `markApproved` if `record.status !== 'ready'`.

### A6 [major] Summary reply lookup uses the wrong Firestore ID, failing to close turns after summary delivery
**Where**: `store.ts:43`, `summary.ts:48`
**Input**: `summary.ts` writes evening summaries to `sanad_summaries` using the document ID `summaryIdFor(convId, ymd)`. At 19:30, a customer replies ┬½1┬╗. `replyToDigest` checks if the turn is closed via:
`const summary = (await db.doc(`sanad_summaries/${digestIdFor(convId, today)}`).get()).data();`
**Wrong result**: `digestIdFor` (`${convId}_${ymd}`) does not match `summaryIdFor` (`summary_${convId}_${ymd}`). The document read returns undefined, `summary.turnCommittedAtMs` is never evaluated, and `replyToDigest` fails to close the day's digest with `{ kind: 'closed' }`.
**Fix**: Change `store.ts:43` to read `summaryIdFor(convId, today)`.

### A7 [major] Overloaded ┬½1┬╗ in Friday summary causes conflicting consent across survey, kits, and autopilot
**Where**: `summary.ts:80-125`, `autopilot-policy.ts:9`
**Input**: On the final working day of the week, a customer with >=5 approvals receives a summary containing delivered kits (numbered 1..m), weekly check-in questions (`weekly.asked`, numbered 1..n), and `AUTOPILOT_OFFER` (┬½╪º╪¿╪╣╪¬ ┬½1┬╗ ┘ä╪¬╪┤╪║┘è┘ä ╪º┘ä╪¬┘ä┘é╪º╪ª┘è┬╗). The customer replies ┬½1┬╗.
**Wrong result**: The reply ┬½1┬╗ is completely ambiguous. It simultaneously matches confirming employer contact for job #1, approving kit #1, and opting into automated autopilot applications without explicit single-purpose consent.
**Fix**: Change the autopilot acceptance trigger in `AUTOPILOT_OFFER` to an explicit dedicated keyword (e.g. ┬½╪¬┘ü╪╣┘è┘ä ╪º┘ä╪¬┘ä┘é╪º╪ª┘è┬╗) so numerical replies only bind to listed items.

### A8 [major] Autopilot offer delivery timestamp is never recorded, causing repeated daily spam
**Where**: `summary.ts:124-135`, `autopilot-policy.ts:17-19`
**Input**: A customer reaches 5 approvals. `summary.ts` includes `AUTOPILOT_OFFER` in `summary.extras` and `offers: ['autopilot']`. The summary is created and committed to the customer.
**Wrong result**: Neither `summary.ts` nor `autopilotExtras` updates `conv.state.autopilot.offeredAtMs` in `sanad_conversations`. On the next working day, `autopilotOfferEligible()` checks `a?.offeredAtMs == null || nowMs - a.offeredAtMs >= 14 * 86_400_000`. Since `offeredAtMs` remains null, the offer is presented every single day, violating the 14-day re-offer policy.
**Fix**: Atomically update `conv.state.autopilot.offeredAtMs = now()` in `sanad_conversations` when a summary containing the offer is committed.

### A9 [major] `markDigestDelivered` early return prevents setting `digestDeliveredAtMs` on allocation retries
**Where**: `ledger.ts:183-186`, `ledger.ts:177`
**Input**: Digest delivery is recorded. Line 183 checks:
`if (ref && (!digest || digest.status !== 'built' || digest.deliveredAtMs !== undefined)) return;`
If a webhook retry occurs, or if `stageDigestDelivered` previously skipped an allocation, line 183 exits immediately because `digest.deliveredAtMs` is already set.
**Wrong result**: The allocation remains with `digestDeliveredAtMs === null`. Once `ackDeadlineMs` (13:00) arrives, line 249 of `markApproved` refuses any customer or autopilot approval with `'ack_deadline'`, permanently breaking approvals for that allocation.
**Fix**: Do not exit early if `digest.deliveredAtMs !== undefined`; run `stageDigestDelivered` idempotently across all supplied application IDs regardless of whether `ref` already has `deliveredAtMs`.

### A10 [major] `markApproved` ignores public holidays when verifying working hours
**Where**: `ledger.ts:220-222`
**Input**: `runAutopilot` triggers on an official Egyptian public holiday. Line 222 executes:
`!inWorkingHours(opts.atMs, hours)`
without passing a holidays set (`opts` in `markApproved` lacks a `holidays` property).
**Wrong result**: `inWorkingHours` only evaluates day of week and working hours, treating public holidays as regular working days. Autopilot approves applications on holidays, violating the constraint that no proactive sends or approvals occur on holidays.
**Fix**: Add `holidays?: ReadonlySet<string>` to `opts` in `markApproved` and pass it to `inWorkingHours(opts.atMs, hours, opts.holidays)`.

### A11 [minor] `releaseSuppressedInbox` advances cursor on refusal, stranding locked allocations
**Where**: `bounce.ts:13-25`
**Input**: An inbox suppression releases allocations. If an allocation is in `state: 'authorised'`, `releaseAllocation` returns `refused('in_flight_use_review')`. Line 19 still sets `cursor = row.id`, and line 24 updates `releaseCursor: cursor`.
**Wrong result**: The cursor advances past the unreleased row. Subsequent ticks querying `startAfter(suppression.releaseCursor)` will never revisit that allocation.
**Fix**: Only update `cursor` to `row.id` if `releaseAllocation` returned `'updated'` or `'already'`, or rely solely on the `state == 'reserved'` query filter without cursor pagination.

### A12 [minor] `digest.ts` creates empty digest records and invokes funnel turns when all candidates fail
**Where**: `digest.ts:98-112`
**Input**: Allocations exist for a customer, but all of them fail `prepareApplication`. `items` array is empty. Line 106 saves `digest` with `items: []` and line 112 invokes `runFunnelTurn`.
**Wrong result**: An empty digest message turn is sent to the customer on WhatsApp. If the customer attempts to reply with numbers, `digestForTurn` rejects it because `digest.items.length === 0`.
**Fix**: If `digest!.items.length === 0`, set `digest.status = 'skipped'`, record `reason: 'no_valid_items'`, and skip calling `runFunnelTurn`.

### A13 [minor] Misleading audit reason in `autopilot.ts` for pre-approval content changes
**Where**: `autopilot.ts:86-90`
**Input**: Candidate allocation content hash changes between digest build and the 2-hour autopilot tick.
Line 88 updates the allocation: `tx.update(ref, { needsReview: true, reviewReason: 'content_changed_after_approval', updatedAtMs: now() });`
**Wrong result**: The allocation was never approved (`a.approvedAtMs == null`). Logging `content_changed_after_approval` corrupts review reason audit logs and metrics.
**Fix**: Set `reviewReason` to `'content_changed_before_approval'`.

### A14 [minor] Simulator `seed_jobs` fails when `allocConfig.includeTest` is false
**Where**: `sim.ts:34`, `ledger.ts:127`
**Input**: Staff triggers `seed_jobs` in the simulator. `reserveAllocation` checks:
`if (scope === 'test' && !c.includeTest) return refused('test_excluded');`
**Wrong result**: When `includeTest` is false in `sanad_config/alloc`, `reserveAllocation` refuses fixture reservations, rendering the simulator action inoperable for testing.
**Fix**: Allow `simToday: true` on simulator conversations (`conversation?.transport === 'sim'`) to bypass `c.includeTest`.
