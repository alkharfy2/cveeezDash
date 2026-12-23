/**
 * B4 — where a job is (PLAN.md v1.4 §4 B4, reviews W15/X8).
 *
 * Locations arrive as Arabic or English free text («مدينه نصر، المنطقة الأولى», "6th of October").
 * A district gazetteer gives the GOVERNORATE and the METRO AREA separately: an engineer in Nasr City
 * (Cairo) commutes to 6 October (Giza), so matching works on the metro area, while seat and supply
 * reports can still split by governorate. Ambiguous or non-Egypt text yields null — never a guess.
 */
import { normalizeText } from '@/lib/funnel/arabic';

export const GOVERNORATE_IDS = [
  'cairo', 'giza', 'qalyubia', 'alexandria', 'sharqia', 'suez', 'ismailia', 'port_said',
  'dakahlia', 'gharbia', 'monufia', 'beheira', 'red_sea', 'south_sinai', 'damietta',
  // Added 2026-11-22 (owner's simulator test: «سوهاج» was unknown) — all 27 governorates are now covered.
  'kafr_el_sheikh', 'fayoum', 'beni_suef', 'minya', 'assiut', 'sohag', 'qena', 'luxor', 'aswan',
  'matrouh', 'new_valley', 'north_sinai',
] as const;
export type Governorate = (typeof GOVERNORATE_IDS)[number];
export const METRO_IDS = ['greater_cairo', 'alexandria'] as const;
export type Metro = (typeof METRO_IDS)[number];

interface Entry { alias: string; gov: Governorate | null; metro: Metro | null }

const GC = 'greater_cairo' as const;
const ALX = 'alexandria' as const;

// Aliases are written in normalizeText form (ة→ه, أ/إ/آ→ا, ى→ي, lower-case, Latin digits).
const GOVERNORATES: [string[], Governorate, Metro | null][] = [
  [['القاهره', 'محافظه القاهره', 'cairo', 'cairo governorate'], 'cairo', GC],
  [['الجيزه', 'جيزه', 'محافظه الجيزه', 'giza'], 'giza', GC],
  [['القليوبيه', 'qalyubia'], 'qalyubia', null],
  [['الاسكندريه', 'اسكندريه', 'محافظه الاسكندريه', 'alexandria', 'alex'], 'alexandria', ALX],
  [['الشرقيه', 'sharqia'], 'sharqia', null],
  [['السويس', 'suez'], 'suez', null],
  [['الاسماعيليه', 'ismailia'], 'ismailia', null],
  [['بورسعيد', 'port said'], 'port_said', null],
  [['الدقهليه', 'dakahlia'], 'dakahlia', null],
  [['الغربيه', 'gharbia'], 'gharbia', null],
  [['المنوفيه', 'monufia'], 'monufia', null],
  [['البحيره', 'beheira'], 'beheira', null],
  [['البحر الاحمر', 'البحرالاحمر', 'red sea'], 'red_sea', null],
  [['جنوب سينا', 'جنوبسينا', 'south sinai'], 'south_sinai', null],
  [['دمياط', 'damietta'], 'damietta', null],
  [['كفر الشيخ', 'كفرالشيخ', 'محافظه كفر الشيخ', 'kafr el sheikh', 'kafr elsheikh'], 'kafr_el_sheikh', null],
  [['الفيوم', 'فيوم', 'محافظه الفيوم', 'fayoum', 'faiyum', 'el fayoum'], 'fayoum', null],
  [['بني سويف', 'بنيسويف', 'محافظه بني سويف', 'beni suef', 'beni sweif'], 'beni_suef', null],
  [['المنيا', 'منيا', 'محافظه المنيا', 'minya', 'el minya'], 'minya', null],
  [['اسيوط', 'محافظه اسيوط', 'assiut', 'asyut'], 'assiut', null],
  [['سوهاج', 'محافظه سوهاج', 'sohag', 'suhag'], 'sohag', null],
  [['قنا', 'محافظه قنا', 'qena'], 'qena', null],
  [['الاقصر', 'محافظه الاقصر', 'luxor'], 'luxor', null],
  [['اسوان', 'محافظه اسوان', 'aswan'], 'aswan', null],
  [['مطروح', 'محافظه مطروح', 'matrouh'], 'matrouh', null],
  [['الوادي الجديد', 'الواديالجديد', 'new valley'], 'new_valley', null],
  [['شمال سينا', 'شمالسينا', 'north sinai'], 'north_sinai', null],
];

