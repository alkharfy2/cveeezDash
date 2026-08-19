\# حالة تسليم مولّد السيرة الذاتية — 13 أغسطس 2026



\## السياق

بننقل "مولّد السيرة الذاتية" (cv-v2) من موقع cveeez.net للداشبورد. الشغل السابق وقف في المنتصف بسبب انقطاع المحادثة. أكمل من نفس النقطة — ممنوع إعادة أي شغل اتعمل.



\## البيئة

\- الداشبورد (الشغل هنا): D:\\نهائي\\cveeezDash-main — Next.js + Firestore + Firebase Admin + Gemini/Genkit + Cloudflare R2

\- الموقع (مصدر النقل): D:\\نهائي\\cveeez

\- النشر: GitHub alkharfy2/cveeezDash → Vercel (cveeez-dashboard.vercel.app) — \*\*النشر قرار صاحب المشروع بس، ممنوع push من غير إذنه\*\*

\- mirror lock: `npx tsx scripts/sync-cv-core.ts check` لازم يبقى أخضر قبل أي push



\## اقرأ أولاً (بالترتيب، قبل أي كود)

1. هذا الملف كاملًا

2\. `git log --oneline -10` و `git status`

3\. ⚠️ الـ log فيه كوميتات phase 2 (2523725) و phase 3a (e8c9ec0) متدفعة أصلًا — يعني الشغل اتقدم عن أي وصف مكتوب هنا. \*\*القاعدة: الكود والـ git log أصدق من الوصف — حدّد حالتك الحقيقية من الريبو مش من الملف ده\*\*

4. `src/app/api/cv/create/route.ts` — موجود وبيكمپل (tsc نضيف يوم 13/8). قارنه بالمواصفة في «المهمة الآن» وكمّل الناقص فقط، ممنوع إعادة كتابة ملف سليم

5\. `npx tsc --noEmit`



\## حالة الريبو الآن (مهم)

\- كوميت تنظيف محلي (a8eb92b): ملفات اختبار محلية ولوجات قديمة اتنقلت لأرشيف D:\\نهائي\\\_artifacts — مش في اللوك ومحدش بيستوردها. \*\*كل الكوميتات محلية — ممنوع push إلا بأمر صريح من صاحب المشروع\*\*

\- node\_modules اتحذفت لتوفير مساحة — \*\*أول حاجة تعملها: `npm install` ثم `npm install --prefix functions`\*\* وإلا مفيش tsc ولا build

\- شغل cv-write غير مكومّت (9 ملفات): src/ai/flows/cv-write-content.ts، src/app/api/cv/write/route.ts، scripts/cv-write-dryrun.ts، src/ai/gemini-rotation.ts (معدّل)، src/ai/flows/cv-structure-from-text.ts (معدّل)، public/sw.js (معدّل)، و3 ملفات محرك جديدة تحت src/lib/cv-v2/ai/

\- ⚠️ اللوك أحمر: `src/lib/cv-v2/ai/{models,structured-fallback,verify-no-fabrication}.ts` مضافين محليًا واتأكدنا إنهم مش موجودين أبستريم (D:\\نهائي\\cveeez). القرار المطلوب مع صاحب المشروع: يا نسخهم للموقع بنفس المسار النسبي + كوميت هناك + `sync-cv-core.ts lock`، يا إعلانهم في قائمة DASHBOARD\_OWNED جوه scripts/sync-cv-core.ts (السكريبت فيه آليتي PATCHED وDASHBOARD\_OWNED — اقرأه). ممنوع `lock` من غير أحد الأمرين

\- لو ظهر من البروفايدر خطأ content-blocked: قسّم السياق أو كمّل بأسلوب محادثة قصير، وقول لصاحب المشروع فورًا



\## أين نحن في الخطة (تقريبي — الأرضية عند الكود)

\- ✅ مرحلة 0: نقل المحرك + PDF عربي + RTL — متحقق منها على الإنتاج

\- ✅ مرحلة 1: زرار تعبئة البيانات في صفحة التاسك — مراجعة صارمة، منشور ومتحقق منه end-to-end

