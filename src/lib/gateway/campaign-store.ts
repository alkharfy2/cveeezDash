/**
 * تخزين حملات البوابة: إنشاء، تعديل، وبناء المستلمين.
 *
 * كل الكتابة هنا Admin SDK من راوتس السيرفر — قواعد Firestore بتمنع أي كتابة من
 * المتصفح على `gateway_campaigns` (زي باقي مجموعات البوابة).
 */

import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import { buildCampaignAudience, resolveSessionsForLabels } from './campaign-audience';
import { validateVariant } from './campaign-template';
import type {
  GatewayCampaign,
  GatewayCampaignPacing,
  GatewayCampaignStatus,
  GatewayCampaignVariant,
  GatewayCampaignAudienceFilter,
} from '../types/gateway-campaigns';

export const CAMPAIGNS_COLLECTION = 'gateway_campaigns';
export const RECIPIENTS_SUBCOLLECTION = 'recipients';

/** سقف صلب على حجم الحملة الواحدة — حماية من «شغّل» بالغلط على 5000 جهة. */
export const MAX_CAMPAIGN_RECIPIENTS = 2000;

/**
 * الإيقاع الافتراضي (قرار ق1): فجوة عشوائية 10–20 دقيقة على مستوى الفليت،
 * سقف يومي لكل رقم، وساعات نهار بس.
 */
export const DEFAULT_PACING: GatewayCampaignPacing = {
  minGapSec: 600,
  maxGapSec: 1200,
  perNumberDailyCap: 30,
  perNumberMinGapSec: 1800,
  allowedHours: { start: 10, end: 21 },
  allowedWeekdays: [],
};

/** حدود الإيقاع — الواجهة بتسمح بالتعديل، بس مش لدرجة الانتحار. */
export const PACING_LIMITS = {
  minGapSec: { min: 180, max: 7200 },      // أقل من 3 دقايق = إيقاع بوت واضح
  perNumberDailyCap: { min: 1, max: 120 },
  perNumberMinGapSec: { min: 300, max: 21600 },
};

export function clampPacing(input: Partial<GatewayCampaignPacing> | undefined): GatewayCampaignPacing {
  const p = { ...DEFAULT_PACING, ...(input || {}) };
  const clamp = (v: number, lo: number, hi: number, dflt: number) =>
    Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.floor(v))) : dflt;

  const minGapSec = clamp(p.minGapSec, PACING_LIMITS.minGapSec.min, PACING_LIMITS.minGapSec.max, DEFAULT_PACING.minGapSec);
  // الحد الأقصى لازم يفضل ≥ الحد الأدنى، وإلا `random(min,max)` بترجّع أرقام سالبة
  const maxGapSec = Math.max(minGapSec, clamp(p.maxGapSec, PACING_LIMITS.minGapSec.min, PACING_LIMITS.minGapSec.max, DEFAULT_PACING.maxGapSec));

  const start = clamp(p.allowedHours?.start ?? 10, 0, 23, 10);
  const end = clamp(p.allowedHours?.end ?? 21, 1, 24, 21);

  return {
    minGapSec,
    maxGapSec,
    perNumberDailyCap: clamp(p.perNumberDailyCap, PACING_LIMITS.perNumberDailyCap.min, PACING_LIMITS.perNumberDailyCap.max, DEFAULT_PACING.perNumberDailyCap),
    perNumberMinGapSec: clamp(p.perNumberMinGapSec, PACING_LIMITS.perNumberMinGapSec.min, PACING_LIMITS.perNumberMinGapSec.max, DEFAULT_PACING.perNumberMinGapSec),
    // نافذة ساعات مقلوبة (البداية بعد النهاية) معناها **مفيش وقت مسموح** والحملة
    // هتقف للأبد بصمت. بنرجّعها للافتراضي بدل ما نسيبها فخ.
    allowedHours: end > start ? { start, end } : { ...DEFAULT_PACING.allowedHours },
    allowedWeekdays: Array.isArray(p.allowedWeekdays)
      ? p.allowedWeekdays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).slice(0, 7)
      : [],
  };
}

export interface CreateCampaignInput {
  name: string;
  brandId: string;
  mode: 'single' | 'rotate';
  variants: GatewayCampaignVariant[];
  salutations: string[];
  imageUrl?: string | null;
  pacing?: Partial<GatewayCampaignPacing>;
  audience: GatewayCampaignAudienceFilter;
  createdBy: string;
  createdByName?: string | null;
}

