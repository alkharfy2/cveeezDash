/**
 * «الرقم ده فين في النظام؟» — تشخيص رقم عميل عبر كل القنوات.
 *
 * الحالة اللي الملف ده اتعمل عشانها (سبتمبر 2026): عميل بيقول إنه بيكلمنا،
 * والمودريتور بيدوّر عليه في الإنبوكس وما بيلاقيهوش. «مش لاقيينه» ممكن تكون
 * **ست حاجات مختلفة تمامًا**، وكل واحدة ليها حل مختلف:
 *
 *   1. المحادثة موجودة بس بتاعة زميل → الحصرية بتخفيها (البحث بالرقم بيكسر
 *      الحصرية، بس البحث بالاسم لأ).
 *   2. المحادثة موجودة بس **بره نافذة الأحدث** (400 على الويب / من امبارح على
 *      الموبايل) → مش هتبان في القايمة أصلاً.
 *   3. المحادثة على قناة تانية (بوابة / ماسنجر) والمودريتور واقف على فلتر قناة.
 *   4. الرسايل وصلت لكن مستند المحادثة مش موجود (فشل كتابة قديم).
 *   5. الرسالة في **الحجر الصحي** بتاع البوابة (`gateway_quarantine`) — رقم
 *      وصل كـ@lid ومعرفناش نحوّله لرقم حقيقي، فمحدش شافه خالص.
 *   6. مفيش أي أثر → الرسايل مش بتوصل من أساسه (ويب هوك / جلسة بوابة واقعة).
 *
 * الراوت ده بيرد على الستة بالترتيب ده بالظبط بدل ما حد يخمّن.
 *
 * GET /api/admin/phone-lookup?phone=01067534992
 *
 * قراءة بحتة — مفيش أي كتابة. متاح لأي operator: ده بحث **برقم**، وهو نفس
 * الاستثناء المسموح بيه في `/api/whatsapp/search` (العميل بيتصل والمودريتور
 * محتاج يلاقيه حتى لو المحادثة بتاعت زميله). وبيقبل كمان سر السيرفر
 * (`CRON_SECRET` / `INTERNAL_API_SECRET`) عشان المالك يقدر يشغّله بـcurl من غير
 * ما يطلّع توكن من المتصفح — أداة تشخيص محدش يقدر يشغّلها مبتشخّصش حاجة.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireOperatorOrSecret } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { safeNormalizePhone } from '@/lib/phone';
import { Timestamp } from 'firebase-admin/firestore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** نافذة قايمة الإنبوكس على الويب — لازم تفضل مساوية لـ`LIST_LIMIT_DESKTOP`. */
const INBOX_WINDOW = 400;

/** سقف مسح الحجر الصحي. المفروض يكون صغير؛ لو كبر يبقى دي مشكلة لوحدها. */
const QUARANTINE_SCAN = 200;

interface Hit {
  channel: string;
  collection: string;
  id: string;
  clientName: string | null;
  owner: string | null;
  ownerName: string | null;
  ownerLocked: boolean;
  needsCoverage: boolean;
  coveredBy: string[];
  lastMessageAt: string | null;
  ageDays: number | null;
  /** كام محادثة أحدث منها في نفس المجموعة — ده اللي بيحدد لو هي بره النافذة. */
  newerCount: number | null;
  inInboxWindow: boolean | null;
  why: string[];
}

function toIso(ts: unknown): string | null {
  const t = ts as { toDate?: () => Date } | undefined;
  return t?.toDate ? t.toDate().toISOString() : null;
}

