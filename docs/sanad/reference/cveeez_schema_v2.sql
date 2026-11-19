-- =====================================================================
-- CVeeez Auto-Apply — schema v2 (PostgreSQL 15+ / Supabase)
-- Replaces the 3-table draft in the master plan. Every change is
-- explained in the audit doc ("الـ Schema المعدّل").
-- Assumes Supabase's auth.users and auth.uid(); workers use the
-- service role (bypasses RLS), end users only read their own rows.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------- enums & domains ----------
create type apply_channel as enum ('HR_EMAIL', 'ATS_FORM', 'USER_DEVICE_ASSISTED');

create type application_status as enum (
  'MATCHED', 'QUEUED', 'AWAITING_USER_QA', 'AWAITING_USER_REVIEW',
  'READY_TO_SUBMIT', 'SUBMITTING', 'AWAITING_EMAIL_OTP',
  'SUBMITTED', 'SUBMIT_UNCONFIRMED',
  'FAILED_RETRYABLE', 'FAILED_PERMANENT',
  'SKIPPED_BY_USER', 'EXPIRED', 'CANCELLED'
);

-- FACT = verifiable (years of experience), PREFERENCE = changes over time
-- (expected salary), ATTESTATION = a legal/eligibility claim made under
-- the candidate's name (licence held, right to work, criminal record).
create type answer_kind as enum ('FACT', 'PREFERENCE', 'ATTESTATION');

create domain market_code   as char(2) check (value in ('EG', 'SA', 'AE', 'KW'));
create domain iso_country   as char(2) check (value ~ '^[A-Z]{2}$');
create domain currency_code as char(3) check (value in ('EGP', 'SAR', 'AED', 'KWD', 'USD'));

-- ---------- candidates ----------
create table candidates (
  id                         uuid primary key default gen_random_uuid(),
  user_id                    uuid not null unique references auth.users(id) on delete cascade,
  full_name                  text not null check (length(full_name) between 2 and 120),
  phone_e164                 text not null unique check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  residence_country          iso_country not null,
  -- where the person may legally work today; replaces storing nationality
  work_authorized_in         iso_country[] not null default '{}',
  tz                         text not null default 'Africa/Cairo',
  daily_apply_cap            smallint not null default 10 check (daily_apply_cap between 1 and 25),
  per_employer_cooldown_days smallint not null default 30 check (per_employer_cooldown_days between 7 and 180),
  paused_at                  timestamptz,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now()
);

create table cv_versions (
  id           uuid primary key default gen_random_uuid(),
  candidate_id uuid not null references candidates(id) on delete cascade,
  version      int  not null check (version > 0),
  lang         text not null check (lang in ('ar', 'en')),
  cv_json      jsonb not null,
  is_active    boolean not null default false,
  created_at   timestamptz not null default now(),
  unique (candidate_id, version, lang)
);
create unique index one_active_cv_per_lang on cv_versions (candidate_id, lang) where is_active;

create table roles (
  id           smallint generated always as identity primary key,
  canonical_en text not null unique,
  canonical_ar text not null,
  synonyms     text[] not null default '{}'
);

create table candidate_targets (
  candidate_id    uuid not null references candidates(id) on delete cascade,
  role_id         smallint not null references roles(id),
  market          market_code not null,
  city            text,
  min_salary      numeric(12, 2) check (min_salary > 0),
  salary_currency currency_code,
  salary_period   text check (salary_period in ('MONTHLY', 'ANNUAL')),
  primary key (candidate_id, role_id, market),
  -- a salary without its currency and period is meaningless across EGP/SAR/AED/KWD
  check ((min_salary is null) = (salary_currency is null)
         and (min_salary is null) = (salary_period is null))
);

