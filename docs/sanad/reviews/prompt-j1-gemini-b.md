Correctness review of newly written TypeScript. The files are inlined below; review only them. Where a referenced file is not inlined, assume it behaves as its name says.

Context: `docs/sanad/PLAN.md` Phase J ("Daily loop") and its build plan, the Phase H and I status blocks ("Rules later
phases rely on"), and `docs/sanad/DECISIONS.md` #53–#57. Sanad is a job-application assistant inside this dashboard for
Egyptian accountants and engineers. Phase J is the daily loop (digest, reply grammar, send queue, autopilot, 19:00
summary with kits, bounce, weekly report, signed status page, admin view, simulator actions). Everything is inert behind
`sanad_config/daily` switches and forced dry in production.

Part B of 2: **messages, privacy and the public surface.**
Code (commits 8b9b8c4, 70e7cf5, 9cd33b3, 6e562b9, 81a4783, 71ffe05):
- `src/lib/sanad/funnel/`: engine.ts (digest/summary inputs, the daily reply routing), grammar.ts (digestSelection,
  bounceReport, outcomeReport, autopilot*, statusLinkRequest), copy.ts, runner.ts, store.ts (commitTurn with digestId /
  summaryId, proactive outbox entries), services.ts, purge.ts, types.ts
- `src/lib/sanad/gateway/dispatch.ts` (proactive cap per turn, forced dry for digest/summary/kit entries, reservations)
  and `gateway/acks.ts` (digest/summary delivery, kit delivery pending → applyKitDelivery)
- status page: `src/lib/sanad/daily/status-link.ts`, `status-page.ts`, `src/app/s/[token]/page.tsx`, `next.config.ts`
  (PWA runtime caching + headers), `src/firebase/client-provider.tsx`
- admin + simulator: `src/app/api/sanad/daily/route.ts`, `src/lib/sanad/daily/admin.ts`,
  `src/app/dashboard/sanad/daily/page.tsx`, `src/app/api/sanad/sim/action/route.ts`, `src/lib/sanad/daily/sim.ts`
- `src/lib/sanad/authz-matrix.ts`, `src/lib/sanad/llm/providers/gemini.ts` (thinking budget)
- tests: `src/lib/__tests__/sanad-daily-*.test.ts`, `sanad-emu-daily-*.test.ts`, `sanad-authz.test.ts`

Find real defects, each with a concrete input that produces a wrong result. Priorities:
1. **Reply grammar (an input parser over Egyptian Arabic WhatsApp text).** Text that is not a reply to the list but is
   parsed as numbers, approval, cancellation, bounce, outcome, autopilot on/off or a status-link request (e.g. a phone
   number, a date, «1 تمام» in another context, «لا» meaning something else, Arabic-Indic digits, tatweel, hamza and
   ya/alef variants, «،» separators); text that IS a clear reply but is missed. `\b` next to Arabic letters.
2. **Message limits.** More than 2 proactive turns per customer per Cairo day; a turn split across days; a dry entry that
   consumes a real slot or a real entry that escapes the cap; anything sent while STOP/erasure/handoff.
3. **Status page.** A token for one customer loading another's data; a token surviving rotation, expiry, STOP, erasure,
   subject change; a file token accepted as a status token or back; PII in the URL, HTML, logs or caches (PWA, CDN,
   browser); a crawler or referrer leak; the page reachable when `statusPageEnabled` is false.
4. **Admin and simulator.** A non-admin reaching the API; a switch flip without audit; the view returning an inbox,
   phone, name, token or message text; a simulator action that touches a gateway (real) conversation, bypasses a switch
   for a real customer, or writes outside the operator's own sim conversation.
5. **Kit delivery and acks.** A kit marked delivered without a delivered ack, delivered twice, or lost after a crash
   between the ack and `deliverKit`.
6. **Purge.** Erasure or the 90-day purge leaving digests, summaries, status links/heads, bounce reports or build leases
   behind, or deleting another subject's records.
7. Tests that pass for the wrong reason.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- `## Findings` — at most 15, most severe first: `### B<n> [critical|major|minor] <title>`, **Where** (file:line),
  **Input** (exact), **Wrong result**, **Fix**.
Only raise critical or major when confident; uncertain items are minor. No praise.
