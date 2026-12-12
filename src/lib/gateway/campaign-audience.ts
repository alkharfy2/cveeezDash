import { getBrandRegistry } from '../brands/server';
import { isSanadExcluded } from '../sanad/gateway/ownership';
import { sanadOutreachHoldUntil } from './outreach-hold';
/**
 * بناء جمهور حملة البوابة.
 *
 * المصدر **مصدرين مدموجين**، وده مش تعقيد زيادة — ده اكتشاف من القياس الفعلي
 * يوم 6 سبتمبر 2026: رقم 38 عليه **629 محادثة في WAHA** و**63 بس في Firestore**.
 * كرون الاستيراد (`gateway-history-sync`) اتكتب ومااتجدولش أبدًا، فـ90% من
 * الجمهور الحقيقي مش موجود في قاعدة البيانات خالص. حملة بتقرا من Firestore
 * لوحدها كانت هتشوف عُشر الناس وتقول للمالك «ده كل اللي عندك».
 *
 *   WAHA  = مين موجود فعلاً على التليفون (المصدر الشامل)
 *   Firestore = اللي نعرف عنه حاجة (الاستثناءات: قال «قف»، نشط دلوقتي، مهمة شغالة)
 *
 * القراءة كلها **من غير أي إرسال** — مفيش خطر حظر في المرحلة دي.
 */

import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { wahaListChatOverviews, isWahaConfigured } from './waha-client';
import { normalizePhoneForConversationId, isLidJid, lidDigits, buildGatewayConversationId, buildGatewayLidConversationId } from './normalize';
import { cleanFirstName } from './campaign-template';
import type {
  AudienceExclusionReason,
  AudienceTier,
  CampaignAudienceEntry,
  CampaignAudienceResult,
  GatewayCampaignAudienceFilter,
  WahaChatOverviewRow,
} from '../types/gateway-campaigns';

const DAY_MS = 24 * 60 * 60 * 1000;

/** محادثة نشطة دلوقتي — ممنوع تتقطع بحملة. */
export const ACTIVE_CONVERSATION_MS = 72 * 60 * 60 * 1000;
/** أقل فترة بين حملتين لنفس الجهة. */
export const CAMPAIGN_COOLDOWN_MS = 30 * DAY_MS;
/** سقف أمان على حجم القراءة من Firestore (المشروع حسّاس لتكلفة القراءات). */
const CONVERSATION_SCAN_LIMIT = 4000;

function emptyExclusions(): Record<AudienceExclusionReason, number> {
  return {
    group_or_broadcast: 0,
    own_company_number: 0,
    opted_out: 0,
    sanad: 0,
    active_recently: 0,
    campaign_recently: 0,
    staff_number: 0,
    open_task: 0,
    tier_filtered: 0,
    stale_activity: 0,
    duplicate: 0,
    no_address: 0,
    over_cap: 0,
  };
}

/**
 * مفتاح موحّد للجهة عبر المصدرين.
 *
 * ⚠️ الـ`@lid` **مش رقم تليفون** ولازم يفضل في فضاء مفاتيح منفصل تمامًا. القياس
 * طلّع إن 625 من 629 محادثة على 38 عنوانها lid و WAHA بيرجّع `pn: null`، يعني
 * مفيش رقم أصلاً. البادئة هنا بتضمن إن lid عمره ما يتلخبط مع رقم.
 */
export function audienceKey(address: string): string | null {
  if (isLidJid(address)) {
    const d = lidDigits(address);
    return d ? `lid:${d}` : null;
  }
  const phone = normalizePhoneForConversationId(address);
  return phone ? `ph:${phone}` : null;
}

