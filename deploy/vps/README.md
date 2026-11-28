# الداشبورد على الـVPS (Contabo 169.58.4.4)

بديل Vercel. نفس السيرفر اللي عليه WAHA، بدون تكلفة إضافية.

## إزاي بيشتغل

```
push على main
  └─ GitHub Actions (.github/workflows/deploy-vps.yml)
       ├─ يبني الصورة (Dockerfile) — مش على السيرفر
       ├─ يبعتها للسيرفر مباشرة عبر SSH (docker save | zstd | docker load) — بدون registry
       └─ /opt/cveeez-dash → docker compose up -d (ويحتفظ باللي كان شغال كـ cveeezdash:previous)
```

> `firestore.rules` و`firestore.indexes.json` و`storage.rules` مش بيتنشروا من `deploy-vps.yml`؛ انشرهم يدويًا من جذر الريبو:
> `firebase deploy --only firestore:rules,firestore:indexes,storage --project cveeezdashfinal`
> [تذكير GitHub Actions](../../.github/workflows/firebase-rules-reminder.yml) بيظهر تحذير لما الملفات دي تتغيّر.

على السيرفر في `/opt/cveeez-dash/`:

| الملف | وظيفته |
|---|---|
| `.env` | كل متغيرات السيرفر (نسخة من Vercel من غير `VERCEL*`) + `DASH_DOMAIN` — **مش في الريبو** |
| `docker-compose.yml` | `app` (الداشبورد، حد ذاكرة 1.5GB) + `caddy` (SSL تلقائي) |
| `Caddyfile` | reverse proxy للدومين |
| `cron.sh` | بينادي مسار كرون واحد بـ`Bearer CRON_SECRET` على 127.0.0.1:3100 |
| `cveeez-dash.cron` | الـ12 كرون بتوع `vercel.json` بتوقيت UTC (متركّب في `/etc/cron.d/` من 15 سبتمبر؛ الـdeploy بيحدّثه تلقائيًا) |
| `logrotate.conf` | تدوير `/var/log/cveeez-cron.log` أسبوعيًا |
| `waha-guard.sh` | كل دقيقتين: يقفل أي WAHA تاني على `/opt/waha/sessions` (نسخ `*_ROLLBACK` تتعمل `restart=no`)، ويعمل ريستارت للأرقام المعلّقة على STARTING 8+ دقايق، وينبّه الأدمن (جرس + push). اللوج في `/var/log/cveeez-alerts.log` |

> **ممنوع تشغيل كونتينر WAHA تاني على `/opt/waha/sessions`** ولو للتجربة. يوم 18 أكتوبر 2026 السيرفر عمل reboot، ورجعت معاه نسخة rollback قديمة (`restart=always`) جنب `waha`. النسختين اتخانقوا على نفس الأرقام، وكل الأرقام فضلت STARTING حوالي 45 دقيقة. `waha-guard.sh` بيمنع ده دلوقتي تلقائيًا.

## أوامر يومية

```bash
ssh -i ~/.ssh/mazboot_waha root@169.58.4.4
cd /opt/cveeez-dash
docker compose ps                       # الحالة
docker logs -f --tail 200 cveeez-dash-a   # (أو -b) لوجات الداشبورد — الحاوية اللي شغالة: docker ps --filter name=cveeez-dash --filter health=healthy
docker logs --tail 50 cveeez-caddy      # شهادات SSL / البروكسي
tail -f /var/log/cveeez-cron.log        # تنفيذ الكرونات
docker compose restart app              # إعادة تشغيل
```

## تحديث حزم النظام كل شهر

مرة كل شهر، شغّل GitHub → Actions → Deploy to VPS → Run workflow على `main`، وفعّل
`refresh_os`. الاختيار ده بيسحب أحدث base image وبيمنع استخدام كاش مرحلة `runner`،
فـ`apt-get update` و`apt-get upgrade` وتثبيت Poppler وChromium بيتنفّذوا من جديد.
الـworkflow بيبني وينشر الصورة بالطريقة المعتادة؛ راجع توليد الـPDF بعد التحديث لأن نسخة Chromium ممكن تتغيّر.

