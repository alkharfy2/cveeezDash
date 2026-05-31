# خطة إعادة بناء واجهة رسائل الواتساب (Operator Messaging UI)

> آخر تحديث: 2026-05-30 — مبنية على فحص فعلي **متحقَّق منه بعد تصحيح أخطاء أولية**.
> راجع القسم 8 «تصحيحات» لمعرفة ادعاءات استبعدناها بعد التحقق (قواعد مفتوحة، أسرار مسرّبة، middleware… كلها غير صحيحة).
>
> **قراراتك الموجِّهة (متفق عليها):**
> 1. عمق التعديل: **إعادة كتابة كاملة** للواجهة (مع تنفيذ مرحلي آمن — strangler pattern — حفاظًا على الـ 19 ميزة الشغّالة حاليًا).
> 2. الموبايل: **أولوية أولى** (mobile-first).
> 3. الصلاحيات: **أي موظف مسجّل دخول يشوف كل المحادثات** — وده **مطبَّق فعلًا** في `firestore.rules` حاليًا، فلا يحتاج تغيير.

---

## ✅ سجل التقدّم (محدّث 2026-05-30)

| المرحلة | الحالة | الكوميت |
|---|---|---|
| **Phase 0 — الأمان** | ✅ **شُحنت** | `f254222`+`b2f8e0a`+`efad5ce`+`73883e7` ثم بعد مراجعة عدائية: `79a1c0f` (منع تكرار إرسال — حرج) + `4f59e20`+`d49b4bf` (rate-limit AI) + `0b86374`+`d49b4bf` (قفل capi-diagnostic + ختم هوية المُرسِل) |
| **Phase 1 — الأداء** | ✅ **شُحنت** (حد الرسائل 40 + memoization + إصلاح قفز scroll في load-older + content-visibility للصفوف) | `1c96220` + `312a86d` + `327e8a3` |
| **Phase 4 — الموبايل** | 🟡 **جزئي** (زر الرجوع للموبايل-ويب + تكبير أزرار شريط الإرسال للموبايل 40px) | `047a4a9` + `c7c1ebe` |
| **Phase 5 — a11y** | 🟡 **جزئي** (aria-label تلقائي + aria-live فعلي للرسائل الواردة) | `b0b3b04` + `5413f18` + `4774e78` |
| **Phase 3 — تبسيط UX** | 🟡 **مستمرة** (مسح كل الفلاتر + إصلاح فلتر «غير المقروء» + تقليل التاجات 9→6+المزيد) | `69dfe0a` + `aea310e` |
| **Phase 2 — تفكيك المونوليث** | 🟡 **مستمرة** — submodule `chat-panel/`: types + helpers + StatusIcon/MessageContent (الملف 3343 → 2950 سطر) | `66ef86e` + `178487a` |
| **إصلاحات ما بعد المراجعة** | ✅ لا صوت/إعلان كاذب عند تبديل المحادثة | `094de0b` |
| **إصلاح .gitignore** | ✅ استرجاع أنماط حماية الأسرار (كانت اتشالت بالغلط في `b31dc97`) | `0e34773` |
| Phase 2 — باقي التفكيك (الهوكس/Composer/ChatHeader — متشابك مع 38 useState) | ⏳ متبقٍّ | — |
| Phase 3 — تبسيط UX | ⏳ لم تبدأ | — |
| Phase 4 — باقي الموبايل (RTL — شبه نظيف بالفعل؛ tap targets في الهيدر) | ⏳ متبقٍّ | — |
| Phase 5 — باقي a11y (focus management عند التبديل) | ⏳ متبقٍّ | — |

> **حالة Phase 2 (صريحة):** الـ submodule `src/components/whatsapp/chat-panel/` فيه `types.ts` + `helpers.ts` (`66ef86e`) و`message-content.tsx` = StatusIcon + MessageContent (`178487a`). الملف من 3343 → 2950 سطر، كله كود خالص (صفر تغيير سلوك)، اتبنى ونُشِر. الطريقة اللي نجحت بعد محاولات: `git config core.autocrlf false`، وتقطيع بـ PowerShell يحترم CRLF (split/join على `\r\n` + `WriteAllText` UTF8 بدون BOM) — مش أداة Edit للكتلة الكبيرة، ومش تعديلات متداخلة في رسالة واحدة. **درس:** عند حذف imports بعد استخراج، تأكّد إن الأيقونة مش مستخدمة في باقي الملف (AlertCircle كان لسه مستخدم مرتين → رجّعته). باقي Phase 2 (الهوكس/Composer/ChatHeader) متشابك مع 38 `useState`/12 `useEffect` — جلسة مركّزة.

