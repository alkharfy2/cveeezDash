/**
 * MENA pre-publish warning engine.
 *
 * Pure function `analyzeMenaCompliance(profile, targetMarket)` → returns a
 * typed list of warnings the editor surfaces in MenaWarningsPanel BEFORE
 * the user exports/shares the CV. Each warning carries a stable id (for
 * analytics + "don't show again" suppression), a severity, and bilingual
 * copy + an optional fix hint.
 *
 * Why this lives as a pure function: it has to run cheaply on every store
 * change (the toolbar badge updates reactively). No I/O, no AI calls, no
 * Firestore reads — just rules over the profile JSON.
 *
 * The rules encode the regional norms documented in CV_Reference_Guide
 * (Section 5 — Full MENA Regional Rules):
 *   - Egypt: military service for males <30 targeting gov sector; National
 *     ID gov-only; no photo by default.
 *   - Gulf (KSA/UAE/Qatar/Kuwait/Bahrain/Oman): photo commonly included;
 *     Saudization/Emiratization status is a hiring advantage for nationals;
 *     bilingual deliverable preferred.
 *   - Western (US/Canada/UK/EU): no photo, no DOB, no marital status —
 *     discrimination-law blockers in those jurisdictions.
 *
 * Target market is passed in (user picks via selector in the panel). We
 * also expose `inferTargetMarket(profile)` so the panel can preselect the
 * dropdown using the user's existing GCC info.
 */

import type { Profile } from '../schema';

// Arabic-Indic / Persian digit normalization now lives in ../text/metrics
// (the single shared implementation the ATS scorer + Quality linter also use)
// so the three copies can't drift.
import { toAsciiDigits } from '../text/metrics';

// ============================================
// Types
// ============================================

export type MenaSeverity = 'critical' | 'important' | 'info';

export type MenaRegion = 'egypt' | 'gulf' | 'levant' | 'western' | 'universal';

export type TargetMarket = 'egypt' | 'gulf' | 'levant' | 'western' | 'global';

export interface MenaWarning {
  /** Stable id — used by analytics + the suppression localStorage list. */
  id: string;
  severity: MenaSeverity;
  region: MenaRegion;
  titleEn: string;
  titleAr: string;
  bodyEn: string;
  bodyAr: string;
  fixHintEn?: string;
  fixHintAr?: string;
}

// ============================================
// Inference
// ============================================

/**
 * Strip tashkeel/tatweel and unify hamza-alef forms (أ إ آ → ا) so a user
 * typing "اماراتي" (plain alef, how most people type) matches the same as
 * "إماراتي". All Arabic literals in the market patterns below are written in
 * this normalized (hamza-free, diacritic-free) form to stay symmetric.
 */
function normalizeArabic(s: string): string {
  return s.replace(/[ً-ْٰـ]/g, '').replace(/[أإآ]/g, 'ا');
}

/**
 * Best-guess target market from the user's existing GCC info. Returns
 * `null` when the signal isn't strong enough — the UI then asks the user
 * explicitly via a selector instead of guessing wrong.
 */
