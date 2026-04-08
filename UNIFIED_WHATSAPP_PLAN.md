# خطة توحيد واجهة الواتساب — دمج Cveeez + PromptMaster في صفحة واحدة

> **ملف مرجعي** — كل التفاصيل التقنية والخطوات المطلوبة لدمج محادثات خط المبيعات (PromptMaster) في صفحة الواتساب الرئيسية
> تاريخ الإنشاء: 8 أبريل 2026

---

## 🎯 الهدف

بدل ما يكون فيه صفحتين واتساب منفصلتين (واحدة لـ Cveeez وواحدة لـ PromptMaster)، ندمجهم في **صفحة واحدة** مع:

1. **كل محادثات الخطين** تظهر في قائمة واحدة مع ألوان مختلفة
2. **نفس الفيتشرز** بتاعت واتساب Cveeez تتكرر لواتساب PromptMaster
3. **بعض الفيتشرز تتقفل** لمحادثات PromptMaster (زي تسجيل التاسكات)
4. **زرار "تسجيل بيع"** يظهر بس في محادثات PromptMaster
5. **AI مختلف** لكل خط (Claude للمبيعات، Genkit/Groq للـ CV)
6. **صفحة واتساب المبيعات المنفصلة تترفع** من الـ sidebar ويتبقى صفحة واحدة بس

---

## 📊 تحليل الوضع الحالي (Audit كامل)

### ملفات النظام الحالي وأحجامها

| الملف | الأسطر | الوظيفة |
|-------|--------|---------|
| `src/components/whatsapp/chat-panel.tsx` | 1979 | لوحة الشات الرئيسية — 25+ متغير حالة، 15+ مكون فرعي |
| `src/components/whatsapp/conversation-list.tsx` | 285 | قائمة المحادثات — 22 حقل، 9 تاجات، فلترة بالحالة والتاج |
| `src/app/dashboard/whatsapp/page.tsx` | 418 | صفحة الواتساب الرئيسية — 14 متغير حالة |
| `src/app/api/whatsapp/send/route.ts` | 145 | API إرسال الرسائل — يدعم 9 أنواع رسائل |
| `src/lib/whatsapp-firestore.ts` | 1322 | خدمة Firestore الرئيسية — 30+ دالة مصدرة |
| `src/components/dashboard/sidebar.tsx` | 505 | الشريط الجانبي — فيه عنصرين واتساب حالياً |
| `src/components/whatsapp-sales/sales-chat-panel.tsx` | 592 | لوحة شات المبيعات — نص فقط + AI |
| `src/components/whatsapp-sales/sales-conversation-list.tsx` | 177 | قائمة محادثات المبيعات — بسيطة |
| `src/app/dashboard/whatsapp-sales/page.tsx` | 208 | صفحة واتساب المبيعات المنفصلة |
| `src/lib/whatsapp-sales-api.ts` | 161 | API wrapper للمبيعات |
| `src/lib/whatsapp-sales-firestore.ts` | 370 | Firestore CRUD للمبيعات |

### فيتشرز الشات الرئيسي (chat-panel.tsx — 1979 سطر)

| # | الفيتشر | متاح لـ Cveeez | متاح لـ PromptMaster | ملاحظة |
|---|---------|----------------|---------------------|--------|
| 1 | إرسال نص | ✅ | ✅ | |
| 2 | رفع ملفات (صور/فيديو/PDF عبر R2) | ✅ | ✅ | |
| 3 | تسجيل صوتي | ✅ | ✅ | |
| 4 | Template Picker | ✅ | ✅ | يجيب Templates حسب الـ WABA |
| 5 | Quick Replies | ✅ | ✅ | مجموعة ردود مختلفة حسب channel |
| 6 | Emoji Picker | ✅ | ✅ | |
| 7 | CTA URL Button | ✅ | ✅ | |
| 8 | List Message Builder | ✅ | ✅ | |
| 9 | AI Suggestions | ✅ (Genkit/Groq) | ✅ (Claude Haiku 4.5) | API مختلف |
| 10 | Internal Notes | ✅ | ✅ | |
| 11 | Transfer Dialog | ✅ | ✅ | |
| 12 | تسجيل Tasks | ✅ | ❌ | مش منطقي من محادثة بيع |
| 13 | بيانات العميل | ✅ | ✅ | نفس الـ sidebar |
| 14 | Read Receipts (✓✓) | ✅ | ✅ | |
| 15 | Delivered/Read Status | ✅ | ✅ | |
| 16 | **تسجيل بيع** | ❌ | ✅ | **زرار جديد** — يفتح dialog لتسجيل البيع |

