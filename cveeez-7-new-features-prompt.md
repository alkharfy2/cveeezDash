# CVeeez Dashboard — 7 ميزات جديدة
## Prompt تنفيذي شامل ومفصّل

---

## 🎯 نظرة عامة

أنت مطور Full-Stack متخصص في Next.js 15 + Firebase + TypeScript + Tailwind + Shadcn UI.
مطلوب تنفيذ **7 ميزات جديدة** على داشبورد CVeeez — لوحة تحكم لشركة خدمات سيرة ذاتية في مصر.

**المشروع:** Next.js 15 + Firebase Firestore/Auth + Tailwind + Shadcn UI + Recharts + Gemini AI
**الاستضافة:** Vercel (https://cveeez-dashboard.vercel.app)
**الأدوار:** admin, moderator, designer, team_leader, designer_manager, moderator_manager
**اللغة:** عربي (RTL)

---

## ⚠️ تعليمات إلزامية

1. **اقرأ الملفات الموجودة أولاً** قبل أي تعديل — خصوصاً: `src/lib/types.ts`, `src/components/dashboard/sidebar.tsx`, `firestore.rules`
2. **نفّذ بالترتيب** (المجموعة 1 → 2 → 3) — كل مجموعة فيها ميزات مستقلة
3. بعد كل ميزة: شغّل `npm run build` وتأكد إنه بيعدي
4. **لا تكرر أي كود موجود** — لو فيه component أو service بيعمل حاجة مشابهة، استخدمه أو وسّعه
5. حافظ على: RTL + Dark Mode + Shadcn UI + Mobile Responsive
6. كل الواجهات **بالعربي**
7. أضف كل صفحة جديدة في الـ **Sidebar** في المكان المناسب (حسب الهيكل الحالي)
8. بعد كل ميزة اعرض عليّ: الملفات المتغيرة + أي قرار تصميم اتخذته

---

## ترتيب التنفيذ (3 مجموعات)

```
المجموعة 1 — مستقلة تماماً (نفّذها الأول)
├── الميزة 1: Moderator Performance Dashboard
├── الميزة 2: Supervisor Dashboard
└── الميزة 3: Revenue Forecasting Widget

المجموعة 2 — تعتمد على WhatsApp Phase 1 (Webhook + Firestore)
├── الميزة 4: WhatsApp Broadcast لعملاء سابقين
└── الميزة 5: AI Payment Screenshot Reader

المجموعة 3 — تعتمد على WhatsApp Phase 3 (AI Auto-Reply)
├── الميزة 6: Smart Escalation System
└── الميزة 7: AI Conversation Quality Monitor
```

---

# المجموعة 1: ميزات مستقلة

---

## الميزة 1: Moderator Performance Dashboard (أداء المودريتور)

### السياق:
عندنا صفحة "أداء المصممين" (`/dashboard/designer-performance`) بتعرض إحصائيات كل مصمم.
**مفيش مكافئ للمودريتور.** ريم (المشرفة) كانت بتراقب أداء المودريتور يدوياً.

### الملفات:
```
جديد: src/app/dashboard/moderator-performance/page.tsx
تعديل: src/components/dashboard/sidebar.tsx (إضافة في قسم "المتابعة والإدارة")
```

### المطلوب بالتفصيل:

**أ) 5 KPI Cards في الأعلى:**

| Card | القيمة | المصدر |
|------|--------|--------|
| إجمالي التاسكات المنشأة (الشهر) | عدد | tasks collection — `createdBy` = moderator |
| متوسط قيمة التاسك | جنيه | `financialTotal` / عدد التاسكات |
| نسبة Upselling | % | تاسكات بباقات فوق ATS (سعر > 250) ÷ إجمالي التاسكات |
| متوسط زمن الرد الأول | دقائق | لو WhatsApp مربوط: من `whatsapp_conversations.responseTimeSeconds`. لو لا: اعرض "غير متاح — يحتاج ربط الواتساب" |
| عملاء المتابعة المحوّلين | عدد | leads collection — `stage = 'sold'` مع `assignedModerator` |

**ب) جدول تفصيلي لكل مودريتور:**

