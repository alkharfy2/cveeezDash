import { requireActiveBrand } from '../brands/server';
/**
 * تخزين حملات البوابة: إنشاء، تعديل، وبناء المستلمين.
 *
 * كل الكتابة هنا Admin SDK من راوتس السيرفر — قواعد Firestore بتمنع أي كتابة من
 * المتصفح على `gateway_campaigns` (زي باقي مجموعات البوابة).
 */

import { getAdminDb } from '@/lib/firebase-admin';
import { R2_PUBLIC_URL } from '@/lib/r2';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import { buildCampaignAudience, resolveSessionsForLabels } from './campaign-audience';
import { validateVariant } from './campaign-template';
import { numberStatsKey } from './campaign-risk-rules';
import type {
  CampaignAudienceResult,
  CampaignNumberStats,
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

/** تنضيف العروض الجاية من المتصفح — مشترك بين الإنشاء والتعديل. */
export function sanitizeVariants(raw: unknown): GatewayCampaignVariant[] {
  return (Array.isArray(raw) ? raw : []).slice(0, 6).map((item, i) => {
    const v = (item || {}) as Record<string, unknown>;
    return {
      id: String(v.id || `v${i + 1}`).slice(0, 40),
      text: String(v.text || '').slice(0, 5000),
      buttons: Array.isArray(v.buttons)
        ? (v.buttons as unknown[]).map((b) => String(b).slice(0, 60)).filter(Boolean).slice(0, 5)
        : [],
      imageUrl: v.imageUrl ? String(v.imageUrl).slice(0, 500) : null,
    };
  });
}

/** تنضيف الألقاب — مشترك بين الإنشاء والتعديل. */
export function sanitizeSalutations(raw: unknown): string[] {
  return (Array.isArray(raw) ? raw : []).map((s) => String(s).trim().slice(0, 30)).filter(Boolean).slice(0, 8);
}

/** بيرجّع أخطاء تمنع الحفظ — فاضية معناها القالب سليم. */
export function validateCampaignInput(input: CreateCampaignInput): string[] {
  const errors: string[] = [];
  if (!input.name?.trim()) errors.push('اسم الحملة مطلوب');
  if (!input.variants?.length) errors.push('محتاج عرض واحد على الأقل');
  if (input.variants?.length > 6) errors.push('أقصى عدد عروض 6');
  if (!input.audience?.numberLabels?.length) errors.push('اختار رقم واحد على الأقل');

  errors.push(...validateContent(input.variants || [], input.imageUrl));
  return errors;
}

/**
 * صورة الحملة لازم تكون على R2 بتاعنا.
 *
 * WAHA هو اللي بيحمّل الصورة من الرابط ده، فرابط برّاني = السيرفر بتاعنا بيعمل
 * طلب لأي عنوان حد كتبه — نفس الحارس اللي على `/api/waha/send-media`. وفوق ده
 * WhatsApp بيعرض webp كـ«ستيكر» مش صورة، فالامتداد لازم يبقى jpg/png.
 */
export function isCampaignImageUrl(url: string | null | undefined): boolean {
  if (!url || !R2_PUBLIC_URL || !url.startsWith(`${R2_PUBLIC_URL}/`)) return false;
  return /\.(jpe?g|png)$/i.test(url.split('?')[0]);
}

/** فحص العروض + الصور — مشترك بين الإنشاء والتعديل. */
function validateContent(variants: GatewayCampaignVariant[], campaignImage: string | null | undefined): string[] {
  const errors: string[] = [];
  if (campaignImage && !isCampaignImageUrl(campaignImage)) errors.push('صورة الحملة لازم تترفع من الصفحة (JPG/PNG)');
  for (const v of variants) {
    if (v.imageUrl && !isCampaignImageUrl(v.imageUrl)) errors.push(`العرض «${v.id}»: الصورة لازم تترفع من الصفحة (JPG/PNG)`);
    for (const issue of validateVariant(v, { hasImage: !!campaignImage || !!v.imageUrl })) {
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
  await requireActiveBrand(input.brandId || 'cveeez');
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
      const current = snap.data() as GatewayCampaign;
      if (to === 'running') {
        const brandSnap = await tx.get(db.collection('gateway_brands').doc(current.brandId || 'cveeez'));
        if (brandSnap.data()?.status === 'stopped') return { ok: false as const, error: 'البراند موقوف' };
        const total = current.stats?.total || 0;
        if (total === 0) return { ok: false as const, error: 'الحملة مفيهاش مستلمين — ابنيها الأول' };
      }
      tx.update(ref, {
        status: to,
        ...(to === 'running' && !current.startedAt ? { startedAt: Timestamp.now() } : {}),
        // كل تشغيل/استئناف بيبدأ صفحة جديدة للإيقاف التلقائي: خط أساس من العدّادات
        // الحالية، وسبب الإيقاف القديم بيتشال (كان بيفضل ظاهر أحمر فوق حملة شغالة).
        ...(to === 'running'
          ? { riskBaseline: current.numberStats || {}, riskBaselineAt: Timestamp.now(), haltedReason: null }
          : {}),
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

// ───────────────────────────── تعديل حملة ─────────────────────────────

export interface EditCampaignInput {
  name?: string;
  variants?: GatewayCampaignVariant[];
  salutations?: string[];
  imageUrl?: string | null;
  pacing?: Partial<GatewayCampaignPacing>;
  firstContactDailyCap?: number;
  /** للحملات اللي **لسه ما بدأتش** بس (مسودة/جاهزة) — تغييره بيرجّعها مسودة. */
  audience?: Partial<Pick<GatewayCampaignAudienceFilter, 'numberLabels' | 'maxRecipients' | 'source'>>;
  /** للحملات اللي بدأت: وقّف الإرسال من الأرقام دي. مستلميها المستنيين بيتخطوا. */
  removeNumberLabels?: string[];
}

export type EditCampaignResult =
  | { ok: true; needsRebuild: boolean; removedPending: number; changed: string[] }
  | { ok: false; error: string; status: number };

/** حالات التعديل المسموحة. «شغالة» لأ: النبضة ممكن تكون قارية النسخة القديمة. */
const EDITABLE_STATUSES: GatewayCampaignStatus[] = ['draft', 'ready', 'paused', 'halted'];

/**
 * تعديل حملة — «وقّف، عدّل، كمّل من مكانك».
 *
 * ⚠️ **الجمهور مش بيتبني تاني لحملة بدأت** وده مقصود مش قصور: إعادة البناء
 * بتمسح المستلمين وتكتبهم من أول، والحارس اللي بيمنع التكرار
 * (`lastCampaign.id !== campaign.id` في المحرّك) بيستثني الحملة نفسها — يعني
 * كل اللي اتبعتلهم قبل كده كانوا هياخدوا الرسالة **تاني**. فالحملة اللي بدأت
 * بتتعدّل في: النص، الأزرار، الصورة، الألقاب، الإيقاع — وتقدر تشيل رقم.
 * الباقي (المستنيين) بياخدوا النسخة الجديدة، واللي اتبعتلهم خلاص مابيتلمسوش.
 */
export async function updateCampaign(
  id: string,
  input: EditCampaignInput,
  editorName: string,
): Promise<EditCampaignResult> {
  const db = getAdminDb();
  const ref = db.collection(CAMPAIGNS_COLLECTION).doc(id);
  const campaign = await getCampaign(id);
  if (!campaign) return { ok: false, error: 'الحملة مش موجودة', status: 404 };
  if (campaign.status === 'running') {
    return { ok: false, error: 'الحملة شغالة — وقّفها الأول وبعدين عدّل', status: 409 };
  }
  if (!EDITABLE_STATUSES.includes(campaign.status)) {
    return { ok: false, error: `الحملة «${campaign.status}» مش قابلة للتعديل`, status: 409 };
  }

  const started = !!campaign.startedAt || (campaign.stats?.sent || 0) > 0;
  const updates: Record<string, unknown> = {};
  const changed: string[] = [];

  if (input.name !== undefined) {
    const name = String(input.name).trim().slice(0, 120);
    if (!name) return { ok: false, error: 'اسم الحملة مطلوب', status: 400 };
    if (name !== campaign.name) { updates.name = name; changed.push('الاسم'); }
  }

  const variants = input.variants ?? campaign.variants;
  const imageUrl = input.imageUrl !== undefined ? (input.imageUrl || null) : (campaign.imageUrl ?? null);
  if (input.variants !== undefined || input.imageUrl !== undefined) {
    if (!variants.length) return { ok: false, error: 'محتاج عرض واحد على الأقل', status: 400 };
    if (variants.length > 6) return { ok: false, error: 'أقصى عدد عروض 6', status: 400 };
    const errors = validateContent(variants, imageUrl);
    if (errors.length) return { ok: false, error: errors.join(' · '), status: 400 };
    if (input.variants !== undefined) { updates.variants = stripUndefinedDeep(variants); changed.push('العروض'); }
    if (input.imageUrl !== undefined) { updates.imageUrl = imageUrl; changed.push('الصورة'); }
  }

  if (input.salutations !== undefined) {
    updates.salutations = input.salutations.length ? input.salutations : ['حضرتك'];
    changed.push('الألقاب');
  }

  if (input.pacing !== undefined) {
    updates.pacing = clampPacing({ ...campaign.pacing, ...input.pacing });
    changed.push('الإيقاع');
  }

  if (input.firstContactDailyCap !== undefined) {
    updates['audience.firstContactDailyCap'] = Math.min(10, Math.max(1, Math.floor(Number(input.firstContactDailyCap) || 5)));
  }

  // ── الجمهور: مسموح بس قبل البداية ──────────────────────────────────────
  let needsRebuild = false;
  if (input.audience) {
    const a = input.audience;
    const labels = a.numberLabels ?? campaign.audience.numberLabels;
    const maxRecipients = a.maxRecipients !== undefined
      ? Math.min(MAX_CAMPAIGN_RECIPIENTS, Math.max(1, Math.floor(Number(a.maxRecipients) || 1)))
      : campaign.audience.maxRecipients;
    const source = a.source ?? campaign.audience.source ?? 'gateway';
    const audienceChanged =
      labels.slice().sort().join(',') !== campaign.audience.numberLabels.slice().sort().join(',')
      || maxRecipients !== campaign.audience.maxRecipients
      || source !== (campaign.audience.source ?? 'gateway');
    if (audienceChanged) {
      if (started) {
        return {
          ok: false,
          status: 409,
          error: 'الحملة بدأت — الجمهور مش بيتغيّر (إعادة البناء كانت هتبعت تاني للي اتبعتلهم). تقدر تشيل رقم بس.',
        };
      }
      if (!labels.length) return { ok: false, error: 'اختار رقم واحد على الأقل', status: 400 };
      updates['audience.numberLabels'] = labels;
      updates['audience.maxRecipients'] = maxRecipients;
      updates['audience.source'] = source;
      needsRebuild = campaign.status === 'ready';
      changed.push('الجمهور');
    }
  }

  // ── شيل رقم من حملة بدأت ────────────────────────────────────────────────
  const removeLabels = [...new Set((input.removeNumberLabels || []).map((l) => String(l).trim()).filter(Boolean))]
    .filter((l) => campaign.audience.numberLabels.includes(l));
  let removedSessions: string[] = [];
  if (removeLabels.length) {
    const remaining = campaign.audience.numberLabels.filter((l) => !removeLabels.includes(l));
    if (remaining.length === 0) {
      return { ok: false, error: 'مينفعش تشيل كل الأرقام — لو عايز توقف خالص ألغِ الحملة', status: 400 };
    }
    const byLabel = await resolveSessionsForLabels(removeLabels);
    const removeSet = new Set<string>();
    for (const list of byLabel.values()) for (const s of list) removeSet.add(s.name);
    removedSessions = (campaign.sessions || []).filter((s) => removeSet.has(s));
    updates['audience.numberLabels'] = remaining;
    updates.sessions = (campaign.sessions || []).filter((s) => !removeSet.has(s));
    updates.removedNumberLabels = FieldValue.arrayUnion(...removeLabels);
    updates.rotationIndex = 0;
    changed.push(`شيل الأرقام: ${removeLabels.join('، ')}`);
  }

  if (changed.length === 0 && updates['audience.firstContactDailyCap'] === undefined) {
    return { ok: true, needsRebuild: false, removedPending: 0, changed };
  }

  // ── الكتابة: معاملة تتأكد إن الحالة مااتغيّرتش من ساعة ما قرينا ──────────────
  const txResult = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const status = (snap.data() as GatewayCampaign | undefined)?.status;
    if (!status || !EDITABLE_STATUSES.includes(status)) return false;
    // ⚠️ من غير stripUndefinedDeep على الكائن كله: بتفكّك FieldValue
    // (increment/arrayUnion) لكائنات عادية. القيم هنا متنضفة واحدة واحدة فوق.
    tx.update(ref, {
      ...updates,
      ...(needsRebuild
        ? {
            status: 'draft',
            sessions: [],
            stats: { total: 0, pending: 0, sent: 0, failed: 0, skipped: 0, replied: 0, optedOut: 0 },
          }
        : {}),
      editedAt: Timestamp.now(),
      editedByName: editorName || null,
      editCount: FieldValue.increment(1),
    });
    return true;
  }).catch((e) => {
    console.error('[campaign-store] edit failed', e);
    return null;
  });
  if (txResult === null) return { ok: false, error: 'تعذّر حفظ التعديل — حاول تاني', status: 503 };
  if (!txResult) return { ok: false, error: 'حالة الحملة اتغيّرت وإنت بتعدّل — حدّث الصفحة', status: 409 };

  if (needsRebuild) await deleteAllRecipients(id);

  let removedPending = 0;
  if (removeLabels.length) {
    removedPending = await skipPendingForNumbers(id, removeLabels, removedSessions);
    if (removedPending > 0) await bumpCampaignStats(id, { pending: -removedPending, skipped: removedPending });
  }

  return { ok: true, needsRebuild, removedPending, changed };
}

/**
 * بيخطّي المستلمين المستنيين على أرقام اتشالت من الحملة.
 *
 * بندوّر بالليبل **وبأسماء الجلسات** الاتنين: المستلمين القدام قبل ما الليبل
 * يتخزّن عليهم مالهمش `numberLabel`. والكتابة مشروطة بـ`lastUpdateTime`: لو
 * نبضة كانت لسه حاجزة مستلم (`pending→sending`) وإحنا بنعدّل، الكتابة بتفشل
 * بدل ما تقلب رسالة في الطريق لـ«اتخطى» وتبوّظ العدّادات.
 */
async function skipPendingForNumbers(campaignId: string, labels: string[], sessionNames: string[]): Promise<number> {
  const recipientsRef = getAdminDb()
    .collection(CAMPAIGNS_COLLECTION).doc(campaignId)
    .collection(RECIPIENTS_SUBCOLLECTION);
  let skipped = 0;
  for (let guard = 0; guard < 20; guard++) {
    const snaps = await Promise.all([
      ...labels.map((l) => recipientsRef.where('numberLabel', '==', l).where('status', '==', 'pending').limit(400).get()),
      ...sessionNames.map((s) => recipientsRef.where('sessionAssigned', '==', s).where('status', '==', 'pending').limit(400).get()),
    ]);
    const docs = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>();
    for (const snap of snaps) for (const d of snap.docs) docs.set(d.id, d);
    if (docs.size === 0) break;

    let progressed = 0;
    const list = [...docs.values()];
    for (let i = 0; i < list.length; i += 50) {
      await Promise.all(list.slice(i, i + 50).map((d) =>
        d.ref.update(
          { status: 'skipped', skipReason: 'number_removed', skippedAt: Timestamp.now() },
          { lastUpdateTime: d.updateTime },
        ).then(() => { progressed++; }).catch(() => { /* اتغيّر في النص — سيبه */ }),
      ));
    }
    skipped += progressed;
    if (progressed === 0) break;
  }
  return skipped;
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
  await requireActiveBrand(campaign.brandId || 'cveeez');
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

/**
 * الجمهور حسب المصدر — **نفس الدالة** للمعاينة وللبناء.
 *
 * مصدرين مختلفين تمامًا: شاتات البوابة (ناس كلّموا الرقم ده) مقابل محادثات
 * القناة الرسمية (ناس عمرهم ما كلّموا الرقم ده). التاني نوع خطر مختلف وليه
 * حراسات خاصة — شوف `campaign-first-contact.ts`.
 *
 * ⚠️ كانت متكتبة جوّه البناء بس، والمعاينة كانت بتنده `buildCampaignAudience`
 * على طول — فـ«احسب العدد» على حملة رسايل أولى كان بيعرض جمهور **البوابة**
 * (عدد وعيّنات لناس تانيين خالص) والأدمن بيقرر على أرقام غلط.
 */
export async function buildAudienceForFilter(audience: GatewayCampaignAudienceFilter, brandId?: string): Promise<CampaignAudienceResult> {
  if (brandId) await requireActiveBrand(brandId);
  if (brandId && brandId !== 'cveeez' && audience.source === 'official_first_contact') throw new Error('جمهور الخط الرسمي يخص سيفيز فقط');
  const maxRecipients = Math.min(MAX_CAMPAIGN_RECIPIENTS, audience.maxRecipients);
  if (audience.source === 'official_first_contact') {
    const { buildFirstContactAudience } = await import('./campaign-first-contact');
    const byLabel = await resolveSessionsForLabels(audience.numberLabels, brandId);
    const live: Array<{ name: string; label: string }> = [];
    for (const [label, list] of byLabel) {
      const s = list.find((x) => x.live);
      if (s) live.push({ name: s.name, label });
    }
    return buildFirstContactAudience({
      sessions: live,
      maxRecipients,
      lastActivityDays: audience.lastActivityDays ?? 180,
    });
  }
  return buildCampaignAudience({ ...audience, maxRecipients }, brandId);
}

async function buildRecipientsLocked(campaignId: string, campaign: GatewayCampaign): Promise<BuildResult> {
  const db = getAdminDb();

  const isFirstContact = campaign.audience.source === 'official_first_contact';
  const audience = await buildAudienceForFilter(campaign.audience, campaign.brandId);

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
    // عدّادات لكل رقم بتبدأ نضيفة مع كل بناء (والعلامة بتقول مفيش backfill محتاج)
    numberStats: {},
    numberStatsAt: Timestamp.now(),
    riskBaseline: {},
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

/**
 * بيحدّث إحصائيات الحملة بزيادات ذرّية — ومعاها (اختياري) عدّادات رقم واحد في
 * **نفس الكتابة**، عشان مؤشر الخطر مايكلّفش كتابة زيادة على كل رسالة.
 */
export async function bumpCampaignStats(
  campaignId: string,
  deltas: Partial<Record<'pending' | 'sent' | 'failed' | 'skipped' | 'replied' | 'optedOut', number>>,
  perNumber?: {
    /** ليبل الرقم (أو اسم الجلسة لو الليبل مش متسجّل على المستلم). */
    label: string;
    deltas: Partial<Record<Exclude<keyof CampaignNumberStats, 'label'>, number>>;
  },
): Promise<void> {
  const updates: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(deltas)) {
    if (typeof v === 'number' && v !== 0) updates[`stats.${k}`] = FieldValue.increment(v);
  }
  if (perNumber && perNumber.label) {
    const key = numberStatsKey(perNumber.label);
    let any = false;
    for (const [k, v] of Object.entries(perNumber.deltas)) {
      if (typeof v === 'number' && v !== 0) { updates[`numberStats.${key}.${k}`] = FieldValue.increment(v); any = true; }
    }
    if (any) updates[`numberStats.${key}.label`] = perNumber.label;
  }
  if (Object.keys(updates).length === 0) return;
  try {
    await getAdminDb().collection(CAMPAIGNS_COLLECTION).doc(campaignId).update(updates);
  } catch (e) {
    console.error('[campaign-store] stats bump failed', e);
  }
}
