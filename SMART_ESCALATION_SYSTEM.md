# 🎯 نظام التصعيد الذكي - التحديث الشامل (أكتوبر 2026)

## 📋 الملخص التنفيذي

تم إعادة تصميم نظام التصعيد بالكامل بناءً على متطلبات جديدة:

### ✅ المبادئ الأساسية الثلاثة:

1. **التحويل التلقائي فقط قبل أول رد**
   - بمجرد أن يرد المودريتور مرة واحدة، المحادثة تصبح ملكه
   - لا يتم التحويل التلقائي بعد ذلك مهما تأخر

2. **محادثات AI تظهر للجميع ويمكن استرجاعها**
   - محادثات AI تُحول تلقائياً للمودريتورز عند دخولهم
   - توزيع ذكي لمنع إرهاق مودريتور واحد

3. **المحادثات القديمة ترجع لنفس المودريتور**
   - لو العميل رجع بعد فترة، المحادثة ترجع للمودريتور السابق
   - نظام التغطية يسمح للآخرين بالمساعدة

---

## 🔄 دورة حياة المحادثة

### 1️⃣ قبل أول رد من المودريتور

```
الدقيقة 0:00  → رسالة جديدة من العميل
الدقيقة 0:10  → تحويل تلقائي لمودريتور A (ما ردش)
الدقيقة 0:20  → تحويل تلقائي لمودريتور B (ما ردش)
الدقيقة 0:30  → تحويل تلقائي للـ AI
```

### 2️⃣ بعد أول رد من المودريتور

```
✅ المودريتور A رد على العميل (أول رد)
   → تسجيل firstModeratorReplyAt
   → المحادثة ملك A الآن

❌ لا يحدث تحويل تلقائي بعد ذلك

⏰ التنبيهات فقط:
   +5 دقائق  → واتساب شخصي للمودريتور A
   +10 دقائق → واتساب شخصي ثاني للمودريتور A
   +15 دقيقة → تنبيه لرقم الإدارة (01029010778)
```

---

## 🗂️ التغييرات في الكود

### 1. الحقول الجديدة

```typescript
export interface WhatsAppConversation {
  // تاريخ أول رد من المودريتور
  firstModeratorReplyAt?: Timestamp;
  
  // مصفوفة المودريتورز المشاركين في التغطية
  sharedWith?: string[];
  
  // آخر تنبيه واتساب شخصي
  lastWhatsAppAlertAt?: Timestamp;
  
  // عدد التنبيهات المرسلة (0, 1, 2, 3+)
  whatsAppAlertCount?: number;
}
```

### 2. الملفات المعدلة

#### A) `src/lib/types/whatsapp.ts`
إضافة الحقول الجديدة للواجهة

#### B) `src/lib/whatsapp/messages.ts`
تسجيل أول رد وإعادة تعيين عدادات التنبيهات

#### C) `src/lib/gateway/save.ts`
نفس المنطق للبوابة (Gateway)

#### D) `src/app/api/cron/shift-escalation/route.ts`
منع التحويل بعد أول رد

### 3. الملفات الجديدة

#### A) `src/app/api/cron/post-reply-alerts/route.ts`
نظام التنبيهات بعد أول رد (5, 10, 15 دقيقة)

#### B) `src/app/api/cron/ai-distribution/route.ts`
توزيع محادثات AI تلقائياً

---

## 🔧 الإعدادات المطلوبة

### 1. متغيرات البيئة

```env
# رقم الإدارة للتصعيد
MANAGEMENT_PHONE=201029010778

# WAHA API للتنبيهات
WAHA_URL=https://your-waha-instance.com
WAHA_API_KEY=your-api-key
WAHA_DEFAULT_SESSION=default
```

### 2. Cron Jobs

```bash
# التنبيهات بعد أول رد (كل دقيقة)
* * * * * /api/cron/post-reply-alerts

# توزيع محادثات AI (كل دقيقة)
* * * * * /api/cron/ai-distribution
```

### 3. حقل جديد في users

```typescript
{
  personalWhatsApp: "201234567890" // رقم واتساب شخصي للتنبيهات
}
```

---

## 📊 جدول الحالات

| الحالة | الإجراء | الملف |
|--------|---------|-------|
| رسالة جديدة، لا مودريتور | توزيع تلقائي | `distribution.ts` |
| مودريتور ما ردش 10 دقائق (قبل أول رد) | تحويل لآخر | `shift-escalation` |
| **أول رد من مودريتور** | **تسجيل `firstModeratorReplyAt`** | `messages.ts` |
| عميل رد بعد أول رد + 5 دقائق | تنبيه واتساب | `post-reply-alerts` |
| عميل رد بعد أول رد + 15 دقيقة | تنبيه للإدارة | `post-reply-alerts` |
| محادثة مع AI + مودريتور online | تحويل تلقائي | `ai-distribution` |

---

## ⚠️ ملاحظات مهمة

### الفهارس المطلوبة في Firestore

```
whatsapp_conversations:
  - status, lastMessageDirection, firstModeratorReplyAt
  - status, assignedModerator, assignedToAi
```

### الأمان

- رقم الإدارة محمي في متغيرات البيئة
- WAHA API Key سري
- Cron endpoints محمية بـ `CRON_SECRET`

---

## 📝 ملخص التغييرات

✅ **تم:**
- إضافة الحقول الجديدة (`firstModeratorReplyAt`, `sharedWith`, `lastWhatsAppAlertAt`, `whatsAppAlertCount`)
- إنشاء `post-reply-alerts` cron للتنبيهات
- إنشاء `ai-distribution` cron لتوزيع محادثات AI
- تعديل `shift-escalation` لمنع التحويل بعد أول رد
- تسجيل أول رد في `messages.ts` و `save.ts`
- كتابة التوثيق الشامل

⏳ **المطلوب:**
- نشر الكود
- إضافة متغيرات البيئة
- إعداد Cron Jobs
- إضافة `personalWhatsApp` للمودريتورز
- إنشاء الفهارس في Firestore

---

**آخر تحديث:** أكتوبر 2026

