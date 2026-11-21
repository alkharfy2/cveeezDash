VERDICT: needs-changes
SAFE TO BUILD THE CUSTOMER FUNNEL ON: no — Provider admission, budget enforcement, file deletion, redaction, and test isolation still have bypasses.

## Findings

### P1 [major] Endpoint overrides retain an allowlisted provider identity

**Where:** `src/lib/sanad/llm/providers/anthropic.ts:11`, `gemini.ts:10`, `groq-whisper.ts:15`

**Input / sequence:** Construct `anthropicProvider({ apiKey, baseUrl: 'https://example.com' })`, then pass it through `callStructured` with customer data in production.

**Wrong result:** The provider retains `id: 'anthropic'`, `trainsOnInputs: false`, and no `testOnly` flag. Admission succeeds, and the customer body and API key are sent to a non-allowlisted host. Gemini and Groq have the same issue.

**Fix:** Pin production origins. Permit endpoint overrides only for loopback test adapters that production admission refuses.

### P2 [major] The normal provider factory can bypass budgeting completely

**Where:** `src/lib/sanad/llm/providers/index.ts:6`, `src/lib/sanad/llm/types.ts:126`

**Input / sequence:** Exhaust the monthly ledger, then call `callStructured(getSanadLlmProviders(env), customerRequest)`. The equivalent audio sequence uses `getSanadTranscribers`.

**Wrong result:** The factories return unbudgeted adapters, and neither public boundary requires budgeting. Requests run without consulting the exhausted ledger. Unknown or expired tariffs are also bypassed.

**Fix:** Require budget context at the public execution boundary, or return exclusively budgeted providers and reject unbudgeted ones.

### P3 [major] Audio duration is an unchecked assertion

**Where:** `src/lib/sanad/llm/budgeted.ts:50`, `src/lib/sanad/llm/providers/groq-whisper.ts:19`

**Input / sequence:** Submit a valid 60-second OGG with `durationBoundSeconds: 3` when only 309 micro-USD remains.

**Wrong result:** The ten-second minimum reserves 309 micro-USD. The adapter sends the entire recording without checking its duration. A reported 60 seconds settles at 1,850 micro-USD, exceeding the cap by 1,541. The same sequence can exceed the free pool.

**Fix:** Establish a trusted duration bound from the actual media before admission. Reject media whose duration cannot be bounded, or enforce a validated truncation limit.

### P4 [major] Requests can change after their cost is reserved

**Where:** `src/lib/sanad/llm/budgeted.ts:29`, `src/lib/sanad/llm/budgeted.ts:32`

**Input / sequence:** Start `callStructured([budgetedProvider], req)` with a short prompt and `maxTokens: 1`. While reservation awaits Firestore, replace `req.user` with a large Arabic CV and increase `req.maxTokens`.

**Wrong result:** Reservation uses the original request; the adapter subsequently reads the mutated request. A substantially larger billable request runs against the small reservation. Images and schema objects have the same ownership problem.

**Fix:** Prepare an immutable request snapshot before the first await, and derive both reservation and wire payload from that snapshot.

### P5 [major] The Gemini tariff approves unknown model variants

**Where:** `src/lib/sanad/budget/tariffs.ts:37`, `src/lib/sanad/budget/tariffs.ts:51`

**Input / sequence:** Look up `gemini-unpriced-flash-v999` on `2026-11-22`, or configure that value as `SANAD_GEMINI_MODEL`.

**Wrong result:** `/^gemini-.*flash/` assigns the ordinary Flash tariff instead of returning `null`. Arbitrary future models and differently billed Flash variants receive an assumed price and image bound, allowing an attempt whose worst-case cost is unknown.

**Fix:** Enumerate supported model IDs and their verified billing rules. Reject unrecognized variants and moving aliases without a conservative, established bound.

### P6 [major] Purge can finish while leaving the uploaded blob behind

**Where:** `src/lib/sanad/storage/files.ts:72`, `src/lib/sanad/storage/files.ts:100`

**Input / sequence:**

1. Upload creates pending metadata.
2. Purge reads it and deletes the still-absent object.
3. Upload writes the object and commits `active`.
4. Purge commits the `purged` tombstone.

**Wrong result:** Upload already observed a non-purged record, so its cleanup does not run. The tombstone loses `objectKey`, and subsequent purge calls return immediately. Customer bytes remain stored after successful purge. The emulator test covers purge completing before PUT, which misses this ordering.

**Fix:** Persist a deletion state before object deletion, coordinate upload completion with it, and retain retryable cleanup information until late uploads are resolved.

### P7 [major] Subject revocation misses an already-started upload

**Where:** `src/lib/sanad/storage/files.ts:64`, `src/lib/sanad/storage/files.ts:93`

**Input / sequence:** Start an upload, delay its metadata creation, and let `revokeSubjectFiles` obtain its query snapshot. Commit the new metadata after that snapshot, then finish PUT and activation.

**Wrong result:** Subject revocation returns successfully, but the in-flight upload becomes active and can receive working signed links. Neither creation nor activation checks a subject revocation state.

**Fix:** Introduce a subject revocation state or generation checked transactionally during file creation and activation. Establish that barrier before enumerating existing files.

