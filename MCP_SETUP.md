# MCP Servers — Setup & Connection Guide

**التاريخ:** 2026-07-23 · **المشروع:** cveeez-dashboard (Next.js 15 على Vercel)

هذا المستند يشرح السيرفرين الجديدين من نوع **MCP (Model Context Protocol)** المضافين للداشبورد، وكيفية ربطهما بتطبيق Claude و Claude Code، والفرق بينهما، وكيفية عمل الحذف الناعم مقابل الحذف النهائي، وقائمة كل الأدوات.

> ⚠️ **قبل أي شيء:** السيرفرات تستخدم **Firebase Admin SDK** الذي **يتجاوز `firestore.rules` بالكامل**. كل الحماية (منع الكتابة على مجموعات حسّاسة، إخفاء الأسرار، منع قراءة مجموعات معيّنة) مطبّقة في الكود داخل [`src/lib/mcp/registry.ts`](src/lib/mcp/registry.ts) — وليست في قواعد Firestore. لا تُضعِّف هذا الملف.

---

## 1. الرابطان (Endpoints)

النطاق الإنتاجي: `https://cveeez-dashboard.vercel.app`

| السيرفر | رابط MCP | التوكن | الصلاحية |
|---|---|---|---|
| **cveeez-admin** | `https://cveeez-dashboard.vercel.app/api/mcp-admin/mcp` | `MCP_ADMIN_TOKEN` | قراءة + كتابة + حذف |
| **cveeez-viewer** | `https://cveeez-dashboard.vercel.app/api/mcp-viewer/mcp` | `MCP_VIEWER_TOKEN` | **قراءة فقط** |

> **مهم:** رابط MCP الفعلي ينتهي بـ `/mcp`. الحزمة `mcp-handler` تخدم دائمًا على `basePath + "/mcp"`، فلو ربطت `/api/mcp-admin` بدون `/mcp` ستحصل على 404. استخدم الرابط الكامل أعلاه بالضبط.

الرابط لن يعمل على الإنتاج إلا بعد **الدمج إلى `main`** (Vercel تنشر production من `main` فقط) و**ضبط متغيّرات البيئة في Vercel** (القسم 6).

---

## 2. متغيّرات البيئة (Environment Variables)

القيم الحقيقية مضبوطة محليًا في `.env.local` (غير متتبَّع في git — لا تُنسَخ هنا لأن هذا الملف يُدفَع إلى GitHub). **يجب** ضبطها أيضًا في Vercel قبل النشر:

```
MCP_ADMIN_TOKEN   = <القيمة من .env.local — تبدأ بـ mcp_admin_>
MCP_VIEWER_TOKEN  = <القيمة من .env.local — تبدأ بـ mcp_viewer_>
```

> 🔑 **مكان التوكنات:** افتح `.env.local` في جذر المشروع لتجد القيمتين الكاملتين. لتوليد توكنات جديدة: `openssl rand -base64 36`.

- توكنان مختلفان تمامًا. لا تشارك توكن الأدمن مع أي أداة أو شخص لا تريده أن يعدّل قاعدة البيانات.
- المقارنة تتم بـ `crypto.timingSafeEqual` (ثابتة زمنيًا). التوكن الأقصر من 24 حرفًا يُرفض تلقائيًا (fail-closed).
- **لتدوير (rotate) التوكن:** غيّر القيمة في Vercel وأعد النشر. تدوير `MCP_ADMIN_TOKEN` يُبطِل فورًا كل توكنات OAuth الصادرة (kill switch).

### كيف تضبطها في Vercel
1. افتح مشروع `cveeez-dashboard` على Vercel → **Settings** → **Environment Variables**.
2. أضف `MCP_ADMIN_TOKEN` و `MCP_VIEWER_TOKEN` بنفس القيم أعلاه، على بيئة **Production** (و Preview لو أردت الاختبار قبل الدمج).
3. أعد النشر (أو ادمج إلى `main` — سيُعاد النشر تلقائيًا).
4. تأكّد أن **Deployment Protection / Vercel Authentication** غير مفعّلة على مسار `/api/mcp-*`؛ وإلا سيصل عميل MCP إلى صفحة تسجيل دخول HTML بدل JSON.

---

## 3. الربط بتطبيق Claude (Custom Connector — عبر OAuth)

تطبيق claude.ai (ويب/موبايل/ديسكتوب) لا يدعم إدخال توكن ثابت في واجهة الـ Connector بشكل موثوق حاليًا (ميزة `static_headers` في نسخة تجريبية ومقيَّدة ومكسورة بباج مفتوح). لذلك بنينا **خادم OAuth 2.1 مصغّرًا** داخل نفس المشروع — وهذا هو المسار الدائم الذي يعمل على كل المنصّات.