| العمود | الوصف |
|--------|-------|
| اسم المودريتور | من users collection |
| التاسكات المنشأة | عدد التاسكات اللي أنشأها هذا الشهر |
| متوسط قيمة التاسك | المبلغ الإجمالي ÷ عدد التاسكات |
| نسبة الـ Upselling | % باقات فوق ATS |
| عملاء في Pipeline | عدد الـ Leads المعينين له في Follow-up Pipeline |
| عملاء محوّلين | عدد الـ Leads اللي بقت `sold` |
| معدل التحويل | محوّلين ÷ إجمالي Leads × 100 |

**ج) 2 Charts:**

1. **Bar Chart:** مقارنة عدد التاسكات المنشأة لكل مودريتور هذا الشهر
2. **Pie Chart:** توزيع الباقات المبيعة (ATS% / Silver% / Professional% / غيرها%)

**د) تنبيهات أوتوماتيك:**
- مودريتور معدل Upselling أقل من 20% → تحذير أصفر
- مودريتور ما أنشأش أي تاسك اليوم وشيفته بدأ → تحذير أحمر
- مودريتور معدل تحويل أقل من 15% → تحذير أصفر

**هـ) فلتر بالفترة:**
- اليوم / هذا الأسبوع / هذا الشهر / فترة مخصصة (date picker)

**و) الصلاحيات:**
- admin + team_leader + moderator_manager فقط

**ز) مرجع للتصميم:**
- اقرأ `src/app/dashboard/designer-performance/page.tsx` واستخدم نفس الـ pattern والـ layout
- نفس الـ Card components ونفس الـ Chart components

---

## الميزة 2: Supervisor Dashboard (لوحة المشرفة)

### السياق:
المشرفتين (ريم — مودريتور، رضوي — مصممين) بيفتحوا 3-4 صفحات عشان ياخدوا صورة عن اليوم. محتاجين صفحة واحدة تجمع كل حاجة.

### الملفات:
```
جديد: src/app/dashboard/supervisor/page.tsx
تعديل: src/components/dashboard/sidebar.tsx (إضافة في قسم "المتابعة والإدارة")
```

### المطلوب بالتفصيل:

**الصفحة مقسمة لـ 4 أقسام:**

**القسم 1 — أرقام اليوم (4 Cards):**

| Card | القيمة | اللون |
|------|--------|-------|
| تاسكات اليوم | عدد التاسكات المنشأة اليوم + مقارنة بأمبارح (⬆️ +5 أو ⬇️ -3) | أخضر لو أعلى، أحمر لو أقل |
| تاسكات مكتملة اليوم | عدد اللي اتسلمت اليوم | أخضر |
| متأخرة (أكتر من 24h) | عدد التاسكات اللي مر عليها 24 ساعة بدون تسليم | أحمر لو > 5 |
| في انتظار المراجعة | تاسكات بحالة `submitted` أو `to_review` | أصفر |

**القسم 2 — أداء الفريق النهارده (جدول مقسّم):**

```
Tab 1: المودريتور
| الاسم | تاسكات أنشأها | عملاء في Pipeline | أونلاين؟ |

Tab 2: المصممين  
| الاسم | تاسكات سلّمها | تاسكات عنده | متأخر؟ | نسبة الرفض |
```

**القسم 3 — تنبيهات عاجلة (Alerts):**

قائمة بأهم التنبيهات — مرتبة بالأهمية:
```
🔴 [اسم مصمم] — عنده 3 رفضات هذا الأسبوع (نسبة رفض 15%)
🔴 [اسم تاسك] — متأخر 48 ساعة بدون تسليم
🟡 [اسم مودريتور] — معدل Upselling 10% (الهدف 25%)
🟡 5 عملاء في "قال هفكر" من أكتر من 48 ساعة بدون متابعة
🟢 [اسم مصمم] — أفضل مصمم الأسبوع (15 تاسك بدون رفض)
```

كل alert فيه زر action مباشر:
- "عرض التاسك" → يفتح صفحة التاسك
- "عرض المصمم" → يفتح أداء المصممين
- "عرض Pipeline" → يفتح Follow-up Pipeline

**القسم 4 — ملخص Pipeline (من Follow-up):**

```
┌────────┬────────────┬──────────┬──────────┬──────────┐
│ جديد   │ في المحادثة │ قال هفكر │ تم البيع │ خسرناه  │
│  15    │     8      │   12     │    23    │    5     │
└────────┴────────────┴──────────┴──────────┴──────────┘
```

