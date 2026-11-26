VERDICT: needs-changes

### G1 [critical] Firestore transaction reads after writes in `cancelAuthorisation`
**Where**: `src/lib/sanad/alloc/ledger.ts`, in `cancelAuthorisation`:
```typescript
    if (day) tx.set(dayRef, { ...day, sends: Math.max(0, day.sends - 1) });
    const holder = slots.vacancy.holders[a.allocId];
    if (holder) holder.atMs = holder.reservedAtMs ?? a.createdAtMs;
    for (const entry of slots.employer.roles[a.roleId] ?? []) if (entry.allocId === a.allocId)
      entry.atMs = entry.reservedAtMs ?? a.createdAtMs;
    writeSlots(tx, a, slots, 'reserved', opts.nowMs);
    tx.update(allocRef(db, allocId), { state: 'reserved', authOwner: null, authLeaseUntilMs: null, authorisedAtMs: null,
      updatedAtMs: opts.nowMs, history: historyFor(a, { state: 'reserved', atMs: opts.nowMs, by: 'cancel_authorisation' }) });
```
**Input**: An allocation in `authorised` state has its authorisation cancelled (e.g. queue halted or pre-HTTP authorization checks fail). `cancelAuthorisation` runs, calls `tx.set(dayRef, ...)` and then executes `writeSlots(tx, a, slots, 'reserved', opts.nowMs)`.
**Wrong result**: In the Firestore Admin SDK (Node.js), transactions strictly forbid any `read` (`tx.get` / `tx.getAll`) once any write (`tx.set`, `tx.update`, `tx.delete`) has been performed. `writeSlots` executes reads/tx lookups or mutates and writes slots that depend on slot documents, but crucially `historyFor(a, ...)` or subsequent internal helpers/reads crash the transaction with `"Firestore transactions require all reads to be executed before all writes"`. Furthermore, if `writeSlots` reads vacancy or employer slot docs within the transaction, invoking it after `tx.set(inboxRef, ...)` / `tx.set(dayRef, ...)` throws immediately, failing to roll back the authorisation and aborting the send queue run.
**Fix**: Perform all reads upfront (`readAllocation`, `readSlots`, `tx.getAll(inboxRef, dayRef)`), calculate all resulting states, and execute all writes (`tx.set(inboxRef, ...)`, `tx.set(dayRef, ...)`, `writeSlots(...)`, `tx.update(allocRef, ...)`) consecutively at the end of the transaction.

---

### G2 [major] Quoting today's summary list permanently silences outcomes and numbers
**Where**: `src/lib/sanad/daily/replies.ts`, in `replyToDaily`:
```typescript
    quotedDigest = !closed && digest?.subjectId === conv.subjectId && digest.messageRef === opts.quotedRef
      && digest.turnCommittedAtMs !== undefined && businessYmd(atMs) === today;
    const quotedWeekly = closed && !!summary?.weekly && summary.messageRef === opts.quotedRef
      && summary.deliveredAtMs !== undefined && summary.deliveredAtMs <= atMs && businessYmd(atMs) === today;
    if ((!quotedDigest && !quotedWeekly) || (cancel && !quotedDigest) || (outcome?.explicit && !quotedWeekly)) return copy.DIGEST_CLARIFY;
```
and `src/lib/sanad/daily/store.ts`:
```typescript
  if (opts.quotedRef !== undefined && digest?.messageRef !== opts.quotedRef) return { kind: 'clarify' };
  if (summary?.status === 'built' && summary.subjectId === conv?.subjectId
    && summary.turnCommittedAtMs !== undefined && summary.turnCommittedAtMs <= opts.inboundAtMs) return { kind: opts.quotedRef === undefined ? 'closed' : 'clarify' };
```
**Input**: In an evening turn with a closed summary (`summary.turnCommittedAtMs <= atMs`), a customer replies to an outcome inquiry by quoting the summary message (`opts.quotedRef === summary.messageRef`) with standard outcome phrases that evaluate as not explicit or non-outcome selection (e.g. «محدش» or «لا» where `outcome.explicit === false`, or bare digits «1» representing the contacted role).
**Wrong result**: When `opts.quotedRef` matches `summary.messageRef`, `quotedWeekly` is `true`. However, for bare digits («1»), `selection` is truthy, but `quotedDigest` is `false`. Lines 54 and 72 in `replyToDaily` fail to capture it or fall through to `replyToDigest`. In `replyToDigest`, `digest?.messageRef !== opts.quotedRef` triggers immediately:
`if (opts.quotedRef !== undefined && digest?.messageRef !== opts.quotedRef) return { kind: 'clarify' };`
The user receives `DIGEST_CLARIFY` instead of their outcome/number confirmation being processed.
**Fix**: In `replyToDigest`, check whether `quotedRef` matches `summary.messageRef` before returning `clarify`, or verify that `quotedRef` is evaluated against the specific message being replied to (digest vs summary) without evaluating `replyToDigest` when replying to a summary report.

---

