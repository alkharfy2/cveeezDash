VERDICT: needs-changes

## Findings

### G1 [critical] Test guard causes synchronous uncaught exceptions and fails to intercept HTTP2/gRPC in test suites
**Where**: `lib___tests___sanad-test-guard.ts` (`globalThis.fetch` override and network client patching)
**Input / sequence**:
1. During a test, code issues a relative fetch, e.g. `fetch('/api/sanad/files/token')`, or passes a malformed URL.
2. `isLoopbackUrl('/api/sanad/files/token')` catches the `TypeError` and returns `false`.
3. In the rejection path, the template literal evaluates `new URL(url).host`. Because `url` is relative, `new URL('/api/sanad/files/token')` throws an unhandled `TypeError` synchronously instead of returning a rejected `Promise`.
4. Furthermore, Firestore Admin SDK communicates with Google Cloud via `@grpc/grpc-js` over `node:http2` and `node:net`. The test guard only patches `node:http` and `node:https`. Any SDK using HTTP2 / gRPC bypasses the loopback check completely.
**Incorrect result**:
Relative/invalid fetches crash test suites synchronously instead of rejecting cleanly. Outbound requests from HTTP2/gRPC clients (such as live Firestore Admin if credentials or metadata endpoints resolve) are not guarded against external network calls.
**Suggested change**:
In the `globalThis.fetch` override, safely extract hostname/host with fallback to `String(url)` without throwing, and return `Promise.reject(...)`. Also patch `node:http2` or `node:net` (or enforce loopback via `FIRESTORE_EMULATOR_HOST` verification) to ensure all outbound requests are confined to loopback.

---

### G2 [critical] Phone numbers with `0020` prefix are misclassified as national IDs or unredacted
**Where**: `lib_sanad_redact.ts` (`redactForLog`)
**Input / sequence**:
Log a string containing a standard Egyptian mobile number in unspaced international `0020` format, for example:
`sanadLog.info('audit', 'contact: 00201012345678')`
**Incorrect result**:
The number `00201012345678` is exactly 14 digits (4 prefix digits + 2 carrier digits + 8 subscriber digits). Because the 14-digit regex `/(?<!\d)\d{14}(?!\d)/g` runs before the phone regex, it replaces the phone number with `[national-id]` instead of `[phone]`. Furthermore, if an Egyptian phone number contains Arabic-Indic digits inside an email or query string, or if an email contains Arabic digits (`user١٢٣@example.com`), the email regex fails to match before normalization and leaves `user123@example.com` exposed in plaintext.
**Suggested change**:
Run Egyptian country-code phone matching (`0020` and `+20`) before generic 14-digit national ID replacement, normalize Arabic-Indic digits before email and URL pattern matching, and handle multi-device WhatsApp IDs containing colon device suffixes (`:device@s.whatsapp.net`).

---

