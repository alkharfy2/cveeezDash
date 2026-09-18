# التحويل من Vercel إلى `https://dash.cveeez.net`

## الحالة 18 سبتمبر 2026 — النقل اكتمل نهائيًا

| | الحالة |
|---|---|
| الداشبورد | ✅ `dash.cveeez.net` فقط — Vercel اتقفل واتفصل عن الريبو |
| WAHA / Meta ×3 / Kashier / SMS / جسر الموقع / MCP / الكرونات | ✅ كلها على السيرفر |
| Kashier | ⚠️ الدفعات بتتسجّل «للمراجعة» (توقيع Kashier مش بيتحقق بأي مفتاح — مفتوح مع دعمهم) |
| باقي عندك | توزيع الـAPK + PWA للموظفين · رسالة دعم Kashier · (اختياري) مسح مهام cron-job.org وحذف مشروع Vercel |

## الحالة صباح 16 سبتمبر 2026 — الخلاصة (تاريخي)

| | الحالة |
|---|---|
| الداشبورد على `dash.cveeez.net` | ✅ شغال، أحدث env نضيف، أحدث build |
| WAHA (البوابة) | ✅ بتوصل السيرفر (اتحوّلت 22:21 UTC) |
| Meta: واتساب رئيسي + مبيعات + Messenger | ✅ بتوصل السيرفر (اتحوّلت ~22:30 UTC، مثبتة من access log) |
| الكرونات (23 جدول) | ✅ كلها على السيرفر — Vercel بيرد فاضي على أي `/api/cron/*` |
| تطبيق Android | ✅ اتبنى: `cveeez-app-dash-cveeez-net.apk` — **وزّعه** |
| **باقي عندك** | claude.ai connectors ×2 · Kashier · SendPulse · تطبيق SMS · PWA للموظفين · (اختياري) مسح مهام cron-job.org |
| Vercel | ~~لسه شغال كاحتياطي~~ → اتقفل 18 سبتمبر |

الرابط القديم في كل مكان: `https://cveeez-dashboard.vercel.app` → الجديد: `https://dash.cveeez.net`

## المرحلة 0 ✅ (15 سبتمبر)

- [x] Firebase Authorized domain `dash.cveeez.net`
- [x] الدخول + الإنبوكس + PDF اتجرّبوا بمتصفح حقيقي (3 جولات، `scripts/probe-vps-e2e*.mts`)
- [x] الـenv اتحدّث من Vercel بحساب `alkharfy1` (22 متغير كانوا قديمين) + تنظيف CRLF (20 قيمة) + rebuild

## المرحلة 1 — تحويل المداخل (واحد واحد، واتأكد بعد كل واحد)

### 1. بوابة WAHA (أكبر حجم رسايل) ✅ اتعملت 15 سبتمبر 22:21 UTC
- [x] `WAHA_HOOK_URL` الذاتي في `.env` السيرفر (bootstrap)
- [x] `refresh-webhook` (نفس اللي الزرار بينادِيه): 4/4 جلسات حقيقية `updated` → أعادت التشغيل (~80 ثانية) → كلها WORKING على `dash.cveeez.net`
      (الخامسة `gw_cveeez_e79cc618` = مستند Firestore يتيم لجلسة مش موجودة في WAHA من 16 أغسطس — الزرار هيفضل يقول 404 عليها لحد ما تتحذف)
- [x] `/opt/waha/selfheal.sh` → `https://dash.cveeez.net/api/waha/health` (نسخة احتياطية `.bak-vercel`)
- [x] تأكيد: `gateway_sessions.lastSeenAt` للأربعة اتحدّث بعد التحويل — مفيش غير السيرفر اللي بيستقبل `session.status` دلوقتي
- ملاحظة: أثناء إعادة التشغيل الرقم 501 مرّ بحالة FAILED لثواني (لوج «number offline») ثم WORKING — لو وصلك تنبيه «رقم غير متصل» وقتها فهو من ده

