# خطة تنفيذ ميزة "بدء محادثة جديدة" — Start New Conversation

## ملخص الميزة
إضافة زر "محادثة جديدة" يسمح للمودريتور بإدخال رقم هاتف وبدء محادثة مع عميل جديد عبر إرسال رسالة Template — تعمل على كلا القناتين (Cveeez + PromptMaster).

---

## اشتراطات Meta (WhatsApp Cloud API)

### 1. الرسالة الأولى لازم تكون Template
- **Meta لا تسمح** بإرسال رسالة نصية عادية لرقم لم يراسلك من قبل.
- **يجب** إرسال Template Message معتمد (Approved) كأول رسالة.
- بعد ما العميل يرد، تتفتح Customer Service Window لمدة 24 ساعة — وقتها تقدر ترسل أي نوع رسالة (نص، صورة، مستند، إلخ).

### 2. Customer Service Window (نافذة 24 ساعة)
- تتفتح لما **العميل يرسلك رسالة** أو يرد على رسالتك.
- لو مفيش نافذة مفتوحة → **فقط Template messages** مسموحة.
- لو في نافذة مفتوحة → كل أنواع الرسائل مجانية (ما عدا Marketing templates).

### 3. التسعير (اعتباراً من يوليو 2025)
- **Template messages**: مدفوعة (حسب النوع: marketing / utility / authentication) والدولة.
- **رسائل غير Template** داخل الـ CSW: **مجانية**.
- **Utility templates** داخل الـ CSW: **مجانية**.

### 4. تنسيق رقم الهاتف
- يجب إرسال الرقم بالصيغة الدولية بالأرقام فقط (بدون +): مثال `201012345678`
- Meta توصي بتضمين كود الدولة دائماً لتجنب توصيل الرسالة لرقم خاطئ.

---

## تحليل الكود الموجود

### ✅ البنية التحتية جاهزة بالفعل:
1. **`saveOutboundMessage()`** في `whatsapp-firestore.ts` — **بيعمل upsert**: لو المحادثة مش موجودة، بينشئها تلقائي.
2. **`saveSalesOutboundMessage()`** في `whatsapp-sales-firestore.ts` — نفس السلوك.
3. **Template picker** (`template-picker.tsx`) — موجود ويدعم القناتين.
4. **Send APIs** (`/api/whatsapp/send` و `/api/whatsapp/send-sales`) — بيبعتوا Templates.
5. **Channel config** (`channel-config.ts`) — بيوجّه كل قناة للـ endpoint الصحيح.

### ❌ اللي ناقص:
1. **زر "محادثة جديدة"** في الـ UI.
2. **Dialog لإدخال رقم الهاتف** + اختيار Template.
3. **بعد الإرسال** → إنشاء المحادثة في Firestore → اختيارها في القائمة تلقائي.

---

## خطة التنفيذ التفصيلية

### المرحلة 1: إنشاء `NewConversationDialog` Component

**ملف جديد**: `src/components/whatsapp/new-conversation-dialog.tsx`

**الوظائف:**
1. Dialog يفتح لما المودريتور يدوس على زر "+" أو "محادثة جديدة".
2. حقل إدخال رقم الهاتف مع validation:
   - يقبل الأرقام فقط (10-15 رقم).
   - يزيل + و - و () و spaces تلقائي.
   - يتأكد إن الرقم يبدأ بكود الدولة (مثلاً 20 لمصر، 966 للسعودية).
3. Dropdown لاختيار القناة (Cveeez أو PromptMaster) — يكون مبدئياً على القناة المختارة حالياً.
4. حقل اختياري لاسم العميل.
5. Template picker مدمج — يعرض Templates المعتمدة حسب القناة المختارة.
6. زر "إرسال وبدء المحادثة".

**المدخلات (Props):**
```typescript
interface NewConversationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultChannel: WhatsAppChannel;
  userId: string;
  onConversationCreated: (conversationId: string, channel: WhatsAppChannel) => void;
}
```

