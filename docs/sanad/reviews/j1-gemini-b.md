VERDICT: needs-changes

## Findings

### B1 [critical] STOP and erasure checks bypassed for scheduled or future-triggered messages
**Where**: `src/lib/sanad/gateway/dispatch.ts:178-179`  
**Input**: Customer requests STOP at `1700000000000` (`sanad.stopRequestedAtMs = 1700000000000`). A proactive or delayed outbox entry has `triggerAtMs = 1700000050000` (e.g. 19:00 summary or scheduled digest).  
**Wrong result**: The gate tests `stopAt !== null && triggerAtMs <= stopAt`. Because `triggerAtMs <= stopAt` evaluates to `false`, `reason = 'stopped'` is never set. The bot proceeds to send the message to the customer on WhatsApp after they opted out.  
**Fix**: Remove the `triggerAtMs <= stopAt` condition:
```ts
if (!reason && stopAt !== null && entry.control !== 'stop') reason = 'stopped';
if (!reason && erasedAt !== null && entry.control !== 'erasure') reason = 'erased';
```

### B2 [critical] Purge pagination uses `startAfter` on deleted documents, skipping batches and stranding PII
**Where**: `src/lib/sanad/funnel/purge.ts:116-123`, `135-142`, `66-77`  
**Input**: A customer undergoing erasure or retention purge with >200 records in `sanad_tailored`, `sanad_digests`, `sanad_forwards`, or `sanad_outbox`.  
**Wrong result**: In each batch, matching documents are deleted via `deleteRefs`, and the loop then advances via `query.startAfter(snap.docs[snap.docs.length - 1])`. Because documents were deleted, remaining records shifted to the head of the collection; using `startAfter` on a deleted document cursor skips unread records or terminates prematurely, permanently stranding PII in Firestore.  
**Fix**: When deleting records, do not advance cursor using `startAfter`. Instead, repeat the base query `limit(200)` until `snap.empty` (matching the pattern in `deleteBatches`), or track unpurged IDs explicitly:
```ts
for (;;) {
  const snap = await db.collection(collection).where('convId', '==', convId).limit(200).get();
  const toDelete = snap.docs.filter(item => subjects.includes(item.data().subjectId));
  if (!toDelete.length) break;
  await deleteRefs(db, toDelete.map(item => item.ref));
}
```

### B3 [major] Egyptian Arabic-Indic phone numbers unscrubbed in public status page HTML
**Where**: `src/lib/sanad/daily/status-page.ts:37`  
**Input**: Job posting title or employer text containing contact numbers in Eastern/Arabic-Indic digits, e.g. `"┘ä┘ä╪¬┘ê╪º╪╡┘ä: ┘á┘í┘á┘í┘ó┘ú┘ñ┘Ñ┘ª┘º┘¿"`.  
**Wrong result**: JavaScript regex `\d{8,}` without unicode digit classes matches only ASCII `[0-9]`. Arabic-Indic digits `[\u0660-\u0669]` are not matched or scrubbed, exposing personal contact numbers in public HTML.  
**Fix**: Support Arabic-Indic digits in the scrubber:
```ts
const safe = (value: string) => (allocationDisplayText(value) ?? '').replace(/(?:https?:\/\/|www\.)\S+/gi, '[╪▒╪º╪¿╪╖]')
  .replace(/\S*@\S*/g, '[╪¿╪▒┘è╪»]').replace(/[\d\u0660-\u0669\u06F0-\u06F9]{8,}/g, '[╪▒┘é┘à]');
```