عرض الأرقام كـ mini summary cards — مع رابط "عرض التفاصيل" يفتح صفحة Follow-up Pipeline.

**الصلاحيات:**
- admin + team_leader + moderator_manager + designer_manager

**مرجع:**
- لا تكرر بيانات من صفحات موجودة — استخدم نفس الـ data sources بس اعرضها بشكل مختلف
- الصفحة لازم تحمّل بسرعة — استخدم `Promise.all()` لجلب كل البيانات بالتوازي

---

## الميزة 3: Revenue Forecasting Widget (توقع الإيرادات)

### السياق:
الداشبورد الرئيسي (`/dashboard`) فيه أرقام إجمالية بس مفيش: أرقام اليوم، مقارنة بالهدف، أو توقع نهاية الشهر.

### الملفات:
```
تعديل: src/app/dashboard/page.tsx (إضافة widgets جديدة)
```

**مش صفحة جديدة — إضافة على الداشبورد الرئيسي الموجود.**

### المطلوب بالتفصيل:

**أ) Widget 1 — Target Progress (هدف الـ 500 تاسك):**

```
┌─────────────────────────────────────────────────┐
│ 🎯 هدف الشهر: 500 تاسك                         │
│                                                 │
│ ████████████████████░░░░░░░░░░ 320/500 (64%)    │
│                                                 │
│ 📅 متبقي: 8 أيام عمل                            │
│ 📊 المعدل الحالي: 16 تاسك/يوم                   │
│ 📈 المعدل المطلوب: 22.5 تاسك/يوم               │
│                                                 │
│ ⚠️ بالمعدل الحالي هتوصل لـ 448 — محتاج تزود 40%│
└─────────────────────────────────────────────────┘
```

**الحساب:**
```
أيام العمل في الشهر = 28 (أو يتحسب من التقويم)
الأيام اللي فاتت = الفرق بين أول الشهر واليوم
التاسكات المكتملة = tasks where status = 'done' && createdAt في الشهر الحالي
المعدل الحالي = المكتملة ÷ الأيام اللي فاتت
المعدل المطلوب = (500 - المكتملة) ÷ الأيام المتبقية
التوقع = المعدل الحالي × إجمالي أيام الشهر
```

**اللون:**
- أخضر: التوقع ≥ 90% من الهدف
- أصفر: التوقع بين 70-90%
- أحمر: التوقع < 70%

**ب) Widget 2 — أرقام اليوم:**

```
┌──────────┬──────────┬──────────┬──────────┐
│ تاسكات   │ مكتملة   │ إيراد    │ متأخرة   │
│ اليوم    │ اليوم    │ اليوم    │          │
│   12     │    8     │ 3,200ج   │    3     │
│ ⬆️ +3    │ ⬇️ -2    │ ⬆️ +800  │ 🔴       │
│ عن أمبارح│ عن أمبارح│ عن أمبارح│          │
└──────────┴──────────┴──────────┴──────────┘
```

**ج) Widget 3 — Campaign ROI (بسيط):**

```
┌─────────────────────────────────────────┐
│ 📢 عائد الإعلانات                       │
│                                         │
│ المصروف: 60,000 ج (من حقل يدوي)       │
│ الإيراد: 95,000 ج (محسوب من التاسكات)  │
│ الصافي: +35,000 ج                      │
│ ROI: 158%                              │
│                                         │
│ تكلفة التاسك: 120 ج                    │
│ متوسط إيراد التاسك: 300 ج              │
└─────────────────────────────────────────┘
```

**المصروف الإعلاني** — حقل إدخال يدوي (Admin يكتبه مرة في أول الشهر) أو يتسحب من `accounting` لو موجود.

**د) مكان الـ Widgets:**
- في أعلى صفحة الداشبورد الرئيسي — **قبل** الـ charts الموجودة
- Row أول: Target Progress (عرض كامل)
- Row تاني: أرقام اليوم (4 cards) + Campaign ROI

**هـ) الصلاحيات:**
- admin + team_leader يشوفوا كل الـ widgets
- moderator_manager + designer_manager يشوفوا Target Progress + أرقام اليوم بس (بدون ROI)

---

# المجموعة 2: تعتمد على WhatsApp Phase 1