-- versioned, revocable consent (Egypt PDPL / KSA PDPL)
create table consents (
  id               uuid primary key default gen_random_uuid(),
  candidate_id     uuid not null references candidates(id) on delete cascade,
  terms_version    text not null,
  terms_sha256     char(64) not null check (terms_sha256 ~ '^[0-9a-f]{64}$'),
  allowed_channels apply_channel[] not null check (cardinality(allowed_channels) > 0),
  allowed_markets  market_code[] not null check (cardinality(allowed_markets) > 0),
  cross_border_ack boolean not null,  -- explicit consent to processing outside Egypt (LLM APIs)
  granted_at       timestamptz not null default now(),
  revoked_at       timestamptz,
  ip               inet,
  user_agent       text,
  check (revoked_at is null or revoked_at > granted_at)
);
create unique index one_live_consent on consents (candidate_id) where revoked_at is null;

-- refresh tokens never live in plaintext, and only gmail.send is accepted
create table oauth_credentials (
  id                uuid primary key default gen_random_uuid(),
  candidate_id      uuid not null references candidates(id) on delete cascade,
  provider          text not null check (provider = 'google'),
  scopes            text[] not null check (cardinality(scopes) > 0
                      and scopes <@ array['https://www.googleapis.com/auth/gmail.send']),
  refresh_token_enc bytea not null,   -- envelope-encrypted by the app with a KMS key
  kms_key_id        text not null,
  created_at        timestamptz not null default now(),
  revoked_at        timestamptz
);
create unique index one_live_credential on oauth_credentials (candidate_id, provider) where revoked_at is null;

-- ---------- employers, jobs, postings ----------
create table employers (
  id              uuid primary key default gen_random_uuid(),
  market          market_code not null,
  normalized_name text not null,
  display_name    text not null,
  web_domain      text,
  is_agency       boolean not null default false,  -- recruiter posting for unnamed clients
  unique (market, normalized_name)
);

-- one row per real opening; many postings (sources) can point at it
create table jobs (
  id                        uuid primary key default gen_random_uuid(),
  fingerprint               char(64) not null unique,  -- see fingerprint.ts
  employer_id               uuid references employers(id),  -- NULL = confidential employer
  market                    market_code not null,
  city                      text,
  title                     text not null,
  role_id                   smallint references roles(id),
  seniority                 text,
  description               text not null,
  language                  text check (language in ('ar', 'en', 'mixed')),
  posted_at                 timestamptz,  -- from the source: the 14-day rule needs it
  first_seen_at             timestamptz not null default now(),
  last_seen_at              timestamptz not null default now(),
  closed_at                 timestamptz,
  salary_min                numeric(12, 2),
  salary_max                numeric(12, 2),
  salary_currency           currency_code,
  nationality_restricted_to iso_country[],  -- e.g. {SA} for Saudised roles
  requires_in_country       boolean,
  scam_score                real check (scam_score between 0 and 1),
  check (salary_max is null or salary_min is null or salary_max >= salary_min)
);
create index jobs_open_by_market on jobs (market, role_id, posted_at desc) where closed_at is null;

create table job_postings (
  id            uuid primary key default gen_random_uuid(),
  job_id        uuid not null references jobs(id) on delete cascade,
  source        text not null check (source in ('jsearch', 'tanqeeb', 'bayt', 'wuzzuf', 'linkedin',
                                                'naukrigulf', 'company_site', 'manual')),
  source_job_id text not null,
  source_url    text not null,
  channel       apply_channel not null,
  apply_target  text not null,  -- URL, or an e-mail address for HR_EMAIL
  ats_vendor    text check (ats_vendor in ('greenhouse', 'lever', 'workable', 'ashby', 'smartrecruiters',
                                           'jisr', 'zenats', 'workday', 'taleo', 'successfactors',
                                           'oracle', 'other')),
  fetched_at    timestamptz not null default now(),
  raw           jsonb,
  unique (source, source_job_id),
  check (channel <> 'HR_EMAIL' or apply_target ~* '^[^@[:space:]]+@[^@[:space:]]+\.[a-z]{2,}$')
);

create table form_schemas (
  id             uuid primary key default gen_random_uuid(),
  job_posting_id uuid not null references job_postings(id) on delete cascade,
  schema_sha256  char(64) not null,  -- re-scan before submit; a changed hash means re-check
  fields         jsonb not null,
  scanned_at     timestamptz not null default now(),
  unique (job_posting_id, schema_sha256)
);

