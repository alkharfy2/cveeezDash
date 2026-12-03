Firestore emulator CI transaction failure investigation
======================================================

The demonstrated defect is an emulator/SDK error-classification mismatch. The
emulator can close a transaction and reject its next read with code 3 and details
`Transaction is invalid or closed.` Firestore 7.11.6 retries code 3 only when the
message contains `transaction has expired`. Consequently this emulator response
escapes `runTransaction` immediately, even if its attempt budget remains.

This reproduces the reported error independently of application logic. It does
not establish which timeout or lock race occurred in the historical CI failures:
their emulator debug logs and transaction timings were not available. Contention
under CI load remains the likely trigger, rather than a demonstrated fact.

Evidence checked in the installed dependencies (versions match package-lock):

- `@google-cloud/firestore` 7.11.6, `build/src/transaction.js`:
  `isRetryableTransactionError` accepts ABORTED, but code 3 requires the expiration
  wording above. `rollback` clears `_transactionIdPromise`; the next attempt's
  first read uses new transaction options with `retryTransaction` referring to
  the preceding ID. This is a request for a **new** transaction, not reuse of the
  old ID as the active transaction. Subsequent reads in an attempt use that
  attempt's returned ID.
- Firebase CLI 14.15.2, `lib/emulator/commandUtils.js`: `emulators:exec` supplies
  GCLOUD_PROJECT and the emulator endpoint to the child before spawning it. The
  Firestore constructor consumes FIRESTORE_EMULATOR_HOST and sets `ssl: false`.
  Its insecure transport uses `Bearer owner`. Both affected suites import the
  guard before constructing clients and supply explicit project IDs.
- The cached Firestore emulator 1.20.2 JAR was inspected with `javap -c -p`.
  `EmulatorTransactionManager.reuseExisting` produces the exact BAD_REQUEST
  message above if the ID is missing or `isAlive` is false. `isAlive` checks
  closed state, transaction age and idle age. `ReactiveLockManager.acquireLocks`
  closes the transaction on a lock timeout before returning a contention error.
  The CLI/JAR exposed no supported transaction-timeout or worker-count flag.
- `scripts/run-tests.mjs` awaits each suite's process close before starting the
  next. Both tests deliberately race operations on shared documents. The
  allocation reservation/last-slot races and dispatch duplicate-send/daily-cap
  races are awaited; the inspected callbacks await their reads before writes.
  No un-awaited transaction or read-after-write bug was found in these paths.
- google-gax 4.6.1, `build/src/grpc.js`, calls `getUniverseDomain` before accepting
  insecure credentials. google-auth-library 9.15.1 can therefore probe ADC even
  for an emulator client. gcp-metadata 6.1.1 defaults detection retries to zero;
  the guard's HTTP wrapper throws synchronously. The guard previously removed
  inherited metadata settings, including METADATA_SERVER_DETECTION. The warnings
  alone do not prove credential initialization inside a transaction or long
  delays. Five fresh auth checks measured about 7 ms total before, 6 ms after,
  with 5 versus 0 MetadataLookupWarnings.

Firebase documents incomplete emulator transaction behavior and potentially slow
lock release: [Firestore emulator differences](https://firebase.google.com/docs/emulator-suite/connect_firestore#transactions).

The mitigation is confined to test setup. After scrubbing inherited environment,
the guard sets `METADATA_SERVER_DETECTION=none` and, only with a validated loopback
emulator endpoint, installs the transaction compatibility adapter. The adapter
recognizes **only** code 3 plus the exact emulator details inside a read/write
transaction callback, preserves the original error as its cause, and presents
ABORTED to the existing SDK retry loop. Rollback, backoff, default five attempts
and caller-supplied maxAttempts remain SDK-controlled. Read-only transactions,
other errors and assertions retain their original failure behavior. Commit-stage
errors are outside this narrowly scoped callback adapter. The workflow comments
explain the mitigation; there are no suite retries or reduced race assertions.
No production modules, credentials or `.env` files were changed.

Validation used Windows, Node 26.13.0, Java 21.0.10 and emulator 1.20.2. The normal
Firebase command failed on a sandbox config-store write (EPERM). Java could start
the cached emulator directly with the same host/rules/project and English JVM
locale. The normal test runner's tsx/esbuild subprocess was also blocked by
`spawn EPERM`, before any assertion ran (three attempts per requested filter).
For diagnosis, a temporary CommonJS harness used TypeScript's transpileModule
and the repository path alias to execute the unchanged suite sources. These
measurements are not a substitute for the native tsx runner or Ubuntu CI gate.

| Diagnostic run | Before | After |
| --- | --- | --- |
| Allocation suite | 3 passed / 3 (81, 89, 87 s) | 2 passed / 2 (91, 84 s) |
| Gateway dispatch suite | 3 passed / 3 (88, 87, 88 s) | 2 passed / 2 (87, 86 s) |
| Initial 65-second idle followed by tx.get(query) probe | 3 failed / 3, code 3 | 3 passed / 3, each on attempt 2 |
| Retained idle-expiry fixture | 3 failed / 3 in raw mode | 6 passed / 6 over two fixed runs, each on attempt 2 |
| Deliberate two-transaction lock contention, three rounds | 6 passed / 6 through normal ABORTED retries | Not repeated; SDK behavior unchanged |

Neither ordinary suite reproduced the original intermittent failure before the
fix; these counts establish preservation of their assertions, not a measured CI
failure-rate reduction. Both before suites emitted two metadata warnings per run;
every post-fix run emitted zero. The initial expiry probe took 72.4 s raw and
74.5 s fixed. The retained fixture took 72.3 s raw and 74.4 / 73.7 s fixed.
Across the two probes, forced expiry produced 6/6 failures before and 0/9 after.

The focused regression suite uses the real SDK runner without RPCs to verify
recovery, preserved error cause, default and explicit attempt limits (1, 2, 5),
unchanged assertion/other-error/read-only failures, actual read-after-write
validation, the Promise-return contract, idempotent installation and
continued blocking of external fetch/HTTP requests.
It passed after the final adapter changes. The final
`npx tsc --noEmit --incremental false` and `git diff --check` both passed.

An opt-in reproducer is retained at
`src/lib/__tests__/fixtures/firestore-idle-expiry.ts`. Run each command under
`emulators:exec` or against an already running loopback emulator:

```powershell
npx tsx src/lib/__tests__/fixtures/firestore-idle-expiry.ts raw
npx tsx src/lib/__tests__/fixtures/firestore-idle-expiry.ts fixed
```

Each mode runs three transactions concurrently and pauses only their first
attempt for 65 seconds. Raw mode asserts the exact three code-3 failures; fixed
mode asserts success on second attempts and verifies the committed documents.
It intentionally captures the original SDK method before loading the guard;
all clients and network operations are created after the guard is installed.
The fixture is excluded from automatic suite discovery.

Ubuntu CI still needs to establish reliability of the full emulator job under
its own scheduling/load and Node 22. The unchanged requested runner commands
must be run there (or on a local machine that can spawn esbuild). The additional
compatibility warning identifies recovered closed-ID failures; an exhausted
transaction budget still fails the suite.
