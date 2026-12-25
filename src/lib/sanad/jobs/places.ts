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
  [['القليوبيه', 'qalyubia', 'qalubia', 'qaliubiya', 'kalyubia'], 'qalyubia', null],
  [['الاسكندريه', 'اسكندريه', 'محافظه الاسكندريه', 'alexandria', 'alex'], 'alexandria', ALX],
  [['الشرقيه', 'sharqia', 'sharkia', 'sharqeya'], 'sharqia', null],
  [['السويس', 'suez'], 'suez', null],
  [['الاسماعيليه', 'ismailia'], 'ismailia', null],
  [['بورسعيد', 'بور سعيد', 'port said', 'portsaid'], 'port_said', null],
  [['الدقهليه', 'dakahlia', 'dakahleya', 'daqahlia'], 'dakahlia', null],
  [['الغربيه', 'gharbia', 'gharbeya'], 'gharbia', null],
  [['المنوفيه', 'monufia', 'menoufia', 'monofia', 'menofia'], 'monufia', null],
  [['البحيره', 'beheira', 'behira', 'behera'], 'beheira', null],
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
  // «عمارات العبور – صلاح سالم» stand in Nasr City; the town of that name is in Qalyubia.
  [['15 مايو', 'المنيل', 'المطريه', 'عمارات العبور'], 'cairo', GC],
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
  // Owner, 2026-12-24 («نركز على المحافظات»): «سمالوط», «مرسى علم» and «ميت غمر» in a post were no place at all, and «منيا القمح» was Minya.
  // Only names that mean nothing else in a job post: «العدوه», «دهب», «الجماليه», «المنشاه», «الخصوص» and «البساتين» stay out, and are read
  // from a customer's own words only (funnel/customer-place.ts).
  [['جسر السويس', 'السيده زينب', 'حدائق القبه', 'منشيه ناصر', 'روض الفرج', 'بولاق ابو العلا', 'عزبه النخل', 'مصر القديمه', 'الوايلي'], 'cairo', GC],
  [['البدرشين', 'كرداسه', 'اوسيم', 'العياط', 'المنيب', 'الحوامديه', 'ابو النمرس', 'اطفيح', 'صفط اللبن', 'المريوطيه', 'حدائق اكتوبر', 'حدايق اكتوبر',
    'حدايق الاهرام', 'العجوزه', 'الكيت كات', 'ناهيا', 'ارض اللوا', 'بشتيل'], 'giza', GC],
  [['مسطرد', 'ابو زعبل'], 'qalyubia', GC],
  [['شبين القناطر', 'طوخ', 'كفر شكر', 'القناطر الخيريه'], 'qalyubia', null],
  [['العجمي', 'المندره', 'سيدي بشر', 'العصافره', 'الدخيله', 'المعموره', 'محرم بك', 'كرموز', 'كينج مريوط', 'محطه الرمل', 'كفر عبده'], 'alexandria', ALX],
  [['ميت غمر', 'السنبلاوين', 'بلقاس', 'دكرنس', 'شربين', 'طلخا', 'منيه النصر', 'نبروه', 'تمي الامديد', 'بني عبيد', 'جمصه', 'ميت سلسيل'], 'dakahlia', null],
  [['بلبيس', 'فاقوس', 'منيا القمح', 'ابو كبير', 'ههيا', 'ديرب نجم', 'مشتول السوق', 'ابو حماد', 'كفر صقر', 'الصالحيه الجديده'], 'sharqia', null],
  [['كفر الزيات', 'زفتي', 'السنطه', 'سمنود', 'قطور', 'بسيون', 'mahalla'], 'gharbia', null],
  [['شبين الكوم', 'منوف', 'اشمون', 'الباجور', 'قويسنا', 'بركه السبع', 'سرس الليان'], 'monufia', null],
  [['كفر الدوار', 'ايتاي البارود', 'ابو حمص', 'كوم حماده', 'حوش عيسي', 'ادكو', 'الدلنجات', 'شبراخيت', 'وادي النطرون', 'النوباريه', 'ابو المطامير',
    'damanhour', 'kafr el dawwar'], 'beheira', null],
  [['سيدي سالم', 'مطوبس', 'الحامول', 'بلطيم', 'قلين'], 'kafr_el_sheikh', null],
  [['راس البر', 'فارسكور', 'كفر سعد'], 'damietta', null],
  [['سنورس', 'اطسا', 'طاميه', 'ابشواي'], 'fayoum', null],
  [['الواسطي', 'الفشن', 'سمسطا', 'اهناسيا'], 'beni_suef', null],
  [['سمالوط', 'مطاي', 'بني مزار', 'ابو قرقاص', 'دير مواس'], 'minya', null],
  [['ابنوب', 'ابو تيج', 'القوصيه', 'ساحل سليم', 'الغنايم'], 'assiut', null],
  [['المراغه', 'البلينا', 'طما', 'ساقلته'], 'sohag', null],
  [['قوص', 'نقاده', 'دشنا', 'فرشوط', 'ابو تشت'], 'qena', null],
  [['اسنا', 'ارمنت', 'القرنه'], 'luxor', null],
  [['ادفو', 'نصر النوبه', 'دراو', 'ابو سمبل', 'توشكي'], 'aswan', null],
  [['سفاجا', 'راس غارب', 'مرسي علم', 'الجونه', 'سهل حشيش', 'سوما باي', 'مكادي', 'marsa alam', 'el gouna', 'safaga', 'sahl hasheesh', 'soma bay', 'makadi'], 'red_sea', null],
  [['شرم', 'نويبع', 'طور سينا', 'راس سدر', 'سانت كاترين', 'خليج نعمه', 'مدينه دهب', 'sharm', 'dahab', 'nabq'], 'south_sinai', null],
  [['التل الكبير', 'القنطره شرق', 'القنطره غرب', 'القصاصين'], 'ismailia', null],
  [['بورفواد', 'بور فواد'], 'port_said', null],
  [['شرق العوينات', 'الفرافره'], 'new_valley', null],
  [['الساحل الشمالي', 'سيوه', 'الضبعه', 'راس الحكمه', 'سيدي براني', 'سيدي حنيش', 'north coast', 'el dabaa'], 'matrouh', null],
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
  /** Two or more governorates the post lists as its workplaces («القاهرة – طنطا – المنصورة»); `governorate` is null then. */
  governorates?: Governorate[];
}

