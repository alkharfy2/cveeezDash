/**
 * راسم قوالب الحملات — **دالة نقية**، مفيش Firestore ولا شبكة.
 *
 * ليه دي أهم ملف في الميزة: الرسالة اللي بتتبعت من رقم شخصي على واتساب لازم
 * تبان **مكتوبة بإيد بني آدم**. الرسالة المتطابقة حرفيًا على مئات الأرقام هي
 * تاني أقوى إشارة سبام عند Meta بعد بلاغات المستخدمين. فالراسم ده بيولّد تنوّع
 * حقيقي من 3 طبقات: العرض × اللقب × بدائل جوّه النص.
 *
 * ثلاث قواعد اتكسرت قبل كده في المشروع ده ومتكررة هنا عمدًا:
 *  1. **متحطش حشو مكان بيانات ناقصة.** «أهلاً يا » أسوأ من «أهلاً». الاسم الفاضي
 *     بيشيل البلوك الاختياري كله `((...))` مش بيسيب فراغ.
 *  2. **`\b` عمره ما بيطابق عربي.** مفيش أي حدود كلمات هنا — التقسيم بالمسافات.
 *  3. **العشوائية لازم تكون قابلة للتكرار.** المعاينة لازم تطابق اللي هيتبعت
 *     بالحرف، فكل عشوائية مشتقّة من بذرة المستلم مش من `Math.random()`.
 */

import type { GatewayCampaignVariant } from '../types/gateway-campaigns';

// ─────────────────────────── عشوائية قابلة للتكرار ───────────────────────────