> **تصحيح:** الكوبايلوت **متاح فعلًا على الموبايل** عبر زر عائم + Sheet (chat-panel.tsx:3412/3421). أهداف اللمس مؤجَّلة بعناية لـ Phase 2 (الهيدر مضغوط بقصد؛ تكبير أعمى يكسر التخطيط).

**اللي اتعمل فعليًا:**
- **Phase 0:** أنشأت `src/lib/firebase-admin.ts` (Admin SDK موحّد)، `src/lib/api-auth.ts` (`requireOperator`/`requireOperatorOrSecret`)، `src/lib/api-client.ts` (`apiFetch` بيرفق ID token). قفلت ~30 راوت، وهاجرت ~24 ملف عميل لـ `apiFetch` (شامل نداءات `chConfig.*Endpoint` الديناميكية اللي الـ hotfix لحقها)، وختمت هوية المُرسِل من التوكن في `send`/`send-sales`/`heartbeat`، + rate-limit 30/دقيقة على الإرسال.
- **Phase 1:** مستمع الرسائل بقى `limitToLast(40)` + زر «تحميل رسائل أقدم» + reset لكل محادثة + الحفاظ على scroll، و`useMemo` لـ `groupedMessages`/`reactionsByMsgId`، وإصلاح كشف الرسالة الواردة الجديدة (بالـ id مش بالعدد).
- **Phase 4 (جزئي):** زر الرجوع على الموبايل-ويب بيرجّع لقائمة المحادثات بدل الخروج من الصفحة.

**قرار تنفيذي مهم:** Phase 2 (إعادة الكتابة الكاملة للمونوليث 3236 سطر) **لن تُنفَّذ كـ rewrite دفعة واحدة** — ده أخطر شيء على الـ 19 ميزة الشغّالة وأقلها وضوحًا للمستخدم. تُنفَّذ كـ **استخراج تدريجي** (كل قطعة مكوّن/هوك تُستخرج من الكود الشغّال مع تحقّق build) عشان نضمن صفر-فقدان. الأولوية للمكاسب المرئية للمستخدم (الموبايل + الوضوح) لأنها تخدم شكواك المباشرة («صعبة» + «الموبايل»).

---

## 0) الملخص التنفيذي

الواجهة الحالية شغّالة وفيها مزايا كتير (AI copilot، lead status، QC، جدولة، صوت، تمبليتات، reactions…)، لكن مركزة كلها في **مكوّن واحد ضخم `chat-panel.tsx` = 3236 سطر** + `conversation-list.tsx` = 651 سطر. ده سبب الإحساس بالـ «صعوبة + التقل». الـ container نفسه (`page.tsx`) نضيف ومرتب (504 سطر).

**أهم 4 حقائق متحقَّق منها:**

| المحور | الحقيقة (بالدليل) | الخطورة |
|---|---|---|
| **التقل/الأداء** | `chat-panel.tsx` مكوّن واحد ~3236 سطر و30+ `useState`؛ مستمع الرسائل **بلا أي limit** (`chat-panel.tsx:697-701`)؛ مستمعَا المحادثات بـ `limit(1000)`/`limit(2000)` (`page.tsx:154-364`)؛ **بدون virtualization** لا للقائمة ولا للرسائل. | 🔴 عالي |
| **الأمان** | **القواعد سليمة ومقفولة بالأدوار** (`firestore.rules`)، لكن **بعض راوتس الـ API بلا تحقق توكن**: `send` (مؤكد، `send/route.ts`) و`heartbeat` (مؤكد) وعلى الأرجح `broadcast`/`ai`/`conversations`/`task-trigger`. بينما `send-from-library` **بيتحقق صح** — فالمعيار موجود ومش مطبّق على الكل. + `sentBy` بيتاخد من الـ body (قابل للتزوير). | 🟠 متوسط-عالي |
| **التعقيد/الـ UX** | ~80 عنصر تفاعلي في الواجهة، أغلبها أيقونات بدون labels؛ توولبار فيه 13+ زر؛ شريط فلاتر فيه 18+ زر. | 🟠 عالي |
| **الموبايل** | أعمدة ثابتة العرض (`md:w-[340px] lg:w-[380px]`)؛ أهداف لمس `h-7/h-8` أصغر من 44px؛ الـ Copilot مخفي على الموبايل بدون بديل؛ زر الرجوع موصول للـ **native فقط** مش للموبايل-ويب. | 🟠 عالي |