### P8 [major] Sanad download bearer tokens survive redaction

**Where:** `src/lib/sanad/redact.ts:35`, `src/lib/sanad/redact.ts:38`, `src/lib/sanad/storage/links.ts:72`

**Input / sequence:** Mint a file token, build its download URL, and pass that URL to `redactForLog` or include it in an error.

**Wrong result:** URL redaction preserves the path containing the complete bearer token. The JWT pattern does not match Sanad’s `kid.payload.signature` format. A log reader can reuse the link until expiry.

**Fix:** Redact `/api/sanad/files/<token>` paths and standalone Sanad file tokens before generic URL handling.

### P9 [major] JSON escaping defeats environment-secret replacement

**Where:** `src/lib/sanad/redact.ts:8`, `src/lib/sanad/redact.ts:23`

**Input / sequence:** Set a multiline `FIREBASE_PRIVATE_KEY`, then log `{ privateKey: process.env.FIREBASE_PRIVATE_KEY }`.

**Wrong result:** Serialization turns newlines into literal `\n` escapes. Replacement searches for the original environment value, which no longer matches. No PEM-specific rule catches the result, so private-key material reaches the log. Quotes and backslashes in other secrets create the same mismatch.

**Fix:** Scrub values before serialization and handle escaped secret representations in string/error inputs. Add PEM-block redaction.

### P10 [major] Common Egyptian phone formatting survives intact

**Where:** `src/lib/sanad/redact.ts:53`

**Input / sequence:** Redact `Call +20 (100) 123-4567`, `0100.123.4567`, or a spaced international number using U+00A0 between groups.

**Wrong result:** The pattern accepts only ASCII spaces and hyphens between digits. These realistic formats remain identifiable in logs; Arabic-Indic normalization does not fix their separators.

**Fix:** Normalize Unicode whitespace and recognize supported Egyptian phone formatting, including parentheses and dots, while retaining the existing date/time exclusions.

### P11 [major] Firestore and Undici bypass the network guard

**Where:** `src/lib/__tests__/sanad-test-guard.ts:44`, `src/lib/__tests__/sanad-emu-storage.test.ts:14`

**Input / sequence:** Set `FIRESTORE_EMULATOR_HOST` to a non-loopback emulator and invoke the storage suite’s database operations. Alternatively, request an external URL through the installed `undici` package.

**Wrong result:** The guard patches global fetch and HTTP/HTTPS methods only. Installed Firestore uses gRPC over HTTP/2 and sockets; Undici uses its own socket connections. Neither transport crosses those wrappers. The storage suite also omits the explicit loopback check present in the LLM emulator suite.

**Fix:** Enforce loopback at connection establishment across TCP/TLS/HTTP2, and centrally validate emulator endpoints before SDK initialization.

### P12 [major] Fetch redirects escape the loopback check

**Where:** `src/lib/__tests__/sanad-test-guard.ts:21`

**Input / sequence:** Fetch a loopback fixture with a POST body. Have it return HTTP 307 with an external `Location`.

**Wrong result:** Only the initial URL is checked. `realFetch` follows the redirect internally and forwards the POST body to the external host without re-entering the guard.

**Fix:** Disable automatic redirects in guarded fetch, or follow redirects manually with admission checks on every destination.

### P13 [major] A real webhook credential survives credential stripping

**Where:** `src/lib/__tests__/sanad-test-guard.ts:57`, `src/lib/__tests__/sanad-boundary.test.ts:95`

**Input / sequence:** Start a test process with `WAHA_WEBHOOK_HMAC_KEY` configured, then import the guard.

**Wrong result:** The production signing credential remains available: its name matches none of the deletion patterns. The boundary test repeats those same patterns, so its “production credentials are stripped” assertion accepts this omission.

**Fix:** Cover signing/HMAC/credential names or construct a minimal permitted test environment. Verify stripping with independently planted credential names rather than duplicating the implementation’s regex.

### P14 [minor] Crossing both budget thresholds records only the higher one

**Where:** `src/lib/sanad/budget/ledger.ts:75`, `src/lib/sanad/budget/ledger.ts:132`

**Input / sequence:** With total cap 100 and usage zero, reserve and settle 90.

**Wrong result:** Only the 80% alert is recorded. The 50% crossing is permanently missed if usage remains above it. `sanad-llm-boundary.test.ts:143` explicitly accepts this single-threshold result.

**Fix:** Return all crossed thresholds and write each alert transactionally. Cover a reservation crossing both thresholds.

### P15 [minor] Multiline imports evade the dashboard AI boundary test

**Where:** `src/lib/__tests__/sanad-boundary.test.ts:13`, `src/lib/__tests__/sanad-boundary.test.ts:107`

**Input / sequence:** A Sanad file contains a multiline import of `runStructuredPrompt` from `@/ai/gateway`, with the module specifier on the closing line.

**Wrong result:** The line-based scan misses it. The AST scan extracts `@/ai/gateway` without quotes, but its relevant forbidden regex requires a preceding quote. The forbidden dashboard gateway import would pass this boundary check.

**Fix:** Match normalized AST module specifiers using `/^@\/ai\//`, and add a multiline-import regression case.