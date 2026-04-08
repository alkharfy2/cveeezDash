# Facebook Conversions API + Custom Audiences — خطة التنفيذ الكاملة

> **الهدف**: لما المودريتور يعمل Tag "اشترى" لعميل في الواتساب ← فيسبوك يعرف ويحسّن الإعلانات تلقائياً.
>
> **التاريخ**: مارس 2026  
> **الحالة**: في انتظار التنفيذ

---

## جدول المحتويات

1. [الوضع الحالي](#1-الوضع-الحالي)
2. [الهدف والطريقة](#2-الهدف-والطريقة)
3. [Data Flow (تدفق البيانات)](#3-data-flow)
4. [خطوات خارجية (Meta Business Manager)](#4-خطوات-خارجية)
5. [Phase 1: البنية التحتية](#phase-1-البنية-التحتية)
6. [Phase 2: Tag "purchased" + الربط](#phase-2-tag-purchased--الربط)
7. [Phase 3: حفظ ctwa_clid من الإعلانات](#phase-3-حفظ-ctwa_clid)
8. [Phase 4: Dataset لواتساب (اختياري)](#phase-4-dataset-لواتساب)
9. [Phase 5: UI + Testing](#phase-5-ui--testing)
10. [الفجوات اللي اتلقت في المراجعة](#6-الفجوات-gaps)
11. [قرارات التصميم](#7-قرارات-التصميم)
12. [خريطة الملفات](#8-خريطة-الملفات)
13. [التحقق والاختبار](#9-التحقق-والاختبار)
14. [مراجع API](#10-مراجع-api)

---

## 1. الوضع الحالي

### ✅ موجود ويشتغل:
| المكون | التفاصيل |
|--------|---------|
| **Facebook Marketing API** | قراءة فقط — ad spend, impressions, clicks من `act_2780653662101043` |
| **ملف الخدمة** | `src/lib/facebook-ads-service.ts` + `src/app/api/facebook-ads/route.ts` |
| **WhatsApp Cloud API** | v22.0 — إرسال/استقبال رسائل، Upload media، Templates |
| **Tags System** | 5 tags ثابتة: `vip`, `urgent`, `sales`, `support`, `inquiry` |
| **Tags في Firestore** | `whatsapp_conversations` doc → `tags: string[]` حقل |
| **Tags في UI** | `chat-panel.tsx` (5 tags)، `conversation-list.tsx` filter (4 tags فقط — `inquiry` مش في الفلتر) |
| **Webhook** | يستقبل رسائل → `saveInboundMessage()` → يحفظ في Firestore |
| **Environment** | `WHATSAPP_ACCESS_TOKEN` + `FACEBOOK_ACCESS_TOKEN` (منتهي!) + `FACEBOOK_AD_ACCOUNT_ID` على Vercel |

### ❌ مش موجود:
| المكون | الملاحظة |
|--------|---------|
| **Conversions API (CAPI)** | لا Pixel ولا Server Events |
| **Custom Audiences** | لا Audience upload ولا sync |
| **Tag "purchased"** | مش موجود في النظام |
| **ctwa_clid tracking** | الـ webhook مش بيحفظ referral object |
| **Conversation source detection** | كل محادثة جديدة `source: 'unknown'` |
| **META_PIXEL_ID** | مش موجود كـ env variable |
| **CAPI_ACCESS_TOKEN** | مش موجود |

### المعرفات الحالية:
```
Business ID:           935739434647192
WABA ID:               3872433536385131
Phone Number ID:       1045980535265356
Ad Account ID:         act_2780653662101043
Phone:                 +20 11 43945797
Business Verification: ❌ Unverified (rejected Nov 2024)
Quality Rating:        ✅ High
```

---

## 2. الهدف والطريقة

### الطريقة A: Conversions API (الأساسي — Real-time)
- لما tag "purchased" يتضاف → **Purchase event** يتبعت لفيسبوك فوراً
- فيسبوك بيستخدم الـ event في **ad optimization** — يدور على عملاء شبه اللي اشتروا
- بيشتغل **بدون Business Verification** (standard server events مع Pixel)

### الطريقة B: Custom Audiences (تكميلي — Batch)
- بنرفع **أرقام المشترين كـ Custom Audience** في Ads Manager
- بنستخدمها في **Lookalike Audiences** للـ targeting
- بتحتاج **ads_management permission** + **FACEBOOK_ACCESS_TOKEN صالح**

### الطريقة C: WhatsApp-specific CAPI (مؤجل)
- بيربط الـ conversion بالإعلان الأصلي عن طريق **ctwa_clid**
- بيحتاج **whatsapp_business_manage_events** permission (advanced access)
- **مؤجل** لحد ما الـ Business Verification يتقبل

---

## 3. Data Flow

### Flow 1: المودريتور يعمل Tag "purchased"
```
┌─────────────────────────────────────────────────────────────────────┐
│  المودريتور يضغط Tag "✅ اشترى" في chat-panel.tsx                  │
│                           │                                         │
│                           ▼                                         │
│  PATCH /api/whatsapp/conversations                                  │
│  body: { conversationId, action: 'updateTags', tags: [...] }       │
│                           │                                         │
│                           ▼                                         │
│  conversations/route.ts → case 'updateTags':                        │
│    ├── 1. updateConversationTags(id, tags)  ← يحفظ في Firestore    │
│    │                                                                │
│    ├── 2. هل "purchased" في الـ tags الجديدة ومكنش في القديمة؟      │
│    │       └── نعم → sendPurchaseEvent(phone, value, currency)     │
│    │                  ├── Success → { tagsSaved: true, capi: true } │
│    │                  └── Failure → { tagsSaved: true, capi: false }│
│    │                     (الـ tag يتحفظ حتى لو CAPI فشل)           │
│    │                                                                │
│    └── 3. Response → chat-panel.tsx                                 │
│              └── Toast: "تم إرسال event الشراء لفيسبوك ✅"          │
│                  أو Toast: "تم حفظ الـ tag (فيسبوك: خطأ)"          │
└─────────────────────────────────────────────────────────────────────┘
```

### Flow 2: عميل يبعت رسالة من إعلان (ctwa_clid)
```
┌─────────────────────────────────────────────────────────────────────┐
│  WhatsApp Webhook يستقبل رسالة فيها referral object                 │
│  referral: { source_url, ctwa_clid, headline, body }               │
│                           │                                         │
│                           ▼                                         │
│  webhook/route.ts → يستخرج ctwa_clid من referral                   │
│                           │                                         │
│                           ▼                                         │
│  saveInboundMessage() → يحفظ في Firestore:                         │
│    ├── conversation.ctwaClid = "ctwa_clid_value"                   │
│    ├── conversation.source = "ad" (بدل "unknown")                  │
│    └── conversation.referral = { source_url, headline, body }      │
│                                                                     │
│  ──── لاحقاً لما يتعمل Tag "purchased" ────                       │
│                           │                                         │
│                           ▼                                         │
│  sendWhatsAppConversionEvent() ← يستخدم ctwa_clid المحفوظ          │
│  (يربط الـ conversion بالإعلان الأصلي اللي جاب العميل)             │
└─────────────────────────────────────────────────────────────────────┘
```

### Flow 3: مزامنة Custom Audience (يدوي)
```
┌─────────────────────────────────────────────────────────────────────┐
│  Admin يضغط زرار "مزامنة المشترين مع فيسبوك"                      │
│                           │                                         │
│                           ▼                                         │
│  POST /api/facebook-conversions                                     │
│  body: { action: 'sync-audience' }                                  │
│                           │                                         │
│                           ▼                                         │
│  1. يجيب كل conversations اللي فيها tag "purchased"                │
│  2. يجمع أرقام التليفونات                                          │
│  3. يعمل SHA256 hash لكل رقم                                       │
│  4. يبعت الأرقام كـ batch لفيسبوك Custom Audiences API             │
│  5. يرجع: { synced: 47, audienceId: "123..." }                     │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 4. خطوات خارجية (لازم تتعمل يدوياً في Meta Business Manager)

### 🔴 مطلوبة قبل التنفيذ:

| # | الخطوة | المكان | الملاحظات |
|---|--------|--------|----------|
| A | **الحصول على Pixel ID** | [Events Manager](https://business.facebook.com/events_manager2) → Data Sources → Select Pixel → Copy ID | لو مفيش Pixel → Create New → "CVeeez Conversions" |
| B | **إنشاء CAPI Access Token** | Events Manager → Settings → Conversions API → "Generate access token" → ثم اضغط "Manage Integrations" → "Manage" بجانب Conversions API | Token ده مختلف عن `FACEBOOK_ACCESS_TOKEN` — مخصوص للـ CAPI. ⚠️ **مش محتاج App Review أو طلب permissions** — بيتعمل تلقائي |
| C | **تجديد FACEBOOK_ACCESS_TOKEN** | [Business Settings](https://business.facebook.com/settings) → System Users → Generate New Token → حدد permissions: `ads_management`, `ads_read` | التوكن الحالي **منتهي** — لازم يتجدد عشان Custom Audiences |
| D | **إضافة Env Variables في Vercel** | Vercel Dashboard → Settings → Environment Variables | أضف: `META_PIXEL_ID`, `CAPI_ACCESS_TOKEN`، وجدد `FACEBOOK_ACCESS_TOKEN` |

### 🟡 مطلوبة لـ WhatsApp-specific CAPI (مؤجل):

| # | الخطوة | المكان | الملاحظات |
|---|--------|--------|----------|
| E | **طلب permission: `whatsapp_business_manage_events`** | App Dashboard → Permissions & Features → Request | يحتاج Business Verification متقبل |
| F | **إنشاء Dataset** | API call مرة واحدة: `POST graph.facebook.com/v25.0/3872433536385131/dataset` | يرجع `dataset_id` → يتحفظ كـ `WHATSAPP_DATASET_ID` |
| G | **إعادة تقديم Business Verification** | Business Settings → Business Info → Start Verification | الـ verification اترفض في نوفمبر 2024 — لازم يتقدم تاني |
| H | **طلب "Ads Management Standard Access"** | App Dashboard → Features → Request | يحتاج 1500 Marketing API call ناجحة في آخر 15 يوم مع error rate < 10% |

---

## Phase 1: البنية التحتية

### Step 1: تحديث `.env.example`

**ملف**: `src/../.env.example`  
**الحالة**: يضاف عليه env vars جديدة

```env
# === يتضاف في آخر الملف ===

# Facebook Conversions API
META_PIXEL_ID=
CAPI_ACCESS_TOKEN=

# Facebook Custom Audiences (uses FACEBOOK_ACCESS_TOKEN)
FACEBOOK_ACCESS_TOKEN=
FACEBOOK_AD_ACCOUNT_ID=

# WhatsApp-specific CAPI (Phase 4 - optional)
WHATSAPP_DATASET_ID=
```

---

### Step 2: إنشاء `src/lib/facebook-conversions.ts` (ملف جديد)

**الهدف**: Service لإرسال Conversion Events لفيسبوك

**Functions المطلوبة**:

```typescript
// ═══ Utilities ═══

hashData(value: string): string
// - SHA256 hash باستخدام Node.js crypto
// - ينظف الـ input: lowercase, trim, remove non-digits لو phone
// - يرجع hex string

generateEventId(): string
// - UUID v4 أو crypto.randomUUID()
// - لـ Facebook event deduplication

// ═══ Core API ═══

sendConversionEvent(params: {
  eventName: string;           // "Purchase", "Lead", etc.
  eventTime: number;           // Unix timestamp
  eventId: string;             // For deduplication
  userData: {
    phone?: string;            // Pre-hashed
    email?: string;            // Pre-hashed
    firstName?: string;        // Pre-hashed
    lastName?: string;         // Pre-hashed
    country?: string;          // Pre-hashed
  };
  customData?: {
    value?: number;            // Purchase value (EGP)
    currency?: string;         // "EGP"
    content_name?: string;     // e.g., "CV Writing"
  };
  actionSource: string;        // "other" (dashboard) or "business_messaging" (WhatsApp ad)
  messagingChannel?: string;   // "whatsapp" (only for business_messaging)
  ctwaClid?: string;           // Click-to-WhatsApp click ID
  whatsappBusinessAccountId?: string; // WABA ID (only for business_messaging)
}): Promise<{ success: boolean; eventsReceived?: number; messages?: string[] }>
// - POST to https://graph.facebook.com/v25.0/{PIXEL_ID}/events
// - Headers: Bearer {CAPI_ACCESS_TOKEN}
// - Body: { data: [{ event_name, event_time, event_id, user_data, custom_data, action_source }] }
// - Optional: test_event_code parameter for testing

// ═══ Convenience Wrappers ═══

sendPurchaseEvent(params: {
  phone: string;               // Raw phone (will be hashed)
  value?: number;              // Default: 0 (no value specified)
  currency?: string;           // Default: "EGP"
  ctwaClid?: string;           // If available from conversation
}): Promise<{ success: boolean }>
// - Hashes phone
// - Generates eventId
// - Calls sendConversionEvent with eventName: "Purchase"
// - action_source: ctwaClid ? "business_messaging" : "other"
// ⚠️ "website" يحتاج event_source_url + client_user_agent — مش متاحين عندنا
// ⚠️ "other" هو الأنسب لأن الشراء حصل عبر واتساب ومش على موقع

sendLeadEvent(params: {
  phone: string;
}): Promise<{ success: boolean }>
// - Same pattern, eventName: "Lead"
```

**Pattern المستخدم**: نفس pattern الـ `whatsapp-api.ts`:
- Native `fetch` (بدون SDK)
- Bearer token auth
- Error handling مع logging
- **لا يرمي exception** — يرجع `{ success: false }` عشان متعطلش حفظ الـ tag

**مثال الـ API Call**:
```typescript
const response = await fetch(
  `https://graph.facebook.com/v25.0/${META_PIXEL_ID}/events`,
  {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${CAPI_ACCESS_TOKEN}`,
    },
    body: JSON.stringify({
      data: [{
        event_name: 'Purchase',
        event_time: Math.floor(Date.now() / 1000),
        event_id: crypto.randomUUID(),
        action_source: 'other',  // ⚠️ مش 'website' — website يحتاج event_source_url + client_user_agent
        user_data: {
          ph: [hashData(phone)],     // Phone must be in array
          country: [hashData('eg')], // Country code hashed
        },
        custom_data: {
          value: 500,
          currency: 'EGP',
        },
      }],
      // test_event_code: 'TEST12345',  // Uncomment for testing
    }),
  }
);
```

---

### Step 3: إنشاء `src/lib/facebook-audiences.ts` (ملف جديد)

**الهدف**: Service لإدارة Custom Audiences

**Functions المطلوبة**:

```typescript
createCustomAudience(name: string, description: string): Promise<{ id: string } | null>
// - POST to https://graph.facebook.com/v25.0/act_2780653662101043/customaudiences
// - body: { name, description, subtype: "CUSTOM", customer_file_source: "USER_PROVIDED_ONLY" }
// - يستخدم FACEBOOK_ACCESS_TOKEN (مش CAPI token)

addUsersToAudience(audienceId: string, phones: string[]): Promise<{ numReceived: number }>
// - POST to https://graph.facebook.com/v25.0/{audienceId}/users
// - body: { payload: { schema: ["PHONE"], data: phones.map(p => [hashData(p)]) }, customer_consent: true }
// ⚠️ customer_consent: true مطلوب من فيسبوك
// - Batches: 10,000 max per request

removeUsersFromAudience(audienceId: string, phones: string[]): Promise<{ numReceived: number }>
// - DELETE to same endpoint

syncPurchasedClientsAudience(): Promise<{ synced: number; audienceId: string }>
// - يجيب كل conversations اللي فيها tag "purchased" من Firestore
// - يجمع أرقام التليفونات
// - لو مفيش audience → ينشئ واحدة "CVeeez Purchased Customers"
// - يرفع الأرقام
// - يرجع العدد
```

**ملاحظة**: Custom Audiences بتستخدم `FACEBOOK_ACCESS_TOKEN` (Marketing API) مش `CAPI_ACCESS_TOKEN`. التوكن الحالي **منتهي** — لازم يتجدد (الخطوة C في الخطوات الخارجية).

---

## Phase 2: Tag "purchased" + الربط

### Step 4: إضافة tag "purchased" في UI

**ملف 1**: `src/components/whatsapp/chat-panel.tsx`  
**السطور المتأثرة**: ~1291-1310 (مصفوفة الـ tags)

```diff
  {[
    { id: 'vip', label: '⭐ VIP' },
    { id: 'urgent', label: '🔥 عاجل' },
    { id: 'sales', label: '💰 مبيعات' },
    { id: 'support', label: '🛟 دعم' },
    { id: 'inquiry', label: '❓ استفسار' },
+   { id: 'purchased', label: '✅ اشترى' },
  ].map(tag => (
```

**ملف 2**: `src/components/whatsapp/conversation-list.tsx`  
**السطور المتأثرة**: ~102-117 (Tag filter buttons)

```diff
  [
    { id: 'vip', label: '⭐ VIP', color: 'bg-yellow-100 text-yellow-800 ...' },
    { id: 'urgent', label: '🔥 عاجل', color: 'bg-red-100 text-red-800 ...' },
    { id: 'sales', label: '💰 مبيعات', color: 'bg-green-100 text-green-800 ...' },
    { id: 'support', label: '🛟 دعم', color: 'bg-blue-100 text-blue-800 ...' },
+   { id: 'purchased', label: '✅ اشترى', color: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300' },
  ]
```

⚠️ **ملاحظة**: الفلتر في `conversation-list.tsx` حالياً مش فيه `inquiry` — ده pre-existing issue، لكن هنصلحه لما نضيف `purchased`.

---

### Step 5: إنشاء API Route `src/app/api/facebook-conversions/route.ts` (ملف جديد)

**POST handler يدعم 3 actions**:

```typescript
// Action 1: purchase
// body: { action: 'purchase', phone: string, value?: number, currency?: string, ctwaClid?: string }
// → يستدعي sendPurchaseEvent()

// Action 2: lead
// body: { action: 'lead', phone: string }
// → يستدعي sendLeadEvent()

// Action 3: sync-audience
// body: { action: 'sync-audience' }
// → يستدعي syncPurchasedClientsAudience()
```

**Pattern**: نفس `src/app/api/facebook-ads/route.ts`:
- Rate limiting: `rateLimit(getClientIp(request), { maxRequests: 10, windowMs: 60_000 })`
- Error handling: try/catch → 500 response
- JSON response مع status

---

### Step 6: ربط Tag "purchased" بـ Conversion Event

**ملف**: `src/app/api/whatsapp/conversations/route.ts`  
**في case `updateTags`**:

**المنطق التفصيلي**:
```typescript
case 'updateTags': {
  const { tags } = body;
  if (!Array.isArray(tags)) {
    return NextResponse.json({ error: 'tags must be array' }, { status: 400 });
  }

  // 1. جيب الـ conversation الحالي عشان نعرف الـ tags القديمة + رقم التليفون
  const conversation = await getConversation(conversationId);
  const oldTags = conversation?.tags || [];

  // 2. احفظ الـ tags الجديدة (ده بيحصل ALWAYS حتى لو CAPI فشل)
  await updateConversationTags(conversationId, tags);

  // 3. هل "purchased" اتضاف جديد؟
  let capiResult = null;
  const isPurchasedNew = tags.includes('purchased') && !oldTags.includes('purchased');

  if (isPurchasedNew && conversation?.clientPhone) {
    // 4. ابعت Purchase event لفيسبوك (non-blocking error)
    capiResult = await sendPurchaseEvent({
      phone: conversation.clientPhone,
      ctwaClid: conversation.ctwaClid,  // undefined لو مش من إعلان
    });
  }

  return NextResponse.json({
    success: true,
    capiSent: capiResult?.success ?? null,
  });
}
```

**⚠️ قرار مهم**: الـ CAPI call **لا يمنع** حفظ الـ tag. لو فيسبوك رجّع error، الـ tag بيتحفظ عادي والـ response بيقول `capiSent: false`.

**Dependency**: محتاج function `getConversation(id)` — نتأكد إنها موجودة في `whatsapp-firestore.ts`. لو مش موجودة → ننشئها:
```typescript
export async function getConversation(conversationId: string) {
  const db = getDb();
  const doc = await db.collection('whatsapp_conversations').doc(conversationId).get();
  return doc.exists ? { id: doc.id, ...doc.data() } : null;
}
```

---

## Phase 3: حفظ ctwa_clid

### Step 7: تعديل Webhook لحفظ ctwa_clid

**ملف**: `src/app/api/whatsapp/webhook/route.ts`

**التعديل**: في المكان اللي بيستخرج الـ message data، نضيف:

```typescript
// بعد استخراج الـ message من webhook payload:
const message = value.messages?.[0];
const referral = message?.referral || value.referral;

// لو فيه referral → يتمرر لـ saveInboundMessage
// referral structure (من التوثيق الرسمي):
// {
//   "body": "This is a great product",
//   "ctwa_clid": "ARAkLkA8rml...",
//   "headline": "Our new product",
//   "source_id": "1234567890",     // Ad ID
//   "source_type": "ad",           // دايماً "ad"
//   "source_url": "https://fb.me/AAAAA"
// }
```

**ملف**: `src/lib/whatsapp-firestore.ts` → `saveInboundMessage()`

**التعديل**: في إنشاء conversation جديدة:

```diff
  // New conversation document
  {
    clientName: profileName,
    clientPhone: normalizePhone(from),
    lastMessage: preview,
    // ... existing fields ...
-   source: 'unknown',
+   source: referral?.ctwa_clid ? 'ad' : 'unknown',
+   ctwaClid: referral?.ctwa_clid || null,
+   referral: referral ? {
+     sourceUrl: referral.source_url,
+     headline: referral.headline,
+     body: referral.body,
+     sourceId: referral.source_id,     // Ad ID
+     sourceType: referral.source_type, // "ad"
+   } : null,
    createdAt: now,
    updatedAt: now,
  }
```

---

### Step 8: تحديث ConversationItem interface

**ملف**: `src/components/whatsapp/conversation-list.tsx`

```diff
  export interface ConversationItem {
    id: string;
    clientName: string;
    clientPhone: string;
    // ... existing fields ...
    aiPaused?: boolean;
    tags?: string[];
+   ctwaClid?: string;
+   source?: string;
  }
```

---

## Phase 4: Dataset لواتساب (اختياري — مؤجل)

> ⚠️ **الـ Phase ده مؤجل** لحد ما الـ Business Verification يتقبل  
> بيحتاج `whatsapp_business_manage_events` permission (advanced access)

### Step 9: إنشاء Dataset (خطوة خارجية مرة واحدة)

```bash
# API call:
curl -X POST "https://graph.facebook.com/v25.0/3872433536385131/dataset" \
  -H "Authorization: Bearer {WHATSAPP_ACCESS_TOKEN}" \
  -d '{"name": "CVeeez WhatsApp Conversions"}'

# Response:
# { "id": "DATASET_ID_HERE" }

# → أضف في Vercel: WHATSAPP_DATASET_ID=DATASET_ID_HERE
```

### Step 10: تفعيل WhatsApp-specific events في `facebook-conversions.ts`

```typescript
// لما ctwaClid موجود + WHATSAPP_DATASET_ID متوفر:
// بدل POST to /{PIXEL_ID}/events
// → POST to /{DATASET_ID}/events
// مع:
//   action_source: "business_messaging"
//   messaging_channel: "whatsapp"
//
// ⚠️ user_data مختلف عن Standard CAPI:
//   بدل ph: [hashedPhone]
//   بيبقى: whatsapp_business_account_id + ctwa_clid
//
// مثال WhatsApp CAPI payload:
// {
//   data: [{
//     event_name: "Purchase",
//     event_time: 1675999999,
//     action_source: "business_messaging",
//     messaging_channel: "whatsapp",
//     user_data: {
//       whatsapp_business_account_id: "3872433536385131",
//       ctwa_clid: "ARAkLkA8rml..."
//     },
//     custom_data: { currency: "EGP", value: 500 }
//   }]
// }
//
// Events المدعومة لواتساب (14 event):
// Purchase, LeadSubmitted, InitiateCheckout, AddToCart, ViewContent,
// OrderCreated, OrderShipped, OrderDelivered, OrderCanceled, OrderReturned,
// CartAbandoned, QualifiedLead, RatingProvided, ReviewProvided
```

---

## Phase 5: UI + Testing

### Step 11: Toast Notifications في chat-panel.tsx

**المنطق**:
```typescript
// بعد ما الـ PATCH response يرجع:
const result = await response.json();

if (result.capiSent === true) {
  toast.success('تم إرسال event الشراء لفيسبوك ✅');
} else if (result.capiSent === false) {
  toast.warning('تم حفظ الـ tag — لكن إرسال فيسبوك فشل');
}
// لو capiSent === null → tag عادي (مش purchased)، بدون toast خاص
```

### Step 12: زرار Sync في Admin Dashboard

**مكان**: أي صفحة Admin موجودة (أو section جديد)
**UI**:
- زرار "📤 مزامنة المشترين مع فيسبوك"
- يعرض: آخر وقت sync + عدد الأرقام
- يستدعي `POST /api/facebook-conversions { action: 'sync-audience' }`

### Step 13: Testing Checklist

| # | الاختبار | الطريقة | المتوقع |
|---|---------|--------|--------|
| 1 | **TypeScript compilation** | `npx tsc --noEmit` | 0 errors |
| 2 | **Test Event** | أضف `test_event_code` parameter في `sendConversionEvent` → tag "purchased" لمحادثة | Event يظهر في Events Manager → Test Events |
| 3 | **Real Event** | شيل `test_event_code` → tag "purchased" | Event يظهر في Events Manager → Overview |
| 4 | **CAPI Failure Resilience** | حط `META_PIXEL_ID` غلط → tag "purchased" | Tag يتحفظ + toast warning |
| 5 | **Custom Audience Sync** | اضغط زرار Sync | Audience تظهر في Ads Manager → Audiences |
| 6 | **ctwa_clid Saving** | ابعت رسالة من إعلان Click-to-WhatsApp | Conversation يتنشأ مع `source: 'ad'` + `ctwaClid` |
| 7 | **Deduplication** | عمل tag "purchased" مرتين لنفس المحادثة | Event واحد بس (الثاني يتجاهل لأن "purchased" كان موجود) |

---

## 6. الفجوات (Gaps) اللي اتلقت في المراجعة

### 🔴 فجوات حرجة (لازم تتحل):

| # | الفجوة | الحل |
|---|-------|------|
| 1 | **conversation-list.tsx فلتر مالوش tag "purchased"** | Step 4 — يتضاف في الفلتر |
| 2 | **conversation-list.tsx فلتر مالوش tag "inquiry"** | يتضاف مع "purchased" (pre-existing bug) |
| 3 | **`source: 'unknown'` دايماً** | Step 7 — يتغير لـ `'ad'` لما ctwa_clid موجود |
| 4 | **FACEBOOK_ACCESS_TOKEN منتهي** | خطوة خارجية C — لازم يتجدد قبل Custom Audiences |
| 5 | **مفيش `getConversation()` function** | Step 6 — تتنشأ في `whatsapp-firestore.ts` |
| 6 | **`.env.example` مفيهوش Facebook vars** | Step 1 — يتضاف |

### 🔴 تصحيحات من التوثيق الرسمي (تم تطبيقها):

| # | الخطأ الأصلي | التصحيح | المصدر |
|---|-------------|---------|--------|
| A | `action_source: "website"` | تم تغييره لـ `"other"` — `"website"` يحتاج `event_source_url` + `client_user_agent` اللي مش عندنا. `"other"` هو الأنسب لأن الشراء حصل عبر واتساب ومش على موقع | [CAPI Parameters](https://developers.facebook.com/docs/marketing-api/conversions-api/parameters) |
| B | WhatsApp CAPI `user_data` بيستخدم phone hash | تم التوضيح إن WhatsApp CAPI بيستخدم `whatsapp_business_account_id` + `ctwa_clid` بدل `ph: [hash]` | [CAPI Business Messaging](https://developers.facebook.com/docs/marketing-api/conversions-api/business-messaging) |
| C | الـ events المدعومة 11 event | تم تحديثها لـ 14 event — ضاف: `OrderReturned`, `CartAbandoned`, `ReviewProvided` | [CAPI Business Messaging FAQ](https://developers.facebook.com/docs/marketing-api/conversions-api/business-messaging) |
| D | Custom Audiences مفيهوش `customer_consent` | تم إضافة `customer_consent: true` في payload — مطلوب من فيسبوك | [Custom Audiences Docs](https://developers.facebook.com/docs/marketing-api/audiences/guides/custom-audiences) |
| E | WhatsApp CAPI يحتاج permission واحد | يحتاج 3 حاجات: `whatsapp_business_management` + `whatsapp_business_manage_events` + "Ads Management Standard Access" (1500 API call في 15 يوم) | [CAPI Business Messaging](https://developers.facebook.com/docs/marketing-api/conversions-api/business-messaging) |
| F | `test_event_code` events مش بتتسجل | ⚠️ خطأ شائع — Events المبعوتة بـ `test_event_code` **بتتسجل فعلاً** وبتأثر على الإعلانات. مش test فقط | [Using the API](https://developers.facebook.com/docs/marketing-api/conversions-api/using-the-api) |

### 🟡 فجوات تصميمية (اتخذت قرارات فيها):

| # | الفجوة | القرار |
|---|-------|--------|
| 7 | **Purchase value/currency مش معروف** | Default: `value: 0`, `currency: 'EGP'` — فيسبوك بيقبل Purchase بدون value. ممكن لاحقاً نضيف dialog يسأل المودريتور |
| 8 | **Event deduplication** | `eventId = crypto.randomUUID()` + check إن "purchased" مكنش في الـ tags القديمة |
| 9 | **Error isolation** | CAPI failure ≠ tag save failure. Tag بيتحفظ ALWAYS |
| 10 | **Rate limiting** | 10 req/min لـ facebook-conversions route |

### 🟢 تحسينات مستقبلية (مش في الخطة دي):

| # | التحسين | الملاحظة |
|---|--------|---------|
| 11 | **Tag "qualified_lead" → Lead event** | ممكن يتضاف لاحقاً بنفس الـ pattern |
| 12 | **Auto-sync cron job** | Audience sync يبقى أسبوعي تلقائي |
| 13 | **Purchase value dialog** | المودريتور يدخل المبلغ لما يعمل tag "purchased" |
| 14 | **Conversion dashboard** | صفحة تعرض عدد الـ events المبعوتة + success rate |
| 15 | **Offline conversions upload** | Bulk upload لعمليات شراء قديمة |

---

## 7. قرارات التصميم

| القرار | السبب |
|--------|-------|
| **Native `fetch` بدون Facebook SDK** | أبسط، أخف، مفيش dependency إضافي — نفس pattern `whatsapp-api.ts` |
| **Purchase event بس في الأول** | نركز على الـ value الأكبر — بعدين نوسع |
| **Tag "purchased" هو الـ trigger** | المودريتور هو اللي يقرر — مفيش auto-detection |
| **CAPI failure = non-blocking** | المستخدم متضررش لو فيسبوك down |
| **Standard CAPI أولاً (Pixel)** | بيشتغل بدون Business Verification |
| **WhatsApp CAPI مؤجل** | محتاج advanced permissions + verification |
| **Default value = 0** | أحسن من منع الـ event — فيسبوك بيقبله |
| **SHA256 في server فقط** | الأرقام ممكن تتسرب لو اتبعتت unhashed |

---

## 8. خريطة الملفات

### ملفات جديدة (تتنشأ):
| الملف | الوصف |
|-------|-------|
| `src/lib/facebook-conversions.ts` | Conversions API service — hashing + event sending |
| `src/lib/facebook-audiences.ts` | Custom Audiences service — create + sync |
| `src/app/api/facebook-conversions/route.ts` | API route — purchase, lead, sync-audience |

### ملفات موجودة (تتعدل):
| الملف | التعديل |
|-------|---------|
| `src/app/api/whatsapp/conversations/route.ts` | Step 6 — إضافة CAPI call في case `updateTags` + import `getConversation` |
| `src/app/api/whatsapp/webhook/route.ts` | Step 7 — استخراج referral/ctwa_clid وتمريره |
| `src/lib/whatsapp-firestore.ts` | Step 7 — حفظ ctwaClid في conversation + إنشاء `getConversation()` |
| `src/components/whatsapp/chat-panel.tsx` | Step 4 — إضافة tag + Step 11 — toast |
| `src/components/whatsapp/conversation-list.tsx` | Step 4 — إضافة فلتر + Step 8 — interface |
| `.env.example` | Step 1 — إضافة Facebook env vars |

### ملفات مش بتتغير:
| الملف | السبب |
|-------|-------|
| `src/lib/facebook-ads-service.ts` | Client-side read-only — مالهوش علاقة |
| `src/app/api/facebook-ads/route.ts` | Read-only ad insights — مالهوش علاقة |
| `src/lib/whatsapp-api.ts` | بيبعت رسائل — مش events |

---

## 9. التحقق والاختبار

### قبل الـ Deploy:
```bash
# TypeScript compilation check
npx tsc --noEmit

# Check env vars configured
echo $META_PIXEL_ID  # should have value
echo $CAPI_ACCESS_TOKEN  # should have value
```

### Test Mode:
1. في `facebook-conversions.ts` → أضف `test_event_code: 'TEST12345'` في الـ body
2. عمل tag "purchased" لأي محادثة
3. روح Events Manager → Test Events → شوف الـ event
4. ⚠️ **انتبه**: Events المبعوتة بـ `test_event_code` **بتتسجل فعلاً** وبتأثر على الإعلانات — مش تجريبية فقط!

### Production Mode:
1. شيل `test_event_code`
2. Deploy
3. عمل tag "purchased" حقيقي
4. Events Manager → Overview → شوف الـ events

---

## 10. مراجع API

### Conversions API:
- **Endpoint**: `POST https://graph.facebook.com/v25.0/{PIXEL_ID}/events`
- **Auth**: Bearer token (CAPI_ACCESS_TOKEN)
- **Body**: `{ data: [{ event_name, event_time, event_id, action_source, user_data, custom_data }] }`
- **Rate Limit**: لا يوجد (practically unlimited for server events)
- **Docs**: https://developers.facebook.com/docs/marketing-api/conversions-api

### Custom Audiences:
- **Create**: `POST https://graph.facebook.com/v25.0/act_{AD_ACCOUNT_ID}/customaudiences`
- **Add Users**: `POST https://graph.facebook.com/v25.0/{AUDIENCE_ID}/users`
- **Auth**: Bearer token (FACEBOOK_ACCESS_TOKEN — needs `ads_management` permission)
- **Batch Size**: Max 10,000 records per request
- **Docs**: https://developers.facebook.com/docs/marketing-api/audiences/guides/custom-audiences

### WhatsApp-specific CAPI (Phase 4):
- **Endpoint**: `POST https://graph.facebook.com/v25.0/{DATASET_ID}/events`
- **Required fields**: `action_source: "business_messaging"`, `messaging_channel: "whatsapp"`
- **Required user_data**: `whatsapp_business_account_id` + `ctwa_clid` (بدل الـ phone hash)
- **Permission**: `whatsapp_business_management` + `whatsapp_business_manage_events` (كلاهما advanced access)
- **متطلب إضافي**: "Ads Management Standard Access" feature — يحتاج 1500 successful Marketing API call في آخر 15 يوم مع error rate أقل من 10%
- **Docs**: https://developers.facebook.com/docs/marketing-api/conversions-api/business-messaging

### User Data Hashing (SHA256):
```
Phone: +201143945797 → remove +, lowercase → "201143945797" → SHA256
Email: User@Example.com → lowercase, trim → "user@example.com" → SHA256
Country: "EG" → lowercase → "eg" → SHA256
```

---

## ترتيب التنفيذ المقترح

```
الخطوات الخارجية (A, B, C, D) ← لازم الأول
         │
         ▼
Phase 1: Step 1 (env) → Step 2 (conversions.ts) → Step 3 (audiences.ts)
         │
         ▼
Phase 2: Step 4 (UI tags) → Step 5 (API route) → Step 6 (connect tag→event)
         │
         ▼
Phase 3: Step 7 (webhook ctwa_clid) → Step 8 (interface)
         │
         ▼
Phase 5: Step 11 (toasts) → Step 12 (admin sync) → Step 13 (testing)
         │
         ▼
Phase 4: Steps 9-10 (بعد Business Verification)
```
