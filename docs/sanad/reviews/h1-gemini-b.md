VERDICT: needs-changes

## Findings

### C1 [critical] Residency requirement compares across governorate vs metro dimensions
- **Where**: `requirements.ts` in `evaluateRequirements`
- **Input**: Candidate with `city: { governorate: 'cairo', metro: 'greater_cairo' }`. Vacancy requiring `residency: { governorate: null, metro: 'greater_cairo', text: 'سكان القاهرة الكبرى' }`.
- **Wrong result**: `actual` evaluates to `cairo` (`profile.city.governorate` is checked first because `req.residency.governorate !== null` is false, but the code does `actual = req.residency.governorate !== null ? profile.city.governorate : profile.city.metro`). Wait:
  In code:
  ```ts
  const expected = req.residency.governorate ?? req.residency.metro;
  const actual = req.residency.governorate !== null ? profile.city.governorate : profile.city.metro;
  ```
  Now consider the converse case: Job requires specific governorate `residency: { governorate: 'giza', metro: null }`, but candidate profile only has metro known: `city: { governorate: null, metro: 'greater_cairo' }`. `actual` evaluates to `null` and asks for city again, which is acceptable.
  However, consider a job specifying residency within a metro area (e.g. `req.residency.governorate = 'giza'`, `req.residency.metro = 'greater_cairo'`) vs a candidate living in Giza (`city: { governorate: 'giza', metro: 'greater_cairo' }`). In `vocab.ts`, `ResidencyRequirementSchema` allows both `governorate` and `metro` to be present. If a post sets `req.residency.governorate = null, req.residency.metro = 'greater_cairo'`, candidate from Cairo (`city: { governorate: 'cairo', metro: 'greater_cairo' }`) has `actual = profile.city.metro` ('greater_cairo') and `expected = 'greater_cairo'`.
  BUT look at when `req.residency.governorate = 'cairo'` and candidate has `profile.city = { governorate: 'giza', metro: 'greater_cairo' }`:
  What if `req.residency` specifies both `governorate: 'cairo'` and `metro: 'greater_cairo'`? `expected` becomes `'cairo'`, `actual` becomes `profile.city.governorate`. If candidate is in Giza (same metro), is residency governorate-specific or metro-compatible?
  More severely: look at `places.ts` integration. When `req.residency.governorate !== null`, but the candidate has `profile.city.governorate === null` and `profile.city.metro === 'greater_cairo'`. `actual` is `null`, it returns `unknown`.
  Even more direct bug in residency matching:
  Consider a vacancy with `req.residency: { governorate: 'cairo', metro: null }`. Candidate with `profile.city: { governorate: null, metro: 'greater_cairo' }`. It returns `unknown` with question `ask('city')`. But profile `city` was already partially filled.
  Even worse, look at:
  ```ts
  const expected = req.residency.governorate ?? req.residency.metro;
  const actual = req.residency.governorate !== null ? profile.city.governorate : profile.city.metro;
  ```
  If `req.residency.governorate === null` and `req.residency.metro === 'greater_cairo'`, but candidate profile has `profile.city.metro === null` and `profile.city.governorate === 'cairo'`, `actual` is `profile.city.metro` which is `null`! The candidate lives in Cairo (which is inside Greater Cairo metro), yet `actual` is `null`, producing status `'unknown'` / asking question `city` instead of matching residency.
- **Fix**: Use `placeMatches` or metro-expansion hierarchy from `places.ts` so that governorates within the required metro pass, and metro matching checks governorate membership.

---

### C2 [critical] Flawed substring match in `employerMatches` causes false positives on common words
- **Where**: `requirements.ts` in `employerMatches`
- **Input**: Candidate works at an employer normalized to `"al noor contracting"`. Vacancy has employer nameKey `"al noor"`. Or candidate works at `"el ahly"` and employer is `"bank el ahly"`.
  Now test:
  ```ts
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.replace(/\s/g, '').length >= 4 && ` ${long} `.includes(` ${short} `);
  ```
  Consider `short = "group"`, `long = "al manara group"`: `short.replace(/\s/g, '').length >= 4` is true (5 >= 4). `" al manara group "`.includes(`" group "`) returns `true`!
  If candidate works at "Orascom Group", any company with "Group" in its name matches.
  Similarly, for words like "engineering", "contracting", "consulting", "holding", "trading" (e.g. "misr", "international") which exceed 3 non-space characters: any candidate having "consulting" in current employer will match every employer with "consulting" and fail the requirement check with `current_employer`!
- **Wrong result**: Candidate disqualified from valid jobs (or falsely flagged as `current_employer` / `excluded_employer`) simply because both names share a generic industry word like "group", "holding", "investments", or "contracting".
- **Fix**: Match against tokens excluding generic company stop-words, require high token overlap / Jaccard similarity, or rely on exact normalized key / canonical employer ID rather than generic substring inclusion.

---

