import { safeErrorDetail } from '@/lib/sanad/redact';
import { gatewayLogRef } from '@/lib/sanad/gateway/ids';
import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FieldPath, Timestamp, type Firestore, type Query } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { scoreConversation } from '@/ai/flows/conversation-score';
import { mergeWeights } from '@/lib/quality/score-model';
import type { EvidenceMessage, ReviewStaff } from '@/lib/quality/conversation-evidence';
import {
  conversationReviewRevision, REVIEW_CHANNELS, REVIEW_COLLECTION, REVIEW_COVERAGE_COLLECTION,
  REVIEW_SOURCES, REVIEW_VERSION, reviewDateMs, reviewDocumentId, reviewThreadId,
  type ConversationReviewDoc, type ReviewChannel,
} from '@/lib/quality/review-contract';
import {
  evaluateConversationReviews, interleaveReviewCandidates, loadReviewTranscript,
  REVIEW_JOB_COLLECTION, REVIEW_WORKER_COLLECTION, REVIEW_QUIET_MS, reviewRetryDelay, type ReviewJob,
} from '@/lib/server/conversation-review-worker';

export const maxDuration = 300;
const PAGE_SIZE = 8;
const MAX_JOBS = 40;
const LEASE_MS = 10 * 60_000;
const RUN_MS = 240_000;
interface ScanCursor { old?: string; fresh?: { at: Timestamp; id: string } }
interface Candidate { channel: ReviewChannel; id: string; data: Record<string, unknown> }
type WorkerState = { cursors?: Partial<Record<ReviewChannel, ScanCursor>>; leaseOwner?: string; leaseUntil?: unknown };

