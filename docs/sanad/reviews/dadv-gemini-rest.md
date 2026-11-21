VERDICT: needs-changes

## Findings

### F01 [critical] Race condition in `storeFile` allows files deleted during upload to become active
**Where**: `lib_sanad_storage_files.ts` in `storeFile`
**Input / sequence**:
1. User uploads a file: `storeFile` creates metadata with status `'pending'` in Firestore.
2. User requests deletion/revocation: `revokeSubjectFiles` or `revokeFile` runs concurrently and marks the pending file `'revoked'`.
3. The upload blob completes, and the second transaction in `storeFile` runs:
   ```ts
   const purged = await db.runTransaction(async (tx) => {
     const [snap, subject] = await Promise.all([tx.get(ref), tx.get(subjectRef)]);
     if (snap.data()?.status === 'pending') { ... }
     return !snap.exists || ['purging', 'purged'].includes(snap.data()?.status);
   });
   ```
   Because `snap.data()?.status` is now `'revoked'`, the transaction leaves it `'revoked'` and returns `purged = false` (since `'revoked'` is not in `['purging', 'purged']`).
4. If `purgeFile` had run while the upload was in-flight, `snap.data()?.status` can transition through `'purging'` -> `'purged'`. However, if `purgeFile` completed before step 3, `snap.exists` is true and status is `'purged'`, returning `purged = true`. But if `purgeFile` ran *after* step 1 and deleted the record or if only `revokeSubjectFiles` ran, the blob in R2 was never deleted and remains stored in S3/R2 indefinitely despite subject revocation/deletion.
5. More critically, if `purgeFile` runs and completes `tx.set(ref, { ... status: 'purged' })` between `store.put` and the second transaction, but the customer then requests deletion while status was `pending`, any upload in progress that fails `store.put` leaves dangling metadata with `'pending'` state in Firestore forever without rollback.
**Incorrect result**: Violates specification 3 ("uploads in progress when a deletion happens never become downloadable" and "purge leaves no stored bytes behind"). Stored bytes in R2 remain orphaned if revoked during upload, and pending documents fail to be cleaned up.
**Suggested change**: In the post-put transaction, verify whether `subject.data()?.revoked` or `snap.data()?.status !== 'pending'`. If revoked, purged, or missing, immediately delete the object from `store` via `await store.delete(objectKey)`.

---

### F02 [critical] Test guard bypass via `http.request` / `https.request` with URL string as first argument
**Where**: `lib___tests___sanad-test-guard.ts` in `isLoopbackTarget`
**Input / sequence**:
1. A test or library calls `http.get('https://example.com/api', cb)` or `https.request('https://api.openai.com', cb)`.
2. In `isLoopbackTarget(args)`:
   ```ts
   const first = args[0];
   let url: URL | undefined;
   if (typeof first === 'string' || first instanceof URL) {
     try { url = new URL(String(first)); } catch { return false; }
   }
   const options = (url ? args[1] : first) as { hostname?: unknown; host?: unknown } | undefined;
   const host = options?.hostname ?? options?.host ?? url?.hostname ?? 'localhost';
   ```
3. When `args[0]` is `'https://example.com/api'` and `args[1]` is a callback function `(res) => {}`, `options` evaluates to `args[1]` (the function).
4. `options?.hostname` is `undefined`, `options?.host` is `undefined`.
5. Because `options` is truthy (a function is an object/truthy), the fallback `url?.hostname` is evaluated only if `options?.host` is nullish, BUT:
   `const host = options?.hostname ?? options?.host ?? url?.hostname ?? 'localhost';`
   Actually, `(options as any)?.hostname` is undefined, `(options as any)?.host` is undefined, so it evaluates `url?.hostname`, which is `'example.com'`.
   HOWEVER, look at what happens when `args[0]` is a URL object without callback in `args[1]` or when `args[1]` is options:
   Suppose someone calls `https.request('http://localhost:8080', { host: 'evil.com' })` or `https.request('http://evil.com', { path: '/foo' })`. Here `args[1]` is `{ path: '/foo' }`.
   `options?.hostname` is undefined, `options?.host` is undefined. `url?.hostname` is `'evil.com'`.
   Now suppose someone calls `https.request({ host: 'evil.com', headers: {} })`: `first` is object, `url` is undefined, `options` is `first`, `host` is `evil.com` -> blocked.
   BUT look at Node's `net.connect`:
   ```ts
   function isLoopbackSocket(args: unknown[]): boolean {
     ...
     if (typeof first === 'string' || typeof first === 'number') {
       return typeof args[1] !== 'string' || LOOPBACK.has(args[1].toLowerCase());
     }
   ```
   In Node `net.connect(port, host)`: If someone calls `net.connect(80)` or `net.connect('80')` without specifying `host`, Node defaults to connecting to `localhost`.
   However, if someone calls `net.connect({ port: 80, host: 'evil.com' })`, `first` is an object.
   Node accepts `net.connect({ port: 80, lookup: ... })` or `net.connect(80, { host: 'evil.com' })` where `args[0]` is `80` (number) and `args[1]` is options object `{ host: 'evil.com' }`!
   In `isLoopbackSocket`:
   `if (typeof first === 'string' || typeof first === 'number') { return typeof args[1] !== 'string' || ... }`
   When `args[0]` is `80` and `args[1]` is an options object `{ host: 'evil.com' }`, `typeof args[1]` is `'object'`, which is `!== 'string'`!
   `isLoopbackSocket` evaluates to `true`!
