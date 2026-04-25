# خطة نظام التوزيع الهجين (AI + مودريتور) + سياسة التسليم التلقائية

> **تاريخ الإنشاء:** أبريل 2026  
> **النوع:** إضافة — لا يتم استبدال أي نظام حالي  
> **الحالة:** خطة تنفيذية جاهزة للمراجعة والتعديل

---

## 📋 ملخص الميزات

### الميزة 1: نظام التوزيع الهجين (Hybrid Round-Robin)
توزيع المحادثات الجديدة بالتناوب بين المودريتور الأونلاين + الـ AI (اختياري).

### الميزة 2: إرسال سياسة التسليم تلقائياً بعد تسجيل البيع


---

## 🔍 تحليل التوافق مع النظام الحالي

### ✅ لا يوجد تعارض — الأسباب:

| النقطة | الوضع الحالي | الإضافة الجديدة | تعارض؟ |
|--------|-------------|----------------|--------|
| توزيع المحادثات | `findBestModerator()` يوزع على مودريتور فقط | نضيف وضع جديد `hybrid` بجانب `round_robin` و `load_based` | ❌ إضافة |
| AI enable/disable | إعداد عام `aiEnabled` + `aiPaused` لكل محادثة | نضيف وضع `hybrid` في إعدادات التوزيع بدون تغيير الأوضاع القديمة | ❌ إضافة |
| الرد التلقائي للـ AI | يرد على كل الرسائل (إذا مفعل) | في الوضع الهجين، يرد فقط على المحادثات المعينة له | ❌ منطق إضافي |
| تسجيل البيع | `RegisterSaleDialog` يحفظ في `sales` | نضيف إرسال سياسة التسليم بعد الحفظ | ❌ إضافة |
| عرض الرسائل | كل الرسائل بنفس الشكل | رسائل AI بلون وعلامة مميزة | ❌ إضافة CSS |

### ⚠️ نقاط تحتاج انتباه (مش تعارض، بس لازم نراعيها):

1. **لما كل المودريتور أوفلاين:** النظام الحالي بيعتبر المودريتور أونلاين لو `lastSeenAt` خلال آخر 10 دقائق. في الوضع الهجين لو مفيش مودريتور أونلاين والـ AI مش في الدورة → الرسائل هتفضل بدون رد. **الحل:** لو مفيش حد أونلاين والـ AI مش في الدورة → fallback للـ AI التلقائي أو تنبيه الأدمن.

2. **المحادثة المستمرة:** النظام الحالي بيعين مودريتور لمحادثة كاملة. في الوضع الهجين، لو محادثة اتعينت للـ AI والعميل بعت رسالة تانية → هل الـ AI يفضل يرد ولا ترجع للدورة؟ **الحل:** أول رسالة في المحادثة الجديدة بس هي اللي بتدخل الدورة. باقي الرسائل في نفس المحادثة تروح لنفس المعين (AI أو مودريتور).

3. **جودة ردود الـ AI:** الـ confidence score ممكن يكون أقل من 0.7 → الـ AI يرد رد ركيك. **الحل:** لو الـ confidence أقل من الحد → يتحول لاقتراح (suggestion) بدل ما يتبعت تلقائي + تنبيه أقرب مودريتور.

4. **سياسة التسليم — طول الرسالة:** الرسالة طويلة (~650 حرف مع الإيموجي). WhatsApp بيدعم لحد 4096 حرف فمفيش مشكلة ✅

---

## 🏗️ الميزة 1: نظام التوزيع الهجين — التفاصيل التقنية

### المفهوم:
```
الوضع الهجين (hybrid):
┌──────────────────────────────────────────────┐
│ دورة التوزيع = مودريتور أونلاين + AI (اختياري) │
│                                                │
│ مثال: نهى أونلاين + ريم أونلاين + AI مفعل      │
│ رسالة 1 (محادثة جديدة) → نهى                   │
│ رسالة 2 (محادثة جديدة) → ريم                   │
│ رسالة 3 (محادثة جديدة) → AI 🤖                 │
│ رسالة 4 (محادثة جديدة) → نهى                   │
│ ...وهكذا                                       │
│                                                │
│ لو نهى بس أونلاين + AI:                        │
│ رسالة 1 → نهى                                  │
│ رسالة 2 → AI 🤖                               │
│ رسالة 3 → نهى                                  │
│ ...وهكذا                                       │
└──────────────────────────────────────────────┘
```

