VERDICT: needs-changes

## Findings

### B1 [critical] More than one preview item carrying a contact when site index does not match contact index
- **Where**: `funnel-preview.ts`, in `buildFreePreview` (lines 71–85)
- **Input**: A profile matched against 2 vacancies. Vacancy 1 has only an apply email (no URL, e.g. `evidence[0] = { employer: 'Acme', url: null, email: 'apply@acme.com' }`). Vacancy 2 has an apply site URL (`evidence[1] = { employer: 'Beta', url: 'https://beta.com/apply', email: null }`).
- **Wrong result**: `siteIndex` is evaluated as `1` (since `evidence[1].url !== null`). `contactIndex` becomes `1`. During mapping:
  - For `index = 0`: `index !== contactIndex` is true, so `contact` is `null`.
  - For `index = 1`: `index !== contactIndex` is false, so `siteIndex >= 0` evaluates to true, assigning `{ kind: 'url', value: proof.url! }`.
  However, consider when Vacancy 1 has an apply URL (`evidence[0].url = 'url1'`) and Vacancy 2 has an apply email (`evidence[1].email = 'email2'`). But now suppose a vacancy has BOTH an apply URL and an apply email, or suppose:
  In the logic:
  ```ts
  const siteIndex = evidence.findIndex((e) => e.url !== null);
  const contactIndex = siteIndex >= 0 ? siteIndex : evidence.findIndex((e) => e.email !== null);
  ...
  contact: index !== contactIndex ? null : siteIndex >= 0
    ? { kind: 'url', value: proof.url! } : { kind: 'email', value: proof.email! },
  ```
  Now consider the case: `evidence[0] = { url: null, email: 'job@corp.com' }` and `evidence[1] = { url: null, email: 'hire@other.com' }`. Here `siteIndex = -1`, `contactIndex = 0`. Vacancy 0 gets `email`.
  Now consider: Vacancy 0 has neither (`url: null, email: null`), Vacancy 1 has an email (`url: null, email: 'e1'`), Vacancy 2 has an email (`url: null, email: 'e2'`). `siteIndex = -1`, `contactIndex = 1`. Item 1 gets contact.
  Now consider: Vacancy 0 has email and site URL (`url: 'https://site'`, `email: 'e@site'`). `siteIndex = 0`, `contactIndex = 0`.
  Now consider: Look closely at `funnel-preview.ts`:
  ```ts
  const siteIndex = evidence.findIndex((e) => e.url !== null);
  const contactIndex = siteIndex >= 0 ? siteIndex : evidence.findIndex((e) => e.email !== null);
  ```
  Look at the specification:
  "EXACTLY ONE item carries a contact (a valid site link first, else a verbatim apply email from an email-channel posting); every other item and every display field (title, employer, reasons) carries no email, URL, phone number or handle."
  In `buildFreePreview`:
  If `evidence[0]` has no site URL, but has an email from a posting where `p.channel !== 'email'` (e.g. posting has `p.channel === 'site'` or other channel, or postings loop):
  In lines 57-67:
  ```ts
  if (email === null && p.channel === 'email' && ['email_auto', 'email_needs_approval'].includes(p.disposition)
    && typeof p.applyEmail === 'string' && p.applyEmail.trim()) email = p.applyEmail;
  ```
  Look at lines 87-92:
  ```ts
  if (containsContact(JSON.stringify([item.titleAr, item.employerAr, item.placeAr, item.reasonsAr]))) {
    item.titleAr = roleLabel;
    item.employerAr = null;
    item.reasonsAr = [];
    sanadLog.warn('preview', 'Contact detected in preview display fields', { vacancyId: item.vacancyId });
  }
  ```
  Look at `placeAr`: if `item.placeAr` contains a contact (e.g., telephone number or URL embedded in custom governorate/metro name or if `JSON.stringify` triggered because `item.placeAr` had digits), `item.placeAr` is **not cleared**! Only `item.titleAr`, `item.employerAr`, and `item.reasonsAr` are cleared. The contact in `item.placeAr` survives in the display field sent to the customer, violating Specification 3: "every display field (title, employer, reasons) carries no email, URL, phone number or handle."
