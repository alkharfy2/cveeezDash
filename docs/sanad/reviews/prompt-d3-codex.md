Read-only correctness review, round 3 (narrow). Do NOT edit files, do NOT run builds or tests. Read files only.

Context: Sanad (a job-application assistant inside this dashboard), Phase D plumbing for customers' CVs, voice notes and photos: `src/lib/sanad/llm/**`, `src/lib/sanad/budget/**`, `src/lib/sanad/storage/**`, `src/app/api/sanad/files/[token]/route.ts`, `src/lib/sanad/redact.ts`, `src/lib/__tests__/sanad-test-guard.ts`, `src/lib/__tests__/sanad-boundary.test.ts`.

Commit e0d7d5d (`git show e0d7d5d`) claims to close the round-2 items:
R1 audio reservation below the billed duration (now Ogg/Opus granule parsing + 1 kbps floor) · R2 purge leaving a blob when the uploader's cleanup delete fails (tombstone keeps objectKey; repeat purge retries) · R3 downloads ignoring the subject barrier `sanad_file_subjects` · R4 `net.Socket.prototype.connect` escaping the test guard · R5 relative imports of the AI ladders passing the boundary test · R6 redaction of bracketed phones, Arabic-Indic digits in emails, multi-device WhatsApp ids, bare-path query strings · R7 guarded fetch throwing synchronously on relative URLs.

Tasks:
1. For each R1–R7: `closed` or `open` with a concrete counter-example.
2. Any NEW critical or major defect introduced by e0d7d5d, with a concrete input or sequence: customer data to a provider that may train on it; spend above the cap; a file downloadable after revoke/purge or across customers; credentials or customer identifiers in logs; a test reaching a non-loopback host.
Do not report rare races that need hostile timing control, crafted media built only to cost a few cents, style issues, or anything outside these files.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `SAFE TO BUILD THE CUSTOMER FUNNEL ON: <yes | no>` with one sentence why.
- `## Round-2 status` — one line per R1–R7.
- `## New findings` — at most 6: `### Q<n> [critical|major|minor] <title>`, **Where**, **Input / sequence**, **Wrong result**, **Fix**.
Only raise critical or major when confident. No praise.
