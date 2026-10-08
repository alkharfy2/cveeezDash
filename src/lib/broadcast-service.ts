// Broadcast Service — Server-side Firestore operations for WhatsApp Broadcasts
import { initializeApp, getApps, cert, App } from 'firebase-admin/app';
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore';
import type {
  BroadcastStatus,
  BroadcastRecipientStatus,
  BroadcastOptoutSource,
  BroadcastAudienceType,
  BroadcastCustomFilter,
  BroadcastConversationSegment,
} from './types';

// ====== Firebase Admin Initialization (reuse existing app) ======

let app: App | undefined;
let db: ReturnType<typeof getFirestore> | null = null;

function getDb() {
  if (db) return db;

  if (getApps().length > 0) {
    app = getApps()[0];
    db = getFirestore(app);
    return db;
  }

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (serviceAccountJson) {
    try {
      const serviceAccount = JSON.parse(serviceAccountJson);
      app = initializeApp({ credential: cert(serviceAccount) });
      db = getFirestore(app);
      return db;
    } catch (error) {
      console.error('Failed to parse FIREBASE_SERVICE_ACCOUNT:', error);
    }
  }

  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY;

  if (!projectId || !clientEmail || !privateKey) {
    throw new Error('Firebase Admin credentials not configured');
  }

  if (privateKey.includes('\\n')) {
    privateKey = privateKey.replace(/\\n/g, '\n');
  }
  privateKey = privateKey.replace(/^["']|["']$/g, '');

  app = initializeApp({
    credential: cert({ projectId, clientEmail, privateKey }),
  });
  db = getFirestore(app);
  return db;
}

// ====== Constants ======

const BROADCASTS_COLLECTION = 'broadcasts';
const RECIPIENTS_SUBCOLLECTION = 'broadcast_recipients';
const OPTOUTS_COLLECTION = 'broadcast_optouts';
const CLIENTS_COLLECTION = 'clients';
const CONVERSATIONS_COLLECTION = 'whatsapp_conversations';

// Egypt marketing-template per-message price (Meta per-message pricing, 2026). Owner-confirmed.
const COST_PER_MESSAGE_EGP = 3.18;

// Days to exclude recently-messaged clients
const RECENT_MESSAGE_DAYS = 14;

// ====== Non-buyer conversation segments (re-engagement / win-back) ======
// These power audienceSource = 'conversations'. They target whatsapp_conversations
// (people who chatted but did NOT buy) — NOT the clients collection. See
// WHATSAPP_CAMPAIGNS_REVAMP_PLAN.md §4.

// MUST stay in sync with smart-follow-up-engine.ts so the campaigns path and the AI
// follow-up engine never disagree on what counts as "skip" or "AI-owned".
const CONV_SKIP_TAGS = ['completed', 'bad_client', 'lost', 'spam'];
const AI_LOOKBACK_DAYS = 4;            // engine's READ_LOOKBACK_DAYS — in-window leads newer than this are the engine's territory
const CONVERSATION_SCAN_LIMIT = 2000;  // Firestore read-cost guard (project is cost-sensitive)

export interface ConversationSegmentDef {
  key: BroadcastConversationSegment;
  /** Default recency window (days) for the lastMessageAt query. */
  recencyDays: number;
  /** went_cold uses a bounded range [now-coldMaxDays, now-coldMinDays]. */
  coldMinDays?: number;
  coldMaxDays?: number;
  /** Handoff-only: never bulk-send; route to a human (Queue page). Owner decision for hot leads. */
  handoffOnly?: boolean;
}

export const CONVERSATION_SEGMENTS: Record<BroadcastConversationSegment, ConversationSegmentDef> = {
  still_thinking:        { key: 'still_thinking',        recencyDays: 30 },
  price_ghost:           { key: 'price_ghost',           recencyDays: 30 },
  ai_never_messaged:     { key: 'ai_never_messaged',     recencyDays: 30 },
  hot_ready_to_buy:      { key: 'hot_ready_to_buy',      recencyDays: 14, handoffOnly: true },
  went_cold:             { key: 'went_cold',             recencyDays: 90, coldMinDays: 7, coldMaxDays: 90 },
  never_engaged_one_msg: { key: 'never_engaged_one_msg', recencyDays: 14 },
};

export function isConversationSegment(v: string): v is BroadcastConversationSegment {
  return Object.prototype.hasOwnProperty.call(CONVERSATION_SEGMENTS, v);
}

// Hot/ready-to-buy leads are handed to a human via the Queue page, never bulk-messaged.
export function isHandoffOnlySegment(v: string): boolean {
  return isConversationSegment(v) && CONVERSATION_SEGMENTS[v].handoffOnly === true;
}

// ====== Broadcast CRUD ======

export async function createBroadcast(data: {
  name: string;
  templateName: string;
  templateLanguage: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  templateComponents?: any[];
  targetAudience: { type: BroadcastAudienceType; customFilter?: BroadcastCustomFilter };
  createdBy: string;
  headerMediaUrl?: string;
}) {
  const db_ = getDb();
  const ref = db_.collection(BROADCASTS_COLLECTION).doc();

  // Store templateComponents as JSON string to avoid Firestore nested array limitations
  const componentsJson = JSON.stringify(data.templateComponents || []);

  const broadcast = {
    id: ref.id,
    name: data.name,
    templateName: data.templateName,
    templateLanguage: data.templateLanguage,
    templateComponentsJson: componentsJson,
    targetAudience: data.targetAudience,
    stats: {
      totalRecipients: 0,
      sent: 0,
      delivered: 0,
      read: 0,
      replied: 0,
      failed: 0,
      optedOut: 0,
      blocked: 0,
    },
    estimatedCost: 0,
    actualCost: 0,
    status: 'draft' as BroadcastStatus,
    batchSize: 20,
    batchDelaySeconds: 5,
    currentBatch: 0,
    createdBy: data.createdBy,
    headerMediaUrl: data.headerMediaUrl || null,
    createdAt: Timestamp.now(),
  };

  await ref.set(broadcast);
  return { ...broadcast, templateComponents: data.templateComponents || [] };
}

export async function getBroadcasts() {
  const db_ = getDb();
  const snap = await db_
    .collection(BROADCASTS_COLLECTION)
    .orderBy('createdAt', 'desc')
    .get();

  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

export async function getBroadcast(broadcastId: string) {
  const db_ = getDb();
  const doc = await db_.collection(BROADCASTS_COLLECTION).doc(broadcastId).get();
  if (!doc.exists) return null;
  const data = doc.data()!;
  // Restore templateComponents from JSON string
  if (data.templateComponentsJson && !data.templateComponents) {
    data.templateComponents = JSON.parse(data.templateComponentsJson);
  }
  return { id: doc.id, ...data };
}

export async function updateBroadcast(
  broadcastId: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: Record<string, any>
) {
  const db_ = getDb();
  await db_.collection(BROADCASTS_COLLECTION).doc(broadcastId).update(data);
}

export async function updateBroadcastStatus(
  broadcastId: string,
  status: BroadcastStatus,
  extra?: Record<string, unknown>
) {
  const db_ = getDb();
  await db_
    .collection(BROADCASTS_COLLECTION)
    .doc(broadcastId)
    .update({ status, ...extra });
}

// ====== Recipients ======

// Map audience types to service type labels in Arabic
const SERVICE_TYPE_MAP: Record<string, string> = {
  ats_only: 'سيرة ذاتية (ATS)',
  standard_cv_only: 'سيرة ذاتية (Standard)',
  linkedin_only: 'تحسين بروفايل لينكدإن',
  europass_only: 'سيرة ذاتية بنمط Europass',
  gulf_cv_only: 'سيرة ذاتية بنمط الخليج',
  portfolio_only: 'بورتفوليو أعمال',
  job_applications_only: 'تنسيق وتجهيز 10 مواقع توظيف',
  cv_edit_only: 'تعديل/تحسين السيرة',
};

export async function getTargetClients(
  audienceType: BroadcastAudienceType,
  customFilter?: BroadcastCustomFilter
) {
  const db_ = getDb();
  let q: FirebaseFirestore.Query = db_.collection(CLIENTS_COLLECTION);

  // Time-based filters
  const timeFilterDays: Record<string, number> = {
    recent_24hours: 1,
    recent_week: 7,
    recent_month: 30,
    recent_3months: 90,
  };

  if (timeFilterDays[audienceType]) {
    const cutoff = Timestamp.fromDate(
      new Date(Date.now() - timeFilterDays[audienceType] * 24 * 60 * 60 * 1000)
    );
    q = q.where('lastTaskDate', '>=', cutoff);
  } else if (audienceType === 'vip_only') {
    q = q.where('tier', 'in', ['silver', 'gold', 'vip', 'platinum']);
  } else if (audienceType === 'custom') {
    if (customFilter?.minSpent) {
      q = q.where('totalSpent', '>=', customFilter.minSpent);
    }
  }
  // all_clients and service-based filters: get all clients, filter later

  const snap = await q.get();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const clients = snap.docs.map(d => ({ id: d.id, ...(d.data() as any) }));

  // Must have a valid phone
  let filtered = clients.filter((c) => {
    const phone = c.phone || c.whatsapp;
    return phone && phone.length >= 10;
  });

  if (audienceType === 'custom' && customFilter?.maxSpent) {
    filtered = filtered.filter((c) => c.totalSpent <= customFilter.maxSpent!);
  }

  // Service-based filters: query tasks collection to find clients with specific service
  const serviceType = SERVICE_TYPE_MAP[audienceType];
  if (serviceType) {
    const tasksSnap = await db_.collection('tasks')
      .where('services', 'array-contains', { type: serviceType })
      .get();

    // If array-contains with object doesn't work, fall back to getting all tasks
    // and filtering client-side
    if (tasksSnap.empty) {
      // Fallback: get tasks and filter by service type in each service object.
      // Defensive cap so a missing composite index can't trigger a full-collection scan.
      const allTasksSnap = await db_.collection('tasks').limit(5000).get();
      const clientIdsWithService = new Set<string>();
      allTasksSnap.docs.forEach(doc => {
        const data = doc.data();
        const services = data.services || [];
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if (services.some((s: any) => s.type === serviceType)) {
          if (data.clientId) clientIdsWithService.add(data.clientId);
        }
      });
      filtered = filtered.filter(c => clientIdsWithService.has(c.id));
    } else {
      const clientIdsWithService = new Set<string>();
      tasksSnap.docs.forEach(doc => {
        const data = doc.data();
        if (data.clientId) clientIdsWithService.add(data.clientId);
      });
      filtered = filtered.filter(c => clientIdsWithService.has(c.id));
    }
  }

  // Oldest-first ordering for the recipient cap (Problem 3): sort by lastTaskDate ascending,
  // falling back to createdAt when lastTaskDate is missing (lastTaskDate is optional per task.ts).
  // Harmless for the preview path (count-only); gives deterministic oldest-first for create.
  filtered.sort((a, b) => {
    const aMs = toMs(a.lastTaskDate) || toMs(a.createdAt) || 0;
    const bMs = toMs(b.lastTaskDate) || toMs(b.createdAt) || 0;
    return aMs - bMs;
  });

  return filtered;
}
export interface ConversationTarget {
  id: string;            // conversationId
  name: string;
  phone: string;         // normalized (201xxxxxxxxx)
  lastMessageAtMs: number;
  windowOpenUntilMs: number; // max(serviceWindow, fep)
  inWindow: boolean;     // true → free-form deliverable now (AI engine territory)
  aiOwned: boolean;      // true → smart-follow-up engine handles this lead; campaigns must not send
}

function toMs(v: unknown): number {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const t = v as any;
  if (!t) return 0;
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (typeof t._seconds === 'number') return t._seconds * 1000;
  if (typeof t.seconds === 'number') return t.seconds * 1000;
  return 0;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function hasFunnelStage(conv: any, ...stages: string[]): boolean {
  const fs = conv.funnelStages;
  if (!fs || typeof fs !== 'object') return false;
  return stages.some((s) => fs[s] != null);
}

// Segment-specific predicate (base exclusions are applied separately).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function matchesSegment(segment: BroadcastConversationSegment, conv: any): boolean {
  switch (segment) {
    case 'still_thinking':
      return conv.hasReceivedQuote === true;
    case 'price_ghost':
      return conv.hasReceivedQuote !== true &&
        (hasFunnelStage(conv, 'pricing_inquiry', 'objection') || conv.latestAiIntent === 'pricing');
    case 'ai_never_messaged':
      return (!Array.isArray(conv.smartFollowUpHistory) || conv.smartFollowUpHistory.length === 0) &&
        !conv.lastSmartFollowUpAt && conv.followUpAwaitingReply !== true;
    case 'hot_ready_to_buy':
      return conv.leadLevel === 'hot' || conv.leadLevel === 'on_fire' || conv.lastEmotionalTone === 'ready_to_buy';
    case 'went_cold':
      return (conv.messageCount || 0) >= 2; // recency bounded by the query range
    case 'never_engaged_one_msg':
      return (conv.messageCount || 0) <= 3 && conv.hasReceivedQuote !== true &&
        !hasFunnelStage(conv, 'pricing_inquiry', 'objection', 'commitment');
    default:
      return false;
  }
}

/**
 * Fetch non-buyer conversations for a behavioral segment.
 * Returns ALL matched targets (with window/AI flags); the caller decides which to send to.
 * Base exclusions applied here: valid phone, not purchased, no skip tag, not opted-out (on the
 * conversation doc — broadcast_optouts is excluded by the caller via getOptouts()).
 */
export async function getTargetConversations(
  segment: BroadcastConversationSegment,
  opts?: { recencyDays?: number; order?: 'asc' | 'desc' }
): Promise<ConversationTarget[]> {
  const db_ = getDb();
  const def = CONVERSATION_SEGMENTS[segment];
  if (!def) return [];

  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const order: 'asc' | 'desc' = opts?.order === 'asc' ? 'asc' : 'desc';

  let q: FirebaseFirestore.Query = db_.collection(CONVERSATIONS_COLLECTION);
  if (segment === 'went_cold') {
    const oldCutoff = Timestamp.fromMillis(now - (def.coldMaxDays || 90) * dayMs);
    const recentCutoff = Timestamp.fromMillis(now - (def.coldMinDays || 7) * dayMs);
    q = q.where('lastMessageAt', '>=', oldCutoff).where('lastMessageAt', '<=', recentCutoff);
  } else {
    const days = opts?.recencyDays || def.recencyDays;
    const cutoff = Timestamp.fromMillis(now - days * dayMs);
    q = q.where('lastMessageAt', '>=', cutoff);
  }
  // orderBy stays on lastMessageAt (Firestore requires it to match the inequality field for
  // went_cold's range query). 'asc' keeps the OLDEST matches inside the CONVERSATION_SCAN_LIMIT
  // cap when the create path applies a recipient cap (oldest-first).
  q = q.orderBy('lastMessageAt', order).limit(CONVERSATION_SCAN_LIMIT);

  const snap = await q.get();
  const targets: ConversationTarget[] = [];

  for (const doc of snap.docs) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const conv = { id: doc.id, ...(doc.data() as any) };

    // Base exclusions
    const phone = normalizePhone(conv.clientPhone || conv.phone || '');
    if (phone.length < 10) continue;
    if (conv.optedOut === true) continue;
    const tags: string[] = Array.isArray(conv.tags) ? conv.tags : [];
    if (tags.includes('purchased') || hasFunnelStage(conv, 'purchased')) continue;
    if (tags.some((t) => CONV_SKIP_TAGS.includes(t))) continue;

    if (!matchesSegment(segment, conv)) continue;

    const lastMessageAtMs = toMs(conv.lastMessageAt);
    const windowOpenUntilMs = Math.max(toMs(conv.serviceWindowExpiresAt), toMs(conv.fepExpiresAt));
    const inWindow = windowOpenUntilMs > now;
    const is24hWindowOpen = toMs(conv.serviceWindowExpiresAt) > now;
    // AI-territory guard: the smart-follow-up engine owns leads it can still serve
    // (must be within the strict 24h window where free-form texts are allowed).
    const aiOwned = is24hWindowOpen && (
      conv.followUpAwaitingReply === true ||
      lastMessageAtMs >= now - AI_LOOKBACK_DAYS * dayMs
    );

    targets.push({
      id: conv.id,
      name: conv.clientName || 'بدون اسم',
      phone,
      lastMessageAtMs,
      windowOpenUntilMs,
      inWindow,
      aiOwned,
    });
  }

  return targets;
}

export async function getOptouts(): Promise<Set<string>> {
  const db_ = getDb();
  const snap = await db_.collection(OPTOUTS_COLLECTION).get();
  const phones = new Set<string>();
  snap.docs.forEach(d => {
    const data = d.data();
    if (data.phone) phones.add(normalizePhone(data.phone));
  });
  return phones;
}

export async function getRecentlyMessagedPhones(): Promise<Set<string>> {
  const db_ = getDb();
  const cutoff = Timestamp.fromDate(
    new Date(Date.now() - RECENT_MESSAGE_DAYS * 24 * 60 * 60 * 1000)
  );

  // Get broadcasts within the last 14 days then filter status client-side
  // to avoid needing a composite index for 'in' + '>='
  const broadcastsSnap = await db_
    .collection(BROADCASTS_COLLECTION)
    .where('createdAt', '>=', cutoff)
    .get();

  const phones = new Set<string>();
  for (const bDoc of broadcastsSnap.docs) {
    const bData = bDoc.data();
    // Only check completed/sending broadcasts
    if (bData.status !== 'completed' && bData.status !== 'sending') continue;

    const recipSnap = await db_
      .collection(BROADCASTS_COLLECTION)
      .doc(bDoc.id)
      .collection(RECIPIENTS_SUBCOLLECTION)
      .where('status', 'in', ['sent', 'delivered', 'read', 'replied'])
      .get();

    recipSnap.docs.forEach(r => {
      const data = r.data();
      if (data.clientPhone) phones.add(normalizePhone(data.clientPhone));
    });
  }

  return phones;
}

// Per-filter 30-day exclusion (DERIVE-BASED — no separate exclusion collection).
// Mirrors getRecentlyMessagedPhones but constrains to broadcasts whose targetAudience.type
// matches the given audienceType. Only sent/delivered/read/replied recipients are collected,
// so a 131053-FAILED send does NOT consume the per-filter slot (failed recipients remain
// re-includable by the same filter). Used ALONGSIDE the global 14-day guard as a floor.
export async function getPerFilterMessagedPhones(audienceType: string, days = 30): Promise<Set<string>> {
  const db_ = getDb();
  const cutoff = Timestamp.fromDate(
    new Date(Date.now() - days * 24 * 60 * 60 * 1000)
  );

  const broadcastsSnap = await db_
    .collection(BROADCASTS_COLLECTION)
    .where('createdAt', '>=', cutoff)
    .get();

  const phones = new Set<string>();
  for (const bDoc of broadcastsSnap.docs) {
    const bData = bDoc.data();
    // Only completed/sending broadcasts of the SAME filter type
    if (bData.status !== 'completed' && bData.status !== 'sending') continue;
    const tAudience = bData.targetAudience;
    if (!tAudience || tAudience.type !== audienceType) continue;

    const recipSnap = await db_
      .collection(BROADCASTS_COLLECTION)
      .doc(bDoc.id)
      .collection(RECIPIENTS_SUBCOLLECTION)
      .where('status', 'in', ['sent', 'delivered', 'read', 'replied'])
      .get();

    recipSnap.docs.forEach(r => {
      const data = r.data();
      if (data.clientPhone) phones.add(normalizePhone(data.clientPhone));
    });
  }

  return phones;
}

export async function saveRecipients(
  broadcastId: string,
  recipients: Array<{ clientId: string; clientName: string; clientPhone: string }>
) {
  const db_ = getDb();
  const batch = db_.batch();
  const baseRef = db_
    .collection(BROADCASTS_COLLECTION)
    .doc(broadcastId)
    .collection(RECIPIENTS_SUBCOLLECTION);

  for (const r of recipients) {
    const ref = baseRef.doc();
    batch.set(ref, {
      id: ref.id,
      clientId: r.clientId,
      clientName: r.clientName,
      clientPhone: normalizePhone(r.clientPhone),
      status: 'pending' as BroadcastRecipientStatus,
    });
  }

  // Firestore batch limit is 500
  await batch.commit();
}

export async function saveRecipientsBatched(
  broadcastId: string,
  recipients: Array<{ clientId: string; clientName: string; clientPhone: string }>
) {
  const BATCH_LIMIT = 450;
  for (let i = 0; i < recipients.length; i += BATCH_LIMIT) {
    const chunk = recipients.slice(i, i + BATCH_LIMIT);
    await saveRecipients(broadcastId, chunk);
  }
}

export async function getRecipients(broadcastId: string) {
  const db_ = getDb();
  const snap = await db_
    .collection(BROADCASTS_COLLECTION)
    .doc(broadcastId)
    .collection(RECIPIENTS_SUBCOLLECTION)
    .get();

  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

export async function getPendingRecipients(broadcastId: string) {
  const db_ = getDb();
  const snap = await db_
    .collection(BROADCASTS_COLLECTION)
    .doc(broadcastId)
    .collection(RECIPIENTS_SUBCOLLECTION)
    .where('status', '==', 'pending')
    .get();

  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

export async function updateRecipientStatus(
  broadcastId: string,
  recipientId: string,
  status: BroadcastRecipientStatus,
  extra?: Record<string, unknown>
) {
  const db_ = getDb();
  await db_
    .collection(BROADCASTS_COLLECTION)
    .doc(broadcastId)
    .collection(RECIPIENTS_SUBCOLLECTION)
    .doc(recipientId)
    .update({ status, ...extra });
}

export async function incrementBroadcastStat(
  broadcastId: string,
  field: string,
  value: number = 1
) {
  const db_ = getDb();
  await db_
    .collection(BROADCASTS_COLLECTION)
    .doc(broadcastId)
    .update({ [`stats.${field}`]: FieldValue.increment(value) });
}

// ====== Opt-outs ======

export async function addOptout(
  phone: string,
  clientName: string | undefined,
  source: BroadcastOptoutSource
) {
  const db_ = getDb();
  const normalized = normalizePhone(phone);
  const ref = db_.collection(OPTOUTS_COLLECTION).doc(normalized);
  await ref.set({
    id: normalized,
    phone: normalized,
    clientName: clientName || null,
    optedOutAt: Timestamp.now(),
    source,
  });
}

/**
 * Re-subscribes a customer. The opt-out record is consent evidence, so it is MOVED into
 * broadcast_optouts_history (one atomic batch) instead of deleted — owner rule (Oct 2026).
 * Readers keep keying "opted out" off the doc's existence in the live collection.
 */
export async function removeOptout(phone: string, removedBy: string | null = null) {
  const db_ = getDb();
  const ref = db_.collection(OPTOUTS_COLLECTION).doc(normalizePhone(phone));
  const prev = await ref.get();
  if (!prev.exists) return;
  const batch = db_.batch();
  batch.set(db_.collection('broadcast_optouts_history').doc(), {
    ...prev.data(),
    optedBackInAt: Timestamp.now(),
    optedBackInBy: removedBy,
  });
  batch.delete(ref);
  await batch.commit();
}

export async function getAllOptouts() {
  const db_ = getDb();
  const snap = await db_
    .collection(OPTOUTS_COLLECTION)
    .orderBy('optedOutAt', 'desc')
    .get();

  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

// ====== Cost ======

export function estimateCost(recipientCount: number): number {
  return Math.round(recipientCount * COST_PER_MESSAGE_EGP * 100) / 100;
}

// ====== Webhook helpers ======

export async function findRecipientByMessageId(wamid: string) {
  const db_ = getDb();
  // Called on EVERY delivery/read status webhook. Use the cached recent
  // broadcast list (7-day window) instead of re-scanning the broadcasts
  // collection per receipt. Non-broadcast messages short-circuit instantly.
  const recentIds = await getRecentBroadcastIds(db_);
  if (recentIds.length === 0) return null;

  for (const bId of recentIds) {
    const recipSnap = await db_
      .collection(BROADCASTS_COLLECTION)
      .doc(bId)
      .collection(RECIPIENTS_SUBCOLLECTION)
      .where('messageId', '==', wamid)
      .limit(1)
      .get();

    if (!recipSnap.empty) {
      const rDoc = recipSnap.docs[0];
      return {
        broadcastId: bId,
        recipientId: rDoc.id,
        ...rDoc.data(),
      };
    }
  }

  return null;
}

// Cache the "recent broadcasts" list across inbound webhooks. This query is
// phone-independent, so without a cache every single incoming message
// re-scans the broadcasts collection (1 + N reads/message). 60s TTL keeps
// it fresh enough for reply attribution while cutting webhook reads ~90%.
let _recentBroadcastsCache: { ids: string[]; expires: number } | null = null;
const RECENT_BROADCASTS_TTL_MS = 60_000;

async function getRecentBroadcastIds(db_: ReturnType<typeof getFirestore>): Promise<string[]> {
  if (_recentBroadcastsCache && _recentBroadcastsCache.expires > Date.now()) {
    return _recentBroadcastsCache.ids;
  }
  const cutoff = Timestamp.fromDate(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000));
  const snap = await db_
    .collection(BROADCASTS_COLLECTION)
    .where('status', 'in', ['sending', 'completed'])
    .where('createdAt', '>=', cutoff)
    .orderBy('createdAt', 'desc')
    .get();
  const ids = snap.docs.map(d => d.id);
  _recentBroadcastsCache = { ids, expires: Date.now() + RECENT_BROADCASTS_TTL_MS };
  return ids;
}

// Find the most recent broadcast that sent to this phone number
export async function findRecentBroadcastByPhone(phone: string) {
  const db_ = getDb();
  const normalized = normalizePhone(phone);

  const recentIds = await getRecentBroadcastIds(db_);
  // No active broadcasts in the last 7 days → this can't be a broadcast reply.
  if (recentIds.length === 0) return null;

  for (const bId of recentIds) {
    const recipSnap = await db_
      .collection(BROADCASTS_COLLECTION)
      .doc(bId)
      .collection(RECIPIENTS_SUBCOLLECTION)
      .where('clientPhone', '==', normalized)
      .where('status', 'in', ['sent', 'delivered', 'read'])
      .limit(1)
      .get();

    if (!recipSnap.empty) {
      return { broadcastId: bId };
    }
  }
  return null;
}

// ====== Phone normalization ======

function normalizePhone(phone: string): string {
  let cleaned = phone.replace(/[^0-9]/g, '');
  // Egyptian numbers: convert 01xxxxxxxxx to 201xxxxxxxxx
  if (cleaned.startsWith('0') && cleaned.length === 11) {
    cleaned = '2' + cleaned;
  }
  return cleaned;
}
