-- Test harness for cveeez_schema_v2.sql on vanilla PostgreSQL.
-- Stubs Supabase's auth schema, loads the schema, then asserts behaviour.
\set ON_ERROR_STOP on

create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create role authenticated nologin;

\i /home/claude/cveeez_schema_v2.sql

grant usage on schema public, auth to authenticated;
grant select on all tables in schema public to authenticated;
grant execute on function auth.uid() to authenticated;

-- ---------- fixtures ----------
insert into auth.users values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b');

insert into candidates (id, user_id, full_name, phone_e164, residence_country, work_authorized_in, daily_apply_cap)
values ('10000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000a', 'Ahmed Ali', '+201000000001', 'EG', '{EG}', 1),
       ('10000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-00000000000b', 'Mona Hassan', '+201000000002', 'EG', '{EG,SA}', 10);

insert into consents (candidate_id, terms_version, terms_sha256, allowed_channels, allowed_markets, cross_border_ack)
values ('10000000-0000-0000-0000-00000000000a', 'v1', repeat('a', 64), '{ATS_FORM,HR_EMAIL}', '{EG}', true),
       ('10000000-0000-0000-0000-00000000000b', 'v1', repeat('b', 64), '{ATS_FORM}', '{EG,SA}', true);

insert into roles (canonical_en, canonical_ar) values ('Accountant', 'محاسب');

insert into employers (id, market, normalized_name, display_name)
values ('20000000-0000-0000-0000-000000000001', 'EG', 'almarai', 'Almarai');

insert into jobs (id, fingerprint, employer_id, market, city, title, description, posted_at)
values ('30000000-0000-0000-0000-000000000001', repeat('1', 64), '20000000-0000-0000-0000-000000000001', 'EG', 'cairo', 'Accountant', 'jd', now()),
       ('30000000-0000-0000-0000-000000000002', repeat('2', 64), '20000000-0000-0000-0000-000000000001', 'EG', 'giza',  'Senior Accountant', 'jd', now());

insert into job_postings (id, job_id, source, source_job_id, source_url, channel, apply_target, ats_vendor)
values ('40000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', 'jsearch', 'js-1', 'https://x/1', 'ATS_FORM', 'https://boards.greenhouse.io/x/jobs/1', 'greenhouse'),
       ('40000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-000000000002', 'jsearch', 'js-2', 'https://x/2', 'ATS_FORM', 'https://boards.greenhouse.io/x/jobs/2', 'greenhouse');

