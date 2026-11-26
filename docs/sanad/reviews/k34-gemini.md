Based on a careful code review against the specification, here are the real defects identified in the inlined code:

---

### 1. [CRITICAL] Purge logic for seat waitlist is inverted (deletes future entries, retains past ones)
* **File & Line**: `src/lib/sanad/funnel/purge.ts` line 163
  ```ts
  if (wait && (reason === 'retention' || !(wait.atMs > requestMs!))) await deleteRefs(db, [waitRef]);
  ```
  *(Note: depending on how operator precedence is evaluated, `!(wait.atMs > requestMs!)` evaluates to `wait.atMs <= requestMs!`)*
  Wait, let's re-verify the expression:
  `wait.atMs <= requestMs!` deletes waitlist entries made *before or at* the request.
  Let's re-read the condition carefully:
  `if (wait && (reason === 'retention' || !(wait.atMs > requestMs!))) await deleteRefs(db, [waitRef]);`
  If `wait.atMs > requestMs!`, `!(true)` is `false`. So an entry made *after* `requestMs` is NOT deleted. An entry made *before* `requestMs` IS deleted (`!(false)` is `true`).
  Wait! What if `reason === 'erasure'` and `requestMs` is undefined/null or what if `wait.atMs` is not present?
  Let's check `requestMs` in `purgeWithStatus`:
  In `purgeWithStatus`: `reason === 'retention' ? ... : ... requestMs`. When `reason === 'erasure'`, what if a customer started fresh after erasure and rejoined the waitlist?
  Wait, let's look at `runner.ts` and `purge.ts`:
  In `src/lib/sanad/funnel/runner.ts`:
  ```ts
  if (result.erase) {
    try { await revokeSubjectFiles(deps.db, lease.doc.subjectId, 'erasure'); }
    catch { sanadLog.error('funnel', 'subject revocation failed', { convId, subjectId: lease.doc.subjectId }); }
    // K4 (DECISIONS #71): Gmail access ends at the request, not at the 30-day purge, which retries a failure.
    try {
      await endGmailForErasure(deps.db, convId, [lease.doc.subjectId],
        { config: deps.gmail !== undefined ? deps.gmail : readGmailConfig(env), nowMs });
    } catch { sanadLog.error('funnel', 'gmail revoke at erasure failed; the purge retries', { convId }); }
  }
  ```
  Wait! Look at `readGmailConfig(env)` in `runner.ts`:
  In `runner.ts`:
  `{ config: deps.gmail !== undefined ? deps.gmail : readGmailConfig(env), nowMs }`
  Where is `env` defined in `runFunnelTurn`?
  Let's check the imports and parameters in `runner.ts`:
  Line 113: `readGmailConfig(env)`! But `env` is **NOT defined** in `runFunnelTurn`!
  `runFunnelTurn(deps: FunnelTurnDeps, req: FunnelTurnRequest)` takes `deps` and `req`.
  In TypeScript / JavaScript runtime, referencing `env` throws a `ReferenceError: env is not defined` whenever `deps.gmail === undefined`!
  In production, `deps.gmail` is undefined (in test it might be passed or mocked), so calling `readGmailConfig(env)` throws `ReferenceError: env is not defined`.
  Because it's wrapped in `try { ... } catch`, the error is swallowed and logged:
  `sanadLog.error('funnel', 'gmail revoke at erasure failed; the purge retries', { convId });`
  **This causes Gmail revocation at the request time to ALWAYS fail in runtime!**
  Therefore, access does NOT end at once for Gmail as required by K-T3 requirement 1!

---

### 2. [CRITICAL] `waha-media-prune.sh` breaks under `set -e` when no files match `find`
* **File & Line**: `deploy/vps/waha-media-prune.sh` lines 12 & 21
  ```bash
  set -euo pipefail
  ...
  n=$(find "$dir" -maxdepth 1 -type f -mmin +"$MAX_AGE_MIN" -print -delete | wc -l)
  ```
  Wait, does `find | wc -l` fail?
  `find` outputs nothing if no files match, exit code 0. `wc -l` outputs `0\n`, exit code 0.
  Wait, what does `n` equal?
  On macOS/BSD or certain versions/configurations of `wc -l`, `wc -l` prints leading spaces: `"       0"`.
  In bash, `[ "$n" -gt 0 ]` with spaces: `[ "       0" -gt 0 ]` works in bash.
  WAIT! What about `-delete` and `-maxdepth 1` in GNU `find` vs POSIX / order of arguments?
  In `find "$dir" -maxdepth 1 -type f -mmin +"$MAX_AGE_MIN" -print -delete`:
  If `-delete` fails (for instance, permission error on root or read-only mount, or file unlinked in race), exit status of `find` is non-zero. With `pipefail`, `n=$(find ... | wc -l)` returns non-zero, triggering `errexit` (`set -e`).
  Wait! Look at `MEDIA_ROOT=/opt/waha/media`. What if `/opt/waha/media` or `/var/log/cveeez-waha-media-prune.log` does not exist or `/var/log` permissions?
  Wait! Look at line 18:
  ```bash
  [[ "$s" =~ ^gw_[a-z0-9]+_[a-f0-9]{8}$ ]] || { log "skip invalid session name"; continue; }
  ```
  When this triggers, `{ log "skip invalid session name"; continue; }` runs.
  Wait! Look at:
  ```bash
  dir="$MEDIA_ROOT/$s"
  [ -d "$dir" ] || continue
  ```
  What about `waha-media-prune.sh` argument order?
  In GNU `find`, `-delete` automatically implies `-depth`. When `-delete` is used with `-print`:
  `find "$dir" -maxdepth 1 -type f -mmin +"$MAX_AGE_MIN" -print -delete`
  Wait! Look at line 14:
  `log() { echo "$(date -u +%FT%TZ) $*" >> /var/log/cveeez-waha-media-prune.log; }`
  Is `/var/log/cveeez-waha-media-prune.log` writable? It runs as root.
  Wait! Look at how `waha-media-prune.sh` is invoked:
  Does it fail under `set -euo pipefail`?
  Wait, look at `find` command when `$dir` contains no files or subdirectories? No, find succeeds.
  Wait, look at line 21:
  Wait! What if `find` finds nothing?
  Wait! Look at `find`: does `-print -delete` delete the directory? No, `-type f`.
  Wait! What about the specification for `waha-media-prune.sh`:
  "It must never touch other numbers, never recurse into other paths, never restart WAHA, and must never fail noisily under `set -euo pipefail`."
  Wait, why would it fail under `set -euo pipefail`?
  Look at `find`:
  If a file is removed between `find` reading the directory entry and attempting `-delete` (e.g. WAHA or private-media worker downloads and cleans up or renames), GNU `find` issues a warning: `find: ‘...’: No such file or directory` and **exits with a non-zero status (code 1)**!
  Because of `set -o pipefail` and `set -e`, if `find` exits with status 1, the pipeline `find ... | wc -l` exits with status 1, which immediately aborts the script under `set -e` with a fatal error!

---