/**
 * بيستخرج رقم التليفون من **خانة الاسم** اللي WAHA بيرجّعها.
 *
 * ⚠️ الاكتشاف ده غيّر تصميم الملف: القياس يوم 6 سبتمبر طلّع إن **567 من 629**
 * محادثة على رقم 38 «اسمها» هو رقم التليفون نفسه — واتساب بيعرض الرقم للجهات
 * اللي مش محفوظة في التليفون، و WAHA بينقله زي ما هو مغلّف بعلامات اتجاه
 * (`U+2066 LEFT-TO-RIGHT ISOLATE` وأخواتها) عشان الرقم يتعرض صح جنب نص عربي.
 *
 * يعني الأرقام **موجودة** حتى للعناوين اللي WAHA بيقول عنها `pn: null`. وده
 * بيرجّع أربع حراسات كانت هتضيع مع الـlid:
 *   1. منع التكرار لما نفس العميل له خيط بالرقم وخيط بالـlid.
 *   2. مطابقة قايمة «قف» (مفهرسة بالرقم).
 *   3. استبعاد أرقام الموظفين (حرج على رقم 501 اللي عليه الحضور).
 *   4. استبعاد اللي عنده مهمة شغالة (`tasks.clientPhone`).
 *
 * بيرجّع `null` لو الاسم اسم بني آدم مش رقم — وساعتها الجهة بتفضل بمفتاح الـlid.
 */
export function extractPhoneFromDisplayName(name: string | null | undefined): string | null {
  if (!name) return null;
  // علامات الاتجاه الخفية: LRI/RLI/FSI/PDI + LRM/RLM
  const stripped = String(name).replace(/[⁦-⁩‎‏]/g, '').trim();
  if (!stripped) return null;
  // لازم يبقى شكله رقم بالكامل — أي حرف معناها ده اسم مش رقم
  if (!/^\+?[\d\s()\-.]+$/.test(stripped)) return null;
  return normalizePhoneForConversationId(stripped);
}

/** مفتاح الدمج: الرقم لو معروف (بيوحّد خيط الرقم مع خيط الـlid)، وإلا الـlid. */
function primaryKey(phone: string | null, address: string): string | null {
  if (phone) return `ph:${phone}`;
  return audienceKey(address);
}

function tierOf(row: { lastMessageTs: number | null; lastMessageFromMe: boolean | null }): AudienceTier {
  if (row.lastMessageTs == null || row.lastMessageFromMe == null) return 'no_history';
  return row.lastMessageFromMe ? 'outbound_last' : 'inbound_last';
}

/** ترتيب الإرسال: الأقوى دليلًا الأول (قرار §15.4 — ترتيب مش استبعاد). */
const TIER_ORDER: Record<AudienceTier, number> = {
  inbound_last: 0,
  outbound_last: 1,
  no_history: 2,
};

interface SessionRef {
  name: string;
  label: string;
  status: string;
  /** الجلسة الحيّة اللي هتبعت فعلاً عن الليبل ده. */
  live: boolean;
}

/**
 * بيرجّع كل الجلسات المرتبطة بليبل رقم — **الحيّة والميتة**.
 *
 * لازم الميتة كمان: شيل رقم وضيفه تاني بيولّد اسم جلسة عشوائي جديد، والمحادثات
 * القديمة بتفضل مربوطة بالاسم القديم (234 محادثة في الإنتاج كده دلوقتي). بناء
 * الجمهور بالليبل بيلمّ القديم والجديد، والإرسال بيروح على الجلسة الحيّة.
 */
export async function resolveSessionsForLabels(labels: string[], brandId?: string, deps = { getAdminDb, getBrandRegistry }): Promise<Map<string, SessionRef[]>> {
  const db = deps.getAdminDb();
  const snap = await db.collection('gateway_sessions').get();
  const brands = await deps.getBrandRegistry();
  const byLabel = new Map<string, SessionRef[]>();
  const wanted = new Set(labels.map((l) => String(l).trim()));

  for (const doc of snap.docs) {
    const d = doc.data() as { label?: string; status?: string; phone?: string; brandId?: string;
      sanadRestriction?: { active?: boolean; endsAtMs?: number } };
    if (brands.find(b => b.id === d.brandId)?.status === 'stopped' || brandId && d.brandId && d.brandId !== brandId) continue;
    const label = String(d.label || d.phone || '').trim();
    if (!label || !wanted.has(label)) continue;
    const list = byLabel.get(label) || [];
    list.push({
      name: doc.id,
      label,
      status: String(d.status || ''),
      live: (d.status === 'WORKING' || d.status === 'STARTING') && sanadOutreachHoldUntil(d, Date.now()) === null,
    });
    byLabel.set(label, list);
  }
  return byLabel;
}

