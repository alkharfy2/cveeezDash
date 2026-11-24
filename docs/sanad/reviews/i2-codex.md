VERDICT: needs-changes

## Items

A1: fixed — Both code points trigger `invisible_chars`; see `src/lib/sanad/cv/claim-scan.ts:7` and `validate.ts:128`.  
A2: fixed — Negation in output or cited text rejects the model piece, preserving the original fallback; `src/lib/sanad/cv/validate.ts:117`.  
A3: fixed — Acronyms require an exact, case-sensitive source word; `src/lib/sanad/cv/claim-scan.ts:58`.  
A4: partly — The planted cases fail, but `summary` still authorizes seniority and degree words; `src/lib/sanad/cv/claim-scan.ts:62`.  
A5: fixed — Dates are scanned atomically, preventing component rearrangement; `src/lib/sanad/cv/claim-scan.ts:88`.  
A6: fixed — Numeric claims retain the minus sign; `src/lib/sanad/cv/claim-scan.ts:89`.  
A7: fixed — `10²` changes under NFKC and triggers `model_unsafe_notation`; `src/lib/sanad/cv/validate.ts:106`.  
A8: fixed — Percentage values are compared independently, producing `percent_changed`; `src/lib/sanad/cv/translate.ts:62`.  
B1: fixed — Destination kinds are checked, with the headline/experience-title exception; `src/lib/sanad/cv/validate-cv.ts:37`.  
B2: fixed — Poppler separately checks punctuation-preserving contact identifiers; `src/lib/sanad/cv/pdf-poppler.ts:101`.  
C1: fixed — Identifier tokens distinguish the planted punctuation changes; `src/lib/sanad/cv/verbatim.ts:54`.  
C2: partly — Plain `CMA in progress` fails, but `CMA (in progress)` still verifies `CMA`; `src/lib/sanad/cv/verbatim.ts:25`.  
C3: fixed — Reversed-line matching requires Arabic in the proposed clause; `src/lib/sanad/cv/verbatim.ts:55`.  
C4: not fixed — A six-line window still verifies swapped fields in compact adjacent experiences; `src/lib/sanad/cv/extract-master.ts:57`.  
C5: partly — Distinct planted targets are checked and captions include changes, but shared words authorize unrelated targets; `src/lib/sanad/cv/correct-ops.ts:60` and `funnel/engine.ts:348`.  
C6: fixed — Intake drops the partial line and propagates `truncated_intake`; `src/lib/sanad/funnel/types.ts:82` and `cv/master.ts:45`.  
D1: fixed — New master renders pass the combined gate before storage; gate failure hands off; `src/lib/sanad/funnel/master-services.ts:42` and `engine.ts:318`.  
D2: fixed — Approval checks the dispatched version/hash and inbound time; dispatcher and simulator set `offered`; `src/lib/sanad/funnel/engine.ts:354`, `runner.ts:64`, `gateway/dispatch.ts:344`.  
D3: fixed — The planted immediate redelivery returns the saved version without reapplying operations; `src/lib/sanad/funnel/master-services.ts:75` and `cv/store.ts:40`.  
D4: fixed — Final authorization transaction re-reads file ownership, current subject and revocation barrier; `src/lib/sanad/gateway/dispatch.ts:180`.  
D5: fixed — Both retention checks use current subscription status and expiry; `src/lib/sanad/funnel/purge.ts:111` and `purge.ts:211`.  
D6: partly — Snapshot checks the funnel flag, but neither snapshot nor reservation verifies authoritative master approval; `src/lib/sanad/alloc/snapshot.ts:53` and `ledger.ts:173`.  
E1: fixed — Reads clear approval and block the specified control/master changes; `src/lib/sanad/cv/application.ts:79`.  
E2: fixed — Approval carryover requires `ready` or `needs_review`; `src/lib/sanad/cv/application.ts:325`.  
E3: fixed — The preparation placeholder retains the previous `cv`; `src/lib/sanad/cv/application.ts:175`.  
F1: fixed — Rejected email requirements produce `needs_review` and `requested_field_unverified`; `src/lib/sanad/cv/application.ts:278`.  
F2: partly — The planted label fails, but including its terminal period permits the following salary sentence’s value; `src/lib/sanad/cv/job-brief.ts:99`.  
F3: partly — Standard instructions resolve, but `Subject: job title` is emitted literally; `src/lib/sanad/cv/requested.ts:49`.  
F4: fixed — The planted bracketed literal retains its punctuation through recovery and validation; `src/lib/sanad/cv/job-brief.ts:106` and `validate.ts:84`.  
F5: fixed — Cached briefs refresh confidentiality and composition suppresses the employer field; `src/lib/sanad/cv/job-brief.ts:136` and `email.ts:28`.  
F6: fixed — Explicit instructions take precedence; tool vocabulary is excluded from prose counting; `src/lib/sanad/cv/job-brief.ts:32`.  
F7: partly — Daily cap and prompt validity are checked, but reservation does not recheck the latest failure time; `src/lib/sanad/cv/job-brief.ts:159`.  
F8: fixed — Matching transient blocks bypass cache reuse; `src/lib/sanad/cv/application.ts:168`.  
F9: partly — Cleanup references survive publication, but upload activation still precedes durable staging; `src/lib/sanad/cv/application.ts:286`.  
F10: fixed — The reader is explicitly display-only; preparation fences current inputs; `src/lib/sanad/cv/application.ts:69` and `application.ts:144`.