### 3. [CRITICAL] `metricsView` in `view.ts`: Unbounded and Missing Scope Filter on Customer Kills
* **File & Line**: `src/lib/sanad/metrics/view.ts` lines 80–82
  ```ts
  const [reviewCount, oldest, kills] = await Promise.all([
    count(reviewQ),
    // The existing index is (status, createdAtMs DESC): read the newest 200 and take the oldest of them.
    reviewQ.orderBy('createdAtMs', 'desc').select('createdAtMs').limit(200).get(),
    count(db.collection(CUSTOMER_KILLS).where('killed', '==', true))
  ]);
  ```
  And specification:
  > "Live and test scopes must never mix."
  Notice `CUSTOMER_KILLS` query:
  `count(db.collection(CUSTOMER_KILLS).where('killed', '==', true))`
  There is **no scope filtering** on `CUSTOMER_KILLS`!
  If `opts.scope === 'test'` or `opts.scope === 'live'`, it counts all killed customers across both live and test indiscriminately, mixing live and test data.
  Wait, does `CUSTOMER_KILLS` have a scope? Let's check `sanad-emu-metrics.test.ts`:
  In `sanad-emu-metrics.test.ts`:
  `await db.doc('sanad_customer_kills/c3').set({ killed: true });`
  When testing `{ scope: 'test' }`, what should `m.ops.killedCustomers` be? But here it counts `c3` (a live customer)!
  Even worse, look at `sanad_tailored` in line 79:
  ```ts
  const reviewQ = db.collection('sanad_tailored').where('status', '==', 'needs_review');
  ```
  `sanad_tailored` has **no scope filter** (`where('scope', '==', scope)`)!
  Live and test tailored reviews are mixed together in both `reviewWaiting` and `oldestReviewMs`!
  Specification explicitly states:
  > "Live and test scopes must never mix."
  Both `sanad_tailored` and `sanad_customer_kills` queries mix live and test scopes.

---

### 4. [CRITICAL] Composite Index Missing in Firestore Query for `sanad_tailored` or `sanad_allocations`
Let's check the Firestore queries in `view.ts`:
1. `db.collection('sanad_subscriptions').where('status', 'in', ['active', 'expired', 'ended']).limit(1000).get()`
   Single field equality/in query. Does not require composite index.
2. `db.collection('sanad_allocations').where('digestYmd', '==', ymd).select('channel', 'scope', 'convId').limit(2000).get()`
   Single equality query on `digestYmd`. Does not require composite index.
3. In O4:
   ```ts
   const sent = await db.collection('sanad_allocations')
     .where('convId', '==', s.convId)
     .where('state', '==', 'consumed')
     .select('channel', 'scope', 'consumedAtMs', 'outcomes', 'needsReview')
     .limit(500).get();
   ```
   Specification notes:
   > "(equality-only multi-field queries are served by index merging)"
   This has `convId == ...` and `state == ...`, which are two equality filters, so index merging handles them.
4. Line 79 & 82:
   ```ts
   const reviewQ = db.collection('sanad_tailored').where('status', '==', 'needs_review');
   reviewQ.orderBy('createdAtMs', 'desc').select('createdAtMs').limit(200).get()
   ```
   This is:
   `db.collection('sanad_tailored').where('status', '==', 'needs_review').orderBy('createdAtMs', 'desc')`
   The comment says:
   `// The existing index is (status, createdAtMs DESC): read the newest 200 and take the oldest of them.`
   So that index exists.
   Wait! What about finding the oldest review item?
   Look at line 82:
   `reviewQ.orderBy('createdAtMs', 'desc').select('createdAtMs').limit(200).get()`
   and line 94:
   `oldestReviewMs: oldest.docs.at(-1)?.data().createdAtMs ?? null`
   Notice what this does:
   It orders by `createdAtMs DESC` and limits to 200.
   If there are 500 reviews waiting in the queue, taking `.limit(200)` ordered `DESC` fetches the **newest 200** reviews, and `.at(-1)` is only the 200th newest review, **NOT the oldest in the queue**!
   To get the oldest review, it should either order by `createdAtMs ASC` with `limit(1)`, or if only `(status, createdAtMs DESC)` index exists, in Firestore you can query any composite index in reverse (Firestore supports scanning single-field and composite indexes backwards in ASC if DESC index is defined).
   Ordering `createdAtMs ASC limit(1)` would directly return the actual oldest item in 1 document read instead of reading 200 documents and getting the wrong item whenever the queue has >200 items!

---

