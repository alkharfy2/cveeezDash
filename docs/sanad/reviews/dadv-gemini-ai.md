VERDICT: needs-changes

## Findings

### X1 [critical] Images and test providers can bypass data privacy guarantees and customer allowlists
**Where**: `lib_sanad_llm_types.ts`, `providerRefusal` & `callStructured`
**Input / sequence**: 
A caller invokes `callStructured(providers, { dataClass: 'public', images: [{ mimeType: 'image/jpeg', base64: '...' }], ... })` or test providers are run with customer data (`dataClass: 'customer'`).
1. In `providerRefusal`, the check `if (dataClass === 'customer')` only runs when `dataClass === 'customer'`. When a request has `dataClass: 'public'` but contains `images`, the check is bypassed, sending images to providers that may train on inputs or aren't in `CUSTOMER_DATA_PROVIDERS`.
2. Furthermore, inside `if (dataClass === 'customer')`, `if (!p.testOnly && !CUSTOMER_DATA_PROVIDERS.some(...))` explicitly skips the allowlist check if `p.testOnly` is true. Outside production (e.g. dev/staging/preview), a test provider with arbitrary id or endpoint can receive customer data without being in `CUSTOMER_DATA_PROVIDERS`.
**Incorrect result**:
Specification 1 requires that *"all images and all audio go only to providers whose `trainsOnInputs` is false, whose id is in `CUSTOMER_DATA_PROVIDERS`, that point at the official API host, and that are budgeted"*. Under these inputs, images with `dataClass: 'public'` are sent to unapproved providers or providers that train on inputs, and test endpoints bypass official API host requirements and allowlist checks for customer data.
**Suggested change**:
In `callStructured`, treat any request with `(req.images?.length ?? 0) > 0` as requiring customer data privacy guarantees:
```typescript
const effectiveDataClass: SanadDataClass = (req.images?.length ?? 0) > 0 ? 'customer' : req.dataClass;
```
In `providerRefusal`, ensure that images and customer data are never sent to test doubles pointing away from the official API host or unallowed provider IDs unless strictly permitted by spec:
```typescript
if (effectiveDataClass === 'customer') {
  if (p.testOnly) return 'customer data cannot be sent to test providers';
  if (p.trainsOnInputs) return 'provider may train on customer data';
  if (!CUSTOMER_DATA_PROVIDERS.includes(p.id as any)) return 'provider not on the customer-data allowlist';
}
```

---

### X2 [critical] LLM byte-to-token reservation underestimates input tokens and upper bound
**Where**: `lib_sanad_budget_tariffs.ts`, `llmReserveMicroUsd`
**Input / sequence**:
A request containing Arabic, non-ASCII text, or dense JSON schema characters is processed: e.g., Arabic text `req.user = "┘à┘ç┘å╪»╪│ ╪¿╪▒┘à╪¼┘è╪º╪¬ ┘ê┘à╪¡╪º╪│╪¿"`.
`llmReserveMicroUsd` calculates:
```typescript
const inputBound = Buffer.byteLength(req.system, 'utf8') + Buffer.byteLength(req.user, 'utf8')
  + Buffer.byteLength(JSON.stringify(structuredJsonSchema(req)), 'utf8') + 200
  + (req.images?.length ?? 0) * tariff.imageTokenBound;
return positiveCost((inputBound * tariff.inMicroUsdPerMTok + req.maxTokens * tariff.outMicroUsdPerMTok) / 1_000_000);
```
Here `inputBound` treats bytes as equivalent to tokens (1 byte = 1 token). However, `tariff.inMicroUsdPerMTok` is priced per **million tokens** ($M tokens). For multi-byte UTF-8 sequences (such as Arabic where each character is 2ΓÇô3 bytes, but can tokenize into 1ΓÇô2 tokens per character or subword, or repetitive tokenization overhead), and especially since Gemini/Anthropic inject base system prompts, tool schemas, and formatting overhead, treating raw bytes directly with no safety factor or assuming 1 byte per token does not guarantee a strict mathematical upper bound. More critically, for ASCII text where 1 token can be 3ΓÇô4 characters (approx 4 bytes), bytes > tokens, but for image inputs and multi-turn wrappers, `req.images` tokens can exceed `imageTokenBound = 2000` (e.g. high-resolution images in Anthropic can take up to 1600 tokens per tile, easily reaching 4,000+ tokens per image).
**Incorrect result**:
The reserved cost is lower than the actual tokens billed by the provider, violating Specification 2: *"the bound must really be an upper bound of what the provider can bill"*.
**Suggested change**:
Ensure the reservation represents a true conservative upper bound: use conservative token ratio multipliers for Unicode text, set `imageTokenBound` to the maximum possible provider image cost (or dynamically compute from image dimensions/maximum resolution tiles), and add sufficient buffer for formatting and tool wrapping overhead.

---

