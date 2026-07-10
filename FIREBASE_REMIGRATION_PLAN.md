# خطة نقل Firebase الكاملة — من `cveeezdashfinal` إلى مشروع جديد

> **نقل بدون فقدان أي بيانات (Zero-Data-Loss Migration)**
> النسخة: 1.0 — يونيو 2026
> الحالة: جاهزة للتنفيذ — تحتاج قرارات المالك في Phase 0/1 قبل البدء

---

## 0) لماذا هذا الملف ولماذا الآن (الخلفية)

المشروع الحالي **`cveeezdashfinal`** (رقم المشروع `517262704111`، حساب الفوترة على `alkharfy.khalifa2@gmail.com`) عليه **حظر فوترة من Google**:

```
HTTP 403 PERMISSION_DENIED
"Lightning dunning decision is deny for project: projects/517262704111"
```

النتيجة: كل خدمات Gemini (الذكاء الاصطناعي) واقفة، وأي تأخير في الدفع ممكن يخلي Google **يوقف Firestore reads بالكامل** في أي لحظة. عشان كده النقل **عاجل**.

دي **المرة الثانية** اللي ننقل فيها — في مايو 2026 اتنقلنا من `studio-6081280168-927e3` (Spark) إلى `cveeezdashfinal` (Blaze)، والأدوات المستخدمة لسه موجودة في `scripts/migrate/`. الخطة دي بتعيد استخدام نفس الأدوات لكن مع تصحيح كل الأخطاء اللي اكتُشفت في النقلة الأولى + الفخاخ الجديدة.

| البند | القيمة |
|---|---|
| المصدر (OLD / SOURCE) | `cveeezdashfinal` (Blaze، محظور فوترة) |
| الهدف (NEW / DEST) | مشروع Firebase/GCP جديد على **حساب Google نظيف مختلف** |
| الحجم التقريبي | ~46K+ مستند Firestore، ~33 مستخدم Auth |
| التخزين | الملفات على **Cloudflare R2** (مش Firebase Storage) → **مفيش ملفات تتنقل** |
| الاستضافة | **Vercel** (مش Firebase Hosting) → الدومين والـ webhook ما يتغيروش |

---

## ✅ سجل التنفيذ (Execution Log) — يُحدّث أثناء التنفيذ

### 2026-06-02 — التصدير من `cveeezdashfinal` اكتمل وتم التحقق منه ✅
المفتاح المستخدم: `migration-data/source-cveeezdashfinal.json` (نسخة من مفتاح مايو، **لسه شغّال** — Firestore بيقرأ رغم حظر Gemini).
- **Firestore:** 71,572 مستند (root + users subcollections). أمثلة: `whatsapp_messages` 58,716 · `whatsapp_conversations` 4,724 · `clients` 2,261 · `tasks` 2,002 · `notifications` 13,884 · `list_template_sent_log` 391 · `users` 37 · `whatsapp_settings` 5.
- **Subcollections (عبر سكربت جديد `scripts/migrate/export-subcollections.mjs`):** `notes` = 4 مستندات في 3 محادثات ✅ (كانت هتضيع بالأداة الأصلية) · `broadcast_recipients` = 0 (فاضية) · `prefs`/`devices` اتلتقطت من recursion المستخدمين.
- **Auth:** 41 حساب عبر **Firebase CLI** `auth:export` → `migration-data/auth/cli-users.json`.
- **المجموعات الجديدة بعد مايو** (rejections, daily-reports, conversation_quality...): **غير موجودة في الـ DB** (فاضية) — مفيش داتا تضيع منها.
- نسخة مايو القديمة محفوظة في `migration-data/firestore_may_archive/`.
- ⚠️ Auth 41 حساب مقابل `users` 37 مستند → فرق 4، يُتحقق منه وقت الاستيراد (مش فقدان بيانات).

⚠️ **إجراءان عاجلان وإنت لسه على الحساب القديم:**
1. **انسخ مجلد `migration-data/` كامل برّه الجهاز** — هو النسخة الاحتياطية الحقيقية.
2. **هات بارامترات SCRYPT** من `cveeezdashfinal` Console (Authentication → Users → ⋮ → Password hash parameters): `signer_key`, `salt_separator`, `rounds`, `mem_cost`. (لو فقدت وصول الحساب القديم مش هتقدر تجيبهم — والاستيراد بدونها يقفل كل المستخدمين.)

