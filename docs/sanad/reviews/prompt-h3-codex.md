Read-only correctness review of one fix commit. Do NOT edit files, do NOT run builds or tests. Read files only.

Context: Sanad Phase H-core (`docs/sanad/PLAN.md`). `src/lib/sanad/jobs/requirements-extract.ts` is an input parser over public Egyptian job posts (Arabic and English) that extracts hard requirements. Commit a5f9821 answers round 2 (`docs/sanad/reviews/h2-codex.md`; its message lists what changed). Review ONLY `git show a5f9821`.

Question: did a5f9821 introduce a NEW defect that a realistic Egyptian job post would trigger, where a hard requirement is now dropped or invented, or cue / negation / heading / AND-OR logic now goes wrong on common wording? Also say whether the round-2 items N1–N5, N7–N9 and the P-leftovers are fixed. Rare syntax is out of scope (the owner closed rare edge cases, DECISIONS #23 and #33).

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes>`
- `## Round-2 status`: one line per item.
- `## New findings`: at most 6, as `### R<n> [major|minor] <title>`, with **Where**, **Input**, **Wrong result** and **Fix**.

Report major only when you are confident and the input is common. No praise.