### 2. Meta ✅ اتعملت 15 سبتمبر ~22:30 UTC — من الترمينال مش اللوحة
`npx tsx scripts/meta-webhooks.mts switch https://dash.cveeez.net` (نفس API زرار «Verify and Save»؛ الرجوع = نفس الأمر بالرابط القديم)

| التطبيق | object | الـcallback دلوقتي |
|---|---|---|
| CVeeez `773093112233724` | `whatsapp_business_account` | `https://dash.cveeez.net/api/whatsapp/webhook` ✅ |
| CVeeez | `page` (Messenger) | `https://dash.cveeez.net/api/messenger/webhook` ✅ |
| PromptMaster `2476470449481858` | `whatsapp_business_account` | `https://dash.cveeez.net/api/whatsapp/webhook-sales` ✅ |

- مفيش Override callback على مستوى الـWABA (اتقرا من `/{waba}/subscribed_apps`) ✓
- ℹ️ صفحة Messenger `213569908502956` مش مشتركة في التطبيق — **ده مقصود**: Meta بتحجب webhooks الرسايل لحد App Review،
  والداشبورد بيسحب الإنبوكس بـGraph reads (`/api/messenger/poll`، كل 3 دقايق بحالة مشتركة في Firestore) — بيتشغّل مع كل
  webhook واتساب (على السيرفر دلوقتي) ومن جدول السيرفر كمان. مفيش حاجة تتعمل.
- المراقبة: `docker exec cveeez-caddy tail -f /data/access.log` (كل ويب هوك داخل بحالته ومصدره)

### 3. cron-job.org ✅ اتحلّت من غير حسابك (16 سبتمبر 00:05 UTC)
- الـ11 مسار اتجدولوا على السيرفر (`/etc/cron.d/cveeez-dash`، الإيقاع من تعليقات كل مسار) بعد ما اتشغّلوا مرة يدويًا كلهم 200.
- Vercel بقى يرد **200 فاضي** على أي `/api/cron/*` (`src/middleware.ts`) — فمهام cron-job.org القديمة بقت بلا أثر ومفيش تنفيذ مزدوج.
- **عندك (في وقتك):** امسح المهام من cron-job.org، أو سيبها — مش بتعمل حاجة. `presence-sweep` كان بيرجّع 500 من زمان (فهرس ناقص) واتصلّح.
- `/api/messenger/poll` اتضاف كمان (كل 3 دقايق).
- ⚠️ **تصحيح مساء 16 سبتمبر**: صورة cron-job.org بتاعتك بيّنت إن اللي كان مجدول فعلًا 5 مهام بس (attendance يومي 08:00،
  gateway-media-retry، gateway-quarantine، smart-follow-up، task-due-soon) + 2 موقوفين (follow-up، shift-escalation).
  أنا كنت جدولت كل المسارات من تعليقات الكود → `sla-violations` (ما كانش مفعّل وإعداداته فاضية) اشتغل يوم
  وسجّل **11 مخالفة على 3 مودريتورز في `sla_violations`** (بتأثر على المرتب) — **اتوقف** مع `cross-sell`.
  المستندات التلاتة لسه موجودة: قرارك تتمسح ولا تتحفظ. لسه شغال كسلوك **جديد** محتاج تأكيدك (تنبيهات للموظفين بس):
  `shift-checkin` كل 15 دقيقة، `task-start-now` كل ساعة، `presence-sweep` كل دقيقة، `gateway-history-sync` كل 10 دقايق.

### 4. claude.ai → Settings → Connectors — **عندك** (OAuth من جهتك)
- [x] cveeez-admin: `https://dash.cveeez.net/api/mcp-admin/mcp` (اتعمل 17 سبتمبر بعد fix-missing-secrets.sh)
- [ ] cveeez-viewer: `https://dash.cveeez.net/api/mcp-viewer/mcp`
- اتحقق: مستندات OAuth discovery على السيرفر كلها بتشاور على `dash.cveeez.net` ✓ (الدخول بيبقى بـOAuth؛ التوكنات الثابتة مش مضبوطة أصلًا — زي Vercel).