/** Only governorate-level names; town/district residency must stay a customer question. */
export const GOVERNORATE_ALIASES: ReadonlySet<string> = new Set(GOVERNORATES.flatMap(([aliases]) => aliases));

const RAW: [string[], Governorate | null, Metro | null][] = [
  ...GOVERNORATES,
  // Cairo districts
  [['القاهره الجديده', 'new cairo', 'التجمع', 'التجمع الخامس', 'التجمع الاول', 'التجمع الثالث', 'fifth settlement', 'tagamoa', 'القطاميه', 'katameya'], 'cairo', GC],
  [['15 مايو', 'المنيل', 'المطريه'], 'cairo', GC],
  [['مدينه نصر', 'nasr city'], 'cairo', GC],
  [['مصر الجديده', 'heliopolis', 'النزهه', 'شيراتون'], 'cairo', GC],
  [['المعادي', 'maadi', 'طره', 'حلوان', 'helwan', 'المقطم', 'mokattam'], 'cairo', GC],
  [['الشروق', 'el shorouk', 'shorouk', 'مدينه بدر', 'badr city', 'مدينتي', 'madinaty', 'الرحاب', 'rehab'], 'cairo', GC],
  [['العاصمه الاداريه', 'العاصمه الاداريه الجديده', 'new administrative capital', 'nac'], 'cairo', GC],
  [['وسط البلد', 'downtown', 'الزمالك', 'zamalek', 'جاردن سيتي', 'garden city', 'شبرا', 'العباسيه', 'عين شمس', 'المرج', 'مدينه السلام', 'حدائق الزيتون'], 'cairo', GC],
  // Giza governorate
  [['فيصل', 'new giza'], 'giza', GC],
  [['6 اكتوبر', 'مدينه 6 اكتوبر', 'السادس من اكتوبر', 'مدينه اكتوبر', '6th of october', '6 october', 'october city', 'sixth of october'], 'giza', GC],
  [['الشيخ زايد', 'sheikh zayed', 'el sheikh zayed'], 'giza', GC],
  [['القريه الذكيه', 'smart village'], 'giza', GC],
  [['الدقي', 'dokki', 'حي المهندسين', 'المهندسين الجيزه', 'mohandessin', 'mohandeseen', 'الهرم', 'haram', 'العمرانيه', 'امبابه', 'imbaba', 'حدائق الاهرام', 'الوراق', 'بولاق الدكرور', 'بولاق دكرور', 'بولاق الدكرور جيزه', 'ابو رواش', 'abu rawash'], 'giza', GC],
  // Qalyubia — only its Greater-Cairo edge is in the metro
  [['العبور', 'مدينه العبور', 'obour', 'el obour', 'شبرا الخيمه', 'shubra el kheima', 'الخانكه', 'قليوب'], 'qalyubia', GC],
  [['بنها', 'benha'], 'qalyubia', null],
  // Alexandria
  [['سموحه', 'smouha', 'برج العرب', 'borg el arab', 'العامريه', 'سيدي جابر', 'المنتزه'], 'alexandria', ALX],
  // Other governorates (no metro in v1)
  [['العاشر من رمضان', '10th of ramadan', 'الزقازيق', 'zagazig'], 'sharqia', null],
  [['العين السخنه', 'ain sokhna', 'السخنه', 'sokhna'], 'suez', null],
  [['المنصوره', 'mansoura'], 'dakahlia', null],
  [['طنطا', 'tanta', 'المحله', 'المحله الكبري'], 'gharbia', null],
  [['مدينه السادات', 'sadat city'], 'monufia', null],
  [['دمنهور'], 'beheira', null],
  [['الغردقه', 'hurghada'], 'red_sea', null],
  [['شرم الشيخ', 'sharm el sheikh'], 'south_sinai', null],
  [['دسوق'], 'kafr_el_sheikh', null],
  [['بني سويف الجديده'], 'beni_suef', null],
  [['ملوي', 'مغاغه'], 'minya', null],
  [['منفلوط', 'ديروط'], 'assiut', null],
  [['جرجا', 'طهطا', 'اخميم'], 'sohag', null],
  [['نجع حمادي'], 'qena', null],
  [['كوم امبو'], 'aswan', null],
  [['مرسي مطروح', 'marsa matrouh', 'العلمين', 'العلمين الجديده', 'new alamein', 'alamein'], 'matrouh', null],
  [['الخارجه', 'kharga'], 'new_valley', null],
  [['العريش', 'arish', 'el arish'], 'north_sinai', null],
];