**التصميم (UI):**
```
┌─────────────────────────────────────────────────┐
│  ✨ محادثة جديدة                            [X] │
│─────────────────────────────────────────────────│
│                                                 │
│  القناة:  [🔵 سيفيز ▼]                         │
│                                                 │
│  رقم الهاتف: [201012345678          ]          │
│  (بالصيغة الدولية بدون +)                      │
│                                                 │
│  اسم العميل (اختياري): [______________]        │
│                                                 │
│  ──── اختر قالب الرسالة الأولى ────            │
│  🔍 [بحث في القوالب...]                        │
│                                                 │
│  ┌─────────────────────────────────────┐       │
│  │ 📋 hello_world          [خدمة]     │       │
│  │    مرحباً {{1}}! كيف يمكننا...     │       │
│  │                          [إرسال]   │       │
│  ├─────────────────────────────────────┤       │
│  │ 📋 welcome_message      [تسويق]    │       │
│  │    أهلاً بك في سيفيز...           │       │
│  │                          [إرسال]   │       │
│  └─────────────────────────────────────┘       │
│                                                 │
│            [إلغاء]   [إرسال وبدء المحادثة]     │
└─────────────────────────────────────────────────┘
```

---

### المرحلة 2: تعديل `conversation-list.tsx`

**التعديلات:**
1. إضافة زر "+" أعلى القائمة بجانب شريط البحث.
2. الزر يفتح `NewConversationDialog`.

**الكود المطلوب:**
```typescript
// إضافة import
import { NewConversationDialog } from './new-conversation-dialog';

// إضافة state
const [newConvOpen, setNewConvOpen] = useState(false);

// إضافة الزر بجوار البحث
<Button 
  variant="outline" 
  size="icon" 
  className="shrink-0" 
  onClick={() => setNewConvOpen(true)}
  title="محادثة جديدة"
>
  <Plus className="h-4 w-4" />
</Button>
```

**الحاجات الجديدة في Props:**
```typescript
// إضافة props جديدة
userId: string;
currentChannel: WhatsAppChannel;
onNewConversation: (conversationId: string, channel: WhatsAppChannel) => void;
```

---

### المرحلة 3: تعديل `page.tsx` (WhatsApp Dashboard)

**التعديلات:**
1. تمرير `userId` و `currentChannel` و `onNewConversation` callback للـ ConversationList.
2. الـ callback يعمل:
   - يختار القناة الصحيحة.
   - ينتظر لحد ما المحادثة الجديدة تظهر في الـ Firestore listener.
   - يختار المحادثة تلقائي.

**الـ callback:**
```typescript
const handleNewConversation = (conversationId: string, channel: WhatsAppChannel) => {
  // 1. تغيير الفلتر للقناة المطلوبة (أو "الكل")
  setChannelFilter(channel === 'cveeez' ? 'cveeez' : 'promptmaster');
  
  // 2. انتظار ظهور المحادثة ثم اختيارها
  // المحادثة هتظهر تلقائي عبر الـ Firestore onSnapshot listener
  // محتاجين نحفظ الـ conversationId المطلوب ونختاره لما يظهر
  setPendingSelectConvId(conversationId);
};
```

---

### المرحلة 4: منطق الإرسال في `NewConversationDialog`

**خطوات الإرسال:**
```
1. المودريتور يدخل الرقم + يختار Template
2. Frontend يتحقق: هل في محادثة موجودة بنفس الرقم؟
   - لو أيوا → تحذير "في محادثة موجودة مع هذا الرقم — هل تريد الانتقال إليها أو إرسال Template جديد؟"
   - لو لأ → يكمل
3. Frontend يعمل POST لـ chConfig.sendEndpoint:
   {
     to: phoneDigits,
     type: 'template',
     content: { templateName, languageCode },
     sentBy: userId
   }
4. الـ Backend (send route):
   - يبعت Template عبر Meta API
   - saveOutboundMessage يعمل upsert → ينشئ المحادثة لو مش موجودة
5. المحادثة الجديدة تظهر في Firestore → الـ onSnapshot listener يلتقطها
6. Frontend يختار المحادثة تلقائي → يفتح ChatPanel
```

---

### المرحلة 5: التحقق من المحادثات الموجودة