- **Fix**: In `funnel-preview.ts`, also reset `item.placeAr = null;` when `containsContact` detects a contact.

---

### B2 [critical] Extraction does not enforce document customer data class when PDF is parsed to document
- **Where**: `funnel-extract.ts`, in `extractCvFacts` (lines 104–119)
- **Input**: A customer CV submitted in the simulator (or through an entry point passing `dataClass: 'public'`) containing a normal (non-hidden-text) PDF file (`kind === 'document'`).
- **Wrong result**: Specification 1 states: "Customer data only goes through the given budgeted providers and is always classed as customer data when files are present."
  In `extractCvFacts`:
  ```ts
  let dataClass = opts.dataClass;
  ...
  if (input.kind === 'text') {
    texts.push(input.text);
    // Scrubbing removes the document block, but not its customer-data classification.
    dataClass = 'customer';
  }
  else documents.push({ mimeType: 'application/pdf', base64: Buffer.from(bytes).toString('base64'), pages: input.pages });
  ```
  When `input.kind === 'document'`, or when `part.kind === 'image'`, `dataClass` remains `opts.dataClass`. If `opts.dataClass` was passed as `'public'` (or if files are uploaded), customer file bytes are sent to LLM providers marked with `dataClass: 'public'` rather than `'customer'`.
- **Fix**: Whenever any file part (`pdf` or `image`) is present in `extractCvFacts`, set `dataClass = 'customer'`.

---

### B3 [critical] PDF with more than 4 pages is accepted as document if hidden text exists, or not validated for page count
- **Where**: `funnel-extract.ts`, in `extractCvFacts` (lines 102–119) and `funnel-cv-input.ts` in `pdfModelInput`
- **Input**: A PDF file with 5 to 10 pages containing hidden text lines.
- **Wrong result**: Specification 1 specifies: "a PDF is sent as a document (≤ 1 document, 1–4 pages), photos as images (≤ 3); a PDF that hides text from human readers is sent as scrubbed text instead."
  In `extractCvFacts`:
  `FUNNEL_LIMITS.pdfMaxPages` is defined (value 4), but `extractCvFacts` only checks `parts.filter((p) => p.kind === 'pdf').length > 1`. It never checks if `part.pages > 4` or `input.pages > 4` before accepting the PDF. A 10-page PDF with hidden text will be converted to text and extracted, or a 5-page PDF without hidden text will have `input.pages = 5` and be added to `documents` and sent to the LLM as a 5-page document, violating the 1–4 pages limit.
- **Fix**: In `extractCvFacts`, verify that any PDF has `pages >= 1 && pages <= FUNNEL_LIMITS.pdfMaxPages` (i.e. `<= 4`). If pages > 4 or pages < 1, return `{ ok: false, error: 'unreadable' }`.

---

### B4 [major] Retention purge ignores conversations without inbound messages and purges conversations where erasure request is overdue
- **Where**: `funnel-purge.ts`, in `runSanadPurge` (lines 92–104) and `purgeWithStatus` (lines 43–47)
- **Input**:
  1. A non-subscriber conversation created 95 days ago that never sent a genuine message (`state.lastGenuineInboundMs === null`), e.g., stopped or abandoned at the start.
  2. A conversation where `doc.purge` is set for erasure (`purge: { dueAtMs: nowMs, reason: 'erasure' }`), when `runSanadPurge` executes the `'retention'` pass.
