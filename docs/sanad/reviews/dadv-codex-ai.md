VERDICT: needs-changes
SAFE TO PUT REAL CUSTOMER DATA THROUGH THIS: no — image admission can permit training providers, and several execution and accounting paths bypass the stated safeguards.

## Findings

### A1 [major] Images inherit a caller’s public-data classification

**Guarantee broken:** 1 — every image must receive customer-data admission.

**Where:** `src/lib/sanad/llm/types.ts:121`; `src/lib/sanad/llm/providers/index.ts:12`.

**Input / sequence:** Configure an unpaid Gemini key without `SANAD_GEMINI_PAID=true`. Obtain budgeted providers through the factory and call `callStructured` with a customer photo, `images: [photo]`, and `dataClass: 'public'`. The same request can reach Gemini after an Anthropic failure.

**Wrong result:** Admission ignores the images and permits the provider whose `trainsOnInputs` is true.

**Fix:** Derive the effective classification from the request: any image makes it customer data, regardless of the supplied classification.

**Test that would catch it:** Send a public-labelled image through a failing primary and unpaid fallback; assert zero fallback requests. Existing image tests check only the image-count limit.

### A2 [major] Exported adapters still execute without admission or budgeting

**Guarantee broken:** 1 and 2 — every real attempt must pass admission and reserve first.

**Where:** `src/lib/sanad/llm/providers/anthropic.ts:15`; `src/lib/sanad/llm/providers/gemini.ts:14`; `src/lib/sanad/llm/providers/groq-whisper.ts:19`.

**Input / sequence:** Exhaust the ledger, then call `anthropicProvider({ apiKey }).structured(req)` directly. Alternatively, call an unpaid Gemini adapter’s `structured(customerRequest)` or a raw transcriber’s `transcribe`.

**Wrong result:** HTTP executes without consulting the ledger or `providerRefusal`. The earlier factory/boundary fix remains incomplete: the exported execution methods bypass both protections.

**Fix:** Make dispatch require admission and a reservation internally, or make raw adapters inaccessible to application callers and require an authorized reservation capability.

**Test that would catch it:** Exercise every exported execution path with an exhausted ledger and assert zero HTTP requests. Current adapter tests deliberately execute raw methods without reservations.

### A3 [major] A supplied environment can disable production refusal

**Guarantee broken:** 1 — test-only providers must be refused in production.

**Where:** `src/lib/sanad/llm/types.ts:95`, `src/lib/sanad/llm/types.ts:121`, `src/lib/sanad/llm/types.ts:173`.

**Input / sequence:** Run with `process.env.NODE_ENV === 'production'`. Pass a configuration subset such as `{}` as the boundary’s `env`, and supply a loopback adapter or `fakeProvider`.

**Wrong result:** Production refusal checks the supplied object only. The test provider runs; a loopback adapter receives customer bytes despite being test-only and non-official. This also works on fallback.

**Fix:** Enforce the actual process’s production restriction independently of caller-supplied configuration.

**Test that would catch it:** Set the ambient environment to production, pass `{}` and `{ NODE_ENV: 'test' }`, and verify refusal for text and audio. Existing tests always supply the expected production value explicitly.

### A4 [major] A Vorbis comment can impersonate an Opus identification header

**Guarantee broken:** 2 — audio reservations must bound billable duration.

**Where:** `src/lib/sanad/llm/audio-duration.ts:18`, `src/lib/sanad/llm/audio-duration.ts:36`; `src/lib/sanad/llm/budgeted.ts:55`.

**Input / sequence:** Submit a valid 300-second, 16 kHz Ogg/Vorbis file containing the comment `OpusHead!!!!`, with `durationBoundSeconds: 1`. Its final granule is 4,800,000. Have 5,000 micro-USD remaining.

