# خطة تتبع حضور وانضباط المودريتورز (Online Moderator Attendance)

> **الحالة:** خطة — لم يُنفذ بعد. تتطلب موافقة قبل التنفيذ.
> **التاريخ:** 2026-05-11
> **المنهج:** Presence + Engagement (بدون screenshots/keylogger) — مبني على المعايير الصناعية (Zendesk, Genesys, Webex) وأبحاث HBR 2024–2025.

---

## 1) الهدف

نعرف بدقة ومن غير ما نزعج المودريتورز:
- مين فعلاً online دلوقتي وعلى أي شيفت؟
- هل بيراقبو الواتس فعلاً (Tab فاتح + ظاهر + بيتفاعل) ولا "متسجل دخول وبس"؟
- هل بيردو على الرسايل أو بيراقبو ردود الذكاء الاصطناعي؟
- نسبة الانضباط (Schedule Adherence) لكل مودريتور لكل شيفت.
- فجوات التغطية — لحظات في الشيفت محدش كان فيها online رغم وجود >1 مودريتور مجدول.

## 2) خارج النطاق (Non-goals)

- ❌ Screenshots، keylogging، أو tracking للموس — مرفوض أخلاقياً ومش بيقيس الشغل.
- ❌ Mouse-jiggler detection — حل سطحي لمشكلة قياس خاطئة.
- ❌ مقياس واحد للسرعة بدون جودة (Goodhart's Law).
- ❌ RONA (Redirect on No Answer) — مؤجل لفاز 2 لو احتجناه.

## 3) المخزون المتاح (لا نُكرر)

| موجود | المسار | كيف نستخدمه |
|---|---|---|
| نظام الشيفتات + جدول لكل مودريتور | [src/lib/shift-service.ts](src/lib/shift-service.ts), [src/lib/shift-types.ts](src/lib/shift-types.ts) | مصدر الحقيقة للشيفت المجدول |
| `shift_settings/config` في Firestore | — | فيه ساعات الشيفتات والتوقيت |
| Activity Logger | [src/lib/activity-logger.ts](src/lib/activity-logger.ts) | نوسعه بأنواع جديدة |
| `assignedModerator` على المحادثة | [src/lib/types/whatsapp.ts](src/lib/types/whatsapp.ts) | مرجع لمن يرد |
| User roles + isActive | [src/lib/types/user.ts](src/lib/types/user.ts) | فلترة المودريتورز |

**الشيفتات (من الـ config الحالي + الإضافة):**
- الصبح: 9:00 → 17:00
- المسا: 17:00 → 00:00
- الليل: 00:00 → 08:00 *(جديد — لازم نضيفه لـ ShiftName)*

> ملاحظة: `shift-types.ts` الحالي فيه `morning | evening` فقط. نحتاج إضافة `night`.

---

## 4) نموذج البيانات

### 4.1 Collection جديد: `moderator_presence/{uid}`

doc واحد لكل مودريتور يتحدث كل 30 ثانية من المتصفح:

```ts
{
  uid: string;
  name: string;
  status: 'online' | 'away' | 'offline';   // مشتق من الـ heartbeat + visibility
  lastHeartbeatAt: Timestamp;              // آخر ping من المتصفح
  tabVisible: boolean;                     // Page Visibility API
  currentPage: string;                     // مثلاً '/dashboard/whatsapp'
  isOnWhatsappPage: boolean;               // مشتق
  scheduledShift: 'morning' | 'evening' | 'night' | null;
  isOnScheduledShift: boolean;
  sessionStartedAt: Timestamp;             // وقت أول heartbeat في هالجلسة
  lastConversationOpenedAt?: Timestamp;
  lastReplySentAt?: Timestamp;
  activeConversationId?: string;           // المحادثة المفتوحة حالياً
  updatedAt: Timestamp;
}
```

**قواعد الاستنتاج:**
- `online`: heartbeat آخر 60 ثانية + tab visible.
- `away`: heartbeat آخر 60 ثانية لكن tab مخفي، أو مفيش أي event من 5 دقايق.
- `offline`: مفيش heartbeat لأكتر من 90 ثانية.

> الاستنتاج بيحصل client-side وقت كل ping، وعلى السيرفر في cron كل دقيقة (Vercel cron) عشان يحدث المودريتورز اللي قفلو من غير ما يعملو logout.

### 4.2 توسعة `ActivityType` الموجود

نضيف لـ [src/lib/activity-logger.ts](src/lib/activity-logger.ts):

```ts
| 'moderator_login'              // login على صفحة الواتس
| 'moderator_logout'
| 'moderator_heartbeat_session'  // يكتب مرة كل 15 دقيقة (مش كل ping)
| 'conversation_opened'          // فتح محادثة
| 'conversation_closed'
| 'messages_marked_read'         // قرى رسايل جديدة
| 'moderator_reply_sent'         // بعت رد بنفسه
| 'ai_reply_observed'            // كان فاتح المحادثة لما الـ AI رد
| 'ai_reply_intervened'          // استلم محادثة كان الـ AI بيردها
| 'shift_started'                // أول heartbeat في الشيفت
| 'shift_ended'                  // آخر heartbeat في الشيفت
```

### 4.3 Collection للتقارير المجمعة: `moderator_shift_reports/{uid}_{date}_{shift}`

يُكتب من cron يومي (نهاية اليوم):

```ts
{
  uid: string;
  date: string;                    // 'YYYY-MM-DD'
  shift: 'morning' | 'evening' | 'night';
  scheduledMinutes: number;        // 480 (8 ساعات)
  onlineMinutes: number;
  activeMinutes: number;           // online + tab visible + on WA page
  adherencePercent: number;        // activeMinutes / scheduledMinutes
  firstOnlineAt: Timestamp | null;
  lastOnlineAt: Timestamp | null;
  conversationsHandled: number;
  messagesReplied: number;
  aiRepliesObserved: number;
  aiRepliesIntervened: number;
  avgFirstResponseSec: number | null;
  coverageGapsMinutes: number;     // وقت محدش كان online فيه
  lateMinutes: number;             // دخل متأخر
  earlyLeaveMinutes: number;
}
```

---

## 5) آلية الـ Heartbeat (Client + Server)

### 5.1 Client-side hook

ملف جديد: `src/hooks/use-presence-heartbeat.ts`

- يبدأ لما المودريتور يفتح **أي صفحة داخل `/dashboard/*`** (مش الواتس بس).
- يبعت `POST /api/moderator/heartbeat` كل **30 ثانية** طول ما الـ tab visible.
- يبعت في الـ payload `currentPage` (مثلاً `/dashboard/whatsapp` أو `/dashboard/tasks`) عشان نعرف هو فين بالظبط.
- **مهم:** نفس الـ heartbeat، نفس التكلفة. الفرق بس في الـ `isOnWhatsappPage` المشتق منه — اللي بيدخل في حساب `activeMinutes`.
- يستخدم `document.visibilityState` و `visibilitychange` event.
- لما الـ tab يبقى hidden أكتر من 5 دقايق → يبعت heartbeat واحد بـ `status: 'away'` ويوقف.
- على `beforeunload` → يبعت `navigator.sendBeacon` بـ `status: 'offline'`.

### 5.2 Server endpoint

ملف جديد: `src/app/api/moderator/heartbeat/route.ts`

- Auth: يتأكد من `getSessionUser()` (المستخدم لازم يكون role=moderator أو ما يعلوه).
- يحدث `moderator_presence/{uid}` بـ `merge: true`.
- لو الـ status اتغير (مثلاً من offline → online) يسجل activity مناسبة.
- يحدد `scheduledShift` من `shift-service.getCurrentShiftSlot()`.

### 5.3 Cron يعدي على الـ stale

ملف جديد: `src/app/api/cron/presence-sweep/route.ts` (Vercel cron كل دقيقة)

- يقرا كل docs في `moderator_presence` فيها `lastHeartbeatAt < now - 90s` و `status != 'offline'`.
- يقلبها لـ `offline` ويسجل activity `moderator_logout` (لأن المتصفح اتقفل أو النت قطع).

### 5.4 Daily aggregator

ملف جديد: `src/app/api/cron/build-shift-reports/route.ts` (Vercel cron يومياً 1 صباحاً)

- يبني `moderator_shift_reports` لكل مودريتور لكل شيفت في اليوم اللي فات.
- يجمع من `activities` (المسجلة باليوم ده) ومن diff بين الـ heartbeats المتتالية لحساب `onlineMinutes`.

---

## 6) ربط الـ Engagement Events

### في `chat-panel.tsx` و `conversation-list.tsx`:

| الحدث UI | الـ Activity المسجلة |
|---|---|
| المودريتور فتح محادثة | `conversation_opened` |
| رسالة جديدة وصلت والمحادثة مفتوحة + tab visible | `messages_marked_read` |
| ضغط send | `moderator_reply_sent` |
| كان في المحادثة لما الـ webhook استلم رد AI | `ai_reply_observed` |
| فتح محادثة كانت `assignedToAi: true` وبدأ يرد | `ai_reply_intervened` |

كل activity لازم يكون فيها:
- `userId`, `userRole`
- `entityType: 'conversation'`, `entityId: conversationId`
- `metadata: { customerPhone, shift, responseTimeSec? }`

---

## 7) واجهات المستخدم (3 قطع)

### 7.1 Wallboard للأدمن (Real-time)

ملف جديد: `src/app/dashboard/moderators-live/page.tsx`

- جدول لكل مودريتور: الصورة + الاسم + بادج الحالة (🟢 Online / 🟡 Away / ⚫ Offline) + الشيفت الحالي + آخر نشاط + عدد المحادثات اللي اشتغل عليها اليوم.
- مجمع علوي: "5 مودريتورز مجدولين الآن — 3 online، 1 away، 1 غائب".
- بنزل تحت قسم "Coverage Now": أنواع الـ shifts اللي فيها نقص.
- Subscribed بـ `onSnapshot` لـ `moderator_presence` (real-time).

### 7.2 تقرير يومي/أسبوعي

نمد صفحة [src/app/dashboard/moderator-performance/page.tsx](src/app/dashboard/moderator-performance/page.tsx) أو نعمل تاب جديد `/dashboard/moderator-performance/attendance`:

- جدول: لكل مودريتور / لكل يوم / لكل شيفت → adherence %، ساعات online، عدد الردود، متوسط زمن الرد، تأخر، خروج بدري، fjwat تغطية.
- charts: trend أسبوعي للـ adherence، توزيع الشيفتات.
- export CSV.

### 7.3 Alerts للأدمن

ملف جديد: `src/lib/moderator-alerts.ts` يُستدعى من `presence-sweep` cron:

- مودريتور مجدول من >15 دقيقة ولسه offline → push notification + activity `moderator_late`.
- شيفت كامل مفيش حد online فيه ومحادثات بتيجي → push notification high-priority.
- coverage gap >10 دقيقة → notification.

يستخدم نظام الإشعارات FCM الموجود ([android/app/src/main/java/...](android/app/src/main/java/net/cveeez/whatsapp/MainActivity.java)).

---

## 8) حساب Schedule Adherence

```
adherencePercent = activeMinutes / scheduledMinutes

حيث:
activeMinutes = الدقائق اللي كان فيها:
  status === 'online' AND
  tabVisible === true AND
  isOnWhatsappPage === true AND
  isOnScheduledShift === true
```

- الهدف: 85% (مش 100% — احتراماً للبشر).
- لو نزل عن 70% أسبوع كامل → flag للمراجعة.

---

## 9) الخصوصية والشفافية

عشان نحافظ على الثقة (HBR 2024–2025):
- **إعلان واضح** للمودريتورز وقت التوقيع/التدريب على ايه اللي بيتسجل بالظبط (حالة online، فتح محادثة، إرسال رد) وايه اللي مش بيتسجل (شاشة، كيبورد، فأر).
- صفحة `/dashboard/my-attendance` للمودريتور نفسه يشوف بياناته الخاصة قبل أي حد.
- مفيش tracking خارج صفحات `/dashboard/whatsapp/*` (مش متابع تصفحه العام).

---

## 10) مراحل التنفيذ المقترحة

### Phase 1 — Presence الأساسي (~يوم عمل)
1. إضافة `night` لـ `ShiftName` وتحديث `shift-service.ts`.
2. Hook الـ heartbeat client-side.
3. Endpoint `/api/moderator/heartbeat`.
4. Collection `moderator_presence` + قواعد Firestore.
5. Cron `presence-sweep`.

### Phase 2 — Engagement events (~يوم عمل)
1. توسعة `ActivityType`.
2. ربط الأحداث في `chat-panel.tsx` و `conversation-list.tsx` و `webhook/route.ts`.
3. Helpers في `activity-logger.ts` (ModeratorActivityHelpers).

### Phase 3 — التقارير والـ Wallboard (~يومين)
1. صفحة `moderators-live` (wallboard).
2. cron `build-shift-reports`.
3. تاب الـ attendance في صفحة الأداء + export CSV.
4. صفحة `/dashboard/my-attendance` للمودريتور نفسه.

### Phase 4 — Alerts (~نصف يوم)
1. `moderator-alerts.ts` + ربطه بالـ cron.
2. استخدام FCM الموجود.

### Phase 5 (اختياري لاحقاً) — RONA
- لو الـ presence لوحده ما كفاش، نضيف "محادثة جديدة + محدش رد خلال 60ث → escalate".

---

## 11) قرارات متفق عليها

1. ✅ **نطاق الـ heartbeat:** كل صفحات `/dashboard/*` (مش الواتس فقط). نفس التكلفة، نفس الأداء — والـ `isOnWhatsappPage` المشتق منه هو اللي بيدخل في `activeMinutes`. الفايدة الإضافية: نعرف لو المودريتور دخل الـ dashboard بس راح صفحة تانية.
2. ✅ **الشيفت الليلي:** يتسجل تحت تاريخ اليوم اللي بيحصل فيه (الميلادي). شيفت 25/05 الليلي = 00:00→08:00 من يوم 25/05.
3. **الإشعارات للأدمن** (لسه مفتوح): push فقط في Phase 4، email لاحقاً لو احتجنا.
4. **Retention** (لسه مفتوح): presence نعمله overwrite (doc واحد لكل مودريتور). Activities نمسح اللي عمره >90 يوم بـ cron شهري.

---

## 12) المخاطر

| المخاطرة | التخفيف |
|---|---|
| Firestore writes كتيرة (~3000/يوم/مودريتور) | معقول لـ <20 مودريتور. لو كبرنا نهاجر لـ RTDB. |
| المودريتور يفتح الصفحة ويسيبها فاتحة بدون تفاعل | `tabVisible` و `isOnWhatsappPage` يكشفو ده — `activeMinutes` بيستبعد الوقت ده. |
| Network blips تظهر offline كاذب | 90 ثانية buffer + 2-3 missed pings = استقرار. |
| المودريتور يستخدم موبايل والـ tab يقفل | Capacitor app محتاج نفس الـ heartbeat (Phase 3.5 لو احتجنا). |
