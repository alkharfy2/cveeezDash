import { normalizeText } from '@/lib/funnel/arabic';
import { resolvePlace, type Governorate, type Metro } from '../jobs/places';

/**
 * Where a CUSTOMER says they are. Kept apart from the vacancy gazetteer (jobs/places.ts): a small town, a missing
 * article or a typo in a chat answer is safe to read generously, while the same words inside a job post are not
 * («رشيد» is a person, «الصف» a class). Campaign 2026-12-22: «ميت غمر», «الممصورة», «السنبلاوين», «منوف» and
 * «القليوبية المرج الجديدة» all got the city question again.
 */
type Place = { governorate: Governorate | null; metro: Metro | null };

// Written in normalizeText form; the value is an alias resolvePlace already knows.
const TOWNS: Record<string, readonly string[]> = {
  'القاهره': ['دار السلام', 'البساتين', 'السيده زينب', 'الزاويه الحمرا', 'الزاويه', 'حدائق القبه', 'منشيه ناصر', 'الاميريه', 'الوايلي',
    'روض الفرج', 'بولاق ابو العلا', 'عزبه النخل', 'الشرابيه', 'النزهه الجديده', 'جسر السويس'],
  'الجيزه': ['البدرشين', 'كرداسه', 'اوسيم', 'العياط', 'المنيب', 'البحر الاعظم', 'الحوامديه', 'ابو النمرس', 'اطفيح', 'منشيه القناطر',
    'ارض اللوا', 'صفط اللبن', 'المريوطيه', 'حدايق الاهرام', 'حدايق اكتوبر', 'حدائق اكتوبر', 'العجوزه', 'ميدان لبنان', 'الكيت كات', 'ناهيا'],
  'القليوبيه': ['شبين القناطر', 'طوخ', 'قها', 'كفر شكر', 'القناطر الخيريه', 'القناطر', 'ابو زعبل', 'الخصوص', 'مسطرد', 'باسوس'],
  'الاسكندريه': ['العجمي', 'المندره', 'سيدي بشر', 'العصافره', 'الدخيله', 'المعموره', 'السيوف', 'محرم بك', 'كرموز', 'باكوس', 'فيكتوريا', 'الورديان', 'كينج مريوط'],
  'الدقهليه': ['ميت غمر', 'السنبلاوين', 'بلقاس', 'دكرنس', 'شربين', 'طلخا', 'منيه النصر', 'الجماليه', 'المنزله', 'نبروه', 'تمي الامديد', 'بني عبيد', 'اجا', 'جمصه'],
  'الشرقيه': ['بلبيس', 'فاقوس', 'منيا القمح', 'ابو كبير', 'ههيا', 'ديرب نجم', 'مشتول السوق', 'ابو حماد', 'كفر صقر', 'الابراهيميه', 'القرين', 'العاشر'],
  'الغربيه': ['كفر الزيات', 'زفتي', 'السنطه', 'سمنود', 'قطور', 'بسيون'],
  'المنوفيه': ['شبين الكوم', 'شبين', 'منوف', 'اشمون', 'الباجور', 'قويسنا', 'بركه السبع', 'تلا', 'الشهدا', 'سرس الليان', 'السادات'],
  'البحيره': ['كفر الدوار', 'ايتاي البارود', 'ابو حمص', 'كوم حماده', 'حوش عيسي', 'ادكو', 'الدلنجات', 'شبراخيت', 'المحموديه', 'وادي النطرون', 'النوباريه', 'ابو المطامير'],
  'كفر الشيخ': ['بيلا', 'سيدي سالم', 'مطوبس', 'الحامول', 'بلطيم', 'فوه', 'قلين', 'الرياض كفر الشيخ', 'كفر شيخ', 'كفرشيخ'],
  'دمياط': ['راس البر', 'فارسكور', 'كفر سعد', 'الزرقا'],
  'الفيوم': ['سنورس', 'اطسا', 'طاميه', 'ابشواي', 'يوسف الصديق'],
  'بني سويف': ['الواسطي', 'ببا', 'الفشن', 'سمسطا', 'اهناسيا'],
  'المنيا': ['سمالوط', 'مطاي', 'بني مزار', 'ابو قرقاص', 'دير مواس', 'العدوه'],
  'اسيوط': ['ابنوب', 'ابو تيج', 'القوصيه', 'صدفا', 'الغنايم', 'البداري', 'ساحل سليم'],
  'سوهاج': ['المراغه', 'البلينا', 'طما', 'جهينه', 'المنشاه', 'ساقلته'],
  'قنا': ['قوص', 'نقاده', 'دشنا', 'فرشوط', 'ابو تشت'],
  'الاقصر': ['اسنا', 'ارمنت', 'القرنه'],
  'اسوان': ['ادفو', 'نصر النوبه', 'دراو', 'ابو سمبل'],
  'البحر الاحمر': ['سفاجا', 'راس غارب', 'مرسي علم', 'الجونه', 'بحر الاحمر', 'بحرالاحمر', 'بحر احمر', 'بحراحمر'],
  'جنوب سينا': ['دهب', 'نويبع', 'طور سينا', 'راس سدر'],
  'الاسماعيليه': ['التل الكبير', 'القنطره', 'القصاصين'],
  'الوادي الجديد': ['الواحات', 'الخارجه', 'الداخله', 'الفرافره', 'وادي الجديد', 'واديالجديد', 'وادي جديد', 'واديجديد'],
  'بورسعيد': ['بور سعيد', 'بورفواد', 'بور فواد'],
};
const TOWN_LIST = Object.entries(TOWNS).flatMap(([place, towns]) => towns.map(town => [town, place] as const))
  .sort((a, b) => b[0].length - a[0].length);

