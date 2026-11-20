Read-only correctness review of an input parser. Do NOT edit files.

File: `src/lib/sanad/jobs/verify.ts` — functions `scanEmails`, `parseMailbox`, `peel`, `findEmailsInText`, `isEmailVerbatim`, `normalizeEmail`, and how `src/lib/sanad/jobs/parse.ts` uses `scanEmails`. Existing unit tests: `src/lib/__tests__/sanad-verify.test.ts` (see the `MUST_REJECT` list) and `sanad-parse.test.ts`.

Purpose of the code: a job post (free text, often Arabic + English, pasted from WhatsApp/Facebook) contains the address where applicants should email their CV. The parser must return that address EXACTLY as written. Product requirement: it must never return an address that differs from a complete address token in the text (for example a shorter piece of a longer malformed token). When the text is malformed, it should return no address and report the token in `malformed`, so a human checks the post.

Current design: split only at RFC 5322 specials `< > ( ) [ ] , ; :` and explicit spaces (`\p{Zs}`, tab, newline); blank out `"…"@…` quoted-local spans first and report them; peel only edge format characters (`\p{Cf}`), trailing sentence punctuation, and matched wrapper pairs (quotes, «», *…*, ~…~); then the whole remaining token must match a strict ASCII address pattern. No Unicode normalisation; no removal of interior characters.

Please:
1. Look for any remaining input string for which `scanEmails(text).emails` contains an address that is not identical to a complete token as written in `text`. Skip inputs already in the test file.
2. Look for inconsistencies between `isEmailVerbatim`, `scanEmails` and how `parse.ts` picks the address.
3. Note common real-world formats that are now wrongly rejected (these are lower priority: rejecting is the safe failure).

Output:
- Line 1: `WRONG-ADDRESS CASES FOUND: <n>`
- For each: `### [major] <input> → <returned> vs <expected>` + one line of reasoning.
- Then `### [minor]` items for wrongly rejected common formats.
- If none found, write `none` and list the 8 hardest inputs you checked with their results.
