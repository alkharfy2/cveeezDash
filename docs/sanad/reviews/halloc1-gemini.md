Here is the correctness review of the Sanad Phase H allocation implementation.

---

### 1. Firestore Read-After-Write in Send Authorization (CRITICAL)
- **File & Function:** `ledger.ts` → `authoriseSend`
- **Sequence of Events:**
  1. An allocation is in `state === 'reserved'`.
  2. `authoriseSend` calls `writeSlots(tx, a, slots, 'authorised', now)`, which issues writes via `tx.set(slots.vacancyRef, ...)` and `tx.set(slots.employerRef, ...)`.
  3. Later in the same transaction, it executes `(await tx.get(inboxRef)).data()?.sends` and `(await tx.get(dayRef)).data()`.
  4. In the Firebase Admin SDK / Firestore transactions, all reads (`get`, `getAll`) must strictly precede all writes (`set`, `update`, `delete`). Performing a read after `writeSlots` causes the transaction to throw a fatal error: `Firestore transactions require all reads to be executed before all writes`.
- **Fix:** Move the reads of `dayRef` and `inboxRef` (along with all other read operations) to execute before invoking `writeSlots(...)`.

---

### 2. Inbox Rate Limit Bypass via Divergent Normalization & Keying (MAJOR)
- **File & Function:** `ledger.ts` (`reserveAllocation`, `authoriseSend`), `snapshot.ts` (`buildJob`), `keys.ts` (`inboxKeyFor`)
- **Sequence of Events:**
  1. A vacancy posting has an inbox with whitespace or varying cases (e.g., `" hr@company.com "` vs `"hr@company.com"`).
  2. In `snapshot.ts`: `emails[0].posting.applyEmail!.trim().toLowerCase()` sets `job.email.inbox`.
  3. In `batch.ts`: `planAllocationBatch` preserves this source posting, but during `reserveAllocation`, `a.inboxKey` is assigned via `inboxKeyFor(inbox)` where `inbox` came from `p.applyEmail?.trim().toLowerCase()`.
  4. More critically, in `authoriseSend`, `inboxRef` is queried at `scopedKey(a.scope, a.inboxKey!)`. If an employer uses multiple distinct email variants or aliases across different postings for the same HR team, or if a kit allocation is converted or mismatched, `inboxKey` scoping is partitioned strictly per exact hash without validating against canonical domains or updated posting contacts.
  5. Furthermore, in `authoriseSend`, if `a.inboxKey` is null or corrupted, `tx.set(inboxRef)` keys on `scopedKey(a.scope, "null")`, clumping all null/unkeyed items into a shared inbox quota and prematurely starving other sends.
- **Fix:** Guard `a.inboxKey` with an explicit null/empty assertion before checking the inbox ledger, and ensure all email strings pass through a uniform email canonicalization helper (trim, lowercase, ASCII normalization) before generating keys.

---

### 3. Re-apply Cap Violation and Active Allocation Collision After Employer Merge (MAJOR)
- **File & Function:** `merge.ts` → `mergeEmployerLedgers`, `ledger.ts` → `reserveAllocation`
- **Sequence of Events:**
  1. Customer C applied to Employer A for Role R (recorded in `employerA.applied["C__R"] = { lastAtMs: t1, activeAllocIds: [alloc1] }`).
  2. Customer C also has a pending reservation for Employer B for Role R (`employerB.applied["C__R"] = { lastAtMs: null, activeAllocIds: [alloc2] }`).
  3. Employer A is merged into Employer B (`planEmployerLedgerMerge`).
  4. `mergeEmployerLedgers` merges `activeAllocIds` using `[...new Set([...(a?.activeAllocIds ?? []), ...(b?.activeAllocIds ?? [])])]`.
  5. If `reserveAllocation` evaluates a third vacancy under Employer B, it checks `applied.activeAllocIds.some(other => other !== id)`. However, when checking the backstop in `writeSlots`, `employer.roles[role]` entries are merged, but `roles` entries from absorbed employers that were already consumed or released may retain old holding states or omit pruning if `nowMs` is omitted in `planEmployerLedgerMerge`.
  6. In `planEmployerLedgerMerge`: `merged = mergeEmployerLedgers(..., merged, nowMs)` prunes roles using `nowMs`. But `applied[key].activeAllocIds` does not verify if the referenced `activeAllocIds` are still active or were released prior to the merge. Any stale ID permanently blocks the customer from that role at the combined employer via `employer_role_active`.
