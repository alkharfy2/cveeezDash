import { safeErrorDetail } from '@/lib/sanad/redact';
import { gatewayLogRef } from '@/lib/sanad/gateway/ids';
import { sendCampaignReplacement } from './campaign-replacement';
import { RecipientSuppressed, recipientSuppression } from './suppression';
import { getBrandRegistry } from '../brands/server';
/**
 * محرّك إرسال حملات البوابة — نبضة واحدة كل نداء كرون.
 *
 * ⚠️ ده الملف الوحيد في الميزة اللي **بيبعت لعملاء حقيقيين**. كل حارس هنا موجود
 * عشان سيناريو محدد، والتعليقات بتقول السيناريو ده إيه. متشيلش حارس من غير ما
 * تقرا سببه.
 *
 * القاعدة الحاكمة: **رسالة واحدة لكل نبضة**. مفيش حلقة إرسال، مفيش دفعات. النبضة
 * بتاخد مستلم واحد، تبعتله، وتقفل الباب لحد النبضة الجاية. ده اللي بيخلي الإيقاع
 * البشري مضمون حتى لو الكرون اتنده كذا مرة بالغلط.
 */

import { getAdminDb } from '@/lib/firebase-admin';
import { isSanadExcluded } from '../sanad/gateway/ownership';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import { sendWahaTextGuarded, sendWahaMedia, isWahaConfigured } from './waha-client';
import { saveGatewayOutboundMessage } from './save';
import { findLiveSessionForLabel, isSessionUnusableError, sessionStatusFromError } from './session-heal';
import {
  claimNumberSendSlot, cairoHour, cairoWeekday, recordGatewayAutoSend, recordGatewayAutoSendFailure,
} from './gateway-autosend';
import { renderCampaignMessage } from './campaign-template';
import { bumpCampaignStats, CAMPAIGNS_COLLECTION, RECIPIENTS_SUBCOLLECTION, setCampaignStatus } from './campaign-store';
import { ACTIVE_CONVERSATION_MS, CAMPAIGN_COOLDOWN_MS, loadGlobalExclusionSets, loadOwnAddressKeys, audienceKey } from './campaign-audience';
import { checkCampaignDelivery } from './campaign-delivery';
import { autoHaltReason } from './campaign-risk-rules';
import { ensureNumberStats, isLoggedOutStatus, loadSessionHealth, type SessionHealth } from './campaign-risk';
import { normalizePhoneForConversationId } from './normalize';
import type { GatewayCampaign, GatewayCampaignRecipient } from '../types/gateway-campaigns';

const PACER_COLLECTION = 'gateway_campaign_pacer';
const PACER_DOC = 'global';

/** أقصى عدد مستلمين نتخطاهم في نبضة واحدة قبل ما نسيب الباقي للنبضة الجاية. */
const MAX_SKIPS_PER_TICK = 8;
/** نسبة الفشل اللي بتوقف الحملة كلها — كارثة صامتة مايصحش تكمل. */
const FAILURE_RATE_HALT = 0.1;
/** أقل عدد محاولات قبل ما نحكم بنسبة الفشل (عشان أول فشلين مايوقفوش حملة سليمة). */
const FAILURE_RATE_MIN_SAMPLE = 10;

export interface TickResult {
  sent: number;
  skipped: number;
  failed: number;
  reason: string;
  campaignId?: string;
  session?: string;
}

const idle = (reason: string): TickResult => ({ sent: 0, skipped: 0, failed: 0, reason });

/**
 * نبضة واحدة. بترجّع سبب واضح لما ما تبعتش — التشخيص من غير لوج هو اللي بيخلي
 * حملة واقفة تعدّي يومين من غير ما حد ياخد باله.
 */
