# خطة إضافة خط واتساب ثاني (خط مبيعات PromptMaster)

> **ملف تخطيط فقط — لا يتم التنفيذ إلا بعد الموافقة**
> تاريخ الإنشاء: 5 أبريل 2026
> آخر تحديث: 18 يوليو 2026
> ✅ **تم التحقق من المعلومات من مصادر Meta الرسمية + Anthropic الرسمية**

---

## 🎯 المنتج: PromptMaster (prompt-mr.com)

كتاب تفاعلي عربي لتعلم احتراف الذكاء الاصطناعي — 10 فصول، 188+ صفحة، 45 تمرين، نظام gamification كامل.

### الباقات والأسعار

| الباقة | السعر | المميزات الرئيسية |
|--------|-------|-------------------|
| **المجانية** | 0 ج.م | أول فصلين + المهام اليومية + Streak + لوحة المتصدرين |
| **الأساسية** | 299 ج.م/سنة | الكتاب كامل (188+ صفحة) + التمارين + النقاط والإنجازات (60+) + Streak + مهام يومية + ملاحظات وتظليل + إشارات مرجعية + وصول سنة |
| **المتقدمة** ⭐ | 499 ج.م/سنة | كل الأساسية + 55+ قالب جاهز + شهادة إتمام معتمدة + QR + أدوات AI (مولد + محلل البرومبت) + تحديثات مجانية مدى الحياة |
| **VIP** | 999 ج.م/سنة | كل المتقدمة + مقارن الردود AI (حصري) + استشارة خاصة 30 دقيقة + دعم أولوية عبر WhatsApp + وصول مبكر للمحتوى الجديد |

### البرومو كود
- **الكود:** `AI56` (مرتبط بإحصائية الـ 56% PwC salary premium)
- **الخصم:** 90%
- **السعر بعد الخصم:** 5 ج.م بس
- **طريقة الدفع:** فودافون كاش أو أي محفظة إلكترونية (عبر Kashier Payment Solutions)

### الأسئلة الشائعة (للـ AI)
| السؤال | الإجابة |
|--------|---------|
| محتاج خبرة برمجية؟ | لا، مصمم للمبتدئين تماماً |
| هياخد وقت قد إيه؟ | 4 ساعات فقط — يومين لو ركزت، أو أسبوع بنص ساعة يومياً |
| إيه اللي هاخده؟ | 10 فصول، 176+ صفحة تفاعلية، 45 تمرين، 55+ قالب، gamification، شهادة |
| ممكن أسترد فلوسي؟ | ضمان استرداد 30 يوم بدون أي شروط |
| الفرق بينكم وبين Udemy؟ | عربي 100% بأسلوب مصري + تمارين تفاعلية + gamification + أرخص |
| المحتوى بيتحدث؟ | أيوا، فيه فصول عن وكلاء AI و RAG (مواضيع حديثة جداً) |
| إزاي أدفع؟ | فودافون كاش أو أي محفظة إلكترونية عبر Kashier |
| مش في مصر، أقدر أشترك؟ | الموقع مفتوح لأي حد، الدفع الإلكتروني متاح |
| إيه هو إطار GOLDS؟ | إطار احترافي لكتابة أوامر AI دقيقة من أول مرة |
| هل فيه شهادة؟ | شهادة إتمام معتمدة برقم فريد + QR + رابط LinkedIn — المتقدمة وVIP |
| الكتاب بس عن ChatGPT؟ | لا، ChatGPT + Claude + Midjourney + RAG + وكلاء AI + تقنيات متقدمة |
| أقدر أجرب قبل ما أدفع؟ | أول فصلين مجانيين بالكامل بدون حساب |

### الجمهور المستهدف
أصحاب مشاريع، صناع محتوى، مطورين ومصممين، رواد أعمال، مسوقين رقميين، طلاب جامعيين.

---

## ✅ نتائج البحث والتحقق من الإنترنت (مصادر رسمية)

> تم التحقق من كل النقاط التالية من **مصادر Meta الرسمية** + **Anthropic الرسمية** في 18 يوليو 2026

### 1. هل الـ Webhook بيبعت `phone_number_id` في كل رسالة؟ ✅ **مؤكد**

