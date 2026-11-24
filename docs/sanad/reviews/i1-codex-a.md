VERDICT: needs-changes
SAFE FOR STAFF TESTING (dry): no — dry mode still stores CV data, and the retention defect below can preserve it indefinitely.

## Findings

### A1 [major] Lossy normalization verifies different claims

**Where:** `src/lib/sanad/cv/verbatim.ts:17`

**Input:** Source skill `C++`, model skill `C#`; or source email `ali.hassan@example.com`, model email `ali-hassan@example.com`.

**Wrong result:** Each pair normalizes identically. The changed skill or contact becomes `verbatim: true`, with no review required when the remaining clauses pass. Similarly, `1.5 million` and `1-5 million` compare equal.

**Fix:** Preserve meaningful punctuation, especially within identifiers and numbers. Separate search normalization from the strict evidence comparison used to grant `verbatim: true`.

### A2 [major] Removing a qualification can create a verified credential

**Where:** `src/lib/sanad/cv/verbatim.ts:30`; `src/lib/sanad/cv/extract-master.ts:42`

**Input:** Use the accountant fixture containing `CMA in progress`, but return certification name `CMA`.

**Wrong result:** `CMA` is a whole-token substring, so the parser marks the completed-credential claim `verbatim: true`. Likewise, title `Senior Accountant` passes against `Assistant to the Senior Accountant`.

**Fix:** Verify complete assertions and preserve their qualifiers. A shortened credential or title must require review unless its complete source field supports that assertion.

### A3 [major] PDF fallback accepts genuinely reversed content

**Where:** `src/lib/sanad/cv/verbatim.ts:25`; `src/lib/__tests__/sanad-cv-master.test.ts:114`

**Input:** `verbatimChecker('2019 - 2023', true, '2019 - 2023')('2023 - 2019')`.

**Wrong result:** Returns `true`. An extracted `exp_dates` clause can therefore print the reversed range as verified; date parsing returning null does not reject it.

The existing English reversal test omits `pdfText`, so it passes while missing this path.

**Fix:** Permit reordering only when supported by PDF direction/geometry evidence. Do not unconditionally reverse every PDF line, including English and numeric lines.

### A4 [major] Clauses can be reassigned to the wrong experience

**Where:** `src/lib/sanad/cv/extract-master.ts:24`; `src/lib/sanad/cv/extract-master.ts:34`

**Input:** Source has `Junior Engineer / SmallCo / 2019–2020` and `Senior Engineer / LargeCo / 2021–2024`. The model swaps the two companies while copying every string exactly.

**Wrong result:** Every clause is `verbatim: true`, and `validateMaster` accepts the result. The master now claims senior employment at SmallCo.

**Fix:** Preserve source spans and parent-item provenance. Validate title, employer, dates and bullets against the same source experience rather than searching the entire document independently.

### A5 [major] Corrections are not restricted to the customer’s target

**Where:** `src/lib/sanad/cv/correct-ops.ts:58`; `src/lib/sanad/cv/correct-ops.ts:62`

**Input:** Master has x1 company `OldCo` and x2 company `OtherCo`. Customer says `Change OldCo to NewCo`; model returns a replacement targeting x2’s company clause with text `NewCo`.

**Wrong result:** x2 changes, x1 remains unchanged, and the replacement is `verbatim: true`. An unrelated delete operation is also accepted merely because its clause ID exists.

**Fix:** Bind operations to resolved customer targets and reject changes outside that set. Ambiguous targets should require clarification or explicit confirmation of the proposed scoped changes.

### A6 [major] An unseen replacement PDF can be approved

**Where:** `src/lib/sanad/funnel/engine.ts:314`; `src/lib/sanad/funnel/engine.ts:348`; `src/lib/sanad/cv/store.ts:76`

**Input:** Customer requests a correction to v1. v2 is saved and queued while the WhatsApp number is halted. Before v2 is sent, a delayed `1 تمام` arrives.

**Wrong result:** The funnel supplies v2’s hash to `approveMaster`, and the customer becomes `active`. Approval checks neither transmission of v2’s PDF nor whether the inbound followed its review prompt.

**Fix:** Record the transmitted review version, hash, PDF and send time. Accept approval only for that review, after its PDF was sent; invalidate pending older review messages when content changes.

### A7 [major] Existing active states bypass the master gate

**Where:** `src/lib/sanad/funnel/engine.ts:23`; `src/lib/sanad/funnel/engine.ts:647`; `src/lib/sanad/alloc/ledger.ts:23`