### Firestore Collections

| Collection | الخط | الوظيفة |
|-----------|------|---------|
| `whatsapp_conversations` | Cveeez | محادثات الخط الرئيسي |
| `whatsapp_messages` | Cveeez | رسائل الخط الرئيسي |
| `sales_whatsapp_conversations` | PromptMaster | محادثات خط المبيعات |
| `sales_whatsapp_messages` | PromptMaster | رسائل خط المبيعات |
| `sales_ai_suggestions` | PromptMaster | اقتراحات AI من Claude |

### API Endpoints الحالية

| Endpoint | الوظيفة | يخدم أي خط |
|----------|---------|------------|
| `POST /api/whatsapp/send` | إرسال رسالة | Cveeez فقط |
| `POST /api/whatsapp/send-sales` | إرسال رسالة مبيعات | PromptMaster فقط |
| `POST /api/whatsapp/webhook` | استقبال webhook الرئيسي | Cveeez |
| `POST /api/whatsapp/webhook-sales` | استقبال webhook المبيعات | PromptMaster |
| `POST /api/whatsapp/ai` | اقتراح AI (Genkit) | Cveeez |
| `POST /api/whatsapp/sales-ai-suggest` | اقتراح AI (Claude) | PromptMaster |
| `GET /api/whatsapp/sales-ai-suggestion` | جلب اقتراح محفوظ | PromptMaster |
| `POST /api/whatsapp/upload-send` | رفع + إرسال ملف | Cveeez فقط |
| `GET /api/whatsapp/templates` | جلب Templates | Cveeez فقط |

---

## 🏗️ خطة التنفيذ — 7 مراحل

### المرحلة 1: Channel Configuration (ملف جديد)

**ملف جديد:** `src/lib/channel-config.ts`

```typescript
export type WhatsAppChannel = 'cveeez' | 'promptmaster';

export interface ChannelConfig {
  id: WhatsAppChannel;
  label: string;
  labelEn: string;
  color: string;           // اللون الأساسي
  bgColor: string;         // لون الخلفية
  borderColor: string;     // لون البوردر
  badgeColor: string;      // لون البادج
  textColor: string;       // لون النص
  // Collections
  conversationsCollection: string;
  messagesCollection: string;
  // API endpoints
  sendEndpoint: string;
  aiEndpoint: string;
  uploadEndpoint: string;
  // AI
  aiProvider: 'genkit' | 'claude';
  // Features
  enableTasks: boolean;
  enableRegisterSale: boolean;
}

export const CHANNELS: Record<WhatsAppChannel, ChannelConfig> = {
  cveeez: {
    id: 'cveeez',
    label: 'سيفيز',
    labelEn: 'Cveeez',
    color: '#3B82F6',           // أزرق
    bgColor: '#EFF6FF',
    borderColor: '#BFDBFE',
    badgeColor: 'bg-blue-100 text-blue-800',
    textColor: 'text-blue-600',
    conversationsCollection: 'whatsapp_conversations',
    messagesCollection: 'whatsapp_messages',
    sendEndpoint: '/api/whatsapp/send',
    aiEndpoint: '/api/whatsapp/ai',
    uploadEndpoint: '/api/whatsapp/upload-send',
    aiProvider: 'genkit',
    enableTasks: true,
    enableRegisterSale: false,
  },
  promptmaster: {
    id: 'promptmaster',
    label: 'برومبت ماستر',
    labelEn: 'PromptMaster',
    color: '#F97316',           // برتقالي
    bgColor: '#FFF7ED',
    borderColor: '#FED7AA',
    badgeColor: 'bg-orange-100 text-orange-800',
    textColor: 'text-orange-600',
    conversationsCollection: 'sales_whatsapp_conversations',
    messagesCollection: 'sales_whatsapp_messages',
    sendEndpoint: '/api/whatsapp/send-sales',
    aiEndpoint: '/api/whatsapp/sales-ai-suggest',
    uploadEndpoint: '/api/whatsapp/upload-send-sales',
    aiProvider: 'claude',
    enableTasks: false,
    enableRegisterSale: true,
  },
};

export function getChannelConfig(channel: WhatsAppChannel): ChannelConfig {
  return CHANNELS[channel];
}
```

