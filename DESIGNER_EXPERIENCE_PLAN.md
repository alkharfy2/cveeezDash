# خطة تطوير تجربة المصمم (Designer Experience)

> مرجع تنفيذي مقسّم لمراحل. كل مرحلة مستقلة وقابلة للنشر وحدها (typecheck → commit → push).
> المبدأ العام: **إعادة استخدام الـ helpers الموجودة** + **تقليل قراءات/كتابات Firestore** + **عدم كسر السلوك الحالي**.
>
> الحالة: ⬜ لم يبدأ · 🔄 جارٍ · ✅ تم
>
> تواريخ مرجعية: بدأ التنفيذ 2026-06-01.

---

## ملخص الفجوات (من تحليل الكود)

1. صفحة المصمم الرئيسية مالية أولاً، وزر «مهامي» يوصّل بالغلط لـ `/dashboard/tasks`.
2. لا يوجد تلوين استعجال بالـ deadline ولا عدّاد وقت متبقٍ على الكروت.
3. لا يوجد تنبيه داخلي «ابدأ الآن» (الموجود واتساب/Push فقط، لـ `new` فقط، مرة واحدة).
4. زر «محادثة واتساب» معطوب فعلياً للمصمم (يوجّه لصفحة محجوبة عنه).
5. درجة اكتمال بيانات العميل موجودة كمحرّك لكنها غير ظاهرة في مكان عمل المصمم، ووزنها متساوٍ.
6. لا يوجد زر «كل بيانات العميل» مجمّع.
7. أساس الـ SLA متضارب: `functions/src/index.ts` يستخدم 24h من `createdAt` ويتجاهل `deliveryTime`.

---

## المرحلة 0 — مكاسب سريعة وإصلاحات ⬜
**الأولوية: P0/P1 · الحجم: S · النشر: Vercel (git push)**

### 0.1 إصلاح رابط CTA «مهامي»
- الملف: `src/components/dashboard/designer-dashboard.tsx` (~سطر 268).
- التغيير: `Link href="/dashboard/tasks"` → `href="/dashboard/my-tasks"`، وتعريب النص «My Tasks» → «مهامي».

### 0.2 ربط الكالندر بقائمة المصمم
- الملف: `src/components/dashboard/sidebar.tsx` (قسم `main`) + `src/components/dashboard/bottom-navigation.tsx`.
- التغيير: إضافة عنصر `{ id: 'calendar', label: 'التقويم', icon: Calendar, href: '/dashboard/calendar', roles: ['designer','moderator','team_leader','designer_manager','moderator_manager'] }`.
- ملاحظة: `src/app/dashboard/calendar/page.tsx` يدعم فلترة `designerId == uid` بالفعل.

### 0.3 تسجيل leaderboard + goals في القائمة
- الملف: `src/components/dashboard/sidebar.tsx`.
- إضافة عنصرين: `leaderboard` (`/dashboard/leaderboard`) و`goals` (`/dashboard/goals`) للأدوار التي تشمل `designer`.

### 0.4 زر واتساب: حالة مُعطّلة بدل الإخفاء الصامت
- الملف: `src/app/dashboard/tasks/[id]/page.tsx` + `src/app/dashboard/tasks/[id]/_components/DetailsTab.tsx`.
- التغيير: عند عدم وجود `whatsappConvId` يُعرض زر مُعطّل بـ tooltip «لا توجد محادثة مرتبطة بهذا العميل» بدل إخفاء الزر.
- إصلاح `.catch(() => {})` في `page.tsx` (~270-274) ليضبط حالة «تم البحث / لا يوجد».

**اختبار القبول:** المصمم يرى التقويم/الـ leaderboard/الأهداف في قائمته، وزر «مهامي» يفتح `my-tasks`، وزر الواتساب يظهر دائماً (مُفعّل أو مُعطّل بسبب).

---

## المرحلة 1 — الديدلاين: تلوين + عدّاد + تنبيه داخلي «ابدأ الآن» ⬜
**الأولوية: P0 · الحجم: L · النشر: Vercel + (Cloud Function + cron-job.org)**

