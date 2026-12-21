import { previewDisplayText, PREVIEW_DISPLAY_LIMITS as displayLimits } from './scrub';
import { FUNNEL_LIMITS, type HandoffReason, type PreviewResult } from './types';
import type { AddGuideSection } from './grammar';
import type { DutyChoice, UnappliedEdit } from '../cv/types';
import type { DigestItem, DigestReply, Summary, SummaryKit, SummarySent } from '../daily/types';
import { DEFAULT_ALLOC_CONFIG, nextCairoYmd } from '../alloc/config';
import { DEFAULT_DAILY_CONFIG } from '../daily/config';
import { stripInvisibleMarks } from '@/lib/funnel/arabic';
import { businessWeekday, businessYmd, formatBusinessTime } from '@/lib/tz';

export const ROUTING_QUESTION = 'أهلاً بيك 👋 معاك سند، مساعد CVeeez للوظايف.\nحضرتك بتدوّر على شغل ولا عايز تعمل CV؟\n1️⃣ بدوّر على شغل\n2️⃣ عايز أعمل CV';
export const ROUTING_REASK = 'معلش مفهمتش 🙏 ابعت 1 لو بتدوّر على شغل، أو 2 لو عايز تعمل CV';
export const WRITE_PLEASE = 'ممكن تكتبلي كتابة؟ 🙏';
// Interim wording (owner 28-Nov, R-04) until the lawyer replies; stored consents carry CONSENT_NOTICE_VERSION.
export const CONSENT_NOTICE_V1 = 'قبل ما نبدأ، محتاج موافقتك على الآتي:\n• سند هيحلل الـ CV بتاعك بالذكاء الاصطناعي عشان يدورلك على وظايف. بياناتك بتتحلل وبتتخزن عند مزودين خدمة برّه مصر (زي Google)، للغرض ده بس.\n• هنبعتلك على واتساب وظايف وتحديثات. توقفها في أي وقت لو بعت «وقف».\n• مفيش أي فلوس هتتدفع غير لو وافقت بنفسك على باقة مدفوعة.\n• لو مااشتركتش، بياناتك بتتمسح بعد 90 يوم من آخر رسالة.\n• لو كتبت «امسح بياناتي» في أي وقت، هنوقف استخدامها فوراً ونمسحها خلال 30 يوم (والنسخ الاحتياطية بتتمسح بعدها بـ 30 يوم كمان).\nموافق؟ ابعت «موافق» أو 1. مش موافق؟ ابعت 2';
export const CONSENT_REASK = 'محتاج ردك على الموافقة الأول 🙏 ابعت 1 لو موافق أو 2 لو مش موافق';
export const MASTER_APPROVAL_CLARIFY = 'راجع آخر ملف CV وصلك، وابعت 1 لو تمام أو 2 لو عايز تعدّل.';
export const MASTER_APPROVAL_WAITING = 'النسخة الجديدة في الطريق. راجع ملف الـ CV لما يوصلك وبعدين أكد الموافقة.';
export const DAILY_REPLY_RETRY = 'مش قادر أراجع ردك دلوقتي 🙏 ابعته تاني بعد شوية.';
/** A yes to a STOP/erasure question older than 24 h (audit Dec 21). */
export const CONTROL_EXPIRED = 'سؤالي عن الإيقاف/المسح كان من أكتر من يوم، فمش هنفّذ حاجة دلوقتي 🙏 لو لسه عايز ابعت «وقف» أو «امسح بياناتي» تاني.';
export const CONTROL_REPLY_CLARIFY = 'محتاج أتأكد من قصدك 🙏 ابعت «وقف» للإيقاف، أو «امسح بياناتي» للمسح.';
export const CONSENT_FILE_WAITING = 'وصلني الملف ✅ بس مش هقراه غير بعد موافقتك. ابعت 1 لو موافق أو 2 لو مش موافق';
export const CONSENT_REFUSED = 'تمام، مش هنستخدم بياناتك في أي حاجة. لو غيّرت رأيك ابعت «موافق».';
export const ASK_CV = 'تمام ✅ ابعتلي الـ CV بتاعك: ملف PDF (لحد 4 صفحات)، أو صور (لحد 3)، أو اكتبلي خبرتك في رسالة، أو ابعت voice أقل من دقيقتين.';
export const ASK_CV_REASK = 'ابعتلي الـ CV ملف PDF أو صور، أو اكتبلي خبرتك بالتفصيل (الوظيفة، سنين الخبرة، المكان).';
export const PHOTO_ACK = 'وصلت الصورة ✅ لو الـ CV فيه صفحات تانية ابعتها، ولو خلاص ابعت 1';
export const COLLECT_HINT = 'لو خلصت ابعت 1، أو ابعت باقي الصفحات';
export const PDF_TOO_BIG = 'الملف كبير شوية، ابعته أقل من 5 ميجا أو ابعت صور';
export const PDF_TOO_MANY_PAGES = 'الملف أكتر من 4 صفحات، ابعت نسخة أقصر أو صور لأهم الصفحات';
export const FILE_UNREADABLE = 'مش قادر أفتح الملف ده، ابعته PDF تاني أو صور';
export const FILE_UNSUPPORTED = 'النوع ده مش بقدر أقراه، ابعت الـ CV ملف PDF أو صور، أو اكتبلي خبرتك';
export const SYNTHETIC_FIXTURES_ONLY = 'في المحادثة الوهمية ابعت السيرة من الأزرار الجاهزة بس 🙏';
export const IMAGE_TOO_BIG = 'الصورة كبيرة شوية، ابعتها أصغر من 5 ميجا';
export const REFUSED_HINT = 'لو حابب نكمل ابعت «موافق»';
export const VOICE_FORMAT = 'ابعت voice note عادي من واتساب، أو اكتبلي';
export const VOICE_TOO_LONG = 'الـ voice طويل، خليه أقل من دقيقتين أو اكتبلي';
export const VOICE_FAILED = 'مقدرتش أسمع الـ voice كويس، ممكن تكتبلي؟';
/** A file sent while staff held the chat whose bytes were not kept (owner 2-أ). */
export const HELD_MEDIA_RESEND = 'معلش الملف اللي بعته وإنت مع الفريق موصلنيش، ابعته تاني لو سمحت 🙏';
/** Who Sanad is, for «انتو مين؟ ده نصب؟» (live test Dec 21). Every line is a promise the code keeps (consent notice, pitch, JOBS_HELP). */
export const TRUST_ANSWER = 'معاك سند، مساعد الوظايف من CVeeez 👋 CVeeez شركة مصرية بتكتب الـ CV وبتساعد الناس في التقديم على الشغل.\n'
  + '• المعاينة مجانية: بتشوف فيها وظايف حقيقية مناسبة ليك قبل ما تدفع أي حاجة.\n'
  + '• مفيش أي فلوس غير لو وافقت بنفسك على باقة مدفوعة، والدفع بيكون بس بالطرق اللي بنبعتها هنا.\n'
  + '• مفيش ضمان للتعيين، وتقدر توقف في أي وقت لو بعت «وقف».';
