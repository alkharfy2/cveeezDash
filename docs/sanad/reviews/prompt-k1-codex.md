Read-only correctness review of an input parser and the code around it. Do NOT edit files, do NOT run builds or tests. Read files only.

Context: `docs/sanad/PLAN.md` Phase K ("Admin + safety") and its build plan, the Phase C and J status blocks ("Rules later
phases rely on"), and `docs/sanad/DECISIONS.md` #65–#71. Sanad is a job-application assistant inside this dashboard for
Egyptian accountants and engineers (WhatsApp digest at 09:00, emails sent from the customer's Gmail, 19:00 summary with
application kits). Phase K adds the safety layer: a global kill and a dry switch, a per-customer kill, human review of
each customer's first 3 CVs plus a 5% deterministic sample (the item waits for a reviewer; reject releases the
allocation), a deletion inventory with Gmail revoked at the erasure request, a WAHA media cleanup cron for one number, a
metrics page, and an acceptance matrix test. Everything stays inert in production (dry).

Code (commits 73295fe, d53ebe3, 0667aa9, 01f6185 and the K-T5 commit):
- kill: `src/lib/sanad/safety/kill.ts`, `safety/admin.ts`, `src/app/api/sanad/safety/route.ts`,
  `src/app/dashboard/sanad/safety/page.tsx`; its checks in `src/lib/sanad/gateway/dispatch.ts` (`check()`),
  `src/lib/sanad/daily/send.ts` (`blocked()` + the early skip), `daily/digest.ts`, `daily/summary.ts`,
  `daily/autopilot.ts`, `src/lib/sanad/alloc/snapshot.ts`
- review: `src/lib/sanad/review/config.ts` (`inSample`), `review/decide.ts`, `review/queue.ts`,
  `src/app/api/sanad/review/route.ts` (the `reviewer` guard), `src/app/dashboard/sanad/review/page.tsx`,
  `src/lib/sanad/cv/application.ts` (the `review` field carried across re-preparation, `sample` reason),
  `daily/summary.ts` (`kitHeldForYmd`, reviewing / rejected counts), `alloc/types.ts`
- deletion: `src/lib/sanad/funnel/runner.ts` (erasure → `endGmailForErasure`), `funnel/purge.ts` (waitlist),
  `funnel/copy.ts` (`ERASED`), `src/lib/sanad/safety/data-inventory.ts`, `docs/sanad/DATA_INVENTORY.md`,
  `deploy/vps/waha-media-prune.sh`, `deploy/vps/cveeez-dash.cron`, `.github/workflows/deploy-vps.yml`
- metrics: `src/lib/sanad/metrics/view.ts`, `src/app/api/sanad/metrics/route.ts`, `src/app/dashboard/sanad/metrics/page.tsx`
- `src/lib/sanad/authz-matrix.ts`, `src/lib/access/routes.ts`
- tests: `sanad-emu-safety-kill`, `sanad-emu-review`, `sanad-review`, `sanad-emu-cv-application`, `sanad-emu-erasure`,
  `sanad-data-inventory`, `sanad-emu-metrics`, `sanad-acceptance`, `sanad-authz` (all under `src/lib/__tests__/`),
  and `docs/sanad/ACCEPTANCE.md`

Find real defects, each with a concrete input or sequence of events that produces a wrong result. Priorities:
1. **Parsing untrusted input.** The bodies of POST `/api/sanad/safety` and `/api/sanad/review` (action, key, value,
   confirm, convId, killed, reason, verdict, contentHash, config fields), the `scope` query of the metrics route, and the
   reviewer config (uids, hours, percentages). Inputs that are accepted when they should be refused (wrong types, extra
   keys, a convId or applicationId that addresses another collection path, a reason outside the fixed list) or that let
   a non-admin change config.
2. **Kill.** Any path that sends a WhatsApp message, an email or delivers a kit to a killed customer, or while the global
   kill is on, including between a check and the transport call, across the two blue/green slots, or through a cached
   read. A kill that drops something it should only hold (approved emails must wait, #68), or inbound / STOP / erasure not
   recorded for a killed customer.
3. **Review holds.** An item in `first_three` or `sample` that is sent or delivered without an `approved` review of the
   same bytes; an approval that survives new bytes; a rejection that is lost on re-preparation or does not release the
   allocation; a kit held more than once or past the deadline the ledger enforces; a reviewer approving an item that was
   revoked, erased or belongs to a STOPped customer; the review log or page exposing message text, phone or inbox.
4. **Deletion.** Erasure leaving a usable Gmail grant, a waitlist entry, or rows the inventory says are erased; the purge
   deleting a waitlist entry made after the request, or another subject's rows; the prune script deleting anything
   outside number 99's top-level media folder, or a file the media-retry cron still needs.
5. **Metrics.** Wrong numbers: test data counted as live (or the reverse), today counted before its allocation run, a
   cohort cut at the wrong day, unknowns counted as success or failure, an unbounded read.
6. **The acceptance test** accepting a row whose case text is not really the proof, or passing when an id is missing.
7. Tests that pass for the wrong reason.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `SAFE TO KEEP DEPLOYED (INERT): <yes | no>` with one sentence why.
- `## Findings` — at most 15, most severe first: `### K<n> [critical|major|minor] <title>`, **Where** (file:line),
  **Input** (the exact sequence), **Wrong result**, **Fix**.
Only raise critical or major when confident; uncertain items are minor. No praise.