### 1. Firestore — إعدادات جديدة

**Collection:** `whatsapp_settings` → **Document:** `distribution`

```typescript
// الحقول الجديدة (تضاف بجانب الحالية)
interface DistributionSettings {
  distributionEnabled: boolean;            // موجود
  distributionMode: 'round_robin' | 'load_based' | 'hybrid'; // ← إضافة 'hybrid'
  hybridIncludeAi: boolean;              // ← جديد: هل AI يدخل في الدورة؟
  hybridAiConfidenceThreshold: number;   // ← جديد: الحد الأدنى للثقة (افتراضي 0.5)
  hybridLastSlotIndex: number;           // ← جديد: آخر slot في الدورة
  hybridSlots: string[];                 // ← جديد: ترتيب الدورة الحالي (مثال: ['userId1', 'userId2', 'AI'])
}
```

### 2. Backend — تعديل `whatsapp-firestore.ts`

**الملف:** `src/lib/whatsapp-firestore.ts`

#### أ) تحديث `DistributionSettings` interface (سطر ~760):
```typescript
// إضافة الحقول الجديدة
interface DistributionSettings {
  distributionEnabled: boolean;
  distributionMode: 'round_robin' | 'load_based' | 'hybrid';
  hybridIncludeAi: boolean;
  hybridAiConfidenceThreshold: number;
  hybridLastSlotIndex: number;
}
```

#### ب) إضافة دالة `findHybridAssignee()` — دالة جديدة بالكامل:
```typescript
/**
 * في الوضع الهجين: بناء دورة من المودريتور الأونلاين + AI (اختياري)
 * وإرجاع المعين التالي في الدورة
 */
export async function findHybridAssignee(): Promise<{
  type: 'moderator' | 'ai';
  id: string;
  name: string;
} | null> {
  const db = getDb();
  const settings = await getDistributionSettings();

  // 1. جلب المودريتور الأونلاين
  const tenMinutesAgo = Timestamp.fromMillis(Date.now() - 10 * 60 * 1000);
  const usersSnap = await db.collection('users')
    .where('isActive', '==', true)
    .where('role', '==', 'moderator')
    .get();

  const onlineModerators = usersSnap.docs
    .filter(doc => !doc.data().isTrainee)
    .filter(doc => {
      const lastSeen = doc.data().lastSeenAt;
      return lastSeen && lastSeen.toMillis() > tenMinutesAgo.toMillis();
    })
    .map(doc => ({
      type: 'moderator' as const,
      id: doc.data().uid,
      name: doc.data().name,
    }));

  // 2. بناء الدورة: مودريتور + AI (لو مفعل)
  const slots = [...onlineModerators];
  if (settings.hybridIncludeAi) {
    slots.push({ type: 'ai', id: 'AI', name: 'AI Assistant' });
  }

  if (slots.length === 0) return null;

  // 3. جلب آخر index في الدورة
  const lastSlotSnap = await db.collection('whatsapp_settings').doc('hybridRotation').get();
  const lastIndex = lastSlotSnap.exists ? (lastSlotSnap.data()?.lastIndex ?? -1) : -1;

  // 4. حساب الـ index التالي
  const nextIndex = (lastIndex + 1) % slots.length;
  const chosen = slots[nextIndex];

  // 5. تحديث آخر index
  await db.collection('whatsapp_settings').doc('hybridRotation').set({
    lastIndex: nextIndex,
    lastAssigneeId: chosen.id,
    lastAssigneeName: chosen.name,
    lastAssigneeType: chosen.type,
    slotsCount: slots.length,
    updatedAt: Timestamp.now(),
  });

  return chosen;
}
```

