# خطة بوابة واتساب غير الرسمية — متعددة البراندات (WAHA Multi-Brand Gateway)

> **الهدف:** تسجيل دخول على أرقام بـ **QR**، وقت الـ scan تختار الرقم ده تبع **أنهي براند** (cveeez / برومبت ماستر / مكة ستور / الوظائف / أي براند تضيفه)، فتبدأ رسايله تظهر في **خانة الواتساب العادية بلون البراند** — مع **إضافة/إزالة أرقام وبراندات من الداشبورد بلا حدود وبدون كود**، وربط cveeez وبرومبت بالـ AI كـ **co-pilot** (يكتب، والموديتور يبعت).
>
> **الحالة:** خطة — لم يُنفَّذ كود بعد. آخر تحديث: 30 يونيو 2026.
>
> **مبني على:** بحثين متعددي الوكلاء (9 + 6) + فحص الكود الفعلي. ادعاءات الحظر اتحققت عكسيًا. المصادر آخر الملف.

---

## 0) القرارات المحسومة (من النقاش)

| # | القرار | الاختيار النهائي |
|---|--------|------------------|
| D1 | دور الـ AI | **co-pilot** — الـ AI يكتب اقتراح، **الموديتور يضغط إرسال** (مفيش إرسال تلقائي على البوابة) |
| D2 | المحرّك | **WEBJS** للأرقام المهمة (أقل حظر)، **GOWS** للتوسّع لاحقًا |
| D5 | نوع الأرقام | **أرقام ملك الشركة** (99، 63…) — لغم الـ HR مرفوع |
| B1 | البراندات | **data-driven** — تقدر تضيف براند بنفسك من الداشبورد (اسم + لون)، بدون كود |
| B2 | AI لأنهي براند | **cveeez + برومبت ماستر فقط** — مكة ستور/الوظائف/الجديد = إنساني دلوقتي |
| B3 | عرض رقم البوابة | **مع الرسمي في نفس فلتر البراند** (بلون مميّز للبوابة) + **فلتر مستقل لكل رقم** |

> القرارات الباقية المفتوحة (D3 عزل IP، D6 الاحتفاظ، D7 runbook الحظر، D8 معايير الإيقاف) في قسم 3 — محتاجة حسم قبل التوسّع، مش قبل البايلوت.

---

## ★★ 0.5) تصحيحات إلزامية من المراجعة العدائية (تَسبِق أي تعارض مع باقي الملف)

> مراجعة عدائية (5 مهاجمين + مُجمِّع، 30 يونيو) أكّدت **3 أخطاء حرجة + عدة عالية**. القواعد دي **مُلزِمة** وبتصحّح أي كلام مخالف في الأقسام التالية. **متبدأش كود قبل ما تطبّق (أ).**
>
> ✅ **Phase 0 اتنفّذ فعليًا (11 يوليو) على WAHA حقيقي — الحقائق المؤكدة في [`WHATSAPP_GATEWAY_PHASE0_FINDINGS.md`](WHATSAPP_GATEWAY_PHASE0_FINDINGS.md)** (تَسبِق أي افتراض هنا). أهمها: (1) **لازم `--shm-size=2g`** على الكونتينر وإلا Chromium بيكراش والربط مبيكملش؛ (2) **الـ @lid بيتحل عبر `GET /api/{session}/lids/{lid}` → `{pn}`** (مش `remoteJidAlt` — ده كان افتراض غلط)؛ (3) **تجاهل `e2e_notification`/`call_log`**؛ (4) الميديا `localhost` إلا لو ظبطت `WAHA_BASE_URL` أو نزّلتها عبر `GET /api/files/...`؛ (5) **pairing code أضمن من QR**.

### أ) حرجة — قبل أي كود
1. **متعيدش استخدام `scheduleAiProcessing` للبوابة.** الدالة مربوطة بالكامل بـ `whatsapp_conversations`/`whatsapp_messages` (سكيمة Meta + منطق escalation/assign). أنشئ **`gateway-ai-handler.ts` منفصل** يكتب على `gateway_*` فقط، وينادي **`generateAutoReply` النقية فقط** (زي `messenger/ai-suggestion.ts` بالظبط) ويحفظ في `gateway_ai_suggestions`.
2. **`saveOutboundMessage` مش provider-agnostic** (ادعاء غلط في §8.2). مربوطة بـ `whatsapp_*` و`conversationId=stripPlus(to)` و`metadata.phoneNumberId`. أنشئ **`saveGatewayInboundMessage`/`saveGatewayOutboundMessage`** منفصلين يكتبوا على `gateway_*` بحقول `transport,brandId,channelNumberId,conversationId=${session}__${phone}`.
3. **rules البوابة لازم brand-scoped.** `isModerator()` المفتوح بيخلّي أي موديتور يقرأ محادثات **كل البراندات** (cveeez + مكة ستور + الوظائف…) = تسريب. اعمل scoping: `allowedBrands[]` على وثيقة المستخدم + `requireOperatorForBrand(brandId)` على routes الـ `/api/waha/*`. (تفصيل §9 المُحدَّث.)