/**
 * كاش قصير للمجموعات العامة (قايمة «قف» + الموظفين + المهام الشغالة).
 *
 * التلاتة دول **مش بيتغيروا حسب الرقم ولا الفلتر** — نفس النتيجة لأي حملة. من
 * غير كاش، كل ضغطة «احسب العدد» بتقرا `users` كلها + لحد 2000 مهمة + كل قايمة
 * الامتناع. المشروع ده عدّى بأزمة تجاوز حصة قراءات Firestore قبل كده، فالكاش
 * هنا مش تحسين رفاهية.
 *
 * 60 ثانية: قصيرة كفاية إن موظف اتضاف أو عميل قال «قف» يبان في الحملة الجاية،
 * وطويلة كفاية إن الأدمن يضغط «احسب» عشر مرات وهو بيظبط الفلاتر من غير تكلفة.
 */
const GLOBAL_SETS_TTL_MS = 60_000;
let _globalSetsCache: {
  at: number;
  optOuts: Set<string>;
  staff: Set<string>;
  openTasks: { keys: Set<string>; convIds: Set<string> };
} | null = null;

export async function loadGlobalExclusionSets(): Promise<{
  optOuts: Set<string>;
  staff: Set<string>;
  openTasks: { keys: Set<string>; convIds: Set<string> };
}> {
  if (_globalSetsCache && Date.now() - _globalSetsCache.at < GLOBAL_SETS_TTL_MS) {
    return _globalSetsCache;
  }
  const [optOuts, staff, openTasks] = await Promise.all([
    loadOptOutPhones(),
    loadStaffPhoneKeys(),
    loadOpenTaskKeys(),
  ]);
  _globalSetsCache = { at: Date.now(), optOuts, staff, openTasks };
  return _globalSetsCache;
}

/**
 * أرقامنا إحنا — عمرها ما تدخل حملة.
 *
 * ⚠️ **حارس حقيقي مش تحسين.** لو رقم بتاعنا دخل جمهور حملة، الرسالة بتوصل لرقم
 * تاني عندنا، والـAI بتاعه بيرد عليها أوتوماتيك، والرد بيرجع… لوب بين رقمين
 * بتوعنا بياكل السقف اليومي للاتنين ويبان لواتساب كترافيك آلي صريح.
 *
 * المصدر **WAHA الحيّ أولاً**: مستندات `gateway_sessions` بتتعمل من ويبهوك
 * `session.status` واللي مش دايمًا بيجيب `me`, فـ`jid` طلع `null` لجلستين من
 * الأربعة في الإنتاج (63 و38) — يعني الاعتماد على Firestore لوحدها كان بيسيب
 * نص أرقامنا بره الفلتر. WAHA بيرجّع `me.id` لكل جلسة شغالة دايمًا.
 */
