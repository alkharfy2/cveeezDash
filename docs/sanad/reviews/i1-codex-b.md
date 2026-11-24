VERDICT: major-rework
S1 HOLDS FOR THE CODE PATHS REVIEWED: no — word-level support permits new claims, and both PDF engines can accept altered contacts and employment relationships.

## Findings

### B1 [major] A negated skill authorizes a positive experience claim

**Where**: `src/lib/sanad/cv/validate.ts:104–113`; `src/lib/sanad/cv/claim-scan.ts:110–113`.

**Input**: An approved, selected bullet says `No experience with SAP.` The model rewrites it as `Experienced with SAP.`, citing that bullet.

**Wrong result**: The piece passes. `Experienced` and `with` are neutral, while the source supplies the SAP word and skill token. Neither validation nor subsequent revalidation preserves the negation. The rewrite can replace the original bullet or become the email’s why-me sentence.

**Fix**: Preserve predicates and polarity, rather than treating citations as word inventories. Until that is enforceable, restrict these rewrites to approved transformations or retain the original clause.

### B2 [major] The neutral pronoun “it” permits an invented IT skill

**Where**: `src/lib/sanad/cv/claim-scan.ts:12–20,81`; `src/lib/sanad/cv/validate.ts:112`.

**Input**: A model piece containing `I am experienced in IT.`, citing only the customer’s selected name clause.

**Wrong result**: Every word is neutral after lowercasing. IT is absent from the closed skill vocabulary, so the independent scan produces no unsupported claim. `validateModelPiece` accepts an IT experience claim without any supporting customer statement.

**Fix**: Make neutral-word handling sensitive to acronyms and grammatical use. Experience and skill assertions also need factual support independently of their individual words.

### B3 [major] A course can become a certification without changing its text

**Where**: `src/lib/sanad/cv/validate-cv.ts:31–49`; `src/lib/sanad/cv/selection-to-cv.ts:65–69`.

**Input**: An approved master contains a course named `CMA` and no certifications. In an otherwise valid selection, remove that course and put its clause ID into `sections.certifications[0].name`, with null issuer/date.

**Wrong result**: `validateTailoredCv` accepts the selection. It checks that the clause exists and is selected, but never checks its original kind or destination. The renderer prints `CMA` under Certifications, and the PDF expectation also accepts that placement.

**Fix**: Validate selections against the master’s section structure and clause kinds. Permit explicit selection/reordering operations without permitting reclassification.

### B4 [major] Both PDF engines accept titles reassigned to different employers

**Where**: `src/lib/sanad/cv/validate-cv.ts:128–135`; `src/lib/sanad/cv/pdf-gate.ts:184–195`; `src/lib/sanad/cv/pdf-poppler.ts:105–120`.

**Input**: Approved experience rows are `Accountant / Delta Trading` and `Cashier / Nile Stores`. In the PDF, swap only the two titles, preserving every string and its occurrence count.

**Wrong result**: Both engines accept the PDF. Titles, companies and dates become independent expected strings, and matching does not preserve their row relationships. The employer reads two unsupported employment claims.

**Fix**: Retain row and field identities in PDF expectations. Verify associations within each experience/education entry rather than consuming document-wide strings independently.

### B5 [major] Both PDF engines accept a changed email address

**Where**: `src/lib/sanad/cv/pdf-gate.ts:25,159–186`; `src/lib/sanad/cv/pdf-poppler.ts:50–51`; `src/lib/sanad/cv/verbatim.ts:21`.

**Input**: Expect `ali.salem@example.com`; render `ali-salem@example.com` instead, with otherwise unchanged text and valid geometry.

**Wrong result**: Both engines accept it. pdf.js reduces both addresses to the same four words; poppler reduces both to the same letter sequence. A different contact reaches the employer.

**Fix**: Compare contacts and URLs using identifier-aware rules that preserve meaningful punctuation and URL path case. General prose normalization must not govern identifiers.

### B6 [major] Invisible negation passes the PDF gate

**Where**: `src/lib/sanad/cv/pdf-gate.ts:103–150`; `src/lib/sanad/cv/pdf-poppler.ts:86–120`.

**Input**: A one-page PDF contains the approved phrase `No experience with SAP.` at 12 pt. Paint `No ` white on the white page and the remaining words black.

**Wrong result**: Both text extractors retain the approved phrase, and the geometry checks pass. The employer sees `experience with SAP.` Neither engine checks text visibility, paint state or contrast.

**Fix**: Verify the visible rendering as well as the text layer. Detect invisible or obscured claim-bearing text, especially negations.

### B7 [major] Soft hyphens bypass segment and skill boundaries

**Where**: `src/lib/sanad/cv/claim-scan.ts:6–7,53,77–81`; `src/lib/sanad/cv/validate.ts:112–125`.

