VERDICT: needs-changes
READY TO RUN DAILY COLLECTION ON PRODUCTION: no — recipient selection, freshness persistence, vacancy aggregation, and budget accounting have concrete correctness failures.

## Findings

### P1 [major] De-obfuscation manufactures an email address from ordinary prose

**Where**: `src/lib/sanad/jobs/deobfuscate.ts:20`, `src/lib/sanad/jobs/deobfuscate.ts:34`

**Input / sequence**: A fresh Acme posting says: `Accountant wanted. Apply through our careers page. Visit us @ acme.com`. Its employer website and an apply option are on `acme.com`.

**Wrong result**: `SPACED_AT` changes `us @ acme.com` into `us@acme.com`. Recipient extraction then finds exactly one valid address, and B6 returns `email_auto`. The post contained a website reference, not that mailbox.

**Fix**: Require an explicit email/application context before joining spaced tokens. Treat website-style `Visit us @ …` and uncertain cases as having no email recipient.

### P2 [major] A sole email is accepted even when explicitly unrelated to applications

**Where**: `src/lib/sanad/jobs/recipient.ts:49`, `src/lib/sanad/jobs/checks.ts:137`

**Input / sequence**: A fresh posting with employer-domain corroboration says: `Applications through our careers page only. Media enquiries: press@acme.com.`

**Wrong result**: `press@acme.com` becomes the application recipient and receives `email_auto`. Even a model returning `applyEmail: null` does not prevent this fallback. Verbatim presence and domain ownership do not establish that this particular mailbox accepts applications.

**Fix**: Require positive application context for the selected address, and reject explicit non-application contexts. Preserve a null recipient when its purpose is uncertain.

### P3 [major] Explicit payments expressed as amounts bypass fee detection

**Where**: `src/lib/sanad/jobs/verify.ts:244`, `src/lib/sanad/jobs/verify.ts:245`, `src/lib/sanad/jobs/normalize.ts:57`

**Input / sequence**: An otherwise eligible posting says: `Candidates must pay EGP 300 before the interview. Send your CV to careers@acme.com.`

**Wrong result**: No money pattern matches: `pay` must be followed by one of the enumerated fee/deposit phrases, rather than a currency or amount. Collection therefore omits `fee_request` and can classify this fee post as `email_auto`.

**Fix**: Detect applicant payment obligations involving amounts/currencies and payment verbs, while distinguishing accounting duties. Cover equivalent Arabic payment instructions.

### P4 [major] B6 grants email eligibility without checking MX

**Where**: `src/lib/sanad/jobs/normalize.ts:119`, `src/lib/sanad/jobs/checks.ts:71`, `src/lib/sanad/jobs/collect.ts:117`

**Input / sequence**: A fresh corporate posting has one application address and matching website/apply-option domains, but its email domain returns no MX or null MX.

**Wrong result**: Collection never calls `checkMx`, and `JobCheckInput` carries no MX result. The posting receives `email_auto` despite failing the required deliverability check. The JSearch tests assert automatic eligibility for `.test` addresses without exercising MX.

**Fix**: Include a checked MX outcome in email eligibility. Unknown, failed, or negative checks must prevent automatic eligibility; repeat the check before dispatch.

### P5 [major] Relative-age parsing can turn a stale job into a four-hour-old job

**Where**: `src/lib/sanad/jobs/dates.ts:51`, `src/lib/sanad/jobs/dates.ts:53`

**Input / sequence**: Observe `3 days 2 hours ago` on Thursday, 2026-11-26 at 10:00 Cairo.

**Wrong result**: Unit matching finds `hours` before `days`, while number matching takes the first number, `3`. The publication interval becomes three to four hours ago. The actual 74-hour working age is stale, but the parsed age is fresh and can permit `email_auto`. Likewise, an unrecognised spelled-out quantity defaults to one.

**Fix**: Parse the complete label using an anchored grammar. Correctly handle compound durations or reject them; do not default an unknown quantity to one.

