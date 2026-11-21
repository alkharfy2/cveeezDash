VERDICT: needs-changes
SAFE TO BUILD THE FUNNEL PREVIEW ON: no — Common post wording loses hard requirements, mixed legacy members bypass unknown blocking, and ingestion order can reverse rankings.

## Findings

For the H1 examples below, assume fresh, eligible jobs with unambiguous employer identity, matching roles and locations, and otherwise qualifying profiles.

### P1 [major] Mixing legacy and extracted members removes the unknown-data block

**Where:** [store.ts:201](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/store.ts:201)

**Input:** One eligible legacy member lacks `requirements`; its original post required males. A second eligible member has newly extracted, empty requirements. Both have `ambiguous: false`.

**Wrong result:** Aggregation silently omits the legacy member and returns non-null, empty requirements. H1 reports requirements known, and a female customer becomes allocation eligible. The legacy-member test covers only an entirely legacy vacancy.

**Fix:** Preserve extraction incompleteness whenever any eligible member lacks requirements. Block allocation until those members are refreshed or removed.

### P2 [major] Common employer abbreviations bypass exclusions

**Where:** [requirements.ts:23](D:/نهائي/cveeezDash-main/src/lib/sanad/match/requirements.ts:23)

**Input:** Profile `currentEmployer: 'PwC'`; job `employer.nameKeys: ['pwc egypt']`. The same example works with `excludedEmployers: ['PwC']`.

**Wrong result:** The three-character normalized abbreviation fails the four-character containment threshold. H1 returns `employer_ok` and permits allocation to the customer’s current or excluded employer.

**Fix:** Resolve confirmed employer aliases and branch names to canonical identity. Handle short brand abbreviations explicitly instead of treating every non-exact short name as unrelated.

### P3 [major] Certificate grouping changes AND into OR and OR into AND

**Where:** [requirements-extract.ts:110](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:110)

**Input:** `يشترط رخصة قيادة وسيارة خاصة`; customer holds a driving licence but has no car. Separately: `CMA certification or CPA certification required`; customer holds only CPA.

**Wrong result:** The first becomes one `anyOf` group, so the customer passes without a car. The second becomes two mandatory groups because `certification or` fails `LIST_GLUE`, so the qualified CPA holder fails. Test line 133 explicitly asserts the incorrect licence/car OR interpretation.

**Fix:** Parse conjunctions and alternatives separately, allowing certificate descriptors inside alternatives. Preserve AND between independently mandatory credentials.

### P4 [major] A nearby preference cancels a hard gender restriction

**Where:** [requirements-extract.ts:78](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:78)

**Input:** `Males only, Excel preferred`; female customer with Excel.

**Wrong result:** The nearest preference cue applies backward across the comma to both gender mentions. Extraction produces `gender: null`, and H1 passes the female customer.

**Fix:** Scope preference cues to their own qualification. A preference attached to Excel must not override `Males only`.

### P5 [major] An unrelated negation cancels mandatory military service

**Where:** [requirements-extract.ts:263](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:263)

**Input:** `Military service must be completed, experience not required`; male customer with `militaryStatus: 'postponed'`.

**Wrong result:** Any military negation anywhere in the clause suppresses the requirement. Here, `not required` concerns experience, but extraction sets `militaryRequired: false`; H1 passes.

**Fix:** Associate negation with the military statement it modifies, respecting qualification boundaries.

### P6 [major] Unrelated gender words erase an explicit restriction

**Where:** [requirements-extract.ts:259](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:259), [requirements-extract.ts:283](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:283)

**Input:** `Males only.\nWe sell women's clothing.`; female customer.

**Wrong result:** `women` enters `allGenders` even though the contextual guard correctly rejects it as a candidate requirement. Two accumulated genders then erase the explicit males-only requirement.

**Fix:** Only candidate-gender statements should affect whether both genders are accepted. Contextually rejected mentions must not cancel hard restrictions.

### P7 [major] Unmapped or comma-contaminated nationality requirements disappear

**Where:** [requirements-extract.ts:275](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:275)

**Input:** `Sudanese nationality required`; Egyptian customer. Another realistic case is `Nationality: Egyptian, age below 35`; Saudi customer.

**Wrong result:** The first maps to `other`, which intake discards. In the second, the nationality regex consumes `Egyptian, age`; the leftover `age` makes mapping return `other`, which is also discarded. Both leave `nationalities: null` and no blocking question. Tests for `Arab nationality` assert this loss.

**Fix:** Retain unmapped nationality wording in `other`, and stop nationality lists at subsequent field labels.

### P8 [major] Residency loses the geographic scope actually required

**Where:** [requirements-extract.ts:197](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:197), [requirements.ts:59](D:/نهائي/cveeezDash-main/src/lib/sanad/match/requirements.ts:59)