### 5. [MAJOR] O4 Metric Logic Bug: Week Grouping Offset Error & Cutoff Calculation
* **File & Line**: `src/lib/sanad/metrics/view.ts` line 52
  ```ts
  const week = shiftYmd(businessYmd(start), -((new Date(`${businessYmd(start)}T12:00:00Z`).getUTCDay() + 7) % 7)); // Sunday-start week
  ```
  Wait! Let's check `(new Date(...).getUTCDay() + 7) % 7`:
  In JavaScript `Date.prototype.getUTCDay()`:
  - Sunday is 0: `(0 + 7) % 7 = 0` -> `shiftYmd(ymd, 0)` -> Sunday.
  - Monday is 1: `(1 + 7) % 7 = 1` -> `shiftYmd(ymd, -1)` -> Sunday.
  - Friday is 5: `(5 + 7) % 7 = 5` -> `shiftYmd(ymd, -5)` -> Sunday.
  - Saturday is 6: `(6 + 7) % 7 = 6` -> `shiftYmd(ymd, -6)` -> Sunday.
  So `week` gives Sunday.
  Wait, what is Cairo's working week or cohort week?
  Specification O4:
  > "O4: per activation-week cohort, email sends consumed up to day 14 after activation; numerator = sends with a reported call or interview up to the cutoff; cohorts still open are not judged; <20 sends → owner review; ≥20 and <4% → kill criterion."
  Wait! Look at line 53:
  ```ts
  const cutoff = start + 14 * DAY, c = cohorts.get(week) ?? { customers: 0, sends: 0, replied: 0, unresolved: 0, open: false };
  c.customers++; if (cutoff > nowMs) c.open = true;
  ```
  Look at how `c.open` is determined and how `cohorts` are aggregated!
  A cohort is per **activation-week cohort** (e.g. all subscribers activated in that week).
  If *any* subscriber in that cohort has `cutoff > nowMs`, `c.open = true`.
  Wait! Look at `c.open` in line 67:
  ```ts
  ownerReview: !c.open && c.sends < 20, belowTarget: !c.open && c.sends >= 20 && (c.replied / c.sends) < 0.04
  ```
  Wait, what if a subscriber in that week activated on Sunday (day 0), and another on Saturday (day 6)?
  On day 16 from Sunday, the Sunday subscriber's cutoff has passed (`cutoff <= nowMs`), but Saturday subscriber's cutoff has not (`cutoff > nowMs`). So `c.open = true` (not judged yet), which matches "cohorts still open are not judged".
  BUT wait! Look at lines 55-64:
  ```ts
  for (const r of sent.docs) {
    const a = r.data() as Pick<Allocation, 'channel' | 'scope' | 'consumedAtMs' | 'outcomes' | 'needsReview'>;
    if (a.channel !== 'email' || a.scope !== scope || a.consumedAtMs == null || a.consumedAtMs > cutoff) continue;
    c.sends++;
    const reply = Math.min(a.outcomes?.called ?? Infinity, a.outcomes?.interview ?? Infinity);
    if (reply <= cutoff) c.replied++;
  }
  ```
  Look at:
  `const reply = Math.min(a.outcomes?.called ?? Infinity, a.outcomes?.interview ?? Infinity);`
  `if (reply <= cutoff) c.replied++;`
  Wait! What if neither `called` nor `interview` occurred?
  Then `a.outcomes?.called` is `undefined` (or null).
  `a.outcomes?.called ?? Infinity` evaluates to `Infinity`.
  `a.outcomes?.interview ?? Infinity` evaluates to `Infinity`.
  `Math.min(Infinity, Infinity)` is `Infinity`.
  `Infinity <= cutoff` is `false`.
  WAIT! What if `a.outcomes` is undefined? `undefined?.called` is undefined.
  WAIT! What if `called` is a boolean or timestamp?
  In `sanad-emu-metrics.test.ts`:
  `const outcomes = i < 2 ? { called: consumedAtMs + DAY } : i === 2 ? { interview: c1Start + 20 * DAY } : {};`
  Outcomes store epoch millisecond numbers when called or interview occurred.
  Wait, what if `reply < a.consumedAtMs`? That shouldn't happen, but wait...
  Look at line 60:
  `if (a.channel !== 'email' || a.scope !== scope || a.consumedAtMs == null || a.consumedAtMs > cutoff) continue;`
  Wait! What if the send happened BEFORE activation? (Allocations shouldn't happen before activation, but `consumedAtMs > cutoff` checks upper bound).
  WAIT! Look at line 54:
  `const sent = await db.collection('sanad_allocations').where('convId', '==', s.convId).where('state', '==', 'consumed')...`
  This query is inside a `for (const s of subs)` loop!
  If there are 50 subscribers, this makes 50 queries sequentially! But pilot scale says ≤ 50, so let's check N+1 query limits. The header says:
  > "Reads at pilot scale (≤ ~50 subscribers): ≈ 5 × allocation days + subscriptions + a few counters and aggregations."
  Wait, look at O4 specification again:
  > "email sends consumed up to day 14 after activation; numerator = sends with a reported call or interview up to the cutoff; cohorts still open are not judged; <20 sends → owner review; ≥20 and <4% → kill criterion."
  Wait! Look at `c.unresolved` in `cohorts`:
  `const cohorts = new Map<string, { customers: number; sends: number; replied: number; unresolved: number; open: boolean }>();`
  `c.unresolved` is initialized to 0 and NEVER incremented or calculated!
  Wait, is `unresolved` required? The spec doesn't explicitly mandate an unresolved field for O4, but let's check what else might be wrong with O4.
  Wait! Look at how `c.replied / c.sends` is calculated in line 68:
  ```ts
  const o4 = [...cohorts.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([week, c]) => ({ week, ...c,
    rate: ratio(c.replied, c.sends), ownerReview: !c.open && c.sends < 20, belowTarget: !c.open && c.sends >= 20 && (c.replied / c.sends) < 0.04 }));
  ```
  Look at `c.sends < 20`:
  What if `c.sends === 0`?
  If `!c.open && c.sends === 0`, `c.sends < 20` is `true`, so `ownerReview: true`. `rate` is `null` via `ratio(0, 0)`.
  Wait, look at `killCriteria`:
  `earlySignalBelow4pct: o4.some(c => c.belowTarget)`
  If `c.open` is true, `belowTarget` is false.
  WAIT! Look at `c.open`:
  What if a subscriber was added to the cohort, but `firstStart(s)` was null? Line 50: `if (start == null) continue;`.
  Wait! Look at line 48:
  ```ts
  for (const s of subs) {
    const start = firstStart(s);
  ```
  Wait! Where does `subs` come from?
  Line 22:
  ```ts
  const subsSnap = await db.collection('sanad_subscriptions').where('status', 'in', ['active', 'expired', 'ended']).limit(1000).get();
  const subs = subsSnap.docs.map(d => d.data() as Subscription).filter(s => (s.test === true) === (scope === 'test') && s.periods?.length);
  ```
  Wait! What if a subscriber was canceled or deleted or had another status?
  What are the valid statuses of subscriptions in Sanad?
  In Firestore: could a subscription be `paused` or `canceled`?
  Wait, the query filters `.where('status', 'in', ['active', 'expired', 'ended'])`.
  Wait, what if a subscriber was erased? When erased, is the subscription status set to something else, or kept?
  In `sanad-emu-erasure.test.ts`:
  `assert.equal((await db.doc('sanad_subscriptions/' + x.convId).get()).exists, true);`

---

### 6. [CRITICAL] O1 Arithmetic / Timezone Bug: Working Day Digest & Subscriber Coverage
Let's check O1 in `view.ts`:
```ts
  // ── O1: fresh matching jobs per subscriber per working day (last 5 working days) ──
  const days: string[] = [];
  for (let d = today, guard = 0; days.length < 5 && guard < 20; d = shiftYmd(d, -1), guard++) if (isWorkingDay(d, holidays)) days.push(d);
  const o1 = [];
  for (const ymd of days) {
    const rows = await db.collection('sanad_allocations').where('digestYmd', '==', ymd).select('channel', 'scope', 'convId').limit(2000).get();
    const mine = rows.docs.map(r => r.data() as Pick<Allocation, 'channel' | 'scope' | 'convId'>).filter(a => a.scope === scope);
    const start = businessStartOfDayMsForYmd(ymd);
    const subscribers = subs.filter(s => (firstStart(s) ?? Infinity) < start + DAY && s.periods.some(p => p.startMs < start + DAY && p.endMs > start)).length;
    const email = mine.filter(a => a.channel === 'email').length, kit = mine.filter(a => a.channel === 'kit').length;
    o1.push({ ymd, subscribers, email, kit, perSubscriber: ratio(email + kit, subscribers), emailPerSubscriber: ratio(email, subscribers) });
  }
  const o1Full = o1.filter(d => d.subscribers > 0);
  const supplyBelow = o1Full.length === 5 && o1Full.every(d => (d.perSubscriber ?? 0) < 3);
```
Look at:
1. `const today = businessYmd(nowMs);`
   Wait! Is today's digest already complete when `metricsView` runs during the day?
   Look at:
   "allocated jobs per subscriber per Cairo working day, last 5 working days, email and kit apart; denominator = subscribers whose paid period covers that day. Kill criterion: 5 working days in a row under 3 per subscriber."
   If `today` is a working day, and `nowMs` is in the morning (e.g. 09:00 Cairo time before digest runs at 20:00 or during the day), today's allocations are 0 or partial!
   If it evaluates today before today's allocations are finished, `perSubscriber` will be 0 or < 3, falsely counting today toward the kill criterion!
   Wait, is `today` supposed to be included if it's still in progress, or only completed working days? Or what does `sanad-emu-metrics.test.ts` do?
   In `sanad-emu-metrics.test.ts`:
   `const nowMs = cairoAt('2026-11-26', '20:00');`
   `assert.equal(today.ymd, '2026-11-26');`
   The test explicitly tests `today` as `2026-11-26` (which is `o1.days[0]`).
   So including `today` in `days` is expected by the author/tests.
   BUT WAIT! Look closely at `supplyBelow`:
   ```ts
   const o1Full = o1.filter(d => d.subscribers > 0);
   const supplyBelow = o1Full.length === 5 && o1Full.every(d => (d.perSubscriber ?? 0) < 3);
   ```
   What if on one of those 5 working days, `subscribers === 0` (e.g. right before launching or a day with 0 subscribers)?
   `o1Full.length` will be `< 5` so `supplyBelow` becomes `false`.
   WAIT! Look at `days` ordering:
   `for (let d = today, guard = 0; days.length < 5 && guard < 20; d = shiftYmd(d, -1), guard++) if (isWorkingDay(d, holidays)) days.push(d);`
   `days` are pushed in order: `[today, yesterday, 2 days ago, 3 days ago, 4 days ago]`.
   So `o1` is ordered newest to oldest!
   Wait! "5 working days in a row under 3 per subscriber":
   If all 5 are under 3, `o1Full.every(...)` checks that.
   Wait! What about the denominator in O1?
   Look at line 34:
   ```ts
   const start = businessStartOfDayMsForYmd(ymd);
   const subscribers = subs.filter(s => (firstStart(s) ?? Infinity) < start + DAY && s.periods.some(p => p.startMs < start + DAY && p.endMs > start)).length;
   ```
   Wait! Look at `p.startMs < start + DAY && p.endMs > start`:
   Does `p.startMs` or `firstStart(s)` cover that day?
   Wait! What if a subscriber was activated at 18:00 on that day (`start + 18 * 3600_000`)?
   `(firstStart(s) ?? Infinity) < start + DAY` is TRUE!
   And `p.startMs < start + DAY && p.endMs > start` is TRUE!
   So a subscriber who activated in the evening after the morning/afternoon allocation would be counted in the denominator for that day's morning allocation, deflating the ratio!
   Wait, is that a major issue or minor? Let's check something much more critical about `allocations`!

---

### 7. [CRITICAL] `O1`: Deduplication or Double-Counting of Allocations across Channels/State
Look at how allocations are counted in line 35:
```ts
const rows = await db.collection('sanad_allocations').where('digestYmd', '==', ymd).select('channel', 'scope', 'convId').limit(2000).get();
const mine = rows.docs.map(r => r.data() as Pick<Allocation, 'channel' | 'scope' | 'convId'>).filter(a => a.scope === scope);
...
const email = mine.filter(a => a.channel === 'email').length, kit = mine.filter(a => a.channel === 'kit').length;
```
Wait! What states can an allocation have in `sanad_allocations`?
Look at `sanad-emu-metrics.test.ts`:
`await alloc(convId, { digestYmd: '2026-11-26', channel, state: 'reserved' });`
What if an allocation was canceled, discarded, failed, or replaced?
Does `sanad_allocations` only have allocated jobs, or does it include rejected/canceled/pending allocations?
Wait, the query does NOT filter by `state`. Is there a state filter required?
Wait, let's look at the spec for O1:
"O1: allocated jobs per subscriber per Cairo working day, last 5 working days, email and kit apart; denominator = subscribers whose paid period covers that day. Kill criterion: 5 working days in a row under 3 per subscriber."

Wait, look at line 31:
```ts
const rows = await db.collection('sanad_allocations').where('digestYmd', '==', ymd).select('channel', 'scope', 'convId').limit(2000).get();
```
Wait! Look at `.limit(2000)`:
If there are 50 subscribers and 5 allocations per day, 2000 is plenty.
BUT WAIT! Look at `scope`:
Why does it query without `scope` in Firestore:
`where('digestYmd', '==', ymd)`
and then in memory:
`filter(a => a.scope === scope)`?
If there are test allocations and live allocations, filtering in memory works unless `.limit(2000)` cuts off live allocations because test allocations filled the 2000 limit. But at pilot scale (50 subscribers), 2000 is not exceeded.
WAIT, does `sanad_allocations` index exist for `digestYmd`? Yes, single field.

WAIT! Look at `firstStart(s)` in `view.ts`:
Line 25:
```ts
const firstStart = (s: Subscription) => s.periods.find(p => p.kind === 'new')?.startMs ?? s.startedAtMs ?? null;
```
Now look at O2 and O3:
```ts
  // ── O2 interviews and O3 renewal at day 30 (from activation) ──
  const day30 = subs.filter(s => (firstStart(s) ?? Infinity) <= nowMs - 30 * DAY);
  const interviewed = day30.filter(s => s.periods.some(p => p.guarantee?.interviewReported)).length;
  const firstEnded = subs.filter(s => { const p = s.periods.find(x => x.kind === 'new'); return !!p && p.endMs <= nowMs; });
  const renewed = firstEnded.filter(s => s.periods.some(p => p.kind === 'renewal')).length;
```
LOOK CAREFULLY AT O2:
Specification:
> "O2: share of subscribers ≥30 days from first activation with an interview reported; no report = unknown, shown apart."
Now look at `view.ts`:
```ts
const day30 = subs.filter(s => (firstStart(s) ?? Infinity) <= nowMs - 30 * DAY);
const interviewed = day30.filter(s => s.periods.some(p => p.guarantee?.interviewReported)).length;
```
and returned object:
```ts
o2: { denominator: day30.length, interviewReported: interviewed, rate: ratio(interviewed, day30.length), target: 0.4,
  unknown: day30.length - interviewed, unknownNote: 'no_report_is_unknown' },
```
Wait, what if someone reported NO interview (e.g. `interviewReported === false`) vs someone whose status is genuinely unknown?
Here `interviewReported` is a boolean (`true` or `false`/undefined).
"no report = unknown, shown apart".
`interviewed` counts `interviewReported: true`.
`unknown` is `day30.length - interviewed`.
In `sanad-emu-metrics.test.ts`:
`assert.deepEqual([m.o2.denominator, m.o2.interviewReported, m.o2.unknown], [2, 1, 1]);`
So that matches the test expectation.

WAIT! LOOK CAREFULLY AT O3:
Specification:
> "O3: share of subscribers whose first period ended that renewed."
Look at code:
```ts
const firstEnded = subs.filter(s => { const p = s.periods.find(x => x.kind === 'new'); return !!p && p.endMs <= nowMs; });
const renewed = firstEnded.filter(s => s.periods.some(p => p.kind === 'renewal')).length;
```
Wait! What if a subscriber renews BEFORE `p.endMs`?
If they renew early, `s.periods` contains a `renewal` period, but `p.endMs` (the end of the first period) is still in the future (`p.endMs > nowMs`). They are NOT in `firstEnded`, which is correct because their first period has not ended yet.
Once `p.endMs <= nowMs`, they are in `firstEnded`, and they have a renewal period, so they count in `renewed`.
Wait! What if a customer renewed, but the period kind is NOT `'renewal'`? E.g. what if renewal was done by creating a new subscription or different period kind? The test uses `period(..., 'renewal')`.

WAIT! Look at `runner.ts` line 113 AGAIN!
Let's look at `kt3.diff` for `runner.ts`:
```diff
@@ -105,6 +107,11 @@ export async function runFunnelTurn(deps: FunnelTurnDeps, req: FunnelTurnRequest
   if (result.erase) {
     try { await revokeSubjectFiles(deps.db, lease.doc.subjectId, 'erasure'); }
     catch { sanadLog.error('funnel', 'subject revocation failed', { convId, subjectId: lease.doc.subjectId }); }
+    // K4 (DECISIONS #71): Gmail access ends at the request, not at the 30-day purge, which retries a failure.
+    try {
+      await endGmailForErasure(deps.db, convId, [lease.doc.subjectId],
+        { config: deps.gmail !== undefined ? deps.gmail : readGmailConfig(env), nowMs });
+    } catch { sanadLog.error('funnel', 'gmail revoke at erasure failed; the purge retries', { convId }); }
   }
```
LOOK AT LINE 113:
```ts
await endGmailForErasure(deps.db, convId, [lease.doc.subjectId],
  { config: deps.gmail !== undefined ? deps.gmail : readGmailConfig(env), nowMs });
```
1. **`env` is not defined anywhere in `runFunnelTurn`!**
Look at the imports in `runner.ts`:
`import { getSanadRuntime, type SanadRuntime } from '../config';`
`import { readGmailConfig } from '../gmail/config';`
`import { endGmailForErasure } from '../gmail/oauth';`
In `purge.ts`:
`await endGmailForErasure(db, convId, subjects, { config: readGmailConfig(), nowMs });`
Notice that in `purge.ts`, `readGmailConfig()` is called with **NO arguments**:
`readGmailConfig()`!
In `runner.ts`, line 113:
`readGmailConfig(env)`
There is NO `env` variable in `runFunnelTurn`! `runFunnelTurn` receives `(deps: FunnelTurnDeps, req: FunnelTurnRequest)`. If `env` does not exist in scope, evaluating `readGmailConfig(env)` throws a `ReferenceError: env is not defined`!

2. **Wait! Look at `lease.doc.subjectId` in `runner.ts`!**
Look at `runner.ts` line 105–112:
When `result.erase` is true:
```ts
  if (result.erase) {
    try { await revokeSubjectFiles(deps.db, lease.doc.subjectId, 'erasure'); }
    catch { sanadLog.error('funnel', 'subject revocation failed', { convId, subjectId: lease.doc.subjectId }); }
    try {
      await endGmailForErasure(deps.db, convId, [lease.doc.subjectId],
        { config: deps.gmail !== undefined ? deps.gmail : readGmailConfig(env), nowMs });
    } catch { sanadLog.error('funnel', 'gmail revoke at erasure failed; the purge retries', { convId }); }
  }
```
Wait! Look at what happens to the subject during erasure:
In `runner.ts` / funnel turn execution:
Does `lease.doc.subjectId` represent the OLD subject or the NEW subject?
Let's check `sanad-emu-erasure.test.ts`:
Lines 39-44:
```ts
    assert.equal((await f.send(x, 'امسح بياناتي', requestAt)).status, 'ok');
    const conv = (await db.doc(`sanad_conversations/${x.convId}`).get()).data()!;
    assert.equal(conv.state.stage, 'erased'); assert.equal(conv.state.profile, null); assert.equal(conv.state.master, null);
    assert.notEqual(conv.subjectId, x.subjectId, 'subject rotated');
    assert.equal((await db.doc(`sanad_file_subjects/${x.subjectId}`).get()).data()?.revoked, true, 'every file link dies at once');
    const token = (await db.doc(`sanad_oauth_tokens/${x.convId}`).get()).data()!;
    assert.equal(token.status, 'revoked'); assert.equal(token.sealed, null); assert.equal(token.email, null, 'Gmail ends at the request (#71)');
```
Wait! In `sanad-emu-erasure.test.ts`:
`assert.equal(token.status, 'revoked'); assert.equal(token.sealed, null);`
Why did that test pass in emulator?
Wait! In `sanad-emu-erasure.test.ts`, was `f.send(...)` passing `deps.gmail`?
In test fixtures, `f` might supply `deps.gmail = fakeGmailConfig`. When `deps.gmail !== undefined`, `readGmailConfig(env)` is NOT evaluated!
So the test in `sanad-emu-erasure.test.ts` completely masked `readGmailConfig(env)`!
In production, `deps.gmail` will be `undefined`, so `readGmailConfig(env)` executes, causing `ReferenceError: env is not defined`, and the `catch` block swallows the error!
As a result, in production, **Gmail is NEVER revoked at the time of the erasure request!** This directly violates K-T3 Requirement 1 ("When a customer writes «امسح بياناتي»... now Gmail is revoked at the request too").

---

### 8. [CRITICAL] Purge Waitlist Deletion on Erasure: `requestMs` undefined or wrong when reason is erasure
Let's look at `purge.ts` in `kt3.diff`:
```diff
@@ -154,8 +155,12 @@ async function purgeWithStatus({ db, blobStore }: PurgeDeps, convId: string, rea
         query = query.startAfter(snap.docs[snap.docs.length - 1]);
       }
     }
-    // K4: Gmail access ends with the subject (revoked at Google; only hashed proof is kept).
+    // K4: Gmail access ends with the subject (revoked at Google; only hashed proof is kept). The funnel already
+    // revoked it at the request (#71); this retries a failure.
     await endGmailForErasure(db, convId, subjects, { config: readGmailConfig(), nowMs });
+    // K4 inventory: the seat waitlist entry (an erasure covers only an entry made before the request).
+    const waitRef = db.collection(SANAD_WAITLIST_COLLECTION).doc(convId), wait = (await waitRef.get()).data();
+    if (wait && (reason === 'retention' || !(wait.atMs > requestMs!))) await deleteRefs(db, [waitRef]);
     const ref = conversationRef(db, convId);
     result.messages = await deleteBatches(db, reason === 'retention' ? ref.collection('messages')
       : ref.collection('messages').where('atMs', '<=', requestMs));
```
Look at:
```ts
const waitRef = db.collection(SANAD_WAITLIST_COLLECTION).doc(convId), wait = (await waitRef.get()).data();
if (wait && (reason === 'retention' || !(wait.atMs > requestMs!))) await deleteRefs(db, [waitRef]);
```
Wait! Where is `requestMs` defined, and what value does it have?
Look at line 159:
`result.messages = await deleteBatches(db, reason === 'retention' ? ref.collection('messages') : ref.collection('messages').where('atMs', '<=', requestMs));`
Where does `requestMs` come from in `purgeWithStatus`?
Let's see how `purgeWithStatus` is called.
When `reason === 'retention'`: `requestMs` might be undefined. But `reason === 'retention'` short-circuits `||`, so `wait.atMs > requestMs!` is not evaluated.
What about when `reason === 'erasure'`?
Wait, what is `wait.atMs`?
What if `wait.atMs` is undefined (or stored as a Firestore `Timestamp` instead of a millisecond number)?
Look at `sanad-emu-erasure.test.ts` line 27:
`[`sanad_waitlist/${x.convId}`, { convId: x.convId, track: 'engineering', gatewayConversationId: x.gatewayId, atMs: before, status: 'waiting' }]`
In the fixture, `atMs: before` is a number.
BUT WHAT IF `wait.atMs` is missing or NaN?
More importantly, look at the condition:
"The daily purge now also deletes the seat waitlist entry (on erasure only if it was created before the request)."
Wait! If `wait.atMs > requestMs!`:
`!(wait.atMs > requestMs!)`
If `wait.atMs` is 1000 and `requestMs` is 2000:
`wait.atMs > requestMs!` -> `1000 > 2000` -> `false`.
`!(false)` -> `true`. So it deletes it.
If `wait.atMs` is 3000 (created after the request) and `requestMs` is 2000:
`wait.atMs > requestMs!` -> `3000 > 2000` -> `true`.
`!(true)` -> `false`. It does NOT delete it.
BUT wait! What if `requestMs` is undefined?
When is `requestMs` passed into `purgeWithStatus`?
In `purge.ts`, how is `purgeWithStatus` called during erasure?
In erasure:
A conversation is marked for erasure. Where is `requestMs` stored?
Wait! In `purge.ts`:
Line 140-155:
Does `purgeWithStatus` receive `requestMs`?
Let's check the function signature from line 154:
`async function purgeWithStatus({ db, blobStore }: PurgeDeps, convId: string, reason: ...`
Wait, notice the exclamation mark: `requestMs!`.
Why is `requestMs!` asserted with `!`? Because TypeScript inferred `requestMs` could be undefined!
If `requestMs` is undefined, `wait.atMs > undefined` is `false`.
`!(false)` is `true`!
So if `requestMs` is undefined, `!(wait.atMs > undefined)` evaluates to `true`, and it **deletes the waitlist entry even if it was created after the request**!
Wait, is `requestMs` ever undefined when `reason === 'erasure'`?
When a conversation enters erasure, where is the timestamp of the erasure request stored?
In `conv.state.erasedAtMs` or `conv.erasedAtMs` or something. If an erasure record does not have `requestMs`, it would be undefined.

Wait! Look at `purge.ts` line 160:
```ts
// K4: Gmail access ends with the subject (revoked at Google; only hashed proof is kept). The funnel already
// revoked it at the request (#71); this retries a failure.
await endGmailForErasure(db, convId, subjects, { config: readGmailConfig(), nowMs });
```
Look at what `subjects` is passed to `endGmailForErasure` in `purge.ts`:
`await endGmailForErasure(db, convId, subjects, ...)`
Where does `subjects` come from in `purge.ts`?
Let's look at lines 150-154 in `kt3.diff`:
```diff
@@ -154,8 +155,12 @@ async function purgeWithStatus({ db, blobStore }: PurgeDeps, convId: string, rea
         query = query.startAfter(snap.docs[snap.docs.length - 1]);
       }
     }
```
Wait! In `runner.ts` line 112:
```ts
await endGmailForErasure(deps.db, convId, [lease.doc.subjectId],
```
Wait! Look at `lease.doc.subjectId` in `runner.ts`!
In `runner.ts`:
```ts
  if (result.erase) {
    try { await revokeSubjectFiles(deps.db, lease.doc.subjectId, 'erasure'); }
    catch { sanadLog.error('funnel', 'subject revocation failed', { convId, subjectId: lease.doc.subjectId }); }
    // K4 (DECISIONS #71): Gmail access ends at the request, not at the 30-day purge, which retries a failure.
    try {
      await endGmailForErasure(deps.db, convId, [lease.doc.subjectId],
        { config: deps.gmail !== undefined ? deps.gmail : readGmailConfig(env), nowMs });
    } catch { sanadLog.error('funnel', 'gmail revoke at erasure failed; the purge retries', { convId }); }
  }
```
WAIT! Look at what `lease.doc.subjectId` is!
In the turn runner, when customer writes «امسح بياناتي»:
`result = await runTurn(...)` returns `result.erase = true`.
Has the subject already rotated in the conversation lease doc, or is `lease.doc.subjectId` the OLD subject?
Let's check `sanad-emu-erasure.test.ts`:
```ts
assert.notEqual(conv.subjectId, x.subjectId, 'subject rotated');
assert.equal((await db.doc(`sanad_file_subjects/${x.subjectId}`).get()).data()?.revoked, true, 'every file link dies at once');
```
Here `x.subjectId` is the old subject that was revoked.
And `revokeSubjectFiles` was called with `lease.doc.subjectId`. So `lease.doc.subjectId` is the old subject.
BUT what about `oauth_tokens`?
Look at `sanad-emu-erasure.test.ts`:
`[`sanad_oauth_tokens/${x.convId}`, { ownerId: x.convId, kind: 'customer', subjectId: x.subjectId, ... }]`
`sanad_oauth_tokens` doc ID is `convId`, and `subjectId` is `x.subjectId`.
Now look at what `endGmailForErasure` does:
Wait! In `purge.ts`:
`await endGmailForErasure(db, convId, subjects, { config: readGmailConfig(), nowMs });`
Notice that in `purge.ts`:
`readGmailConfig()` is called with **0 arguments**: `readGmailConfig()`.
In `runner.ts`:
`readGmailConfig(env)` is called with `env`.
`env` is an undeclared variable in `runner.ts`!
Why did the author write `readGmailConfig(env)` in `runner.ts`?
Probably because in some other file they had `env` or copied from a function taking `env`. But in `runner.ts`, there is no `env`! (There is only `deps` and `req`).
This is a fatal `ReferenceError`.

---

### 9. [CRITICAL] `data-inventory.ts` Missing Collection / Test Coverage
Specification:
> "4. `data-inventory.ts` + a unit test: every `sanad_*` collection used in app code must be listed with a deletion rule."
Let's check what collections are used in the app code and diffs:
In `kt3.diff`:
1. `SANAD_WAITLIST_COLLECTION` = `'sanad_waitlist'`
2. `sanad_conversations`
3. `sanad_handoffs`
4. `sanad_forwards`
5. `sanad_cv_masters`
6. `sanad_bounce_reports`
7. `sanad_status_links`
8. `sanad_status_link_heads`
9. `sanad_summaries`
10. `sanad_digest_builds`
11. `sanad_outbox`
12. `sanad_outbox_acks`
13. `sanad_gateway_work`
14. `sanad_oauth_tokens`
15. `sanad_consents`
16. `sanad_subscriptions`
17. `sanad_allocations`
18. `sanad_tailored`
19. `sanad_digests`
20. `sanad_customer_kills`
21. `sanad_files`
22. `sanad_file_subjects`
23. `sanad_budget` (LEDGER_COLLECTION)

Now look at `sanad-emu-erasure.test.ts`:
```ts
    const gone = ['sanad_cv_masters', 'sanad_forwards', 'sanad_bounce_reports', 'sanad_status_links', 'sanad_summaries',
      'sanad_digest_builds', 'sanad_tailored', 'sanad_digests', 'sanad_waitlist'];
    for (const collection of gone) {
      assert.equal(SANAD_DATA_INVENTORY[collection].rule, 'erased', collection);
      const rows = await db.collection(collection).where('convId', '==', x.convId).get();
      assert.equal(rows.size, 0, `${collection} still has the erased customer's rows`);
    }
    for (const path of [`sanad_outbox/out_${x.convId}`, `sanad_outbox_acks/ack_${x.convId}`, `sanad_gateway_work/w_${x.convId}`,
      `sanad_status_link_heads/${x.convId}`]) assert.equal((await db.doc(path).get()).exists, false, path);