export async function loadOwnAddressKeys(): Promise<{ keys: Set<string>; names: Set<string> }> {
  const keys = new Set<string>();
  /**
   * الأسماء الظاهرة (`pushName`) لأرقامنا — حارس تاني ضروري.
   *
   * أرقامنا بتظهر في قوايم بعض بعنوان `@lid` مالوش رقم مستخرَج، فمطابقة المفتاح
   * لوحدها بتفوّتهم. لكن واتساب بيعرض `pushName` بتاعنا («Cveeez») وده بيتخزّن
   * في خانة الاسم. المطابقة بالاسم بتقفل الفجوة دي.
   *
   * خطر الإيجابيات الكاذبة مقبول: عميل حقيقي اسمه الظاهر «Cveeez» بالحرف شبه
   * مستحيل، وتكلفة استبعاده مستلم واحد — مقابل منع لوب رد آلي بين رقمين بتوعنا.
   */
  const names = new Set<string>();

  // 1) الحيّ من WAHA — الأكمل
  try {
    if (isWahaConfigured()) {
      const { wahaSessionApi } = await import('./waha-client');
      const res = await wahaSessionApi('GET', '/api/sessions?all=true', undefined, 10000);
      if (!res.ok || !Array.isArray(res.data)) throw new Error('campaign_own_numbers_unavailable');
      if (res.ok && Array.isArray(res.data)) {
        for (const s of res.data as Array<{ me?: { id?: string; pushName?: string } | null }>) {
          const k = s?.me?.id ? audienceKey(String(s.me.id)) : null;
          if (k) keys.add(k);
          const pn = s?.me?.pushName?.trim().toLowerCase();
          if (pn && pn.length >= 3) names.add(pn);
        }
      }
    }
  } catch (e) {
    throw new Error('campaign_own_numbers_unavailable');
  }

  // 2) اللي متخزّن عندنا — بيكمّل لو WAHA مردّش
  try {
    const snap = await getAdminDb().collection('gateway_sessions').get();
    for (const doc of snap.docs) {
      const d = doc.data() as { phone?: string; jid?: string };
      for (const raw of [d.phone, d.jid]) {
        const k = raw ? audienceKey(String(raw)) : null;
        if (k) keys.add(k);
      }
    }
  } catch (e) {
    throw new Error('campaign_own_numbers_unavailable');
  }

  return { keys, names };
}

interface KnownConversation {
  sanad?: unknown;
  id: string;
  sessionName: string;
  name: string | null;
  phone: string | null;
  lid: string | null;
  lastMessageAtMs: number;
  optedOut: boolean;
  lastCampaignAtMs: number;
}

/** بيقرا محادثات البوابة الموجودة للجلسات دي (الحيّة والميتة). */
async function loadKnownConversations(sessionNames: string[]): Promise<Map<string, KnownConversation>> {
  const db = getAdminDb();
  const out = new Map<string, KnownConversation>();
  // `in` بيقبل 30 قيمة كحد أقصى — بنقسّم
  for (let i = 0; i < sessionNames.length; i += 25) {
    const chunk = sessionNames.slice(i, i + 25);
    if (chunk.length === 0) continue;
    const snap = await db
      .collection('gateway_conversations')
      .where('channelNumberId', 'in', chunk)
      .limit(CONVERSATION_SCAN_LIMIT)
      .get();
    if (snap.size >= CONVERSATION_SCAN_LIMIT) console.warn('[campaign-audience] conversation scan truncated', { limit: CONVERSATION_SCAN_LIMIT });
    for (const doc of snap.docs) {
      const d = doc.data() as Record<string, unknown>;
      const lid = typeof d.clientLid === 'string' ? d.clientLid : null;
      // الرقم من خانته، وإلا من الاسم (محادثات الـlid بيتخزّن فيها الرقم كاسم)
      const phone = normalizePhoneForConversationId(d.clientPhone as string | undefined)
        ?? extractPhoneFromDisplayName(d.clientName as string | undefined);
      const lastCampaign = d.lastCampaign as { sentAt?: Timestamp } | undefined;
      const conv: KnownConversation = {
        sanad: d.sanad,
        id: doc.id,
        sessionName: String(d.channelNumberId || ''),
        name: typeof d.clientName === 'string' ? d.clientName : null,
        phone,
        lid,
        lastMessageAtMs: toMs(d.lastMessageAt),
        optedOut: d.optedOut === true || d.campaignOptedOut === true,
        lastCampaignAtMs: toMs(lastCampaign?.sentAt),
      };
      // بنفهرس المحادثة تحت **كل** مفاتيحها (الرقم والـlid) عشان صف WAHA
      // يلاقيها بأي واحد فيهم — من غير كده نفس العميل بياخد رسالتين.
      const keys = [phone ? `ph:${phone}` : null, lid ? audienceKey(lid) : null].filter(Boolean) as string[];
      for (const key of keys) {
        // نفس العميل ممكن يكون له خيط على جلسة قديمة وجديدة — بنمسك الأحدث
        const prev = out.get(key);
        if (!prev || conv.lastMessageAtMs > prev.lastMessageAtMs) {
          out.set(key, isSanadExcluded(prev) ? { ...conv, sanad: prev!.sanad } : conv);
        } else if (isSanadExcluded(conv)) out.set(key, { ...prev, sanad: conv.sanad });
      }
    }
  }
  return out;
}

