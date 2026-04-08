# CVeeez Dashboard — WhatsApp Broadcast لعملاء سابقين
## ملف تنفيذي شامل ومفصّل — مرجع كامل

---

## 🎯 نظرة عامة

### إيه الميزة دي؟
صفحة جديدة في الداشبورد اسمها **"حملات واتساب"** بتسمح للـ Admin يبعت رسائل واتساب جماعية (Broadcast) لعملاء سابقين عبر WhatsApp Cloud API باستخدام Template Messages معتمدة من Meta.

### ليه محتاجينها؟
- العملاء السابقين أرخص 5x من عملاء جدد من الإعلانات
- كل عميل عنده رصيد على الموقع (cveeez.net) — محتاج تذكير
- الـ Open Rate على واتساب 95-98% مقارنة بـ 20% للإيميل
- بنصرف 60,000 جنيه/شهر إعلانات — لو 1% من العملاء السابقين رجعوا = وفّرنا فلوس

### التكلفة:
- **رسالة Marketing لمصر: ~0.85 جنيه/رسالة ($0.017)**
- 100 رسالة = ~85 جنيه | 500 رسالة = ~425 جنيه
- Meta خفّضت أسعار Marketing لمصر من يناير 2026

### تحديث مهم — نموذج التسعير الجديد (من 1 يوليو 2025):
- Meta غيّرت نظام التسعير من **Conversation-based** لـ **Per-message pricing**
- **بتتحاسب فقط لما الرسالة تتوصل (delivered)** — مش لما تتبعت (sent)
- الرسائل غير الـ Template (text, image, etc.) **مجانية** داخل الـ Customer Service Window
- Utility Templates داخل CSW مفتوح **مجانية**
- Free Entry Point: لو العميل جاي من Click-to-WhatsApp Ad — كل رسائلك **مجانية لمدة 72 ساعة**
- Meta بتحدّث الأسعار بحد أقصى 4 مرات في السنة (1 يناير، 1 أبريل، 1 يوليو، 1 أكتوبر)
- **Egypt rate history**: أسعار Marketing لمصر اتخفضت يناير 2026 + اتخفضت أسعار Utility/Auth أكتوبر 2025

---

## 📋 المشروع الحالي

- **Stack:** Next.js 15 + Firebase Firestore/Auth + TypeScript + Tailwind + Shadcn UI
- **Vercel:** https://cveeez-dashboard.vercel.app
- **الأدوار:** admin, moderator, designer, team_leader, designer_manager, moderator_manager
- **اللغة:** عربي RTL

### الـ WhatsApp API Credentials (موجودة في .env):
```
WHATSAPP_PHONE_NUMBER_ID=1045980535265356
WHATSAPP_BUSINESS_ACCOUNT_ID=3872433536385131
WHATSAPP_ACCESS_TOKEN=(System User Token)
WHATSAPP_API_VERSION=v22.0
META_APP_SECRET=(App Secret)
```

### ملفات موجودة لازم تقرأها أولاً:
```
src/lib/types.ts                    — كل الـ interfaces
src/lib/whatsapp-api.ts             — خدمة إرسال الواتساب (sendTemplateMessage وغيرها)
src/lib/whatsapp-firestore.ts       — خدمة Firestore للواتساب
src/app/api/whatsapp/webhook/route.ts — الـ Webhook الحالي
src/app/api/whatsapp/send/route.ts  — API route الإرسال الحالي
src/components/dashboard/sidebar.tsx — الـ Sidebar
firestore.rules                     — قواعد الأمان
src/app/dashboard/clients/page.tsx  — صفحة العملاء (عشان تفهم الـ Client data)
src/lib/types.ts → Client interface — بيانات العميل
```

---

## ⚠️ قواعد أمان حرجة (مهمة جداً — Meta ممكن تحظر الحساب)

### القاعدة 1: Opt-in إلزامي
**ممنوع تماماً** تبعت لأرقام ما تعاملتش معاك قبل كده. العملاء السابقين (اللي اشتروا خدمة) عندهم Opt-in ضمني لأنهم هم اللي تواصلوا أولاً. بس الأرقام العشوائية = حظر فوري.

### القاعدة 2: Template Messages فقط
خارج الـ 24h Service Window، **مش هتقدر تبعت رسالة نص عادي.** لازم Template Message **معتمد من Meta مسبقاً.** الـ Template بيتعمل من WhatsApp Manager ← Message Templates.

### القاعدة 3: التدريج في الإرسال (Template Pacing)
Meta بتستخدم نظام **"Template Pacing"** أوتوماتيك — لما تبعت Template لأول مرة أو بعد تعديل، Meta بتبعت لمجموعة صغيرة الأول وتراقب ردود الفعل. لو الناس عملوا Block — بتوقف كل حاجة.

**إضافة مهمة:** Meta كمان بتطبّق نظام **Per-User Marketing Template Limits** — يعني لو عميل معين استقبل رسائل Marketing كتير من أي بيزنس (مش بس إحنا)، Meta ممكن تمنع توصيل الرسالة ليه. ده بيظهر كـ Error 131026 (Message undeliverable).