/** Durable inventory sweep + retry queue. Existing v1/v2 payroll collections are untouched. */
export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: 'cron_secret_not_configured' }, { status: 503 });
  if (req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const db = getAdminDb();
  const owner = randomUUID();
  const stateRef = db.collection(REVIEW_WORKER_COLLECTION).doc('v3');
  const started = Date.now();
  let state: WorkerState | null = null;
  try {
    state = await db.runTransaction(async tx => {
      const snapshot = await tx.get(stateRef);
      const data = (snapshot.data() ?? {}) as WorkerState;
      if (reviewDateMs(data.leaseUntil) > started) return null;
      tx.set(stateRef, { leaseOwner: owner, leaseUntil: Timestamp.fromMillis(started + LEASE_MS) }, { merge: true });
      return data;
    });
    if (!state) return NextResponse.json({ ok: true, busy: true });
    const weights = mergeWeights((await db.collection('conversation_score_settings').doc('config').get()).data());
    const staffSnapshot = await db.collection('users').where('role', 'in', ['admin', 'moderator', 'team_leader', 'moderator_manager']).get();
    const staff = new Map<string, ReviewStaff>(staffSnapshot.docs.map(doc => [doc.id, doc.data() as ReviewStaff]));
    const cursors = { ...(state.cursors ?? {}) };
    const groups = await Promise.all(REVIEW_CHANNELS.map(async channel => {
      const collection = db.collection(REVIEW_SOURCES[channel].conversations);
      const cursor = cursors[channel] ?? {};
      let fresh: Query = collection.where('lastMessageAt', '<=', Timestamp.fromMillis(started - REVIEW_QUIET_MS))
        .orderBy('lastMessageAt', 'desc').orderBy(FieldPath.documentId(), 'desc');
      let old: Query = collection.orderBy(FieldPath.documentId(), 'asc');
      if (cursor.fresh) fresh = fresh.startAfter(cursor.fresh.at, cursor.fresh.id);
      if (cursor.old) old = old.startAfter(cursor.old);
      const [freshPage, oldPage] = await Promise.all([fresh.limit(PAGE_SIZE).get(), old.limit(PAGE_SIZE).get()]);
      const lastFresh = freshPage.docs.at(-1);
      cursors[channel] = {
        ...(oldPage.size === PAGE_SIZE ? { old: oldPage.docs.at(-1)!.id } : {}),
        ...(freshPage.size === PAGE_SIZE && lastFresh ? { fresh: { at: lastFresh.data().lastMessageAt, id: lastFresh.id } } : {}),
      };
      return interleaveReviewCandidates([
        freshPage.docs.map(doc => ({ channel, id: doc.id, data: doc.data() })),
        oldPage.docs.map(doc => ({ channel, id: doc.id, data: doc.data() })),
      ]);
    }));
    const unique = new Map<string, Candidate>();
    for (const candidate of interleaveReviewCandidates(groups)) {
      if (reviewDateMs(candidate.data.lastMessageAt) > started - REVIEW_QUIET_MS) continue;
      unique.set(reviewThreadId(candidate.channel, candidate.id), candidate);
    }
    // Enqueue everything discovered before advancing the cursor. A crash can replay
    // this page, but cannot permanently skip candidates beyond the model-call budget.
    let queued = 0;
    for (const [key, candidate] of unique) {
      const revision = conversationReviewRevision(candidate.channel, candidate.data);
      queued += Number(await db.runTransaction(async tx => {
        const markerRef = db.collection(REVIEW_COVERAGE_COLLECTION).doc(key);
        const jobRef = db.collection(REVIEW_JOB_COLLECTION).doc(key);
        const [marker, job] = await Promise.all([tx.get(markerRef), tx.get(jobRef)]);
        if (marker.data()?.version === REVIEW_VERSION && marker.data()?.sourceRevision === revision && marker.data()?.status !== 'failed') return false;
        if (job.exists && job.data()?.sourceRevision === revision) return false;
        tx.set(jobRef, { channel: candidate.channel, conversationId: candidate.id, sourceRevision: revision,
          attempts: 0, enqueuedAt: Timestamp.now(), retryAt: Timestamp.now() } satisfies ReviewJob);
        return true;
      }));
    }
    await db.runTransaction(async tx => {
      const current = await tx.get(stateRef);
      if (current.data()?.leaseOwner !== owner) throw new Error('review_worker_lease_lost');
      // Replace the cursor map: merge:true would retain keys that must reset at EOF.
      tx.update(stateRef, { cursors, leaseUntil: Timestamp.fromMillis(Date.now() + LEASE_MS) });
    });
    const jobs = await db.collection(REVIEW_JOB_COLLECTION).where('retryAt', '<=', Timestamp.now()).orderBy('retryAt', 'asc').limit(MAX_JOBS).get();
    let scored = 0, classified = 0, failed = 0, stale = 0, processed = 0;
    const serviceCache = new Map<string, string>();
    for (const jobSnapshot of jobs.docs) {
      if (Date.now() - started >= RUN_MS) break;
      const job = jobSnapshot.data() as ReviewJob;
      if (!REVIEW_CHANNELS.includes(job.channel) || !job.conversationId) { await jobSnapshot.ref.delete(); continue; }
      const source = REVIEW_SOURCES[job.channel];
      const conversationRef = db.collection(source.conversations).doc(job.conversationId);
      const conversationSnapshot = await conversationRef.get();
      if (!conversationSnapshot.exists) { await jobSnapshot.ref.delete(); continue; }
      const conversation = conversationSnapshot.data()!;
      const last = reviewDateMs(conversation.lastMessageAt);
      if (last > Date.now() - REVIEW_QUIET_MS) {
        await jobSnapshot.ref.update({ retryAt: Timestamp.fromMillis(last + REVIEW_QUIET_MS) });
        continue;
      }
      const revision = conversationReviewRevision(job.channel, conversation);
      let documents: ConversationReviewDoc[];
      try {
        const loaded = await loadReviewTranscript(async (afterId, limit) => {
          let query: Query = db.collection(source.messages).where('conversationId', '==', job.conversationId)
            .orderBy(FieldPath.documentId(), 'asc');
          if (afterId) query = query.startAfter(afterId);
          const page = await query.limit(limit).get();
          return page.docs.map(doc => ({ ...doc.data(), id: doc.id } as EvidenceMessage));
        });
        const serviceContext = await getServiceContext(db, job.channel, conversation, serviceCache);
        documents = await evaluateConversationReviews({ channel: job.channel, conversationId: job.conversationId,
          conversation, messages: loaded.messages, truncated: loaded.truncated, staff, weights, now: Timestamp.now(),
          serviceContext, score: scoreConversation });
      } catch (error) {
        // Storage failures stay in the durable queue; they do not get a fake grade.
        await jobSnapshot.ref.update({ sourceRevision: revision, attempts: job.attempts + 1,
          retryAt: Timestamp.fromMillis(Date.now() + reviewRetryDelay(job.attempts + 1)), lastError: 'evidence_load_failed' });
        failed++; console.error('[conversation-review] evidence load failed', job.channel, gatewayLogRef(job.conversationId), safeErrorDetail(error));
        continue;
      }
      const published = await db.runTransaction(async tx => {
        const markerRef = db.collection(REVIEW_COVERAGE_COLLECTION).doc(jobSnapshot.id);
        const [current, latest] = await Promise.all([tx.get(stateRef), tx.get(conversationRef)]);
        if (current.data()?.leaseOwner !== owner || reviewDateMs(current.data()?.leaseUntil) < Date.now()) throw new Error('review_worker_lease_lost');
        if (!latest.exists) { tx.delete(jobSnapshot.ref); return false; }
        if (conversationReviewRevision(job.channel, latest.data()!) !== revision) {
          tx.set(jobSnapshot.ref, { ...job, sourceRevision: conversationReviewRevision(job.channel, latest.data()!), attempts: 0, retryAt: Timestamp.now() });
          return false;
        }
        const refs = documents.map(doc => db.collection(REVIEW_COLLECTION).doc(reviewDocumentId(job.channel, job.conversationId, doc.moderatorId)));
        const previous = await Promise.all(refs.map(ref => tx.get(ref)));
        documents.forEach((doc, index) => {
          const prior = previous[index].data();
          // Owner rule (2026-10-08): evaluations are never deleted or silently replaced. A
          // re-evaluation keeps the superseded grade under history/ before overwriting it.
          if (prior && prior.sourceRevision !== doc.sourceRevision) {
            tx.set(refs[index].collection('history').doc(), { ...prior, supersededAt: Timestamp.now() });
          }
          tx.set(refs[index], { ...doc, createdAt: prior?.createdAt ?? doc.createdAt });
        });
        const moderatorIds = documents.flatMap(doc => doc.moderatorId ? [doc.moderatorId] : []);
        // Former participants (and the unattributed placeholder) keep their last review as
        // history instead of being deleted: buildQualityResponse only reads reviews whose
        // sourceRevision matches the current coverage marker, so stale ones never count.
        const status = aggregateStatus(documents);
        tx.set(markerRef, { version: REVIEW_VERSION, conversationId: job.conversationId, channel: job.channel,
          sourceRevision: revision, sourceLastMessageAt: conversation.lastMessageAt ?? null, evaluatedAt: Timestamp.now(), moderatorIds, status });
        if (status === 'failed') tx.set(jobSnapshot.ref, { ...job, sourceRevision: revision, attempts: job.attempts + 1,
          retryAt: Timestamp.fromMillis(Date.now() + reviewRetryDelay(job.attempts + 1)), lastError: 'model_evaluation_failed' });
        else tx.delete(jobSnapshot.ref);
        tx.update(stateRef, { leaseUntil: Timestamp.fromMillis(Date.now() + LEASE_MS) });
        return true;
      });
      processed++;
      if (!published) { stale++; continue; }
      for (const doc of documents) if (doc.status === 'scored') scored++; else if (doc.status === 'failed') failed++; else classified++;
    }
    return NextResponse.json({ ok: true, discovered: unique.size, queued, processed, scored, classified, failed, stale });
  } catch (error) {
    console.error('[conversation-review] worker failed', safeErrorDetail(error));
    return NextResponse.json({ error: 'conversation_review_worker_failed' }, { status: 500 });
  } finally {
    if (state) await db.runTransaction(async tx => {
      const current = await tx.get(stateRef);
      if (current.data()?.leaseOwner === owner) tx.update(stateRef, { leaseUntil: Timestamp.fromMillis(0), leaseOwner: '' });
    }).catch(error => console.error('[conversation-review] lease release failed', error));
  }
}

