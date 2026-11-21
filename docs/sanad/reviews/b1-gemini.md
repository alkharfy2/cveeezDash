VERDICT: major-rework
READY TO RUN DAILY COLLECTION ON PRODUCTION: no — Critical flaws in de-obfuscation and employer domain resolution route automated emails to invented or third-party addresses, while Arabic NLP and gazetteer defects disqualify genuine Egyptian engineering postings.

## Findings

### G1 [critical] De-obfuscation converts interview/working hours into invented addresses reaching `email_auto`
- **Where**: `deobfuscate.ts` (`deobfuscateEmails`), `checks.ts` (`checkJob`)
- **Input / sequence**: A recruiter writes an on-site post like: `"Interviews daily 9am @ acme.com. Apply at https://acme.com/jobs"`, or `"Working hours 9am @ 5.00pm"`.
- **Wrong result**: In `deobfuscate.ts`, `SPACED_AT` (`(${LOCAL})(?:\s+@\s*|\s*@\s+)(${LABEL}(?:\.${LABEL})+)`) matches `"9am"` as `local` and `"acme.com"` (or `"5.00pm"`) as `domain`. `parseMailbox("9am@acme.com")` returns valid. In `recipient.ts`, this invented token becomes `applyEmail` because `countAtSigns` is 1. If the employer website is `acme.com` and has a matching apply option, `ownsDomain` and `sameDomainJobPage` pass with no check reasons triggered. The post reaches `email_auto`, and Sanad's automated pipeline attempts to dispatch a customer's CV to an invented address (`9am@acme.com`).
- **Fix**: Require `SPACED_AT` to exclude time tokens (e.g. `(?<!\b\d{1,2}(?:am|pm)?\s*)@`), restrict allowable local parts to known mailbox naming conventions, and disallow de-obfuscation from synthesizing an email from bare surrounding prose.

### G2 [critical] Non-employer recipient domain added to canonical employer domains, establishing fake recruitment authority
- **Where**: `store.ts` (`postingDomains`), `checks.ts` (`checkJob`)
- **Input / sequence**: A public post for an enterprise (e.g. `employerName: "Orascom"`, `employerWebsite: "https://orascom.com"`) is posted by a third-party recruiter or scammer with `applyEmail: "jobs@thirdparty-agency.com"`.
- **Wrong result**: In `postingDomains`, any non-free, non-publisher `applyEmail` domain (`thirdparty-agency.com`) is collected into `domains`. In `resolveEmployer`, `d:thirdparty-agency.com` is written into `sanad_employer_alias` pointing to Orascom's `employerId`, and added to `sanad_employers.domains`. When `checkJob` is re-run at send time (or on subsequent postings) using canonical employer domains, `thirdparty-agency.com` is considered an owned domain of Orascom (`ownsDomain = true`). If corroborated by an apply link or curated list, future postings with this third-party domain reach `email_auto` under the guise of corporate recruitment authority.
- **Fix**: Remove `applyEmail` domain extraction from `postingDomains()`. Employer corporate domains must be derived solely from verified `employerWebsite` roots or an authoritative registry, never from the unverified recipient in a job listing.

### G3 [critical] Prefix rewrite converts «للمهندسين» into Giza district, destroying location matching for Egyptian engineering jobs
- **Where**: `places.ts` (`clean`, `resolvePlace`)
- **Input / sequence**: A job posting stating: `«فرصة عمل للمهندسين بالمعادي»` (Maadi, Cairo) or `«وظائف شاغرة للمهندسين في الإسكندرية»` (Alexandria).
- **Wrong result**: In `clean()`, `replace(/(^| )(?:و|ف)?لل(?=\p{L}{3})/gu, '$1ال')` rewrites `«للمهندسين»` (for engineers) into `«المهندسين»`. In `RAW`, `«المهندسين»` is mapped to Mohandessin (`gov: 'giza'`, `metro: 'greater_cairo'`). For a Maadi job, `resolvePlace` matches both `giza` and `cairo` (`govs.size === 2`), setting `governorate: null`. For an Alexandria job, `metros.size === 2`, setting both `metro: null` and `governorate: null`. In `store.ts`, `placeKey` falls back to `'unknown'`, setting `ambiguousIdentity: true` and permanently withholding valid engineering jobs from subscribers.
- **Fix**: Do not indiscriminately convert `لل` to `ال` on general vocabulary. Remove the blanket preposition strip for `لل`, or explicitly disallow role keywords (`للمهندسين`, `للمحاسبين`) from transforming into district aliases (`المهندسين`).