/** Owner 5-أ: one message on a provider outage; Sanad retries by itself (never «ابعت 1»). */
export const MASTER_PREPARING = 'بجهّز الـ CV بتاعك، هيوصلك خلال دقايق 🙏';
export const CV_READING = 'بقرأ الـ CV بتاعك دلوقتي، هرد عليك خلال دقايق 🙏';
/** A stray non-CV image/file after the CV was already accepted (live test Dec 21: a transfer screenshot). */
export const REPLACEMENT_REJECTED = 'الصورة دي مش باين إنها CV، فسيبت الـ CV اللي معايا زي ما هو ✅ لو عايز تغيّره ابعت الـ CV الجديد كامل.';
/** A malformed email in an email question (live test Dec 21: «name@example,com»). */
export const EMAIL_TYPO_HINT = 'الإيميل شكله فيه غلطة صغيرة (زي فصلة بدل النقطة أو مسافة). ابعته تاني كده: name@example.com، أو ابعت «تخطي».';
/** A residence correction in the middle of onboarding. */
export const residencyCorrectedAr = (place: string): string => `تمام، عدّلت السكن لـ ${place} ✅`;
export const NOT_CV = 'الملف ده مش باين إنه CV 🤔 ابعت الـ CV بتاعك PDF أو صور، أو اكتبلي خبرتك';
export const NO_TRACK = 'سند لسه مش بيخدم المجال ده 🙏 سند بيخدم المهندسين والمحاسبين والمبيعات وخدمة العملاء والكول سنتر والبرمجة والـIT والتسويق والتصميم والموارد البشرية والإدارة والمشتريات والمخازن واللوجستيات';
export const FREE_BUSY = 'فيه ضغط على الخدمة المجانية دلوقتي 🙏 جرّب تاني بعد شوية وابعت 1';
export const ATTEMPTS_USED = 'الفحص المجاني بيشمل ملف واحد بس.';
export const CARD_REASK = 'ابعت 1 لو الكلام صح، أو 2 لو محتاج تعدّل';
export const EDIT_ASK = 'قولي إيه اللي محتاج يتعدّل وأنا أظبطه (مثلاً: خبرتي 6 سنين، أو أنا ساكن في الجيزة)';
export const EDIT_FAILED = 'مقدرتش أفهم التعديل، ممكن تكتبه تاني بشكل أوضح؟';
export const PREVIEW_USED_BEFORE = 'الرقم ده خد الفحص المجاني قبل كده.';
export const PREVIEW_NONE = 'دوّرت في وظايف آخر أسبوع ومالقيتش حاجة مناسبة ليك لسه 🙏';
export const PREVIEW_FOOTER = '(بيانات التقديم على باقي الوظايف بتوصلك بعد الاشتراك)';
export const PITCH_FIRST_SENTENCE = 'بدوّرلك كل يوم وبفصّل CV لكل وظيفة. اللي بالإيميل بقدّم عليها بنفسي، واللي على المواقع ببعتلك الملف واللينك وتدوس تقديم.';
export const SUBSCRIBE_PROMPT = 'لو حابب تشترك ابعت «اشترك»';
export const PITCH = PITCH_FIRST_SENTENCE + '\nتحب تشترك؟ ابعت «اشترك»';
export const HOW_IT_WORKS = PITCH_FIRST_SENTENCE + '\nبعد الاشتراك هسألك كام سؤال، وبعدها هبعتلك الوظايف المناسبة أول بأول.\n' + SUBSCRIBE_PROMPT;
export const PAYWALL_MENU = 'تقدر تكتب «اشترك» لو حابب تشترك، أو «بكام» للسعر، أو «ازاي» لو عايز تعرف سند بيشتغل ازاي';
export const PAYWALL_COURTESY = `العفو 🙏 ${PAYWALL_MENU}`;
export const HANDOFF_CV_ON_SHIFT = 'تمام 👍 هحوّلك دلوقتي لزميلي في فريق الـ CV يساعدك';
export const HANDOFF_CV_OFF_SHIFT = 'تمام 👍 هحوّلك لفريق الـ CV وهيردوا عليك في أقرب وقت';
export const HANDOFF_SUB_ON_SHIFT = 'تمام 👍 زميلي هيكمل معاك تفاصيل الاشتراك والدفع دلوقتي';
export const HANDOFF_SUB_OFF_SHIFT = 'تمام 👍 الفريق هيأكد معاك تفاصيل الاشتراك في أقرب وقت';
export const HANDOFF_GENERIC = 'هحوّلك لحد من الفريق يساعدك 🙏';
export const ERASED = 'تمام ✅ وقفنا أي استخدام لبياناتك، وهتتمسح خلال 30 يوم.\nلو كنت ربطت جيميل، فصلناه دلوقتي. الإيميلات اللي اتبعتت قبل كده بتفضل في «المرسل» عندك في جيميل، ومنقدرش نمسحها من هناك.';
export const STOPPED = 'تمام، مش هنبعتلك رسايل تاني من سند.';
export const CONFIRM_STOP = 'تحب نوقف رسايل سند خالص؟ ابعت 1 لو أيوه';
export const CONFIRM_ERASURE = 'تحب نمسح كل بياناتك عندنا؟ ابعت 1 لو أيوه';
export const ACTIVATED = 'تم تفعيل اشتراكك في سند ✅ هسألك كام سؤال صغيرين عشان أدوّرلك صح.';
export const ONBOARDING_REASK_PREFIX = 'معلش مفهمتش 🙏 ';
// Review round 2, S2#15: more than 20 exclusions is refused, never cut; the question follows (resume point).
export const ONBOARDING_EXCLUDED_TOO_MANY = 'دي أكتر من 20 شركة 🙏 أقدر أحفظ لحد 20 بس، فابعت أهم 20 شركة مش عايزني أقدّم فيها عشان مفيش اسم يضيع.\n\n';
// Review round 2, S1#13: a file mid-questions is not used; say so, then repeat the question (the resume point).
export const ONBOARDING_FILE_NOT_USED = 'الملف ده مستخدمتوش 🙏 نخلّص الأسئلة الأول، وبعدها لو عايز تغيّر الـ CV ابعت «عدّل الـ CV» وبعدين ابعت الملف الجديد.\n\n';
/** S1#13: an active subscriber's PDF is neither a CV replacement nor a forward until the customer says which. */
export const ACTIVE_PDF_NOT_USED = 'الملف ده مستخدمتوش 🙏 لو ده CV جديد وعايزني أشتغل بيه بدل القديم، ابعت «عدّل الـ CV» وبعدين ابعت الملف تاني. ولو ده إعلان وظيفة، ابعته صورة أو انسخ كلامه هنا.';
export const Q_RESIDENCY = 'ساكن فين؟ اكتب المنطقة والمحافظة (مثلاً: مدينة نصر، القاهرة)';
export const Q_RESTRICT = 'تحب الوظايف تكون فين؟\n1️⃣ أي مكان في القاهرة الكبرى (القاهرة والجيزة)\n2️⃣ محافظتي بس';
export const Q_MILITARY = 'موقفك من التجنيد إيه؟\n1️⃣ أدّيت الخدمة\n2️⃣ معفي\n3️⃣ إعفاء مؤقت\n4️⃣ مؤجل\n5️⃣ مش منطبق عليّا';
export const Q_NOTICE = 'لو اتقبلت في شغل، تقدر تبدأ إمتى؟\n1️⃣ فوراً\n2️⃣ خلال أسبوعين\n3️⃣ خلال شهر\n4️⃣ أكتر من شهر';
export const Q_SALARY = 'أقل مرتب شهري تقبله كام جنيه؟ اكتب رقم، أو 0 لو مش فارقة';
export const Q_CURRENT_EMPLOYER = 'انت شغال دلوقتي؟ لو آه اكتب اسم الشركة، ولو لأ اكتب «لا»';
export const excludedSavedAr = (names: string[]): string => `تمام، مش هقدّم في: ${names.map(n => `«${n}»`).join('، ')} ✅`;
export const Q_EXCLUDED = 'فيه شركات مش عايزني أقدّم فيها؟ اكتب أساميها وافصل بينها بـ «،» أو اكتب «لا»\n(شركتك الحالية مش هقدّم فيها أصلاً)';
export const excludedQuestionAr = (employer?: string | null) => employer
  ? Q_EXCLUDED.replace('(شركتك الحالية مش هقدّم فيها أصلاً)', `(شركتك الحالية «${employer}» مش هقدّم فيها أصلاً)`) : Q_EXCLUDED;