### G3 [major] Relative and path-only URL query strings are not replaced by placeholders in logs
**Where**: `lib_sanad_redact.ts` (`redactForLog`)
**Input / sequence**:
Pass an API log line or path containing query parameters, for example:
`sanadLog.warn('http', 'GET /api/candidates?name=Ahmed&search=accountant')`
**Incorrect result**:
The URL query string replacement regex `/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`]+/gi` requires a URI scheme and authority (`protocol://`). Relative URLs, Next.js request paths, and standalone query strings like `?name=Ahmed&search=accountant` are ignored, and non-credential query parameters remain unredacted in log outputs, violating Specification 4 ("URL query strings replaced by placeholders").
**Suggested change**:
Add a regex to redact query strings on paths and query fragments (e.g. `/(?<=[/?&][a-zA-Z0-9_.-]+=)[^&\s"'>]+/g` or stripping `\?[^\s"'`<>]+` to `?[redacted]`).

---

### G4 [major] File token verification and download route ignore audience and customer subject checks
**Where**: `lib_sanad_storage_links.ts` (`mintFileToken`, `verifyFileToken`) and `lib_sanad_storage_serve.ts` (`handleSanadFileRequest`)
**Input / sequence**:
1. A link is minted with `audience: 'transport'` or for Customer A.
2. A request is made to `/api/sanad/files/[token]`.
3. `verifyFileToken` parses the token and returns `{ fileId, audience }`.
4. `handleSanadFileRequest` checks `data.status === 'active'` and fetches the blob, but completely ignores `verified.audience` and never verifies `data.subjectKey` against the token or the request context.
**Incorrect result**:
A signed link minted for one audience or customer context cannot be validated against the customer (`data.subjectKey`), meaning customer isolation relies purely on the secrecy of the capability URL rather than subject binding during link verification, violating Specification 3 ("every download re-reads the file's metadata... and one customer's file is not returned for another customer").
**Suggested change**:
Include `subjectKey` in `mintFileToken` payload (`s: subjectKey`), and in `handleSanadFileRequest`, assert `data.subjectKey === verified.subjectKey` and validate `verified.audience`.

---

### G5 [major] `getSanadLlmProviders` returns unbudgeted providers that bypass ledger reservations
**Where**: `lib_sanad_llm_providers_index.ts` (`getSanadLlmProviders`, `getSanadTranscribers`)
**Input / sequence**:
1. Caller initializes providers using `getSanadLlmProviders(env)`.
2. Caller passes these providers to `callStructured(providers, req)`.
**Incorrect result**:
`anthropicProvider` and `geminiPaidProvider` are constructed as raw providers without being wrapped by `withLlmBudget`. When called, `callStructured` sends structured LLM requests directly over HTTP without making reservations on the monthly Firestore ledger, bypassing the $30 monthly cap and preview sub-pool specified in Specification 2.
**Suggested change**:
Accept `options: SanadBudgetOptions` in `getSanadLlmProviders` and `getSanadTranscribers` (or wrap them in factory utilities) so providers are always wrapped with `withLlmBudget` and `withAudioBudget`.

---

### G6 [major] Test guard does not clean configuration variables matching general key patterns
**Where**: `lib___tests___sanad-test-guard.ts` (environment variable sanitization loop)
**Input / sequence**:
Run tests in an environment where signing or encryption keys are configured with names like `SANAD_SIGNING_KEY`, `JWT_KEY`, or `STORAGE_CREDENTIALS`.
**Incorrect result**:
The regex `/(API_KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY|ACCESS_KEY)/i` deletes variables containing `API_KEY` or `PRIVATE_KEY`, but fails to match variables named with `KEY` (such as `SANAD_SIGNING_KEY`) or `CREDENTIALS` (other than `GOOGLE_APPLICATION_CREDENTIALS`). In contrast, `redact.ts` uses `/(KEY|SECRET|TOKEN|PASSWORD|PRIVATE|CREDENTIAL)/i`. Sensitive configuration keys remain in `process.env` during test execution, violating Specification 5.
**Suggested change**:
Update the cleanup regex to `/(KEY|SECRET|TOKEN|PASSWORD|PRIVATE|CREDENTIAL)/i` to match `redact.ts` and eliminate all secret configuration variables.

---

### G7 [minor] Ambiguous settlements charge full worst-case reservation when providers return valid output with missing usage
**Where**: `lib_sanad_llm_budgeted.ts` (`withLlmBudget`, `withAudioBudget`)
**Input / sequence**:
An LLM provider returns a successful response with valid JSON matching schema (`answer.json`), but omits `answer.usage`.
**Incorrect result**:
`withLlmBudget` evaluates `answer?.usage ? llmActualMicroUsd(answer.usage, tariff) : null`. Because `usage` is undefined, `actual` is `null`. `settleBudget` treats `null` as ambiguous and bills the entire worst-case reservation `reservedAmount` as spent, penalizing the monthly ledger cap despite a valid request completion.
**Suggested change**:
When `answer.usage` is omitted on successful output, estimate actual spend from output length or record estimated tokens rather than forfeiting the entire worst-case reservation.