### B4 [major] Dry-run proactive entries permanently consume real customer daily quota slots
**Where**: `src/lib/sanad/gateway/dispatch.ts:92`  
**Input**: Customer is sent 2 proactive turns in dry-run mode (`runtime.dryRun = true` or `NODE_ENV === 'production'` where J-T1 is forced dry). Subsequently, real proactive messaging is enabled.  
**Wrong result**: When completing a dry run, `finish()` executes `commitProactiveTurn(daily, entry)` which increments `daily.count` in `sanad_outbox_daily/${convId}_${day}`. When real proactive messages are dispatched, they are cancelled with `reason: 'customer_daily_cap'` even though 0 real messages were delivered.  
**Fix**: Do not increment `daily.count` for `patch.status === 'dry_run'`:
```ts
const dailyPatch = patch.status === 'dry_run' 
  ? { reserved, reservedTurns } 
  : commitProactiveTurn(daily, entry);
```

### B5 [major] Proactive turns spanning Cairo midnight consume two quota slots and drop multi-message turns
**Where**: `src/lib/sanad/gateway/dispatch.ts:195`  
**Input**: Summary turn with text (index 0) and kit document (index 1) dispatched near midnight; text is sent at 23:59:59 Cairo time and kit document is sent at 00:00:02 Cairo time.  
**Wrong result**: `check()` calculates `day = outboxCairoDay(deps.now())`. For index 1, `day` evaluates to Day 2 where `daily.turns['summary_' + summaryId]` does not exist. Index 1 is counted as an independent turn on Day 2, consuming Day 2 quota; if Day 2 cap is reached, the kit document is cancelled with `'customer_daily_cap'`, leaving the customer without the promised application kit.  
**Fix**: Pin `day` to the turn creation time or reservation day:
```ts
const day = current.reservationDay ?? outboxCairoDay(entry.createdAtMs);
const dailyRef = dailyFor(entry, day);
```

### B6 [major] `commitTurn` discards engine-computed state updates on digest and summary turns
**Where**: `src/lib/sanad/funnel/store.ts:124`, `137`  
**Input**: Daily engine processes a digest or summary turn and returns state updates in `input.state`.  
**Wrong result**: Lines 124 and 137 execute `input.state = doc.state;`, completely discarding the turn's computed state changes (stage transitions, timestamps, metadata) before writing to Firestore.  
**Fix**: Preserve `input.state` while selectively inheriting concurrent lifecycle gates:
```ts
input.state = {
  ...input.state,
  stage: ['stopped', 'erased'].includes(doc.state.stage) ? doc.state.stage : input.state.stage,
  stoppedAtMs: doc.state.stoppedAtMs ?? input.state.stoppedAtMs,
  erasureRequestedAtMs: doc.state.erasureRequestedAtMs ?? input.state.erasureRequestedAtMs,
};
```

### B7 [major] Status page always returns 404 when Sanad is enabled via Firestore runtime configuration
**Where**: `src/app/s/[token]/page.tsx:19` and `src/lib/sanad/daily/status-page.ts:43`  
**Input**: Sanad runtime is enabled in Firestore (`sanad_config/runtime` has `{ enabled: true }`), while `process.env.SANAD_ENABLED` is inert.  
**Wrong result**: `page.tsx` and `loadStatusPage` check `resolveSanadRuntime(process.env, null).enabled` before reading Firestore. Passing `null` forces `enabled: false`, causing `notFound()` to be returned for all valid status links.  
**Fix**: In `page.tsx` and `status-page.ts`, read the runtime configuration from Firestore:
```ts
const runtimeDoc = (await getAdminDb().doc('sanad_config/runtime').get()).data() ?? null;
if (!resolveSanadRuntime(process.env, runtimeDoc).enabled) notFound();
```

### B8 [major] Crash between delivery ack and `deliverKit` permanently loses kit delivery
**Where**: `src/lib/sanad/gateway/dispatch.ts:107-119` & `src/lib/sanad/daily/summary-delivery.ts:32`  
**Input**: Device ack arrives for a kit document; `recordSanadAck` commits `{ kitDeliveryPending: true }` in `sanad_outbox`, but the instance restarts or crashes before `applyKitDelivery` executes.  
**Wrong result**: `dispatchSanadOutbox` checks recovering leases and mirror retries, but never calls `retryKitDeliveries`. The kit remains stuck in `kitDeliveryPending: true` and is never applied to the allocation ledger.  
**Fix**: In `dispatchSanadOutbox` recovery phase, invoke `retryKitDeliveries(db, { withinBudget })`:
```ts
await retryKitDeliveries(db, { withinBudget });
```