### 1.1 helper مشترك للاستعجال
- ملف جديد: `src/lib/sla.ts`.
- يصدّر:
  - `parseDeliveryHours(services): number` — أقصى عدد ساعات من `services[].deliveryTime` (نفس parser `/\d+/` في create-task، افتراضي 24).
  - `getDeadlineUrgency({ dueDate, status, services, completedAt, now? })` → `{ msRemaining, ratioElapsed, bucket, label, colorClass, borderClass, icon }`.
- منطق الـ bucket (نسبة نافذة الـ SLA المنقضية + أرضية ساعات، أيهما أسبق):
  - `done`/`cancelled` → `neutral` (رمادي).
  - متبقٍ ≤ 0 → `overdue` (أحمر داكن).
  - النسبة ≥ 0.8 **أو** المتبقّي ≤ أرضية الخطر → `critical` (أحمر).
  - النسبة ≥ 0.5 **أو** المتبقّي ≤ أرضية التحذير → `warning` (كهرماني).
  - غير ذلك → `safe` (أخضر).
- أرضيات صلبة للنوافذ القصيرة: للنوافذ ≤ 6h → خطر عند متبقٍ ≤ 2h؛ تحذير عند ≤ نصف النافذة.
- **الوصول (a11y):** كل لون مقترن بأيقونة + نص (`label` عربي مثل «متبقٍ 4س 20د» / «متأخرة»).
- صياغة العدّاد: دالة `formatRemaining(ms)` → «3س 12د» / «متأخرة 1س».

### 1.2 تطبيق التلوين والعدّاد على الواجهات
- `src/app/dashboard/my-tasks/page.tsx` (grid + table): border ملوّن + pill عدّاد. توحيد `getStatusColor/getStatusText` لاحقاً.
- `src/components/dashboard/due-soon-tasks.tsx` و`src/components/dashboard/recent-tasks.tsx`.
- `src/app/dashboard/tasks/[id]/_components/DetailsTab.tsx` (بطاقة «التواريخ المهمة»).

### 1.3 تنبيه داخلي «ابدأ الآن»
- نوع البيانات: إضافة `designerStartNowAlertAt?: Timestamp` إلى `Task` في `src/lib/types/task.ts` (dedup، نمط `designerDueSoonAlertAt`).
- الحدث: إضافة `task_start_now` إلى `NotificationEvent` + `EVENT_LABELS` («ابدأ المهمة الآن») في `src/lib/notification-prefs.ts`.
- الدالة: `sendTaskStartNowAlert(taskId, task)` في `src/lib/whatsapp/team-alerts.ts` (تكتب notification doc للمصمم + FCM + واتساب اختياري).
- الكرون: ملف جديد `src/app/api/cron/task-start-now/route.ts` (أو توسيع `task-due-soon`):
  - يمسح `status in ['new','in_progress']`، يحسب `getDeadlineUrgency`، فإذا `bucket === 'critical'` أو دخل أول نصف ساعة من عتبة الخطر وبلا `designerStartNowAlertAt` → ينادي `sendTaskStartNowAlert` ويختم العلَم.
  - حماية بـ `CRON_SECRET`. يحتاج تسجيل في cron-job.org (Vercel Hobby يحجب sub-daily).

### 1.4 زر «تم الاستلام / بدأت العمل» داخل اللوحة
- في `DetailsTab.tsx` (وبطاقة my-tasks اختيارياً): زر يضبط `designerAckedAt = serverTimestamp()` ويغيّر الحالة لـ `in_progress` إن كانت `new`، ويُسكِت استعلام «ابدأ الآن».

### 1.5 إصلاح أساس الـ SLA (Cloud Function)
- الملف: `functions/src/index.ts` (`checkOverdueTasks`).
- التغيير: من «ساعات منذ createdAt» إلى «نسبة نافذة dueDate» (warning 50% / urgent 80% / critical 100%) باستخدام نفس منطق `sla.ts`.
- ⚠️ نشر منفصل: `firebase deploy --only functions` (لا يُنشر عبر Vercel).

**اختبار القبول:** كرت المهمة يتغيّر لونه أخضر→كهرماني→أحمر مع اقتراب التسليم؛ المصمم يستلم إشعار داخلي «ابدأ الآن» في الجرس؛ زر «بدأت» يوقف التذكير.

---