/** أرقام قالت «قف» — القايمة المشتركة مع الحملات الرسمية. */
async function loadOptOutPhones(): Promise<Set<string>> {
  const db = getAdminDb();
  const set = new Set<string>();
  try {
    const snap = await db.collection('broadcast_optouts').get();
    for (const doc of snap.docs) {
      const phone = normalizePhoneForConversationId((doc.data().phone as string) || doc.id);
      if (phone) set.add(`ph:${phone}`);
    }
  } catch {
    throw new Error('campaign_exclusions_unavailable');
  }
  return set;
}

/**
 * أرقام الموظفين — عمرها ما تدخل حملة تسويقية.
 *
 * ده كان مستحيل قبل ما نكتشف إن الرقم متخزّن في خانة الاسم. وهو **حرج** لرقم 501
 * تحديدًا: الرقم ده بيشتغل dual-mode (عملاء + تسجيل حضور الموظفين)، فبدون الفلتر
 * ده الحملة كانت هتوصل لموظفينك على خيوط الحضور بتاعتهم.
 */
async function loadStaffPhoneKeys(): Promise<Set<string>> {
  const db = getAdminDb();
  const keys = new Set<string>();
  try {
    const snap = await db.collection('users').get();
    for (const doc of snap.docs) {
      const d = doc.data() as { phoneNumber?: string; whatsapp?: string };
      for (const raw of [d.phoneNumber, d.whatsapp]) {
        const phone = normalizePhoneForConversationId(raw);
        if (phone) keys.add(`ph:${phone}`);
      }
    }
  } catch {
    throw new Error('campaign_exclusions_unavailable');
  }
  return keys;
}

/** جهات عندها مهمة شغالة — ما ينفعش يوصلها كلام تسويقي وسط شغل جاري. */
async function loadOpenTaskKeys(): Promise<{ keys: Set<string>; convIds: Set<string> }> {
  const db = getAdminDb();
  const keys = new Set<string>();
  const convIds = new Set<string>();
  const OPEN = ['new', 'in_progress', 'submitted', 'to_review', 'revision'];
  try {
    const snap = await db.collection('tasks').where('status', 'in', OPEN).limit(2000).get();
    for (const doc of snap.docs) {
      const d = doc.data() as { clientPhone?: string; conversationId?: string | null };
      const phone = normalizePhoneForConversationId(d.clientPhone);
      if (phone) keys.add(`ph:${phone}`);
      if (d.conversationId) convIds.add(String(d.conversationId));
    }
  } catch {
    throw new Error('campaign_exclusions_unavailable');
  }
  return { keys, convIds };
}

function toMs(v: unknown): number {
  const t = v as { toMillis?: () => number; _seconds?: number; seconds?: number } | undefined;
  if (!t) return 0;
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (typeof t._seconds === 'number') return t._seconds * 1000;
  if (typeof t.seconds === 'number') return t.seconds * 1000;
  return 0;
}

/**
 * بيبني الجمهور المرشّح. **مش بيكتب أي حاجة** — القرار للأدمن بعد المراجعة.
 */