**المصدر:** [Meta Webhooks Components Reference](https://developers.facebook.com/docs/whatsapp/cloud-api/webhooks/components)

كل webhook payload (سواء رسالة واردة أو حالة رسالة صادرة) بيحتوي على:
```json
"metadata": {
  "display_phone_number": "15550783881",
  "phone_number_id": "106540352242922"
}
```
يعني نقدر **نحدد بدقة** أي رقم استقبل الرسالة ونعمل routing صحيح.

### 2. هل ممكن أضيف أكتر من رقم في نفس الـ WABA؟ ✅ **مؤكد**

**المصدر:** [Meta Business Phone Numbers](https://developers.facebook.com/docs/whatsapp/business-management-api/manage-phone-numbers/)

- البزنس بورتفوليو الجديد محدود بـ **2 أرقام** في البداية
- بعد **التحقق من الحساب** أو الوصول لـ **2000 محادثة** → الحد بيزيد لـ **20 رقم**
- يعني تقدر تضيف الرقم الثاني بدون مشاكل ✅
- Meta بتبعت webhook `business_capability_update` لما الحد يزيد

### 3. هل نفس الـ Webhook بيستقبل رسائل كل الأرقام؟ ✅ **مؤكد**

**المصدر:** [Meta Webhooks Overview](https://developers.facebook.com/docs/whatsapp/cloud-api/webhooks)

- الـ Webhooks مشتركة (subscribed) على **مستوى الـ App** مش مستوى الرقم
- لو الرقمين في **نفس الـ Meta App** → نفس الـ Webhook URL بيستقبل كل الرسائل تلقائياً
- Meta بتوفر **Webhook Overrides** لو عايز تحول WABA معين أو رقم معين لـ endpoint مختلف (مش محتاجينها في حالتنا)

### 4. قواعد ملكية الـ WABA ✅ **مؤكد**

**المصدر:** [WhatsApp Business Accounts](https://developers.facebook.com/docs/whatsapp/overview/business-accounts/)

| القاعدة | التفاصيل |
|---------|----------|
| **WABA بيتبع Business Manager واحد بس** | "A WABA must belong to only one Business Manager. You cannot have two or more Business Managers owning one WABA." |
| **ممكن يتشارك مع Partners** | "You can share a WABA with up to **two partners**" عبر Meta Business Suite → Settings → Partners → Assign Assets |
| **حد الـ WABAs** | Max 20 WABAs لكل Meta Business Account |
| **الـ Templates بالـ WABA** | Max 250 template لكل WABA (مشتركة بين كل الأرقام في الـ WABA) |
| **WABA مش بيتنقل بين Businesses** | "You cannot migrate a WABA from one business to another" |
| **الأرقام ممكن تتنقل** | "You can migrate phone numbers from one WABA to another" |

### 5. لو الرقم الثاني تبع Business Portfolio مختلف؟ ✅ **موضح**

بناءً على البحث، فيه **3 طرق** مرتبة من الأسهل للأصعب:

#### الطريقة A: إضافة الرقم في نفس الـ WABA الحالي (الأسهل ✅)
- تضيف الرقم الجديد في **نفس الـ WABA** اللي فيه الرقم الأول
- ربط الرقم بصفحة فيسبوك PromptMaster **خطوة منفصلة** عن الـ WABA
- التحقق من الرقم بيتم عبر **SMS أو مكالمة** — مش عبر صفحة الفيسبوك
- **النتيجة:** نفس الـ Webhook، نفس الـ Token، نفس كل حاجة

#### الطريقة B: WABA جديد في نفس الـ Meta App
- لو محتاج WABA منفصل (مثلاً Templates مختلفة)
- تنشئ WABA جديد من WhatsApp Manager وتضيف الرقم فيه
- لو الـ WABA في نفس الـ Meta App → **نفس الـ Webhook** برضو ✅
- بس ممكن تحتاج token مختلف حسب الصلاحيات

#### الطريقة C: Meta App مختلف (مش مستحسن ❌)
- أعقد حل — webhook و token منفصلين
- تجنبها لو ممكن

**⭐ التوصية النهائية:** **الطريقة A** هي الأفضل — ضيف الرقم في الـ WABA الحالي. البزنس بورتفوليو المختلف مش مشكلة لأن التحقق من الرقم بالـ SMS مش بصفحة الفيسبوك.

### 6. أسعار Claude API ✅ **مؤكدة**

**المصدر:** [Anthropic Models Overview](https://platform.claude.com/docs/en/docs/about-claude/models)

| الموديل | API ID | Input | Output | Context | Max Output |
|---------|--------|-------|--------|---------|------------|
| **Claude Haiku 4.5** | `claude-haiku-4-5-20251001` (alias: `claude-haiku-4-5`) | **$1/MTok** | **$5/MTok** | 200K tokens | 64K tokens |
| **Claude Sonnet 4.6** | `claude-sonnet-4-6` | $3/MTok | $15/MTok | 1M tokens | 64K tokens |
| **Claude Opus 4.6** | `claude-opus-4-6` | $5/MTok | $25/MTok | 1M tokens | 128K tokens |

- كل الموديلات تدعم **Extended Thinking** (Haiku كمان!)
- Haiku 4.5 هو **الأسرع** بين كل الموديلات مع ذكاء قريب من Frontier
- **التوصية مؤكدة:** `claude-haiku-4-5` هو الأنسب لمبيعات PromptMaster (سريع + رخيص + ذكي كفاية)

### 7. تعليمات الأمان من Meta ✅ **مؤكدة**

- الـ Webhook validation بيتم عبر **HMAC SHA256** باستخدام `META_APP_SECRET`
- لو الرقمين في نفس الـ App → **نفس الـ App Secret** للتحقق
- الـ Tokens محتاجة صلاحيات: `whatsapp_business_messaging` + `whatsapp_business_management`
- ممكن تستخدم **Mutual TLS (mTLS)** لأمان إضافي (اختياري)

### 8. ملخص: النهج المقترح صحيح تقنياً ✅

| النقطة | الحالة |
|--------|--------|
| Channel-Based Architecture مع `phone_number_id` routing | ✅ مدعوم رسمياً من Meta |
| نفس الـ Webhook لأكتر من رقم | ✅ السلوك الافتراضي |
| إضافة رقم في نفس الـ WABA رغم Business Portfolio مختلف | ✅ ممكن — التحقق بـ SMS |
| Claude Haiku 4.5 بـ $1/MTok input | ✅ السعر الرسمي المؤكد |
| نفس الـ System User Token للرقمين | ✅ لو في نفس الـ App |
| Templates مشتركة لو نفس الـ WABA | ✅ مؤكد (max 250/WABA) |
| حد 2 أرقام للبزنس الجديد | ✅ مؤكد — يكفي لحالتنا |

---

## 📋 ملخص المتطلبات

| # | المتطلب | الوصف |
|---|---------|-------|
| 1 | رقم واتساب ثاني | مرتبط بصفحة فيسبوك PromptMaster (صفحة مختلفة) |
| 2 | ألوان مختلفة | فقاعات الرسائل بلون مختلف عن الخط الأول |
| 3 | تعليمات AI مختلفة | تعليمات خاصة ببيع PromptMaster + إجابة الأسئلة + إقناع |
| 4 | صفحة بيع جديدة | صفحة مبيعات (مين اشترى + بكام + أي باقة + طريقة الدفع) |
| 5 | Claude API (Haiku 4.5) | استخدام Anthropic Claude — أسرع وأذكى في البيع |
| 6 | عدم تعديل النظام الحالي | إضافة بجانب النظام الموجود |
| 7 | إعادة استخدام المميزات | Template picker, voice recorder, quick replies, etc. |
| 8 | نفس الفريق | نفس المودريتورز يوصلوا للخطين |

---

## 🏗️ تحليل النظام الحالي

### كيف يعمل النظام الحالي (رقم واحد)
```
env vars:
  WHATSAPP_PHONE_NUMBER_ID = "1045980535265356"
  WHATSAPP_ACCESS_TOKEN = "..."
  WHATSAPP_BUSINESS_ACCOUNT_ID = "3872433536385131"

webhook → POST /api/whatsapp/webhook
  ↓ يستقبل رسالة من Meta
  ↓ يحفظ في whatsapp_messages + whatsapp_conversations
  ↓ يطلق AI (Genkit) لاقتراح رد

send → POST /api/whatsapp/send
  ↓ يرسل عبر getPhoneNumberId() (env واحد ثابت)

settings → whatsapp_settings/{ai, distribution, follow_up}
  ↓ إعدادات واحدة لكل النظام
```

### المشاكل اللي لازم نحلها
1. **Phone Number ID ثابت** — `getPhoneNumberId()` بيرجع env واحد
2. **Access Token واحد** — ممكن يكون نفسه أو مختلف حسب WABA
3. **Webhook واحد** — لازم يفرق بين الرقم الأول والثاني
4. **Settings واحدة** — لازم تكون settings منفصلة لكل خط
5. **Collections مشتركة** — لازم نفصل أو نضيف `channel` field

---

## 🔑 قرار معماري مهم: إزاي نضيف الرقم الثاني

### الخيار المختار: Channel-Based Architecture ✅

**الفكرة:** إضافة حقل `channel` في كل document بيحدد هل ده من خط CV (الحالي) أو خط المبيعات (الجديد).

**ليه ده الأفضل:**
- مش بيعدل في الكود الحالي (backwards compatible)
- Webhook واحد يستقبل الرقمين (Meta بتبعت `phone_number_id` في كل webhook)
- Collections موحدة مع فلترة بالـ channel
- سهل تضيف رقم ثالث ورابع مستقبلاً

### مخطط Channels
```typescript
type WhatsAppChannel = 'cv' | 'sales';

// Channel config stored in Firestore: whatsapp_channels/{channelId}
interface WhatsAppChannelConfig {
  id: string;                    // 'cv' | 'sales'
  name: string;                  // "خط السيرة الذاتية" | "خط المبيعات"
  phoneNumberId: string;         // Meta Phone Number ID
  businessAccountId: string;     // WABA ID
  accessToken: string;           // Encrypted access token
  bubbleColor: string;           // '#3B82F6' | '#10B981'
  aiProvider: 'genkit' | 'claude';
  aiModel?: string;              // 'claude-sonnet-4-6' | 'claude-haiku-4-5'
  aiInstructions: string;        // System prompt خاص بالقناة
  isActive: boolean;
  createdAt: Timestamp;
}
```

---

## ⚠️ نقاط صراحة مهمة (لازم تعرفها)

### 1. إعداد الرقم الثاني على Meta
**محتاج تعمل الآتي من طرفك على Meta Business Suite:**

| الخطوة | التفاصيل |
|--------|----------|
| أ | إضافة رقم واتساب جديد في نفس الـ Meta App أو Meta App جديدة |
| ب | لو صفحة فيسبوك مختلفة → ممكن تحتاج WABA (WhatsApp Business Account) مختلف |
| ج | لو نفس الـ Meta App → **نفس الـ Webhook URL** هيستقبل رسائل الرقمين ✅ |
| د | لو Meta App مختلف → **Webhook URL مختلف** (هنحتاج route ثاني) |
| هـ | إنشاء System User Token جديد للرقم الثاني |

**نصيحتي:** الأفضل تضيف الرقم الثاني في **نفس الـ Meta App** لأن:
- Webhook واحد يستقبل كل الأرقام
- System User Token واحد ممكن يخدم الرقمين
- أسهل في الإدارة

**لو مضطر تستخدم Meta App مختلف** (بسبب صفحة فيسبوك مختلفة):
- هنعمل Webhook URL ثاني: `/api/whatsapp/webhook-sales`
- هنحتاج Access Token منفصل

### 2. تكلفة Claude API
| الموديل | Input | Output | ملاحظة |
|---------|-------|--------|--------|
| claude-haiku-4-5 | $1/MTok | $5/MTok | ✅ **الأنسب للمبيعات** — سريع ورخيص |
| claude-sonnet-4-6 | $3/MTok | $15/MTok | ذكي جداً لكن أغلى |
| claude-opus-4-6 | $5/MTok | $25/MTok | أذكى موديل لكن مكلف جداً |

**نصيحتي:** ابدأ بـ **claude-haiku-4-5** — سريع جداً ورخيص وكافي للردود على العملاء. لو حسيت محتاج ذكاء أكتر، ارفع لـ sonnet.

### 3. أمان الـ Access Tokens
- **لازم** نحفظ Access Token مشفر في Firestore أو في env vars
- **مينفعش** يبقى ظاهر في الكود أو في الـ client side
- هنستخدم env vars للـ tokens ونضيف mapping في الكود

### 4. تعارض الأرقام
- لو عميل كلم الرقمين → هتبقى **محادثتين مختلفتين** (واحدة cv وواحدة sales)
- ده **سلوك صحيح** لأن كل خط ليه غرض مختلف
- Conversation ID هيبقى: `{phone}_{channel}` بدل `{phone}` بس

---

## 📁 الملفات الجديدة اللي هنعملها

### 1. Environment Variables
```env
# خط المبيعات (الجديد)
SALES_WHATSAPP_PHONE_NUMBER_ID="..."
SALES_WHATSAPP_ACCESS_TOKEN="..."
SALES_WHATSAPP_BUSINESS_ACCOUNT_ID="..."

# Claude API
ANTHROPIC_API_KEY="sk-ant-..."
```

### 2. ملفات جديدة تماماً (إضافة بدون تعديل)

```
src/
├── lib/
│   ├── whatsapp-channels.ts          ← [جديد] Channel config & routing
│   ├── claude-ai-service.ts          ← [جديد] Claude API integration
│   └── sales-service.ts              ← [جديد] Sales/purchases CRUD
│
├── app/
│   ├── api/
│   │   └── whatsapp/
│   │       ├── webhook-sales/        ← [جديد] لو Meta App مختلف
│   │       │   └── route.ts
│   │       └── ai-claude/            ← [جديد] Claude AI endpoint
│   │           └── route.ts
│   │
│   └── dashboard/
│       ├── whatsapp-sales/           ← [جديد] صفحة واتساب المبيعات
│       │   └── page.tsx
│       └── sales/                    ← [جديد] صفحة المبيعات/الشراء
│           └── page.tsx
│
├── components/
│   ├── whatsapp-sales/               ← [جديد] مكونات خاصة بخط المبيعات
│   │   ├── sales-chat-panel.tsx      ← Chat panel بألوان مختلفة
│   │   ├── sales-conversation-list.tsx
│   │   ├── purchase-tracker.tsx      ← تتبع عمليات الشراء
│   │   └── sales-client-info.tsx     ← معلومات عميل المبيعات
│   │
│   └── sales/                        ← [جديد] مكونات صفحة المبيعات
│       ├── sales-table.tsx
│       ├── sales-stats.tsx
│       ├── create-sale-dialog.tsx
│       └── package-selector.tsx
│
├── ai/
│   └── flows/
│       └── sales-ai.ts              ← [جديد] Claude AI flow للمبيعات
```

### 3. ملفات موجودة هنعدل فيها (تعديلات طفيفة فقط)

| الملف | التعديل |
|-------|---------|
| `src/app/api/whatsapp/webhook/route.ts` | إضافة channel detection بناءً على `phone_number_id` |
| `src/app/api/whatsapp/send/route.ts` | إضافة parameter اختياري `channel` لتحديد أي رقم يرسل منه |
| `src/lib/types.ts` | إضافة types جديدة (Sale, Package, WhatsAppChannel) |
| `src/app/dashboard/layout.tsx` | إضافة links جديدة في الـ sidebar |
| `package.json` | إضافة `@anthropic-ai/sdk` dependency |

---

## 🎨 تصميم الألوان

| العنصر | خط CV (الحالي) | خط المبيعات (الجديد) |
|--------|---------------|---------------------|
| فقاعة الرسالة الصادرة | `#3B82F6` (أزرق) | `#10B981` (أخضر) |
| فقاعة الرسالة الواردة | `#E5E7EB` (رمادي) | `#FEF3C7` (أصفر فاتح) |
| Header | أزرق | أخضر |
| Badge/Label | "CV" أزرق | "مبيعات" أخضر |
| Sidebar icon | 💬 | 🛒 |

---

## 🗄️ Firestore Collections الجديدة

### 1. `sales` — عمليات الشراء
```typescript
interface Sale {
  id: string;
  clientName: string;
  clientPhone: string;          // رقم العميل
  conversationId?: string;      // ربط بمحادثة الواتساب
  packageId: string;            // 'basic' | 'advanced' | 'vip'
  packageName: string;          // "الأساسية" | "المتقدمة" | "VIP"
  originalPrice: number;        // السعر الأصلي (299, 499, 999)
  promoCode?: string;           // مثل "AI56"
  discount?: number;            // نسبة الخصم (90%)
  finalAmount: number;          // المبلغ النهائي بعد الخصم
  currency: 'EGP';
  paymentStatus: 'pending' | 'paid' | 'refunded';
  paymentMethod?: 'vodafone_cash' | 'e_wallet' | 'kashier' | 'other';
  subscriptionPeriod: 'yearly';
  expiresAt?: Timestamp;        // تاريخ انتهاء الاشتراك
  notes?: string;
  createdBy: string;            // Moderator ID
  createdByName: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}
```

### 2. `sales_packages` — الباقات المتاحة (مسبقة التعبئة)
```typescript
// الباقات الافتراضية لـ PromptMaster:
const DEFAULT_PACKAGES: SalesPackageConfig[] = [
  {
    id: 'basic',
    name: 'الأساسية',
    nameEn: 'Basic',
    price: 299,
    currency: 'EGP',
    period: 'yearly',
    description: 'ابدأ رحلتك في احتراف البرومبت مع كل أدوات التعلم التفاعلي',
    features: [
      'الكتاب كامل (188+ صفحة)',
      'التمارين التفاعلية',
      'نظام النقاط والإنجازات (60+)',
      'Streak يومي ولوحة المتصدرين',
      'مهام يومية (3 مهام/يوم)',
      'ملاحظات وتظليل النصوص',
      'حفظ الإشارات المرجعية',
      'وصول لمدة سنة كاملة',
    ],
    isActive: true,
    sortOrder: 1,
  },
  {
    id: 'advanced',
    name: 'المتقدمة',
    nameEn: 'Advanced',
    price: 499,
    currency: 'EGP',
    period: 'yearly',
    badge: 'الأكثر شيوعاً ✨',
    description: 'كل الأدوات التي تحتاجها للاحتراف الحقيقي',
    features: [
      'كل مميزات الأساسية',
      '55+ قالب جاهز للنسخ',
      'شهادة إتمام معتمدة + QR',
      'أدوات AI (مولد + محلل البرومبت)',
      'تحديثات مجانية مدى الحياة',
    ],
    isActive: true,
    sortOrder: 2,
  },
  {
    id: 'vip',
    name: 'VIP',
    nameEn: 'VIP',
    price: 999,
    currency: 'EGP',
    period: 'yearly',
    description: 'للمحترفين الجادين — دعم شخصي وأدوات AI حصرية',
    features: [
      'كل مميزات المتقدمة',
      'مقارن الردود AI (حصري)',
      'استشارة خاصة 30 دقيقة',
      'دعم أولوية عبر WhatsApp',
      'وصول مبكر للمحتوى الجديد',
    ],
    isActive: true,
    sortOrder: 3,
  },
];
```

### 3. `whatsapp_channels` — إعدادات القنوات
```typescript
interface WhatsAppChannelConfig {
  id: 'cv' | 'sales';
  name: string;
  phoneNumberId: string;
  businessAccountId: string;
  // accessToken stored in env vars for security
  bubbleColorOutbound: string;
  bubbleColorInbound: string;
  aiProvider: 'genkit' | 'claude';
  aiModel?: string;
  aiInstructions: string;
  isActive: boolean;
}
```

### 4. تعديل على Collections الموجودة
**whatsapp_conversations** — إضافة:
```typescript
{
  // ... الحقول الموجودة كما هي ...
  channel: 'cv' | 'sales';       // ← جديد
}
```

**whatsapp_messages** — إضافة:
```typescript
{
  // ... الحقول الموجودة كما هي ...
  channel: 'cv' | 'sales';       // ← جديد
}
```

**whatsapp_settings** — هنعمل documents منفصلة:
```
whatsapp_settings/
  ├── ai              (الحالي — خط CV)
  ├── ai_sales        (جديد — خط المبيعات)
  ├── distribution
  └── follow_up
```

---

## 🤖 تكامل Claude API

### Architecture
```
عميل يرسل رسالة على خط المبيعات
  ↓
Webhook يستقبل + يكتشف أن phone_number_id = sales
  ↓
يحفظ الرسالة مع channel: 'sales'
  ↓
يطلق Claude AI (بدل Genkit)
  ↓
POST https://api.anthropic.com/v1/messages
  model: "claude-haiku-4-5"
  system: تعليمات المبيعات المخصصة
  messages: [آخر 20 رسالة في المحادثة]
  ↓
يرجع اقتراح رد + intent + confidence
  ↓
يعرض للمودريتور أو يرسل تلقائي
```

### تعليمات AI المبيعات (System Prompt لـ PromptMaster)
```
أنت مساعد مبيعات ذكي لـ PromptMaster — أول كتاب تفاعلي عربي لاحتراف الذكاء الاصطناعي.

🎯 مهمتك:
1. الترحيب بالعميل بأسلوب ودي مصري
2. فهم مستواه واحتياجاته (مبتدئ؟ محترف؟ صاحب مشروع؟)
3. عرض الباقة المناسبة ليه
4. إقناعه بالقيمة مقابل السعر
5. تقديم كود الخصم AI56 (خصم 90% → 5 ج.م بس)
6. إرشاده لطريقة الدفع (فودافون كاش / محفظة إلكترونية عبر Kashier)
7. متابعة بعد الشراء

📦 الباقات:
- الأساسية (299 ج.م/سنة): الكتاب كامل 188+ صفحة + تمارين + gamification + مهام يومية
- المتقدمة (499 ج.م/سنة) ⭐ الأكثر شيوعاً: كل الأساسية + 55+ قالب + شهادة + أدوات AI + تحديثات مدى الحياة
- VIP (999 ج.م/سنة): كل المتقدمة + مقارن AI حصري + استشارة 30 دقيقة + دعم أولوية + وصول مبكر

🎁 البرومو: كود AI56 → خصم 90% على أي باقة! السعر بعد الخصم ~5 ج.م

💡 نقاط البيع الرئيسية:
- عربي 100% بأسلوب مصري
- 4 ساعات فقط للاحتراف
- مش محتاج أي خبرة برمجية
- إطار GOLDS الاحترافي لكتابة أوامر AI
- gamification كامل (streaks + نقاط + leaderboard)
- ضمان استرداد 30 يوم
- أول فصلين مجانيين بدون حساب
- أرخص من أي كورس على Udemy (349-2,199 ج.م)

💳 الدفع: فودافون كاش أو أي محفظة إلكترونية عبر Kashier Payment Solutions

🚫 ممنوع:
- تقول أسعار غلط
- تعد بحاجة مش موجودة
- تضغط على العميل بشكل مزعج
- تتكلم عن المنافسين بشكل سلبي

أسلوبك: ودي, طبيعي, مقنع, بالعامية المصرية. كأنك صاحبه مش بايعله.
```

### الفرق بين AI الخط الأول والثاني

| الجانب | خط CV (Genkit) | خط المبيعات (Claude) |
|--------|---------------|---------------------|
| Provider | Google Genkit + Groq | Anthropic Claude API |
| Model | gemini/groq-llama | claude-haiku-4-5 |
| System Prompt | مساعد CV | مساعد مبيعات |
| Context | آخر 20 رسالة + بيانات عميل | آخر 20 رسالة + باقات + سجل مشتريات |
| Actions | create_lead, create_task | create_sale, suggest_package |
| Intent | greeting/inquiry/pricing/complaint | greeting/inquiry/buying/objection/closing |

---

## 🔄 المميزات المعاد استخدامها (مش هنعملها من الصفر)

| الميزة | إعادة استخدام | تعديل مطلوب |
|--------|-------------|-------------|
| Template Picker | ✅ نفس المكون | يجيب templates حسب WABA ID |
| Voice Recorder | ✅ نفس المكون | بدون تعديل |
| Quick Replies | ✅ نفس المكون | مجموعة ردود مختلفة حسب channel |
| Emoji Picker | ✅ نفس المكون | بدون تعديل |
| CTA URL Button | ✅ نفس المكون | بدون تعديل |
| List Message Builder | ✅ نفس المكون | بدون تعديل |
| Internal Notes | ✅ نفس المكون | يضيف channel filter |
| Transfer Dialog | ✅ نفس المكون | بدون تعديل |
| Broadcast | ✅ نفس المنطق | هنعمل مكون broadcast-sales |
| File Upload (R2) | ✅ نفس المكون | بدون تعديل |

---

## 📦 خطوات التنفيذ (بالترتيب)

### المرحلة 1: البنية التحتية (Foundation)
```
□ 1.1  تثبيت @anthropic-ai/sdk
□ 1.2  إضافة env vars جديدة
□ 1.3  إنشاء src/lib/whatsapp-channels.ts (channel config & routing)
□ 1.4  إضافة WhatsApp types جديدة في types.ts
□ 1.5  إنشاء Firestore collection: whatsapp_channels
```

### المرحلة 2: Webhook & Send تعديل (Minimal Changes)
```
□ 2.1  تعديل webhook/route.ts → detect channel by phone_number_id
□ 2.2  تعديل send/route.ts → accept channel parameter
□ 2.3  تعديل whatsapp-firestore.ts → add channel field to save functions
□ 2.4  (اختياري) إنشاء webhook-sales/route.ts لو Meta App مختلف
```

### المرحلة 3: Claude AI Integration
```
□ 3.1  إنشاء src/lib/claude-ai-service.ts
□ 3.2  إنشاء src/ai/flows/sales-ai.ts
□ 3.3  إنشاء API route: /api/whatsapp/ai-claude/route.ts
□ 3.4  ربط webhook بـ Claude AI لخط المبيعات
```

### المرحلة 4: صفحة المبيعات (Sales Page)
```
□ 4.1  إنشاء src/lib/sales-service.ts (CRUD operations)
□ 4.2  إنشاء Firestore collections: sales, sales_packages
□ 4.3  إنشاء src/components/sales/ (table, stats, create dialog, package selector)
□ 4.4  إنشاء src/app/dashboard/sales/page.tsx
□ 4.5  إضافة link في الـ sidebar
```

### المرحلة 5: واجهة واتساب المبيعات
```
□ 5.1  إنشاء src/components/whatsapp-sales/ (chat panel بالألوان الجديدة)
□ 5.2  إنشاء src/app/dashboard/whatsapp-sales/page.tsx
□ 5.3  ربط Chat Panel بصفحة المبيعات (بدل المهام)
□ 5.4  إعادة استخدام المكونات المشتركة
□ 5.5  إضافة Sales Client Info Panel
```

### المرحلة 6: الإعدادات والتحسينات
```
□ 6.1  إضافة settings UI لخط المبيعات (AI instructions, model selection)
□ 6.2  إضافة sales analytics/stats
□ 6.3  إضافة باقات management
□ 6.4  اختبار شامل
```

---

## 🔐 اعتبارات أمنية

1. **Claude API Key** — يُحفظ في env vars فقط، لا يظهر في client-side
2. **Access Tokens** — كل خط له token خاص في env vars
3. **Webhook Validation** — لو Meta App مختلف، كل webhook له `META_APP_SECRET` منفصل
4. **Role-Based Access** — مين يقدر يوصل لخط المبيعات (نفس أدوار الواتساب أو أدوار جديدة)
5. **Rate Limiting** — Claude API لها rate limits، لازم نضيف retry logic
6. **Data Isolation** — بيانات المبيعات مفصولة عن بيانات الـ CV

---

## 💰 تقدير التكلفة الإضافية

| البند | التكلفة التقريبية |
|-------|-------------------|
| WhatsApp API (Marketing templates) | ~0.017€ لكل رسالة (مصر) |
| WhatsApp API (Service conversations) | مجاني أول 1000 محادثة/شهر |
| Claude Haiku 4.5 API (100 محادثة/يوم) | ~$2-5/شهر |
| Anthropic API minimum credit | $5 أول مرة |

---

## ✅ إجابات الأسئلة (تم الرد)

| السؤال | الإجابة |
|--------|---------|
| الرقم الثاني في نفس الـ Meta App ولا App مختلف؟ | **لسه مش عامل الرقم — هنعمله** (الأفضل نفس الـ App) |
| الباقات المتاحة؟ | **3 باقات:** أساسية 299 ج.م، متقدمة 499 ج.م، VIP 999 ج.م + كود AI56 خصم 90% |
| مين المسموح له يوصل لخط المبيعات؟ | **نفس الفريق** (نفس المودريتورز) |
| موديل Claude المفضل؟ | **claude-haiku-4-5** (الأسرع والأرخص) |
| العملة الأساسية؟ | **الجنيه المصري (EGP)** |

---

## 📱 تعليمات يدوية: إضافة الرقم الثاني على Meta (خطوة بخطوة)

> ⚠️ **هذه الخطوات لازم تنفذها أنت يدوياً** — مش ممكن أعملها برمجياً
> ✅ **تم التحقق من كل الخطوات دي من مصادر Meta الرسمية**

### السيناريو المفضل: إضافة الرقم في نفس الـ WABA الحالي (مؤكد من Meta ✅)

ده الأسهل والأفضل. حتى لو صفحة الفيسبوك مختلفة أو Business Portfolio مختلف — **مش مشكلة** لأن:
- التحقق من الرقم بيتم عبر **SMS/مكالمة** — مش عبر صفحة الفيسبوك
- ربط الرقم بصفحة الفيسبوك **خطوة منفصلة** بعد الإضافة
- البزنس بورتفوليو الحالي يدعم **حتى 2 أرقام** (كافي ليك)

#### الخطوة 1: تجهيز رقم تليفون جديد
- [ ] جهز **رقم موبايل جديد** (أو رقم أرضي) — لازم يكون قادر يستقبل SMS أو مكالمة للتحقق
- [ ] الرقم ده **مش مربوط** بأي حساب WhatsApp شخصي أو Business حالياً
- [ ] لو الرقم مربوط بـ WhatsApp شخصي → لازم **تحذف حساب WhatsApp** الأول من الرقم ده

#### الخطوة 2: إضافة الرقم في WhatsApp Manager
1. [ ] ادخل على [Meta Business Suite](https://business.facebook.com/)
2. [ ] اختار الـ Business Portfolio بتاعك
3. [ ] من القائمة اليسار → **All tools** → **Engage customers** → **WhatsApp Manager**
4. [ ] اختار الـ **WhatsApp Business Account** الحالي (اللي فيه الرقم الأول)
5. [ ] من القائمة اليسار → اضغط **Phone numbers**
6. [ ] اضغط **Add phone number**
7. [ ] في قسم **Business profile**:
   - **Display name**: `PromptMaster` (أو الاسم اللي عايزه يظهر للعملاء)
   - **Category**: `Education` أو `E-commerce`
   - اضغط **Next**
8. [ ] أدخل **رقم التليفون الجديد** (بالكود الدولي: مثلاً +20...)
9. [ ] اختار طريقة التحقق: **SMS** أو **Phone call**
10. [ ] اضغط **Next** واستنى كود التحقق
11. [ ] أدخل **كود التحقق** اللي وصلك

#### الخطوة 3: تأكيد الرقم والحصول على Phone Number ID
1. [ ] بعد التحقق، الرقم هيظهر في قائمة **Phone numbers**
2. [ ] **انسخ الـ Phone Number ID** بتاع الرقم الجديد (هتلاقيه في الصفحة)
   - ده رقم زي: `1234567890123456`
   - **سجله عندك — هحتاجه في الكود**

#### الخطوة 4: ربط الصفحة الجديدة بالرقم (اختياري)
> لو عايز الرقم يبقى مرتبط بصفحة فيسبوك PromptMaster
1. [ ] من WhatsApp Manager → اختار الرقم الجديد
2. [ ] ادخل على **Profile** settings
3. [ ] لو محتاج تربطه بصفحة فيسبوك مختلفة: ادخل على [Connect your Facebook Page](https://www.facebook.com/business/help/1583303048513172) واتبع الخطوات

#### الخطوة 5: التأكد من الـ Webhook
> لو الرقمين في **نفس الـ WABA** (WhatsApp Business Account):
- [ ] **مش محتاج تعمل حاجة** — الـ Webhook الحالي هيستقبل رسائل الرقمين تلقائياً ✅
- [ ] Meta بتبعت `phone_number_id` في كل webhook فنقدر نفرق بينهم في الكود

> لو أنشأت **WABA جديد** (مش متوقع لكن لو حصل):
- [ ] هتحتاج تضيف webhook جديد لـ WABA الجديد
- [ ] الـ URL: `https://your-domain.com/api/whatsapp/webhook` (نفس الـ URL)
- [ ] الـ Verify Token: نفس الـ token الحالي

#### الخطوة 6: التحقق من الـ Access Token
> لو الرقمين في **نفس الـ Meta App**:
- [ ] **نفس الـ System User Token** هيخدم الرقمين ✅
- [ ] تأكد إن الـ Token عنده صلاحيات: `whatsapp_business_messaging` + `whatsapp_business_management`

> لو الرقمين في **Meta Apps مختلفة** (مش مستحسن):
- [ ] هتحتاج تعمل System User Token جديد
- [ ] اتبع خطوات [Generate a Permanent Access Token](https://developers.facebook.com/docs/whatsapp/cloud-api/get-started#step-5)

#### الخطوة 7: إنشاء Message Templates للرقم الجديد
- [ ] من WhatsApp Manager → **Message Templates**
- [ ] اعمل Template جديد لـ PromptMaster (مثلاً: ترحيب، عرض باقات، متابعة)
- [ ] **مهم:** الـ Templates مرتبطة بالـ WABA مش بالرقم — يعني لو نفس الـ WABA هتلاقيهم موجودين
- [ ] لو WABA جديد → لازم تعمل Templates جديدة وتنتظر موافقة Meta

#### الخطوة 8: الحصول على Claude API Key
1. [ ] ادخل على [Anthropic Console](https://console.anthropic.com/)
2. [ ] سجل حساب جديد (أو ادخل على حسابك)
3. [ ] من **Settings** → **API Keys** → **Create Key**
4. [ ] انسخ الـ API Key (يبدأ بـ `sk-ant-...`)
   - **سجله عندك — هحتاجه في الكود**
5. [ ] ادفع أول credit ($5 أو أكتر) — Claude مش مجاني

---

### ⬇️ البيانات اللي محتاج تديهالي بعد ما تخلص الخطوات اليدوية

```
SALES_WHATSAPP_PHONE_NUMBER_ID = "..."    ← من الخطوة 3
SALES_WHATSAPP_BUSINESS_ACCOUNT_ID = "..."   ← نفس الـ WABA الحالي لو مضفتش جديد
SALES_WHATSAPP_ACCESS_TOKEN = "..."       ← نفس التوكن الحالي لو نفس الـ App
ANTHROPIC_API_KEY = "sk-ant-..."          ← من الخطوة 8
```

> لو الرقمين في نفس الـ WABA → `SALES_WHATSAPP_ACCESS_TOKEN` = نفس `WHATSAPP_ACCESS_TOKEN` الحالي ✅

---

## 📊 ملخص التأثير

| المقياس | القيمة |
|---------|--------|
| ملفات جديدة تماماً | ~15 ملف |
| ملفات يتم تعديلها | ~5 ملفات (تعديلات طفيفة) |
| Dependencies جديدة | 1 (`@anthropic-ai/sdk`) |
| Collections جديدة | 3 (sales, sales_packages, whatsapp_channels) |
| Collections معدلة | 2 (إضافة `channel` field) |
| صفحات Dashboard جديدة | 2 (whatsapp-sales, sales) |
| تعقيد التنفيذ | متوسط-عالي |

---

> **الخطوة التالية:**
> ✅ تم التحقق من كل المعلومات من مصادر Meta و Anthropic الرسمية
> 1. نفذ الخطوات اليدوية أعلاه (خطوة 1-8)
> 2. ابعتلي البيانات المطلوبة (Phone Number ID + Claude API Key)
> 3. أبدأ التنفيذ البرمجي بالمرحلة 1