function aggregateStatus(documents: ConversationReviewDoc[]): ConversationReviewDoc['status'] {
  for (const status of ['failed', 'unanswered', 'insufficient', 'unattributed', 'scored', 'automated'] as const) {
    if (documents.some(doc => doc.status === status)) return status;
  }
  return 'insufficient';
}

async function getServiceContext(db: Firestore, channel: ReviewChannel, conversation: Record<string, unknown>, cache: Map<string, string>): Promise<string> {
  const brandId = String(conversation.brandId || (channel === 'sales' ? 'promptmaster' : channel === 'official' ? 'cveeez' : 'unknown'));
  const cached = cache.get(brandId);
  if (cached) return cached;
  let context: string;
  if (brandId === 'cveeez') context = 'Cveeez: كتابة CV وخطابات تقديم وتحسين LinkedIn وATS. لا ضمان وظيفة أو وعود توظيف؛ لا تفترض خصمًا غير مصرح به دون سياسة موثقة.';
  else if (brandId === 'promptmaster') context = 'برومبت ماستر: خدمات وأدوات الذكاء الاصطناعي والبرومبتات. لا تطبق قائمة بيع السير الذاتية أو قواعد توظيف عليها.';
  else {
    const brand = (await db.collection('gateway_brands').doc(brandId).get()).data();
    context = `${String(brand?.label || brandId)}: ${String(brand?.description || brand?.serviceDescription || 'الخدمة غير موثقة هنا؛ استدل من النص ولا تخترع سياسة أسعار أو ضمانات.').slice(0, 4000)}`;
  }
  cache.set(brandId, context);
  return context;
}