**لازم نبعت بالتدريج مش كلهم مرة واحدة.**

### القاعدة 4: Rate Limits و Messaging Limits
- **1,000 رسالة/ثانية** هو الحد الأقصى من Meta (Cloud API) — ~~مش 80/ثانية~~
- بس إحنا **مش هنقرب من ده** — هنبعت 4 رسائل/ثانية كحد أقصى (20 رسالة كل 5 ثواني)
- **Messaging Limits (عدد العملاء الفريدين في 24 ساعة):**
  - حساب جديد: **250** عميل/يوم
  - بعد Verification أو إرسال 2,000 رسالة بجودة عالية: **2,000** عميل/يوم
  - Automatic Scaling: **10,000** → **100,000** → **Unlimited**
  - الشرط: لازم تستخدم 50% من الـ Limit الحالي + جودة عالية في آخر 7 أيام
- **Messaging Limits بتتحسب على مستوى الـ Business Portfolio** — يعني كل أرقام الواتساب في نفس الحساب بيشتركوا في نفس الـ Limit
- **تأكد من الـ Tier الحالي:**
  ```
  GET /{PHONE_NUMBER_ID}?fields=whatsapp_business_manager_messaging_limit
  ```

### القاعدة 5: إلغاء الاشتراك إلزامي
كل Template لازم يكون فيه طريقة لإلغاء الاشتراك. لو العميل رد بكلمة "إلغاء" أو "stop" — لازم ننفذ فوراً ونوقف أي رسائل مستقبلية.

### القاعدة 6: مراقبة Quality Rating

**حالات جودة الـ Template (من WhatsApp Manager):**
| الحالة | المعنى | الإجراء |
|--------|--------|--------|
| Active - High Quality | التقييم ممتاز ✅ | ابعت عادي |
| Active - Quality Pending | لسه مفيش بيانات كافية | ابعت بحذر |
| Active - Medium Quality | فيه شكاوى أو Read Rate منخفض ⚠️ | **قلّل الإرسال** |
| Active - Low Quality | شكاوى كتير / Read Rate ضعيف جداً 🔴 | **وقّف البرودكاست فوراً** |
| Paused | Meta وقّفت الـ Template بسبب الجودة ❌ | **مش هتقدر تبعته** |
| Disabled | Meta عطّلت الـ Template نهائياً ❌ | **لازم تعمل Template جديد** |

Meta بتبعت **Webhook** نوع `message_template_status_update` لما حالة الـTemplate تتغير — لازم نراقب ده.

**القاعدة**: لو أي Template وصل **Medium Quality أو أقل** — **وقّف كل البرودكاست فوراً** لحد ما يتحسن أو استخدم Template تاني.

### القاعدة 7: Block Rate
لو أكتر من **5% من المستلمين عملوا Block** في أي Batch — **وقّف الحملة أوتوماتيك.**

### القاعدة 8: Template Limits
- الحساب غير الموثق: **250 Template** كحد أقصى
- الحساب الموثق (Verified) مع Display Name معتمد: **6,000 Template** كحد أقصى
- يمكن إنشاء **100 Template في الساعة** كحد أقصى
- كل Template بلغة مختلفة بيتحسب Template منفصل

### القاعدة 9: TTL (Time-to-Live)
- لو الرسالة مش قادرة توصل (تليفون مقفول مثلاً)، Meta بتفضل تحاول لفترة الـ TTL
- ممكن تخصص الـ TTL لكل Template عند إنشائه
- لو الـ TTL انتهى والرسالة ما وصلتش — مش هتتحاسب عليها (per-message pricing)

### القاعدة 10: Delivery Sequence
- **ترتيب وصول الرسائل مش مضمون** يطابق ترتيب الإرسال من الـ API
- لو محتاج ترتيب — لازم تستنى `delivered` status webhook قبل ما تبعت الرسالة اللي بعدها
- ده مش مهم في البرودكاست لأن كل عميل بيستقبل رسالة واحدة بس

---

## 📁 الملفات المطلوبة

```
ملفات جديدة:
├── src/app/dashboard/whatsapp-broadcast/page.tsx      — الصفحة الرئيسية
├── src/lib/broadcast-service.ts                        — خدمة إدارة الحملات
├── src/app/api/whatsapp/broadcast/route.ts            — API route لتنفيذ الإرسال
├── src/app/api/whatsapp/templates/route.ts            — API route لجلب الـ Templates المعتمدة من Meta

ملفات تعديل:
├── src/lib/types.ts                                    — إضافة Broadcast interfaces
├── src/lib/whatsapp-api.ts                             — إضافة quality_score في WhatsAppTemplate interface
├── src/app/api/whatsapp/webhook/route.ts              — إضافة Opt-out detection
├── firestore.rules                                     — إضافة broadcasts + optouts collections
├── firestore.indexes.json                              — إضافة indexes جديدة
├── src/components/dashboard/sidebar.tsx                — إضافة "حملات واتساب" في الـ Sidebar
```