### P6 [major] Re-observation preserves the old date but re-anchors the eligibility decision

**Where**: `src/lib/sanad/jobs/collect.ts:117`, `src/lib/sanad/jobs/store.ts:132`, `src/lib/sanad/jobs/store.ts:139`

**Input / sequence**: First observe `2 days ago` on Sunday, November 22 at 10:00 Cairo. Its oldest bound is Thursday, November 19 at 10:00. Re-observe the same source ID with that unchanged label on Tuesday, November 24 at 10:00.

**Wrong result**: The stored oldest bound remains Thursday and is now 72 working hours old. However, the incoming judgment uses a newly anchored Saturday bound, giving 58 working hours, and overwrites the posting with `email_auto`. The existing no-reanchoring test checks only the timestamp, so it misses this inconsistency.

**Fix**: Compute eligibility from the preserved publication interval after reading the existing posting, including the canonical vacancy’s oldest bound.

### P7 [major] Search fencing does not protect posting or vacancy writes

**Where**: `src/lib/sanad/jobs/collect.ts:118`, `src/lib/sanad/jobs/store.ts:133`, `src/lib/sanad/jobs/store.ts:203`

**Input / sequence**: Worker A obtains fence 1, fetches a safe posting, then stalls. Its lease expires. Worker B obtains fence 2, stores an updated fee-bearing version as `drop`, and finishes. A resumes and upserts its older safe version.

**Wrong result**: A overwrites the posting’s flags and disposition with `email_auto`. Only A’s subsequent `finishSearch` is rejected. The upserts never validate the fence or reject an older observation. The lease test exercises only `finishSearch`, leaving this overwrite undetected.

**Fix**: Validate the active search fence in transactions that mutate collected data, and enforce posting-version/observation ordering.

### P8 [major] An inbox domain overrides a conflicting known employer

**Where**: `src/lib/sanad/jobs/store.ts:68`, `src/lib/sanad/jobs/store.ts:71`, `src/lib/sanad/jobs/store.ts:86`

**Input / sequence**: Resolve `alpha` with `alpha.example`, then `beta` with `beta.example`. Next resolve a posting named `beta` whose only domain evidence is `alpha.example`, such as an agency or third-party inbox retained in its description.

**Wrong result**: The domain hit selects Alpha. Because `employerId` is already set, the conflicting Beta name alias is never checked. Resolution returns Alpha with `ambiguous: false`, and Beta’s posting can merge into Alpha’s vacancy.

**Fix**: Detect disagreement between name and domain aliases even when a domain resolves successfully. Preserve ambiguity instead of attaching the conflicting name or merging the posting.

### P9 [major] The budget resets on a different day from the documented provider period

**Where**: `src/lib/sanad/budget/ledger.ts:33`, `src/lib/sanad/budget/ledger.ts:114`

**Input / sequence**: PLAN B2 records the next provider reset as December 20. Suppose the local ledger has 20 requests remaining on that date. Collection uses them on December 20; the local ledger then resets to 200 on December 21.

**Wrong result**: The ledger can authorise 220 requests within the provider period beginning December 20. Additionally, a fresh deployment starts at zero despite the documented 32 spike requests already consumed. The period tests encode the incorrect 21st-day boundary.

**Fix**: Align the ledger with the actual subscription period and initialise it with existing consumption before enabling collection.

### P10 [major] Withdrawn eligibility remains permanently attached to a vacancy

**Where**: `src/lib/sanad/jobs/store.ts:149`, `src/lib/sanad/jobs/store.ts:159`, `src/lib/sanad/jobs/report.ts:57`

**Input / sequence**: Store a fresh posting as `email_auto`. The same source posting is subsequently edited to request a registration fee and is upserted as `drop`.

**Wrong result**: The posting changes to `drop`, but the vacancy retains both `email_auto` and `drop` because dispositions are accumulated forever. `hasEmail` also remains true. The report continues counting it as fresh email supply even when no currently eligible posting remains.