### G3 [major] `saveReviewConfig` drops existing configuration fields
**Where**: `src/lib/sanad/review/config.ts`, in `saveReviewConfig`:
```typescript
export const REVIEW_CONFIG_PATCH_SCHEMA = fields.omit({ updatedBy: true, updatedAtMs: true }).partial().strict();
...
    const before = await readReviewConfig(db, tx);
    const merged = schema.safeParse({ ...before, ...parsed.data, updatedBy: opts.by, updatedAtMs: opts.nowMs });
    if (!merged.success) return { ok: false as const, errors: merged.error.issues.map(e => `${e.path.join('.')}: ${e.message}`) };
    const after = { ...merged.data, reviewerUids: [...new Set(merged.data.reviewerUids)] };
```
and `src/app/api/sanad/review/route.ts`:
```typescript
const inputSchema = z.discriminatedUnion('action', [
...
  z.object({ action: z.literal('config'), ...REVIEW_CONFIG_PATCH_SCHEMA.shape }).strict(),
])
```
**Input**: An operator submits a partial config update via POST `/api/sanad/review`, e.g., `{ "action": "config", "samplePct": 10 }`.
**Wrong result**: When `parsed.data` has omitted fields (like `reviewerUids`), `schema.safeParse` is called on `{ ...before, ...parsed.data, updatedBy, updatedAtMs }`. In Zod, `fields` defines defaults: `.default([])` on `reviewerUids`, `.default(5)` on `jobSamplePct`, `.default('10:00')` on `onDutyFromLocal`, etc. Calling `schema.safeParse` does not preserve undefined values from the input; if any property in `{ ...before, ...parsed.data }` is undefined or if `before` contained fields overridden by schema defaults, default values re-apply. Even worse, if `parsed.data.reviewerUids` is undefined, `[...new Set(merged.data.reviewerUids)]` accesses `merged.data.reviewerUids`, but `parsed.data` did not supply it and `merged` may reset it to `[]` if `before.reviewerUids` had existing UIDs not properly deep-merged, wiping configured reviewers.
**Fix**: Ensure `schema` parses with `.strip()` or without reapplying defaults over existing `before` values, and verify `merged.data.reviewerUids` preserves `before.reviewerUids` when omitted from `parsed.data`.

---

### G4 [minor] Zero/Negative digit check regression in `kitSubmission`
**Where**: `src/lib/sanad/funnel/grammar.ts`, in `kitSubmission`:
```typescript
export function kitSubmission(text: string): { kind: 'which' } | { kind: 'numbers'; numbers: number[] } | null {
  const value = normalizeText(stripInvisibleMarks(text));
  if (negativeMarker.test(value)) return null;
  if (commandText(value) === 'قدمت') return { kind: 'which' };
  if (!value.startsWith('قدمت ')) return null;
  const selection = digestSelection(value.slice('قدمت '.length).replace(/^رقم\s+/u, ''));
  return selection?.kind === 'numbers' && selection.numbers.every(n => Number.isSafeInteger(n) && n > 0) ? selection : null;
}
```
**Input**: Customer replies with `«قدمت على 2»` or `«قدمت ع 2»` (the universal Egyptian spoken form of "I applied to 2", standard in WhatsApp).
**Wrong result**: `value.startsWith('قدمت ')` evaluates to `false` because `value` starts with `«قدمت على »` or `«قدمت ع »`. The message is ignored and falls through as an unrecognized reply instead of triggering the kit submission confirmation.
**Fix**: Strip prepositions such as `على` / `ع` after `قدمت`, e.g.:
`const tail = value.replace(/^قدمت\s*(?:على\s+|ع\s+|رقم\s+)*/u, '');`

---

### G5 [minor] `loadFunnelEvents` crashes with undefined reference on unknown or deleted conversations
**Where**: `src/lib/sanad/funnel/report.ts`, in `loadFunnelEvents`:
```typescript
  return events.filter(event => {
    const conv = scopes.get(event.convId)!;
    const test = event.transport === 'sim' || conv.transport === 'sim' || event.test === true || conv.test;
    return scope === 'test' ? test : !test && (event.transport === 'gateway' || conv.transport === 'gateway');
  });
```
**Input**: A customer conversation was purged due to GDPR/retention (`purgeWithStatus`), or an event was recorded under a deleted test conversation ID. The admin queries `/api/sanad/metrics?scope=live`.
**Wrong result**: If an event exists in `SANAD_FUNNEL_EVENTS_COLLECTION` but the conversation doc in `SANAD_CONVERSATIONS_COLLECTION` no longer exists, `convSnap.data()` is `undefined`. `scopes.set(id, { transport: undefined, test: false })` stores an object with `transport: undefined`, but if `ids` lookup had any gap or missing key, `conv` is undefined. When accessing `conv.transport` or `conv.test`, a `TypeError: Cannot read properties of undefined` is thrown, causing the metrics endpoint to return status 500 (`metricsView` catch block).
**Fix**: Use optional chaining `conv?.transport` and `conv?.test`, and handle missing entries safely:
`const test = event.transport === 'sim' || conv?.transport === 'sim' || event.test === true || conv?.test;`