**الخطوات:**
1. في claude.ai: **Settings → Connectors → Add custom connector**.
2. ألصق الرابط الكامل: `https://cveeez-dashboard.vercel.app/api/mcp-admin/mcp` (أو `.../api/mcp-viewer/mcp` للعارض).
3. لا تُدخل توكنًا في الواجهة — اترك الحقل فارغًا. Claude سيكتشف تلقائيًا أن السيرفر يتطلّب OAuth (عبر رأس `WWW-Authenticate`) ويبدأ التدفّق.
4. ستفتح **صفحة موافقة** (بالعربية) تعرض أي سيرفر تربطه (الأدمن أحمر / العارض أخضر). **أدخل التوكن المناسب** في الحقل (`MCP_ADMIN_TOKEN` للأدمن، `MCP_VIEWER_TOKEN` للعارض) واضغط «اعتماد الاتصال».
5. تمّ. Claude يخزّن توكن وصول OAuth (صلاحية ساعة، مع refresh 90 يومًا) — لن تُطالَب بالتوكن في كل مرة.

**ما الذي بنيناه لجعل هذا يعمل (تفصيل تقني):**
- `/.well-known/oauth-protected-resource/…` (RFC 9728) و `/.well-known/oauth-authorization-server` (RFC 8414) — اكتشاف تلقائي.
- `/api/mcp-oauth/register` (تسجيل عميل ديناميكي RFC 7591، مقيّد بروابط إعادة توجيه claude.ai/claude.com + loopback فقط، ومحدود المعدّل).
- `/api/mcp-oauth/authorize` — صفحة الموافقة (إثبات امتلاك التوكن = موافقة). PKCE S256 إلزامي.
- `/api/mcp-oauth/token` — تبادل الكود بتوكن + refresh مع تدوير.

> **ملاحظة أمان:** صفحة الموافقة هي المكان الوحيد الذي تُدخل فيه التوكن. تظهر على نطاقنا فقط، وتقبل روابط إعادة التوجيه من claude.ai/claude.com فقط. لا تُدخل توكنك في أي صفحة أخرى.

---

## 4. الربط بـ Claude Code أو curl أو mcp-remote (توكن ثابت)

للأدوات التي ترسل الرأس `Authorization: Bearer <token>` مباشرة، السيرفر يقبل التوكن الثابت دون OAuth.

### curl (اختبار سريع)
```bash
curl -X POST https://cveeez-dashboard.vercel.app/api/mcp-viewer/mcp \
  -H "Authorization: Bearer $MCP_VIEWER_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```
> يجب أن يحتوي رأس `Accept` على **كلا** النوعين `application/json, text/event-stream` وإلا سترجع 406.

### mcp-remote (Claude Desktop — عبر ملف الإعداد)
```json
{
  "mcpServers": {
    "cveeez-admin": {
      "command": "npx",
      "args": ["mcp-remote", "https://cveeez-dashboard.vercel.app/api/mcp-admin/mcp",
               "--header", "Authorization:Bearer ${MCP_TOKEN}"],
      "env": { "MCP_TOKEN": "mcp_admin_…" }
    }
  }
}
```
> على Windows، بعض إصدارات npx تكسر القيم التي بها مسافات — استخدم `Authorization:Bearer ${MCP_TOKEN}` (بدون مسافة) كما بالأعلى.

