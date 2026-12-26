# Sanad — where customer data lives and how it is deleted (Phase K, K4)

**Status:** 2026-11-26. The code source of truth is `src/lib/sanad/safety/data-inventory.ts`. The unit test `sanad-data-inventory` fails if the app uses a `sanad_*` collection that is not listed there, or that is not named in this file.

## Two deletion paths

| Trigger | At once | Physical purge | Code |
|---|---|---|---|
| **«امسح بياناتي»** (erasure, #20) | The funnel stops; profile, CV, master and onboarding are cleared from the state. The subject id rotates, every private file link dies (`sanad_file_subjects` barrier), and **Gmail is revoked at Google** (#71). | The next daily purge run (02:45 UTC), so always within the 30 days the customer is told: every row and file of the old subject (table below). | `funnel/engine.ts` (`isErasureRequest`), `funnel/runner.ts`, `funnel/purge.ts` |
| **No payment, 90 days after the last message** (F8, #28) | — | Day 89–90: the same purge for every subject, and the state resets. | `funnel/purge.ts` (`RETENTION_DAYS = 89`), cron `/api/cron/sanad-purge` (runs even when Sanad is off) |

The erasure reply says sent emails stay in the customer's Gmail «المرسل» folder: Sanad sends with `gmail.send` only and can neither read nor delete them.

## Firestore (`sanad_*`)

**Erased** — the customer's rows are deleted. On erasure the deletion is subject-scoped, so rows from a fresh start after the request stay.

`sanad_cv_masters`, `sanad_tailored`, `sanad_forwards`, `sanad_digests`, `sanad_summaries`, `sanad_digest_builds`, `sanad_bounce_reports`, `sanad_status_links`, `sanad_status_link_heads`, `sanad_master_reminders`, `sanad_master_reminder_versions`, `sanad_digest_delay_notices`, `sanad_outbox`, `sanad_outbox_acks`, `sanad_gateway_work`, `sanad_waitlist`, `sanad_oauth_retired`.

**Scrubbed** — the row stays as a tombstone, and its personal fields are emptied:

| Collection | Emptied |
|---|---|
| `sanad_conversations` | profile, master, CV source, onboarding answers, the guided chat (name, age, address, study, past jobs and phone as they typed them), their file (#176: the last 14 lines of the chat and up to 10 short notes, contacts removed); retention resets the whole state |
| `sanad_files` | the private R2 object is deleted; metadata stays with status `purged` |
| `sanad_handoffs` | `noteAr` |
| `sanad_oauth_tokens` | the sealed refresh token and the email address; the status stays `revoked` |

**Proof** — kept on purpose. These rows hold only ids, enums, hashes, counters or a domain:
- `sanad_consents`: notice version, time and the ≤ 40-character reply (brief G15, PDPL).
- `sanad_funnel_events`, `sanad_previews` (keyed-hash numbers), `sanad_gateway_aliases` (keyed hashes).
- `sanad_dry_sends`, `sanad_mail_attempts` (recipient domain only).
- `sanad_send_state`, `sanad_outbox_daily`, `sanad_alerts`, `sanad_customer_kills`, `sanad_review_log`.
- `sanad_file_access`: server-only private handoff file access proof (staff uid, file id, link/read action, `atMs` and an optional hashed conversation key; no file content). Deleted after 30 days by the daily Sanad purge, in batches of 200 up to 1,000 per run, subject to the cron deadline. No client or MCP reads/writes.
- `sanad_review_accesses`: server-only reviewer detail access proof (staff uid, application id, subject id, `atMs`; no CV content). Kept for 30 days independently of customer erasure/inactivity. The daily Sanad purge deletes rows older than 30 days in batches of 200, up to 1,000 per run, subject to the cron deadline; a backlog waits for subsequent runs. Records detail access and any PDF link issuance, not actual PDF downloads. No client or MCP reads/writes.
- `sanad_talent_shares`: which people were sent to which company (company and job title typed by staff, conversation/subject ids, staff uid, time). Kept so «مين خد بياناتي؟» always has an answer, also after an erasure.
- `sanad_talent_optouts`: taken out of the talent pool by staff, or by their own words in a chat that staff hold (conversation id, subject id, staff uid or `customer`, time).
- `sanad_oauth_events` (email domain only), `sanad_file_subjects`.
- `sanad_suppressed_inboxes`: keyed employer inboxes, hashed reporting-customer keys, report counts, pending/confirmed/released state and staff decision uid/time. A report holds only the reporting customer; staff confirmation blocks globally within the document's scope; release clears all holds. No customer content.

**Business records** — kept for accounting and the guarantee. They hold no CV or message text:
- `sanad_subscriptions`, `sanad_activations`, `sanad_seats`, `sanad_budget`, `sanad_subscription_ops` (manual-extension replay guard: no customer content).
- `sanad_talent_requests`: a company asked for candidates on cveeez.net (its own contact, the job, and the ids of the cards it chose).
- `sanad_allocations`: the application log the brief requires (G15).
- The cap ledgers `sanad_alloc_vacancy`, `sanad_alloc_employer`, `sanad_alloc_inbox` and `sanad_alloc_customer_day`.

**Public job data**, not customer data: `sanad_postings`, `sanad_vacancies`, `sanad_vacancy_rounds`, `sanad_employers`, `sanad_employer_alias`, `sanad_job_briefs`, `sanad_job_audits`, `sanad_searches` (role and city queries only, S10), `sanad_telegram_cursors` (per-channel read position, plus `ocr-<channel>` docs holding only message ids and image-revision hashes of images OCR judged «not a job», pruned after 104 hours).

### Job, search and budget retention (COL-6)

**Owner decision (2026-11-28, option a): retain these records indefinitely, with no automatic age-based deletion.** This documents the retention policy; it does not add or change TTL policies or cleanup code. The durations below are unbounded, not a promise of deletion after a fixed period.

| Records | Retention duration | Reason and deletion constraints |
|---|---|---|
| `sanad_postings`, `sanad_vacancies`, `sanad_vacancy_rounds` | Indefinite, including inactive jobs and old rounds | Preserve the first observed date, duplicate/repost history and round identity. Referenced postings and vacancies must remain available to searches and application records; job freshness and round-gap windows are not deletion deadlines. |
| `sanad_employers`, `sanad_employer_alias`, `sanad_job_briefs`, `sanad_job_audits` | Indefinite | Preserve employer identity, job context and audit history, including records referenced by retained jobs. |
| `sanad_searches` | Indefinite, across all search states and past search dates | Preserve cached posting ids, pending results and replay protection for completed searches. A search lease or retry deadline controls execution, not record expiry. |
| `sanad_budget/{api_period}` and its `reservations/{attemptId}` subcollection | Indefinite, including settled reservations and closed budget periods | Preserve accounting, single-use attempt ids and settlement idempotency. Settlement and a period ending do not trigger deletion. Deleting a budget parent does not delete its reservations subcollection. |

These shared job/search records and budget accounting records are outside the customer erasure and inactivity purge described above. Any future bounded retention or deletion exception requires a separate owner decision and implementation that preserves replay protection, deduplication history and live references; unresolved reservations must also remain available for settlement. Before enabling deletion, add emulator coverage preserving referenced postings and duplicate-date history in `src/lib/__tests__/sanad-emu-pool.test.ts`.

The job/search and reservation writers have no dedicated expiry field (`jobs/store.ts`, `budget/ledger.ts`). Repository inspection does not establish deployed Firestore TTL policies; this policy is not verification of those settings.

**Config and operations:** `sanad_config`, `sanad_config_audit`, `sanad_gateway_sessions`, `sanad_alloc_runs`, `sanad_master_reminder_runs`, `sanad_digest_runs` (daily allocation-id scan cursors), `sanad_oauth_links`, `sanad_oauth_link_heads`, `sanad_oauth_states`, `sanad_oauth_smoke_days`. `cleanupOAuthArtifacts` deletes only `sanad_oauth_links` and `sanad_oauth_states` once they are more than a day past expiry (up to 200 rows per collection per run by default). `sanad_oauth_link_heads` are retained as operational pointers to each owner's current connect link (link id only); `sanad_oauth_events` are retained as connection/revocation proof (email domain only, not the full address).

`sanad_ops_alerts` stores claim-once alert proofs (SHA-256 document keys and timestamps only); no raw alert key, customer id or body is stored. `sanad_source_health` holds at most eight Cairo-day yield counters per hashed approved-source key. Both are ops-keyed and retained independently of customer erasure. `sanad_gateway_sessions.opsHealth` holds session outage/recovery state. Daily watchdog leases, opaque subscription pagination cursors and aggregate counts reuse `sanad_digest_runs`. Per-customer refusal enum counters reuse `sanad_alloc_runs`; they contain no customer content and remain as operational proof after erasure. Like `sanad_allocations`, it holds pseudonymous conversation ids only.

The Gmail morning health pass also reuses `sanad_digest_runs` (daily lease, opaque subscription cursor, connected/disconnected counts). `sanad_oauth_tokens.healthDay` holds only a day, checked grant generation and disconnection-counted flag; `reconnectNotice` holds a generation and the claiming digest/summary id. These are retained operational proof on the revoked tombstone. The reconnect text and link in a digest/summary follow that collection's existing erasure rule. `gateway_sessions.sanadRestriction` holds the session's 463/475 breaker, deadline, escalation default and opaque probe entry/lease ids; it carries no customer content and never routes traffic or changes session credentials.

`gateway_number_health.reachoutHold` is additive provenance for the provider pause: its deadline, the pre-existing independent halt deadline and failure markers. During a reach-out restriction, sales AI replies continue and outreach stays held (owner decision, Dec 12). Sanad uses the shared counter decision/caps/pacing with this provenance to allow conversation replies and half-open probes; unknown, manual or changed failure halts stay closed. Erased or cancelled probe entries cannot leave an orphaned session fence.

## Outside `sanad_*`

| Place | What | Deletion |
|---|---|---|
| `gateway_messages` (sales inbox) | Messages of a Sanad-owned chat, marked `privacy: 'sanad'` | Content emptied (tombstone kept for dedup) by the purge; `lastMessage` becomes «[محتوى سند اتمسح]» |
| `gateway_conversations/*/notes/sanad_*` | Sanad hand-off notes in the inbox | Text emptied by the purge |
| `gateway_conversations` (the chat itself), and messages from before Sanad owned the chat | Sales data | **Not Sanad's** (#67): they stay with sales |
| R2 bucket `sanad-private` | CVs, voice notes, PDFs (D1, private, HMAC links) | Object deleted by the purge; links die at the request |
| R2 public `gateway-media/` | Media a customer sent in a **sales** chat before it was handed to Sanad | **Not touched** (#67). Sanad-owned chats never write there (S12) |
| WAHA host `/opt/waha/media/gw_cveeez_9b887060` | WAHA's own cache of every media file number 99 received | `deploy/vps/waha-media-prune.sh`, hourly: files older than **72 h** are deleted (#66). No WAHA restart, other numbers untouched |
| App logs | `sanadLog` redacts phones, emails and ids before writing; Docker keeps 5 × 20 MB per slot | Rotated away |
| Firestore backups | Managed daily backups, 30-day retention; the legacy export bucket has a 30-day delete lifecycle (checked 2026-11-26) | A purged row can survive in a backup **up to 30 days after the purge**, i.e. ≤ 60 days after an erasure request. Backups are restored only for disaster recovery; a restore must re-run the purge |
| AI providers | Paid Gemini, Anthropic and Groq Whisper (S6: no training on inputs) | Provider-side retention, under each provider's terms |
| Employer inboxes and the customer's Gmail Sent | Applications already sent | Cannot be recalled; the erasure reply says so |

## Known limits

- `revokeGmail` marks a grant revoked even when the stored token cannot be decrypted (`kek_mismatch`), so the Google-side grant may stay active; the customer can remove it at [myaccount.google.com/permissions](https://myaccount.google.com/permissions).

## QA measurements

`sanad_qa_results` is retained operational proof: salted task hashes and codes/counts/timings for archives;
invented CV diagnostics for correction cases. No archive CV text, task ids, URLs, names or contact details.
Secret-only gate debug details are returned for one case and are never stored.
`POST /api/sanad/qa` also accepts `{"kind":"archive","ids":["task-id"],"twin":true}` with the
CRON_SECRET bearer only (one id, mutually exclusive with debug). After the real gate, up to five
structural twins are rendered/gated in the deployed container, stopping at an exact match of the real
failure's problem-code set. The response-only `twin` object contains `tried`, `reproduced`, `realCodes`,
`twinCodes`, the synthetic `master`, `pdfBase64`, and fixture-shaped `popplerCalls` with `<pdf>` paths.
No real text/hash, PDF or Poppler output is returned in twin mode. Arabic joining classes, lam-alef,
digit scripts and layout punctuation are retained; letters/harakat/digits are replaced using independent
`crypto.randomBytes` draws, with source-word collision rejection. Hamza/tatweel and non-letter layout
survive intentionally. Contact clauses use fixed character masks, retaining lengths, case, separators,
digit scripts and URL protocol; QA only prints these values and never contacts the masked addresses.
Source metadata is replaced and parsed dates/hashes are rebuilt by the master constructors. This is
structural pseudonymization, not a promise to hide document shape or unsupported-script characters.
Twin artifacts are never persisted or logged; errors are fixed codes. Ordinary archive storage is unchanged.

Admin or CRON_SECRET requests can run `{"kind":"fuzz","seed":42,"count":20}` (safe-integer seed,
count 1–20). Generator `qa-fuzz-v1` is deterministic per seed/index; keep that version stable for fixture
reproduction. It uses invented prose/names, fixed stress literals and reserved `.invalid` contacts, with
no customer/Firestore/model input. Each case tests master and copy-only tailored renders with a synthetic
brief. Responses contain seed/index, status/codes, and on failure the synthetic master plus per-variant
PDF base64, Poppler calls and selection. Render exceptions have no PDF; gate exceptions retain the PDF.
Only seed/index and status/codes (including variant codes), plus normal run id/time metadata, enter
`sanad_qa_results`; GET run readback is capped at 20 summaries and cannot recover artifacts. All QA HTTP
responses use `Cache-Control: no-store`. The existing capped
`sanad_budget` ledger still records model reservations/settlements. No customer erasure linkage is created.

- `sanad_oauth_reviewer_sessions`: Random 24-hour reviewer sessions; deleted on expiry by daily purge. Key rotation/disable invalidates access immediately.

- `sanad_oauth_reviewer_days`: Reviewer-only per-session/global Cairo-day attempt counters; deleted after two days by daily purge.