**Input:** Load a v1 state with `stage: 'active'`, a confirmed profile and an active subscription, but no master. Alternatively, revoke the PDF of an already active customer.

**Wrong result:** Migration preserves `active` without checking approval. Allocation accepts that stage without reading the master, its current approval or its PDF. Reservations can therefore run without the required gate.

**Fix:** Reconcile legacy active states through master review. Recheck current master approval and active subject-owned PDF inside allocation’s authoritative transaction.

### A8 [major] Master PDFs bypass both validation engines

**Where:** `src/lib/sanad/funnel/master-services.ts:37`; `src/lib/sanad/cv/render-master.ts:40`; `src/lib/__tests__/sanad-emu-funnel-flow.test.ts:60`

**Input:** Build an ordinary master on a host without Poppler. Another concrete case is the emulator renderer returning unrelated `tinyPdf(3)` bytes for a five-year profile.

**Wrong result:** The PDF is stored, offered for review and approvable without calling either PDF gate. Missing text, extra text, clipping and engine unavailability cannot block this path. `overPageLimit` is also ignored.

The emulator reaches `active` despite its rendered bytes being unrelated to the corrected master.

**Fix:** Run both engines against the expected master text before attachment. Fail closed on missing binaries, disagreement and applicable page-limit failures.

### A9 [major] Retrying a crashed correction can apply it twice

**Where:** `src/lib/sanad/funnel/master-services.ts:67`; `src/lib/sanad/funnel/runner.ts:73`

**Input:** Customer requests `Add AutoCAD`. Save v2 containing the added skill, then crash before `commitTurn`. Redeliver the same inbound, with the model returning the same add operation.

**Wrong result:** The inbound has no committed dedup marker. Correction reads v2 and adds another AutoCAD clause, producing v3 with duplicate skills. Structural validation permits both distinct clause IDs.

**Fix:** Give master mutations a durable inbound idempotency key. Persist that key and the resulting master atomically, and return the existing result on replay rather than applying operations again.

### A10 [major] Final document guard misses revocation after the file read

**Where:** `src/lib/sanad/gateway/dispatch.ts:283`; `src/lib/sanad/gateway/dispatch.ts:290`

**Input:** Dispatch a valid document. After `readFileForSubject` returns, revoke its file while the final `check(false)` is awaiting `runtimeFresh()`.

**Wrong result:** The final check reads runtime, ownership and outbox state, but not file or subject metadata. It returns true and sends the already-buffered PDF after revocation.

The document tests revoke before entering the file-read guard, leaving this interval uncovered.

**Fix:** Include the file’s active status, subject ownership, current conversation subject and subject revocation barrier in the final authorization transaction.

### A11 [major] Intake truncation silently removes claim qualifiers

**Where:** `src/lib/sanad/funnel/engine.ts:150`

**Input:** A valid text CV whose first 11,997 characters end immediately before `CMA in progress`, placing `CMA` at characters 11,998–12,000.

**Wrong result:** Intake stores only the prefix ending in `CMA`. The master model never sees `in progress`; copying the remaining credential produces `verbatim: true` and no truncation warning because verification uses the already-truncated source.

**Fix:** Reject oversized input or preserve the complete source and process bounded, complete assertions. Never silently cut a claim before creating its verification source.

### A12 [major] Expired subscribers’ masters escape retention forever

**Where:** `src/lib/sanad/funnel/purge.ts:110`; `src/lib/sanad/funnel/purge.ts:208`; `src/lib/sanad/funnel/engine.ts:440`

**Input:** A subscriber expires, then sends no messages for 120 days.

**Wrong result:** Expiry retains `state.paid`. Both retention checks exempt any non-null `paid` value, so the former subscriber’s master, source CV and PDFs never reach the deletion code.

**Fix:** Base the exemption on current subscription entitlement, including expiry, rather than whether the customer has ever paid.

### A13 [minor] A retired subject’s master blocks a fresh start

**Where:** `src/lib/sanad/funnel/master-services.ts:48`; `src/lib/sanad/cv/store.ts:40`

**Input:** Erase a conversation containing a master, then start again and submit a new CV before the daily physical purge runs.

**Wrong result:** The conversation has a fresh subject, but `buildMaster` reads the retired subject’s master and attempts to save over it. `saveMasterVersion` returns `subject_mismatch`; repeated attempts eventually hand off instead of producing the new master.

**Fix:** Allow atomic replacement of a master belonging to a provably revoked, retired subject, while retaining that subject’s pending file-deletion obligations.