export const Q_APPLY_CONSENT_V1 = 'آخر سؤال: موافق إن سند يقدّم باسمك من إيميلك على الوظايف اللي بالإيميل، ويبعتلك الملف واللينك للوظايف اللي على المواقع؟\n1️⃣ موافق\n2️⃣ مش موافق';
export const ONBOARDING_DONE = 'تمام، كده ملفك جاهز ✅ هبدأ أدوّرلك وأبعتلك الوظايف المناسبة.';
export const GMAIL_CONNECT_HINT = 'عشان أقدّم من إيميلك على الوظايف اللي بالإيميل، ابعت «اربط الإيميل» وهيوصلك لينك الربط.';
export const gmailConnectedAr = (email: string) =>
  `تم ربط Gmail ✅ (${email})\nمن دلوقتي طلبات التقديم اللي توافق عليها هتتبعت من الإيميل ده، وهتلاقيها عندك في «المرسل».\nلو مش انت اللي ربطته ابعت «افصل الإيميل».`;
export const ONBOARDING_DONE_NO_APPLY ='تمام ✅ مش هقدّم باسمك على أي وظيفة. هبعتلك الوظايف المناسبة والملفات وانت تقدّم بنفسك.';
export const BUSY_PAID = 'فيه ضغط على الخدمة دلوقتي 🙏 جرّب تاني بعد شوية وابعت 1';
export const PAID_NEED_CV = 'تمام ✅ فاضل حاجة واحدة: ابعتلي الـ CV بتاعك (ملف PDF أو صور، أو اكتبلي خبرتك في رسالة) عشان أبدأ أدوّرلك.';
export const PAID_REVIEW_CARD = 'تمام ✅ راجع بياناتك الأول:';
export const ACTIVE_ACK = 'تمام 👍 أنا شغال على الوظايف بتاعتك.';
export const ACTIVE_COURTESY = 'العفو 🙏 لو محتاج حاجة ابعت «مساعدة».';
export const CHAT_ACK = 'أهلاً بيك 🙏';
export const CHAT_COURTESY = 'تسلم 🙏';
export const GMAIL_BEFORE_APPLY = 'ربط Gmail بيكون بعد تفعيل الاشتراك والموافقة على التقديم من إيميلك.';
export const GMAIL_UNAVAILABLE = 'ربط Gmail مش متاح دلوقتي، جرّب تاني بعد شوية.';
export const GMAIL_ALREADY_CONNECTED = 'Gmail مربوط بالفعل ✅ لو عايز تغيّر الإيميل ابعت «افصل الإيميل» وبعدها «اربط الإيميل».';
export const COMPLAINT_ACK = 'حقك علينا 🙏 قولي تفاصيل المشكلة عشان نساعدك.';
export const JOBS_HELP = 'الوظايف بتعتمد على تخصصك وخبرتك والمتاح، والمرتب حسب إعلان كل وظيفة. مفيش ضمان للتعيين.';
export const PAID_NEXT_STEPS = 'هنكمل أسئلة الاشتراك، وبعدها تراجع الـ CV وتوافق عليه. بعدها هبعتلك الوظايف المناسبة وتختار اللي أقدّم عليه.';
export const ACTIVE_HELP = 'لو محتاج تعرف اللي جاي ابعت «الخطوة الجاية». للموافقة على وظايف القائمة ابعت أرقامها زي «1 3». لو عايز تعدّل الـ CV ابعت «عدّل الـ CV». للإيقاف ابعت «وقف»، ولمسح بياناتك «امسح بياناتي»، ولفصل Gmail «افصل الإيميل».';
export const NEXT_STEPS = 'كده دورك تراجع قائمة الوظايف اللي هتوصلك في أيام العمل، من الأحد للخميس ما عدا الإجازات. ابعت أرقام الوظايف اللي موافق عليها زي «1 3»، أو «كله» للموافقة على القائمة، أو «لا» لو مش مناسبك حاجة. لو بترد على قائمة قديمة، استنى توضيح القائمة الحالية.\nالوظايف اللي بالإيميل: بعد موافقتك على التقديم وربط Gmail، التقديمات اللي توافق عليها بتتجهّز وتتراجع وبتتبعت من إيميلك خلال مواعيد العمل. الوظايف اللي على المواقع: بنبعتلك ملف CV مفصّل + لينك التقديم عشان تقدّم بنفسك.\nفي موعد الملخص اليومي هتعرف اللي اتبعت واللي لسه مستني، وتوصلك الملفات الجاهزة للوظايف اللي على المواقع. وفي آخر يوم عمل فيه متابعة أسبوعية.\nتقدر تبعتلي إعلان وظيفة لمراجعته. لو عايز تعدّل الـ CV ابعت «عدّل الـ CV». للإيقاف ابعت «وقف»، ولمسح بياناتك «امسح بياناتي»، ولفصل Gmail «افصل الإيميل».';
export const PAYMENT_SCREENSHOT = 'لو حوّلت، ابعت صورة التحويل هنا عشان زميلنا يتأكد من الدفع ويفعّل اشتراكك.';
export const PAYMENT_RECEIVED = 'استلمنا صورة التحويل ✅ زميلنا هيتأكد من الدفع ويفعّل اشتراكك في أقرب وقت';
/** Audit #15: the screenshot's download failed — never claim it arrived. */
export const PAYMENT_MEDIA_MISSING = 'الصورة موصلتش عندي كويس 🙏 ابعتها تاني لو سمحت، وزميلنا هيتابع معاك تفعيل الاشتراك';
export const ACTIVE_VOICE_CONTROL_HINT = 'لو عايز توقف الرسايل اكتب «وقف»، ولو عايز تمسح بياناتك اكتب «امسح بياناتي».';
// Review round 2, S1#14: a forward is screened and kept private (PLAN.md 548). Nothing applies to it, so the
// acknowledgement must not promise processing; the customer applies before the deadline.
export const FORWARD_ACK = 'وصلتني الوظيفة ✅ راجعتها ومالقيتش فيها حاجة مش مطمّنة. أنا مش بقدّم على الإعلانات اللي بتبعتهالي، فلو مناسبة ليك قدّم عليها بنفسك قبل ما التقديم يقفل.';
/** Audit #9: the copy Sanad screened may be incomplete — no reassurance, only the fee warning. */
export const FORWARD_ACK_UNVERIFIED = 'وصلتني الوظيفة ✅ أنا مش بقدّم على الإعلانات اللي بتبعتهالي، فلو مناسبة ليك قدّم عليها بنفسك قبل ما التقديم يقفل. وخلي بالك: أي جهة تطلب منك فلوس قبل الشغل (رسوم أو تأمين) متدفعلهاش.';
export const FORWARD_REJECTED = 'الإعلان ده فيه حاجات مش مطمّنة (زي طلب فلوس)، مش هقدّم عليه 🙏';
export const FORWARD_FAILED = 'مقدرتش أقرا الإعلان ده، ممكن تبعته كتابة؟';
export const FORWARD_DAILY_LIMIT = 'وصلت للحد اليومي لمراجعة الإعلانات 🙏 هقدر أراجع إعلانات تانية بكرة.';