**الهدف:** ملف مركزي فيه كل إعدادات كل خط — ألوان، collections، endpoints، features مفعلة/مقفولة. كل المكونات هتستخدم الملف ده بدل hardcoding.

---

### المرحلة 2: دمج المحادثات في صفحة واحدة

**ملف معدل:** `src/app/dashboard/whatsapp/page.tsx` (418 سطر)

**التعديلات:**
1. إضافة **listener ثاني** على `sales_whatsapp_conversations`
2. **دمج** القائمتين في state واحد مع إضافة `channel` property لكل محادثة
3. **ترتيب** حسب `lastMessageTime` (أحدث محادثة أولاً بغض النظر عن الخط)
4. إضافة **فلتر** بالقناة (الكل / Cveeez / PromptMaster)
5. تمرير `channel` للـ `ChatPanel` لما المستخدم يختار محادثة

**الـ State الجديد:**
```typescript
const [channelFilter, setChannelFilter] = useState<'all' | 'cveeez' | 'promptmaster'>('all');
const [salesConversations, setSalesConversations] = useState<ConversationItem[]>([]);

// دمج المحادثتين
const allConversations = useMemo(() => {
  const cv = conversations.map(c => ({ ...c, channel: 'cveeez' as const }));
  const sales = salesConversations.map(c => ({ ...c, channel: 'promptmaster' as const }));
  const merged = [...cv, ...sales];
  
  // ترتيب بالوقت
  merged.sort((a, b) => (b.lastMessageTime?.seconds || 0) - (a.lastMessageTime?.seconds || 0));
  
  // فلترة
  if (channelFilter !== 'all') {
    return merged.filter(c => c.channel === channelFilter);
  }
  return merged;
}, [conversations, salesConversations, channelFilter]);
```

**ملف معدل:** `src/components/whatsapp/conversation-list.tsx` (285 سطر)

**التعديلات:**
1. كل محادثة يظهر عليها **بادج ملون** (أزرق لـ Cveeez / برتقالي لـ PromptMaster)
2. **خط ملون على الشمال** (left border) بلون القناة
3. أزرار **فلترة** أعلى القائمة (الكل | سيفيز | برومبت ماستر)
4. **الاسم** يظهر بجانبه أيقونة القناة

**شكل المحادثة في القائمة:**
```
┌──────────────────────────────┐
│ 🟠 █ أحمد محمد    [برومبت]  │  ← بادج برتقالي + خط برتقالي
│     السلام عليكم...          │
│     منذ 5 دقائق     •2      │  ← عداد الرسائل غير المقروءة
├──────────────────────────────┤
│ 🔵 █ سارة أحمد    [سيفيز]   │  ← بادج أزرق + خط أزرق
│     عايزة أبعت السي فـ...    │
│     منذ 15 دقيقة    •1      │
└──────────────────────────────┘
```

---

### المرحلة 3: الشات بانل — Channel-Aware (الأصعب)

**ملف معدل:** `src/components/whatsapp/chat-panel.tsx` (1979 سطر)

**هنا المحور الرئيسي.** الشات بانل الحالي فيه 1979 سطر و25+ متغير حالة. بدل ما نعمل copy كامل، هنعدل الـ existing panel ليكون channel-aware.

**التعديلات الرئيسية:**

#### 3.1 Props جديدة
```typescript
interface ChatPanelProps {
  // ... الحالي
  channel: WhatsAppChannel;           // ← جديد
  channelConfig: ChannelConfig;       // ← جديد
}
```

#### 3.2 Routing الرسائل حسب القناة
```typescript
// حالياً:
const response = await fetch('/api/whatsapp/send', { ... });

// بعد التعديل:
const response = await fetch(channelConfig.sendEndpoint, { ... });
```

**كل الأماكن في الكود اللي فيها fetch لـ API لازم تتعدل:**

| الموقع في الكود | حالياً | بعد التعديل |
|-----------------|--------|------------|
| إرسال نص | `/api/whatsapp/send` | `channelConfig.sendEndpoint` |
| رفع ملف | `/api/whatsapp/upload-send` | `channelConfig.uploadEndpoint` |
| AI suggestion | `/api/whatsapp/ai` | `channelConfig.aiEndpoint` |
| جلب رسائل | `whatsapp_messages` collection | `channelConfig.messagesCollection` |