**الاستراتيجية:** إعادة كتابة **مرحلية بنمط strangler** — نبني الواجهة الجديدة جنب القديمة خلف feature-flag، ننقل ميزة-ميزة، نتأكد، نقطع التحويل، ثم نحذف القديم. ده يحقق «إعادة كتابة كاملة» من غير ما نكسر أي ميزة من الـ 19 الشغّالة (مبدأ non-breaking — [[working-principles]]).

---

## 1) الوضع الحالي (خريطة دقيقة متحقَّق منها)

```
src/app/dashboard/whatsapp/page.tsx          504 سطر  ← container نضيف (listeners + توزيع props)
src/components/whatsapp/chat-panel.tsx       3236 سطر ← 🔴 المونوليث الفعلي (كل منطق المحادثة)
src/components/whatsapp/conversation-list.tsx 651 سطر  ← القائمة (فيها useMemo + useDeferredValue — كويس)
src/components/whatsapp/  (15 مكوّن مساعد: copilot-panel, client-info-panel, quick-replies,
   template-picker, new-conversation-dialog, transfer-dialog, register-sale-dialog,
   voice-recorder, internal-notes, list-message-builder, media-library, cta-url-button,
   emoji-picker-lazy, ...)  ← بعضها مُحمّل dynamic بالفعل (كويس)
firestore.rules                              681 سطر  ← role-based ومقفول (سليم)
لا يوجد src/middleware.ts • لا يوجد src/components/chat • لا يوجد route لـ media/[id]
```

**ملاحظة معمارية مهمة:** الـ `page.tsx` **مش هو المشكلة** — هو بالفعل container مفصول كويس. كل التقل والتعقيد في `chat-panel.tsx`. فإعادة الكتابة تستهدف بالأساس `chat-panel.tsx` + `conversation-list.tsx`، وتسيب الـ container كما هو (أو تبسّطه).

---

## 2) النتائج بالأدلة (مُصحّحة ومتحقَّق منها)

### أ) الأداء/التقل — 🔴 عالي

| # | النتيجة | الدليل |
|---|---|---|
| P1 | مستمع الرسائل **بدون `limit`** — يحمّل كل رسائل المحادثة دفعة واحدة في الذاكرة وفي الـ DOM. | `chat-panel.tsx:697-701` |
| P2 | مستمعا المحادثات (cveeez + sales) كلٌّ بـ `limit(1000)` (أو 2000 مع month filter) — صفّان مستمرّان كبيران. | `page.tsx:173,283` |
| P3 | `chat-panel.tsx` مكوّن واحد ~3236 سطر و**~30+ `useState`** — أي تغيير حالة يعيد رسم الشجرة كلها. | `chat-panel.tsx` |
| P4 | **بدون virtualization** — القائمة (حتى 1000+ صف) والرسائل تُرسَم كلها كـ DOM فعلي. | `conversation-list.tsx`, `chat-panel.tsx` |
| P5 | `groupedMessages` (تجميع الرسائل بالتاريخ) يُعاد حسابه **في كل render بدون `useMemo`**. | `chat-panel.tsx:~1628` |
| P6 | بحث/فلترة المحادثات: `conversation-list` بيستخدم `useMemo`+`useDeferredValue` (✅ كويس)، لكن لسه بيرسم كل النتائج بعد الفلترة (لا virtualization). | `conversation-list.tsx` |
| P7 | إيجابي: مكوّنات ثقيلة (CopilotPanel, ClientInfoPanel, …) مُحمّلة `dynamic()` بالفعل. نحافظ على ده. | `chat-panel.tsx` imports |

### ب) الأمان — 🟠 متوسط-عالي (مش حرج زي ما بدا أول مرة)