/** hash نصي ثابت (FNV-1a 32-bit) — نفس النص = نفس الرقم، في أي عملية. */
function hashSeed(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32 — مولّد صغير وسريع وحتمي. */
export function seededRandom(seed: string): () => number {
  let a = hashSeed(seed) || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ─────────────────────────────── تنضيف الاسم ───────────────────────────────

/**
 * أسماء ظاهرة على واتساب مش أسماء بني آدمين. القايمة دي اتبنت من الداتا
 * الحقيقية على أرقام البوابة (`clientName` بيتحط من الـpushName أو من الرقم نفسه).
 */
const JUNK_NAMES = new Set([
  'عميل واتساب (بلا رقم)',
  'عميل واتساب',
  'بدون اسم',
  'بدون',
  'unknown',
  'null',
  'undefined',
  'whatsapp',
  'user',
]);

/**
 * بادئات الحشو — بتتقارن **بعد** التنضيف.
 *
 * ⚠️ القايمة اللي فوق لوحدها مكانتش كفاية وده اتمسك باختبار: التنضيف بيشيل
 * الأقواس، فـ`«عميل واتساب (بلا رقم)»` بتبقى `«عميل واتساب بلا رقم»` وما بتطابقش
 * أي مدخل في الـSet، فالراسم كان بياخد أول كلمة ويبعت **«أهلاً يا عميل»**.
 * القاعدة: طبّع الطرفين، وقارن بالبادئة مش بالتساوي بس.
 */
const JUNK_PREFIXES = [
  'عميل واتساب',
  'بدون اسم',
  'بدون رقم',
  'بلا رقم',
  'whatsapp user',
];

/** ألقاب بتيجي قبل الاسم — بنعدّيها عشان ناخد الاسم نفسه. */
const HONORIFICS = new Set([
  'م', 'د', 'أ', 'ا', 'ah', 'mr', 'mrs', 'ms', 'dr', 'eng',
  'مهندس', 'مهندسة', 'دكتور', 'دكتورة', 'أستاذ', 'استاذ', 'الأستاذ', 'الاستاذ',
  'كابتن', 'كابتين', 'الحاج', 'حاج', 'الحاجة', 'شيخ', 'الشيخ', 'مدام', 'انسة', 'آنسة',
]);

/** علامات إن الاسم ده بيزنس/إعلان مش شخص. */
const PROMO_MARKERS = [
  'http', 'www.', '.com', '.net', 'wa.me', 'whatsapp.com',
  'للبيع', 'خصم', 'اشترك', 'تواصل معنا', 'خدمات', 'شركة', 'مركز', 'استوديو',
];

/**
 * بيحوّل الاسم الظاهر على واتساب لاسم أول صالح للنداء — أو `null`.
 *
 * `null` **مش فشل** — دي النتيجة الصح لما مفيش اسم محترم، والراسم ساعتها
 * بيشيل البلوك الاختياري بدل ما يبعت «أهلاً يا ».
 */
export function cleanFirstName(raw: string | null | undefined): string | null {
  if (!raw) return null;

  let s = String(raw)
    // إيموجي وعلامات التزيين — بيتشالوا قبل أي حكم على الطول
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}]/gu, ' ')
    // علامات التشكيل بتفضل (جزء من الاسم) لكن الرموز الزخرفية لأ
    .replace(/[|_*~`^<>{}[\]()@#$%&+=/\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!s) return null;

  const lower = s.toLowerCase();
  const rawLower = String(raw).trim().toLowerCase();
  // الطرفين: النص الخام زي ما جه، والنص بعد التنضيف
  if (JUNK_NAMES.has(lower) || JUNK_NAMES.has(s) || JUNK_NAMES.has(rawLower)) return null;
  if (JUNK_PREFIXES.some((p) => lower.startsWith(p) || rawLower.startsWith(p))) return null;
  if (PROMO_MARKERS.some((m) => lower.includes(m))) return null;

  // شبه رقم تليفون: 3 أرقام أو أكتر في أي مكان
  const digitCount = (s.match(/\d/g) || []).length;
  if (digitCount >= 3) return null;

  // اسم طويل أوي = جملة تسويقية أو وصف، مش اسم
  if (s.length > 30) return null;

  // التقسيم بالمسافات — **مش** بـ`\b` (اللي عمره ما بيطابق عربي)
  const parts = s.split(' ').filter(Boolean);
  let idx = 0;
  while (idx < parts.length) {
    const token = parts[idx].replace(/[.،,]/g, '').toLowerCase();
    if (!token || HONORIFICS.has(token)) { idx++; continue; }
    break;
  }
  if (idx >= parts.length) return null; // كله ألقاب، مفيش اسم

  const first = parts[idx].replace(/[.،,؛:!؟?]/g, '').trim();
  if (first.length < 2) return null;
  // لازم يبقى فيه حروف فعلاً (مش رموز نجت من الفلترة)
  if (!/\p{L}/u.test(first)) return null;
  if (first.length > 20) return null;

  return first;
}

// ─────────────────────────────── راسم القالب ───────────────────────────────

/** أسماء المتغيّرات المدعومة (عربي + إنجليزي كمرادف). */
const VAR_ALIASES: Record<string, 'name' | 'salutation'> = {
  'الاسم': 'name', 'الإسم': 'name', 'اسم': 'name', 'name': 'name',
  'اللقب': 'salutation', 'لقب': 'salutation', 'salutation': 'salutation', 'title': 'salutation',
};

export interface RenderVars {
  /** الاسم الأول بعد التنضيف — `null` معناها مفيش اسم. */
  name: string | null;
  /** اللقب المختار لهذه الرسالة. */
  salutation: string | null;
}

/** أرقام هندية عربية للأزرار النصية — أقرب لشكل الرسالة المكتوبة بإيد. */
const ARABIC_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
export function toArabicDigits(n: number): string {
  return String(n).split('').map((d) => ARABIC_DIGITS[Number(d)] ?? d).join('');
}

/** بيحلّ اسم متغيّر لقيمته، أو `''` لو مش متاح/مش معروف. */
function resolveVar(rawName: string, vars: RenderVars): string {
  const key = VAR_ALIASES[rawName.trim()];
  if (!key) return ''; // متغيّر مش معروف → فاضي (وبيتشال مع البلوك الاختياري)
  const v = key === 'name' ? vars.name : vars.salutation;
  return v ? String(v) : '';
}

/** `((...))` — البلوك كله بيتشال لو أي متغيّر جوّاه فاضي. */
function applyOptionalBlocks(text: string, vars: RenderVars): string {
  return text.replace(/\(\(([\s\S]*?)\)\)/g, (_m, inner: string) => {
    const names = [...String(inner).matchAll(/\{\{([^}]*)\}\}/g)].map((m) => m[1]);
    // بلوك من غير متغيّرات = نص عادي، بيفضل
    if (names.length > 0 && names.some((n) => !resolveVar(n, vars))) return '';
    return inner;
  });
}

/** `[أ|ب|ج]` — اختيار حتمي حسب البذرة. */
function applySpintax(text: string, rnd: () => number): string {
  // بنكرر عشان البدائل المتداخلة تتحل من جوّه لبرّه
  let out = text;
  for (let pass = 0; pass < 5; pass++) {
    const next = out.replace(/\[([^[\]]*\|[^[\]]*)\]/g, (_m, group: string) => {
      const options = String(group).split('|');
      return options[Math.floor(rnd() * options.length)] ?? options[0];
    });
    if (next === out) break;
    out = next;
  }
  return out;
}

function substituteVars(text: string, vars: RenderVars): string {
  return text.replace(/\{\{([^}]*)\}\}/g, (_m, name: string) => resolveVar(name, vars));
}

/**
 * تنضيف المسافات بعد الاستبدال.
 *
 * حتى مع البلوكات الاختيارية، متغيّر فاضي مكتوب لوحده بيسيب فراغ أو علامة
 * ترقيم شاردة. القواعد دي بتخلي الرسالة تفضل شكلها طبيعي في أسوأ الحالات.
 */
function tidy(text: string): string {
  return text
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([،,.!؟?:؛])/g, '$1')       // مسافة قبل علامة ترقيم
    .replace(/^[ \t]+/gm, '')                // مسافات أول السطر
    .replace(/[ \t]+$/gm, '')                // مسافات آخر السطر
    .replace(/\n{3,}/g, '\n\n')              // أكتر من سطرين فاضيين
    .trim();
}

export interface RenderedMessage {
  text: string;
  /** اتكتب اسم فعلاً ولا لأ — بيتعرض في المعاينة عشان الأدمن يشوف الحالتين. */
  usedName: boolean;
  /** طول النص النهائي — الكابشن مع الصورة محدود بـ~1024 حرف. */
  length: number;
}

/**
 * بيرسم رسالة الحملة النهائية.
 *
 * `seed` لازم تكون ثابتة لكل مستلم (مثلاً `${campaignId}:${conversationId}`)
 * عشان المعاينة والإرسال يطلّعوا نفس النص بالحرف.
 */
export function renderCampaignMessage(params: {
  variant: GatewayCampaignVariant;
  salutation: string | null;
  rawName: string | null;
  seed: string;
}): RenderedMessage {
  const { variant, salutation, rawName, seed } = params;
  const name = cleanFirstName(rawName);
  const vars: RenderVars = { name, salutation: salutation || null };
  const rnd = seededRandom(seed);

  let body = variant.text || '';
  body = applyOptionalBlocks(body, vars);
  body = applySpintax(body, rnd);
  body = substituteVars(body, vars);
  body = tidy(body);

  const buttons = (variant.buttons || []).map((b) => String(b).trim()).filter(Boolean);
  const buttonBlock = buttons.length
    ? '\n\n' + buttons.map((b, i) => `${toArabicDigits(i + 1)}) ${b}`).join('\n')
    : '';

  const text = (body + buttonBlock).trim();
  return { text, usedName: !!name, length: text.length };
}

// ───────────────────────────── فحص القالب قبل الحفظ ─────────────────────────────

export interface TemplateIssue {
  level: 'error' | 'warning';
  message: string;
}

/**
 * الحد الأقصى للكابشن مع صورة. النص لوحده بيسمح بـ4096.
 *
 * ⚠️ اتقلّل 1000 → 850: في «الرسايل الأولى» بيتحط سطر تعريف إجباري (~110 حرف)
 * **قبل** نص العرض بعد ما الفحص خلص، فقالب على حافة الحد كان هيعدّي الفحص
 * ويفشل عند الإرسال. الهامش هنا بيغطي السطر ده.
 */
export const CAPTION_MAX_LENGTH = 850;
export const TEXT_MAX_LENGTH = 4096;

/**
 * فحص العرض قبل ما يتحفظ. الأخطاء بتمنع الحفظ، التحذيرات بتتعرض بس.
 *
 * تحذير الروابط مقصود ومهم: نفس اللينك متكرر على مئات الرسايل من رقم شخصي
 * هو ثالث أقوى إشارة سبام، وده السبب إن الحملات دي نصية بالكامل.
 */
export function validateVariant(
  variant: GatewayCampaignVariant,
  opts: { hasImage: boolean },
): TemplateIssue[] {
  const issues: TemplateIssue[] = [];
  const text = (variant.text || '').trim();

  if (!text) {
    issues.push({ level: 'error', message: 'نص العرض فاضي' });
    return issues;
  }

  // الطول بيتقاس على أطول رسم ممكن (أطول بديل + أطول اسم متوقع)، مش على القالب الخام
  const worst = estimateMaxLength(variant);
  const cap = opts.hasImage ? CAPTION_MAX_LENGTH : TEXT_MAX_LENGTH;
  if (worst > cap) {
    issues.push({
      level: 'error',
      message: opts.hasImage
        ? `الرسالة ممكن توصل ${worst} حرف والحد مع الصورة ${CAPTION_MAX_LENGTH}`
        : `الرسالة ممكن توصل ${worst} حرف والحد ${TEXT_MAX_LENGTH}`,
    });
  }

  // متغيّرات مش معروفة — بتتحوّل لفراغ صامت، فالأحسن نمسكها بدري
  for (const m of text.matchAll(/\{\{([^}]*)\}\}/g)) {
    const nm = m[1].trim();
    if (!VAR_ALIASES[nm]) {
      issues.push({ level: 'error', message: `متغيّر مش معروف: {{${nm}}}` });
    }
  }

  // أقواس غير متوازنة بتخلي البلوك يظهر كنص خام في رسالة العميل
  const openOpt = (text.match(/\(\(/g) || []).length;
  const closeOpt = (text.match(/\)\)/g) || []).length;
  if (openOpt !== closeOpt) {
    issues.push({ level: 'error', message: 'أقواس البلوك الاختياري (( )) مش متوازنة' });
  }

  // بلوك اختياري ملزوق بالكلمة اللي قبله بيطلّع «أهلاًيا أحمد».
  // الشكل الصح: مسافة **قبل** `((` — ولما البلوك يتشال، `tidy()` بتاكل المسافة
  // اللي فضلت قبل علامة الترقيم فالجملة تفضل سليمة في الحالتين.
  if (/[^\s(]\(\(/.test(text)) {
    issues.push({
      level: 'warning',
      message: 'حط مسافة قبل (( وإلا الكلام هيلزق: «أهلاًيا أحمد» بدل «أهلاً يا أحمد»',
    });
  }

  if (/https?:\/\/|wa\.me|\bwww\./i.test(text)) {
    issues.push({
      level: 'warning',
      message: 'فيه رابط في النص — الروابط المتكررة في الرسايل الجماعية من أقوى أسباب الحظر',
    });
  }

  if (text.includes('{{الاسم}}') && !/\(\([^)]*\{\{الاسم\}\}/.test(text)) {
    issues.push({
      level: 'warning',
      message: 'استخدم بلوك اختياري ((يا {{الاسم}})) عشان الرسالة تفضل سليمة لو العميل مالوش اسم',
    });
  }

  if (!variant.buttons || variant.buttons.length === 0) {
    issues.push({ level: 'warning', message: 'مفيش أزرار — الرد بيقل من غير خيارات واضحة' });
  }

  return issues;
}

/** أطول رسم ممكن للعرض: كل البدائل بأطولها + اسم ولقب افتراضيين طويلين. */
export function estimateMaxLength(variant: GatewayCampaignVariant): number {
  let t = variant.text || '';
  // اختار أطول بديل في كل مجموعة
  for (let pass = 0; pass < 5; pass++) {
    const next = t.replace(/\[([^[\]]*\|[^[\]]*)\]/g, (_m, g: string) =>
      String(g).split('|').reduce((a, b) => (b.length > a.length ? b : a), ''),
    );
    if (next === t) break;
    t = next;
  }
  t = t.replace(/\(\(([\s\S]*?)\)\)/g, '$1');
  t = t.replace(/\{\{[^}]*\}\}/g, 'محمد عبد الرحمن'); // اسم/لقب طويل معقول
  const buttons = (variant.buttons || []).filter(Boolean);
  const buttonLen = buttons.length ? buttons.reduce((s, b) => s + b.length + 4, 0) + 2 : 0;
  return t.trim().length + buttonLen;
}