#### ج) تعديل `findBestModerator()` لدعم الوضع الهجين:
```typescript
// في findBestModerator() — إضافة case للـ hybrid
if (settings.distributionMode === 'hybrid') {
  const hybridResult = await findHybridAssignee();
  if (!hybridResult) return null;
  if (hybridResult.type === 'ai') {
    return { id: 'AI', name: 'AI Assistant', isAi: true };
  }
  return { id: hybridResult.id, name: hybridResult.name };
}
```

#### د) تحديث return type:
```typescript
// تحديث نوع الإرجاع ليشمل isAi
export async function findBestModerator(): Promise<{
  id: string;
  name: string;
  isAi?: boolean;
} | null>
```

### 3. Backend — تعديل `webhook/route.ts`

**الملف:** `src/app/api/whatsapp/webhook/route.ts` (بعد سطر ~395)

```typescript
// بعد autoAssignConversation
const assigned = await autoAssignConversation(conversationId);
if (assigned) {
  console.log(`Auto-assigned conversation ${conversationId} to ${assigned.name}`);

  // ← الإضافة الجديدة: لو المعين هو AI → يرد تلقائي فوراً
  if (assigned.isAi) {
    // وسم المحادثة إنها معينة للـ AI
    await db.collection('whatsapp_conversations').doc(conversationId).update({
      assignedToAi: true,
      assignedModerator: 'AI',
      assignedModeratorName: 'AI Assistant',
    });

    // توليد رد AI
    // (يستخدم نفس منطق الـ AI الحالي بس بدون تشييك aiEnabled/aiPaused)
    const replyResult = await generateAutoReply({ ... });
    // إرسال + حفظ مع sentBy: 'ai-hybrid-reply'
    // ← هذا الـ sentBy المميز هيفرق رسائل AI الهجين عن الرسائل العادية
  }
}
```

### 4. Frontend — رسائل AI بلون وعلامة مميزة

**الملف:** `src/components/whatsapp/chat-panel.tsx`

#### أ) في منطقة عرض الرسائل (message bubble ~سطر 1090):

```tsx
// إضافة بعد الفقاعة الحالية:
const isAiMessage = msg.sentBy === 'ai-auto-reply' || msg.sentBy === 'ai-hybrid-reply';

// لون مميز لرسائل AI
<div className={cn(
  "max-w-[75%] rounded-xl px-3 py-2 text-sm shadow-sm",
  msg.direction === 'outbound' && !isAiMessage
    ? "bg-emerald-100 dark:bg-emerald-900/50 text-emerald-950 dark:text-emerald-50"
    : "",
  msg.direction === 'outbound' && isAiMessage
    ? "bg-violet-100 dark:bg-violet-900/50 text-violet-950 dark:text-violet-50 border border-violet-300 dark:border-violet-700"
    : "",
  msg.direction === 'inbound'
    ? "bg-white dark:bg-gray-800"
    : "",
)}>
  {/* علامة AI مميزة */}
  {isAiMessage && (
    <div className="flex items-center gap-1 mb-1 text-xs text-violet-600 dark:text-violet-400 font-medium">
      <Bot className="w-3 h-3" />
      <span>رد AI تلقائي</span>
    </div>
  )}
  {/* باقي محتوى الرسالة */}
</div>
```

### 5. Frontend — إعدادات الوضع الهجين

**الملف:** `src/app/dashboard/whatsapp/page.tsx`

إضافة في قسم الإعدادات:
```tsx
{/* وضع التوزيع الهجين */}
<div className="space-y-3 border rounded-lg p-4">
  <h4 className="font-semibold text-sm">🔄 التوزيع الهجين (AI + مودريتور)</h4>
  <p className="text-xs text-muted-foreground">
    توزيع المحادثات الجديدة بالتناوب بين المودريتور الأونلاين والـ AI
  </p>

  <Select value={distributionMode} onValueChange={setDistributionMode}>
    <SelectItem value="round_robin">Round Robin (مودريتور فقط)</SelectItem>
    <SelectItem value="load_based">حسب الحمل (مودريتور فقط)</SelectItem>
    <SelectItem value="hybrid">🤖 هجين (AI + مودريتور)</SelectItem>
  </Select>

  {distributionMode === 'hybrid' && (
    <>
      <div className="flex items-center gap-2">
        <Switch checked={hybridIncludeAi} onCheckedChange={setHybridIncludeAi} />
        <span className="text-sm">تضمين AI في الدورة</span>
      </div>
      <div>
        <Label className="text-xs">حد الثقة الأدنى للرد التلقائي</Label>
        <Slider min={0.3} max={0.9} step={0.1} value={[aiConfidenceThreshold]} />
      </div>
    </>
  )}
</div>
```