| # | النتيجة | الدليل |
|---|---|---|
| S1 | **عدم اتساق المصادقة على الـ API**: `send/route.ts` **لا يتحقق من توكن** (يعتمد على `to/type/sentBy` من الـ body فقط)، و`heartbeat` بيستقبل `userId` بدون auth. بينما `send-from-library/route.ts` **بيتحقق من Firebase ID token + الدور** — فالمعيار موجود ومش متطبّق على الكل. | `send/route.ts:17-37`, `page.tsx:72-77`, مقابل `send-from-library` |
| S2 | **هوية المُرسِل قابلة للتزوير**: `sentBy` بيتاخد من الـ body ويتسجّل في Firestore كما هو → سجل «مين بعت» غير موثوق. | `send/route.ts:20,141` |
| S3 | **لا يوجد rate limiting** على الإرسال/الـ broadcast → عرضة لإساءة استخدام تؤدي لحظر رقم الواتساب أو تكلفة AI زائدة. (موجود `src/lib/rate-limiter.ts` غير مستخدم هنا). | راوتس send/broadcast |
| S4 | **لا يوجد middleware** على الإطلاق → لا طبقة حماية على الحافة (defense-in-depth). الحماية الحالية تعتمد على `firestore.rules` (سليمة) + auth داخل بعض الراوتس فقط. | لا `src/middleware.ts` |
| S5 | رسائل الخطأ بترجع `error.message` للعميل (قد تسرّب تفاصيل داخلية). | `send/route.ts:156-162` |
| S6 | (خارج نطاق واجهة الإرسال لكن يستحق الذكر) قواعد متساهلة على مجموعات أخرى: `taskComments` و`timeEntries` قراءة لأي مستخدم مصادق، و`notifications` create لأي مستخدم. | `firestore.rules:154,223,139` |

> **ملاحظة موثّقة:** خلاف ما ظهر في فحص أولي، **`firestore.rules` ليست مفتوحة** (`allow read,write:if true` غير موجود)، و**`.env` غير مرفوع على git** (مُستثنى في `.gitignore`، المرفوع هو `.env.example` فقط). فلا يوجد «تسريب أسرار في الريبو» ولا «قاعدة بيانات مكشوفة». الأسرار الحيّة موجودة محليًا فقط (طبيعي) — لكن يُفضّل تدويرها دوريًا.

### ج) التعقيد/الـ UX — 🟠 عالي

| # | النتيجة | الدليل |
|---|---|---|
| U1 | ~80 عنصر تفاعلي. توولبار المحادثة فيه 13+ زر (AI toggle, extract, suggest, summarize, client info, notes, transfer, register sale, transfer-from-AI, tags, status, delete, search). | `chat-panel.tsx:~2085-2271` |
| U2 | شريط فلاتر القائمة فيه 18+ زر (9 حالات + 9 تصنيفات/تاجات) + month + my-convs + moderator + unread. حِمل بصري عالٍ. | `conversation-list.tsx` |
| U3 | أغلب الأزرار أيقونات بـ `title` فقط (مش ظاهرة، ومش مقروءة لقارئ الشاشة). | `chat-panel.tsx` toolbar |
| U4 | منطق التاجات مكرّر (popover في `conversation-list` ونسخة شبه مطابقة في `chat-panel`). | `conversation-list.tsx` + `chat-panel.tsx` |
| U5 | تأكيد حذف المحادثة بـ `confirm()` المتصفح (غير متسق مع باقي الواجهة). | `chat-panel.tsx:~1310` |

### د) الموبايل/الريسبونسيف — 🟠 عالي (أولوية حسب قرارك)

| # | النتيجة | الدليل |
|---|---|---|
| R1 | أعمدة ثابتة العرض (`md:w-[340px] lg:w-[380px]`) → على ~1024px ينضغط العمود الأوسط. | `page.tsx:460` |
| R2 | أهداف لمس صغيرة (`h-7 w-7`/`h-8 w-8`) أصغر من 44px الموصى بها. | `chat-panel.tsx` header |
| R3 | لوحة Co-Pilot مخفية على الموبايل (`hidden md:block`) **بدون بديل** (لا Sheet) → الموظف على الموبايل بلا copilot. | `chat-panel.tsx:~2297` |
| R4 | زر الرجوع موصول لزر الأندرويد الـ **native فقط** (`page.tsx:107-119`)؛ على الموبايل-ويب زر back بيخرج من الصفحة بدل الرجوع للقائمة. | `page.tsx` |
| R5 | كشف الموبايل: التبديل عبر `mobileShowChat` state + Tailwind `hidden md:flex` (مقبول)، لكن هوك `useIsMobile` (matchMedia) يبدأ `undefined` → لو استُخدم بدون mounted guard فيه خطر hydration flash. | `page.tsx`, `src/hooks/use-mobile.tsx` |
| R6 | RTL: الكود يستخدم `border-e`/منطقية في أماكن (✅)، لكن في الإعادة لازم نلتزم بـ `ms-/me-/start-/end-` بالكامل. | متفرق |