### G4 [critical] Non-Egypt gazetteer matches «قطر» (diameter), discarding valid Egyptian infrastructure and engineering vacancies
- **Where**: `places.ts` (`resolvePlace`, `clean`)
- **Input / sequence**: Mechanical, civil, or MEP job postings containing pipe, rebar, or cable dimensions, such as `«مطلوب مهندس موقع شبكات مياه - مواسير قطر 500 مم»` or `«كابلات كهربائية قطر 16 مم»`.
- **Wrong result**: `NON_EGYPT` contains `'قطر'` (intended for the state of Qatar). `clean()` normalizes punctuation and Arabic-Indic numerals, leaving `' قطر '` in the search string. `NON_EGYPT.some(...)` evaluates to `true`, forcing `nonEgypt: true`, `governorate: null`, and `metro: null`. In `placeMatches()`, `job.nonEgypt` returns `false` against all customer preferences. Core Egyptian engineering jobs are erroneously discarded as foreign jobs.
- **Fix**: Replace `'قطر'` in `NON_EGYPT` with `«دولة قطر»` / `«الدوحة»` / `'qatar'`, or ignore `nonEgypt` when Egyptian governorates or engineering units (`مم`, `بوصة`, `حديد تسليح`, `مواسير`) are matched.

### G5 [critical] Full Telegram post text passed as `locationText` causes Gulf experience requirements to flag jobs as `nonEgypt`
- **Where**: `telegram.ts` (`telegramMessageToPosting`), `places.ts` (`resolvePlace`)
- **Input / sequence**: A Telegram post on `@Engineering_Jobs19` stating: `«مطلوب مهندس مدني للعمل بالقاهرة - يفضل من لديه خبرة سابقة في السعودية أو الإمارات»`.
- **Wrong result**: `telegramMessageToPosting` assigns `locationText: m.text`. `resolvePlace(raw.locationText)` scans the entire message body against `NON_EGYPT` and matches `'السعوديه'` or `'الامارات'`. This sets `nonEgypt: true`, completely overriding the local Cairo location (`«بالقاهرة»`). The job is marked `nonEgypt`, assigned `placeKey: 'non_eg'`, and discarded from the local supply report and user matching.
- **Fix**: Parse explicit location fields or headers instead of passing `m.text` as `locationText`, and ensure explicit Egyptian city/governorate hits take precedence over secondary foreign country mentions in job requirements.

### G6 [critical] Default public holidays hardcoded with year 2027, breaking 2026 working-hour math and cron holiday skips
- **Where**: `dates.ts` (`DEFAULT_EG_HOLIDAYS`), `route.ts` (cron refresh)
- **Input / sequence**: Daily collection running in 2026 on an Egyptian public holiday (e.g. 2026-10-06 Armed Forces Day, or Eid al-Fitr 2026).
- **Wrong result**: Every entry in `DEFAULT_EG_HOLIDAYS` is prefixed with `'2027-'` (e.g. `'2027-10-06'`). In 2026, `DEFAULT_EG_HOLIDAYS.includes(businessYmd(now))` in `route.ts` evaluates to `false`, causing the cron to execute on public holidays despite the owner rule. Concurrently, `workingHoursBetween` in `dates.ts` does not subtract 2026 holidays, accumulating 24 erroneous working hours per holiday and causing fresh jobs to age out prematurely.
- **Fix**: Include 2026 Egyptian holiday dates in `DEFAULT_EG_HOLIDAYS` or compute national and lunar holidays dynamically for the current runtime year.

### G7 [critical] Supply report arithmetic double-counts vacancies for accounting guarantee
- **Where**: `report.ts` (`buildSupplyReport`)
- **Input / sequence**: Canonical vacancies in `sanad_vacancies` that aggregated multiple postings where at least one has an email route and another has a site route (i.e. `dispositions` contains both `'email_auto'`/`'email_needs_approval'` and `'kit'`).
- **Wrong result**: In `buildSupplyReport`, `email` is `true` and `kit` is `true`. `add()` increments both `b.freshEmail` and `b.freshKit`. When calculating accounting guarantee:
  `guarantee = (b.freshEmail + b.freshKit) / 3;`
  A single vacancy with dual routes contributes 2 units to the numerator instead of 1. If 30 fresh vacancies exist with dual routes, `guaranteePerWorkingDay` calculates to `20` instead of `10`, inflating subscriber seat capacity beyond physical inventory.
- **Fix**: Track a deduplicated counter `freshGuarantee` per bucket where a vacancy increments the counter at most once if `email || kit`.

### G8 [major] Engineering seats calculated from all vacancies instead of email-guaranteed supply
- **Where**: `report.ts` (`buildSupplyReport`)
- **Input / sequence**: Track is `'engineering'` with 30 fresh vacancies, where 27 are site-only (`kit`) and only 3 are email-enabled (`email_auto` / `email_needs_approval`).
- **Wrong result**: `seats` is calculated as `seats: Math.floor(perDay)`, where `perDay = b.fresh / 3`. For engineering, `perDay = 10`, so `seats = 10`. However, the engineer subscriber guarantee explicitly promises email jobs (`guarantee = b.freshEmail / 3 = 1`). The system reports 10 sellable engineering seats when there is only enough email inventory to support 1 seat, directly breaching subscriber delivery commitments.
- **Fix**: Set `seats: Math.floor(guarantee)` for both tracks (or calculate `seats` using `track === 'engineering' ? b.freshEmail / 3 : (dedupedGuarantee) / 3`).

