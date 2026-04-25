# 📱 خطة شاملة: تحويل صفحات الواتساب لتطبيق أندرويد بـ Capacitor

> **الهدف النهائي:** ملف `app-release.apk` جاهز للتثبيت، والموقع شغّال زي ما هو.
>
> **آخر تحديث:** 2026-04-25
> **الحالة العامة:** 🟡 قيد التنفيذ (المرحلة 0)

---

## 📋 جدول المحتويات
- [ملخص الفحص](#ملخص-الفحص-السريع-للمشروع)
- [المرحلة 0: التحضير](#-المرحلة-0-التحضير)
- [المرحلة 1: Responsive](#-المرحلة-1-تجهيز-الـ-responsive)
- [المرحلة 2: Capacitor](#-المرحلة-2-تركيب-capacitor)
- [المرحلة 3: Push Notifications](#-المرحلة-3-الإشعارات-fcm)
- [المرحلة 4: Native Enhancements](#-المرحلة-4-تحسينات-native)
- [المرحلة 5: APK Build](#-المرحلة-5-البناء-والـ-apk)
- [المرحلة 6: Testing](#-المرحلة-6-التست)
- [المرحلة 7: التوزيع](#-المرحلة-7-التوزيع)

---

## 🔍 ملخص الفحص السريع للمشروع
| البند | النتيجة |
|---|---|
| Next.js 15 App Router (SSR) | ✅ شغّال — هيفضل زي ما هو |
| Firebase Auth + Firestore + Storage | ✅ موجود في `src/firebase/index.ts` |
| 50+ API Routes سيرفر-سايد | ✅ هتفضل تشتغل من السيرفر |
| Webhook الواتساب من ميتا | ✅ مش هيتأثر إطلاقًا |
| صفحة الواتساب بها `mobileShowChat` state | ✅ نصف مُجهّزة للموبايل |
| Vercel Cron للمتابعة اليومية | ✅ مستقل تمامًا |

**الاستراتيجية:** Capacitor يلف WebView يحمّل `https://your-domain.com` مباشرة، مع طبقة Native للإشعارات والكاميرا.

---

## 🏁 المرحلة 0: التحضير
**الحالة:** 🟡 قيد التنفيذ
**المدة المقدّرة:** يوم واحد

### 0.1 المتطلبات على الجهاز
| الأداة | الإصدار المطلوب | الموجود | الحالة |
|---|---|---|---|
| Node.js | ≥ 20.x | v24.12.0 | ✅ |
| npm | ≥ 10 | 11.6.2 | ✅ |
| Java JDK | 17 | Temurin 17.0.18 | ✅ |
| Android Studio | آخر إصدار مستقر | مثبّت | ✅ |
| Android SDK | API 34+ | API 36.1 | ✅ |
| Build-Tools | — | 36.1.0 + 37.0.0 | ✅ |
| Platform-Tools | — | 37.0.0 | ✅ |
| Emulator | — | 36.5.11 | ⚠️ Hypervisor failed |
| `JAVA_HOME` env var | — | متضبط (User scope) | ✅ |
| `ANDROID_HOME` env var | — | متضبط (User scope) | ✅ |
| `PATH` updated | — | java + adb + emulator | ✅ |

### 0.2 قرارات لازم تتاخد
| القرار | القيمة | الحالة |
|---|---|---|
| اسم التطبيق | `cveeez` | ✅ |
| Application ID | `net.cveeez.whatsapp` | ✅ |
| الدومين الإنتاج (HTTPS) | `https://cveeez-dashboard.vercel.app/` | ✅ |
| اللوجو | استخدام اللوجو الحالي من `public/` | ✅ |
| الـ Roles المسموحة | admin, moderator, team_leader, moderator_manager | ✅ |

### 0.3 ضبط `next.config.ts` لتوافق WebView
- [ ] التأكد إن `X-Frame-Options: SAMEORIGIN` مش بيمنع Capacitor
- [ ] إضافة `Access-Control-Allow-Origin` للأصول لو لازم

---

## 📐 المرحلة 1: تجهيز الـ Responsive
**الحالة:** ✅ مكتملة (الكود الموجود ممتاز للموبايل)
**المدة الفعلية:** ساعة واحدة (audit only)

### 1.1 نتائج الفحص
| # | الصفحة | المسار | حالة الـ Responsive |
|---|---|---|---|
| 1 | الواتساب الرئيسي | `src/app/dashboard/whatsapp/page.tsx` | ✅ `mobileShowChat` toggle |
| 2 | تحليلات الواتساب | `src/app/dashboard/whatsapp-analytics/page.tsx` | ✅ grid + flex responsive |
| 3 | حملات (Broadcast) | `src/app/dashboard/whatsapp-broadcast/page.tsx` | ✅ |
| 4 | إعادة التوصيل | `src/app/dashboard/re-engage/page.tsx` | ✅ |
| 5 | إعدادات الواتساب | `src/app/dashboard/whatsapp/settings/page.tsx` | ✅ |
| 6 | الـ Login | `src/app/login/page.tsx` | ✅ |

### 1.2 الـ Infrastructure الموجودة بالفعل
- ✅ `<BottomNavigation />` في dashboard layout (`md:hidden`)
- ✅ `SidebarProvider` auto-collapses على الموبايل
- ✅ `pb-28 md:pb-8` للـ bottom nav clearance
- ✅ `overflow-x-hidden` على main + SidebarInset
- ✅ `safe-area-inset-bottom` للـ iOS notch
- ✅ Responsive padding `p-3 sm:p-4 md:p-6 lg:p-8`

### 1.3 معيار القبول
- [x] الكود يستخدم Tailwind responsive prefixes بشكل صحيح
- [x] مفيش horizontal scroll (overflow-x-hidden موجود)
- [ ] اختبار حقيقي على جهاز فعلي في Phase 6

---

## 🧩 المرحلة 2: تركيب Capacitor
**الحالة:** ⏳ في الانتظار
**المدة المقدّرة:** يوم واحد

### 2.1 التثبيت
- [ ] `npm install @capacitor/core @capacitor/cli @capacitor/android`
- [ ] `npx cap init "Cveezy WhatsApp" com.cveezy.whatsapp --web-dir=public`
- [ ] `npx cap add android`

### 2.2 إعداد `capacitor.config.ts`
- [ ] إضافة `server.url` بالدومين الإنتاج
- [ ] إضافة `allowNavigation` للدومينات الموثوقة
- [ ] ضبط `androidScheme: 'https'`
- [ ] إعداد PushNotifications presentation options

### 2.3 صلاحيات الأندرويد في `AndroidManifest.xml`
- [ ] `INTERNET` (افتراضي)
- [ ] `POST_NOTIFICATIONS`
- [ ] `WAKE_LOCK`, `VIBRATE`
- [ ] `RECEIVE_BOOT_COMPLETED`
- [ ] `READ_MEDIA_IMAGES`

### 2.4 أيقونة وSplash Screen
- [ ] تجهيز `logo.png` (1024×1024)
- [ ] تجهيز `splash.png` (2732×2732)
- [ ] `npx @capacitor/assets generate --android`

### 2.5 تجربة أولى
- [ ] `npx cap sync android`
- [ ] `npx cap open android`
- [ ] تشغيل على Emulator والتأكد من تحميل الموقع
- [ ] اختبار Login

---

## 🔔 المرحلة 3: الإشعارات (FCM)
**الحالة:** ⏳ في الانتظار
**المدة المقدّرة:** 3-5 أيام

### 3.1 Firebase Console
- [ ] تفعيل Cloud Messaging
- [ ] إضافة Android app بـ Application ID
- [ ] تنزيل `google-services.json` ووضعه في `android/app/`
- [ ] الحصول على Service Account JSON للسيرفر

### 3.2 تركيب الـ Plugin
- [ ] `npm install @capacitor/push-notifications`
- [ ] `npx cap sync android`

### 3.3 إنشاء `src/lib/native/push.ts`
- [ ] دالة `initPushNotifications()` مع `Capacitor.isNativePlatform()`
- [ ] حفظ الـ FCM token في Firestore: `users/{uid}/devices/{deviceId}`
- [ ] handlers لـ `pushNotificationReceived` و `pushNotificationActionPerformed`

### 3.4 إنشاء `src/app/api/whatsapp/notify/route.ts`
- [ ] استقبال webhook event
- [ ] جلب المسؤولين عن المحادثة
- [ ] قراءة FCM tokens من Firestore
- [ ] إرسال notification عبر FCM HTTP v1 API

### 3.5 تعديل `src/app/api/whatsapp/webhook/route.ts`
- [ ] استدعاء `/api/whatsapp/notify` بعد حفظ الرسالة (fire-and-forget)

### 3.6 معيار القبول
- [ ] إرسال رسالة واتساب اختبارية
- [ ] التطبيق المغلق يستقبل notification ≤ 3 ثوان
- [ ] الضغط على notification يفتح المحادثة الصحيحة

---

## 📷 المرحلة 4: تحسينات Native
**الحالة:** ⏳ في الانتظار
**المدة المقدّرة:** 2-3 أيام

| الميزة | الـ Plugin | الحالة |
|---|---|---|
| كاميرا أصلية | `@capacitor/camera` | ⏳ |
| رفع ملفات | `@capacitor/filesystem` | ⏳ |
| Status bar | `@capacitor/status-bar` | ⏳ |
| Splash screen | `@capacitor/splash-screen` | ⏳ |
| Back button handler | `@capacitor/app` | ⏳ |

كل ميزة تستخدم `Capacitor.isNativePlatform()` ضمان عدم تأثر الموقع.

---

## 🏗️ المرحلة 5: البناء والـ APK
**الحالة:** ⏳ في الانتظار
**المدة المقدّرة:** يوم واحد

### 5.1 إعداد التوقيع
- [ ] إنشاء `cveezy-release.keystore` بـ keytool
- [ ] حفظ نسخة احتياطية من الـ keystore
- [ ] حفظ كلمة المرور في مكان آمن

### 5.2 ضبط `android/app/build.gradle`
- [ ] إضافة `signingConfigs.release`
- [ ] ربط `buildTypes.release` بالـ signing config

### 5.3 بناء الـ APK
- [ ] `cd android && ./gradlew assembleRelease`
- [ ] التحقق من `app/build/outputs/apk/release/app-release.apk`
- [ ] (اختياري) `./gradlew bundleRelease` للـ AAB

---

## ✅ المرحلة 6: التست
**الحالة:** ⏳ في الانتظار
**المدة المقدّرة:** 2-3 أيام

### Checklist
- [ ] Login شغّال (Firebase Auth)
- [ ] الجلسة تتحفظ بعد إغلاق التطبيق
- [ ] قائمة المحادثات تتحدّث realtime
- [ ] الـ chat يبعث ويستقبل
- [ ] رفع صورة من الكاميرا/المعرض
- [ ] الإشعارات تشتغل والتطبيق مقفول
- [ ] الضغط على notification يفتح المحادثة
- [ ] الـ back button يرجّع، مش يقفل
- [ ] التحليلات تظهر صح
- [ ] إعادة التوصيل تشتغل
- [ ] الموقع على الديسكتوب لسه شغّال ✅

### الأجهزة المستهدفة
- [ ] Android 10 (API 29) — أقل إصدار
- [ ] Android 13 (API 33) — permissions الإشعارات
- [ ] Android 14 (API 34) — أحدث

---

## 🚀 المرحلة 7: التوزيع
**الحالة:** ⏳ في الانتظار

| الطريقة | الحالة |
|---|---|
| تثبيت مباشر للـ APK | ⏳ |
| Firebase App Distribution | ⏳ |
| Google Play Store | ⏳ (اختياري) |

---

## 📊 الجدول الزمني الكلي

| المرحلة | المدة | تجمعية | الحالة |
|---|---|---|---|
| 0. تحضير | 1 يوم | 1 | 🟡 قيد التنفيذ |
| 1. Responsive | 2-4 أيام | 5 | ⏳ |
| 2. Capacitor setup | 1 يوم | 6 | ⏳ |
| 3. Push notifications | 3-5 أيام | 11 | ⏳ |
| 4. Native enhancements | 2-3 أيام | 14 | ⏳ |
| 5. Build + APK | 1 يوم | 15 | ⏳ |
| 6. Testing | 2-3 أيام | 18 | ⏳ |

---

## ⚠️ المخاطر والحلول

| المخاطرة | الاحتمال | الحل | الحالة |
|---|---|---|---|
| Google Play يرفض wrapper app | منخفض | إضافة push + camera | ⏳ |
| X-Frame-Options يمنع التحميل | منخفض جدًا | WebView مش iframe | ⏳ |
| Firebase Auth Google popup | متوسط | `@capacitor-firebase/authentication` | ⏳ |
| إنترنت ضعيف = تجربة سيئة | عالي | splash + retry logic | ⏳ |
| فقدان keystore | كارثي | نسختين احتياطيتين | ⏳ |
| المسار العربي يكسر Gradle | حصل فعلاً | ✅ Junction `C:\dev\cveeez` | ✅ |

## 🔗 ملاحظة مهمة: Junction Path

علشان مسار المشروع فيه عربي (`نهائي`)، Gradle ما كان يقدر يقرأ JAR files (الحروف بتتحول لـ ?????). الحل: **junction** من ASCII path.

- **الموقع الأصلي للمشروع:** `D:\نهائي\cveeezDash-main` (مش بيتغير)
- **الـ junction للأدوات:** `C:\dev\cveeez` (نفس الملفات بالظبط)

**أوامر Gradle/Build لازم تتشغّل من `C:\dev\cveeez` مش من المسار الأصلي.**

أوامر `npm`, `npx cap sync`, `git` كلها بتشتغل من أي مسار — بس Gradle/Java هما اللي ليهم المشكلة.

---

## 📝 سجل التنفيذ

| التاريخ | المرحلة | ما تم تنفيذه |
|---|---|---|
| 2026-04-25 | 0 | ✅ إنشاء ملف الخطة |
| 2026-04-25 | 0.1 | ✅ تأكيد Node.js v24.12.0 و npm 11.6.2 |
| 2026-04-25 | 0.1 | ✅ JDK 17 Temurin مكتشف في Adoptium |
| 2026-04-25 | 0.1 | ✅ Android Studio + SDK API 36.1 + Build-Tools |
| 2026-04-25 | 0.1 | ✅ ضبط `JAVA_HOME` و `ANDROID_HOME` على User scope |
| 2026-04-25 | 0.1 | ✅ تحديث PATH لـ java + adb + emulator |
| 2026-04-25 | 0.2 | ✅ القرارات: cveeez / net.cveeez.whatsapp / vercel / لوجو حالي |
| 2026-04-25 | 0 | ⚠️ Hypervisor driver للـ emulator فشل — هنستخدم جهاز فعلي بدلاً |
| 2026-04-25 | 1 | ✅ audit الـ responsive — الكود ممتاز ومش محتاج تعديلات |
| 2026-04-26 | 2 | ✅ تثبيت Capacitor core + cli + android |
| 2026-04-26 | 2 | ✅ كتابة `capacitor.config.ts` بـ server.url للـ Vercel |
| 2026-04-26 | 2 | ✅ تنفيذ `npx cap add android` — مجلد android تم إنشاؤه |
| 2026-04-26 | 2 | ✅ إضافة 9 صلاحيات في AndroidManifest.xml |
| 2026-04-26 | 2 | ⚠️ مشكلة المسار العربي حلّت بـ **junction** `C:\dev\cveeez` ← `D:\نهائي\cveeezDash-main` |
| 2026-04-26 | 2 | ✅ Gradle 8.13 شغّال مع JDK 17 من المسار الجديد |
| 2026-04-26 | 2 | ⚠️ Capacitor 8.3.1 محتاج JDK 21 — JDK 17 ماكفاش |
| 2026-04-26 | 2 | ✅ تثبيت JDK 21 Temurin عبر winget |
| 2026-04-26 | 2 | ✅ تحديث JAVA_HOME لـ JDK 21 + كتابة `local.properties` |
| 2026-04-26 | 2 | 🎉 **أول Debug APK اتبنى بنجاح — 3.97 MB** |
| 2026-04-26 | 2 | 📍 المسار: `C:\dev\cveeez\android\app\build\outputs\apk\debug\app-debug.apk` |
| 2026-04-26 | 3 | ✅ تسجيل دخول Firebase CLI كـ alkharfy1@gmail.com |
| 2026-04-26 | 3 | ✅ إنشاء Android app في Firebase: net.cveeez.whatsapp |
| 2026-04-26 | 3 | ✅ تنزيل google-services.json لـ android/app/ |
| 2026-04-26 | 3 | ✅ تثبيت 4 plugins: push-notifications + app + status-bar + splash-screen |
| 2026-04-26 | 3 | ✅ npx cap sync android — كل الـ plugins متعرّفة |
| 2026-04-26 | 3 | ✅ تأكيد إن Firebase Admin SDK معدّ على السيرفر — مش محتاج credentials جديدة |
| 2026-04-26 | 3 | ✅ إنشاء `src/lib/native/push.ts` — يسجّل FCM token في Firestore |
| 2026-04-26 | 3 | ✅ إنشاء `src/app/api/whatsapp/notify/route.ts` — يبعث FCM للمستخدمين |
| 2026-04-26 | 3 | ✅ تسجيل دخول Vercel CLI كـ alkharfy1-6344 |
| 2026-04-26 | 3 | ✅ إضافة `INTERNAL_API_SECRET` على Vercel (Production + Development) |
| 2026-04-26 | 3 | ✅ إضافة `INTERNAL_API_SECRET` على `.env.local` |
| 2026-04-26 | 3 | ✅ إنشاء helper `src/lib/push-fcm.ts` — يبعث FCM ويمسح tokens فاسدة |
| 2026-04-26 | 3 | ✅ ربط 4 نقاط في الـ webhook بإشعارات FCM (assignment / escalation / low-confidence / classification) |
| 2026-04-26 | 3 | ✅ استدعاء `initPushNotifications` في صفحة الواتساب الرئيسية |
| 2026-04-26 | 3 | ✅ TypeScript typecheck بدون errors |
| 2026-04-26 | 3 | ⚠️ Preview env على Vercel لسه ناقص (CLI prompt issue) — مش حرج |

---

## 🎯 المنتج النهائي
1. **`app-release.apk`** ينزل ويتثبّت على أي أندرويد
2. **الموقع** على دومينه شغّال زي ما هو
3. **نفس قاعدة البيانات** و Firebase
4. **إشعارات أصلية** زي الواتساب
5. **صيانة واحدة** — تعدّل في Next.js، التطبيق يأخذ التحديث تلقائيًا
