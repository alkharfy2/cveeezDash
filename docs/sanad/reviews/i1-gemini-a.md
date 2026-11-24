VERDICT: needs-changes

## Findings

### G1 [critical] Onboarding answers grant self-coverage to arbitrary invented claims
* **Where**: `validate.ts` -> `validateComposed`
* **Input**:
  * `composed`: `{ segments: [{ kind: 'answer', key: 'notice_period', text: '2 months. Former Director at Google with PhD, phone 01012345678, email ceo@google.com' }] }`
  * `answers`: `{ notice_period: '2 months. Former Director at Google with PhD, phone 01012345678, email ceo@google.com' }`
* **Why it passes**: For `case 'answer'`, `validateComposed` sets `allowed = [s.text]` whenever `s.text === formatAnswer(s.key, answers[s.key])`. It imposes no schema, range, or vocabulary restrictions on answer fields. When `scan(final)` scans the final output, every claim found inside the answer segment (`Director`, `Google`, `PhD`, phone, email) looks up `sources[index]`. Because `sources[index]` is `[s.text]`, `claimCovered(claim, s.text, scan(s.text))` compares the claim against itself and evaluates to `true`. An applicant can inject arbitrary employer names, titles, degrees, contact info, and salaries into onboarding answers.
* **Fix**: Do not assign `allowed = [s.text]`. Restrict `formatAnswer` with strict validation patterns (e.g., regex for duration or numeric salary), and run `scanClaimTokens` on answers to reject any tokens of kind `'degree'`, `'seniority'`, `'latin'`, `'email'`, `'phone'`, `'url'`, or `'cert'`.

### G2 [critical] Polysemous ordinal, descriptive, and technical words grant coverage to invented seniority and degree titles
* **Where**: `claim-scan.ts` -> `claimCovered`, `wordForms`
* **Input**:
  * Master CV approved clause: `"حصلت على المركز الأول في مسابقة البرمجة"` (achieved first place in programming contest) or `"عملت في شركة كبيرة"` (worked at a large company) or `"Generated 50 qualified sales leads"` or `"Maintained master git branch"`.
  * Generated text in `model` segment: `"مهندس أول"` (Senior Engineer) or `"كبير مهندسين"` (Chief Engineer) or `"Lead Architect"` or `"Master of Science in Computer Science"`.
* **Why it passes**: `seniority` includes `أول`, `كبير`, and `lead`; `degrees` includes `master`. `scanClaimTokens` blindly flags `الأول` ("first"), `كبيرة` ("large"), `leads` ("sales leads"), and `master` ("git master") in the source clause as seniority/degree claims. When the model invents a seniority title (`مهندس أول`, `Lead Architect`) or degree (`Master`), `claimCovered` checks `wordsCovered(claim.token, c.token)`. Because `wordForms("أول")` matches `wordForms("الأول")`, `wordForms("lead")` matches `wordForms("leads")`, and `wordForms("master")` matches `wordForms("master")`, the invented claims are marked fully covered.
* **Fix**: Remove multi-purpose common words (`أول`, `كبير`, `lead`, `head`, `master`) from single-word degree and seniority lexicons. Require compound phrases (e.g., `"مطور أول"`, `"team lead"`, `"master of"`, `"درجة ماجستير"`) or contextual part-of-speech verification before registering a seniority or credential claim.

### G3 [critical] Arabic/Latin mixed-script homoglyphs bypass the Latin claim scanner completely
* **Where**: `claim-scan.ts` -> `scanClaimTokens`, `foreignLetters`
* **Input**:
  * Composed text: `"Worked as Directهr at Gهogle and Amazهn"` (using Arabic letter Heh `ه` U+0647 in place of Latin `o`).
* **Why it passes**: `foreignLetters` verifies that all letters belong to `Arabic` or `Latin`. Because both scripts are explicitly allowed, it returns `false`. Then in `scanClaimTokens`, `m[0]` matches `\p{L}[\p{L}\p{M}]*` (`"Directهr"`, `"Gهogle"`). The Latin scanner checks `/^\p{Script=Latin}{2,}$/u.test(m[0])`. Because `ه` has Unicode script `Arabic`, the test fails. The tokens are neither Latin, nor degrees, nor in the skill database. `scanClaimTokens` emits zero tokens for them, bypassing all claim checks.
* **Fix**: Disallow mixed scripts within individual words: reject any word matching `\p{Script=Arabic}` and `\p{Script=Latin}` simultaneously, or normalize homoglyphs across scripts before scanning.