**Input:** `يشترط من سكان مدينة نصر فقط`; customer lives in Maadi, represented as Cairo/Greater Cairo. Conversely, `Residents of Greater Cairo`; customer lives in Giza.

**Wrong result:** Nasr City collapses to Cairo governorate, so the Maadi resident passes. Greater Cairo resolves to Cairo governorate plus its metro, and H1 prioritizes the governorate, so the qualifying Giza resident fails.

**Fix:** Preserve district and metro scope. When the profile cannot establish a district requirement, retain it as a blocking question instead of accepting the whole governorate.

### P9 [major] A preferred residency mention hides a later mandatory one

**Where:** [requirements-extract.ts:265](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:265)

**Input:** `Preferably living in Greater Cairo.\nResidents of Giza only.`; customer lives in Cairo governorate and accepts Greater Cairo jobs.

**Wrong result:** The preferred first mention sets `residencySeen` before being skipped. The mandatory second mention is never considered. Extraction returns no residency requirement, and H1 passes.

**Fix:** Do not latch the field on a preferred mention. Collect all mandatory residency statements and reconcile their scopes.

### P10 [major] The first experience statement hides later hard constraints

**Where:** [requirements-extract.ts:285](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:285)

**Input:** `Preferably 5 years experience.\nMinimum 3 years experience required.`; customer has zero experience.

**Wrong result:** The first extracted statement is preferred, so neither bound is stored; the mandatory minimum is ignored. Similarly, separate minimum and maximum statements retain only the first. Existing tests explicitly assert first-statement behavior.

**Fix:** Filter preferred statements before combining mandatory bounds. Preserve both minimum and maximum constraints, and flag incompatible statements.

### P11 [major] An age mention suppresses genuine experience in the same segment

**Where:** [requirements-extract.ts:212](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:212)

**Input:** `Age below 35 and at least 5 years experience`; customer is 30 with zero experience.

**Wrong result:** Finding `age` returns immediately from the entire segment. The explicit five-year requirement disappears, and H1 passes. Comma-separated tests do not cover this common conjunction form.

**Fix:** Reject age-associated numbers individually while continuing to extract numbers anchored to experience.

### P12 [major] H1 deliberately passes customers below mandatory experience minimums

**Where:** [requirements.ts:90](D:/نهائي/cveeezDash-main/src/lib/sanad/match/requirements.ts:90), [policy.ts:14](D:/نهائي/cveeezDash-main/src/lib/sanad/match/policy.ts:14)

**Input:** `Minimum 5 years experience required. No exceptions.`; customer has four years, the primary role, matching governorate, and all four listed skills.

**Wrong result:** H1 returns `pass` with `experience_near_min`. The score is 85, and allocation eligibility is true despite the explicit hard minimum. Maximum bounds similarly allow three additional years.

**Fix:** Enforce mandatory bounds in H1. Apply tolerance only to explicitly flexible wording or scoring preferences.

### P13 [major] Posting ingestion order reverses customer ranking

**Where:** [store.ts:323](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/store.ts:323), [score.ts:25](D:/نهائي/cveeezDash-main/src/lib/sanad/match/score.ts:25)

**Input:** Two eligible postings share employer, title `Accountant`, location and date. A says `Preferably 2 years experience. Excel.`; B says `Preferably 7 years experience. Excel.` Compare otherwise identical customers with two and eight years, both holding Excel.

**Wrong result:** The first non-unspecified seniority is retained permanently. A→B gives scores 96 and 76; B→A gives 76 and 96. Customer ranking reverses although the posting set is identical. Ranking-array shuffle tests cannot detect this.

**Fix:** Derive seniority deterministically from current eligible members, with an explicit rule for conflicting preferred bands.

### P14 [major] Explicitly waived certificates become mandatory

**Where:** [requirements-extract.ts:121](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:121)

**Input:** `CMA not required`; customer has no CMA and `certificatesComplete: true`.

**Wrong result:** `required` is treated as a hard cue without its negation. Extraction creates mandatory CMA, and H1 excludes the customer.

**Fix:** Apply local negation handling before creating certificate requirements.

### P15 [major] Preferred qualification headings become hard requirements across bullets

**Where:** [requirements-extract.ts:55](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:55), [requirements-extract.ts:121](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:121)

**Input:** `Preferred qualifications:\n• CMA`; customer has no CMA and a complete certificate profile.

**Wrong result:** Splitting discards the heading’s scope. The CMA bullet has no nearby preference cue, becomes mandatory, and excludes the customer. Tests at lines 148–150 explicitly assert this incorrect behavior for separated preference wording.

**Fix:** Carry qualification-section scope across its bullets until the next section, allowing explicit mandatory wording within a bullet to override it.