### B9 [major] Outbox dispatch ignores `sanad.owner === 'human'`, sending messages after manual handoff
**Where**: `src/lib/sanad/gateway/dispatch.ts:175`  
**Input**: An operator assigns a conversation to a human (`sanad.owner = 'human'`) while bot messages remain in `sanad_outbox` with status `'queued'`.  
**Wrong result**: `check()` tests `sanad?.seq !== entry.ownerSeq`, but never inspects `sanad?.owner`. The bot continues to send automated messages to the customer while a human is actively conversing with them.  
**Fix**: Check `sanad.owner` in `check()`:
```ts
if (!reason && sanad?.owner === 'human' && entry.control !== 'erasure') reason = 'handed_off';
```

### B10 [major] Clock skew rejects valid status tokens on mint/verify boundary
**Where**: `src/lib/sanad/daily/status-link.ts:55`  
**Input**: Status token verified immediately after minting on a host whose clock is 1 second behind the minting host (`exp > now + STATUS_LINK_TTL_SECONDS`).  
**Wrong result**: `verifyStatusToken` strictly asserts `exp <= now + STATUS_LINK_TTL_SECONDS` without clock skew tolerance, rejecting valid tokens upon issue.  
**Fix**: Allow a standard 60-second clock skew window:
```ts
if (exp <= now || exp > now + STATUS_LINK_TTL_SECONDS + 60) return null;
```

### B11 [minor] Missing `sourcePostingId` or `vacancyId` throws and crashes status page transaction
**Where**: `src/lib/sanad/daily/status-page.ts:102`  
**Input**: An allocation where `sourcePostingId` or `vacancyId` is an empty string.  
**Wrong result**: `db.doc('sanad_postings/' + a.sourcePostingId)` throws `Value for argument "documentPath" is not a valid resource path`, failing the entire read transaction and rendering a 404.  
**Fix**: Guard document path construction:
```ts
const postRef = a.sourcePostingId ? db.doc(`sanad_postings/${a.sourcePostingId}`) : null;
const vacancyRef = a.vacancyId ? db.doc(`sanad_vacancies/${a.vacancyId}`) : null;
const [post, vacancy] = await tx.getAll(...[postRef, vacancyRef].filter((r): r is DocumentReference => r !== null));
```

### B12 [minor] Two concurrent dispatchers can bypass proactive daily cap via non-atomic `check(false)`
**Where**: `src/lib/sanad/gateway/dispatch.ts:143-159`, `195-201`  
**Input**: Two concurrent dispatch processes claim different proactive turns for the same customer.  
**Wrong result**: Both execute `check(false)` which does not write to `reservedTurns`. Both read `count = 0` and pass the cap check, claim slots, and then call `check(true)`, dispatching both messages and exceeding `proactivePerCustomerPerDay`.  
**Fix**: Write the turn reservation atomically during the initial claim transaction instead of postponing to `check(true)`.

### B13 [minor] Conversation `revokedSubjects` reset before verifying child collection deletion
**Where**: `src/lib/sanad/funnel/purge.ts:153-157`  
**Input**: Erasure run where deletion of `sanad_tailored` or `sanad_digests` times out or fails midway.  
**Wrong result**: `purgeWithStatus` executes `tx.update(ref, { revokedSubjects: [], purge: null })`. The revoked subject keys are lost from the conversation document, preventing any future purge run from discovering or deleting the stranded documents.  
**Fix**: Only clear `revokedSubjects` and `purge` after verifying that child collection queries for all revoked subjects return zero documents.
