1. **Major — Kit delivery bypasses current eligibility.** [ledger.ts:312](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/ledger.ts:312)  
   Reserve a kit, then end the subscription or process STOP/erasure. `deliverKit` still consumes it and can increment guarantee progress; it also ignores scope changes and source invalidation. **Fix:** transactionally recheck entitlement, conversation state, scope, source eligibility and canonical capacity before delivery.

2. **Major — Merged reservations can exceed the employer cap.** [ledger.ts:243](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/ledger.ts:243)  
   Employer A has three early reservations; employer B has one later consumed send. After merging, A’s reservations occupy positions 0–2, so all three authorise: four customers have applied within 30 days. **Fix:** count authorised/consumed/delivered entries before admitting reservations, then deterministically release excess reservations. Apply the same rule to kits.

3. **Major — Employer merges bypass the reapply exclusion during concurrent sends.** [ledger.ts:245](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/ledger.ts:245)  
   One customer reserves the same role under two employers that subsequently merge. Both allocations can authorise before either completes because dispatch checks `lastAtMs` but ignores the merged `activeAllocIds`. **Fix:** reconcile competing active allocations for each canonical customer/employer/role and admit at most one at dispatch.

4. **Major — The 30-day backstop expires from reservation time.** [ledger.ts:107](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/ledger.ts:107)  
   Three reservations made on November 23 at 10:00 are sent at 16:00. On December 23 at 12:00, pruning removes all three and admits another customer, although all sends remain within 30 days. **Fix:** retain authorisation/delivery timestamps for rolling usage, separately from reservation ordering.

5. **Major — Expired vacancies remain sendable.** [ledger.ts:237](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/ledger.ts:237)  
   An acknowledged, approved reservation waits on an inbox cap until its posting exceeds ten days. `readSource` trusts stored dispositions and `authoriseSend` still authorises it without recomputing age. **Fix:** check current freshness transactionally at dispatch and release expired items.

6. **Major — Reservation eligibility is decided from unvalidated snapshot facts.** [ledger.ts:139](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/ledger.ts:139)  
   A four-year candidate ranks successfully; intake raises the requirement to twenty years before reservation. The transaction reads the changed vacancy but trusts the old score and eligibility. Posting changes after approval likewise need not invalidate sending. **Fix:** validate the matching profile, vacancy and source versions inside reservation; rerank changed inputs and invalidate approvals when their source version changes.

7. **Major — Versioned reoffers accept callbacks from previous versions.** [ledger.ts:185](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/ledger.ts:185)  
   Version 1 times out and is reoffered as version 2 under the same `allocId`. A delayed version-1 approval can approve version 2; an old kit delivery acknowledgement can consume it. These operations accept no expected application version. **Fix:** require and transactionally compare `applicationId`/version for acknowledgements, approvals, kit delivery and submission reports.

8. **Major — Deadline enforcement depends on the sweeper winning.** [ledger.ts:181](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/ledger.ts:181)  
   At 13:01 an unacknowledged reservation is already due for `ack_timeout`. Before the next sweep, a late `markDigestDelivered` clears that condition; approval and authorisation then succeed. **Fix:** enforce expiry within each transition using the current transaction time; late acknowledgements must not revive expired holds.

9. **Major — Delayed send resolution credits the wrong guarantee period.** [ledger.ts:273](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/ledger.ts:273)  
   A send succeeds before renewal but becomes ambiguous locally. Resolving it as sent after renewal passes the review timestamp to `planGuaranteeProgress`, leaving the original period uncredited and incrementing the renewal. **Fix:** persist the send’s guarantee-period identity and actual event time, and use them during completion/review.

10. **Major — Inbox-only identities remain allocatable.** [snapshot.ts:109](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/snapshot.ts:109)  
    An unnamed Telegram posting’s provisional employer can contain only an agency apply domain. Resolution succeeds merely because that employer document exists, allowing allocation independently of the named employer’s posting and ledger. The §9 cross-source identity limit therefore remains open, allowing duplicate capacity and reapplications. **Fix:** require verified hiring-employer resolution for inbox-only records before allocation.

11. **Major — Ranking omits known canonical employer aliases.** [snapshot.ts:66](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/snapshot.ts:66)  
    A vacancy names an employer in English while the customer excludes its known Arabic alias. Ranking uses vacancy names alone; canonical employer resolution happens afterwards without adding its aliases, so the excluded/current employer can receive an allocation. **Fix:** resolve and hydrate canonical employer names before matching, and validate that identity at reservation.

12. **Major — A replaced run fence does not fence reservation writes.** [run.ts:107](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/run.ts:107)  
    Run A checks its lease, pauses, and resumes after run B takes over. A still commits reservations because the fence check occurs outside their transactions and `runId` is only metadata; it reports `lost_lease` afterwards. **Fix:** read and validate the run owner, fence and expiry inside every reservation transaction.

13. **Major — Lowering `perVacancy` does not constrain dispatch.** [ledger.ts:225](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/ledger.ts:225)  
    Reserve three customers, then save `perVacancy: 1` while leaving the employer cap at three. All three still authorise because dispatch never checks vacancy capacity; existing excess holds also remain. **Fix:** reconcile excess reservations when lowering caps and enforce vacancy admission at both email authorisation and kit delivery.

14. **Minor — Valid configuration can make cron allocation impossible.** [config.ts:21](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/config.ts:21)  
    `runAtLocal: '12:45'` with `ackDeadlineLocal: '13:00'` validates, but cron only runs before 12:30, so no tick can satisfy the configured window. **Fix:** validate `runAtLocal` against the same thirty-minute cutoff used by cron and digest scheduling.

The two pure allocation suites passed. Targeted in-memory reproductions confirmed the failure paths; no emulator or file edits were used. No read-after-write transaction violation was found. Route guards look correct: disabled cron performs zero Firestore reads when runtime is off, or at most the runtime/config reads when allocation alone is disabled.

**Verdict: Phase H is not ready for sign-off; canonical capacity, eligibility, fencing and guarantee attribution need correction.**