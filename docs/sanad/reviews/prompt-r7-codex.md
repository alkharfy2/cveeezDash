Read-only, narrow adversarial check. Do NOT edit files or run anything that writes.

Target: `src/lib/sanad/jobs/verify.ts` (`EMAIL_RE`, `findEmailsInText`, `isEmailVerbatim`, `normalizeEmail`) and how `src/lib/sanad/jobs/parse.ts` uses them. Tests: `src/lib/__tests__/sanad-verify.test.ts`, `sanad-parse.test.ts`.

Safety rule being enforced: Sanad may only send to an apply email that appears in the job post as a COMPLETE mailbox token. It must never produce a different (shorter or altered) mailbox than the one written, and malformed text must yield no address (the post is then flagged for a moderator).

Earlier rounds broke a find-anywhere regex eight different ways (see `docs/sanad/reviews/r6-codex.md`). The extractor was REWRITTEN as tokenise-then-validate (`scanEmails`, `parseMailbox`, `peel`): split at characters that can never be in an unquoted mailbox, peel only edge invisibles / trailing sentence punctuation / matched wrapper pairs, then require a strict ASCII mailbox from first to last character; anything else that looks like an address is reported malformed and yields nothing. No NFKC, no interior removal. `parse.ts` now blocks auto-fill when any malformed address-like token exists. Attack THIS design.

Try hard to find any remaining input where the extractor returns an address that is NOT exactly the complete token written in the text (consider: unicode/fullwidth chars and NFKC, invisible chars stripped before matching, percent/plus signs, quotes, IDN/punycode, uppercase, Arabic text adjacency, URLs like `mailto:` and `https://x.com/hr@y.com`, `hr@x.com/path`, `<hr@x.com>`, local parts longer than the 64-char window, TLD longer than 24, domains with trailing hyphen, consecutive dots in the local part). Also check `isEmailVerbatim` and `normalizeEmail` for a way to accept an address that the extractor would not.

Output:
- Line 1: `NEW CRITICAL/MAJOR COUNT: <n>`
- Then each problem: `### [critical|major|minor] <input> → <what is returned> vs <what should happen>` with one-line reasoning from the regex. Mark minor anything that only causes a false rejection (fail-closed) rather than a wrong recipient.
- If you find none, say `none` and list the 5 trickiest inputs you checked with the result.

