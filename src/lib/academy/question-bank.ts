// Stage-1 theory question bank — SERVER ONLY (never import from a client component).
// Grounded in the 6 training docs (الدليل الشامل + الملفات 1-4 + الملف الخامس/الداشبورد).
// The correct answer is authored at index 0 here; the server SHUFFLES options per
// attempt (see exam.ts) so position carries no signal, and `correctIndex` is NEVER
// sent to the client (M3 fix). Difficulty rises 1→5 (early items have an obviously
// wrong distractor to build confidence; late items are best-answer nuance).
//
// NOTE: provisional bank (~40). Expand toward 50+ for stronger anti-cheat rotation.

export type AcademyCategory =
  | 'product' | 'pricing' | 'selling' | 'objections'
  | 'psychology' | 'productivity' | 'dashboard' | 'ethics';

export interface BankQuestion {
  id: string;
  category: AcademyCategory;
  difficulty: 1 | 2 | 3 | 4 | 5;
  text: string;
  /** Exactly 4 options; index 0 is the correct one (shuffled at serve time). */
  options: [string, string, string, string];
  source: string;
}

/** Provisional pass mark — MUST be replaced by a standard-set cut (H4) before go-live. */
export const STAGE1_PASS_THRESHOLD = 0.8;

export const QUESTION_BANK: BankQuestion[] = [
  // ── Difficulty 1 — basics ─────────────────────────────
  { id: 'q01', category: 'product', difficulty: 1, source: 'ملف 1',
    text: 'يعني إيه ATS؟',
    options: ['نظام بيفلتر السير الذاتية آليًا قبل ما حد يشوفها', 'برنامج تصميم جرافيك', 'موقع سوشيال ميديا', 'تطبيق مكالمات'] },
  { id: 'q02', category: 'pricing', difficulty: 1, source: 'الدليل',
    text: 'سعر الـCV ATS بلغة واحدة؟',
    options: ['250 ج', '100 ج', '500 ج', '1000 ج'] },
  { id: 'q03', category: 'product', difficulty: 1, source: 'الدليل',
    text: 'الـCV ATS بيشمل معاه إيه؟',
    options: ['Cover Letter احترافي', 'بطاقة عمل', 'فيديو تعريفي', 'صورة متحركة'] },
  { id: 'q04', category: 'productivity', difficulty: 1, source: 'ملف 4',
    text: 'العميل «الساخن» هو اللي؟',
    options: ['بيسأل عن الدفع/التسليم وقرّب يقفل', 'سأل وسكت', 'قال «هفكر» ومشي', 'مش بيرد خالص'] },
  { id: 'q05', category: 'selling', difficulty: 1, source: 'ملف 2',
    text: 'بعد ما تعرض السعر، الأحسن تقفل بإيه؟',
    options: ['«نبدأ؟»', '«في انتظارك»', 'تسكت وتستنى', 'تكرر السعر تاني'] },
  { id: 'q06', category: 'dashboard', difficulty: 1, source: 'ملف 5',
    text: 'عشان ترد على العملاء بتروح لأنهي شاشة؟',
    options: ['الإنبوكس (الواتساب)', 'التقارير', 'الفواتير', 'الإعدادات'] },
  { id: 'q07', category: 'ethics', difficulty: 1, source: 'الدليل',
    text: 'الكتابة الصح لاسم الشركة؟',
    options: ['CVeeez', 'Cveezy', 'cveez', 'CVEEZ'] },
  { id: 'q08', category: 'psychology', difficulty: 1, source: 'ملف 3',
    text: 'الناس بتشتري أساسًا بإيه؟',
    options: ['بالعاطفة وتبرّر بالعقل', 'بالعقل البحت فقط', 'بالصدفة', 'بالسعر الأرخص دايمًا'] },

  // ── Difficulty 2 ──────────────────────────────────────
  { id: 'q09', category: 'pricing', difficulty: 2, source: 'الدليل',
    text: 'ضمان باقة «وظيفتك علينا»؟',
    options: ['استرجاع كامل 100%', 'استرجاع 50%', 'استرجاع الثلث', 'مفيش ضمان'] },
  { id: 'q10', category: 'pricing', difficulty: 2, source: 'الدليل',
    text: 'سعر باقة VIP الشاملة بالظبط؟',
    options: ['980 ج', '950 ج', '1000 ج', '900 ج'] },
  { id: 'q11', category: 'product', difficulty: 2, source: 'ملف 1',
    text: 'قبل ما تقول سعر البورتفوليو، بتعمل إيه الأول؟',
    options: ['تسأل: PDF ولا Landing Page؟', 'تقول أعلى سعر', 'تعرض خصم فورًا', 'تقول أرخص سعر'] },
  { id: 'q12', category: 'productivity', difficulty: 2, source: 'ملف 4',
    text: 'التوزيع الصح لطاقتك على العملاء؟',
    options: ['60% ساخن / 30% دافي / 10% بارد', 'بالتساوي على الكل', 'كله على الباردين', 'كله على الدافيين'] },
  { id: 'q13', category: 'selling', difficulty: 2, source: 'ملف 2',
    text: '«بيع القيمة قبل السعر» معناها؟',
    options: ['تشرح العميل هياخد إيه قبل ما تقول الرقم', 'تقول الرقم في الأول', 'تبدأ بخصم', 'متتكلمش عن القيمة'] },
  { id: 'q14', category: 'objections', difficulty: 2, source: 'ملف 3',
    text: 'إطار Feel-Felt-Found بيبدأ بإيه؟',
    options: ['التعاطف: «أنا فاهم إحساسك»', 'الرد بالسعر فورًا', 'الضغط على العميل', 'تجاهل الاعتراض'] },
  { id: 'q15', category: 'dashboard', difficulty: 2, source: 'ملف 5',
    text: 'عشان تعرف تبدأ بمين، بتروح لأنهي شاشة؟',
    options: ['طابور الواتساب', 'الفواتير', 'التقويم', 'الإعدادات'] },
  { id: 'q16', category: 'product', difficulty: 2, source: 'ملف 1',
    text: 'الـHR بياخد قد إيه على الـCV أول نظرة؟',
    options: ['6-7 ثواني', 'دقيقتين', 'نص ساعة', 'يوم كامل'] },

  // ── Difficulty 3 ──────────────────────────────────────
  { id: 'q17', category: 'selling', difficulty: 3, source: 'ملف 2',
    text: 'الترتيب الصح لأسئلة SPIN؟',
    options: ['Situation → Problem → Implication → Need', 'Need → Problem → Situation → Implication', 'Problem → Situation → Need → Implication', 'عشوائي'] },
  { id: 'q18', category: 'objections', difficulty: 3, source: 'ملف 3',
    text: 'العميل قال «غالي» — الأحسن؟',
    options: ['تكشف السبب الحقيقي وتربط السعر بالقيمة', 'تنزّل السعر فورًا', 'تسيبه', 'تقوله مفيش خصم خالص'] },
  { id: 'q19', category: 'productivity', difficulty: 3, source: 'ملف 4',
    text: 'العميل بعت وماردّش — أحسن متابعة؟',
    options: ['رسالة فيها قيمة (نصيحة/معلومة مفيدة)', '«في انتظار ردك» متكررة', 'نفس القالب 5 مرات', 'تسيبه نهائي'] },
  { id: 'q20', category: 'selling', difficulty: 3, source: 'ملف 2',
    text: 'الإغلاق الافتراضي (Assumptive Close) يعني؟',
    options: ['تتصرّف كإنه قرّر وتطلب بياناته', 'تسأل «تحب تاخدها؟»', 'تسكت', 'تعرض خصم'] },
  { id: 'q21', category: 'product', difficulty: 3, source: 'ملف 1',
    text: 'عميل رايح السعودية — تعرض إيه؟',
    options: ['Gulf CV مزدوج اللغة', 'CV عادي بلغة واحدة', 'Europass', 'Portfolio بس'] },
  { id: 'q22', category: 'product', difficulty: 3, source: 'ملف 1',
    text: 'عميل بيدوّر شغل remote مع شركة أجنبية — الأنسب؟',
    options: ['CV إنجليزي قوي + LinkedIn', 'Standard CV بس', 'Gulf CV', 'Portfolio بس'] },
  { id: 'q23', category: 'ethics', difficulty: 3, source: 'الدليل',
    text: 'تكنيك «ثياتر الإدارة» بيتعمل صح إمتى؟',
    options: ['الخصم في حدود المسموح (20%) وترجع «تمثيليًا» بعد دقيقة', 'تخترع عرض وهمي بينتهي', 'تكذب على العميل', 'تضغط بإلحاح كاذب'] },
  { id: 'q24', category: 'psychology', difficulty: 3, source: 'ملف 3',
    text: 'مثال على «إشارة شراء» (اقفل دلوقتي)؟',
    options: ['«بتخلصوها في قد إيه؟»', '«هفكر»', '«هشوف»', 'سكوت طويل بعد السعر'] },
  { id: 'q25', category: 'objections', difficulty: 3, source: 'ملف 3',
    text: '«هفكر وأرجعلك» غالبًا معناها؟',
    options: ['عنده قلق مخفي محتاج يتكشف', 'رفض نهائي أكيد', 'إنه هيرجع مضمون', 'إنه زعلان'] },
  { id: 'q26', category: 'dashboard', difficulty: 3, source: 'ملف 5',
    text: 'بعد ما تقفل البيعة، أسرع طريقة تسجّل الأوردر؟',
    options: ['إنشاء سريع (Ctrl+Shift+N)', 'تكتبها في ورقة', 'تبعت إيميل للإدارة', 'تسيبها لبكرا'] },
  { id: 'q27', category: 'dashboard', difficulty: 3, source: 'ملف 5',
    text: 'ظهرلك إن «نافذة الـ24 ساعة» انتهت — تعمل إيه؟',
    options: ['تبعت قالب (Template) معتمد', 'تبعت رسالة حرة عادي', 'تسيب العميل', 'تعيد تشغيل الصفحة'] },

  // ── Difficulty 4 — best-answer ────────────────────────
  { id: 'q28', category: 'selling', difficulty: 4, source: 'ملف 2/3',
    text: 'العميل حماسه عالي وبيسأل عن الدفع، وإنت لسه بتشرح مميزات — الأصح؟',
    options: ['توقف الشرح وتقفل فورًا', 'تكمّل كل المميزات الأول', 'تعرض باقة أغلى', 'تسأله عن مجاله تاني'] },
  { id: 'q29', category: 'objections', difficulty: 4, source: 'ملف 3',
    text: 'عميل بيقول «الناس التانية أرخص» — الأصح؟',
    options: ['تبرّر الفرق بالقيمة من غير ما تقلّل المنافس', 'تقلّل المنافس', 'تنزّل سعرك تحتهم', 'تسيبه'] },
  { id: 'q30', category: 'productivity', difficulty: 4, source: 'ملف 4',
    text: 'قدامك 60 محادثة — تبدأ بإيه؟',
    options: ['الجدد + الساخنين اللي مستنيين رد', 'أقدم محادثة', 'الباردين الأول', 'عشوائي'] },
  { id: 'q31', category: 'productivity', difficulty: 4, source: 'ملف 4',
    text: 'استخدام القوالب الصح؟',
    options: ['قالب كأساس + تخصيص باسم العميل وموقفه', 'نفس القالب زي ما هو للكل', 'تكتب من الصفر كل مرة', 'متستخدمش قوالب'] },
  { id: 'q32', category: 'psychology', difficulty: 4, source: 'ملف 3',
    text: 'عميل زعلان وبيتكلم بحدّة — الأصح؟',
    options: ['تهدا وتعترف بمشاعره وتركّز على الحل', 'ترد بنفس الحدّة', 'تتجاهله', 'تدافع عن نفسك بقوة'] },
  { id: 'q33', category: 'ethics', difficulty: 4, source: 'ملف 2/3',
    text: 'عميل فعلًا مش قادر يدفع دلوقتي — الأصح؟',
    options: ['تحترم ده وتعرض بديل أرخص أو تسيبه بلطف', 'تضغط عليه لحد ما يدفع', 'تخترع إلحاح كاذب', 'تقفل المحادثة بجفاء'] },
  { id: 'q34', category: 'psychology', difficulty: 4, source: 'ملف 3/الدليل',
    text: 'تستخدم «الدليل الاجتماعي» إزاي بشكل صح وأخلاقي؟',
    options: ['أوصاف عامة/أرقام من غير أسماء عملاء حقيقيين', 'تنشر اسم عميل حقيقي كشهادة', 'تخترع شهادات', 'تكشف بيانات عميل تاني'] },

  // ── Difficulty 5 — fine nuance ────────────────────────
  { id: 'q35', category: 'psychology', difficulty: 5, source: 'ملف 3',
    text: 'عميل متردد وصله السعر وسكت فترة — الأصح دلوقتي؟',
    options: ['تطمّنه وتكشف قلقه قبل الإغلاق', 'تضغط بإغلاق فوري', 'تكرر السعر', 'تعرض خصم على طول'] },
  { id: 'q36', category: 'selling', difficulty: 5, source: 'ملف 2/3',
    text: 'عميل جاهز واضح (قال «تمام حلو») — الأصح؟',
    options: ['إغلاق مباشر «نبدأ؟» من غير مميزات زيادة', 'تشرح مميزات أكتر تتأكد', 'تعرض أبسيل كبير الأول', 'تستنى هو يبدأ'] },
  { id: 'q37', category: 'product', difficulty: 5, source: 'ملف 1',
    text: 'فريلانسر مصمم عايز رابط يحطه في LinkedIn ويشارك شغله — الأنسب؟',
    options: ['Landing Page', 'PDF Portfolio', 'CV Standard', 'Gulf CV'] },
  { id: 'q38', category: 'productivity', difficulty: 5, source: 'ملف 4',
    text: 'آخر الشيفت — الأهم تعمل إيه؟',
    options: ['تبعت المتابعات وتسجّل حالة كل محادثة للي بعدك', 'تبدأ عملاء جدد', 'تقفل بدري', 'تسيب كله للي بعدك من غير ترتيب'] },
  { id: 'q39', category: 'pricing', difficulty: 5, source: 'الدليل',
    text: 'عميل عايز خصم أعلى من 20% — الأصح؟',
    options: ['ترجع للإدارة فعليًا', 'تديله على طول', 'ترفض بجفاء', 'تقوله مفيش خصومات'] },
  { id: 'q40', category: 'selling', difficulty: 5, source: 'ملف 2',
    text: 'أخطر خطأ في لحظة الإغلاق؟',
    options: ['تسيب العميل معلّق بـ«في انتظارك»', 'تقفل بسؤال فعّال', 'تقرا إشارة الشراء', 'تطلب البيانات'] },
];
