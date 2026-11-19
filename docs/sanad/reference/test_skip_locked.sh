#!/usr/bin/env bash
# Two workers claim at the same time: the second must not block and must not get the same rows.
set -euo pipefail
PSQL="psql -h /tmp/pgv2 -p 5499 -U postgres -d cveeez_test -qAt -v ON_ERROR_STOP=1"

$PSQL <<'SQL'
update candidates set daily_apply_cap = 25 where id = '10000000-0000-0000-0000-00000000000b';
insert into jobs (id, fingerprint, market, title, description, posted_at)
select ('31000000-0000-0000-0000-00000000000' || g)::uuid, encode(sha256(('conc-' || g)::bytea), 'hex'), 'EG', 'Job ' || g, 'jd', now()
from generate_series(1, 6) g;
insert into job_postings (id, job_id, source, source_job_id, source_url, channel, apply_target)
select ('41000000-0000-0000-0000-00000000000' || g)::uuid, ('31000000-0000-0000-0000-00000000000' || g)::uuid,
       'jsearch', 'c-' || g, 'https://x/c' || g, 'ATS_FORM', 'https://jobs.lever.co/x/' || g
from generate_series(1, 6) g;
insert into applications (candidate_id, job_id, job_posting_id, channel, status, scheduled_for)
select '10000000-0000-0000-0000-00000000000b', ('31000000-0000-0000-0000-00000000000' || g)::uuid,
       ('41000000-0000-0000-0000-00000000000' || g)::uuid, 'ATS_FORM', 'READY_TO_SUBMIT', now() - interval '1 minute'
from generate_series(1, 6) g;
SQL

# worker A claims everything and holds its transaction open for 3 s
( $PSQL -c "begin; select count(*) from claim_due_applications('A', 10); select pg_sleep(3); commit;" > /tmp/pgv2/a.out ) &
sleep 1
start=$(date +%s.%N)
b_count=$($PSQL -c "select count(*) from claim_due_applications('B', 10);")
elapsed=$(echo "$(date +%s.%N) - $start" | bc)
wait
a_count=$(head -1 /tmp/pgv2/a.out)
locked=$($PSQL -c "select count(*) from applications where locked_by = 'A' and status = 'SUBMITTING';")

echo "worker A claimed: $a_count | worker B claimed: $b_count in ${elapsed}s | rows owned by A: $locked"
if [[ "$a_count" == "6" && "$b_count" == "0" && "$locked" == "6" ]] && (( $(echo "$elapsed < 1.0" | bc) )); then
  echo "PASS: SKIP LOCKED — no double claim, no blocking"
else
  echo "FAIL"; exit 1
fi