**Wrong result:** The comment sets `opus = true`; the parser uses 48 kHz and returns 101 seconds. It reserves 3,115 micro-USD, although 300 seconds costs 9,250, exceeding the remaining allowance by 4,250. The D3 fix checks for a byte sequence, not an Opus logical stream.

**Fix:** Validate the codec identification packet within parsed Ogg stream boundaries and associate granules with that stream. Reject unsupported or ambiguous stream arrangements.

**Test that would catch it:** Use a valid Vorbis fixture with `OpusHead` in metadata and assert a bound of at least 300 seconds. The current Vorbis regression merely removes the header string.

### A5 [major] The fallback bitrate assumption is not an audio-duration bound

**Guarantee broken:** 2 — accepted media must have a bounded worst-case bill.

**Where:** `src/lib/sanad/llm/audio-duration.ts:10`; `src/lib/sanad/llm/budgeted.ts:55`.

**Input / sequence:** Submit a valid mono, 8-bit PCM WAV at 100 samples/second containing 30,000 samples: 300 seconds and 30,044 bytes with a standard header. Set `durationBoundSeconds: 1`, with 8,000 micro-USD remaining.

**Wrong result:** The byte formula returns 241 seconds and reserves 7,431 micro-USD. A billed 300-second transcription costs 9,250, exceeding the allowance by 1,250. The format contains no minimum bitrate that justifies the assumed 1 kbps floor.

**Fix:** Establish duration from validated media structure or decoding. Deny formats whose duration cannot be bounded; do not substitute a guessed bitrate.

**Test that would catch it:** Compare the reservation against the duration of valid low-rate WAV and compressed-silence fixtures. Current tests check the byte formula using garbage buffers.

### A6 [major] The last transcription segment is mistaken for full billable duration

**Guarantee broken:** 2 — ambiguous usage must retain the reservation.

**Where:** `src/lib/sanad/llm/providers/groq-whisper.ts:31`; `src/lib/sanad/llm/budgeted.ts:64`.

**Input / sequence:** Transcribe a 120-second recording containing speech followed by silence. The response contains text and a final segment ending at 10 seconds, but omits `duration`. With a 5,000 micro-USD cap, make two such requests.

**Wrong result:** Each request reserves 3,731 micro-USD but settles at 309 using the segment end. Both requests are admitted, although their full recording charges total 7,400. The ledger records only 618. A segment endpoint does not establish the recording’s billable length.

**Fix:** Treat missing full-file duration as ambiguous and retain the reservation, unless validated media information establishes the complete billable duration.

**Test that would catch it:** Return segments ending before trailing silence with no duration, then verify that a second request is denied. Existing provider tests explicitly endorse settlement duration derived from the final segment.

### A7 [major] The request snapshot leaves the schema mutable

**Guarantee broken:** 2 — reservation and dispatch must price the same immutable request.

**Where:** `src/lib/sanad/llm/budgeted.ts:28`; `src/lib/sanad/llm/schema.ts:6`; `src/lib/sanad/llm/providers/anthropic.ts:22`.

**Input / sequence:** Construct `z.object(shape)` from a shared mutable shape. Start a request and pause its Firestore reservation. Add a field with a large description or enum to `shape`, then resume.

**Wrong result:** Pricing serialized the original schema. Dispatch serializes the same referenced schema again after mutation, sending substantially more billable input against the original reservation. The earlier snapshot fix remains incomplete.

**Fix:** Prepare an immutable wire payload, including the serialized schema, before the first await. Use that exact payload for pricing and dispatch.

**Test that would catch it:** Extend the paused-reservation test to mutate the shared schema shape and assert unchanged wire bytes. The current test mutates text, token limits, and images only.

### A8 [major] Non-finite cap settings disable cap comparisons

**Guarantee broken:** 2 — total and free-pool limits must fail closed under misconfiguration.

**Where:** `src/lib/sanad/budget/ledger.ts:62`, `src/lib/sanad/budget/ledger.ts:118`.