---

## 3) القرار المعماري (الأفضل لا الأسهل) — إعادة كتابة مرحلية بنمط Strangler

**القرار:** نعيد كتابة الواجهة بالكامل، لكن **مرحليًا** — نبني الجديد جنب القديم، خلف feature-flag، وننقل ميزة-ميزة.

- ❌ السهل/الخطر: rewrite دفعة واحدة (big-bang) ونستبدل الملف القديم. الخطر: فقدان أو كسر واحدة من الـ 19 ميزة الشغّالة (copilot, QC, scheduling, voice, reactions…).
- ✅ الأفضل: **strangler pattern** — كل ميزة تتبني في المعمارية الجديدة، تتفعّل تدريجيًا، تتأكد، وبعدها نشيل القديم. غير كاسر + قابل للإيقاف عند أي حد.

### المعمارية الجديدة المستهدفة (3 طبقات)

1. **طبقة البيانات (hooks + lib):**
   - `useConversations()` ← pagination + virtualization-friendly (يلفّ مستمعات `page.tsx` الحالية).
   - `useMessages(conversationId)` ← `limitToLast(N)` + «تحميل أقدم».
   - `useConversationActions()` ← كل الكتابات (إرسال، تاجات، حالة، lead) تمرّ من هنا (تنادي `src/lib/whatsapp/*` و API)، **لا Firestore مباشر في الـ UI**.
   - wrapper `apiFetch()` موحّد يرفق `getIdToken()` تلقائيًا لكل نداء API.

2. **مكوّنات عرض صغيرة memoized:**
   `ConversationListPane`, `ConversationRow`, `ChatHeader`, `MessageList` (virtualized), `MessageBubble`, `Composer`, `ComposerToolbar`, `CopilotPanel` (موجود)، `ProfileSheet`, `FiltersBar`. كل واحد `React.memo` ومسؤولية واحدة.

3. **container نحيف:** ينسّق الهوكس والمكوّنات (نعيد استخدام `page.tsx` الحالي تقريبًا كما هو).

### مبادئ التصميم للإعادة (mobile-first)

- **Mobile-first**: التصميم يبدأ من 360px لفوق؛ التخطيط CSS grid/flex + `md:`/`lg:`، بدون أعمدة ثابتة العرض.
- **Progressive disclosure**: 4-5 إجراءات أساسية ظاهرة؛ الباقي في overflow menu واحد.
- **مصدر موبايل واحد**: `useIsMobile` + mounted guard (يقضي على الـ hydration flash).
- **virtualization إلزامي** للقائمتين (`@tanstack/react-virtual`).
- **a11y by default**: كل زر أيقونة له `aria-label`؛ أهداف لمس ≥ 44px؛ `aria-live` للرسائل الواردة.

---

## 4) جرد الميزات (عقد «صفر فقدان» أثناء إعادة الكتابة)

أي ميزة من دول لازم تتنقل للواجهة الجديدة بنفس السلوك (مرجع للتأكيد قبل حذف القديم):

**القائمة (`conversation-list`):** بحث، فلاتر (حالة/تصنيف/unread/my-convs/moderator/month)، channel filter، محادثة جديدة، رد سريع من القائمة، صفوف بـ badges (avatar, unread, assigned, AI-paused, payment, tags, classification).

**المحادثة (`chat-panel`):** عرض رسائل (نص/صورة/فيديو/صوت/مستند/reactions/reply quotes/lightbox)؛ composer (نص، emoji، رفع ملف، تسجيل صوت، تمبليتات، ردود سريعة، list-message builder، CTA URL، reply-to)؛ AI suggestion bar (use/send/dismiss)؛ AI extract client info؛ AI summarize؛ Co-Pilot panel؛ lead status/stage + mark lost (reason)؛ AI pause toggle؛ tags؛ conversation status؛ delete؛ transfer + transfer-from-AI؛ register sale؛ client info panel؛ internal notes؛ بحث داخل الرسائل (prev/next)؛ star messages؛ schedule message؛ conversation QC؛ translations؛ link task؛ mistake-guard banner؛ window-expired handling.

**الـ container (`page.tsx`):** مستمعا القناتين + merge/sort، فلترة بالدور، heartbeat، native push، toggle موبايل، android back، روابط إعدادات الأدمن.