### 6. API — تحديث PATCH conversations

**الملف:** `src/app/api/whatsapp/conversations/route.ts`

إضافة action جديد لتحديث إعدادات الهجين:
```typescript
case 'updateHybridSettings':
  await updateDistributionSettings({
    distributionMode: body.mode,
    hybridIncludeAi: body.includeAi,
    hybridAiConfidenceThreshold: body.confidenceThreshold,
  });
  break;
```

---

## 🏗️ الميزة 2: سياسة التسليم التلقائية — التفاصيل التقنية

### المفهوم:
```
المودريتور يسجل بيع في RegisterSaleDialog
         ↓
بعد الحفظ بنجاح
         ↓
إرسال رسالة سياسة التسليم تلقائياً للعميل على الواتساب
         ↓
الرسالة تتحفظ في whatsapp_messages مع sentBy: 'policy-system'
```

### 1. إضافة نص السياسة

**ملف جديد أو إضافة في:** `src/lib/policy-templates.ts`

```typescript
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
```

### 2. تعديل `RegisterSaleDialog`

**الملف:** `src/components/whatsapp/register-sale-dialog.tsx`

```typescript
// بعد addDoc(collection(firestore, 'sales'), {...}) بنجاح:

// إرسال سياسة التسليم تلقائياً
try {
  const phoneDigits = clientPhone.replace(/\+/g, '');
  await fetch('/api/whatsapp/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      to: phoneDigits,
      type: 'text',
      content: { text: DELIVERY_POLICY_MESSAGE },
      sentBy: userId,
      sentByName: `${userName} (سياسة التسليم)`,
    }),
  });
} catch (policyErr) {
  console.error('فشل إرسال سياسة التسليم:', policyErr);
  // لا نوقف العملية — البيع اتسجل بنجاح
  toast({
    variant: 'destructive',
    title: 'تنبيه',
    description: 'تم تسجيل البيع لكن فشل إرسال سياسة التسليم',
  });
}
```

### 3. إعداد اختياري: تفعيل/تعطيل الإرسال التلقائي

**الملف:** `src/app/dashboard/whatsapp/page.tsx`

```tsx
{/* إعداد سياسة التسليم */}
<div className="flex items-center justify-between">
  <div>
    <span className="text-sm font-medium">📋 إرسال سياسة التسليم بعد البيع</span>
    <p className="text-xs text-muted-foreground">إرسال تلقائي للعميل بعد تسجيل البيع</p>
  </div>
  <Switch checked={autoPolicyEnabled} onCheckedChange={handleToggleAutoPolicy} />
</div>
```

---

## 📁 ملخص الملفات المتأثرة

### ملفات موجودة — تعديل:

| # | الملف | نوع التعديل | الميزة |
|---|-------|------------|--------|
| 1 | `src/lib/whatsapp-firestore.ts` | إضافة `findHybridAssignee()` + تحديث `DistributionSettings` + تحديث `findBestModerator()` | الهجين |
| 2 | `src/app/api/whatsapp/webhook/route.ts` | إضافة منطق الرد للمحادثات المعينة لـ AI في الوضع الهجين | الهجين |
| 3 | `src/components/whatsapp/chat-panel.tsx` | إضافة لون وعلامة مميزة لرسائل AI | الهجين |
| 4 | `src/app/dashboard/whatsapp/page.tsx` | إضافة إعدادات الوضع الهجين + إعداد سياسة التسليم | الاثنين |
| 5 | `src/components/whatsapp/register-sale-dialog.tsx` | إرسال سياسة التسليم بعد تسجيل البيع | السياسة |
| 6 | `src/app/api/whatsapp/conversations/route.ts` | إضافة action لتحديث إعدادات الهجين | الهجين |

### ملفات جديدة — إنشاء:

| # | الملف | الغرض |
|---|-------|-------|
| 1 | `src/lib/policy-templates.ts` | نصوص سياسة التسليم |

### Firestore — Documents جديدة:

| Collection | Document | الغرض |
|-----------|----------|-------|
| `whatsapp_settings` | `distribution` | إضافة حقول `hybridIncludeAi`, `hybridAiConfidenceThreshold` |
| `whatsapp_settings` | `hybridRotation` | تتبع مؤشر الدورة الهجينة |
| `whatsapp_settings` | `policySettings` | إعداد تفعيل/تعطيل إرسال السياسة تلقائياً |

---

## 🔢 ترتيب التنفيذ المقترح

### المرحلة 1: البنية التحتية (Backend)
1. ✅ إنشاء `src/lib/policy-templates.ts`
2. ✅ تحديث `DistributionSettings` في `whatsapp-firestore.ts`
3. ✅ إضافة `findHybridAssignee()` في `whatsapp-firestore.ts`
4. ✅ تحديث `findBestModerator()` لدعم الوضع الهجين
5. ✅ تحديث return type لـ `findBestModerator()` و `autoAssignConversation()`

### المرحلة 2: الـ Webhook (Message Routing)
6. ✅ تعديل `webhook/route.ts` — إضافة منطق الرد في الوضع الهجين
7. ✅ تحديث API conversations route

### المرحلة 3: الواجهة (Frontend)
8. ✅ إضافة لون وعلامة مميزة لرسائل AI في `chat-panel.tsx`
9. ✅ إضافة إعدادات الوضع الهجين في `page.tsx`
10. ✅ تعديل `register-sale-dialog.tsx` لإرسال سياسة التسليم

---

## � مشاكل حرجة مكتشفة لازم تتصلح مع التنفيذ

### مشكلة حرجة 1: حقل `sentBy` مش بيتحفظ في الرسائل!

**الملف:** `src/lib/whatsapp-firestore.ts` — دالة `saveOutboundMessage()` (سطر ~365)

**المشكلة:** الدالة بتستقبل `sentBy` كـ parameter بس **مش بتحفظه** في document الرسالة!

```typescript
// ← الكود الحالي يحفظ:
const messageData = {
  conversationId, from, to, direction: 'outbound',
  type, content, status: 'sent', timestamp, metadata, createdAt
  // ✗ sentBy مش موجود هنا!
};
```

**التأثير:** بدون حفظ `sentBy`:
- ❌ مش هنقدر نميز رسائل AI عن رسائل المودريتور في الواجهة
- ❌ مش هنقدر نعمل مقارنة أداء AI vs مودريتور
- ❌ الألوان المميزة لرسائل AI مش هتشتغل

**الحل (لازم يتنفذ):**
```typescript
const messageData = {
  conversationId, from, to, direction: 'outbound',
  type, content, status: 'sent', timestamp,
  sentBy: data.sentBy,        // ← إضافة
  metadata: { phoneNumberId: from },
  createdAt: now,
};
```

---

### مشكلة حرجة 2: AI والمودريتور ممكن يردوا على نفس الرسالة!

**الملف:** `src/app/api/whatsapp/webhook/route.ts` (سطر ~414)

**المشكلة:** لما رسالة جديدة تيجي:
1. أولاً: `autoAssignConversation()` يعين مودريتور
2. ثانياً: AI processing يشتغل **بدون ما يتشيك إن المودريتور اتعين**

```typescript
// الكود الحالي:
if (settings.aiEnabled && !aiPausedForConv) {
  // AI يرد بغض النظر عن المودريتور!
}
```

**السيناريو:**
- محادثة جديدة → المودريتور اتعين → AI كمان يرد → العميل يستلم ردين!

**التأثير في الوضع الهجين:**
- لو المحادثة اتعينت لمودريتور → الـ AI لازم **ما يردش** تلقائي
- لو المحادثة اتعينت للـ AI → المودريتور لازم **ما يتعينش**

