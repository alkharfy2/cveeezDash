# CVeeez Dashboard — خطة تنفيذ الميزات الجديدة (محدّث)
## Prompt تنفيذي شامل ومفصّل — مراجعة بعد فحص الكود

---

## 📊 ملخص الحالة

| # | الميزة | الحالة | نسبة الاكتمال | المرحلة |
|---|--------|--------|--------------|---------|
| 1 | Moderator Performance Dashboard | ✅ **مكتملة** | **100%** | ~~المرحلة 1~~ مكتملة |
| 2 | Supervisor Dashboard | ✅ **مكتملة** | **100%** | ~~المرحلة 1~~ مكتملة |
| 3 | Revenue Forecasting Widget | ✅ **مكتملة** | **100%** | ~~المرحلة 1~~ مكتملة |
| 4 | WhatsApp Broadcast | ✅ **مكتملة** | **100%** | ~~المرحلة 2~~ مكتملة |
| 5 | AI Payment Screenshot Reader | ⚠️ جزئية | **85%** | المرحلة 2 |
| 6 | Smart Escalation System | ❌ غير موجودة | **0%** | المرحلة 3 |
| 7 | AI Conversation Quality Monitor | ⚠️ جزئية | **50%** | المرحلة 3 |

---

## 🎯 نظرة عامة

أنت مطور Full-Stack متخصص في Next.js 15 + Firebase + TypeScript + Tailwind + Shadcn UI.
مطلوب تنفيذ الميزات المتبقية على داشبورد CVeeez — لوحة تحكم لشركة خدمات سيرة ذاتية في مصر.