export function previewMessageAr(result: PreviewResult): string {
  if (result.status === 'none') return PREVIEW_NONE;
  const items = result.items.slice(0, FUNNEL_LIMITS.previewItems);
  const n = items.length;
  const countText = n === 2 ? 'وظيفتين مناسبين' : `${n} ${n >= 3 && n <= 10 ? 'وظايف' : 'وظيفة'} مناسبة`;
  let text = `لقيتلك ${countText} ليك 👇`;
  for (const raw of items) {
    const item = { ...raw, titleAr: previewDisplayText(raw.titleAr, displayLimits.title),
      employerAr: raw.employerAr && previewDisplayText(raw.employerAr, displayLimits.employer),
      placeAr: raw.placeAr && previewDisplayText(raw.placeAr, displayLimits.place),
      reasonsAr: raw.reasonsAr.slice(0, 3).map(reason => previewDisplayText(reason, displayLimits.reason)) };
    text += `\n\n${item.rank}) ${item.titleAr}${item.employerAr ? ` — ${item.employerAr}` : ''}${item.placeAr ? ` — ${item.placeAr}` : ''}${item.fresh ? ' 🆕' : ''}`;
    if (item.reasonsAr.length) text += `\nليه مناسبة: ${item.reasonsAr.join('، ')}`;
    if (item.near) text += '\nقريبة من مجالك (مش مطابقة 100%)';
    text += '\n' + (item.channel === 'email' ? '✉️ هقدّم عليها بنفسي' : '📄 هجهزلك الملف وتدوس تقديم');
  }
  for (const item of items) {
    if (!item.contact || item.contact.value.length > displayLimits.contact) continue;
    text += item.contact.kind === 'url'
      ? `\n🔗 لينك التقديم على الوظيفة رقم ${item.rank}: ${item.contact.value}`
      : `\n✉️ إيميل التقديم على الوظيفة رقم ${item.rank}: ${item.contact.value}`;
    break;
  }
  return (text + (n > 1 ? '\n' + PREVIEW_FOOTER : '')).slice(0, displayLimits.message);
}

export const CV_HANDOFF_REASONS: readonly HandoffReason[] = ['cv_request', 'both', 'no_cv', 'price_cv', 'mixed'];
export const HIGH_PRIORITY_REASONS: readonly HandoffReason[] = ['subscribe', 'price', 'payment', 'paywall_media'];
export function handoffLineAr(reason: HandoffReason, moderatorActive: boolean): string {
  if (reason === 'ad_lead' || reason === 'moderator') return '';
  if (CV_HANDOFF_REASONS.includes(reason)) return moderatorActive ? HANDOFF_CV_ON_SHIFT : HANDOFF_CV_OFF_SHIFT;
  if (HIGH_PRIORITY_REASONS.includes(reason)) return moderatorActive ? HANDOFF_SUB_ON_SHIFT : HANDOFF_SUB_OFF_SHIFT;
  return reason === 'no_track' ? NO_TRACK + '\n' + HANDOFF_GENERIC : HANDOFF_GENERIC;
}

