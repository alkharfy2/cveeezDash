/**
 * K4 data inventory: every Firestore collection Sanad writes, and what happens to a customer's rows on
 * «امسح بياناتي» (erasure: access revoked at once, physical purge at 30 days) and on the 90-day non-payer purge.
 * `docs/sanad/DATA_INVENTORY.md` explains it for people; the unit test `sanad-data-inventory` fails when code
 * uses a `sanad_*` collection that is not listed here, so a new collection cannot ship without a deletion rule.
 *
 *   erased     the customer's rows are deleted (subject-scoped on erasure: a fresh start's newer rows stay).
 *   scrubbed   the row stays as a tombstone; the listed fields are emptied.
 *   proof      kept on purpose; holds only ids, enums, hashes, counters or a domain — never a CV, a name,
 *              a phone, a message body or an email address of the customer.
 *   record     a business or ledger record (sale, subscription, application log) kept for accounting and for
 *              the guarantee; it holds no CV content or message text.
 *   public     job data from public posts and employers; not customer data.
 *   config     settings, audits of settings, operational state.
 */
export type InventoryRule = 'erased' | 'scrubbed' | 'proof' | 'record' | 'public' | 'config';
export interface InventoryEntry { rule: InventoryRule; note: string; scrubbed?: readonly string[] }

