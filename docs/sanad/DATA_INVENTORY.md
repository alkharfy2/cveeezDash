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

`sanad_cv_masters`, `sanad_tailored`, `sanad_forwards`, `sanad_digests`, `sanad_summaries`, `sanad_digest_builds`, `sanad_bounce_reports`, `sanad_status_links`, `sanad_status_link_heads`, `sanad_outbox`, `sanad_outbox_acks`, `sanad_gateway_work`, `sanad_waitlist`, `sanad_oauth_retired`.

**Scrubbed** — the row stays as a tombstone, and its personal fields are emptied:

| Collection | Emptied |
|---|---|
| `sanad_conversations` | profile, master, CV source, onboarding answers; retention resets the whole state |
| `sanad_files` | the private R2 object is deleted; metadata stays with status `purged` |
| `sanad_handoffs` | `noteAr` |
| `sanad_oauth_tokens` | the sealed refresh token and the email address; the status stays `revoked` |

**Proof** — kept on purpose. These rows hold only ids, enums, hashes, counters or a domain:
- `sanad_consents`: notice version, time and the ≤ 40-character reply (brief G15, PDPL).
- `sanad_funnel_events`, `sanad_previews` (keyed-hash numbers), `sanad_gateway_aliases` (keyed hashes).
- `sanad_dry_sends`, `sanad_mail_attempts` (recipient domain only).
- `sanad_send_state`, `sanad_outbox_daily`, `sanad_alerts`, `sanad_customer_kills`, `sanad_review_log`.
- `sanad_oauth_events` (email domain only), `sanad_file_subjects`.
- `sanad_suppressed_inboxes`: employer inboxes, not customer data.

**Business records** — kept for accounting and the guarantee. They hold no CV or message text:
- `sanad_subscriptions`, `sanad_activations`, `sanad_seats`, `sanad_budget`.
- `sanad_allocations`: the application log the brief requires (G15).
- The cap ledgers `sanad_alloc_vacancy`, `sanad_alloc_employer`, `sanad_alloc_inbox` and `sanad_alloc_customer_day`.

**Public job data**, not customer data: `sanad_postings`, `sanad_vacancies`, `sanad_vacancy_rounds`, `sanad_employers`, `sanad_employer_alias`, `sanad_job_briefs`, `sanad_job_audits`, `sanad_searches` (role and city queries only, S10), `sanad_telegram_cursors` (per-channel read position only).

**Config and operations:** `sanad_config`, `sanad_config_audit`, `sanad_gateway_sessions`, `sanad_alloc_runs`, `sanad_oauth_links`, `sanad_oauth_link_heads`, `sanad_oauth_states`, `sanad_oauth_smoke_days`. `cleanupOAuthArtifacts` deletes only `sanad_oauth_links` and `sanad_oauth_states` once they are more than a day past expiry (up to 200 rows per collection per run by default). `sanad_oauth_link_heads` are retained as operational pointers to each owner's current connect link (link id only); `sanad_oauth_events` are retained as connection/revocation proof (email domain only, not the full address).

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
