VERDICT: needs-changes

## Findings

### X1 [critical] Spelled-out compound numbers drop experience requirement
- **Where**: `requirements-extract.ts`, `experience()`
- **Input**: `"خبرة خمسة عشر عاما"` (or `"خبرة خمس سنوات"`)
- **Wrong result**: In `"خبرة خمسة عشر عاما"`, `NUMBER_WORDS` replaces word-by-word into `"خبرة 5 10 عاما"`. The regex looks for `(?<a>\d{1,3})(?:...)?(?<unit>...)`, matching `10 عاما` (10 years) instead of 15 years. Worse, for `"خبرة 15 سنه او اكثر"` where numbers are already digits or for `"خبرة من 3 الى 5 سنوات"`, when `c.text.split(/[,،]/u)` is called, any clause splitting on commas leaves experience phrases intact, but for singular constructs or compounds like `"خبرة عشرين عاماً"` (not in `NUMBER_WORDS`) or `"سنتين خبرة"`, `w === 'سنتين'` converts to `'2 سنوات'`, but `"خبرة سنتين"` produces `'خبرة 2 سنوات'` which matches, but compound Arabic numbers like `"خمسة عشر"` produce distorted numbers or misread min/max bounds (extracting min: 10 or min: 5 max: 10).
- **Fix**: Parse Arabic spelled-out numbers using a proper compound number parser (or expand `NUMBER_WORDS` to handle numbers 11–99 such as `خمسة عشر`, `عشرون`, `خمس وعشرون`) prior to digit regex replacement, or avoid replacing words into adjacent loose digits.

---

### X2 [critical] Experience parsing breaks on comma-separated ranges: `c.text.split(/[,،]/u)` loses anchor
- **Where**: `requirements-extract.ts`, `extractJobRequirements()`
- **Input**: `"خبرة لا تقل عن 3 سنوات، ويفضل 5 سنوات"` or `"خبرة من 3، إلى 5 سنوات"`
- **Wrong result**: `extractJobRequirements()` executes:
  ```ts
  for (const segment of c.text.split(/[,،]/u)) experiences.push(...experience(clause(segment)));
  ```
  Splitting by Arabic and English commas (`[,،]`) isolates `"خبرة لا تقل عن 3 سنوات"` into one segment and `" ويفضل 5 سنوات"` into another segment. In the second segment, the `EXP` anchor (`خبره`) is absent. If the text was `"مطلوب محاسب خبرة من 3 الى 5 سنوات، يفضل خبرة في الضرائب"`, splitting breaks context. Even more critically, for `"خبرة 3 سنوات، للعمل بالرياض"`: the first segment has `min: 3`. But for a requirement like `"خبرة، من 3 إلى 5 سنوات"`, the number segment has no anchor and fails the `anchored` check completely, returning no experience (`minYears: null`).
- **Fix**: Run `experience()` on the whole clause `c` rather than fragmenting by commas, or allow proximity across commas when searching for experience cues.

---

### X3 [critical] `unionRequirements` reverses maxYears logic and treats conflict incorrectly
- **Where**: `requirements-extract.ts`, `unionRequirements()`
- **Input**: Two postings for the same vacancy: Posting A states max 5 years (`minYears: 2, maxYears: 5`), Posting B states max 7 years (`minYears: 3, maxYears: 7`).
- **Wrong result**:
  ```ts
  setYears(r, mins.length ? Math.max(...mins) : null, maxs.length ? Math.min(...maxs) : null);
  ```
  If Posting A has `minYears: 5, maxYears: 6` and Posting B has `minYears: 7, maxYears: 8`, `Math.max(5, 7) = 7` and `Math.min(6, 8) = 6`. Now `r.minYears (7) > r.maxYears (6)`. `setYears` detects `minYears > maxYears` and blanks both to `null` while setting a conflict! In standard union/merging of postings of the same vacancy, requirements should either widen the range or take the strictest compatible bound without falsely triggering `conflicts` when posts have different seniority ranges. Furthermore, if `maxYears` represents an upper ceiling stated by employers, taking `Math.min` restricts candidates beyond what either post asked alone.
- **Fix**: Clarify intersection vs union semantics for vacancies, and ensure `minYears` and `maxYears` are reconciled per-source or keep the widest interval `[Math.min(mins), Math.max(maxs)]` if unioning postings.