export async function runCampaignTick(): Promise<TickResult> {
  if (process.env.GATEWAY_CAMPAIGNS_DISABLED === 'true') return idle('env_kill_switch');
  if (!isWahaConfigured()) return idle('waha_not_configured');

  const db = getAdminDb();
  const pacerRef = db.collection(PACER_COLLECTION).doc(PACER_DOC);

  // ── 1) فحص مبدئي رخيص للإيقاع ────────────────────────────────────────────
  // قراءة واحدة بتوفّر باقي النبضة لما يكون لسه بدري. **مش** ضمانة — الضمانة
  // الحقيقية هي الحجز الذرّي في الخطوة 3.
  const pacerSnap = await pacerRef.get().catch(() => null);
  const pacer = (pacerSnap?.data() || {}) as { fleetNextSendAt?: number; lastBySession?: Record<string, number> };
  if ((pacer.fleetNextSendAt || 0) > Date.now()) {
    return idle(`fleet_gap_${Math.ceil(((pacer.fleetNextSendAt || 0) - Date.now()) / 1000)}s`);
  }

  // ── 2) الحملة اللي دورها ──────────────────────────────────────────────────
  // ⚠️ **من غير `orderBy`** عن قصد. `status == 'running'` + `orderBy('createdAt')`
  // بيطلب فهرس مركّب، ونشر الفهارس في المشروع ده خطوة يدوية بتتأخر — وكل مرة
  // اتأخرت، الكرون اللي محتاجها كان بيرمي 500 بصمت لأيام. فلتر مساواة واحد
  // بيشتغل بالفهرس التلقائي، والترتيب بيتعمل في الذاكرة: عدد الحملات الشغالة
  // بالعشرات كحد أقصى (حملة واحدة لكل رقم)، فالترتيب هنا مجاني عمليًا.
  const runningSnap = await db
    .collection(CAMPAIGNS_COLLECTION)
    .where('status', '==', 'running')
    .limit(25)
    .get();
  if (runningSnap.empty) return idle('no_running_campaigns');

  // الأقدم الأول — الحملة اللي بدأت بدري تخلص الأول بدل ما الجديدة تزاحمها
  const runningDocs = runningSnap.docs.slice().sort((a, b) => {
    const am = (a.data().createdAt as Timestamp | undefined)?.toMillis?.() ?? 0;
    const bm = (b.data().createdAt as Timestamp | undefined)?.toMillis?.() ?? 0;
    return am - bm;
  });

  /** فحص التوصيل مرة واحدة لكل نبضة — بيكلّف نداءات WAHA. */
  let deliveryChecked = false;

  const hour = cairoHour();
  if (hour < 0) return idle('cairo_hour_unknown'); // مش عارفين الوقت → مانبعتش

  // حالة الأرقام مرة واحدة للنبضة (~6 مستندات). فشل القراءة = `null` = السلوك
  // القديم (نحاول نبعت ومسار الإصلاح بيتصرف) بدل ما النبضة كلها تقف.
  const health = await loadSessionHealth().catch((e) => {
    console.error('[campaign-engine] session health read failed', safeErrorDetail(e));
    return null;
  });

  for (const doc of runningDocs) {
   // حملة واحدة بترمي خطأ مايصحش تمنع باقي الحملات من الشغل في النبضة دي،
   // ومايصحش كمان تسيب فجوة الفليت محجوزة على الفاضي.
   try {
    const campaign = doc.data() as GatewayCampaign;
    if ((await getBrandRegistry()).find(b => b.id === campaign.brandId)?.status === 'stopped') continue;

    // ⚠️ الأسباب دي **لازم تتسجّل** قبل الـ`continue`.
    // أول حملة حقيقية اتشغّلت 21:43 (برّه نافذة 10–21)، فكل نبضة كانت بتعدّي من
    // هنا من غير ما تكتب حاجة — والواجهة فضلت تقول «شغالة · 0 اتبعت» من غير أي
    // تفسير، والمالك اضطر يسأل. السبب المعروض هو الفرق بين «واقفة» و«مستنية».
    const { start, end } = campaign.pacing.allowedHours;
    if (hour < start || hour >= end) {
      await recordTick(doc.ref, `outside_hours_${hour}_of_${start}-${end}`);
      continue;
    }
    if (campaign.pacing.allowedWeekdays?.length) {
      const wd = cairoWeekday();
      if (wd < 0 || !campaign.pacing.allowedWeekdays.includes(wd)) {
        await recordTick(doc.ref, 'outside_allowed_days');
        continue;
      }
    }
    const sessions = campaign.sessions || [];
    if (sessions.length === 0) {
      await recordTick(doc.ref, 'no_live_sessions');
      continue;
    }

    // ── الإيقاف التلقائي على مؤشرات الخطر ─────────────────────────────────
    // بيتحكم على **الفرق من آخر استئناف** لكل رقم (شوف campaign-risk-rules).
    // الحملات القديمة بتتحسب عدّاداتها مرة واحدة الأول.
    if (!campaign.numberStatsAt && (campaign.stats?.sent || 0) > 0) {
      campaign.numberStats = await ensureNumberStats(campaign).catch(() => campaign.numberStats);
    }
    const riskHalt = autoHaltReason(campaign.numberStats, campaign.riskBaseline);
    if (riskHalt) {
      await setCampaignStatus(campaign.id, 'halted', { haltedReason: riskHalt });
      await recordTick(doc.ref, 'auto_halted_risk');
      console.warn('[campaign-engine] auto-halted on risk', campaign.id, riskHalt);
      continue;
    }

    // ── رقم خرج من واتساب وسط الحملة = وقف الحملة كلها ────────────────────
    //
    // 19 سبتمبر: 501 و63 اتطردوا من واتساب والحملة **كمّلت** على 38 و99 بنفس
    // النص من نفس السيرفر (39 رسالة كمان) لحد ما المالك وقّفها بإيده. خروج رقم
    // وسط حملة هو أوضح إشارة حظر عندنا، والكلام ده بينطبق على الأرقام التانية.
    // الأرقام اللي كانت واقعة **لحظة الاستئناف** (الأدمن شافها ووافق) بتتخطى بس.
    const skipSessions = new Set<string>();
    if (health) {
      const known = new Set(campaign.knownDownLabels || []);
      const freshDown: string[] = [];
      const cameBack: string[] = [];
      for (const label of campaign.audience?.numberLabels || []) {
        const h = health.byLabel.get(label);
        if (!h) continue; // مش معروف (الجلسة اتمسحت؟) → مسار الإصلاح بيتصرف
        if (h.working) { if (known.has(label)) cameBack.push(label); continue; }
        if (isLoggedOutStatus(h.status) && !known.has(label)) freshDown.push(`${label} (${h.status})`);
      }
      if (freshDown.length) {
        await setCampaignStatus(campaign.id, 'halted', {
          haltedReason:
            `⛔ الرقم ${freshDown.join('، ')} خرج من واتساب وسط الحملة — ده غالبًا واتساب نفسه اللي فصله. ` +
            'الحملة وقفت على كل الأرقام. متعيدش ربطه قبل 24–48 ساعة، ولو هتكمّل شيله من الحملة بالتعديل.',
        });
        await recordTick(doc.ref, 'auto_halted_number_down');
        continue;
      }
      if (cameBack.length) {
        // رجع يشتغل → يتشال من «المعروف إنه واقع» عشان خروجه الجاي يوقف الحملة
        await doc.ref.update({ knownDownLabels: FieldValue.arrayRemove(...cameBack) }).catch(() => {});
      }
      for (const s of sessions) if (!sessionUsable(s, health)) skipSessions.add(s);
      if (skipSessions.size === sessions.length) {
        await recordTick(doc.ref, 'all_numbers_down');
        continue;
      }
    }

    // المستلمين اللي علقوا في «sending» بيرجعوا للطابور قبل أي حاجة
    await reapStuckClaims(campaign.id);
    // كشف البلوك: دفعة صغيرة كل نبضة. بيقف الحملة لو الرسايل مبقتش بتوصل —
    // ده الإنذار المبكر الوحيد اللي عندنا على إن الناس بتحظر الرقم.
    //
    // ⚠️ مرة واحدة في النبضة كلها، مش لكل حملة: اللفّة دي بتعدّي على كل الحملات
    // الشغالة، وكل فحص بيكلّف نداء WAHA. مع كام حملة شغالة، الفحوص لوحدها كانت
    // هتاكل الـ60 ثانية بتاعة النبضة قبل ما نبعت أي حاجة.
    if (!deliveryChecked) {
      deliveryChecked = true;
      await checkCampaignDelivery(campaign.id);
    }

    // ── 3) حجز فجوة الفليت **ذرّيًا** ────────────────────────────────────────
    //
    // ⚠️ الفحص في الخطوة 1 لوحده مش كفاية وده باگ حقيقي مش نظري: Vercel ممكن
    // ينده الكرون مرتين (إعادة محاولة، أو جدولة مزدوجة)، والاتنين يقروا نفس
    // `fleetNextSendAt` القديم ويعدّوا، فتطلع رسالتين ورا بعض من رقم شخصي —
    // وهو بالظبط نمط التسارع اللي الميزة دي كلها متبنية عشان تتجنبه.
    // الحجز هنا معاملة: بيقرا ويكتب في خطوة واحدة، فواحد بس بيكسب.
    // ⚠️ الفجوة **بتتقسّم على عدد الأرقام**، وده إصلاح لعيب تصميمي حقيقي:
    //
    // فيه فجوتين — واحدة على الرقم الواحد (اللي بتحمي من الحظر فعلاً، لأن الحظر
    // بينزل على الرقم) وواحدة على الفليت كله (بتمنع رشقة من كل الأرقام مرة واحدة
    // على نفس الـIP). النسخة الأولى كانت بتطبّق فجوة الفليت **ثابتة** مهما كان عدد
    // الأرقام، فإضافة أرقام مكانتش بتزوّد السرعة خالص — 4 أرقام كانت هتديك نفس
    // معدّل الرقم الواحد. وده خلّى العجلة الدوارة بلا فايدة عمليًا.
    //
    // القسمة بتخلي كل رقم يحافظ على إيقاعه البطيء الآمن، والفليت ككل يشتغل
    // بالتوازي. الأرضية 60 ثانية عشان مهما زادت الأرقام ما يحصلش رشقة.
    // الأرقام الواقعة مابتتحسبش: القسمة عليها كانت هتسرّع الأرقام الشغالة من غير داعي
    const activeNumbers = Math.max(1, sessions.length - skipSessions.size);
    const scaledMin = Math.max(60, Math.floor(campaign.pacing.minGapSec / activeNumbers));
    const scaledMax = Math.max(scaledMin, Math.floor(campaign.pacing.maxGapSec / activeNumbers));
    const gapSec = scaledMin + Math.floor(Math.random() * Math.max(1, scaledMax - scaledMin + 1));
    const wonFleetSlot = await claimFleetSlot(pacerRef, gapSec);
    if (!wonFleetSlot) return idle('fleet_gap_lost_race');

    // من هنا ورايح إحنا **الوحيدين** اللي بيبعتوا. أي خروج من غير إرسال لازم
    // يرجّع الفجوة، وإلا كل نبضة فاشلة بتأخّر الحملة عشر دقايق على الفاضي.
    let outcome: TickResult | null = null;
    for (let hop = 0; hop < sessions.length; hop++) {
      const idx = ((campaign.rotationIndex || 0) + hop) % sessions.length;
      const session = sessions[idx];

      const sessionBrand = (await db.collection('gateway_sessions').doc(session).get()).data()?.brandId;
      if (sessionBrand && sessionBrand !== campaign.brandId || (await getBrandRegistry()).find(b => b.id === sessionBrand)?.status === 'stopped') continue;
      if (skipSessions.has(session)) continue; // رقم واقع ومعروف — مستلميه بيستنوا
      const lastOnSession = pacer.lastBySession?.[session] || 0;
      if (lastOnSession && Date.now() - lastOnSession < campaign.pacing.perNumberMinGapSec * 1000) continue;

      try {
        outcome = await sendOneForSession(campaign, session, pacerRef, pacer);
      } catch (e) {
        // أي خطأ غير متوقع جوّه الإرسال: بنسجّله ونكمل للرقم اللي بعده بدل ما
        // نرمي الاستثناء لبرّه ونسيب فجوة الفليت محجوزة.
        console.error('[campaign-engine] session send threw', campaign.id, session, safeErrorDetail(e));
        outcome = { sent: 0, skipped: 0, failed: 0, reason: 'session_threw', campaignId: campaign.id, session };
      }
      if (outcome) {
        // خطوة العجلة بتتحرك بعد كل محاولة — عشان الرقم اللي بعت ما ياخدش الدور
        // تاني قبل باقي الأرقام، حتى لو الإرسال فشل.
        await doc.ref.update({ rotationIndex: (idx + 1) % sessions.length }).catch(() => {});
        break;
      }
      // مفيش مستلمين على الرقم ده — جرّب الرقم اللي بعده في نفس النبضة
    }

    // سبب آخر نبضة بيتسجّل على الحملة عشان الأدمن يشوف **ليه** واقفة.
    // من غيره، حملة مضبوطة غلط (سقف يومي خلص، أو فجوة الرقم أطول من فجوة
    // الفليت) بتفضل «شغالة» بصفر إرسال لساعات والواجهة مش بتقول أي حاجة.
    await recordTick(doc.ref, outcome?.reason ?? (skipSessions.size ? 'waiting_on_down_numbers' : 'no_recipients_ready'));

    if (outcome && outcome.sent > 0) return outcome;

    // مبعتناش: رجّع الفجوة عشان النبضة الجاية تلاقي الباب مفتوح
    await releaseFleetSlot(pacerRef);
    if (outcome) return outcome;

    // كل أرقام الحملة خلصت مستلمين → خلاص الحملة (لو مفيش حاجة معلّقة)
    await completeIfDrained(campaign);
   } catch (e) {
    console.error('[campaign-engine] campaign iteration threw', doc.id, safeErrorDetail(e));
    // الفجوة ممكن تكون اتحجزت قبل ما يرمي — بنرجّعها عشان النبضة الجاية ماتقفش
    await releaseFleetSlot(pacerRef);
   }
  }

  return idle('nothing_due');
}

