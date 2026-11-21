Read-only correctness and robustness review of newly written code. Do NOT edit files, do NOT run builds or tests. Read files only.

Context: `docs/sanad/PLAN.md` v1.4, Phase B ("automatic job supply"), and `docs/sanad/DECISIONS.md` (#21 working-day freshness, #24–#32). Phase B collects PUBLIC job postings (JSearch API + public Telegram channel previews), normalises them, applies automatic checks that replace human job review (B6), stores them in Firestore with a canonical-vacancy merge (B5), guards spend with a budget ledger (B0), and shows an admin report (B9). It will soon run daily on production behind env flags. Nothing is sent to customers in this phase, but B6's dispositions will later decide whether a customer's Gmail sends a CV automatically, so B6 must be right now.

Code to review:
- `src/lib/sanad/jobs/` — dates.ts, places.ts, roles.ts, recipient.ts, checks.ts, normalize.ts, deobfuscate.ts, store.ts, collect.ts, report.ts (and the changed `detectMoneyRequest` in verify.ts, `decideRecipient` use in parse.ts)
- `src/lib/sanad/budget/ledger.ts`
- `src/lib/sanad/sources/` — jsearch.ts, telegram.ts, types.ts
- `src/app/api/cron/sanad-jobs-refresh/route.ts`, `src/app/api/sanad/supply-report/route.ts`, `src/app/dashboard/sanad/supply/page.tsx`
- cron line at the end of `deploy/vps/cveeez-dash.cron`, runner `deploy/vps/cron.sh`
- tests: `src/lib/__tests__/sanad-*.test.ts` and `fixtures/sanad/*`

Find real defects, each with a concrete input or sequence that produces a wrong result. Priorities:
1. B6 (`checkJob`, `normalizePosting`, `decideRecipient`, `deobfuscateEmails`): any input where a job reaches `email_auto` (or the email channel) when it should not — wrong recipient, a job board's or third party's inbox, a fee/scam post not dropped, authority wrongly established (e.g. `sameDomainJobPage`, `employerDomain`, `domainWithin`), de-obfuscation creating an address the post didn't contain.
2. Data correctness: freshness/working-hours math (DST, Cairo midnight, holidays, the oldest-bound rule, never re-anchoring), place resolution false positives/negatives on real Egyptian location text, role/seniority misclassification that would skew the supply report, vacancy merge mistakes (two different jobs merged, or one job counted many times), report arithmetic (seat estimate).
3. Concurrency/idempotency in Firestore transactions (ledger reserve/settle, search lease/fence, employer alias creation, posting/vacancy upsert): double spend, lost updates, duplicate employers, a stale worker overwriting state.
4. Production safety of the cron route: can it run when it should be off, spend beyond the cap, run too long, or leak the API key; auth on the report route; Firestore read cost of the report.
5. Anything in the tests that passes for the wrong reason.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `READY TO RUN DAILY COLLECTION ON PRODUCTION: <yes | no>` with one sentence why.
- `## Findings` — at most 15, most severe first: `### P<n> [critical|major|minor] <title>`, **Where** (file:line), **Input / sequence**, **Wrong result**, **Fix**.
Only raise critical or major when confident; uncertain items are minor. No praise.