create table match_results (
  candidate_id     uuid not null references candidates(id) on delete cascade,
  job_id           uuid not null references jobs(id) on delete cascade,
  prompt_version   text not null,
  model            text not null,
  score            smallint not null check (score between 0 and 100),
  hard_filter_fail text[] not null default '{}',  -- e.g. {nationality,in_country,language}
  rationale        jsonb,
  created_at       timestamptz not null default now(),
  primary key (candidate_id, job_id, prompt_version)
);

-- ---------- applications: state machine + audit log ----------
create table applications (
  id               uuid primary key default gen_random_uuid(),
  candidate_id     uuid not null references candidates(id) on delete cascade,
  job_id           uuid not null references jobs(id),
  job_posting_id   uuid not null references job_postings(id),
  employer_id      uuid references employers(id),  -- copied from jobs for the cooldown rule
  channel          apply_channel not null,
  status           application_status not null default 'QUEUED',
  cv_version_id    uuid references cv_versions(id),
  tailored_cv_path text,
  cover_letter     text,
  answers_snapshot jsonb,  -- exactly what was submitted, for disputes
  scheduled_for    timestamptz,
  attempts         smallint not null default 0,
  max_attempts     smallint not null default 3 check (max_attempts between 1 and 5),
  locked_by        text,
  locked_until     timestamptz,
  last_error       text,
  idempotency_key  uuid not null default gen_random_uuid() unique,
  submitted_at     timestamptz,
  proof_kind       text check (proof_kind in ('CONFIRMATION_PAGE', 'EMAIL_RECEIPT', 'SENT_MESSAGE', 'USER_CONFIRMED')),
  proof_path       text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (candidate_id, job_id),
  check (attempts <= max_attempts),
  check (status <> 'READY_TO_SUBMIT' or scheduled_for is not null),
  check (status <> 'SUBMITTED' or (submitted_at is not null and proof_kind is not null)),
  check (status <> 'SUBMITTING' or locked_until is not null),
  check (status in ('SUBMITTING', 'AWAITING_EMAIL_OTP') or locked_until is null)
);
create index applications_due on applications (scheduled_for) where status = 'READY_TO_SUBMIT';
create index applications_by_employer on applications (candidate_id, employer_id, created_at);

create table application_events (
  id             bigint generated always as identity primary key,
  application_id uuid not null references applications(id) on delete cascade,
  from_status    application_status,
  to_status      application_status not null,
  actor          text not null default coalesce(current_setting('app.actor', true), 'system'),
  detail         jsonb,
  created_at     timestamptz not null default now()
);

create function application_transition_allowed(f application_status, t application_status)
returns boolean language sql immutable as $$
  select case f
    when 'MATCHED'              then t in ('QUEUED', 'SKIPPED_BY_USER', 'EXPIRED', 'CANCELLED')
    when 'QUEUED'               then t in ('AWAITING_USER_QA', 'AWAITING_USER_REVIEW', 'READY_TO_SUBMIT',
                                           'EXPIRED', 'CANCELLED')
    when 'AWAITING_USER_QA'     then t in ('QUEUED', 'READY_TO_SUBMIT', 'SKIPPED_BY_USER', 'EXPIRED', 'CANCELLED')
    when 'AWAITING_USER_REVIEW' then t in ('READY_TO_SUBMIT', 'SKIPPED_BY_USER', 'EXPIRED', 'CANCELLED')
    when 'READY_TO_SUBMIT'      then t in ('SUBMITTING', 'EXPIRED', 'CANCELLED')
    when 'SUBMITTING'           then t in ('SUBMITTED', 'SUBMIT_UNCONFIRMED', 'AWAITING_EMAIL_OTP',
                                           'AWAITING_USER_QA', 'FAILED_RETRYABLE', 'FAILED_PERMANENT')
    when 'AWAITING_EMAIL_OTP'   then t in ('SUBMITTING', 'SUBMITTED', 'FAILED_RETRYABLE', 'FAILED_PERMANENT')
    when 'SUBMIT_UNCONFIRMED'   then t in ('SUBMITTED', 'FAILED_PERMANENT')
    when 'FAILED_RETRYABLE'     then t in ('READY_TO_SUBMIT', 'FAILED_PERMANENT', 'CANCELLED')
    else false  -- SUBMITTED, FAILED_PERMANENT, SKIPPED_BY_USER, EXPIRED, CANCELLED are terminal
  end
