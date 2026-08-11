/**
 * Industry intake checklists — role-specific completeness scanner.
 *
 * Encodes the "Industry Intake Checklists" from CV_Reference_Guide so the
 * editor can tell a user "you're an ICU nurse but you don't list BLS/ACLS
 * — that's a blocker for the job" without paying for an AI audit pass.
 *
 * How it works:
 *   1. `detectRole(profile)` regex-matches profile.jobTitle (+ a couple of
 *      experience signals) against role-family keyword bags. Returns a
 *      `RoleCategory` or null when nothing matches confidently — better to
 *      stay silent than to ding the user with wrong-domain warnings.
 *   2. `analyzeRoleCompleteness(profile)` looks up the matched role's
 *      checklist and emits a QualityWarning for each required item the
 *      profile is missing.
 *
 * Scope: 6 role families chosen by frequency on the platform:
 *   software-dev | data-scientist | devops | accountant |
 *   project-manager | digital-marketing | icu-nurse | design
 *
 * The intent is HIGH PRECISION over recall — only fire when the signal is
 * strong. A noisy linter that flags the wrong role kills user trust.
 */

import type { Profile } from '../schema';
import type { QualityWarning } from './bullet-quality';
import { toAsciiDigits } from '../text/metrics';

/**
 * Strip Arabic diacritics (shadda, tashkeel, tatweel) so "مطوّر" and "مطور"
 * — how everyone actually types it — match the same patterns. All Arabic
 * literals in ROLE_SPECS and the per-role checks are written WITHOUT
 * diacritics to stay symmetric with this normalization.
 */
function stripArabicDiacritics(s: string): string {
  return s.replace(/[ً-ْٰـ]/g, '');
}

// ============================================
// Role categories
// ============================================

export type RoleCategory =
  | 'software-dev'
  | 'data-scientist'
  | 'devops'
  | 'accountant'
  | 'project-manager'
  | 'digital-marketing'
  | 'icu-nurse'
  | 'design';

interface RoleSpec {
  category: RoleCategory;
  /** Bilingual display label. */
  labelEn: string;
  labelAr: string;
  /**
   * Regex hits in the jobTitle (or any experience title) that count as
   * detection signals. All patterns OR'd. Order doesn't matter.
   */
  titlePatterns: RegExp[];
  /**
   * Optional inhibitor — when this regex hits the title, do NOT classify
   * as this category (used to disambiguate, e.g. "Data Engineer" should
   * NOT be detected as Data Scientist).
   */
  titleAntiPatterns?: RegExp[];
}