**المشروع:** Next.js 15 + Firebase Firestore/Auth + Tailwind + Shadcn UI + Recharts + Gemini AI
**الاستضافة:** Vercel (https://cveeez-dashboard.vercel.app)
**الأدوار:** admin, moderator, designer, team_leader, designer_manager, moderator_manager
**اللغة:** عربي (RTL)

---

## ⚠️ تعليمات إلزامية

1. **اقرأ الملفات الموجودة أولاً** قبل أي تعديل — خصوصاً: `src/lib/types.ts`, `src/components/dashboard/sidebar.tsx`, `firestore.rules`
2. **نفّذ بالترتيب** (المرحلة 1 → 2 → 3) — كل مرحلة فيها ميزات مستقلة
3. بعد كل ميزة: شغّل `npm run build` وتأكد إنه بيعدي
4. **لا تكرر أي كود موجود** — لو فيه component أو service بيعمل حاجة مشابهة، استخدمه أو وسّعه
5. حافظ على: RTL + Dark Mode + Shadcn UI + Mobile Responsive
6. كل الواجهات **بالعربي**
7. أضف كل صفحة جديدة في الـ **Sidebar** في المكان المناسب (حسب الهيكل الحالي)
8. بعد كل ميزة اعرض عليّ: الملفات المتغيرة + أي قرار تصميم اتخذته

---

## 🏗️ هيكل الـ Sidebar الحالي (مرجع)

```
القائمة الرئيسية (main) — كل الأدوار:
├── الرئيسية (/dashboard)
├── إنشاء تاسك (/dashboard/create-task) — MANAGEMENT
├── التاسكات (/dashboard/tasks) — الكل
├── تاسكاتي (/dashboard/my-tasks) — moderator, designer, team_leader, managers
└── كاتب CV (/dashboard/cv-ai) — MANAGEMENT

المتابعة والإدارة (management) — MANAGEMENT فقط:
├── المتابعة (/dashboard/follow-up) — admin, moderator, team_leader, moderator_manager
├── حملات واتساب (/dashboard/whatsapp-broadcast) — admin فقط
├── التقارير (/dashboard/reports) — admin, team_leader
├── أداء المصممين (/dashboard/designer-performance) — admin, team_leader
├── تتبع الرفض (/dashboard/rejection-tracker) — admin, team_leader, moderator
├── العملاء (/dashboard/clients) — admin, team_leader, designer_manager, moderator_manager
├── القوالب (/dashboard/templates) — moderator, admin
├── واتساب (/dashboard/whatsapp) — admin, moderator, team_leader, moderator_manager
└── تحليلات واتساب (/dashboard/whatsapp-analytics) — admin, team_leader

المالية (financial) — NON_DESIGNER فقط:
├── المحاسبة (/dashboard/accounting) — admin فقط
├── التحقق من المدفوعات (/dashboard/payment-verification) — admin, moderator
└── الفواتير (/dashboard/invoices) — الكل

الإعدادات (settings) — admin فقط:
├── المستخدمين (/dashboard/users)
├── الحملات (/dashboard/campaigns)
└── الإعدادات (/dashboard/settings)
```

**ثوابت الأدوار:**
```typescript
MANAGEMENT = ['admin', 'moderator', 'team_leader', 'designer_manager', 'moderator_manager']
NON_DESIGNER = ['admin', 'moderator', 'team_leader', 'designer_manager', 'moderator_manager']
```

---

# ═══════════════════════════════════════════════
# المرحلة 1: ميزات مستقلة (نفّذها الأول)
# ═══════════════════════════════════════════════

---

## الميزة 1: Moderator Performance Dashboard (أداء المودريتور) — ✅ مكتملة بالكامل

### الحالة الحالية:
- ✅ **صفحة `/dashboard/moderator-performance/` موجودة ومكتملة**
- ✅ **رابط في الـ Sidebar موجود** (admin, team_leader, moderator_manager)
- ✅ **5 KPI Cards** (تاسكات، متوسط قيمة، Upselling، زمن رد، عملاء محوّلين)
- ✅ **جدول تفصيلي** لكل مودريتور
- ✅ **2 Charts** (Bar Chart + Pie Chart)
- ✅ **تنبيهات أوتوماتيك** (3 أنواع)
- ✅ **فلتر بالفترة** (4 خيارات)

### السياق:
عندنا صفحة "أداء المصممين" (`/dashboard/designer-performance`) بتعرض إحصائيات كل مصمم.
**مفيش مكافئ للمودريتور.** ريم (المشرفة) كانت بتراقب أداء المودريتور يدوياً.

### الملفات:
```
جديد: src/app/dashboard/moderator-performance/page.tsx
تعديل: src/components/dashboard/sidebar.tsx (إضافة في قسم "المتابعة والإدارة" — بعد "أداء المصممين")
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
- استخدم `KpiCard` من `src/components/dashboard/kpi-card.tsx`

---

## الميزة 2: Supervisor Dashboard (لوحة المشرفة) — ✅ مكتملة بالكامل

### الحالة الحالية:
- ✅ **صفحة `/dashboard/supervisor/` موجودة ومكتملة**
- ✅ **رابط في الـ Sidebar موجود** (admin, team_leader, moderator_manager, designer_manager)
- ✅ **القسم 1 — أرقام اليوم** (4 KPI Cards مع مقارنة بالأمس)
- ✅ **القسم 2 — أداء الفريق** (Tabs: مودريتور + مصممين)
- ✅ **القسم 3 — تنبيهات عاجلة** (رفضات، تأخيرات، leads راكدة، أفضل أداء)
- ✅ **القسم 4 — ملخص Pipeline** (5 مراحل)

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
- استخدم `KpiCard` من `src/components/dashboard/kpi-card.tsx` — فيه `isCritical` flag جاهز

---

## الميزة 3: Revenue Forecasting Widget (توقع الإيرادات) — ✅ مكتملة بالكامل

### الحالة الحالية:
- ✅ **Target Progress widget موجود** (هدف 500 تاسك + Progress bar + معدل حالي ومطلوب + توقع نهاية الشهر + ألوان)
- ✅ **أرقام اليوم موجودة** (4 TrendCards مع مقارنة بالأمس)
- ✅ **Campaign ROI widget موجود** (حقل مصاريف + ROI محسوب — admin, team_leader فقط)
- ✅ **TrendCard component** تم إنشاؤه (بديل/توسيع لـ KpiCard مع مقارنة)
- ✅ كل الـ Widgets مضافة في أعلى AdminDashboard قبل الـ Charts

### السياق:
الداشبورد الرئيسي (`/dashboard`) فيه أرقام إجمالية بس مفيش: أرقام اليوم، مقارنة بالهدف، أو توقع نهاية الشهر.
**ملاحظة:** صفحة Daily Profits فيها حقل إدخال يدوي لمصاريف الإعلانات — ممكن نستخدم نفس الـ pattern أو نسحب من Facebook API مباشرة.

### الملفات:
```
تعديل: src/components/dashboard/admin-dashboard.tsx (إضافة widgets جديدة)
```

**⚠️ مش صفحة جديدة — إضافة على الـ AdminDashboard الموجود.**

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

**المصروف الإعلاني** — حقل إدخال يدوي (Admin يكتبه مرة في أول الشهر) أو يتسحب من `accounting` لو موجود. كمان ممكن يتسحب من Facebook Marketing API عبر `/api/facebook-ads` الموجود.

**د) مكان الـ Widgets:**
- في أعلى الـ AdminDashboard — **قبل** الـ charts الموجودة
- Row أول: Target Progress (عرض كامل)
- Row تاني: أرقام اليوم (4 cards) + Campaign ROI

**هـ) الصلاحيات:**
- admin + team_leader يشوفوا كل الـ widgets
- moderator_manager + designer_manager يشوفوا Target Progress + أرقام اليوم بس (بدون ROI)

---

# ═══════════════════════════════════════════════
# المرحلة 2: تعتمد على WhatsApp Phase 1
# ═══════════════════════════════════════════════

**⚠️ قبل ما تنفذ المرحلة 2:**
- ✅ `whatsapp_conversations` و `whatsapp_messages` collections **موجودين** في Firestore + عندهم Rules
- ✅ `src/lib/whatsapp-api.ts` **موجود** — فيه `getMediaUrl()` + `downloadMedia()`
- ✅ `src/lib/whatsapp-firestore.ts` **موجود** — 45+ function شاملة (محادثات، رسائل، توزيع، leads، analytics، إعدادات)
- ✅ الـ webhook **بالفعل بيتعامل مع الصور** (image type) + بيرفعها R2

---

## ~~الميزة 4: WhatsApp Broadcast لعملاء سابقين~~ — ✅ مكتملة بالكامل

### ✅ ما تم تنفيذه بالفعل:

> **الميزة دي مكتملة 100% ومش محتاجة أي شغل إضافي.**

**الملفات الموجودة:**
- ✅ `src/app/dashboard/whatsapp-broadcast/page.tsx` — صفحة كاملة بـ:
  - 4 Stat Cards (إجمالي الحملات، المرسلة، متوسط القراءة، التكلفة)
  - جدول الحملات السابقة مع تفاصيل
  - Campaign Wizard (3 خطوات: اختيار جمهور → اختيار Template → تأكيد)
  - Campaign Detail Dialog
- ✅ `src/lib/broadcast-service.ts` — 20+ function كاملة:
  - `createBroadcast()`, `getBroadcasts()`, `getBroadcast()`, `updateBroadcast()`
  - `getTargetClients()` — فلترة بـ 15 نوع جمهور
  - `getOptouts()`, `getRecentlyMessagedPhones()` (14 يوم)
  - `saveRecipients()`, `saveRecipientsBatched()` (450 per batch)
  - `updateRecipientStatus()`, `incrementBroadcastStat()`
  - `addOptout()`, `getAllOptouts()`
  - ثابت: `COST_PER_MESSAGE_EGP = 0.85`
- ✅ `src/app/api/whatsapp/broadcast/route.ts` — GET + POST endpoints:
  - GET: optouts, preview, single broadcast, all broadcasts
  - POST: create + send with batch processing
- ✅ `src/lib/types.ts` — كل الـ Types موجودة:
  - `BroadcastStatus` (5 حالات)
  - `BroadcastAudienceType` (15 نوع)
  - `BroadcastRecipientStatus` (6 حالات)
  - `Broadcast`, `BroadcastRecipient`, `BroadcastStats`, `BroadcastTargetAudience`, `BroadcastCustomFilter`
- ✅ رابط في Sidebar: `whatsapp-broadcast` — admin فقط (Megaphone icon)
- ✅ التوثيق: `cveeez-whatsapp-broadcast-feature.md`

### ✅ Firestore Rules:
- ✅ **Firestore Rules موجودة** لـ `broadcasts`, `broadcast_recipients`, `broadcast_optouts`:
  - `broadcasts`: read لـ admin + isTeamLeader()، create/update/delete لـ admin
  - `broadcast_recipients`: subcollection تحت broadcasts — read لـ admin، write = false (server-side عبر Admin SDK)
  - `broadcast_optouts`: read لـ admin/moderator/isTeamLeader()، create/update = false (server-side عبر Admin SDK)
- ⚠️ **ملاحظة:** `broadcast_recipients` هي subcollection تحت `broadcasts` (مش top-level collection)

---

## الميزة 5: AI Payment Screenshot Reader (قارئ إيصالات الدفع) — ⚠️ تكملة (85% مكتمل)

### الحالة الحالية — اللي موجود:

**✅ موجود (85%):**
- ✅ `src/app/api/verify-payment/route.ts` — AI يقرأ صور الدفع:
  - يستخدم **Groq Meta Llama 4 Scout** كـ primary + **Gemini 2.0 Flash** كـ fallback
  - يستخرج: المبلغ، العملة، طريقة الدفع، رقم المعاملة، اسم المرسل/المستلم، التاريخ
  - حماية SSRF (يمنع IPs الداخلية)
  - Rate limiting: 10 طلبات/دقيقة
  - Output: `{ success, extractedAmount, currency, confidence, paymentMethod?, transactionId?, senderName?, receiverName?, date?, rawText?, error? }`
- ✅ `src/app/dashboard/payment-verification/page.tsx` — صفحة التحقق من المدفوعات (SMS + Unverified)
- ✅ `src/app/dashboard/unverified-payments/page.tsx` — مراجعة سكرين شوتات الدفع
- ✅ `src/app/api/parse-bank-statement/route.ts` — تحليل كشف حساب PDF
- ✅ `src/app/api/compare-instapay/route.ts` — مقارنة InstaPay

**✅ تم إضافته:**
- ✅ `src/app/api/whatsapp/read-payment/route.ts` — Endpoint مستقل للتحليل
- ✅ `src/lib/payment-analyzer.ts` — منطق التحليل ومطابقة التاسك
- ✅ ربط مع Webhook — الصور بتتحلل أوتوماتيك
- ✅ مطابقة تلقائية مع التاسك (± 5% tolerance)
- ✅ تخزين metadata في whatsapp_messages

**❌ المطلوب إضافته (15%):**
- ❌ مفيش تحديث أوتوماتيك لـ `financialPaid` في التاسك
- ❌ مفيش UI تأكيد قبل تطبيق الدفع أوتوماتيك
- ❌ مفيش معالجة لحالة تطابق أكتر من تاسك
- ❌ مفيش notification لما الدفع يتطابق أوتوماتيك

### (مرجع) أ) ربط مع WhatsApp Webhook — ✅ تم:

```
جديد: src/app/api/whatsapp/read-payment/route.ts
تعديل: src/app/api/whatsapp/webhook/route.ts (إضافة payment detection logic)
```

**⚠️ مهم — الـ Webhook بالفعل بيتعامل مع الصور:**
- الـ webhook حالياً بيستلم رسائل من نوع `image` ✅
- بيحمّل الصور عبر `getMediaUrl()` + `downloadMedia()` ✅
- بيرفعها على Cloudflare R2 عبر `uploadInboundMedia()` ✅
- **المطلوب فقط:** إضافة step إضافية بعد رفع الصورة — تبعتها لـ AI لتحليل الدفع

```typescript
// في webhook/route.ts — بعد ما الـ webhook يحمّل الصورة (الموجود):
// 1. الصورة محمّلة أصلاً عبر getMediaUrl + downloadMedia (موجود ✅)
// 2. ابعتها لـ /api/verify-payment (الموجود) أو call الـ AI مباشرة
// 3. لو الـ AI استخرج مبلغ بـ confidence = "high" أو "medium":
//    - خزّن النتيجة في metadata الرسالة في Firestore
//    - أنشئ notification للمودريتور المعيّن للمحادثة:
//      "تم استلام إيصال دفع من [اسم العميل]:
//       المبلغ: 300 جنيه | طريقة الدفع: فودافون كاش
//       هل تريد تأكيد الدفع؟ [تأكيد] [مراجعة يدوية]"
// 4. لو confidence = "low":
//    - notification للمودريتور: "تم استلام صورة من [اسم العميل] — يرجى مراجعتها يدوياً"
```

### ب) مطابقة تلقائية مع التاسك:

```typescript
// لو العميل مربوط بتاسك (conversation.taskId أو يتعرف من رقم التليفون):
// - قارن المبلغ المستخرج بالمبلغ المسجل في التاسك (financialTotal أو financialRemaining)
// - لو متطابق (± 5%) → اقترح تلقائي: حدّث paymentStatus = 'paid'
// - لو مختلف → نبّه المودريتور: "المبلغ في الإيصال X بينما المتبقي Y"
// - خزّن النتيجة في unverified_payments collection للمراجعة
```

### ج) Endpoint مستقل (اختياري):

```
جديد: src/app/api/whatsapp/read-payment/route.ts
```

```typescript
// POST /api/whatsapp/read-payment
// Body: { imageUrl: string, conversationId: string, messageId: string }
// 1. يستدعي verify-payment الموجود مع imageUrl
// 2. يخزن النتيجة في الرسالة metadata
// 3. يبحث عن تاسك مرتبط
// 4. يرجع { paymentData, matchedTask?, confidence }
```

**⚠️ مهم:** لا تنشئ `payment-screenshot-reader.ts` كـ AI flow جديد — الـ logic موجود في `verify-payment/route.ts` وشغال. فقط اعمل wrapper يربطه بالواتساب.

---

# ═══════════════════════════════════════════════
# المرحلة 3: تعتمد على WhatsApp Phase 3
# ═══════════════════════════════════════════════

**⚠️ قبل ما تنفذ المرحلة 3:**
- تأكد إن AI Auto-Reply شغال (WhatsApp Phase 3)
- تأكد إن المحادثات بتتخزن في Firestore مع كل الرسائل

---

## الميزة 6: Smart Escalation System — ❌ غير موجودة بالكامل (0%)

### الحالة الحالية:
- ⚠️ في `src/ai/flows/whatsapp-ai.ts` — الـ AI بيقترح `'escalate'` كـ action بس **مفيش أي handler يتعامل معاه** — مجرد enum value
- ✅ `Transfer Dialog` موجود في `src/components/whatsapp/transfer-dialog.tsx` — تحويل يدوي للمحادثة — يمكن إعادة استخدامه
- ❌ **مفيش `escalation-service.ts`** — لم يتم إنشاؤه
- ❌ **مفيش Escalation types في types.ts** — لم تتم إضافتها
- ❌ **مفيش Auto-escalation logic في الـ webhook** — لم يتم ربطه
- ❌ **مفيش escalation queue أو dashboard** — لم يتم إنشاؤهم
- ❌ **مفيش Firestore Rules لـ escalations** — لم تتم إضافتها
- ❌ **الميزة دي لم يبدأ فيها أي شغل على الإطلاق**

### الملفات:
```
جديد: src/lib/escalation-service.ts
تعديل: src/app/api/whatsapp/webhook/route.ts (إضافة escalation logic)
تعديل: src/lib/types.ts (إضافة Escalation types)
```

### المطلوب:

**أ) Types — أضفهم في `src/lib/types.ts`:**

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

**ب) Escalation Service:**

```typescript
// src/lib/escalation-service.ts
// Functions:
// - createEscalation(data) → Firestore doc + notification
// - assignEscalation(escalationId, moderatorId) → update + notify
// - resolveEscalation(escalationId) → update resolvedAt
// - getPendingEscalations() → unresolved escalations
// - getSmartModerator() → get least-loaded moderator حالياً
//   (من users مع role = 'moderator' + count open conversations)
```

**ج) Detection Logic — أضفه في Webhook:**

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

**ملاحظة مهمة:** الـ `whatsapp-ai.ts` بيرجّع `suggestedAction: 'escalate'` — اربط الـ handler بالقيمة دي بدل ما تضيف detection logic جديد من الصفر. يعني لو الـ AI قرر escalate، نفّذ الـ escalation فوراً.

---

## الميزة 7: AI Conversation Quality Monitor — ⚠️ تكملة (50% موجود — الباقي لم يتم)

### الحالة الحالية — اللي موجود:

**✅ موجود بالفعل (50%):**
- ✅ `src/ai/flows/conversation-qc.ts` — AI Flow كامل:
  - Input: messages array (direction + text + timestamp) + moderatorName
  - Output: score (0-6) + 6 criteria (passed boolean + note) + summary
  - الـ **6 معايير (Checklist ريم) موجودة بالضبط:**
    1. زمن الرد (خلال 2 دقيقة)
    2. سؤال تشخيصي (عن الوظيفة والخبرة)
    3. عرض باقة مناسبة (مش ATS بس)
    4. شرح القيمة قبل السعر
    5. Downsell لو العميل اعترض
    6. تسجيل متابعة لو العميل قال "هفكر"
  - يستخدم Gemini 2.5 Flash عبر Genkit
  - يأخذ آخر 100 رسالة text
- ✅ `src/app/api/conversation-qc/route.ts` — API Endpoint يشتغل:
  - POST: receives messages + moderatorName → returns ConversationQcOutput
- ✅ `src/lib/types.ts` — Types موجودة:
  - `ConversationQcCheck { passed: boolean, note: string }`
  - `ConversationQcResult { score, responseTime, diagnosticQuestion, rightPackage, valueBeforePrice, downsell, followUp, summary, checkedAt, checkedBy }`

**❌ المطلوب إضافته (50%) — لم يتم تنفيذ أي منها:**

### أ) Dashboard لعرض النتائج — أضفه في Supervisor Dashboard (الميزة 2) — ❌ لم يتم:

```
تعديل: src/app/dashboard/supervisor/page.tsx (بعد ما تنشئها في المرحلة 1)
```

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

### ب) تشغيل تلقائي — ❌ لم يتم:

```
جديد: src/app/api/whatsapp/quality-check/route.ts  ← ❌ لم يُنشأ
```

```typescript
// POST /api/whatsapp/quality-check
// خيارين:
// 1. { conversationId: string } → تحليل محادثة واحدة
// 2. { batch: true } → تحليل كل المحادثات المكتملة (status = 'resolved') اللي ما اتراجعتش
//
// الخطوات:
// 1. جلب المحادثة/المحادثات من Firestore
// 2. جلب كل الرسائل
// 3. استدعاء conversation-qc flow (الموجود)
// 4. حفظ النتيجة في Firestore collection "conversation_quality"
// 5. تحديث المحادثة: qcChecked = true
//
// ⚠️ مهم: استخدم الـ flow الموجود (runConversationQc) — لا تنشئ flow جديد
```

### ج) Firestore Collection لتخزين النتائج — ❌ لم يتم:

```typescript
// Collection: conversation_quality
// Document structure:
{
  id: string;
  conversationId: string;
  moderatorId: string;
  moderatorName: string;
  scores: ConversationQcResult;  // الـ type الموجود
  createdAt: Timestamp;
}
```

### د) تنبيهات أوتوماتيك — ❌ لم يتم:

```typescript
// بعد حفظ النتيجة:
// - لو score < 4/6 → notification للـ moderator_manager + admin:
//   "محادثة [رقم] بتقييم منخفض (X/6) — المودريتور: [اسم]"
// - لو متوسط أسبوع كامل < 4 لمودريتور → تنبيه: "[اسم] — محتاج تدريب (متوسط X/6)"
```

### هـ) تشغيل مجدول (اختياري — يمكن تنفيذه لاحقاً) — ❌ لم يتم:

```typescript
// Cloud Function أو Cron Job:
// - يشغّل batch quality check يومياً (مثلاً 11 مساءً)
// - يحلل كل المحادثات اللي خلصت ومراجعتش
// - مفيش /api/cron/route.ts — لازم يتنشأ أو يستخدم Cloud Functions
```

---

# ═══════════════════════════════════════════════
# Firestore Rules — لكل الميزات
# ═══════════════════════════════════════════════

### الموجود حالياً في `firestore.rules`:

**Helper Functions (موجودة ✅):**
```
isAuthenticated()  — request.auth != null
getUserData()      — get user document
getUserRole()      — getUserData().role
isAdmin()          — role == 'admin'
isModerator()      — role == 'moderator'
isDesigner()       — role == 'designer'
isTeamLeader()     — role == 'team_leader' || 'designer_manager' || 'moderator_manager' ⚠️
isOwner(userId)    — request.auth.uid == userId
```

**⚠️ ملاحظة مهمة عن `isTeamLeader()`:**
> الـ `isTeamLeader()` في الـ rules الحالية بيشمل 3 أدوار: `team_leader` + `designer_manager` + `moderator_manager`.
> يعني مش محتاج تنشئ `isModeratorManager()` أو `isDesignerManager()` — `isTeamLeader()` بيغطيهم.

**Collections المحمية حالياً (24 collection):**
```
clients, users, tasks, notifications, taskComments, salaries, invoices,
timeEntries, goals, rewards, messageTemplates, campaigns, instapay_comparisons,
sms_payments, rejections, daily-reports, leads, cv-templates,
whatsapp_conversations, whatsapp_messages, whatsapp_ai_suggestions,
whatsapp_settings, broadcasts (+ subcollection broadcast_recipients),
broadcast_optouts
```

### المطلوب إضافته:

```
// أضف في firestore.rules:

// ✅ الميزة 4 (Broadcast) — Rules موجودة بالفعل ✅ مش محتاج تضيف حاجة
// broadcasts + broadcast_recipients (subcollection) + broadcast_optouts موجودين

// الميزة 6 (Escalation) — ❌ مطلوب إضافتها:
match /escalations/{escalationId} {
  allow read: if isAuthenticated() && (
    isAdmin() || isModerator() || isTeamLeader()
  );
  allow create: if false; // Server-side only via Admin SDK / Webhook
  allow update: if isAuthenticated() && (
    isAdmin() || isModerator() || isTeamLeader()
  );
  allow delete: if isAdmin();
}

// الميزة 7 (Conversation Quality) — ❌ مطلوب إضافتها:
match /conversation_quality/{qualityId} {
  allow read: if isAuthenticated() && (
    isAdmin() || isTeamLeader()
  );
  allow create: if false; // Server-side only via API route
  allow update: if false;
  allow delete: if isAdmin();
}
```

**⚠️ ملاحظة أمنية:** استخدم `allow create: if false` بدل `allow create: if true` — الكتابة تتم عبر Admin SDK أو API routes (server-side) ومش محتاجة client-side access.

---

# ═══════════════════════════════════════════════
# ملخص خطة التنفيذ
# ═══════════════════════════════════════════════

## المرحلة 1 — مستقلة (نفّذ الأول)

| الميزة | الحالة | ملفات جديدة | ملفات معدّلة | الجهد |
|--------|--------|------------|-------------|-------|
| 1. أداء المودريتور | ✅ **مكتملة** | `moderator-performance/page.tsx` ✅ | `sidebar.tsx` ✅ | ~~كبير~~ تم |
| 2. لوحة المشرفة | ✅ **مكتملة** | `supervisor/page.tsx` ✅ | `sidebar.tsx` ✅ | ~~كبير~~ تم |
| 3. توقع الإيرادات | ✅ **مكتملة** | — | `admin-dashboard.tsx` ✅ | ~~متوسط~~ تم |

## المرحلة 2 — تعتمد على WhatsApp

| الميزة | الحالة | ملفات جديدة | ملفات معدّلة | الجهد |
|--------|--------|------------|-------------|-------|
| ~~4. WhatsApp Broadcast~~ | ✅ مكتملة بالكامل (+ Rules) | — | — | ✅ لا شيء |
| 5. قارئ إيصالات الدفع | ⚠️ تكملة 15% | ~~`whatsapp/read-payment/route.ts`~~ ✅ تم | ~~`webhook/route.ts`~~ ✅ تم | صغير |

## المرحلة 3 — تعتمد على WhatsApp Phase 3

| الميزة | الحالة | ملفات جديدة | ملفات معدّلة | الجهد |
|--------|--------|------------|-------------|-------|
| 6. Smart Escalation | ❌ **لم يبدأ** (0%) | `escalation-service.ts` | `webhook/route.ts`, `types.ts`, `firestore.rules` | كبير |
| 7. مراقب جودة المحادثات | ⚠️ تكملة 50% — **الباقي لم يتم** | `quality-check/route.ts` | `supervisor/page.tsx`, `firestore.rules` | متوسط |

---

## ✅ ملاحظات مهمة للتنفيذ

1. **الميزة 4 (Broadcast) خلاص مكتملة 100%** — الكود + الـ Firestore Rules موجودين ✅ مفيش أي شغل إضافي
2. **الميزة 5 (Payment Reader)** — لا تنشئ AI flow جديد، الـ reader موجود في `verify-payment/route.ts` — فقط اربطه بالواتساب. الـ **webhook بالفعل بيتعامل مع الصور** (image type + getMediaUrl + downloadMedia + R2 upload) — فقط أضف payment detection step
3. **الميزة 7 (Quality Monitor)** — لا تنشئ flow جديد، `conversation-qc.ts` موجود بالـ 6 معايير بالضبط — فقط أضف Dashboard + تشغيل تلقائي + تخزين. **مفيش `/api/cron/route.ts`** — لازم تنشئه أو تستخدم Cloud Functions
4. **الـ Sidebar** — فيه 4 أقسام: main (5 items), management (9 items), financial (3 items), settings (3 items) — ضيف أي صفحة جديدة في المكان المناسب
5. **KpiCard component** موجود في `src/components/dashboard/kpi-card.tsx` — Props: `{ title, value, icon, isCritical? }`. بسيط — مفيش trend/comparison. لو محتاج مقارنة بالأمس، أنشئ component جديد أو وسّع الموجود
6. **الأدوار:** MANAGEMENT = admin, moderator, team_leader, designer_manager, moderator_manager
7. **`isTeamLeader()` في Firestore Rules** بيشمل team_leader + designer_manager + moderator_manager — مش محتاج helper functions جديدة
8. **`whatsapp-api.ts`** فيه: `getMediaUrl(mediaId)` + `downloadMedia(waMediaUrl)` — جاهزين للاستخدام في الميزة 5
9. **`whatsapp-firestore.ts`** فيه 45+ function شاملة: `saveInboundMessage`, `uploadInboundMedia`, `saveOutboundMessage`, `getConversations`, `getConversationMessages`, `assignModerator`, `findClientByPhone`, `findBestModerator`, `autoAssignConversation`, `createLeadFromWhatsApp`, `processAutoFollowUps`, `getWhatsAppAnalytics`, `sendFeedbackRequest`, وغيرها
10. **6 Chart Components** موجودة في `src/components/charts/`: `TasksStatusChart`, `MonthlyRevenueChart`, `DesignersPerformanceChart`, `GrowthChart`, `ModeratorPerformanceChart`, `DailyMessagesChart`
11. **Pipeline Stages** (Follow-up): `new`, `in_conversation`, `thinking`, `sold`, `lost` — 5 مراحل
12. **Leads collection** فيها rules — read/create/update: admin + moderator + team_leader. الـ pipeline data مربوط بـ leads مش clients
13. **`whatsapp-ai.ts`** flows: `extractClientInfo()`, `generateAutoReply()` (returns suggestedAction: none|create_lead|create_task|assign_moderator|**escalate**), `summarizeConversation()`, `translateMessage()`
14. **Webhook** بيتعامل مع 12 نوع رسالة: text, image, document, audio, video, location, interactive, sticker, reaction, contacts, template, unknown — مع HMAC-SHA256 signature validation (عبر `crypto.timingSafeEqual`) + يستخدم `after()` للمعالجة المؤجلة (R2 upload + AI processing)