### X3 [major] Ambiguous settlement on unexpected throw/process abort leaks or desynchronizes reservations
**Where**: `lib_sanad_llm_budgeted.ts`, `withLlmBudget` & `withAudioBudget`
**Input / sequence**:
1. `withLlmBudget` reserves budget: `const reservation = await reserve(...)`.
2. Inside `try { answer = await provider.structured(snapshot); } catch (err) { await settleBudget(..., { ...reservation, actual: null }); throw err; }`.
3. If an uncaught error occurs after `provider.structured` returns (for instance, if `answer.usage` is malformed, or if `settleBudget` throws/rejects or fails due to network partition during the post-call settlement), or if the process exits / crashes during execution, the reservation is either settled with `actual: null` (marking the entire reserved amount as permanently spent) even if the provider failed before billing, or left dangling as `state: 'reserved'` forever in Firestore without an expiry or recovery mechanism.
4. When `settleBudget` fails (returns `false` or rejects in `catch`), `withLlmBudget` ignores the return value of `settleBudget` and continues or throws without ensuring the ledger consistency.
**Incorrect result**:
The reservation remains permanently reserved in `LedgerState.reserved` because Firestore transaction failure inside `settleBudget` returns `false`, causing the reserved amount to lock up monthly quota indefinitely without settling.
**Suggested change**:
Implement retry logic or transactional guarantees for settlement, log un-settled reservations with an alert, and track reservation timeouts/reconciliations.

---

### X4 [major] Provider URL spoofing via port or userinfo in `isTestEndpoint`
**Where**: `lib_sanad_llm_providers_http.ts`, `isTestEndpoint`
**Input / sequence**:
A provider is initialized with a custom `baseUrl`, for example:
`baseUrl = "https://api.anthropic.com:8443"` or `baseUrl = "https://generativelanguage.googleapis.com:443/"`.
In `isTestEndpoint`:
```typescript
if (['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return true;
if (url.origin !== officialOrigin || url.pathname !== '/' || url.search || url.hash) {
  throw new Error('Invalid Sanad provider endpoint');
}
```
1. `url.origin` for `https://api.anthropic.com:8443` is `https://api.anthropic.com:8443`, which fails the check `url.origin !== officialOrigin`. But if `officialOrigin` is given with a port or if IPv6 loopback variants (e.g. `::1` without brackets or `127.0.0.2`) are passed, hostname checks diverge.
2. Conversely, for localhost/test detection: `['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)` returns `true` even if `url.protocol === 'http:'` or arbitrary ports are used. In `providerRefusal`, `if (p.testOnly && env.NODE_ENV === 'production')` refuses it, but if `NODE_ENV` is undefined or slightly different, test endpoints are accepted.
3. In `anthropicProvider`, `baseUrl.replace(/\/$/, '') + '/v1/messages'` is fetched, but if `baseUrl` is `https://api.anthropic.com/`, `url.pathname` is `/`. However if `baseUrl = "https://api.anthropic.com"`, `new URL("https://api.anthropic.com").pathname` is `""` (or `"/"` in WHATWG standard). If empty, `url.pathname !== '/'` throws on valid root URLs without trailing slashes.
**Incorrect result**:
Standard URLs without a trailing slash (like `https://api.anthropic.com`) can fail validation depending on WHATWG URL parser trailing slash normalization, or conversely allow non-default test host bypasses.
**Suggested change**:
Normalize URL pathname comparisons (`url.pathname === '/' || url.pathname === ''`), explicitly check ports (`url.port === '' || url.port === '443'`), and verify exact official host origins.

---

### X5 [major] `geminiPaidProvider` output tokens do not include thinking/internal tokens in reservation
**Where**: `lib_sanad_budget_tariffs.ts`, `llmReserveMicroUsd` vs `lib_sanad_llm_providers_gemini.ts`
**Input / sequence**:
Gemini 3.8 / 3.6 models use "thought tokens" (reasoning tokens). In `geminiPaidProvider`:
`outputTokens: (meta.candidatesTokenCount ?? 0) + (meta.thoughtsTokenCount ?? 0)`.
However, in `llmReserveMicroUsd`, the reservation only computes:
`req.maxTokens * tariff.outMicroUsdPerMTok`.
In Gemini API, `maxOutputTokens` restricts the candidate/response tokens, while thinking tokens can consume additional output tokens or billable generation budget up to the model's internal thinking budget limit, or if `maxOutputTokens` is set to e.g. 8192, thinking tokens are billed as output tokens. If the prompt triggers extensive thinking tokens, the billed output tokens can approach or exceed the anticipated token limits.
**Incorrect result**:
The reservation underestimates Gemini's billed output tokens when thinking/reasoning models are configured.
**Suggested change**:
Factor Gemini's thinking token budget into `llmReserveMicroUsd` when using reasoning models or ensure `generationConfig.thinkingConfig` explicitly limits thinking token count within reserved `maxTokens`.

---

### X6 [minor] Opus granule parsing allows negative or corrupted durations
**Where**: `lib_sanad_llm_audio-duration.ts`, `audioDurationBoundSeconds`
**Input / sequence**:
An Ogg Opus audio payload is submitted where the OpusHead page has `preSkip > granule`.
`const granule = Number(view.getBigUint64(lastPage + 6, true));`
If `granule < preSkip`, the function falls back: `if (!Number.isSafeInteger(granule) || granule < preSkip) return fallback;`.
However, if a malicious or truncated Ogg file contains multiple logical bitstreams, or an initial Ogg page marked with `OGG_CAPTURE` and `bytes[offset + 4] === 0` occurs in a secondary metadata packet, `lastPage` points to an intermediate Ogg page that is not the stream's final page (eos). The granule position of an intermediate page reflects only the elapsed time up to that page, which is significantly smaller than the total audio length.
**Incorrect result**:
`audioDurationBoundSeconds` calculates a duration bound much smaller than the actual recording length, under-reserving audio budget before sending the entire file to Groq Whisper.
**Suggested change**:
Verify the end-of-stream flag (0x04) in the Ogg page header (`bytes[lastPage + 5] & 0x04`) to ensure `lastPage` is truly the stream termination page, or default to byte-length fallback if no EOS page is found.