const NON_EGYPT = [
  'السعوديه', 'الرياض', 'جده', 'الدمام', 'مكه المكرمه', 'المدينه المنوره', 'دبي', 'ابوظبي', 'ابو ظبي', 'الشارقه',
  'الامارات', 'قطر', 'الدوحه', 'الكويت', 'البحرين', 'عمان', 'مسقط', 'الاردن', 'لبنان', 'العراق', 'ليبيا',
  'طرابلس', 'بنغازي', 'بغداد', 'بيروت', 'المنامه', 'مكه',
  'saudi', 'ksa', 'riyadh', 'jeddah', 'dammam', 'dubai', 'abu dhabi', 'sharjah', 'uae', 'qatar', 'doha',
  'kuwait', 'bahrain', 'oman', 'muscat', 'jordan', 'amman', 'lebanon', 'iraq', 'libya',
  'united arab emirates', 'abudhabi', 'mecca', 'makkah', 'medina', 'madinah', 'tripoli', 'benghazi', 'baghdad', 'beirut', 'manama',
];
// Most clauses in a full description contain no foreign name. Skip the per-mention cue checks for those.
const FOREIGN_NAME = new RegExp(NON_EGYPT.join('|'), 'u');

const ENTRIES: Entry[] = RAW.flatMap(([aliases, gov, metro]) => aliases.map((alias) => ({ alias, gov, metro })))
  // Longest first, so «القاهره الجديده» wins over «القاهره» and «شبرا الخيمه» over «شبرا».
  .sort((a, b) => b.alias.length - a.alias.length);

export interface PlaceResult {
  governorate: Governorate | null;
  metro: Metro | null;
  /** The text names only a place outside Egypt — never matched to an Egyptian city. */
  nonEgypt: boolean;
  /** Egyptian AND foreign work places both named, or the posting's workplace contradicts the source (S2#10): never allocated. */
  conflict: boolean;
  matched: string[];
}

// «للقاهرة» = ل + القاهرة with the alef dropped. Restored ONLY for place stems — «للمهندسين» ("for
// engineers") must not become the district «المهندسين» (review G3).
const LL_PLACE_STEMS = 'قاهره|جيزه|اسكندريه|اسماعيليه|سويس|منصوره|غردقه|شرقيه|قليوبيه|منوفيه|بحيره|دقهليه|غربيه|عاصمه|تجمع|معادي|مقطم|عبور|شروق|رحاب|زقازيق';
const LL_RE = new RegExp(`(^| )(?:و|ف)?لل(?=(?:${LL_PLACE_STEMS})(?: |$))`, 'gu');

function clean(text: string): string {
  const t = normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  // Attached Arabic prepositions/conjunctions: «بالقاهرة», «والجيزة», «بمدينة نصر» → split them off.
  return ` ${t.replace(LL_RE, '$1ال').replace(/(^| )(?:و|ب|ل|ف|وب|ول|فب)(?=(?:ال|مدينه )\p{L})/gu, '$1')} `;
}