**⚠️ قبل ما تنفذ المجموعة 2:**
- تأكد إن `whatsapp_conversations` و `whatsapp_messages` collections موجودين في Firestore
- تأكد إن `src/lib/whatsapp-api.ts` و `src/lib/whatsapp-firestore.ts` موجودين
- لو مش موجودين — اسألني وأنا هديك التفاصيل

---

## الميزة 4: WhatsApp Broadcast لعملاء سابقين

### السياق:
عايزين نبعت رسائل واتساب جماعية لعملاء سابقين (عروض، خدمات جديدة، تذكير بالرصيد). لازم يكون عبر **Template Messages** معتمدة من Meta.

### الملفات:
```
جديد: src/app/dashboard/whatsapp-broadcast/page.tsx
جديد: src/lib/broadcast-service.ts
جديد: src/app/api/whatsapp/broadcast/route.ts
تعديل: src/lib/types.ts (إضافة Broadcast interfaces)
تعديل: firestore.rules (إضافة broadcasts collection)
تعديل: src/components/dashboard/sidebar.tsx
```

### المطلوب بالتفصيل:

**أ) Types:**

```typescript
export type BroadcastStatus = 'draft' | 'scheduled' | 'sending' | 'completed' | 'failed' | 'paused';

export interface BroadcastCampaign {
  id: string;
  name: string;                        // اسم الحملة
  templateName: string;                // اسم الـ Template المعتمد من Meta
  templateLanguage: string;            // "ar" عادةً
  templateParams?: string[];           // المتغيرات في الـ Template
  
  // الاستهداف
  targetAudience: {
    type: 'all_clients' | 'recent_3months' | 'vip_only' | 'ats_only' | 'custom';
    customFilter?: {
      minSpent?: number;
      maxSpent?: number;
      services?: string[];             // أنواع الخدمات اللي اشتروها
      dateRange?: { from: Timestamp; to: Timestamp };
    };
  };
  
  // الإحصائيات
  stats: {
    totalRecipients: number;           // عدد المستهدفين
    sent: number;                      // عدد اللي اتبعتلهم
    delivered: number;                 // عدد اللي وصلهم
    read: number;                      // عدد اللي قرأوا
    replied: number;                   // عدد اللي ردوا
    failed: number;                    // عدد اللي فشلوا
    optedOut: number;                  // عدد اللي طلبوا إلغاء
    blocked: number;                   // عدد اللي عملوا Block
    converted: number;                 // عدد اللي اشتروا بعدها
  };
  
  // التكلفة
  estimatedCost: number;               // التكلفة المتوقعة (عدد × سعر الرسالة)
  actualCost: number;                  // التكلفة الفعلية
  
  status: BroadcastStatus;
  scheduledAt?: Timestamp;             // لو مجدول
  sentAt?: Timestamp;                  // وقت البدء
  completedAt?: Timestamp;            // وقت الانتهاء
  createdBy: string;                   // user ID
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface BroadcastRecipient {
  id: string;
  broadcastId: string;
  clientId: string;
  clientName: string;
  clientPhone: string;
  status: 'pending' | 'sent' | 'delivered' | 'read' | 'replied' | 'failed' | 'opted_out';
  messageId?: string;                  // wamid من Meta
  sentAt?: Timestamp;
  errorCode?: number;
  errorMessage?: string;
}
```

**ب) صفحة Broadcast:**

**القسم 1 — قائمة الحملات السابقة:**
جدول بكل الحملات: الاسم، التاريخ، العدد، اتبعت/وصلت/اتقرأت/ردوا، التكلفة، الحالة.

**القسم 2 — إنشاء حملة جديدة (Dialog/Modal أو صفحة فرعية):**