// The article people drop when typing fast: «زقازيق», «منصوره», «معادي».
const ARTICLE = new Set(['قاهره', 'منصوره', 'زقازيق', 'منوفيه', 'قليوبيه', 'شرقيه', 'غربيه', 'بحيره', 'دقهليه', 'سويس', 'اسماعيليه', 'غردقه',
  'معادي', 'هرم', 'دقي', 'مقطم', 'تجمع', 'مرج', 'عبور', 'شروق', 'محله', 'مهندسين', 'رحاب', 'اقصر', 'عجمي']);
/** «حلويات شرقية», «ملابس غربية»: a style, not the governorate without its article. */
const STYLED = /^(?:ال)?(?:حلويات|حلوي|مخبوزات|اكل|اكلات|مطاعم|ملابس|ازيا|عبايات|موسيقي|اغاني|مطابخ|مفروشات|ديكورات|مناطق|منطقه|جهه|ناحيه|دول|لغات|ثقافه|صحرا|ضفه)$/u;
// Names long enough that one wrong letter is still unmistakable. Left out on purpose: «المنيا» («الدنيا»), «الغربيه» («العربيه»).
const TYPO_TARGETS = ['القاهره', 'الجيزه', 'الاسكندريه', 'اسكندريه', 'المنصوره', 'الزقازيق', 'المنوفيه', 'القليوبيه', 'الشرقيه', 'البحيره', 'الدقهليه',
  'الاسماعيليه', 'بورسعيد', 'الغردقه', 'دمنهور', 'السنبلاوين', 'المعادي'];
const NOT_TYPOS = new Set(['الترقيه', 'الماهره', 'الظاهره', 'الشرعيه', 'الجزه', 'الشرفيه', 'المهاره']);

function oneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++;
    // Two swapped neighbours («القاهرة» → «القهارة») count as one slip.
    else if (a[i] === b[j + 1] && a[i + 1] === b[j]) { i += 2; j += 2; } else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

const ANYWHERE = / (?:اي مكان|اي محافظه|اي مدينه|كل المحافظات|جميع المحافظات|مصر كلها|داخل مصر|جوه مصر|جوا مصر|في مصر|ف مصر) /u;
const words = (text: string) => ` ${normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/gu, ' ').trim()} `;