## المرحلة 2 — درجة اكتمال بيانات العميل ⬜
**الأولوية: P1 · الحجم: M · النشر: Vercel**

### 2.1 ترقية المحرّك لوزن مرجّح
- الملف: `src/lib/data-completeness.ts`.
- إضافة `scoreClientCompleteness(services, data)` ترجع `{ score, bucket, fields: [{key,label,filled,weight}], topMissing }`.
- coalescing للقوائم البنيوية: يعتبر `clientExperienceList`/`clientSkillsList` مكتملة مثل النصّية.
- الأوزان (مجموع 100): الخبرة 30 · المسمى 15 · التعليم 15 · المهارات 15 · الإيميل 7 · الاسم 5 · الهاتف 3 · (الدولة/لينكدإن 10 عند الطلب حسب الخدمة).
- بند مرفقات منفصل (لا يدخل الـ 100): وجود `oldCvUrls`/`certificatesUrls`.
- نطاقات: `≥85` أخضر · `60–84` كهرماني · `<60` أحمر. (الإبقاء على `checkDataCompleteness` القديمة كـ wrapper لعدم كسر cv-writer.)

### 2.2 مكوّن حلقة الاكتمال
- ملف جديد: `src/components/clients/CompletenessRing.tsx` (SVG ring + نسبة + لون + «الخطوة التالية الأعلى أثراً»).

### 2.3 العرض + طلب الإكمال
- في `DetailsTab.tsx` بجانب شارة `clientFeedback.rating`.
- شارة مصغّرة على كروت `my-tasks`.
- زر «اطلب من المشرف إكمال البيانات» → `createNotification` للمشرف (`task.moderatorId`) عبر `src/lib/notifications.ts` (المصمم لا يحرّر بيانات العميل).

**اختبار القبول:** المصمم يرى نسبة اكتمال ملوّنة + أهم حقل ناقص، ويقدر يطلب من المشرف الإكمال بضغطة.

---

## المرحلة 3 — لوحة «كل بيانات العميل» (Dossier) ⬜
**الأولوية: P1 · الحجم: M · النشر: Vercel**

### 3.1 مجمّع البيانات
- ملف جديد: `src/lib/client-dossier.ts` → `loadClientDossier(firestore, task)`.
- يجمع في طلب واحد عند الضغط: المهمة الحالية + `getClientById(task.clientId)` أو `findClientByPhone(task.clientPhone)` + `getClientTasks` (أو فلترة بالهاتف) + دمج المرفقات عبر المهام + إعادة استخدام تطبيع الهاتف من `tasks/[id]/page.tsx`.
- يعيد: `{ client, completeness, currentTask, pastTasks, attachments, totals }`.

### 3.2 لوحة العرض
- ملف جديد: `src/app/dashboard/tasks/[id]/_components/ClientDossierPanel.tsx` (Sheet جانبية read-only).
- المحتوى: حلقة الاكتمال (م2) أعلى + كل بيانات العميل + إحصاءات (عدد المهام/المنفَق/التقييم) + كل المرفقات المجمّعة (الحالية + السابقة) + زر فتح المحادثة (م4).
- زر «كل بيانات العميل» في `DetailsTab.tsx`.
- بدون قراءات وقت الخمول؛ تحميل عند الطلب فقط.

**اختبار القبول:** ضغطة واحدة تفتح كل بيانات ومرفقات العميل (حتى من طلباته السابقة) في لوحة واحدة.

---

## المرحلة 4 — محادثة العميل المقيّدة للمصمم ⬜
**الأولوية: P0 · الحجم: L · النشر: Vercel + ⚠️ firestore.rules (نشر منفصل)**

### 4.1 مكوّن محادثة مقيّدة بعميل واحد
- ملف جديد: `src/components/whatsapp/scoped-conversation.tsx`.
- يأخذ `conversationId + channel + taskId`؛ يعرض: thread الرسائل + بانر نافذة 24 ساعة (`windowExpired`) + composer نص/وسائط + منتقي Template عند إغلاق النافذة.
- يعيد استخدام منطق العرض من `src/components/whatsapp/chat-panel.tsx` ويُسقط كل أدوات المشغّل (AI/lead/transfer/QC/delete).
- يُفتح كـ modal/Sheet من زر المهمة — **بدون** `router.push` للـ inbox.