$$;

create function applications_before_update() returns trigger language plpgsql as $$
begin
  if new.status is distinct from old.status
     and not application_transition_allowed(old.status, new.status) then
    raise exception 'illegal application transition % -> %', old.status, new.status
      using errcode = 'check_violation';
  end if;
  new.updated_at := now();
  return new;
end $$;

create trigger applications_before_update before update on applications
for each row execute function applications_before_update();

create function applications_log_event() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    insert into application_events (application_id, from_status, to_status)
    values (new.id, null, new.status);
  elsif new.status is distinct from old.status then
    insert into application_events (application_id, from_status, to_status)
    values (new.id, old.status, new.status);
  end if;
  return null;
end $$;

create trigger applications_log_event after insert or update of status on applications
for each row execute function applications_log_event();

-- one live application per candidate per employer inside the cooldown window
create function applications_employer_cooldown() returns trigger language plpgsql as $$
declare
  v_days smallint;
begin
  if new.employer_id is null then
    return new;  -- confidential employer: job-level fingerprint is the only guard
  end if;
  perform pg_advisory_xact_lock(hashtextextended(new.candidate_id::text || ':' || new.employer_id::text, 0));
  select per_employer_cooldown_days into v_days from candidates where id = new.candidate_id;
  if exists (
    select 1 from applications a
    where a.candidate_id = new.candidate_id
      and a.employer_id = new.employer_id
      and a.status not in ('SKIPPED_BY_USER', 'CANCELLED', 'EXPIRED', 'FAILED_PERMANENT')
      and a.created_at > now() - make_interval(days => v_days)
  ) then
    raise exception 'employer cooldown: already applied to this employer within % days', v_days
      using errcode = 'unique_violation';
  end if;
  return new;
end $$;

create trigger applications_employer_cooldown before insert on applications
for each row execute function applications_employer_cooldown();

-- workers lease due rows; Postgres is the queue (no Redis needed at MVP scale)
create function claim_due_applications(p_worker text, p_limit int default 5,
                                       p_lease interval default '5 minutes')
returns setof applications language plpgsql as $$
begin
  return query
  with due as (
    select a.id
    from applications a
    join candidates c on c.id = a.candidate_id
    where a.status = 'READY_TO_SUBMIT'
      and a.scheduled_for <= now()
      and a.attempts < a.max_attempts
      and c.paused_at is null
      and exists (select 1 from consents k
                  where k.candidate_id = a.candidate_id
                    and k.revoked_at is null
                    and a.channel = any (k.allowed_channels))
      and (select count(*) from applications s
           where s.candidate_id = a.candidate_id
             and s.status in ('SUBMITTING', 'AWAITING_EMAIL_OTP', 'SUBMITTED', 'SUBMIT_UNCONFIRMED')
             and coalesce(s.submitted_at, s.updated_at)
                 >= (date_trunc('day', now() at time zone c.tz) at time zone c.tz)
          ) < c.daily_apply_cap
    order by a.scheduled_for
    limit p_limit
    for update of a skip locked
  )
  update applications a
     set status       = 'SUBMITTING',
         locked_by    = p_worker,
         locked_until = now() + p_lease,
         attempts     = a.attempts + 1
    from due
   where a.id = due.id
  returning a.*;
end $$;