/**
 * الجلسة دي ينفع تبعت؟ بالليبل مش بالاسم: رقم اتشال واترجع بياخد اسم جلسة جديد
 * والمستلمين لسه شايلين القديم — لو فيه جلسة WORKING بنفس الليبل، مسار الإصلاح
 * في الإرسال بيحوّل عليها. جلسة مش معروفة خالص = بنحاول (نفس السلوك القديم).
 */
function sessionUsable(session: string, health: SessionHealth): boolean {
  const s = health.bySession.get(session);
  if (!s) return true;
  if (s.status === 'WORKING') return true;
  return !!(s.label && health.byLabel.get(s.label)?.working);
}

/** بيسجّل نتيجة آخر نبضة على الحملة — تشخيص للأدمن من غير ما يفتح اللوجات. */
async function recordTick(ref: FirebaseFirestore.DocumentReference, reason: string): Promise<void> {
  try {
    await ref.update({ lastTickReason: reason, lastTickAt: Timestamp.now() });
  } catch {
    /* تشخيص — فشله مايوقفش الحملة */
  }
}

/**
 * حجز فجوة الفليت في معاملة واحدة. `true` معناها إحنا اللي كسبنا الدور.
 * بيدفع `fleetNextSendAt` للأمام **قبل** الإرسال — الاتجاه الآمن: أسوأ حالة
 * تأخير، مش رسالتين ورا بعض.
 */
