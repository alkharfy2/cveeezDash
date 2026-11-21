VERDICT: needs-changes
SAFE TO PUT REAL CUSTOMER DATA THROUGH THIS: no — Concrete configuration, caching, logging, and failure sequences bypass the stated privacy and deletion guarantees.

## Findings

### F1 [major] Bucket separation depends on the caller supplying the public configuration

**Guarantee broken:** 1 — customer files never enter the dashboard’s public bucket, whatever the environment says.

**Where:** `src/lib/sanad/storage/r2-private.ts:11`, `src/lib/sanad/storage/r2-private.ts:18`; comparison: `src/lib/r2.ts:27`.

**Input / sequence:** The dashboard uses the public bucket `production-media` through `process.env.R2_BUCKET_NAME`. Application code calls `privateR2Store` with a selected environment containing `SANAD_R2_BUCKET: 'production-media'`, the endpoint and valid credentials, but omits `R2_BUCKET_NAME`. It then passes that store to `storeFile`.

**Wrong result:** The comparison uses the supplied dictionary’s missing `R2_BUCKET_NAME`, so it accepts the dashboard’s public bucket. Customer bytes are written there. Independently, the default factory accepts any differently named public bucket; neither omitting an ACL nor setting `Cache-Control` disables existing bucket public access.

**Fix:** Validate storage against authoritative deployment configuration, independently of caller-selected environment fields. Require a verified private bucket and appropriately scoped credentials; fail closed when privacy cannot be established.

**Test that would catch it:** Configure a nondefault public bucket, pass a partial environment selecting that same bucket, and assert rejection before PUT. Also cover an otherwise distinct bucket whose public access is enabled. Current tests check matching names only when both names appear in the supplied dictionary.

### F2 [major] Service-worker caching preserves downloads after expiry and revocation

**Guarantee broken:** 2, 3 and 6 — expired or revoked downloads must stop working, and file responses must never be cached.

**Where:** `next.config.ts:16`, `next.config.ts:47`.

**Input / sequence:** In a browser controlled by the production service worker, fetch `/api/sanad/files/<valid-token>?download=cv.png`. Let the successful response finish caching. Revoke or purge the file, or let the token expire, then fetch the identical URL again.

**Wrong result:** Workbox tests regular expressions against the complete URL. `/^\/api\//` therefore misses the request, while the image expression matches its query suffix. `StaleWhileRevalidate` caches the 200 response and returns it again even when the background request receives 404. Its cache admission checks status, not `Cache-Control: no-store`.

**Fix:** Make the first exclusion inspect `url.pathname.startsWith('/api/')`. Prevent every caching path, including frontend-navigation caching, from storing Sanad responses. Remove previously cached Sanad entries during service-worker activation.

**Test that would catch it:** Through a controlling service worker, fetch a valid link with extension-looking query parameters, revoke and expire it, then verify subsequent online and offline fetches cannot return the bytes. Existing tests assert response headers without exercising browser caching.

### F3 [major] Caddy records usable file capabilities in access logs

**Guarantee broken:** 4 — logs must not carry customer data or usable access to it.

**Where:** `deploy/vps/Caddyfile:16`, `deploy/vps/Caddyfile:18`, `deploy/vps/Caddyfile:23`.

**Input / sequence:** Download a customer CV through `/api/sanad/files/<valid-token>`.

**Wrong result:** The request is outside the static exclusion and enters the JSON access log with its token-bearing URI. Anyone with access to that log can replay the capability until expiry. The earlier application-logger redaction fix does not process Caddy’s logs.

**Fix:** Redact the Sanad token path before access-log serialization, or exclude these requests from URI-bearing logs and record only fixed, nonidentifying events. Cover query parameters and sensitive headers too.

**Test that would catch it:** Send a request containing a planted file token through the deployed Caddy configuration and assert the token is absent from all emitted log fields. Existing redaction tests cover `redactForLog`, not proxy logs.

### F4 [major] An ambiguous late PUT bypasses purge cleanup

**Guarantee broken:** 3 — successful purge must leave no blob, including uploads already in flight and partial failures.