-- ---------- candidate memory and WhatsApp questions ----------
create table knowledge_answers (
  id            uuid primary key default gen_random_uuid(),
  candidate_id  uuid not null references candidates(id) on delete cascade,
  question_key  text not null check (question_key ~ '^[a-z0-9_.]+$'),  -- e.g. salary.expected
  kind          answer_kind not null,
  scope_market  market_code,  -- NULL = valid in every market
  scope_role_id smallint references roles(id),
  value         jsonb not null,  -- typed: {"amount":15000,"currency":"SAR","period":"MONTHLY"}
  text_en       text,
  text_ar       text,
  source        text not null check (source in ('PROFILE', 'WA_BUTTON', 'WA_TEXT', 'WA_VOICE', 'APP')),
  confirmed_at  timestamptz not null,  -- reused only after the user approved the final wording
  valid_until   timestamptz,
  superseded_at timestamptz,
  created_at    timestamptz not null default now(),
  check (kind <> 'ATTESTATION' or valid_until is not null),
  check (question_key not like 'salary.%' or scope_market is not null)
);
create unique index one_live_answer on knowledge_answers
  (candidate_id, question_key, coalesce(scope_market, '--'), coalesce(scope_role_id, 0))
  where superseded_at is null;

create table pending_questions (
  id             uuid primary key default gen_random_uuid(),
  candidate_id   uuid not null references candidates(id) on delete cascade,
  application_id uuid references applications(id) on delete cascade,
  question_key   text not null,
  kind           answer_kind not null,
  original_label text not null,  -- the form's exact wording, shown to the user
  field_type     text not null check (field_type in ('TEXT', 'SELECT', 'MULTISELECT', 'BOOLEAN',
                                                      'NUMBER', 'DATE', 'FILE')),
  options        jsonb,
  ai_suggestion  jsonb,
  wa_message_id  text unique,  -- WhatsApp reply context.id maps back to this row
  status         text not null default 'OPEN' check (status in ('OPEN', 'ANSWERED', 'EXPIRED', 'SKIPPED')),
  expires_at     timestamptz not null,
  answered_at    timestamptz,
  answer_id      uuid references knowledge_answers(id),
  created_at     timestamptz not null default now(),
  check (kind <> 'ATTESTATION' or ai_suggestion is null),  -- never pre-fill a legal claim
  check (status <> 'ANSWERED' or (answered_at is not null and answer_id is not null))
);

-- short-lived e-mail codes; the code itself is encrypted and wiped after use
create table inbound_codes (
  id                  uuid primary key default gen_random_uuid(),
  candidate_id        uuid not null references candidates(id) on delete cascade,
  application_id      uuid references applications(id) on delete set null,
  provider_message_id text not null unique,
  sender_domain       text not null,
  code_enc            bytea,
  received_at         timestamptz not null default now(),
  expires_at          timestamptz not null default now() + interval '10 minutes',
  consumed_at         timestamptz
);

-- every outbound WhatsApp message with its real unit cost, per market
create table wa_outbound (
  id               bigint generated always as identity primary key,
  candidate_id     uuid not null references candidates(id) on delete cascade,
  wa_message_id    text unique,
  category         text not null check (category in ('SERVICE', 'UTILITY', 'MARKETING', 'AUTHENTICATION')),
  template_name    text,
  recipient_market iso_country not null,
  unit_cost_usd    numeric(8, 5),
  sent_at          timestamptz not null default now(),
  delivery_status  text
);

-- ---------- row level security (end users read only their own rows) ----------
alter table candidates        enable row level security;
alter table cv_versions       enable row level security;
alter table candidate_targets enable row level security;
alter table consents          enable row level security;
alter table applications      enable row level security;
alter table knowledge_answers enable row level security;
alter table pending_questions enable row level security;
alter table oauth_credentials enable row level security;  -- no policy: service role only
alter table inbound_codes     enable row level security;  -- no policy: service role only
alter table wa_outbound       enable row level security;  -- no policy: service role only

create policy own_profile on candidates for select using (user_id = auth.uid());
create policy own_cvs on cv_versions for select
  using (candidate_id in (select id from candidates where user_id = auth.uid()));
create policy own_targets on candidate_targets for select
  using (candidate_id in (select id from candidates where user_id = auth.uid()));
create policy own_consents on consents for select
  using (candidate_id in (select id from candidates where user_id = auth.uid()));
create policy own_applications on applications for select
  using (candidate_id in (select id from candidates where user_id = auth.uid()));
create policy own_answers on knowledge_answers for select
  using (candidate_id in (select id from candidates where user_id = auth.uid()));
create policy own_questions on pending_questions for select
  using (candidate_id in (select id from candidates where user_id = auth.uid()));