```
الخطوة 1: اختيار الجمهور
┌─────────────────────────────────────────┐
│ 🎯 اختر الجمهور المستهدف               │
│                                         │
│ ○ كل العملاء السابقين                   │
│ ○ عملاء آخر 3 شهور                     │
│ ○ عملاء VIP فقط                        │
│ ○ عملاء اشتروا ATS فقط (للـ Upsell)    │
│ ○ فلتر مخصص ▼                          │
│                                         │
│ 👥 العدد المتوقع: 127 عميل             │
│ 💰 التكلفة المتوقعة: ~108 جنيه         │
└─────────────────────────────────────────┘

الخطوة 2: اختيار الـ Template
┌─────────────────────────────────────────┐
│ 📝 اختر رسالة الـ Template              │
│                                         │
│ ▼ [قائمة الـ Templates المعتمدة من Meta]│
│                                         │
│ معاينة الرسالة:                         │
│ ┌─────────────────────────────────────┐ │
│ │ أهلاً {{1}}! 👋                     │ │
│ │ عندك رصيد {{2}} جنيه على موقعنا... │ │
│ └─────────────────────────────────────┘ │
│                                         │
│ المتغيرات:                              │
│ {{1}} = اسم العميل (أوتوماتيك)         │
│ {{2}} = الرصيد (أوتوماتيك من الداشبورد) │
└─────────────────────────────────────────┘

الخطوة 3: التأكيد والإرسال
┌─────────────────────────────────────────┐
│ ⚠️ تأكيد الإرسال                       │
│                                         │
│ الجمهور: عملاء آخر 3 شهور (127 عميل)  │
│ الرسالة: cveeez_returning_client       │
│ التكلفة المتوقعة: ~108 جنيه           │
│                                         │
│ [إرسال الآن] [جدولة لوقت لاحق] [إلغاء]│
└─────────────────────────────────────────┘
```

**ج) API Route للإرسال:**

```typescript
// POST /api/whatsapp/broadcast
// Body: { broadcastId: string }
//
// الخطوات:
// 1. جلب الـ Broadcast document من Firestore
// 2. جلب قائمة العملاء المستهدفين حسب الـ targetAudience
// 3. فلترة: شيل العملاء اللي مفيش عندهم رقم واتساب
// 4. فلترة: شيل العملاء اللي طلبوا إلغاء الاشتراك (opted_out)
// 5. إرسال الرسائل بالتدريج (Batch):
//    - أول 20 فوراً
//    - انتظار 5 ثواني
//    - الـ 20 التالية
//    - وهكذا...
//    (عشان نحترم Rate Limits ونخلي Meta تعمل Pacing صح)
// 6. تحديث status كل رسالة في Firestore
// 7. تحديث إحصائيات الحملة
//
// ⚠️ Rate Limit: Meta بتسمح بـ 80 رسالة/ثانية
// بس الأفضل نبعت 20 كل 5 ثواني = 4 رسائل/ثانية (آمن)
```

**د) نظام إلغاء الاشتراك (Opt-out):**

```typescript
// في الـ Webhook (whatsapp/webhook/route.ts):
// لما عميل يرد بكلمة "إلغاء" أو "الغاء" أو "stop" أو "unsubscribe":
// 1. أضف الرقم في Firestore collection "broadcast_optouts"
// 2. رد عليه أوتوماتيك: "تم إلغاء اشتراكك بنجاح. لن تصلك رسائل ترويجية بعد الآن."
// 3. حدّث إحصائيات الحملة (optedOut++)
```

**هـ) ⚠️ قواعد الأمان (مهمة جداً):**

```
1. ممنوع إرسال لأرقام مش في قاعدة بيانات العملاء
2. ممنوع إرسال أكتر من رسالة واحدة كل أسبوعين لنفس العميل
3. لو نسبة Block أكتر من 5% في أي Batch → وقّف الحملة أوتوماتيك
4. لازم فيه "إلغاء الاشتراك" في كل Template
5. Admin only يقدر ينشئ ويرسل Broadcasts
```

**و) الصلاحيات:**
- admin فقط (إنشاء وإرسال)
- team_leader + moderator_manager (عرض الإحصائيات فقط)

---

## الميزة 5: AI Payment Screenshot Reader (قارئ إيصالات الدفع)

### السياق:
العميل بيبعت صورة إيصال الدفع على واتساب. المودريتور بيقرأها بعينه ويسجل المبلغ يدوي. عايزين الـ AI يقرأ الصورة أوتوماتيك.

### الملفات:
```
جديد: src/ai/flows/payment-screenshot-reader.ts
جديد: src/app/api/whatsapp/read-payment/route.ts
تعديل: src/app/api/whatsapp/webhook/route.ts (إضافة trigger لما تيجي صورة)
```

### المطلوب بالتفصيل:

**أ) Gemini AI Flow:**

