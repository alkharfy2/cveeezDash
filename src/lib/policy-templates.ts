// Delivery policy message sent to client after sale registration

export const DELIVERY_POLICY_MESSAGE = `أهلاً بيك في CVeeez 💚
دي سياساتنا عشان تبقى الصورة واضحة من أول لحظة:

🕐 *التسليم*
• خلال 24 ساعة من تأكيد الدفع
• طلبات الخميس: خلال 48 ساعة (الجمعة إجازة)
• التسليم بيكون على الواتساب

⏰ *مواعيد العمل*
• من 11 صباحاً لـ 8 مساءً بتوقيت القاهرة
• أي رسالة بعد المواعيد هنرد عليها أول يوم عمل

✏️ *التعديلات*
• قبل التسليم: تعديلات غير محدودة
• بعد التسليم: تعديلين مجاناً خلال 7 أيام (بيتنفذوا في حدود 12 ساعة)
• التعديل على أي حاجة ماعدا المسمى الوظيفي — لأنه أساس السيرة كلها وتغييره يعني إعادة بناء من الصفر

⚡ *تسليم مستعجل؟*
• متاح خلال 6-12 ساعات برسوم إضافية — كلمنا وهنأكدلك

📋 *بياناتك*
• أنت المسؤول عن دقة البيانات اللي بتبعتها
• لو البيانات متأخرة أكتر من 48 ساعة الطلب بيتعلق لحد ما توصلنا

💰 *استرجاع الأموال*
• قبل بدء التنفيذ ✅
• لو التسليم اتأخر أكتر من يومين عن الموعد (ومش بسببك) ✅
• بعد بدء التنفيذ أو تغيير الرأي ❌

🔒 *خصوصيتك*
• بياناتك سرية 100% ومش بتتشارك مع حد

📞 *للشكاوى والاقتراحات*
• كلمنا على: 01029010778
• رأيك بيفرق معانا فعلاً 💚

مع خالص التحية،
فريق خدمة عملاء CVeeez 🌟`;

// Escalation keywords — when client explicitly asks for customer support/human help
//
// ⚠️ These are matched as SUBSTRINGS against the raw message, so every entry has
// to be a phrase nobody would write for any other reason.
//
// A bare 'خدمة عملاء' used to be here, and customer service is one of the
// largest employment sectors in Egypt: a client answering "بتشتغل في أي مجال؟"
// with "خدمة عملاء" — or "شغلت 3 سنين خدمة عملاء في فودافون" — was pulled out of
// the sales funnel at the first question, had their answer discarded, and got
// the thread flagged escalated, which mutes the funnel permanently. One of the
// biggest CV-buying segments there is, unservable, and the team paged for every
// one of them. The explicit request forms below already cover the real case.
export const ESCALATION_KEYWORDS = [
  'عايز خدمة العملاء',
  'عاوز خدمة العملاء',
  'اكلم خدمة العملاء',
  'أكلم خدمة العملاء',
  'عاوز أكلم حد',
  // ⚠️ عايز/عاوز ARE THE SAME WORD and Egyptians type both. The list carried only
  // the و spelling, so «عايز أكلم حد» — the more common one — reached nobody. The
  // holding message now tells clients this exact phrase, so every ي variant has to
  // be here or the escape hatch is decoration.
  'عايز أكلم حد',
  'عايز اكلم حد',
  'عاوز اكلم حد',
  'محتاج أكلم حد',
  'محتاج اكلم حد',
  'محتاج إنسان',
  'حد يساعدني',
  // 'مش فاهم' is NOT here. It is a request for an EXPLANATION, not for a person
  // — and it fired on a real tester at the second step of the funnel: she asked
  // "طيب انا مش فاهمه الفرق" between the CV types, a plain product question, and
  // was pulled out of the flow and handed to a human at 22:34 on a Sunday night.
  // The funnel assistant answers this now; an explicit request for a person is
  // still covered by the phrases around it.
  'كلمني بإنسان',
  'ممكن حد بشري',
  'عايز حد يرد',
  'ابعتلي حد',
  'talk to human',
  'real person',
  'agent please',
  'human agent',
  'speak to someone',
];

// AI waiting message — sent when moderator hasn't replied within timeout
export const AI_WAITING_MESSAGE = 'أهلاً بيك! 💚 فريقنا بيراجع رسالتك وهيرد عليك في أقرب وقت 🙌';
