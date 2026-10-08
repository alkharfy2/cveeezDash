# CVeeez Dashboard — Automation Plan
## تاريخ: 2026-03-14
---
## 1. ملخص الحالة الحالية
### ✅ ما هو موجود ويعمل بالفعل

| الميزة | الحالة | الموقع |
|--------|--------|--------|
| إدارة المهام (Tasks CRUD) | ✅ كامل | `/dashboard/tasks`, `/dashboard/create-task` |
| نظام الأدوار (RBAC) | ✅ كامل | 7 أدوار: admin, moderator, designer, client, team_leader, designer_manager, moderator_manager |
| الإشعارات (FCM + In-App) | ✅ كامل | `notifications.ts`, `fcm-service.ts`, Cloud Function `sendNotification` |
| تتبع الأنشطة (Audit Log) | ✅ كامل | `activity-logger.ts`, 20 نوع نشاط |
| الفواتير | ✅ كامل | `invoice-service.ts` |
| التوزيع الذكي الأساسي | ✅ جزئي | `SmartAssignment.tsx` — يعتمد على عدد التاسكات النشطة فقط |
| لوحات تحكم حسب الدور | ✅ كامل | Admin, Moderator, Designer, Client, Team Leader |
| Charts (Recharts) | ✅ كامل | `recharts` مثبت ومستخدم في 4 مكونات |
| تقارير PDF | ✅ كامل | `pdf-export-v2.ts` — 3 أنواع تقارير |
| تمربط Airtable | ✅ كامل | `airtable-service.ts` |
| نظام الدفع SMS | ✅ كامل | `sms-matching-service.ts` + `sms-payments-service.ts` |
| Genkit AI مهيأ | ✅ كامل | Gemini 2.5 Flash, flow واحد مكتمل |
| Shadcn UI + Tailwind | ✅ كامل | 30+ مكون Radix UI |
| RTL + i18n | ✅ كامل | `LanguageContext.tsx` — عربي/إنجليزي |
| Cloud Functions | ✅ كامل | 4 functions: sendNotification, checkOverdueTasks, sendWelcomeNotification, cleanOldNotifications |
| نظام الألعاب (Gamification) | ✅ كامل | Points, Levels, Badges, Goals, Leaderboard |
| التحقق من المدفوعات | ✅ كامل | Confidence-based SMS matching |

### ❌ ما هو ناقص ومطلوب إضافته

| الميزة | الحالة | الأهمية |
|--------|--------|---------|
| QC Checklist للتاسك | ❌ غير موجود | 🔴 عالية |
| Rejection Tracker | ❌ غير موجود | 🟡 متوسطة |
| Data Completeness Gate | ❌ غير موجود | 🔴 عالية |
| Smart Assignment محسّن (بالرفض + السرعة + التخصص) | ⚠️ أساسي فقط | 🟡 متوسطة |
| AI Auto-QC | ❌ غير موجود | 🔴 عالية |
| Unified AI CV Writer | ❌ غير موجود (مرجع فقط بدون تنفيذ) | 🔴 عالية |
| Designer Performance Dashboard | ❌ غير موجود | 🟡 متوسطة |
| Auto Delay Alerts محسّنة | ⚠️ أساسي (كل ساعة بدون مستويات) | 🟡 متوسطة |
| Auto Client Feedback | ❌ غير موجود | 🟢 منخفضة |
| Auto Daily Report | ❌ غير موجود | 🟢 منخفضة |
| Template Enforcement | ❌ غير موجود (لا يوجد صفحة cv-templates) | 🟢 منخفضة |
| AI Weekly Comparison Report | ❌ غير موجود | 🟢 منخفضة |

### ⚠️ ما هو مرجع بدون تنفيذ

- `/dashboard/cv-ai` — مرجع في كود التاسك لكن الصفحة غير موجودة
- `ai-cv-builder.ts` — مستورد في `dev.ts` لكن الملف غير موجود
- `generate-skills-list.ts` — مستورد في `dev.ts` لكن الملف غير موجود
- `ats-score.ts` — مستورد في `dev.ts` لكن غير موجود

---

## 2. قائمة التعارضات