// Is a foreign country/city named as the WORK PLACE? Judged per clause (reviews G5, P15, Q4):
//  • a street/square named after a country is an Egyptian address: «شارع العراق», "Lebanon Square";
//  • a clause about EXPERIENCE with no work-place wording is a requirement: «يفضل خبرة سابقة في السعودية»;
//  • an explicit work-place phrase always counts: "Work in Riyadh", «للعمل في الرياض».
const STREET_BEFORE = new Set(['شارع', 'ميدان', 'برج', 'كورنيش', 'مول', 'كمبوند']);
const STREET_AFTER = new Set(['square', 'sq', 'street', 'st', 'road', 'rd', 'tower', 'mall', 'compound']);
const EXPERIENCE_WORDS = new Set(['خبره', 'خبرات', 'سابقه', 'experience', 'exp', 'worked']);
const WORKPLACE_WORDS = new Set(['للعمل', 'العمل', 'عمل', 'work', 'working', 'based', 'location', 'مقر', 'مكان', 'موقع', 'relocate', 'relocation', 'onsite']);
/** "work"/"working"/«العمل» right after an experience word describe the experience, not the job (B4-S1). */
const WORK_VERBS = new Set(['work', 'working', 'العمل', 'عمل']);
const CLAUSE_SPLIT = /[.!?;؛\n\r|•]+|\s[-–—]\s|[–—]/u;
const LOOKBACK = 6;

/**
 * Per mention of a foreign place, the NEAREST cue in the 6 words before it decides (review B3-R3):
 * a work-place word ("Work in Riyadh", «للعمل في الرياض») → it is the work place; an experience word
 * («خبرة سابقة في السعودية», "Location: Cairo, experience in Saudi Arabia") → a requirement; no cue → it
 * is a place named in the post, so it counts. Streets named after countries never count.
 */
function foreignWorkPlace(rawText: string): boolean {
  for (const part of rawText.split(CLAUSE_SPLIT)) {
    const clause = clean(part);
    if (!FOREIGN_NAME.test(clause)) continue;
    const words = clause.trim().split(' ');
    for (const w of NON_EGYPT) {
      const wl = w.split(' ').length;
      for (let i = 0; i + wl <= words.length; i++) {
        if (words.slice(i, i + wl).join(' ') !== w
          && !(wl === 1 && ['ب', 'ل', 'و', 'ف', 'وب', 'ول', 'فب'].some((prefix) => words[i] === `${prefix}${w}`))) continue;
        if (STREET_BEFORE.has(words[i - 1] ?? '') || STREET_AFTER.has(words[i + wl] ?? '')) continue;
        // «مواسير قطر 500 مم» describes a diameter.
        if (w === 'قطر' && /^\d/u.test(words[i + 1] ?? '')) continue;
        let cue: 'work' | 'exp' | null = null;
        for (let j = i - 1; j >= Math.max(0, i - LOOKBACK); j--) {
          if (WORKPLACE_WORDS.has(words[j])) {
            // «خبرة العمل في السعودية», "experience working on Saudi projects" → experience.
            cue = WORK_VERBS.has(words[j]) && EXPERIENCE_WORDS.has(words[j - 1] ?? '') ? 'exp' : 'work';
            break;
          }
          if (EXPERIENCE_WORDS.has(words[j])) { cue = 'exp'; break; }
        }
        if (cue === 'exp') continue;
        return true;
      }
    }
  }
  return false;
}

/** Keep title and body cues independent, including when rechecking legacy postings. */
export function hasForeignWorkplace(title: unknown, description: unknown): boolean {
  return (typeof title === 'string' && foreignWorkPlace(title))
    || (typeof description === 'string' && foreignWorkPlace(description));
}