---

## 🗄️ Firestore Schema

### Collection: `broadcasts`

| الحقل | النوع | الوصف |
|-------|-------|-------|
| id | string | Document ID |
| name | string | اسم الحملة (يكتبه الـ Admin) |
| templateName | string | اسم الـ Template المعتمد من Meta |
| templateLanguage | string | كود اللغة (مثلاً "ar") |
| templateComponents | any[] | المكونات والمتغيرات |
| targetAudience.type | string | نوع الجمهور: 'all_clients' / 'recent_3months' / 'vip_only' / 'ats_only' / 'custom' |
| targetAudience.customFilter | object | فلتر مخصص (اختياري): minSpent, maxSpent, services[], dateRange |
| stats.totalRecipients | number | العدد الكلي |
| stats.sent | number | اتبعتلهم |
| stats.delivered | number | وصلهم |
| stats.read | number | قرأوا |
| stats.replied | number | ردوا |
| stats.failed | number | فشلوا |
| stats.optedOut | number | طلبوا إلغاء |
| stats.blocked | number | عملوا Block |
| estimatedCost | number | التكلفة المتوقعة بالجنيه |
| actualCost | number | التكلفة الفعلية |
| status | string | 'draft' / 'sending' / 'paused' / 'completed' / 'failed' |
| batchSize | number | حجم كل دفعة (default: 20) |
| batchDelaySeconds | number | الانتظار بين كل دفعة (default: 5) |
| currentBatch | number | رقم الدفعة الحالية |
| pauseReason | string | سبب التوقف (لو اتوقفت) |
| createdBy | string | user ID |
| createdAt | Timestamp | — |
| startedAt | Timestamp | وقت بدء الإرسال |
| completedAt | Timestamp | وقت الانتهاء |

### Collection: `broadcast_recipients` (sub-collection تحت كل broadcast)

| الحقل | النوع | الوصف |
|-------|-------|-------|
| id | string | Document ID |
| clientId | string | ربط بـ clients collection |
| clientName | string | اسم العميل |
| clientPhone | string | الرقم بصيغة دولية |
| status | string | 'pending' / 'sent' / 'delivered' / 'read' / 'replied' / 'failed' |
| messageId | string | wamid من Meta |
| sentAt | Timestamp | — |
| deliveredAt | Timestamp | — |
| readAt | Timestamp | — |
| errorCode | number | — |
| errorMessage | string | — |

### Collection: `broadcast_optouts`

| الحقل | النوع | الوصف |
|-------|-------|-------|
| id | string | = رقم التليفون (بدون +) |
| phone | string | الرقم |
| clientName | string | الاسم |
| optedOutAt | Timestamp | وقت الإلغاء |
| source | string | 'reply' / 'manual' — إلغاء من رد العميل أو يدوي |

---

## 📄 الصفحة الرئيسية (whatsapp-broadcast/page.tsx)

### صلاحيات:
- **Admin فقط** يقدر ينشئ ويرسل حملات
- **team_leader + moderator_manager** يقدروا يشوفوا الإحصائيات فقط (read-only)

### هيكل الصفحة:

**القسم 1 — إحصائيات عامة (4 Cards في الأعلى):**

| Card | القيمة | المصدر |
|------|--------|--------|
| إجمالي الحملات | عدد | broadcasts collection |
| إجمالي الرسائل المرسلة | عدد | مجموع stats.sent من كل الحملات |
| متوسط نسبة القراءة | % | مجموع stats.read ÷ مجموع stats.delivered × 100 |
| إجمالي التكلفة | جنيه | مجموع actualCost |

**القسم 2 — زر إنشاء حملة جديدة:**

زر كبير واضح: **"➕ إنشاء حملة جديدة"** — يفتح Wizard (خطوات متتالية)

**القسم 3 — جدول الحملات السابقة:**

| العمود | الوصف |
|--------|-------|
| اسم الحملة | name |
| التاريخ | createdAt |
| الجمهور | targetAudience.type (مترجم) |
| المستلمين | stats.totalRecipients |
| اتبعت | stats.sent |
| وصلت | stats.delivered |
| اتقرأت | stats.read |
| ردوا | stats.replied |
| التكلفة | actualCost |
| الحالة | status badge |
| إجراءات | [عرض التفاصيل] |

**الحالات وألوانها:**
- draft = رمادي
- sending = أزرق (spinning)
- paused = أصفر
- completed = أخضر
- failed = أحمر

---

## 🧙 Wizard إنشاء الحملة (4 خطوات)

### الخطوة 1: تسمية الحملة + اختيار الجمهور

**حقل اسم الحملة:** text input — إلزامي

**اختيار الجمهور (Radio buttons):**