### تعارض 1: TaskStatus لا يشمل حالات جديدة مطلوبة
- **الحالي:** `'new' | 'in_progress' | 'submitted' | 'to_review' | 'done' | 'cancelled'`
- **المطلوب:** إضافة `'ready_for_design'` (بوابة اكتمال البيانات) + `'revision'` / `'rejected'` (نظام الرفض) + `'delayed'` (تنبيهات التأخير)
- **التأثير:** تغيير `TaskStatus` type سيؤثر على كل مكان يستخدم هذا النوع (10+ ملف)
- **الحل المقترح:** إضافة الحالات الجديدة تدريجياً مع backward compatibility

### تعارض 2: SmartAssignment الحالي بسيط جداً
- **الحالي:** `SmartAssignment.tsx` يعتمد فقط على عدد التاسكات النشطة + نسبة الإكمال
- **المطلوب:** خوارزمية متقدمة تشمل نسبة الرفض + السرعة + التخصص + حالة التدريب
- **التأثير:** يجب إعادة كتابة المكون أو إنشاء خدمة منفصلة يستدعيها
- **الحل المقترح:** إنشاء `/src/lib/task-assignment.ts` كخدمة وتحديث `SmartAssignment.tsx` لاستخدامها

### تعارض 3: لا يوجد state machine مركزي للتاسكات
- **الحالي:** تغيير الحالة يتم مباشرة بـ `updateDoc()` بدون validation
- **المطلوب:** QC Checklist يمنع التحويل لـ "done" + Data Gate يمنع التوزيع
- **التأثير:** يجب إضافة middleware/validation قبل كل تغيير حالة
- **الحل المقترح:** إنشاء دالة `validateStatusTransition()` مركزية تُستدعى قبل أي `updateDoc`

### تعارض 4: صفحة create-task لا تتحقق من اكتمال البيانات
- **الحالي:** الحقول الإلزامية هي `clientName`, `clientPhone`, `services` فقط
- **المطلوب:** حقول مختلفة حسب نوع الخدمة (ATS, Europass, Cover Letter, etc.)
- **التأثير:** تعديل validation logic في صفحة الإنشاء
- **الحل المقترح:** إنشاء `/src/lib/data-completeness.ts` واستدعاؤها عند التوزيع

### تعارض 5: dev.ts يستورد ملفات AI غير موجودة
- **الحالي:** 3 imports تشير لملفات غير موجودة → خطأ build
- **التأثير:** يجب إنشاء هذه الملفات أو حذف الاستيرادات
- **الحل المقترح:** إنشاء الملفات المطلوبة أو تعليق الاستيرادات المعلقة

### تعارض 6: Tab grid في صفحة التاسك 6 أعمدة
- **الحالي:** `grid-cols-3 sm:grid-cols-6` — 6 tabs
- **المطلوب:** إضافة Tab سابع (QC)
- **التأثير:** يجب تعديل الـ grid ليصبح `grid-cols-4 sm:grid-cols-7` أو استخدام scroll
- **الحل المقترح:** استخدام `overflow-x-auto` أو تحويل لـ scrollable tabs

### تعارض 7: Firestore Rules لا تشمل Collections الجديدة
- **الحالي:** لا يوجد rules لـ `rejections`, `daily-reports`, `client-feedback`, `qc-checklists`
- **المطلوب:** إضافة rules لكل collection جديد
- **الحل المقترح:** تحديث `firestore.rules` بالقواعد المطلوبة

### تعارض 8: Cloud Functions بيئة Node 18 بدون scheduled functions
- **الحالي:** `checkOverdueTasks` موجود لكن basique
- **المطلوب:** Cloud Scheduler لـ daily report (5 PM) + weekly report + delay checks محسّنة
- **التأثير:** نحتاج تحديث `functions/src/index.ts` أو تنظيمه في ملفات فرعية
- **الحل المقترح:** الإبقاء على ملف واحد `index.ts` لتجنب التعقيد، أو تنظيم بـ imports

---

## 3. قائمة المخاطر