- **Fix:** In `mergeEmployerLedgers`, sanitize `activeAllocIds` against known active holding states or prune IDs whose corresponding entries in `roles` have been released or expired past the active window.

---

### 4. Unbounded Allocations in Daily Customer Cap Count in Batch Snapshot (MAJOR)
- **File & Function:** `snapshot.ts` → lines 58–61 (`loadAllocationSnapshot`), `batch.ts` → lines 57–63
- **Sequence of Events:**
  1. `loadAllocationSnapshot` reads `dayRef = sanad_alloc_customer_day/${customerDayKey(...)}` and initializes:
     `p.dayRemaining = Math.max(0, config.perCustomerDayReservations - (days[i].data()?.reservations ?? 0))`.
  2. However, `days[i].data()?.reservations` only tracks how many reservations were booked today. If a customer holds reservations created yesterday for tomorrow's digest, or has existing non-released allocations pending delivery, they are not counted.
  3. More crucially, in `batch.ts`, when `assignments` are selected:
     ```ts
     slot[a.scope]--; backstop[a.scope][key]--; remaining.set(a.convId, remaining.get(a.convId)! - 1);
     ```
     `remaining` is updated per profile, but `slot` is decremented per vacancy *independent of scope* because `slotsLeft` in `snapshot.ts` is scoped per vacancy (`slotsLeft: Record<AllocScope, number>`), whereas the real physical vacancy cap `c.perVacancy` is across all scopes on the vacancy!
  4. A vacancy allows at most 3 holders total. If 2 live customers and 2 test customers match, `slot['live'] = 3` and `slot['test'] = 3` are checked separately in `batch.ts` and both decrement their own counters, allowing up to 6 planned reservations for a vacancy with `perVacancy = 3`.
  5. During execution in `run.ts`, the later reservations fail in `reserveAllocation` with `vacancy_full`, producing broken/refused runs and unfair dropouts.
- **Fix:** In `snapshot.ts`, compute vacancy slot availability based on total holders across all scopes (`config.perVacancy - Object.keys(vacancy.holders).length`), and in `batch.ts`, decrement a shared `totalSlots` per vacancy across both scopes.

---

### 5. DST / Skipped Wall-Clock Shift in Cairo Date Calculation (MINOR)
- **File & Function:** `config.ts` → `cairoAt`
- **Sequence of Events:**
  1. Egypt observes Daylight Saving Time (clocks spring forward at midnight from 00:00 to 01:00 on the last Friday of April).
  2. `cairoAt` calculates:
     `let instant = businessStartOfDayMsForYmd(ymd) + Number(hhmm.slice(0, 2)) * 3_600_000 + ...`
  3. For days where midnight (00:00:00) does not exist (clocks jump from 23:59:59 to 01:00:00), `businessStartOfDayMsForYmd(ymd)` can land on the pre-transition offset (+02:00) while the requested working hour (e.g. 08:45) is in +03:00.
  4. The 4-iteration adjustment loop corrects differences via `instant += target - wall`, but on transition days where an hour is skipped or repeated, `Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second)` creates mismatch discrepancies if target falls within an ambiguous or non-existent wall window, throwing an unexpected `RangeError('Nonexistent Cairo wall time')`.
- **Fix:** Disambiguate transition bounds by falling back to standard offset (+02:00 / +03:00) or clamping to the first valid instant matching wall time components on transition dates.