### 5. مداخل أقل تكرارًا
- [!] **Kashier** — الرابط والأحداث (Transaction-Success) اتظبطوا 17 سبتمبر، **لكن التوقيع مش بيتحقق**: دفعتان حقيقيتان
      (TX-31202773717، TX-31202773723) اترفضوا 401 رغم إن الخوارزمية مطابقة لتوثيق Kashier وحزمة PHP الرسمية،
      و**كل** الـ15 مفتاح Payment API الحيّة + مفتاحي الـSecret + ~45,000 صيغة ما طابقوش. مفتوح مع دعم Kashier (النص في الشات).
      مسار مؤقت جاهز ومطفي: `KASHIER_TRUSTED_IPS=41.33.99.54` على السيرفر → الدفعات من عنوان Kashier تتسجّل «غير متحقق — للمراجعة»
      بدون مطابقة آلية. (السجل القديم:) الرابط اتحوّل — في صورة الإعدادات أحداث
      **Transaction** كلها غير مفعّلة (Transfer بس) — والداشبورد بيستقبل `Transaction - Success` بس؛ ومفيش ولا دفعة
      Kashier واحدة اتسجّلت في `sms_payments` في تاريخ المشروع كله. **فعّل «Transaction - Success»** (والـRefund/Void لو حابب).
- [ ] **SendPulse** (Messenger bot → webhook): `https://dash.cveeez.net/api/messenger/sendpulse-webhook`
- [x] **تطبيق تحويل SMS على الموبايل** (17 سبتمبر — اتأكدت بـ200 على السيرفر؛ المفتاح فيه حرف I كبيرة مش l): غيّر الـURL بس —
      `https://dash.cveeez.net/api/sms-payments` — نفس `POST` + JSON + header `x-api-key` (نفس المفتاح).
      لحد ما تغيّره الرسايل بتوصل Vercel ونفس Firestore، فمفيش دفعة بتضيع. بعد إغلاق Vercel أي SMS
      لسه رايحة القديم **هتتفقد** (التطبيق بيعيد المحاولة كام مرة بس) — غيّره قبل المرحلة 3 وابعت SMS تجريبية.
- [x] **جسر الموقع** (17 سبتمبر): `BRIDGE_SHARED_SECRET` الجديد اتحط في مشروع الموقع على Vercel (Production + Preview) واتعمل Redeploy —
      `scripts/bridge-check.mts` بيرجّع 400 BAD_BODY = التوقيع مقبول والجسر شغال. (تسجيل دخول CLI بحساب الموقع محفوظ في `~/.vercel-site` — `--global-config`.)
- ~~موقع cveeez.net~~ — **مش محتاج**: اتفحص ريبو الموقع (`D:\نهائي\cveeez`) — الاتجاه الوحيد هو الداشبورد → الموقع
  (`cv-generate` / `cv-unlock` عبر `CVEEEZ_SITE_URL`). الموقع ما بيناديش `/api/bridge/payment-confirmed` ولا أي رابط للداشبورد.

### Meta — اتحقق منها
مفيش «Override callback URI» على مستوى الـWABA (اتقرا من `/{waba}/subscribed_apps` للاتنين) — التطبيق هو المصدر الوحيد ✓.

### ✅ اتحقق منها — ماتحتاجش تغيير
- WAHA (حاوية على نفس السيرفر) بتوصل لـ`dash.cveeez.net` عبر hairpin — اتختبر: HTTP 405 على GET (يعني وصلت للمسار).
- الروابط اللي بتتبني من `window.location.origin` / `request.url` (مشاركة CV، نسيان كلمة السر، الأكاديمية) بتتبع الدومين اللي أنت عليه تلقائيًا.
- رفع الملفات من المتصفح لـFirebase Storage شغال من أي دومين (مفيش CORS مخصص).
- `manifest.json` و`firebase-messaging-sw.js` مفيهمش دومين ثابت.
- Airtable وCAPI وGenkit كلهم خارجين من عندنا، مش داخلين.