**الحل (لازم يتنفذ):**
```typescript
// في الوضع الهجين — إضافة تشييك بعد autoAssign
const convAfterAssign = await db.collection('whatsapp_conversations').doc(conversationId).get();
const assignedData = convAfterAssign.data();

if (assignedData?.assignedToAi) {
  // ← المحادثة معينة للـ AI → يرد هو
  // منطق AI هنا
} else if (assignedData?.assignedModerator) {
  // ← المحادثة معينة لمودريتور → AI يعمل اقتراح بس (suggestion) ولا يرسل
  // حفظ الاقتراح بدون إرسال
}
```

---

### مشكلة حرجة 3: مفيش حقل `assignedToAi` على المحادثات

**المشكلة:** نظام المحادثات الحالي يتعقب `assignedModerator` (user ID) بس مفيش طريقة لتمييز إن المحادثة معينة للـ AI.

**الحل:** إضافة حقل `assignedToAi: boolean` على `whatsapp_conversations` documents.

---

## 💡 اقتراحات وتحسينات (مرقمة للمرجعية)

---

### اقتراح 1: ✅ لوحة مقارنة AI vs مودريتور (مهم جداً — ده هدفك الأساسي)

بما إن الهدف هو المقارنة بين أداء AI والمودريتور:

| المقياس | AI 🤖 | مودريتور 👤 | طريقة القياس |
|---------|------|------------|-------------|
| متوسط وقت الرد الأول | X ثانية | Y دقيقة | `firstResponseAt - firstMessageAt` مع فلتر حسب `assignedToAi` |
| عدد المحادثات الجديدة | 30 | 70 | عدد المحادثات حسب `assignedToAi` |
| معدل التحويل (sold) | 15% | 25% | عدد المحادثات اللي `leadStage = 'sold'` ÷ الإجمالي |
| متوسط رضا العميل | 4.2/5 | 4.5/5 | من `feedbackRating` على المحادثة |
| عدد الرسائل لكل محادثة | 3 | 8 | متوسط `messageCount` |
| نسبة المحادثات اللي اتنقلت لمودريتور | 10% | - | محادثات `assignedToAi=true` ثم `assignedModerator ≠ 'AI'` |
| نسبة الثقة المتوسطة | 0.75 | - | من `whatsapp_ai_suggestions` |

**التنفيذ:** يعتمد على حفظ `sentBy` + `assignedToAi` صح من الأول.

> ⚠️ **ده اقتراح مهم جداً بما إن الهدف الأساسي هو المقارنة.** الأحسن يتنفذ في مرحلة لاحقة بعد ما نجمع بيانات كافية (أسبوع على الأقل).

---

### اقتراح 2: ✅ إشعار المودريتور لما AI يرد بثقة منخفضة

**المشكلة:** AI ممكن يرد برد ركيك (confidence < 0.5) والمودريتور ما يعرفش.

**الحل:**
- لو AI رد بـ `confidence < threshold` → إنشاء إشعار في `notifications` collection
- الإشعار يروح لأقرب مودريتور أونلاين
- محتوى الإشعار: "⚠️ AI رد على محادثة [اسم العميل] بثقة منخفضة (45%) — راجع الرد"
- مع رابط مباشر للمحادثة

**الأولوية:** متوسطة — مفيد بس مش حرج

---

### اقتراح 3: ✅ Checkbox في RegisterSaleDialog

```
☑️ إرسال سياسة التسليم للعميل
```
- مفعل افتراضياً
- المودريتور يقدر يلغيه لو العميل سبق واستلمها
- بيتذكر آخر اختيار في localStorage

**الأولوية:** عالية — سهل التنفيذ ومفيد جداً

---

### اقتراح 4: ✅ تعديل نص السياسة من الإعدادات

بدل ما النص يكون hardcoded:
- يتحفظ في `whatsapp_settings/deliveryPolicy` في Firestore
- الأدمن يقدر يعدله من صفحة إعدادات الواتساب
- Textarea مع preview

**الأولوية:** منخفضة — ممكن يتنفذ لاحقاً. النص hardcoded كافي الأول.

---

### اقتراح 5: 🆕 إشعار FCM لما المودريتور يتعين على محادثة

**المشكلة:** النظام الحالي بيعين المودريتور بس **مش بيبلغه**! المودريتور لازم يكون فاتح الصفحة عشان يشوف المحادثة الجديدة.