### 4.2 مسار إرسال آمن مقيّد بالمهمة
- ملف جديد: `src/app/api/whatsapp/task-send/route.ts`.
- يستخدم `requireTaskActorOrSecret(request, taskId)` من `src/lib/api-auth.ts` (نمط `task-review`).
- يتحقق server-side أن الرقم الهدف يخص محادثة المهمة المربوطة قبل `sendTextMessage/sendMediaByIdMessage`.
- يسجّل `sentBy = uid` للمساءلة.

### 4.3 قراءة الرسائل
- الخيار الآمن: GET endpoint محمي بـ `requireTaskActorOrSecret` يعيد رسائل تلك المحادثة فقط (يتجنّب توسيع `firestore.rules`).
- لو لزم listener حي: توسعة ضيّقة في `firestore.rules` (سماح قراءة المصمم لمحادثة مرتبطة بمهمة مسندة له فقط) — ليس `isDesigner` عام. ⚠️ نشر `firebase deploy --only firestore:rules`.

### 4.4 ربط الزر
- في `DetailsTab.tsx`/`page.tsx`: الزر يفتح `scoped-conversation` بدل `/dashboard/whatsapp`.

**اختبار القبول:** المصمم يفتح محادثة العميل المرتبط بمهمته فقط، يقرأ ويرد ضمن نافذة 24 ساعة، بدون رؤية باقي الـ inbox.

---

## المرحلة 5 — صفحة رئيسية موجّهة للعمل + إبراز CV/QC ⬜
**الأولوية: P1 · الحجم: M · النشر: Vercel**

### 5.1 إعادة ترتيب لوحة المصمم
- الملف: `src/components/dashboard/designer-dashboard.tsx`.
- أعلى الصفحة: طابور عمل ملوّن بالديدلاين (الآن / قريباً / لاحقاً) + خانة «يحتاج إعادة عمل» (`revision`/`rejected`) فوق الكروت المالية.

### 5.2 إصلاح روابط متقاطعة + إبراز الأدوات
- زر «Generate CV» في `DetailsTab.tsx`/`page.tsx`: توجيه لتبويب `CvWriter` داخل المهمة بدل `/dashboard/cv-ai` المحجوب.
- شارات على كروت `my-tasks`: «CV جاهز للتوليد» عند اكتمال 100%، وشارة pass/fail للـ QC من `autoQcResult`/`visualQcResults`.

**اختبار القبول:** المصمم يفتح لوحته فيرى فوراً «اشتغل على إيه»، وكل الأزرار توصّل لوجهات مسموح بها.

---

## المرحلة 6 — «أدائي» + تعلّم الرفض + ودجتات ⬜
**الأولوية: P2 · الحجم: M · النشر: Vercel**

### 6.1 صفحة «أدائي» للمصمم
- ملف جديد: `src/app/dashboard/my-performance/page.tsx` يعيد استخدام حسابات `src/app/dashboard/designer-performance/page.tsx` مفلترة على `user.uid` (مهامي/متوسطي مقابل الفريق/streak). + مدخل sidebar للمصمم.

### 6.2 حلقة تعلّم الرفض
- قسم داخل «أدائي» يستخدم `getRejectionsByDesigner` + `calculateDesignerRejectionStats` من `src/lib/rejection-service.ts` («أكثر أسبابك تكراراً» + اتجاه 4 أسابيع).

### 6.3 ودجت ساعات العمل + السعة
- ودجت ساعات اليوم/الأسبوع من `timeEntries` (إعادة استخدام `src/components/dashboard/time-tracker.tsx`).
- ودجت «استُخدِم X من Y فتحة يومية» بإعادة استخدام منطق `src/app/dashboard/designer-capacity/page.tsx` مقيّداً بـ `user.uid`.

**اختبار القبول:** المصمم يشوف أداءه وأسباب رفضه وساعاته وسعته بدون صلاحيات إدارية.

---

## المرحلة 7 — القيمشن + تحكّم إشعارات متقدّم ⬜
**الأولوية: P2/P3 · الحجم: L · النشر: Vercel + (Cloud Function للنقاط)**