| الخيار | الوصف | الفلتر |
|--------|-------|--------|
| كل العملاء السابقين | كل عميل عنده تاسك واحد على الأقل مكتمل | clients where completedTasks >= 1 |
| عملاء آخر 3 شهور | عملاء تعاملوا معانا في آخر 90 يوم | clients where lastTaskDate >= 90 days ago |
| عملاء VIP فقط | مستوى Silver فما فوق | clients where tier in ['silver','gold','vip','platinum'] |
| عملاء ATS فقط (Upselling) | اشتروا ATS بس — عشان نعرض عليهم باقة أعلى | بحث في tasks: services.type = 'ats' AND لم يشتروا خدمة تانية |
| فلتر مخصص | يحدد بنفسه | حد أدنى/أقصى للمبلغ + الخدمات + الفترة |

**بعد الاختيار — يظهر:**
```
👥 العدد المتوقع: 127 عميل
💰 التكلفة المتوقعة: ~108 جنيه (127 × 0.85)
⚠️ بعد استبعاد: X عميل طلبوا إلغاء الاشتراك
```

**الاستبعاد التلقائي:**
1. عملاء في `broadcast_optouts` — طلبوا إلغاء
2. عملاء مفيش عندهم رقم تليفون صالح
3. عملاء اتبعتلهم رسالة Marketing في آخر 14 يوم (عشان متزعجهمش)

### الخطوة 2: اختيار الـ Template

**جلب الـ Templates المعتمدة من Meta API:**

بيستدعي API route: `GET /api/whatsapp/templates`
اللي بيستدعي Meta API:
```
GET https://graph.facebook.com/v22.0/{WABA_ID}/message_templates
  ?fields=id,name,language,status,category,components,quality_score
  &status=APPROVED
  &category=MARKETING
  &limit=100
```

**مهم:** الـ `getMessageTemplates()` موجودة فعلاً في `src/lib/whatsapp-api.ts` — نستخدمها مباشرة مع فلترة إضافية.

**⚠️ تعديل مطلوب:** الفانكشن الحالية **لا تجلب `quality_score`** — الـ query parameters الحالية:
```
?fields=id,name,language,status,category,components&limit=100
```
محتاجين نعدّل الـ API route الجديد (`/api/whatsapp/templates`) يضيف `quality_score` في الاستعلام.
كذلك الـ `WhatsAppTemplate` interface في `whatsapp-api.ts` **ناقصه `quality_score?: { score: string }`** — لازم يتعدّل.

**عرض كل Template كـ Card:**
```
┌─────────────────────────────────────┐
│ 📝 cveeez_returning_client          │
│ اللغة: العربية                       │
│ الفئة: Marketing                    │
│ الجودة: High Quality ✅              │
│                                     │
│ معاينة:                              │
│ "أهلاً {{1}}! 👋                    │
│  عندك رصيد {{2}} جنيه..."          │
│                                     │
│ المتغيرات: {{1}} = اسم, {{2}} = رصيد│
│                         [اختر هذا] │
└─────────────────────────────────────┘
```

**ملاحظة عن صيغ المتغيرات (Parameter Formats):**
Meta بتدعم صيغتين للمتغيرات:
1. **Positional (الافتراضي):** `{{1}}`, `{{2}}`, `{{3}}`
2. **Named (جديد):** `{{first_name}}`, `{{order_number}}` — أوضح وأسهل

النظام لازم يدعم الاتنين حسب الـ Template.

**ملء المتغيرات:**
بعد ما يختار الـ Template — يظهر:
```
كيف نملأ المتغيرات؟

{{1}} — اسم العميل: [أوتوماتيك من بيانات العميل ✅]
{{2}} — الرصيد: [أوتوماتيك من بيانات العميل ✅]
  أو: [قيمة ثابتة لكل العملاء: ____]
```

**لو مفيش Templates معتمدة:**
```
⚠️ لا توجد Templates معتمدة من Meta.
محتاج تنشئ Template أولاً من WhatsApp Manager:
1. افتح business.facebook.com
2. WhatsApp Manager ← Message Templates ← Create Template
3. اختر Category: Marketing
4. اكتب الرسالة بالعربي مع المتغيرات
5. انتظر الموافقة (دقائق لـ 24 ساعة)
6. ارجع هنا واعمل refresh
```

### الخطوة 3: المعاينة والتأكيد

**معاينة الرسالة كما ستظهر للعميل:**
```
┌─────────────────────────────────────┐
│ 📱 معاينة الرسالة                   │
│                                     │
│ ┌─────────────────────────────────┐ │
│ │ أهلاً أحمد! 👋                  │ │
│ │ عامل إيه في شغلك الجديد؟       │ │
│ │ عندك رصيد 250 جنيه على          │ │
│ │ موقعنا جاهز للاستخدام.          │ │
│ │ دلوقتي عندنا باقة جديدة...     │ │
│ │                                 │ │
│ │ ⬜ رد بكلمة 'إلغاء' لإلغاء     │ │
│ │    الاشتراك                     │ │
│ └─────────────────────────────────┘ │
│                                     │
│ (المعاينة ببيانات أول عميل في القائمة) │
└─────────────────────────────────────┘
```

