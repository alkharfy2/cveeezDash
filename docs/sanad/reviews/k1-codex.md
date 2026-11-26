VERDICT: needs-changes
SAFE TO KEEP DEPLOYED (INERT): no — The installed media-prune cron can delete files still awaiting recovery, independently of Sanad’s dry switches.

## Findings

### K1 [major] Media pruning can delete files the retry cron still needs

**Where**: `deploy/vps/waha-media-prune.sh:22`; `src/app/api/cron/gateway-media-retry/route.ts:41`; `deploy/vps/cveeez-dash.cron:24`

**Input**: Number 99 receives 4,000 media files together; their inline copies fail, leaving `mediaPending=true`. The retry cron processes at most 25 every ten minutes. After 24 hours, some files necessarily remain pending when pruning runs.

**Wrong result**: The script deletes their only cached copies. Subsequent retries cannot recover them. Dry mode does not prevent this deletion.

**Fix**: Exclude files referenced by pending recovery work, or prune only after durable-copy completion. Age alone cannot establish that a file is disposable.

### K2 [major] Gmail performs asynchronous work after the final kill check

**Where**: `src/lib/sanad/daily/send.ts:210`; `src/lib/sanad/gmail/sender.ts:97`

**Input**: A live application passes `blocked()`. While the sender awaits its token read or attempt-document creation, slot B commits a global or customer kill. The awaited operation then finishes.

**Wrong result**: The sender calls Gmail at line 109 without another kill check. The email leaves after the kill has committed. Staff smoke sends share this sender and likewise lack a final transport guard.

**Fix**: Give the Gmail boundary a final authorization callback, invoked after token acquisition and attempt persistence, immediately before HTTP dispatch. Exercise kills during those awaited operations.

### K3 [major] A late kill permanently releases an approved email

**Where**: `src/lib/sanad/daily/send.ts:213`; `src/lib/sanad/alloc/ledger.ts:410`

**Input**: An approved email passes preflight and `authoriseSend`. Before the final `blocked()` read, an admin kills the customer or enables the global kill.

**Wrong result**: The queue calls `completeSend(...failed_definite)`, which releases the allocation as `send_failed`. Lifting the kill cannot resume it. This contradicts decision #68’s requirement that approved emails wait.

**Fix**: Add a fenced transition for authorization cancelled before transport. Preserve the approval and resumable allocation, and reconcile counters safely. The existing kill test flips during preparation, before this failure window.

### K4 [major] A short customer kill can leave a WhatsApp backlog deliverable

**Where**: `src/lib/sanad/funnel/store.ts:189`; `src/lib/sanad/gateway/dispatch.ts:199`

**Input**: Kill a customer; process an inbound message while killed, creating its queued reply; lift the kill before the next dispatcher invocation.

**Wrong result**: Dispatch reads only the current `killed=false` value and sends the reply queued during the kill. No enqueue-time check or kill-history fence identifies it as cancelled work.

**Fix**: Cancel existing queued work when killing, and prevent replies created during the kill from becoming deliverable. Preserve enough kill-generation information to reject entries after a lift.

### K5 [major] Unapproved applications exhaust the first-three review requirement

**Where**: `src/lib/sanad/cv/application.ts:327`; `src/lib/__tests__/sanad-emu-cv-application.test.ts:46`

**Input**: Reviewers approve three prepared applications that the customer never approves. Those allocations subsequently expire or are declined. Prepare a fourth application outside the deterministic sample, and let the customer approve that application first.

**Wrong result**: The three historical `ready` records satisfy the count. The customer’s first approved application can therefore go without human review. Released allocations and subject ownership are not considered.

**Fix**: Assign and persist first-three membership from customer-approved applications transactionally. Do not infer it from tailored-record readiness. Replace the test’s readiness-only dummy records with actual approval histories.

### K6 [major] Global kill prevents erasure from revoking Gmail

**Where**: `src/lib/sanad/gateway/worker.ts:30`; `src/lib/sanad/funnel/runner.ts:107`; `src/lib/gateway/save.ts:347`

**Input**: A customer has a connected Gmail grant. Enable the global kill, allow runtime caches to reflect it, then receive that customer’s erasure command.

**Wrong result**: The webhook records the command and revokes file access, but the worker returns before processing erasure. Gmail remains connected, and no funnel purge request is scheduled. Leaving the kill enabled can postpone both indefinitely.

**Fix**: Process STOP and erasure controls while globally killed, with outbound delivery disabled. Gmail revocation and purge scheduling must not depend on enabling ordinary processing.

### K7 [major] Queued kits bypass allocation revocation

**Where**: `src/lib/sanad/gateway/dispatch.ts:203`; `src/lib/sanad/funnel/engine.ts:500`

**Input**: Build and queue an approved kit summary, then release that kit through the allocation admin API before dispatch. Resume the wet dispatcher path while the customer and file remain active.