export async function GET(req: NextRequest) {
  const op = await requireOperatorOrSecret(req);
  if (op instanceof NextResponse) return op;

  const raw = (req.nextUrl.searchParams.get('phone') || '').trim();
  if (!raw) return NextResponse.json({ error: 'phone مطلوب' }, { status: 400 });

  const digits = raw.replace(/\D/g, '');
  if (digits.length < 8) {
    return NextResponse.json({ error: 'الرقم قصير أوي — 8 أرقام على الأقل' }, { status: 400 });
  }

  // الشكل القانوني: `safeNormalizePhone` بيتعامل مع +٢٠ و٠٠٢٠ و٠١… لكن مش مع
  // الرقم القومي من غير صفر (١٠٦٧…)، فبنكمّلها هنا بدل ما ننسخ النورمالايزر.
  const e164 = safeNormalizePhone(raw)
    ?? (digits.startsWith('1') ? safeNormalizePhone('0' + digits) : undefined);
  if (!e164) return NextResponse.json({ error: 'رقم غير صالح' }, { status: 400 });

  const bare = e164.slice(1);                 // 201067534992 — ده شكل الـdoc id
  const local = '0' + bare.slice(-10);        // 01067534992

  const db = getAdminDb();
  const hits: Hit[] = [];
  const notes: string[] = [];

  /** كام محادثة أحدث من دي في نفس المجموعة — عشان نعرف لو وقعت بره النافذة. */
  const rankOf = async (col: string, lastMessageAt: unknown): Promise<number | null> => {
    const ts = lastMessageAt as Timestamp | undefined;
    if (!ts?.toMillis) return null;
    try {
      const agg = await db.collection(col).where('lastMessageAt', '>', ts).count().get();
      return agg.data().count;
    } catch {
      return null;   // فهرس ناقص أو فشل مؤقت — مش سبب نوقف التشخيص كله
    }
  };

  const push = async (col: string, channel: string, id: string, c: Record<string, unknown>) => {
    const lastTs = c.lastMessageAt;
    const lastIso = toIso(lastTs);
    const ageDays = lastIso
      ? Math.round((Date.now() - new Date(lastIso).getTime()) / 86_400_000)
      : null;
    const newerCount = await rankOf(col, lastTs);
    const owner = (c.ownerLocked === true && c.ownerModerator)
      ? String(c.ownerModerator)
      : (c.assignedModerator ? String(c.assignedModerator) : null);
    const coveredBy = Array.isArray(c.coveredBy)
      ? (c.coveredBy as string[])
      : (typeof c.coveredBy === 'string' ? [c.coveredBy] : []);

    const why: string[] = [];
    if (!owner) {
      why.push('بلا صاحب — المفروض تبان لكل المودريتورز');
    } else if (owner === 'AI') {
      why.push('ماسكها الـAI — بتبان لكل المودريتورز لحد ما حد يرد');
    } else {
      why.push(`ملك ${c.assignedModeratorName || c.ownerModeratorName || owner} — بتبان **له هو بس** (حصرية)`);
      if (c.needsCoverage === true) why.push('مرفوع عليها needsCoverage → مفتوحة للتغطية لكل اللي على الشيفت');
      if (coveredBy.length > 0) why.push(`وكمان بيشوفها اللي غطّاها: ${coveredBy.join(', ')}`);
    }
    if (newerCount !== null && newerCount >= INBOX_WINDOW) {
      why.push(
        `⚠️ فيه ${newerCount} محادثة أحدث منها في نفس المجموعة — يعني وقعت **بره** نافذة `
        + `الـ${INBOX_WINDOW} بتاعت القايمة، ومش هتبان بالتصفّح خالص (بالبحث بس).`,
      );
    }
    if (ageDays !== null && ageDays >= 2) {
      why.push(`⚠️ آخر رسالة من ${ageDays} يوم — على الموبايل القايمة بتجيب امبارح والنهاردة بس.`);
    }

    hits.push({
      channel, collection: col, id,
      clientName: (c.clientName as string) || null,
      owner,
      ownerName: (c.assignedModeratorName as string) || (c.ownerModeratorName as string) || null,
      ownerLocked: c.ownerLocked === true,
      needsCoverage: c.needsCoverage === true,
      coveredBy,
      lastMessageAt: lastIso,
      ageDays,
      newerCount,
      inInboxWindow: newerCount === null ? null : newerCount < INBOX_WINDOW,
      why,
    });
  };

  // ── 1) القنوات اللي الـdoc id فيها هو الرقم نفسه ─────────────────────────
  for (const [col, channel] of [
    ['whatsapp_conversations', 'cveeez'],
    ['sales_whatsapp_conversations', 'promptmaster'],
  ] as const) {
    try {
      const snap = await db.collection(col).doc(bare).get();
      if (snap.exists) await push(col, channel, snap.id, snap.data() as Record<string, unknown>);
    } catch (e) {
      notes.push(`تعذّر قراءة ${col}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ── 2) البوابة والماسنجر — الـid مش الرقم، فبندوّر بالحقل ────────────────
  //    البوابة: `${session}__${phone}` · الماسنجر: PSID (وساعات من غير رقم خالص).
  for (const [col, channel] of [
    ['gateway_conversations', 'gateway'],
    ['messenger_conversations', 'messenger'],
  ] as const) {
    try {
      const snap = await db.collection(col)
        .where('clientPhone', 'in', [e164, bare, local]).limit(10).get();
      for (const d of snap.docs) await push(col, channel, d.id, d.data() as Record<string, unknown>);
    } catch (e) {
      notes.push(`تعذّر البحث في ${col}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ── 3) رسايل من غير محادثة ──────────────────────────────────────────────
  // لو فيه رسايل والمحادثة مش موجودة، يبقى الاستقبال شغال والكتابة هي اللي وقعت —
  // تشخيص مختلف تمامًا عن «مفيش أي أثر».
  let messagesWithoutConversation = 0;
  let lastMessageSeen: string | null = null;
  try {
    // بالـ`conversationId` مش بالـ`from`: ده الحقل اللي عليه فهرس مركّب مع
    // `timestamp` فعلاً (`conversationId ASC, timestamp DESC`)، و`from` مالوش —
    // فاستعلام عليه كان هيرجع FAILED_PRECONDITION ويولّع التشخيص كله من غير سبب.
    const msgs = await db.collection('whatsapp_messages')
      .where('conversationId', '==', bare)
      .orderBy('timestamp', 'desc').limit(5).get();
    if (!msgs.empty) {
      lastMessageSeen = toIso(msgs.docs[0].data().timestamp);
      if (hits.every(h => h.collection !== 'whatsapp_conversations')) {
        messagesWithoutConversation = msgs.size;
      }
    }
  } catch (e) {
    notes.push(`تعذّر البحث في whatsapp_messages: ${e instanceof Error ? e.message : String(e)}`);
  }

  // ── 4) الحجر الصحي بتاع البوابة ─────────────────────────────────────────
  // رسايل وصلت فعلاً ومحدش شافها. الرقم مش متخزّن كحقل (الـ@lid عمره ما اتحلّ)،
  // فبنفتّش في نص الحمولة عن أرقام العميل — دي الطريقة الوحيدة المتاحة.
  const quarantine: Array<{ id: string; reason: string; rawFrom: string; createdAt: string | null }> = [];
  let quarantineTotal = 0;
  try {
    const qs = await db.collection('gateway_quarantine')
      .orderBy('createdAt', 'desc').limit(QUARANTINE_SCAN).get();
    quarantineTotal = qs.size;
    for (const d of qs.docs) {
      const q = d.data() as { payload?: string; rawFrom?: string; reason?: string; createdAt?: unknown };
      const blob = `${q.payload ?? ''}${q.rawFrom ?? ''}`;
      if (blob.includes(bare) || blob.includes(local)) {
        quarantine.push({
          id: d.id,
          reason: q.reason ?? '',
          rawFrom: q.rawFrom ?? '',
          createdAt: toIso(q.createdAt),
        });
      }
    }
  } catch (e) {
    notes.push(`تعذّر قراءة gateway_quarantine: ${e instanceof Error ? e.message : String(e)}`);
  }

  // ── 5) العميل في مجموعة clients؟ ────────────────────────────────────────
  let clientId: string | null = null;
  try {
    const { findClientByPhone } = await import('@/lib/whatsapp/conversations');
    clientId = await findClientByPhone(e164);
  } catch { /* مش حرج للتشخيص */ }

  // ── الخلاصة ─────────────────────────────────────────────────────────────
  let verdict: string;
  if (hits.length === 0 && messagesWithoutConversation > 0) {
    verdict = 'الرسايل وصلت للنظام بس **مستند المحادثة مش موجود** — دي مشكلة كتابة، '
      + 'مش مشكلة بحث. العميل شبح: رسايله متخزّنة ومحدش يقدر يوصلها من الإنبوكس.';
  } else if (hits.length === 0 && quarantine.length > 0) {
    verdict = 'الرقم في **الحجر الصحي** بتاع البوابة: الرسالة وصلت كـ@lid ومعرفناش نحوّلها '
      + 'لرقم حقيقي، فما اتعملش لها محادثة ومحدش شافها. محتاجة تتعالج يدويًا.';
  } else if (hits.length === 0) {
    verdict = 'مفيش أي أثر للرقم ده في أي قناة — يعني المشكلة مش في البحث ولا في الحصرية: '
      + 'رسايله **مش بتوصل** أصلاً. شوف الويب هوك الرسمي وجلسات البوابة على WAHA، '
      + 'واتأكد إنه بيكلم رقم من أرقامنا الحالية مش رقم قديم اتشال.';
  } else {
    const hidden = hits.filter(h => h.inInboxWindow === false);
    const owned = hits.filter(h => h.owner && h.owner !== 'AI');
    verdict = `الرقم موجود في ${hits.length} محادثة. `
      + (hidden.length > 0
        ? `${hidden.length} منها بره نافذة القايمة (بتتلاقى بالبحث بس، مش بالتصفّح). `
        : '')
      + (owned.length > 0
        ? `${owned.length} منها ليها صاحب، فمابتبانش لباقي المودريتورز بحكم الحصرية.`
        : '');
  }

  return NextResponse.json({
    ok: true,
    input: raw,
    normalized: { e164, bare, local },
    verdict,
    hits,
    messagesWithoutConversation,
    lastMessageSeen,
    quarantine,
    quarantineScanned: quarantineTotal,
    clientId,
    notes,
  });
}
