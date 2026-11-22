/**
 * «الرسالة الأولى» — الوصول لناس كلّموا القناة **الرسمية** من أرقام البوابة.
 *
 * ═══ اقرا ده قبل ما تلمس أي حاجة هنا ═══
 *
 * ده **نوع مختلف** من الخطر، مش درجة أعلى من نفس الخطر.
 *
 * الحملة العادية بتبعت لناس كلّموا **نفس الرقم ده** — الرقم موجود في محادثاتهم،
 * والرسالة بتقع في خيط قايم. ده أدفى نمط ممكن.
 *
 * الملف ده بيبعت لناس كلّموا رقمنا **الرسمي** ومعندهمش أي تاريخ مع رقم البوابة.
 * عندهم، ده **رقم مجهول** بيبعت كلام تجاري — وده حرفيًا أعلى سلوك خطورة في كل
 * أدبيات حظر واتساب، والبلاغات هي إشارة الحظر رقم واحد. عتبة 2% حظر كفاية
 * لتدمير تقييم رقم.
 *
 * التخفيفات هنا **مش اختيارية** وكل واحدة بتردّ على السبب ده:
 *
 *  1. **سطر تعريف إجباري** بيتحط قبل أي نص (`FIRST_CONTACT_INTRO`) وبيقول إحنا
 *     مين وإن العميل كلّمنا قبل كده على الرقم الرسمي. ده اللي بيحوّل «رقم مجهول»
 *     لـ«حد من شركة أنا كلّمتها» — وهو الفرق بين بلاغ وتعرّف.
 *  2. **سقف يومي منفصل** للرسايل الأولى، **بره** السقف العادي. رقم بيعمل 30 رد
 *     + 8 رسايل أولى، مش 38 مخلوطين — لأن الـ38 كلهم لو أولى ده انتحار.
 *  3. **تسخين إجباري**: رقم لسه بادئ بياخد 3/يوم، وبيوصل للسقف الكامل على
 *     أسبوعين. ده مطابق للتوصيات المنشورة (10-30 رسالة أولى/يوم في أول أيام).
 *  4. **استبعاد أي حد عنده تاريخ مع رقم البوابة** — لأنه ساعتها مش «أولى» أصلاً
 *     والحملة العادية هي الأنسب ليه.
 */

import { getAdminDb } from '@/lib/firebase-admin';
import { isSanadExcluded } from '../sanad/gateway/ownership';
import { Timestamp } from 'firebase-admin/firestore';
import { normalizePhoneForConversationId, buildGatewayConversationId } from './normalize';
import { cleanFirstName } from './campaign-template';
import { loadGlobalExclusionSets, loadOwnAddressKeys, ACTIVE_CONVERSATION_MS, extractPhoneFromDisplayName } from './campaign-audience';
import type { CampaignAudienceEntry, CampaignAudienceResult, AudienceExclusionReason } from '../types/gateway-campaigns';

/**
 * السطر اللي بيتحط قبل **كل** رسالة أولى — مش قابل للتعديل من الواجهة عن قصد.
 *
 * لو الأدمن قدر يشيله، أول حملة أولى هتتحول لرسالة من رقم مجهول، وده اللي
 * الملف ده كله موجود عشان يمنعه.
 */
export const FIRST_CONTACT_INTRO =
  'معاك فريق cveeez 👋 حضرتك كنت تواصلت معانا قبل كده على رقمنا الرسمي، وده رقم زميلك في الفريق.';