**الحل:**
```typescript
// بعد autoAssignConversation() بنجاح:
await db.collection('notifications').add({
  userId: assigned.id,
  title: '💬 محادثة جديدة',
  message: `تم تعيينك على محادثة ${clientName || waId}`,
  type: 'whatsapp_assignment',
  link: `/dashboard/whatsapp?conv=${conversationId}`,
  read: false,
  createdAt: Timestamp.now(),
});
```

**الأولوية:** عالية — بدونه المودريتور ممكن ما يشوفش المحادثة لدقائق

---

### اقتراح 6: 🆕 زر "نقل من AI لمودريتور" (Escalation Button)

**المشكلة:** لو AI رد على محادثة والعميل طلب إنسان حقيقي → مفيش طريقة سهلة لنقل المحادثة.

**الحل:**
- زر في واجهة الشات: "🙋 نقل لمودريتور"
- لما يتضغط: `assignedToAi = false` + `autoAssignConversation()` لأقرب مودريتور
- تسجيل حدث التحويل للتحليلات

**الأولوية:** عالية — لازم يكون موجود عشان لو AI فشل

---

### اقتراح 7: 🆕 حماية من الردود المزدوجة (Double-Reply Guard)

**المشكلة (مكتشفة):** AI و المودريتور ممكن يردوا على نفس الرسالة.

**الحل — آلية قفل (Locking):**
```typescript
// في webhook بعد autoAssign:
// 1. لو المحادثة اتعينت للـ AI → قفل AI processing
//    aiPaused=false, assignedToAi=true
//    → AI يرد
//    → لو مودريتور فتح المحادثة بعدين → يشوف إن AI رد بالفعل

// 2. لو المحادثة اتعينت لمودريتور → قفل moderator
//    aiPaused=true (تلقائي), assignedToAi=false
//    → AI يحفظ suggestion بس ما يرسلش
//    → المودريتور يرد بنفسه
```

**الأولوية:** حرجة — بدونها هيحصل مشاكل

---

### اقتراح 8: 🆕 رسالة انتظار لما المودريتور مشغول

**المشكلة:** في الوضع الهجين لو رسالة اتعينت لمودريتور بس هو مشغول → العميل يفضل مستني بدون رد.

**الحل:**
- لو المودريتور ما ردش خلال 3 دقائق → AI يبعت رسالة انتظار:
  ```
  "أهلاً بيك! 💚 فريقنا بيراجع رسالتك وهيرد عليك في أقرب وقت 🙌"
  ```
- مع `sentBy: 'ai-waiting-reply'` عشان تكون مميزة

**الأولوية:** متوسطة — تحسين تجربة العميل

---

### اقتراح 9: 🆕 الكلمات المفتاحية اللي تنقل من AI لإنسان تلقائياً

**المشكلة:** العميل ممكن يكتب "عاوز أكلم حد" أو "محتاج مساعدة من إنسان" بس الـ AI يفضل يرد.

**الحل:** قائمة كلمات مفتاحية لو AI اكتشفها → يحول المحادثة لمودريتور تلقائي:
```typescript
const ESCALATION_KEYWORDS = [
  'عاوز أكلم حد', 'محتاج إنسان', 'حد يساعدني',
  'مش فاهم', 'كلمني بإنسان', 'ممكن حد بشري',
  'talk to human', 'real person', 'agent please'
];
```

**الأولوية:** عالية — تحسين حرج في تجربة العميل

---

### اقتراح 10: 🆕 منع إرسال سياسة التسليم مرتين لنفس العميل

**المشكلة:** لو العميل اشترى مرتين → هيستلم سياسة التسليم مرتين.

**الحل:**
- حفظ حقل `policySentAt` على `whatsapp_conversations`
- قبل الإرسال: تشييك لو `policySentAt` موجود وعمره أقل من 30 يوم → ما تبعتش
- أو: الـ Checkbox في الاقتراح 3 يخلي المودريتور يقرر

**الأولوية:** متوسطة

---

### اقتراح 11: 🆕 وضع "AI مساعد" بدل "AI مستقل"