// Reuse one formatter: allocating Intl formatters per turn exhausted production memory.
const cairoDayMonth = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', day: 'numeric', month: 'numeric' });
export function renewedAr(endsAtMs: number | null | undefined): string {
  return 'تم تجديد اشتراكك في سند ✅' + (endsAtMs ? ` لحد يوم ${cairoDayMonth.format(endsAtMs)}` : '') + '.';
}
export function expiredNoticeAr(atMs: number): string {
  return `اشتراكك في سند خلص يوم ${cairoDayMonth.format(atMs)}. تحب تجدّد؟ ابعت «اشترك» وحد من الفريق هيكلمك.`;
}
export const MASTER_CAPTION = 'ده الـ CV اللي هقدّم بيه 📄';
export const MASTER_REVIEW = 'راجعه كويس: الأسماء والتواريخ والأرقام.\n1️⃣ تمام\n2️⃣ عدّل';
/** #108: the first review after Sanad rewrote the wording says so, so the customer checks the new lines too. */
export const MASTER_REVIEW_POLISHED = 'حسّنت صياغة الـ CV من بياناتك بس، من غير ما أزوّد أي معلومة.\nراجعه كويس: الأسماء والتواريخ والأرقام، ولو فيه جملة مش مظبوطة قولي.\n1️⃣ تمام\n2️⃣ عدّل';
export const MASTER_EDIT_ASK = 'قولي إيه اللي محتاج يتعدّل في الـ CV (مثلاً: التاريخ في شركة X غلط)';
export function masterDutyQuestion(choices: DutyChoice[]): string {
  return ['المهام دي تبع أنهي شغلانة؟', ...choices.map(({ title, company }, i) =>
    `${i + 1}. ${[title, company].filter(Boolean).join(' — ')}`)].join('\n');
}
const otherEdit = 'في جزء مقدرتش أنفذه، ابعته لوحده بتفاصيله.';
export const MASTER_UNAPPLIED: Record<UnappliedEdit, string> = {
  experiences_more: 'عشان أضيف خبرة محتاج لكل واحدة: المسمى، الشركة، من امتى لامتى، وأهم مهامك. مش هضيف خبرة من عندي.',
  courses_more: 'ابعتلي اسم كل كورس والجهة اللي أخدته منها والسنة، وأنا أضيفهم.',
  education_details: 'تحب تضيف إيه في التعليم؟ مثلاً التقدير أو مشروع التخرج.',
  phone_missing: 'الرقم مش ظاهر لأنه مكانش في الـ CV. ابعت الرقم اللي عايزه يظهر وأنا أحطه.',
  skills_layout: `شكل المهارات — ${otherEdit}`,
  photo: `الصورة — ${otherEdit}`,
  other: otherEdit,
};
export function masterEditAsks(kinds: UnappliedEdit[] = [], languageAsk?: string): string {
  return [languageAsk, ...new Set(kinds.map(kind => MASTER_UNAPPLIED[kind]))].filter(Boolean).join('\n');
}
export const MASTER_EDIT_REASK = 'مقدرتش أحدد التعديل. اكتب اسم الجزء والقيمة الجديدة، مثلاً: غيّر تاريخ خبرتي في شركة النور إلى 2022 - 2025. وممكن تبعت تعديل واحد في كل رسالة.';
export const MASTER_ITEM_NOT_FOUND = 'ملقيتش البند ده في سيرتك الذاتية. تقصد أنهي بند؟ ابعت اسمه زي ما هو مكتوب، مثلاً: خبرتي في شركة النور.';
export const MASTER_VAGUE_ASK = 'عايز تغيّر إيه بالظبط؟ مثلاً: غيّر المسمى الوظيفي في شركة النور إلى محاسب أول. وممكن تبعت تعديل واحد في كل رسالة.';
export const MASTER_REAL_DETAILS = 'سند بيستخدم بس اللي إنت عملته فعلًا. ابعت تفاصيل خبرتك وشهاداتك الحقيقية عشان نضيفها.';
export const MASTER_ADD_GUIDES: Record<AddGuideSection, string> = {
  contact: 'ابعتلي الإيميل ورقم الموبايل اللي عايزهم يظهروا في الـ CV',
  activity: 'تمام 👍 ابعتلي النشاط أو العضوية في رسالة واحدة: اسم النشاط أو العضوية، الجهة أو المنظمة، والتاريخ زي ما عايزهم يظهروا في الـ CV. مثال: متطوع في بنك الطعام المصري، 2023.',
  experience: 'تمام 👍 ابعتلي الخبرة الجديدة في رسالة واحدة: المسمى الوظيفي، اسم الشركة، المدينة، من سنة كام لسنة كام، وأهم 2–3 مهام كنت بتعملها. مثال: مدير مصنع في مكة ستور، سوهاج، من 2022 لـ 2023، مسؤول عن الإنتاج والجودة.',
  course: 'تمام 👍 ابعتلي الكورس الجديد في رسالة واحدة: اسم الكورس أو الدورة، الجهة أو الأكاديمية، والسنة. مثال: كورس إدارة المشروعات، معهد ITI، 2023.',
  certification: 'تمام 👍 ابعتلي الشهادة الجديدة في رسالة واحدة: اسم الشهادة، الجهة المانحة، والسنة. مثال: شهادة PMP، معهد PMI، 2023.',
  skill: 'تمام 👍 ابعتلي المهارات الجديدة اللي عايز تضيفها في رسالة واحدة (افصل بينهم بفاصلة). مثال: Excel متقدم، تحليل البيانات، AutoCAD.',
  education: 'تمام 👍 ابعتلي المؤهل الدراسي الجديد في رسالة واحدة: الدرجة العلمية، التخصص، الجامعة أو المعهد، وسنة التخرج. مثال: بكالوريوس هندسة مدنية، جامعة القاهرة، 2020.',
  project: 'تمام 👍 ابعتلي المشروع الجديد في رسالة واحدة: اسم المشروع، ووصف مختصر لدورك فيه. مثال: مشروع تطوير نظام المخازن، مسؤول عن متابعة التنفيذ والتقارير.',
  language: 'تمام 👍 ابعتلي اللغة الجديدة ومستواك فيها في رسالة واحدة. مثال: الإنجليزية — جيد جداً.',
  generic: 'تمام 👍 ابعتلي التفاصيل اللي عايز تضيفها كاملة في رسالة واحدة (مثلاً: المسمى الوظيفي، الشركة، والتواريخ، أو اسم الكورس/المهارة) وأنا هضيفها ليك في الـ CV.',
};
export function masterAddGuideAr(section: AddGuideSection): string {
  return MASTER_ADD_GUIDES[section];
}
export const MASTER_EDIT_EXIT = 'مش قادر أفهم التعديل ده 🙏 لو حابب نسيب الـ CV زي ما هو ابعت 1، أو اكتب التعديل في جملة واحدة زي: غيّر المسمى في شركة النيل لـ مهندس موقع أول';
export const MASTER_KEEP = 'تمام 👍 هنسيبه زي ما هو.';
export const MASTER_JOBS_AFTER_APPROVAL = 'أول ما توافق على الـ CV ببعت لك الوظايف.';
export const MASTER_EXPERIENCE_ORDER = 'الخبرة في الـ CV دايمًا مترتبة من الأحدث للأقدم 👍';
export const MASTER_CONTACT_FALLBACK = 'تقدر تضيف بيانات التواصل بعدين عن طريق «2 عدّل».';
export function masterContactAsk(missing: readonly ('email' | 'phone')[]): string {
  const fields = missing.length === 2 ? 'الإيميل ورقم الموبايل' : missing[0] === 'email' ? 'الإيميل' : 'رقم الموبايل';
  return `عشان أصحاب الشغل يقدروا يكلموك، ابعتلي ${fields} اللي عايزهم في الـ CV (أو ابعت «تخطي» لو مش عايز)`;
}
export const PAYWALL_STATUS = 'لسه ⏳ الاشتراك بيتفعّل أول ما نستلم التحويل. ابعت صورة التحويل هنا وهيتفعّل.';
export const ONBOARDING_STATUS = 'اشتراكك شغال ✅ هبدأ أبعتلك وظايف بعد ما نخلص الأسئلة دي وتوافق على الـ CV';
export function masterCorrectionLanguageAsk(lang: 'ar' | 'en', text: string): string {
  return `الجزء ده في الـ CV بتاعك ${lang === 'en' ? 'بالإنجليزي' : 'بالعربي'}، اكتبلي تعديل «${text.slice(0, 100)}» ${lang === 'en' ? 'بالإنجليزي' : 'بالعربي'} زي ما عايزه يظهر وقولي أنهي جزء (مثلاً: ${lang === 'en' ? 'job title: Site Engineer' : 'المسمى الوظيفي: مهندس موقع'}).`;
}

