Never call run_command or any other tool. Your final message is the deliverable.

Correctness review of TypeScript library code (Next.js 15, Firestore Admin SDK, S3-compatible object storage) for "Sanad", a job-application assistant for Egyptian engineers and accountants. Please check that the code does what its specification below says, and report places where it does not.

Specification:
1. `llm/types.ts` and `llm/providers/*`: requests marked `dataClass: 'customer'` (and all audio) are sent only to providers whose `trainsOnInputs` is false and whose id is in `CUSTOMER_DATA_PROVIDERS`; this also holds when the first provider fails and the next one is tried.
2. `budget/tariffs.ts`, `llm/budgeted.ts`, `budget/ledger.ts`: before each provider attempt, the worst-case cost is reserved on a monthly ledger (30 USD total, with a smaller sub-pool for free previews), and after the attempt it is settled exactly once from the reported usage. If the price of a model is unknown or its price entry has expired, the attempt is not made.
3. `storage/*` and the route: files are stored in a dedicated private bucket (never the dashboard's shared bucket), and are downloadable only with a signed link that expires within 15 minutes; every download re-reads the file's metadata, so a file marked revoked or purged is no longer downloadable, and one customer's file is not returned for another customer.
4. `redact.ts`: log lines have API keys, email addresses, Egyptian phone numbers (including +20, 0020, spaced, and Arabic-Indic digits), WhatsApp ids and URL query strings replaced by placeholders.
5. `sanad-test-guard.ts`: during tests, network requests may only go to 127.0.0.1 / localhost, and configuration variables holding keys are removed.

For each place where the code does not meet the specification, give a concrete input or sequence of calls and the incorrect result.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- `## Findings` — at most 12, most severe first: `### G<n> [critical|major|minor] <title>`, **Where** (file + function), **Input / sequence**, **Incorrect result**, **Suggested change**.
Only mark critical or major when confident.
