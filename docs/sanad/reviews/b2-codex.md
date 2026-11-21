VERDICT: needs-changes
READY TO RUN DAILY COLLECTION ON PRODUCTION: no — employer duplication, incorrect eligibility decisions, and incomplete quota and deadline enforcement remain.

## Unresolved

- **P2** — [normalize.ts:73](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/normalize.ts:73): “Media enquiries: send requests to newsroom@acme.com” becomes positive application context because `send` overrides `enquiries`, permitting `email_auto`.
- **P3** — [verify.ts:248](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/verify.ts:248): Resolved wrongly: ordinary salary amounts now trigger `fee_request`; see Q1.
- **P6** — [store.ts:219](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/store.ts:219): Same-posting re-anchoring is fixed, but judgment still ignores the canonical vacancy’s older publication bound, allowing a fresh-looking repost to receive `email_auto`.
- **P7** — [store.ts:199](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/store.ts:199): Employer and alias mutations commit before fence validation; a rejected stale worker can still poison employer identity.
- **P9** — [ledger.ts:33](/D:/نهائي/cveeezDash-main/src/lib/sanad/budget/ledger.ts:33), [collect.ts:111](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/collect.ts:111): The incorrect billing anchor remains, and unavailable `/usage` data disables the provider guard instead of stopping collection.
- **P12** — [store.ts:278](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/store.ts:278): Sightings of an older round refresh the current round’s pointer, causing genuinely new recruitment to inherit expired dates; see Q3.
- **P14** — [collect.ts:148](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/collect.ts:148): Deadline checks occur only between batches; sequential MX lookups and posting transactions continue without checking or enforcing the remaining time.
- **G5** — [places.ts:104](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/places.ts:104): “Civil Engineer in Cairo; experience on large projects in Saudi Arabia” still loses Cairo because `experience` falls outside the four-token window.
- **G9** — [store.ts:141](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/store.ts:141): Repointing the name alias and recording `mergedInto` leaves existing postings and vacancies under the absorbed employer, so duplicate supply remains until those postings are individually revisited.

## New findings

### Q1 [major] Normal salary text drops legitimate vacancies

**Where**: [verify.ts:248](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/verify.ts:248).

**Input / sequence**: An otherwise eligible Accountant posting says: `We pay EGP 15000 per month. Send your CV to careers@acme.com.`

**Wrong result**: `pay egp` matches the new amount pattern, producing `fee_request` and disposition `drop`. Even `Competitive pay levels` matches because `le` has no trailing boundary.

**Fix**: Require applicant-payment context, distinguish employer salary payments and accounting duties, and match complete currency tokens.

### Q2 [major] Separate domain indexes permanently split cross-source employers

**Where**: [store.ts:82](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/store.ts:82), [store.ts:88](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/store.ts:88).

**Input / sequence**: Collect a fresh Telegram Civil Engineer vacancy in Cairo with `careers@acme.com`, without an employer name or website. Then collect its JSearch copy with employer Acme and website `https://acme.com`.

**Wrong result**: Telegram creates an employer through `a:acme.com`; JSearch creates another through `d:acme.com`. Neither path reconciles these indexes. The same vacancy becomes two eligible vacancies, inflating email supply and separating employer-based caps.

**Fix**: Reconcile application-domain and website-domain identities when sufficient evidence connects them, preserving conflict checks and keeping application domains separate from recruitment authority. Consolidate existing vacancy references.

### Q3 [major] Old-round refreshes prevent subsequent rounds from opening

**Where**: [store.ts:235](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/store.ts:235), [store.ts:278](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/store.ts:278).

**Input / sequence**: Posting A opens round 1 on day 0. New posting B opens round 2 on day 31. On day 60, JSearch resurfaces A’s original source ID. A remains in round 1, but its write updates the shared pointer’s `lastSeenMs` to day 60. New posting C arrives on day 62.

**Wrong result**: C joins round 2 because the pointer reports only two days of inactivity, although round 2 itself has had no sighting for 31 days. C inherits B’s expired publication date and disappears from fresh supply.

**Fix**: Read the round pointer on every update. Refresh its timestamp only when the posting belongs to the pointed-to round, and update timestamps monotonically.

### Q4 [major] Nearby experience wording hides an explicit foreign workplace

**Where**: [places.ts:101](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/places.ts:101), [places.ts:105](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/places.ts:105).

**Input / sequence**: A Telegram posting says: `Civil Engineer. Cairo head office. Experience required. Work in Riyadh. Send CV to jobs@acme.com.`

**Wrong result**: Punctuation is removed before context checking. Riyadh’s preceding four tokens become `experience required work in`, so Riyadh is ignored. The posting resolves to Cairo with `nonEgypt: false` and `conflict: false`, incorrectly contributing Egyptian engineering supply.

**Fix**: Preserve clause boundaries and recognise explicit workplace phrases before applying experience exclusions. An explicit foreign workplace must remain foreign or conflicting despite nearby experience wording.