Read-only correctness review of code changes. Do NOT edit files, do NOT run builds or tests. Read files only.

Your previous review of Sanad Phase B is in `docs/sanad/reviews/b1-codex.md` (P1–P15); a parallel review is `docs/sanad/reviews/b1-gemini.md` (G1–G12). Commit f77711e (`git show f77711e`) is the fix for all of them. Main changes: `src/lib/sanad/jobs/store.ts` (rewritten: employer identity website vs apply domain, fenced posting upsert that re-judges on the first observed interval, vacancy `members` recomputed per write, detach on move, recruitment rounds), `collect.ts` (MX per domain, deadline, provider quota via /usage, fence passed to writes), `checks.ts` (mx / deobfuscated / applyContext inputs), `normalize.ts` (applyContextOf, mxVerdict), `dates.ts` (anchored grammar, today, 2026 holidays), `places.ts` (لل restricted, foreign-word context, conflict), `roles.ts` (experience-anchored years, titleSeniority), `verify.ts` (payment amounts), `deobfuscate.ts` (spaced @ removed), `report.ts`, the cron route. Tests: `src/lib/__tests__/sanad-*.test.ts`.

Your job, narrowly:
1. For each of P1–P15 and G1–G12: is it resolved by f77711e? List ONLY those not resolved or resolved wrongly, one line each with file:line.
2. Did f77711e introduce a NEW critical or major defect? Give a concrete input/sequence and the wrong result. Pay special attention to: Firestore transaction correctness in `upsertPosting` (reads-before-writes, the `merge:false` vacancy set, the round pointer, detach on move, races between two postings of one vacancy), `applyContextOf` choosing the wrong address occurrence or keyword, the new money patterns flagging normal accounting/salary text, and `resolveEmployer` merge/repoint logic.
3. Is the daily dry collection now safe to enable on production?

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `READY TO RUN DAILY COLLECTION ON PRODUCTION: <yes | no>` with one sentence why.
- `## Unresolved` — ids, one line each (or "none").
- `## New findings` — at most 8, only critical or major you are confident about: `### Q<n> [critical|major] <title>`, **Where**, **Input / sequence**, **Wrong result**, **Fix**. Say "none" if nothing serious.
No praise.
