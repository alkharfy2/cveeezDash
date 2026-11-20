Read-only correctness review of an input parser. Do NOT edit files.

File: `src/lib/sanad/jobs/verify.ts` — functions `scanEmails`, `parseMailbox`, `peel`, `findEmailsInText`, `isEmailVerbatim`, `normalizeEmail`, and how `src/lib/sanad/jobs/parse.ts` uses `scanEmails`. Existing unit tests: `src/lib/__tests__/sanad-verify.test.ts` (see the `MUST_REJECT` list) and `sanad-parse.test.ts`.

Purpose of the code: a job post (free text, often Arabic + English, pasted from WhatsApp/Facebook) contains the address where applicants should email their CV. The parser must return that address EXACTLY as written. Product requirement: it must never return an address that differs from a complete address token in the text (for example a shorter piece of a longer malformed token). When the text is malformed, it should return no address and report the token in `malformed`, so a human checks the post.

Current design (rewritten after the previous review found quoted-local and RFC-comment cases): (a) if an ASCII `"` is followed, after optional spaces, by an @ anywhere in the text, the WHOLE text yields no address and is reported malformed; (b) split into chunks at explicit spaces only (`\p{Zs}`, tab, newline — not JS `\s`); (c) inside a chunk split at `< > [ ] , ; :` only — never at parentheses or quotes; (d) peel at the edges only characters that are punctuation/symbols/format chars AND not ASCII letters/digits/atext/@ (leading combining marks too; trailing `.!?` too), plus matched atext pairs `'`, `**`, `~~`, backticks; (e) the remaining token must match a strict ASCII address pattern from first to last character; any parenthesis or quote left inside makes it malformed. No Unicode normalisation; no interior removal.

Please:
1. Look for any remaining input string for which `scanEmails(text).emails` contains an address that is not identical to a complete token as written in `text`. Skip inputs already in the test file.
2. Look for inconsistencies between `isEmailVerbatim`, `scanEmails` and how `parse.ts` picks the address.
3. Note common real-world formats that are now wrongly rejected (these are lower priority: rejecting is the safe failure).

Output:
- Line 1: `WRONG-ADDRESS CASES FOUND: <n>`
- For each: `### [major] <input> → <returned> vs <expected>` + one line of reasoning.
- Then `### [minor]` items for wrongly rejected common formats.
- If none found, write `none` and list the 8 hardest inputs you checked with their results.