**Input / sequence:** Supply caps parsed from malformed environment values, producing `{ total: NaN, freePool: NaN, anchorDay: 1 }`. Repeatedly request finite positive reservations.

**Wrong result:** All cap comparisons against `NaN` are false, so reservations succeed indefinitely. A non-finite free-pool ceiling alone permits free work to consume the whole total budget. Only the requested amount is validated.

**Fix:** Validate cap settings before constructing ledger references or admitting reservations: finite safe integers, valid ranges, and a valid period anchor. Deny malformed settings.

**Test that would catch it:** Exercise `NaN`, infinity, and invalid anchors in caps through both the pure rule and ledger wrapper. Existing invalid-number tests cover amounts only.

### A9 [major] Delayed reservations can authorize spending in the wrong month

**Guarantee broken:** 2 — the active period’s cap and tariff validity must govern dispatch.

**Where:** `src/lib/sanad/llm/budgeted.ts:29`, `src/lib/sanad/llm/budgeted.ts:35`, `src/lib/sanad/llm/budgeted.ts:52`; `src/lib/sanad/budget/ledger.ts:119`.

**Input / sequence:** Begin a reservation immediately before Cairo month-end. Delay Firestore until after midnight. The provider request then starts in the new month, while ordinary new-month requests consume that month’s full allowance.

**Wrong result:** The delayed request is charged to the previous ledger, allowing new-month calls above the monthly cap. Similarly, a reservation delayed across tariff expiry still dispatches using the expired tariff.

**Fix:** Recheck period and tariff validity immediately before dispatch. If they changed, release the known-unsent reservation and obtain a valid reservation for the current period before sending.

**Test that would catch it:** Pause reservation completion, advance the clock across month-end or tariff expiry, then inspect dispatch and ledger selection. Existing rollover tests cover only synchronous `periodKey` calculations.

### A10 [major] Empty decoded answers can become successful values

**Guarantee broken:** 4 — an empty answer must never be returned as a value.

**Where:** `src/lib/sanad/llm/types.ts:140`; `src/lib/sanad/llm/providers/anthropic.ts:31`; `src/lib/sanad/llm/providers/gemini.ts:30`.

**Input / sequence:** Use `schema: z.string()` and receive Gemini JSON `""`. Separately, use a defaulted object schema and receive an Anthropic `emit` block without `input`.

**Wrong result:** The first returns `value: ''` with an `ok` attempt. The second passes `undefined` into Zod, which can manufacture the default object and report success despite absent output.

**Fix:** Reject absent and blank raw answers independently of schema acceptance, before applying defaults or transformations.

**Test that would catch it:** Exercise empty JSON strings, missing tool input, and permissive/defaulted schemas. Existing empty-answer tests use missing candidates, missing tool blocks, or explicit `noAnswer`.

## Untested guarantees

- G1: Images receive customer-data admission regardless of the caller’s classification.
- G1/G2: Every publicly callable execution path enforces admission and reservation.
- G1: Ambient production restrictions survive omitted or conflicting caller-supplied environment values.
- G2: Duration bounds hold for valid media with misleading metadata, low bitrates, mismatched MIME types, and chained streams.
- G2: Partial usage retains reservations, including absent Gemini output counters despite nonempty output.
- G2: Real image tokenization, provider-added schema/tool overhead, and Gemini thinking remain within the reserved bound; current tests assert formulas and small fabricated usage counts.
- G2: Malformed caps fail closed, and delayed reservations remain valid at dispatch across period and tariff boundaries.
- G2: Reservation accounting remains safe after transaction failures or process death, and concurrent duplicate settlements apply once.
- G3: Redirect refusal is enforced by the adapter independently of the test network guard.
- G3: Timeouts abort stalled response bodies after headers; non-timeout transport and JSON-decoding errors cannot leak secrets through causes, properties, or logs.
- G4: Missing or blank decoded answers remain failures under permissive and defaulted schemas.