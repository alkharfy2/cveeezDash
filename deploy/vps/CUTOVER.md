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

### 1. بوابة WAHA (أكبر حجم رسايل) — على السيرفر
- [ ] في `/opt/cveeez-dash/.env`: `WAHA_HOOK_URL=https://dash.cveeez.net/api/waha/webhook` ثم `docker compose up -d app`
- [ ] الداشبورد → `/dashboard/whatsapp/numbers` → **«تحديث الويب هوك»** (الجلسات بتحتفظ بالرابط القديم لحد ما الزرار ده يتضغط)
- [ ] `/opt/waha/selfheal.sh`: رابط النبضة → `https://dash.cveeez.net/api/waha/health`
- تأكيد: رسالة واردة على أي رقم بوابة تظهر في الإنبوكس خلال ثواني

### 2. Meta — developers.facebook.com → التطبيق → Webhooks / Configuration
| القناة | Callback URL | Verify token (نفس القيمة الحالية) |
|---|---|---|
| WhatsApp الخط الرئيسي | `https://dash.cveeez.net/api/whatsapp/webhook` | `WHATSAPP_VERIFY_TOKEN` |
| WhatsApp خط المبيعات | `https://dash.cveeez.net/api/whatsapp/webhook-sales` | `SALES_WHATSAPP_VERIFY_TOKEN` |
| Messenger | `https://dash.cveeez.net/api/messenger/webhook` | `MESSENGER_VERIFY_TOKEN` |

- [ ] بعد كل تغيير اضغط **Verify and Save** — لازم تطلع خضرا
- تأكيد: ابعت رسالة من رقم خارجي لكل خط وشوفها في الإنبوكس

### 3. cron-job.org — غيّر الـhost في كل مهمة (الـHeader `Authorization: Bearer …` زي ما هو)
- [ ] `https://dash.cveeez.net/api/cron/presence-sweep`
- [ ] `https://dash.cveeez.net/api/cron/shift-checkin`
- [ ] `https://dash.cveeez.net/api/cron/task-due-soon`
- [ ] `https://dash.cveeez.net/api/cron/task-start-now`
- [ ] `https://dash.cveeez.net/api/cron/gateway-media-retry`
- [ ] `https://dash.cveeez.net/api/cron/gateway-quarantine`
- [ ] `https://dash.cveeez.net/api/cron/attendance-sweep`
- [ ] `https://dash.cveeez.net/api/cron/gateway-history-sync`
- [ ] `https://dash.cveeez.net/api/cron/shift-escalation`
- [ ] `https://dash.cveeez.net/api/cron/cross-sell`
- [ ] `https://dash.cveeez.net/api/cron/sla-violations` (لو كان متجدول أصلًا)

### 4. claude.ai → Settings → Connectors (امسح القديم وأضف الجديد بنفس التوكن)
- [ ] cveeez-admin: `https://dash.cveeez.net/api/mcp-admin/mcp`
- [ ] cveeez-viewer: `https://dash.cveeez.net/api/mcp-viewer/mcp`

### 5. مداخل أقل تكرارًا
- [ ] **Kashier** (لوحة التاجر → Webhook URL): `https://dash.cveeez.net/api/kashier/webhook`
- [ ] **SendPulse** (Messenger bot → webhook): `https://dash.cveeez.net/api/messenger/sendpulse-webhook`
- [ ] **تطبيق تحويل SMS على الموبايل**: `https://dash.cveeez.net/api/sms-payments`
- [ ] **موقع cveeez.net** (Vercel → مشروع `cveeez` → Environment Variables → متغير رابط الداشبورد، `DASHBOARD_URL` حسب خطة الفانل): `https://dash.cveeez.net` ثم Redeploy — ده بتاع `/api/bridge/payment-confirmed`

### 6. الموظفين
- [ ] تطبيق Android (Capacitor): `capacitor.config.ts` → `url: 'https://dash.cveeez.net'` + `allowNavigation` → إعادة بناء الـAPK وتوزيعه
- [ ] الـPWA: كل موظف يفتح `dash.cveeez.net` ويعمل «Add to Home Screen» من جديد ويسمح بالإشعارات (توكنات FCM مربوطة بالدومين)

## المرحلة 2 — الكرونات (بعد ما كل اللي فوق يخلص)

في **نفس اللحظة** (وإلا هتتنفّذ مرتين — متابعات مكرّرة للعملاء):
- [ ] على السيرفر: `cp /opt/cveeez-dash/cveeez-dash.cron /etc/cron.d/cveeez-dash && chmod 644 /etc/cron.d/cveeez-dash`
- [ ] في الريبو: امسح مصفوفة `crons` من `vercel.json` و push
- تأكيد بعد 5 دقايق: `tail /var/log/cveeez-cron.log` فيه `ownership-handoff 200`

## المرحلة 3 — بعد أسبوع هادي

- [ ] Vercel → مشروع `cveeez-dashboard` → Settings → Git → **Disconnect** (عشان يبطّل يبني مع كل push)
- [ ] الخطة → Hobby (أو حذف المشروع)
- [ ] احذف من الريبو: `vercel.json`، `.vercel/`، `.env.vercel`

## رجوع طارئ

أي مدخل: رجّع الرابط القديم — Vercel لسه شغال بنفس الكود. لو السيرفر نفسه وقع:
`ssh root@169.58.4.4 "cd /opt/cveeez-dash && docker compose restart app"` أو الـREADME للرجوع لصورة أقدم.
