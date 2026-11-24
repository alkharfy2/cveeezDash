VERDICT: needs-changes
SAFE FOR PHASE J TO SEND FROM: no — stale approvals, omitted requirements, and unsupported claims can survive the current checks.

## Findings

Preparation examples assume an approved master, three earlier ready records, and passing PDF gates unless stated otherwise. Findings are based on file inspection; no builds or tests were run.

### C1 [major] Reading an application does not invalidate changed answers or posting content

**Where** `src/lib/sanad/cv/application.ts:67`, `src/lib/sanad/cv/store.ts:99`

**Input** Prepare and approve an email stating expected salary `15000 EGP`. Call `setMasterAnswer` with `20000 EGP` and a new inbound ID, then call `readTailored` with the current master.

**Wrong result** The master hash is unchanged, so the reader returns the old email as `ready`, with its approval and successful validation intact. Posting changes and withdrawal of master approval are similarly unchecked. Allocation send authorisation does not check these content revisions.

**Fix** Provide a send eligibility reader that checks authoritative master approval, posting and answer revisions, allocation version, subject availability, file availability, and content hash together. Changed inputs must invalidate approval before returning sendable content.

### C2 [major] The email validator accepts a negated claim rewritten as a positive claim

**Where** `src/lib/sanad/cv/email.ts:32`, `src/lib/sanad/cv/validate.ts:112`

**Input** Enable the model layer. A selected, approved summary clause says `I do not have experience with SAP.` The model returns `I have experience with SAP.` as `whyMe`, citing that clause.

**Wrong result** Every output word and scanned claim occurs in the cited source, so validation accepts the sentence. Email composition prints the opposite of the customer’s statement, and preparation can publish it as `ready`.

**Fix** Word membership must not establish claim equivalence. Keep such output copy-only or require review unless validation can preserve negation, qualifications, and relationships.

### C3 [major] Rejecting a requested field removes the hold for its missing answer

**Where** `src/lib/sanad/cv/job-brief.ts:97`, `src/lib/sanad/cv/application.ts:122`

**Input** Post: `Accountant required. State your expected salary. Send your CV to hr@acme.com.` The parser returns an `expected_salary` field labelled `expected remuneration`. The customer has no explicit expected salary.

**Wrong result** The nonverbatim label causes the field to disappear. `parseOk` remains true, its flag is ignored by preparation, and `needsAnswer` becomes empty. The email can become `ready` without the required salary answer. A rejected subject or application code follows the same unsafe fallback.

**Fix** Preserve rejected instructions as unresolved requirements and hold preparation for correction or review. Rejection must not mean the employer requested nothing.

### C4 [major] A quoted code can be replaced by an unrelated number from the post

**Where** `src/lib/sanad/cv/job-brief.ts:100`, `src/lib/sanad/cv/requested.ts:32`

**Input** Post: `Accountant vacancy. Quote code ACC-24. Salary budget 15000 EGP. Send your CV to hr@acme.com.` Parser field: `{kind:"code", label:"Quote code ACC-24", value:"15000"}`.

**Wrong result** Both strings occur somewhere in the description, so checking accepts the field. The email prints `Application code: 15000`. Final validation also accepts it because it checks against the same brief and entire post.

**Fix** Bind the literal code to its instruction span. An unrelated occurrence elsewhere in the posting must not establish the code’s value.

### C5 [major] Subject instructions are sent as the Subject header

**Where** `src/lib/sanad/jobs/parse.ts:57`, `src/lib/sanad/cv/email.ts:56`, `src/lib/__tests__/sanad-cv-email.test.ts:24`

**Input** Title: `Accountant`. Post: `Send your CV to hr@acme.com. Put the job title in the subject line.` The parser correctly extracts that instruction verbatim.

**Wrong result** The Subject becomes `Put the job title in the subject line`, rather than `Accountant`. The existing Arabic accountant fixture contains the equivalent case. The email test passes because it asserts equality with the instruction itself.

**Fix** Separate the source instruction from the resolved subject value. Resolve supported instructions using confirmed fields; hold unsupported instructions. Assert the employer’s intended header independently in tests.