export function inferTargetMarket(profile: Profile): TargetMarket | null {
  const sat = profile.gcc?.saudizationCategory;
  if (sat === 'saudi' || sat === 'gulf') return 'gulf';

  const nationality = normalizeArabic(
    (profile.gcc?.nationality?.en ?? '') +
      ' ' +
      (profile.gcc?.nationality?.ar ?? ''),
  ).toLowerCase();
  if (/egypt|مصر|مصري/.test(nationality)) return 'egypt';
  // All 6 GCC states, EN + AR (بحريني/عماني were missing entirely).
  if (/saudi|emirat|qatari|kuwaiti|bahrain|omani|سعودي|امارات|قطري|كويتي|بحريني|عماني|خليجي/.test(nationality)) {
    return 'gulf';
  }
  if (/jordan|lebanon|syria|palestin|اردن|لبنان|سوري|فلسطين/.test(nationality)) {
    return 'levant';
  }

  // Fall back to the location field on Contact (free-text bilingual).
  const loc = normalizeArabic(
    (profile.contact?.location?.en ?? '') +
      ' ' +
      (profile.contact?.location?.ar ?? ''),
  ).toLowerCase();
  if (/cairo|alexandria|egypt|قاهرة|مصر|اسكندرية/.test(loc)) return 'egypt';
  // Gulf capitals/major cities in both scripts — checked BEFORE levant so
  // "مسقط، سلطنة عمان" lands gulf, not levant via the عمان/عمّان ambiguity.
  if (/riyadh|jeddah|dubai|abu dhabi|doha|kuwait|manama|muscat|sharjah|الرياض|جدة|دبي|الدوحة|الكويت|ابوظبي|ابو ظبي|مسقط|المنامة|الشارقة|سلطنة عمان/.test(loc)) {
    return 'gulf';
  }
  if (/amman|beirut|damascus|ramallah|عمان|بيروت|دمشق|رام الله/.test(loc)) return 'levant';
  if (/london|new york|toronto|berlin|paris|sydney|لندن|نيويورك/.test(loc)) return 'western';

  return null;
}

// ============================================
// Rules (private helpers)
// ============================================

/** Phone w/o `+countrycode` → ATS/recruiter friction across every market. */
function rulePhoneCountryCode(p: Profile): MenaWarning | null {
  const phone = (p.contact?.phone ?? '').trim();
  if (!phone) return null;
  if (phone.startsWith('+') || /^00\d/.test(phone)) return null;
  return {
    id: 'phone-country-code',
    severity: 'info',
    region: 'universal',
    titleEn: 'Phone number missing country code',
    titleAr: 'رقم التليفون من غير كود الدولة',
    bodyEn: 'International recruiters expect a leading +country-code (e.g. +20, +966, +971) — without it your number is ambiguous.',
    bodyAr: 'الـ recruiters الدوليين بيـتوقعوا كود دولة في البداية (مثلاً +20، +966، +971) — بدونه الرقم مش واضح.',
    fixHintEn: 'Add the country code, e.g. "+20 100 555 1234".',
    fixHintAr: 'ضيف كود الدولة، مثلاً: "+20 100 555 1234".',
  };
}

/** Egypt + male + age <30 + military status undefined → gov-sector blocker. */
function ruleEgyptMilitary(p: Profile, market: TargetMarket): MenaWarning | null {
  if (market !== 'egypt') return null;
  // We don't have a `sex` field — but military service applies broadly to
  // male candidates only, so this is best-effort. Surface it whenever the
  // age computed from DOB is <30 OR we have no DOB info at all (so the
  // hint isn't suppressed for users who skipped the GCC DOB field).
  const dob = p.gcc?.gregorianDateOfBirth;
  if (dob) {
    const year = parseInt(dob.slice(0, 4), 10);
    if (Number.isFinite(year)) {
      const age = new Date().getUTCFullYear() - year;
      if (age >= 30) return null; // Past military-service window.
    }
  }
  // We don't track military service in the schema yet — so if the user
  // hasn't entered anything specific in their summary or experiences
  // about it, flag it. Keep this as 'important' (not 'critical') because
  // private-sector roles don't require it.
  const summary = normalizeArabic(
    (p.summary?.en ?? '') + ' ' + (p.summary?.ar ?? ''),
  ).toLowerCase();
  if (/military|تجنيد|عسكري|اديت|اعفاء|معفي|مؤجل|exempt/.test(summary)) return null;
  return {
    id: 'egypt-military-status',
    severity: 'important',
    region: 'egypt',
    titleEn: 'Egypt: military service status not stated',
    titleAr: 'مصر: الموقف من التجنيد غير مذكور',
    bodyEn: 'Egyptian government and many private-sector employers expect a clear military status for males under 30 (أديت / مؤجل / معفي). Skipping it costs gov-sector interviews.',
    bodyAr: 'الجهات الحكومية في مصر وكتير من الشركات الخاصة بتطلب موقف صريح من التجنيد للذكور تحت ٣٠ (أديت / مؤجل / معفي). غيابه ممكن يقفل عليك فرص قطاع حكومي.',
    fixHintEn: 'Add one line in your Summary: "Military service: completed / postponed / exempt".',
    fixHintAr: 'ضيف سطر في الملخص: "الموقف من التجنيد: أديت / مؤجل / معفي".',
  };
}