```typescript
// payment-screenshot-reader.ts
// يستخدم Gemini 2.5 Flash (أو Pro) مع Vision

// Input: صورة (Buffer أو URL)
// Output: {
//   amount: number | null,           // المبلغ المستخرج
//   currency: string,                // "EGP" عادةً
//   senderName: string | null,       // اسم المرسل
//   transactionId: string | null,    // رقم المعاملة
//   date: string | null,             // تاريخ التحويل
//   paymentMethod: string | null,    // "vodafone_cash" | "instapay" | "bank_transfer" | "fawry"
//   confidence: number,              // 0-100% — مدى ثقة الـ AI
//   rawText: string,                 // النص الكامل المستخرج من الصورة
// }

// Prompt للـ AI:
const PAYMENT_READER_PROMPT = `
أنت محلل إيصالات دفع. الصورة المرفقة هي إيصال دفع مصري.
استخرج المعلومات التالية بالعربي:
1. المبلغ (رقم فقط بدون عملة)
2. العملة (EGP عادةً)
3. اسم المرسل
4. رقم المعاملة أو Reference
5. التاريخ
6. طريقة الدفع (فودافون كاش / إنستاباي / تحويل بنكي / فوري)
7. نسبة ثقتك في البيانات المستخرجة (0-100)

لو الصورة مش واضحة أو مش إيصال دفع — قول "غير واضح" مع الثقة = 0.

أرجع النتيجة كـ JSON فقط بدون أي نص إضافي.
`;
```

**ب) الربط مع Webhook:**

```typescript
// في webhook/route.ts — لما تيجي رسالة نوعها image:
// 1. حمّل الصورة من Meta API (getMediaUrl + downloadMedia)
// 2. ابعتها لـ payment-screenshot-reader
// 3. لو الـ AI استخرج مبلغ بثقة > 70%:
//    - خزّن النتيجة في الـ message metadata
//    - ابعت رسالة للمودريتور في الداشبورد:
//      "تم استلام إيصال دفع من [اسم العميل]:
//       المبلغ: 300 جنيه | طريقة الدفع: فودافون كاش
//       هل تريد تأكيد الدفع؟ [تأكيد] [مراجعة يدوية]"
// 4. لو الثقة < 70%:
//    - ابعت للمودريتور: "تم استلام صورة من [اسم العميل] — يرجى مراجعتها يدوياً"
```

**ج) الربط مع التاسك (لاحقاً):**
```
لو العميل مربوط بتاسك (conversation.taskId موجود):
- قارن المبلغ المستخرج بالمبلغ المسجل في التاسك (financialTotal)
- لو متطابق → أوتوماتيك: حدّث paymentStatus = 'paid'
- لو مختلف → نبّه المودريتور: "المبلغ في الإيصال X بينما المسجل Y"
```

---

# المجموعة 3: تعتمد على WhatsApp Phase 3

**⚠️ قبل ما تنفذ المجموعة 3:**
- تأكد إن AI Auto-Reply شغال (WhatsApp Phase 3)
- تأكد إن المحادثات بتتخزن في Firestore مع كل الرسائل

---

## الميزة 6: Smart Escalation System

### السياق:
لما الـ AI بيرد على العملاء أوتوماتيك (Phase 3)، فيه حالات مش هيقدر يتعامل معاها. محتاج نظام يحول الحالات دي لمودريتور بشري.

### الملفات:
```
جديد: src/lib/escalation-service.ts
تعديل: src/app/api/whatsapp/webhook/route.ts (إضافة escalation logic)
تعديل: src/lib/types.ts (إضافة Escalation types)
```

### المطلوب:

**أ) حالات الـ Escalation:**

```typescript
export type EscalationReason = 
  | 'negative_sentiment'      // العميل زعلان أو بيشتكي
  | 'complex_question'        // سؤال الـ AI مش عارف يجاوبه
  | 'payment_issue'           // مشكلة في الدفع
  | 'explicit_request'        // العميل طلب يكلم حد "عايز أكلم حد"
  | 'long_conversation'       // أكتر من 5 رسائل بدون نتيجة
  | 'high_value'              // مبلغ أكتر من 500 جنيه
  | 'vip_client'              // عميل VIP
  | 'unknown_service';        // طلب خدمة مش في القائمة

export interface Escalation {
  id: string;
  conversationId: string;
  reason: EscalationReason;
  reasonDetails: string;               // تفاصيل (النص اللي trigger الـ escalation)
  aiSummary: string;                   // ملخص المحادثة من الـ AI
  assignedModerator?: string;
  status: 'pending' | 'assigned' | 'resolved';
  createdAt: Timestamp;
  resolvedAt?: Timestamp;
}
```