// «للقاهرة» = ل + القاهرة with the alef dropped. Restored ONLY for place stems — «للمهندسين» ("for
// engineers") must not become the district «المهندسين» (review G3).
const LL_PLACE_STEMS = 'قاهره|جيزه|اسكندريه|اسماعيليه|سويس|منصوره|غردقه|شرقيه|قليوبيه|منوفيه|بحيره|دقهليه|غربيه|عاصمه|تجمع|معادي|مقطم|عبور|شروق|رحاب|زقازيق';
const LL_RE = new RegExp(`(^| )(?:و|ف)?لل(?=(?:${LL_PLACE_STEMS})(?: |$))`, 'gu');

function clean(text: string): string {
  const t = normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  // Attached Arabic prepositions/conjunctions: «بالقاهرة», «والجيزة», «بمدينة نصر» → split them off.
  return ` ${t.replace(LL_RE, '$1ال').replace(/(^| )(?:و|ب|ل|ف|وب|ول|فب)(?=(?:ال|مدينه )\p{L})/gu, '$1').replace(GLUED_IN, '$1')} `;
}
/** «بطنطا», «بقنا», «بأسيوط»: a town with no article takes the preposition directly. Only before a known name, so no other word loses its first letter. */
const GLUED_IN = new RegExp(`(^| )(?:و|ف)?ب(?=(?:${ENTRIES.map(e => e.alias).filter(a => /^\p{Script=Arabic}{3}/u.test(a) && !a.startsWith('ال')).join('|')})(?: |$))`, 'gu');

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

const words = (list: string): ReadonlySet<string> => new Set(list.split(' '));
const OTHER_LANGUAGES = words('het een van voor wij jij jou jouw onze niet bent naar ook op je und der die das für mit wir oder sie nicht zu den im les des et vous nous dans avec votre vos pour une della sono una nel per di los las para con por el del ve bir ile için');
const ENGLISH = words('the and of to with for our you we are is will in a');
/** An ad in another language that never names Egypt: Indeed files a few of them under Cairo («Chauffeur C … in Culemborg», 2026-12-25).
 * A call centre that hires German speakers here says so in English or names its city. */
function writtenForAbroad(text: string): boolean {
  if (/\p{Script=Arabic}|egypt|égypt|ägypt|egitto|egipto|cairo|kairo|caïro|caire|alexandri/iu.test(text)) return false;
  const all = text.toLowerCase().match(/\p{L}+/gu) ?? [], other = all.filter(word => OTHER_LANGUAGES.has(word)).length;
  return other >= 10 && other > 2 * all.filter(word => ENGLISH.has(word)).length;
}

