WRONG-ADDRESS CASES FOUND: 5

### [major] `.recruit@acme.com` → `recruit@acme.com` vs no address

[Leading peeling](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/verify.ts:62) removes the invalid local part’s leading dot; `malformed` is empty and `parse.ts` auto-fills the shortened address.

### [major] `hr@acme.com( note ).evil.org` → `hr@acme.com` vs no address

Whitespace splitting cuts inside the comment; peeling removes the exposed `(` and loses the domain continuation. `malformed: []`; the shortened address is auto-filled.

### [major] `hr@acme.com(,).evil.org` → `hr@acme.com` vs no address

[Sub-separator splitting](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/verify.ts:130) cuts at the comma inside the comment, exposing the same peelable prefix. `malformed: []`; the shortened address is auto-filled.

### [major] `"hr@acme.com" () @evil.org` → `hr@acme.com` vs no address

The comment bypasses the [quote-before-@ guard](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/verify.ts:51); the quoted local part becomes a candidate and `@evil.org` is ignored as a handle. `malformed: []`; the wrong address is auto-filled.

### [major] `hr@[careers@acme.com]` → `careers@acme.com` vs no address

Bracket splitting extracts an address from the longer malformed token’s domain literal; `malformed` contains only `hr@`. `parse.ts` blocks auto-fill, but `scanEmails` still exposes the wrong candidate.

All five should return `emails: []` and report the complete offending token in `malformed`.

### [minor] Apostrophe addresses

`o'brien@acme.com` is rejected because `LOCAL` excludes apostrophes.

### [minor] Adjacent addresses separated by Arabic punctuation

`jobs@acme.com،careers@acme.com` is rejected as one malformed token.

### [minor] Mail links with prefilled subjects

`[jobs@acme.com](mailto:jobs@acme.com?subject=CV)` produces one valid candidate plus a malformed URI, blocking auto-fill.

Consistency: `isEmailVerbatim` accepts the five extracted candidates because it reuses the scanner. It also ignores `malformed`, whereas `parse.ts` blocks auto-fill on malformed entries. Conversely, bidi-wrapped proposals are accepted by `parse.ts` but rejected by `isEmailVerbatim`. The case-insensitive model comparison is safe here because `parse.ts` returns the scanner’s spelling; `normalizeEmail` does not select the recipient.

Both existing suites passed. No files were edited.