/** Gulf + photo missing → photo is commonly expected in Gulf CVs. */
function ruleGulfPhotoMissing(p: Profile, market: TargetMarket): MenaWarning | null {
  if (market !== 'gulf') return null;
  if (p.photoUrl) return null;
  return {
    id: 'gulf-photo-missing',
    severity: 'info',
    region: 'gulf',
    titleEn: 'Gulf: photo is commonly expected',
    titleAr: 'الخليج: الصورة الشخصية متوقعة في الغالب',
    bodyEn: 'Saudi, UAE, Qatar, Kuwait, Bahrain and Oman recruiters typically expect a clear professional photo on the CV.',
    bodyAr: 'الـ recruiters في السعودية والإمارات وقطر والكويت والبحرين وعُمان عادةً بيتوقعوا صورة شخصية احترافية.',
    fixHintEn: 'Open the Header section and add a recent professional headshot.',
    fixHintAr: 'افتح قسم الـ Header وضيف صورة شخصية احترافية حديثة.',
  };
}

/** Western market + photo present → discrimination-law blocker. */
function ruleWesternPhotoPresent(p: Profile, market: TargetMarket): MenaWarning | null {
  if (market !== 'western') return null;
  if (!p.photoUrl) return null;
  return {
    id: 'western-photo-present',
    severity: 'critical',
    region: 'western',
    titleEn: 'Western market: remove the photo',
    titleAr: 'سوق غربي: شيل الصورة',
    bodyEn: 'US, Canadian, UK and most EU recruiters discard CVs with a photo to avoid bias-claim liability — yours may not even reach the hiring manager.',
    bodyAr: 'الـ recruiters في أمريكا وكندا وبريطانيا ومعظم أوروبا بيستبعدوا الـ CVs اللي فيها صورة عشان يتجنبوا اتهامات التحيز — سيرتك ممكن تتقفل قبل ما توصل للـ hiring manager.',
    fixHintEn: 'Remove the photo from the Header for any application targeting a Western market.',
    fixHintAr: 'شيل الصورة من الـ Header قبل أي تقديم لسوق غربي.',
  };
}

/** Western + marital status set → same discrimination concern. */
function ruleWesternMaritalSet(p: Profile, market: TargetMarket): MenaWarning | null {
  if (market !== 'western') return null;
  if (!p.gcc?.maritalStatus || p.gcc.maritalStatus === 'none') return null;
  return {
    id: 'western-marital-set',
    severity: 'critical',
    region: 'western',
    titleEn: 'Western market: hide marital status',
    titleAr: 'سوق غربي: اخفي الحالة الاجتماعية',
    bodyEn: 'Including marital status on a CV is illegal to consider in US/UK/CA hiring and triggers ATS auto-reject patterns at large firms.',
    bodyAr: 'ذكر الحالة الاجتماعية ممنوع قانونيًا اعتباره في التوظيف بأمريكا/بريطانيا/كندا، ولـكتير من الشركات الكبيرة فيه auto-reject.',
    fixHintEn: 'Switch the GCC personal info block off for the Western variant of this CV.',
    fixHintAr: 'اقفل بلوك المعلومات الشخصية الخليجية للنسخة الغربية من السيرة.',
  };
}

