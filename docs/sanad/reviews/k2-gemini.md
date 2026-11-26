Here is the correctness review of the Phase K task K-T2 implementation against the specification and requirements.

---

### Critical Defects

#### 1. Reviewer approval does not replace prior customer/autopilot approval, causing approved items to revert to `needs_review` on re-preparation
- **File & Line**: [decide.ts](file:///src/lib/sanad/review/decide.ts#L48-L49)
  ```ts
  if (input.verdict === 'approved') {
    tx.update(ref, { status: 'ready', review, updatedAtMs: input.nowMs,
      approval: record.approval ?? { contentHash: record.contentHash, atMs: input.nowMs, by: 'reviewer' } });
  ```
- **Why it is wrong**: Specification Rule 2 mandates: *"Approve binds to the exact `contentHash` the reviewer saw: the record becomes `ready` with `approval.by = 'reviewer'`. That approval must survive a re-preparation that produces byte-identical content"*. 
  Because of the nullish coalescing operator `record.approval ?? ...`, if `record.approval` was already set (e.g. `approval.by = 'customer'` or `'autopilot'` preserved across preparation in `application.ts#L332`), `approval` is **not** updated to `by: 'reviewer'`—it retains `by: 'customer'`.
  When this record is subsequently re-prepared (e.g., during the 19:00 evening summary or customer update), `application.ts#L326` checks:
  ```ts
  const reviewed = priorApproval?.by === 'reviewer' && priorApproval.contentHash === final.contentHash;
  if (final.status === 'ready' && final.reviewReasons.length && !reviewed) final.status = 'needs_review';
  ```
  Since `priorApproval.by` is `'customer'` (not `'reviewer'`), `reviewed` evaluates to `false`. The application flips back to `status: 'needs_review'`, dropping out of `ready` and preventing evening kit delivery or email queuing despite the reviewer's approval.
- **Trigger**: Any customer-approved application held for review (e.g., sample or first-three where customer approved via digest «1» and `record.approval` had matching hash). The reviewer approves, but `approval.by` remains `'customer'`. On re-preparation during evening kit delivery, it reverts to `needs_review`.

---

#### 2. Re-preparation race wipes out reviewer approval or reviewer rejection
- **File & Line**: [cv/application.ts](file:///src/lib/sanad/cv/application.ts#L108-L113) & [cv/application.ts](file:///src/lib/sanad/cv/application.ts#L326-L332)
  ```ts
  // application.ts reads existing record outside a transaction at function start
  const ref = target(db, alloc.applicationId);
  ...
  // async LLM / PDF rendering / tailoring runs across seconds
  ...
  const reviewed = priorApproval?.by === 'reviewer' && priorApproval.contentHash === final.contentHash;
  if (final.status === 'ready' && final.reviewReasons.length && !reviewed) final.status = 'needs_review';
  final.approval = ['ready', 'needs_review'].includes(final.status)
  ```
- **Why it is wrong**: `prepareApplication` reads `priorApproval` at the start of its multi-second execution. When a reviewer approves via `decideReview` in Firestore transaction $T_1$, `status` is set to `'ready'` and `approval.by = 'reviewer'`. When `prepareApplication` finishes at $T_2$ and writes `final` without a transaction or precondition check:
  1. If identical bytes were produced: `prepareApplication`'s cached `priorApproval` was `null` (or pre-review). It evaluates `reviewed = false`, sets `status = 'needs_review'`, `approval = null`, and overwrites the document—erasing the reviewer's approval.
  2. If the reviewer rejected at $T_1$: `status` was set to `'blocked'` with `review_rejected`. `prepareApplication` overwrites the document back to `needs_review`, restoring a rejected record into the review queue.
- **Trigger**: A reviewer submits an approval or rejection for an application while `prepareApplication` is actively executing for that same `allocId` (e.g. background batch tailoring, summary re-preparation, or profile update).

---

### Major Defects

#### 3. Held kits rejected on Day 2 are omitted from the summary rejection count
- **File & Line**: [daily/summary.ts](file:///src/lib/sanad/daily/summary.ts#L160-L161)
  ```ts
  const rejected = allocations.filter(a => a.state === 'released' && a.releaseReason === 'review_rejected').length;
  if (rejected) summary.rejected = rejected;
  ```
- **Why it is wrong**: Specification Rule 5 states: *"The summary also counts today's approved emails still under review and today's review rejections."*
  `allocations` is defined at [summary.ts#L97](file:///src/lib/sanad/daily/summary.ts#L97) as only matching today's digest: `where('digestYmd', '==', ymd)`. Allocations held from an earlier day are fetched into `heldRows` ([summary.ts#L90](file:///src/lib/sanad/daily/summary.ts#L90)) and filtered into `held` ([summary.ts#L98](file:///src/lib/sanad/daily/summary.ts#L98)).
  When a kit from Day 1 was held for Day 2 (`kitHeldForYmd = Day 2`) and is rejected by a reviewer on Day 2, its allocation has `state: 'released'`, `releaseReason: 'review_rejected'`, but its `digestYmd` is Day 1. It is present in `heldRows`, but line 160 filters only `allocations`. Consequently, `summary.rejected` is `0` (or omits the held kit rejection), and the daily summary fails to report the rejection to the customer.
- **Trigger**: A customer has a kit held from yesterday's summary. Today, a reviewer rejects it before 19:00. Today's 19:00 summary runs: `rejected` evaluates to `0`, failing to report the rejection to the customer.

---

#### 4. Unhandled crash in `decideReview` when `record.subjectId` is empty
- **File & Line**: [review/decide.ts](file:///src/lib/sanad/review/decide.ts#L38)
  ```ts
  const [alloc, conv, subject] = await tx.getAll(db.doc(`sanad_allocations/${record.allocId}`),
    db.doc(`sanad_conversations/${record.convId}`), db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(record.subjectId));
  ```
- **Why it is wrong**: In Firestore Admin SDK, calling `collection.doc(path)` where `path` is an empty string `""` throws a runtime `FirebaseError: Value for argument "documentPath" is not a valid resource path. Path must be a non-empty string.`
  In `application.ts#L117`, `subjectId` defaults to empty string if not present on conversation (`conv?.subjectId ?? ''`). In `queue.ts#L22`, the author guarded against this via `r.subjectId || '-'`, but in `decide.ts#L38`, `record.subjectId` is passed directly. If `subjectId` is empty, `decideReview` throws an unhandled exception and crashes with a 500 error instead of returning `{ ok: false, error: 'not_reviewable' }`.
- **Trigger**: Any application where `record.subjectId` is empty or unpopulated when the reviewer submits a decision.

---

### Minor Defects & Test Discrepancies

#### 5. Unit test claims to test re-preparation byte mismatch, but never tests different bytes
- **File & Line**: [sanad-emu-cv-application.test.ts](file:///src/lib/__tests__/sanad-emu-cv-application.test.ts#L150-L164)
  ```ts
  // K3 sample: deterministic by application id, on top of the first three; a reviewer's approval of the same bytes
  // survives a re-preparation, while different bytes need a new review.
  ...
  await conversationRef(db, 'sampled').update({ 'state.onboarding.answers.salaryFloorEgp': 111111 });
  const reprepared = await prepare('sampled');
  ...
  assert.equal(reprepared.contentHash, sampled.contentHash); assert.equal(reprepared.status, 'ready');
  assert.equal(reprepared.approval?.by, 'reviewer');
  ```
- **Why it is wrong**: The test comment specifically claims: *"while different bytes need a new review"*. However, changing `salaryFloorEgp` produces the exact same `contentHash` (`assert.equal(reprepared.contentHash, sampled.contentHash)`), and the test immediately ends without ever generating or asserting an application with changed bytes. It does not verify that different bytes invalidate approval or trigger a new review.

---

#### 6. Unit test claims to verify held kit is held "once only", but tests an already-approved kit
- **File & Line**: [sanad-emu-review.test.ts](file:///src/lib/__tests__/sanad-emu-review.test.ts#L89-L94)
  ```ts
  assert.deepEqual(await decide(f, x, 'approved'), { ok: true, status: 'approved' });
  await f.summaries(cairoAt('2026-11-24', '19:00'));
  const day2 = (await f.db.doc(`sanad_summaries/${summaryIdFor(x.convId, '2026-11-24')}`).get()).data() as Summary;
  assert.equal(day2.kits.length, 1); assert.equal(day2.kits[0].applicationId, x.a.applicationId);
  assert.equal((await f.allocation(x.a.allocId)).kitHeldForYmd, '2026-11-24', 'held once only');
  ```
- **Why it is wrong**: The assertion `'held once only'` does not test the "held once only" extension logic. The kit was approved (`status: 'ready'`) prior to running Day 2 summaries. An approved kit enters `summary.kits` and bypasses the `status === 'needs_review'` hold block ([summary.ts#L134](file:///src/lib/sanad/daily/summary.ts#L134)). The test never verifies what happens to a kit that remains unapproved / `needs_review` on Day 2 (i.e. that `kitHeldForYmd` is not extended a second time to Day 3).