### Claude Code
```bash
claude mcp add --transport http cveeez-viewer \
  https://cveeez-dashboard.vercel.app/api/mcp-viewer/mcp \
  --header "Authorization: Bearer <MCP_VIEWER_TOKEN>"
```
> ⚠️ **تنبيه على Windows/PowerShell:** يوجد باج معروف في Claude Code (‏#50464) يجعل `claude mcp list` يعرض «✓ Connected» بينما استدعاءات الأدوات الفعلية تُسقط الرأس وتُرجع 401. لو صادفت هذا، استخدم `mcp-remote` كوسيط، أو اربط عبر OAuth (القسم 3).

---

## 5. الفرق بين السيرفرين

| | **cveeez-admin** | **cveeez-viewer** |
|---|---|---|
| القراءة | كل المجموعات المسموح قراءتها | نفسها |
| الكتابة / التحديث على قاعدة البيانات | ✅ | ❌ (صفر أدوات كتابة تظهر في `tools/list`) |
| الحذف | ✅ (ناعم افتراضيًا) | ❌ |
| **الرد على العملاء (`send_reply`)** | ✅ | ✅ (بقرار المالك) |
| عدد الأدوات | 41 | 23 |
| الاستخدام المقترح | التحكم الكامل من محادثتك الخاصة | التقارير والاستعلامات + الرد على العملاء |

> ⚠️ **مهم:** لأن `send_reply` (إرسال رسالة لعميل حقيقي) موجودة على **الاتنين**، العارض **مبقاش قراءة-فقط** — توكن العارض بقى يقدر يبعت رسائل للعملاء. باقي أدوات التعديل/الحذف على قاعدة البيانات لسه على الأدمن بس. خلي بالك مين معاه توكن العارض.

### أداة الرد على العملاء — `send_reply`
- **بترد على محادثة موجودة فقط** — بتقرأ رقم العميل من المحادثة نفسها، فمستحيل تبعت لرقم عشوائي.
- **رسالة واحدة لكل استدعاء** — Claude بيوريك النص الأول، وإنت بتوافق قبل كل إرسال. **ما بتبعتش دفعة من غير مراجعة.**
- **بتمرّ على نفس حمايات الداشبورد:** بترفض لو العميل عمل opt-out، وبتحترم نافذة 24 ساعة (واتساب الرسمي/المبيعات بيرفض رد حر بعد 24 ساعة من آخر رسالة من العميل — وقتها لازم template من الداشبورد)، وبتتسجّل على المحادثة زي رد المودريتور بالظبط.
- **القنوات:** `official` (Meta) / `sales` (PromptMaster) / `gateway` (رقم WAHA للمودريتور). (مش متاحة على Messenger.)
- **نصيحة:** سيب صلاحية `send_reply` على **«Ask»** في إعدادات الموصّل (مش «Always allow») عشان تشوف كل رسالة قبل ما تروح.

كلا السيرفرين لا يستطيعان قراءة 3 مجموعات إطلاقًا (بيانات اعتماد/جلسات/مفتاح إجابات الامتحان): `gateway_lid_map`, `academy_sessions`, `academy_questions` — بالإضافة إلى تعتيم الحقول الحسّاسة (`passwordHash`, `accessToken`, `fcmToken`, tokens…) في كل النتائج.

---

## 6. الحذف الناعم مقابل النهائي (سيرفر الأدمن فقط)

| الأداة | السلوك | قابل للاسترجاع؟ |
|---|---|---|
| **`soft_delete_document`** (الافتراضي) | يضبط `deleted: true` + `deletedAt` (و`archived: true` للمجموعات التي يؤرشفها التطبيق) دون حذف البيانات. المستند يختفي من القراءات والداشبورد لكنه يبقى مخزّنًا. | ✅ نعم — عبر `restore_document` |
| **`hard_delete_document`** | حذف **نهائي لا رجعة فيه** من Firestore. يتطلّب `confirm: true` **و** `reason` (نص ≥10 أحرف). يعرض جسم المستند المحذوف في النتيجة قبل الحذف (كنسخة أخيرة). يرفض المجموعات المقفولة والمستندات ذات المجموعات الفرعية. | ❌ لا — لا يوجد نسخ احتياطي لمستند واحد |

**القاعدة:** أي طلب حذف عادي → استخدم `soft_delete_document`. لا تستخدم `hard_delete_document` إلا إذا طَلب المستخدم صراحةً حذفًا نهائيًا/للأبد.

بشكل افتراضي، أدوات القراءة **لا تُرجع** المستندات المحذوفة ناعمًا إلا بتمرير `includeDeleted: true`.

---

## 7. قائمة الأدوات

### أدوات مشتركة (كلا السيرفرين) — 22 أداة قراءة

**عامّة (Layer B):**
- `list_collections` — ابدأ من هنا: كل المجموعات المتاحة، محتواها، وهل يمكن الكتابة عليها.
- `describe_collection` — بيانات المجموعة من السجل + استنتاج الحقول من عيّنة مستندات حقيقية.
- `read_collection` — قراءة أي مجموعة مع فلاتر/ترتيب/حد/صفحات (soft-delete مخفي افتراضيًا).
- `read_document` — مستند واحد بالمعرّف (+ `parentPath` للمجموعات الفرعية).
- `query_collection` — استعلام مركّب متعدّد الشروط، مع `countOnly` للعدّ الرخيص.

**أعمال (Layer A):**
- `get_dashboard_stats` — لقطة «كيف تسير الأعمال» لفترة زمنية (مهام حسب الحالة، إيرادات محصّلة/مستحقة، مدفوعات غير مطابَقة، محادثات، تصعيدات).
- `search_tasks` — بحث المهام (اسم/هاتف/حالة/مودريتور/مصمم/تاريخ). بحث الاسم بادئة فقط.
- `get_task` — ملف مهمة كامل: المهمة + آخر التعليقات + الرفض + سجلّات الوقت.
- `search_clients` — بحث العملاء (اسم/هاتف/فئة/إنفاق).
- `get_client_360` — كل شيء عن عميل واحد بالهاتف: السجل + المهام + الفواتير + المبيعات + العملاء المحتملون + المحادثات.
- `get_leads` — العملاء المحتملون (مرحلة/مودريتور/مصدر/تاريخ).
- `list_conversations` — محادثات الإنبوكس حسب القناة (`official`/`sales`/`gateway`/`messenger`).
- `get_conversation` — محادثة واحدة + ملاحظاتها.
- `get_conversation_messages` — رسائل محادثة (الأكبر حجمًا — احرص على حدّ صغير).
- `get_escalations` — التصعيدات من الـ AI للبشر.
- `get_payments` — مدفوعات SMS/البوابة (مطابَقة/مزوّد/مبلغ/تاريخ).
- `get_invoices` — الفواتير.
- `get_salary_month` — مستند رواتب شهر + قيود الرواتب (سلف/جزاءات) لذلك الشهر.
- `list_users` — المستخدمون (دور/نشط). الحقول الشبيهة بالاعتماد مُعتَّمة دائمًا.
- `get_attendance` — الحضور اليومي (تاريخ/موظف/فترة).
- `get_activities` — سجلّ نشاط التطبيق (تدقيق).
- `get_moderator_performance` — أداء المودريتورز من التجميعات الليلية الجاهزة.

### أدوات إضافية لسيرفر الأدمن فقط — 18 أداة كتابة/حذف

**عامّة (Layer B):**
- `create_document` — إنشاء مستند في أي مجموعة مسموح بها.
- `update_document` — تحديث حقول (دمج افتراضيًا).
- `soft_delete_document` — حذف ناعم (الافتراضي).
- `restore_document` — استرجاع مستند محذوف ناعمًا.
- `hard_delete_document` — حذف نهائي (يتطلّب `confirm` + `reason`).

**أعمال (Layer A):**
- `create_task` / `update_task` / `assign_task` — إنشاء/تعديل/إسناد مهمة. (حقول التسليم والمالية مقفولة عمدًا — تُدار من الداشبورد.)
- `add_task_comment` — تعليق على مهمة (لا يُرسل تنبيه واتساب — يفعل ذلك الداشبورد).
- `update_client` — تحديث عميل بالهاتف.
- `create_lead` / `update_lead` — إنشاء/تعديل عميل محتمل.
- `assign_conversation` — إسناد محادثة (يوقف رد الـ AI التلقائي).
- `set_conversation_tags` — وسوم المحادثة (استبدال/إضافة/إزالة).
- `add_conversation_note` — ملاحظة على محادثة.
- `update_conversation_status` — حالة المحادثة.
- `resolve_escalation` — حلّ/إسناد تصعيد.
- `create_notification` — إشعار جرس داخل التطبيق.

---

## 8. حدود ومحاذير

- **حجم النتيجة:** claude.ai/Desktop تقصّ نتيجة الأداة عند ~150 ألف حرف (السيرفر يقصّ عند 120 ألف). كل أدوات القوائم تدعم `limit` (افتراضي 25، أقصى 200) و`cursor` للصفحات — استخدمها بدل سحب مجموعة كاملة.
- **الفهارس:** استعلام يجمع فلترًا + ترتيبًا خارج فهرس مركّب موجود يرمي `FAILED_PRECONDITION`. راجع `indexedQueries` في `list_collections`، أو استخدم الأدوات المخصّصة (Layer A) التي تتجنّب المشكلة.
- **لا فهارس collection-group:** لا يمكن الاستعلام عبر مجموعة فرعية دون تمرير `parentPath`.
- **الحماية في الكود:** بما أن Admin SDK يتجاوز `firestore.rules`، كل قيود الكتابة/القراءة معرّفة في [`src/lib/mcp/registry.ts`](src/lib/mcp/registry.ts). راجع [`MCP_DATA_MODEL.md`](MCP_DATA_MODEL.md) لجرد المجموعات الكامل وسبب قفل كل مجموعة.

---

## 9. النشر (خلاصة إجراءات المالك)

1. ✅ اضبط `MCP_ADMIN_TOKEN` و `MCP_VIEWER_TOKEN` في Vercel (Production) — القسم 2.
2. ✅ انشر الفهارس الجديدة: `firebase deploy --only firestore:indexes` (أضفنا فهرسين: `tasks` مالي للتجميع، و`employee_attendance (uid, ymd)`). بدونها يعمل كل شيء عدا أرقام المال في `get_dashboard_stats` وترتيب حضور شهر بعينه.
3. ✅ ادمج الفرع الحالي إلى `main` ليُنشَر على الإنتاج.
4. ✅ (اختياري) فعّل سياسة Firestore TTL على `expiresAt` في `mcp_oauth_codes` و`mcp_oauth_tokens` لتنظيف تلقائي.
5. ✅ اربط السيرفرين في تطبيق Claude (القسم 3) وتأكّد من ظهور الأدوات.
