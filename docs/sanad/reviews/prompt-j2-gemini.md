Correctness review of a fix round (TypeScript). The unified diff is inlined below; review only it.

Context: Sanad is a WhatsApp job-application assistant for Egyptian accountants and engineers. Phase J is its daily
loop: a numbered morning digest, reply grammar, a send queue (dry until Gmail is wired), an autopilot, a 19:00 summary,
a bounce report («الإيميل رجع») that suppresses an employer inbox, a weekly «حد كلمك؟» report and a status page.
This diff fixes these confirmed defects:
- F1: a pending bounce clarification captured any bare number for 7 days, so a later digest reply («2», «1 3») was read
  as a bounce and suppressed an employer inbox for every customer. Now: one number only, same Cairo day, within 2 hours.
- F2: «اه 2» / «ايوه 1 3» was an explicit "they called me" outcome even while today's digest was open (meant "yes, job 2").
  Now it follows the bare-number rule (weekly list only after today's summary turn).
- F3: «الغي رقم 2» and «الغي كله» were not understood, so an autopilot item went out. Trailing punctuation/emoji on numbers.
- F4: send queue starvation: approved rows the tick cannot use (needs review, paced, day cap, already dry-sent) kept the
  oldest approvedAtMs, so one page of them blocked every later customer forever. Now it pages (≤ 400 rows scanned,
  ≤ maxPerRun worked on).
- F5: Firestore cost: the autopilot tick scanned every conversation every 5 minutes; the 19:00–21:00 summary ticks
  scanned every conversation. Now autopilot reads only `state.autopilot.status == 'on'` (+ recent offs), summaries page
  active subscriptions.
- F6: a staff test (test-scope) bounce suppressed a real employer inbox for live customers. Now test bounces use a
  `test__<key>` document that only test allocations read; a live bounce still covers both.
- F7: wet send path: some checks ran only after `authoriseSend` (which spends day/inbox counters), leaving an authorised,
  unsent item. Now system checks (switches, kill, suppression, autopilot, content) also run before authorising; STOP /
  erasure / consent / subscription stay with `authoriseSend`, which releases the item.
- F8: status page scrubs Arabic-Indic / Persian digit runs.

Find real defects the diff introduces or leaves unfixed, each with a concrete input/sequence and the wrong result:
- a reply that is now mis-bound or missed (Egyptian Arabic, Arabic-Indic digits);
- a send of unapproved / changed content, a double send, a send after STOP, a lost or leaked ledger slot;
- a live customer affected by a test-scope bounce, or a live bounce that no longer covers a test allocation;
- a query that now needs a missing composite index, or that silently returns nothing (missing field vs null);
- the paging loop never terminating, re-reading, or exceeding its bounds.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes>`
- `## Findings` — at most 10, most severe first: `### R<n> [critical|major|minor] <title>`, **Where** (file + line in the
  diff), **Input**, **Wrong result**, **Fix**.
Only raise critical or major when confident. No praise.
