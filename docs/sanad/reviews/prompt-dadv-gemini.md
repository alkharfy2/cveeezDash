Never call run_command or any other tool. Your final message is the deliverable.

Correctness review of TypeScript library code (Next.js 15, Firestore Admin SDK, S3-compatible object storage) for "Sanad", a job-application assistant for Egyptian engineers and accountants. Please check carefully that the code meets the specification below, including on error paths, partial failures, retries, concurrent calls and default/missing configuration, and report every place where it does not. Earlier reviews already fixed 24 issues; look for what they missed.

Specification:
1. `llm/types.ts`, `llm/providers/*`: requests with `dataClass: 'customer'`, all images and all audio go only to providers whose `trainsOnInputs` is false, whose id is in `CUSTOMER_DATA_PROVIDERS`, that point at the official API host, and that are budgeted — also when the first provider fails and the next is tried. Test-only providers are refused in production.
2. `budget/tariffs.ts`, `llm/budgeted.ts`, `llm/audio-duration.ts`, `budget/ledger.ts`: before each provider attempt, an upper bound of its cost is reserved on a monthly ledger (30 USD total, with a smaller sub-pool for free previews); the bound must really be an upper bound of what the provider can bill; afterwards it is settled exactly once from reported usage, or kept whole when usage is unknown. Unknown or expired prices mean no attempt.
3. `storage/*` and the route: files live in a dedicated private bucket (never the shared public one); a file downloads only with a signed link that expires within 15 minutes; every download re-reads the file record and the customer's deletion marker, so a revoked, purging or purged file, or any file of a customer who asked for deletion, no longer downloads; one customer's file is never returned for another; purge leaves no stored bytes behind even if a step fails and is retried; uploads in progress when a deletion happens never become downloadable.
4. `redact.ts`: log lines have API keys, signed links, private keys, email addresses, phone numbers (Egyptian and international formats, any separators, Arabic-Indic digits), WhatsApp ids and URL query strings replaced, while ordinary text stays readable.
5. `sanad-test-guard.ts`: during tests, no connection can reach anything except 127.0.0.1 / localhost, and configuration variables holding credentials are removed.

For each place where the code does not meet the specification, give a concrete input or sequence of calls and the incorrect result.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- `## Findings` — at most 12, most severe first: `### X<n> [critical|major|minor] <title>`, **Where** (file + function), **Input / sequence**, **Incorrect result**, **Suggested change**.
Only mark critical or major when confident.