**Where:** `src/lib/sanad/storage/files.ts:77`, `src/lib/sanad/storage/files.ts:78`, `src/lib/sanad/storage/files.ts:94`, `src/lib/sanad/storage/files.ts:134`.

**Input / sequence:**

1. An upload creates pending metadata and starts PUT.
2. `purgeFile` marks it purging, deletes the still-absent object, writes the purged tombstone, and returns successfully.
3. The pending PUT subsequently stores the bytes, but its response is lost and `store.put` rejects.

**Wrong result:** The catch returns `blob_put_failed` before checking the purged state or running late cleanup. The successfully purged file now has a surviving blob. A crash after the late PUT produces the same outcome. Retaining `objectKey` makes another purge possible, but nothing here requires that additional purge after an operation already reported success.

**Fix:** Keep durable upload and cleanup state. Do not report purge complete while an outstanding PUT can still materialize; reconcile ambiguous uploads and crashed writers through retryable cleanup.

**Test that would catch it:** Extend the delayed-PUT emulator case so PUT writes bytes and then throws after purge has returned. Assert that successful purge cannot leave those bytes behind. The current late-PUT tests assume PUT resolves successfully before cleanup.

### F5 [major] Downloads can authorize against state read before revocation

**Guarantee broken:** 3 — after revocation or purge succeeds, the file must no longer be downloadable.

**Where:** `src/lib/sanad/storage/serve.ts:32`, `src/lib/sanad/storage/serve.ts:39`, `src/lib/sanad/storage/serve.ts:41`; `src/lib/sanad/storage/files.ts:147`, `src/lib/sanad/storage/files.ts:153`.

**Input / sequence:** Start a download and let it read active metadata and an unrevoked subject barrier. Pause `store.get` before returning its bytes. Complete `revokeFile` or `revokeSubjectFiles`, then release the read. For purge, pause after the store has obtained the bytes, complete purge, then release them.

**Wrong result:** Both download paths return the bytes after the revocation operation has succeeded. No response had been delivered when revocation completed, but neither path revalidates authorization after its awaited blob read.

**Fix:** Coordinate outstanding reads with revocation and define a response-authorization point. Recheck authoritative file and subject state after blob retrieval before returning bytes; stronger completion semantics require revocation to account for outstanding readers.

**Test that would catch it:** Pause a blob read, complete each revocation operation, release the read, and assert denial. Current tests request files after revocation, without overlapping an already-started read.

### F6 [major] Wrong byte-container arguments bypass upload limits

**Guarantee broken:** 5 — nonempty and maximum-size checks must hold before any write, including careless callers.

**Where:** `src/lib/sanad/storage/files.ts:55`, `src/lib/sanad/storage/files.ts:60`.

**Input / sequence:** A JavaScript or loosely typed caller supplies `bytes: []`, or an ordinary number array containing `MAX_FILE_BYTES + 1` elements, with otherwise valid PDF input.

**Wrong result:** Arrays have no `byteLength`; both comparisons pass. `Uint8Array.from` subsequently produces either an empty buffer or an oversized buffer. Metadata and blob writes proceed, and the file becomes active.

**Fix:** Reject unsupported byte containers at runtime. Copy supported input, then validate the resulting owned buffer’s length before creating metadata or writing storage.

**Test that would catch it:** Submit empty and oversized arrays, plus an accidental `ArrayBuffer`, and assert rejection with zero metadata and blob writes. Existing validation tests supply only `Uint8Array` instances.

## Untested guarantees

- **1:** Public-bucket exclusion with partial caller environments, and actual bucket privacy rather than name separation.
- **2:** Token/key behavior across simultaneously running slots with different rotation configurations.
- **3:** Reads overlapping revocation or purge; late PUTs that commit then reject; uploader crashes after a completed purge.
- **4:** Absence of tokens and customer query text from reverse-proxy access logs.
- **5:** Runtime byte-container validation and caller mutation of upload bytes while metadata creation is awaiting completion.
- **6:** Cache exclusion through the real service worker; uniform responses and failure-cache headers through the actual GET route when runtime initialization, storage initialization, or underlying reads throw.