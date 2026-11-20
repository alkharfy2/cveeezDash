NEW CRITICAL/MAJOR COUNT: 8

### [major] `ｈｒ＠example.com` → `hr@example.com` vs reject

NFKC runs before matching, creating an ASCII mailbox absent from the original text; `ℌr@example.com` similarly becomes `hr@example.com`.

### [major] `hr@example.com\u200B.evil.org` → `hr@example.com.evil.org` vs reject

`INVISIBLE` removal joins text into a different mailbox; `h\u200Br@example.com` likewise becomes `hr@example.com`. Escapes here denote actual Unicode characters.

### [major] `joséhr@example.com` → `hr@example.com` vs reject

The ASCII-only lookbehind treats `é` as a boundary. The lookahead similarly permits `hr@x.com.рф` → `hr@x.com`; unstripped U+2060 permits `h\u2060r@example.com` → `r@example.com`. Particularly dangerous: `hr@x.com\u0301` → `hr@x.co`, because NFKC composes the final `m` with the accent.

### [major] `hr@example.com%evil.org` → `hr@example.com` vs reject

The lookahead excludes neither `%`, `+`, nor `/`, allowing prefix salvage from this input, `hr@example.com+evil.org`, and `hr@example.com/path`.

### [major] `"hr@example.com"@evil.org` → `hr@example.com` vs reject

Double quotes satisfy both boundaries, exposing an embedded address inside the complete quoted-local mailbox whose domain is `evil.org`.

### [major] `HR@example.com` → `hr@example.com` vs preserve local-part case or reject

`.toLowerCase()` changes the local part, assuming mailbox equivalence. Under your strict identity rule this is unsafe; `HR@example.com hr@example.com` also collapses into one candidate, suppressing `multiple_emails`. Existing tests explicitly allow this behavior.

### [major] `hr.@example.com` → `hr.@example.com` vs reject

The local-part class permits a trailing dot; the subsequent `includes('..')` check catches consecutive dots only, so malformed text becomes an accepted candidate.

### [major] `hr@example-.com` → `hr@example-.com` vs reject

`[a-z0-9-]+` permits domain labels ending or starting with a hyphen; `hr@-example.com` is also accepted instead of flagged.

### [minor] `+hr@example.com` → `[]` vs retain the complete mailbox

The mandatory initial `[a-z0-9]` rejects valid symbol-leading local parts, including `%hr@example.com`; the lookbehind safely prevents suffix salvage.

### [minor] `hr@example.xn--p1ai` → `[]` vs retain the complete mailbox

The letters-only TLD excludes punycode TLDs, and the lookahead prevents accepting the shorter `.xn` prefix.

### [minor] `"hr"@example.com` → `[]` vs retain or validate the complete quoted mailbox

The local-part pattern cannot consume quotes. This fails closed.

All eight major cases were reproduced using the source functions transpiled **in memory**. With unrelated parser dependencies stubbed and model `applyEmail: null`, [parse.ts:108](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/parse.ts:108) assigned each extracted value with **no flags**. `isEmailVerbatim(returnedAddress, originalText)` also returned `true`.

There is a separate normalization asymmetry: `findEmailsInText("'hr@example.com'")` returns `[]`, but `isEmailVerbatim("'hr@example.com'", "hr@example.com")` returns `true`, because `normalizeEmail` strips apostrophes. This does **not independently bypass post membership**: the parser still selects from extracted post candidates.

Other checked results: both previous regressions remain rejected; 65-character local parts and 25-letter TLDs reject without salvage; consecutive local dots reject; `mailto:hr@example.com` and `<hr@example.com>` extract correctly; `https://x.com/hr@y.com` rejects; punycode non-TLD labels remain intact.

No files were written.