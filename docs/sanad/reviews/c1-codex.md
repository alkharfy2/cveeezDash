VERDICT: needs-changes
SAFE TO KEEP LIVE FOR STAFF TEST SENDS: no — a staff smoke send can reach Gmail after the global kill switch is set.

## Findings

### C1 [major] A send can use credentials after disconnect completes

**Where** — `src/lib/sanad/gmail/sender.ts:97`, `src/lib/sanad/gmail/oauth.ts:331`.

**Input** — Owners A and B share one Google account. A’s sender obtains an access token, then waits for the attempt-document creation. A disconnects successfully; Google revocation is skipped because B remains connected. The attempt write completes and A’s sender calls Gmail.

**Wrong result** — Gmail accepts A’s message after A’s connection has been locally revoked. Neither the grant status nor its generation is checked again after the attempt write.

**Fix** — Coordinate disconnect and send through an owner-level fence, and validate the live grant and generation at the final transport boundary after token and attempt I/O.

### C2 [major] Staff smoke sends bypass a kill applied during preflight

**Where** — `src/app/api/sanad/gmail/route.ts:41`, `src/lib/sanad/gmail/smoke.ts:74`.

**Input** — Start `staff_test_send` while enabled. Delay the token-refresh response. Set `sanad_config/runtime.killed=true`, then let token refresh succeed.

**Wrong result** — The smoke send increments its counter and sends through Gmail. Its only runtime check happened before preflight; the sender performs no subsequent runtime check.

**Fix** — Re-read runtime immediately before the Gmail call. Preserve the staff exception for customer dry mode, but enforce enabled/killed status throughout this path.

### C3 [major] Shared-account revocation is not serialized with ownership changes

**Where** — `src/lib/sanad/gmail/oauth.ts:331`, `src/lib/sanad/gmail/oauth.ts:341`, `src/lib/sanad/gmail/oauth.ts:296`.

**Input** — A is the only connected owner of account X. A starts disconnecting and `grantInUse` returns false. Before A calls Google, B completes a connection to X. A then revokes X.

**Wrong result** — B’s newly stored grant is revoked, while B’s document remains `connected`. The generation handling checks only A’s document.

The reverse race also loses revocation: two connected owners disconnect concurrently, each observes the other as connected, both skip Google, and both delete their credentials.

**Fix** — Maintain transactional membership and a revocation fence per Google account. Serialize connection commits and last-owner revocation against that record. The same-account race test at `sanad-emu-gmail-oauth.test.ts:282` currently accepts disruption of the new connection instead of proving #63.

### C4 [major] Disconnect leaves pending connect flows authorized

**Where** — `src/lib/sanad/gmail/commands.ts:21`, `src/lib/sanad/gmail/oauth.ts:325`, `src/lib/sanad/gmail/oauth.ts:267`.

**Input** — A connected customer starts a replacement connection and approves Google, but its callback is delayed. The customer sends `disconnect Gmail` and receives the disconnected response. Deliver the earlier callback with its matching state and cookie.

**Wrong result** — The callback stores a new connected token. Disconnect never revokes the connect link or invalidates its states, and callback storage does not check a withdrawal generation.

**Fix** — Atomically invalidate outstanding links and advance an OAuth authorization generation on disconnect. Bind starts and callback commits to that generation, including when no token exists yet.

### C5 [major] WhatsApp intake drops disconnect commands after human handoff

**Where** — `src/lib/gateway/save.ts:332`, `src/lib/gateway/save.ts:342`, `src/lib/sanad/gateway/worker.ts:60`.

**Input** — Connect Gmail, hand the conversation to a moderator, then send `disconnect Gmail`. Alternatively, send it while the session routing gate is off.

**Wrong result** — Disconnect is classified as ordinary input, so no durable Sanad work is created after handoff or with routing off. The engine’s “any stage” disconnect handler is never reached. The token remains usable when the conversation returns to Sanad.