**ملخص قبل الإرسال:**
```
📊 ملخص الحملة:
━━━━━━━━━━━━━━━━━━━━
الاسم: حملة عودة العملاء — مارس 2026
الجمهور: عملاء آخر 3 شهور
العدد: 127 عميل (بعد الاستبعاد)
الـ Template: cveeez_returning_client
التكلفة المتوقعة: ~108 جنيه

⚙️ إعدادات الإرسال:
حجم الدفعة: 20 رسالة
الانتظار بين الدفعات: 5 ثواني
إيقاف تلقائي لو Block > 5%
━━━━━━━━━━━━━━━━━━━━

[✅ تأكيد وإرسال الآن]
[📅 جدولة لوقت لاحق]
[❌ إلغاء]
```

### الخطوة 4: التنفيذ (بعد الضغط على "تأكيد")

**بعد الإرسال — الصفحة تتحول لعرض التقدم:**
```
┌─────────────────────────────────────────┐
│ 🚀 جاري الإرسال...                      │
│                                         │
│ ████████████████░░░░░░░░░░ 60/127 (47%) │
│                                         │
│ ✅ اتبعت: 58  |  📬 وصلت: 45           │
│ 👁️ اتقرأت: 12  |  ❌ فشلت: 2            │
│ 🚫 Block: 0 (0%)                        │
│                                         │
│ الدفعة الحالية: 3 من 7                   │
│ الوقت المتوقع للانتهاء: ~2 دقيقة        │
│                                         │
│ [⏸️ إيقاف مؤقت]  [⏹️ إلغاء الحملة]      │
└─────────────────────────────────────────┘
```

**تحديث تلقائي (Real-time):**
الصفحة بتتحدث أوتوماتيك (onSnapshot) مع كل رسالة تتبعت.

---

## 🔧 API Route: تنفيذ الإرسال

### `POST /api/whatsapp/broadcast`

**Body:** `{ broadcastId: string }`

**المنطق بالتفصيل:**

```
1. جلب الـ Broadcast document من Firestore
2. تحقق: status === 'draft' (مش هنبعت حملة already sent)
3. حدّث status = 'sending'

4. جلب قائمة العملاء:
   - حسب targetAudience.type → query الـ clients collection
   - استبعد: broadcast_optouts
   - استبعد: عملاء اتبعتلهم في آخر 14 يوم
   - استبعد: عملاء مفيش عندهم phone

5. حفظ القائمة في broadcast_recipients sub-collection
6. حدّث stats.totalRecipients

7. إرسال بالدفعات (Batching):
   ┌─────────────────────────────────────┐
   │ Batch Loop:                         │
   │                                     │
   │ for (batch of recipients, size=20): │
   │   for (recipient in batch):         │
   │     → sendTemplateMessage()         │
   │     → حدّث recipient status        │
   │     → حدّث broadcast stats         │
   │                                     │
   │   → انتظر 5 ثواني                  │
   │                                     │
   │   → تحقق من Block Rate:            │
   │     لو blocked/sent > 5%           │
   │     → وقّف الحملة                   │
   │     → status = 'paused'            │
   │     → pauseReason = 'high_block'   │
   │     → return                        │
   │                                     │
   │   → تحقق: هل status تغير لـ       │
   │     'paused' (Admin وقفها يدوي)    │
   │     → لو أيوه: return              │
   └─────────────────────────────────────┘

8. بعد الانتهاء:
   → status = 'completed'
   → completedAt = now
   → احسب actualCost = sent × 0.85 (تقريبي)
```

**Error Handling لكل رسالة:**
```
لو Meta API رجع error:
- Error 131026 (Message undeliverable) → recipient.status = 'failed'
  ↳ أسباب محتملة: رقم غلط، العميل عمل Block، أو Per-User Marketing Limit
- Error 131047 (Re-engagement required) → recipient.status = 'failed'
  ↳ العميل محتاج يبعتلك الأول (ما كنش فيه customer service window)
- Error 131049 (Spam rate limit hit) → recipient.status = 'failed'
  ↳ الحساب وصل لحد الـ spam، لازم تبطّأ الإرسال
- Error 131051 (Template paused/disabled) → وقّف الحملة كلها
  ↳ Meta وقّفت الـ Template بسبب جودة منخفضة → مش هينفع تكمل
- Error 131056 (Pair rate limit) → أعد المحاولة بعد فترة
  ↳ بتبعت رسايل كتير لنفس الرقم في وقت قصير
- Error 130472 (User's number is part of an experiment) → recipient.status = 'failed'
  ↳ Meta بتختبر على المستخدم ده وبتمنع رسائل Marketing
- Error 368 (Temporarily blocked for policies) → وقّف الحملة كلها
  ↳ الحساب متوقف مؤقتاً بسبب مخالفة
- أي error تاني → log + recipient.status = 'failed'

مهم: مش كل failed = مشكلة.
131047 طبيعي لعملاء قدام.
131026 مع Per-User Limits = العميل استقبل رسائل Marketing كتير من بيزنسات تانية.
```