/** Western + DOB set → age-discrimination concern. */
function ruleWesternDobSet(p: Profile, market: TargetMarket): MenaWarning | null {
  if (market !== 'western') return null;
  if (!p.gcc?.gregorianDateOfBirth && !p.gcc?.hijriDateOfBirth) return null;
  return {
    id: 'western-dob-set',
    severity: 'critical',
    region: 'western',
    titleEn: 'Western market: hide date of birth',
    titleAr: 'سوق غربي: اخفي تاريخ الميلاد',
    bodyEn: 'Date of birth is a protected attribute under age-discrimination law in US/UK/CA — most Western CVs omit it entirely.',
    bodyAr: 'تاريخ الميلاد بند محمي تحت قوانين التمييز العمري في أمريكا/بريطانيا/كندا — معظم السير الغربية مش بتذكره أصلًا.',
    fixHintEn: 'Hide the date-of-birth fields from the Western variant.',
    fixHintAr: 'اخفي خانات تاريخ الميلاد من النسخة الغربية.',
  };
}

/** Gulf + nationality field empty in GCC info → less recruiter signal. */
function ruleGulfNationalityEmpty(p: Profile, market: TargetMarket): MenaWarning | null {
  if (market !== 'gulf') return null;
  const nat = p.gcc?.nationality;
  if (nat && (nat.en?.trim() || nat.ar?.trim())) return null;
  return {
    id: 'gulf-nationality-empty',
    severity: 'info',
    region: 'gulf',
    titleEn: 'Gulf: add your nationality',
    titleAr: 'الخليج: ضيف الجنسية',
    bodyEn: 'Gulf recruiters routinely filter by nationality (visa-eligibility + Saudization rules). Leaving this blank means losing the local-eligibility signal.',
    bodyAr: 'الـ recruiters في الخليج بيـفلتروا بالجنسية (تأشيرة + قواعد التوطين). تركها فاضية بيخسّرك إشارة الأهلية المحلية.',
    fixHintEn: 'Set Profile → GCC info → Nationality.',
    fixHintAr: 'افتح Profile → GCC info → الجنسية.',
  };
}

/** Gulf + nationality says Saudi/Emirati but saudizationCategory='none'. */
function ruleGulfSaudizationMissing(p: Profile, market: TargetMarket): MenaWarning | null {
  if (market !== 'gulf') return null;
  const sat = p.gcc?.saudizationCategory ?? 'none';
  if (sat !== 'none') return null;
  const nat = normalizeArabic(
    (p.gcc?.nationality?.en ?? '') + ' ' + (p.gcc?.nationality?.ar ?? ''),
  ).toLowerCase();
  if (!/saudi|emirat|سعودي|امارات|gcc|gulf|خليج/.test(nat)) return null;
  return {
    id: 'gulf-saudization-missing',
    severity: 'important',
    region: 'gulf',
    titleEn: 'Gulf: mark your Saudization / GCC category',
    titleAr: 'الخليج: حدّد فئة السعودة / GCC',
    bodyEn: 'Your nationality looks GCC but Saudization category is "none". Saudi/Emirati nationals get a direct hiring-quota advantage — mark this explicitly.',
    bodyAr: 'جنسيتك خليجية بس فئة السعودة "لا شيء". السعوديين/الإماراتيين بياخدوا أفضلية مباشرة في حصص التوظيف — حدّدها بوضوح.',
    fixHintEn: 'Profile → GCC info → Saudization category → "Saudi" or "Gulf".',
    fixHintAr: 'Profile → GCC info → فئة السعودة → "سعودي" أو "خليجي".',
  };
}

/**
 * Computed total years of experience vs anything the summary claims.
 * Catches the "I have 10 years experience" line when the dates add up to 4.
 * Heuristic — we extract any "N years" or "X سنة" mention from the summary
 * and compare to the sum of experience date ranges.
 */
