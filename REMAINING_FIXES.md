# 🔧 الإصلاحات المتبقية - خطة التنفيذ اليدوي

> **الحالة:** 36/39 مشكلة تم حلها تلقائياً  
> **المتبقي:** 3 مشاكل تحتاج تدخل يدوي  
> **البيلد:** ✅ شغال - 42 صفحة - 0 أخطاء

---

## 1. 🔔 VAPID Key — تفعيل Push Notifications

**المشكلة:** الـ Push Notifications معطلة لأن المفتاح لسه placeholder  
**الملف:** `.env.local`  
**القيمة الحالية:** `NEXT_PUBLIC_FIREBASE_VAPID_KEY=YOUR_VAPID_KEY_HERE`

### خطوات الإصلاح:

1. افتح [Firebase Console](https://console.firebase.google.com/)
2. اختار مشروع CVeeez
3. روح لـ **Project Settings** (أيقونة الترس)
4. اضغط على تاب **Cloud Messaging**
5. تحت **Web configuration** → اضغط **Generate key pair**
6. انسخ المفتاح اللي ظهر
7. افتح ملف `.env.local` في المشروع
8. استبدل السطر ده:
   ```
   NEXT_PUBLIC_FIREBASE_VAPID_KEY=YOUR_VAPID_KEY_HERE
   ```
   بالمفتاح الحقيقي:
   ```
   NEXT_PUBLIC_FIREBASE_VAPID_KEY=BPa1234567890abcdefghijklmnop...
   ```
9. أعد تشغيل السيرفر: `npm run dev`

### التأكد إنه شغال:
- افتح الموقع → هيطلب إذن الإشعارات → اقبل
- جرب تعمل إجراء بيبعت إشعار (مثلاً تغيير حالة مهمة)

---

## 2. 📱 Facebook Ads Token — ربط إعلانات فيسبوك

**المشكلة:** الـ Facebook Ads integration مش شغال — التوكن placeholder  
**الملف:** `.env.local`

### خطوات الإصلاح:

1. افتح [Facebook Developer Dashboard](https://developers.facebook.com/)
2. سجل دخول بحساب الفيسبوك المرتبط بالإعلانات
3. اختار التطبيق بتاعك (أو أنشئ واحد جديد)
4. روح لـ **Settings** → **Basic**
5. انسخ الـ **App ID** و **App Secret**
6. لتوليد Access Token طويل المدى:
   - روح لـ [Graph API Explorer](https://developers.facebook.com/tools/explorer/)
   - اختار التطبيق
   - اضغط **Generate Access Token**
   - اختار الصلاحيات: `ads_read`, `ads_management`
   - انسخ التوكن
7. حط التوكن في `.env.local`:
   ```
   FACEBOOK_ADS_TOKEN=EAAxxxxxxxxxxxxxxxxxxxxxxx
   ```
8. أعد تشغيل السيرفر

### ملاحظة مهمة:
- التوكن بينتهي بعد فترة — محتاج تعمله refresh دوري
- للإنتاج، الأفضل تستخدم **System User Token** من Business Manager عشان ما ينتهيش

---

## 3. 🧪 إضافة Tests — تغطية اختبارات

**المشكلة:** المشروع فيه 0 tests — مفيش أي testing framework  
**المجهود:** كبير (جلسة منفصلة)

### خطوات الإعداد:

#### أ. تركيب Vitest + React Testing Library:
```bash
npm install -D vitest @testing-library/react @testing-library/jest-dom @vitejs/plugin-react jsdom
```

#### ب. إنشاء ملف الإعدادات `vitest.config.ts`:
```typescript
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    globals: true,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
```

#### ج. إنشاء ملف Setup `src/test/setup.ts`:
```typescript
import '@testing-library/jest-dom';
```

#### د. إضافة سكريبت في `package.json`:
```json
{
  "scripts": {
    "test": "vitest",
    "test:run": "vitest run",
    "test:coverage": "vitest run --coverage"
  }
}
```

### الأولويات في كتابة Tests:

| الأولوية | الملف/المنطقة | نوع الاختبار | السبب |
|----------|--------------|-------------|-------|
| 🔴 عالية | `src/lib/rate-limiter.ts` | Unit | أمني — لازم نتأكد إنه شغال |
| 🔴 عالية | `src/lib/validators.ts` | Unit | أمني — HTML sanitization |
| 🟡 متوسطة | `src/lib/invoice-service.ts` | Unit | مالي — حسابات الفواتير |
| 🟡 متوسطة | `src/lib/storage-service.ts` | Unit | رفع الملفات |
| 🟢 عادية | `src/components/ui/*` | Component | الـ UI components الأساسية |
| 🟢 عادية | `src/app/api/*` | Integration | الـ API routes |

### مثال على أول Test:
```typescript
// src/lib/__tests__/rate-limiter.test.ts
import { describe, it, expect, beforeEach } from 'vitest';
import { rateLimit } from '../rate-limiter';

describe('Rate Limiter', () => {
  beforeEach(() => {
    // reset state between tests
  });

  it('should allow requests under the limit', () => {
    const result = rateLimit('127.0.0.1', { maxRequests: 5, windowMs: 60000 });
    expect(result).toBeNull();
  });

  it('should block requests over the limit', () => {
    for (let i = 0; i < 5; i++) {
      rateLimit('127.0.0.1', { maxRequests: 5, windowMs: 60000 });
    }
    const result = rateLimit('127.0.0.1', { maxRequests: 5, windowMs: 60000 });
    expect(result).not.toBeNull();
  });
});
```

---

## ✅ Checklist

- [ ] VAPID Key — تم التوليد والإضافة في `.env.local`
- [ ] VAPID Key — تم اختبار الإشعارات
- [ ] Facebook Token — تم التوليد والإضافة (لو مطلوب)
- [ ] Vitest — تم التركيب
- [ ] Tests — تم كتابة أول 5 tests على الأقل
- [ ] Tests — تغطية الملفات الأمنية (rate-limiter, validators)

---

## 4. 🔑 تحديث أسماء متغيرات البيئة (Environment Variables)

> **سبب التغيير:** تم نقل مفاتيح API من `NEXT_PUBLIC_` (مكشوفة في المتصفح) إلى server-only

### في ملف `.env.local` غيّر الأسماء دي:

```diff
# Airtable (كان مكشوف في المتصفح)
- NEXT_PUBLIC_AIRTABLE_API_KEY=...
+ AIRTABLE_API_KEY=...
- NEXT_PUBLIC_AIRTABLE_BASE_ID=...
+ AIRTABLE_BASE_ID=...

# Facebook Ads (كان مكشوف في المتصفح)
- NEXT_PUBLIC_FACEBOOK_ACCESS_TOKEN=...
+ FACEBOOK_ACCESS_TOKEN=...
- NEXT_PUBLIC_FACEBOOK_AD_ACCOUNT_ID=...
+ FACEBOOK_AD_ACCOUNT_ID=...

# أضف هذا السطر الجديد (يخبر الـ frontend إن Facebook مُعد بدون تسريب التوكن)
+ NEXT_PUBLIC_FACEBOOK_ADS_CONFIGURED=true
```

### Checklist:
- [ ] تم تغيير `NEXT_PUBLIC_AIRTABLE_API_KEY` → `AIRTABLE_API_KEY`
- [ ] تم تغيير `NEXT_PUBLIC_AIRTABLE_BASE_ID` → `AIRTABLE_BASE_ID`
- [ ] تم تغيير `NEXT_PUBLIC_FACEBOOK_ACCESS_TOKEN` → `FACEBOOK_ACCESS_TOKEN`
- [ ] تم تغيير `NEXT_PUBLIC_FACEBOOK_AD_ACCOUNT_ID` → `FACEBOOK_AD_ACCOUNT_ID`
- [ ] تم إضافة `NEXT_PUBLIC_FACEBOOK_ADS_CONFIGURED=true`
- [ ] تم عمل نفس التغييرات في بيئة الـ Production (Vercel/Firebase)

---

> **ملاحظة:** لو محتاج مساعدة في أي خطوة من دول، قولي وهنفذها سوا.