/**
 * ⚠️⚠️ حد معروف — اقراه قبل ما توسّع فوق 50 مستلم ⚠️⚠️
 *
 * إحنا بنبعت لـ`<رقم>@c.us`، بس **رد العميل بيرجع من عنوان `@lid`** (واتساب حوّل
 * العنونة، و WAHA بيرد `pn: null` لمعظم الـlids — شوف `normalize.ts`). يعني:
 *
 *   بنبعت على مفتاح:  {session}__201xxxxxxxx
 *   الرد بيفتح مفتاح: {session}__lid_9988xxxx      ← **مفتاح تاني خالص**
 *
 * والنتيجة على الرسايل الأولى تحديدًا (لأن كل مستلم فيها جديد بالتعريف):
 *   • الرد مش هيتنسب للحملة (`repliedAt` مش هيتكتب) → إحصائية الردود هتقل
 *   • سياق الحملة (`lastCampaign`) مكتوب على مفتاح الرقم، والـAI هيقرا من مفتاح
 *     الـlid → **الـAI مش هيفهم لما العميل يرد «٢»**
 *   • «قف» هيتسجّل على خيط الـlid، فإلغاء الإرسالات المستنية بالمفتاح ممكن يفوّت
 *
 * ده **مش عيب اتعمل هنا** — هو نتيجة بنيوية لتحوّل عنونة واتساب، وبيحصل لأي
 * رسالة صادرة لرقم مالوش خيط قايم. بس الرسايل الأولى بتخليه **منهجي** بدل ما
 * يكون استثناء.
 *
 * التخفيف المطبّق: `handleCampaignInbound` بتدوّر بالرقم كمان مش بمفتاح المحادثة
 * بس (شوف `campaign-replies.ts`). ده بيغطي الحالة اللي WAHA بيعرف فيها الرقم.
 * اللي فاضل (lid بلا رقم) لسه مكشوف — **وده سبب إضافي إن التجربة الأولى تبقى
 * 50 مستلم وتتراجع بالإيد قبل أي توسّع**.
 */

/** أقصى سقف يومي للرسايل الأولى لكل رقم — حتى بعد التسخين الكامل. */
export const FIRST_CONTACT_MAX_DAILY = 10;

/** جدول التسخين: كام رسالة أولى مسموحة حسب عمر الرقم في النشاط ده. */
export function firstContactAllowance(daysActive: number, configured: number): number {
  const cap = Math.min(FIRST_CONTACT_MAX_DAILY, Math.max(1, configured));
  if (daysActive < 3) return Math.min(3, cap);
  if (daysActive < 7) return Math.min(5, cap);
  if (daysActive < 14) return Math.min(8, cap);
  return cap;
}

const FIRST_CONTACT_STATE = 'gateway_first_contact_state';

/**
 * بيحجز خانة «رسالة أولى» على رقم، بالتسخين والسقف اليومي.
 *
 * منفصل تمامًا عن `claimNumberSendSlot` (السقف العادي) — الاتنين لازم يعدّوا
 * قبل أي رسالة أولى، فالرقم بيتحاسب مرتين عن قصد.
 */
export async function claimFirstContactSlot(params: {
  session: string;
  configuredCap: number;
}): Promise<{ allowed: boolean; reason: string; allowance?: number; used?: number }> {
  const { session, configuredCap } = params;
  const db = getAdminDb();
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());

  try {
    const { FieldValue } = await import('firebase-admin/firestore');
    return await db.runTransaction(async (tx) => {
      const stateRef = db.collection(FIRST_CONTACT_STATE).doc(session);
      const snap = await tx.get(stateRef);
      const d = snap.data() || {};

      const startedAt = (d.startedAt as Timestamp | undefined)?.toMillis?.() ?? Date.now();
      const daysActive = Math.floor((Date.now() - startedAt) / 86_400_000);
      const allowance = firstContactAllowance(daysActive, configuredCap);

      const used = d.day === day ? ((d.count as number) || 0) : 0;
      if (used >= allowance) {
        return { allowed: false, reason: `first_contact_cap_${used}/${allowance}`, allowance, used };
      }

      tx.set(stateRef, {
        session,
        // أول حجز هو اللي بيبدأ عدّاد التسخين — ومبيتغيّرش بعد كده
        startedAt: snap.exists && d.startedAt ? d.startedAt : Timestamp.now(),
        day,
        count: d.day === day ? FieldValue.increment(1) : 1,
        updatedAt: Timestamp.now(),
      }, { merge: true });

      return { allowed: true, reason: 'ok', allowance, used: used + 1 };
    });
  } catch (e) {
    // مش عارفين → **مانبعتش**. الرسالة الأولى أخطر من إنها تتأجّل.
    console.error('[first-contact] slot claim failed — failing closed', e);
    return { allowed: false, reason: 'claim_error' };
  }
}