**الفكرة:** بدل ما AI يرد مباشرة → يكتب الرد ويستنى المودريتور يوافق (approve) أو يعدل.

**كيف يشتغل:**
```
رسالة جديدة → AI يجهز الرد → يظهر كـ suggestion
المودريتور يفتح المحادثة → يشوف الرد المقترح
المودريتور يضغط ✅ إرسال أو يعدل ويبعت
```

**الفرق عن الحالي:** الفرق إن ده يبقى default behavior في الوضع الهجين بدل الإرسال التلقائي.

**الأولوية:** منخفضة — يمكن تنفيذه كـ option في الإعدادات

---

## 📊 ترتيب الأولويات المقترح

| # | العنصر | النوع | الأولوية | السبب |
|---|--------|------|---------|-------|
| 1 | إصلاح حفظ `sentBy` | 🚨 إصلاح | حرجة | بدونه المقارنة والألوان مش هتشتغل |
| 2 | إضافة `assignedToAi` field | 🚨 إصلاح | حرجة | لازم لتمييز محادثات AI |
| 3 | حماية الردود المزدوجة (اقتراح 7) | 🚨 إصلاح | حرجة | بدونها هيحصل فوضى |
| 4 | الميزة 1: التوزيع الهجين (الأساس) | 🏗️ ميزة | عالية | الطلب الأصلي |
| 5 | الميزة 2: سياسة التسليم | 🏗️ ميزة | عالية | الطلب الأصلي |
| 6 | Checkbox في RegisterSaleDialog (اقتراح 3) | 💡 تحسين | عالية | سهل ومفيد |
| 7 | إشعار FCM للتعيين (اقتراح 5) | 💡 تحسين | عالية | المودريتور لازم يعرف |
| 8 | نقل من AI لمودريتور (اقتراح 6) | 💡 تحسين | عالية | fallback ضروري |
| 9 | كلمات الـ Escalation (اقتراح 9) | 💡 تحسين | عالية | UX حرج |
| 10 | لون مميز لرسائل AI | 🏗️ ميزة | عالية | جزء من الطلب الأصلي |
| 11 | منع السياسة المكررة (اقتراح 10) | 💡 تحسين | متوسطة | يمنع إزعاج العميل |
| 12 | رسالة انتظار (اقتراح 8) | 💡 تحسين | متوسطة | UX أحسن |
| 13 | إشعار ثقة منخفضة (اقتراح 2) | 💡 تحسين | متوسطة | مراقبة جودة |
| 14 | لوحة مقارنة (اقتراح 1) | 📊 تحليل | متوسطة | يتنفذ بعد جمع بيانات كافية |
| 15 | تعديل نص السياسة (اقتراح 4) | 💡 تحسين | منخفضة | hardcoded كافي الأول |
| 16 | وضع AI مساعد (اقتراح 11) | 💡 تحسين | منخفضة | optional |

---

## ✅ الخلاصة

### الأخبار الكويسة:
- **مفيش تعارض** مع النظام الحالي — كل الإضافات جديدة ولا تستبدل شيء
- البنية التحتية الأساسية موجودة (التوزيع، AI، webhook)
- المطلوب إضافات فقط

### الأخبار اللي لازم ننتبهلها:
- **`sentBy` مش بيتحفظ** — لازم يتصلح أول حاجة وإلا المقارنة بين AI والمودريتور مش هتنفع
- **مفيش حماية من الردود المزدوجة** — لازم نضيف آلية قفل
- **المودريتور مش بيتبلغ** لما يتعين على محادثة — يحتاج إشعار FCM

### خطة التنفيذ المقترحة:
1. **المرحلة 0:** إصلاح `sentBy` + إضافة `assignedToAi` + حماية الردود المزدوجة
2. **المرحلة 1:** نظام التوزيع الهجين (backend + webhook + UI)
3. **المرحلة 2:** سياسة التسليم (مع checkbox + حماية التكرار)
4. **المرحلة 3:** التحسينات (إشعارات، escalation، كلمات مفتاحية)
5. **المرحلة 4:** لوحة المقارنة (بعد أسبوع من جمع البيانات)