## New findings

### N1 [major] Compact experiences still verify swapped employers

**Where:** `src/lib/sanad/cv/extract-master.ts:54`.

**Input:** Source:

```text
Ali Salem
Junior Engineer | SmallCo | 2019-2020
Senior Engineer | LargeCo | 2021-2024
```

Return the same two experiences with companies swapped: Junior Engineer at `LargeCo`, Senior Engineer at `SmallCo`; retain their original dates and empty bullets.

**Wrong result:** Both rows’ anchors occur inside the same six-line window. Every clause remains `verbatim: true`, despite the invented employment relationships.

**Fix:** Bind fields to individual source entries and spans, rather than proximity windows.

### N2 [major] Summary text can still authorize an invented role

**Where:** `src/lib/sanad/cv/claim-scan.ts:62`.

**Input:** Selected summary clause `c1`: `Supported the sales lead.` Model why-me: `I worked as a sales lead.`, citing only `c1`.

**Wrong result:** `summary` is an allowed title kind. Both word coverage and seniority coverage accept the invented Sales Lead role.

**Fix:** Exclude summaries from title/degree evidence and require the relevant role or credential field.

### N3 [major] Parenthesized qualifications disappear from verified credentials

**Where:** `src/lib/sanad/cv/verbatim.ts:25`, `verbatim.ts:37`.

**Input:**

```ts
verbatimChecker('CMA (in progress)', true)('CMA', 'cert_name')
```

**Wrong result:** Returns `true`: the opening parenthesis is treated as a field boundary. Extraction can therefore mark the unqualified credential as verified.

**Fix:** Preserve attached qualification phrases; parentheses and dashes must not automatically terminate credential assertions.

### N4 [major] A shared company word authorizes the wrong correction target

**Where:** `src/lib/sanad/cv/correct-ops.ts:60`.

**Input:** Company clauses `c2 = "ABC Construction"` and `c5 = "XYZ Construction"`. Customer: `Change ABC Construction to NewCo`. Model operation:

```json
{"op":"replace","clauseId":"c5","text":"NewCo"}
```

**Wrong result:** The shared word `Construction` satisfies target binding. The second employer changes and the replacement is marked verbatim.

**Fix:** Resolve a uniquely identified customer target before applying operations; reject matches based solely on shared words.

### N5 [major] Allocation accepts stale funnel approval

**Where:** `src/lib/sanad/alloc/snapshot.ts:53`, `src/lib/sanad/alloc/ledger.ts:173`.

**Input:** An otherwise eligible subscriber has `state.stage = "active"` and `state.master.status = "approved"`, while its authoritative master document has `status = "draft"` and `approval = null`.

**Wrong result:** Snapshot includes the customer, and reservation checks only funnel activity. Allocation proceeds without an approved master.

**Fix:** Read and validate the authoritative master, matching approval and active subject-owned PDF inside the reservation transaction.

### N6 [major] A crash before the staging write still orphans an active PDF

**Where:** `src/lib/sanad/cv/application.ts:286`.

**Input:** Prepare application `app_1`. Let `storeFile` finish with active file `file_stage_1`; terminate the worker before the transaction at line 290. Retry after the preparation lease expires.

**Wrong result:** `file_stage_1` appears in neither `cv` nor `preparation.stagedFileIds`. Recovery cannot discover it through the application record and publishes another PDF without purging it.

**Fix:** Persist application ownership before file activation, or reserve and durably link the file ID before uploading.

### N7 [major] Instruction punctuation restores the unrelated-code bypass

**Where:** `src/lib/sanad/cv/job-brief.ts:94`.

**Input:** Posting:

```text
Quote code ACC-24. Salary budget 15000 EGP.
```

Parser field:

```json
{"kind":"code","label":"Quote code ACC-24.","value":"15000"}
```

**Wrong result:** The continuation scan starts after the label’s period and accepts the salary sentence. Composition and final validation accept `Application code: 15000`.

**Fix:** Require the value within the actual instruction or immediately after its value separator; do not cross a sentence boundary included inside the label.

### N8 [minor] A stale retry decision consumes another attempt immediately after failure

**Where:** `src/lib/sanad/cv/job-brief.ts:154`, `job-brief.ts:159`.

**Input:** Matching failed cache with `updatedAtMs: 0`, `parseAttemptDay: 0`, `parseAttempts: 1`. Worker B reads it at `nowMs: 1800001`. Before B reserves, worker A completes a failed retry at `1800000`, updating the timestamp and attempt count to two.

**Wrong result:** B reserves attempt three without checking the new failure timestamp. Two retries occur one millisecond apart, exhausting the daily cap and blocking recovery after providers return.

**Fix:** Recheck retry eligibility transactionally against the latest attempt/failure timestamp and serialize in-flight retries.