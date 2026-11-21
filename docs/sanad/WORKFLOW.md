# How a Sanad phase is built (owner decision #35, 2026-11-21)

## Start of a phase
- Every phase runs in a **new Claude conversation**, which saves tokens.
- The owner opens it with: «ابدأ المرحلة X من docs/sanad/PLAN.md حسب docs/sanad/WORKFLOW.md».
- Claude reads these, in order:
  1. this file;
  2. the phase in `PLAN.md` (goal, tasks, exit gate, §9 limits that touch it);
  3. `DECISIONS.md`;
  4. the Phase status block of the previous phase.
- Nothing else is needed from the old conversation.

## Roles
- **Claude (lead).** Claude owns these steps:
  - split the phase into small tasks and write one brief per task;
  - check every diff;
  - run `npx tsc --noEmit`, `npm test -- sanad` and the emulator suites (`cd C:\cvz; npm run test:emu`);
  - decide on every review finding;
  - commit, push and deploy;
  - talk to the owner.
- **Codex (implementer).** Codex runs through the `codex-delegate` skill.
  - It writes code and tests in the working tree from Claude's brief.
  - It never commits or pushes. It never reads or edits `.env*` and never calls a real service.
- **Reviewers, at phase end.**
  - A fresh Codex session (read-only, xhigh) and Gemini (`agy`, `scratchpad/plan-review/gem-review.ps1`).
  - Both only report. Gemini never writes fixes: about half its past findings were false.
  - Claude verifies each finding against the code. Fixes go back to Codex.

## Loop
1. Claude writes the brief: files, behaviour, tests to add, and the rules below.
2. Codex implements.
3. Claude checks the diff, typecheck and tests. Gaps go back to Codex as a short follow-up brief.
4. Claude commits each green task (`gh auth switch -u alkharfy2` before push).
5. At phase end, Codex and Gemini review the phase.
   - Claude keeps the real findings, Codex fixes them, and Claude re-tests.
   - Stop when no critical or major finding is left. Rare edge cases are dropped, as in #23 and #33.
6. Claude updates the phase's status block in `PLAN.md`: done, commits, open items. This block is the handoff to the next conversation.
7. The owner checks the exit gate.

## Rules every brief repeats
- **No real messages.** Nothing sends a real WhatsApp message or email. Senders stay dry, and tests use fakes or loopback (`sanad-test-guard.ts`).
- **No ad-hoc production writes.** No ad-hoc writes or migrations on production Firestore without owner approval. Sanad's own `sanad_*` collections are written by the app only.
- **Sales numbers.** Don't touch the sales numbers' sessions beyond decisions #30–#31.
- **No bulk messaging.** Only opted-in people get messages.
- **Secrets** stay in env only. Never log or commit them.
- **No LinkedIn or Facebook** scraping or automation.
- **Customer data** goes only to non-training providers: Anthropic, paid Gemini, Groq Whisper.
- **Review wording.** Phrase Codex reviews as "correctness review of an input parser", not "attack"; its filter refuses that wording.