**تتبع التكلفة الفعلية من Webhooks:**
```
Meta بتبعت pricing info في status webhooks:

"pricing": {
  "billable": true,
  "pricing_model": "PMP",     // Per-Message Pricing
  "type": "regular",           // أو "free_customer_service" لو مجاني
  "category": "marketing"      // الفئة اللي اتحاسبت عليها
}

بنستخدم ده لحساب التكلفة الفعلية بدل التقدير.
لو billable = false → الرسالة مجانية (مثلاً داخل Free Entry Point Window).
```

### `GET /api/whatsapp/templates`

**جلب Templates المعتمدة من Meta:**
```
GET https://graph.facebook.com/v22.0/{WHATSAPP_BUSINESS_ACCOUNT_ID}/message_templates
  ?fields=id,name,language,status,category,components,quality_score
  &status=APPROVED
  &limit=100
Headers: Authorization: Bearer {ACCESS_TOKEN}

ارجع: قائمة الـ Templates مع: الاسم، اللغة، المكونات، المتغيرات، الجودة

فلترة في الكود (مش في الـ API):
- فلتر category === 'MARKETING' (الواجهة تعرض Marketing بس)
- فلتر quality_score: اعرض تحذير لو الجودة منخفضة
- Templates بحالة Paused أو Disabled مش هتظهر (لأن status !== APPROVED)
```

**ملاحظة:** الفانكشن `getMessageTemplates()` موجودة في `src/lib/whatsapp-api.ts` وبترجع كل الـ Templates.
الـ API route بيعمل فلترة إضافية حسب الحاجة.

---

## 🔄 نظام إلغاء الاشتراك (Opt-out)

### في الـ Webhook (تعديل على الكود الموجود):

**لما عميل يرد على رسالة Broadcast:**

```
الكلمات المفتاحية للإلغاء (بالعربي والإنجليزي):
- "إلغاء" أو "الغاء" أو "ألغاء"
- "وقف" أو "أوقف"
- "stop" أو "STOP"
- "unsubscribe"
- "لا" أو "مش عايز"

لما يتم الكشف عن كلمة إلغاء:
1. أنشئ document في broadcast_optouts بـ id = رقم العميل
2. رد على العميل أوتوماتيك:
   "تم إلغاء اشتراكك بنجاح ✅
   لن تصلك رسائل ترويجية بعد الآن.
   لو حبيت ترجع — بعتلنا رسالة في أي وقت."
3. حدّث stats.optedOut في الحملة المرتبطة
```

---

## 📊 صفحة تفاصيل الحملة

لما الـ Admin يضغط "عرض التفاصيل" على أي حملة:

**القسم 1 — ملخص الحملة (Cards):**
```
📤 اتبعت: 127 | 📬 وصلت: 119 (94%) | 👁️ اتقرأت: 87 (73%)
💬 ردوا: 23 (19%) | 🚫 إلغاء: 2 | ❌ فشلت: 8 | 💰 التكلفة: 108 ج
```

**القسم 2 — Funnel Chart:**
```
اتبعت (127) → وصلت (119) → اتقرأت (87) → ردوا (23)
  100%           94%           73%          19%
```

**القسم 3 — جدول المستلمين:**
كل مستلم: الاسم، الرقم، الحالة (badge ملون)، الوقت

**القسم 4 — الردود:**
لو العميل رد — عرض رد العميل + زر "فتح المحادثة" يوديه للـ Inbox (لو موجود) أو wa.me/{رقم}

---

## 🔒 Firestore Rules

```
// أضف:

match /broadcasts/{broadcastId} {
  // isTeamLeader() في الكود الحالي بتشمل: team_leader, designer_manager, moderator_manager
  allow read: if isAdmin() || isTeamLeader();
  allow create, update: if isAdmin();
  allow delete: if isAdmin();
  
  match /broadcast_recipients/{recipientId} {
    allow read: if isAdmin();
    allow write: if false; // Server-side only (API route بيكتب عبر Admin SDK)
  }
}

match /broadcast_optouts/{optoutId} {
  allow read: if isAdmin() || isModerator() || isTeamLeader();
  allow create: if false; // Server-side only (Webhook بيكتب عبر Admin SDK)
  allow update: if false; // Server-side only
  allow delete: if isAdmin(); // Admin يقدر يشيل عميل من الـ Optout يدوي
}
```

**ملاحظة مهمة عن الأمان:**
- الـ `broadcast_optouts` مش محتاجة `allow create: if true` — الـ Webhook بيشتغل Server-side بالـ Admin SDK
- الـ `broadcast_recipients` كمان بيتكتبوا من الـ API route (Server-side) مش من الكلاينت
- فقط الأدمن يقدر يشوف المستلمين (لحماية بيانات العملاء)

---

## 📇 Firestore Indexes

