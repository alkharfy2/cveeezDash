VERDICT: needs-changes
SAFE TO PUT REAL CUSTOMER DATA THROUGH THIS: no — Concrete inputs expose credentials and customer identifiers, OAuth paths remain reachable through MCP, and test isolation permits external connections.

## Findings

### G1 [major] MCP OAuth exclusion does not cover document ancestry

**Guarantee broken:** 5 — `sanad_oauth*` is unreachable through every MCP path.

**Where:** `src/lib/mcp/generic-tools.ts:222`, `:342`, `:446`; `src/lib/mcp/read-tools.ts:626`.

**Input / sequence:** Store `sanad_oauth_tokens/u/notes/n` containing private OAuth material. Call `read_document` with `collection: "notes"`, `parentPath: "sanad_oauth_tokens/u"`, `id: "n"`. A collection-group read of `notes` also reaches it. Separately, `get_task({taskId:"t/sanad_oauth_tokens/u"})` reads `tasks/t/sanad_oauth_tokens/u` without checking its actual collection.

**Wrong result:** Generic parent validation allows unknown Sanad OAuth ancestors, collection groups ignore ancestry, and specific tools accept document paths as IDs. Private descendant documents can be returned on both servers. A generic cursor pointing at `sanad_oauth_tokens/u` also reads the root credential document and exposes its existence.

**Fix:** Apply one path policy to every document reference, cursor and ancestor. Enforce registered subcollection parent patterns; disable collection-group operations that cannot respect those restrictions. Validate IDs in specific tools.

**Test that would catch it:** Seed these paths and exercise registered callbacks on both roles, including reads, describe, counts and collection groups. Assert rejection before Firestore access. Current registry tests exercise collection-name guards, not these paths.

### G2 [major] Runtime credentials survive the redacting logger

**Guarantee broken:** 1 — No logged API key, token or password.

**Where:** `src/lib/sanad/redact.ts:8`, `:24`, `:36`.

**Input / sequence:** With these values absent from `process.env`, call:

```ts
sanadLog.error('oauth', 'failed', {
  password: 'Mango!Garden',
  refresh_token: '1//CustomerRefreshCredentialABC',
  'x-api-key': 'OpaqueCustomerCredentialABC'
});
```

**Wrong result:** All three values survive. Object keys are ignored during value scrubbing, and the final JSON does not match the unquoted `x-api-key:` pattern. Opaque credentials obtained at runtime lack the recognized provider prefixes.

**Fix:** Redact sensitive object fields recursively and handle credential assignments in strings/errors. Avoid logging arbitrary payloads as the fallback.

**Test that would catch it:** Capture logs containing nested credential fields and equivalent error messages, with planted values deliberately absent from the environment. Existing tests cover environment values and selected token shapes.

### G3 [major] MCP errors echo customer identifiers without Sanad redaction

**Guarantee broken:** 1 — Returned errors contain no email address or phone number.

**Where:** `src/lib/mcp/generic-tools.ts:253`; `src/lib/mcp/serialize.ts:31`, `:274`.

**Input / sequence:** Call `read_document` with `collection: "sanad_files"` and `id: "alice@example.com/cv"`.

**Wrong result:** ID validation constructs an error containing the supplied email. MCP’s error serializer returns it unchanged because its patterns scrub credentials, not email addresses, phone numbers or general URL queries.

**Fix:** Apply the Sanad error redaction policy to errors returned from Sanad MCP operations, including validation failures.

**Test that would catch it:** Invoke registered Sanad read callbacks with malformed IDs and paths containing planted emails, phones and queries; assert none survive the returned error.

### G4 [major] UDP, DNS and child processes escape the network guard

**Guarantee broken:** 3 — No non-loopback access by any transport or child process.

**Where:** `src/lib/__tests__/sanad-test-guard.ts:65`, `:77`, `:95`.

**Input / sequence:** After importing the guard, send a UDP datagram through `node:dgram`, use a `node:dns` resolver configured with a non-loopback DNS server, or spawn a fresh Node child that calls `https.get("https://example.com")`.

**Wrong result:** These APIs are unguarded. The child receives fresh, unpatched network modules. External traffic does not cross the patched parent-process HTTP/TCP functions.

**Fix:** Enforce an inherited network restriction covering subprocesses and all transports. Explicitly restrict DNS, UDP and subprocess/worker execution where necessary.

**Test that would catch it:** Add independent denial checks for UDP, explicit DNS resolvers and child/worker requests, proving rejection before external traffic. The boundary suite currently checks none of these.

### G5 [major] A custom DNS lookup can redirect an approved loopback connection

**Guarantee broken:** 3 — Socket connections remain confined to loopback.

**Where:** `src/lib/__tests__/sanad-test-guard.ts:61`, `:93`.

**Input / sequence:**

```ts
net.connect({
  host: 'localhost',
  port: 443,
  family: 4,
  lookup: (_host, _options, callback) =>
    callback(null, '1.1.1.1', 4)
});
```