\- 🔵 مرحلة 2: «أنشئ الخدمة» + معاينة حية — الكوميت 2523725 بيقول إنها اتبنت؛ حدّد من الكود إيه اللي ناقص فعلاً

\- ⬜ مرحلة 3: المحرر الكامل (فيه بداية: e8c9ec0) | مرحلة 4: «أرسل الخدمة» | مرحلة 5: «أرسل التعديل» بلا حدود



\## اللي اتعمل في مرحلة 2 (على الديسك)

\- وحدة التحويل CvDataInput ← Profile جاهزة (عبر mapPdfToProfile) — الـ typecheck نضيف

\- موديل cv\_documents جاهز: org-owned، مربوط بـ taskId مش بمحادثة، وبلا قيود عدد أو مدة لأن البيع حصل قبل الإنشاء

\- الراوت /api/cv/create: موجود وبيكمپل — راجع اكتماله ضد المواصفة تحت



\## المهمة الآن: راجع وأكمل /api/cv/create

المواصفة المتفق عليها:

\- POST — نفس الحارس ونمط تحديد معدل الطلبات المستخدم في راوت مرحلة 1 تحت src/app/api/cv/ (اقرأه واتبع نفس الشكل بالظبط)

\- maxDuration = 30

\- Idempotent per taskId: ضغطتان ترجعان نفس المستند (200 بالموجود) لا إنشاء جديد

\- pickPreset من عنوان الخدمة: «سيرة ذاتية (ATS)»→classic-professional | «(Standard)»→modern-two-column | «بنمط الخليج»→saudi-formal | «Europass»→eu-format | «تعديل/تحسين»→classic-professional | الافتراضي→classic-professional

\- pickLanguage من services\[].language: عربي→ar | إنجليزي→en | ثنائي→bilingual

\- التدفق: اقرأ التاسك ← ابنِ الـ Profile بوحدة التحويل الجاهزة ← أنشئ Document من الـ preset ← خزّنه في cv\_documents ← رجّع documentId



\## باقي مرحلة 2 (بعد الراوت)

1. حل اللوك الأحمر (القسم أعلاه) + تسوية/كوميت شغل cv-write

2\. قواعد Firestore لـ cv\_documents: brand-scoped (المشرفون مقيّدون بـ allowedBrands\[]) + composite index (taskId ASC, updatedAt DESC) — جهّز النص والفهرس

3\. زرار «أنشئ الخدمة» في صفحة التاسك + صفحة معاينة حية (21 preset) — اتأكد الأول إنها مش متعمولة (شوف 2523725)

4. نقل محركات ats-score / lint / mena + عرض التقييم مع الإصلاحات مرتبة بالأهمية

5\. بوابة التسليم بالترتيب: مراجعة صارمة ← tsc ← build ← sync check أخضر ← commit — \*\*والـ push فقط بأمر صريح من صاحب المشروع\*\*



\## قواعد ثابتة

\- «الكود بيبني» ≠ «شغال»: كل مرحلة = مراجعة صارمة + تحقق فعلي قبل إعلان الانتهاء

\- الكتابة على tasks من راوت Admin SDK فقط مع حارس + allowlist بيضا — مرجعك راوت مرحلة 1 (بعض المهام بتتولد آليًا بدون مشرف)

\- ممنوع third data shape: CvDataInput هو العقد الوحيد — الفَنَل يجمعه وبوابة الاكتمال تسجّله

\- قنوات الرسائل أربع: cveeez / promptmaster / messenger / gateway — استخدم resolve-conversation.ts، ممنوع التخمين بالـ id

\- أي قرار تشغيل أو تكلفة خارج نطاق المهمة معلّق — اسأل صاحب المشروع أولاً

\- فخ السكربتات: حمّل .env.local أولاً ثم dynamic import (الـ imports تسبق dotenv). وR2\_PUBLIC\_URL تتجمد وقت تحميل r2.ts

\- أداة جاهزة: scripts/inspect-task.ts تقرأ أي تاسك وتوضح إيه اللي اتسحب واتكتب

\- الكوميتات تفصيلية وتشرح «لماذا»، وكلها محلية لحد ما صاحب المشروع يطلب push