```json
// أضف في firestore.indexes.json:

{
  "collectionGroup": "broadcasts",
  "fields": [
    { "fieldPath": "status", "order": "ASCENDING" },
    { "fieldPath": "createdAt", "order": "DESCENDING" }
  ]
},
{
  "collectionGroup": "broadcast_recipients",
  "fields": [
    { "fieldPath": "status", "order": "ASCENDING" },
    { "fieldPath": "sentAt", "order": "DESCENDING" }
  ]
}
```

---

## 📍 مكان الصفحة في الـ Sidebar

```
القائمة الرئيسية
├── لوحة التحكم
├── إنشاء مهمة
├── المهام
├── مهامي
└── كاتب CV AI

المتابعة والإدارة          ← هنا
├── متابعة العملاء
├── 📢 حملات واتساب         ← جديدة (id: whatsapp-broadcast)
├── التقارير
├── أداء المصممين
├── متتبع الرفض
├── العملاء
├── قوالب الرسائل
├── واتساب
└── تحليلات واتساب

المالية (collapsible, مغلق بالافتراضي)
├── الحسابات والرواتب
├── التحقق من المدفوعات
└── الفواتير

الإعدادات (admin فقط)
├── المستخدمين
├── الحملات الإعلانية        ← campaigns (موجودة — أيقونة Megaphone)
└── الإعدادات
```

**ملاحظة:** ترتيب الأقسام في الكود الفعلي (`sidebar.tsx`): main → management → financial → settings.
أيقونة `Megaphone` **مستوردة بالفعل** في `sidebar.tsx` (مستخدمة في `campaigns`).
أضف العنصر الجديد بعد "متابعة العملاء" (follow-up) وقبل "التقارير" (reports).

---

## 🧪 حالات الاختبار (عشان تتأكد إن كل حاجة شغالة)

1. **إنشاء حملة بدون Templates** — لازم يظهر رسالة تحذير واضحة
2. **إنشاء حملة لـ 0 عملاء** (كلهم في Optout) — لازم يمنع الإرسال
3. **إرسال لعميل واحد** — تأكد إن الرسالة وصلت + الإحصائيات صح
4. **إرسال لـ 20 عميل** — تأكد إن الـ Batching شغال
5. **عميل يرد "إلغاء"** — تأكد إنه اتضاف في Optouts + الرد الأوتوماتيك وصل
6. **إيقاف يدوي** — تأكد إن الحملة بتوقف والرسائل المتبقية متتبعتش
7. **Block Rate > 5%** — تأكد إن الحملة بتوقف أوتوماتيك

---

## 📱 Mobile Responsive

- الـ Wizard يكون full-width على الموبايل
- الجداول تتحول لـ Card layout على الموبايل
- معاينة الرسالة تكون نفس الحجم تقريباً

---

## ⏰ الجدولة (اختياري — لو فيه وقت)

لو الـ Admin اختار "جدولة لوقت لاحق":
- Date + Time picker
- status = 'scheduled'
- Cloud Function (أو cron job) يتحقق كل 5 دقائق لو فيه حملة مجدولة وصل وقتها
- لو الوقت جه → ينفذ الإرسال أوتوماتيك

**لو الجدولة صعبة في الوقت الحالي — ممكن نسيبها ونعملها لاحقاً. الإرسال الفوري أهم.**

---

## ملخص الملفات

| الملف | النوع | أسطر تقريبي |
|-------|-------|-------------|
| whatsapp-broadcast/page.tsx | جديد | ~800 |
| broadcast-service.ts | جديد | ~300 |
| api/whatsapp/broadcast/route.ts | جديد | ~250 |
| api/whatsapp/templates/route.ts | جديد | ~80 |
| types.ts | تعديل | +60 |
| whatsapp-api.ts | تعديل | +3 (quality_score) |
| webhook/route.ts | تعديل | +40 (opt-out) |
| firestore.rules | تعديل | +20 |
| sidebar.tsx | تعديل | +5 |
| **الإجمالي** | | **~1,555** |

---

## ترتيب التنفيذ داخل الميزة

```
1. Types (Broadcast interfaces) → types.ts
2. Firestore Rules + Indexes → firestore.rules + indexes
3. Templates API → api/whatsapp/templates/route.ts
4. Broadcast Service → broadcast-service.ts
5. Broadcast API Route → api/whatsapp/broadcast/route.ts
6. الصفحة (الـ UI) → whatsapp-broadcast/page.tsx
7. Opt-out في Webhook → webhook/route.ts
8. Sidebar → sidebar.tsx
9. npm run build + اختبار
```

**ابدأ بـ Types ثم كمّل بالترتيب. بعد كل خطوة اعرض عليّ النتيجة.**

---

## 📊 معلومات إضافية من توثيق Meta الرسمي (محدّث مارس 2026)

### 1. نموذج التسعير الحالي — Per-Message Pricing (يوليو 2025+)
- **الفواتير بالرسالة مش بالمحادثة** — القديم (Conversation-based) اتلغى
- بتتحاسب **فقط على الرسائل اللي وصلت (delivered)** — لو الرسالة ما وصلتش (failed) = مجاني
- الأسعار بتختلف حسب: **الفئة (Marketing/Utility/Auth)** × **البلد** × **Volume Tier**
- مصر (Country code +20) ليها أسعار مستقلة مش ضمن "Other"
- **تاريخ تحديثات أسعار مصر:**
  - يناير 2026: Marketing rate اتخفض
  - أكتوبر 2025: Utility + Authentication rates اتخفضوا
  - أبريل 2025: Authentication-international rate اتخفض

