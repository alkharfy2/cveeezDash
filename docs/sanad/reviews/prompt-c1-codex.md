Read-only correctness review of an input parser and the code around it. Do NOT edit files, do NOT run builds or tests. Read files only.

Context: `docs/sanad/PLAN.md` Phase C ("Gmail") and its status block ("Rules later phases rely on"), and
`docs/sanad/DECISIONS.md` #58–#64. Sanad is a job-application assistant inside this dashboard for Egyptian accountants
and engineers. Phase C lets a customer link their own Gmail so Sanad can email their tailored CV to a recruiter from the
customer's account: a signed connect link → PKCE OAuth with exact scopes → the refresh token is envelope-encrypted
(AES-256-GCM data key per token, wrapped by Cloud KMS, AAD binds purpose + conversation) → the send queue's Gmail sender
builds a MIME message with the PDF and sends at most once per application. Production stays dry for customers until four
real-send conditions hold; staff test sends go only to an allowlisted test inbox.

Code (commits 27a8c73, 6dd0948, 7a0cf8c, c3d6eb2, 99866af; later touched by Phase K 0667aa9):
- `src/lib/sanad/gmail/`: google-sa.ts, kms.ts, token-crypto.ts, oauth.ts, config.ts, notify.ts, mime.ts, sender.ts,
  commands.ts, smoke.ts
- routes: `src/app/connect/[token]/`, `src/app/connect/done/`, `src/app/api/sanad/oauth/start/`,
  `src/app/api/sanad/oauth/callback/`, `src/app/api/sanad/gmail/`, `src/app/dashboard/sanad/gmail/`
- `src/lib/sanad/signed-link.ts` (shared with the status link), `src/lib/sanad/daily/send.ts` + `sender.ts`
  (selectMailSender, preflight before authoriseSend), `src/lib/sanad/funnel/purge.ts` + `runner.ts` (endGmailForErasure)
- public pages `src/app/sanad/`, `deploy/vps/Caddyfile` (the sanad.cveeez.net site)
- tests: `src/lib/__tests__/sanad-gmail-*.test.ts`, `sanad-emu-gmail-oauth.test.ts`, `sanad-emu-gmail-send.test.ts`,
  `sanad-authz.test.ts`

Find real defects, each with a concrete input or sequence of events that produces a wrong result. Priorities:
1. **Parsing untrusted input.** The OAuth callback query (`code`, `state`, `error`, `scope`), the id_token claims, the
   connect-link token, cookies, the `Origin` / `Sec-Fetch-*` checks (the 99866af fix accepts `Origin: null` on the page's
   own POST: can a cross-site page now start a flow?), Google's token and error responses, and the customer's WhatsApp
   commands («افصل الإيميل», «اربط الإيميل»). Inputs that are accepted when they should be refused, or refused when valid.
2. **Binding.** A grant stored under the wrong conversation or subject; a connect link, state or PKCE verifier usable
   twice, across conversations, after rotation, after STOP or erasure; two tabs completing in parallel; a token decrypted
   under another conversation's AAD.
3. **Sending.** More than one Gmail call per application; a send without a live grant, to a non-allowlisted inbox in test
   scope, or while the runtime is dry; a token failure that burns an allocation; a 5xx/timeout classified as definite
   (or the reverse) so an item is retried after Gmail may have sent it.
4. **Revocation (#63, #64, #71).** A token revoked while another owner or the live connection uses the same Google
   account; a replaced account's grant never revoked; erasure or «افصل الإيميل» leaving a usable token behind.
5. **MIME.** Header injection through a recruiter address, subject, file name or the customer's name; a wrong
   Content-Type / encoding that corrupts the PDF or Arabic text.
6. **Leaks.** A token, code, verifier, email address or phone in logs, URLs, the admin view, error messages or caches.
7. Tests that pass for the wrong reason.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `SAFE TO KEEP LIVE FOR STAFF TEST SENDS: <yes | no>` with one sentence why.
- `## Findings` — at most 15, most severe first: `### C<n> [critical|major|minor] <title>`, **Where** (file:line),
  **Input** (the exact sequence), **Wrong result**, **Fix**.
Only raise critical or major when confident; uncertain items are minor. No praise.