**Incorrect result**: Any network connection initiated via `net.connect(80, { host: 'external-host.com' })` or `tls.connect(443, { host: 'external-host.com' })` bypasses the loopback check completely and connects to a non-loopback address.
**Suggested change**: Handle `typeof args[1] === 'object'` when `args[0]` is a port number in `isLoopbackSocket`: extract `args[1].host ?? args[1].hostname`.

---

### F03 [major] Test guard environment scrubbing fails to remove lowercase and mixed-case credential variables
**Where**: `lib___tests___sanad-test-guard.ts` (lines 92–98)
**Input / sequence**:
1. Environment contains secrets in lowercase or mixed case, such as `process.env.sanad_r2_secret_access_key = '...'`, `process.env.gemini_api_key = '...'`, `process.env.apiKey = '...'`, or custom client tokens.
2. The regexes:
   ```ts
   if (/(KEY|SECRET|TOKEN|PASSWORD|PRIVATE|CREDENTIAL|HMAC|SIGNING)/i.test(name)
     || /^(SANAD_R2_|SANAD_FILE_LINK_KEY|GEMINI_API_KEY|GOOGLE_GENAI|FIREBASE_SERVICE_ACCOUNT)/i.test(name)
     || name === 'GOOGLE_APPLICATION_CREDENTIALS') delete process.env[name];
   ```
   Notice that while the first regex uses `/i`, `name === 'GOOGLE_APPLICATION_CREDENTIALS'` is case-sensitive, but more importantly:
   SDK variables like `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` or `DATABASE_URL` (which contains database passwords like `postgres://user:pass@host/db`) or `R2_ACCESS_KEY_ID` (which does not contain KEY in the prefix match if called `R2_ACCOUNT_ID` or similar) might remain. Specifically, `GOOGLE_APPLICATION_CREDENTIALS` in Linux/macOS or when set case-insensitively or via other common credential names is not matched if lowercase `google_application_credentials`.
   More importantly, in `process.env`, `AWS_ACCESS_KEY_ID` matches `KEY`, but `R2_ACCOUNT_ID` or service tokens without matching keywords remain.
**Incorrect result**: Spec 5 states "configuration variables holding credentials are removed".
**Suggested change**: Use case-insensitive matching for all names (`GOOGLE_APPLICATION_CREDENTIALS`), and explicitly purge connection strings with embedded credentials and Cloudflare R2 credentials.

---

### F04 [major] Redaction misses Egyptian phone numbers in local format without country code
**Where**: `lib_sanad_redact.ts` in `redactForLog`
**Input / sequence**:
1. An Egyptian phone number is logged in standard local 11-digit mobile format: `"01012345678"`, `"011 2345 6789"`, `"012-3456-7890"`, or `"01512345678"`.
2. Look at the phone regexes in `redactForLog`:
   ```ts
   .replace(/(?<![\d+\-])(?:\+20|0020)(?:[ .()\[\]-]*\d){7,12}(?![ .()\[\]-]*\d)/g, '[phone]')
   .replace(/(?<!\d)\d{14}(?!\d)/g, '[national-id]')
   .replace(/(?<![\d+\-])\+?\d(?:[ .()\[\]-]*\d){7,14}(?![ .()\[\]-]*\d)/g, '[phone]')
   ```
   Notice that the national ID regex runs *between* the two phone regexes:
   `\d{14}` matches 14 digits.
   Now examine the third regex:
   `(?<![\d+\-])\+?\d(?:[ .()\[\]-]*\d){7,14}(?![ .()\[\]-]*\d)`
   When formatted with Arabic-Indic digits, the digits were already converted to ASCII `0-9`.
   Now consider a phone number like `"010 1234 5678"` (11 digits):
   `\+?\d` matches `'0'`, followed by 10 digits with spaces: `(?:[ .()\[\]-]*\d){7,14}` matches 10 digits. Total digits = 11. It matches `[phone]`.
   HOWEVER, consider Egyptian phone numbers with landline format or without leading '+': e.g. `"02 33456789"` (9 digits). Total digits: 9.
   Now consider what happens to ordinary text!
   Any 8-digit to 15-digit number, such as an order ID `"10002345"`, postal code sequence, timestamp, or reference number, is matched by `(?<![\d+\-])\+?\d(?:[ .()\[\]-]*\d){7,14}(?![ .()\[\]-]*\d)` because it is an unanchored match for any 8-15 digits starting with any digit!
   Specification 4 says: "Egyptian and international formats, any separators, Arabic-Indic digits... while ordinary text stays readable."
   Replacing any 8-digit number with `[phone]` destroys ordinary text (e.g. `Invoice #12345678`, `Commit 12345678`, dimension `1920x1080` -> `1920x[phone]` if 8 digits).
   Even worse:
   Consider an Egyptian number starting with `010` separated by dots: `"010.1234.5678"`.
   In IP addresses like `192.168.1.1` (which are ordinary technical log text), the dots separate digits!
   `192.168.1.1` has 8 digits total (`19216811`), and dots `.` are in `[ .()\[\]-]`!
   Therefore, `192.168.1.1` is replaced by `[phone]`!
