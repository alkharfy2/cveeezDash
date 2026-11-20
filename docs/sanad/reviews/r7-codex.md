NEW CRITICAL/MAJOR COUNT: 4

### [major] `jobs|hr@example.com` → `hr@example.com` vs reject

`SEPARATORS` includes `|`, a valid unquoted local-part character, so it discards `jobs|` and validates a different recipient ([verify.ts:32](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/verify.ts:32)).

### [major] `h\uFEFFr@example.com` → `r@example.com` vs reject

JavaScript `\s` includes U+FEFF, so tokenization splits the interior invisible before `FORMAT_CHAR` can reject it; `hr@example.com\uFEFF.evil.org` likewise returns `hr@example.com`.

### [major] `"prefix hr@example.com @"@evil.org` → `hr@example.com` vs reject

Whitespace splitting exposes the embedded address inside a complete quoted-local mailbox, while `at <= 0` silently skips the remaining `@"@evil.org` token, suppressing `malformed_email` ([verify.ts:88](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/verify.ts:88)).

### [major] `hr@example.xn--p1ai-` → `hr@example.xn--p1ai-` vs reject

The TLD alternative `xn--[A-Za-z0-9-]{1,59}` permits a trailing hyphen, bypassing the stricter domain-label rule and accepting malformed text ([verify.ts:47](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/verify.ts:47)).

### [minor] `hr@example.XN--P1AI` → `[]` vs accept the complete mailbox

The literal `xn--` in the case-sensitive TLD regex rejects uppercase punycode prefixes despite domain case being insignificant.

All four major cases reproduced with `malformed: []`, `isEmailVerbatim(returned, input) === true`, and actual `parseJobPost` auto-filling the returned address with **no flags**, using a fake model proposing `null`.

Both existing test suites passed through an in-memory TypeScript loader. No independent recipient bypass found through `normalizeEmail`; its production usage is fingerprinting. No files were written. `\uFEFF` above denotes an actual U+FEFF character.