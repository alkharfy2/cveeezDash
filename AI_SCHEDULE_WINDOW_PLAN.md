# خطة تنفيذ ميزة جدولة تشغيل AI (نسخة تنفيذية V1)

> تاريخ التحديث: 22 أبريل 2026
> النطاق: واتساب الرئيسي (ليس sales)
> الهدف: تشغيل/إيقاف ردود AI التلقائية حسب وقت يومي محدد

---

## 1) المطلوب بدقة

الأدمن يقدر يفعّل "مود الجدولة" ويحدد:
- وقت بداية يومي
- وقت نهاية يومي
- المنطقة الزمنية

النظام يطبق السياسة على كل رسالة جديدة:
- داخل النافذة الزمنية: AI يعمل بشكل طبيعي
- خارج النافذة: AI لا يرسل/يقترح رد تلقائي

---

## 2) توافق الخطة مع الكود الحالي

### الوضع الحالي في المشروع
- إعدادات AI محفوظة في `whatsapp_settings/ai`
- إعدادات التوزيع محفوظة في `whatsapp_settings/distribution`
- قرار تشغيل AI يتم داخل webhook في
  `src/app/api/whatsapp/webhook/route.ts`

### قرار التصميم في V1
- وضع حقول الجدولة داخل `whatsapp_settings/distribution` لأن webhook يقرأه بالفعل.
- عدم إدخال fallback أو manual override في V1 لتقليل المخاطر وتسريع الإطلاق.
- إبقاء السلوك الحالي كما هو عندما تكون الجدولة غير مفعلة (non-breaking).

---

## 3) تصميم البيانات (Firestore)

Document: `whatsapp_settings/distribution`

حقول جديدة:
- `aiScheduleEnabled: boolean` (افتراضي `false`)
- `aiScheduleStart: string` بصيغة `HH:mm` (افتراضي `10:00`)
- `aiScheduleEnd: string` بصيغة `HH:mm` (افتراضي `20:00`)
- `aiScheduleTimezone: string` IANA timezone (افتراضي `Africa/Cairo`)

---

## 4) منطق التنفيذ

دالة مركزية في `whatsapp-firestore.ts`:
- `isAiAllowedBySchedule(settings, now?)`

السلوك:
1. لو `aiScheduleEnabled = false` => السماح دائمًا
2. تحويل الوقت الحالي إلى المنطقة الزمنية المحددة
3. مقارنة الوقت الحالي بالنافذة
   - نافذة عادية: `start <= now < end`
   - نافذة تتخطى منتصف الليل: `now >= start OR now < end`
4. لو المدخلات غير صالحة (وقت/Timezone) => منع آمن (fail-safe)

---

## 5) الدمج في مسار الرسائل

في `src/app/api/whatsapp/webhook/route.ts`:
- قبل `shouldAiProcess` يتم فحص schedule
- يصبح شرط تشغيل AI مرتبط بـ:
  - `aiEnabled`
  - `!aiPaused`
  - شروط hybrid الحالية (إن وجدت)
  - **Schedule allowed now**

---

## 6) واجهة الإدارة

الملف: `src/app/dashboard/whatsapp/settings/page.tsx`

إضافة قسم جديد:
- Toggle: تفعيل جدولة AI
- Input وقت بداية
- Input وقت نهاية
- Input للـ timezone
- مؤشر لحظي للحالة:
  - داخل النافذة
  - خارج النافذة

ملاحظة توضيحية في الواجهة:
- الجدولة تؤثر على الردود التلقائية للـ AI فقط.

---

## 7) API settings

الملف: `src/app/api/whatsapp/settings/route.ts`

PATCH يقبل الحقول الجديدة مع validation:
- `HH:mm` للوقت
- timezone نصي غير فارغ

---

## 8) حالات الحافة

- `start == end` => غير صالح (تعامل كخارج نافذة)
- timezone غير صالح => Fail-safe (منع)
- نافذة منتصف الليل مدعومة
- أي خطأ parsing لا يكسر webhook

---

## 9) معايير القبول

- الأدمن يقدر يحفظ إعدادات الجدولة من شاشة الإعدادات
- AI يتوقف تلقائي خارج الوقت المحدد
- AI يعمل تلقائي داخل الوقت المحدد
- دعم صحيح لفترة تتخطى منتصف الليل
- لا يوجد كسر للـ hybrid mode أو الإعدادات الحالية

---

## 10) نطاق ما بعد V1

- Manual override مؤقت (force on/off)
- fallback behavior عند إيقاف AI زمنيًا
- توسيع نفس السياسة إلى `webhook-sales` بإعدادات مستقلة
