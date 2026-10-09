# Phase 7c money ledger — shadow mode

The legacy money writes and API responses remain authoritative. Shadow writes use
append-only create(), deterministic Firestore-safe IDs, a 1500 ms deadline, warnings,
and best-effort daily ledger_health failure counters. No deletion or migration.
Authenticated staff allocations use op.uid; automated hooks use named system actors.

## Writer inventory

| Flow | Status | Mapping |
| --- | --- | --- |
| SMS auto-match / payment-matcher | Hooked | Full receipt; committed clamped task allocation, after transaction |
| Screenshot OCR / payment-analyzer | Hooked | ocr message evidence; applied amount; also night-sale returned task |
| Tasks add-payment | Hooked | manual task/timestamp receipt; token actor |
| Tasks link-payment | Hooked | Existing SMS/Kashier event identity; fresh link allocation only |
| Tasks unlink-payment | Hooked | Negative allocations reversing each original allocation; immutable reversal IDs |
| Kashier webhook | Hooked | Verified successful full receipt; matched task allocation through auto-matcher |
| Bridge payment-confirmed | Hooked | Full gateway amount; actual clamped allocation; funnel target is funnel_conversationId |
| verify-payments-batch | No successful writer exists | Existing route skips every item; unchanged in shadow-only phase |
| Orders initial/manual payment | Hooked | Receipt for every payment; order allocation only when verified |
| Orders verify-payment | Hooked | Same event ID; allocation when owner verifies, token actor |
| Browser quick-create task | not hooked (client write) | Unchanged by reviewer correction; uncovered totals yield client_write_not_hooked |

Task totals are financialPaid; orders use collectedVerified. Both writers use updatedAt.
Reconciliation also includes createdAt for newly created browser tasks. Cairo day queries
identify touched targets; target chunks (in <= 30) read cumulative allocations since
2026-10-01. Queries paginate in batches of 300 without truncating reports. The cron
runs at 23:10 UTC and reconciles the previous Cairo calendar day. Admins can invoke
/api/cron/ledger-reconcile?date=YYYY-MM-DD using their token; cron uses CRON_SECRET.
The admin page shows the latest 14 reports and the full contiguous clean streak.

## Existing receipt timing

payment-analyzer has no 72-hour receipt-age gate. night-sale uses receiptClearlyOld
with a seven-day default. The 72-hour task/order comparison in KPI is separate.
No age policy was added because the corrections require unchanged behavior.

## Backfill

npx tsx scripts/ledger-backfill.mts defaults to read-only; --apply enables writes.
Source receipts are recorded as evidence/events. Orders retain per-payment IDs.
Tasks lack complete payment history, so a deterministic opening balance covers the
legacy cumulative paid total less existing shadow allocations. Run with payment
writers quiesced; reruns reuse immutable opening balances and recover partial writes.
No live backfill or database access was performed during implementation.

## Offline test fallback

When esbuild cannot spawn on Windows, run each standalone suite with:
node scripts/test-typescript-fallback.cjs src/lib/__tests__/ledger.test.ts
The fallback uses TypeScript transpilation with Node registerHooks, without altering
Module._load or require.cache. The new tests use injected writer/query dependencies.
