You are reviewing a TypeScript change (Next.js 15 + Firebase Admin Firestore) plus one bash script for correctness: check that the code meets the specification below. Report only real defects you can point to in the inlined code, with file + exact code line, why it is wrong, and the concrete input or timing that triggers it. No style comments. If unsure, say "unsure" and why. Rank critical / major / minor. If you find nothing, say so.

## Specification (Sanad module, Phase K tasks K-T3 deletion and K-T4 metrics)

K-T3 (deletion):
1. When a customer writes «امسح بياناتي», access ends at once: the subject rotates, files are revoked, and now Gmail is revoked at the request too (best effort; the daily purge retries a failure). The reply tells the customer sent emails stay in their Gmail Sent folder.
2. The daily purge now also deletes the seat waitlist entry (on erasure only if it was created before the request).
3. `waha-media-prune.sh` runs hourly as root on the VPS: for the Sanad number only, delete WAHA-cached media files older than 24 hours directly in that session's folder. It must never touch other numbers, never recurse into other paths, never restart WAHA, and must never fail noisily under `set -euo pipefail`.
4. `data-inventory.ts` + a unit test: every `sanad_*` collection used in app code must be listed with a deletion rule.

K-T4 (metrics, admin page, counts only):
- O1: allocated jobs per subscriber per Cairo working day, last 5 working days, email and kit apart; denominator = subscribers whose paid period covers that day. Kill criterion: 5 working days in a row under 3 per subscriber.
- O2: share of subscribers ≥30 days from first activation with an interview reported; no report = unknown, shown apart.
- O3: share of subscribers whose first period ended that renewed.
- O4: per activation-week cohort, email sends consumed up to day 14 after activation; numerator = sends with a reported call or interview up to the cutoff; cohorts still open are not judged; <20 sends → owner review; ≥20 and <4% → kill criterion.
- Spend vs caps per API for the current billing period (LLM amounts are micro-USD), 50/80% flags; 99's shared daily counter by kind; review queue size and oldest; killed customers.
- Live and test scopes must never mix.

## What to check
- Any path where erasure leaves Gmail usable, or a purge deletes data of a fresh start after the request, or another customer's data.
- The bash script: wrong paths, unsafe deletes, errexit/pipefail traps, `find` semantics.
- Metric arithmetic: off-by-one days, Cairo vs UTC dates, cohort week grouping, cutoffs, scope mixing, division by zero, unbounded reads.
- Firestore queries that need a composite index not obviously available (equality-only multi-field queries are served by index merging).