**Input**: Selected clauses include the name `S. Ahmed` and headline `AP Accountant`. A why-me piece says `Skilled with S\u00ADAP.`, citing those two clauses.

**Wrong result**: It passes. U+00AD is outside `INVISIBLES`; scanning sees supported words `S` and `AP`, rather than SAP. When the soft hyphen is not displayed, the employer reads `Skilled with SAP.` The email path has no PDF gate to catch the difference.

**Fix**: Reject or safely canonicalize soft hyphens and other default-ignorable characters before establishing word and provenance boundaries.

### B8 [major] Stemming turns sales leads into seniority

**Where**: `src/lib/sanad/cv/claim-scan.ts:31–35,79–80,112–113`.

**Input**: Approved bullet: `Handled sales leads.` Model rewrite: `I worked as a sales lead.`, citing its own bullet.

**Wrong result**: The rewrite passes. Stemming gives `leads` the form `lead`, which also causes the source to be scanned as a seniority claim. That source token then authorizes the invented Sales Lead role.

**Fix**: Do not stem titles or seniority claims into equivalence. Require support for the role in its original context.

### B9 [major] Date components can be rearranged into a different date

**Where**: `src/lib/sanad/cv/claim-scan.ts:67,110–113`.

**Input**: Approved bullet: `Started 01/06/2020.` Model rewrite: `Started 06/01/2020.`, citing that bullet.

**Wrong result**: The changed date passes. Slash-separated dates become separate number claims, and each component is independently present in the source. There is no atomic date comparison.

**Fix**: Recognize supported date formats as complete claims and compare their complete values, retaining ambiguity where the source format is ambiguous.

### B10 [major] Dropping a minus sign changes a claim without failing validation

**Where**: `src/lib/sanad/cv/claim-scan.ts:67,107`.

**Input**: Approved clause: `Revenue growth: -10%.` Model piece: `Revenue growth: 10%.`, citing that clause.

**Wrong result**: It passes. The number regex excludes the leading minus sign, so both claims have the key `10%`. The employer reads positive growth instead of a decline.

**Fix**: Include signs and accounting-negative notation in numeric claims and their comparison keys.

### B11 [major] NFKC permits numerically different superscript expressions

**Where**: `src/lib/sanad/cv/claim-scan.ts:7,62`; `src/lib/sanad/cv/validate.ts:123–125`.

**Input**: Approved clause: `Processed 102 invoices.` Model piece: `Processed 10² invoices.`, citing that clause.

**Wrong result**: It passes because NFKC converts `10²` into `102`. The raw output remains `10²`, which expresses 100 rather than the customer’s 102.

**Fix**: Reject value-changing compatibility notation or validate its actual numerical meaning. Do not compare normalized text while printing a semantically different original representation.

### B12 [major] Translation approval accepts swapped quantities and units

**Where**: `src/lib/sanad/cv/translate.ts:60–61,169–175,188`.

**Input**: Source: `خفضت التكاليف 10٪ خلال 2 سنة` (“Reduced costs 10% over 2 years”). Translation: `Reduced costs 2% over 10 years.`

**Wrong result**: `checkTranslatedClause` returns no checks. Its sorted digit lists are identical. Approval succeeds, and the read-time recheck also accepts the changed percentage and duration.

**Fix**: Compare complete typed quantities, including percentages and duration units, and preserve their claim associations.

### B13 [major] New employers and unlisted tools receive no translation warning

**Where**: `src/lib/sanad/cv/translate.ts:65–75,172`; `src/lib/sanad/cv/validate.ts:74–76,107–108`.

**Input**: Source: `راجعت الملفات` (“Reviewed files”). Translation: `Reviewed files at Google using Kubernetes.`

**Wrong result**: Translation checks return no violations: there are no source Latin tokens to preserve, and neither added term belongs to the closed skill/certificate/seniority vocabulary. An approval click makes the entire sentence trusted text, including support for later model pieces.

**Fix**: Require explicit source-aligned verification of added employers, tools and other open-vocabulary claims. An empty result from the closed vocabulary checks must not imply claim equivalence.

### B14 [minor] Planted percentage tests can pass on unrelated unsupported words

**Where**: `src/lib/__tests__/sanad-cv-validate.test.ts:20–24,43–44`; `src/lib/sanad/cv/validate.ts:112–119`.

**Input**: The planted `Cut costs by 30%` case cites `Scheduled preventive maintenance for production pumps.`

**Wrong result**: Unsupported `Cut` and `costs` invalidate the segment’s entire coverage. Their Latin tokens then produce `uncovered_claim`, satisfying the test even if percentage detection itself is broken.

**Fix**: Start from an accepted clause containing the same wording, change only the percentage, and assert the rejected token and claim kind—not merely the presence of any `uncovered_claim`.