### ب) عالية — في Phase 1
4. **dedup ذرّي:** استخدم **`docRef.create(data)`** (يرمي `ALREADY_EXISTS` لو موجود) بدل `exists()`+`set()` (سباق مع 15 إعادة محاولة + تكرار GOWS #1564). أو `runTransaction`.
5. **توحيد الرقم:** `normalizePhoneForConversationId()` (يشيل `+`/`@c.us`/`@lid`، يتحقّق 11–15 رقم) مطبّق على **`from` و`conversationId` مع بعض** — وإلا نفس العميل يتفرّق على وثيقتين.
6. **ميديا WAHA ephemeral (180s):** أنشئ **`uploadWahaInboundMedia`** ينزّل من `payload.media.url` **فورًا داخل الـ webhook** (مش في after() مؤجّل) ويرفع لـ R2 (`storedMediaUrl`). الـ pipeline الحالي (`uploadInboundMedia`) بيفترض Meta `mediaId` → **مش هيشتغل**.
7. **اقتراح الـ AI transport-aware:** الـ chat panel بيقرأ `whatsapp_ai_suggestions` فقط → خلّي route الاقتراح يكتشف `conversation.transport==='gateway'` ويقرأ `gateway_ai_suggestions`.
8. **HMAC — احسم الترتيب:** الأبسط = **مفتاح HMAC عام واحد** (`WHATSAPP_HOOK_HMAC_KEY`) بدل سرّ لكل session (يتجنّب "محتاج السرّ قبل ما تعرف الـ session"). تحقّق SHA512 على الـ **raw body** قبل أي parse.
9. **@lid (مُحدَّث بعد Phase 0):** `from` كتير بييجي `@lid` على WEBJS. **حُلّ عبر `GET /api/{session}/lids/{from}` → `{pn}` (رقم `@c.us` حقيقي)** واكاشه (cache) لكل lid؛ لو `@c.us` استخدمه مباشرة. (مفيش `remoteJidAlt` في الـ payload — الافتراض القديم اتلغى.) متسقطش رسالة بصمت.

### ج) تصحيحات صدق
10. **"<2%/سنة" مضلّل لوحده.** الصح: مع التزام صارم ~**1–5%/سنة لكل رقم**؛ مع خطأ تشغيلي أو تغيير سياسة Meta يقفز لـ **10–20%+ وchain-ban بدون استئناف**. (حظر #1262 كان رقم **جديد + auto-send** = اللي بنتجنّبه، فمش تناقض — بس مش ضمان.)
11. **co-pilot بيشيل الخطر السلوكي مش خطر الناقل.** الإرسال البشري يمنع إيقاع الروبوت، بس الناقل لسه غير رسمي وقابل للكشف (بصمة WEBJS/الـ proxy). يقل، مش يختفي.
12. **WEBJS يحتاج الموبايل أونلاين 24/7** — موبايلات شرائح الشركة لازم شغّالة ومتّصلة دايمًا؛ بديل GOWS (مستقل عن الموبايل، حظر أعلى).
13. **التكلفة ناقصة الـ proxy:** عزل IP لكل رقم = **$5–15/رقم/شهر** فوق السيرفر → 50 رقم WEBJS فعليًا ~**$400–1000/شهر** (مش $150–250). مفيش غداء ببلاش.
14. **التبديل وقت الحظر مش "سلس" للعميل** — العميل يشوف خيط مكسور. لازم **تنبيه استباقي** (رسالة على الرقم القديم/مكالمة). الاستمرارية بترجع لنظامك مش لتجربة العميل.
15. **الرسمي = خطة البديل الإلزامية:** لو اتحظر >X% من الأسطول في 7 أيام → **حوّل كل الصادر للـ Cloud API**. البوابة **تكتيكية مؤقتة**، مش نظام موثوق دائم.

### د) قائمة تحقّق Phase 0 (أكّدها على نسخة WAHA الفعلية — مش من التوثيق)
- [ ] proxy لكل session في الـ Core المجاني فعلاً؟ والميديا بتحترم الـ proxy؟ (issues #1801/#2137)
- [ ] حد جلسات في الـ Core المجاني؟ (انشر وأضف 20+ session)
- [ ] HMAC: عام ولا per-session؟ الـ session في هيدر ولا body؟
- [ ] حالة إصلاح #1608 (@lid)، #1564 (تكرار GOWS)، #1675 (DB مشترك) على نسختك
- [ ] شكل payload الميديا الفعلي + TTL الحقيقي للـ QR/الميديا
- [ ] سجّل 5–10 payloadات حقيقية لتثبيت الـ mapper

---

## 1) المتطلبات

| # | المطلوب | الحالة |
|---|---------|--------|
| R1 | تسجيل دخول QR وعرض الرسايل | ✅ WAHA session + QR endpoint |
| R2 | أضيف/أشيل **رقم** من الداشبورد بدون كود | ✅ صفحة إدارة + WAHA session REST API |
| R3 | **بلا حدود** على الأرقام | ⚠️ ممكن عبر sharding — بقيود تكلفة/حظر (قسم 6.4 و10) |
| R4 | الرسايل وسط الرسايل الحالية **بلون مختلف** | ✅ transport=gateway بلون مميّز لكل براند |
| R5 | ربط الـ AI | ✅ co-pilot لـ cveeez/برومبت عبر `generateAutoReply` |
| **R6** | **وقت الـ scan أختار البراند** (مش رقم ثابت) | ✅ brand selector في dialog الإضافة |
| **R7** | **أضيف براند جديد بنفسي** (اسم+لون) بدون كود | ✅ collection `gateway_brands` + UI |
| **R8** | **فلتر بالرقم** — كل رقم رسايله لوحده | ✅ per-number filter chips |
| **R9** | **تسجيل خروج/إعادة دخول** (واتساب يفصله أو أنا بنفسي) بدون فقد بيانات | ✅ دورة حياة الجلسة + استرداد (قسم 6.6) |

---

## 2) الحقيقة الصريحة قبل ما تقرر (اقرأها كلها)

### 2.1 قانونيًا / شروط الخدمة
- WAHA / whatsapp‑web.js / Baileys بتأتمت **بروتوكول واتساب‑ويب الاستهلاكي** = **مخالفة صريحة** لشروط واتساب.
- عقوبة الكشف: **حظر دائم بدون استئناف** (عكس الـ API الرسمي اللي تقييده مؤقت). الرقم بيتحرق وتاريخه بيروح.
- **سياسة Meta 15 يناير 2026** (منع بوتات الـ AI العامة): **مش مشكلتك** — رسمي فقط، وبتمنع المساعدات العامة بس؛ بوت خدمة/مبيعات مخصص مسموح. مشكلتك **الناقل غير الرسمي**.

### 2.2 واقع الحظر
- **رد فقط:** <2% حظر/سنة. **مبادرة:** 15–30%/سنة. **68%** من شركات الأدوات غير الرسمية بلغت عن حظر خلال 12 شهر.
- **الحظر وسط المحادثة = خسارة صامتة:** الجلسة بتموت، العميل مبياخدش إشعار، لِيد على وشك يدفع يروح في سكوت.
- **"بلا حدود" بتزود الحظر:** Meta بتعمل chain‑ban بالـ IP والبصمة. الأمان = **رقم : IP معزول : بصمة معزولة**.
- **اختيارك co-pilot (مش رد تلقائي) بيقلّل الخطر كتير** — أسرع مُطلِق حظر موثّق هو رد AI تلقائي على رقم جديد (WAHA #1262: حظر بعد ساعة ونص من رد AI واحد).

### 2.3 الخصوصية
- الأرقام ملك الشركة → لغم الـ HR مرفوع ✅. لسه محتاج: **سياسة احتفاظ** + **تحديد مين يقرأ** (CV = PII حساس).

### 2.4 التكلفة الحقيقية
الطريق غير الرسمي = proxy/رقم + سيرفر WAHA + مراقبة 24/7 + runbook تبديل/تسخين + خسارة لِيدات وقت الحظر. **الـ Cloud API الرسمي أرخص** للاستخدام الشرعي (رد جوّه 24 ساعة ببلاش). خلّي الرسمي العمود الفقري لأي صادر/حملات.

---

## 3) القرارات المتبقية (احسمها قبل التوسّع — مش قبل البايلوت)

| القرار | الخيارات | توصيتي |
|--------|----------|---------|
| **D3 — عزل IP** | 1 رقم : 1 IP معزول (آمن) / مشترك (رخيص، خطر عنقودي) | **1:1 للأرقام المهمة** على الأقل |
| **D4 — مين يضيف** | admin فقط / الموديتورز | **admin فقط** + بوابة تسخين |
| **D6 — الاحتفاظ** | بلا حد / نافذة + حذف تلقائي + scoping قراءة | نافذة + scoping |
| **D7 — runbook الحظر** | لا شيء / كشف+تنبيه+إعادة تواصل رسمي+تبديل احتياطي | **runbook كامل** (قسم 11.4) |
| **D8 — معايير الإيقاف** | غير محدّدة / نسبة حظر أو تكلفة نوقف عندها | حدّدها مقدّمًا (قسم 14) |

---

## 4) الاختيار التقني: WAHA + المحركات المتدرّجة

### 4.1 ليه WAHA
مجانية Apache‑2.0 (Plus اتشال 2026.6.1)، **3 محركات خلف نفس الـ API**، إدارة sessions ديناميكية كاملة، Webhooks بـ HMAC. (Evolution استُبعدت: Baileys فقط = أسوأ سمعة حظر.)

### 4.2 المحركات
- **WEBJS** (Chromium حقيقي): **أأمن حظرًا**، بس تقيل (~400MB/رقم، CPU-bound، يحتاج موبايل أونلاين).
- **NOWEB** (Baileys): خفيف، بس فخ **@lid** يكسر الربط بالرقم.
- **GOWS** (whatsmeow/Go): **الأخفّ**، مستقر، فيه bug تكرار أول رسالة (#1564، بيتحل بالـ dedup).

### 4.3 الاستراتيجية المتدرّجة (حل تناقض "بلا حدود ✕ أقل حظر")
- **Tier A (1–4 أرقام رئيسية):** WEBJS، رد فقط، مُسخّنة.
- **Tier B (5–50):** GOWS على صندوق رخيص.
- **Tier C (50+):** sharding أفقي (workers + DB معزول لكل واحد + الداشبورد راوتر).

### 4.4 ★ النسخة الأأمن الموصى بها (Safest Blueprint — تبنّاها كما هي)

> الفلسفة: **قلّل سطح الخطر لأقصى درجة، وخلّي الرسمي يشيل الحِمل الخطير.** الترتيب من الأأمن للأقل:

> **النسخة الأأمن مطلقًا = متستخدمش بوابة غير رسمية خالص** واعتمد على الـ Cloud API الرسمي (تقييد مؤقت لا حظر دائم). لكن طالما محتاج تعكس أرقام معيّنة، النسخة التالية هي **الأأمن العملية**:

1. **الرسمي هو العمود الفقري:** أي **صادر / حملات / برودكاست / رد AI تلقائي** يفضل على الـ Cloud API الرسمي. البوابة **رد فقط** على عملاء بادروك.
2. **أقل عدد أرقام ممكن** على البوابة. كل رقم زيادة = سطح حظر + بصمة جديدة. متفتحش أرقام "احتياطًا".
3. **محرّك WEBJS** للأرقام دي (أأمن سمعة)، **أرقام شركة قديمة مُسخّنة** (مش جديدة).
4. **co-pilot فقط** (الـ AI يكتب، الموديتور يبعت). **مفيش auto-send، مفيش مبادرة، مفيش broadcast من البوابة إطلاقًا.**
5. **عزل كامل لكل رقم — أهم لِيفر ضد chain-ban:** `1 رقم : 1 proxy ريزيدنتال (جغرافيته مصر) : 1 بصمة`. في WAHA عبر `config.proxy = { server, username, password }` لكل session. **متحطّش كذا رقم على نفس الـ IP** — ده اللي بيخلّي Meta تحظرهم كعنقود واحد.
6. **بوابة تسخين إجبارية (D4):** رقم جديد ميشتغلش عليه AI/ترافيك إلا بعد **≥10–14 يوم** استخدام بشري حقيقي + رمب **20–30 جهة/يوم** + قاعدة **مُرسَل ≈ مُستقبَل**.
7. **سقوف وتسريع بشري:** ابدأ ~30–50 رسالة/رقم/يوم بعد التسخين؛ jitter **1–3 ث حد أدنى أو ~40–60ms/حرف**؛ `sendSeen → startTyping → تأخير → sendText → stopTyping`؛ ≤~6 ساعات/يوم على أقصى إيقاع؛ وزّع الحِمل على الأرقام مش رقم واحد؛ احترم opt-out.
8. **رقم احتياطي واحد مُسخّن** على الأقل لكل براند حرج (cveeez) جاهز للتبديل الفوري وقت الحظر.
9. **عزل worker/تخزين** لكل مجموعة أرقام لما العدد يكبر — مشكلة/حظر في صندوق ما تأثّرش على الباقي.
10. **مراقبة + تنبيهات** لحالة كل جلسة (قسم 6.6) + **runbook حظر** مكتوب (11.3).
11. **حدود قراءة + سياسة احتفاظ** على بيانات العملاء (D6).
12. **معايير إيقاف معرّفة** (D8) — تعرف إمتى تسيب غير الرسمي.

> **النتيجة:** النسخة دي بتنقل خطر الحظر من "شبه مؤكد" لـ **<2%/سنة لكل رقم** (نمط رد-فقط مُسخّن معزول)، وبتضمن إن أي حظر ما يكسرش الشركة (الرسمي شغّال + احتياطي + runbook + التاريخ محفوظ في Firestore).

---

## 5) المعمارية العامة

```
                     ┌────────────────────────────────────────────────┐
   واتساب (عملاء)  ⇄ │ WAHA worker(s) — Hetzner/Railway (always-on)    │
   (QR linked)        │ • session لكل رقم (metadata: brandId, label)    │
                      │ • volume ثابت /app/.sessions • webhook HMAC512  │
                      └───────────────┬───────────────┬────────────────┘
                        inbound message│               │REST send (typing+text)
                      ┌───────────────▼───────────────┴────────────────┐
   Vercel (Next.js)   │ /api/waha/webhook  → حفظ + (co-pilot suggestion)│
                      │ /api/waha/sessions (add/QR/remove/list)         │
                      │ /api/waha/brands   (add/list براندات)           │
                      │ /api/waha/send     (الموديتور يبعت يدوي)        │
                      └───────────────┬────────────────────────────────┘
                                      │ Admin SDK
                      ┌───────────────▼────────────────────────────────┐
   Firestore          │ gateway_brands · gateway_sessions               │
                      │ gateway_conversations · gateway_messages        │
                      │ gateway_ai_suggestions                          │
                      └───────────────┬────────────────────────────────┘
                                      │ onSnapshot (transport='gateway')
                      ┌───────────────▼────────────────────────────────┐
   الداشبورد (موجود)   │ Inbox موحّد: رسايل البوابة بلون البراند          │
                      │ فلاتر: براند + رقم مستقل + رسمي/بوابة            │
                      │ + صفحة "إدارة الأرقام والبراندات"                │
                      └────────────────────────────────────────────────┘
```

**ليه سيرفر منفصل؟** Vercel serverless مبيمسكش WebSocket دائم. البوابة تعيش على سيرفر دائم وVercel يكلّمها HTTP.

**أهم اكتشاف:** نظامك **أصلاً متعدد القنوات** عبر [`channel-config.ts`](src/lib/channel-config.ts) (`cveeez | promptmaster | messenger`). البوابة = **transport جديد (`gateway`) ببُعد براند ديناميكي فوقه** — إضافة، مش إعادة بناء.

---

## 6) إدارة الأرقام والبراندات بلا حدود (R2/R3/R6/R7)

### 6.1 موديل البراندات (data-driven — R7)
collection جديد `gateway_brands/{brandId}`:
```ts
GatewayBrand {
  id: string;                    // 'cveeez' | 'promptmaster' | 'makkah-store' | 'wazaef' | <جديد>
  label: string;                 // الاسم المعروض
  color: string;                 // hex للبادج/البابل
  aiEnabled: boolean;            // true لـ cveeez/promptmaster فقط (B2)
  officialChannel?: 'cveeez'|'promptmaster'|null;  // يربط ببُعد القناة الرسمية لو موجود (B3)
  createdBy: string; createdAt: Timestamp;
}
```
- **seed أولي بـ 4:** cveeez (aiEnabled، officialChannel='cveeez')، promptmaster (aiEnabled، official='promptmaster')، makkah-store (aiEnabled=false)، wazaef (aiEnabled=false).
- **إضافة براند (بدون كود):** زر "إضافة براند" → اسم + لون → `POST /api/waha/brands` يكتب doc. كاش `getGatewayBrands()` (revalidate) يقرأه الـ UI والسيرفر.

### 6.2 إضافة رقم — تختار البراند وقت الـ scan (R6)
```
POST /api/sessions
{
  "name": "gw_<random>",                       // معرّف داخلي، مش رقم ثابت
  "start": true,
  "config": {
    "metadata": { "brandId": "makkah-store", "label": "خط مكة 1" },   // ← اختيارك وقت الإضافة
    "webhooks": [{ "url": "https://<app>/api/waha/webhook",
                   "events": ["session.status","message","message.ack"],
                   "hmac": { "key": "<PER_SESSION_SECRET>" },
                   "retries": { "policy":"exponential","delaySeconds":2,"attempts":15 } }]
  }
}
```
**التسلسل:** اختر البراند في الـ dialog → `POST /api/sessions` (خزّن `{name, brandId, label, secret}` في `gateway_sessions`) → poll/webhook لـ `SCAN_QR_CODE` → اعرض QR (`GET /api/{name}/auth/qr?format=image`, **يتجدّد** فأعِد جلبه مع كل `SCAN_QR_CODE`) → لمّا `WORKING` خُد `me.id` (الرقم). الرسايل تبدأ تظهر تلقائيًا تحت البراند المختار. (بديل QR: pairing code.)

### 6.3 إزالة رقم
- **حذف كامل:** `DELETE /api/sessions/{name}` + احذف صف الـ DB.
- **فصل ناعم:** `POST /api/sessions/{name}/logout` (يحتفظ بالـ config). **إيقاف مؤقت:** `POST .../stop`.

### 6.4 "بلا حدود" = sharding أفقي
كذا worker (`WAHA_WORKER_ID` فريد + **DB معزول** — DB مشترك مكسور #1675)، جدول توجيه `Worker{url,key,capacity}` + `GatewaySession{name,brandId,worker_id}`، كل طلب sticky على worker الرقم. حد عملي/8GB: WEBJS ~10–14 / GOWS ~60–80.

### 6.5 صفحة الإدارة (UI)
`src/app/dashboard/whatsapp/numbers/page.tsx` (نمط [`settings/page.tsx`](src/app/dashboard/whatsapp/settings/page.tsx) + [`users/page.tsx`](src/app/dashboard/users/page.tsx))، **admin فقط**:
- تبويب **الأرقام:** جدول (label/براند/رقم/status/engine) + زر "+ إضافة رقم" (Dialog: **اختيار براند** + label + engine → QR) + زر حذف (AlertDialog).
- تبويب **البراندات:** قائمة البراندات + زر "+ إضافة براند" (اسم + لون + هل AI؟ — بس AI متاح لـ cveeez/promptmaster).
- النداءات عبر routes على Vercel (مفتاح `WAHA_API_KEY` **server-side فقط**).

### 6.6 تسجيل الخروج وإعادة الدخول — دورة حياة الجلسة والاسترداد (R9)

> **مبدأ أساسي مطمئِن:** المحادثات والرسائل كلها متخزّنة في **Firestore، منفصلة عن جلسة WAHA**. يعني أي تسجيل خروج (من واتساب أو منك) **ما بيضيّعش أي تاريخ** — الرقم بس بيقف عن الاستقبال/الإرسال لحد ما تعيد الربط.

**حالات الجلسة ومعناها:**
| الحالة | المعنى | إجراء الداشبورد |
|--------|--------|------------------|
| `WORKING` | متصل وشغّال | شارة 🟢 متصل |
| `STARTING` | بيقوم | شارة ⏳ |
| `SCAN_QR_CODE` | محتاج مسح QR (جديد أو بعد فصل) | شارة 🟡 + زر "اعرض QR" |
| `STOPPED` | متوقف يدويًا (مربوط لسه) | شارة ⚪ + زر "تشغيل" |
| `FAILED` | فقد المصادقة (خروج/حظر/جهاز اتشال) | شارة 🔴 + تنبيه + زر "إعادة ربط" |

**الكشف (لحظي):** اشترك في webhook `session.status` → خزّن الحالة في `gateway_sessions.status` + `lastSeenAt` → الداشبورد يعرض الشارة فورًا، ويبعت **تنبيه** (in-app + اختياريًا رسالة للأدمن عبر الـ API الرسمي) عند `FAILED`/`SCAN_QR_CODE` بعد ما كان `WORKING`.

**السيناريوهات الأربعة:**
1. **الموديتور عمل تسجيل خروج من موبايله** (Linked Devices > خروج) → الجلسة تروح `FAILED` → علامة "أوفلاين، محتاج إعادة ربط" + تنبيه. **الـ config محفوظ** → إعادة الربط = مسح QR تاني بس. **التاريخ سليم.**
2. **إنت عايز تعمل تسجيل خروج بنفسك** → 3 أزرار في صفحة الأرقام:
   - **"تسجيل خروج"** = `POST /api/sessions/{name}/logout` (يفصل الواتساب، **يحتفظ بالـ config** لإعادة scan بسهولة).
   - **"إيقاف مؤقت"** = `POST .../stop` (يفضل مربوط، بس أوفلاين).
   - **"حذف"** = `DELETE /api/sessions/{name}` (إزالة كاملة + احذف صف الـ DB).
3. **واتساب حظر الرقم** → `FAILED` ومحاولة QR بتفشل → تنبيه + شغّل **runbook الحظر (11.3)**: حوّل العميل وسط الصفقة للرسمي/مكالمة، بدّل احتياطي. التاريخ محفوظ.
4. **الموبايل أوفلاين/شبكة (WEBJS)** → انقطاع مؤقت → **auto-restart مرة واحدة** (`start`/`restart`) → رجع `WORKING` تمام؛ لو رجع لنفس الحالة خلال X دقائق → علّمه "محتاج تدخل بشري" و**وقف المحاولات** (متعملش restart loop).

**إعادة الدخول (re-login):** زر **"إعادة ربط"** → `POST /api/sessions/{name}/start` → لو `SCAN_QR_CODE` اعرض QR (بيتجدّد، أعِد جلبه) → امسح من الموبايل → `WORKING` → **استئناف تلقائي بدون فقد أي محادثة** (ميتاداتا الرقم brandId/label محفوظة في `gateway_sessions`، فالرسايل الجديدة بتكمّل على نفس الخيوط).

**أثناء عدم الاتصال:** أوقف اقتراحات الـ AI للرقم ده، و**عطّل زر الإرسال** برسالة "الرقم غير متصل — أعِد الربط"؛ الرسائل الواردة (لو وصلت) تتسجّل عادي. ده يمنع محاولات إرسال فاشلة أو اقتراحات على رقم ميت.

**ملاحظات تنفيذ:** `logout`/`stop` بيحافظوا على الـ config والـ webhooks؛ `DELETE` بس بيمسح. خلي auto-restart **محدود بمحاولة واحدة** ثم تصعيد بشري (تجنّب حلقة restart تستهلك الموارد وتزود الحظر). الحالة كلها تظهر في صفحة الأرقام (status + آخر ظهور + الأزرار + QR modal).

---

## 7) عرض الرسايل: متعدد البراندات + فلتر بالرقم (R4/R8)

### 7.1 الموديل
- كل رسائل/محادثات البوابة في collection واحد: `gateway_conversations` / `gateway_messages` (مهما كان عدد الأرقام/البراندات).
- **بُعدين على كل وثيقة:** `transport:'gateway'` (يحدّد اللون المميّز عن الرسمي) + `brandId` (يحدّد اسم/لون البراند) + `channelNumberId` (=session، للفلتر بالرقم) + `channelNumberDisplay`.
- **doc id للمحادثة** = `` `${sessionName}__${customerPhone}` `` (يمنع تصادم نفس العميل على رقمين بوابة).

### 7.2 الألوان (R4)
- اللون الأساسي = **لون البراند** (من `gateway_brands.color`).
- علامة "بوابة" مميّزة عن الرسمي: بابل بـ **شيد مختلف** + **شِب صغير "بوابة 🔗"** + اسم الرقم. كده رقم بوابة cveeez (تركواز/شيد مميّز) ≠ cveeez الرسمي (أخضر) — **نفس البراند، لون مختلف** (بالظبط زي طلبك).
- ملاحظة: بادج الـ AI البنفسجي والتصعيد الكهرماني الموجودين بيطغوا على اللون — قرّر هل تسيبهم على البوابة كمان.

### 7.3 الفلاتر (B3 + R8)
- **فلتر براند:** pills ديناميكية من `gateway_brands` + القنوات الرسمية. لـ cveeez/برومبت: الفلتر **يدمج الرسمي + أرقام البوابة** مع بعض (متمايزين باللون/الشِب).
- **فلتر بالرقم (R8):** صف فلاتر تاني = "كل الأرقام" + chip لكل رقم متصل (`channelNumberId`/label) → يعرض رسايل الرقم ده لوحده.
- **فلتر transport (اختياري):** "الكل / رسمي / بوابة".

### 7.4 الملفات اللي تتعدّل
1. تحميل البراندات: loader `getGatewayBrands()` + (اختياري) توسعة `channel-config.ts` بـ transport `'gateway'`.
2. [`whatsapp/page.tsx`](src/app/dashboard/whatsapp/page.tsx): **مستمع خامس** `onSnapshot('gateway_conversations')` يحط `transport:'gateway'` + يربط `brandId`؛ يندمج في `allConversations`؛ + state تحميل.
3. [`conversation-list.tsx`](src/components/whatsapp/conversation-list.tsx): pills براند ديناميكية (~347) + صف فلتر بالرقم (جديد) + لون الأفاتار (~586) + بادج البراند+الرقم (~611).
4. [`chat-panel.tsx`](src/components/whatsapp/chat-panel.tsx) (~2551): فرع `transport==='gateway'` → لون البراند + شِب "بوابة".

---

## 8) ربط الـ AI (co-pilot لـ cveeez/برومبت فقط — D1/B2)

### 8.1 webhook: `src/app/api/waha/webhook/route.ts`
- **منفصل** عن route الرسمي. تحقّق **HMAC-SHA512** على **raw body** (`req.text()` قبل parse) مقابل `X-Webhook-Hmac` (سرّ الـ session)، `timingSafeEqual`.
- **mapping** (WAHA → `WhatsAppMessage`): `channelNumberId=envelope.session`، `brandId=session.brandId` (من `gateway_sessions`)، `from=normalizePhone(payload.from)`، `direction=payload.fromMe?'outbound':'inbound'`، `providerMessageId=payload.id`، `timestamp=payload.timestamp*1000` (**ثواني→ملي**)، `content.text=payload.body`.
  - **فخ @lid:** لو `from` ينتهي بـ `@lid` → استخرج من `payload._data.key.remoteJidAlt`؛ مش قادر → اعزل الرسالة.
- بعد الحفظ: **لو `brand.aiEnabled` (cveeez/برومبت)** → `generateAndSaveGatewaySuggestion()` (يعيد استخدام [`generateAutoReply`](src/ai/flows/whatsapp-ai.ts)) يحفظ في `gateway_ai_suggestions` — **اقتراح فقط، مش إرسال**. باقي البراندات: لا AI.

### 8.2 الإرسال (الموديتور يبعت — co-pilot)
`src/lib/waha-send.ts` → `/api/waha/send`. **تسلسل بشري إجباري:**
```
sendSeen → startTyping → انتظار (1–3s أو ~40–60ms/حرف، سقف ~10s) → sendText → stopTyping
```
- `chatId` = أرقام فقط + `@c.us`. بعد الإرسال: **`saveGatewayOutboundMessage()` منفصلة** (مش `saveOutboundMessage` الرسمية — دي مربوطة بـ `whatsapp_*`، راجع 0.5/أ‑2) تكتب على `gateway_*` بحقول `transport:'gateway'`, `brandId`, `channelNumberId`.
- **مفيش auto-send على البوابة** في المرحلة دي — الزر "إرسال" بيد الموديتور (الـ AI ملأله الاقتراح).

### 8.3 dedup ومنع التكرار
- WAHA تعيد المحاولة ~15×: الـ endpoint **idempotent** ويرجّع 2xx بسرعة. doc id = `` `waha:${session}:${payload.id}` `` **بـ `docRef.create()` الذرّية** (يرمي `ALREADY_EXISTS` لو موجود) — **مش** `exists()`+`set()` (سباق، راجع 0.5/ب‑4). يحيّد إعادة المحاولة + تكرار GOWS #1564. تجاهل `fromMe===true` والحالة مش `WORKING`.

---

## 9) الأمان

- **Firestore rules** ([`firestore.rules`](firestore.rules)) — نمط `salaries`:
  ```
  match /gateway_brands/{id}        { allow read: if isAdmin()||isModerator(); allow write: if false; }
  match /gateway_sessions/{id}      { allow read: if isAdmin(); allow write: if false; }
  // ⚠️ brand-scoped (راجع 0.5/أ‑3): موديتور يقرأ بس برانداته المسموح بيها
  match /gateway_conversations/{id} { allow read: if isAdmin() || (isModerator() && resource.data.brandId in getUserData().allowedBrands); allow write: if false; }
  match /gateway_messages/{id}      { allow read: if isAdmin() || (isModerator() && resource.data.brandId in getUserData().allowedBrands); allow write: if false; }
  match /gateway_ai_suggestions/{id}{ allow read: if isAdmin() || (isModerator() && resource.data.brandId in getUserData().allowedBrands); allow write: if false; }
  ```
  (كل الكتابة Admin SDK من الـ routes؛ الأمان على مصادقة الـ webhook. **`allowedBrands[]` على وثيقة المستخدم**؛ admin يشوف الكل. + guard `requireOperatorForBrand(brandId)` على routes الإرسال/الإدارة — `requireOperator` لوحده مبيتحققش من البراند.)
- مصادقة routes عبر [`api-auth.ts`](src/lib/api-auth.ts) (`requireOperator` للإدارة). HMAC-SHA512 (raw body) للـ webhook.
- أسرار جديدة: `WAHA_BASE_URL`, `WAHA_API_KEY` (`sha512:<hash>`), سرّ webhook لكل session. **`WAHA_API_KEY` لا يتسرّب للمتصفح** — الـ UI يكلّم Vercel فقط.

---

## 10) الاستضافة والتكلفة

### 10.1 الأحجام (per session)
| Sessions | WEBJS | NOWEB | GOWS |
|---|---|---|---|
| 1 | 0.3CPU/400MB | 0.1/200MB | 0.1/200MB |
| 10 | 3CPU/2.5GB | 1/2GB | 0.5/1GB |
| 50 | 15CPU/20GB ⛔ | 2/4GB | 1.5/3GB |

### 10.2 منحنى التكلفة (تقديري، يونيو 2026)
| أرقام | محرّك | Hetzner | Railway |
|---|---|---|---|
| 4 | WEBJS | 4GB ~$5–18 | ~$40 |
| 10 | GOWS | 8GB ~$18–30 | $60–80 |
| 25–50 | GOWS | 8–16GB ~$30–60 | $120–600+ |
| 50 | WEBJS | ~$150–250 | $600+ |

> ⚠️ **الجدول ده بنية تحتية بس — ناقص الـ proxy** (راجع 0.5/ج‑13). عزل IP لكل رقم = **$5–15/رقم/شهر** فوق كده. فالتكلفة الحقيقية: 50 رقم WEBJS معزول ≈ **$400–1000/شهر**، 50 GOWS معزول ≈ **$300–800/شهر**. **مفيش غداء ببلاش:** آمن+صغير (WEBJS 1–4 + proxy ~$200–400) / رخيص+خطر (GOWS بدون عزل، حظر أعلى) / غالي+آمن (WEBJS+proxy 10+).

> **Hetzner للكثافة، مش Railway** (موديل $10/GB-RAM بيعاقب الذاكرة الدائمة). Railway للبايلوت (1–2 رقم) بقالب WAHA بضغطة.

### 10.3 تثبيت الإنتاج (env)
`WAHA_LOCAL_STORE_BASE_DIR=/app/.sessions` + **volume ثابت** (ينجو من redeploy بدون QR، #1591) · `WAHA_WORKER_RESTART_SESSIONS=True` + `WAHA_WORKER_ID` فريد · `WHATSAPP_HOOK_EVENTS=message,message.ack,session.status` · **ميديا ephemeral 180s** → `WAHA_MEDIA_STORAGE=S3` أو أعِد رفعها فورًا (عندك `storedMediaUrl`) · `WAHA_AUTO_START_DELAY_SECONDS=5` لـ WEBJS.

---

## 11) دليل تقليل الحظر

### 11.1 الذهبيات
رد فقط · أرقام قديمة مُسخّنة (≥10 أيام، رمب 20–30/يوم، مُرسَل≈مُستقبَل) · رقم احتياطي مُسخّن · عزل IP/بصمة لكل رقم (proxy جغرافيته مصر) · تسريع بشري (قسم 8.2) · احترام opt-out ([`opt-out.ts`](src/lib/whatsapp/opt-out.ts)) · **co-pilot بدل auto-send** (اختيارك ده يقلّل الخطر جدًا).

### 11.2 متجنّبه
سبام/تقارير، رسائل متطابقة جماعية، روابط/أزرار سبام، أرقام كتير على IP واحد، حزم "anti-ban" جاهزة (`lotusbail` بتسرق الجلسات).

### 11.3 runbook الحظر (D7 — قبل التوسّع)
كشف `session.status=FAILED` → تنبيه إنسان فورًا → إعادة تواصل مع العميل وسط الصفقة عبر **تمبلت الـ API الرسمي/مكالمة** (مش رقم غير رسمي تاني) → تبديل احتياطي.

---

## 12) البيانات / الاحتفاظ

- **Collections جديدة:** `gateway_brands`, `gateway_sessions`, `gateway_conversations`, `gateway_messages`, `gateway_ai_suggestions`.
- **أنواع جديدة** (`src/lib/types/gateway.ts`): `GatewayBrand` (قسم 6.1)، `GatewaySession { name, brandId, label, engine, status, jid, workerId, createdBy, createdAt }`.
- **حقول إضافية** (additive) على رسالة/محادثة البوابة: `transport:'gateway'`, `brandId`, `channelNumberId`, `channelNumberDisplay`, `providerMessageId`, `dedupKey`, `raw`.
- **الاحتفاظ (D6):** نافذة + حذف تلقائي + scoping قراءة (admin/moderator).

---

## 13) خطة التنفيذ المرحلية

> typecheck (`npx tsc --noEmit`) قبل أي push (قاعدة CLAUDE.md). كل مرحلة قابلة للنشر لوحدها.

- **Phase 0 — بايلوت بنية تحتية + تحقّق (يوم):** WAHA (Railway/Hetzner)، WEBJS، volume ثابت، `WAHA_API_KEY`. session تجريبي **برقم اختبار**، scan، أرسل/استقبل يدوي. **نفّذ قائمة تحقّق Phase 0 (قسم 0.5/د) كاملة** (proxy/حدود الجلسات/HMAC/حالة الإصلاحات/شكل الميديا) + سجّل 5–10 payloadات حقيقية لتثبيت الـ mapper **قبل أي كود**.
- **Phase 1 — العرض + البراندات + حالة الجلسة:** `gateway_brands` (seed 4) + `getGatewayBrands()` + `waha/webhook` (HMAC+mapping+حفظ + معالجة `session.status` وتخزينها) + transport `gateway` في الـ inbox (مستمع خامس، ألوان، فلتر براند + فلتر بالرقم). **النتيجة:** رسايل الرقم التجريبي تظهر بلون البراند مع شِب "بوابة" + فلتر بالرقم + شارة اتصال حيّة. (بدون إرسال).
- **Phase 2 — الإرسال + الإدارة + الاسترداد:** `waha-send.ts` (typing) + `/api/waha/send` + `/api/waha/sessions*` (start/stop/logout/delete) + `/api/waha/brands*` + صفحة الأرقام/البراندات (admin، **اختيار براند وقت الـ scan**، إضافة براند، **أزرار إعادة ربط/تسجيل خروج/إيقاف/حذف + QR modal + auto-restart محدود**) + rules. **النتيجة:** تضيف/تشيل أرقام وبراندات، تبعت يدوي، وتتعامل مع أي خروج/إعادة دخول بدون فقد بيانات (قسم 6.6).
- **Phase 3 — AI co-pilot (cveeez/برومبت):** `generateAndSaveGatewaySuggestion()` (reuse `generateAutoReply`) → `gateway_ai_suggestions`، يظهر كاقتراح في الـ chat panel، الموديتور يعدّل/يبعت. dedup موسّع. لا auto-send.
- **Phase 4 — التوسّع/الأمان:** تسخين أرقام الشركة تدريجيًا، عزل IP، sharding لو العدد كبر، مراقبة جلسات ميتة + تنبيهات، runbook الحظر، سياسة احتفاظ.

---

## 14) معايير الإيقاف (D8 — قرّرها مقدّمًا)
لو نسبة الحظر تجاوزت X%/شهر، أو تكلفة proxy/صيانة تجاوزت Y، أو خسرنا Z لِيد بسبب حظر وسط محادثة → **نوقف غير الرسمي ونوحّد على الـ Cloud API**.

---

## 15) قائمة قرارات سريعة
- [x] D1: **co-pilot** · [x] D2: **WEBJS→GOWS** · [x] D5: **أرقام شركة**
- [x] B1: **براندات data-driven** · [x] B2: **AI لـ cveeez/برومبت بس** · [x] B3: **دمج + فلتر بالرقم**
- [ ] D3 عزل IP · [ ] D4 مين يضيف (مبدئيًا admin) · [ ] D6 احتفاظ=__ · [ ] D7 runbook · [ ] D8 X/Y/Z
- [ ] الاستضافة: ☐ Railway (بايلوت) ☐ Hetzner (إنتاج)

---

## 16) المصادر (مختارة، اتحققت)
- WAHA docs: Sessions/Events/Engines/Storages/Presence/Send — `waha.devlike.pro/docs/*` · Scaling: `/blog/waha-scaling-how-to-handle-500-sessions`
- قضايا: #1262 (حظر بعد ساعة ونص من رد AI)، #1362/#2068 (حظر سريع NOWEB/GOWS)، #1675 (DB مشترك)، #1591 (volume)، #1564 (تكرار GOWS)، #1608/#1418 (@lid)، #1140/#1498 (WEBJS عالق)
- سلوك>مكتبة: achiya-automation (reactive <2% vs proactive 15–30%)، whatsmeow #199، Baileys #1869
- التسعير: docs.railway.com/pricing · Hetzner price-adjustment (15 Jun 2026)
- ملفات الكود: `src/lib/channel-config.ts` · `src/app/dashboard/whatsapp/page.tsx` · `src/components/whatsapp/{chat-panel,conversation-list}.tsx` · `src/app/api/whatsapp/webhook/route.ts` · `src/app/api/whatsapp/webhook/handlers/ai-handler.ts` · `src/ai/flows/whatsapp-ai.ts` · `src/lib/whatsapp-api.ts` · `src/lib/whatsapp/messages.ts` · `src/lib/api-auth.ts` · `firestore.rules`

---

## 17) خطوات المالك بعد المراجعة العدائية (تشغيل الإنتاج)

> الكود جاهز ومتحقّق (`npx tsc --noEmit` = 0 أخطاء) لكنه **خامل** حتى تتم الخطوات دي. الترتيب مهم.

**أ) Env على Vercel** (Production): `WAHA_BASE_URL` (origin الـ https للبروكسي)، `WAHA_API_KEY`، `WAHA_HOOK_URL` (=`https://<app>/api/waha/webhook`)، `WAHA_WEBHOOK_HMAC_KEY` (**نفس** `WHATSAPP_HOOK_HMAC_KEY` في docker-compose — لو مش متطابقين الويبهوك بيرفض fail-closed 503)، و`CRON_SECRET` (موجود أصلًا).

**ب) نشر قواعد + فهارس Firestore:** `firebase deploy --only firestore:rules,firestore:indexes` (بحساب المالك `alkharfy.khalifa2`). بلوك `gateway_*` = قراءة للـ admin/moderator فقط، كتابة=false (كله Admin SDK). **الفهارس المركّبة إلزامية** (مراجعة Phase-4): `gateway_messages(conversationId,timestamp)` تصاعدي **و** تنازلي — من غيرها **عرض رسائل محادثة البوابة نفسه بيفشل**؛ و`gateway_ai_suggestions(conversationId,status,createdAt desc)` — من غيرها الـ AI co-pilot بيرجّع 500. انشر الفهارس **قبل** تشغيل البوابة.

**ج) جدولة الكرونين على cron-job.org** (زي `shift-escalation`/`presence-sweep` — مش في `vercel.json` لتفادي حد خطة Vercel)، هيدر `Authorization: Bearer <CRON_SECRET>`:
- `POST /api/cron/gateway-quarantine` كل **15 دقيقة** — يعيد تشغيل رسائل الـ @lid اللي مفيش لها mapping وقت أول تواصل (أول رسالة من عميل جديد ما تضيعش).
- `POST /api/cron/gateway-media-retry` كل **10 دقائق** — يسترجع أي ميديا داخلة اتفقدت لو الـ instance اترجّع قبل ما `after()` يخلّص التنزيل (flag `mediaPending`، فهرس حقل-واحد تلقائي، بدون نشر index).

**د) تصليب Docker/VPS للإنتاج** (راجع تعليقات `docker-compose.waha.yml`): ثبّت التاج `devlikeapro/waha:2026.6.2` (مش `latest`)، اربط `127.0.0.1:3000:3000` فقط + بروكسي TLS (Caddy/Nginx) قدامه + فايروول للـ inbound، وخلّي `WAHA_BASE_URL` على origin الـ https. `shm_size:2gb` **إلزامي** (سبب كل فشل ربط WEBJS). الجلسات على volume ثابت (`./.waha/sessions`).

**هـ) قرارات مؤجَّلة (قسم 15):** D3 عزل IP · D6 سياسة الاحتفاظ · D7 runbook الحظر · D8 عتبات الإيقاف X/Y/Z.