### G4 [critical] Non-spacing combining marks (diacritics) blind Arabic seniority and degree detection
* **Where**: `claim-scan.ts` -> `scanClaimTokens` & `verbatim.ts` -> `normalizeVerbatim`
* **Input**:
  * Composed text: `"م\u0300دير المشروعات"` (manager containing U+0300 Combining Grave Accent) or `"ر\u0300ئيس قسم"` or `"د\u0300كتوراه"`.
* **Why it passes**: U+0300 is a combining mark (`\p{M}`), not a letter (`\p{L}`), so `foreignLetters` does not trigger. It is not in `INVISIBLES`, so `invisible_chars` does not trigger. In `scanClaimTokens`, `m[0]` matches `"م\u0300دير"`. `normalizeVerbatim` strips non-letters via `replace(/[^\p{L}\p{N}\s]/gu, ' ')`, turning `"م\u0300دير"` into `"م دير"`. Neither `degrees` nor `seniority` contains `"م دير"`, so the word is not tagged as a seniority/degree token.
* **Fix**: Strip all Unicode combining marks `\p{M}` (or normalize via NFKD/NFC stripping combining marks `[\u0300-\u036f]`) in `scanText` and `normalizeVerbatim` before tokenization and claim scanning.

### G5 [major] Arabic Letter Mark (U+061C) omitted from `INVISIBLES` splits words and evades claims
* **Where**: `claim-scan.ts` -> `INVISIBLES` & `verbatim.ts` -> `normalizeVerbatim`
* **Input**:
  * Composed text: `"م\u061cدير"` (U+061C inserted inside `مدير`).
* **Why it passes**: U+061C (Arabic Letter Mark / ALM) is a standard bidi format character (`Cf`). `INVISIBLES` matches `[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]` and fails to include `\u061c`. It does not trigger `invisible_chars` or `foreignLetters`. `normalizeVerbatim` replaces `[^\p{L}\p{N}\s]` with a space, turning `"م\u061cدير"` into `"م دير"`. This bypasses seniority detection while rendering as `"مدير"` in Arabic bidi text.
* **Fix**: Add `\u061c` (and the complete Unicode `\p{Cf}` / bidi category) to `INVISIBLES`.