---

## 5) خطة التنفيذ على مراحل

> كل مرحلة: الهدف → خطوات → معيار القبول → مخاطرة/تراجع. بعد كل مرحلة: `npx tsc --noEmit` ثم commit/push.

### Phase 0 — تحصين الأمان (سريع، ~1-2 يوم) 🟠
مستقل عن إعادة الكتابة ويتنفّذ أولًا.
1. helper `verifyIdToken(request)` (موجود نمطه في `send-from-library`) يُطبّق على: `send`, `send-sales`, `broadcast`, `ai`, `conversations` (PATCH), `task-trigger`, `heartbeat`, `upload-send`.
2. wrapper `apiFetch()` في العميل يرفق `Authorization: Bearer <idToken>` تلقائيًا.
3. هوية المُرسِل من التوكن المُتحقَّق (تجاهل `sentBy` من الـ body) في `send`.
4. rate limiting على send/broadcast (استخدم `src/lib/rate-limiter.ts` الموجود).
5. تنظيف رسائل الخطأ (عدم إرجاع `error.message` الخام).
6. (اختياري defense-in-depth) إضافة `middleware.ts` يتحقق من جلسة على `/dashboard` و`/api/whatsapp`.

**القبول:** نداء `send`/`heartbeat` بدون توكن صالح → 401. لا تغيير على سلوك الموظف المسجّل.
**التراجع:** منخفض-متوسط؛ كل راوت لوحده، اختبار يدوي بعد كل واحد.

### Phase 1 — أساس البيانات والأداء (~3-5 أيام) 🔴
1. `limitToLast(40)` لمستمع الرسائل + `loadOlderMessages()` (السحب لأعلى).
2. `useMemo` لـ `groupedMessages`.
3. استخراج طبقة الهوكس (`useConversations`, `useMessages`, `useConversationActions`) من المنطق الحالي (بدون تغيير UI بعد).
4. (تحضير) تركيب `@tanstack/react-virtual`.

**القبول:** فتح محادثة 1000+ رسالة بدون تجميد؛ قراءات Firestore لكل فتح محادثة تنخفض بوضوح.

### Phase 2 — إعادة بناء القائمة (`ConversationListPane`) (~3-4 أيام) 🟠
1. مكوّن جديد virtualized، mobile-first، خلف flag `NEW_WA_LIST`.
2. `FiltersBar` منظّم (أساسي ظاهر + overflow).
3. `ConversationRow` memoized بـ aria-labels وأهداف لمس ≥ 44px.
4. تفعيل الـ flag، مقارنة سلوكية مع القديم، ثم حذف القديم.

**القبول:** ≤ ~50 صف في الـ DOM مهما كان العدد؛ صفر overflow أفقي على 360px.

### Phase 3 — إعادة بناء المحادثة (`MessageList` + `MessageBubble` + `Composer`) (~6-9 أيام) 🔴
أكبر مرحلة — تُقسّم لدفعات صغيرة، كل دفعة تنقل مجموعة ميزات من جرد القسم 4، خلف flag `NEW_WA_THREAD`:
1. عرض الرسائل virtualized (كل أنواع الميديا + reactions + reply quotes).
2. الـ Composer (نص/emoji/ملف/صوت/تمبليت/ردود/CTA/reply-to).
3. أسطح الـ AI موحّدة (suggestion + extract + summarize + copilot) في لوحة بهرمية واضحة، مع **Sheet للموبايل**.
4. الإجراءات (lead/tags/status/transfer/sale/QC/schedule/delete بـ Dialog متّسق بدل `confirm()`).
5. تفعيل الـ flag، تأكيد كل ميزة من الجرد، ثم حذف `chat-panel.tsx` القديم.

**القبول:** كل ميزة في جرد القسم 4 موجودة وتشتغل؛ `chat-panel.tsx` القديم محذوف؛ `tsc` نظيف.
**التراجع:** عالي (أكبر مرحلة) → دفعات صغيرة + flag يسمح بالرجوع للقديم فورًا.

### Phase 4 — تلميع الموبايل والـ a11y (~2-3 أيام) 🟠
1. مصدر موبايل واحد (`useIsMobile` + mounted guard).
2. توصيل زر الرجوع للموبايل-ويب (history) مش الـ native بس.
3. RTL كامل بالكلاسات المنطقية.
4. `aria-label` لكل أيقونة + `aria-live` للوارد + إدارة focus + Esc/Enter.

