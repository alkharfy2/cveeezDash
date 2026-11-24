Correctness review of newly written TypeScript. The files are inlined below; review only them.

Context: Sanad is a WhatsApp job-application assistant for Egyptian accountants and engineers. Every working morning a
customer receives a numbered list of the day's jobs and replies in Egyptian Arabic. The code below is an **input parser
over those replies** and the routing that decides which list a reply belongs to:
- `grammar.ts`: `digestSelection` («1 3», «كله», «لا»), `bounceReport` («الإيميل رجع 2»), `outcomeReport` («2 5»,
  «انترفيو 2», «محدش»), `autopilotReply/Start/Stop/Cancel` («1», «شغّل التلقائي», «وقّف التلقائي», «الغي 2»),
  `statusLinkRequest` («حالتي», «رابط جديد»), with `normalizeText`.
- `replies.ts` (`replyToDaily`) and `store.ts` (`replyToDigest`): which open list a reply binds to (today's digest
  before the 19:00 summary turn; the weekly list after it on the last working day; a pending bounce clarification),
  and what each reply changes.

A wrong parse here approves sending a CV to an employer from the customer's own email, turns on automatic sending
without consent, cancels or reports the wrong job, or stops an inbox for every customer.

Find real defects. Each needs a concrete WhatsApp text (and, for routing, the time/state) and the wrong result. Check:
- Text that is NOT a reply to a list but parses as one: a phone number, a date («1/12»), a price, «1 تمام» meaning "ok",
  «لا» answering something else, a sentence that merely contains a phrase («رجعت البيت»).
- A clear reply that is missed: Arabic-Indic and Persian digits, «،» and «و» separators, tatweel, hamza/alef/ya/ta-marbuta
  variants, trailing punctuation or emoji, English mixed in.
- `\b` or other ASCII-only regex next to Arabic letters.
- One text matching two grammars, and which one wins.
- A «1» that could mean "job 1" and "turn autopilot on" at the same time.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- `## Findings` — at most 10, most severe first: `### G<n> [critical|major|minor] <title>`, **Where** (file + function),
  **Input** (exact text + state), **Wrong result**, **Fix**.
Only raise critical or major when confident. Do not report style. No praise.