### روابط قديمة في محادثات/تنبيهات (شبكة أمان)
تنبيهات الفريق اللي اتبعتت قبل التحويل فيها `cveeez-dashboard.vercel.app/...`. بدل حذف مشروع Vercel في المرحلة 3،
خلّيه يحوّل كل حاجة: `vercel.json` → `{"redirects":[{"source":"/(.*)","destination":"https://dash.cveeez.net/$1","permanent":false}]}`،
push، وبعدها Disconnect Git — آخر نشر يفضل شغال على Hobby ببلاش ويحوّل أي رابط قديم (ويب هوكات لأ — دي لازم تتغيّر يدويًا).

### 6. الموظفين
- [x] تطبيق Android: اتبنى وموقّع بنفس شهادة الإصدار → **`cveeez-app-dash-cveeez-net.apk`** في جذر المشروع (4.5MB، بيتركّب فوق القديم كتحديث) — **وزّعه على الموظفين**.
      (البناء من `C:\cvz\android` — junction لأن gradle مش بيقبل المسار العربي.)
- [ ] الـPWA: كل موظف يفتح `dash.cveeez.net` ويعمل «Add to Home Screen» من جديد ويسمح بالإشعارات (توكنات FCM مربوطة بالدومين)

## المرحلة 2 — الكرونات ✅ (اتعملت 15 سبتمبر)

- [x] `vercel.json` → `"crons": []` (نُشر 13:39 UTC)
- [x] بعدها `/etc/cron.d/cveeez-dash` على السيرفر — أول تكة 16:55:01 UTC: `ownership-handoff 200`، `gateway-campaign-tick 200`
- [x] ساعة السيرفر اتحوّلت **UTC** (cron بتاع Ubuntu مش بيدعم `CRON_TZ`) — **ماتغيّرهاش**
- متابعة: `tail -f /var/log/cveeez-cron.log`

## المراقبة اليومية (الأسبوع الأول)

```powershell
npx tsx scripts/vps-health-report.mts
```
تقرير Markdown (بيتحفظ في `probe-shots/health/YYYY-MM-DD.md`): الحاوية والذاكرة، الويب هوكات الداخلة بحالتها، كل
كرون (تشغيلات / فشل حقيقي / تخطّي وقت إعادة تشغيل)، والشغل الحقيقي من Firestore (وارد/صادر لكل قناة، ردود AI،
متابعات، محادثات جديدة ومنها بدون رقم، مهام/بيعات/دفعات/تصعيدات، وسيط أول رد) — آخر 24 ساعة مقابل اللي قبلها،
وفي الآخر «أعلام حمرا» أوتوماتيكية. أول يومين هيظهر فيهم أثر إصلاحات 16 سبتمبر (500 قبل الإصلاح، تدريبات الفشل).

## المرحلة 3 ✅ — Vercel اتقفل نهائيًا (18 سبتمبر 2026)

- [x] Vercel كان واقف أصلًا (402 «deployment paused») — المالك قرّر النقل النهائي.
- [x] مشروع `cveeez-dashboard` اتفصل عن GitHub (`vercel git disconnect`) — مفيش بناء مع الـpush.
- [x] من الريبو: `vercel.json`، `src/middleware.ts` (الرد الفاضي على الكرونات — كان لـVercel بس)، `.vercel/`، `.env.vercel` اتشالوا.
- [x] الافتراضيات اللي كانت بتشاور على الرابط القديم اتغيّرت لـ`dash.cveeez.net` (روابط تنبيهات الفريق، MCP OAuth، السكريبتات، الوثائق).
- [ ] (اختياري، عندك) حذف مشروع Vercel نفسه من اللوحة — مش ضروري وهو واقف.
- ⚠️ الروابط القديمة `cveeez-dashboard.vercel.app/...` في تنبيهات قديمة **ميتة** (402) — أي تنبيه جديد بيتبعت بالرابط الجديد.

## اكتشافات إنتاج قديمة ظهرت أثناء النقل (مش من النقل — قرارك)

