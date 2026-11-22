Read-only correctness review, narrow round 2. Do NOT edit files, do NOT run builds or tests. Read files only.

Context: `docs/sanad/PLAN.md` Phase F (the customer funnel, `src/lib/sanad/funnel/**`). Round 1 (`docs/sanad/reviews/f1-codex.md` — F1–F15; `f1-gemini-a.md` / `f1-gemini-b.md` — 8 accepted, listed in commit 1911770's message) was fixed in commits 6562bef and 1911770. Decisions taken in those fixes, which are NOT findings now:
- forwards never enter the shared job pool in Phase F (private record only; fee/scam → rejected);
- the purge cron runs even when Sanad is disabled (it only deletes);
- payment intents are checked before forward detection in the active stage (a misrouted forward to a human is the accepted cost);
- a retry after `invalid_output`/`unavailable` claims a second free attempt (≤ 2 by design);
- erasure while a moderator owns the chat keeps the moderator as owner; «رجّع لسند» then gives a silent fresh start.

Tasks:
1. For each round-1 finding (F1–F15 and the 8 Gemini ones), say whether it is **fixed**, **partly fixed** (what is left, with an input) or **not fixed** — one line each.
2. Look for **new defects introduced by the fixes** in `engine.ts` (control-command handling of transcripts, the payment intercept, claim-before-transcription, `queueFile`, `routeEntry`, the activation-before-consent path), `store.ts` (the subject barrier in `commitTurn`), `purge.ts` (pagination, the erasure-time filters), `preview-claim.ts`, `scrub.ts` (multi-label hosts vs. ordinary titles), `forwards.ts`, `extract.ts` (`precheck`) and `src/app/api/sanad/sim/route.ts` (upload cleanup). Each with a concrete input or sequence and the wrong result.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes>`
- Second line: `SAFE FOR THE OWNER TO TRY IN THE SIMULATOR: <yes | no>` with one sentence why.
- `## Round-1 status` (one line per finding).
- `## New findings` — at most 10, most severe first: `### N<n> [critical|major|minor] <title>`, **Where**, **Input**, **Wrong result**, **Fix**.
Only raise critical or major when confident. No praise.
