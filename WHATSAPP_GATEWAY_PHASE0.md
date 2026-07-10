# Phase 0 — تشغيل WAHA والتحقّق (قبل أي كود بيلمس WAHA)

> هدف المرحلة دي: نقف نسخة WAHA حقيقية، نربط **رقم اختبار** (مش رقم شركة)، ونجمع **الحقائق الفعلية** اللي الكود هيتبني عليها. المراجعة العدائية حذّرت من كتابة كود WAHA-specific قبل التحقق ده.
>
> **اللي بيعمله صاحب المشروع (مش أنا):** الخطوات 1–6 (تحتاج سيرفر + موبايل + scan). **اللي أعمله أنا:** الكود بعد ما ترجّعلي مخرجات الخطوة 7.

---

## 1) جهّز سيرفر دائم
- **Hetzner CX22** (2vCPU/4GB ~€4.6/شهر) أو أي VPS فيه Docker. (Vercel مينفعش — محتاج اتصال دائم.)
- ثبّت Docker + Docker Compose.

## 2) الأسرار
```bash
cp .env.waha.example .env.waha
# ولّد المفاتيح:
openssl rand -hex 32          # → WAHA_HOOK_HMAC_KEY
openssl rand -hex 32          # → plain WAHA key
printf '<plainkey>' | sha512sum   # → ضع "sha512:<hash>" في WAHA_API_KEY
# Phase 0: خلي WAHA_HOOK_URL = رابط من https://webhook.site (عشان تشوف شكل الـ payloads بأمان)
```

## 3) شغّل WAHA
```bash
docker compose -f docker-compose.waha.yml --env-file .env.waha up -d
docker logs -f cveeez-waha
```
افتح `http://<host>:3000/dashboard` (باليوزر/الباسورد من `.env.waha`).

## 4) أنشئ session للاختبار
```bash
HOST=http://<host>:3000
KEY=<plainkey>
curl -s -X POST "$HOST/api/sessions" -H "X-Api-Key: $KEY" -H "Content-Type: application/json" -d '{
  "name": "pilot_test",
  "start": true,
  "config": { "metadata": { "brandId": "cveeez", "label": "اختبار" } }
}'
```

## 5) امسح الـ QR (برقم اختبار)
```bash
# هات الـ QR (base64) واعرضه/افتحه وامسحه من واتساب على رقم الاختبار:
curl -s "$HOST/api/pilot_test/auth/qr?format=image" -H "X-Api-Key: $KEY" -H "Accept: application/json"
# كرّر لو الحالة لسه SCAN_QR_CODE (الـ QR بيتجدّد). تابع الحالة:
curl -s "$HOST/api/sessions/pilot_test" -H "X-Api-Key: $KEY"
```
لمّا الحالة تبقى `WORKING` → الرقم اتربط. ابعت رسالة من موبايل تاني للرقم ده، وشوف الـ payload وصل على webhook.site.

## 6) جرّب الإرسال اليدوي
```bash
curl -s -X POST "$HOST/api/sendText" -H "X-Api-Key: $KEY" -H "Content-Type: application/json" -d '{
  "session": "pilot_test", "chatId": "<your_test_number>@c.us", "text": "تجربة من WAHA"
}'
```

---

## 7) ★ قائمة التحقّق — رجّعلي المخرجات دي (هي اللي هتثبّت الكود)

انسخ ردود الأوامر دي وابعتهالي:

1. **شكل الـ OpenAPI/الإصدار:**
   ```bash
   curl -s "$HOST/api" -H "X-Api-Key: $KEY" | head -c 4000
   curl -s "$HOST/api/server/version" -H "X-Api-Key: $KEY"   # أو من الـ dashboard
   ```
2. **payload رسالة واردة حقيقية** (من webhook.site): انسخ JSON كامل لحدث `message` + حدث `session.status`.
3. **هيدرات الـ HMAC:** من webhook.site، اكتبلي أسماء الهيدرات الظاهرة (`X-Webhook-Hmac`؟ `X-Webhook-Hmac-Algorithm`؟ في `session` في الهيدر ولا في الـ body بس؟).
4. **payload ميديا:** ابعت صورة لرقم الاختبار وانسخ شكل `payload.media` (فيه `url`؟ `mimetype`؟ الـ URL بيشتغل بعد دقيقتين؟).
5. **قائمة الجلسات:** `curl -s "$HOST/api/sessions?all=true" -H "X-Api-Key: $KEY"` (نشوف شكل `me.id` والـ status).
6. **proxy في الـ Core؟** جرّب تنشئ session بـ `config.proxy`:
   ```bash
   curl -s -X POST "$HOST/api/sessions" -H "X-Api-Key: $KEY" -H "Content-Type: application/json" -d '{
     "name":"proxy_test","start":false,
     "config":{"proxy":{"server":"http://host:port","username":"u","password":"p"}}}'
   ```
   رجّعلي الرد (اتقبل ولا رفض الحقل؟).
7. **حد الجلسات:** أنشئ 5–10 sessions بأسماء مختلفة (من غير scan) وشوف هل في رفض/حد.
8. **@lid:** لو لقيت أي `from` فيها `@lid` في الـ payloads، ابعتهالي.

> بمجرد ما تبعتلي المخرجات دي، أبدأ فورًا في كود Phase 1 (الـ webhook route + التطبيع + الحفظ + العرض) **مثبّت على الحقائق الحقيقية مش على افتراضات**.

---

## ملاحظات أمان Phase 0
- رقم **اختبار** بس (مش 99/63). متحطّش AI لسه.
- لو هتربط للـ Vercel بدل webhook.site: الـ route لسه مش متعمول — خليك على webhook.site دلوقتي.
- متفتحش بورت 3000 للعالم من غير الـ API key + (يفضّل) جدار ناري/HTTPS reverse proxy.
