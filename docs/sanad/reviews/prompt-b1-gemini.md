Correctness and robustness review of newly written TypeScript code (Next.js 15 + Firestore Admin SDK) for "Sanad", a job-application assistant for Egyptian engineers and accountants.

The code below is Phase B: it collects PUBLIC job postings daily (JSearch API with country=eg, and public Telegram channel previews at t.me/s/<channel>), normalises them (Arabic relative dates like «قبل يومين», Egyptian places, job roles, seniority), applies automatic checks that replace human job review (checks.ts — these later decide whether a customer's Gmail sends a CV automatically), merges duplicate postings into canonical vacancies in Firestore (store.ts), guards spend with a budget ledger (ledger.ts), and serves an admin supply report. Owner rules: freshness = < 72 working hours (Friday, Saturday and public holidays don't count), max 10 calendar days; never auto-send to an address not verbatim in the post; job-board helpdesk addresses are never an inbox; auto-send only with recruitment authority corroborated outside the posting.

Find real defects, each with a concrete input or sequence that produces a wrong result:
1. Any input where a job reaches `email_auto` or the email channel when it should not (wrong or third-party recipient, fee/scam not dropped, authority wrongly established, de-obfuscation inventing an address).
2. Wrong freshness/working-hours math, wrong place/role/seniority on realistic Egyptian job text (Arabic and English), wrong vacancy merges or double counting, wrong report arithmetic.
3. Firestore transaction bugs: double spend, lost update, duplicate canonical employers, stale lease overwriting.
4. Production safety: the cron running when off, overspending, leaking the key, report auth.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `READY TO RUN DAILY COLLECTION ON PRODUCTION: <yes | no>` with one sentence why.
- `## Findings` — at most 12, most severe first: `### G<n> [critical|major|minor] <title>`, **Where** (file + function), **Input / sequence**, **Wrong result**, **Fix**.
Only raise critical or major when confident. No praise.
