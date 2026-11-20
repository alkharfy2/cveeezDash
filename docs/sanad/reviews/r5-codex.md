VERDICT: needs-changes
READY FOR PHASE B: no — B2 must explicitly include the remaining recipient-validation fix before intake goes live.
NEW CRITICAL/MAJOR COUNT: 1

## Findings

### V1 [major] Whole-token validation still accepts a shortened recipient

**Where:** `docs/sanad/PLAN.md:120`; `src/lib/sanad/jobs/verify.ts:21–43`; `src/lib/sanad/jobs/parse.ts:108–113`.

**Problem:** B2 declares the whole-token fix complete, but malformed domain continuations can still produce a shorter, different recipient. The planned send-time recheck uses the same defective predicate.

**Evidence:** By static inspection, `hr@example.com..evil.org` yields `hr@example.com`. The trailing assertion rejects a dot followed by an alphanumeric character, but permits two consecutive dots. The subsequent `e.includes('..')` checks only the already-shortened match. Consequently, `isEmailVerbatim('hr@example.com', rawText)` accepts it, and `parseJobPost` selects that candidate when the model supplies no email. The existing tests cover the original `jobs!hr@example.com` defect and immediate continuations, but omit this case.

**Fix:** Add this exact text to B2:

> “Whole-token validation remains incomplete. Validate maximal mailbox-like tokens and reject malformed domain continuations as a whole; never salvage a valid prefix. Add regression cases requiring `findEmailsInText('hr@example.com..evil.org')` to return `[]` and `isEmailVerbatim('hr@example.com', 'hr@example.com..evil.org')` to return `false`. Apply the corrected validator at intake and dispatch.”

## Verdict on round-4 changes

- **Spend guard in B0: OK** — reservation precedes every call; one direct Gemini attempt, SDK retries disabled, manual entry on failure or exhaustion.
- **C2 identity scopes and automatic `From`: OK** — identity scopes remain conditional on owner approval. `gmail.send` excludes `getProfile`; Google’s implementation supports omitting `From` and letting Gmail supply its default address. [Scope contract](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users/getProfile), [Google implementation](https://github.com/googleworkspace/cli/blob/main/crates/google-workspace-cli/src/helpers/gmail/mod.rs#L517-L551).
- **E6/F3 backup verification: OK** — the inbound VERIFY message binds the destination; unverified destinations fail closed.
- **Digest-reservation expiry: OK** — unacknowledged autopilot reservations expire at 13:00 Cairo; remaining unapproved items expire at working-day end.
- **I4 normalised PDF comparison: OK** — normalisation preserves the requirement for complete content without additions or omissions; rendering checks remain.
- **E4 clarification questions: OK** — restricted to digests or immediate inbound-triggered replies.
- **Email whole-token fix: wrong** — the original suffix case is fixed, but the newly identified malformed-domain prefix case remains; see V1.

Read-only inspection only; no builds or tests were run.