- **Wrong result**:
  1. For retention: `runSanadPurge` queries `where('state.lastGenuineInboundMs', '<=', cutoff)`. Firestore excludes documents where `state.lastGenuineInboundMs` is `null` from inequality queries, so abandoned conversations without inbound messages are never cleaned up by retention purge.
  2. In `purgeWithStatus`:
     ```ts
     if (reason === 'retention' && (doc.state.paid !== null || doc.purge !== null
       || typeof doc.state.lastGenuineInboundMs !== 'number'
       || doc.state.lastGenuineInboundMs > nowMs - RETENTION_DAYS * DAY_MS)) return result;
     ```
     If an erasure request exists (`doc.purge !== null`), retention skips it as intended, but in `runSanadPurge`:
     ```ts
     const field = reason === 'erasure' ? 'purge.dueAtMs' : 'state.lastGenuineInboundMs';
     ```
     In `commitTurn` (funnel-store.ts):
     `purge` is saved as `{ dueAtMs: input.nowMs, reason: 'erasure' }`.
     In `runSanadPurge`: `deps.db.collection(SANAD_CONVERSATIONS_COLLECTION).where('purge.dueAtMs', '<=', cutoff)` matches it. But `purgeWithStatus` checks:
     ```ts
     const requestMs = doc.purge?.dueAtMs ?? doc.state.erasureRequestedAtMs;
     if (reason === 'erasure' && (!doc.revokedSubjects.length || requestMs === null || requestMs > nowMs)) return result;
     ```
     If `doc.revokedSubjects` is empty (for example, if erasure was requested when no subject had been allocated or after a previous run), `purgeWithStatus` returns without purging. More critically, when `reason === 'erasure'`, `purgeWithStatus` never clears the `inbound` collection:
     ```ts
     if (reason === 'retention') await deleteBatches(db, ref.collection('inbound'));
     ```
     Specification 5: "non-subscribers whose last genuine message is ≥ 89 days old lose their files, transcript, dedup markers, forwards and handoff notes; «امسح بياناتي» requests are purged on the next run".
     Dedup markers (`inbound` collection docs) are left behind on erasure!
- **Fix**: In `purgeWithStatus`, delete `ref.collection('inbound')` on erasure as well as retention so deduplication markers are purged.

---

### B5 [major] `recordForward` checks post length after whitespace collapse instead of verbatim substring check
- **Where**: `funnel-forwards.ts`, in `recordForward` (lines 78–82)
- **Input**: An inbound customer message containing a 55-character job post text surrounded by formatting, or where `postText` returned by the model has whitespace/newlines normalized by the model that don't match the customer message.
- **Wrong result**: Specification 6 states: "only an extract that code verifies is verbatim inside the customer's message (≥ 60 characters) and that passes the job checks may enter the shared job pool".
  In `recordForward`:
  ```ts
  const span = collapseWhitespace(postText);
  const verbatim = input.kind === 'text' && span.length >= 60 && collapseWhitespace(input.text).includes(span);
  ```
  `collapseWhitespace(input.text).includes(span)` does not check that `postText` is *verbatim inside the customer's message*. `collapseWhitespace` alters internal whitespace (e.g. converting `\n\n` to a single space, removing line breaks, trimming). If the model normalizes whitespace or joins two disconnected fragments with spaces, `collapseWhitespace(input.text).includes(span)` can be true even though `postText` is NOT a verbatim contiguous substring of `input.text`.
  Furthermore, if `input.text.includes(postText)` was intended, collapsing whitespace bypasses verbatim extraction.
- **Fix**: Check `input.kind === 'text' && postText.length >= 60 && input.text.includes(postText)` to verify that the extracted advertisement is verbatim inside the raw customer message.

---

### B6 [major] POST sim-route allows staff to overwrite another staff member's synthetic state on conversation creation
- **Where**: `sim-route.ts`, in `POST` (lines 100–108)
- **Input**: Operator A calls `POST /api/sim` with label `test`, which belongs to Operator B if `chatKey` is shared, or:
  In `sim-route.ts`:
  ```ts
  const identity = simIdentity(op.uid, label);
  ```
  `simIdentity` isolates `chatKey` as `simChatKey(op.uid, label)`.
  However, in `sim-route.ts`:
  ```ts
  const doc = await ensureConversation(ctx.db, { ...identity, transport: 'sim', nowMs, synthetic: flag(body.synthetic), sim: { staffUid: op.uid, label } });
  if (doc.transport !== 'sim' || doc.sim?.staffUid !== op.uid) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  ```
  Notice line 107:
  ```ts
  const stored = file ? await storeInboundFile(ctx, { convId: identity.convId, subjectId: doc.subjectId,
    bytes: new Uint8Array(await file.arrayBuffer()), mimeType: file.type }) : { kind: 'text' as const, file: null };
  ```
  `file.arrayBuffer()` is buffered into memory as `new Uint8Array(await file.arrayBuffer())`.
  If a file upload is valid, `storeInboundFile` stores it in blob storage under `doc.subjectId`.
  Then:
  ```ts
  const result = await runFunnelTurn({ ...ctx, nowMs }, { ...identity, transport: 'sim', synthetic: flag(body.synthetic), ...
  ```
  Notice `runFunnelTurn` calls:
  ```ts
  await ensureConversation(deps.db, { convId, transport: req.transport, numberHash, nowMs, synthetic: req.synthetic, sim: req.sim });
  ```
  And inside `runFunnelTurn` (funnel-runner.ts lines 51–52):
  ```ts
  const stored = lease.doc;
  const state = stored.state.version === FUNNEL_STATE_VERSION ? stored.state
    : initialFunnelState({ nowMs, synthetic: stored.state.synthetic });
  ```
  If `runFunnelTurn` fails or returns `duplicate` / `busy`:
  Line 113:
  ```ts
  if (result.status === 'busy' || result.status === 'duplicate') {
    if (stored.file?.fileId) {
      const { purgeFile } = await import('@/lib/sanad/storage/files');
      try { await purgeFile({ db: ctx.db, store: ctx.blobStore }, stored.file.fileId); }
      ...
    }
  }
  ```
  If `result.status === 'disabled'`, or if `runFunnelTurn` throws an unhandled error, `stored.file.fileId` is orphaned and never purged!