export function resolvePlace(text: string | null | undefined): PlaceResult {
  const none: PlaceResult = { governorate: null, metro: null, nonEgypt: false, conflict: false, matched: [] };
  if (!text) return none;
  let t = clean(text);
  const foreign = foreignWorkPlace(text);
  const hits: Entry[] = [];
  for (const e of ENTRIES) {
    const needle = ` ${e.alias} `;
    if (!t.includes(needle)) continue;
    hits.push(e);
    t = t.split(needle).join(' | '); // consume it so a shorter alias inside can't match again
  }
  const matched = hits.map((h) => h.alias);
  if (foreign && hits.length > 0) return { governorate: null, metro: null, nonEgypt: false, conflict: true, matched };
  if (foreign) return { governorate: null, metro: null, nonEgypt: true, conflict: false, matched };
  if (hits.length === 0) return none;
  const govs = new Set(hits.map((h) => h.gov));
  const metros = new Set(hits.map((h) => h.metro));
  return {
    governorate: govs.size === 1 ? [...govs][0] : null,
    metro: metros.size === 1 ? [...metros][0] : null,
    nonEgypt: false,
    conflict: false,
    matched,
  };
}

// Review round 2, S2#10: explicit workplace wording only. Office, history and «based in» company mentions stay out.
const WORKPLACE_PHRASE_RE = new RegExp([
  String.raw`(?:work(?:ing)?\s+location|job\s+location|location\s+of\s+work|place\s+of\s+work|work\s*place|on-?site\s+(?:in|at))`,
  String.raw`(?:(?:مكان|مقر|موقع)\s+(?:العمل|الشغل))`,
].map((x) => `${x}\\s*[:\\-–]?\\s*([^\\n.;،|]{2,60})`).join('|'), 'giu');

/**
 * The source's structured location against the posting's own workplace: the title («Accountant – Alexandria
 * Branch») and explicit workplace phrases («Work location: Alexandria», «مكان العمل: الإسكندرية»). Contradicting
 * evidence in the same metro refines the governorate; another metro (or evidence naming two governorates) is a
 * conflict, so the job is withheld rather than matched on the source's guess.
 */
export function reconcileWorkplace(structured: PlaceResult, title: string, description: string): PlaceResult {
  if (structured.nonEgypt || structured.conflict) return structured;
  if (hasForeignWorkplace(title, description)) {
    const conflict = structured.governorate !== null || structured.metro !== null || structured.matched.length > 0;
    return { ...structured, governorate: null, metro: null, nonEgypt: !conflict, conflict };
  }
  if (structured.governorate === null) return structured;
  const evidence = [title, ...[...description.matchAll(WORKPLACE_PHRASE_RE)].map((m) => m[1] ?? m[2] ?? '')];
  const found = evidence.map((text) => resolvePlace(text)).filter((p) => !p.nonEgypt && !p.conflict && p.governorate !== null);
  const govs = new Set(found.map((p) => p.governorate));
  if (!govs.size || (govs.size === 1 && govs.has(structured.governorate))) return structured;
  const conflict: PlaceResult = { governorate: null, metro: null, nonEgypt: false, conflict: true,
    matched: [...new Set([...structured.matched, ...found.flatMap((p) => p.matched)])] };
  if (govs.size > 1) return conflict;
  const place = found[0];
  return place.metro !== null && place.metro === structured.metro ? { ...place, matched: [...new Set([...structured.matched, ...place.matched])] } : conflict;
}

/** Does a job in `job` serve a customer who chose `customer`? Same metro area, unless restricted. */
export function placeMatches(
  customer: { metro: Metro | null; governorate: Governorate | null; restrictToGovernorate?: boolean },
  job: PlaceResult,
): boolean {
  if (job.nonEgypt || job.conflict) return false;
  if (customer.restrictToGovernorate) return customer.governorate !== null && job.governorate === customer.governorate;
  if (customer.metro) return job.metro === customer.metro;
  return customer.governorate !== null && job.governorate === customer.governorate;
}
