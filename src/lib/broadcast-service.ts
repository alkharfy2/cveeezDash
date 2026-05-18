// Broadcast Service — Server-side Firestore operations for WhatsApp Broadcasts
import { initializeApp, getApps, cert, App } from 'firebase-admin/app';
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore';
import type {
  BroadcastStatus,
  BroadcastRecipientStatus,
  BroadcastOptoutSource,
  BroadcastAudienceType,
  BroadcastCustomFilter,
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

const COST_PER_MESSAGE_EGP = 0.85;

// Days to exclude recently-messaged clients
const RECENT_MESSAGE_DAYS = 14;

// ====== Broadcast CRUD ======

export async function createBroadcast(data: {
  name: string;
  templateName: string;
  templateLanguage: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  templateComponents?: any[];
  targetAudience: { type: BroadcastAudienceType; customFilter?: BroadcastCustomFilter };
  createdBy: string;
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
      // Fallback: get tasks and filter by service type in each service object
      const allTasksSnap = await db_.collection('tasks').get();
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

  return filtered;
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

export async function removeOptout(phone: string) {
  const db_ = getDb();
  await db_.collection(OPTOUTS_COLLECTION).doc(normalizePhone(phone)).delete();
}

export async function isPhoneOptedOut(phone: string): Promise<boolean> {
  const db_ = getDb();
  const doc = await db_
    .collection(OPTOUTS_COLLECTION)
    .doc(normalizePhone(phone))
    .get();
  return doc.exists;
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
