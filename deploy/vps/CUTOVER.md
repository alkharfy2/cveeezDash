# التحويل من Vercel إلى `https://dash.cveeez.net`

الداشبورد شغال على الاتنين دلوقتي ونفس Firestore، فكل خطوة هنا مستقلة وقابلة للرجوع
(رجّع الرابط القديم وخلاص). الترتيب مقصود: الأقل خطورة الأول.

الرابط القديم في كل مكان: `https://cveeez-dashboard.vercel.app` → الجديد: `https://dash.cveeez.net`

## المرحلة 0 — قبل أي تحويل

- [ ] **Firebase Console → Authentication → Settings → Authorized domains → Add `dash.cveeez.net`**
      (من غيرها تسجيل الدخول على الدومين الجديد مرفوض)
- [ ] سجّل دخول على `https://dash.cveeez.net` وافتح: الإنبوكس، مهمة، توليد PDF من مهمة CV
- [ ] تحديث متغيرات البيئة لأحدث نسخة (النسخة الحالية على السيرفر من 23 أغسطس):
      ```powershell
      vercel logout; vercel login          # بالحساب صاحب مشروع cveeez-dashboard (مش alkharfykhalifa2-2200)
      vercel env pull .env.production.local --environment=production --yes
      .\deploy\vps\bootstrap-secrets.ps1 -DeployKey "$env:USERPROFILE\.ssh\cveeez_deploy"
      ssh -i ~/.ssh/mazboot_waha root@169.58.4.4 "cd /opt/cveeez-dash && docker compose up -d app"
      ```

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

### 4. claude.ai → Settings → Connectors — **عندك** (OAuth من جهتك)
- [ ] cveeez-admin: `https://dash.cveeez.net/api/mcp-admin/mcp`
- [ ] cveeez-viewer: `https://dash.cveeez.net/api/mcp-viewer/mcp`
- اتحقق: مستندات OAuth discovery على السيرفر كلها بتشاور على `dash.cveeez.net` ✓ (الدخول بيبقى بـOAuth؛ التوكنات الثابتة مش مضبوطة أصلًا — زي Vercel).

### 5. مداخل أقل تكرارًا
- [ ] **Kashier** (لوحة التاجر → Webhook URL): `https://dash.cveeez.net/api/kashier/webhook`
- [ ] **SendPulse** (Messenger bot → webhook): `https://dash.cveeez.net/api/messenger/sendpulse-webhook`
- [ ] **تطبيق تحويل SMS على الموبايل** (SMS Forwarder): غيّر الـURL بس —
      `https://dash.cveeez.net/api/sms-payments` — نفس `POST` + JSON + header `x-api-key` (نفس المفتاح).
      لحد ما تغيّره الرسايل بتوصل Vercel ونفس Firestore، فمفيش دفعة بتضيع. بعد إغلاق Vercel أي SMS
      لسه رايحة القديم **هتتفقد** (التطبيق بيعيد المحاولة كام مرة بس) — غيّره قبل المرحلة 3 وابعت SMS تجريبية.
- ~~موقع cveeez.net~~ — **مش محتاج**: اتفحص ريبو الموقع (`D:\نهائي\cveeez`) — الاتجاه الوحيد هو الداشبورد → الموقع
  (`cv-generate` / `cv-unlock` عبر `CVEEEZ_SITE_URL`). الموقع ما بيناديش `/api/bridge/payment-confirmed` ولا أي رابط للداشبورد.

### Meta — تنبيه مهم
الـCallback URL ممكن يكون متسجّل في **مكانين**: App Dashboard → Webhooks (لكل object: `whatsapp_business_account` و`page`)،
**و** كمان Business Manager → WhatsApp Accounts → الحساب → Configuration → «Override callback URI» لكل WABA/رقم.
لو في override، تغيير التطبيق لوحده ما بيأثرش. اتأكد من الاتنين.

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

## المرحلة 3 — بعد أسبوع هادي

- [ ] Vercel → مشروع `cveeez-dashboard` → Settings → Git → **Disconnect** (عشان يبطّل يبني مع كل push)
- [ ] الخطة → Hobby (أو حذف المشروع)
- [ ] احذف من الريبو: `vercel.json`، `.vercel/`، `.env.vercel`

## رجوع طارئ

أي مدخل: رجّع الرابط القديم — Vercel لسه شغال بنفس الكود. لو السيرفر نفسه وقع:
`ssh root@169.58.4.4 "cd /opt/cveeez-dash && docker compose restart app"` أو الـREADME للرجوع لصورة أقدم.
