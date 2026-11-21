Read-only correctness review of code changes. Do NOT edit files, do NOT run builds or tests. Read files only.

Your second review of Sanad Phase B is `docs/sanad/reviews/b2-codex.md` (unresolved P2, P3, P6, P7, P9, P12, P14, G5, G9; new Q1–Q4). Commit a9ddefb (`git show a9ddefb`) fixes them: `store.ts` (employer resolution now planned inside the upsert transaction after the fence check; cross-source reconciliation between `a:` apply-domain and `d:` website-domain aliases; judging uses the vacancy's oldest date; the round pointer is refreshed only by the current round), `collect.ts` (fail closed when /usage is unreadable; deadline checked inside batches), `normalize.ts` (clause-level apply context, weak vs strong apply words), `places.ts` (clause-level foreign work place), `verify.ts` (applicant-payment patterns only), `report.ts` (absorbed employers folded, 30-day clustering).

Your job, narrowly:
1. For each item listed above: resolved by a9ddefb? List ONLY those not resolved or resolved wrongly, one line each with file:line.
2. Did a9ddefb introduce a NEW critical or major defect (concrete input/sequence → wrong result)? Check especially: Firestore transaction rules in `upsertPosting`/`planEmployer` (all reads before writes, including the reads inside `planEmployer`; retries), the `a:`/`d:` reconciliation wrongly merging two companies, `foldA` reuse logic, the report clustering merging two genuinely separate rounds or missing a real duplicate.
3. Is the daily DRY collection (public postings only, nothing sent to anyone, B6 dispositions stored for later phases) safe to enable on production now? Remaining weaknesses that only matter for later phases (allocation, sending) should be listed as minor, not as blockers.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `READY TO RUN DAILY COLLECTION ON PRODUCTION: <yes | no>` with one sentence why.
- `## Unresolved` — ids, one line each (or "none").
- `## New findings` — at most 6, only critical or major you are confident about, then up to 5 minor: `### R<n> [critical|major|minor] <title>`, **Where**, **Input / sequence**, **Wrong result**, **Fix**. Say "none" if nothing serious.
No praise.
