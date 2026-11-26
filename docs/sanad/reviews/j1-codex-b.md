VERDICT: needs-changes

## Findings

### B1 [major] Replies to older WhatsApp messages approve today’s jobs

**Where:** `src/lib/sanad/funnel/types.ts:67`, `src/lib/sanad/gateway/worker.ts:133`, `src/lib/sanad/daily/store.ts:47`

**Input:** Today at 09:10, after today’s digest commits, use WhatsApp Reply on **yesterday’s digest** and send `1`. The two digests have different job 1s.

**Wrong result:** The quoted-message identity never reaches the funnel. Today’s timestamp passes validation, so today’s job 1 is approved instead of asking for clarification.

**Fix:** Carry the quoted provider message ID through ingestion and resolve it to its digest/summary. Reject selection replies quoting a different list.

### B2 [major] Negative emoji becomes affirmative approval

**Where:** `src/lib/sanad/funnel/grammar.ts:78`, `src/lib/sanad/funnel/engine.ts:720`

**Input:** With an open digest containing item 1, send `1 👎`.

**Wrong result:** The parser removes the negative emoji, returns selection `[1]`, and approves the application. The same stripping also affects outcome reporting.

**Fix:** Reject or clarify negative emoji responses. Replace unrestricted pictographic stripping with explicitly supported suffixes.

### B3 [major] Punctuation prevents an explicit autopilot withdrawal

**Where:** `src/lib/sanad/funnel/grammar.ts:23`, `src/lib/sanad/daily/replies.ts:33`

**Input:** With autopilot enabled and an automatic application awaiting dispatch, send `وقّف التلقائي.`

**Wrong result:** `normalizeText` retains the period, so `autopilotStop` returns false. The message receives the ordinary active acknowledgement; autopilot remains on and its applications remain eligible for sending.

**Fix:** Apply bounded trailing-punctuation normalization to autopilot commands, as already done for Gmail commands.

### B4 [major] Queued kits bypass current allocation eligibility

**Where:** `src/lib/sanad/gateway/dispatch.ts:203`, `src/lib/sanad/gateway/dispatch.ts:345`

**Input:** Build a summary containing an approved kit. Before dispatch, release its allocation through the admin action with reason `admin`. Dispatch using the wet fake transport.

**Wrong result:** Dispatch checks the file and conversation but never checks the kit allocation or tailored approval. It sends the cancelled kit. The subsequent delivered ack reaches `deliverKit`, which refuses it because the allocation is already released—after the bytes have arrived.

**Fix:** Revalidate the application version, allocation, approved content and eligibility immediately before kit transport. Preserve capacity until delivery is resolved.

### B5 [major] Status tokens remain usable after the webhook accepts STOP

**Where:** `src/lib/sanad/daily/status-page.ts:72`, `src/lib/gateway/save.ts:344`

**Input:** Issue a status link, then send `STOP`. Load the link after the webhook commits `gateway_conversations.sanad.stopInboundAtMs`, while the funnel worker is busy or delayed.

**Wrong result:** The loader checks only the funnel’s STOP fields. It continues returning customer data until the worker processes STOP. The “immediate STOP” test at `sanad-emu-daily-status.test.ts:121` waits for the complete funnel turn, hiding this gap.

**Fix:** Check the linked gateway conversation’s STOP/opt-out barriers in the status-page transaction.

### B6 [major] Midnight sweeping can permanently lose an acknowledged kit

**Where:** `src/lib/sanad/daily/summary-delivery.ts:29`, `src/lib/sanad/alloc/decisions.ts:34`, `src/lib/sanad/alloc/ledger.ts:536`

**Input:** A kit receives a delivered ack at 23:59:59 Cairo. Commit `kitDeliveryPending`, then crash before `applyKitDelivery`. After midnight, run the allocation sweeper before delivery recovery.

**Wrong result:** The sweeper releases the allocation as `kit_undelivered`. Recovery receives `not_reserved_kit` and clears the pending marker permanently. The delivered kit loses its delivery and guarantee accounting and can become reofferable.