### 2. Volume Tiers — خصومات حسب حجم الاستخدام
- **لـ Utility و Authentication فقط** (مش Marketing)
- كل ما بتبعت رسائل أكتر في الشهر = بتنزلك في tier أقل سعراً
- الـ Tiers بتتحسب على مستوى الـ Business Portfolio × السوق × الفئة
- الـ Tiers بترجع تبدأ من الأول أول كل شهر
- Meta بتبعت **Webhook** نوع `VOLUME_BASED_PRICING_TIER_UPDATE` لما توصل tier جديد

### 3. Per-User Marketing Limits — حدود لكل مستخدم
- **Meta بتحدد عدد رسائل Marketing** اللي أي مستخدم WhatsApp يقدر يستقبلها من **كل البيزنسات مجتمعة**
- لو مستخدم وصل للحد بتاعه — رسالتك مش هتوصله (Error 131026)
- **مفيش حاجة تقدر تعملها** غير إنك تحاول تاني في يوم تاني
- ده بيأثر على نسبة الـ Delivery — يعني مش 100% من الرسائل هتوصل حتى لو كل حاجة صح

### 4. Template Pacing — نظام Meta التلقائي
- Meta بتطبق Pacing تلقائي على **Templates جديدة أو معدلة**
- أول مرة تستخدم Template جديد: Meta بتبعت لمجموعة صغيرة وتراقب ردود الفعل
- لو ردود الفعل إيجابية → بتفتح الإرسال لباقي المستلمين
- لو ردود الفعل سلبية (Block/Report) → Meta ممكن **توقف أو تعطّل الـ Template**
- **الدرس:** استخدم Template مجرب وجودته عالية — مش template جديد لأول مرة على حملة كبيرة

### 5. Max-Price Feature (جديد 2026)
- Meta أضافت خيار **max-price** في Marketing Messages API
- تقدر تحدد **أقصى سعر** للرسالة الواحدة — Meta هتشارجك المبلغ ده أو أقل
- مفيد لو عايز تتحكم في الميزانية — بس ده في الـ Marketing Messages API مش Cloud API العادي

### 6. تحقق من Messaging Tier قبل الإرسال
```
// في الـ Broadcast API — تحقق من الـ Tier الحالي
GET https://graph.facebook.com/v22.0/{PHONE_NUMBER_ID}
  ?fields=whatsapp_business_manager_messaging_limit
  
Response example:
{
  "whatsapp_business_manager_messaging_limit": "TIER_2K",
  "id": "1045980535265356"
}

// القيم المحتملة:
// TIER_250 — 250 عميل/24 ساعة (حساب جديد)
// TIER_1K — 1,000 عميل/24 ساعة
// TIER_2K — 2,000 عميل/24 ساعة (بعد Verification)
// TIER_10K — 10,000 عميل/24 ساعة
// TIER_100K — 100,000 عميل/24 ساعة
// TIER_UNLIMITED — بدون حدود

// لازم نتحقق قبل الإرسال:
// لو totalRecipients > messaging_limit → اعرض تحذير
```

### 7. Firestore Schema Update — حقل pricing في broadcast_recipients
```
// إضافة في broadcast_recipients لتتبع التكلفة الفعلية:
| الحقل | النوع | الوصف |
|-------|-------|-------|
| pricing.billable | boolean | هل الرسالة اتحاسبت |
| pricing.category | string | الفئة (marketing/utility) |
| pricing.model | string | PMP (Per-Message Pricing) |
```

### 8. Webhook Enhancements للـ Broadcast
```
// في الـ Webhook (route.ts) — لما نستقبل status update:
// 1. لو الرسالة fiها wamid مرتبط بحملة broadcast:
//    → حدّث broadcast_recipients/{recipientId}
//    → حدّث broadcast stats
// 2. لو status = 'delivered' و pricing.billable = true:
//    → احسب التكلفة الفعلية
// 3. لو status = 'failed':
//    → سجّل الـ error code
//    → لو 131051 (template paused) → وقّف الحملة
```

### 9. تأثير الـ Automatic Scaling على الحملات
```
شروط الصعود لـ Tier أعلى:
1. جودة رسائل عالية في آخر 7 أيام
2. استخدام 50% على الأقل من الـ Limit الحالي

يعني: لو عندك Tier 2,000 و بعت 1,000+ رسالة جودة عالية
→ Meta هتصعّدك لـ 10,000 خلال 6 ساعات

الدرس: ابدأ بحملات صغيرة (مثلاً 100-200 عميل) بجودة عالية
→ Meta هتزوّد الـ Limit تلقائياً
→ بعدها تقدر ترسل لأعداد أكبر
```
