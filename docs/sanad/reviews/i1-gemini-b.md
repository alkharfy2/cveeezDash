```markdown
VERDICT: needs-changes

## Findings

### H01 [critical] Unapproved section labels can be added to or omitted from the PDF without gate detection
**Where**: `pdf-gate.ts:checkPdfJs` (lines 164–165) & `pdf-poppler.ts:checkPopplerPdf` (lines 70–78)
**Input**: `expect = { strings: ['John Doe'], labels: ['Experience', 'Education', 'Courses', 'Links'], maxPages: 1 }`. PDF text contains either:
1. Omission: `"John Doe"` (all section labels omitted).
2. Addition: `"John Doe\nCourses\nLinks"` (unapproved preset section titles added as lines).
**Wrong result**: Both engines return `ok: true`. In `pdf-gate.ts`, `consume(label)` is called on line 165 but its return value is discarded (missing labels are never pushed to `result.missing`). In `pdf-poppler.ts`, line 73 only checks `labels.get(line)` to filter out matching lines; it never asserts that every expected label was encountered. When unapproved preset label lines are present in the PDF, Poppler silently strips them via `labels.get(line)` and pdf.js consumes their tokens in `consume(label)` without adding them to `extra`.
**Fix**: In `pdf-gate.ts`, track required labels and push unconsumed expected labels to `result.missing`. In `pdf-poppler.ts`, verify after page filtering that all expected labels were matched (`for (const [k, count] of labels) if (count > 0) problems.add('missing_text')`). For additions, pass only labels actually present in the tailored selection to `gate`, not the entire static preset catalog.

### H02 [critical] Reordered or scrambled Arabic runs pass both engines
**Where**: `pdf-poppler.ts:checkPopplerPdf` (lines 93–97) & `pdf-gate.ts:checkPdfJs` (lines 145–160)
**Input**: Expected string `text = "مهندس برمجيات ممتاز"` (Software Engineer Excellent). The rendered PDF text layer contains `"ممتاز برمجيات مهندس"`.
**Wrong result**: Both engines pass the changed string with `ok: true`. `pdf-poppler.ts` falls back to `arabicRunsReversed(text)` which reverses the whole word run to `"ممتاز برمجيات مهندس"` and finds a contiguous match. `pdf-gate.ts` executes `hasArabic(text)` and matches each word independently across the page as an unordered multiset using `tokens.find(...)`. Because out-of-order matches only produce a warning (`warnings.add('arabic_visual_text_layer')`) and warnings do not impact `result.ok = !result.problems.length`, pdf.js marks the gate `ok: true`.
**Fix**: In `pdf-gate.ts`, treat visual-layer Arabic warnings as gate problems (`problems.add(...)`) unless strict visual-order bidi inversion matching verified against the expected logical phrase is met. In `pdf-poppler.ts`, restrict `arabicRunsReversed` strictly to isolated directional runs embedded inside left-to-right lines rather than whole-sentence reversals.

### H03 [critical] `readTailored` returns `ready` with valid approval after master unapproval, posting changes, or STOP/erasure
**Where**: `application.ts:readTailored` (lines 46–61)
**Input**: A tailored record previously saved with `status: 'ready'` and a valid `approval`. The user subsequently requests erasure (`conv.state.erasureRequestedAtMs = Date.now()`), invokes STOP (`conv.state.stoppedAtMs = Date.now()`), or the master CV status is changed to draft (`doc.status = 'draft'` while `master.hash` remains unchanged).
**Wrong result**: `readTailored` returns the record with `status: 'ready'` and `approval` intact. `readTailored` only compares `record.masterHash !== master.hash` and checks `translationHash`. It never inspects `doc.status`, `doc.approval`, `conv.state.stoppedAtMs`, `conv.state.erasureRequestedAtMs`, or `post`. Phase J will dispatch the application despite legal erasure, stop signals, or master revocation.
**Fix**: In `readTailored`, read `masterDoc`, `conversation`, and `posting` (or verify their status tokens/hashes). Invalidate the approval and return `status: 'stale'` or `'blocked'` if `doc.status !== 'approved'`, `conv.state.stoppedAtMs !== null`, `conv.state.erasureRequestedAtMs !== null`, or `conv.purge` is true.

### H04 [critical] `prepareApplication` retains approval when status is `needs_translation` or `needs_answer`
**Where**: `application.ts:prepareApplication` (line 236)
**Input**: An application previously prepared and approved (`priorApproval != null`). An employer update or tailoring change triggers `translationNeeded` (line 196) or `fields.needsAnswer.length > 0` (line 197). `final.status` is set to `'needs_translation'` or `'needs_answer'`.
**Wrong result**: Line 236 evaluates `final.approval = final.status !== 'blocked' && priorApproval?.contentHash === final.contentHash ? priorApproval : null`. Because `'needs_translation' !== 'blocked'` and `'needs_answer' !== 'blocked'` are true, and the composed content hash has not changed, `final.approval` retains the prior approval. The record is published with an active approval while requiring human translation or applicant answers.
**Fix**: Require `final.status === 'ready'` before carrying over prior approvals:
```ts
final.approval = final.status === 'ready' && priorApproval?.contentHash === final.contentHash ? priorApproval : null;
```

### H05 [critical] The claim transaction orphans stored PDFs on preparation failure
**Where**: `application.ts:prepareApplication` (lines 94–125, 207–228)
**Input**: An existing record exists in `sanad_tailored` with `status: 'ready'` and an active PDF `cv.fileId = "file_old"`. `prepareApplication` is invoked. The initial claim transaction overwrites `ref` with `cv: null` (line 122). Later, during model layer generation, rendering, or the final publication transaction, an error is thrown (e.g., `'Stale preparation fence'` on line 228 or a render exception).
**Wrong result**: The claim transaction already overwrote `ref` in Firestore with `status: 'blocked'` and `cv: null`. When the preparation aborts, `finally` only purges `uploaded` (the newly staged file). `"file_old"` is neither referenced in `sanad_tailored` nor purged by line 241. Any subsequent invocation of `prepareApplication` sees `old.cv?.fileId` as null, leaving `"file_old"` permanently orphaned in storage without any database record.
**Fix**: Preserve `cv: old.cv` on `ref` during the initial lease claim in line 122 instead of replacing it with `record` (`cv: null`), or record `priorFileId` on the preparation lease document so lease cleanup or failure handlers can purge or restore the previous file.

### H06 [major] Line and page joining in Poppler collapses whitespace and allows boundary substring match
**Where**: `pdf-poppler.ts:checkPopplerPdf` (lines 75–89)
**Input**: Expected strings `['Senior Developer']`. The PDF text has line 1 ending with `"Senior"` and line 2 starting with `"Developer"`.
**Wrong result**: Line 75 does `page.split(/\r?\n/u).map(letterDigits)...join('')` and line 89 joins pages with `pageText.join('')`. All line breaks and page breaks are joined with `''` (no space separator). In Poppler, `letterDigits("Senior Developer")` is `"SeniorDeveloper"`, which matches the concatenated line boundary. If text on two completely unrelated lines or across a page boundary happens to concatenate into an approved word without a word boundary, Poppler treats it as contiguous.
**Fix**: Separate lines and pages with a delimiter in `pageText` (or join lines with a non-letter token) so `letterDigits` does not concatenate distinct words across lines.

### H07 [major] `channel === 'kit'` does not transition to `needs_answer` when answers are requested
**Where**: `application.ts:prepareApplication` (lines 195–198)
**Input**: `alloc.channel === 'kit'`, `brief` contains questionnaire fields causing `fields.needsAnswer.length > 0`, and all other validations pass.
**Wrong result**: Line 197 explicitly conditions `needs_answer` on `alloc.channel === 'email'`:
```ts
else if (alloc.channel === 'email' && fields.needsAnswer.length) record.status = 'needs_answer';
```
For `kit` applications, `record.status` remains `'ready'` despite `record.needsAnswer` containing pending questions.
**Fix**: Remove the channel check or handle kit questionnaire fields:
```ts
else if (fields.needsAnswer.length) record.status = 'needs_answer';
```

### H08 [minor] `checkPdfJs` off-page clipping check uses unrotated viewport coordinates against transformed text matrix
**Where**: `pdf-gate.ts:hasOffPageText` (lines 48–52)
**Input**: A PDF page with a rotated `/Rotate 90` MediaBox where `state.tm` places text within the rotated page bounds, but the raw text matrix advance places `x` or `y` outside the unrotated viewport dimensions.
**Wrong result**: `matrix = U.transform(viewport.transform, U.transform(state.ctm, state.tm))` multiplies `viewport.transform` by text advance without accounting for the font bounding box advance direction under vertical writing or text rise skew, falsely flagging valid text as `clipped`.
**Fix**: Derive bounds using `page.view` rect coordinates transformed by the inverse page rotation matrix.