### M1 [major] Question sorting crashes or produces non-deterministic order for multiple other/certificate questions
- **Where**: `requirements.ts` in `evaluateRequirements`
- **Input**: A job with two unmapped `other` requirements, e.g.:
  `req.other = [{ field: 'other', text: 'امتلاك لابتوب شخصي' }, { field: 'other', text: 'إجادة اللغة الفرنسية' }]`
- **Wrong result**:
  ```ts
  const questionOrder = (key: string): number => {
    const index = ['years', 'city', 'gender', 'military_status', 'nationality'].indexOf(key);
    return index >= 0 ? index : key.startsWith('certificate:') ? 5 : 6;
  };
  const questions = [...new Map(checks.flatMap((c) => c.question ? [[c.question.key, c.question] as const] : [])).values()]
    .sort((a, b) => questionOrder(a.key) - questionOrder(b.key));
  ```
  When two questions both have index 6 (both start with `req:`), `questionOrder(a.key) - questionOrder(b.key)` returns `0`. In V8 / JS engines or across operations, tied comparator without secondary key sorting preserves or alters order depending on insertion, but fails deterministic contract if questions arrive in varying order or if stability is required across runs.
- **Fix**: Add a secondary tie-breaker in `.sort((a, b) => (questionOrder(a.key) - questionOrder(b.key)) || a.key.localeCompare(b.key))`.

---

### M2 [major] Determinism violation in `rankProfilesForJob` when `score` is identical
- **Where**: `rank.ts` in `rankProfilesForJob`
- **Input**:
  Two profiles $P_1$ and $P_2$ being ranked for job $J$.
  Both profiles have the exact same score.
  `tieBreak` is computed as:
  ```ts
  tieBreak: createHash('sha256').update(`${job.vacancyId}|${profile.id}`).digest('hex')
  ```
  Then sorted:
  ```ts
  .sort((a, b) => b.score!.score - a.score!.score || compareText(a.tieBreak, b.tieBreak) || compareText(a.profileId, b.profileId))
  ```
  Wait! Notice `rankJobsForProfile`:
  ```ts
  return Number(b.freshness.fresh) - Number(a.freshness.fresh)
    || b.score!.score - a.score!.score
    || (a.job.earliestMs === b.job.earliestMs ? 0 : a.job.earliestMs === null ? 1
      : b.job.earliestMs === null ? -1 : b.job.earliestMs - a.job.earliestMs)
    || compareText(a.tieBreak, b.tieBreak) || compareText(a.vacancyId, b.vacancyId);
  ```
  In `rankJobsForProfile`, when comparing jobs, `earliestMs` is compared as:
  `b.job.earliestMs - a.job.earliestMs`. This places larger `earliestMs` (more recent) first.
  However, in `rankJobsForProfile` under `preview` mode:
  If a vacancy has `score === null`, but `previewEligible` checks `r.score !== null`, so `score` is non-null.
  Now look at `scoreMatch` in `score.ts`:
  ```ts
  const covered = [...listed].filter((id) => held.has(id)).length;
  const needed = Math.min(listed.size, 4);
  add('skills', Math.round(20 * Math.min(covered, needed) / needed), 20, 'skills_matched', { covered, listed: listed.size });
  ```
  When `listed.size === 0`, it assigns `12`.
  What if `needed === 0`? If `listed.size === 0`, handled by the `if` branch.
  Look at `rankJobsForProfile` vs `previewEligible`:
  ```ts
  if (ctx.mode === 'preview' && a.requirements.verdict !== b.requirements.verdict) {
    return a.requirements.verdict === 'pass' ? -1 : 1;
  }
  ```
  If `a.requirements.verdict === 'unknown'` and `b.requirements.verdict === 'fail'`, `a` is not `'pass'`, so it returns `1` (ranking `'fail'` above `'unknown'`)! But preview candidates with `'fail'` should be filtered out by `previewEligible`:
  ```ts
  export function previewEligible(r: MatchResult, policy: MatchPolicy): boolean {
    return ... && r.requirements.verdict !== 'fail' ...
  }
  ```
  So only `'pass'` and `'unknown'` reach here. If `a` is `'unknown'` and `b` is `'unknown'`, `a.requirements.verdict !== b.requirements.verdict` is false.
  What if `a` is `'unknown'` and `b` is `'pass'`? `a.requirements.verdict === 'pass'` is false, so returns `1` (puts `b` first). That works.
  BUT look at `rankJobsForProfile`:
  In `rankProfilesForJob`, why is `freshness` completely ignored? Freshness is job-specific, and all candidates are evaluated against the same job, so that's consistent.
  BUT look closely at `tieBreak` comparison:
  ```ts
  compareText(a.tieBreak, b.tieBreak)
  ```
  Since `tieBreak` is `sha256(vacancyId | profileId)`, `a.tieBreak === b.tieBreak` will only happen if `a.profileId === b.profileId` (as `vacancyId` is unique).
  Look at `job.ts`:
  ```ts
  ambiguousIdentity: data.ambiguousIdentity !== false,
  ```
  Notice: If `data.ambiguousIdentity` is `undefined` (old data without the field), `undefined !== false` evaluates to `true`!
  In `allocationEligible`:
  ```ts
  export function allocationEligible(r: MatchResult, policy: MatchPolicy): boolean {
    return r.requirements.verdict === 'pass' && !r.requirements.jobDataMissing && !r.job.ambiguousIdentity ...
  }
  ```
  Any existing vacancy in Firestore created before `ambiguousIdentity` was introduced will have `data.ambiguousIdentity === undefined`. It is parsed as `ambiguousIdentity: true`, which **completely blocks allocation** for all existing vacancies!
