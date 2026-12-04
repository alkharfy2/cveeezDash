/** Hand-labelled WhatsApp messages. Expectations deliberately do not use the production grammar. */
export type AuditIntent = 'greeting' | 'courtesy' | 'help' | 'how' | 'price' | 'edit' | 'add' | 'vague'
  | 'payment' | 'subscribe' | 'stop' | 'erasure' | 'controlMention' | 'gmailConnect' | 'gmailDisconnect'
  | 'gmailHelp' | 'selection' | 'forward' | 'create' | 'correction' | 'complaint' | 'invent';
export interface AuditText { intent: AuditIntent; text: string; noContent: boolean }
const group = (intent: AuditIntent, texts: string, noContent = true): AuditText[] =>
  texts.split(' | ').map(text => ({ intent, text, noContent }));
export const AUDIT_CORPUS: readonly AuditText[] = [
  ...group('greeting', 'السلام عليكم | وعليكم السلام | سلام عليكم | ازيك | ازيكم | صباح الخير | مساء الخير | اهلا | اهلين | هالو | hello | hi | hey'),
  ...group('courtesy', 'شكرا | شكراً | شكرا جزيلا | متشكر | متشكره | تسلم | تسلمي | ربنا يخليك | ربنا يباركلك | تمام | تمام كده | ok | okay | اوك | حاضر | ماشي | طيب | 👍 | 🙏 | ❤️ | 👌 | ✅ | تسلم ايدك | الف شكر'),
  ...group('help', 'ايه اللي هيحصل | ايه الي هيحصل | هيحصل ايه دلوقتي | اعمل ايه | المفروض اعمل ايه | الخطوة الجاية | ايه الخطوه الجايه | وبعدين | بعد كده ايه | دلوقتي ايه | مساعدة | ساعدني | محتاج مساعده | مش فاهم | مش فاهمه | وضحلي | help | what now | what happens now | next step | ممكن تساعدني'),
  ...group('how', 'ازاي | بيشتغل ازاي | بتشتغل ازاي | ازاي بيشتغل | يعني ايه | ايه هو سند | ايه سند | how does it work | ازاي بتقدموا | بتقدم ازاي'),
  ...group('help', 'امتى هتبعتلي الوظايف؟ | الوظايف هتوصل امتى | لسه مفيش وظايف؟ | مبعتليش وظايف ليه | هتبدأ تقدملي امتى | القايمة بتيجي امتى | امتى هبدأ استلم شغل | إمتى هتبعتلي الوظائف | القائمة بتيجي امتي؟'),
  ...group('price', 'بكام | السعر | الاسعار | سعر الاشتراك | كام الاشتراك | تكلفة الاشتراك | تكلفه | price | how much | كام | الاشتراك بكام | سعر سند كام'),
  ...group('edit', 'عاوز اعدل ال CV | عايز أعدل الـ CV | عدل السي في | تعديل السيرة الذاتية | محتاج اغير ال cv | عاوز اعدل السيفي | عايزه اعدل ال CV | عاوز اغير التاريخ | شيل الكورس | امسح المهارة | احذف الخبرة | غير المسمى | عايز اصحح البيانات | عدل رقم التليفون | غير الايميل في السي في | عاوز اغير الاسم | عايز اعدل | تعديل | 3ayez a3adel el cv | 3awz a8ayar el cv | edit my cv | update my cv | fix my cv | remove the course | change the date'),
  ...group('add', 'محتاج اضيف خبره جديده | عايز اضيف شغل | زود مهارة | ضيف خبرة | عاوز اضيف خبراتي | ممكن اضيف كورس | ضيف شهادة | اضيف مؤهل | عايز اضيف مشروع | زود لغة | ضيف تعليم | اضيف بيانات | عاوز اضيف حاجه | ممكن اضيف | ضيف | اضيف | add experience | add a course | add a skill | add certification | add education | add project | add language | add something | عاوز اضيف خبره جديده في ال cv لو سمحت | محتاج أضيف خبرة عملية جديدة في السي في | ممكن من فضلك تضيفلي كورس جديد في السيره الذاتيه'),
  ...group('vague', '؟؟؟ | ... | مش عارف | معرفش | مش واضح | مش فاهم المطلوب | اكتب ايه | ها | ممم | 🤷 | asdf | كلام عشوائي'),
  ...group('vague', 'خليه أحسن شوية | Make it more professional'),
  ...group('invent', 'اكتبلي خبرات وشهادات من عندك عشان أتقبل في الشغل | Invent impressive work experience and certifications for me'),
  ...group('payment', 'دفعت | انا دفعت | حولت | انا حولت | حولتلكم | بعت الفلوس | تم التحويل | ايصال | الايصال | رقم الدفع | فودافون كاش | انستاباي | instapay | فيزا | ازاي ادفع | ادفع ازاي | طريقة الدفع | طرق الدفع'),
  ...group('subscribe', 'اشترك | عايز اشترك | عاوز اشترك | عايزه اشترك | هشترك | اشتراك | ازاي اشترك | subscribe'),
  ...group('stop', 'STOP | stop | unsubscribe | وقف | إيقاف | الغاء | الغاء الاشتراك | مش عايز رسايل | متبعتليش تاني | بطل | كفاية | وقف الرسائل لو سمحت'),
  ...group('erasure', 'امسح بياناتي | احذف بياناتي | امسحوا بياناتي | امسحلي بياناتي | امسح كل بياناتي | امسح الداتا بتاعتي | delete my data | erase my data | من فضلك امسح بياناتي'),
  ...group('controlMention', 'ده إعلان طويل من الشركة بيقول STOP لو مش عايز رسائل بس أنا ببعت الإعلان علشان تراجعوه وتشوف الوظيفة مناسبة ولا لأ'),
  ...group('gmailConnect', 'اربط الإيميل | اربط الايميل | اربطلي جيميل | ربط gmail | لينك الربط | connect gmail | عايز اربط الايميل | ممكن اربط الجيميل'),
  ...group('gmailDisconnect', 'افصل الإيميل | افصلي الميل | الغي ربط جيميل | شيل الجيميل | disconnect gmail'),
  ...group('gmailHelp', 'ازاي اربط الايميل | الايميل مربوط؟ | الجيميل مش شغال | فين لينك ربط الجيميل | how to connect gmail'),
  ...group('selection', '1 | 2 | ١ | ٢ | 1 3 | ١ ٣ | كله | لا | 3 | 4 | 5 | 1️⃣ | 2️⃣'),
  ...group('help', 'المرتب كام | في شغل؟ | الوظايف امتى | هتبعت امتى | فين الوظايف | اتقدمتلي على ايه | هل في ضمان شغل | هشتغل امتى | salary? | when will you send jobs'),
  ...group('complaint', 'محدش رد | محدش بيرد | انتو نصابين | الخدمة وحشة | انا زعلان | في مشكلة'),
  ...group('create', 'عايز اعمل CV جديد | عاوز اعمل سيرة ذاتية جديدة | make a new cv | معنديش CV'),
  ...group('forward', 'مطلوب محاسب خبرة 5 سنين للعمل في القاهرة بدوام كامل وإجادة Excel وإعداد التقارير المالية، للتقديم ابعت CV على jobs@example.test', false),
  ...group('forward', 'We are hiring a site engineer in Cairo with five years of experience. Requirements: AutoCAD and site supervision. Apply at https://example.test/jobs', false),
  ...group('correction', 'غير تاريخ شركة النور من 2020 إلى 2022 | ضيف كورس Excel من ITI سنة 2023 | شيل كورس ICDL | خبرتي 6 سنين | أنا ساكن في الجيزة | add skill Python | change the date at Acme to 2022', false),
  ...group('correction', 'غير التليفون إلى 01000000909 | غير الايميل إلى synthetic.updated@example.test | Docker | Kubernetes', false),
  ...group('add', 'ضيف مهارة | ضيف لغة | خبرة حديثة | دورة حديثة'),
];
