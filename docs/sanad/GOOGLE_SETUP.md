# سند — خطوات Google المطلوبة من المالك (المرحلة C)

> **خلصت:** مشروع الإنتاج `cveeez-sanad` منشور (In production)، وGoogle وافقت على `gmail.send` يوم 22 ديسمبر 2026. الخطوات تحت للرجوع ليها بس. أي تغيير في الصلاحيات أو شاشة الموافقة (الاسم، اللوجو، الدومين) محتاج طلب تحقق جديد.

اللي اتعمل خلاص (Claude، 2026-11-24): المشروعين `cveeez-sanad` و`cveeez-sanad-dev`، الفوترة، Gmail API، مفتاح التشفير KMS، وحساب الخدمة. فاضل الجزء اللي Google مبتسمحش يتعمل غير من الكونسول.

## 1) مشروع التجارب `cveeez-sanad-dev`

1. افتح: https://console.cloud.google.com/auth/overview?project=cveeez-sanad-dev ← **Get started**.
2. **App information:** App name = `Sanad by CVeeez` · User support email = إيميل الشركة ← Next.
3. **Audience:** External ← Next.
4. **Contact information:** إيميلك ← Next ← علّم على الموافقة ← **Create**.
5. من القايمة: **Branding**
   - App home page: `https://sanad.cveeez.net`
   - Privacy policy: `https://sanad.cveeez.net/privacy`
   - Terms of service: `https://sanad.cveeez.net/terms`
   - Authorized domains: `cveeez.net`
   - **من غير لوجو دلوقتي** (اللوجو بيفتح مراجعة لوحده) ← Save.
6. **Data access** ← Add or remove scopes ← علّم:
   - `.../auth/userinfo.email`
   - `openid`
   - في خانة **Manually add scopes** الصق: `https://www.googleapis.com/auth/gmail.send` ← Add to table
   - ← Update ← **Save**. (لازم يبقوا التلاتة دول بس.)
7. **Audience** ← Test users ← **Add users** ← إيميلات Gmail بتاعة الموظفين اللي هيجربوا (إنت + واحد كمان).
8. **Clients** ← Create client ← Application type = **Web application** · Name = `sanad-dev`
   - Authorized redirect URIs: `http://localhost:9002/api/sanad/oauth/callback`
   - ← Create ← انسخ **Client ID** و**Client secret**.

## 2) مشروع الإنتاج `cveeez-sanad`

نفس الخطوات من 1 لـ 7 على: https://console.cloud.google.com/auth/overview?project=cveeez-sanad

- خطوة 8: Name = `sanad-prod` · Authorized redirect URI: `https://sanad.cveeez.net/api/sanad/oauth/callback`
- «Publish app» اتعمل، ومشروع الإنتاج مينفعش يرجع Testing: الربط هناك بيقع بعد 7 أيام.

## 3) ابعتلي

- Client ID + Client secret بتوع **الاتنين** (dev و prod).

## 4) DNS (قرار #60)

في Cloudflare ← cveeez.net ← DNS ← Add record: Type `A` · Name `sanad` · IPv4 `169.58.4.4` · Proxy **مقفول (DNS only)**.

## بعدين (هبعتلك الخطوات في وقتها)

- Search Console: إثبات ملكية `cveeez.net` بسجل TXT (بعد ما الصفحة الرئيسية تشتغل).
- ✅ «Publish app» في مشروع الإنتاج والتحقق من Google (وافقت 22 ديسمبر 2026) — التفاصيل: `GOOGLE_VERIFICATION.md`.