- **Fix**: Wrap `runFunnelTurn` in a try/finally block so that any file stored before acquiring the lease is purged if `runFunnelTurn` does not commit successfully.

---

### B7 [minor] Scrubbing dates in messenger patterns can miss phone numbers in Arabic text
- **Where**: `funnel-scrub.ts`, in `removeContacts` (lines 37–44)
- **Input**: Text containing a phone number immediately following an Arabic comma or digit without word break, or when `DATE_OR_PHONE` regex matches `\d{4}-\d{2}-\d{2}`.
- **Wrong result**: Specification 3 requires that every display field carries no phone number. In `removeContacts`:
  ```ts
  for (const match of folded.matchAll(DATE_OR_PHONE)) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(match[0])) continue;
    if ((match[0].match(/\d/g)?.length ?? 0) >= 7) {
      spans.push({ start: match.index!, end: match.index! + match[0].length });
    }
  }
  ```
  Egyptian local phone numbers with 6 digits or extensions, or phone numbers separated by slashes/periods where individual clusters have fewer than 7 digits when split by non-matching characters, won't meet the `>= 7` digit count threshold in a single match, leaving telephone numbers in titles or reason fields.
- **Fix**: Standardize phone number detection to strip phone numbers with standard Egyptian prefixes (`010`, `011`, `012`, `015`, `02`) regardless of digit grouping.

---

### B8 [minor] `releaseExtractionAttempt` does not decrement `replacements` when replacement is false
- **Where**: `funnel-preview-claim.ts`, in `releaseExtractionAttempt` (lines 45–51)
- **Input**: A failed extraction where `replacement: true`, but `releaseExtraction` is called with `{ replacement: false }`, or if release is called when attempts were already 0.
- **Wrong result**: In `releaseExtractionAttempt`:
  ```ts
  tx.update(ref, { attempts: Math.max(0, data.attempts - 1),
    replacements: Math.max(0, data.replacements - (input.replacement ? 1 : 0)), updatedAtMs: input.nowMs });
  ```
  If a replacement attempt fails and `releaseExtraction` is called, it correctly decrements `attempts` and `replacements`. However, in `claimExtractionAttempt`:
  ```ts
  if (!snap.exists) {
    tx.create(ref, { convId, status: 'claimed', attempts: 1, replacements: replacement ? 1 : 0,
      vacancyIds: [], claimedAtMs: nowMs, updatedAtMs: nowMs });
    return { ok: true };
  }
  ```
  If the claim document is created for the first time, `attempts` is set to 1. If released, `attempts` becomes 0, but `status` remains `'claimed'`. A second conversation on the same number checks `previewAvailability`:
  ```ts
  return data.convId === input.convId && data.status === 'claimed' ? 'mine' : 'used';
  ```
  Another conversation receives `'used'`, even though 0 attempts were used and the first conversation abandoned it before any extraction occurred.
- **Fix**: If `attempts === 0` after release and no vacancies were shown, allow deletion of the preview document or set status back to available.