**Wrong result:** Both socket checks approve the literal hostname `localhost`. The original connection code then uses the supplied non-loopback address without another guard check.

**Fix:** Validate resolved addresses before connection establishment, or pin approved loopback names to loopback literals and reject incompatible custom lookups.

**Test that would catch it:** Supply this lookup and assert guard rejection before connection establishment. The existing lookup assertion uses an already-forbidden hostname, so it never tests this case.

### G6 [major] The runner does not install isolation in every Sanad test process

**Guarantee broken:** 3 — Every Sanad test process is isolated and credential-free.

**Where:** `scripts/run-tests.mjs:27`; `package.json:13`, `:14`.

**Input / sequence:** Run the existing `sanad-emu-cap` suite with a non-loopback `FIRESTORE_EMULATOR_HOST` and production credentials in the parent environment. That suite does not import the guard.

**Wrong result:** The runner starts it with the entire inherited environment and no mandatory guard bootstrap. Firestore attempts the configured external endpoint. Running the boundary suite earlier provides no protection because every suite gets a separate process.

**Fix:** Bootstrap isolation before loading every Sanad suite, validate emulator destinations centrally, and construct the child environment explicitly.

**Test that would catch it:** Exercise the runner against a suite with no guard import. Verify that external emulator configuration is rejected and planted credentials never reach suite code.

### G7 [major] Credential stripping still depends on incomplete variable-name guesses

**Guarantee broken:** 3 — A guarded test process holds no production credential.

**Where:** `src/lib/__tests__/sanad-test-guard.ts:98`.

**Input / sequence:** Start a guarded process with `SMTP_PASS=production-mail-password` or `DATABASE_URL=postgresql://user:production-password@db.example/app`.

**Wrong result:** Both credentials remain in `process.env`; neither variable name matches the deletion patterns. This remains possible after the earlier signing-key fix.

**Fix:** Use a minimal permitted test environment, adding synthetic credentials explicitly where required, instead of inheriting everything except recognized secret names.

**Test that would catch it:** Plant credentials under these names and assert their absence after bootstrap. Current planted-name tests all use names already recognized by the implementation.

### G8 [major] Query-only strings still leak authorization codes and state

**Guarantee broken:** 1 — No URL query appears in logs or redacted errors.

**Where:** `src/lib/sanad/redact.ts:42`, `:51`; `src/lib/__tests__/sanad-redact.test.ts:117`.

**Input / sequence:** Log `new URL(request.url).search` containing:

```text
?code=CustomerAuthorizationCode&state=CustomerState
```

**Wrong result:** The complete query survives. Generic query removal requires an absolute URL or a leading slash; the parameter-specific rule recognizes neither `code` nor `state`. The previous relative-query fix remains incomplete.

**Fix:** Redact standalone query strings and relative URL references consistently, including unrecognized parameter names.

**Test that would catch it:** Assert removal of arbitrary query-only parameters. Update the existing assertion that explicitly preserves `&ok=yes`.

### G9 [major] Hyphen-prefixed and slash-formatted phone numbers remain identifiable

**Guarantee broken:** 1 — Egyptian and commonly formatted international phone numbers never appear in logs.

**Where:** `src/lib/sanad/redact.ts:61`, `:63`.

**Input / sequence:** Log `subject=customer-01012345678` or `contact=+49 30/1234567`.

**Wrong result:** Both phone numbers survive completely. The first is excluded by the negative lookbehind for `-`; the second is split into groups too short to match because `/` is not an accepted separator. Arabic-Indic normalization does not repair either problem.

**Fix:** Recognize phones embedded in identifier prefixes and common international separator formats without relying on the current restrictive preceding-character rule.

**Test that would catch it:** Add exact-output assertions for both examples, including Arabic-Indic equivalents, alongside benign identifier/readability cases.

## Untested guarantees

- **1:** Non-ASCII email addresses and quoted email local parts have no redaction assertions.
- **2:** Forbidden-import checks omit API, cron and dashboard files; computed imports and aliased `require` calls are not enforced.
- **2:** Logger-only enforcement does not cover dashboard pages, aliased consoles, `globalThis.console`, or direct stdout/stderr writes.
- **3:** There is no explicit HTTP/2 contract test proving rejection before DNS or connection establishment.
- **4:** Actual unauthorized route behavior is untested; removing a rejection’s `return` can leave the AST assertions satisfied.
- **4:** Route discovery ignores `route.js` and other supported extensions, so those new routes need no matrix row to pass.
- **4:** Browser denial is checked by absence of named rules, not emulator authorization tests; a permissive wildcard rule would escape that check.
- **5:** Actual mutation callbacks and viewer registration are untested for Sanad; registry-helper assertions do not prove callback enforcement.
- **5:** Sanad document serialization has no tests for nested credentials, private URLs, or sensitive-field filter/count/order oracles.