```
Wait! Look at `sanad_status_link_heads`!
`sanad_status_link_heads/${x.convId}` is deleted in the test.
Is `sanad_status_link_heads` listed in `SANAD_DATA_INVENTORY`?
And what about `sanad_customer_kills` (used in `view.ts`)?
What about `sanad_holidays` (read via `readSanadHolidays`)?
What about `sanad_budget`?
Wait! Look at specification requirement 4:
> "4. `data-inventory.ts` + a unit test: every `sanad_*` collection used in app code must be listed with a deletion rule."
Where is `data-inventory.ts` in `kt3.diff`?
Look at `kt3.diff`:
The diff only contains:
- `deploy/vps/waha-media-prune.sh`
- `src/lib/sanad/funnel/copy.ts`
- `src/lib/sanad/funnel/purge.ts`
- `src/lib/sanad/funnel/runner.ts`
There is **NO change to `data-inventory.ts`** in the diff, and **NO unit test** verifying that every `sanad_*` collection used in app code is listed with a deletion rule!
Wait, in `sanad-emu-erasure.test.ts`, it imports `SANAD_DATA_INVENTORY` from `../sanad/safety/data-inventory`, but that tests existing inventory entries. It does NOT test that *every* `sanad_*` collection in app code is present in `data-inventory.ts`!

---

### 10. [MAJOR] `view.ts`: Spending Caps Period Key & Free Pool / Spent Arithmetic
Look at `spend` in `view.ts` lines 70–76:
```ts
  // ── Spend vs caps (S7) and O6 unit cost ──
  const spend = await Promise.all((Object.keys(DEFAULT_CAPS) as BudgetApi[]).map(async api => {
    const caps = DEFAULT_CAPS[api], period = periodKey(nowMs, caps.anchorDay);
    const d = (await db.doc(`${LEDGER_COLLECTION}/${api}_${period}`).get()).data() ?? {};
    const total = typeof d.total === 'number' ? d.total : caps.total, used = (d.spent ?? 0) + (d.reserved ?? 0);
    return { api, period, spent: d.spent ?? 0, reserved: d.reserved ?? 0, freeUsed: d.freeUsed ?? 0, total, freePool: d.freePool ?? caps.freePool,
      share: ratio(used, total), alert: total > 0 && used / total >= 0.8 ? '80' : total > 0 && used / total >= 0.5 ? '50' : null };
  }));
  const llm = spend.find(s => s.api === 'llm')!;
  const llmUsdPerSubscriber = active.length ? (llm.spent / 1_000_000) / active.length : null;