/** Keep title and body cues independent, including when rechecking legacy postings. */
export function hasForeignWorkplace(title: unknown, description: unknown): boolean {
  return (typeof title === 'string' && foreignWorkPlace(title))
    || (typeof description === 'string' && (foreignWorkPlace(description) || writtenForAbroad(description)));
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

// In a list of places these can only be the city; alone, «اكتوبر» is a month and «العاشر» a floor.
const LISTED_ONLY: Entry[] = ([['اكتوبر', 'giza', GC], ['زايد', 'giza', GC], ['المهندسين', 'giza', GC], ['العاشر', 'sharqia', null], ['السادات', 'monufia', null],
  ['بدر', 'cairo', GC], ['دهب', 'south_sinai', null], ['كفر شيخ', 'kafr_el_sheikh', null]] as const).map(([alias, gov, metro]) => ({ alias, gov, metro }));
const LISTABLE = [...ENTRIES, ...LISTED_ONLY].sort((a, b) => b.alias.length - a.alias.length);
/** Between two places of one list: marks, «و», «او», and the words that introduce each of them. */
const LIST_GAP = String.raw`(?: (?:,|و|او|and|or|محافظه|محافظات|مدينه|مدن|فرع|فروع|بفرع|منطقه|الجديده|القديمه))+ `;
const PLACE_LIST = new RegExp(`(?<! (?:طريق|خط|سير))(?: @\\d+@)(?:${LIST_GAP}(?:و|ب|وب|ل|ول)?@\\d+@)+`, 'gu');
/** «مطلوب مندوبين في جميع المحافظات». «فروعنا في كل المحافظات» and «شحن لجميع المحافظات» describe the company. */
const NATIONWIDE = / (?:بجميع|بكل|بكافه|بمختلف|(?:في|داخل) (?:جميع|كل|كافه|مختلف)) (?:ال)?محافظات(?: |$)/u;
const HIRING_WORD = / (?:مطلوب|مطلوبين|للعمل|تعيين|لتعيين|للتعيين|التعيين|توظيف|التوظيف|للتوظيف|وظيفه|وظايف|وظائف|مندوب|مندوبين|مندوبي|مشرفين|موظفين|hiring) /u;
const COMPANY_REACH = / (?:فروع|فروعنا|فروعها|فرع|عملاء|عملائنا|شحن|الشحن|توصيل|التوصيل|توزيع|خدمات|خدماتنا|تغطي|نغطي) /u;

/** «مدير مبيعات لمنطقة الصعيد», «مندوب للدلتا والقناة»: a region is a list of its own. */
const REGIONS: [RegExp, readonly Governorate[]][] = ([
  ['(?:الصعيد|وجه قبلي|الوجه القبلي)', ['beni_suef', 'minya', 'assiut', 'sohag', 'qena', 'luxor', 'aswan']],
  ['(?:الدلتا|وجه بحري|الوجه البحري)', ['qalyubia', 'sharqia', 'dakahlia', 'gharbia', 'monufia', 'beheira', 'damietta', 'kafr_el_sheikh']],
  ['(?:مدن )?(?:القناه|القنال)', ['suez', 'ismailia', 'port_said']],
] as const).map(([name, governorates]) => [new RegExp(` (?:ل|ب)?(?:منطقه|مناطق|محافظات|مدن|قطاع) ${name} `, 'u'), governorates]);

/** «من سكان (أسوان – الأقصر – قنا)» says who may apply, not where the work is. */
const RESIDENTS = / (?:سكان|ساكني|قاطني|المقيمين|مقيمين|اهالي|ابناء|residents)(?: \S+){0,2} *$/u;

/** The words before a region or «all governorates» hire for it; they do not describe the company's branches or deliveries. */
function hiresFor(t: string, at: RegExpExecArray | null): boolean {
  const before = at ? t.slice(0, at.index).trim().split(' ') : [];
  return HIRING_WORD.test(` ${before.slice(-12).join(' ')} `) && !COMPANY_REACH.test(` ${before.slice(-5).join(' ')} `);
}

/** The governorates a post lists together as its workplaces. A place named apart from the list (the head office) is not one of them. */
export function listedGovernorates(text: string, opts: { residents?: boolean } = {}): Governorate[] {
  let t = ` ${normalizeText(text.replace(/\n+/gu, ' , ')).replace(LL_RE, '$1ال').replace(/[^\p{L}\p{N}]+/gu, m => /\S/u.test(m) ? ' , ' : ' ').trim()} `
    .replace(/(^| )(و|ب|ل|ف|وب|ول|فب)(?=(?:ال|مدينه )\p{L})/gu, (_m, space: string, prefix: string) => `${space}${prefix.startsWith('و') ? 'و ' : ''}`);
  if (hiresFor(t, NATIONWIDE.exec(t))) return [...GOVERNORATE_IDS];
  LISTABLE.forEach((e, i) => { if (e.gov && t.includes(e.alias)) t = t.replace(new RegExp(`(?<= )(و|ب)?${e.alias}(?= )`, 'gu'), (_m, prefix?: string) => `${prefix === 'و' ? 'و ' : ''}@${i}@`); });
  const found = new Set<Governorate>();
  if (!opts.residents) for (const [region, governorates] of REGIONS) if (hiresFor(t, region.exec(t))) governorates.forEach(g => found.add(g));
  for (const { 0: run, index } of t.matchAll(PLACE_LIST)) {
    if (RESIDENTS.test(t.slice(0, index)) !== (opts.residents ?? false)) continue;
    const govs = new Set([...run.matchAll(/@(\d+)@/gu)].map(m => LISTABLE[Number(m[1])].gov!));
    if (govs.size > 1) govs.forEach(g => found.add(g));
  }
  return GOVERNORATE_IDS.filter(id => found.has(id));
}

// Review round 2, S2#10: explicit workplace wording only. Office, history and «based in» company mentions stay out.
const WORKPLACE_PHRASE_RE = new RegExp([
  String.raw`(?:work(?:ing)?\s+location|job\s+location|location\s+of\s+work|place\s+of\s+work|work\s*place|on-?site\s+(?:in|at))`,
  String.raw`(?:(?:مكان|مقر|موقع)\s+(?:العمل|الشغل))`,
].map((x) => `${x}\\s*[:\\-–]?\\s*([^\\n.;،|]{2,60})`).join('|'), 'giu');
/** Read only where the source gave no single governorate: «شركة مقرها مصر الجديدة… للعمل بمشروع بالمنيا». */
const WORKPLACE_MARK_RE = /(?:(?:مكان|مقر|موقع|[أا]ماكن|مواقع|مناطق)\s+(?:العمل|الشغل)|(?:work(?:ing)?|job)\s+locations?)/giu;
const WORK_AT_RE = /(?:للعمل|للشغل|📍|\blocation)\s*[:\-–*]*\s*([^\n.;،|]{2,60})/giu;

/** What follows «أماكن العمل:»: its line, and the lines after it that go on listing (a bullet, or a name or two). */
function statedPlaces(after: string): string {
  const lines = after.replace(/^[\s:：\-–*]+/u, '').split('\n').map((line) => line.trim());
  const end = lines.findIndex((line, i) => i > 0 && !/^[^\p{L}\p{N}\s]/u.test(line) && !(line && line.split(/\s+/u).length <= 3));
  return (end < 0 ? lines : lines.slice(0, end)).join('\n');
}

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
  const phrases = [...description.matchAll(WORKPLACE_PHRASE_RE)].map((m) => m[1] ?? m[2] ?? '');
  const read = (evidence: string[]) => evidence.map((text) => resolvePlace(text)).filter((p) => !p.nonEgypt && !p.conflict && p.governorate !== null);
  if (structured.governorate === null) {
    if (structured.metro !== null) return structured;
    // «مكان العمل: أسيوط» outranks «فروع الشركة بالقاهرة والإسكندرية وأسيوط» further down.
    const stated = GOVERNORATE_IDS.filter((id) => [...description.matchAll(WORKPLACE_MARK_RE)]
      .some((m) => listedGovernorates(statedPlaces(description.slice(m.index + m[0].length, m.index + m[0].length + 500))).includes(id)));
    if (stated.length > 1) return { ...structured, governorates: stated };
    const said = read(phrases).length ? read([title, ...phrases]) : [];
    if (new Set(said.map((p) => p.governorate)).size === 1) return { ...said[0], matched: [...new Set([...structured.matched, ...said[0].matched])] };
    const whole = `${title}\n${description}`, governorates = listedGovernorates(whole);
    if (governorates.length > 1) return { ...structured, governorates };
    // One governorate among several names, or a source that says only «Egypt»: the post's own words for the workplace decide, or nothing does.
    const own = read([title, ...phrases, ...[...description.matchAll(WORK_AT_RE)].map((m) => m[1])]);
    if (new Set(own.map((p) => p.governorate)).size === 1) return { ...own[0], matched: [...new Set([...structured.matched, ...own[0].matched])] };
    // Nothing says where the work is, and only these residents may apply: they are who the job is for.
    const residents = own.length ? [] : listedGovernorates(whole, { residents: true });
    return residents.length > 1 ? { ...structured, governorates: residents } : structured;
  }
  const found = read([title, ...phrases]);
  const govs = new Set(found.map((p) => p.governorate));
  if (!govs.size || (govs.size === 1 && govs.has(structured.governorate))) return structured;
  const conflict: PlaceResult = { governorate: null, metro: null, nonEgypt: false, conflict: true,
    matched: [...new Set([...structured.matched, ...found.flatMap((p) => p.matched)])] };
  if (govs.size > 1) return conflict;
  const place = found[0];
  return place.metro !== null && place.metro === structured.metro ? { ...place, matched: [...new Set([...structured.matched, ...place.matched])] } : conflict;
}