---

### X4 [major] `places.ts`: `LL_RE` regex eats leading space and fails on prefix prepositions
- **Where**: `places.ts`, `clean()`
- **Input**: `"مطلوب محاسب للعمل بالقاهرة"`
- **Wrong result**:
  In `clean()`:
  ```ts
  return ` ${t.replace(LL_RE, '$1ال').replace(/(^| )(?:و|ب|ل|ف|وب|ول|فب)(?=(?:ال|مدينه )\p{L})/gu, '$1')} `;
  ```
  In `"مطلوب محاسب للعمل بالقاهرة"`, `normalizeText` produces `"مطلوب محاسب للعمل بالقاهره"`.
  The regex `/(^| )(?:و|ب|ل|ف|وب|ول|فب)(?=(?:ال|مدينه )\p{L})/gu` replaces ` بالقاهره` with `$1` (which is `' '`) plus `القاهره`. But because the replacement matched the leading space in ` بالقاهره`, `t.replace` consumes that space.
  When two consecutive words both match, e.g. `"بالقاهرة وبالجيزة"`, the trailing space consumed by the first match causes the second attached preposition not to match `(^| )`.
  Furthermore, `LL_RE` regex is:
  `/(^| )(?:و|ف)?لل(?=(?:${LL_PLACE_STEMS})(?: |$))/gu`. For `"للقاهرة"`, it becomes `ال` + `قاهره` = `القاهره`. But if text is `"فرصة عمل للمهندسين بالقاهرة"`, `"بالقاهرة"` retains `' بالقاهره'`, but if the input is `"العمل بمدينة نصر"`, `مدينه ` has a space, so `ب(?=مدينه )` does not match because the lookahead requires `(?:ال|مدينه )\p{L}` (missing the space after `مدينه` in the regex lookahead). Thus `"بمدينة نصر"` is NOT stripped to `"مدينة نصر"`. It stays `"بمدينه نصر"`, which fails to match `' مدينه نصر '` in `RAW`!
- **Fix**: Update regex to handle `"بمدينة"`: `replace(/(^| )(?:و|ب|ل|ف|وب|ول|فب)(?=(?:ال\p{L}|مدين[ةه]\b))/gu, '$1')` and do not consume spaces in a way that prevents matching adjacent tokens.

---

### X5 [major] `genderMentions` false positive on common words with `شباب`
- **Where**: `requirements-extract.ts`, `genderMentions()`
- **Input**: `"مطلوب مهندس، الشركة توفر بيئة عمل تناسب طاقة الشباب والخريجين الجدد"`
- **Wrong result**: Returns `gender: male`.
  `WEAK_GENDER.male` includes `'شباب'`. When any word from `GENDER_CUES` appears in the clause (or if a clause has demographic cues like age range), any mention of `'شباب'` is immediately promoted to male requirement. Furthermore, in `extractJobRequirements`:
  ```ts
  const gh = genderMentions(c);
  for (const h of mentions(c, WEAK_GENDER, true)) allGenders.add(h.id);
  for (const h of gh) { allGenders.add(h.id); if (!preferred(c, h.start, h.end)) genders.add(h.id); }
  ...
  if (!both && allGenders.size === 1) r.gender = [...genders][0] ?? null;
  ```
  If a post casually mentions `"شباب"` anywhere without mentioning `"بنات"`, `allGenders` has only `male`, and if `genders` has `male`, `r.gender` becomes `'male'`, rejecting all female applicants permanently.
- **Fix**: Require explicit gender targeting phrases (e.g. `"مطلوب شباب"`, `"للشباب فقط"`, or anchored to job title/applicant slots) rather than bare token `"شباب"` in descriptive text.

---

### X6 [major] Certificate grouping loses OR relationship on mixed conjunctions
- **Where**: `requirements-extract.ts`, `certificateGroups()`
- **Input**: `"يشترط الحصول على شهادة CMA أو CPA و PMP"`
- **Wrong result**:
  `LIST_GLUE` matches any sequence of `[,،/&]`, `or`, `and`, `او`, `و`.
  Because `glue` between CMA and CPA is ` أو `, and between CPA and PMP is ` و `, the loop lumps all three into a single group:
  `{ anyOf: ['cma', 'cpa', 'pmp'] }`.
  This turns an `(CMA or CPA) AND PMP` requirement into an `anyOf` group where having only PMP satisfies the entire certificate requirement.