### تصحيح طريقة Auth (مهم) — `export-auth.mjs`/`import-auth.mjs` لا تُستخدم
الـ Admin SDK `listUsers` بيقع بخطأ `INTERNAL ASSERT FAILED: Invalid user info response` (سجل provider مشوّه عند مستخدم). البديل = **Firebase CLI**:
- تصدير (تم): `firebase auth:export migration-data/auth/cli-users.json --format=json --project cveeezdashfinal`
- استيراد (لاحقًا): `firebase auth:import migration-data/auth/cli-users.json --hash-algo=scrypt --hash-key=<base64> --salt-separator=<base64> --rounds=<n> --mem-cost=<n> --project <new-project-id>` — البارامترات من **المشروع المصدر** `cveeezdashfinal` (إجراء §3 فخ #3).

---

## 1) مبادئ السلامة (Zero-Data-Loss Guarantees)

1. **Export قبل أي حاجة، وفورًا** — قبل ما Google يوقف القراءة على المشروع المحظور.
2. **المشروع الجديد فاضي** → الاستيراد بـ `import-firestore-safe.mjs` (skip-if-exists) آمن 100% (هيكتب كل حاجة، مفيش تعارض).
3. **النسخة المصدّرة (`migration-data/`) هي النسخة الاحتياطية الحقيقية** — مش المشروع القديم (لأنه ممكن يتوقف). انسخها برّه الجهاز.
4. **ما نلمسش المشروع القديم/نوقفه** إلا بعد ما كل خطوات التحقق تعدّي أخضر (rollback safety net).
5. **Delta نهائي + تجميد كتابة (write-freeze)** قبل التحويل مباشرة عشان نمسك أي كتابة حصلت بعد الـ export الأول.
6. **التحقق على مستوى الحقول والـ subcollections** — مش عدّ المستندات بس (لأن العدّ وحده بيخدع).

---

## 2) مصفوفة المسؤولية: مين يعمل إيه

| الرمز | المعنى |
|---|---|
| 👤 **OWNER** | لازم تتعمل يدويًا في Console / GCP بواسطتك إنت (مالك الحساب) — Claude ما يقدرش يعملها |
| 🤖 **AGENT** | سكربت `.mjs` أو أمر CLI يقدر Claude/إنت تشغّله |
| ⚠️ **GATE** | بوابة تحقق إجبارية — ممنوع تعدّيها قبل ما تتأكد |

---

## 3) جرد المجموعات الموثّق (Collection Inventory)

> القاعدة الذهبية: **لو ما صدّرتهاش، هتضيع للأبد** (المشروع الجديد فاضي). الـ exporter بيكتشف الـ root collections تلقائيًا عبر `db.listCollections()` — **بشرط تعمل export جديد فعلاً** ومتعتمدش على ملفات مايو القديمة.

### 3.1 — يجب نقلها (MIGRATE) — بيانات عمل أساسية
`clients` · `leads` · `tasks` · `taskComments` · `timeEntries` · `salaries` · `invoices` · `payment_verifications` · `sms_payments` · `campaigns` · `escalations` · `whatsapp_conversations` · `whatsapp_messages` (الأكبر ~36K) · `whatsapp_feedback` · `whatsapp_settings` (إعدادات حرجة) · `sales_whatsapp_conversations` · `sales_whatsapp_messages` · `users` (شامل `points`/المستويات/الشارات كحقل داخل المستند) · `broadcasts` · `broadcast_optouts` (مهم قانونيًا) · `scheduled_messages` · `activities` · `goals` · `list_templates` · `media_library` · `cv-templates` · `successful_sales_examples` · `ai_starred_replies` · `shift_settings` · `shift_alerts`

### 3.2 — جديدة بعد مايو (MIGRATE — NEW) — غير موجودة في export مايو ⚠️ أعلى خطر
`rejections` · `daily-reports` · `conversation_quality` · `ai_message_ratings` · `negative_examples` · `shift_checkins` · `rewards` · `messageTemplates`

> هذه المجموعات **مش في ملفات `migration-data/firestore/` الحالية**. لو أعدت استخدام ملفات مايو بدون export جديد → **تضيع كلها بصمت**.

### 3.3 — سجلّات منع تكرار / امتثال — أُعيد تصنيفها إلى MIGRATE (كانت "اختيارية")
- `list_template_sent_log` — يمنع إعادة إرسال نفس القوالب (لو ضاع → سبام). يُسحب عبر `migrate-collections.mjs`.
- `broadcasts/{id}/broadcast_recipients` (subcollection) — يمنع إعادة مراسلة نفس الأشخاص. **له index منشور** → فيه بيانات فعلية.

### 3.4 — تحتاج تأكيد (VERIFY)
- `sales` — تُقرأ فقط في الكود (`api/whatsapp/conversations` لجلب `finalAmount`)، **يكتبها نظام خارجي**، وغير موجودة في export مايو. لازم: (أ) تأكيد إنها موجودة وفيها مستندات في `cveeezdashfinal`، (ب) export/import عبر `migrate-collections.mjs`، (ج) **إعادة توجيه النظام الخارجي اللي بيكتبها للمشروع الجديد**.

### 3.5 — Subcollections (تنبيه حرج 🔴)
| Subcollection | يكتبها | هل الـ exporter يلتقطها؟ |
|---|---|---|
| `users/{uid}/devices` | `src/lib/native/push.ts` (FCM tokens) | ✅ نعم (بس tokens ميتة بعد النقل — انظر §3.6) |
| `users/{uid}/prefs/notifications` | صفحة الإعدادات | ⚠️ نظريًا نعم، لكن مايو ما أنتجش أي ملف prefs — **لازم تأكيد** |
| `whatsapp_conversations/{id}/notes` | `src/lib/whatsapp/conversations.ts` | ❌ **لا — يضيع** |
| `sales_whatsapp_conversations/{id}/notes` | `api/whatsapp/conversations-sales` | ❌ **لا — يضيع** |
| `broadcasts/{id}/broadcast_recipients` | `src/lib/broadcast-service.ts` | ❌ **لا — يضيع** |

> **السبب:** `export-firestore-resumable.mjs` بيعمل recurse على subcollections تحت `users` بس (الأسطر 119-128). أي subcollection تحت root تاني **ما بيتصدّرش نهائيًا**، والـ importer بيعيد بناء المسارات من أسماء الملفات فقط — فاللي مالوش ملف ما بيتستوردش بصمت.

### 3.6 — تُترك / regenerable (SKIP)
`whatsapp_ai_suggestions` · `conversion_events` · `alert_throttle` · `webhook_debug_log` · `moderator_presence` · `pattern_alerts` · `sales_ai_suggestions` · `ai_health_events` (سجل تشخيصي، اختياري).
- `notifications` (~11K، 5MB): يعيد إنشاءها الـ Cloud Functions — **قرار عمل**: تنقلها للاستمرارية (زي مايو) أو تتركها.
- **`users/{uid}/devices` (FCM tokens):** **لا تنقلها** — الـ tokens مربوطة بالـ sender id القديم وميتة على المشروع الجديد. الأجهزة تسجّل tokens جديدة تلقائيًا عند فتح التطبيق.

---

## 4) مصفوفة متغيرات البيئة (Env Var Change Matrix)

| الفئة | المتغيرات | الإجراء |
|---|---|---|
| 🔄 **CHANGE → المشروع الجديد** | `NEXT_PUBLIC_FIREBASE_API_KEY` · `_APP_ID` · `_AUTH_DOMAIN` · `_MESSAGING_SENDER_ID` · `_PROJECT_ID` · `_STORAGE_BUCKET` · `NEXT_PUBLIC_FIREBASE_CONFIG` (JSON) · `FIREBASE_PROJECT_ID` · `FIREBASE_CLIENT_EMAIL` · `FIREBASE_PRIVATE_KEY` | قيم المشروع الجديد (web config + service account) |
| 🔄 **REGENERATE** | `NEXT_PUBLIC_FIREBASE_VAPID_KEY` | مفتاح Web Push جديد من المشروع الجديد (Cloud Messaging → Web Push certificates) |
| 🔑 **REMINT** | `GEMINI_API_KEY` (و اختياريًا `GOOGLE_GENAI_API_KEY`) | مفتاح Gemini جديد **تحت المشروع الجديد** (مربوط بالـ GCP project) |
| ✅ **KEEP (ما تلمسهاش)** | `R2_*` · `NEXT_PUBLIC_R2_PUBLIC_URL` · `AIRTABLE_PAT` · `AIRTABLE_BASE_ID` · كل `FACEBOOK_*`/`META_*`/`CAPI_*`/`WHATSAPP_DATASET_ID` · كل `WHATSAPP_*`/`SALES_WHATSAPP_*` · `WHATSAPP_VERIFY_TOKEN` · `NEXT_PUBLIC_SUPABASE_*` · `INTERNAL_API_SECRET` · `CRON_SECRET` · `ANTHROPIC_API_KEY` · `GROQ_API_KEY` | تغييرها يكسر تكاملات خارجية بدون داعٍ |
| 🚫 **DO-NOT-RE-ADD (فخ #1)** | `FIREBASE_SERVICE_ACCOUNT` | **ممنوع إضافتها لـ Vercel** — انظر §5 |

> ⚠️ **تنبيه:** تغيير `CRON_SECRET` أو `WHATSAPP_VERIFY_TOKEN` بالغلط يكسر كل وظائف cron-job.org (401) وإعادة تحقق Meta webhook (403). تأكد إنها ثابتة قبل وبعد.

---

## 5) الفخاخ الحرجة (لازم تتجنبها قبل ما تبدأ)

### 🔴 فخ #1 — `FIREBASE_SERVICE_ACCOUNT` يسبب انقطاع كامل
`scripts/migrate/update-vercel-env.mjs:41` بيعيد إضافة `FIREBASE_SERVICE_ACCOUNT` لـ Vercel. فيه **~43 ملف** بيعملوا `JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)` **بدون try/catch** كأول مسار credential. لو القيمة اتلخبطت (زي ما حصل في مايو) → **كل API routes + crons + webhook + notifications تقع فورًا**.
**الحل:** احذف السطر ده من السكربت قبل تشغيله. المسار الآمن المعتمد هو الثلاثي `FIREBASE_PROJECT_ID` / `FIREBASE_CLIENT_EMAIL` / `FIREBASE_PRIVATE_KEY`.

### 🔴 فخ #2 — مفتاح Gemini مربوط بالـ GCP project
`GEMINI_API_KEY` مربوط بالمشروع. لو فضل مفتاح `cveeezdashfinal` → هيفضل محظور. لو فاضي → الذكاء الاصطناعي يفشل **بصمت** (مجرد `console.warn`). **الحل:** مفتاح جديد تحت المشروع الجديد، وتأكيد عبر `/api/whatsapp/ai-health`.

### 🔴 فخ #3 — تناقض hash-config (كان هيقفل كل المستخدمين)
ملف `migration-data/auth/hash-config.json` لازم يكون بارامترات SCRYPT من **المشروع المصدر `cveeezdashfinal`** (مش الجديد ولا studio القديم).
**السبب:** `import-auth.mjs` بيستورد الـ password hashes الأصلية، وFirebase بيتحقق منها فقط لو اتغذّى بـ `signer_key`/`salt_separator`/`rounds`/`mem_cost` بتاعة **المشروع اللي طلع منه الـ hash** = المصدر. لو استخدمت بارامترات الجديد → الاستيراد "ينجح" لكن **كل كلمات السر تفشل** والكل يتقفل بره.
> **المصدر الصحيح:** `cveeezdashfinal` Console → Project Settings → Authentication/Users → ⋮ → Password hash parameters.

### 🟠 فخ #4 — `_checkpoint.json` القديم يخلي الـ export يطلع فاضي
`export-firestore-resumable.mjs` بيقرأ `_checkpoint.json` ولو لقاه بيعتبر كل المجموعات "خلصت" ويصدّر **صفر مستند**. لازم تمسحه + تأرشف `migration-data/firestore/` القديم قبل أي export.

### 🟠 فخ #5 — ملفات الإعدادات الثابتة (Hardcoded)
- `public/firebase-messaging-sw.js` لسه فيه إعدادات `studio-6081280168-927e3` (المشروع الأقدم!) — **web push في الخلفية مكسور من مايو**. لازم يتعدّل لإعدادات المشروع الجديد.
- `android/app/google-services.json` بيشاور على `cveeezdashfinal` — لازم يتولّد من جديد للمشروع الجديد + إعادة بناء الـ APK.

### 🟠 فخ #6 — أداة التحقق عمياء عن الـ subcollections
`count-firestore.mjs` بيعدّ الـ root collections فقط. مش هيكشف لو كل الـ `notes`/`broadcast_recipients`/`prefs` ضاعت. **لازم** تضيف عدّ بـ `collectionGroup` على الطرفين.

### 🟡 فخ #7 — سكربتات غير آمنة جنب الآمنة
في `scripts/migrate/` فيه `import-firestore.mjs` (يكتب فوق) و `export-firestore.mjs` بجانب النسخ الآمنة. **استخدم فقط** `export-firestore-resumable.mjs` و `import-firestore-safe.mjs`.

---

## 6) تعديلات الكود المطلوبة (قبل التحويل — كـ commits مُتحقَّق منها)

| # | الملف | التعديل |
|---|---|---|
| C1 | `scripts/migrate/update-vercel-env.mjs` | احذف عنصر `FIREBASE_SERVICE_ACCOUNT` (سطر ~41) واستبدل ثابت الـ VAPID (سطر ~15) بمفتاح المشروع الجديد |
| C2 | `functions/package.json` | `engines.node` من `"18"` → `"20"` (Node 18 مهجور، الـ deploy هيترفض) ثم `npm --prefix functions ci` |
| C3 | `scripts/migrate/export-firestore-resumable.mjs` | وسّع الـ recursion ليشمل subcollections تحت `whatsapp_conversations` و `sales_whatsapp_conversations` (notes) و `broadcasts` (broadcast_recipients) — تنتج ملفات `parent__{id}__sub.jsonl` |
| C4 | `scripts/migrate/count-firestore.mjs` (أو ملف شقيق) | أضف عدّ `collectionGroup` للأسماء: `devices`, `prefs`, `notes`, `broadcast_recipients` على المصدر والهدف |
| C5 | `public/firebase-messaging-sw.js` + نسخة `android/app/src/main/assets/public/firebase-messaging-sw.js` | أعد كتابة `firebase.initializeApp({...})` بإعدادات المشروع الجديد |
| C6 | `android/app/google-services.json` | استبدله بالملف المُنزّل من المشروع الجديد (package `net.cveeez.whatsapp`) |
| C7 | `.firebaserc` | `default` من `cveeezdashfinal` → معرّف المشروع الجديد (وقت التحويل) |
| C8 | `.env` + `.env.local` | حدّث قيم Firebase + GEMINI + VAPID للمشروع الجديد (عشان `tsc`/`next build` المحلي قبل النشر يشتغل صح). تأكد `.env` مُتجاهَل في git |

> بعد C1–C5: شغّل `npx tsc --noEmit` و `npm --prefix functions run build` ولازم يطلعوا أخضر **قبل** بدء سلسلة التحويل.

---

## 7) المراحل (التنفيذ خطوة بخطوة)

> **القاعدة العامة للترتيب الآمن (اللي صحّحته المراجعة العدائية):**
> `Step 0 (repoint + clear checkpoint)` → `EXPORT عاجل` → `تجهيز المشروع الجديد` → `تعديلات الكود` → `import أولي + verify` → `deploy rules/indexes + انتظار READY` → `إعدادات ما قبل التحويل (auth domains + Gemini key)` → `deploy functions` → `write-freeze + delta نهائي` → `flip env + redeploy` → `verify` → `Android + monitoring`.

---

### المرحلة 0 — التحقق من الحساب الجديد (👤 OWNER) — **قبل أي شيء**

> الهدف: ما نهربش من حائط فوترة لحائط تاني.

- [ ] 0.1 — حساب Google جديد + **حساب فوترة مستقل نظيف** (كارت/وسيلة دفع مالهاش تاريخ dunning مشترك مع الحساب القديم).
- [ ] 0.2 — تأكد إن حساب الفوترة **مش في fraud-review hold**.
- [ ] 0.3 — بعد إنشاء المشروع وتفعيل **Generative Language API**: اعمل **نداء Gemini حقيقي للتأكد من 200** + راجع حدود الـ quota (الحسابات الجديدة أحيانًا عليها حظر مؤقت ساعات). ⚠️ **GATE:** ما تكملش لو Gemini مرجّعش 200.

---

### المرحلة 1 — تجهيز المشروع الجديد (👤 OWNER)

- [ ] 1.1 — أنشئ مشروع Firebase/GCP جديد. **اختر `project-id` بعناية (دائم)** — بيظهر في `authDomain` و `google-services.json` والـ storage bucket.
- [ ] 1.2 — 🔴 **قرار دائم لا رجعة فيه:** اقرأ **region ووضع Firestore** الحالي لـ `cveeezdashfinal` (`gcloud firestore databases describe`)، وقرّر region المشروع الجديد **مرة واحدة**. نفس الـ region يُستخدم لـ Firestore + الـ GCS bucket الافتراضي + **App Engine** (اللي الـ pubsub schedulers بتعتمد عليه). اختر **Native mode** صراحةً (مش Datastore).
- [ ] 1.3 — فعّل **Blaze** + الـ APIs: Firestore, Identity Toolkit/Auth, Cloud Messaging, Generative Language, Cloud Functions, Cloud Build, Artifact Registry, Cloud Run, Pub/Sub, Cloud Scheduler, Eventarc.
- [ ] 1.4 — `gcloud app create --region=<region>` (نفس region 1.2) قبل أول functions deploy.
- [ ] 1.5 — **ميزانية + تنبيه فوترة** (50/90/100%) فورًا بعد Blaze — ده بيعالج السبب الجذري (incident الفوترة).
- [ ] 1.6 — سجّل **Web App** → نزّل web config. سجّل **Android app** (`net.cveeez.whatsapp`) → نزّل `google-services.json`.
- [ ] 1.7 — ولّد **VAPID** Web Push certificate جديد.
- [ ] 1.8 — اصنع **Gemini API key** جديد تحت المشروع الجديد (اختُبر في 0.3).
- [ ] 1.9 — نزّل **service-account key** جديد (Project Settings → Service accounts).

---

### المرحلة 2 — Step 0 (repoint) + EXPORT العاجل (🤖 AGENT)

> ⚠️ **العاجل:** لو القراءة على `cveeezdashfinal` لسه شغّالة، اعمل الـ export **حالًا** قبل أي تجهيز بطيء.

- [ ] 2.1 — **repoint `migration-data/`:**
  - `old-service-account.json` ← مفتاح **`cveeezdashfinal`** جديد (المصدر).
  - `new-service-account.json` ← مفتاح **المشروع الجديد**.
  - `new-web-config.json` ← web config المشروع الجديد.
  - `auth/hash-config.json` ← بارامترات SCRYPT من **`cveeezdashfinal`** (فخ #3).
- [ ] 2.2 — ⚠️ **GATE تحقق المشاريع:**
  ```bash
  node -e "console.log(require('./migration-data/old-service-account.json').project_id, require('./migration-data/new-service-account.json').project_id)"
  # لازم يطبع:  cveeezdashfinal <new-project-id>
  ```
- [ ] 2.3 — امسح حالة الـ export القديمة:
  ```powershell
  Rename-Item 'migration-data/firestore' 'firestore_may_archive'
  New-Item -ItemType Directory 'migration-data/firestore'
  ```
- [ ] 2.4 — عدّ المصدر (baseline قبل أي توقف):
  ```bash
  node scripts/migrate/count-firestore.mjs migration-data/old-service-account.json
  # احفظ نسخة من الأرقام المطبوعة (الملف هيتكتب فوقه لاحقًا)
  ```
- [ ] 2.5 — Export Firestore الكامل + الـ subcollections الموسّعة (بعد C3):
  ```bash
  node scripts/migrate/export-firestore-resumable.mjs migration-data/old-service-account.json
  ```
- [ ] 2.6 — Export المجموعات المطلوبة من قائمة SKIP + الخارجية:
  ```bash
  node scripts/migrate/migrate-collections.mjs export migration-data/old-service-account.json list_template_sent_log,sales,notifications
  ```
- [ ] 2.7 — Export Auth:
  ```bash
  node scripts/migrate/export-auth.mjs migration-data/old-service-account.json
  ```
- [ ] 2.8 — ⚠️ **GATE:** تأكد إن ملفات `.jsonl` المنتَجة تشمل **كل** مجموعة في الكود — خصوصًا الجديدة (`rejections`, `daily-reports`, `conversation_quality`, `ai_message_ratings`, `negative_examples`, `shift_checkins`, `rewards`, `messageTemplates`).
- [ ] 2.9 — **انسخ `migration-data/` كله برّه الجهاز** (هي النسخة الاحتياطية الحقيقية).

---

### المرحلة 3 — تعديلات الكود + import أولي + verify (🤖 AGENT)

- [ ] 3.1 — طبّق تعديلات الكود C1–C5 (§6)، شغّل `npx tsc --noEmit` + `npm --prefix functions run build` (لازم أخضر).
- [ ] 3.2 — import أولي للمشروع الجديد الفاضي:
  ```bash
  node scripts/migrate/import-firestore-safe.mjs migration-data/new-service-account.json
  node scripts/migrate/migrate-collections.mjs import migration-data/new-service-account.json list_template_sent_log,sales,notifications
  ```
- [ ] 3.3 — import Auth (بـ hash-config المصدر):
  ```bash
  node scripts/migrate/import-auth.mjs migration-data/new-service-account.json
  ```
- [ ] 3.4 — ⚠️ **GATE Auth:** افتح `migration-data/auth/import-failures.json` — **لازم يكون فاضي/غير موجود**. لو فيه فشل (مثلاً مستخدمي phone بدون passwordHash، أو email مكرر) حلّه وأعد التشغيل. ثم قارن uids الموجودة في Auth الجديد مع uids مستندات `users` المستوردة — أي مستند `users/{uid}` مالوش حساب Auth = حساب مقفول.
- [ ] 3.5 — تحقق العدّ (root + subcollections):
  ```bash
  node scripts/migrate/count-firestore.mjs migration-data/new-service-account.json
  # + عدّ collectionGroup (devices/prefs/notes/broadcast_recipients) على المصدر والهدف (بعد C4)
  ```
- [ ] 3.6 — ⚠️ **GATE فحص على مستوى الحقول (مش العدّ بس):**
  - مستند designer فيه خريطة `.points` (gamification).
  - مهمة `done` محتفظة بـ `pointsAwarded`/`feedbackSent` (يمنع إعادة المنح).
  - مستندات `whatsapp_settings` الخمسة موجودة.
  - مستند `notes` واحد على الأقل (لو الـ subcollection فيها بيانات).

---

### المرحلة 4 — Rules + Indexes (mixed) — ⚠️ **قبل التحويل**

- [ ] 4.1 — `firebase use <new-project-id>`
- [ ] 4.2 — انشر القواعد والفهارس:
  ```bash
  firebase deploy --only firestore:rules,firestore:indexes,storage
  ```
- [ ] 4.3 — 🔴 ⚠️ **GATE الفهارس:** استنى لحد ما **كل** الـ composite indexes تبقى `READY` (مش `Building`). فهارس `whatsapp_messages` (~36K مستند) هي الأبطأ (دقائق لساعات).
  ```bash
  gcloud firestore indexes composite list --project <new-project-id>
  ```
  > **لو حوّلت قبل ما الفهارس تخلص → كل قوائم لوحة التحكم والـ webhook ترجع `FAILED_PRECONDITION` = الموقع كله "يقع" لحظة التحويل.**

---

### المرحلة 5 — إعدادات ما قبل التحويل + deploy functions (mixed)

- [ ] 5.1 — 👤 أضف دومين Vercel الإنتاجي (و preview) في **Auth → Settings → Authorized domains** بالمشروع الجديد (وإلا كل تسجيلات الدخول من المتصفح تُرفض).
- [ ] 5.2 — 🤖 ضع `GEMINI_API_KEY` (و `GOOGLE_GENAI_API_KEY`) على Vercel لكل البيئات.
- [ ] 5.3 — **قرار مصدر الجدولة الواحد:** الـ 8 functions **لم تُنشر أبدًا** على `cveeezdashfinal` (`functions:list` فاضي). راجع `src/app/api/cron/*` + لوحة cron-job.org. اختر مصدر واحد للتقارير/التصعيد:
  - إما تنشر الـ pubsub schedulers (checkOverdueTasks/cleanOldNotifications/generateDailyReport/generateWeeklyReport)،
  - أو تكتفي بـ cron-job.org وتنشر الـ Firestore triggers الأربعة فقط.
  > لو الاتنين شغّالين → **تقارير مكررة + تصعيدات مكررة**.
- [ ] 5.4 — انشر الـ functions (triggers لازم تكون "مسلّحة" قبل وصول أي ترافيك):
  ```bash
  npm --prefix functions ci
  firebase deploy --only functions --project <new-project-id>
  firebase functions:list --project <new-project-id>
  gcloud scheduler jobs list --project <new-project-id>
  ```

---

### المرحلة 6 — التحويل (CUTOVER) 🔴 نقطة اللا-رجعة

- [ ] 6.1 — **تجميد الكتابة على المشروع القديم (write-freeze):** شدّد `firestore.rules` القديمة لـ read-only و/أو أوقف الـ WhatsApp webhook مؤقتًا. ده بيضمن إن الـ delta كامل.
- [ ] 6.2 — **Delta نهائي** (يمسك أي كتابة بعد export المرحلة 2):
  ```bash
  node scripts/migrate/export-firestore-resumable.mjs migration-data/old-service-account.json
  node scripts/migrate/import-firestore-safe.mjs migration-data/new-service-account.json
  ```
  > skip-if-exists يكتب الجديد فقط ولا يكتب فوق الموجود.
  > ⚠️ **استثناء `scheduled_messages`:** هي حاملة حالة (`pending` vs `sent`). skip-if-exists بيحافظ على أول قيمة → ممكن "pending" قديمة تتسبب في **إرسال مكرر** لما cron الجديد يشتغل. عالجها يدويًا: استوردها **آخر حاجة** من الحالة النهائية للمصدر، أو صفّر المُرسَلة فعلاً.
- [ ] 6.3 — 🤖 شغّل `update-vercel-env.mjs` المُعدّل (بعد C1):
  ```bash
  node scripts/migrate/update-vercel-env.mjs
  ```
- [ ] 6.4 — ⚠️ **GATE Vercel env:**
  ```bash
  vercel env ls
  ```
  تأكد: `FIREBASE_SERVICE_ACCOUNT` **غير موجود** · الثلاثي + `NEXT_PUBLIC_FIREBASE_*` + VAPID الجديد + `GEMINI` موجودين · `CRON_SECRET`/`WHATSAPP_VERIFY_TOKEN`/`R2_*`/`AIRTABLE_*`/`META_*` **لم تتغير**.
- [ ] 6.5 — حدّث `.firebaserc` (C7) ثم **التحويل الفعلي**: `git push origin main` (نشر Vercel التلقائي).
- [ ] 6.6 — بعد ما النشر يثبت ويتأكد: ارفع تجميد الكتابة / أعد تشغيل الـ webhook (دلوقتي بيشاور على المشروع الجديد).

---

### المرحلة 7 — قائمة التحقق النهائية (Verification) ⚠️ GATE

- [ ] 7.1 — **تسجيل دخول حقيقي** من دومين الإنتاج (يثبت Auth + hash-config صح).
- [ ] 7.2 — صفحة معتمدة على Firestore تفتح بدون أخطاء (يثبت الفهارس READY).
- [ ] 7.3 — `curl https://<prod-domain>/api/whatsapp/ai-health` → `gemini.ok === true`.
- [ ] 7.4 — `/api/notifications/push-diagnostic` (FCM/credentials).
- [ ] 7.5 — أكمل مهمة تجريبية → تأكد `awardPointsOnTaskDone` اشتغلت وأُنشئ إشعار.
- [ ] 7.6 — تأكد **مفيش تقارير يومية مكررة** (قرار §5.3).
- [ ] 7.7 — جرّب **اقتراح ٣ ردود** في صفحة WhatsApp (المشكلة الأصلية) → لازم تشتغل.
- [ ] 7.8 — **لا توقف `cveeezdashfinal`** قبل ما كل ده يطلع أخضر (rollback net).

---

### المرحلة 8 — ما بعد التحويل (👤 OWNER + 🤖)

- [ ] 8.1 — أعد بناء + توقيع + توزيع **APK جديد** بـ `google-services.json` الجديد (`npx cap sync android`). الـ push على الموبايل بيتأخر لحد ما الـ build الجديد ينزل.
- [ ] 8.2 — بلّغ الفريق: يعيدوا فتح التطبيق + يوافقوا على الإشعارات (tokens جديدة).
- [ ] 8.3 — (اختياري) صفّر `users/{uid}.fcmToken` و `users/{uid}/devices` على المشروع الجديد عشان تسجيل نظيف.
- [ ] 8.4 — **مراقبة 48 ساعة:** لوحة Firestore reads/writes (للسبب الجذري — استنزاف القراءة)، تنبيه أخطاء Cloud Functions، مراقبة الـ webhook + الـ 7 cron-job.org + الـ 6 Vercel crons.
- [ ] 8.5 — أعد توجيه أي نظام خارجي بيكتب `sales` للمشروع الجديد.
- [ ] 8.6 — بعد أيام من الاستقرار: قرّر مصير `cveeezdashfinal` (تركه read-only للأرشفة).

---

## 8) خطة الـ Rollback (احتياطي)

> الـ rollback **خيار ضيّق ومحدود بزمن** — مش شبكة أمان كاملة.

1. **متى يصلح:** فقط داخل نافذة الصيانة، **قبل** ما تبدأ كتابات حقيقية على المشروع الجديد وتسجيل tokens جديدة.
2. **كيف:** أرجع في Vercel: الثلاثي + الـ 7 `NEXT_PUBLIC_FIREBASE_*` + VAPID + GEMINI لقيم `cveeezdashfinal`، وأرجع `.firebaserc`، وأعد النشر.
3. 🔴 **حقيقة مهمة:** الـ rollback بيرجّع Firestore/Auth على المشروع القديم، **لكنه لا يرجّع Gemini** (المشروع القديم لسه محظور فوترة — وده أصل المشكلة).
4. **بعد ما الكتابات الحقيقية تبدأ على الجديد:** الـ rollback بيخسر كل الكتابات الجديدة (data divergence) → **مش مستحسن**. النسخة المصدّرة في `migration-data/` تفضل النسخة الاحتياطية الموثوقة.

---

## 9) قرارات مفتوحة تحتاج إجابتك 👤

1. **الحساب الجديد:** فيه حساب Google + وسيلة دفع نظيفة جاهزة؟ (شرط Phase 0)
2. **region المشروع الجديد** (قرار دائم) — أقرب لمصر مثل `europe-west1`؟
3. **`notifications` (~11K):** ننقلها للاستمرارية ولا نتركها (يعيد إنشاءها الـ functions)؟
4. **مصدر الجدولة الواحد:** Cloud Functions schedulers ولا cron-job.org؟ (§5.3)
5. **مجموعة `sales`:** فيها بيانات فعلاً؟ ومين النظام الخارجي اللي بيكتبها؟
6. **الـ Android app:** موزّع فعليًا (Play Store/sideload)؟ لو آه محتاج خطة إصدار APK جديد.
7. **نافذة الصيانة:** نقدر نجمّد الكتابة على القديم لفترة قصيرة، ولا لازم الشغل يفضل لايف؟
8. **custom claims:** فيه صلاحيات معتمدة على Firebase Auth custom claims (مش بس حقل `role` في Firestore)؟ (`export-auth.mjs` **لا ينقل** الـ claims)

---

## 10) مرجع سريع — أوامر النقل بالترتيب

```bash
# === Step 0: repoint + تحقق ===
node -e "console.log(require('./migration-data/old-service-account.json').project_id, require('./migration-data/new-service-account.json').project_id)"

# === EXPORT (من cveeezdashfinal) ===
node scripts/migrate/count-firestore.mjs            migration-data/old-service-account.json
node scripts/migrate/export-firestore-resumable.mjs migration-data/old-service-account.json
node scripts/migrate/migrate-collections.mjs export migration-data/old-service-account.json list_template_sent_log,sales,notifications
node scripts/migrate/export-auth.mjs                migration-data/old-service-account.json

# === IMPORT (للمشروع الجديد) ===
node scripts/migrate/import-firestore-safe.mjs      migration-data/new-service-account.json
node scripts/migrate/migrate-collections.mjs import migration-data/new-service-account.json list_template_sent_log,sales,notifications
node scripts/migrate/import-auth.mjs                migration-data/new-service-account.json
node scripts/migrate/count-firestore.mjs            migration-data/new-service-account.json

# === Rules/Indexes/Functions (انتظر READY قبل التحويل) ===
firebase use <new-project-id>
firebase deploy --only firestore:rules,firestore:indexes,storage
gcloud firestore indexes composite list --project <new-project-id>   # لحد ما كلها READY
firebase deploy --only functions --project <new-project-id>

# === التحويل ===
node scripts/migrate/update-vercel-env.mjs   # بعد حذف FIREBASE_SERVICE_ACCOUNT
vercel env ls                                # GATE
git push origin main                         # cutover
```

---

> **خلاصة المخاطر بترتيب الأهمية:** (1) export قبل أي حاجة — السبب: المشروع ممكن يتوقف. (2) hash-config من المصدر — وإلا الكل يتقفل. (3) subcollections + المجموعات الجديدة — وإلا تضيع بصمت. (4) الفهارس READY قبل التحويل — وإلا الموقع يقع. (5) ممنوع `FIREBASE_SERVICE_ACCOUNT` على Vercel. (6) functions قبل flip env. (7) ميزانية + تنبيه على المشروع الجديد عشان ما يتكررش نفس الحظر.