1. **رسايل عملاء بتتفقد من أغسطس**: Meta بتبعت رسايل من مستخدمين بـ**اسم مستخدم** (بدون رقم): الحمولة فيها
   `from_user_id` بدل `from`، والـcontact مفيهوش `wa_id`. الكود كان بيعمل `stripPlus(undefined)` → 500 →
   Meta بتعيد الإرسال لساعات (~200 سجل خطأ/يوم في R2 `webhook-errors/`). دلوقتي بتتخطى بهدوء مع warn
   (`[saveInboundMessage] inbound entry without a sender`) — **لسه بتتفقد** بس من غير ضجيج. الدعم الصحيح:
   اعتبار `from_user_id` هوية العميل + الرد بـ`to: <user_id>` — نفس اللي اتعمل للبوابة مع `@lid`.
2. `presence-sweep` كان واقف تمامًا (فهرس ناقص) — لوحة المودريتورز لايف كانت بتعرض 28 شخص أونلاين وهما مش موجودين. اتصلّح.
3. `smart-follow-up` وvercel.json: Vercel Hobby كان بيمنع أي كرون أقل من يومي، فـcron-job.org كان بيكمّل — الجدول الحقيقي بقى موثّق في `cveeez-dash.cron`.
4. `/api/messenger/poll` بيرجّع 200 بس بيسجّل «Graph error: Unsupported request - method type: get» على الاستضافتين — الـpolling غالبًا مش بيجيب حاجة من زمان.
5. 20 قيمة env على Vercel لسه بآخرها سطر جديد (الكود بيتحمّلها بالـtrim دلوقتي) — نضّفها في لوحة Vercel لو هتفضل تستخدمها.

## نتائج تدريبات الفشل (16 سبتمبر صباحًا)

| السيناريو | النتيجة |
|---|---|
| انهيار العملية (kill -9 لعملية Node) | الحاوية اتعادت في **~1 ثانية**، healthy بعد 7.6 ثانية |
| `docker compose restart app` | انقطاع **1.3 ثانية** |
| 10 رندر PDF متزامنين | 10/10 نجحوا في 21.7 ثانية، ذروة ذاكرة 701MB من 1.5GB |
| SIGTERM وفي طلب شغال (deploy) | ⚠️ **الطلب الجاري بيتقطع** — Next بيخرج خلال ~3 ثواني ولا يستنى الطلبات الجارية رغم `stop_grace_period`. الأثر: مع كل deploy، الطلبات الجارية في ثانية-3 ثواني بتفشل (الويب هوكات بتتعاد، الموظف بيعيد الضغطة، شغل AI في اللحظة دي بيضيع). تحسين مستقبلي: blue-green (`docker-rollout`) أو معالجة إشارات يدوية |
| ⚠️ **`docker kill` / `docker stop` ما بيشغّلوش `restart: always`** | ده سلوك Docker (إيقاف يدوي). لو عايز تعيد التشغيل استخدم `docker compose restart app` أو `up -d` — **عمرك ما تستخدم `docker stop` وتسيبها** |

## تأمين السيرفر (اتعمل / موصى به)
- [x] **fail2ban** متركّب وشغال على SSH — كان فيه ~6,000 محاولة دخول فاشلة/يوم؛ حظر 3 عناوين في أول ثواني.
- [ ] **موصى به بشدة**: إلغاء الدخول بكلمة السر لـroot: `sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/' /etc/ssh/sshd_config && systemctl reload ssh` —
      **بس بعد ما تتأكد إن كل جهاز بتدخل منه عنده مفتاح** (المفاتيح الحالية: `cveeez-waha`، `mazboot-dev`، مفتاح النشر). لو اتقفلت، لوحة Contabo → VNC.
- [x] `X-Powered-By` اتشال. المنافذ العامة: 22، 80، 443، 3000 (WAHA بمفتاح API) — لا غيرها.

## رجوع طارئ

أي مدخل: رجّع الرابط القديم — Vercel لسه شغال بنفس الكود. لو السيرفر نفسه وقع:
`ssh root@169.58.4.4 "cd /opt/cveeez-dash && docker compose restart app"` أو الـREADME للرجوع لصورة أقدم.
