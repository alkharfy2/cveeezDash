WRONG-ADDRESS CASES FOUND: 5

### [major] `hr@acme.com"foo"@evil.org` → `hr@acme.com` vs no address

[Quoted-local replacement](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/verify.ts:107) deletes the suffix and creates a boundary absent from the original token; only `"foo"@evil.org` enters `malformed`. `parse.ts` blocks auto-fill.

### [major] `"prefix hr@acme.com \""@evil.org` → `hr@acme.com` vs no address

[QUOTED_LOCAL](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/verify.ts:48) does not understand escaped quotes: it blanks only `""@evil.org`, exposing an address inside the quoted local part. `parse.ts` blocks auto-fill because that suffix is malformed.

### [major] `"prefix hr@acme.com " @evil.org` → `hr@acme.com` vs no address

The regex requires immediate `"@`, so whitespace prevents recognition; splitting exposes the inner address and `HANDLE` silently ignores `@evil.org`. **`malformed: []`; `parse.ts` auto-fills the wrong address without flags.**

### [major] `hr@acme.com(note).evil.org` → `hr@acme.com` vs no address

[Splitting at parentheses](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/verify.ts:111) cuts a commented domain whose recipient domain is `acme.com.evil.org`; unsupported syntax should be reported whole. **`malformed: []`; auto-filled without flags.** Comments between domain components are covered by [RFC 5322 §4.4](https://www.rfc-editor.org/rfc/rfc5322.html#section-4.4).

### [major] `first.(note)last@acme.com` → `last@acme.com` vs no address

The same separator rule drops the beginning of a commented local part representing `first.last`; **`malformed: []`; auto-filled without flags.** This is also [RFC 5322 §4.4 syntax](https://www.rfc-editor.org/rfc/rfc5322.html#section-4.4).

`isEmailVerbatim` returns **true for every wrong candidate above** because it reuses `scanEmails`. Other consistency observations:

- It ignores `malformed`, while `parse.ts` blocks auto-fill when anything is malformed.
- [Proposal comparison](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/parse.ts:121) ignores local-part case; `isEmailVerbatim` preserves it. The final recipient still comes from the scan, so this difference does not rewrite the recipient.
- Domain lowercasing conflicts with literal “EXACTLY as written,” but is already explicitly tested; excluded from the count.
- `normalizeEmail` lowercases without validation. Its observed production use is fingerprinting, so it does not introduce a recipient-selection problem.

### [minor] Unicode sentence punctuation and adjacent emoji

`hr@acme.com…` and `✉️hr@acme.com` both yield no address and enter `malformed`; common social-post decoration blocks extraction.

### [minor] Arabic comma between addresses

`hr@acme.com،ops@acme.com` yields no addresses and one malformed token; Arabic comma is peeled only at the end, whereas ASCII comma separates addresses.

### [minor] Apostrophes in names

`o'connor@acme.com` yields no address and enters `malformed`; the strict local-part pattern excludes apostrophes.

### [minor] Markdown email links with subjects

`[hr@acme.com](mailto:hr@acme.com?subject=CV)` finds the visible address but also reports the link target as malformed, blocking auto-fill.

### [minor] Model copies edge bidi marks

When both post and proposal contain `\u200Fhr@acme.com\u200F`, scanning accepts the address, but proposal validation rejects the copied marks and sets `email_not_verbatim`.

Both existing suites passed using in-memory TypeScript transpilation. No files were edited.