export async function buildCampaignAudience(
  filter: GatewayCampaignAudienceFilter,
  brandId?: string,
): Promise<CampaignAudienceResult> {
  const excluded = emptyExclusions();
  const warnings: string[] = [];
  const now = Date.now();

  const sessionsByLabel = await resolveSessionsForLabels(filter.numberLabels, brandId);
  const allSessionNames: string[] = [];
  for (const list of sessionsByLabel.values()) for (const s of list) allSessionNames.push(s.name);

  for (const label of filter.numberLabels) {
    if (!sessionsByLabel.has(label)) warnings.push(`الرقم «${label}» مالوش جلسة مسجّلة`);
  }

  // رقم الحضور (dual-mode: عملاء + تسجيل حضور الموظفين) — تحذير صريح.
  // فلتر أرقام الموظفين بيمسك اللي عنده رقم مسجّل في `users`، بس الرقم ده قايمة
  // شاتاته مخلوطة بطبيعتها فالمراجعة البشرية عليه مش اختيارية.
  try {
    const { resolveAttendanceSessionNames } = await import('@/lib/attendance/employee-checkin');
    const attendance = await resolveAttendanceSessionNames();
    for (const [label, list] of sessionsByLabel) {
      if (list.some((s) => attendance.has(s.name))) {
        warnings.push(
          `⚠️ الرقم «${label}» هو رقم الحضور والانصراف — قايمة شاتاته فيها موظفين. راجع المستلمين واحد واحد قبل التشغيل.`,
        );
      }
    }
  } catch {
    /* التحذير تحسين — فشله مايوقفش البناء */
  }

  const [known, globals, ownKeys] = await Promise.all([
    loadKnownConversations(allSessionNames),
    loadGlobalExclusionSets(),
    loadOwnAddressKeys(),
  ]);
  const { optOuts, staff: staffKeys, openTasks } = globals;

  // ── المصدر 1: WAHA (الشامل) ─────────────────────────────────────────────
  const merged = new Map<string, CampaignAudienceEntry>();
  /** مفتاح بديل (lid) → المفتاح الأساسي (رقم) لنفس العميل. */
  const aliasKeys = new Map<string, string>();
  /** قايمة WAHA وصلت كاملة وفيها بيانات؟ بتحكم حارس الازدواج تحت. */
  let wahaListUsable = false;
  let scanned = 0;

  // ⚠️ جلب قوايم الشاتات **بالتوازي** لكل رقم.
  // القياس على 4 أرقام: تسلسلي = 64 ثانية، والراوت حدّه 60 — يعني بناء جمهور
  // على كل الأرقام كان بيقع بمهلة قبل ما يخلّص. كل نداء بيروح لسيرفر WAHA
  // مستقل عن التاني، فالتوازي هنا مجاني وبيرجّعها لحوالي 15 ثانية.
  const labelFetches = await Promise.all(
    [...sessionsByLabel].map(async ([label, sessions]) => {
      const liveSession = sessions.find((s) => s.live);
      if (!liveSession) {
        return { label, liveSession: null, rows: [] as WahaChatOverviewRow[], truncated: false, error: null as string | null };
      }
      if (!filter.includeUnimported || !isWahaConfigured()) {
        return { label, liveSession, rows: [] as WahaChatOverviewRow[], truncated: false, error: null as string | null };
      }
      const res = await wahaListChatOverviews(liveSession.name);
      return { label, liveSession, ...res };
    }),
  );

  if (filter.includeUnimported && !isWahaConfigured()) {
    warnings.push('WAHA مش متظبط على السيرفر — الجهات المستوردة اتساببت');
  }

  for (const { label, liveSession, rows, truncated, error } of labelFetches) {
    if (!liveSession) {
      warnings.push(`الرقم «${label}» مفيش جلسة شغالة — مش هينفع يبعت`);
      continue;
    }
    if (rows.length > 0 && !error && !truncated) wahaListUsable = true;
    if (error) warnings.push(`الرقم «${label}»: WAHA رجّع خطأ (${error}) — القايمة ممكن تكون ناقصة`);
    if (truncated) warnings.push(`الرقم «${label}»: القايمة اتقطعت قبل ما تخلص`);

    for (const row of rows) {
      scanned++;
      const entry = entryFromWahaRow(row, liveSession.name, label, known);
      if (!entry) { excluded.no_address++; continue; }
      const key = primaryKey(entry.phone, entry.address);
      if (!key) { excluded.no_address++; continue; }
      if (merged.has(key)) { excluded.duplicate++; continue; }
      merged.set(key, entry);
      // بنسجّل مفتاح الـlid كمان تحت نفس المدخل: لو نفس العميل ظهر تاني بعنوان
      // تاني (خيط قديم بالرقم مثلاً) يتحسب تكرار بدل ما ياخد رسالة تانية.
      if (entry.phone) {
        const lk = audienceKey(entry.address);
        if (lk && lk !== key) aliasKeys.set(lk, key);
      }
    }
  }

  // ── المصدر 2: Firestore (اللي WAHA مبيشوفهوش — محادثات قديمة اتمسحت من التليفون) ──
  const seenConvIds = new Set<string>();
  for (const [key, conv] of known) {
    if (merged.has(key) || aliasKeys.has(key)) continue;
    // نفس المحادثة مفهرسة تحت مفتاحين (رقم + lid) — منعدّيهاش مرتين
    if (seenConvIds.has(conv.id)) continue;
    seenConvIds.add(conv.id);

    // ⚠️ خطر الإرسال المزدوج — الحارس ده مقصود ومحسوب:
    //
    // محادثة في Firestore مفتاحها رقم، ومش ظاهرة في قايمة شاتات WAHA خالص، غالبًا
    // **نفس الشخص** اللي واتساب أعاد عنونة خيطه لـ`@lid`. لما الـlid ده يبقى لجهة
    // محفوظة في التليفون (اسمها اسم مش رقم) مفيش أي طريقة نربط الخيطين ببعض —
    // فالنتيجة رسالتين لنفس الإنسان، وده أقوى إشارة سبام ممكن نبعتها بإيدينا.
    //
    // بنستبعده. تكلفة الغلط في الاتجاه ده = مستلم واحد ضاع من 600. تكلفة الغلط في
    // الاتجاه التاني = عميل حقيقي بياخد نفس الإعلان مرتين من رقم شخصي.
    //
    // الاستثناء: لو قايمة WAHA نفسها مجتش (السيرفر واقع أو الاستيراد مقفول)،
    // ساعتها مفيش مصدر تاني أصلاً فمفيش خطر ازدواج → بنضمّه عادي.
    if (wahaListUsable && !conv.lid) {
      excluded.duplicate++;
      continue;
    }
    const label = labelForSession(conv.sessionName, sessionsByLabel);
    if (!label) continue;
    const liveSession = sessionsByLabel.get(label)?.find((s) => s.live);
    if (!liveSession) continue;
    scanned++;
    const address = conv.lid || conv.phone;
    if (!address) { excluded.no_address++; continue; }
    merged.set(key, {
      conversationId: conv.id,
      address,
      phone: conv.phone,
      name: cleanFirstName(conv.name),
      rawName: conv.name,
      sessionAssigned: liveSession.name,
      numberLabel: label,
      tier: conv.lastMessageAtMs ? 'inbound_last' : 'no_history',
      lastActivityMs: conv.lastMessageAtMs || null,
      known: true,
    });
  }

  // ── الاستثناءات ──────────────────────────────────────────────────────────
  const survivors: CampaignAudienceEntry[] = [];
  const allowedTiers = filter.tiers && filter.tiers.length ? new Set(filter.tiers) : null;

  for (const [key, entry] of merged) {
    // بنفحص المفتاحين: الرقم والـlid. جهة قالت «قف» على خيطها القديم بالرقم
    // مايصحش توصلها حملة على خيط الـlid الجديد.
    const altKey = audienceKey(entry.address);
    const keys = altKey && altKey !== key ? [key, altKey] : [key];
    if (keys.some(k => isSanadExcluded(known.get(k)))) { excluded.sanad++; continue; }

    if (keys.some((k) => ownKeys.keys.has(k))) { excluded.own_company_number++; continue; }
    // حارس الاسم: أرقامنا بتظهر لبعض بعنوان lid مالوش رقم، فبنمسكها بالـpushName
    if (entry.rawName && ownKeys.names.has(entry.rawName.trim().toLowerCase())) {
      excluded.own_company_number++; continue;
    }
    if (keys.some((k) => optOuts.has(k))) { excluded.opted_out++; continue; }
    if (keys.some((k) => staffKeys.has(k))) { excluded.staff_number++; continue; }

    const conv = keys.map((k) => known.get(k)).find(Boolean);
    if (conv?.optedOut) { excluded.opted_out++; continue; }
    if (conv && now - conv.lastMessageAtMs < ACTIVE_CONVERSATION_MS && conv.lastMessageAtMs > 0) {
      excluded.active_recently++; continue;
    }
    if (conv && conv.lastCampaignAtMs > 0 && now - conv.lastCampaignAtMs < CAMPAIGN_COOLDOWN_MS) {
      excluded.campaign_recently++; continue;
    }
    if (keys.some((k) => openTasks.keys.has(k)) || (conv && openTasks.convIds.has(conv.id))) {
      excluded.open_task++; continue;
    }
    if (allowedTiers && !allowedTiers.has(entry.tier)) { excluded.tier_filtered++; continue; }
    if (filter.lastActivityDays != null && entry.lastActivityMs != null) {
      if (now - entry.lastActivityMs > filter.lastActivityDays * DAY_MS) {
        excluded.stale_activity++; continue;
      }
    }
    survivors.push(entry);
  }

  // ترتيب الإرسال: الشريحة الأقوى الأول، وجوّه الشريحة الأحدث نشاطًا الأول
  survivors.sort((a, b) => {
    const t = TIER_ORDER[a.tier] - TIER_ORDER[b.tier];
    if (t !== 0) return t;
    return (b.lastActivityMs || 0) - (a.lastActivityMs || 0);
  });

  const cap = Math.max(1, filter.maxRecipients || 1);
  if (survivors.length > cap) {
    excluded.over_cap = survivors.length - cap;
  }

  return { entries: survivors.slice(0, cap), excluded, scanned, warnings };
}