/** بيرجّع أخطاء تمنع الحفظ — فاضية معناها القالب سليم. */
export function validateCampaignInput(input: CreateCampaignInput): string[] {
  const errors: string[] = [];
  if (!input.name?.trim()) errors.push('اسم الحملة مطلوب');
  if (!input.variants?.length) errors.push('محتاج عرض واحد على الأقل');
  if (input.variants?.length > 6) errors.push('أقصى عدد عروض 6');
  if (!input.audience?.numberLabels?.length) errors.push('اختار رقم واحد على الأقل');

  const hasImage = !!input.imageUrl;
  for (const v of input.variants || []) {
    for (const issue of validateVariant(v, { hasImage: hasImage || !!v.imageUrl })) {
      if (issue.level === 'error') errors.push(`العرض «${v.id}»: ${issue.message}`);
    }
  }
  return errors;
}

/**
 * بيشيل أي حقل قيمته `undefined` قبل الكتابة على Firestore.
 *
 * ⚠️ ده مش تجميل — ده إصلاح باگ حصل فعلاً: الواجهة مش بتبعت `tiers` (الشرايح
 * اختيارية)، فالراوت كان بيحط `tiers: undefined` في كائن الجمهور، و Firestore
 * Admin **بيرمي استثناء** على أي `undefined` (الإعداد `ignoreUndefinedProperties`
 * مش مفعّل في المشروع). النتيجة كانت 503 «تعذّر إنشاء الحملة» من غير أي تفسير
 * للأدمن — الحملة مكانتش بتتعمل خالص.
 *
 * التنضيف هنا (عند حدود الكتابة) بدل ما نعالج كل حقل على حدة، عشان أي حقل
 * اختياري يتضاف بعدين ما يوقعش نفس الوقعة.
 */
function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((v) => stripUndefinedDeep(v)) as unknown as T;
  }
  if (value && typeof value === 'object' && !(value instanceof Date) && !('toDate' in value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = stripUndefinedDeep(v);
    }
    return out as T;
  }
  return value;
}

export async function createCampaign(input: CreateCampaignInput): Promise<GatewayCampaign> {
  const db = getAdminDb();
  const ref = db.collection(CAMPAIGNS_COLLECTION).doc();
  const campaign: GatewayCampaign = {
    id: ref.id,
    name: input.name.trim(),
    status: 'draft',
    brandId: input.brandId || 'cveeez',
    mode: input.mode === 'rotate' ? 'rotate' : 'single',
    sessions: [],           // بتتحدد وقت البناء من الجلسات الحيّة
    rotationIndex: 0,
    variants: input.variants,
    salutations: input.salutations?.length ? input.salutations : ['حضرتك'],
    imageUrl: input.imageUrl || null,
    pacing: clampPacing(input.pacing),
    audience: {
      ...input.audience,
      maxRecipients: Math.min(MAX_CAMPAIGN_RECIPIENTS, Math.max(1, input.audience.maxRecipients || 100)),
    },
    stats: { total: 0, pending: 0, sent: 0, failed: 0, skipped: 0, replied: 0, optedOut: 0 },
    createdBy: input.createdBy,
    createdByName: input.createdByName || null,
    createdAt: Timestamp.now(),
    builtAt: null,
    startedAt: null,
    finishedAt: null,
    haltedReason: null,
  };
  await ref.set(stripUndefinedDeep(campaign));
  return campaign;
}

export async function getCampaign(id: string): Promise<GatewayCampaign | null> {
  const snap = await getAdminDb().collection(CAMPAIGNS_COLLECTION).doc(id).get();
  return snap.exists ? (snap.data() as GatewayCampaign) : null;
}

export async function listCampaigns(limit = 50): Promise<GatewayCampaign[]> {
  const snap = await getAdminDb()
    .collection(CAMPAIGNS_COLLECTION)
    .orderBy('createdAt', 'desc')
    .limit(Math.min(200, Math.max(1, limit)))
    .get();
  return snap.docs.map((d) => d.data() as GatewayCampaign);
}

/**
 * تغيير حالة الحملة، بانتقالات مسموحة صريحة.
 *
 * الجدول ده مقصود يبقى صارم: «شغّل» على حملة مفيهاش مستلمين، أو «استئناف» حملة
 * ملغية، لازم يفشلوا بوضوح بدل ما يسيبوا الحملة في حالة نص نص.
 */
const ALLOWED_TRANSITIONS: Record<GatewayCampaignStatus, GatewayCampaignStatus[]> = {
  draft: ['ready', 'cancelled'],
  ready: ['running', 'draft', 'cancelled'],
  running: ['paused', 'halted', 'completed', 'cancelled'],
  paused: ['running', 'cancelled'],
  halted: ['running', 'cancelled'],
  completed: [],
  cancelled: [],
};

