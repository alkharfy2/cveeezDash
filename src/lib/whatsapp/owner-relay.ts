// Server-only. تحويل رسايل العميل المشتري لواتساب المودريتور صاحب المحادثة،
// والرد منها.
//
// ── ليه موجودة ───────────────────────────────────────────────────────────────
// سياسة الحصرية (أغسطس 2026) بتقول إن العميل اللي اشترى محادثته ملك المودريتور
// اللي باعله وحده. ده شال شبكة الأمان القديمة (`needsCoverage`) اللي كانت بتفتح
// المحادثة لكل اللي على الشيفت لما صاحبها يكون بره — والمالك اتعرض عليه الخطر
// ده صراحة واختار الحصرية المطلقة.
//
// التحويل ده هو البديل: العميل بيبعت، والمودريتور بياخدها على واتساب بتاعه حتى
// لو مش فاتح الداشبورد، وبيرد من نفس المكان. من غيره الحصرية المطلقة كانت
// هتساوي «العميل يستنى للصبح» حرفياً.
//
// ── الخط المستخدم ────────────────────────────────────────────────────────────
// نفس سيشن WAHA بتاع الحضور (ATTENDANCE_WAHA_SESSION). ده خط الموظفين أصلاً:
// أرقامهم متسجّلة عليه، وبيكلّموه كل يوم لتسجيل الحضور. رقم جديد كان معناه
// توفير رقم + تسخينه + إقناع كل موظف يحفظه — من غير أي مكسب.
//
// ── إزاي الرد بيرجع للعميل الصح ──────────────────────────────────────────────
// المودريتور عنده محادثة واحدة مع خط الموظفين، فلازم نعرف هو بيرد على مين.
// بنحتفظ بـ«الهدف الحالي» لكل موظف في `relay_targets/{uid}`: آخر عميل اتحوّلت
// رسالته له. أول ما الهدف يتغيّر بنقوله صراحة «دلوقتي بترد على: فلان» — من
// غير الإعلان ده كان ممكن يرد على عميل وهو فاكر إنه بيرد على اللي قبله.
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import { sendWahaText } from '@/lib/gateway/waha-client';
import { safeNormalizePhone } from '@/lib/phone';
import { isLiveOnline } from '@/lib/moderator-presence-utils';
import { isLocked, type OwnableConversation } from './ownership';
import type { OfficialLineId } from './official-line';

const ATTENDANCE_SESSION = (process.env.ATTENDANCE_WAHA_SESSION || '').trim();

export const RELAY_TARGETS_COLLECTION = 'relay_targets';

/**
 * بعد أد إيه الهدف بيعتبر «بايت» فمنقبلش رد عليه.
 *
 * مودريتور بيرد الصبح على رسالة وصلته بالليل غالباً بيرد على حاجة تانية خالص،
 * والعميل الأصلي ممكن يكون اتحل موضوعه. بنطلب منه يفتح الداشبورد بدل ما نبعت
 * رسالة لعميل على أساس نية مش مؤكدة.
 */
export const RELAY_TARGET_TTL_MS = 6 * 60 * 60 * 1000;

export interface RelayTarget {
  uid: string;
  conversationId: string;
  clientName: string;
  clientPhone: string;
  /**
   * الخط الرسمي اللي العميل كلّمنا عليه. الرد لازم يطلع من **نفس الرقم** ويتسجّل في
   * نفس المحادثة — عميل برومبت ماستر مايصحّش يوصله رد من رقم سيفيز. ناقص = سيفيز.
   */
  line?: OfficialLineId;
  updatedAt: Timestamp;
  /** العملاء المستنيين رد من الموظف ده (JSON لكل واحد). بيتفضّى بعد أول رد. */
  pending?: string[];
}

/** الميزة شغّالة؟ (خط الموظفين متظبّط) */
export function isRelayConfigured(): boolean {
  return ATTENDANCE_SESSION.length > 0;
}

/**
 * بيحوّل رسالة عميل لواتساب صاحب المحادثة — لو المحادثة مقفولة وهو مش أونلاين.
 *
 * بيرجّع `false` من غير أي أثر لو أي شرط ناقص. المنادي (مسار الرسالة الواردة)
 * ما ينتظرش النتيجة ولا يفشل عليها: وصول رسالة العميل للنظام أهم من التحويل.
 */
