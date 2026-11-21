VERDICT: needs-changes
READY TO RUN DAILY COLLECTION ON PRODUCTION: no — report folding still hides genuine fresh rounds, and the changed location rules exclude valid Egyptian postings.

## Unresolved

- **R1 [minor]** — [normalize.ts:145](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/normalize.ts:145): `textKey` hashes only the first 4,000 normalized description characters. Inbox postings differing only after that prefix still merge and inherit the older vacancy date. Hash the complete normalized text.
- **R2 [major]** — [report.ts:102](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/report.ts:102): Unmatched absorbed records enter `units` and become folding targets for other rounds from the same employer. Example: round A starts and is published on day 0; B starts on day 31, published on day 30; A resurfaces on day 32. Absorb that employer through a different role, leaving no canonical record for A/B’s role. Their publication dates are exactly 30 days apart, so they merge and B loses its fresh supply. Restrict targets to actual canonical-employer records and preserve established separate rounds.
- **R3** — [places.ts:116](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/places.ts:116): The replacement introduces another foreign-experience false positive; see S1.

## New findings

### S1 [major] Generic “working” overrides explicit experience context

**Where**: [places.ts:96](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/places.ts:96), [places.ts:116](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/places.ts:116).

**Input / sequence**: Collect a Telegram posting: `Civil Engineer in Cairo; experience working on Saudi projects required. Send CV to jobs@acme.test.`

**Wrong result**: `working` overrides `experience`, making Saudi Arabia a workplace. `resolvePlace` returns `conflict: true`; storage marks the vacancy ambiguous and the report excludes it. Before this commit, the experience clause was excluded from foreign-workplace evidence and Cairo remained resolved.

**Fix**: Recognize workplace phrases that locate the job, rather than treating bare `work` or `working` as sufficient; preserve experience context for “experience working on … projects.”