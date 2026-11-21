VERDICT: needs-changes

## Round-1 status

- P1: **fixed** — any eligible member missing requirements keeps the aggregate unknown.
- P2: **fixed** — the reported PwC abbreviation case now matches.
- P3: **partly fixed** — `CMA certification or a CPA certification required` still produces two mandatory groups.
- P4: **fixed** — `Males only, Excel preferred` retains the gender restriction.
- P5: **partly fixed** — `Military service completed and experience not required` still returns `militaryRequired: false`.
- P6: **partly fixed** — `Male candidates required for a women's clothing store` still returns `gender: null`.
- P7: **partly fixed** — `Egyptian or Sudanese nationality required` restricts nationality to EG while adding a separate question; Sudanese candidates fail.
- P8: **fixed** — the reported district and Greater Cairo cases preserve their required scope.
- P9: **fixed** — preferred residency no longer prevents collecting later mandatory statements.
- P10: **partly fixed** — `Minimum 3 years experience. Minimum 5 years experience required.` returns minimum 3; reversing the statements returns 5. Test line 151 still asserts first-minimum behavior.
- P11: **partly fixed** — `Age 25–35 and 3 years experience` still returns null experience bounds.
- P12: **partly fixed** — allocation enforces the minimum, but `Maximum 5 years experience` still permits a seven-year candidate under the default policy.
- P13: **fixed** — aggregate seniority is derived deterministically from members.
- P14: **partly fixed** — `CMA certification is helpful but not required` still creates mandatory CMA.
- P15: **partly fixed** — a following `Required experience:` heading fails to end preferred scope; see N1.

## New findings

These results are statically traced. No files were edited, and no builds or tests were run.

### N1 [major] Field headings fail to end preferred scope

**Where:** [requirements-extract.ts:369](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:369)

**Input:**

```text
Preferred qualifications:
- CMA
Required experience:
- At least 5 years in accounting.
```

**Wrong result:** `minYears: null`, `maxYears: null`. The heading guard rejects `Required experience:` because it contains `experience`. Preferred scope consequently reaches the mandatory five-year bullet. The heading tests exercise generic labels such as `Requirements`, missing this case.

**Fix:** Recognize field headings and apply their required/preferred scope before rejecting clauses containing requirement vocabulary.

### N2 [major] Negation erases a neighboring mandatory certificate

**Where:** [requirements-extract.ts:86](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:86)

**Input:** `CMA required and CPA optional`

**Wrong result:** `certificates: []`, `preferredCertificates: []`. `optional` is three tokens after CMA’s end, so `negated()` suppresses CMA despite its explicit `required` cue. A candidate without CMA passes the certificate checks.

**Fix:** Bind negation to the qualification it modifies, accounting for conjunctions and explicit positive requirements.

### N3 [major] Company-history guard suppresses genuine candidate experience

**Where:** [requirements-extract.ts:321](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:321)

**Input:** `Minimum 3 years experience in an established company`

**Wrong result:** Both experience bounds are null. Finding `established` anywhere in the comma item rejects the candidate’s three-year requirement. The previous parser extracted minimum 3.

**Fix:** Associate history wording with the particular number describing company age, rather than rejecting every number in that item.

### N4 [major] Unanchored minimums turn working conditions into experience requirements

**Where:** [requirements-extract.ts:338](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:338)

**Input:** `Hybrid role: at least 3 days per week in the office.`

**Wrong result:** `minYears: 3`, `maxYears: null`. The new unanchored-minimum path accepts a bound without an experience anchor or year unit, inventing a hard experience requirement.

**Fix:** Require a year unit or an explicit experience context, and reject numbers attached to other units.

### N5 [major] Comma boundaries make preferred certificate alternatives mandatory

**Where:** [requirements-extract.ts:96](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:96)

**Input:** `CMA, CPA or ACCA preferred`

**Wrong result:**

```text
certificates: [{ anyOf: ['cma'] }]
preferredCertificates: ['cpa', 'acca']
```

The comma prevents the trailing preference from reaching CMA. Candidates without CMA fail despite every certificate being optional. Reordering the alternatives changes which certificate becomes mandatory.

**Fix:** Resolve cues over the connected certificate list before applying item boundaries to independent qualifications.

### N6 [major] Short-brand matching excludes unrelated employers

**Where:** [requirements.ts:36](D:/نهائي/cveeezDash-main/src/lib/sanad/match/requirements.ts:36)

**Input:** Profile `currentEmployer: 'WE'`; a vacancy at an unrelated company with `employer.nameKeys: ['we care medical']`.

**Wrong result:** Employer check returns `fail/current_employer`. The same collision with `excludedEmployers: ['WE']` returns `excluded_employer`. Every non-generic two-letter token now qualifies for containment matching.

**Fix:** Resolve short brands through confirmed aliases or verified branch forms.

### N7 [major] Common and/or variants become AND requirements

**Where:** [requirements-extract.ts:130](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:130)

**Input:** `CMA and / or CPA required`  
Also: `يشترط CMA و/أو CPA`

**Wrong result:** Two mandatory groups, `{anyOf:['cma']}` and `{anyOf:['cpa']}`. A candidate holding only CPA fails. The connector scanner finds an AND component and prioritizes it over the alternative.

**Fix:** Recognize compound and/or connectors, including spacing and Arabic variants, before classifying individual connectors.

### N8 [major] Mixed mapped and unmapped nationality alternatives become cumulative requirements

**Where:** [requirements-extract.ts:409](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:409)

**Input:** `Egyptian or Sudanese nationality required`; candidate nationality `SD`.

**Wrong result:** `nationalities: ['EG']` plus an `other` nationality question containing the complete alternative. The Sudanese candidate receives `nationality_mismatch`, even after confirming that question.

**Fix:** Preserve a mixed nationality alternative as one complete question until all alternatives can be represented, or map every nationality in the list.

### N9 [major] A following language field replaces a preceding nationality requirement

**Where:** [requirements-extract.ts:193](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:193)

**Input:** `Egyptian nationality, English required`

**Wrong result:** `nationalities: null`, with an `other` nationality question whose text is `nationality, english`. Because `English` passes the adjective heuristic, forward scanning wins over the preceding `Egyptian`. The previous parser retained EG.

**Fix:** Determine the label’s direction using adjacent punctuation and values before scanning a list; keep the following language qualification outside the nationality field.