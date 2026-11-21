/**
 * B4 — where a job is (PLAN.md v1.4 §4 B4, reviews W15/X8).
 *
 * Locations arrive as Arabic or English free text («مدينه نصر، المنطقة الأولى», "6th of October").
 * A district gazetteer gives the GOVERNORATE and the METRO AREA separately: an engineer in Nasr City
 * (Cairo) commutes to 6 October (Giza), so matching works on the metro area, while seat and supply
 * reports can still split by governorate. Ambiguous or non-Egypt text yields null — never a guess.
 */
import { normalizeText } from '@/lib/funnel/arabic';

export type Governorate =
  | 'cairo' | 'giza' | 'qalyubia' | 'alexandria' | 'sharqia' | 'suez' | 'ismailia' | 'port_said'
  | 'dakahlia' | 'gharbia' | 'monufia' | 'beheira' | 'red_sea' | 'south_sinai' | 'damietta';
export type Metro = 'greater_cairo' | 'alexandria';

interface Entry { alias: string; gov: Governorate | null; metro: Metro | null }

const GC = 'greater_cairo' as const;
const ALX = 'alexandria' as const;

// Aliases are written in normalizeText form (ة→ه, أ/إ/آ→ا, ى→ي, lower-case, Latin digits).
const RAW: [string[], Governorate | null, Metro | null][] = [
  // Cairo governorate
  [['القاهره', 'محافظه القاهره', 'cairo', 'cairo governorate'], 'cairo', GC],
  [['القاهره الجديده', 'new cairo', 'التجمع', 'التجمع الخامس', 'التجمع الاول', 'fifth settlement', 'tagamoa'], 'cairo', GC],
  [['مدينه نصر', 'nasr city'], 'cairo', GC],
  [['مصر الجديده', 'heliopolis', 'النزهه', 'شيراتون'], 'cairo', GC],
  [['المعادي', 'maadi', 'طره', 'حلوان', 'helwan', 'المقطم', 'mokattam'], 'cairo', GC],
  [['الشروق', 'el shorouk', 'shorouk', 'مدينه بدر', 'badr city', 'مدينتي', 'madinaty', 'الرحاب', 'rehab'], 'cairo', GC],
  [['العاصمه الاداريه', 'العاصمه الاداريه الجديده', 'new administrative capital', 'nac'], 'cairo', GC],
  [['وسط البلد', 'downtown', 'الزمالك', 'zamalek', 'جاردن سيتي', 'garden city', 'شبرا', 'العباسيه', 'عين شمس', 'المرج', 'مدينه السلام', 'حدائق الزيتون'], 'cairo', GC],
  // Giza governorate
  [['الجيزه', 'جيزه', 'محافظه الجيزه', 'giza'], 'giza', GC],
  [['6 اكتوبر', 'مدينه 6 اكتوبر', 'السادس من اكتوبر', 'مدينه اكتوبر', '6th of october', '6 october', 'october city', 'sixth of october'], 'giza', GC],
  [['الشيخ زايد', 'sheikh zayed', 'el sheikh zayed'], 'giza', GC],
  [['القريه الذكيه', 'smart village'], 'giza', GC],
  [['الدقي', 'dokki', 'المهندسين', 'mohandessin', 'الهرم', 'haram', 'العمرانيه', 'امبابه', 'imbaba', 'حدائق الاهرام', 'الوراق', 'بولاق الدكرور', 'ابو رواش', 'abu rawash'], 'giza', GC],
  // Qalyubia — only its Greater-Cairo edge is in the metro
  [['العبور', 'مدينه العبور', 'obour', 'el obour', 'شبرا الخيمه', 'shubra el kheima', 'الخانكه', 'قليوب'], 'qalyubia', GC],
  [['القليوبيه', 'qalyubia', 'بنها', 'benha'], 'qalyubia', null],
  // Alexandria
  [['الاسكندريه', 'اسكندريه', 'محافظه الاسكندريه', 'alexandria', 'alex', 'سموحه', 'smouha', 'برج العرب', 'borg el arab', 'العامريه', 'سيدي جابر', 'المنتزه'], 'alexandria', ALX],
  // Other governorates (no metro in v1)
  [['الشرقيه', 'sharqia', 'العاشر من رمضان', '10th of ramadan', 'الزقازيق', 'zagazig'], 'sharqia', null],
  [['السويس', 'suez', 'العين السخنه', 'ain sokhna', 'السخنه', 'sokhna'], 'suez', null],
  [['الاسماعيليه', 'ismailia'], 'ismailia', null],
  [['بورسعيد', 'port said'], 'port_said', null],
  [['المنصوره', 'mansoura', 'الدقهليه', 'dakahlia'], 'dakahlia', null],
  [['طنطا', 'tanta', 'الغربيه', 'gharbia', 'المحله', 'المحله الكبري'], 'gharbia', null],
  [['المنوفيه', 'monufia', 'مدينه السادات', 'sadat city'], 'monufia', null],
  [['البحيره', 'beheira', 'دمنهور'], 'beheira', null],
  [['الغردقه', 'hurghada', 'البحر الاحمر', 'red sea'], 'red_sea', null],
  [['شرم الشيخ', 'sharm el sheikh', 'جنوب سيناء'], 'south_sinai', null],
  [['دمياط', 'damietta'], 'damietta', null],
];