### G6 [major] Single-letter Latin technologies (e.g. "C", "R") completely evade the claim scanner
* **Where**: `claim-scan.ts` -> `scanClaimTokens`
* **Input**:
  * Model or answer text: `"Skilled in C and R programming"` (where neither C nor R was present in customer's approved CV).
* **Why it passes**: `scanClaimTokens` checks Latin words with `/^\p{Script=Latin}{2,}$/u.test(m[0])`. The quantifier `{2,}` ignores all single-character tokens. Single-letter languages (`C`, `R`) produce no claim token unless explicitly captured by `extractSkills`. Any uncataloged single-letter skill or acronym passes undetected.
* **Fix**: Include single-letter technical skills in the closed skill extract dictionary or scan single-letter Latin capital tokens against approved source content words.

### G7 [major] `NEUTRAL_WORDS` allows invented claims ("skilled", "experienced") and folds "على" into Egyptian name "علي"
* **Where**: `claim-scan.ts` -> `NEUTRAL_WORDS`, `verbatim.ts` -> `normalizeVerbatim`, `validate.ts` -> `validateComposed`
* **Input**:
  * Model text: `"I am experienced and skilled in cloud architecture"` (cited clause mentions neither).
  * Model text: `"عملت مع مهندس علي"` (where the name Ali was never in the source clause).
* **Why it passes**: `NEUTRAL_WORDS` includes `'experienced'` and `'skilled'`. For model segments, `model_new_content` skips words satisfying `isNeutralWord(word)`. The model can fabricate qualitative claims of being "experienced" or "skilled" without citations. Additionally, `NEUTRAL_WORDS` includes `'على'` (the preposition "on"). `normalizeVerbatim` folds `ى` to `ي`, converting `'على'` to `'علي'` (the common Egyptian name "Ali"). As a result, `'علي'` becomes neutral, allowing invented references to individuals named Ali.
* **Fix**: Remove qualitative descriptors (`experienced`, `skilled`, `responsible`, `handled`) from `NEUTRAL_WORDS`. Disallow folding of `ى` to `ي` on stop words without contextual disambiguation, or maintain distinct raw and normalized stop word lists.

### G8 [major] Aggressive Arabic prefix stripping in `wordForms` strips root letters and creates false coverage
* **Where**: `claim-scan.ts` -> `wordForms`
* **Input**:
  * Source clause: `"عملت في فندق 5 نجوم"` (worked in a 5-star hotel).
  * Model text: `"عملت في بندق"` (or other words sharing truncated pseudo-stems like `"ندق"`).
  * Source clause: `"شاركت في فريق العمل"` (participated in the work team).
  * Model text: `"وحصلت على بريق"` (`فريق` strips root `ف` -> `ريق`; `بريق` strips `ب` -> `ريق`).
* **Why it passes**: `wordForms` executes a 4-iteration loop stripping any leading letter matching `^[وبلف]` whenever `base.length > 3`. For words whose root begins with `ف`, `ب`, `ل`, or `و` (`فندق`, `فريق`, `بيان`, `وزارة`), it slices off essential root consonants. Distinct words collapse into identical stems, allowing `wordsCovered` to return `true` for completely invented words.
* **Fix**: Do not strip bare letters `[وبلف]` without morphological validation; only strip conjunctions when followed by particles like `ال` (e.g. `^و?ب?ال`), or use a root-dictionary lookup.

### G9 [major] Multi-segment currency and percentage expressions straddle boundaries and get falsely blocked
* **Where**: `validate.ts` -> `validateComposed` & `claim-scan.ts` -> `scanClaimTokens`
* **Input**:
  * Composed segments:
    * Segment 0: `{ kind: 'template', templateId: 'expected.ar', text: 'الراتب المتوقع: ' }`
    * Segment 1: `{ kind: 'answer', key: 'expected_salary', text: '15000' }`
    * Segment 2: `{ kind: 'template', templateId: 'join.space', text: ' ' }`
    * Segment 3: `{ kind: 'template', templateId: 'punct.end', text: 'جنيه.\n' }`
  * Output: `"الراتب المتوقع: 15000 جنيه.\n"`
* **Why it fails**: The regex for `'number'` in `scanClaimTokens` includes optional currency suffixes: `(?:\s*(?:جنيه|EGP|USD)...)`. On the concatenated string `final`, it matches `"15000 جنيه"` as a single token. In `validateComposed`, `spans` are calculated per segment. The claim starts in Segment 1 and ends in Segment 3. `spans.findIndex(s => claim.start >= s.start && claim.end <= s.end)` returns `-1`. The validator flags an `uncovered_claim` violation on a standard, valid salary composition.
* **Fix**: Scan claim tokens on segments individually before composition, or do not fold adjacent currency template words into the numeric claim token boundary.

### G10 [minor] Asymmetric stemming and missing inflections in `NEUTRAL_WORDS` falsely block standard Egyptian CV prose
* **Where**: `claim-scan.ts` -> `NEUTRAL_WORDS`, `wordForms`, `validate.ts` -> `validateComposed`
* **Input**:
  * Model piece: `"I have experience in software development"` (where cited clause had `"experienced"`).
  * Arabic model piece: `"أمتلك خبرة في مجال العمل المحاسبي"`
* **Why it fails**:
  1. `NEUTRAL_WORDS` includes `"experienced"` and `"worked"`, but omits base nouns `"experience"` and `"work"`. `wordForms` only stems suffixes `['s', 'es', 'ed', 'ing']` and does not derive `"experience"` from `"experienced"`. The word `"experience"` is treated as an unapproved Latin claim.
  2. `wordForms` lacks `'-er'`/`'-or'` handling (`lead`/`leader`, `supervise`/`supervisor`).
  3. `NEUTRAL_WORDS` contains `'عملت'`, but omits common Egyptian functional connective nouns like `'خبرة'`, `'مجال'`, and `'عمل'`, triggering false `model_new_content` violations on harmless phrasing.
* **Fix**: Expand `NEUTRAL_WORDS` to include base lemma forms (`experience`, `work`, `خبرة`, `مجال`, `مهام`), and include `'-er'`/`'-or'` suffix normalization in `wordForms`.