export async function relayInboundToOwner(params: {
  conversationId: string;
  conversation: OwnableConversation & { clientName?: string; clientPhone?: string };
  text: string;
  line?: OfficialLineId;
}): Promise<boolean> {
  if (!isRelayConfigured()) return false;
  const { conversation: conv, conversationId } = params;
  if (!isLocked(conv)) return false;

  const ownerUid = conv.ownerModerator as string;
  const db = getAdminDb();

  // أونلاين = شايف الرسالة قدامه على الداشبورد. تحويلها لواتساب وقتها إزعاج
  // مش خدمة — وهو بالظبط اللي بيخلي الناس تكتم الخط وتفوّت اللي مهم.
  const presence = await db.collection('moderator_presence').doc(ownerUid).get().catch(() => null);
  if (isLiveOnline(presence?.exists ? presence.data() : null)) return false;

  const userSnap = await db.collection('users').doc(ownerUid).get().catch(() => null);
  // ⚠️ **أرقام بس** — `sendWahaText` بتبني `${phone}@c.us` من غير أي تنضيف.
  // `safeNormalizePhone` بترجّع E.164 بعلامة زائد (`+201…`)، فتمرير الناتج زي ما
  // هو كان بيولّد `+201…@c.us` — معرّف غير صالح، وWAHA بترجّع HTTP 500 بخطأ
  // puppeteer غامض مالوش أي علاقة بالسبب. باقي الكود (نظام الحضور) بيمرّر
  // `emp.digits` أصلاً؛ ده كان الفرق الوحيد.
  const phone = safeNormalizePhone(userSnap?.data()?.phoneNumber as string | undefined)?.replace(/\D/g, '');
  if (!phone) {
    console.warn(`[owner-relay] ${ownerUid} مالوش رقم واتساب — الرسالة مش هتتحوّل`);
    return false;
  }

  const clientName = conv.clientName || 'عميل';
  // معرّف المحادثة **هو** رقم العميل بالأرقام (`stripPlus(waId)`)، فهو البديل
  // الصحيح لو `clientPhone` ناقص على مستند قديم. من غير البديل ده كان رد
  // المودريتور هيتبعت لسلسلة فاضية ويفشل بصمت.
  const clientPhone = conv.clientPhone || conversationId;

  // الهدف اتغيّر؟ لازم نقوله صراحة قبل ما يرد.
  const targetRef = db.collection(RELAY_TARGETS_COLLECTION).doc(ownerUid);
  const prevTarget = (await targetRef.get().catch(() => null))?.data() as RelayTarget | undefined;
  const line = params.line || 'cveeez';
  const switched = prevTarget?.conversationId !== conversationId || (prevTarget?.line || 'cveeez') !== line;

  const header = switched
    ? `📩 رسالة من عميلك *${clientName}*${line === 'promptmaster' ? ' (برومبت ماستر)' : ''}\n_(ردّك على الرسالة دي هيروح له. لتغيير العميل افتح الداشبورد.)_`
    : `📩 *${clientName}*`;

  // اسم السيشن بيتحل وقت الإرسال مش من متغير البيئة مباشرة: أسماء WAHA عشوائية
  // وبتتغيّر لما الرقم يترجع من لوحة البوابة، والاسم البايت بيرجّع 422 صامتة.
  // (اتكشف على الإنتاج — شوف `attendance/resolve-session.ts`.)
  const { resolveAttendanceSession } = await import('@/lib/attendance/resolve-session');
  const session = await resolveAttendanceSession();
  if (!session) {
    console.error('[owner-relay] مفيش سيشن صالح لخط الموظفين — الرسالة مش هتتحوّل');
    return false;
  }

  const sent = await sendWahaText(session, phone, `${header}\n\n${params.text}`)
    .catch((e) => { console.error('[owner-relay] send failed', e); return null; });
  if (!sent) return false;

  // الهدف بيتكتب **بعد** نجاح الإرسال. لو كتبناه قبل، رسالة فشلت كانت هتخلّي
  // رد المودريتور على الرسالة اللي قبلها يروح لعميل هو أصلاً ما شافش رسالته.
  await targetRef.set({
    uid: ownerUid,
    conversationId,
    clientName,
    clientPhone,
    line,
    updatedAt: Timestamp.now(),
    // ── سجل العملاء المستنيين رد من الموظف ده ────────────────────────────────
    // `relay_targets` بيحمل **هدف واحد**. عميلين مختلفين بيبعتوا لنفس المودريتور
    // وهو بره: الهدف بيتغيّر للتاني، وردّه — اللي هو كاتبه للأول — كان بيروح
    // **للتاني**. يعني رسالة عميل تروح لعميل غيره. ده تسريب بيانات مش بس غلطة
    // توجيه.
    //
    // القايمة دي بتخلي `relayReplyToClient` يعرف إن فيه أكتر من واحد مستني،
    // فيرفض الرد ويقول للمودريتور يفتح الداشبورد. بتتفضّى أول ما يرد فعلاً.
    pending: FieldValue.arrayUnion(JSON.stringify({ id: conversationId, name: clientName, line })),
  }, { merge: true });

  return true;
}