/** A local channel («وظائف المنيا») need not repeat its governorate; a post that names any other place, or none because it is remote, keeps what it said. */
export function placeFromChannel(place: PlaceResult, home: Governorate | undefined): PlaceResult {
  if (!home || place.matched.length || place.nonEgypt || place.conflict || place.governorates?.length) return place;
  return { ...place, governorate: home, metro: governorateMetro(home), matched: ['channel'] };
}

const governorateMetro = (id: Governorate): Metro | null => GOVERNORATES.find(([, gov]) => gov === id)?.[2] ?? null;
/** The governorate's main town, to the tenth of a degree: enough to say which one is nearer. */
const TOWN: Record<Governorate, readonly [lat: number, lon: number]> = {
  cairo: [30.0, 31.2], giza: [30.0, 31.2], qalyubia: [30.5, 31.2], alexandria: [31.2, 29.9], sharqia: [30.6, 31.5], suez: [30.0, 32.5], ismailia: [30.6, 32.3], port_said: [31.3, 32.3],
  dakahlia: [31.0, 31.4], gharbia: [30.8, 31.0], monufia: [30.6, 31.0], beheira: [31.0, 30.5], red_sea: [27.3, 33.8], south_sinai: [28.2, 33.6], damietta: [31.4, 31.8],
  kafr_el_sheikh: [31.1, 30.9], fayoum: [29.3, 30.8], beni_suef: [29.1, 31.1], minya: [28.1, 30.8], assiut: [27.2, 31.2], sohag: [26.6, 31.7], qena: [26.2, 32.7], luxor: [25.7, 32.6], aswan: [24.1, 32.9],
  matrouh: [31.4, 27.2], new_valley: [25.4, 30.5], north_sinai: [31.1, 33.8],
};
/** How far a job's governorate is from the customer's; null when either is unknown. Only for comparing. */
export function placeDistance(customer: { metro: Metro | null; governorate: Governorate | null }, job: Pick<PlaceResult, 'governorate' | 'governorates' | 'nonEgypt' | 'conflict'>): number | null {
  const from = customer.governorate ?? (customer.metro === 'greater_cairo' ? 'cairo' : customer.metro);
  const to = job.governorates?.length ? job.governorates : job.governorate ? [job.governorate] : [];
  if (!from || !to.length || job.nonEgypt || job.conflict) return null;
  return Math.min(...to.map(id => Math.hypot(TOWN[id][0] - TOWN[from][0], TOWN[id][1] - TOWN[from][1])));
}
/** Does a job in `job` serve a customer who chose `customer`? Same metro area, unless restricted. */
export function placeMatches(
  customer: { metro: Metro | null; governorate: Governorate | null; restrictToGovernorate?: boolean },
  job: PlaceResult,
): boolean {
  if (job.nonEgypt || job.conflict) return false;
  if (job.governorates?.length) return job.governorates.some(governorate =>
    placeMatches(customer, { governorate, metro: governorateMetro(governorate), nonEgypt: false, conflict: false, matched: [] }));
  if (customer.restrictToGovernorate) return customer.governorate !== null && job.governorate === customer.governorate;
  if (customer.metro) return job.metro === customer.metro;
  return customer.governorate !== null && job.governorate === customer.governorate;
}