#### 3.3 إخفاء/إظهار فيتشرز حسب القناة
```typescript
// تسجيل Tasks — يظهر بس لـ Cveeez
{channelConfig.enableTasks && (
  <Button onClick={handleCreateTask}>تسجيل مهمة</Button>
)}

// تسجيل بيع — يظهر بس لـ PromptMaster
{channelConfig.enableRegisterSale && (
  <Button onClick={handleRegisterSale} className="bg-orange-500">
    تسجيل بيع
  </Button>
)}
```

#### 3.4 ألوان الرسائل حسب القناة
```typescript
// فقاعة الرسالة الصادرة
<div className={cn(
  "rounded-lg p-3",
  channel === 'cveeez' ? "bg-blue-500 text-white" : "bg-orange-500 text-white"
)}>
```

#### 3.5 Header الشات
```typescript
// Header يظهر اسم القناة + لون
<div className={cn("flex items-center gap-2", channelConfig.textColor)}>
  <span className={cn("px-2 py-0.5 rounded text-xs", channelConfig.badgeColor)}>
    {channelConfig.label}
  </span>
  <span>{conversationName}</span>
</div>
```

---

### المرحلة 4: تعديل APIs لدعم القنوات

#### 4.1 تعديل `/api/whatsapp/send/route.ts`

**الفكرة:** بدل ما يكون فيه endpoint منفصل `/api/whatsapp/send-sales`، نخلي `/api/whatsapp/send` يقبل parameter اسمه `channel`.

```typescript
// حالياً:
const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
const token = process.env.WHATSAPP_ACCESS_TOKEN;

// بعد التعديل:
const channel = body.channel || 'cveeez';
const phoneNumberId = channel === 'promptmaster' 
  ? process.env.SALES_WHATSAPP_PHONE_NUMBER_ID 
  : process.env.WHATSAPP_PHONE_NUMBER_ID;
const token = channel === 'promptmaster'
  ? process.env.SALES_WHATSAPP_ACCESS_TOKEN
  : process.env.WHATSAPP_ACCESS_TOKEN;
```

**ملاحظة:** ممكن نخلي الـ endpoints المنفصلة شغالة كـ fallback لحد ما نتأكد إن كله تمام.

#### 4.2 تعديل `/api/whatsapp/upload-send/route.ts`
نفس الفكرة — يقبل `channel` parameter ويختار الـ credentials المناسبة.

#### 4.3 Templates API
```typescript
// GET /api/whatsapp/templates?channel=promptmaster
// يجيب templates من الـ WABA الصحيح
const wabaId = channel === 'promptmaster'
  ? process.env.SALES_WHATSAPP_BUSINESS_ACCOUNT_ID
  : process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
```

---

### المرحلة 5: زرار "تسجيل بيع" (Register Sale)

**ملف جديد:** `src/components/whatsapp/register-sale-dialog.tsx`

**الوظيفة:** Dialog يظهر لما تدوس "تسجيل بيع" في محادثة PromptMaster.

**الحقول:**
| الحقل | النوع | الوصف |
|-------|------|-------|
| اسم العميل | text | يتملى تلقائي من المحادثة |
| رقم العميل | text | يتملى تلقائي |
| الباقة | select | أساسية / متقدمة / VIP |
| السعر الأصلي | number | يتملى تلقائي من الباقة |
| كود خصم | text | مثل AI56 |
| المبلغ النهائي | number | يتحسب تلقائي |
| طريقة الدفع | select | فودافون كاش / محفظة إلكترونية / Kashier |
| حالة الدفع | select | في الانتظار / مدفوع |
| ملاحظات | textarea | اختياري |

**يحفظ في:** Firestore collection `sales`

---

### المرحلة 6: تنظيف الـ Sidebar

**ملف معدل:** `src/components/dashboard/sidebar.tsx` (505 سطر)

**التعديلات:**
1. **حذف** عنصر "واتساب المبيعات" المنفصل من الـ sidebar
2. **تعديل** بادج عنصر "واتساب" ليشمل مجموع الرسائل غير المقروءة من الخطين
3. **البادج** يكون بلونين: أزرق + برتقالي (أو رقم واحد مجمع)