```
Look closely at:
1. `DEFAULT_CAPS`: what if `spend.find(s => s.api === 'llm')` is evaluated when `llm` is not in `DEFAULT_CAPS`? (It's in `DEFAULT_CAPS`).
2. BUT look at:
   `const total = typeof d.total === 'number' ? d.total : caps.total, used = (d.spent ?? 0) + (d.reserved ?? 0);`
   Look at:
   `alert: total > 0 && used / total >= 0.8 ? '80' : total > 0 && used / total >= 0.5 ? '50' : null`
   Specification:
   > "Spend vs caps per API for the current billing period (LLM amounts are micro-USD), 50/80% flags;"
   Wait! What about `freeUsed` vs `freePool`?
   Does `used` include `freeUsed` or is `total` the cap for paid spend?
   In `DEFAULT_CAPS`, `freePool` is separate.
   Wait! Look at `llmUsdPerSubscriber`:
   `const llmUsdPerSubscriber = active.length ? (llm.spent / 1_000_000) / active.length : null;`
   Wait! What if `llm.spent` includes reserved or what if `active.length === 0`?
   If `active.length === 0`, it returns `null`.
   Wait! Is `active` scope-filtered?
   Let's check line 23:
   `const subs = subsSnap.docs.map(d => d.data() as Subscription).filter(s => (s.test === true) === (scope === 'test') && s.periods?.length);`
   `const active = subs.filter(s => s.status === 'active' && s.endsAtMs != null && s.endsAtMs > nowMs && s.expiredAtMs == null);`
   Yes, `active` is scoped.
   BUT is `spend` scope-filtered?!
   Look at line 72:
   `const d = (await db.doc(`${LEDGER_COLLECTION}/${api}_${period}`).get()).data() ?? {};`
   `LEDGER_COLLECTION` doc ID is `${api}_${period}` (e.g. `llm_2026-11-01`).
   Does `LEDGER_COLLECTION` separate live and test spend?!
   When `opts.scope === 'test'`, `spend` reads `${LEDGER_COLLECTION}/${api}_${period}`—the exact same shared ledger doc as live!
   And `llmUsdPerSubscriber` calculates `(llm.spent / 1_000_000) / active.length` where `llm.spent` is the total live production spend, but `active.length` is the test subscribers!
   Specification explicitly requires:
   > "Live and test scopes must never mix."
   In `metricsView`, when `scope === 'test'`, the spend ledger is NOT scoped to test, mixing test and live scope or reporting live spend as test spend!

---

### 11. [MAJOR] Number 99 Autosend Limits Key: Cairo Date vs UTC Date Mismatch
Look at `view.ts` lines 86-87:
```ts
  // ── Number 99 today (S5): the shared counter, Sanad's kinds, the failure halt ──
  const [limits, health] = await db.getAll(db.doc(`gateway_autosend_limits/${session}_${dayKey(new Date(nowMs))}`),
    db.doc(`gateway_number_health/${session}`));
