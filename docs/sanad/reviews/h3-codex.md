VERDICT: needs-changes

## Round-2 status

- N1: **Fixed** — typed required headings end preferred scope.
- N2: **Fixed** — `CMA required and CPA optional` retains mandatory CMA.
- N3: **Fixed** for the reported candidate-experience wording; company-history regression described in R3.
- N4: **Fixed** — unanchored minimums require a year unit.
- N5: **Fixed** — the trailing preference covers `CMA, CPA or ACCA`.
- N7: **Fixed** — spaced English and Arabic and/or connectors produce alternatives.
- N8: **Not fixed** — `Egyptian or Sudanese nationality required` still produces only `['EG']`, excluding SD. Removing the extra question does not preserve the alternative.
- N9: **Fixed** — the following English-language field no longer replaces EG.
- P3: **Fixed** — articles and certificate descriptors preserve the reported OR group.
- P5: **Fixed** — neighboring experience negation no longer removes military service.
- P6: **Fixed** — the women’s clothing-store wording retains mandatory male gender.
- P7: **Not fixed** — the Sudanese alternative remains excluded, as in N8.
- P10: **Fixed** — conjunctive mandatory minimums select the largest.
- P11: **Fixed** — the reported age-and-experience wording retains three years.
- P12: **Fixed** — allocation now enforces the stated maximum.
- P14: **Fixed** — the reported helpful certificate becomes preferred.
- P15: **Fixed** — the reported required-experience heading resets preferred scope.

## New findings

Results below are statically traced against the parent commit. No files were edited and no builds or tests were run.

### R1 [major] A local preference removes an explicitly required license

**Where:** [requirements-extract.ts:165](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:165), applied at line 174.

**Input:** `Required: driving license, own car preferred.`

**Wrong result:** `certificates: []`; both `driving_license` and `own_car` become preferred. Previously, the license remained mandatory. Resolving one cue for the entire run makes the trailing car preference override the explicit license requirement.

**Fix:** Preserve explicit cues on individual list items. Propagate a shared list cue only to items without their own conflicting cue.

### R2 [major] Conjunction boundaries break shared negation

**Where:** [requirements-extract.ts:101](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:101)

**Input:** `CMA or CPA not required`

**Wrong result:** `certificates: [{ anyOf: ['cma'] }]`, with no preferred certificates. The conjunction prevents the trailing negation from reaching CMA, while CPA is suppressed. Previously, neither certificate was required.

**Fix:** Distinguish joined qualifications sharing one negative predicate from independent statements such as `CMA required and CPA optional`. Apply the shared negation to the complete joined list.

### R3 [major] Company experience becomes mandatory candidate experience

**Where:** [requirements-extract.ts:345](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:345)

**Input:**

```text
An established construction company with 20 years of experience is hiring an accountant.
Minimum 3 years experience required.
```

**Wrong result:** `minYears: 20`, `maxYears: null`, instead of minimum 3. The phrase `of experience` marks the company’s twenty years as anchored, bypassing the history guard. The new maximum-of-minimums aggregation then selects 20. The parent commit discarded the company-history number and retained 3.

**Fix:** Determine whether the experience belongs to the employer or candidate. An experience anchor alone must not bypass company-history detection.

### R4 [major] Alternative experience routes are intersected as mandatory minimums

**Where:** [requirements-extract.ts:463](D:/نهائي/cveeezDash-main/src/lib/sanad/jobs/requirements-extract.ts:463)

**Input:**

```text
At least 2 years experience in an audit firm or 3 years experience in an accounting department.
```

**Wrong result:** `minYears: 3`, `maxYears: null`. A candidate satisfying the two-year audit route is rejected for allocation. The parent selected minimum 2; the new unconditional `Math.max` treats both alternatives as cumulative requirements.

**Fix:** Intersect bounds only across conjunctive requirements. Preserve alternative experience routes, or retain their conditions as a clarification when the schema cannot represent them.