/** «كنت مهندس زراعي في السعودية» tells where they worked, not where they want to: only a wish makes it a request abroad. */
const workedAbroad = (text: string): boolean => {
  const t = words(text);
  return / (?:و)?(?:كنت|اشتغلت|شغلت|رجعت|راجع|خبرتي|خبره|خبراتي|سابقا) /u.test(t)
    && !/ (?:و)?(?:عايز|عايزه|عاوز|عاوزه|محتاج|محتاجه|بدور|ادور|نفسي|حابب|حابه|ارجع|اسافر|السفر|سفر|عقد|فيزا|مطلوب|اريد|ابحث) /u.test(t);
};
/** The token alone is a place in Egypt. */
const known = (token: string): boolean => { const p = resolvePlace(token); return !p.nonEgypt && !!(p.governorate || p.metro); };
// Read here only: in a job ad «السودان» is mostly the street in Giza.
const ABROAD = / (?:و|ب|في |ف |من |ل)?(?:السودان|سوريا|تركيا|ايطاليا|المانيا|اليونان|فرنسا|اسبانيا|امريكا|كندا|انجلترا|الخارج)(?= )/u;
// «مش عايز غير القاهرة», «مفيش غير القاهرة»: only there.
/** «أنا في مصر وعايز شغل في السعودية»: where the work should be, whatever they say about today. */
const wantsAbroad = (text: string): boolean => {
  const tokens = words(text).trim().split(' ');
  return tokens.some((token, i) => {
    if (!/^و?(?:عايز|عايزه|عاوز|عاوزه|محتاج|محتاجه|شغل|وظيفه|عمل|فرصه|اسافر|السفر|سفر)$/u.test(token)) return false;
    const next = tokens.slice(i + 1, i + 5), at = next.findIndex(w => resolvePlace(w.replace(/^[بلف](?=\p{L}{4})/u, '')).nonEgypt || ABROAD.test(` ${w} `));
    return at >= 0 && next[at - 1] !== 'من' && !next.slice(0, at).some(known);
  });
};
const NOT_THERE = /(?<! (?:مش|مفيش|مافيش|ماليش|مليش|منفعش|مينفعش|مينفعنيش)(?: (?:عايز|عايزه|عاوز|عاوزه|عوزه|هينفع|هقدر|ينفع|حابب|حابه|بدور|عندي))?) (?:بلاش|غير|مش|مو)(?: (?:عايز|عايزه|عاوز|عاوزه|عوزه|حابب|حابه))?(?: (?:في|ف|شغل في))? (\p{L}{4,})((?: (?:ولا|او|و) \p{L}{4,}| و\p{L}{4,})?)(?= )/gu;
const isCity = (word: string): boolean => known(word) || known(`ال${word}`);
/** They named only a place they do not want. */
export const refusesPlace = (text: string): boolean => [...words(text).matchAll(NOT_THERE)].some(m => isCity(m[1]!)) && !customerPlace(text).place;
/** The customer's text with towns, dropped articles and one-letter slips rewritten to names resolvePlace knows. */
function readable(text: string): string {
  // Two joined names typed as one word: «القاهرهوالجيزه».
  let t = words(text).replace(/(\p{L}{3,}ه)(?=وال\p{L}{3,})/gu, '$1 ')
    // Where they studied is not where they live: «المنوفيه … كليه تربيه جامعه القاهره».
    .replace(/ (?:ب|من )?جامعه \p{L}+(?= )/gu, ' ')
    .replace(/ (?:في|ف|منطقه|شارع|حي) المهندسين (?!من |في )/gu, ' حي المهندسين ');
  for (const [town, place] of TOWN_LIST) {
    for (const prefix of ['', 'ب', 'و']) {
      const needle = ` ${prefix}${town} `;
      if (t.includes(needle)) t = t.split(needle).join(` ${place} `);
    }
  }
  // «لحد أكتوبر ٢٠٢٤» is a month.
  t = t.replace(/ (?:شهر|حتي|لحد|لغايه|منذ) اكتوبر | اكتوبر (?=(?:19|20)\d\d )/gu, ' ');
  t = t.replace(/ [بفل]?(?:مدينه )?(?:6 )?[بفل]?اكتوبر /gu, ' مدينه 6 اكتوبر ').replace(/ محافظه /gu, ' ');
  // «بلاش القاهرة والجيزة», «مش عايز الجيزة»: the places they do not want.
  t = t.replace(NOT_THERE, (all, city: string, also: string) => !isCity(city) ? all : isCity(also.trim().replace(/^(?:ولا |او |و )|^و/u, '')) ? ' ' : ` ${also.trim()}`);
  return t.split(' ').map((token, i, all) => {
    if (/^(?:شرقيه|غربيه)$/u.test(token) && STYLED.test(all[i - 1] ?? '')) return token;
    const bare = token.replace(/^[بوفل](?=.{4})/u, '');
    if (ARTICLE.has(token)) return `ال${token}`;
    if (ARTICLE.has(bare)) return `ال${bare}`;
    // «بسوهاج», «باسوان», «وطنطا»: the letter glued to the city. «لسيوط» lost its first one.
    if (/^[بوفل]\p{L}{4,}$/u.test(token) && !known(token)) {
      const rest = token.slice(1);
      if (known(rest)) return rest;
      if (rest === 'سيوط') return 'اسيوط';
    }
    return token;
  }).join(' ');
}

