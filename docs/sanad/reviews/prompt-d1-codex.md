Read-only correctness and robustness review of newly written code. Do NOT edit files, do NOT run builds or tests. Read files only.

Context: `docs/sanad/PLAN.md` v1.4, Phase D ("customer-data foundations", safety goals S6, S7, S12) and `docs/sanad/DECISIONS.md` (#1, #8, #14, #17, #20). Sanad is a job-application assistant inside this dashboard. Phase D builds the plumbing that later phases use for customers' CVs, voice notes and photos. Nothing calls it in production yet, but the next phases will put real customer data through it, so its guarantees must hold now:
- S6: customer data only reaches providers that contractually don't train on it (Anthropic, PAID Gemini, Groq Whisper), never a free tier and never the dashboard's own AI ladders, including on fallback.
- S7: every AI attempt reserves its worst-case cost on a 30 USD/month ledger before it runs (free funnel pool inside it), settles once; unknown bounds or expired tariffs deny.
- S12: CVs and voice notes never sit at a public URL; files are served only through short-lived signed links, re-checked against metadata on every request so a revoke cuts access at once.
- Logs and errors never carry secrets or customer identifiers; tests can only reach loopback.

Code to review (commits 7f186be, acc8abe, c7a602c and the latest uncommitted change):
- `src/lib/sanad/redact.ts`; `src/lib/__tests__/sanad-test-guard.ts`; `src/lib/__tests__/sanad-boundary.test.ts`
- `src/lib/sanad/llm/` — types.ts (providerRefusal, callStructured, transcribeAudio), budgeted.ts, schema.ts, fake.ts, providers/*.ts
- `src/lib/sanad/budget/` — tariffs.ts, ledger.ts (the threshold alert)
- `src/lib/sanad/storage/` — files.ts, links.ts, serve.ts, r2-private.ts, blob-store.ts; route `src/app/api/sanad/files/[token]/route.ts`
- `src/lib/sanad/authz-matrix.ts`, `src/lib/__tests__/sanad-authz.test.ts`, the `sanad_` entries in `src/lib/mcp/registry.ts` (if present)
- tests: `src/lib/__tests__/sanad-llm-*.test.ts`, `sanad-emu-llm-budget.test.ts`, `sanad-storage.test.ts`, `sanad-emu-storage.test.ts`, `sanad-redact.test.ts`

Find real defects, each with a concrete input or sequence that produces a wrong result. Priorities:
1. Any path where customer data (dataClass 'customer', audio, images) reaches a provider that may train on it or is not allowlisted — wrong refusal order, a wrapper that drops `trainsOnInputs`/`testOnly`, env that builds a provider from the wrong key, a fallback that bypasses the check.
2. Spend: a sequence that lets spend exceed the cap or the free pool, double-settles, loses a reservation, under-reserves (input bound that a real request can exceed — Arabic text, images, schema), or a tariff lookup that matches the wrong model or an expired entry.
3. File access: any way to fetch a file without a valid token, after revoke/purge, across subjects, with a forged/replayed/long-lived token, or from the public bucket; races between store, revoke and purge; anything that writes customer data into object keys, logs or URLs.
4. Redaction gaps: a realistic secret, phone (Egyptian formats, +20, 00 20, spaced, Arabic-Indic digits), WhatsApp id or email that survives `redactForLog`; or benign text it destroys in a way that breaks logs.
5. Test guard holes: a request path from a test that still reaches a real host (http/https/fetch/SDK), or a credential env var that survives.
6. Anything in the tests that passes for the wrong reason.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `SAFE TO BUILD THE CUSTOMER FUNNEL ON: <yes | no>` with one sentence why.
- `## Findings` — at most 15, most severe first: `### P<n> [critical|major|minor] <title>`, **Where** (file:line), **Input / sequence**, **Wrong result**, **Fix**.
Only raise critical or major when confident; uncertain items are minor. No praise.