### 7.1 مداخل + محرّك نقاط
- تسجيل `leaderboard`/`goals` تم في م0؛ هنا: محرّك منح نقاط تلقائي عند `status → done` (يفضّل Cloud Function في `functions/src/index.ts`) يكتب `totalPoints/currentMonthPoints/tasksCompleted/onTimeDeliveries` من `POINTS_CONFIG` (`src/lib/types/user.ts`) مع `ON_TIME_BONUS` (`completedAt` vs `dueDate`) و`PERFECT_RATING_BONUS` (`clientFeedback.rating`) وفتح `BADGES`.

### 7.2 تحكّم إشعارات — ⏸️ مؤجّل (يحتاج موافقة)
- زر «بدأت العمل» (المرحلة 1.4) يغطّي جزء «acknowledge» بالفعل ويسكِت تنبيه «ابدأ الآن».
- المتبقّي (ساعات هدوء + سقف يومي + dedup عبر القنوات) يلمس `src/lib/push-fcm.ts` المشترك لكل المستخدمين والأحداث — تغيير واسع الأثر قد يكتم تنبيهات مهمة للأدمن/المشرفين. **مؤجّل حتى موافقة صريحة على السلوك** (مثلاً: ساعات الهدوء يجب ألا تكتم تصعيد الشيفت الحرج).

**اختبار القبول:** نقاط/شارات تُمنح تلقائياً عند الإنجاز (✅ 7.1)؛ بند الإشعارات المتقدّم مؤجّل.

---

## ملاحظات نشر مهمة
- **Vercel (تلقائي):** أي تغيير في `src/**` يُنشر بـ `git push origin main`.
- **نشر منفصل يدوي:**
  - `functions/src/index.ts` → `firebase deploy --only functions` (المرحلتان 1.5 و7.1).
  - `firestore.rules` → `firebase deploy --only firestore:rules` (المرحلة 4.3 إن لزمت توسعة القواعد).
  - الكرونات الجديدة → تسجيل URL في cron-job.org بترويسة `Authorization: Bearer <CRON_SECRET>`.
- **قبل كل دفع:** `npx tsc --noEmit` يجب أن يمرّ. الملفات الجديدة في `src/lib` يجب `git add` لها (تفادي مصيدة الملفات غير المتتبعة).

---

## ✅ حالة التنفيذ (تم النشر على Vercel)

| المرحلة | الحالة | ملاحظة نشر إضافية |
|---|---|---|
| 0 — مكاسب سريعة | ✅ تم | — |
| 1 — ديدلاين + ابدأ الآن + SLA | ✅ تم | (أ) سجّل `/api/cron/task-start-now` في cron-job.org (ب) `firebase deploy --only functions` لإصلاح `checkOverdueTasks` |
| 2 — درجة الاكتمال | ✅ تم | — |
| 3 — ملف العميل (Dossier) | ✅ تم | — |
| 4 — محادثة مقيّدة للمصمم | ✅ تم | لا حاجة لتعديل `firestore.rules` (القراءة عبر admin SDK) |
| 5 — لوحة موجّهة للعمل + روابط | ✅ تم | — |
| 6 — صفحة «أدائي» | ✅ تم | — |
| 7.1 — محرّك النقاط | ✅ تم (كود) | `firebase deploy --only functions` لتفعيل `awardPointsOnTaskDone` |
| 7.2 — تحكّم إشعارات متقدّم | ⏸️ مؤجّل | يحتاج موافقة على سلوك ساعات الهدوء/السقف |

### خطوات يدوية متبقية للمالك
1. **تفعيل الكرون الجديد:** أضِف على cron-job.org مهمة كل ساعة على
   `https://<domain>/api/cron/task-start-now` بترويسة `Authorization: Bearer <CRON_SECRET>`.
2. **نشر دوال Firebase:** `cd functions && npm install && firebase deploy --only functions`
   (لتفعيل: إصلاح SLA في `checkOverdueTasks` + محرّك النقاط `awardPointsOnTaskDone`).
3. (اختياري) ضبط `WHATSAPP_TASK_ALERT_TEMPLATE` لإرسال تنبيهات «ابدأ الآن» عبر واتساب عند إغلاق نافذة الـ 24 ساعة.
