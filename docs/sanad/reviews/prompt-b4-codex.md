Read-only correctness review of code changes. Do NOT edit files, do NOT run builds or tests. Read files only.

Your third review of Sanad Phase B is `docs/sanad/reviews/b3-codex.md` (majors R1, R2, R3; minors R4–R7). Commit 877b1a4 (`git show 877b1a4`) addresses them:
- R1: apply-domain (`a:`) identities are no longer reconciled with website (`d:`) employers in either direction; inbox-keyed posts (no name, no website) get one vacancy per distinct text (`textKey`), identical re-posts merge (`store.ts`, `normalize.ts`).
- R2: the report no longer clusters an employer's own vacancy records; only records under an absorbed employer fold into the canonical employer's record whose round began within 30 days (`report.ts`).
- R3: per foreign-place mention, the nearest cue in the 6 preceding words (work-place word vs experience word) decides (`places.ts`).
- R4: clause-initial "Pay EGP …" detected; passive «يتم دفع» removed (`verify.ts`).
- R5, R7 (and the accepted cross-source double count) are documented as limits to close before allocation in `docs/sanad/PLAN.md` §9.

Narrow job:
1. Are R1, R2, R3, R4 resolved? List ONLY the ones not resolved or resolved wrongly, with file:line.
2. Did 877b1a4 introduce a NEW critical or major defect (concrete input/sequence → wrong result)?
3. Is the daily DRY collection (public postings only; nothing is sent to anyone; stored B6 decisions are re-checked at send time in later phases) safe to enable on production now?

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `READY TO RUN DAILY COLLECTION ON PRODUCTION: <yes | no>` with one sentence why.
- `## Unresolved` — ids (or "none").
- `## New findings` — at most 5, critical/major only if confident, else minor: `### S<n> [critical|major|minor] <title>`, **Where**, **Input / sequence**, **Wrong result**, **Fix**. Say "none" if nothing serious.
No praise.