export const DIGEST_CLARIFY = 'تقصد أنهي أرقام من وظايف النهارده؟ لو مفيش قائمة مفتوحة النهارده، استنى القائمة الجديدة.';
/** Configured HH:mm wall time, keeping the existing Egyptian wording and Western digits. */
function localTimeAr(hhmm: string): string {
  const [hour, minute] = hhmm.split(':').map(Number);
  const period = hour === 0 ? 'بالليل' : hour < 6 ? 'الفجر' : hour < 12 ? 'الصبح' : hour < 15 ? 'الضهر' : hour < 18 ? 'العصر' : 'بالليل';
  return `الساعة ${hour % 12 || 12}${minute ? `:${String(minute).padStart(2, '0')}` : ''} ${period}`;
}
const weekdaysAr: Record<ReturnType<typeof businessWeekday>, string> = {
  sunday: 'الأحد', monday: 'الاتنين', tuesday: 'التلات', wednesday: 'الأربع', thursday: 'الخميس',
  friday: 'الجمعة', saturday: 'السبت',
};
function listTimeAr(nextAtMs: number | null, nowMs: number): string | null {
  if (nextAtMs === null || !Number.isFinite(nextAtMs) || nextAtMs <= nowMs) return null;
  const today = businessYmd(nowMs), next = businessYmd(nextAtMs);
  const day = next === today ? 'النهارده' : next === nextCairoYmd(today) ? 'بكرة' : weekdaysAr[businessWeekday(nextAtMs)];
  return `${day} ${localTimeAr(formatBusinessTime(nextAtMs))}`;
}
export function firstListAr(nextAtMs: number | null, nowMs: number): string {
  const time = listTimeAr(nextAtMs, nowMs);
  return time ? `أول قايمة وظايف هتوصلك ${time} 📋` : '';
}
export function jobsScheduleAr(nextAtMs: number | null, nowMs: number, gmailConnected: boolean, preparing = false): string {
  if (preparing) return 'قايمة النهارده بتتجهز وهتوصلك خلال شوية 📋';
  const known = nextAtMs !== null && Number.isFinite(nextAtMs) && nextAtMs > nowMs;
  // Unknown schedule: no hour at all. The owner can move digestAtLocal, so a default hour could be wrong.
  const time = known ? localTimeAr(formatBusinessTime(nextAtMs)) : '';
  let text = known
    ? `قايمة الوظايف بتوصلك كل يوم شغل ${time} بتوقيت القاهرة (ما عدا الجمعة والسبت والإجازات الرسمية).`
    : 'قايمة الوظايف بتوصلك كل يوم شغل (ما عدا الجمعة والسبت والإجازات الرسمية).';
  if (known) {
    text += ` القايمة الجاية: ${listTimeAr(nextAtMs, nowMs)} 📋`;
  }
  return text + (gmailConnected ? '' : `\n${GMAIL_CONNECT_HINT}`);
}
const dailyDisplayText = (text: string) => stripInvisibleMarks(text).replace(/\s+/g, ' ');
export function digestTextAr(items: readonly DigestItem[]): string {
  const deadline = items.map(item => item.replyDeadlineLocal ?? DEFAULT_ALLOC_CONFIG.ackDeadlineLocal).sort()[0] ?? DEFAULT_ALLOC_CONFIG.ackDeadlineLocal;
  const line = (item: DigestItem) => Array.from(dailyDisplayText(`${item.n}. ${item.channel === 'email' ? '📧 إيميل' : '📎 تقدّم بنفسك'} — ${item.title} — ${item.employerLabel}`)).slice(0, 80).join('')
    + (item.channel === 'email' && item.destinationDomain ? ` — هيتبعت على: ${dailyDisplayText(item.destinationDomain)}` : '')
    + (item.auto ? ' (هيتبعت تلقائي)' : '');
  const lines: string[] = [];
  for (const item of items) {
    lines.push(line(item));
    // DECISIONS #82: a kit item shows its apply link in the morning list itself.
    if (item.channel === 'kit' && item.applyUrl) lines.push(`🔗 لينك التقديم: ${dailyDisplayText(item.applyUrl)}`);
  }
  return [`وظايف النهارده (${items.length}):`, ...lines,
    ...(items.some(i => i.auto) ? ['الوظايف المعلّمة تلقائي هتتقدّم بعد ساعتين من وصول الرسالة دي ليك، إلا لو تبعت «الغي» ورقمها (مثلاً «الغي 2»)، أو «لا» لإلغاء الكل. ابعت أرقام الباقي للموافقة عليها.']
      : [`ابعتلي أرقام اللي موافق عليها (مثلاً 1 3) أو «كله». اللي مش هتختاره مش هيتبعت. آخر ميعاد ${localTimeAr(deadline)}.`]),
    ...(items.some(i => i.test) ? ['🧪 ده اختبار: إيميلات التقديم بتروح لصندوق فريق سند للتجربة، مش للشركة. ملفات «تقدّم بنفسك» روابطها حقيقية، ولو قدّمت منها يبقى تقديم حقيقي.'] : [])].join('\n');
}
/** `deliveredNow`: item numbers whose kit rides in this same turn (DECISIONS #83). They are
 * acknowledged as delivered, never promised for the evening summary. */
