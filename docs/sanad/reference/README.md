# CVeeez Auto-Apply — audit code (v2)

Companion code for the doc "مراجعة نقدية لخطة CVeeez Auto-Applier". Everything here was run and passed on 2026-11-17.

| File | What it is | Result |
|---|---|---|
| `cveeez_schema_v2.sql` | 17-table schema for PostgreSQL 15+/Supabase: state machine, leasing queue, consents, encrypted OAuth, scoped answer memory, RLS | — |
| `test_schema_v2.sql` | 13 behaviour tests (stubs Supabase `auth`) | 13/13 pass on PostgreSQL 16 |
| `test_skip_locked.sh` | two workers claim at once | worker B got 0 rows in 0.03 s, no double claim |
| `fingerprint.ts` + `fingerprint.test.ts` | job de-duplication (Arabic/English names, confidential employers, city, re-posts) | 6/6 pass |
| `qa/isolation.ts` + test | one browser process + empty context + scratch dir per application, navigation allow-list | 3/3 pass on Chrome |
| `qa/pdf_check.ts` + test | one-page and ATS-readability gate for Arabic/English PDFs | 3/3 pass |

## Run

```bash
# schema (needs a local postgres)
createdb cveeez_test && psql -d cveeez_test -v ON_ERROR_STOP=1 -f test_schema_v2.sql
bash test_skip_locked.sh            # edit the psql connection line first

# TypeScript (Node 22+)
node --test fingerprint.test.ts
cd qa && npm i playwright-core typescript @types/node
pip install arabic-reshaper python-bidi reportlab   # only for the "bad PDF" fixture
CHROME_PATH=/usr/bin/google-chrome node --test isolation.test.ts pdf_check.test.ts
```

## Known limits

- Two workers claiming for the same candidate at the same instant can overshoot the daily cap by one or two; run one dispatcher per minute at MVP scale.
- `oauth_credentials.refresh_token_enc` expects the app to envelope-encrypt with a KMS key; the schema only refuses plaintext columns and non-`gmail.send` scopes.
- Cross-language duplicates ("Accountant" vs "محاسب") are caught by the per-employer cooldown, not by the fingerprint.