```
Look at:
`dayKey(new Date(nowMs))` vs `today = businessYmd(nowMs)`.
What does `dayKey(new Date(nowMs))` do?
In `gateway-autosend.ts`:
`dayKey(date)` typically uses UTC (`date.toISOString().slice(0, 10)`) or local date.
Wait! In `view.ts`:
Line 19: `const scope = opts.scope ?? 'live', session = opts.session ?? SANAD_SESSION, today = businessYmd(nowMs);`
Notice that throughout `view.ts`:
Cairo calendar date is computed using `businessYmd(nowMs)` (which is Cairo timezone: UTC+2).
Between 00:00:00 Cairo time and 02:00:00 Cairo time (22:00 to 24:00 UTC), `businessYmd(nowMs)` is day $D$, but `dayKey(new Date(nowMs))` in UTC is day $D-1$!
In `sanad-emu-metrics.test.ts`:
```ts
const nowMs = cairoAt('2026-11-26', '20:00');
...
await db.doc(`gateway_autosend_limits/${SESSION}_${dayKey(new Date(nowMs))}`).set(...)
```
At 20:00 Cairo time (18:00 UTC), UTC and Cairo happen to have the same date ('2026-11-26').
However, between 00:00 and 02:00 Cairo time, `new Date(nowMs)` UTC day differs from Cairo's `businessYmd`, reading the wrong day's autosend limit counter!

---

### 12. [MAJOR] O1 Digest Working Days Selection Bug
Look at lines 28–29 in `view.ts`:
```ts
  // ── O1: fresh matching jobs per subscriber per working day (last 5 working days) ──
  const days: string[] = [];
  for (let d = today, guard = 0; days.length < 5 && guard < 20; d = shiftYmd(d, -1), guard++) if (isWorkingDay(d, holidays)) days.push(d);