insert into applications (id, candidate_id, job_id, job_posting_id, employer_id, channel)
values ('50000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-00000000000a', '30000000-0000-0000-0000-000000000001',
        '40000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 'ATS_FORM');

-- ---------- assertions ----------
do $$
declare n int; r record;
begin
  -- 1. legal path QUEUED -> READY_TO_SUBMIT -> (claim) SUBMITTING -> SUBMITTED
  update applications set status = 'READY_TO_SUBMIT', scheduled_for = now() - interval '1 minute'
   where id = '50000000-0000-0000-0000-000000000001';
  select count(*) into n from claim_due_applications('worker-1');
  assert n = 1, 'claim should lease 1 row';
  select * into r from applications where id = '50000000-0000-0000-0000-000000000001';
  assert r.status = 'SUBMITTING' and r.locked_by = 'worker-1' and r.attempts = 1, 'lease fields not set';
  update applications set status = 'SUBMITTED', submitted_at = now(), proof_kind = 'CONFIRMATION_PAGE', locked_until = null, locked_by = null
   where id = '50000000-0000-0000-0000-000000000001';
  select count(*) into n from application_events where application_id = '50000000-0000-0000-0000-000000000001';
  assert n = 4, format('expected 4 audit events, got %s', n);
  raise notice 'PASS 1: legal transitions + lease + audit log';

  -- 2. terminal state cannot go back
  begin
    update applications set status = 'QUEUED' where id = '50000000-0000-0000-0000-000000000001';
    raise exception 'FAIL 2: SUBMITTED -> QUEUED accepted';
  exception when check_violation then raise notice 'PASS 2: illegal transition rejected';
  end;

  -- 3. SUBMITTED without proof is impossible
  begin
    insert into applications (candidate_id, job_id, job_posting_id, channel, status)
    values ('10000000-0000-0000-0000-00000000000b', '30000000-0000-0000-0000-000000000001',
            '40000000-0000-0000-0000-000000000001', 'ATS_FORM', 'SUBMITTED');
    raise exception 'FAIL 3: SUBMITTED without proof accepted';
  exception when check_violation then raise notice 'PASS 3: proof required for SUBMITTED';
  end;

  -- 4. employer cooldown: second Almarai job for the same candidate within 30 days
  begin
    insert into applications (candidate_id, job_id, job_posting_id, employer_id, channel)
    values ('10000000-0000-0000-0000-00000000000a', '30000000-0000-0000-0000-000000000002',
            '40000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001', 'ATS_FORM');
    raise exception 'FAIL 4: cooldown not enforced';
  exception when unique_violation then raise notice 'PASS 4: per-employer cooldown enforced';
  end;

  -- 5. daily cap: candidate A (cap 1) already submitted today -> nothing claimable
  delete from applications where candidate_id = '10000000-0000-0000-0000-00000000000a' and job_id = '30000000-0000-0000-0000-000000000002';
  update candidates set per_employer_cooldown_days = 7 where id = '10000000-0000-0000-0000-00000000000a';
  update employers set id = id;  -- no-op
  insert into employers (id, market, normalized_name, display_name)
  values ('20000000-0000-0000-0000-000000000002', 'EG', 'vodafone egypt', 'Vodafone Egypt');
  update jobs set employer_id = '20000000-0000-0000-0000-000000000002' where id = '30000000-0000-0000-0000-000000000002';
  insert into applications (id, candidate_id, job_id, job_posting_id, employer_id, channel, status, scheduled_for)
  values ('50000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-00000000000a', '30000000-0000-0000-0000-000000000002',
          '40000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000002', 'ATS_FORM', 'READY_TO_SUBMIT', now());
  select count(*) into n from claim_due_applications('worker-2');
  assert n = 0, 'daily cap ignored';
  raise notice 'PASS 5: daily cap respected by the claim';

  -- 6. revoked consent blocks the claim even under the cap
  update candidates set daily_apply_cap = 5 where id = '10000000-0000-0000-0000-00000000000a';
  begin  -- positive control: with consent intact the row IS claimable (rolled back)
    select count(*) into n from claim_due_applications('probe');
    assert n = 1, 'positive control: row should be claimable under a higher cap';
    raise exception 'rollback-probe';
  exception when raise_exception then
    if sqlerrm <> 'rollback-probe' then raise; end if;
  end;
  update consents set revoked_at = now() + interval '1 second' where candidate_id = '10000000-0000-0000-0000-00000000000a';
  select count(*) into n from claim_due_applications('worker-3');
  assert n = 0, 'revoked consent ignored';
  raise notice 'PASS 6: revoked consent stops submissions';

  -- 7. attestation questions can never carry an AI suggestion
  begin
    insert into pending_questions (candidate_id, question_key, kind, original_label, field_type, ai_suggestion, expires_at)
    values ('10000000-0000-0000-0000-00000000000a', 'licence.saudi_council_engineers', 'ATTESTATION',
            'Do you hold a Saudi Council of Engineers licence?', 'BOOLEAN', '{"value": true}', now() + interval '2 days');
    raise exception 'FAIL 7: AI-suggested attestation accepted';
  exception when check_violation then raise notice 'PASS 7: no AI pre-fill for attestations';
  end;

  -- 8. salary memory must be scoped to a market (EGP vs SAR)
  begin
    insert into knowledge_answers (candidate_id, question_key, kind, value, source, confirmed_at)
    values ('10000000-0000-0000-0000-00000000000a', 'salary.expected', 'PREFERENCE',
            '{"amount": 15000, "currency": "EGP", "period": "MONTHLY"}', 'WA_BUTTON', now());
    raise exception 'FAIL 8: unscoped salary accepted';
  exception when check_violation then raise notice 'PASS 8: salary answers are market-scoped';
  end;

  -- 9. one live answer per (question, market, role)
  insert into knowledge_answers (candidate_id, question_key, kind, scope_market, value, source, confirmed_at)
  values ('10000000-0000-0000-0000-00000000000a', 'salary.expected', 'PREFERENCE', 'EG',
          '{"amount": 15000, "currency": "EGP", "period": "MONTHLY"}', 'WA_BUTTON', now());
  insert into knowledge_answers (candidate_id, question_key, kind, scope_market, value, source, confirmed_at)
  values ('10000000-0000-0000-0000-00000000000a', 'salary.expected', 'PREFERENCE', 'SA',
          '{"amount": 6000, "currency": "SAR", "period": "MONTHLY"}', 'WA_VOICE', now());
  begin
    insert into knowledge_answers (candidate_id, question_key, kind, scope_market, value, source, confirmed_at)
    values ('10000000-0000-0000-0000-00000000000a', 'salary.expected', 'PREFERENCE', 'EG',
            '{"amount": 18000, "currency": "EGP", "period": "MONTHLY"}', 'WA_TEXT', now());
    raise exception 'FAIL 9: duplicate live answer accepted';
  exception when unique_violation then raise notice 'PASS 9: one live answer per scope (supersede, do not overwrite)';
  end;

  -- 10. only gmail.send may be stored
  begin
    insert into oauth_credentials (candidate_id, provider, scopes, refresh_token_enc, kms_key_id)
    values ('10000000-0000-0000-0000-00000000000a', 'google',
            '{https://www.googleapis.com/auth/gmail.readonly}', '\x00', 'k1');
    raise exception 'FAIL 10: restricted scope accepted';
  exception when check_violation then raise notice 'PASS 10: only gmail.send scope accepted';
  end;

  -- 11. HR e-mail postings need a valid address
  begin
    insert into job_postings (job_id, source, source_job_id, source_url, channel, apply_target)
    values ('30000000-0000-0000-0000-000000000001', 'tanqeeb', 't-9', 'https://x/9', 'HR_EMAIL', 'send cv on whatsapp');
    raise exception 'FAIL 11: invalid HR email accepted';
  exception when check_violation then raise notice 'PASS 11: HR_EMAIL target must be an e-mail';
  end;

  -- 12. salary without currency is rejected in targets
  begin
    insert into candidate_targets (candidate_id, role_id, market, min_salary)
    values ('10000000-0000-0000-0000-00000000000a', 1, 'SA', 8000);
    raise exception 'FAIL 12: salary without currency accepted';
  exception when check_violation then raise notice 'PASS 12: salary needs currency and period';
  end;
end $$;

-- 13. RLS: user B sees only their own applications
insert into applications (candidate_id, job_id, job_posting_id, channel)
values ('10000000-0000-0000-0000-00000000000b', '30000000-0000-0000-0000-000000000001',
        '40000000-0000-0000-0000-000000000001', 'ATS_FORM');
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
do $$
declare n_total int; n_foreign int; n_tokens int;
begin
  select count(*) into n_total from applications;
  select count(*) into n_foreign from applications where candidate_id <> '10000000-0000-0000-0000-00000000000b';
  select count(*) into n_tokens from oauth_credentials;
  assert n_total = 1 and n_foreign = 0, format('RLS leak: total %s foreign %s', n_total, n_foreign);
  assert n_tokens = 0, 'oauth_credentials visible to end users';
  raise notice 'PASS 13: RLS isolates candidates and hides credentials';
end $$;
reset role;

select 'ALL SCHEMA TESTS PASSED' as result;
