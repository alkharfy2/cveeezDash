Read-only correctness review. Do NOT edit files, do NOT run builds or tests. Read files only (you may use `git show`, `git log`, `rg`, `Get-Content`).

Context: "Sanad" is a job-application assistant built inside this dashboard (`docs/sanad/PLAN.md` v1.4, Phase D; `docs/sanad/DECISIONS.md`). Phase D (commits 7f186be … 987a6e5, now at HEAD) is the plumbing the next phases will put real customer data through: CVs, voice notes, photos, generated PDFs. Nothing calls it in production yet, so this is the last cheap moment to find defects. Three earlier review rounds already fixed 24 issues (`docs/sanad/reviews/d1-codex.md`, `d2-codex.md`, `d3-codex.md`, `d1-gemini.md`); do not re-report those unless the fix is incomplete.

Your job: try to FALSIFY each guarantee listed below in your area. Assume the next phases' callers will be ordinary application code that may be careless (wrong argument, unexpected file type, an exception thrown mid-way, a retry, two requests at once, a slow Firestore, a crash between two writes, a misconfigured env on the VPS, a blue/green deploy running two app slots at once), and that customers may send anything (any bytes, any size up to the limits, any text). For every guarantee, look for an input or sequence that breaks it, including error paths, partial failures and defaults. Also check that each guarantee is actually tested, and that the tests would fail if the guarantee broke.

Out of scope: style, naming, performance unless it breaks a guarantee, code outside the files listed, things that need control of the VPS or the provider itself.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `SAFE TO PUT REAL CUSTOMER DATA THROUGH THIS: <yes | no>` with one sentence why.
- `## Findings` — at most 12, most severe first: `### <ID><n> [critical|major|minor] <title>`, **Guarantee broken**, **Where** (file:line), **Input / sequence** (concrete), **Wrong result**, **Fix**, **Test that would catch it**.
- `## Untested guarantees` — guarantees with no test that would fail if they broke (one line each).
Only raise critical or major when you can show the concrete sequence. No praise.

YOUR AREA — AI boundary and spend (finding ids `A`):
Files: `src/lib/sanad/llm/types.ts`, `llm/budgeted.ts`, `llm/schema.ts`, `llm/audio-duration.ts`, `llm/fake.ts`, `llm/providers/*.ts`, `src/lib/sanad/budget/tariffs.ts`, `budget/ledger.ts`, `src/lib/sanad/jobs/parse.ts` (the only current caller), tests `src/lib/__tests__/sanad-llm-*.test.ts`, `sanad-emu-llm-budget.test.ts`, `sanad-plumbing.test.ts`, `sanad-budget.test.ts`, `sanad-emu-budget.test.ts`, `sanad-parse.test.ts`.
Guarantees:
1. Customer data (`dataClass: 'customer'`, every audio, every image) is never sent to a provider that may train on it, that is not on `CUSTOMER_DATA_PROVIDERS`, that points at a non-official host, or that is test-only in production — on the first attempt and on every fallback.
2. No real provider runs unbudgeted. Every attempt reserves its worst case on the `llm` ledger first; the worst case really bounds what the provider can bill (Arabic text, images, schema, max tokens, Gemini thinking tokens, audio length); free-pool use never exceeds the free pool; total never exceeds the cap; each reservation settles exactly once; an ambiguous attempt keeps its reservation; unknown or expired tariffs deny.
3. Provider errors never carry the API key or request body into logs or results; exactly one HTTP request per attempt; timeouts end the attempt.
4. A schema-invalid or empty answer is never returned as a value.