### C6 [major] Exact subject punctuation is stripped during source recovery

**Where** `src/lib/sanad/cv/job-brief.ts:67`

**Input** Post: `Send your CV to hr@acme.com. Use exactly [ACC-24] as the subject.` Parser subject: `[ACC-24]`.

**Wrong result** `postVerbatimSpan` locates the normalized letters and numbers, then returns only `ACC-24`, excluding both brackets. Composition uses the altered subject, and final validation accepts it because its comparison also removes punctuation.

**Fix** Preserve exact literal matches before attempting normalization recovery. Subject validation must retain significant punctuation and reject ambiguous recovery.

### C7 [major] Description-only cache reuse ignores confidentiality changes

**Where** `src/lib/sanad/cv/job-brief.ts:115`, `src/lib/sanad/cv/application.ts:239`

**Input** Cache a posting with `employerName:"Acme"` and `confidential:false`. Change only `confidential` to true, retaining the description and employer metadata, then prepare again.

**Wrong result** The cached brief still exposes Acme and says the posting is nonconfidential. The email names Acme. Validation accepts it because preparation includes `post.employerName` in its source text even for confidential posts. Repreparing does not repair this cache hit.

**Fix** Derive confidentiality, employer, title, role, language, and keywords from the current posting on every read, or include all their inputs in cache invalidation.

### C8 [major] Arabic recruitment prose with English tools produces an English email

**Where** `src/lib/sanad/cv/job-brief.ts:37`, `src/lib/sanad/cv/email.ts:17`

**Input** Title: `Accountant`. Description: `مطلوب محاسب يجيد Excel SAP Oracle IFRS CMA. ابعت السيرة الذاتية على hr@acme.com والإيميل بالعربي.` Use an approved English master.

**Wrong result** The English tool names push the letter ratio into `mixed`. Composition unconditionally maps `mixed` to English, so preparation can produce a ready English email despite Arabic recruitment prose explicitly requesting Arabic.

**Fix** Distinguish prose language from embedded titles and tool names, and retain explicit application-language instructions. Do not map every mixed post directly to English.

### C9 [major] A crash between upload and publication leaves an active orphan PDF

**Where** `src/lib/sanad/cv/application.ts:161`, `src/lib/sanad/cv/application.ts:250`

**Input** Prepare an application, let `storeFile` finish, then terminate the worker before the final publication transaction. Retry after the preparation lease expires.

**Wrong result** The uploaded PDF is active, but the stored preparation placeholder has no file reference. The retry uploads another PDF and cannot discover the first one for cleanup. Two active PDFs remain, with only the second referenced by the tailored record. Replacing an existing record also discards its previous file reference before durable cleanup.

**Fix** Persist application ownership and staged file references before activation, retain superseded file IDs durably, and recover or sweep abandoned preparations. Test this window for the same application ID.

### C10 [major] A temporary parser failure is cached without a recovery path

**Where** `src/lib/sanad/cv/job-brief.ts:115`, `src/lib/__tests__/sanad-emu-cv-brief.test.ts:58`

**Input** Build a brief while all providers fail temporarily. Restore the provider and request the same unchanged posting again.

**Wrong result** The cached `parseOk:false` brief is returned without another provider attempt. Email preparation remains blocked even after recovery. The emulator test explicitly asserts this reuse, so it passes while preserving the failure.

**Fix** Give failed parses a bounded retry policy instead of treating them as completed parses. Include parser prompt version in successful cache validity.

### C11 [major] A temporary preparation failure becomes permanently reusable

**Where** `src/lib/sanad/cv/application.ts:151`

**Input** Preparation encounters a temporary renderer timeout or PDF gate outage and publishes `blocked`. Restore the dependency and retry with unchanged application inputs.

**Wrong result** The cache shortcut returns any matching `blocked` record immediately. Rendering and validation never run again, so recovery requires an unrelated input change.

**Fix** Distinguish retryable dependency failures from stable business blocks. Retry transient failures under the preparation lease; do not reuse them as completed work.