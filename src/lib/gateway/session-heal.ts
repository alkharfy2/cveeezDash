import { reachoutHoldUntil } from './waha-timelock';
// معالجة «الجلسة اتغيّر اسمها» — الرقم شغّال، بس المحادثات القديمة مربوطة باسم قديم.
//
// ── المشكلة اللي الملف ده اتعمل عشانها (6 سبتمبر 2026) ──────────────────────
// شيل رقم من صفحة الأرقام وضيفه تاني = WAHA بيولّد **اسم جلسة جديد عشوائي**،
// ومستند `gateway_sessions` القديم بيتمسح. لكن كل محادثة قديمة على الرقم ده لسه
// شايلة الاسم القديم — في الـdoc id نفسه (`{session}__{phone}`) وفي
// `channelNumberId`. فأي رد عليها بيروح لـWAHA باسم مش موجود، والرد بيرجع
// **422 «Session ... does not exist»**.
//
// القياس على الإنتاج: رقم 38 عليه **64 محادثة** مربوطة بجلسة ميتة
// (`gw_cveeez_7735916b`) بينما الرقم نفسه شغّال دلوقتي باسم `gw_cveeez_e895cf80`
// — و`gateway_sessions` فيه بالفعل حالة تانية زيها بالظبط (رقم 63: مستند FAILED
// قديم + مستند WORKING جديد). يعني ده مش حادث فردي، ده نمط بيتكرر مع كل إعادة
// إضافة رقم.
//
// ── ليه الحل هنا مش على الـVPS ولا بهجرة بيانات ─────────────────────────────
// · إعادة تسمية مجلد الجلسة على السيرفر بتصلّح الـ64 القديمة و**تكسر** الـ62
//   الجديدة اللي اتعملت بالاسم الجديد — مقايضة بلا فايدة.
// · هجرة Firestore معناها مستندات جديدة بالكامل (الاسم جزء من الـid) وفقدان
//   الربط بالرسايل — وده مرفوض بشكل صريح في تجربة سابقة.
// فالحل: وقت الإرسال بس، ولما الجلسة تطلع مش موجودة فعلاً، ندوّر على الجلسة
// **الحيّة لنفس الرقم** (بالليبل) ونبعت عليها. المحادثة القديمة بتفضل بمفتاحها
// القديم، والرسالة بتوصل. مفيش أي تكلفة على المسار السليم — القراءة بتحصل بعد
// الفشل بس.

import { getAdminDb } from '@/lib/firebase-admin';

/** هل ده خطأ «الجلسة مش موجودة» بتاع WAHA (422)؟ */
export function isSessionMissingError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e ?? '');
  return /does not exist/i.test(msg);
}

/**
 * هل ده خطأ «الجلسة موجودة بس مش WORKING» بتاع WAHA (422)؟
 *
 * الشكل: `Session status is not as expected … "status":"SCAN_QR_CODE","expected":["WORKING"]`.
 * ده اللي بيحصل لما واتساب يفصل الرقم من على البوابة (الجهاز المربوط اتعمله
 * logout من الموبايل أو من واتساب نفسه): الجلسة بتفضل باسمها بس بترجع
 * SCAN_QR_CODE، وكل رد على أي محادثة على الرقم ده بيفشل — وكان بيوصل للمودريتور
 * كـ«send failed» من غير ما يعرف إن الرقم نفسه هو اللي خرج (19 سبتمبر 2026:
 * رقم 63 خرج الساعة 4 الفجر و39 رسالة فشلت لحد ما حد اشتكى بالليل).
 */
export function isSessionNotWorkingError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e ?? '');
  return /status is not as expected/i.test(msg);
}

/** حالة الجلسة زي ما WAHA رجّعها جوه رسالة الخطأ (`SCAN_QR_CODE`، `FAILED`…) أو null. */
export function sessionStatusFromError(e: unknown): string | null {
  const msg = e instanceof Error ? e.message : String(e ?? '');
  const m = msg.match(/"status"\s*:\s*"([A-Z_]+)"/);
  return m?.[1] ?? null;
}

/** الجلسة مش نافعة للإرسال — مش موجودة أو موجودة ومش WORKING. الحالتين علاجهم واحد. */
export function isSessionUnusableError(e: unknown): boolean {
  return isSessionMissingError(e) || isSessionNotWorkingError(e);
}

/**
 * جملة للمودريتور بتقول **إيه اللي حصل وإيه اللي يتعمل** — بدل «send failed».
 * الرقم بيتسمّى بالليبل («63») لأنه هو اللي الناس عارفاه؛ اسم الجلسة للإدارة بس.
 */
