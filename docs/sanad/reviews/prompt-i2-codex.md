Correctness review of an input parser and document-preparation pipeline (TypeScript), round 2 (narrow).

Context: Sanad (an auto-apply module for Egyptian job seekers) tailors a customer's CV per job and composes an email.
Safety goal S1: zero invented claims reach an employer. Round 1 found the defects listed in
`docs/sanad/reviews/i1-codex-{a,b,c}.md` and `i1-gemini-{a,b}.md`. A fix round was applied in the working tree
(uncommitted, or the latest commit `fix(sanad): Phase I review round 1`). The brief that was implemented is summarised
below; every item names its planted input.

Your job: for EACH item below, check in the code whether the planted input is now handled as specified, and whether the
fix introduced a new defect (a new path that accepts an invented claim, a lost approval check, an orphaned stored file,
a send without the required gate, or a false block of ordinary Egyptian CV text). Read the code; do not run anything.

Items (planted input → required result):
- A1 soft hyphen / U+061C inside output → `invisible_chars`.
- A2 cited clause or model text with a negation cue → `model_negation`, fallback to original.
- A3 `I am experienced in IT.` citing only the name → rejected; all-caps acronyms need a case-sensitive source word.
- A4 seniority/degree words in model text need an exact unstemmed word in a cited title/degree-kind clause (`sales leads` must not cover `sales lead`; `المركز الأول` must not cover `مهندس أول`).
- A5 `01/06/2020` → `06/01/2020` rejected (atomic date claims). A6 `-10%` → `10%` rejected. A7 `10²` in model text rejected.
- A8 translation `10٪ … 2 سنة` → `2% … 10 years` flagged `percent_changed`.
- B1 a course clause placed in a certification slot → `clause_wrong_slot` (headline may hold an `exp_title`).
- B2 PDF contact `ali-salem@` for expected `ali.salem@` → poppler `missing_text`.
- C1 `C++`/`C#`, `ali.hassan@`/`ali-hassan@` are not verbatim. C2 `CMA` from `CMA in progress` not verbatim. C3 reversed PDF lines only for Arabic. C4 swapped experience fields → not verbatim. C5 corrections bound to the customer's named target; summary of changes in the PDF caption. C6 intake cut at a line break + review flag.
- D1 master PDF passes both gate engines before it is attached, else handoff. D2 «1 تمام» approves only after the review PDF for that exact version/hash was dispatched (`state.master.offered`, set by the dispatcher on send and by the simulator runner). D3 a redelivered correction inbound does not re-apply ops. D4 the final send authorisation re-reads the file, its subject and the subject revocation barrier. D5 retention exempts only a current subscription. D6 allocation requires an approved master.
- E1 `readTailored` blocks after STOP / erasure / purge / master no longer approved. E2 approval kept only for `ready`/`needs_review`. E3 the claim placeholder keeps the previous `cv`.
- F1 a rejected requested field / subject → `needs_review` (`requested_field_unverified`). F2 a code value must sit in or right after its instruction span. F3 a subject instruction is resolved to the job title / code / name or held (`subject_unresolved`); a literal subject never keeps its own `Subject:` label. F4 exact subject punctuation. F5 confidential postings never name the employer, even from a cached brief. F6 explicit language instruction wins; prose majority excludes tool names. F7 failed parses retry after 30 min, ≤ 3/day, prompt version in cache validity. F8 transient blocks are not reused. F9 staged and superseded PDFs are recorded durably and purged. F10 `readTailored` is display-only; Phase J must re-prepare before sending.

Files: `src/lib/sanad/cv/*.ts`, `src/lib/sanad/funnel/{engine,master-services,runner,store,purge,types}.ts`,
`src/lib/sanad/gateway/dispatch.ts`, `src/lib/sanad/alloc/snapshot.ts`, and their tests in `src/lib/__tests__/sanad-*`.

Output English markdown. First line `VERDICT: <ready | needs-changes>`. Then `## Items` — one line per item:
`<id>: fixed | partly | not fixed — <one-line reason with file:line>`. Then `## New findings`, at most 8, most severe first:
`### N<n> [critical|major|minor] <title>` with **Where**, **Input** (exact), **Wrong result**, **Fix**. Only claim a
defect when you can show the exact input. No praise.