export const SANAD_DATA_INVENTORY: Readonly<Record<string, InventoryEntry>> = {
  sanad_qa_results: { rule: 'proof', note: 'QA measurements: archive cases contain salted task hashes, fixed codes/counts and timings only; correction diagnostics contain invented synthetic CV data. No customer content. Kept as operational proof, not customer-linked erasure data.' },
  // ── Customer content: erased ──────────────────────────────────────────────────────────────────────────
  sanad_conversations: { rule: 'scrubbed', scrubbed: ['state.profile', 'state.master', 'state.cvSource', 'state.onboarding', 'state.guided', 'state.file'],
    note: 'Funnel state. Erasure clears profile/CV/master/onboarding and the guided chat (name, age, address, past jobs as typed) at the request; retention resets the whole state and rotates the subject.' },
  sanad_cv_masters: { rule: 'erased', note: "The customer's master CV, including polished lines, their cited evidence and original wording, and translations." },
  sanad_tailored: { rule: 'erased', note: 'Tailored CV + email/kit text per application (subject-scoped).' },
  sanad_files: { rule: 'scrubbed', scrubbed: ['bytes'], note: 'Blob metadata; the private R2 object is deleted, the row stays as purge proof (status purged).' },
  sanad_file_subjects: { rule: 'proof', note: 'Revocation barrier per subject id (revoked flag); stops every file link at once.' },
  sanad_forwards: { rule: 'erased', note: 'Job posts the customer forwarded (private: they may carry the customer\'s words).' },
  sanad_digests: { rule: 'erased', note: 'Morning lists shown to the customer.' },
  sanad_summaries: { rule: 'erased', note: 'Evening summaries.' },
  sanad_digest_builds: { rule: 'erased', note: 'Build leases of digests/summaries.' },
  sanad_bounce_reports: { rule: 'erased', note: '«الإيميل رجع» reports.' },
  sanad_status_links: { rule: 'erased', note: 'Status-page links.' },
  sanad_master_reminders: { rule: 'erased', note: 'One master-approval reminder per customer per Cairo day.' },
  sanad_master_reminder_versions: { rule: 'erased', note: 'Master-approval reminder count per master hash (max 3).' },
  sanad_digest_delay_notices: { rule: 'erased', note: 'One translation-delay notice per stalled digest (DECISIONS #85): conversation/subject/digest ids and times only; the message body is fixed copy, never stored.' },
  sanad_status_link_heads: { rule: 'erased', note: 'Current status link per customer.' },
  sanad_outbox: { rule: 'erased', note: 'WhatsApp messages Sanad sent or queued (text).' },
  sanad_outbox_acks: { rule: 'erased', note: 'Delivery acks of those messages.' },
  sanad_gateway_work: { rule: 'erased', note: 'Inbound work items (opaque ids, media pointers).' },
  sanad_waitlist: { rule: 'erased', note: 'Seat waitlist entry.' },
  sanad_handoffs: { rule: 'scrubbed', scrubbed: ['noteAr', 'receipt', 'findingAr'], note: 'Hand-offs to the team; the note text and what a receipt said (sum, payer) are emptied.' },
  // Gmail: the token is revoked at Google and deleted at the request (#71); the purge retries a failure.
  sanad_oauth_tokens: { rule: 'scrubbed', scrubbed: ['sealed', 'email'], note: 'Encrypted refresh token; revoked at Google, ciphertext and address removed, status kept. Daily grant-health day/generation flags and reconnect-notice claim ids contain only operational proof.' },
  sanad_oauth_retired: { rule: 'erased', note: 'Grants queued for revocation; deleted once revoked.' },
  sanad_oauth_links: { rule: 'config', note: 'Connect links; deleted a day after expiry (cleanupOAuthArtifacts).' },
  sanad_oauth_link_heads: { rule: 'config', note: 'Current connect link per owner (link id only).' },
  sanad_oauth_states: { rule: 'config', note: 'OAuth states; deleted a day after expiry.' },
  sanad_oauth_events: { rule: 'proof', note: 'connected/disconnected/revoked events with the email DOMAIN only.' },
  sanad_oauth_smoke_days: { rule: 'config', note: 'Staff smoke-send day counters.' },
  sanad_oauth_reviewer_sessions: { rule: 'config', note: 'Random 24-hour reviewer sessions; deleted on expiry by daily purge. Key rotation/disable invalidates access immediately.' },
  sanad_oauth_reviewer_days: { rule: 'config', note: 'Reviewer-only per-session/global Cairo-day attempt counters; deleted after two days by daily purge.' },
  // ── Kept on purpose: proofs (ids, enums, hashes) ──────────────────────────────────────────────────────
  sanad_consents: { rule: 'proof', note: 'Consent records (notice version, time, the ≤40-char reply). Required by PDPL/brief G15.' },
  sanad_funnel_events: { rule: 'proof', note: 'Funnel step events (names, times, ids) for O7.' },
  sanad_previews: { rule: 'proof', note: 'One free preview per number: keyed-hash number claims.' },
  sanad_gateway_aliases: { rule: 'proof', note: 'Keyed-hash chat aliases from the go-live inventory.' },
  sanad_dry_sends: { rule: 'proof', note: 'Dry-run mail records: recipient domain + content hashes.' },
  sanad_mail_attempts: { rule: 'proof', note: 'One attempt per application: recipient domain, state, Gmail id.' },
  sanad_send_state: { rule: 'proof', note: 'Per-customer send pacing counters.' },
  sanad_outbox_daily: { rule: 'proof', note: 'Per-customer proactive-turn counters per day.' },
  sanad_alerts: { rule: 'proof', note: 'Staff alerts (daily_noack, daily_stalled, daily_alloc_pending): kind, day, optional conversation id, reason code, time, sent flag. No customer content.' },
  sanad_ops_alerts: { rule: 'config', note: 'Claim-once operational alert keys, SHA-256 document ids and timestamps only. No raw key, customer id or message body.' },
  sanad_source_health: { rule: 'config', note: 'One hashed approved-source key with at most eight Cairo-day yield counters; no customer data.' },
  sanad_customer_kills: { rule: 'proof', note: 'Per-customer kill switch: fixed reason enum, staff uid, times.' },
  sanad_review_log: { rule: 'proof', note: 'Who reviewed which application: ids, enums, content hash.' },
  sanad_file_access: { rule: 'proof', note: 'Private handoff file access: staff uid, file id, action, time and optional hashed conversation key only. Deleted after 30 days by runSanadPurge (up to 1,000 rows per run, deadline permitting).' },
  sanad_review_accesses: { rule: 'proof', note: 'Reviewer detail access: staff uid, application id, subject id, atMs only. Deleted after 30 days by runSanadPurge (up to 1,000 rows per run, deadline permitting).' },
  sanad_suppressed_inboxes: { rule: 'proof', note: 'Keyed employer inboxes, hashed reporting-customer keys, report counts, pending/confirmed/released state and staff decisions. No customer content.' },
  sanad_talent_shares: { rule: 'proof', note: 'Which people were sent to which company: company and job title typed by staff, conversation and subject ids, staff uid, time. No customer content; needed to answer «مين خد بياناتي؟».' },
  sanad_talent_optouts: { rule: 'proof', note: 'Taken out of the talent pool by staff, or by their own words in a chat that staff hold: conversation id, subject id, staff uid or «customer», time.' },
  // ── Business records ──────────────────────────────────────────────────────────────────────────────────
  sanad_talent_requests: { rule: 'record', note: 'A company asked for candidates on cveeez.net: the company contact it typed, the job, and conversation/subject ids of the cards. No customer content.' },
  sanad_subscriptions: { rule: 'record', note: 'Paid periods, plan, price, guarantee counters.' },
  sanad_activations: { rule: 'record', note: 'Activation sagas tied to the sale and the payment record.' },
  sanad_seats: { rule: 'record', note: 'Seat counters per track.' },
  sanad_subscription_ops: { rule: 'record', note: 'Replay guard for manual extensions: conv id, kind, days, staff uid, time. No customer content.' },
  sanad_allocations: { rule: 'record', note: 'Application log (brief G15): job, employer inbox, state, times. No CV or email text.' },
  sanad_alloc_vacancy: { rule: 'record', note: 'Cap ledger per vacancy.' },
  sanad_alloc_employer: { rule: 'record', note: 'Cap ledger per employer.' },
  sanad_alloc_inbox: { rule: 'record', note: 'Cap ledger per employer inbox.' },
  sanad_alloc_customer_day: { rule: 'record', note: 'Cap ledger per customer and day (counters).' },
  sanad_alloc_runs: { rule: 'config', note: 'Allocation run leases and summaries, including per-conversation refusal enum counters. No customer content; retained operational proof.' },
  sanad_master_reminder_runs: { rule: 'config', note: 'Daily master-reminder pass cursor (ids only).' },
  sanad_digest_runs: { rule: 'config', note: 'Daily digest/watchdog/Gmail-health leases, cursors and aggregate counts (opaque allocation or subscription cursor only; no customer content).' },
  sanad_budget: { rule: 'record', note: 'Provider spend ledger (amounts only).' },
  // ── Public job data ───────────────────────────────────────────────────────────────────────────────────
  sanad_postings: { rule: 'public', note: 'Job posts from public sources.' },
  sanad_vacancies: { rule: 'public', note: 'Vacancies built from postings.' },
  sanad_vacancy_rounds: { rule: 'public', note: 'Vacancy round pointers.' },
  sanad_employers: { rule: 'public', note: 'Canonical employers.' },
  sanad_employer_alias: { rule: 'public', note: 'Employer name aliases.' },
  sanad_job_briefs: { rule: 'public', note: 'Parsed job briefs.' },
  sanad_job_audits: { rule: 'public', note: 'Reviewer audit of automatic job decisions.' },
  sanad_searches: { rule: 'public', note: 'Cached job-search responses (role/city queries only, S10).' },
  sanad_telegram_cursors: { rule: 'public', note: 'Per-channel Telegram read position (last message id, recheck offset) and `ocr-<channel>` negative OCR verdicts (message id, image revision hash, time; pruned after 104 h); no customer data.' },
  // ── Config and operations ─────────────────────────────────────────────────────────────────────────────
  sanad_config: { rule: 'config', note: 'Switches and settings.' },
  sanad_config_audit: { rule: 'config', note: 'Who changed which setting (staff uids).' },
  sanad_gateway_sessions: { rule: 'config', note: 'Gateway number mode, inventory progress and durable outage/recovery state (session-keyed, no customer data).' },
};

/** Strings in code that look like collections but are ids or kinds (plan ids, outbox kinds, test docs). */
export const NOT_COLLECTIONS: readonly string[] = ['sanad_acc_30d', 'sanad_acc_30d_returning', 'sanad_eng_30d', 'sanad_eng_30d_founders', 'sanad_eng_90d',
  'sanad_eng_30d_returning', 'sanad_proactive', 'sanad_reply', 'sanad_stop',
  // API error codes and name prefixes.
  'sanad_off', 'sanad_protected', 'sanad_acc_', 'sanad_eng_', 'sanad_oauth',
  // Plan-id prefixes of the Dec 17, 2026 tracks (../tracks.ts).
  'sanad_sales_', 'sanad_cs_', 'sanad_tech_', 'sanad_mkt_', 'sanad_hr_', 'sanad_scm_',
  // And of the Dec 24 ones (#146).
  'sanad_sec_', 'sanad_drv_', 'sanad_hsp_', 'sanad_srv_', 'sanad_trd_',
  // Master clause origin (#108), stored inside sanad_cv_masters.
  'sanad_polished'];