export function digestReplyAr(result: DigestReply, deliveredNow: readonly number[] = []): string {
  if (result.kind === 'closed') return DIGEST_CLOSED;
  if (result.kind === 'clarify') return DIGEST_CLARIFY;
  if (result.declined && !result.refused.length) return 'تمام، مش هقدّم على حاجة النهارده.';
  const later = result.approved.filter(n => !deliveredNow.includes(n));
  const now = result.approved.filter(n => deliveredNow.includes(n));
  const lines = later.length ? [`تمام ✅ هقدّم على: ${later.join('، ')}. هبعتلك ملخص ${localTimeAr(result.summaryAtLocal ?? DEFAULT_DAILY_CONFIG.summaryAtLocal)}.`] : [];
  if (now.length) lines.push(`تمام ✅ ملف رقم ${now.join('، ')} ولينك التقديم بتوعه وصلوك تحت 👇`);
  if (result.awaitingReview.length) lines.push(`تمام ✅ سجلنا موافقتك على: ${result.awaitingReview.join('، ')}. فريقنا هيراجع الطلبات دي الأول، واللي يعدّي المراجعة هيتبعت.`);
  const sentKits = (result.alreadySent ?? []).filter(i => i.channel === 'kit').map(i => i.n);
  const sentEmails = (result.alreadySent ?? []).filter(i => i.channel === 'email').map(i => i.n);
  if (sentKits.length) lines.push(sentKits.length === 1 ? `ملف رقم ${sentKits[0]} اتبعتلك قبل كده 👆` : `ملفات رقم ${sentKits.join('، ')} اتبعتولك قبل كده 👆`);
  if (sentEmails.length) lines.push(sentEmails.length === 1 ? `رقم ${sentEmails[0]} موافقتك عليه متسجلة قبل كده ✅` : `رقم ${sentEmails.join('، ')} موافقتك عليهم متسجلة قبل كده ✅`);
  for (const item of result.refused) lines.push(['approval_deadline', 'ack_deadline', 'closed'].includes(item.reason)
    ? `رقم ${item.n} خلص ميعاده` : `رقم ${item.n} مش متاح دلوقتي، الفريق هيراجعه.`);
  if (result.test && (result.approved.length || result.awaitingReview.length)) lines.push('🧪 (اختبار: الإيميل هيروح لصندوق فريق سند، مش للشركة)');
  return lines.join('\n');
}

export const DIGEST_CLOSED = 'قائمة النهارده اتقفلت. بكرة توصلك قائمة جديدة.';
export const BOUNCE_OR_DIGEST = 'الرقم من ملخص امبارح ولا من قائمة النهارده؟ للتقديم ردّ على القائمة بالرقم.';
export const BOUNCE_SUMMARY_CLARIFY = 'أنهي رقم ومن ملخص أنهي يوم؟ ردّ على الملخص نفسه بـ «الإيميل رجع» ومعاها الرقم.';
export const BOUNCE_NOT_FOUND = 'مش لاقي إيميل اتبعت نقدر نربط بيه البلاغ.';
export const BOUNCE_CONFIRMED = 'تمام، وقفنا الإرسال للإيميل ده عندك، والبلاغ مستني مراجعة الفريق.';
export const OUTCOME_CLARIFY = 'تقصد أنهي أرقام من تقرير الأسبوع اللي وصلك؟';
export const OUTCOME_NONE = 'تمام. لو حد كلمك بعد كده ابعتلي رقمه من التقرير.';
export const OUTCOME_RECORDED = 'تمام، سجلت إنهم تواصلوا معاك.';
export const OUTCOME_ALREADY = 'الرد ده متسجل قبل كده، شكرًا ليك.';
export const KIT_SUBMISSION_WHICH = 'قدّمت على أنهي رقم من ملفات التقديم؟ ابعت مثلاً «قدّمت 2».';
export const KIT_SUBMISSION_AMBIGUOUS = 'عندك أكتر من ملف تقديم بنفس الرقم. اعمل رد (Reply) على ملف الـ PDF نفسه واكتب «قدّمت».';
export function kitSubmissionReplyAr(n: number, result: 'recorded' | 'already' | 'not_found'): string {
  return result === 'recorded' ? `تمام، سجلت إنك قدّمت على رقم ${n}.`
    : result === 'already' ? `تقديمك على رقم ${n} متسجل قبل كده.` : `مش لاقي ملف تقديم وصلك برقم ${n} في آخر 14 يوم.`;
}
const summaryLine = (item: { n: number; title: string; employerLabel: string }) =>
  `${item.n}. ${dailyDisplayText(item.title).slice(0, 80)} — ${dailyDisplayText(item.employerLabel).slice(0, 60)}`;
export function bounceClarifyAr(sent: readonly SummarySent[]): string {
  return ['أنهي إيميل رجع؟ ابعت رقمه من دول:', ...sent.map(summaryLine)].join('\n');
}
export function summaryGmailReconnectAr(): string {
  return `ربط Gmail محتاج يتجدّد عشان أقدّم من إيميلك. ${GMAIL_CONNECT_HINT}`;
}
export function summaryTextAr(summary: Summary): string {
  const lines = ['ملخص النهارده:'];
  if (summary.sent.length) lines.push('قائمة الإيميلات اللي اتبعتت:', `اتبعت ${summary.sent.length} إيميل:`, ...summary.sent.map(summaryLine),
    'لو إيميل رجع، ابعت «الإيميل رجع 1» برقم الوظيفة من قائمة الإيميلات اللي اتبعتت.');
  if (summary.unanswered) lines.push(`${summary.unanswered} وظيفة إيميل خلص ميعادها من غير موافقة.`);
  if (summary.kits.length) lines.push('قائمة ملفات التقديم:', `معاك ${summary.kits.length} ملف تقديم، ابعتهم بنفسك من الروابط اللي معاهم.`, ...summary.kits.map(summaryLine),
    'لما تقدّم بنفسك، ابعت «قدّمت 1» برقم الوظيفة من قائمة ملفات التقديم.');
  if (summary.reviewing) lines.push(`${summary.reviewing} من الطلبات اللي وافقت عليها لسه بيراجعها فريقنا قبل ما تتبعت، وهتوصلك أول ما المراجعة تخلص.`);
  if (summary.rejected) lines.push(`${summary.rejected} وظيفة شلناها بعد مراجعة الجودة ومش هتتبعت.`);
  // S3#16: a definite Gmail refusal is a failure, not a cancellation; the customer can still apply on their own.
  if (summary.failed) lines.push(`${summary.failed} من الإيميلات اللي وافقت عليها الإرسال فشل فيها ومتبعتتش. لو لسه عايز الوظيفة دي قدّم عليها بنفسك.`);
  if (summary.weekly) {
    lines.push(`الأسبوع ده: ${summary.weekly.emailsSent} إيميل اتبعت، و${summary.weekly.kitsDelivered} ملف تقديم وصلك.`,
      ...(summary.weekly.asked.length ? ['قائمة متابعة الأسبوع:'] : []), ...summary.weekly.asked.map(summaryLine));
    if (summary.weekly.asked.length) lines.push('حد كلمك؟ ابعت الأرقام من قائمة متابعة الأسبوع (مثلاً 2 5)، أو «انترفيو 2» برقم الوظيفة من قائمة متابعة الأسبوع لو عندك مقابلة، أو «محدش».');
  }
  lines.push(...summary.extras);
  if (summary.sent.length && (summary.sent.some(i => i.test) || summary.kits.some(i => i.test))) lines.push('🧪 دي إيميلات اختبار: اتبعتت لصندوق فريق سند، مش للشركات.');
  return lines.join('\n');
}
export const MASTER_APPROVAL_REMINDER = 'لسه مستني موافقتك على الـ CV اللي بعتهولك علشان أبدأ أبعتلك وظايف 🙏\nابعت 1️⃣ لو تمام أو 2️⃣ لو عايز تعدّل حاجة.';