function labelForSession(sessionName: string, byLabel: Map<string, SessionRef[]>): string | null {
  for (const [label, list] of byLabel) {
    if (list.some((s) => s.name === sessionName)) return label;
  }
  return null;
}

/** بيحوّل صف WAHA لجهة مرشّحة، ويربطها بمحادثة قايمة لو موجودة. */
function entryFromWahaRow(
  row: WahaChatOverviewRow,
  liveSession: string,
  label: string,
  known: Map<string, KnownConversation>,
): CampaignAudienceEntry | null {
  const lidKey = audienceKey(row.chatId);
  if (!lidKey) return null;

  const isLid = isLidJid(row.chatId);
  // الرقم: من العنوان لو مش lid، وإلا من خانة الاسم (شوف extractPhoneFromDisplayName)
  const phone = isLid
    ? extractPhoneFromDisplayName(row.name)
    : normalizePhoneForConversationId(row.chatId);

  // المحادثة القايمة ممكن تكون متسجّلة بأي من المفتاحين
  const conv = known.get(lidKey) ?? (phone ? known.get(`ph:${phone}`) : undefined);

  // العنوان اللي هيتبعت عليه: **الـlid زي ما هو** حتى لو عرفنا الرقم — ده العنوان
  // اللي رسايل العميل بتيجي منه، فالرد بينزل في نفس الخيط اللي المودريتور شايفه.
  const address = isLid ? row.chatId : phone;
  if (!address) return null;

  // مفتاح المحادثة: القايم لو موجود (عشان الرسالة تنزل في نفس الخيط)، وإلا
  // بنبني المفتاح القياسي على الجلسة الحيّة — نفس اللي الويبهوك هيعمله.
  const conversationId = conv?.id
    ?? (isLid
      ? buildGatewayLidConversationId(liveSession, row.chatId)
      : buildGatewayConversationId(liveSession, phone as string));

  const rawName = conv?.name || row.name;
  return {
    conversationId,
    address,
    phone: phone ?? conv?.phone ?? null,
    name: cleanFirstName(rawName),
    rawName: rawName ?? null,
    sessionAssigned: liveSession,
    numberLabel: label,
    tier: tierOf(row),
    lastActivityMs: row.lastMessageTs != null ? row.lastMessageTs * 1000 : (conv?.lastMessageAtMs || null),
    known: !!conv,
  };
}
