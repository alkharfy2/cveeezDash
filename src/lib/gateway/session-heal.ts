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
      ...(d.data() as { label?: string; jid?: string | null }),
    }));
    const byJid = rows.find((s) => String(s.jid || '').replace(/\D/g, '') === digits);
    if (byJid) return byJid.id;
    const byLabel = rows.find((s) => {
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
      .map((d) => ({ id: d.id, ...(d.data() as { status?: string; updatedAt?: { toMillis?: () => number } }) }))
      .filter((s) => s.id !== exclude && String(s.status || '').toUpperCase() === 'WORKING')
      // الأحدث تحديثًا الأول — لو حصل واتكرّرت الإضافة أكتر من مرة.
      .sort((a, b) => (b.updatedAt?.toMillis?.() ?? 0) - (a.updatedAt?.toMillis?.() ?? 0));
    return live[0]?.id ?? null;
  } catch (e) {
    console.error('[session-heal] lookup failed', e);
    return null;
  }
}