async function claimFleetSlot(ref: FirebaseFirestore.DocumentReference, gapSec: number): Promise<boolean> {
  try {
    return await getAdminDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const next = (snap.data()?.fleetNextSendAt as number) || 0;
      if (next > Date.now()) return false;
      tx.set(ref, { fleetNextSendAt: Date.now() + gapSec * 1000, updatedAt: Timestamp.now() }, { merge: true });
      return true;
    });
  } catch (e) {
    // مش قادرين نتأكد إننا لوحدنا → مانبعتش. الفشل هنا مقفول عن قصد.
    console.error('[campaign-engine] fleet claim failed', safeErrorDetail(e));
    return false;
  }
}

/** بيرجّع الفجوة لما النبضة ما بعتتش حاجة. */
async function releaseFleetSlot(ref: FirebaseFirestore.DocumentReference): Promise<void> {
  try {
    await ref.set({ fleetNextSendAt: 0 }, { merge: true });
  } catch (e) {
    console.error('[campaign-engine] fleet release failed', safeErrorDetail(e));
  }
}

/**
 * المستلمين اللي اتحجزوا وماكملوش.
 *
 * الحجز بيحوّل الحالة لـ`sending` **قبل** الإرسال. لو العملية ماتت في النص
 * (مهلة Vercel، إعادة نشر، كراش)، المستلم بيفضل `sending` للأبد ومحدش بياخد باله
 * — الحملة بتقل واحد كل مرة من غير أي رسالة خطأ. بنرجّعهم للطابور بعد 15 دقيقة.
 *
 * الرقم ده أطول بكتير من أطول إرسال ممكن (~30ث)، فمستحيل نسحب مستلم من تحت
 * نبضة شغالة فعلاً.
 */
const STUCK_CLAIM_MS = 15 * 60 * 1000;

async function reapStuckClaims(campaignId: string): Promise<void> {
  try {
    const db = getAdminDb();
    const snap = await db
      .collection(CAMPAIGNS_COLLECTION).doc(campaignId)
      .collection(RECIPIENTS_SUBCOLLECTION)
      .where('status', '==', 'sending')
      .limit(20)
      .get();
    if (snap.empty) return;
    const cutoff = Date.now() - STUCK_CLAIM_MS;
    let requeued = 0;
    let recovered = 0;
    let unknown = 0;
    for (const d of snap.docs) {
      const data = d.data() as { claimedAt?: Timestamp; conversationId?: string };
      const claimedAt = data.claimedAt?.toMillis?.() ?? 0;
      if (claimedAt && claimedAt > cutoff) continue; // لسه في وقتها

      // ⚠️ **متعملش requeue على طول.** الحجز بيحصل قبل الإرسال، فالمستلم العالق
      // ممكن يكون واتساب **استلم رسالته فعلاً** والعملية ماتت قبل ما تسجّل النجاح.
      // إرجاعه للطابور ساعتها = رسالة تانية لنفس العميل، وهي أسوأ حاجة ممكن
      // نعملها. فبنسأل الأول: فيه رسالة صادرة على المحادثة دي بعد لحظة الحجز؟
      const delivered = await outboundExistsSince(data.conversationId, claimedAt);
      if (delivered === null) {
        // مش عارفين (فشل القراءة) → سيبه عالق لحد النبضة الجاية. الانتظار أأمن
        // من التخمين في الاتجاهين — بس لازم يبان في اللوج، وإلا مستلم عالق
        // بيفضل عالق للأبد من غير أي أثر.
        unknown++;
        continue;
      }
      if (delivered) {
        await d.ref.update({ status: 'sent', recoveredAt: Timestamp.now() }).catch(() => {});
        await bumpCampaignStats(campaignId, { pending: -1, sent: 1 });
        recovered++;
      } else {
        await d.ref.update({ status: 'pending', claimedAt: null }).catch(() => {});
        requeued++;
      }
    }
    if (requeued || recovered || unknown) {
      console.warn(`[campaign-engine] حجوزات عالقة في ${campaignId}: ${requeued} رجعوا للطابور، ${recovered} اتأكد إنهم اتبعتوا، ${unknown} مش متأكدين (هيتعادوا النبضة الجاية)`);
    }
  } catch (e) {
    console.error('[campaign-engine] reap failed', safeErrorDetail(e));
  }
}

/**
 * فيه رسالة صادرة على المحادثة دي بعد اللحظة الفلانية؟
 *  `true`  = اتبعتت فعلاً (المستلم العالق يتحسب ناجح)
 *  `false` = مفيش (آمن نرجّعه للطابور)
 *  `null`  = مش عارفين (فشل قراءة) — المنادي لازم يستنى، ما يخمّنش
 */