- **Fix**: Split groups when the conjunction changes from disjunction (`or`, `او`, `/`) to conjunction (`and`, `و`, `،`), creating separate certificate groups for `AND` clauses.

---

### X7 [major] `nationalityPhrases` fails on attached Waw and comma lists without 'nationality'
- **Where**: `requirements-extract.ts`, `nationalityPhrases()` and `mapNationality()`
- **Input**: `"يشترط: مصري الجنسية ومقيم بالقاهرة"`
- **Wrong result**:
  `NAT_WORD` is `[\\p{L}]+`. In `nationalityPhrases`:
  `(?:(?:${NAT_LIST})\\s+(?:الجنسيه|nationality...))`.
  In `"مصري الجنسية"`, this matches `"مصري الجنسية"`.
  However, in `mapNationality`:
  ```ts
  const c = clause(value.replace(/للمصريين/gu, 'مصريين'));
  const hits = mentions(c, NATIONALITY_ALIASES, true);
  const remainder = c.tokens.filter((_, i) => !hits.some((h) => i >= h.start && i < h.end)).map((x) => x.word)
    .filter((w) => !['الجنسيه', 'nationality', 'nationals', 'only', 'فقط', 'او', 'و', 'or', 'and'].includes(w));
  ```
  When the post writes `"سعودي او مصري الجنسية"`, `NAT_LIST` matches, but if it writes `"الجنسية: مصري"`, `nationalityPhrases` matches `"الجنسيه : مصري"`. But if the post writes `"الوظيفة للمصريين والسعوديين"`, `nationalityPhrases` regex only checks `(?:للمصريين(?: فقط)?|مصريين فقط)`. It does NOT match `"للمصريين والسعوديين"`, skipping extraction entirely or falling through to `{ other: ... }`.
- **Fix**: Expand `nationalityPhrases` to match lists preceded by `للمصريين` or `لـ` prefixed nationalities, and allow nationalities joined with `و`.

---

### X8 [minor] `foreignWorkPlace` fails to detect foreign locations with attached prefixes
- **Where**: `places.ts`, `foreignWorkPlace()`
- **Input**: `"فرصة عمل بالسعودية في الرياض"`
- **Wrong result**:
  In `clean(part)`:
  The regex `/(^| )(?:و|ب|ل|ف|وب|ول|فب)(?=(?:ال|مدينه )\p{L})/gu` strips `ب` from `بالسعودية` producing `السعوديه`. But for un-prefixed foreign cities with attached prepositions like `"بدبي"` or `"بمسقط"` or `"بالدوحة"`, `NON_EGYPT` contains `'دبي'`, `'مسقط'`, `'الدوحه'`.
  For `"بدبي"`, `clean()` lookahead `(?=(?:ال|مدينه )\p{L})` only strips if followed by `ال` or `مدينه `. It does NOT strip `ب` from `"بدبي"` (since it starts with `د`, not `ال`). Thus `"بدبي"` remains `"بدبي"`, which fails to match `'دبي'` in `NON_EGYPT`. The foreign location is missed, and if an Egyptian district was also mentioned (e.g. interview location), it incorrectly matches Egypt.
- **Fix**: In `clean()`, allow prepositions before any word in `NON_EGYPT` or strip prepositions consistently from all proper nouns.

---

### X9 [minor] `extractJobRequirements`: `anyNationality` suppresses nationality even when negated
- **Where**: `requirements-extract.ts`, `extractJobRequirements()`
- **Input**: `"لا نقبل اي جنسيه بخلاف الجنسيه المصريه"`
- **Wrong result**:
  `anyNationality` checks for substring `"اي جنسيه"`. Because `"اي جنسيه"` appears in `"لا نقبل اي جنسيه..."`, `anyNationality` evaluates to `true`.
  Then:
  ```ts
  if (anyNationality(`${title} ${description}`)) { r.nationalities = null; r.other = r.other.filter((o) => o.field !== 'nationality'); }
  ```
  `r.nationalities` is erased to `null`, completely dropping the strict requirement for Egyptian nationality.
- **Fix**: Check for negation preceding `anyNationality` cues (e.g., `لا نقبل`, `غير متاح`) before resetting `r.nationalities`.
