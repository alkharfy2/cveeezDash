Correctness review of newly written TypeScript. The files are inlined below; review only them. Where a referenced file is not inlined, assume it behaves as its name says.

Context: `docs/sanad/PLAN.md` Phase J ("Daily loop") and its build plan, the Phase H and I status blocks ("Rules later
phases rely on"), and `docs/sanad/DECISIONS.md` #53–#57. Sanad is a job-application assistant inside this dashboard for
Egyptian accountants and engineers. Phase J is the daily loop: a 09:00 numbered digest of the day's reserved jobs on
WhatsApp, the customer's reply grammar («1 3», «كله», «لا»), a send queue that emails the approved, re-prepared tailored
CV (dry sender until Phase C), an autopilot that approves eligible items 2 h after a delivered digest, a 19:00 summary
with kits, a bounce report that suppresses an inbox for everyone, a weekly «حد كلمك؟» report, a signed status page, and an
admin view + simulator actions. Everything is inert behind `sanad_config/daily` switches and forced dry in production.

Part A of 2: **approval, sending and the ledger.**
Code (commits 8b9b8c4, 841fbe5, 70e7cf5, 9cd33b3, 81a4783):
- `src/lib/sanad/daily/`: digest.ts, store.ts, delivery.ts, send.ts, sender.ts, autopilot.ts, autopilot-policy.ts,
  summary.ts, summary-store.ts, summary-delivery.ts, bounce.ts, replies.ts, config.ts, types.ts, sim.ts, sim-scope.ts
- `src/lib/sanad/alloc/ledger.ts` (markApproved incl. the autopilot branch, markDigestDelivered, releaseAllocation,
  authoriseSend, completeSend, deliverKit, recordOutcome, reserveAllocation's suppression read and `simToday`)
- `src/lib/sanad/cv/application.ts` (approval binding; prepareApplication is the only content source)
- tests: `src/lib/__tests__/sanad-daily-*.test.ts`, `sanad-emu-daily-*.test.ts`

Find real defects, each with a concrete sequence of events that produces a wrong result. Priorities:
1. **Sending content the customer did not approve.** Any path where the send queue (wet path; the dry path is the same
   checks) sends an application whose content hash differs from the digest item the customer approved, a `needs_review`
   record, an item after STOP / erasure / unpaid / handoff / autopilot off, an item the customer cancelled («الغي 2», «لا»),
   or the same application twice. Include races between the queue, a reply turn, the autopilot tick and the summary.
2. **Consent.** A bare «1», «تمام», «اه» or a number that turns autopilot on without a delivered offer (#55); a number that
   binds to the wrong list (digest vs weekly vs bounce clarification) or to another day/subject; a «1» meaning both.
3. **Autopilot eligibility.** An auto item that is a kit, `needsApproval`, below `autopilotMinScore`, confidential, or
   `needs_review`; approval before delivered+2h, after the approval deadline, or for a digest delivered before autopilot
   was turned on.
4. **The ledger.** Double consumption, a slot leaked by the dry path, a release that loses a reservation, a bounce
   release that misses or wrongly releases another customer's allocation, `simToday` reachable for a gateway customer.
5. **Caps and hours.** More than 5 sends per customer per Cairo day, gaps outside 8–25 min, sends outside 09:00–17:00
   Cairo or on Friday/holidays, more than 2 proactive turns per customer per day (digest + summary), across DST.
6. Tests that pass for the wrong reason.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `SAFE TO ENABLE IN DRY MODE FOR STAFF: <yes | no>` with one sentence why.
- `## Findings` — at most 15, most severe first: `### A<n> [critical|major|minor] <title>`, **Where** (file:line),
  **Input** (the exact sequence), **Wrong result**, **Fix**.
Only raise critical or major when confident; uncertain items are minor. No praise.