**منطق الفحص (في Frontend عبر Firestore client):**
```typescript
import { doc, getDoc } from 'firebase/firestore';

const checkExistingConversation = async (phoneDigits: string, channel: WhatsAppChannel) => {
  const chConfig = CHANNELS[channel];
  const convRef = doc(firestore, chConfig.conversationsCollection, phoneDigits);
  const convSnap = await getDoc(convRef);
  return convSnap.exists() ? convSnap.data() : null;
};
```

**السيناريوهات:**
| الحالة | الإجراء |
|--------|---------|
| مفيش محادثة | إرسال Template → إنشاء محادثة جديدة |
| في محادثة + مفيش CSW | إرسال Template (الطريقة الوحيدة المسموحة) |
| في محادثة + CSW مفتوح | تحويل المودريتور للمحادثة الموجودة |

---

### المرحلة 6: تعديل `saveOutboundMessage` (اختياري - تحسين)

**تحسين بسيط**: لو المحادثة بتتنشأ لأول مرة عبر الـ Dialog، ممكن نمرر اسم العميل.

**الطريقة**: إضافة حقل `clientName` اختياري لـ `/api/whatsapp/send` و `/api/whatsapp/send-sales`:
```typescript
// في send route
const { to, type, content, sentBy, replyToMessageId, clientName } = body;

// تمريره لـ saveOutboundMessage
await saveOutboundMessage({
  to, type, content: content || {}, waMessageId, sentBy, clientName,
});
```

**في `saveOutboundMessage`**:
```typescript
if (!convSnap.exists) {
  await convRef.set({
    clientName: data.clientName || '',  // ← استخدام الاسم المُدخل
    // ... باقي الحقول
  });
}
```

---

## ملخص الملفات المطلوب تعديلها

| # | ملف | نوع التعديل | الأهمية |
|---|------|-------------|---------|
| 1 | `src/components/whatsapp/new-conversation-dialog.tsx` | **ملف جديد** | أساسي |
| 2 | `src/components/whatsapp/conversation-list.tsx` | تعديل (إضافة زر +) | أساسي |
| 3 | `src/app/dashboard/whatsapp/page.tsx` | تعديل (props + callback) | أساسي |
| 4 | `src/app/api/whatsapp/send/route.ts` | تعديل (إضافة clientName) | تحسين |
| 5 | `src/app/api/whatsapp/send-sales/route.ts` | تعديل (إضافة clientName) | تحسين |
| 6 | `src/lib/whatsapp-firestore.ts` | تعديل (clientName في upsert) | تحسين |
| 7 | `src/lib/whatsapp-sales-firestore.ts` | تعديل (clientName في upsert) | تحسين |

---

## ترتيب التنفيذ (خطوة بخطوة)

```
الخطوة 1 → إنشاء new-conversation-dialog.tsx
الخطوة 2 → تعديل conversation-list.tsx (إضافة زر + والـ dialog)
الخطوة 3 → تعديل page.tsx (props + auto-select callback)
الخطوة 4 → تحديث send routes (إضافة clientName) 
الخطوة 5 → تحديث firestore functions (clientName في upsert)
الخطوة 6 → اختبار: إنشاء محادثة جديدة من Cveeez
الخطوة 7 → اختبار: إنشاء محادثة جديدة من PromptMaster
الخطوة 8 → Build + Deploy
```

---

## اعتبارات إضافية

### الأمان:
- فقط الـ admin و moderator و team_leader و moderator_manager يقدروا يبدأوا محادثات.
- Rate limiting: حد أقصى لعدد المحادثات الجديدة (مثلاً 50/ساعة) لتجنب spam.
- Validation: التأكد من صحة تنسيق الرقم قبل الإرسال.

### UX:
- بعد الإرسال الناجح → إغلاق الـ Dialog تلقائي + فتح المحادثة.
- لو في خطأ (رقم غلط، Template مرفوض) → عرض رسالة خطأ واضحة.
- تحذير لو الرقم موجود في محادثة سابقة.
- عرض preview للـ Template قبل الإرسال.

### التسعير:
- تذكير المودريتور إن Template messages مدفوعة.
- (اختياري) عداد للـ Templates المرسلة هذا الشهر.