**Fix**: Derive vacancy eligibility from current posting versions. Replace superseded contributions and recompute aggregate channels/dispositions rather than unioning historical decisions.

### P11 [major] Seat estimates count unusable jobs and ignore engineering’s email requirement

**Where**: `src/lib/sanad/jobs/report.ts:55`, `src/lib/sanad/jobs/report.ts:67`, `src/lib/sanad/jobs/report.ts:72`

**Input / sequence**: Supply contains nine distinct fresh engineering vacancies, all `kit`, with no email vacancies. Alternatively, the nine vacancies are all dropped fee posts with otherwise resolved identities.

**Wrong result**: Both cases produce three engineering seats because `fresh` ignores disposition and `seats` uses all fresh vacancies. The required engineering guarantee capacity is zero. Accounting’s guarantee calculation also counts a vacancy twice when its dispositions contain both email and kit.

**Fix**: Count eligible distinct vacancies, use the track’s qualifying channels for capacity, and count email-or-kit as a union of vacancy identities.

### P12 [major] Vacancy identity merges separate recruitment rounds forever

**Where**: `src/lib/sanad/jobs/store.ts:99`, `src/lib/sanad/jobs/store.ts:120`, `src/lib/sanad/jobs/store.ts:154`

**Input / sequence**: Acme advertises an accountant in Cairo in November. In January it advertises a genuinely new accountant vacancy with a new source ID.

**Wrong result**: Both use the same employer/role/governorate document ID. January’s vacancy inherits November’s oldest date and remains expired. Concurrent junior and senior vacancies also collapse into one record, with whichever seniority was stored first.

**Fix**: Distinguish independently evidenced requisitions and recruitment lifecycles while preserving dates for actual reposts. Employer/role/governorate should remain a cap backstop, not an eternal vacancy identity.

### P13 [major] Changing a posting’s identity leaves it counted in its old vacancy

**Where**: `src/lib/sanad/jobs/store.ts:128`, `src/lib/sanad/jobs/store.ts:142`, `src/lib/sanad/jobs/store.ts:156`

**Input / sequence**: Store a fresh posting located in Cairo. Re-observe the same source ID after its location is corrected to Giza.

**Wrong result**: The posting points to the new Giza vacancy, but its ID, date, and eligibility remain in the old Cairo vacancy. Both vacancies count as fresh supply until the old record ages out.

**Fix**: Read the previous vacancy reference and atomically detach the posting from it, recomputing or retiring the old vacancy when identity changes.

### P14 [major] A refresh can exceed both the route and runner time limits

**Where**: `src/lib/sanad/jobs/collect.ts:83`, `src/lib/sanad/jobs/collect.ts:110`, `src/lib/sanad/sources/jsearch.ts:79`, `deploy/vps/cron.sh:64`

**Input / sequence**: Each of the 20 sequential seed requests reaches its 45-second timeout.

**Wrong result**: Collection continues after every timeout, requiring approximately 900 seconds before Firestore work and Telegram. This exceeds the route’s declared 300 seconds and the runner’s 600-second limit. Client timeout does not cancel the collector’s independent requests, and later seed pairs or Telegram may never complete within the hosting window.

**Fix**: Enforce a shared run deadline, stop before starting work that cannot finish, propagate cancellation, and resume remaining pairs on a later bounded invocation.

### P15 [minor] Egyptian street names trigger the foreign-country veto

**Where**: `src/lib/sanad/jobs/places.ts:87`, `src/lib/sanad/jobs/places.ts:95`

**Input / sequence**: `Lebanon Square, Mohandessin, Giza`.

**Wrong result**: `Mohandessin` and `Giza` resolve correctly, but the standalone word `Lebanon` forces `nonEgypt: true` and clears both locations. This real Egyptian address is excluded from matching and supply.

**Fix**: Recognise street/square context and distinguish country evidence from names embedded in Egyptian addresses.