/** DECISIONS #85: sent once when the day's list is stalled on the master-translation review.
 * The owner is reviewing this wording; change it here only. It promises no job, salary or interview. */
export const DIGEST_DELAYED_AR = 'معلش 🙏 قايمة وظايف النهارده اتأخرت لأننا لسه بنراجع ترجمة سيرتك الذاتية. أول ما الترجمة تتعتمد هنجهّزلك قايمة جديدة ونبعتها لك. مفيش حاجة مطلوبة منك دلوقتي.';

/** DECISIONS #84: only a Telegram posting's stored text is the apply route itself (the post is
 * the announcement); other sources already carry a real apply link. Capped so one long post
 * cannot flood the chat. */
export function kitPostText(posting: { source?: unknown; description?: unknown } | undefined): string | undefined {
  if (!posting || posting.source !== 'telegram' || typeof posting.description !== 'string') return undefined;
  const text = posting.description.trim();
  return text ? text.slice(0, 2000) : undefined;
}

/** The follow-up message that rides with a delivered kit: the apply link when the caption does
 * not already carry it, the cover letter, and — for Telegram postings — the announcement text
 * itself, verbatim. */
export function kitDeliveryTextAr(kit: SummaryKit, caption: string): string {
  const link = caption.includes(kit.applyUrl) ? '' : `${kit.applyUrl}\n`;
  const post = kit.postText ? `\n\nنص إعلان الوظيفة:\n${kit.postText}` : '';
  return `${link}لو الموقع طلب خطاب تقديم، انسخ النص ده:\n\n${kit.coverText}${post}`;
}

export const INTERVIEW_SKIP = '(أو ابعت «تخطي»)';
export const INTERVIEW_RETRY = 'معلش ماعرفتش أضيف ده 🙏 ابعته تاني في سطر واحد، أو ابعت «تخطي».';
/** Audit #23: an answer over the correction limit; no retry is spent. */
export const INTERVIEW_TOO_LONG = 'الرسالة طويلة شوية 🙏 ابعتها على جزئين: الجزء الأول دلوقتي، وبعده الجزء التاني.';
export const INTERVIEW_SECOND_PART = 'تمام ✅ ابعت الجزء التاني.';
export const INTERVIEW_GAVE_UP = 'معلش برضه ماعرفتش أضيفه 🙏 هكمّل من غيره، ولما يوصلك الـ CV تقدر تختار «عدّل» وتضيفه.';
export const INTERVIEW_SUGGESTION_EDIT = 'ابعت الصياغة اللي تناسبك. ' + INTERVIEW_SKIP;
/** Sent once, before the first interview prompt (DECISIONS #91). */
export const INTERVIEW_INTRO = 'قبل ما أعملك الـ CV، محتاج منك كام حاجة صغيرة عشان يطلع قوي ويقنع أصحاب الشغل 💪 سؤال سؤال، وأي سؤال تقدر تتخطاه.';
export function interviewPrompt(gap: import('../cv/gaps').MasterGap, role: string): string {
  const contact = gap.label === 'email' ? 'الإيميل' : gap.label === 'phone' ? 'رقم الموبايل' : 'الإيميل ورقم الموبايل';
  const questions: Record<import('../cv/gaps').GapKind, string> = {
    contact: `عشان أصحاب الشغل يقدروا يكلموك، ابعتلي ${contact} اللي عايزهم في الـ CV.`,
    headline: `تحب المسمى الوظيفي يبقى إيه؟${role ? ` مثلاً: ${role}.` : ""}`,
    dates: `اشتغلت من إمتى لإمتى في «${gap.label ?? ''}»؟`,
    tasks: `كنت بتعمل إيه في «${gap.label ?? ''}»؟ ابعت أهم مهمتين أو أكتر.`,
    education: 'ابعت مؤهلك، التخصص، الجامعة أو المعهد، وسنة التخرج.',
    graduation_project: 'مشروع تخرجك كان إيه ودورك فيه؟',
    training: 'عملت تدريب؟ ابعت المسمى، المكان، المدة، وإيه اللي عملته.',
    courses: 'خدت كورسات أو شهادات؟ ابعت الاسم والجهة والسنة لو فاكرها.',
    languages: 'بتتكلم لغات إيه ومستواك في كل لغة؟',
    skills: 'ابعت المهارات والبرامج اللي بتستخدمها، وافصل بينهم بفاصلة.',
    projects: 'اشتغلت على مشاريع؟ ابعت اسم المشروع ودورك فيه.',
    summary: 'اكتب في سطرين نبذة عنك: تخصصك، وخبرتك، وأهم حاجة بتعرف تعملها.', name: 'اسمك إيه زي ما تحب يظهر في الـ CV؟',
    linkedin: 'لو عندك حساب على LinkedIn ابعتلي اللينك بتاعه عشان يظهر في أول الـ CV، أصحاب الشغل بيدوروا عليه.',
  };
  return questions[gap.kind] + ' ' + INTERVIEW_SKIP;
}
/** DECISIONS #92: a drafted line enters the CV only after «1». The heading says what the lines are and where they go. */
export function interviewSuggestion(lines: string[], gap?: import('../cv/gaps').MasterGap): string {
  const heading = gap?.kind === 'summary' ? gap.label === 'years' ? 'دي نبذة مقترحة فيها سنين خبرتك، هتحل مكان النبذة اللي في الـ CV:'
    : 'دي نبذة مقترحة عنك من بياناتك، تتحط في أول الـ CV:'
    : `دي مهام معتادة لشغلك${gap?.label ? ` في «${gap.label}»` : ''}، تحب أحطها؟`;
  return [heading, ...lines.map(l => `• ${l}`), '1 تمام / 2 عدّل / 3 شيلهم', INTERVIEW_SKIP].join('\n');
}