export type RelayReplyResult =
  | { ok: true; conversationId: string; clientName: string }
  | { ok: false; reason: 'no-target' | 'stale-target' | 'send-failed' }
  | { ok: false; reason: 'ambiguous'; names: string[] };

/**
 * رد المودريتور من واتساب → العميل.
 *
 * بيتنادى من مسار الرسايل الواردة على خط الموظفين، **بعد** ما نظام الحضور يقول
 * إن الرسالة دي مش تسجيل حضور. الترتيب ده مهم: لو التحويل شاف الرسالة الأول،
 * كلمة «حاضر» كانت هتتبعت لعميل بدل ما تسجّل حضور.
 */
export async function relayReplyToClient(params: {
  uid: string;
  text: string;
}): Promise<RelayReplyResult> {
  const db = getAdminDb();
  const snap = await db.collection(RELAY_TARGETS_COLLECTION).doc(params.uid).get().catch(() => null);
  const target = snap?.exists ? (snap.data() as RelayTarget) : null;
  if (!target?.conversationId) return { ok: false, reason: 'no-target' };

  const ageMs = Date.now() - (target.updatedAt?.toMillis?.() ?? 0);
  if (ageMs > RELAY_TARGET_TTL_MS) return { ok: false, reason: 'stale-target' };

  // ⚠️ أكتر من عميل مستني رد من نفس المودريتور؟ ما ينفعش نخمّن.
  //
  // الهدف بيتحدّث لآخر واحد بعت، فلو ردّه كان مكتوب للأول كان هيروح للتاني —
  // رسالة عميل تروح لعميل غيره. الرفض هنا مكلّف شوية (المودريتور لازم يفتح
  // الداشبورد) بس البديل تسريب بيانات بين عملاء.
  const pendingRaw = Array.isArray(target.pending) ? target.pending : [];
  const pendingIds = new Set<string>();
  const pendingNames: string[] = [];
  for (const p of pendingRaw) {
    try {
      const o = JSON.parse(String(p)) as { id?: string; name?: string; line?: string };
      // نفس الرقم ممكن يبقى عميل على الخطين — دول عميلين مستنيين، مش واحد.
      const key = `${o.line || 'cveeez'}|${o.id}`;
      if (o.id && !pendingIds.has(key)) { pendingIds.add(key); pendingNames.push(o.name || o.id); }
    } catch { /* صف تالف — نتجاهله */ }
  }
  if (pendingIds.size > 1) {
    return { ok: false, reason: 'ambiguous', names: pendingNames.slice(0, 5) };
  }

  // بنبعت **وبنسجّل** — الاتنين. لو بعتنا لواتساب من غير تسجيل، الرسالة كانت
  // هتوصل للعميل من غير أي أثر في النظام: لا الإدارة تشوفها، ولا التقارير
  // تعدّها، ولا المودريتور يلاقيها لما يفتح الداشبورد فيرد نفس الكلام تاني.
  try {
    const line = target.line || 'cveeez';
    const { saveOutboundMessage } = await import('./messages');
    const waMessageId = line === 'promptmaster'
      ? await (await import('@/lib/whatsapp-sales-api')).salesSendTextMessage(target.clientPhone, params.text)
      : await (await import('@/lib/whatsapp-api')).sendTextMessage(target.clientPhone, params.text);
    await saveOutboundMessage({
      to: target.clientPhone,
      type: 'text',
      content: { text: params.text },
      waMessageId,
      // منسوبة للمودريتور نفسه — هو اللي كتبها فعلاً، فبتتحسب رد بشري وبتمسح
      // علامة الانتظار عن العميل زي أي رد من الداشبورد.
      sentBy: params.uid,
      clientName: target.clientName,
      line,
    });
  } catch (e) {
    console.error('[owner-relay] reply send failed', e);
    return { ok: false, reason: 'send-failed' };
  }

  // الرد وصل → الانتظار خلص. من غير التفضية دي، القايمة كانت هتكبر لحد ما
  // أي رد بعد كده يترفض بـambiguous للأبد.
  await snap!.ref.update({ pending: [] }).catch(() => {});

  return { ok: true, conversationId: target.conversationId, clientName: target.clientName };
}