function ruleYearsMath(p: Profile): MenaWarning | null {
  if (!p.experiences || p.experiences.length === 0) return null;
  // Merge overlapping [start,end] month intervals before summing so CONCURRENT
  // roles (full-time + a side consultancy) aren't double-counted — that used to
  // inflate the computed total and falsely accuse an honest user of exaggeration.
  const intervals = p.experiences
    .map((exp): [number, number] | null => {
      const sm = parseMonths(exp.startDate);
      const em = exp.isCurrent
        ? new Date().getUTCFullYear() * 12 + new Date().getUTCMonth()
        : parseMonths(exp.endDate);
      return sm != null && em != null && em > sm ? [sm, em] : null;
    })
    .filter((x): x is [number, number] => x !== null)
    .sort((a, b) => a[0] - b[0]);
  let totalMonths = 0;
  let mergeStart = -1;
  let mergeEnd = -1;
  for (const [s, e] of intervals) {
    if (mergeStart < 0) { mergeStart = s; mergeEnd = e; continue; }
    if (s <= mergeEnd) { mergeEnd = Math.max(mergeEnd, e); }
    else { totalMonths += mergeEnd - mergeStart; mergeStart = s; mergeEnd = e; }
  }
  if (mergeStart >= 0) totalMonths += mergeEnd - mergeStart;
  if (totalMonths < 12) return null;
  const computedYears = Math.round((totalMonths / 12) * 10) / 10;

  const summary = toAsciiDigits((p.summary?.en ?? '') + ' ' + (p.summary?.ar ?? ''));
  const matches = summary.match(/(\d+)\s*\+?\s*(years|year|سنوات|سنة)/i);
  if (!matches) return null;
  const claimed = parseInt(matches[1], 10);
  if (!Number.isFinite(claimed)) return null;
  // Only warn about real OVER-claiming (claimed clearly exceeds computed). Never
  // warn when the dates cover more than claimed (gaps / under-selling is not a
  // trust risk and shouldn't nag).
  if (claimed - computedYears < 1) return null;
  return {
    id: 'years-math-mismatch',
    severity: 'important',
    region: 'universal',
    titleEn: `Summary claims ${claimed}y experience but dates add up to ${computedYears}y`,
    titleAr: `الملخص بيقول خبرة ${claimed} سنة بس التواريخ بتطلع ${computedYears} سنة`,
    bodyEn: 'A recruiter who notices the gap reads it as exaggeration — that\'s an instant trust break. Either correct the summary or add the missing roles to your experience list.',
    bodyAr: 'الـ recruiter اللي ياخد باله من الفرق هيقراه على إنه مبالغة — وده break فوري للثقة. صحّح الملخص أو ضيف الخبرات الناقصة.',
  };
}

function parseMonths(d: string): number | null {
  if (!d || typeof d !== 'string') return null;
  const m = d.match(/^(\d{4})(?:-(\d{1,2}))?/);
  if (!m) return null;
  const year = parseInt(m[1], 10);
  const month = m[2] ? Math.max(1, Math.min(12, parseInt(m[2], 10))) : 1;
  if (!Number.isFinite(year)) return null;
  return year * 12 + (month - 1);
}