- **Wrong result**: Old stored vacancy data missing the new field `ambiguousIdentity` permanently blocks candidate allocation (`allocationEligible` is always false).
- **Fix**: Parse old/missing data safely: `ambiguousIdentity: data.ambiguousIdentity === true`.

---

### M3 [major] Zero years of experience misclassified in `reasons.ts` and `score.ts`
- **Where**: `reasons.ts` in `formatYearsAr` and `matchReasonsAr`
- **Input**: Profile with `years: 0` (fresh graduate). Job with `minYears: 0, maxYears: 1`.
- **Wrong result**:
  In `matchReasonsAr`:
  ```ts
  const range = min !== null && min > 0 && upper !== null ? `${min}–${upper} سنين` : min !== null && min > 0 ? `${min}+ سنين`
    : upper !== null ? `لحد ${formatYearsAr(upper)}` : null;
  ```
  When `min === 0` and `upper === 1`:
  `min > 0` is `false`, so it drops into `upper !== null ? 'لحد سنة' : null`.
  And for `formatYearsAr(0)`:
  ```ts
  const years = Math.round(n);
  if (years < 1) return 'أقل من سنة';
  ```
  This returns `'أقل من سنة'` even for fresh graduates with 0 years.
  Furthermore, in `exclusionReasonAr`:
  ```ts
  case 'experience_below_min': return `طالبين خبرة ${formatYearsAr(req?.minYears ?? 0)} على الأقل`;
  ```
  If `minYears` was 0, it formats as `"طالبين خبرة أقل من سنة على الأقل"`.
  More critically, in `requirements.ts`:
  ```ts
  else if (min !== null && profile.years < min - policy.yearsBelowMinTolerance)
  ```
  If candidate has `years: 0`, and `min: 2`, `policy.yearsBelowMinTolerance: 1`: `0 < 2 - 1` is `0 < 1` (true) -> fail.
  If candidate has `years: 1`, and `min: 2`: `1 < 2 - 1` is false, so it falls through to:
  `else if (min !== null && profile.years < min) add('experience', 'pass', 'experience_near_min')`.
  Now in `score.ts`:
  ```ts
  else if (req !== null && !req.conflicts.includes('experience') && (req.minYears !== null || req.maxYears !== null)) {
    if (req.minYears !== null && years < req.minYears) add('experience', 15, 30, 'near_min');
  ```
  Notice: If `minYears === 0`, and `profile.years === 0`, `years < req.minYears` is `0 < 0` (false), which correctly goes to `in_range`. But if `minYears` is null and `maxYears` is 2, `profile.years === 0` goes to `in_range`.
  However, in `reasons.ts`:
  ```ts
  case 'experience_above_max': return `طالبين خبرة لحد ${formatYearsAr(req?.maxYears ?? 0)}`;
  ```
  When `maxYears` is 0 (specifically seeking fresh graduates), `formatYearsAr(0)` outputs `أقل من سنة`, giving `طالبين خبرة لحد أقل من سنة` instead of `حديث تخرج`.
- **Fix**: Distinguish 0 years explicitly as fresh graduate (`حديث تخرج` / `بدون خبرة`) instead of formatting 0 as `أقل من سنة`.

---

### M4 [minor] Pluralization grammar error in Arabic experience range formatting
- **Where**: `reasons.ts` in `matchReasonsAr`
- **Input**: `minYears: 11, maxYears: 15`.
- **Wrong result**:
  ```ts
  const range = min !== null && min > 0 && upper !== null ? `${min}–${upper} سنين` : ...
  ```
  For numbers above 10 in Arabic (e.g., 11 to 15), numbers take the singular accusative noun `سنة`, not the plural `سنين`. The code prints `11–15 سنين`, which is grammatically incorrect in professional Arabic (should be `11–15 سنة`).
- **Fix**: Use `${min}–${upper} ${upper <= 10 ? 'سنين' : 'سنة'}`.

---

### M5 [minor] Confidential employer approval does not check if candidate already approved
- **Where**: `requirements.ts` in `evaluateRequirements`
- **Input**: Profile matching a vacancy with a confidential employer, where the customer has already answered or approved this vacancy.
- **Wrong result**:
  ```ts
  approval: job.employer.confidential ? ['confidential_employer'] : []
  ```
  `evaluateRequirements` unconditionally emits `approval: ['confidential_employer']` on every run even if the user profile has an approved answer for this vacancy in `profile.answers`.
- **Fix**: Check `profile.answers[`confidential:${job.vacancyId}`]` before adding `'confidential_employer'` to `approval`.
