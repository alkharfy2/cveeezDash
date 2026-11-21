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

YOUR AREA — private files and links (finding ids `F`):
Files: `src/lib/sanad/storage/files.ts`, `storage/links.ts`, `storage/serve.ts`, `storage/r2-private.ts`, `storage/blob-store.ts`, route `src/app/api/sanad/files/[token]/route.ts`, `src/lib/sanad/config.ts` (runtime switch), `src/lib/r2.ts` (the PUBLIC bucket, for comparison only), tests `src/lib/__tests__/sanad-storage.test.ts`, `sanad-emu-storage.test.ts`, `sanad-plumbing.test.ts`. Also check `next.config.*`, any middleware, `deploy/vps/Caddyfile*` and response handling for anything that could cache or expose a file response.
Guarantees:
1. A customer file never sits at a public URL and is never written to the dashboard's public bucket, whatever the env says.
2. A file is downloadable only with a valid, unexpired token signed with the current or previous key; the token cannot be widened (other file, longer life) or reused after expiry.
3. After `revokeFile`, `revokeSubjectFiles` or `purgeFile` succeeds (or even partly succeeds), the file is no longer downloadable, including through links minted earlier and uploads already in flight; purge leaves no blob behind, also when a step fails and is retried.
4. One customer's file is never returned for another customer; object keys, URLs, logs and error responses carry no customer data.
5. Upload limits (type allowlist per kind, 5 MB, non-empty, subject key format) hold before anything is written; a failed upload never becomes active.
6. The route reveals nothing (same 404 for every failure) and cannot be cached by a browser, proxy or Next.js.
