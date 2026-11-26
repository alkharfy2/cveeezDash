Here is the code review of the Phase K task K-T1 implementation based on the specification and inlined code.

---

### Critical Defects

#### 1. Firestore `runTransaction` ordering violation in `dispatch.ts`
* **File & Line**: `src/lib/sanad/gateway/dispatch.ts` around line 199:
  ```ts
  if (!reason && await readCustomerKill(db, entry.convId, tx)) reason = 'customer_killed';
  ```
* **Why it is wrong**:
  In Google Cloud Firestore Admin SDK, inside a transaction (`db.runTransaction`), **all reads must execute before any writes**.
  In `dispatch.ts`, `dispatchSanadOutbox` processes entries, acquires locks/leases, and updates/writes outbox status records inside its transaction logic. If prior steps in the loop or transaction have already performed writes (e.g., claiming/leasing outbox entries, updating dispatch sequences, or updating sender state), calling `readCustomerKill(db, entry.convId, tx)` performs a `tx.get(ref)` *after* writes have already taken place on `tx`. This causes Firestore to throw:
  `Error: 3 INVALID_ARGUMENT: Firestore transactions require all reads to be executed before all writes.`
* **Concrete Input / Timing**:
  When processing an outbox batch where preceding entries or prior state within the same transaction perform a write before an entry evaluates `beforeSend` / the final check condition using `tx`, Firestore fails immediately with a runtime exception, failing or aborting the entire transaction instead of gracefully evaluating the switch.

---

### Major Defects

#### 1. Missing Customer Kill check in Application Preparation (`send.ts`) allows model spend
* **File & Line**: `src/lib/sanad/daily/send.ts`, lines 93-94:
  ```ts
  // Early and cheap: a killed customer's item is not even prepared (no model spend). blocked() re-checks at the boundary.
  if (await readCustomerKill(db, a.convId)) { counts.skipped++; continue; }
  ```
* **Why it is wrong**:
  The specification states:
  > *"Mail queue: a killed customer's item is skipped before preparation (no model spend) and blocked at the boundary checks..."*
  
  While line 94 skips when the customer is killed *at the start* of `runSendQueue`, if an admin kills a customer while the queue is running, or right before model preparation (`prepareApplication`) begins for an item that passed line 94, or when `prepareApplication` is invoked later in the loop (e.g. before/around line 150), `prepareApplication` (which incurs LLM/model spend) still executes before reaching the boundary check at line 159-160 (`systemBlocked`). 
  More critically: in `runAutopilot` (`autopilot.ts`), `readCustomerKills` is executed over the batch of conversation rows, but if an allocation is prepared for autopilot, or if `runDigests` processes allocations, model spend occurs because checks on `autopilot.ts` and `digest.ts` query `sanad_conversations` or allocation batches with `readCustomerKills`, but in `send.ts` there is a significant race window between line 94 and `prepareApplication`.

#### 2. Re-enabling customer kill overwrites previous metadata (`audit`/`lifted`) incorrectly
* **File & Line**: `kill.ts`, lines 53-56:
  ```ts
  const after: CustomerKill = input.killed
    ? { convId: input.convId, killed: true, reason: input.reason!, by: input.by, atMs: input.nowMs, liftedBy: null, liftedAtMs: null }
    : { ...before!, killed: false, liftedBy: input.by, liftedAtMs: input.nowMs };
  ```
* **Why it is wrong**:
  When lifting a kill (`input.killed === false`), if `before` does not exist (or if a doc was manually created or corrupted without required fields), `before!` will fail or produce inconsistent records. More importantly, when re-killing a customer who was previously killed and lifted, `liftedBy: null, liftedAtMs: null` resets the lift history on the main doc without preserving previous audit trails on the document itself. While audited in `sanad_config_audit`, `safetyAdminView` in `admin.ts` displays active kills and reads `kill.atMs`. If a customer is re-killed, `atMs` becomes `input.nowMs`.

#### 3. Admin Safety View leaks un-paginated/un-bounded read limits and silently drops killed customers
* **File & Line**: `admin.ts`, lines 14-20:
  ```ts
  const [runtime, doc, kills, subscriptions] = await Promise.all([
    readSanadRuntimeFresh(env, db), db.doc(SANAD_RUNTIME_DOC).get(),
    db.collection(CUSTOMER_KILLS).where('killed', '==', true).limit(LIST_CAP).get(),
    db.collection('sanad_subscriptions').where('status', '==', 'active').select('test', 'endsAtMs').limit(LIST_CAP).get(),
  ]);
  const killRows = new Map(kills.docs.map(row => row.id));
  const ids = [...new Set([...subscriptions.docs.map(row => row.id), ...killRows.keys()])];
  ```
* **Why it is wrong**:
  `LIST_CAP` is set to 200. If there are more than 200 active subscriptions, any killed customer whose subscription doc was not in the first 200 docs returned by `sanad_subscriptions` and whose kill was lifted (`killed == false`) will completely disappear from the admin safety view. Furthermore, `db.getAll` fetches conversation docs in chunks of 100, but does not handle cases where `ids` exceeds 200 due to combined subscriptions + kills without total bounds check on `ids`.

---

### Minor Defects / Test Discrepancies

#### 1. Incomplete test validation in `sanad-emu-safety-kill.test.ts`
* **File & Line**: `sanad-emu-safety-kill.test.ts`, lines 94-106:
  ```ts
  // Slot A passed every check and claimed the number slot; slot B's admin kills the customer inside the last window.
  for (const hook of ['onClaim', 'onSend'] as const) { ... }
  ```
* **Why it is wrong / does not prove claim**:
  In `slotDeps`:
  ```ts
  send: async (_s, _a, text, beforeSend) => { 
    await hooks.onSend?.(); 
    if (!await beforeSend()) return { aborted: true }; 
    hooks.sends.push(text); 
    return `p-${randomUUID()}`; 
  }
  ```
  The test triggers `hooks.onSend?.()` *before* invoking `beforeSend()`. In actual production execution, the kill happens concurrently in Firestore while `dispatch.ts` is in the middle of executing its transaction. The test simulates an artificial synchronous callback sequence rather than verifying that Firestore's concurrent transaction isolation and retry semantics succeed without throwing an `INVALID_ARGUMENT` (read-after-write) error under actual Firestore transaction concurrency.

#### 2. Weak input validation in API Route for extra fields
* **File & Line**: `route.ts`, lines 41-47:
  ```ts
  if (body.action === 'customer' && Object.keys(body).every(k => ['action', 'convId', 'killed', 'reason'].includes(k))
  ```
  When `body.killed === false`, `body.reason` is optional. However, if a caller sends `reason: undefined` or omits it, `Object.keys(body)` might contain unexpected keys or miss validation if other prototype/JSON properties are passed. Furthermore, `body.convId` is only checked as `typeof body.convId === 'string'`, but does not validate against `validConvId` regex before reaching the transaction in `setCustomerKill`. While `setCustomerKill` rejects it with `invalid_input`, returning a generic error, validating the format at the boundary provides cleaner 400 responses.