**ب) Detection Logic:**

```typescript
// بعد كل رسالة واردة من العميل:
// 1. حلل الرسالة بالـ AI (Gemini):
//    - Sentiment Analysis: لو negative → escalate
//    - Intent Detection: لو "عايز أكلم حد" أو "مدير" → escalate
//    - لو سؤال خارج نطاق الخدمات → escalate
//
// 2. تحقق من القواعد:
//    - عدد رسائل الـ AI في المحادثة > 5 بدون تحويل → escalate
//    - المبلغ المتوقع > 500 → escalate
//    - العميل VIP (من clients collection) → escalate
//
// 3. لو Escalation:
//    - أنشئ Escalation document
//    - وزّع على أقل مودريتور حملاً (Smart Distribution)
//    - ابعت notification للمودريتور
//    - ابعت للعميل: "حولتك لأحد مختصينا — هيرد عليك خلال دقائق"
```

---

## الميزة 7: AI Conversation Quality Monitor

### السياق:
ريم كانت بتراجع 10 محادثات يومياً بـ Checklist من 6 نقاط. عايزين الـ AI يراجع كل المحادثات أوتوماتيك.

### الملفات:
```
جديد: src/ai/flows/conversation-quality-monitor.ts
جديد: src/app/api/whatsapp/quality-check/route.ts
جديد (أو تعديل): في Supervisor Dashboard — إضافة قسم جودة المحادثات
تعديل: src/lib/types.ts
```

### المطلوب:

**أ) الـ 6 نقاط (Checklist ريم):**

```typescript
export interface ConversationQualityScore {
  id: string;
  conversationId: string;
  moderatorId: string;
  moderatorName: string;
  
  scores: {
    responseTime: 0 | 1;               // رد خلال 15 دقيقة؟
    diagnosticQuestion: 0 | 1;         // سأل السؤال التشخيصي؟
    packageSuggestion: 0 | 1;          // عرض الباقة المناسبة (مش ATS بس)؟
    valueBeforePrice: 0 | 1;           // شرح القيمة قبل السعر؟
    downsellAttempt: 0 | 1;            // عمل Downsell لو العميل قال غالي؟
    followUpRegistration: 0 | 1;       // سجّل في المتابعة لو قال هفكر؟
  };
  
  totalScore: number;                   // 0-6
  aiNotes: string;                      // ملاحظات الـ AI
  conversationSummary: string;          // ملخص المحادثة
  
  createdAt: Timestamp;
}
```

**ب) AI Analysis Flow:**

```typescript
// يشتغل كـ Cloud Function scheduled أو يدوي من الداشبورد
// 
// 1. جلب كل المحادثات المكتملة (status = 'resolved') اللي مراجعتش قبل كده
// 2. لكل محادثة:
//    - جلب كل الرسائل
//    - ابعتهم لـ Gemini مع Prompt:

const QUALITY_MONITOR_PROMPT = `
أنت مراقب جودة محادثات مبيعات لشركة CVeeez (خدمات سير ذاتية).
المحادثة التالية بين مودريتور (البائع) وعميل.

قيّم المحادثة على 6 معايير (0 أو 1 لكل معيار):

1. زمن الرد: هل المودريتور رد خلال 15 دقيقة من أول رسالة العميل؟
2. السؤال التشخيصي: هل سأل العميل عن احتياجه (بيدور على شغل فين؟ عنده CV؟)?
3. عرض الباقة: هل عرض باقة مناسبة (مش ATS فقط)؟ الباقات: Comprehensive(250) Silver(300) Professional(450) وغيرها.
4. القيمة قبل السعر: هل شرح إيه اللي هياخده قبل ما يقول السعر؟
5. الـ Downsell: لو العميل قال "غالي" — هل المودريتور حاول يقنعه أو يعرض بديل أرخص؟ (لو العميل ما قالش غالي → 1 أوتوماتيك)
6. المتابعة: لو العميل قال "هفكر" — هل المودريتور سجّله للمتابعة أو حدد موعد؟ (لو العميل اشترى فوراً → 1 أوتوماتيك)