**Wrong result**: Dispatch checks the file and summary but never checks the kit’s allocation, current approval or deadline. It can deliver the released kit; acknowledgement-time ledger rejection happens after delivery. Its cover-text entry also lacks `kitApplicationId`.

**Fix**: Bind both PDF and cover entries to the application and content hash. Revalidate the reservation, approval and deadline before transport, rather than relying on the delivery acknowledgement.

### K8 [major] Waitlist deletion can remove a newer entry

**Where**: `src/lib/sanad/funnel/purge.ts:162`; `src/lib/sanad/plans/store.ts:34`

**Input**: After erasure and a fresh start, purge reads an old, removed waitlist row whose `atMs` predates the request. Before its deletion commits, staff re-add the customer, replacing that row with a new waiting entry dated after the request.

**Wrong result**: The unconditional deletion removes the new entry. The conversation lease does not serialize waitlist writes.

**Fix**: Read, compare the request cutoff, and delete inside one transaction, or use the read snapshot’s update-time precondition.

### K9 [minor] Unknown review-config fields silently change safety settings

**Where**: `src/lib/sanad/review/config.ts:15`; `src/app/api/sanad/review/route.ts:68`

**Input**: With `samplePct=100` currently stored, an admin submits `{"action":"config","reviewerUids":["m1"],"samplePercent":100}`, where `m1` is an existing reviewer.

**Wrong result**: The unknown field is stripped, the missing `samplePct` defaults to 5, and the replacement config is saved successfully. A misspelled request silently reduces review coverage.

**Fix**: Use a strict write schema. Require complete replacement fields, or explicitly validate and merge partial updates with the current config.

### K10 [minor] Action parsers accept malformed fields and extra keys

**Where**: `src/app/api/sanad/safety/route.ts:33`; `src/app/api/sanad/review/route.ts:53`; `src/app/api/sanad/metrics/route.ts:12`

**Input**:

- Submit `{"action":"runtime","key":"killed","value":true,"confirm":[]}` as an admin.
- For a valid pending application `A` at hash `H`, submit `{"action":"decide","applicationId":"A","contentHash":"H","verdict":"approved","reason":"not_an_enum","unexpected":true}` as its reviewer.
- Request `/api/sanad/metrics?scope=production`.

**Wrong result**: These requests are accepted: malformed confirmation is ignored, invalid review fields are discarded, and an unknown metrics scope silently selects live data.

**Fix**: Validate each action with a strict discriminated schema, including optional fields. Validate an explicitly supplied metrics scope against `live|test`.

### K11 [minor] Live funnel metrics include simulator activity

**Where**: `src/lib/sanad/metrics/view.ts:88`; `src/lib/sanad/funnel/report.ts:61`

**Input**: Create a simulator conversation that emits funnel events during the last seven days, with no corresponding live customer activity. Open live metrics, then test metrics.

**Wrong result**: Both views include those same events in O7. The event loader performs no scope filtering, and the page does not label O7 as shared.

**Fix**: Apply a reliable live/test classification to funnel events, including unpaid conversations, before aggregation.

### K12 [minor] Review approval ignores an already-recorded STOP

**Where**: `src/lib/sanad/review/decide.ts:41`; `src/lib/gateway/save.ts:344`

**Input**: A pending application belongs to an active gateway customer. The webhook saves STOP and sets `optedOut` and `stopInboundAtMs`; before the worker updates funnel state, a reviewer approves the application.

**Wrong result**: Approval succeeds because the decision transaction checks only funnel STOP state. It ignores the gateway’s already-committed control barrier.

**Fix**: Read the gateway control state in the decision transaction and reject STOPped or erasure-requested customers immediately.

### K13 [minor] Acceptance evidence can match unrelated source text

**Where**: `src/lib/__tests__/sanad-acceptance.test.ts:27`; `src/lib/__tests__/sanad-acceptance.test.ts:35`

**Input**: Set an evidence row’s case to backticked `import`, retaining an existing test filename. Separately, replace S5’s coded row with a second permitted manual row.

**Wrong result**: The first passes because `import` occurs in the source, without identifying any proving case. The second passes because two manual rows satisfy the numeric “coded row” check.

**Fix**: Match registered scenario names or explicit assertion-backed evidence identifiers. Count coded and manual evidence separately and require actual coded evidence for S5 and S8.

### K14 [minor] Builder kill snapshots do not fence later mutations

**Where**: `src/lib/sanad/alloc/snapshot.ts:52`; `src/lib/sanad/alloc/ledger.ts:165`; `src/lib/sanad/daily/autopilot.ts:108`

**Input**: Load an allocation snapshot while a customer is alive, then kill them before reservation commits. Alternatively, kill an autopilot customer during preparation after the page’s customer-kill read.

**Wrong result**: Reservation or autopilot approval still commits while the customer is killed. These mutation transactions do not read the customer kill; autopilot’s later check refreshes only global runtime.

**Fix**: Check customer kill inside the reservation and autopilot-approval transactions so a concurrent kill invalidates the mutation.