export function describeUnusableSession(
  label: string | null | undefined,
  session: string,
  e: unknown,
): string {
  const num = String(label ?? '').trim() || session;
  if (isSessionMissingError(e)) {
    return `جلسة الرقم ${num} (${session}) مش موجودة على البوابة، ومفيش جلسة شغّالة تانية بنفس الرقم — الرقم محتاج يترجع من صفحة «أرقام وبراندات البوابة».`;
  }
  const status = sessionStatusFromError(e);
  if (status === 'PASSKEY_REQUIRED') {
    return `رقم البوابة ${num} محتاج تأكيد مفتاح المرور من الموبايل — الرسالة ما اتبعتتش. بلّغ الإدارة تكمل التأكيد، من غير إعادة تشغيل أو إعادة ربط.`;
  }
  if (status === 'SCAN_QR_CODE') {
    return `رقم البوابة ${num} خرج من واتساب ومحتاج مسح QR تاني من صفحة «أرقام وبراندات البوابة» — الرسالة ما اتبعتتش. بلّغ الإدارة.`;
  }
  if (status === 'FAILED' || status === 'STOPPED') {
    return `رقم البوابة ${num} متوقف على البوابة (${status}) — محتاج «إعادة تشغيل» أو «إعادة ربط» من صفحة «أرقام وبراندات البوابة». الرسالة ما اتبعتتش. بلّغ الإدارة.`;
  }
  return `رقم البوابة ${num} مش جاهز للإرسال حاليًا (${status ?? 'حالة غير معروفة'}) — الرسالة ما اتبعتتش. جرّب تاني بعد دقيقة، ولو اتكرر بلّغ الإدارة.`;
}

/**
 * فشل إرسال ملف والجلسة نفسها سليمة — يعني WAHA قبل الطلب ورجّع خطأ (غالبًا 500).
 * سبتمبر 2026: محرّك WEBJS في 2026.8.2 كان بيفشل في كل sendFile/sendImage والنص
 * شغّال، والمودريتور كان بيشوف «send failed» بس خمس أيام.
 */
export function describeMediaSendFailure(
  label: string | null | undefined,
  session: string,
  e: unknown,
): string {
  const num = String(label ?? '').trim() || session;
  const msg = e instanceof Error ? e.message : String(e ?? '');
  const http = msg.match(/HTTP (\d{3})/)?.[1];
  return `الملف ما اتبعتش — بوابة واتساب (رقم ${num}) رفضته${http ? ` (HTTP ${http})` : ''}. جرّب تاني بعد دقيقة، ولو اتكرر بلّغ الإدارة.`;
}

/**
 * الجلسة الحيّة اللي بتخدم نفس الرقم (نفس الليبل) — أو `null` لو مفيش.
 *
 * الليبل («38»، «63») هو المُعرّف البشري للرقم وبيتخزّن على كل محادثة في
 * `channelNumberDisplay`، فهو الرابط الوحيد اللي بيعيش بعد ما اسم الجلسة يتغيّر
 * ومستندها يتمسح.
 *
 * `status` لازم يكون WORKING: مستند FAILED قديم بنفس الليبل موجود فعلاً على
 * الإنتاج (رقم 63)، والبعت عليه كان هيفشل بنفس الشكل ويخلّي المعالجة وهمية.
 */
/**
 * الجلسة الحيّة اللي بتخدم الرقم ده — بيتنده بـ**رقمنا إحنا** (`to` بتاع الحمولة).
 *
 * بيستخدم في مسار الحجر الصحي، واللي مالوش ليبل جاهز: الرسالة المحجوزة شايلة
 * `to: "201550363738@c.us"` وبس. المطابقة على مرحلتين:
 *  1. `jid` بتاع الجلسة لو متسجّل — أدق حاجة.
 *  2. الليبل كلاحقة للرقم — الليبلات على الإنتاج حرفيًا آخر أرقام الرقم
 *     (`201550363738` ← «38»، `201065236963` ← «63»)، و`jid` بيطلع `null` على
 *     نص المستندات فالمرحلة دي مش رفاهية.
 */
export async function findLiveSessionForNumber(toJidOrPhone: string): Promise<string | null> {
  const digits = String(toJidOrPhone || '').split('@')[0].replace(/\D/g, '');
  if (digits.length < 8) return null;
  try {
    const snap = await getAdminDb()
      .collection('gateway_sessions')
      .where('status', '==', 'WORKING')
      .get();
    const rows = snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as { label?: string; jid?: string | null; reachoutTimelock?: { isActive?: boolean; endsAtMs?: number | null } }),
    }));
    const available = rows.filter(s => reachoutHoldUntil(s.reachoutTimelock, Date.now()) === null);
    const byJid = available.find((s) => String(s.jid || '').replace(/\D/g, '') === digits);
    if (byJid) return byJid.id;
    const byLabel = available.find((s) => {
      const l = String(s.label || '').replace(/\D/g, '');
      return l.length >= 2 && digits.endsWith(l);
    });
    return byLabel?.id ?? null;
  } catch (e) {
    console.error('[session-heal] number lookup failed', e);
    return null;
  }
}

export async function findLiveSessionForLabel(
  label: string | null | undefined,
  exclude?: string | null,
): Promise<string | null> {
  const wanted = String(label ?? '').trim();
  if (!wanted) return null;
  try {
    const snap = await getAdminDb()
      .collection('gateway_sessions')
      .where('label', '==', wanted)
      .get();
    const live = snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as { status?: string; reachoutTimelock?: { isActive?: boolean; endsAtMs?: number | null }; updatedAt?: { toMillis?: () => number } }) }))
      .filter((s) => s.id !== exclude && String(s.status || '').toUpperCase() === 'WORKING' && reachoutHoldUntil(s.reachoutTimelock, Date.now()) === null)
      // الأحدث تحديثًا الأول — لو حصل واتكرّرت الإضافة أكتر من مرة.
      .sort((a, b) => (b.updatedAt?.toMillis?.() ?? 0) - (a.updatedAt?.toMillis?.() ?? 0));
    return live[0]?.id ?? null;
  } catch (e) {
    console.error('[session-heal] lookup failed', e);
    return null;
  }
}
