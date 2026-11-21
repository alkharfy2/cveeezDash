Read-only correctness review of a fix commit. Do NOT edit files, do NOT run builds or tests. Read files only.

Context: Sanad (a job-application assistant for Egyptian accountants and engineers), `docs/sanad/PLAN.md` Phase H-core. Round 1 of this review (`docs/sanad/reviews/h1-codex.md`, your own earlier findings P1–P15, plus `h1-gemini-a.md`, `h1-gemini-b.md`) was answered by commit 6b0730e. Its message lists what was fixed.

Review ONLY the round-1 fixes in 6b0730e (`git show 6b0730e`):
- `src/lib/sanad/jobs/requirements-extract.ts`: an input parser over public job posts that extracts HARD requirements from Egyptian-Arabic and English text. It now uses item-scoped cues, heading scope, AND/OR certificate runs, per-number age and company-history guards, combined mandatory experience bounds, nationality adjectives, residency levels and negation.
- `src/lib/sanad/jobs/places.ts` (two small changes), `src/lib/sanad/jobs/store.ts` (`aggregateMembers`: legacy members, seniority).
- `src/lib/sanad/match/requirements.ts` (employer matching, residency metro), `rank.ts` (`allocationEligible`), `reasons.ts`.
- The tests that changed.

Answer two questions:
1. For each round-1 finding P1–P15: **fixed**, **partly fixed** (give the input that still fails) or **not fixed**.
2. **New defects introduced by 6b0730e.** Each needs a concrete input and the wrong output it produces. Look especially for:
   - a realistic Arabic or English post where the new heading, item or negation logic now drops a hard requirement, or invents one;
   - AND/OR runs that go wrong on common wording;
   - an employer short-brand rule that now excludes an unrelated company;
   - order dependence;
   - `undefined` written to Firestore;
   - tests that pass for the wrong reason.

Rare syntax is out of scope: the owner closed rare edge cases (DECISIONS #23, #33). Report only cases you would expect in real Egyptian job posts.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes>`
- `## Round-1 status`: one line per P1–P15.
- `## New findings`: at most 10, most severe first, as `### N<n> [critical|major|minor] <title>`, with **Where** (file:line), **Input**, **Wrong result** and **Fix**.

Raise critical or major only when you are confident. No praise.
