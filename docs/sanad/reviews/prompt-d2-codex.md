Read-only correctness review, round 2. Do NOT edit files, do NOT run builds or tests. Read files only.

Context: Sanad (a job-application assistant inside this dashboard), `docs/sanad/PLAN.md` Phase D — the plumbing that will carry customers' CVs, voice notes and photos: allowlisted AI adapters (`src/lib/sanad/llm/**`), a spend guard (`src/lib/sanad/budget/**`, `src/lib/sanad/llm/budgeted.ts`), private file storage with signed links (`src/lib/sanad/storage/**`, `src/app/api/sanad/files/[token]/route.ts`), log redaction (`src/lib/sanad/redact.ts`), the test-only network guard (`src/lib/__tests__/sanad-test-guard.ts`) and the authorisation matrix (`src/lib/sanad/authz-matrix.ts`, MCP registry `sanad_*` entries).

Round 1 found 15 issues; commit 4b63699 claims to fix them all (`git show 4b63699`):
F1 overridden provider base URLs kept an allowlisted identity · F2 unbudgeted providers could run · F3 audio cost trusted the caller's duration · F4 request mutation after reservation · F5 Gemini tariff matched any "flash" model · F6 purge racing an upload left the blob · F7 subject revocation missed an in-flight upload · F8 file-link tokens survived redaction · F9 JSON-escaped secrets survived · F10 phones with dots/brackets/NBSP survived · F11 sockets below fetch/http escaped the test guard · F12 fetch redirects escaped it · F13 HMAC-named credentials survived stripping · F14 only one budget threshold alert per reservation · F15 multiline imports slipped past the AI-ladder boundary test.

Tasks:
1. For each F1–F15: is it actually closed? Give a concrete counter-example if not.
2. Any NEW critical or major defect introduced by 4b63699, or still present in the Phase D code, with a concrete input or sequence. Focus on: customer data reaching a provider that may train on it or isn't allowlisted; spend above the cap/free pool or lost/double settlement; downloading a file without a valid token, after revoke/purge, or across customers; credentials or customer identifiers in logs; a test reaching a non-loopback host.
Do not report rare theoretical races needing hostile timing control of the server's own process, style issues, or anything outside these modules.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `SAFE TO BUILD THE CUSTOMER FUNNEL ON: <yes | no>` with one sentence why.
- `## Round-1 status` — one line per F1–F15: `closed` or `open: <why>`.
- `## New findings` — at most 10, most severe first: `### Q<n> [critical|major|minor] <title>`, **Where** (file:line), **Input / sequence**, **Wrong result**, **Fix**.
Only raise critical or major when confident; uncertain items are minor. No praise.
