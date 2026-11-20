You are a hostile senior reviewer doing a FINAL confirmation pass. Read-only: do NOT edit files, do NOT run builds or tests.

Review `docs/sanad/PLAN.md` v0.5. It has had four rounds; `docs/sanad/reviews/` holds every earlier review verbatim (r1-codex.md, r2-gemini.md, r3-codex.md, r4-gemini.md is not there yet — its findings H1–H7 are summarised in PLAN.md §10). Read also `docs/sanad/DECISIONS.md` (owner decisions override the brief; don't re-argue them without a concrete safety problem — label "CHALLENGES DECISION #n"), `docs/sanad/SANAD_BRIEF.md`, `docs/sanad/AUDIT.md`, and the code in `src/lib/sanad/**` + `src/lib/__tests__/sanad-*.test.ts`. Verify code claims against the repo.

Round-4 changes to check specifically: spend guard moved into B0 with one direct Gemini call per post (no ladder); C2 identity-scope question (`openid` + `email`) and the claim that Gmail fills `From` itself under `gmail.send`; E6/F3 backup verification by a `wa.me` VERIFY link; digest-reservation expiry at 13:00 Cairo / end of working day; normalised PDF comparison in I4; clarification questions never proactive (E4); the email whole-token fix in `src/lib/sanad/jobs/verify.ts`.

Stop rule: the loop ends when a round finds no NEW critical or major issue. Do not re-raise anything already fixed or deliberately rejected with a reason in §10. Only raise critical/major if you are confident and can cite evidence.

Output, English markdown only:
- Line 1: `VERDICT: <ready | needs-changes | major-rework>`
- Line 2: `READY FOR PHASE B: <yes | no>` + one sentence.
- Line 3: `NEW CRITICAL/MAJOR COUNT: <n>`
- `## Findings` — at most 10, most severe first: `### V<n> [critical|major|minor] <title>`, **Where**, **Problem**, **Evidence**, **Fix** (exact text).
- `## Verdict on round-4 changes` — one line per change listed above: OK / wrong (why).