const ROLE_SPECS: RoleSpec[] = [
  {
    category: 'icu-nurse',
    labelEn: 'ICU / Critical-care Nurse',
    labelAr: 'ممرض/ة العناية المركزة',
    titlePatterns: [/\bicu\b/i, /\bcritical\s*care\b/i, /عناية مركزة/, /عناية حرجة/],
    titleAntiPatterns: [/admin|clerk|secretary/i],
  },
  {
    category: 'software-dev',
    labelEn: 'Software Engineer / Developer',
    labelAr: 'مهندس/مطوّر برمجيات',
    titlePatterns: [
      /\bsoftware\s*engineer\b/i,
      /\bdeveloper\b/i,
      /\bprogrammer\b/i,
      /\bfront[- ]?end\b/i,
      /\bback[- ]?end\b/i,
      /\bfull[- ]?stack\b/i,
      /\bmobile\s*(developer|engineer)\b/i,
      /\bflutter\b/i,
      /\bandroid\b/i,
      /\bios\b/i,
      /مطور|مهندس برمجيات|مبرمج/,
    ],
    titleAntiPatterns: [/data\s*scientist|ml\s*engineer|machine\s*learning/i],
  },
  {
    category: 'data-scientist',
    labelEn: 'Data Scientist / ML Engineer',
    labelAr: 'عالم بيانات / مهندس تعلّم آلي',
    titlePatterns: [
      /\bdata\s*scientist\b/i,
      /\bml\s*engineer\b/i,
      /\bmachine\s*learning\b/i,
      /\bai\s*engineer\b/i,
      /عالم بيانات|تعلم آلي/,
    ],
  },
  {
    category: 'devops',
    labelEn: 'DevOps / Cloud / SRE',
    labelAr: 'DevOps / مهندس سحابة',
    titlePatterns: [
      /\bdevops\b/i,
      /\bsre\b/i,
      /\bsite\s*reliability\b/i,
      /\bcloud\s*engineer\b/i,
      /\bplatform\s*engineer\b/i,
    ],
  },
  {
    category: 'accountant',
    labelEn: 'Accountant / Auditor',
    labelAr: 'محاسب / مراجع',
    titlePatterns: [
      /\baccountant\b/i,
      /\bauditor\b/i,
      /\bbookkeeper\b/i,
      /محاسب|مراجع/,
    ],
    titleAntiPatterns: [/\bfinancial\s*analyst\b/i, /\baccount\s*manager\b/i],
  },
  {
    category: 'project-manager',
    labelEn: 'Project / Program Manager',
    labelAr: 'مدير مشاريع',
    titlePatterns: [
      /\bproject\s*manager\b/i,
      /\bprogram\s*manager\b/i,
      /\bscrum\s*master\b/i,
      /\bproduct\s*owner\b/i,
      /مدير مشاريع|مدير مشروع/,
    ],
    titleAntiPatterns: [/account\s*manager|product\s*manager/i],
  },
  {
    category: 'digital-marketing',
    labelEn: 'Digital Marketing Specialist',
    labelAr: 'متخصص تسويق رقمي',
    titlePatterns: [
      /\bdigital\s*marketing\b/i,
      /\bperformance\s*marketing\b/i,
      /\bgrowth\s*marketer\b/i,
      /\bsocial\s*media\s*manager\b/i,
      /\bppc\b/i,
      /\bseo\s*specialist\b/i,
      /تسويق رقمي|متخصص تسويق/,
    ],
  },
  {
    category: 'design',
    labelEn: 'Product / UX / Graphic Designer',
    labelAr: 'مصمم منتجات / تجربة المستخدم',
    titlePatterns: [
      /\bproduct\s*designer\b/i,
      /\bux\s*designer\b/i,
      /\bui\s*designer\b/i,
      /\bgraphic\s*designer\b/i,
      /\bvisual\s*designer\b/i,
      /\binteraction\s*designer\b/i,
      /مصمم/,
    ],
  },
];

// ============================================
// Detection
// ============================================

export interface DetectedRole {
  category: RoleCategory;
  labelEn: string;
  labelAr: string;
  /** Which signal fired (jobTitle vs an experience title) — for the panel hint. */
  source: 'jobTitle' | 'experience';
}

export function detectRole(profile: Profile): DetectedRole | null {
  // Diacritics stripped so "مطوّر برمجيات" and "مطور برمجيات" both detect.
  const title = stripArabicDiacritics(
    (profile.jobTitle?.en ?? '') + ' ' + (profile.jobTitle?.ar ?? ''),
  ).trim();
  const expTitles = stripArabicDiacritics(
    (profile.experiences ?? [])
      .slice(0, 3)
      .map((e) => (e.jobTitle?.en ?? '') + ' ' + (e.jobTitle?.ar ?? ''))
      .join(' '),
  );

  for (const spec of ROLE_SPECS) {
    const titleHit = spec.titlePatterns.some((p) => p.test(title));
    if (titleHit && (!spec.titleAntiPatterns || !spec.titleAntiPatterns.some((p) => p.test(title)))) {
      return {
        category: spec.category,
        labelEn: spec.labelEn,
        labelAr: spec.labelAr,
        source: 'jobTitle',
      };
    }
  }
  // Fall back to the most-recent experience titles when jobTitle is empty/vague.
  if (title.length < 4) {
    for (const spec of ROLE_SPECS) {
      const expHit = spec.titlePatterns.some((p) => p.test(expTitles));
      if (expHit && (!spec.titleAntiPatterns || !spec.titleAntiPatterns.some((p) => p.test(expTitles)))) {
        return {
          category: spec.category,
          labelEn: spec.labelEn,
          labelAr: spec.labelAr,
          source: 'experience',
        };
      }
    }
  }
  return null;
}