| # | المخطر | الاحتمال | التأثير | الحل |
|---|--------|----------|---------|------|
| 1 | تغيير `TaskStatus` type يكسر أماكن أخرى | متوسط | عالي | إضافة الحالات الجديدة كـ union types مع backward compatibility |
| 2 | AI Auto-QC يعطي نتائج غلط (false positives) | متوسط | متوسط | جعل النتيجة informational أولاً مش blocking، ثم تشديد لاحقاً |
| 3 | Cloud Functions scheduled تحتاج Firebase Blaze plan | منخفض | عالي | التأكد إن المشروع على Blaze plan (الـ checkOverdueTasks شغال = Blaze موجود) |
| 4 | Genkit API costs مع Auto-QC على كل تاسك | متوسط | منخفض | Gemini 2.5 Flash رخيص (أقل من $0.01 لكل request) |
| 5 | Performance — queries كتير على Firestore | متوسط | متوسط | استخدام compound indexes + pagination + caching |
| 6 | الترجمة — كل الإضافات لازم عربي + إنجليزي | منخفض | منخفض | إضافة translation keys في LanguageContext |
| 7 | صفحة cv-ai غير موجودة وفيه referece ليها | مؤكد | منخفض | إنشاؤها كجزء من المهمة 6 (Unified CV Writer) |
| 8 | dev.ts يستورد ملفات AI غير موجودة | مؤكد | عالي | يجب إصلاح فوراً (build error) |

---

## 4. خطة التنفيذ بالترتيب

### المرحلة الأولى: الأساسيات (تمنع الرفض)

| # | المهمة | الملفات المتأثرة | الوصف |
|---|--------|------------------|-------|
| 1 | **إصلاح dev.ts** — حذف/تعليق imports المعلقة | `src/ai/dev.ts` | إصلاح build errors فوراً |
| 2 | **Data Completeness Gate** | `src/lib/data-completeness.ts` (جديد), `src/app/dashboard/create-task/page.tsx` (تعديل) | بوابة اكتمال البيانات حسب نوع الخدمة |
| 3 | **QC Checklist Tab** | `src/components/qc-checklist/qc-checklist-tab.tsx` (جديد), `src/components/qc-checklist/qc-checklist-item.tsx` (جديد), `src/hooks/use-qc-checklist.ts` (جديد), `src/app/dashboard/tasks/[id]/page.tsx` (تعديل), `src/lib/types.ts` (تعديل) | Tab QC + منع التحويل لـ done بدون إكمال |
| 4 | **Unified AI CV Writer** | `src/ai/flows/unified-cv-writer.ts` (جديد), صفحة `/dashboard/cv-ai/page.tsx` (جديد) | كاتب CV موحد بالـ AI |
| 5 | **AI Auto-QC** | `src/ai/flows/auto-qc.ts` (جديد) | مراجعة ذكية قبل التسليم |

### المرحلة الثانية: التتبع والتحليل

| # | المهمة | الملفات المتأثرة |
|---|--------|------------------|
| 6 | **Rejection Tracker** | `src/lib/rejection-service.ts`, `src/components/rejection/` (3 ملفات), `src/app/dashboard/rejection-tracker/page.tsx`, `src/hooks/use-rejection-tracker.ts` |
| 7 | **Smart Assignment المحسّن** | `src/lib/task-assignment.ts`, تحديث `SmartAssignment.tsx` |
| 8 | **Designer Performance Dashboard** | `src/app/dashboard/designer-performance/page.tsx`, `src/components/designer-performance/` (3 ملفات), `src/hooks/use-designer-performance.ts` |
| 9 | **Auto Delay Alerts المحسّنة** | تحديث Cloud Function `checkOverdueTasks` بمستويات التنبيه |

### المرحلة الثالثة: الأتمتة

| # | المهمة | الملفات المتأثرة |
|---|--------|------------------|
| 10 | **Auto Client Feedback** | Cloud Function جديد + تحديث `functions/src/index.ts` |
| 11 | **Auto Daily Report** | `src/lib/auto-report-service.ts`, `src/app/dashboard/reports/daily-auto/page.tsx`, Cloud Function |
| 12 | **Template Enforcement** | تحديث `src/app/dashboard/templates/` |
| 13 | **AI Weekly Comparison Report** | `src/ai/flows/weekly-comparison.ts` |

### تحديثات مشتركة (تتم مع كل مرحلة)

- تحديث `firestore.rules` بقواعد Collections الجديدة
- تحديث `src/components/dashboard/sidebar.tsx` بالصفحات الجديدة
- تحديث `src/contexts/LanguageContext.tsx` بالترجمات
- تحديث `src/lib/types.ts` بالـ interfaces الجديدة

---

## 5. تقدير الجهد