async function outboundExistsSince(conversationId: string | undefined, sinceMs: number): Promise<boolean | null> {
  if (!conversationId || !sinceMs) return null;
  try {
    const snap = await getAdminDb()
      .collection('gateway_messages')
      .where('conversationId', '==', conversationId)
      .where('timestamp', '>=', Timestamp.fromMillis(sinceMs - 60_000)) // هامش لفروق الساعة
      .limit(5)
      .get();
    return snap.docs.some((d) => (d.data() as { direction?: string }).direction === 'outbound');
  } catch (e) {
    console.error('[campaign-engine] outbound lookup failed', safeErrorDetail(e));
    return null;
  }
}

/** بيحاول يبعت لمستلم واحد على الرقم ده. `null` معناها مفيش مستلمين مستنيين. */
async function sendOneForSession(
  campaign: GatewayCampaign,
  session: string,
  pacerRef: FirebaseFirestore.DocumentReference,
  pacer: { lastBySession?: Record<string, number> },
): Promise<TickResult | null> {
  const db = getAdminDb();
  const recipientsRef = db
    .collection(CAMPAIGNS_COLLECTION).doc(campaign.id)
    .collection(RECIPIENTS_SUBCOLLECTION);

  let skipped = 0;
  for (let attempt = 0; attempt < MAX_SKIPS_PER_TICK; attempt++) {
    // ── حجز ذرّي: pending → sending ────────────────────────────────────────
    // القراءة والحجز في معاملة واحدة. لو نبضتين اشتغلوا بالتوازي (كرون اتنده
    // مرتين، أو إعادة محاولة من Vercel)، واحدة بس بتاخد المستلم. من غير ده،
    // العميل بياخد نفس الإعلان مرتين.
    const claimed = await db.runTransaction(async (tx) => {
      const q = recipientsRef
        .where('sessionAssigned', '==', session)
        .where('status', '==', 'pending')
        .limit(1);
      const snap = await tx.get(q);
      if (snap.empty) return null;
      const d = snap.docs[0];
      tx.update(d.ref, { status: 'sending', claimedAt: Timestamp.now() });
      return { ref: d.ref, data: d.data() as GatewayCampaignRecipient };
    }).catch((e) => {
      console.error('[campaign-engine] claim failed', safeErrorDetail(e));
      return null;
    });

    if (!claimed) return skipped > 0 ? { sent: 0, skipped, failed: 0, reason: 'all_skipped', campaignId: campaign.id, session } : null;

    const r = claimed.data;

    // ── إعادة التحقق **وقت الإرسال** ───────────────────────────────────────
    // الفلاتر اتطبقت وقت البناء، والبناء ممكن يكون بقاله أسبوع. العميل ممكن يكون
    // كلمنا امبارح، أو قال «قف»، أو بقى عنده مهمة. الفحص هنا هو اللي بيمنع
    // «إعلان وسط محادثة شغالة» — أسوأ حاجة الحملة دي ممكن تعملها.
    let skipReason: string | null;
    try { skipReason = await revalidateRecipient(r, campaign); }
    catch {
      await claimed.ref.update({ status: 'pending', claimedAt: null });
      return { sent: 0, skipped, failed: 0, reason: 'guards_unavailable', campaignId: campaign.id, session };
    }
    if (skipReason) {
      await claimed.ref.update({ status: 'skipped', skipReason, skippedAt: Timestamp.now() }).catch(() => {});
      await bumpCampaignStats(campaign.id, { pending: -1, skipped: 1 });
      skipped++;
      continue;
    }

    // ── الرسم **قبل** حجز الخانة ───────────────────────────────────────────
    // رسم فاضي معناه تخطي، ومايصحش تخطي ياكل من رصيد الرقم اليومي.
    // بالباقي (modulo) مش بالفهرس المباشر: التعديل ممكن يقلّل عدد العروض، والمستلم
    // اللي كان على «عرض 3» من 3 لو اتشال كان هيقع على العرض الأول دايمًا ويبوّظ
    // التوزيع العادل. الباقي بيوزّعهم تاني بالتساوي على العروض اللي فضلت.
    const V = campaign.variants.length || 1;
    const variant = campaign.variants[(r.variantIndex || 0) % V] || campaign.variants[0];
    const S = campaign.salutations.length;
    const salutation = S ? campaign.salutations[(r.salutationIndex || 0) % S] : null;
    const rendered = renderCampaignMessage({
      variant,
      salutation,
      // الاسم الخام بيتنضّف جوه الراسم — بنمرره زي ما هو عشان منطق التنضيف
      // يفضل في مكان واحد.
      rawName: (r as GatewayCampaignRecipient & { rawName?: string | null }).rawName ?? r.name,
      seed: r.seed,
    });
    if (!rendered.text) {
      await claimed.ref.update({ status: 'skipped', skipReason: 'empty_render' }).catch(() => {});
      await bumpCampaignStats(campaign.id, { pending: -1, skipped: 1 });
      skipped++;
      continue;
    }

    // ── رسالة أولى: سطر تعريف إجباري + سقف منفصل ───────────────────────────
    //
    // المستلم ده عمره ما كلّم الرقم ده. من غير سطر التعريف، هو بيشوف **رقم
    // مجهول** بيبعتله كلام تجاري — وده أعلى سلوك خطورة في أدبيات حظر واتساب،
    // والبلاغات هي إشارة الحظر رقم واحد. السطر مش قابل للتعديل من الواجهة عن قصد.
    // سطر التعريف بيتحط دلوقتي (رسم بس، مفيش حجز) — الحجز بعد الخانة العادية.
    const isFirstContact = (r as GatewayCampaignRecipient).isFirstContact === true;
    let messageText = rendered.text;
    if (isFirstContact) {
      const { FIRST_CONTACT_INTRO } = await import('./campaign-first-contact');
      messageText = `${FIRST_CONTACT_INTRO}\n\n${rendered.text}`;
    }

    // ── حجز خانة الرقم — آخر خطوة قبل الإرسال ───────────────────────────────
    //
    // الترتيب ده مقصود: العدّاد اليومي مشترك مع الـAI، ولو حجزناه قبل التحقق
    // والرسم، كل نبضة على مستلم متخطّي أو قالب فاضي كانت بتاكل من رصيد الرقم من
    // غير ما تبعت حاجة — فالرقم يوصل لسقفه وهو مبعتش.
    const slot = await claimNumberSendSlot({
      session,
      dailyCap: campaign.pacing.perNumberDailyCap,
      minGapMs: campaign.pacing.perNumberMinGapSec * 1000,
      kind: 'campaign',
    });
    if (!slot.allowed) {
      // رجّع المستلم للطابور: هو صالح، الرقم بس هو اللي مش فاضي دلوقتي
      await claimed.ref.update({ status: 'pending', claimedAt: null }).catch(() => {});
      return { sent: 0, skipped, failed: 0, reason: `slot_denied_${slot.reason}`, campaignId: campaign.id, session };
    }

    // ── خانة «الرسالة الأولى» — **بعد** الخانة العادية ───────────────────────
    //
    // ⚠️ الترتيب ده مهم: خانة الرسالة الأولى هي أندر مورد عندنا (3-10 في اليوم
    // للرقم كله). لو حجزناها قبل الخانة العادية، أي رفض من العادية (سقف يومي،
    // فجوة الرقم) كان بياكل خانة أولى من غير ما تتبعت أي رسالة — يعني يوم كامل
    // من رصيد التسخين يضيع على نبضات مرفوضة.
    if (isFirstContact) {
      const { claimFirstContactSlot } = await import('./campaign-first-contact');
      const fc = await claimFirstContactSlot({
        session,
        configuredCap: campaign.audience.firstContactDailyCap ?? 5,
      });
      if (!fc.allowed) {
        await claimed.ref.update({ status: 'pending', claimedAt: null }).catch(() => {});
        return { sent: 0, skipped, failed: 0, reason: `fc_${fc.reason}`, campaignId: campaign.id, session };
      }
    }

    const imageUrl = variant.imageUrl || campaign.imageUrl || null;
    let messageId: string | null = null;
    let sentSession = session;
    const skipBeforeTransport = async () => {
      let reason: string | null;
      try {
        const c = (await db.collection('gateway_conversations').doc(r.conversationId).get()).data();
        reason = isSanadExcluded(c) ? 'sanad' : c?.optedOut === true || c?.campaignOptedOut === true ? 'opted_out' : null;
        if (!reason && (await recipientSuppression({ collection: 'gateway_conversations', conversationId: r.conversationId, to: r.phone ?? undefined, campaign: true })).suppressed) reason = 'opted_out';
      } catch { throw new Error('campaign_exclusions_unavailable'); }
      if (!reason) return false;
      await claimed.ref.update({ status: 'skipped', skipReason: reason, skippedAt: Timestamp.now() }).catch(() => {});
      await bumpCampaignStats(campaign.id, { pending: -1, skipped: 1 });
      skipped++;
      return true;
    };

    const beforeSend = async () => { if (await skipBeforeTransport()) throw new RecipientSuppressed(); return true; };
    try {
      if (await skipBeforeTransport()) continue;
      messageId = await deliver(session, r.address, messageText, imageUrl, beforeSend);
    } catch (e) {
      if (e instanceof RecipientSuppressed) continue;
      if (e instanceof Error && e.message === 'campaign_exclusions_unavailable') {
        await claimed.ref.update({ status: 'pending', claimedAt: null });
        return { sent: 0, skipped, failed: 0, reason: 'guards_unavailable', campaignId: campaign.id, session };
      }
      // شيل رقم وضيفه تاني = اسم جلسة جديد، والمستلمين لسه شايلين القديم. بندوّر
      // على الجلسة الحيّة بنفس الليبل بدل ما نفشل الحملة كلها. نفس الشيء لو
      // الجلسة موجودة بس خرجت من واتساب (SCAN_QR_CODE/FAILED).
      if (isSessionUnusableError(e)) {
        const live = await findLiveSessionForLabel(r.numberLabel, session);
        if (live) {
          try {
            if (await skipBeforeTransport()) continue;
            const replacement = await sendCampaignReplacement({ session: live,
              dailyCap: campaign.pacing.perNumberDailyCap, minGapMs: campaign.pacing.perNumberMinGapSec * 1000,
              firstContact: isFirstContact, firstContactCap: campaign.audience.firstContactDailyCap ?? 5,
              beforeSend: async () => !await skipBeforeTransport(),
              send: actual => deliver(actual, r.address, messageText, imageUrl, beforeSend) });
            if (!replacement.sent) {
              if (replacement.skipped) continue;
              await claimed.ref.update({ status: 'pending', claimedAt: null });
              return { sent: 0, skipped, failed: 0, reason: replacement.reason, campaignId: campaign.id, session: live };
            }
            messageId = replacement.messageId;
            sentSession = live;
          } catch (e2) {
            if (e2 instanceof RecipientSuppressed) continue;
            if (e2 instanceof Error && e2.message === 'campaign_exclusions_unavailable') {
              await claimed.ref.update({ status: 'pending', claimedAt: null });
              return { sent: 0, skipped, failed: 0, reason: 'guards_unavailable', campaignId: campaign.id, session: live };
            }
            return await failRecipient(claimed.ref, campaign, session, e2, skipped);
          }
        } else {
          // الرقم خرج من واتساب ومفيش بديل. المستلم **صالح** — الرقم هو اللي
          // واقع — فبيرجع للطابور بدل «فشل» (الـ13 فشل في حملة 19 سبتمبر كانوا
          // كلهم كده، وكانوا بيرفعوا نسبة الفشل على الفاضي). والحملة بتقف: نفس
          // منطق «رقم خرج وسط الحملة» في النبضة، بس هنا حالة الجلسة المتخزّنة
          // كانت لسه بتقول WORKING.
          await claimed.ref.update({ status: 'pending', claimedAt: null }).catch(() => {});
          const st = sessionStatusFromError(e) || 'غير متاح';
          await setCampaignStatus(campaign.id, 'halted', {
            haltedReason:
              `⛔ الرقم «${r.numberLabel || session}» خرج من واتساب وسط الحملة (${st}) — الحملة وقفت على كل الأرقام. ` +
              'متعيدش ربطه قبل 24–48 ساعة، ولو هتكمّل شيله من الحملة بالتعديل.',
          });
          return { sent: 0, skipped, failed: 0, reason: 'auto_halted_number_down', campaignId: campaign.id, session };
        }
      } else {
        return await failRecipient(claimed.ref, campaign, session, e, skipped);
      }
    }

    // ── نجح الإرسال ────────────────────────────────────────────────────────
    await claimed.ref.update({
      status: 'sent',
      providerMessageId: messageId || null,
      sentAt: Timestamp.now(),
      error: null,
    }).catch(() => {});
    await bumpCampaignStats(campaign.id, { pending: -1, sent: 1 }, {
      label: r.numberLabel || sentSession,
      deltas: { sent: 1 },
    });
    // «فشل متتالي» لازم يتصفّر بالنجاح — من غيرها 3 أعطال متفرقة في يوم (مش
    // ورا بعض) كانت بتوقف الرقم 6 ساعات، والإيقاف ده بيوقف الـAI على الرقم كمان.
    await recordGatewayAutoSend(sentSession, r.conversationId).catch(() => {});

    // المرآة المحلية: الرسالة تظهر في الإنبوكس زي أي رسالة صادرة.
    // `sentBy` منتهي بـ`-system` عن قصد → `isHumanSender` بترجّع false، فالحملة
    // مبتخطفش ملكية المحادثة من المودريتور.
    try {
      await saveGatewayOutboundMessage({
        session: sentSession,
        brandId: campaign.brandId,
        customerPhone: normalizePhoneForConversationId(r.phone),
        customerLid: r.address.includes('@lid') ? r.address : null,
        conversationId: r.conversationId,
        text: messageText,
        providerMessageId: messageId || '',
        sentBy: 'campaign-system',
        sentByName: `حملة: ${campaign.name}`,
        ...(imageUrl ? { mediaType: 'image' as const, mediaUrl: imageUrl, caption: messageText } : {}),
      });
    } catch (e) {
      console.error('[campaign-engine] outbound mirror failed (message WAS delivered)', safeErrorDetail(e));
    }

    // سياق الحملة على المحادثة: من غيره الـAI مش هيفهم لما العميل يرد «٢».
    try {
      await db.collection('gateway_conversations').doc(r.conversationId).set({
        lastCampaign: {
          id: campaign.id,
          name: campaign.name,
          variantIndex: r.variantIndex,
          buttons: variant.buttons || [],
          sentAt: Timestamp.now(),
        },
      }, { merge: true });
    } catch (e) {
      console.error('[campaign-engine] lastCampaign write failed', safeErrorDetail(e));
    }

    await advancePacer(pacerRef, campaign, sentSession, pacer);
    return { sent: 1, skipped, failed: 0, reason: 'sent', campaignId: campaign.id, session: sentSession };
  }

  return { sent: 0, skipped, failed: 0, reason: 'skip_budget_exhausted', campaignId: campaign.id, session };
}