**Fix** — Treat Gmail withdrawal as a control input throughout intake, durable queuing, worker filtering, and stale-message handling.

### C6 [major] The twenty-document lookup can miss another live owner

**Where** — `src/lib/sanad/gmail/oauth.ts:408`.

**Input** — Account X has twenty retained `revoked` owner documents that sort before connected owners A and B. Disconnect A.

**Wrong result** — `grantInUse` examines only the twenty revoked documents and returns false. A revokes X at Google, killing B’s live connection.

**Fix** — Filter by connected status before limiting, and exclude the requesting owner correctly. Prefer the transactional account-membership record needed for C3.

### C7 [major] Erasure abandons Google revocation during configuration outages

**Where** — `src/lib/sanad/gmail/oauth.ts:370`, `src/lib/sanad/gmail/oauth.ts:377`.

**Input** — A customer has a valid connected grant. Temporarily deploy without a required Gmail configuration value, such as `SANAD_GOOGLE_CLIENT_SECRET`. Process erasure, then restore the configuration and run the purge.

**Wrong result** — Erasure deletes retired credentials and clears the active ciphertext while recording `revoked`, without contacting Google. Restoring configuration cannot recover the credential, and neither pending-revoke processing nor the later purge retries it.

**Fix** — Establish a local `revoke_pending` barrier even without configuration. Retain encrypted credentials and retired records until configuration returns and revocation can finish.

### C8 [minor] Rejecting an unidentified token response can revoke another owner

**Where** — `src/lib/sanad/gmail/oauth.ts:253`.

**Input** — B is connected to account X; A has no connection. A’s token exchange returns X’s refresh/access tokens and exact scopes, but a missing or malformed `id_token`, for example `"id_token":"a.b.c"`.

**Wrong result** — Claims validation fails, so `discard` checks only whether A is connected. It then revokes X, despite B’s live connection.

**Fix** — Do not perform account-wide revocation when account identity is unknown. Quarantine cleanup until identity can be established safely.

### C9 [minor] Failed cleanup of rejected grants is forgotten

**Where** — `src/lib/sanad/gmail/oauth.ts:256`.

**Input** — Google returns a new grant with valid identity but an extra `profile` scope. The cleanup revocation returns HTTP 503.

**Wrong result** — The callback reports `scope`, ignores the failed revocation, and retains no cleanup record. `retryPendingRevokes` cannot find this grant.

**Fix** — Persist rejected grants in an encrypted cleanup queue when immediate revocation fails; remove them only after confirmed revocation or a safe shared-account decision.

### C10 [minor] One tab’s invalid callback clears another tab’s valid cookie

**Where** — `src/app/api/sanad/oauth/start/route.ts:32`, `src/app/api/sanad/oauth/callback/route.ts:29`.

**Input** — In one browser, start flow A, then flow B. B replaces the shared cookie. Complete A first: it receives B’s cookie and fails binding. After A’s response clears that cookie, complete B.

**Wrong result** — Both flows fail. The two-tab test at `sanad-emu-gmail-oauth.test.ts:228` passes each flow its original cookie directly, which does not model the browser’s shared cookie jar.

**Fix** — Avoid clearing an unrelated flow’s binding on mismatch, and support concurrent states through state-specific cookies or a stable browser-session binding. Cover the route-level cookie sequence.

### C11 [minor] A trailing bidi mark prevents punctuation-tolerant disconnect parsing

**Where** — `src/lib/sanad/funnel/grammar.ts:13`.

**Input** — Send `disconnect Gmail!\u200F`, with `\u200F` interpreted as an actual right-to-left mark. The corresponding Arabic command has the same failure.

**Wrong result** — Punctuation removal runs before normalization. The final bidi mark prevents removal of `!`; normalization then removes the mark but leaves the punctuation, so disconnect is not recognized and the connection remains active.

**Fix** — Normalize invisible characters first, then strip permitted trailing punctuation and trim before matching.