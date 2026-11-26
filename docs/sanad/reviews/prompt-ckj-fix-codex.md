Read-only correctness review of a fix diff (an input parser and the code around it). Do NOT edit files, do NOT run builds or tests. You may run `git diff` and read files.

Context: Sanad is a job-application assistant inside this dashboard (WhatsApp digest, Gmail sends from the customer's
account, evening summary with application kits). The uncommitted working-tree diff (`git diff`) fixes findings from four
earlier reviews: `docs/sanad/reviews/{c1,j1-codex-a,j1-codex-b,k1}-codex.md`. Which findings were fixed and which were
deliberately deferred is in `docs/sanad/reviews/ckj-codex-triage.md`; do not re-raise deferred items.

Review ONLY the diff, for:
1. **Regressions.** Anything that worked before and is now wrong: a valid customer reply that is no longer understood
   (digest numbers, «كله», «لا», «الغي N», bounce, outcomes, autopilot, Gmail commands), a message or kit that is no
   longer delivered when it should be, an email that is never sent after a kill or a Gmail hiccup is lifted, a ledger
   counter that drifts (day sends, inbox sends, slots), a Firestore transaction that reads after writing.
2. **Incomplete fixes.** A fixed finding that still reproduces through another path in the same code.
3. **The quoted-reply binding.** The outbound list id recorded at dispatch and the inbound quoted id must hash to the same
   value for real WAHA payloads (`true_<chat>_<key>` vs bare key); a quoted reply to TODAY's list must still work.
4. **The send queue cursor and `cancelAuthorisation`.** Exactly undoes what `authoriseSend` spent; no double count.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes>`
- `## Findings` — at most 10, most severe first: `### R<n> [critical|major|minor] <title>`, **Where** (file:line),
  **Input** (the exact sequence), **Wrong result**, **Fix**.
Only raise critical or major when confident. No praise.