/** بيبعت نص أو صورة+كابشن. رسالة واحدة في الحالتين — أقل إرسال = أقل إشارة سبام. */
async function deliver(session: string, address: string, text: string, imageUrl: string | null, beforeSend: () => Promise<boolean>): Promise<string | null> {
  if (imageUrl) {
    // النوع من الامتداد: كان ثابت image/jpeg، وصورة PNG بنوع JPEG ممكن توصل
    // مكسورة. الرفع بيقبل jpg/png بس (webp بيتعرض ستيكر في واتساب).
    const isPng = /\.png$/i.test(imageUrl.split('?')[0]);
    return sendWahaMedia(
      session, address, 'image', imageUrl,
      isPng ? 'offer.png' : 'offer.jpg', isPng ? 'image/png' : 'image/jpeg', text,
      { beforeSend: async () => { await beforeSend(); } },
    );
  }
  const result = await sendWahaTextGuarded(session, address, text, beforeSend);
  if (result !== null && typeof result === 'object') throw new RecipientSuppressed();
  return result;
}

async function failRecipient(
  ref: FirebaseFirestore.DocumentReference,
  campaign: GatewayCampaign,
  session: string,
  err: unknown,
  skipped: number,
): Promise<TickResult> {
  const message = err instanceof Error ? err.message.slice(0, 300) : 'send failed';
  console.error('[campaign-engine] send failed', campaign.id, session, gatewayLogRef(message));
  await ref.update({ status: 'failed', error: message, failedAt: Timestamp.now() }).catch(() => {});
  await bumpCampaignStats(campaign.id, { pending: -1, failed: 1 });
  // نفس عدّاد الفشل اللي بيوقف الـAI — 3 فشل متتالي على رقم = وقف 6 ساعات
  await recordGatewayAutoSendFailure(session, 'campaign').catch(() => {});
  await haltIfFailing(campaign.id);
  return { sent: 0, skipped, failed: 1, reason: 'send_failed', campaignId: campaign.id, session };
}