**Fix:** Make the durable delivery proof prevent sweeping, or apply that proof atomically with allocation consumption. Add recovery coverage with sweeping between ack persistence and retry.

### B7 [major] PDF delivery alone counts an incomplete kit as delivered

**Where:** `src/lib/sanad/funnel/engine.ts:500`, `src/lib/sanad/daily/summary-delivery.ts:21`

**Input:** Deliver and acknowledge the kit PDF, then fail the following WhatsApp message containing its cover text and application URL.

**Wrong result:** Only the document carries `kitApplicationId`. Its ack consumes the allocation and advances the guarantee although the customer never receives the application link.

**Fix:** Track delivery of every required kit component, or place the required instructions/link in the acknowledged document message. Consume only when the complete kit has delivery evidence.

### B8 [major] Kit-submission replies have no handler

**Where:** `src/lib/sanad/funnel/engine.ts:702`, `src/lib/sanad/daily/replies.ts:104`, `src/lib/sanad/alloc/ledger.ts:483`

**Input:** After receiving kit 1, send `قدّمت 1`.

**Wrong result:** Neither daily parser recognizes the submission. The engine falls through to its generic acknowledgement, and `allocation.submission` remains unset. `reportKitSubmission` has no customer-message caller.

**Fix:** Add submission grammar and bind its number to the delivered kit’s immutable application ID before calling `reportKitSubmission` idempotently.

### B9 [minor] Thursday’s newly delivered kits never enter an outcome list

**Where:** `src/lib/sanad/daily/summary.ts:98`, `src/lib/sanad/daily/summary.ts:169`

**Input:** Thursday has one approved, previously undelivered kit and no earlier sends or delivered kits. Build the 19:00 summary, then deliver the kit.

**Wrong result:** The immutable weekly list is built from kits already delivered before summary construction. Its `asked` list is empty, so no outcome question appears. Next week’s report excludes that Thursday delivery by date.

**Fix:** Provide a stable outcome reference for kits delivered with the weekly summary and support reporting against it.

### B10 [minor] A newer summary without sends blocks bounce clarification

**Where:** `src/lib/sanad/daily/replies.ts:61`, `src/lib/sanad/daily/replies.ts:81`

**Input:** Send two emails Monday. Deliver Tuesday’s summary containing only review/held information, with `sent: []`. Tuesday at 20:00, receive `الإيميل رجع`.

**Wrong result:** Both recent emails are found, but clarification requires the latest summary to have a nonempty `sent` list. The response incorrectly says no email can be found, and neither inbox can be selected for suppression.

**Fix:** Build clarification from eligible recent sends, or select a delivered summary containing the relevant sends.

### B11 [minor] Numeric digest replies retain invisible Arabic direction marks

**Where:** `src/lib/sanad/funnel/grammar.ts:77`

**Input:** During the open digest, send `"\u0661\u200F"`: Arabic-Indic digit 1 followed by RIGHT-TO-LEFT MARK.

**Wrong result:** Digit conversion produces `1\u200F`, which fails the numeric regex. The approval is missed, although shared normalization already removes this WhatsApp copy/paste character.

**Fix:** Apply shared invisible-character normalization before parsing numeric selections, while preserving meaningful punctuation and emoji.

### B12 [minor] Dry proactive turns consume the live customer allowance

**Where:** `src/lib/sanad/gateway/dispatch.ts:90`, `src/lib/sanad/gateway/dispatch.ts:96`, `src/lib/sanad/gateway/dispatch.ts:285`

**Input:** Dispatch a dry digest and dry summary for customer C on one Cairo day, then dispatch a distinct wet proactive entry for C using the fake transport.

**Wrong result:** Both dry turns increment the same `sanad_outbox_daily` counter used by wet dispatch. The wet entry is cancelled with `customer_daily_cap` despite zero actual proactive deliveries.

**Fix:** Separate simulated counters from live reservations/counts, or leave the live customer allowance untouched on dry completion.