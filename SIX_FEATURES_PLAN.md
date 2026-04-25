# خطة تنفيذ 6 ميزات جديدة — Cveeez Dashboard

> تاريخ الإعداد: 15 أبريل 2026
> آخر تحديث: 15 أبريل 2026

---

## الفهرس

1. [الميزة 1: إرسال Template تلقائي عند إغلاق نافذة الـ 24 ساعة](#الميزة-1)
2. [الميزة 2: تصنيف العملاء تلقائياً بالـ AI](#الميزة-2)
3. [الميزة 3: إكمال ربط Facebook CAPI](#الميزة-3)
4. [الميزة 4: جدولة الرسائل](#الميزة-4)
5. [الميزة 5: رد سريع من قائمة المحادثات](#الميزة-5)
6. [الميزة 6: تقرير أوقات الذروة](#الميزة-6)
7. [ترتيب التنفيذ والتبعيات](#ترتيب-التنفيذ)
8. [التعارضات والمخاطر](#التعارضات)
9. [متطلبات البيئة (Environment Variables)](#متطلبات-البيئة)

---

<a id="الميزة-1"></a>
## الميزة 1: إرسال Template تلقائي عند إغلاق نافذة الـ 24 ساعة

### الفكرة
عندما تنتهي نافذة خدمة العملاء (24 ساعة) وتوجد محادثة لم يرد عليها العميل، النظام يبعت Template تلقائياً لفتح النافذة من جديد ليستمر المشرف بالرد.

### القواعد الرسمية (من Meta — أبريل 2026)
- **نافذة 24 ساعة**: تبدأ أو تتجدد كل ما العميل يبعت رسالة. لما تقفل، فقط Template messages مسموح بها.
- **Templates مجانية**: إذا العميل جاي من إعلان Click-to-WhatsApp → نافذة FEP مجانية 72 ساعة (المحادثة + أي نوع رسالة مجاني).
- **Utility templates**: مجانية داخل نافذة الـ 24 ساعة المفتوحة. بعد إغلاقها → مدفوعة.
- **Marketing templates**: دائماً مدفوعة (بصرف النظر عن النافذة).
- **تكلفة تقريبية لمصر**: ~0.85 جنيه/رسالة template.

### البنية التحتية الموجودة
| الملف | ما يوفره |
|-------|----------|
| `src/lib/whatsapp-firestore.ts` | `serviceWindowExpiresAt: Timestamp(now + 24h)` في `saveInboundMessage()` |
| `src/lib/whatsapp-api.ts` | `sendTemplateMessage(to, templateName, languageCode, components)` |
| `src/app/api/cron/follow-up/route.ts` | Cron job يومي للمتابعة التلقائية |
| `src/app/api/whatsapp/settings/route.ts` | إعدادات AI: `{ aiEnabled, autoSendEnabled, customInstructions }` |
| `src/components/whatsapp/template-picker.tsx` | `TemplateSendPicker` component |
| `vercel.json` | Cron: `"0 9 * * *"` → `/api/cron/follow-up` |

### خطة التنفيذ

#### المرحلة أ: إعداد الإعدادات
**ملف**: `src/app/api/whatsapp/settings/route.ts`
- إضافة حقول جديدة في document `whatsapp_settings/window`:
```typescript
{
  autoTemplateOnWindowClose: boolean,   // تفعيل/تعطيل
  windowCloseTemplateName: string,      // اسم القالب (مثلاً "hello_world")
  windowCloseTemplateLanguage: string,  // "ar" أو "en_US"
  windowCloseMaxRetries: number,        // أقصى عدد محاولات (افتراضي: 1)
  windowCloseDelayMinutes: number,      // تأخير بعد إغلاق النافذة (افتراضي: 30 دقيقة)
}
```

**ملف**: `src/app/dashboard/whatsapp/settings/page.tsx`
- إضافة قسم "إرسال تلقائي عند إغلاق النافذة" مع:
  - Toggle للتفعيل
  - Dropdown لاختيار القالب (من API `/api/whatsapp/templates`)
  - Input لعدد المحاولات القصوى
  - Input لوقت التأخير بالدقائق

#### المرحلة ب: Cron Job جديد
**ملف جديد**: `src/app/api/cron/window-reopen/route.ts`
- يعمل كل 30 دقيقة (أو ساعة — حسب خطة Vercel)
- **⚠️ ملاحظة**: Vercel Hobby Plan يسمح بـ cron واحد يومي فقط. الحل:
  - **الخيار 1**: دمج المنطق في `/api/cron/follow-up` الحالي
  - **الخيار 2**: ترقية لـ Vercel Pro (daily → hourly/كل 5 دقائق)
  - **الخيار 3**: استخدام Firebase Cloud Function مع Cloud Scheduler

**المنطق**:
```
1. قراءة إعدادات window من Firestore
2. إذا autoTemplateOnWindowClose === false → خروج
3. Query: whatsapp_conversations WHERE:
   - serviceWindowExpiresAt < now
   - serviceWindowExpiresAt > (now - 2 hours)  ← لتجنب المحادثات القديمة جداً
   - lastMessageDirection === 'inbound'  ← العميل آخر من بعت
   - windowReopenAttempts < windowCloseMaxRetries
   - status !== 'resolved'
4. لكل محادثة:
   a. sendTemplateMessage(phone, templateName, languageCode)
   b. saveOutboundMessage({ sentBy: 'auto-window-reopen' })
   c. تحديث المحادثة: windowReopenAttempts++
```

#### المرحلة ج: تحديث Firestore Schema
**Collection**: `whatsapp_conversations`
- حقل جديد: `windowReopenAttempts: number` (افتراضي: 0)
- **إعادة تعيين**: عند استقبال رسالة inbound جديدة (في `saveInboundMessage()`) → `windowReopenAttempts = 0`

#### الحدود والضوابط
- لا يُرسل template للمحادثات اللي حالتها `resolved`
- لا يُرسل أكتر من مرة واحدة لنفس المحادثة (أو حسب `maxRetries`)
- تأخير 30 دقيقة بعد إغلاق النافذة (لإعطاء فرصة للعميل يرد)
- لا يُرسل لمحادثات فيها tag `purchased` أو `lost`
- Rate limit: حد أقصى 50 رسالة لكل تشغيل cron

#### الملفات المطلوب تعديلها
| ملف | التعديل |
|-----|---------|
| `src/app/api/whatsapp/settings/route.ts` | إضافة حقول window settings |
| `src/app/dashboard/whatsapp/settings/page.tsx` | UI للإعدادات الجديدة |
| `src/lib/whatsapp-firestore.ts` | `saveInboundMessage()` → reset `windowReopenAttempts` |
| `src/app/api/cron/follow-up/route.ts` | إضافة Part 3: window reopen logic |
| `vercel.json` | لا تغيير (نستخدم نفس الـ cron) |

---

<a id="الميزة-2"></a>
## الميزة 2: تصنيف العملاء تلقائياً بالـ AI

### الفكرة
بعد أول 3-5 رسائل، الـ AI يصنف العميل تلقائياً:
- 🔥 **ساخن (hot)**: جاد في الشراء، يسأل عن الأسعار/الخطوات
- 🟡 **دافئ (warm)**: مهتم ولكن لم يقرر
- 🔵 **بارد (cold)**: مستكشف، غير مهتم
- ⚡ **عاجل (urgent)**: يحتاج خدمة فوراً

### البنية التحتية الموجودة
| الملف | ما يوفره |
|-------|----------|
| `src/ai/flows/whatsapp-ai.ts` | `generateAutoReply()` → `intent` + `confidence` + `suggestedAction` |
| `src/lib/claude-ai-service.ts` | Claude AI integration مع intent detection |
| `src/lib/escalation-service.ts` | Sentiment analysis (negative_sentiment) |
| `src/app/api/whatsapp/webhook/route.ts` | AI processing في `after()` block |
| `whatsapp_ai_suggestions` collection | intent + confidence مخزنة لكل رسالة |

### ما الموجود (يمكن إعادة استخدامه)
- **Intent detection**: موجود بالفعل (`greeting`, `inquiry`, `pricing`, `service_request`, `follow_up`, `complaint`)
- **Confidence scoring**: موجود (0-1 scale)
- **Suggested action**: موجود (`create_lead`, `create_task`, `assign_moderator`, `escalate`)
- **Sentiment analysis**: موجود (negative sentiment → escalation)

### ما ينقص
- لا يوجد **تصنيف تراكمي** — كل رسالة تُحلل منفردة
- لا يوجد **حقل classification** في المحادثة
- لا يوجد **تحليل عبر المحادثة** (cross-message analysis)
- لا يوجد **عرض التصنيف** في الـ UI

### خطة التنفيذ

#### المرحلة أ: تعريف التصنيف
**ملف**: `src/lib/types.ts`
```typescript
export type ClientClassification = 'hot' | 'warm' | 'cold' | 'urgent' | 'unclassified';

// إضافة في WhatsAppConversation interface:
  clientClassification?: ClientClassification;
  classifiedAt?: Timestamp;
  classificationReason?: string;     // "يسأل عن الأسعار بشكل مباشر"
  classificationConfidence?: number; // 0-1
```

**ملف**: `src/components/whatsapp/conversation-list.tsx` — `ConversationItem` interface:
```typescript
  clientClassification?: 'hot' | 'warm' | 'cold' | 'urgent' | 'unclassified';
```

#### المرحلة ب: إنشاء AI Flow جديد
**ملف جديد**: `src/ai/flows/classify-client.ts`
```typescript
// Input: آخر 5-10 رسائل + الـ intent التراكمي
// Output: { classification, confidence, reason }

// Prompt:
// "حلل المحادثة التالية بين شركة كتابة السير الذاتية والعميل.
//  صنف العميل:
//  - hot: يسأل عن الأسعار، جاهز للشراء، يطلب خطوات الدفع
//  - warm: مهتم ولكن يستفسر، يقارن خيارات
//  - cold: يسأل سؤال عام فقط، لا نية شراء واضحة
//  - urgent: يحتاج الخدمة بشكل فوري (مقابلة غداً، deadline)
//  أعد التصنيف مع سبب موجز والثقة (0-1)."
```

#### المرحلة ج: دمج في Webhook
**ملف**: `src/app/api/whatsapp/webhook/route.ts`
- في `after()` block، بعد AI suggestion:
```
1. التحقق من messageCount >= 3 (لا نصنف من أول رسالة)
2. التحقق من عدم وجود تصنيف حديث (خلال آخر 5 رسائل)
3. استدعاء classifyClient(conversationHistory)
4. تحديث whatsapp_conversations: { clientClassification, classifiedAt, classificationReason }
5. إذا classification === 'hot' أو 'urgent':
   - إرسال إشعار FCM للمشرف المعين
   - إنشاء lead تلقائياً (لو مش موجود)
```

#### المرحلة د: عرض في UI
**ملف**: `src/components/whatsapp/conversation-list.tsx`
- عرض badge بجانب اسم العميل:
  - 🔥 أحمر = hot
  - 🟡 أصفر = warm
  - 🔵 رمادي = cold
  - ⚡ بنفسجي = urgent

**ملف**: `src/components/whatsapp/chat-panel.tsx`
- عرض التصنيف + السبب في header المحادثة
- زر "إعادة تصنيف" للمشرف
- إمكانية تعديل التصنيف يدوياً

#### الملفات المطلوب تعديلها/إنشائها
| ملف | التعديل |
|-----|---------|
| `src/lib/types.ts` | إضافة `ClientClassification` type + حقول جديدة |
| `src/ai/flows/classify-client.ts` | **جديد** — AI flow للتصنيف |
| `src/app/api/whatsapp/webhook/route.ts` | استدعاء التصنيف بعد AI suggestion |
| `src/components/whatsapp/conversation-list.tsx` | عرض badge التصنيف |
| `src/components/whatsapp/chat-panel.tsx` | عرض التصنيف في header + تعديل يدوي |
| `src/app/dashboard/whatsapp/settings/page.tsx` | Toggle لتفعيل التصنيف التلقائي |

#### التكاليف
- استدعاء AI إضافي لكل 5 رسائل جديدة ← ~$0.001-0.003 لكل تصنيف (Gemini 2.5 Flash)

---

<a id="الميزة-3"></a>
## الميزة 3: إكمال ربط Facebook CAPI

### الفكرة
عند تسجيل بيع (sale) في الداشبورد، النظام يُبلغ Facebook تلقائياً عبر Conversions API عشان يحسّن استهداف الإعلانات.

### الحالة الحالية
| المكون | الحالة | التفاصيل |
|--------|--------|---------|
| `facebook-conversions.ts` | ✅ موجود | `sendPurchaseEvent()`, `sendLeadEvent()`, `hashData()`, `hashPhone()` |
| `/api/facebook-conversions` | ✅ موجود | API endpoint يستقبل `action: 'purchase'` |
| ربط مع تسجيل البيع | ❌ غير موجود | `register-sale-dialog.tsx` لا يستدعي CAPI |
| Tag "purchased" | ❌ غير موجود | لا يوجد tag في النظام |
| env variables | ❌ غير موجود | `META_PIXEL_ID`, `CAPI_ACCESS_TOKEN` مطلوبة |

### متطلبات من Meta (أبريل 2026)
- **Pixel ID**: مطلوب — من Events Manager
- **CAPI Access Token**: مطلوب — مختلف عن WHATSAPP_ACCESS_TOKEN
- **Hashing**: جميع البيانات الشخصية (phone, email, name) لازم تتهاش بـ SHA256 قبل الإرسال
- **Event Deduplication**: كل event لازم يكون له `event_id` فريد (UUID)
- **Action Source**: `"other"` للأحداث server-side (مش website)
- **WhatsApp CAPI المتقدم**: يحتاج `ctwa_clid` + WABA ID + Dataset ID (اختياري — Phase 2)

### خطة التنفيذ

#### المرحلة أ: متطلبات مسبقة (يدوية)
1. **الحصول على Pixel ID**: من Facebook Events Manager → Settings
2. **إنشاء CAPI Access Token**: من Events Manager → Settings → Conversions API → Generate Token
3. **إضافة env variables في Vercel**:
   ```
   META_PIXEL_ID=<pixel_id>
   CAPI_ACCESS_TOKEN=<token>
   ```
4. **⚠️ ملاحظة**: الـ `CAPI_ACCESS_TOKEN` لازم يكون System User token مش User token (ما يتجددش)

#### المرحلة ب: ربط تسجيل البيع بـ CAPI
**ملف**: `src/components/whatsapp/register-sale-dialog.tsx`
- بعد نجاح تسجيل البيع (حفظ في Firestore):
```typescript
// بعد تحديث المحادثة بنجاح:
try {
  await fetch('/api/facebook-conversions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'purchase',
      phone: conversation.clientPhone,
      value: saleAmount,
      currency: 'EGP',
      ctwaClid: conversation.ctwaClid, // من إعلان click-to-whatsapp
    }),
  });
} catch (err) {
  console.error('CAPI error (non-fatal):', err);
  // لا نوقف عملية البيع لو CAPI فشل
}
```

**ملف**: `src/lib/whatsapp-firestore.ts`
- عند إضافة tag `purchased`:
```typescript
// في أي مكان يتم فيه تحديث tags:
if (newTags.includes('purchased') && !oldTags.includes('purchased')) {
  // Fire CAPI event
  fetch('/api/facebook-conversions', { ... });
}
```

#### المرحلة ج: تحسين API endpoint
**ملف**: `src/app/api/facebook-conversions/route.ts`
- التحقق من وجود env variables
- Logging للأحداث الناجحة/الفاشلة
- إضافة `messaging_channel: 'whatsapp'` عند وجود `ctwaClid`

#### المرحلة د: اختبار
1. استخدام Facebook Test Events tool (في Events Manager)
2. إرسال test event مع `test_event_code`
3. التحقق من ظهور الحدث في Events Manager

#### الملفات المطلوب تعديلها
| ملف | التعديل |
|-----|---------|
| `src/components/whatsapp/register-sale-dialog.tsx` | إضافة استدعاء CAPI بعد البيع |
| `src/app/api/facebook-conversions/route.ts` | تحسين error handling + logging |
| `src/lib/facebook-conversions.ts` | إضافة `messaging_channel` + `ctwaClid` support |
| Vercel Environment | إضافة `META_PIXEL_ID` + `CAPI_ACCESS_TOKEN` |

#### ⚠️ تبعيات خارجية
- **مطلوب من المستخدم**: Pixel ID + CAPI Access Token + Facebook Business Manager access
- **لا يمكن تنفيذه بدون env variables** — الكود يعمل بس الأحداث لن تُرسل

---

<a id="الميزة-4"></a>
## الميزة 4: جدولة الرسائل

### الفكرة
المشرف يكتب رسالة (فردية أو broadcast) ويحدد وقت إرسالها لاحقاً.

### البنية التحتية الموجودة
| الملف | ما يوفره |
|-------|----------|
| `src/lib/broadcast-service.ts` | `createBroadcast()`, `getBroadcasts()`, batch sending logic |
| `src/app/api/whatsapp/broadcast/route.ts` | POST endpoint: `action: 'create'` + `action: 'send'` |
| `src/app/dashboard/whatsapp-broadcast/page.tsx` | Broadcast UI كامل |
| `src/lib/types.ts` | `BroadcastStatus = 'draft' \| 'sending' \| 'paused' \| 'completed' \| 'failed'` |
| `vercel.json` | Cron يومي واحد |

### القيود
- **Vercel Hobby Plan**: cron يومي فقط (مرة واحدة/يوم). لا يمكن تشغيل كل دقيقة.
- **الحل**: Firebase Cloud Function مع Cloud Scheduler (يعمل كل 5 دقائق)
- **أو**: Vercel Pro ($20/شهر) → cron كل ساعة

### خطة التنفيذ

#### المرحلة أ: تحديث النوع
**ملف**: `src/lib/types.ts`
```typescript
// تعديل:
export type BroadcastStatus = 'draft' | 'scheduled' | 'sending' | 'paused' | 'completed' | 'failed';

// إضافة:
export interface ScheduledMessage {
  id: string;
  conversationId: string;     // ID المحادثة
  to: string;                 // رقم الهاتف
  type: 'text' | 'template';
  content: {
    text?: string;
    templateName?: string;
    templateLanguage?: string;
    components?: any[];
  };
  scheduledAt: Timestamp;      // وقت الإرسال المجدول
  status: 'pending' | 'sent' | 'failed' | 'cancelled';
  createdBy: string;           // UID المشرف
  createdAt: Timestamp;
  sentAt?: Timestamp;
  errorMessage?: string;
}
```

#### المرحلة ب: Firestore Collection
**Collection جديد**: `scheduled_messages`
```
{
  id: string,
  conversationId: string,
  to: string,
  type: 'text' | 'template',
  content: { text, templateName, ... },
  scheduledAt: Timestamp,
  status: 'pending' | 'sent' | 'failed' | 'cancelled',
  createdBy: string,
  createdAt: Timestamp
}
```

#### المرحلة ج: API Endpoint
**ملف جديد**: `src/app/api/whatsapp/scheduled/route.ts`
```
GET  → جلب الرسائل المجدولة (مع فلترة بالحالة/المحادثة)
POST → إنشاء رسالة مجدولة جديدة
     Body: { conversationId, to, type, content, scheduledAt, createdBy }
     Validation: scheduledAt > now + 5 minutes
DELETE → إلغاء رسالة مجدولة
     Body: { messageId }
```

#### المرحلة د: Cron لإرسال المجدولة
**إضافة في**: `src/app/api/cron/follow-up/route.ts` (Part 4)
```
1. Query: scheduled_messages WHERE status='pending' AND scheduledAt <= now
2. لكل رسالة:
   a. إرسال عبر /api/whatsapp/send
   b. تحديث status → 'sent' + sentAt
   c. لو فشل → status → 'failed' + errorMessage
3. حد: 30 رسالة لكل تشغيل (rate limiting)
```

**⚠️ تحدي**: Cron يومي واحد — الرسائل المجدولة لن تُرسل إلا مرة/يوم
**حل بديل (Firebase)**: 
```typescript
// في functions/src/index.ts
export const processScheduledMessages = onSchedule(
  { schedule: 'every 5 minutes', region: 'us-central1' },
  async () => {
    // نفس المنطق أعلاه
  }
);
```

#### المرحلة هـ: UI للجدولة
**ملف**: `src/components/whatsapp/chat-panel.tsx`
- زر ⏰ بجانب زر الإرسال
- عند الضغط → Dialog يعرض date/time picker
- عند التأكيد → POST `/api/whatsapp/scheduled`
- عرض "مجدول ⏰ 3:00 م" في الشات كـ رسالة معلقة

**ملف**: `src/app/dashboard/whatsapp-broadcast/page.tsx`
- إضافة date/time picker في نموذج إنشاء broadcast
- حالة "مجدول" في dashboard مع عداد تنازلي

#### الملفات المطلوب تعديلها/إنشائها
| ملف | التعديل |
|-----|---------|
| `src/lib/types.ts` | إضافة `ScheduledMessage` + `'scheduled'` في `BroadcastStatus` |
| `src/app/api/whatsapp/scheduled/route.ts` | **جديد** — CRUD للرسائل المجدولة |
| `src/app/api/cron/follow-up/route.ts` | إضافة Part 4: process scheduled messages |
| `src/components/whatsapp/chat-panel.tsx` | زر جدولة + date picker dialog |
| `src/app/dashboard/whatsapp-broadcast/page.tsx` | دعم الجدولة في broadcast |
| `firestore.rules` | قواعد لـ `scheduled_messages` collection |
| `functions/src/index.ts` | (اختياري) Cloud Function كل 5 دقائق |

---

<a id="الميزة-5"></a>
## الميزة 5: رد سريع من قائمة المحادثات

### الفكرة
المشرف يقدر يرد على محادثة مباشرة من القائمة بضغطة واحدة بدون فتح الشات الكامل.

### البنية التحتية الموجودة
| الملف | ما يوفره |
|-------|----------|
| `src/components/whatsapp/quick-replies.tsx` | `QuickReplies` component مع categories + search |
| `src/app/api/whatsapp/quick-replies/route.ts` | GET/POST للردود السريعة |
| `src/app/api/whatsapp/send/route.ts` | إرسال رسائل (text/template/image...) |
| `src/components/whatsapp/conversation-list.tsx` | قائمة المحادثات مع click handler |

### خطة التنفيذ

#### المرحلة أ: إضافة زر رد سريع في كل محادثة
**ملف**: `src/components/whatsapp/conversation-list.tsx`
- إضافة زر ⚡ في كل عنصر محادثة (يظهر عند hover أو swipe)
- عند الضغط → يفتح Popover بالردود السريعة
- عند اختيار رد → يرسل مباشرة عبر `POST /api/whatsapp/send`

```typescript
// إضافة في interface:
interface ConversationListProps {
  // ... الحالي
  onQuickReply?: (conversationId: string, phone: string, text: string) => void;
}

// إضافة في الـ render:
<Button onClick={(e) => {
  e.stopPropagation(); // لا نفتح الشات
  setQuickReplyTarget(conv);
}}>
  <Zap className="h-3 w-3" />
</Button>

// Popover:
<QuickReplyPopover
  conversation={quickReplyTarget}
  onSend={async (text) => {
    await fetch('/api/whatsapp/send', {
      method: 'POST',
      body: JSON.stringify({
        to: phone,
        type: 'text',
        content: { text },
        sentBy: userId,
      }),
    });
    setQuickReplyTarget(null);
    toast({ title: 'تم الإرسال' });
  }}
/>
```

#### المرحلة ب: إضافة مربع إدخال سريع
**ملف**: `src/components/whatsapp/conversation-list.tsx`
- Inline text input يظهر تحت المحادثة عند الضغط على زر الرد
- Enter يرسل + يخفي المربع
- Escape يغلق

#### الملفات المطلوب تعديلها
| ملف | التعديل |
|-----|---------|
| `src/components/whatsapp/conversation-list.tsx` | زر ⚡ + popover + inline input |
| `src/app/dashboard/whatsapp/page.tsx` | تمرير `userId` لـ conversation list |

#### ملاحظات
- **النافذة المغلقة**: لو `windowExpired` → الرد السريع يُعطّل مع tooltip "النافذة مغلقة"
- **حماية**: لا يمكن إرسال رسالة فارغة
- **Optimistic update**: عرض "تم الإرسال ✓" فوراً ثم تأكيد من API

---

<a id="الميزة-6"></a>
## الميزة 6: تقرير أوقات الذروة

### الفكرة
تقرير يعرض أكتر الساعات والأيام اللي العملاء بيتواصلوا فيها، لتنظيم شيفتات المشرفين.

### البنية التحتية الموجودة
| الملف | ما يوفره |
|-------|----------|
| `src/app/dashboard/time-reports/page.tsx` | صفحة تقارير الوقت (494 سطر) |
| `src/app/dashboard/whatsapp-analytics/page.tsx` | صفحة تحليلات واتساب |
| `src/app/dashboard/reports/page.tsx` | صفحة التقارير العامة |
| Firestore `whatsapp_messages` | كل رسالة فيها `timestamp` + `direction` |
| Firestore `whatsapp_conversations` | `lastMessageAt` + `firstMessageAt` |

### خطة التنفيذ

#### المرحلة أ: API endpoint لتحليل أوقات الذروة
**ملف جديد**: `src/app/api/analytics/peak-hours/route.ts`
```
GET /api/analytics/peak-hours?period=week|month|3months
→ Response:
{
  hourlyDistribution: [
    { hour: 0, count: 12, percentage: 2 },
    { hour: 1, count: 5, percentage: 1 },
    ...
    { hour: 23, count: 8, percentage: 1.5 }
  ],
  dailyDistribution: [
    { day: 'الأحد', count: 120, percentage: 18 },
    { day: 'الاثنين', count: 150, percentage: 22 },
    ...
  ],
  heatmap: [
    // ساعات × أيام الأسبوع
    { day: 0, hour: 9, count: 25 },
    { day: 0, hour: 10, count: 42 },
    ...
  ],
  peakHours: [10, 14, 17],        // أكتر 3 ساعات
  peakDays: ['الاثنين', 'الأربعاء'], // أكتر يومين
  insights: {
    busiestHour: '10:00 - 11:00 ص',
    busiestDay: 'الاثنين',
    quietestHour: '3:00 - 4:00 ص',
    averageMessagesPerHour: 15,
    recommendation: 'يُنصح بتغطية مشرف إضافي من 10 ص إلى 2 م'
  }
}
```

**المنطق**:
```typescript
// Query whatsapp_messages collection
// Filter by period
// Group by hour (0-23) and day (0-6)
// Calculate percentages
// Generate insights
```

#### المرحلة ب: مكون Heatmap
**ملف جديد**: `src/components/charts/peak-hours-heatmap.tsx`
- جدول 7 أيام × 24 ساعة
- كل خلية ملونة بدرجة اللون حسب عدد الرسائل
- أخضر فاتح = قليل → أخضر غامق = كتير → أحمر = ذروة
- عند hover → tooltip يعرض العدد الدقيق

#### المرحلة ج: مكون التوزيع
**ملف جديد**: `src/components/charts/hourly-distribution.tsx`
- Bar chart أفقي (24 ساعة)
- أعلى 3 ساعات مظللة بلون مختلف

**ملف جديد**: `src/components/charts/daily-distribution.tsx`
- Bar chart (7 أيام)
- أعلى يومين مظللين

#### المرحلة د: صفحة التقرير
**تعديل في**: `src/app/dashboard/whatsapp-analytics/page.tsx`
- إضافة tab/قسم "أوقات الذروة" مع:
  - فلتر الفترة (أسبوع/شهر/3 شهور)
  - Heatmap
  - التوزيع الساعي
  - التوزيع اليومي
  - بطاقات insights (أكثر ساعة، أقل ساعة، متوسط، توصية)

#### الملفات المطلوب إنشائها/تعديلها
| ملف | التعديل |
|-----|---------|
| `src/app/api/analytics/peak-hours/route.ts` | **جديد** — API endpoint |
| `src/components/charts/peak-hours-heatmap.tsx` | **جديد** — Heatmap component |
| `src/components/charts/hourly-distribution.tsx` | **جديد** — Bar chart ساعي |
| `src/components/charts/daily-distribution.tsx` | **جديد** — Bar chart يومي |
| `src/app/dashboard/whatsapp-analytics/page.tsx` | إضافة قسم أوقات الذروة |

---

<a id="ترتيب-التنفيذ"></a>
## ترتيب التنفيذ والتبعيات

```
الأسبوع 1: الميزة 5 (رد سريع) ← أبسط ميزة، تحسين UX فوري
    ↓
الأسبوع 1: الميزة 6 (أوقات الذروة) ← مستقلة تماماً، لا تبعيات
    ↓
الأسبوع 2: الميزة 1 (Template تلقائي) ← تستخدم بنية follow-up الحالية
    ↓
الأسبوع 2: الميزة 2 (تصنيف AI) ← تعتمد على AI flow الحالي
    ↓
الأسبوع 3: الميزة 4 (جدولة) ← تحتاج تنسيق مع broadcast
    ↓
الأسبوع 3: الميزة 3 (Facebook CAPI) ← تحتاج env variables من المستخدم
```

### مخطط التبعيات
```
الميزة 5 (رد سريع) ─────────────────── لا تبعيات
الميزة 6 (أوقات الذروة) ────────────── لا تبعيات
الميزة 1 (Template تلقائي) ──────────── يعتمد على: cron follow-up + settings
الميزة 2 (تصنيف AI) ────────────────── يعتمد على: AI flows + webhook
الميزة 4 (جدولة) ───────────────────── يعتمد على: broadcast + cron
الميزة 3 (CAPI) ────────────────────── يعتمد على: register-sale-dialog + env vars
```

---

<a id="التعارضات"></a>
## التعارضات والمخاطر

### تعارضات محتملة

| التعارض | الميزات المتأثرة | الحل |
|---------|-----------------|------|
| **Cron واحد يومي** (Hobby Plan) | 1, 4 | دمج كل المنطق في `/api/cron/follow-up` كـ Parts |
| **AI processing في webhook** يأخذ وقت | 2 | التصنيف يكون async في `after()` block — لا يُبطئ الرد |
| **Template sending + قيود WhatsApp** | 1 | حد 50 رسالة/تشغيل + rate limiting 1 ثانية بين الرسائل |
| **`windowExpired` في chat-panel** | 5 | الرد السريع يتحقق من `serviceWindowExpiresAt` قبل الإرسال |
| **Firestore reads** تزيد مع analytics | 6 | Cache النتائج لمدة ساعة + pagination |

### مخاطر

| المخاطر | الاحتمالية | التأثير | الحل |
|--------|-----------|--------|------|
| **CAPI token ينتهي** | متوسطة | CAPI يتوقف | استخدام System User token (لا يتجدد) |
| **WhatsApp template يتم رفضه** | منخفضة | الميزة 1 تتوقف | fallback لـ template بديل |
| **AI costs تزيد** | منخفضة | تكلفة مالية | حد أقصى 100 تصنيف/يوم |
| **Cron fails** | منخفضة | الجدولة تتأخر | retry logic + إشعار admin |
| **Firestore quota** | منخفضة | analytics بطيء | aggregate data + cache |

### نقاط يجب مراعاتها أثناء التنفيذ
1. **كل الميزات 1, 2, 4**: تعمل في `after()` block أو cron — لا تُبطئ الـ webhook response
2. **الميزة 3 (CAPI)**: فشل CAPI لا يوقف عملية البيع — `try/catch` مع log فقط
3. **الميزة 5 (رد سريع)**: `e.stopPropagation()` ضروري — لازم لا يفتح الشات عند ضغط الزر
4. **الميزة 6 (أوقات الذروة)**: لا نجلب كل الرسائل في مرة — نستخدم aggregate queries أو Cloud Function

---

<a id="متطلبات-البيئة"></a>
## متطلبات البيئة (Environment Variables)

### المتغيرات الحالية المطلوبة للميزات الجديدة

| المتغير | الميزة | الحالة | الوصف |
|---------|--------|--------|-------|
| `META_PIXEL_ID` | 3 (CAPI) | ❌ مطلوب | Facebook Pixel ID من Events Manager |
| `CAPI_ACCESS_TOKEN` | 3 (CAPI) | ❌ مطلوب | System User token للـ Conversions API |
| `CRON_SECRET` | 1, 4 | ✅ موجود | Bearer token للـ cron jobs |
| `WHATSAPP_ACCESS_TOKEN` | 1, 4, 5 | ✅ موجود | WhatsApp Cloud API token |
| `FIREBASE_SERVICE_ACCOUNT` | 1, 2, 4, 6 | ✅ موجود | حساب خدمة Firebase |

### Firestore Collections الجديدة

| Collection | الميزة | الغرض |
|------------|--------|-------|
| `scheduled_messages` | 4 | الرسائل المجدولة |

### Firestore Fields الجديدة (collections موجودة)

| Collection | الحقل | النوع | الميزة |
|------------|-------|-------|--------|
| `whatsapp_conversations` | `windowReopenAttempts` | number | 1 |
| `whatsapp_conversations` | `clientClassification` | string | 2 |
| `whatsapp_conversations` | `classifiedAt` | Timestamp | 2 |
| `whatsapp_conversations` | `classificationReason` | string | 2 |
| `whatsapp_conversations` | `classificationConfidence` | number | 2 |
| `whatsapp_settings/window` | `autoTemplateOnWindowClose` | boolean | 1 |
| `whatsapp_settings/window` | `windowCloseTemplateName` | string | 1 |
| `whatsapp_settings/window` | `windowCloseTemplateLanguage` | string | 1 |

### ملفات جديدة (سيتم إنشاؤها)

| الملف | الميزة |
|-------|--------|
| `src/ai/flows/classify-client.ts` | 2 |
| `src/app/api/whatsapp/scheduled/route.ts` | 4 |
| `src/app/api/analytics/peak-hours/route.ts` | 6 |
| `src/components/charts/peak-hours-heatmap.tsx` | 6 |
| `src/components/charts/hourly-distribution.tsx` | 6 |
| `src/components/charts/daily-distribution.tsx` | 6 |

---

## ملخص الجهد الكلي

| الميزة | ملفات جديدة | ملفات معدلة | التعقيد |
|--------|------------|------------|---------|
| 1. Template تلقائي | 0 | 4 | متوسط |
| 2. تصنيف AI | 1 | 5 | متوسط |
| 3. Facebook CAPI | 0 | 3 + env vars | متوسط |
| 4. جدولة رسائل | 1 | 5 | متوسط-عالي |
| 5. رد سريع | 0 | 2 | بسيط |
| 6. أوقات الذروة | 4 | 1 | متوسط |
| **الإجمالي** | **6** | **~15** (بعضها مشترك) | — |