```
Before:                          After:
├── 💬 واتساب (3)               ├── 💬 واتساب (5) ← مجموع الخطين
├── 🛒 واتساب المبيعات (2)      │
```

---

### المرحلة 7: التصميم المرئي

**ألوان القنوات:**

| العنصر | Cveeez | PromptMaster |
|--------|--------|-------------|
| اللون الأساسي | `#3B82F6` (أزرق) | `#F97316` (برتقالي) |
| فقاعة صادرة | أزرق | برتقالي |
| فقاعة واردة | رمادي فاتح | رمادي فاتح |
| خط يسار المحادثة | أزرق | برتقالي |
| بادج القناة | `bg-blue-100 text-blue-800` | `bg-orange-100 text-orange-800` |
| Header | أزرق | برتقالي |
| زرار AI | أزرق | برتقالي |

---

## 📁 ملخص الملفات

### ملفات جديدة (3)
| # | الملف | الوظيفة |
|---|-------|---------|
| 1 | `src/lib/channel-config.ts` | إعدادات القنوات (ألوان، endpoints، collections، features) |
| 2 | `src/components/whatsapp/register-sale-dialog.tsx` | Dialog تسجيل بيع جديد |
| 3 | `src/components/whatsapp/channel-filter.tsx` | مكون فلترة القنوات (اختياري — ممكن inline) |

### ملفات معدلة (9)
| # | الملف | التعديل |
|---|-------|---------|
| 1 | `src/app/dashboard/whatsapp/page.tsx` | listener ثاني + دمج + channel filter |
| 2 | `src/components/whatsapp/conversation-list.tsx` | بادج قناة + لون + فلتر |
| 3 | `src/components/whatsapp/chat-panel.tsx` | channel-aware routing + features toggle + colors |
| 4 | `src/app/api/whatsapp/send/route.ts` | يقبل channel param + routing credentials |
| 5 | `src/app/api/whatsapp/upload-send/route.ts` | نفس — channel param |
| 6 | `src/app/api/whatsapp/templates/route.ts` | يجيب templates حسب WABA |
| 7 | `src/components/dashboard/sidebar.tsx` | حذف عنصر المبيعات + دمج البادج |
| 8 | `src/lib/types.ts` | إضافة WhatsAppChannel type + Sale interface |
| 9 | `firestore.rules` | إضافة rules لـ collection `sales` |

### ملفات هتتحذف/تتعطل بعد الدمج (3)
| # | الملف | السبب |
|---|-------|------|
| 1 | `src/app/dashboard/whatsapp-sales/page.tsx` | صفحة المبيعات المنفصلة — مش محتاجينها |
| 2 | `src/components/whatsapp-sales/sales-chat-panel.tsx` | الشات هيكون في الـ main chat panel |
| 3 | `src/components/whatsapp-sales/sales-conversation-list.tsx` | القائمة هتكون في الـ main list |

> **ملاحظة:** مش هنحذفهم فعلياً — هنسيبهم كـ backup لحد ما نتأكد إن كله شغال.

---

## 🔄 ترتيب التنفيذ (9 خطوات)

| # | الخطوة | يعتمد على | التعقيد |
|---|--------|----------|---------|
| 1 | إنشاء `channel-config.ts` | — | 🟢 سهل |
| 2 | تعديل `types.ts` | 1 | 🟢 سهل |
| 3 | تعديل `/api/whatsapp/send` لدعم channel | 1 | 🟡 متوسط |
| 4 | تعديل `/api/whatsapp/upload-send` لدعم channel | 1 | 🟡 متوسط |
| 5 | تعديل `whatsapp/page.tsx` — dual listener + merge | 1 | 🟡 متوسط |
| 6 | تعديل `conversation-list.tsx` — channel badge + filter | 1, 5 | 🟡 متوسط |
| 7 | تعديل `chat-panel.tsx` — channel-aware | 1, 3, 4 | 🔴 معقد |
| 8 | إنشاء `register-sale-dialog.tsx` | 7 | 🟡 متوسط |
| 9 | تعديل `sidebar.tsx` — merge badges | 5 | 🟢 سهل |

---

## ⚠️ نقاط مهمة