### G9 [major] Duplicate canonical employers created permanently when provisional name and domain employer merge
- **Where**: `store.ts` (`resolveEmployer`)
- **Input / sequence**:
  1. Posting 1 arrives with `employerNameKey: "acme"`, no domain. `resolveEmployer` creates provisional employer `emp_1` and sets alias `n:acme` -> `emp_1`.
  2. Posting 2 arrives with no name, domain `"acme.com"`. `resolveEmployer` creates `emp_2` and sets alias `d:acme.com` -> `emp_2`.
  3. Posting 3 arrives with both `employerNameKey: "acme"` and domain `"acme.com"`.
- **Wrong result**: On Posting 3, `domainHits` contains `emp_2` (`domainHits.size === 1`), so `employerId = emp_2`. The check `if (!employerId && nameHit)` is bypassed because `employerId` is truthy. In alias resolution, `nameRef` exists and `nameHit` (`emp_1`) exists, so `tx.set(nameRef, ...)` is skipped. The alias `n:acme` remains pointing to `emp_1`, while `d:acme.com` points to `emp_2`. All subsequent postings with only the name `"acme"` map to `emp_1`, while those with the domain map to `emp_2`. Duplicate canonical employers persist indefinitely.
- **Fix**: When `domainHits.size === 1` and `nameHit` points to a distinct provisional employer without domains, re-point `nameRef` to `employerId` and merge/archive the provisional employer doc.

### G10 [major] Seniority excluded from vacancy identity, collapsing junior and senior openings into one vacancy
- **Where**: `store.ts` (`vacancyDocId`, `upsertJudgedPosting`)
- **Input / sequence**: An employer lists two distinct openings in Cairo simultaneously: "Junior Civil Engineer" (1-3 yrs) and "Senior Civil Engineer" (5+ yrs).
- **Wrong result**: `vacancyDocId(employerId, roleKey, placeKey)` hashes only `employerId`, `roleKey`, and `placeKey`. Both postings produce the identical `vacancyId`. In `tx.set(vref, ...)`, the second posting merges into the first, and line 129 retains the initial seniority (`v?.seniority && v.seniority !== 'unspecified' ? v.seniority : p.seniority`). The two openings are compressed into one record with one seniority level. Supply counts are undercounted by half, and subscribers of one seniority level receive postings intended for the other.
- **Fix**: Include `seniority` (or banded seniority) in the vacancy document ID calculation so different seniority positions remain distinct vacancies.

### G11 [major] Experience regex matches candidate age limits and company history, misclassifying fresh grads as senior
- **Where**: `roles.ts` (`extractSeniority`)
- **Input / sequence**: A fresh graduate listing stating: `«مطلوب مهندسين حديثي التخرج السن لا يزيد عن 25 سنة»` (Fresh graduate engineers required, age not exceeding 25 years), or `«شركة تعمل منذ 20 عاماً تطلب محاسب مبتدئ»` (Company operating for 20 years seeks entry accountant).
- **Wrong result**: `extractSeniority` checks `YEARS_RE` before checking fresh graduate keywords. `YEARS_RE` matches `(\d{1,2})` followed by `سنة` or `عام` without requiring the word `«خبرة»` (experience). It matches `"25 سنة"` or `"20 عاماً"`. `seniorityFromYears(25)` returns `'senior_5_plus'`. Fresh graduate jobs with age restrictions or company tenure descriptions are misclassified as senior 5+ years.
- **Fix**: Require `YEARS_RE` to match explicit experience markers (e.g. `/(?:خبرة|experience)\s*(?:من|بين)?\s*(\d{1,2})/` or `(\d{1,2})\s*(?:سنوات|سنين|سنة|اعوام|عام)\s*(?:خبرة|من الخبرة)/`).

### G12 [major] Common job age labels like "Today" and «اليوم» rejected, causing fresh same-day postings to be marked expired
- **Where**: `dates.ts` (`parseRelativeAge`, `judgeFreshness`), `normalize.ts` (`normalizePosting`)
- **Input / sequence**: A JSearch job where `job_posted_at_timestamp` is null and `ageLabel` is `"Today"`, `"Just posted"`, or `«اليوم»`.
- **Wrong result**: `parseRelativeAge` immediately executes: `if (!/قبل|منذ|ago/.test(t)) return null;`. For `"today"`, `"just posted"`, or `«اليوم»`, it returns `null`. In `normalizePosting`, `interval` is set to `null`. `judgeFreshness(null)` returns `{ fresh: false, expired: true }`. Fresh postings published on the current day without explicit relative markers are marked expired and excluded from the supply pool.
- **Fix**: Add support for `"today"`, `"just posted"`, `"just now"`, `«اليوم»`, and `«الان»` in `parseRelativeAge`, returning `{ n: 0, unit: 'hour', openEnded: false }`.