// ============================================
// Checklist rules per role
// ============================================

/** Helper — case-insensitive substring search across skills + certs + summary.
 *  Arabic-Indic digits are converted (٣٥ → 35) and diacritics stripped so
 *  "خفّضت الزمن ٣٥٪" clears the \d-based metric checks. */
function profileMentions(profile: Profile, pattern: RegExp): boolean {
  const haystack = stripArabicDiacritics(
    toAsciiDigits(
      [
        ...(profile.skills ?? []).map((s) => (s.name?.en ?? '') + ' ' + (s.name?.ar ?? '')),
        ...(profile.certifications ?? []).map((c) => (c.name?.en ?? '') + ' ' + (c.name?.ar ?? '')),
        profile.summary?.en ?? '',
        profile.summary?.ar ?? '',
        ...(profile.experiences ?? []).flatMap((e) =>
          e.responsibilities.map((r) => (r.en ?? '') + ' ' + (r.ar ?? '')),
        ),
      ].join(' '),
    ),
  ).toLowerCase();
  return pattern.test(haystack);
}

function warnMissingCert(role: DetectedRole, cert: string, why: string): QualityWarning {
  return {
    id: `role-missing-${role.category}-cert-${cert.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    severity: 'important',
    titleEn: `${role.labelEn}: missing "${cert}"`,
    titleAr: `${role.labelAr}: شهادة "${cert}" ناقصة`,
    bodyEn: why,
    bodyAr: why, // English-side body is fine for cert details; AR body covers above with role label.
    fixHintEn: `Add "${cert}" to the Certifications section (with date + issuer).`,
    fixHintAr: `ضيف "${cert}" في قسم الشهادات (بالتاريخ + جهة الإصدار).`,
  };
}

function warnMissingLink(
  role: DetectedRole,
  label: { en: string; ar: string },
  why: { en: string; ar: string },
): QualityWarning {
  return {
    id: `role-missing-${role.category}-link-${label.en.toLowerCase().replace(/\s+/g, '-')}`,
    severity: 'important',
    titleEn: `${role.labelEn}: ${label.en} link missing`,
    titleAr: `${role.labelAr}: لينك ${label.ar} ناقص`,
    bodyEn: why.en,
    bodyAr: why.ar,
    fixHintEn: `Add it under Contact → ${label.en}.`,
    fixHintAr: `ضيفه في Contact → ${label.ar}.`,
  };
}

function warnMissingMetricHint(
  role: DetectedRole,
  what: { en: string; ar: string },
  example: { en: string; ar: string },
): QualityWarning {
  return {
    id: `role-missing-${role.category}-metric-${what.en.toLowerCase().replace(/\s+/g, '-')}`,
    severity: 'info',
    titleEn: `${role.labelEn}: no mention of ${what.en}`,
    titleAr: `${role.labelAr}: مفيش ذكر لـ ${what.ar}`,
    bodyEn: `Recruiters in this role scan for this number — its absence reads as "no scale signal."`,
    bodyAr: `الـ recruiters في الدور ده بيدوّروا على الرقم ده — غيابه بيتقرا "مفيش إشارة scale".`,
    fixHintEn: `Add a bullet with the number, e.g.: "${example.en}".`,
    fixHintAr: `ضيف نقطة فيها الرقم، مثلاً: "${example.ar}".`,
  };
}

// ============================================
// Per-role checks
// ============================================

function checkSoftwareDev(profile: Profile, role: DetectedRole): QualityWarning[] {
  const out: QualityWarning[] = [];
  if (!profile.contact?.github?.trim()) {
    out.push(
      warnMissingLink(
        role,
        { en: 'GitHub', ar: 'GitHub' },
        {
          en: 'Software-engineering recruiters expect a GitHub link to verify code quality and recent activity. Without it, the CV reads as second-tier.',
          ar: 'الـ recruiters في البرمجيات بيتوقعوا لينك GitHub عشان يتأكدوا من جودة الكود والـ activity. غيابه بيخلي السيرة "second-tier".',
        },
      ),
    );
  }
  if (!profileMentions(profile, /\d+\s*([%٪]|x|users?|requests?|qps|tps|ms|reqs?\/sec)/i)) {
    out.push(
      warnMissingMetricHint(
        role,
        { en: 'performance / scale metrics', ar: 'أرقام الأداء / الـ scale' },
        {
          en: 'Reduced p99 latency by 35% (450ms → 290ms) on the checkout API.',
          ar: 'خفّضت زمن الـ p99 بنسبة 35% (450ms → 290ms) في الـ checkout API.',
        },
      ),
    );
  }
  return out;
}

function checkDataScientist(profile: Profile, role: DetectedRole): QualityWarning[] {
  const out: QualityWarning[] = [];
  if (!profileMentions(profile, /(accuracy|f1|auc|precision|recall|rmse|mae)/i)) {
    out.push(
      warnMissingMetricHint(
        role,
        { en: 'model-quality metrics', ar: 'أرقام جودة الموديل' },
        {
          en: 'Improved fraud-detection F1 from 0.62 to 0.81 by adding behavioural features.',
          ar: 'حسّنت F1 لكشف الاحتيال من 0.62 لـ 0.81 بإضافة features سلوكية.',
        },
      ),
    );
  }
  if (!profileMentions(profile, /\bpython\b|\bpytorch\b|\btensorflow\b|\bscikit\b|\bsklearn\b|\bpandas\b/i)) {
    out.push({
      id: `role-missing-${role.category}-ml-stack`,
      severity: 'important',
      titleEn: 'Data Scientist: no ML stack mentioned',
      titleAr: 'عالم بيانات: مفيش ML stack مذكور',
      bodyEn: 'Every ML role description filters on the stack (Python / PyTorch / TensorFlow / scikit-learn / pandas). Missing it = auto-fail at the ATS keyword stage.',
      bodyAr: 'كل وصف وظيفي ML بيـفلتر على الـ stack (Python / PyTorch / TensorFlow / scikit-learn / pandas). غيابه = auto-fail في مرحلة الـ ATS keyword.',
      fixHintEn: 'Add the libraries you actually used to the Skills section.',
      fixHintAr: 'ضيف المكتبات اللي فعلاً استخدمتها لقسم Skills.',
    });
  }
  return out;
}

function checkDevops(profile: Profile, role: DetectedRole): QualityWarning[] {
  const out: QualityWarning[] = [];
  const hasCloudCert = profileMentions(
    profile,
    /(aws\s*certified|azure\s*solutions?|google\s*cloud\s*certified|cka|ckad|ckna|terraform\s*associate)/i,
  );
  if (!hasCloudCert) {
    out.push(
      warnMissingCert(
        role,
        'AWS / Azure / GCP / Kubernetes certification',
        'DevOps job descriptions list a cloud or Kubernetes cert as a baseline filter. Without one, your CV slips below candidates who carry it.',
      ),
    );
  }
  if (!profileMentions(profile, /(uptime|mttr|deployment|cost\s*saving|reliability)/i)) {
    out.push(
      warnMissingMetricHint(
        role,
        { en: 'reliability metrics (uptime / MTTR / cost)', ar: 'أرقام الموثوقية (uptime / MTTR / cost)' },
        {
          en: 'Cut deployment time from 45min to 6min and held 99.95% uptime across 12 services.',
          ar: 'خفّضت زمن النشر من 45 دقيقة لـ 6 دقايق وحافظت على uptime 99.95% عبر 12 خدمة.',
        },
      ),
    );
  }
  return out;
}

function checkAccountant(profile: Profile, role: DetectedRole): QualityWarning[] {
  const out: QualityWarning[] = [];
  const hasFinanceCert = profileMentions(profile, /\b(cpa|cma|acca|cfa|egyca)\b/i);
  if (!hasFinanceCert) {
    out.push(
      warnMissingCert(
        role,
        'CPA / CMA / ACCA / CFA',
        'A recognized accounting certification is a hard filter for most accountant roles in MENA + global firms. Even "Pursuing CPA Level X" is better than nothing.',
      ),
    );
  }
  if (
    !profileMentions(profile, /\b(sap|oracle|quickbooks|sage|xero|odoo|tally|microsoft\s*dynamics)\b/i)
  ) {
    out.push({
      id: `role-missing-${role.category}-software`,
      severity: 'important',
      titleEn: 'Accountant: no accounting software listed',
      titleAr: 'محاسب: مفيش برامج محاسبة مذكورة',
      bodyEn: 'Accounting job descriptions filter on tool stack — SAP, Oracle, QuickBooks, Sage, Xero, Odoo, Tally. List the ones you actually use.',
      bodyAr: 'وصف وظائف المحاسبة بيـفلتر على البرامج — SAP, Oracle, QuickBooks, Sage, Xero, Odoo, Tally. اذكر اللي بتستخدمه فعلاً.',
      fixHintEn: 'Add to Skills.',
      fixHintAr: 'ضيفهم لقسم Skills.',
    });
  }
  return out;
}

function checkProjectManager(profile: Profile, role: DetectedRole): QualityWarning[] {
  const out: QualityWarning[] = [];
  const hasPmCert = profileMentions(profile, /\b(pmp|prince2|csm|psm|safe|capm)\b/i);
  if (!hasPmCert) {
    out.push(
      warnMissingCert(
        role,
        'PMP / PRINCE2 / Scrum certification',
        'PMP/PRINCE2/CSM are baseline expectations for PM roles, especially in Gulf enterprise hiring. Add even an in-progress one.',
      ),
    );
  }
  if (!profileMentions(profile, /(budget|on[\s-]*time|stakeholder|team\s*of\s*\d+|\bteam\b.+\d+)/i)) {
    out.push(
      warnMissingMetricHint(
        role,
        { en: 'project size (budget / team / on-time %)', ar: 'حجم المشروع (ميزانية / فريق / on-time %)' },
        {
          en: 'Delivered a $2.4M ERP rollout 3 weeks ahead of schedule with a 14-person cross-functional team.',
          ar: 'سلّمت ERP بـ 2.4 مليون $ قبل الموعد بـ 3 أسابيع مع فريق متعدد التخصصات من 14 شخص.',
        },
      ),
    );
  }
  return out;
}

function checkDigitalMarketing(profile: Profile, role: DetectedRole): QualityWarning[] {
  const out: QualityWarning[] = [];
  if (!profileMentions(profile, /(roas|ctr|conversion|cpa|cpl|cpc|impressions)/i)) {
    out.push(
      warnMissingMetricHint(
        role,
        { en: 'campaign performance (ROAS / CTR / CPA)', ar: 'أداء الحملات (ROAS / CTR / CPA)' },
        {
          en: 'Held ROAS at 4.8x on a $35K/mo Google Ads spend; lifted CTR from 1.2% to 2.9% via creative iteration.',
          ar: 'حافظت على ROAS 4.8x على إنفاق $35K/شهر في Google Ads، ورفعت CTR من 1.2% لـ 2.9% بـ creative iteration.',
        },
      ),
    );
  }
  if (
    !profileMentions(
      profile,
      /(meta\s*blueprint|google\s*ads\s*certified|hubspot|hootsuite)/i,
    )
  ) {
    out.push(
      warnMissingCert(
        role,
        'Meta Blueprint / Google Ads / HubSpot',
        'Digital-marketing roles filter on platform certifications — they prove you can actually run a managed account.',
      ),
    );
  }
  return out;
}

function checkIcuNurse(profile: Profile, role: DetectedRole): QualityWarning[] {
  const out: QualityWarning[] = [];
  if (!profileMentions(profile, /\bbls\b/i)) {
    out.push(
      warnMissingCert(
        role,
        'BLS (Basic Life Support)',
        'BLS is the absolute baseline for any clinical nursing role — its absence is a CV-rejector.',
      ),
    );
  }
  if (!profileMentions(profile, /\bacls\b/i)) {
    out.push(
      warnMissingCert(
        role,
        'ACLS (Advanced Cardiac Life Support)',
        'ACLS is required for any ICU/ER role; not listing it raises an immediate red flag with nursing recruiters.',
      ),
    );
  }
  if (
    !profileMentions(
      profile,
      /\b(scfhs|dha|haad|moh|prometric|dataflow|nclex)\b/i,
    )
  ) {
    out.push({
      id: `role-missing-${role.category}-license`,
      severity: 'critical',
      titleEn: 'ICU Nurse: no professional license mentioned',
      titleAr: 'ممرض/ة عناية مركزة: مفيش رخصة مهنية مذكورة',
      bodyEn: 'For Gulf hiring you need SCFHS (Saudi), DHA (Dubai), HAAD/DOH (Abu Dhabi), MOH (QA/KW), Prometric, DataFlow, or NCLEX. Without one, no Gulf hospital will look twice.',
      bodyAr: 'للتوظيف في الخليج محتاج SCFHS (السعودية)، DHA (دبي)، HAAD/DOH (أبو ظبي)، MOH (قطر/الكويت)، Prometric، DataFlow، أو NCLEX. غياب أي منهم = ولا مستشفى خليجي هيبص.',
      fixHintEn: 'Add the licence + exam date in the Certifications section.',
      fixHintAr: 'ضيف الرخصة + تاريخ الامتحان في قسم الشهادات.',
    });
  }
  return out;
}

function checkDesign(profile: Profile, role: DetectedRole): QualityWarning[] {
  const out: QualityWarning[] = [];
  if (!profile.contact?.website?.trim() && !profileMentions(profile, /(behance|dribbble|portfolio)/i)) {
    out.push(
      warnMissingLink(
        role,
        { en: 'Portfolio', ar: 'بورتفوليو' },
        {
          en: 'A designer CV without a portfolio link is an instant skip — recruiters need to see the work, not read about it.',
          ar: 'سيرة مصمم من غير لينك بورتفوليو = تخطي فوري — الـ recruiter محتاج يشوف الشغل مش يقرا عنه.',
        },
      ),
    );
  }
  if (!profileMentions(profile, /(figma|sketch|adobe|photoshop|illustrator|xd|invision)/i)) {
    out.push({
      id: `role-missing-${role.category}-tools`,
      severity: 'important',
      titleEn: 'Designer: no design tools listed',
      titleAr: 'مصمم: مفيش أدوات تصميم مذكورة',
      bodyEn: 'Design JDs filter on tools — Figma / Sketch / Adobe (Photoshop/Illustrator/XD). Naming the wrong tool is worse than naming none — be specific.',
      bodyAr: 'وصف وظائف التصميم بيـفلتر على الأدوات — Figma / Sketch / Adobe (Photoshop/Illustrator/XD). ذكر أداة غلط أسوأ من عدم الذكر — كن دقيق.',
      fixHintEn: 'Add the tools you use daily to the Skills section.',
      fixHintAr: 'ضيف الأدوات اللي بتستخدمها يومياً لقسم Skills.',
    });
  }
  return out;
}

// ============================================
// Public entry point
// ============================================

export interface RoleCompletenessReport {
  role: DetectedRole | null;
  warnings: QualityWarning[];
}

export function analyzeRoleCompleteness(profile: Profile): RoleCompletenessReport {
  const role = detectRole(profile);
  if (!role) return { role: null, warnings: [] };

  // Role advice on a nearly-empty CV is premature noise ("add p99 numbers"
  // for a doc that's just a name + title). Require at least one experience
  // with one real responsibility before firing the checklist.
  const hasRealExperience = (profile.experiences ?? []).some((e) =>
    (e.responsibilities ?? []).some((r) => (r.en ?? '').trim() || (r.ar ?? '').trim()),
  );
  if (!hasRealExperience) return { role, warnings: [] };

  let warnings: QualityWarning[] = [];
  switch (role.category) {
    case 'software-dev':
      warnings = checkSoftwareDev(profile, role);
      break;
    case 'data-scientist':
      warnings = checkDataScientist(profile, role);
      break;
    case 'devops':
      warnings = checkDevops(profile, role);
      break;
    case 'accountant':
      warnings = checkAccountant(profile, role);
      break;
    case 'project-manager':
      warnings = checkProjectManager(profile, role);
      break;
    case 'digital-marketing':
      warnings = checkDigitalMarketing(profile, role);
      break;
    case 'icu-nurse':
      warnings = checkIcuNurse(profile, role);
      break;
    case 'design':
      warnings = checkDesign(profile, role);
      break;
  }
  return { role, warnings };
}
