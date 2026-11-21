VERDICT: needs-changes
SAFE TO BUILD THE CUSTOMER FUNNEL ON: no — Audio can exceed its reserved budget, subject revocation can leave downloads working, and tests can still open external sockets.

## Round-1 status

- F1 — closed.
- F2 — closed.
- F3 — open: `budgeted.ts:54` assumes a 4 kbps minimum bitrate. A valid 120-second, 30,000-byte Ogg/Opus recording containing mostly silence, submitted with `durationBoundSeconds: 1`, reserves only 60 seconds. Billing 120 seconds costs 3,700 micro-USD against a 1,850 reservation, exceeding either cap when that reservation consumes the remaining allowance.
- F4 — closed.
- F5 — closed.
- F6 — open: purge completes while a PUT remains pending; the PUT subsequently succeeds, but the uploader’s cleanup DELETE fails (`storage/files.ts:94`). Metadata already says `purged`, so subsequent `purgeFile` calls return at line 123 without deleting the surviving blob.
- F7 — closed.
- F8 — closed.
- F9 — closed.
- F10 — open: `redactForLog('+20[100]1234567')` leaves the complete phone number unchanged. The separator class at `redact.ts:59` includes parentheses but excludes square brackets.
- F11 — open: after importing the guard, `new net.Socket().connect({ host: 'example.com', port: 443 })` bypasses it. Lines 69–80 patch module functions but leave `Socket.prototype.connect` untouched.
- F12 — closed.
- F13 — closed.
- F14 — closed.
- F15 — open: a multiline import of `runStructuredPrompt` from `../../ai/gateway`, inside `src/lib/sanad`, passes both scans. The AST extracts the relative specifier, but the patterns never resolve it to `src/ai/gateway` (`sanad-boundary.test.ts:15`, `:146`).

## New findings

### Q1 [major] File reads ignore the persisted subject-revocation barrier

**Where**: `src/lib/sanad/storage/serve.ts:32`, `src/lib/sanad/storage/files.ts:111`, `src/lib/sanad/storage/files.ts:140`.

**Input / sequence**: Store an active file for subject A and mint its download token. Call `revokeSubjectFiles(A)`. The subject-barrier write succeeds, but the following enumeration or a per-file revocation transaction fails during a temporary Firestore outage. After recovery, request the file using its still-unexpired token, or call `readFileForSubject` for A.

**Wrong result**: Both read paths return the file because they check only its individual `active` status. The persisted subject record says `revoked: true`, yet downloads remain possible until the unfinished enumeration is successfully repeated. This also permits downloads during a lengthy revocation loop.

**Fix**: Consult the subject barrier in both read paths before returning bytes. Deny access when the subject is revoked or the barrier lookup fails; retain per-file revocation for cleanup.