/**
 * تسجيل آخر إرسال على الرقم. فجوة الفليت نفسها **اتحجزت قبل الإرسال** في
 * `claimFleetSlot` — الحجز المسبق هو اللي بيمنع نبضتين متوازيتين من الإرسال ورا
 * بعض، فما ينفعش نأجّله لبعد الإرسال.
 */
async function advancePacer(
  pacerRef: FirebaseFirestore.DocumentReference,
  _campaign: GatewayCampaign,
  session: string,
  pacer: { lastBySession?: Record<string, number> },
): Promise<void> {
  try {
    // `update()` بمفتاح منقّط = **مسار حقل**، فبنكتب الرقم ده بس ومش بنلمس باقي
    // الأرقام. النسخة القديمة كانت بتعمل spread لنسخة قديمة من الخريطة اتقريت في
    // أول النبضة، فكانت ممكن تمسح توقيت رقم تاني اتكتب في الوقت ده.
    // (أسماء الجلسات `gw_..._hex` مفيهاش نقط، فالمسار آمن.)
    await pacerRef.update({
      [`lastBySession.${session}`]: Date.now(),
      updatedAt: Timestamp.now(),
    });
    // نحدّث النسخة اللي في الذاكرة كمان عشان باقي النبضة تشوف الجديد
    if (pacer.lastBySession) pacer.lastBySession[session] = Date.now();
  } catch (e) {
    console.error('[campaign-engine] pacer update failed', safeErrorDetail(e));
  }
}

