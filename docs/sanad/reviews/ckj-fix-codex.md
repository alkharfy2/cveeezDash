VERDICT: needs-changes

## Findings

### R1 [major] Pre-transport Gmail failures bypass the authorization rollback

**Where**: `src/lib/sanad/daily/send.ts:268`; `src/lib/sanad/gmail/sender.ts:98`.

**Input**: Gmail preflight succeeds and `authoriseSend` authorizes application A. Disconnect Gmail before `send()` performs its second token read. Let the queue finish, reconnect Gmail, and run the queue again.

**Wrong result**: The sender returns `failed_definite('gmail_not_connected')` without calling Gmail. The queue calls `completeSend`, permanently releasing A as `send_failed` and retaining the spent day/inbox send counts. Reconnecting cannot resume A. The new rollback handles withdrawal detected by the callback, but misses the same condition detected during token acquisition.

**Fix**: Return a resumable pre-transport outcome for unavailable credentials or token services. Handle it with `cancelAuthorisation` and the pacing refund.

### R2 [major] The quoted-reply gate rejects valid autopilot, bounce and outcome replies

**Where**: `src/lib/sanad/daily/replies.ts:37`; `src/lib/sanad/daily/replies.ts:76`.

**Input**: Any of these sequences:

- Deliver today’s nonweekly summary containing the autopilot offer; quote that summary and reply `1`.
- With two recent sent emails, send `bounce`; receive the clarification question; quote that question and reply `1`.
- Deliver Thursday’s weekly report; on Sunday, quote it and send `انترفيو 1`.

**Wrong result**: Each reply returns `DIGEST_CLARIFY`. The gate accepts only today’s open digest or today’s delivered weekly summary, so these previously supported handlers are never reached. Quoted bounce clarification is additionally disabled by `pendingOpen`.

**Fix**: Resolve quoted context against the relevant offer, bounce question or eligible weekly report before applying digest-specific rejection. Continue rejecting selections quoting an older digest.

### R3 [major] Long application URLs still allow incomplete kits to count as delivered

**Where**: `src/lib/sanad/cv/kit.ts:11`; `src/lib/sanad/funnel/engine.ts:505`.

**Input**: Build a kit whose application URL is `https://example.test/apply?token=` followed by enough `a` characters to make the URL 2,000 characters. Deliver and acknowledge its PDF, then fail the following cover-text message.

**Wrong result**: The caption omits the URL, placing it exclusively in the failed follow-up. Nevertheless, the PDF acknowledgment marks the allocation delivered and advances guarantee accounting. B7 therefore still reproduces for the explicitly supported long-URL path.

**Fix**: When the URL cannot accompany the PDF, require acknowledgment of the URL-bearing message before consuming the kit, or include the complete URL in the acknowledged artifact.

### R4 [major] Kit-submission reports ignore their quoted list

**Where**: `src/lib/sanad/daily/replies.ts:123`; `src/lib/sanad/daily/replies.ts:132`.

**Input**: Deliver Monday’s summary with kit A numbered 1. Deliver Tuesday’s summary with a different kit B numbered 1. On Tuesday, quote Monday’s summary and send `قدّمت 1`.

**Wrong result**: Submission parsing bypasses the quoted-reference gate. The newest matching summary wins, recording submission against B while A remains unreported. The quoted context explicitly identifies a different application.

**Fix**: Bind submission numbers to the quoted summary or kit when present. Reject unresolved quoted references instead of falling back to the newest matching number.