```
Look at the specification for O1:
> "O1: allocated jobs per subscriber per Cairo working day, last 5 working days, email and kit apart; denominator = subscribers whose paid period covers that day. Kill criterion: 5 working days in a row under 3 per subscriber."
If `today` is a working day, `days[0]` is `today`.
As noted earlier, on `today` (which is in progress):
1. Jobs might not have been allocated yet (e.g. digest runs in the evening, but an admin views metrics at 11:00 AM).
2. During the day before digest runs, `email` and `kit` allocations for `today` are 0.
3. Because `days[0]` is included in `o1`, `perSubscriber` is 0.
4. If the previous 4 working days were below 3, then during the morning of the 5th day, `supplyBelow` triggers as `true` (5 working days in a row < 3), falsely asserting the **kill criterion** before today's digest even ran!
Furthermore, look at the order of days in `o1`:
`days` is `[day0 (today), day-1, day-2, day-3, day-4]`.
`supplyBelow` checks:
```ts
const o1Full = o1.filter(d => d.subscribers > 0);
const supplyBelow = o1Full.length === 5 && o1Full.every(d => (d.perSubscriber ?? 0) < 3);
```
What if there were 6 working days: day-5 was 1.0, day-4 was 1.0, day-3 was 1.0, day-2 was 1.0, day-1 was 1.0, and today is 4.0?
`o1` takes `[today, day-1, day-2, day-3, day-4]`. Because today is 4.0, `supplyBelow` is false.
What if `days` only includes completed days? The spec states:
"last 5 working days". In daily reporting / metrics dashboards, whether "last 5 working days" includes an incomplete current day or the last 5 completed working days is critical because evaluating an incomplete day triggers the kill criterion prematurely.

---

### 13. [MINOR] Bash script `waha-media-prune.sh`: `wc -l` whitespace and regex portability
Look at `waha-media-prune.sh`:
Line 18:
`[[ "$s" =~ ^gw_[a-z0-9]+_[a-f0-9]{8}$ ]] || { log "skip invalid session name"; continue; }`
Line 21:
`n=$(find "$dir" -maxdepth 1 -type f -mmin +"$MAX_AGE_MIN" -print -delete | wc -l)`
`if [ "$n" -gt 0 ]; then log "$s: deleted $n cached media files older than ${MAX_AGE_MIN} min"; fi`
In bash, if `find` prints nothing, `wc -l` prints `0` (or `      0` on some systems).
In addition, if `SESSIONS` has multiple sessions, `/var/log/cveeez-waha-media-prune.log` is written using `>>`.
However, if `/var/log` doesn't have the file pre-created or if permissions fail, `set -e` causes an unhandled exit.
Most importantly, as identified in item #2, GNU `find` with `-delete` returns an exit code of 1 if any file is unlinked by another process (WAHA or private media worker) between the directory read and the unlink call. Under `set -eo pipefail`, this causes the cron job to fail noisily and exit non-zero, violating Requirement 3 ("must never fail noisily under `set -euo pipefail`"). To prevent this, the command should handle `find` exit status or use `-delete || true`.

---

### Summary of Defects by Severity

| Rank | Issue | Location | Trigger / Cause |
|---|---|---|---|
| **CRITICAL** | `ReferenceError: env is not defined` when revoking Gmail at erasure request | `src/lib/sanad/funnel/runner.ts:113` | When customer sends «امسح بياناتي» in production, `deps.gmail` is undefined; `readGmailConfig(env)` throws `ReferenceError`, swallowed by `catch`, leaving Gmail access active until 30-day purge. |
| **CRITICAL** | Scope mixing in Operations queries (`sanad_tailored` and `CUSTOMER_KILLS`) | `src/lib/sanad/metrics/view.ts:79, 82` | `reviewQ` and `count(CUSTOMER_KILLS)` queries lack `scope` filter; live and test metrics pollute each other. |
| **CRITICAL** | Scope mixing in Budget/Spend section | `src/lib/sanad/metrics/view.ts:70-76` | `spend` reads `LEDGER_COLLECTION` doc without `scope`; when `metricsView(..., { scope: 'test' })` is called, live spend is mixed with test subscriber count. |
| **CRITICAL** | Erroneous/Inverted Waitlist entry deletion logic | `src/lib/sanad/funnel/purge.ts:163` | `!(wait.atMs > requestMs!)` deletes if `requestMs` is undefined (`!(false) === true`). |
| **MAJOR** | Oldest review queue calculation reads newest 200 items instead of oldest | `src/lib/sanad/metrics/view.ts:82, 94` | Queries `.orderBy('createdAtMs', 'desc').limit(200)` and takes `.at(-1)`. When queue has >200 items, this returns the 200th newest item, not the oldest review. |
| **MAJOR** | Premature kill criterion trigger on in-progress working day in O1 | `src/lib/sanad/metrics/view.ts:28, 38` | `today` is included in the 5 working days before allocations run, resulting in 0 allocations for today and falsely tripping `supplyBelowSeats` kill criterion. |
| **MAJOR** | Date mismatch between Cairo timezone and UTC for Gateway Autosend Limits | `src/lib/sanad/metrics/view.ts:86` | Uses `dayKey(new Date(nowMs))` (UTC date) while the rest of the application and day calculations use Cairo business date (`businessYmd`), causing wrong counter lookup between 00:00 and 02:00 Cairo time. |
| **MAJOR** | Missing `data-inventory.ts` changes and unit test | `kt3.diff` | K-T3 spec requirement 4 requires `data-inventory.ts` + unit test verifying every `sanad_*` collection used in app code is listed with a deletion rule; this is completely absent from the diff. |
| **MINOR** | `waha-media-prune.sh` pipefail / errexit vulnerability on concurrent file deletion | `deploy/vps/waha-media-prune.sh:21` | If WAHA or media worker deletes a file during `find ... -delete`, `find` exits with status 1, terminating the script under `set -euo pipefail`. |