| # | المهمة | ملفات جديدة | ملفات تعديل | أسطر كود تقريبية |
|---|--------|------------|-------------|------------------|
| 0 | إصلاح dev.ts | 0 | 1 | ~5 |
| 1 | Data Completeness Gate | 1 | 1 | ~200 |
| 2 | QC Checklist Tab | 3 | 2 | ~500 |
| 3 | Unified AI CV Writer | 2 | 1 | ~400 |
| 4 | AI Auto-QC | 1 | 1 | ~200 |
| 5 | Rejection Tracker | 5 | 2 | ~800 |
| 6 | Smart Assignment محسّن | 1 | 1 | ~250 |
| 7 | Designer Performance | 4 | 1 | ~700 |
| 8 | Auto Delay Alerts | 0 | 1 | ~150 |
| 9 | Auto Client Feedback | 0 | 1 | ~150 |
| 10 | Auto Daily Report | 2 | 1 | ~500 |
| 11 | Template Enforcement | 0 | 1 | ~100 |
| 12 | AI Weekly Report | 1 | 0 | ~150 |
| — | تحديثات مشتركة (sidebar, rules, types, translations) | 0 | 5 | ~400 |
| **الإجمالي** | | **~20 ملف جديد** | **~18 تعديل** | **~4,500 سطر** |

---

## 6. التبعيات الجديدة المطلوبة

| الحزمة | السبب | الحالة |
|--------|-------|--------|
| `recharts` | Charts للـ Performance و Rejection | ✅ مثبت بالفعل (v2.15.4) |
| `@radix-ui/react-checkbox` | QC Checklist checkboxes | ✅ مثبت بالفعل |
| `zod` | Validation للـ Data Completeness | ✅ مثبت بالفعل |
| `date-fns` | حسابات التواريخ | ✅ مثبت بالفعل |
| `genkit` + `@genkit-ai/google-genai` | AI flows | ✅ مثبت بالفعل |
| **لا توجد تبعيات جديدة مطلوبة** | كل المكتبات المطلوبة مثبتة | ✅ |

---

## 7. تغييرات Firestore المطلوبة

### Collections جديدة:
1. `rejections` — تسجيل أسباب الرفض
2. `daily-reports` — التقارير اليومية الأوتوماتيك
3. `client-feedback` — تقييمات العملاء

### تعديلات على Collections موجودة:
1. `tasks` — إضافة حقول:
   - `qcChecklist: { items: {...}, isComplete: boolean, completedAt: Timestamp }`
   - `autoQcResult: { passed: boolean, score: number, issues: [...] }`
   - `dataCompletenessScore: number`
   - `rejectionCount: number`
   - `templateUsed: string`
2. `users` — إضافة حقول:
   - `serviceExpertise: string[]`
   - `isTrainee: boolean`
   - `traineeStartDate: Timestamp`
   - `maxDailyTasks: number`
   - `avgDeliveryTime: number`
   - `rejectionRate: number`

### Firestore Rules الجديدة:
```
match /rejections/{rejectionId} — read: admin/teamLeader/moderator, create: admin/teamLeader/moderator
match /daily-reports/{reportId} — read: admin/teamLeader, write: false (Cloud Functions only)
match /client-feedback/{feedbackId} — read: admin/teamLeader/moderator, create: true
```

---

## 8. تغييرات الأدوار والصلاحيات

| الميزة | Admin | Team Leader | Moderator | Designer | Client |
|--------|-------|-------------|-----------|----------|--------|
| QC Checklist — ملء | ❌ (override فقط) | ❌ (عرض فقط) | ❌ | ✅ (المعين فقط) | ❌ |
| QC Checklist — override | ✅ | ❌ | ❌ | ❌ | ❌ |
| Rejection Tracker — عرض | ✅ | ✅ | ✅ | ❌ | ❌ |
| Rejection Tracker — إنشاء | ✅ | ✅ | ✅ | ❌ | ❌ |
| Designer Performance | ✅ | ✅ | ❌ | ❌ (أداء نفسه فقط) | ❌ |
| Auto Daily Report | ✅ | ✅ | ❌ | ❌ | ❌ |
| Template Enforcement — إدارة | ✅ | ✅ | ❌ | ❌ | ❌ |
| Smart Assignment — إعدادات | ✅ | ✅ | ❌ | ❌ | ❌ |