/**
 * إعادة التحقق قبل الإرسال مباشرة. بترجّع سبب التخطي أو `null` لو الطريق فاضي.
 */
export async function revalidateRecipient(
  r: GatewayCampaignRecipient,
  campaign: GatewayCampaign,
): Promise<string | null> {
  const db = getAdminDb();
  const now = Date.now();

  // ── الحراسات العامة، **لحظة الإرسال** ────────────────────────────────────
  //
  // ⚠️ ما ينفعش نكتفي بفحصها وقت البناء. الحملة بتتبني مرة وبتفضل شغالة **أيام**،
  // والدنيا بتتغيّر جوّه المدة دي: موظف جديد يتضاف، رقم جديد يتربط بالبوابة،
  // عميل يفتح مهمة. كلهم كانوا هياخدوا رسالة تسويقية لأن القايمة اتبنت قبل ما
  // يحصل ده. المجموعات دي مكيّشة 60 ثانية فالتكلفة قراءة واحدة كل دقيقة على
  // الأكتر، والنبضة بترسل رسالة واحدة كل 10-20 دقيقة.
  const addrKey = audienceKey(r.address);
  const phoneKey = r.phone ? `ph:${normalizePhoneForConversationId(r.phone) || r.phone}` : null;
  const keys = [phoneKey, addrKey].filter(Boolean) as string[];

  try {
    const [globals, own] = await Promise.all([loadGlobalExclusionSets(), loadOwnAddressKeys()]);
    if (keys.some((k) => own.keys.has(k))) return 'own_company_number';
    if (keys.some((k) => globals.staff.has(k))) return 'staff_number';
    if (keys.some((k) => globals.optOuts.has(k))) return 'opted_out';
    if (keys.some((k) => globals.openTasks.keys.has(k)) || globals.openTasks.convIds.has(r.conversationId)) {
      return 'open_task';
    }
  } catch (e) {
    // مش عارفين الحالة → **مانبعتش**. تخطّي مستلم أرخص من رسالة لموظف أو لرقمنا.
    throw new Error('campaign_exclusions_unavailable');
  }

  // قايمة «قف» — فحص مباشر بالمستند كمان (بيمسك اللي اتضاف بعد آخر تكييش)
  if (r.phone) {
    try {
      const opt = await db.collection('broadcast_optouts').doc(r.phone).get();
      if (opt.exists) return 'opted_out';
    } catch { throw new Error('campaign_exclusions_unavailable'); }
  }

  try {
    const conv = await db.collection('gateway_conversations').doc(r.conversationId).get();
    if (conv.exists) {
      const c = conv.data() as Record<string, unknown>;
      if (isSanadExcluded(c)) return 'sanad';
      if (c.optedOut === true || c.campaignOptedOut === true) return 'opted_out';

      const lastMs = (c.lastMessageAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
      if (lastMs && now - lastMs < ACTIVE_CONVERSATION_MS) return 'active_conversation';

      const lc = c.lastCampaign as { id?: string; sentAt?: { toMillis?: () => number } } | undefined;
      const lcMs = lc?.sentAt?.toMillis?.() ?? 0;
      // نفس الحملة مش بتتحسب ضد نفسها (لو المستلم اتبنى مرتين بالغلط)، بس أي
      // حملة تانية قريبة بتمنع الإرسال.
      if (lcMs && now - lcMs < CAMPAIGN_COOLDOWN_MS && lc?.id !== campaign.id) return 'recent_campaign';
    }
  } catch (e) {
    // فشل القراءة = مش عارفين حالة العميل. **بنتخطى** — مانبعتش على المجهول.
    throw new Error('campaign_exclusions_unavailable');
  }

  return null;
}

/** بيوقف الحملة لو نسبة الفشل عدّت الحد — كارثة صامتة مايصحش تكمل. */
async function haltIfFailing(campaignId: string): Promise<void> {
  try {
    const snap = await getAdminDb().collection(CAMPAIGNS_COLLECTION).doc(campaignId).get();
    const c = snap.data() as GatewayCampaign | undefined;
    if (!c) return;
    const attempts = (c.stats.sent || 0) + (c.stats.failed || 0);
    if (attempts < FAILURE_RATE_MIN_SAMPLE) return;
    if ((c.stats.failed || 0) / attempts >= FAILURE_RATE_HALT) {
      await setCampaignStatus(campaignId, 'halted', {
        haltedReason: `نسبة فشل ${Math.round(((c.stats.failed || 0) / attempts) * 100)}% — الحملة وقفت أوتوماتيك`,
      });
    }
  } catch (e) {
    console.error('[campaign-engine] halt check failed', safeErrorDetail(e));
  }
}

/** بيقفل الحملة لما مايبقاش فيه مستلمين مستنيين. */
async function completeIfDrained(campaign: GatewayCampaign): Promise<void> {
  try {
    const pending = await getAdminDb()
      .collection(CAMPAIGNS_COLLECTION).doc(campaign.id)
      .collection(RECIPIENTS_SUBCOLLECTION)
      .where('status', 'in', ['pending', 'sending'])
      .limit(1)
      .get();
    if (pending.empty) {
      await setCampaignStatus(campaign.id, 'completed');
    }
  } catch (e) {
    console.error('[campaign-engine] completion check failed', safeErrorDetail(e));
  }
}