/** سقف قراءة من القناة الرسمية (10 آلاف محادثة — مانقراش الكل). */
const OFFICIAL_SCAN_LIMIT = 1500;

function emptyExclusions(): Record<AudienceExclusionReason, number> {
  return {
    group_or_broadcast: 0, own_company_number: 0, opted_out: 0, sanad: 0, active_recently: 0,
    campaign_recently: 0, staff_number: 0, open_task: 0, tier_filtered: 0,
    stale_activity: 0, duplicate: 0, no_address: 0, over_cap: 0,
  };
}

/**
 * بيبني جمهور «الرسالة الأولى» من محادثات القناة الرسمية.
 *
 * بيرجّع الأحدث نشاطًا الأول: الشخص اللي كلّمنا الشهر ده فاكرنا أكتر من اللي
 * كلّمنا من سنة، فاحتمال البلاغ عليه أقل بكتير.
 */
export async function buildFirstContactAudience(params: {
  /** جلسات البوابة اللي هتوزّع عليها (الحيّة بس). */
  sessions: Array<{ name: string; label: string }>;
  maxRecipients: number;
  /** أقصى عمر لآخر نشاط على القناة الرسمية (بالأيام). */
  lastActivityDays: number;
}): Promise<CampaignAudienceResult> {
  const db = getAdminDb();
  const excluded = emptyExclusions();
  const warnings: string[] = [];
  const entries: CampaignAudienceEntry[] = [];
  let scanned = 0;

  if (params.sessions.length === 0) {
    return { entries, excluded, scanned, warnings: ['مفيش رقم بوابة شغّال'] };
  }

  const [globals, own] = await Promise.all([loadGlobalExclusionSets(), loadOwnAddressKeys()]);

  // كل الأرقام اللي ليها **أي** خيط على البوابة — دول مش «أولى» أصلاً
  const gatewayPhones = new Set<string>();
  const sanadPhones = new Set<string>();
  try {
    // ⚠️ القراءة دي بتكلّف قراءة لكل محادثة بوابة (926 دلوقتي). `select()` بتقلّل
    // حجم البيانات **مش** عدد القراءات المحسوبة. والسقف هنا حارس تكلفة: لو
    // اتخطّى، بنحذّر بصوت عالي بدل ما نكمّل بقايمة استبعاد ناقصة — لأن القايمة
    // الناقصة معناها إن حد بيكلمنا على البوابة يوصله «حضرتك كلمتنا على الرسمي».
    const GATEWAY_SCAN_CAP = 5000;
    const gw = await db.collection('gateway_conversations')
      .select('clientPhone', 'clientName', 'sanad').limit(GATEWAY_SCAN_CAP).get();
    for (const d of gw.docs) {
      const p = normalizePhoneForConversationId(d.data().clientPhone as string | undefined);
      if (p) gatewayPhones.add(p);
      if (isSanadExcluded(d.data())) {
        const sanadPhone = p ?? extractPhoneFromDisplayName(d.data().clientName as string | undefined);
        if (sanadPhone) sanadPhones.add(sanadPhone);
      }
    }
    if (gw.size >= GATEWAY_SCAN_CAP) {
      warnings.push(
        `⚠️ محادثات البوابة عدّت ${GATEWAY_SCAN_CAP} — قايمة الاستبعاد ناقصة، ` +
        'وممكن حد بيكلمنا على البوابة يوصله «رسالة أولى». راجع الكود قبل ما تكمّل.',
      );
    }
  } catch (e) {
    // من غير القايمة دي ممكن نبعت «رسالة أولى» لحد بيكلمنا على البوابة أصلاً —
    // ده مش خطر أمني بس مربك للعميل. نوقف بدل ما نخمّن.
    console.error('[first-contact] gateway phone set failed', e);
    return { entries, excluded, scanned, warnings: ['تعذّر قراءة محادثات البوابة — الجمهور اتلغى للأمان'] };
  }

  const cutoff = Timestamp.fromMillis(Date.now() - params.lastActivityDays * 86_400_000);
  let snap;
  try {
    snap = await db.collection('whatsapp_conversations')
      .where('lastMessageAt', '>=', cutoff)
      .orderBy('lastMessageAt', 'desc')
      .limit(OFFICIAL_SCAN_LIMIT)
      .get();
  } catch (e) {
    console.error('[first-contact] official scan failed', e);
    return { entries, excluded, scanned, warnings: ['تعذّر قراءة محادثات القناة الرسمية'] };
  }

  const now = Date.now();
  const seen = new Set<string>();
  let sessionIdx = 0;

  for (const doc of snap.docs) {
    scanned++;
    const c = doc.data() as Record<string, unknown>;
    const phone = normalizePhoneForConversationId((c.clientPhone as string) || doc.id);
    if (!phone) { excluded.no_address++; continue; }
    const key = `ph:${phone}`;

    if (seen.has(key)) { excluded.duplicate++; continue; }
    seen.add(key);

    // ⬅️ عنده خيط على البوابة = مش «أولى». الحملة العادية هي بتاعته.
    if (sanadPhones.has(phone)) { excluded.sanad++; continue; }
    if (gatewayPhones.has(phone)) { excluded.duplicate++; continue; }

    if (own.keys.has(key)) { excluded.own_company_number++; continue; }
    if (globals.staff.has(key)) { excluded.staff_number++; continue; }
    if (globals.optOuts.has(key)) { excluded.opted_out++; continue; }
    if (c.optedOut === true) { excluded.opted_out++; continue; }
    if (globals.openTasks.keys.has(key) || globals.openTasks.convIds.has(doc.id)) {
      excluded.open_task++; continue;
    }

    // محادثة شغالة على الرسمي = الرد بيروح هناك مجانًا، مالوش لازمة نفتح خيط تاني
    const lastMs = (c.lastMessageAt as Timestamp | undefined)?.toMillis?.() ?? 0;
    if (lastMs && now - lastMs < ACTIVE_CONVERSATION_MS) { excluded.active_recently++; continue; }

    const tags = Array.isArray(c.tags) ? (c.tags as string[]) : [];
    if (tags.some((t) => ['bad_client', 'spam', 'lost'].includes(t))) { excluded.tier_filtered++; continue; }

    // التوزيع بالدور على الأرقام — عشان مايبقاش رقم واحد شايل كل الرسايل الأولى
    const session = params.sessions[sessionIdx % params.sessions.length];
    sessionIdx++;

    const rawName = (c.clientName as string) || null;
    entries.push({
      conversationId: buildGatewayConversationId(session.name, phone),
      address: phone,
      phone,
      name: cleanFirstName(rawName),
      rawName,
      sessionAssigned: session.name,
      numberLabel: session.label,
      tier: 'inbound_last', // كلّمنا على الرسمي — دليل تفاعل حقيقي
      lastActivityMs: lastMs || null,
      known: false,
    });

    if (entries.length >= params.maxRecipients) break;
  }

  // التحذير ده بس لما نكون **خلّصنا** الدفعة ولسه عايزين أكتر — مش لما نكون
  // وقفنا عند السقف المطلوب. الأول معناه «فيه ناس مشوفناهمش»، والتاني معناه
  // «خلاص لقينا العدد» — وخلطهم بيخلي التحذير يظهر دايمًا فيتجاهله المستخدم.
  if (snap.size >= OFFICIAL_SCAN_LIMIT && entries.length < params.maxRecipients) {
    warnings.push(`اتفحص أحدث ${OFFICIAL_SCAN_LIMIT} محادثة رسمية بس — فيه ناس أقدم مشوفناهمش.`);
  }
  warnings.push(
    '⚠️ دي **رسايل أولى**: الناس دي عمرها ما كلّمت رقم البوابة. سطر تعريف إجباري ' +
    'بيتحط قبل نص العرض، والسقف اليومي منفصل ومحدود بالتسخين.',
  );

  return { entries, excluded, scanned, warnings };
}