export function canTransition(from: GatewayCampaignStatus, to: GatewayCampaignStatus): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export async function setCampaignStatus(
  id: string,
  to: GatewayCampaignStatus,
  extra?: Record<string, unknown>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = getAdminDb();
  const ref = db.collection(CAMPAIGNS_COLLECTION).doc(id);
  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return { ok: false as const, error: 'الحملة مش موجودة' };
      const from = (snap.data() as GatewayCampaign).status;
      if (from === to) return { ok: true as const };
      if (!canTransition(from, to)) {
        return { ok: false as const, error: `مش ممكن تنقل الحملة من «${from}» لـ«${to}»` };
      }
      if (to === 'running') {
        const total = (snap.data() as GatewayCampaign).stats?.total || 0;
        if (total === 0) return { ok: false as const, error: 'الحملة مفيهاش مستلمين — ابنيها الأول' };
      }
      tx.update(ref, {
        status: to,
        ...(to === 'running' && !(snap.data() as GatewayCampaign).startedAt ? { startedAt: Timestamp.now() } : {}),
        ...(to === 'completed' || to === 'cancelled' ? { finishedAt: Timestamp.now() } : {}),
        ...(extra || {}),
      });
      return { ok: true as const };
    });
  } catch (e) {
    console.error('[campaign-store] status change failed', e);
    return { ok: false, error: 'تعذّر تغيير حالة الحملة — حاول تاني' };
  }
}

export interface BuildResult {
  total: number;
  excluded: Record<string, number>;
  warnings: string[];
  sessions: string[];
}

/**
 * بيبني مستلمي الحملة من الجمهور ويكتبهم في المجموعة الفرعية.
 *
 * **توزيع العروض بالدور مش عشوائي**: `i % عدد العروض` على القايمة المرتّبة بالشريحة،
 * فكل عرض بياخد نفس العدد تقريبًا وجوّه كل شريحة — يعني المقارنة بينهم بعدين
 * تبقى عادلة (أنهي عرض جاب ردود أكتر). واللقب بياخد خطوة مختلفة (`i / V`) عشان
 * ما يبقاش مربوط بالعرض، فالتباديل كلها تظهر.
 */
export async function buildRecipients(campaignId: string): Promise<BuildResult> {
  const db = getAdminDb();
  const campaign = await getCampaign(campaignId);
  if (!campaign) throw new Error('campaign not found');
  if (campaign.status !== 'draft' && campaign.status !== 'ready') {
    throw new Error(`مش ممكن تبني مستلمين لحملة حالتها «${campaign.status}»`);
  }

  // ── قفل بناء ─────────────────────────────────────────────────────────────
  // البناء = «امسح الكل ثم اكتب الكل». بناءين بالتوازي (دبل كليك، أو تبويبين)
  // كانوا هيتداخلوا: A يمسح، B يمسح، A يكتب، B يكتب — والنتيجة قايمة مكرّرة أو
  // ناقصة والاتنين بيرجّعوا «تمام». القفل معاملة فبيكسبه واحد بس.
  const campRef = db.collection(CAMPAIGNS_COLLECTION).doc(campaignId);
  const gotLock = await db.runTransaction(async (tx) => {
    const snap = await tx.get(campRef);
    const lockedAt = (snap.data()?.buildLockAt as Timestamp | undefined)?.toMillis?.() ?? 0;
    // القفل بيسقط بعد 5 دقايق عشان بناء وقع مايقفلش الحملة للأبد
    if (lockedAt && Date.now() - lockedAt < 5 * 60 * 1000) return false;
    tx.update(campRef, { buildLockAt: Timestamp.now() });
    return true;
  }).catch(() => false);
  if (!gotLock) throw new Error('مش ممكن: فيه بناء شغال دلوقتي على الحملة دي — استنى شوية');

  try {
    return await buildRecipientsLocked(campaignId, campaign);
  } finally {
    await campRef.update({ buildLockAt: null }).catch(() => { /* القفل بيسقط لوحده بعد 5 دقايق */ });
  }
}

