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

YOUR AREA — logs, test isolation and access control (finding ids `G`):
Files: `src/lib/sanad/redact.ts`, `src/lib/__tests__/sanad-test-guard.ts`, `src/lib/__tests__/sanad-boundary.test.ts`, `sanad-redact.test.ts`, `src/lib/sanad/authz-matrix.ts`, `src/lib/__tests__/sanad-authz.test.ts`, the `sanad_*` parts of `src/lib/mcp/registry.ts` and the MCP tools that read through it (`src/lib/mcp/generic-tools.ts`, `read-tools.ts`, `serialize.ts`), `src/lib/__tests__/mcp-registry.test.ts`, every Sanad route under `src/app/api/sanad/**` and `src/app/api/cron/sanad-*`, `src/app/dashboard/sanad/**`, `firestore.rules`, `scripts/run-tests.mjs`, `package.json` scripts `test` and `test:emu`.
Guarantees:
1. No Sanad log line or returned error contains an API key, token, signed link, password, private key, email address, Egyptian or international phone number (any common formatting, Arabic-Indic digits), WhatsApp id, national id or URL query — and normal log text stays readable.
2. Every Sanad module and route logs only through `sanadLog`; no Sanad file imports a dashboard AI ladder or the public R2 client, by any import form.
3. A Sanad test process cannot reach any non-loopback host by any transport (fetch, http/https, http2, net/tls, sockets, DNS-based SDK calls, child processes) and holds no production credential.
4. Every Sanad entry point is in the authorisation matrix with a guard its code really enforces; a new route without a row fails the test; browsers can't read `sanad_*` through Firestore rules.
5. MCP: every `sanad_*` collection is read-only on both servers; `sanad_oauth*` is unreachable by every MCP tool path (generic reads, queries, describe, list, counts, subcollection paths, collection-group queries); sensitive fields are not over-exposed.