أرجع النتيجة كـ JSON:
{
  "responseTime": 0 أو 1,
  "diagnosticQuestion": 0 أو 1,
  "packageSuggestion": 0 أو 1,
  "valueBeforePrice": 0 أو 1,
  "downsellAttempt": 0 أو 1,
  "followUpRegistration": 0 أو 1,
  "totalScore": المجموع,
  "notes": "ملاحظات مختصرة عن أداء المودريتور",
  "summary": "ملخص المحادثة في جملتين"
}
`;
```

**ج) عرض النتائج:**

في Supervisor Dashboard (الميزة 2) — أضف قسم جديد:

```
┌─────────────────────────────────────────────────┐
│ 📊 جودة المحادثات (آخر 7 أيام)                  │
│                                                 │
│ متوسط الدرجة: 4.2/6                            │
│                                                 │
│ [اسم المودريتور] — متوسط: 5.1/6 ✅             │
│ [اسم المودريتور] — متوسط: 3.8/6 ⚠️             │
│ [اسم المودريتور] — متوسط: 2.5/6 🔴 ← محتاج تدريب│
│                                                 │
│ أكتر نقطة ضعف: "عرض الباقة" — 45% فقط          │
│ أقوى نقطة: "زمن الرد" — 92%                    │
└─────────────────────────────────────────────────┘
```

**تنبيه أوتوماتيك:** لو مودريتور متوسطه أقل من 4/6 في الأسبوع → notification للـ admin + moderator_manager.

---

## Firestore Rules (لكل الميزات الجديدة)

```
// أضف في firestore.rules:

match /broadcasts/{broadcastId} {
  allow read: if isAdmin() || isTeamLeader() || isModeratorManager();
  allow create, update: if isAdmin();
  allow delete: if isAdmin();
}

match /broadcast_recipients/{recipientId} {
  allow read: if isAdmin();
  allow create, update: if isAdmin();
}

match /broadcast_optouts/{optoutId} {
  allow read: if isAdmin() || isModerator();
  allow create: if true; // الـ webhook بيكتب فيها
}

match /escalations/{escalationId} {
  allow read: if isAdmin() || isModerator() || isTeamLeader() || isModeratorManager();
  allow create: if true; // الـ webhook بيكتب فيها
  allow update: if isAdmin() || isModerator() || isTeamLeader() || isModeratorManager();
}

match /conversation_quality/{qualityId} {
  allow read: if isAdmin() || isTeamLeader() || isModeratorManager();
  allow create: if true; // Cloud Function / API بيكتب فيها
}
```

---

## ملخص الملفات

| الميزة | ملفات جديدة | ملفات تعديل | أسطر تقريبي |
|--------|------------|-------------|-------------|
| 1. أداء المودريتور | 1 | 1 | ~600 |
| 2. لوحة المشرفة | 1 | 1 | ~800 |
| 3. توقع الإيرادات | 0 | 1 | ~400 |
| 4. Broadcast | 3 | 3 | ~1,200 |
| 5. قارئ الإيصالات | 2 | 1 | ~500 |
| 6. Smart Escalation | 1 | 2 | ~600 |
| 7. مراقب الجودة | 2 | 2 | ~700 |
| **الإجمالي** | **10** | **11** | **~4,800** |

---

## ترتيب التنفيذ النهائي

```
1. الميزة 3: Revenue Forecasting Widget (أبسط حاجة — تعديل على صفحة موجودة)
2. الميزة 1: Moderator Performance Dashboard (صفحة جديدة — pattern موجود)
3. الميزة 2: Supervisor Dashboard (أكبر صفحة — بس مستقلة)
4. الميزة 4: WhatsApp Broadcast (بعد تأكد إن Phase 1 شغال)
5. الميزة 5: AI Payment Screenshot Reader (بعد Broadcast)
6. الميزة 6: Smart Escalation (بعد Phase 3)
7. الميزة 7: AI Quality Monitor (آخر حاجة — بتعتمد على كل اللي فوق)
```

**ابدأ بالميزة 3 (Revenue Forecasting Widget) واكمل بالترتيب. بعد كل ميزة اعرض عليّ النتيجة.**