async function buildRecipientsLocked(campaignId: string, campaign: GatewayCampaign): Promise<BuildResult> {
  const db = getAdminDb();

  const isFirstContact = campaign.audience.source === 'official_first_contact';

  // مصدرين مختلفين تمامًا: شاتات البوابة (ناس كلّموا الرقم ده) مقابل محادثات
  // القناة الرسمية (ناس عمرهم ما كلّموا الرقم ده). التاني نوع خطر مختلف وليه
  // حراسات خاصة — شوف `campaign-first-contact.ts`.
  const audience = isFirstContact
    ? await (async () => {
        const { buildFirstContactAudience } = await import('./campaign-first-contact');
        const byLabel = await resolveSessionsForLabels(campaign.audience.numberLabels);
        const live: Array<{ name: string; label: string }> = [];
        for (const [label, list] of byLabel) {
          const s = list.find((x) => x.live);
          if (s) live.push({ name: s.name, label });
        }
        return buildFirstContactAudience({
          sessions: live,
          maxRecipients: Math.min(MAX_CAMPAIGN_RECIPIENTS, campaign.audience.maxRecipients),
          lastActivityDays: campaign.audience.lastActivityDays ?? 180,
        });
      })()
    : await buildCampaignAudience({
        ...campaign.audience,
        maxRecipients: Math.min(MAX_CAMPAIGN_RECIPIENTS, campaign.audience.maxRecipients),
      });

  const ref = db.collection(CAMPAIGNS_COLLECTION).doc(campaignId);
  const recipientsRef = ref.collection(RECIPIENTS_SUBCOLLECTION);

  // إعادة البناء بتمسح المستلمين القدام الأول — وإلا الحملة بتتضاعف كل ضغطة زر.
  await deleteAllRecipients(campaignId);

  const V = Math.max(1, campaign.variants.length);
  const S = Math.max(1, campaign.salutations.length);
  const sessions = [...new Set(audience.entries.map((e) => e.sessionAssigned))];

  let batch = db.batch();
  let inBatch = 0;
  let i = 0;
  for (const entry of audience.entries) {
    const docRef = recipientsRef.doc();
    batch.set(docRef, {
      id: docRef.id,
      campaignId,
      conversationId: entry.conversationId,
      address: entry.address,
      phone: entry.phone,
      name: entry.name,
      rawName: entry.rawName,
      sessionAssigned: entry.sessionAssigned,
      // الليبل (63/99/501/38) لازم يتخزّن مع المستلم: لو الرقم اتشال واترجع وسط
      // الحملة، اسم الجلسة بيتغيّر والإصلاح التلقائي بيدوّر على الجلسة الحيّة
      // **بالليبل**. من غيره كان بيرجّع null وكل الباقي يفشل.
      numberLabel: entry.numberLabel,
      // العلم ده بيتقري وقت الإرسال: بيفرض سطر التعريف وبيستهلك السقف المنفصل
      isFirstContact,
      tier: entry.tier,
      variantIndex: i % V,
      salutationIndex: Math.floor(i / V) % S,
      // البذرة ثابتة لكل مستلم في الحملة دي → المعاينة = المُرسَل بالحرف
      seed: `${campaignId}:${entry.conversationId}`,
      status: 'pending',
      // null صراحةً (مش undefined) عشان استعلام كشف البلوك يلاقيه:
      // Firestore مبيرجّعش المستندات اللي الحقل ناقص فيها خالص.
      deliveryState: null,
      createdAt: Timestamp.now(),
    });
    inBatch++;
    i++;
    if (inBatch >= 450) {
      await batch.commit();
      batch = db.batch();
      inBatch = 0;
    }
  }
  if (inBatch > 0) await batch.commit();

  await ref.update({
    status: 'ready',
    sessions,
    rotationIndex: 0,
    builtAt: Timestamp.now(),
    stats: {
      total: audience.entries.length,
      pending: audience.entries.length,
      sent: 0, failed: 0, skipped: 0, replied: 0, optedOut: 0,
    },
  });

  return {
    total: audience.entries.length,
    excluded: audience.excluded,
    warnings: audience.warnings,
    sessions,
  };
}

/** بيمسح كل مستلمي حملة (لإعادة البناء أو الإلغاء). */
export async function deleteAllRecipients(campaignId: string): Promise<number> {
  const db = getAdminDb();
  const recipientsRef = db
    .collection(CAMPAIGNS_COLLECTION).doc(campaignId)
    .collection(RECIPIENTS_SUBCOLLECTION);
  let deleted = 0;
  // بنلف لحد ما تفضى — `limit` واحدة مبتضمنش إن المجموعة خلصت
  for (let guard = 0; guard < 50; guard++) {
    const snap = await recipientsRef.limit(400).get();
    if (snap.empty) break;
    const batch = db.batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    deleted += snap.size;
    if (snap.size < 400) break;
  }
  return deleted;
}

/** بيحدّث إحصائيات الحملة بزيادات ذرّية. */
export async function bumpCampaignStats(
  campaignId: string,
  deltas: Partial<Record<'pending' | 'sent' | 'failed' | 'skipped' | 'replied' | 'optedOut', number>>,
): Promise<void> {
  const updates: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(deltas)) {
    if (typeof v === 'number' && v !== 0) updates[`stats.${k}`] = FieldValue.increment(v);
  }
  if (Object.keys(updates).length === 0) return;
  try {
    await getAdminDb().collection(CAMPAIGNS_COLLECTION).doc(campaignId).update(updates);
  } catch (e) {
    console.error('[campaign-store] stats bump failed', e);
  }
}