/** `abroad` = only a place outside Egypt was named. `anywhere` = no preference inside Egypt. */
export function customerPlace(text: string): { place: Place | null; abroad: boolean } {
  const t = readable(text);
  const found = resolvePlace(t);
  // «عايز شغل بره مصر», «عايز أسافر»: abroad without a country's name.
  // «محاسب من السودان مقيم في مصر»: where they come from.
  const livesHere = !wantsAbroad(text) && !/ و?(?:مش|مو) (?:مقيم |مقيمه |عايش |عايشه |موجود |موجوده |ساكن |ساكنه )?(?:في |ف )?مصر /u.test(words(text)) && / و?(?:هنا|نزلت|رجعت|راجع|دلوقتي|مقيم|مقيمه|عايش|عايشه|موجود|موجوده|ساكن|ساكنه) (?:\S+ ){0,2}(?:مصر|القاهره|الجيزه|اسكندريه|الاسكندريه) | (?:مقيم|مقيمه|في|ف) مصر /u.test(words(text));
  if (!/ (?:هنا|نزلت|رجعت|راجع|دلوقتي) /u.test(words(text)) && / (?:بره|برا|بر|خارج) (?:مصر|البلد|البلاد) | (?:عايز|عايزه|عاوز|عاوزه|نفسي|حابب|حابه|محتاج|محتاجه) (?:اسافر|سفر|السفر) /u.test(words(text)) && !/ (?:مش|بلاش|غير|ولا) /u.test(words(text)) && !found.governorate && !found.metro) return { place: null, abroad: !workedAbroad(text) };
  if (!livesHere && !found.governorate && !found.metro && !/ (?:شارع|محور|مش|بلاش|غير|ولا) /u.test(words(text)) && (ABROAD.test(words(text)) || /^ (?:\S+ )?(?:في |ب|با )?رياض $|^ (?:اسافر|سفر|السفر) $/u.test(words(text)))) return { place: null, abroad: !workedAbroad(text) };
  if (found.nonEgypt && !livesHere) return { place: null, abroad: !workedAbroad(text) };
  if (!found.conflict && (found.governorate || found.metro)) return { place: { governorate: found.governorate, metro: found.metro }, abroad: false };
  // «القليوبية المرج الجديدة»: two different places. The first one inside a metro area is where the work is.
  const each = [...found.matched].sort((a, b) => t.indexOf(a) - t.indexOf(b)).map(alias => resolvePlace(alias)).filter(p => p.governorate || p.metro);
  const pick = each.find(p => p.metro) ?? each[0];
  if (pick && !found.conflict) return { place: { governorate: pick.governorate, metro: pick.metro }, abroad: false };
  for (const token of t.split(' ')) {
    const word = token.replace(/^[بوف](?=ال)/u, '');
    if (word.length < 6 || NOT_TYPOS.has(word)) continue;
    const target = TYPO_TARGETS.find(name => oneEdit(word, name) || (word.length >= 6 && name.length > word.length && name.startsWith(word)));
    const p = target ? resolvePlace(target) : null;
    if (p) return { place: { governorate: p.governorate, metro: p.metro }, abroad: false };
  }
  if (ANYWHERE.test(t) || ANYWHERE.test(words(text)) || t.trim() === 'مصر') return { place: { governorate: null, metro: 'greater_cairo' }, abroad: false };
  return { place: null, abroad: false };
}