/** Tech skills written in Arabic letters (e.g., "بايثون") — MENA convention is Latin. */
function ruleTechSkillsArabicized(p: Profile): MenaWarning | null {
  if (!p.skills || p.skills.length === 0) return null;
  const TECH_AR = [
    'بايثون',     // Python
    'جافا سكريبت',
    'جافاسكريبت',
    'ريأكت',     // React
    'ريكت',
    'نود',       // Node
    'دوكر',      // Docker
    'كوبرنيتس',  // Kubernetes
  ];
  const hits = p.skills.filter((s) => {
    const ar = s.name?.ar ?? '';
    return TECH_AR.some((t) => ar.includes(t));
  });
  if (hits.length === 0) return null;
  return {
    id: 'tech-skills-arabicized',
    severity: 'info',
    region: 'universal',
    titleEn: `${hits.length} tech skill${hits.length === 1 ? '' : 's'} written in Arabic letters`,
    titleAr: `${hits.length} مهارة تقنية مكتوبة بحروف عربية`,
    bodyEn: 'MENA convention is to keep tech names in Latin even on Arabic CVs ("Python" not "بايثون"). ATS keyword matching also fails on the Arabic spelling.',
    bodyAr: 'العادة في الـ MENA إن أسماء التكنولوجيا تفضل بحروف لاتينية حتى في الـ CV العربي ("Python" مش "بايثون"). الـ ATS بيـ fail على المطابقة العربية كمان.',
    fixHintEn: 'Switch the skill name to its Latin spelling (Python, React, Node.js).',
    fixHintAr: 'غيّر اسم المهارة للنسخة اللاتينية (Python, React, Node.js).',
  };
}

/** Generic LinkedIn URL with autogenerated suffix (e.g., john-1ab2c3) → polish. */
function ruleLinkedinUrl(p: Profile): MenaWarning | null {
  const url = (p.contact?.linkedin ?? '').trim();
  if (!url) return null;
  // Look for the random-char tail LinkedIn assigns by default: e.g., "/in/john-12a4b5"
  if (!/linkedin\.com\/in\/[\w-]+/i.test(url)) return null;
  if (/\/in\/[a-z]+-\d+[a-z0-9]*/i.test(url)) {
    return {
      id: 'linkedin-default-url',
      severity: 'info',
      region: 'universal',
      titleEn: 'LinkedIn URL still uses the autogenerated suffix',
      titleAr: 'لينكدإن لسه شغّال على الـ URL العشوائي',
      bodyEn: 'The "-1a2b3c" tail screams "default profile." A clean custom URL (linkedin.com/in/your-name) signals you actually use the platform.',
      bodyAr: 'الـ "-1a2b3c" الأخير بيقول "حساب افتراضي." URL مخصص نضيف (linkedin.com/in/your-name) بيقول إنك فعلاً بتستخدم المنصة.',
      fixHintEn: 'LinkedIn → Edit profile URL → set a clean handle.',
      fixHintAr: 'LinkedIn → Edit profile URL → اعمل handle نضيف.',
    };
  }
  return null;
}

// ============================================
// Public entry point
// ============================================

export function analyzeMenaCompliance(
  profile: Profile,
  targetMarket: TargetMarket,
): MenaWarning[] {
  // Universal checks first (run regardless of market).
  const all: Array<MenaWarning | null> = [
    rulePhoneCountryCode(profile),
    ruleYearsMath(profile),
    ruleLinkedinUrl(profile),
    ruleTechSkillsArabicized(profile),
    // Market-conditional rules.
    ruleEgyptMilitary(profile, targetMarket),
    ruleGulfPhotoMissing(profile, targetMarket),
    ruleGulfNationalityEmpty(profile, targetMarket),
    ruleGulfSaudizationMissing(profile, targetMarket),
    ruleWesternPhotoPresent(profile, targetMarket),
    ruleWesternMaritalSet(profile, targetMarket),
    ruleWesternDobSet(profile, targetMarket),
  ];
  // Sort critical → important → info so the panel renders blockers first.
  const order: Record<MenaSeverity, number> = { critical: 0, important: 1, info: 2 };
  return all
    .filter((w): w is MenaWarning => w != null)
    .sort((a, b) => order[a.severity] - order[b.severity]);
}

/** Summary counter — used by the toolbar badge. */
export function countBySeverity(warnings: MenaWarning[]): Record<MenaSeverity, number> {
  return warnings.reduce(
    (acc, w) => {
      acc[w.severity] += 1;
      return acc;
    },
    { critical: 0, important: 0, info: 0 } as Record<MenaSeverity, number>,
  );
}