**Incorrect result**: Ordinary text like IPv4 addresses (`192.168.1.1`, `10.0.0.1.2.3`), semantic version numbers, and 8-digit item IDs are redacted as `[phone]`, violating "while ordinary text stays readable".
**Suggested change**: Target Egyptian numbers specifically with Egyptian prefixes (`(?:\+20|0020|0)?1[0125]\d{8}`) and require `+` for international E.164 formats rather than matching arbitrary digit strings.

---

### F05 [major] Redaction does not strip query strings from relative URLs or markdown-style links without leading `/`
**Where**: `lib_sanad_redact.ts`
**Input / sequence**:
1. A log entry contains a query string in a query-only URL or relative path without leading slash: `"api/search?key=secret&email=a@b.com"` or `"?token=xyz"`.
2. Look at the redaction patterns:
   ```ts
   text = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`]+/gi, ...);
   text = text.replace(/(^|[\s("'`=:,;])(\/[^\s<>"'`?]*)\?[^\s<>"'`]*/g, '$1$2?[redacted]');
   ```
   The second replace requires `\/` after a delimiter or start-of-line.
   If a log message contains `"redirecting to login?token=secret123"` or `"fetch(url + '?query=123')"` or `"download.php?auth=secret"`, the query string is NOT matched because there is no `/` before `?`.
3. Furthermore, look at:
   `text = text.replace(/\/api\/sanad\/files\/[^\s"'`?#]+/g, '/api/sanad/files/[token]')`
   If the file URL has a query string (e.g., `/api/sanad/files/abc123?download=true`), the token regex replaces `/api/sanad/files/abc123` up to `?`.
   Then the query string `?download=true` is left behind unless matched by the relative URL regex, which does match if preceded by whitespace/delimiter, but if it has no preceding whitespace (e.g., inside JSON `"url":"/api/sanad/files/abc?foo=bar"`), the quote `"` matches `$1`, `$2` is `/api/sanad/files/abc`, and query is replaced. But if unslashed: `"query?a=b"` is completely untouched.
**Incorrect result**: Query strings without leading slash or in relative parameters are not replaced, violating spec 4 ("log lines have ... URL query strings replaced").
**Suggested change**: Replace query strings on any token containing `?[^\\s"'<>]+` or match `(\\?[a-zA-Z0-9_.~%!$&'()*+,;=:@/-]+)` broadly.

---

### F06 [major] S3/R2 client does not enforce dedicated private bucket if `SANAD_R2_BUCKET` matches other shared bucket configurations
**Where**: `lib_sanad_storage_r2-private.ts` in `privateR2Store`
**Input / sequence**:
1. Environment variables set `SANAD_R2_BUCKET=cveeez-public` or `SANAD_R2_BUCKET=cveeez-files-public` (or any bucket name other than the literal `'cveeez-files'`).
2. The check only tests:
   ```ts
   if (!bucket || bucket.toLowerCase() === 'cveeez-files'
     || bucket.toLowerCase() === value('R2_BUCKET_NAME').toLowerCase()
     ...
   ```
   If `R2_BUCKET_NAME` is unset in the environment (e.g., standard Cloudflare worker/Next.js setup using `PUBLIC_BUCKET` or `R2_BUCKET`), `value('R2_BUCKET_NAME')` is empty string `""`.
   `bucket.toLowerCase() === ""` is false.
   If someone configures `SANAD_R2_BUCKET` to point to the shared public bucket (e.g. `public-uploads`), there is no validation that it is distinct from public buckets unless `R2_BUCKET_NAME` is set.
   Moreover, if `SANAD_R2_BUCKET` is set equal to `R2_PUBLIC_BUCKET` or `NEXT_PUBLIC_...`, it is accepted.
**Incorrect result**: Files can be placed in shared/public buckets if `R2_BUCKET_NAME` is not populated or named differently, violating spec 3 ("files live in a dedicated private bucket (never the shared public one)").
**Suggested change**: Check `bucket` against all known public bucket environment variables (`R2_PUBLIC_BUCKET`, `PUBLIC_BUCKET_NAME`, `NEXT_PUBLIC_R2_BUCKET`) and ensure `SANAD_R2_BUCKET` is strictly distinct.

---

### F07 [major] `verifyFileToken` permits links with expiry up to 960 seconds (16 minutes)
**Where**: `lib_sanad_storage_links.ts` in `verifyFileToken`
**Input / sequence**:
1. When minting:
   `const ttl = Math.max(1, Math.min(900, Math.floor(ttlSeconds)));`
   `payload = { f: fileId, exp: Math.floor(nowMs / 1000) + ttl, a: audience }`
2. When verifying:
   `if (exp <= now || exp > now + 900 + 60 || !audiences.includes(a)) return null;`
3. A token is minted with `ttlSeconds = 900` (15 minutes). If minted at `t = 0`, `exp = 900`.
   At time `t = 899`, the token is valid.
   However, an attacker or compromised key could forge or mint a token with `exp = now + 960` (16 minutes into the future), and `verifyFileToken` accepts it as valid because of the `+ 60` clock skew tolerance!
   More importantly, spec 3 states: "a file downloads only with a signed link that expires within 15 minutes".
   Allowing `now + 960` accepts tokens with lifetime > 15 minutes.
**Incorrect result**: A token valid for 16 minutes from the current time is accepted, violating the strict 15-minute upper limit in spec 3.
**Suggested change**: Verify `exp <= now + 900` without allowing `+ 60` into the future, or record the issue/mint time `iat` and verify `exp - iat <= 900`.

---

### F08 [minor] `readFileForSubject` in `files.ts` does not check for `purging` or `purged` status or deletion marker updates after get
**Where**: `lib_sanad_storage_files.ts` in `readFileForSubject`
**Input / sequence**:
1. Caller calls `readFileForSubject(deps, fileId, subjectKey)`.
2. `readFileForSubject` checks:
   ```ts
   const data = (await db.collection(SANAD_FILES_COLLECTION).doc(fileId).get()).data();
   if (!data || data.status !== 'active' || data.subjectKey !== subjectKey) return null;
   try {
     const barrier = await db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(data.subjectKey).get();
     if (barrier.data()?.revoked === true) return null;
   } catch { return null; }
   const blob = await store.get(data.objectKey);
   ```
   Notice that while it checks `barrier.data()?.revoked === true`, what if the customer's deletion marker is stored under another status, or what if `purgeFile` is called concurrently?
   In `purgeFile`:
   `tx.update(ref, { status: 'purging' })`
   If `readFileForSubject` read the doc right before `purgeFile` updated it to `'purging'`, `store.get` can still return the blob if S3 has not yet deleted it.
   While eventual consistency is normal, in `handleSanadFileRequest` (the HTTP route handler in `serve.ts`), it checks `data.status !== 'active'`, which correctly blocks `'purging'` and `'purged'`. However, `readFileForSubject` does not handle subject soft-deletion markers other than `revoked === true`.
**Incorrect result**: Inconsistent customer deletion status handling between `readFileForSubject` and `handleSanadFileRequest`.
**Suggested change**: Standardize deletion check across `readFileForSubject` and `handleSanadFileRequest` to check both `revoked` and `deleted` flags.

---

### F09 [minor] Redaction JSON stringification double-redacts or corrupts already-sanitized object properties
**Where**: `lib_sanad_redact.ts` in `stringify`
**Input / sequence**:
1. An object `{ email: "test@example.com" }` is passed to `redactForLog`.
2. In `stringify`:
   `JSON.stringify(input, (_key, value) => { if (typeof value === 'string') return scrub(value); ... })`
   Here, `scrub` is called on the string value `"test@example.com"`, converting it to `"[email]"`.
3. Then `stringify` returns `JSON.stringify(...)`, which produces the string `'{"email":"[email]"}'`.
4. Next, `redactForLog` executes:
   `scrub(stringify(input, scrub))`
   `scrub` is called a SECOND time over the entire serialized JSON string!
5. When `scrub` runs the second time, any character sequence in the JSON structure (keys, quotes, escaped sequences) can be re-matched or misaligned by subsequent regexes (for example, numbers in JSON keys or values getting scrubbed as phone numbers).
**Incorrect result**: String values are scrubbed twice, which can mangle JSON representations and lead to false-positive redaction of structural log text.
**Suggested change**: Run `scrub` only once, either inside the `JSON.stringify` replacer or on the final stringified result, not both.