**القبول:** اختبار 360/768/1024/1440px بدون overflow ولا وميض؛ Lighthouse a11y ≥ 90.

### Phase 5 — تنظيف ونقل المعرفة (~نصف يوم) 🟡
1. حذف أي كود/flags مؤقتة بعد اكتمال التحويل.
2. تحديث `firestore.rules` (اختياري) لتضييق `taskComments`/`timeEntries`/`notifications` لو رغبت.
3. تحديث ملف الذاكرة `whatsapp-dashboard-revamp`.

---

## 6) مقاييس النجاح (قبل/بعد)

- **الأداء:** عُقد DOM في القائمة ثابتة (~50) مهما كان العدد؛ فتح محادثة طويلة < 300ms؛ قراءات Firestore/جلسة ↓.
- **الصيانة:** `chat-panel.tsx` (3236 سطر) → عدة مكوّنات، أكبرها < 400 سطر؛ ≥ 10 مكوّنات memoized.
- **الأمان:** كل راوتس الإرسال تتحقق من التوكن (هدف 100%)؛ هوية المُرسِل من السيرفر.
- **UX:** تحكمات الهيدر الظاهرة ≤ 5؛ كل أيقونة لها aria-label.
- **الموبايل:** صفر overflow/hydration warning على 360/768/1024/1440px؛ copilot متاح على الموبايل.
- **عقد صفر-فقدان:** كل ميزة في جرد القسم 4 موجودة بعد التحويل.

---

## 7) الصلاحيات — مؤكَّد (لا يحتاج عمل)

اخترت: **أي موظف مسجّل دخول يشوف كل المحادثات**. ده **بالظبط** اللي بتعمله `firestore.rules` حاليًا (`whatsapp_conversations` و`whatsapp_messages`: قراءة/كتابة لـ admin/moderator/team_leader، حذف للأدمن فقط). فمفيش تغيير مطلوب على القواعد. التحسين الأمني الحقيقي هو **مصادقة الـ API** (Phase 0) + ختم هوية المُرسِل من السيرفر — مش القواعد.

(لو حبيت لاحقًا تشدّد لـ «كل موظف يشوف محادثاته فقط»، حقل `assignedModerator` موجود بالفعل وممكن نبني عليه — لكنه مؤجّل حسب قرارك الحالي.)

---

## 8) تصحيحات على فحص أولي (شفافية)

ادعاءات ظهرت في فحص أولي و**استُبعدت بعد التحقق المباشر** — مذكورة هنا عشان متتكررش:

- ❌ «`firestore.rules` مفتوحة `if true`» — **غير صحيح**؛ القواعد role-based مقفولة (681 سطر).
- ❌ «`middleware.ts` no-op» — **غير صحيح**؛ لا يوجد ملف middleware أصلًا.
- ❌ «أسرار مسرّبة في الريبو / احذفها من git history» — **غير صحيح**؛ `.env` مُستثنى في `.gitignore` والمرفوع `.env.example` فقط.
- ❌ «بروكسي ميديا فيه SSRF (`media/[id]/route.ts`)» — **غير صحيح**؛ الراوت ده مش موجود.
- ❌ «المونوليث هو `page.tsx` (3473 سطر)» — **غير دقيق**؛ `page.tsx` = 504 سطر container نضيف، والمونوليث الحقيقي `chat-panel.tsx` = 3236 سطر.
- ❌ «كود ميت `components/chat` + typo `deleteoc` + `showProfile` مكرّرة» — **غير صحيح**؛ ناتجة عن قراءات متداخلة خاطئة.

---

## 9) أسئلة مفتوحة (اختيارية — مش مانعة للبدء)

1. **feature-flags**: تفضّل آلية إيه للتبديل بين القديم/الجديد؟ (env var بسيط `NEXT_PUBLIC_NEW_WA_UI`، ولا flag لكل موظف للتجربة التدريجية؟)
2. **نطاق إعادة الكتابة**: نشمل قناة المبيعات (`whatsapp-sales`/`chat-panel` نفسه بيخدم القناتين) في نفس الإعادة، ولا cveeez بس الأول؟
3. **الأداء أولًا؟** تحب نبدأ بـ Phase 1 (الأداء — يحسّن التقل فورًا للكل) قبل إعادة البناء الكاملة، ولا نمشي بالترتيب؟