### 1. الـ chat-panel.tsx هو الأصعب
- 1979 سطر كود
- 25+ متغير حالة
- 15+ مكون فرعي (templates, voice, emoji, uploads, AI, notes, transfer, ...)
- لازم نعدل بحرص — أي غلطة ممكن تكسر الفيتشرز الموجودة

### 2. الـ Collections مفصولة — وده مقصود
- `whatsapp_conversations` + `whatsapp_messages` → Cveeez
- `sales_whatsapp_conversations` + `sales_whatsapp_messages` → PromptMaster
- **مفصولين عن قصد** عشان الأمان والأداء
- الدمج بيحصل **في الواجهة فقط** (client-side merge)

### 3. الـ Webhooks هيفضلوا منفصلين
- `/api/whatsapp/webhook` → بيستقبل رسائل Cveeez
- `/api/whatsapp/webhook-sales` → بيستقبل رسائل PromptMaster
- **مش هنغير ده** — كل webhook له Meta App مختلف بـ App Secret مختلف
- الدمج **في الواجهة فقط**

### 4. الـ AI backend مختلف لكل خط
- Cveeez → Genkit (Google) / Groq (Llama)
- PromptMaster → Claude Haiku 4.5 (Anthropic)
- الـ chat-panel يختار الـ AI endpoint حسب الـ `channelConfig.aiEndpoint`

### 5. بيانات Meta Apps

| البيان | Cveeez | PromptMaster |
|--------|--------|-------------|
| واتساب WABA ID | `3872433536385131` | `1534185638063006` |
| Phone Number ID | `1045980535265356` | `1062603450269270` |
| Meta App ID | — | `247647044949481858` |
| App Secret | — | `6360a616daab631d81c3c3677094d0a2` |
| Verify Token | — | `promptmaster_sales_wh_2026` |

---

## 🔐 Environment Variables المطلوبة

```env
# Cveeez (موجودين بالفعل)
WHATSAPP_PHONE_NUMBER_ID="1045980535265356"
WHATSAPP_ACCESS_TOKEN="..."
WHATSAPP_BUSINESS_ACCOUNT_ID="3872433536385131"

# PromptMaster (موجودين بالفعل)
SALES_WHATSAPP_PHONE_NUMBER_ID="1062603450269270"
SALES_WHATSAPP_ACCESS_TOKEN="..."
SALES_WHATSAPP_BUSINESS_ACCOUNT_ID="1534185638063006"
META_SALES_APP_SECRET="6360a616daab631d81c3c3677094d0a2"

# Claude AI (موجود بالفعل)
ANTHROPIC_API_KEY="sk-ant-..."
```

---

## 🧪 خطة الاختبار

1. **تشغيل local:** `npm run dev` — التأكد إن مفيش أخطاء compile
2. **فتح صفحة الواتساب:** التأكد إن المحادثات من الخطين ظاهرة
3. **فلتر القنوات:** اختبار فلتر "الكل" / "سيفيز" / "برومبت ماستر"
4. **فتح محادثة Cveeez:** التأكد إن كل الفيتشرز شغالة + زرار Tasks ظاهر
5. **فتح محادثة PromptMaster:** التأكد إن الفيتشرز شغالة + Tasks مخفي + زرار "تسجيل بيع" ظاهر + الألوان برتقالي
6. **إرسال رسالة من كل خط:** التأكد إن الـ routing صحيح
7. **AI:** التأكد إن Cveeez يستخدم Genkit و PromptMaster يستخدم Claude
8. **Deploy على Vercel:** `npx vercel --prod`

---

## 📊 ما تم إنجازه حتى الآن

| المهمة | الحالة |
|--------|--------|
| نشر الكود على Vercel | ✅ شغال |
| تسجيل webhook على Meta | ✅ شغال |
| Firestore security rules | ✅ مضافة ومنشورة |
| Firestore composite indexes | ✅ مضافة ومنشورة |
| اختبار webhook (POST + HMAC) | ✅ يرجع 200 |
| المحادثات تظهر في الداشبورد | ✅ شغالة |
| Claude AI button | ✅ شغال |
| كتابة خطة التوحيد | ✅ هذا الملف |
| تنفيذ خطة التوحيد | ⏳ في الانتظار |

---

> **الخطوة التالية:** الموافقة على الخطة ثم البدء بالتنفيذ من المرحلة 1 (channel-config.ts)
