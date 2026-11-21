VERDICT: needs-changes
READY TO RUN DAILY COLLECTION ON PRODUCTION: no — reconciliation can attach client vacancies to their recruiting agency, and report clustering can hide genuinely new recruitment rounds.

## Unresolved

- **P3 [minor]** — [verify.ts:248](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/verify.ts:248): Imperative applicant-payment instructions such as “Pay EGP 300 before your interview” now escape detection.
- **P14 [minor]** — [collect.ts:88](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/collect.ts:88): Batch checks do not bound an in-flight Firestore transaction or its retries.
- **G5** — [places.ts:103](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/places.ts:103): A Cairo location label can still turn a Saudi experience requirement into conflicting workplace evidence; see R3.
- **G9 [minor; later allocation]** — [store.ts:176](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/store.ts:176): Report folding leaves postings, vacancies and round pointers under absorbed employer IDs.
- **Q1 [minor]** — [verify.ts:249](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/verify.ts:249): Passive Arabic salary descriptions still trigger `fee_request`.
- **Q2** — [store.ts:135](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/store.ts:135): Domain reconciliation can falsely identify an agency’s client as the agency; legacy split identities can also lose their reconciliation link.

## New findings

### R1 [major] A recruiter’s mailbox identifies its client as the recruiter

**Where**: [store.ts:135](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/store.ts:135).

**Input / sequence**: JSearch records RecruitCo’s own Accountant vacancy in Cairo, with website `recruitco.test`. Twelve days later, Telegram advertises a fresh Accountant vacancy for Beta in Cairo, accepting applications at `clients@recruitco.test`. Telegram normalization supplies no employer name or website.

**Wrong result**: `d:recruitco.test` selects RecruitCo as Beta’s employer. Matching role, place and seniority attach Beta’s vacancy to RecruitCo’s existing round. Beta inherits the twelve-day-old date and disappears from fresh supply. Mailbox ownership establishes the recipient’s identity, not the hiring company’s identity.

**Fix**: Require independent employer or vacancy evidence before reconciling application-domain groups with website-domain employers. Preserve uncertainty for agency/client postings.

### R2 [major] Report clustering recombines established separate rounds

**Where**: [report.ts:94](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/report.ts:94).

**Input / sequence**: Posting A opens round 1 on day 0. After silence, fresh posting B opens round 2 on day 31. A resurfaces on day 32 and correctly remains in round 1.

**Wrong result**: Both vacancy records enter the report window. A’s refreshed `lastSeenMs` makes its interval overlap B’s, so clustering combines them and retains day 0 as the earliest date. B’s fresh supply becomes zero despite the correctly maintained round pointer.

**Fix**: Preserve established round identities. Deduplicate absorbed-employer records using explicit equivalence evidence rather than overlapping publication-to-last-sighting spans.

### R3 [major] An Egyptian location label overrides foreign-experience context

**Where**: [places.ts:103](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/places.ts:103).

**Input / sequence**: `Location: Cairo, experience in Saudi Arabia preferred.`

**Wrong result**: Commas do not split clauses. `location` sets `workplace=true` for the entire clause, disabling the experience exclusion for Saudi Arabia. The result becomes `conflict: true`, removing a legitimate Cairo vacancy from supply. Previously, the nearby `experience` word excluded Saudi Arabia.

**Fix**: Associate workplace wording with the particular place it describes; do not apply one clause-wide workplace flag to every geographic mention.

### R4 [minor] Payment narrowing retains both false negatives and salary false positives

**Where**: [verify.ts:248](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/verify.ts:248).

**Input / sequence**: An otherwise eligible posting says `Pay EGP 300 before your interview. Send your CV to careers@acme.com.` Alternatively, a salary description says `يتم دفع 15000 جنيه كراتب شهري`.

**Wrong result**: The first lacks `fee_request` and can receive `email_auto`; the second receives `fee_request` and is dropped. These stored B6 decisions require correction before allocation or sending.

**Fix**: Recognize imperative applicant-payment obligations while excluding passive employer salary payments.

### R5 [minor] The deadline remains soft during database operations

**Where**: [collect.ts:88](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/collect.ts:88).

**Input / sequence**: A posting starts with eleven seconds remaining; a Firestore read or transaction retry then takes two minutes.

**Wrong result**: No deadline check runs during that operation. Collection exceeds both its remaining run budget and potentially the route limit.

**Fix**: Bound database operations and retries by the remaining runtime, including checks inside retried transaction callbacks.

### R6 [minor] Legacy application aliases can be repointed without recording absorption

**Where**: [store.ts:175](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/store.ts:175).

**Input / sequence**: Existing data has `a:acme.test → T` and `d:acme.test → W`, with multiple postings under T. A Telegram posting is revisited first.

**Wrong result**: Resolution selects W and overwrites the application alias, but never records `T.mergedInto = W`. Unrevisited vacancies under T remain separately counted, and subsequent website reconciliation can no longer discover T through that alias.

**Fix**: Once equivalence is established, record the absorbed employer’s redirect atomically before repointing its alias.

### R7 [minor] Employer folding does not consolidate allocation identities

**Where**: [store.ts:176](/D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/store.ts:176).

**Input / sequence**: A provisional named employer is absorbed into a website employer after both already have vacancy records.

**Wrong result**: The report follows `mergedInto`, but stored postings, vacancies and round pointers retain separate employer identities. Future allocation cannot safely use those IDs directly for caps or deduplication.

**Fix**: Consolidate those references, or make allocation consistently resolve employer redirects and reconcile vacancy identities before reserving slots.