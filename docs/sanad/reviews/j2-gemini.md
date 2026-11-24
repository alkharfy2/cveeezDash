
```markdown
VERDICT: needs-changes

## Findings

### R1 [critical] Test-scope bounce fails to release test allocations and terminates prematurely
- **Where**: `src/lib/sanad/daily/bounce.ts`, lines 24–35
- **Input**: An employer inbox with > 200 reserved allocations (or ≥ 50 live allocations preceding a test allocation) when a staff test-scope bounce (`a.scope === 'test'`) is reported.
- **Wrong result**: 
  1. `releaseSuppressedInbox` queries `sanad_allocations` matching `inboxKey` and `state == 'reserved'` without filtering by `scope`. Live allocations are skipped in memory (`if (covers(scope, a))`), leaving them in `reserved` state.
  2. For the post-release check, `remaining` reads `limit(50)` from the start without filtering by scope or advancing with `releaseCursor`. Since live allocations were not released and remain `reserved`, `remaining.docs` fills entirely with live allocations.
  3. `covers('test', d)` evaluates to `false` for every live allocation in `remaining`, causing `pending` to evaluate to `false`.
  4. The suppression document is updated with `releasedAtMs: opts.nowMs`. Because `releasedAtMs` is no longer null, `finishSuppressedInboxes` considers the suppression complete and never runs for it again. Any reserved test allocations at offset > 50 (or in pages beyond the initial 200) are never released, permanently leaking reservations and ledger slots.
- **Fix**: When releasing a test-scope suppression (`scope === 'test'`), query allocations with `.where('scope', '==', 'test')` so live allocations do not crowd the query or the `remaining` pending check; or ensure `remaining` checks whether any covered (test) allocation remains reserved rather than sampling the first 50 global documents.

---

### R2 [major] Autopilot cancel phrase «الغي كله» fails when followed by trailing punctuation or emoji
- **Where**: `src/lib/sanad/funnel/grammar.ts`, line 22
- **Input**: User replies with «الغي كله.» or «الغي كله 👍» or «الغي الكل!» to cancel all jobs in an open digest.
- **Wrong result**: 
  In `autopilotCancel`, `rest` is extracted as `value.slice(word.length).trim().replace(/^رقم\s+/u, '')` (e.g., `'كله.'` or `'كله 👍'`).
  The check `['كله', 'الكل'].map(normalizeText).includes(rest)` fails because `rest` retains the trailing punctuation/emoji.
  Execution then falls through to `const selection = digestSelection(rest);`. While `digestSelection` scrubs the trailing punctuation/emoji and returns `{ kind: 'all' }`, the subsequent guard requires `selection?.kind === 'numbers'`:
  ```ts
  const selection = digestSelection(rest);
  if (selection?.kind === 'numbers' && selection.numbers.every(n => Number.isSafeInteger(n) && n > 0)) return { numbers: selection.numbers };
  ```
  Consequently, `autopilotCancel` returns `null` instead of `{ all: true }`, failing to cancel the autopilot items despite F3's explicit intent to support trailing punctuation and emojis.
- **Fix**: Check for `'all'` after calling `digestSelection`, or normalize/scrub trailing punctuation and emojis on `rest` before checking `['كله', 'الكل']`:
  ```ts
  const selection = digestSelection(rest);
  if (selection?.kind === 'all') return { all: true };
  if (selection?.kind === 'numbers' && selection.numbers.every(n => Number.isSafeInteger(n) && n > 0)) return { numbers: selection.numbers };
  ```

---

### R3 [major] Wet send blocked after authorization permanently leaks ledger counters and abandons allocations
- **Where**: `src/lib/sanad/daily/send.ts`, lines 188–189
- **Input**: A customer requests account deletion/STOP or has their subscription expire/canceled in the window between `authoriseSend` and `blocked('authorised')`.
- **Wrong result**: 
  `authoriseSend` transitions the allocation from `'reserved'` to `'authorised'` and consumes customer day and employer inbox rate-limit ledger counters.
  When `blocked('authorised')` detects the STOP/erasure/expired subscription on line 188, it returns `true`, and `runSendQueue` executes `counts.skipped++; continue;`.
  The item is never released via `releaseAllocation` (which would refund or reconcile ledger counters and reset the state). Because the queue's base query only queries `where('state', '==', 'reserved')`, this allocation is never picked up on subsequent ticks, permanently stranding the item in `'authorised'` state and permanently leaking the customer's daily send quota and employer ledger slot.
- **Fix**: When `blocked('authorised')` triggers after authorization, explicitly call `releaseAllocation(db, a.allocId, { reason: 'consent_revoked', by: 'daily-send', atMs: now(), applicationId: a.applicationId })` before `continue;` to restore the ledger balance and release the allocation.
```