const NON_EGYPT = [
  'السعوديه', 'الرياض', 'جده', 'الدمام', 'الخبر', 'مكه', 'المدينه المنوره', 'دبي', 'ابوظبي', 'ابو ظبي', 'الشارقه',
  'الامارات', 'قطر', 'الدوحه', 'الكويت', 'البحرين', 'عمان', 'مسقط', 'الاردن', 'لبنان', 'العراق', 'ليبيا',
  'saudi', 'ksa', 'riyadh', 'jeddah', 'dammam', 'dubai', 'abu dhabi', 'sharjah', 'uae', 'qatar', 'doha',
  'kuwait', 'bahrain', 'oman', 'muscat', 'jordan', 'amman', 'lebanon', 'iraq', 'libya',
];

const ENTRIES: Entry[] = RAW.flatMap(([aliases, gov, metro]) => aliases.map((alias) => ({ alias, gov, metro })))
  // Longest first, so «القاهره الجديده» wins over «القاهره» and «شبرا الخيمه» over «شبرا».
  .sort((a, b) => b.alias.length - a.alias.length);

export interface PlaceResult {
  governorate: Governorate | null;
  metro: Metro | null;
  /** The text names a place outside Egypt — never matched to an Egyptian city. */
  nonEgypt: boolean;
  matched: string[];
}

function clean(text: string): string {
  const t = normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  // Attached Arabic prepositions/conjunctions: «بالقاهرة», «والجيزة», «بمدينة نصر» → split them off.
  // «للإسكندرية» = ل + الإسكندرية with the alef dropped → restore «ال».
  return ` ${t.replace(/(^| )(?:و|ف)?لل(?=\p{L}{3})/gu, '$1ال').replace(/(^| )(?:و|ب|ل|ف|وب|ول|فب)(?=(?:ال|مدينه )\p{L})/gu, '$1')} `;
}

export function resolvePlace(text: string | null | undefined): PlaceResult {
  const none: PlaceResult = { governorate: null, metro: null, nonEgypt: false, matched: [] };
  if (!text) return none;
  let t = clean(text);
  const nonEgypt = NON_EGYPT.some((w) => t.includes(` ${w} `));
  const hits: Entry[] = [];
  for (const e of ENTRIES) {
    const needle = ` ${e.alias} `;
    if (!t.includes(needle)) continue;
    hits.push(e);
    t = t.split(needle).join(' | '); // consume it so a shorter alias inside can't match again
  }
  if (nonEgypt) return { governorate: null, metro: null, nonEgypt: true, matched: hits.map((h) => h.alias) };
  if (hits.length === 0) return none;
  const govs = new Set(hits.map((h) => h.gov));
  const metros = new Set(hits.map((h) => h.metro));
  return {
    governorate: govs.size === 1 ? [...govs][0] : null,
    metro: metros.size === 1 ? [...metros][0] : null,
    nonEgypt: false,
    matched: hits.map((h) => h.alias),
  };
}

/** Does a job in `job` serve a customer who chose `customer`? Same metro area, unless restricted. */
export function placeMatches(
  customer: { metro: Metro | null; governorate: Governorate | null; restrictToGovernorate?: boolean },
  job: PlaceResult,
): boolean {
  if (job.nonEgypt) return false;
  if (customer.restrictToGovernorate) return customer.governorate !== null && job.governorate === customer.governorate;
  if (customer.metro) return job.metro === customer.metro;
  return customer.governorate !== null && job.governorate === customer.governorate;
}