خطوة `Record installed Debian package revisions` بتسجّل نسخ `poppler-utils` و`libpoppler126`
و`chromium` من الصورة الجديدة في لوج الـworkflow. قبل ما تحكم إن CVE معيّن بينطبق،
سجّل الـimage SHA ورقم حزمة Debian كامل من الخطوة دي، وقارنه بإصلاحات Debian الأمنية؛
رقم إصدار Poppler الأساسي لوحده مش كفاية لأن Debian بيضيف إصلاحات لنفس الإصدار.

## تعديل متغير بيئة

```bash
nano /opt/cveeez-dash/.env && docker compose up -d app
```
لو المتغير `NEXT_PUBLIC_*` فهو بيتحط وقت البناء: `gh secret set NAME` في GitHub ثم push (أو Run workflow يدويًا). **ساعة السيرفر UTC عمدًا** (الكرونات) — ماتغيّرهاش.

## الرجوع للإصدار السابق (ثواني، بدون إنترنت)

```bash
cd /opt/cveeez-dash
docker tag cveeezdash:previous cveeezdash:latest && docker compose up -d app
```
الصور الموجودة محليًا: `docker images cveeezdash` (آخر sha + latest + previous بس). لإصدار أقدم: GitHub → Actions → Deploy to VPS → Run workflow على الـcommit المطلوب.

## التحويل من Vercel (مرة واحدة)

1. DNS: `A dash.cveeez.net → 169.58.4.4` — Caddy بياخد الشهادة لوحده خلال دقيقة.
2. تأكد إن `https://dash.cveeez.net/login` شغال وإن PDF بيتولّد.
3. Firebase Console → Authentication → Authorized domains → أضف `dash.cveeez.net`.
4. غيّر الروابط الخارجية (القائمة في ملاحظة التحويل): Meta webhooks، WAHA (`WAHA_HOOK_URL` ثم «تحديث الويب هوك»)، cron-job.org، MCP على claude.ai، Kashier، جسر cveeez.net، `selfheal.sh`.
5. ركّب الكرونات: `cp cveeez-dash.cron /etc/cron.d/cveeez-dash` وفي نفس الوقت شيل `crons` من `vercel.json`.
6. أسبوع مراقبة، ثم Vercel → Hobby أو حذف المشروع.


## النشر بدون انقطاع (blue/green — من 18 سبتمبر 2026)

حاويتان متطابقتان `cveeez-dash-a` (3100) و`cveeez-dash-b` (3101) وراء Caddy بفحص صحة على `/api/health`.
`rollout.sh <image>` بيشغّل الصورة الجديدة في الخانة الفاضية، يستنى healthcheck، Caddy يحوّل عليها، وبعدين
يصفّي القديمة (`/tmp/draining` → 503 → Caddy يوقف التوجيه) ويوقفها — مفيش طلب بيتقطع. لو الجديدة ما نجحتش،
القديمة ما وقفتش أصلًا.
`ROLLOUT_MIN_AVAILABLE_MIB` في `/opt/cveeez-dash/.env` بيحدد أقل MemAvailable للنشر بالـ MiB (الافتراضي 800؛ لازم عدد صحيح موجب، والقيمة الغلط بترجع للافتراضي مع تحذير).

حدود Chromium محلية لكل عملية Node.js: قفل Sanad في `render-master.ts` بيسمح برندر واحد،
و`CV_MAX_CONCURRENT_BROWSERS` في `launch-browser.ts` بيحدد عدد المتصفحات لكل عملية (الافتراضي 2).
مفيش حد مشترك على مستوى السيرفر. عند حساب الذاكرة، اجمع الحدود لكل الـworkers والحاويات اللي شغالة،
بما فيها الخانتين وقت تداخل النشر: عدد العمليات × حد المتصفحات لكل عملية × 200–400MB للمتصفح،
مع مساحة لذاكرة التطبيق وWAHA وباقي الخدمات. قفل Sanad جزء من حد المتصفحات، مش سعة إضافية.

```bash
bash /opt/cveeez-dash/rollout.sh cveeezdash:previous   # رجوع للصورة السابقة
bash /opt/cveeez-dash/rollout.sh cveeezdash:latest     # إعادة تشغيل بنفس الصورة (بعد تغيير .env)
```
