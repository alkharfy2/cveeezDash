Correctness review of a fix diff in a TypeScript (Next.js, Firestore Admin SDK) codebase. Sanad is a job-application
assistant: a WhatsApp digest of jobs each morning, the customer replies with numbers («1 3», «كله», «لا»), approved emails
are sent from the customer's Gmail, and an evening summary delivers application kits (a PDF + a cover letter).

The diff below fixes these earlier findings:
- reply grammar: a negative emoji («1 👎») approved; invisible direction marks broke number and command parsing; «وقّف التلقائي.» with a period was missed;
- «قدّمت N» (I applied to kit N) had no handler;
- a released or rejected kit could still be delivered (now revalidated before transport); the kit PDF caption now carries the apply link;
- Thursday's kits were never asked about in the weekly outcome list;
- the Gmail sender now calls a final authorisation callback right before the HTTP request; a late kill returns an authorised email to `reserved` (new `cancelAuthorisation`) instead of releasing it;
- the send queue keeps a persistent scan cursor;
- a WhatsApp reply that QUOTES an older digest no longer approves today's items (quoted id hashed and matched to the digest's recorded `messageRef`);
- «افصل الإيميل» works after a handoff or with routing off;
- Phase K: strict zod input schemas, review config merges onto the current config, the waitlist delete uses an update-time precondition, live funnel metrics exclude the simulator, the media prune age is 72 h.

Find REAL defects introduced or left by this diff, each with a concrete sequence that produces a wrong result:
regressions (a valid reply no longer understood, a message no longer delivered, a counter that drifts), incomplete fixes,
Firestore transactions that read after a write. Do not report style, naming, or missing tests. Do not report rare races
that need a crash or a millisecond window.

Output: English markdown. First line `VERDICT: <ready | needs-changes>`. Then at most 8 findings, most severe first:
`### G<n> [critical|major|minor] <title>`, **Where** (file and the diff hunk), **Input**, **Wrong result**, **Fix**.
Only raise critical or major when confident.
