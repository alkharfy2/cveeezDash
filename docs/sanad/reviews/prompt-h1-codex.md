Read-only correctness review of newly written code. Do NOT edit files, do NOT run builds or tests. Read files only.

Context: `docs/sanad/PLAN.md` v1.4, Phase H-core ("Requirements + score", H1 + H2) and `docs/sanad/DECISIONS.md` (#18, #21, #25–#27, #29). Sanad is a job-application assistant inside this dashboard for Egyptian accountants and engineers. Phase H-core builds two things that later phases rely on:
- **An input parser over job posts** (`src/lib/sanad/jobs/requirements-extract.ts`): code-only extraction, at intake, of a post's HARD requirements (gender, military service, nationality, experience min/max, certificate any-of groups, residency, unmapped wording) and skills, from Egyptian-Arabic and English text. The raw text is not stored, so whatever this misses is gone. Preferred wording («يفضل», "is a plus") is not a requirement.
- **A matching core** (`src/lib/sanad/match/`): H1 checks a customer profile against a vacancy → pass / fail / unknown (unknown = ask the customer, or the job lacks data; it blocks allocation); a confidential employer always needs the customer's approval; location matches the metro area unless the customer restricts it (review X8). H2 scores 0–100 with plain Arabic reasons. Ranking must not depend on input order. The free preview ranks jobs for one customer; allocation later ranks customers for one vacancy (top ≤ 3).

A wrong answer here means a customer is applied, from their own Gmail, to a job they don't qualify for (males-only, military service, their current or an excluded employer, a stated residency), or a qualified customer silently loses a job, or the same inputs rank differently.

Code to review (commits af4f689, 46dcae1, 6e56223, f9a3b5b):
- `src/lib/sanad/jobs/vocab.ts`, `jobs/requirements-extract.ts`; the wiring in `jobs/normalize.ts` and `jobs/store.ts` (`aggregateMembers`, posting and vacancy fields)
- `src/lib/sanad/match/` — types.ts, policy.ts, job.ts, requirements.ts, score.ts, rank.ts, reasons.ts, fixtures.ts, preview-report.ts
- route `src/app/api/sanad/match-preview/route.ts`, its row in `src/lib/sanad/authz-matrix.ts`, the new section of `src/app/dashboard/sanad/supply/page.tsx`
- tests: `src/lib/__tests__/sanad-requirements.test.ts`, `sanad-match.test.ts`, `sanad-emu-match.test.ts`, the new cases in `sanad-emu-pool.test.ts` and `sanad-normalize.test.ts`

Find real defects, each with a concrete input that produces a wrong result. Priorities:
1. **The parser.** A realistic job post (Egyptian Arabic, English, or mixed; bullets, commas, «،», Arabic-Indic digits, ة/ه, hamza forms, tatweel, attached و/ب/ل prefixes) where a requirement is missed (customer wrongly applied) or invented (customer wrongly excluded or asked a meaningless question); preferred vs required confused; an age read as experience; OR-groups of certificates split or merged wrongly; "first statement wins" picking the wrong statement.
2. **H1.** A profile/job pair with the wrong verdict; an exclusion (current or excluded employer) that misses a realistic spelling of the same company, or over-matches an unrelated one; a confidential or name-less employer that does not force approval; an unknown that should block allocation but doesn't; metro/governorate logic wrong for Cairo/Giza/Qalyubia/Alexandria.
3. **Determinism.** Inputs whose ranking depends on input order, ties that resolve non-deterministically, time read from the clock.
4. **Aggregation.** A union over postings that loses a requirement, includes members it shouldn't (dropped or held), depends on member order, writes `undefined` to Firestore, or mishandles old documents without the new fields.
5. **The demo route.** Anything that reads more than intended (`members`, customer data), lacks the admin check, or can write.
6. Tests that pass for the wrong reason.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `SAFE TO BUILD THE FUNNEL PREVIEW ON: <yes | no>` with one sentence why.
- `## Findings` — at most 15, most severe first: `### P<n> [critical|major|minor] <title>`, **Where** (file:line), **Input**, **Wrong result**, **Fix**.
Only raise critical or major when confident; uncertain items are minor. No praise.
