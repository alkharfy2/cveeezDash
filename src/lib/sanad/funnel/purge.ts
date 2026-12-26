import { randomUUID } from 'node:crypto';
import { FieldValue, type Firestore, type Query } from 'firebase-admin/firestore';
import { sanadLog } from '../redact';
import type { SanadBlobStore } from '../storage/blob-store';
import { purgeFile, revokeSubjectFiles, SANAD_FILES_COLLECTION } from '../storage/files';
import { SANAD_CV_MASTERS_COLLECTION, storedMasterDoc } from '../cv/store';
import { cleanupReviewerGrants } from '../gmail/reviewer';
import { readGmailConfig } from '../gmail/config';
import { cleanupOAuthArtifacts, endGmailForErasure, retryPendingRevokes } from '../gmail/oauth';
import { initialFunnelState } from './engine';
import { newSubjectId } from './ids';
import { SANAD_FORWARDS_COLLECTION } from './forwards';
import { SANAD_WAITLIST_COLLECTION } from '../plans/store';
import { REVIEW_ACCESSES } from '../review/queue';
import { acquireLease, conversationRef, deleteRefs, releaseLease, SANAD_CONVERSATIONS_COLLECTION, SANAD_HANDOFFS_COLLECTION,
  StaleFunnelLease } from './store';

// The job runs daily: starting at 89 days guarantees physical purge no later than 90 days (F8).
export const RETENTION_DAYS = 89;
const DAY_MS = 86_400_000;
const SANAD_OUTBOX_ACKS_COLLECTION = 'sanad_outbox_acks';
export const SUBJECT_PURGE_COLLECTIONS = ['sanad_tailored', 'sanad_digests', 'sanad_summaries', 'sanad_digest_builds',
  'sanad_bounce_reports', 'sanad_status_links', 'sanad_master_reminders', 'sanad_master_reminder_versions',
  'sanad_digest_delay_notices'] as const;
type PurgeDeps = { db: Firestore; blobStore: SanadBlobStore };
type PurgeReason = 'retention' | 'erasure';

async function deleteBatches(db: Firestore, query: Query): Promise<number> {
  let count = 0;
  for (;;) {
    const snap = await query.limit(200).get();
    if (snap.empty) return count;
    const batch = db.batch();
    snap.docs.forEach(doc => batch.delete(doc.ref));
    await batch.commit(); count += snap.size;
  }
}

/** Delete queued private replies and their acknowledgement indexes before losing the conversation. */
export async function purgeOutbox(db: Firestore, convId: string, requestMs: number | null = null): Promise<void> {
  let outbox = db.collection('sanad_outbox').where('convId', '==', convId).limit(200);
  for (;;) {
    const snap = await outbox.get();
    if (snap.empty) break;
    for (const entry of snap.docs) {
      if (requestMs !== null && !(entry.data().createdAtMs <= requestMs)) continue;
      // Delete indexes first: a retry can still find the entry if an intermediate write fails.
      await deleteBatches(db, db.collection(SANAD_OUTBOX_ACKS_COLLECTION).where('entryId', '==', entry.id));
      await entry.ref.delete();
    }
    outbox = outbox.startAfter(snap.docs[snap.docs.length - 1]);
  }
}

/** Keep message ids as deletion tombstones: both live delivery and history sync dedupe on existence. */
async function purgeGateway(db: Firestore, convId: string, gatewayConversationId: string,
  reason: PurgeReason, requestMs: number | null, nextSubject?: string): Promise<number> {
  let count = 0;
  let messages = db.collection('gateway_messages').where('conversationId', '==', gatewayConversationId)
    .where('privacy', '==', 'sanad').limit(200);
  for (;;) {
    const snap = await messages.get();
    if (snap.empty) break;
    const batch = db.batch();
    let updates = 0;
    for (const message of snap.docs) {
      const data = message.data();
      if (data.content?.purged === true || (nextSubject && data.sanadSubjectId === nextSubject)) continue;
      if (reason === 'erasure' && !(data.timestamp?.toMillis() <= requestMs!)) continue;
      batch.update(message.ref, { content: { purged: true }, purgedAt: FieldValue.serverTimestamp(),
        purgeReason: reason, sanadFileId: FieldValue.delete(), 'metadata.profileName': FieldValue.delete() });
      updates++;
    }
    if (updates) await batch.commit();
    count += updates;
    messages = messages.startAfter(snap.docs[snap.docs.length - 1]);
  }
  const gatewayRef = db.collection('gateway_conversations').doc(gatewayConversationId);
  // Backtick immediately follows underscore: this range covers exactly the sanad_ id prefix.
  let notes = gatewayRef.collection('notes').orderBy('__name__').startAt('sanad_').endBefore('sanad`').limit(200);
  for (;;) {
    const snap = await notes.get();
    if (snap.empty) break;
    const batch = db.batch();
    // An erasure covers only notes written up to its request: a fresh start's newer handoff note keeps its context.
    const covered = snap.docs.filter(note => reason === 'retention'
      || !(note.data().createdAt?.toMillis?.() > requestMs!));
    covered.forEach(note => batch.update(note.ref, { text: '', purgedAt: FieldValue.serverTimestamp(), purgeReason: reason }));
    if (covered.length) await batch.commit();
    notes = notes.startAfter(snap.docs[snap.docs.length - 1]);
  }
  await db.runTransaction(async tx => {
    // Read the summary too, so a concurrent inbound cannot have its fresh preview overwritten.
    const gateway = await tx.get(gatewayRef);
    const latest = await tx.get(db.collection('gateway_messages').where('conversationId', '==', gatewayConversationId)
      .orderBy('timestamp', 'desc').limit(1));
    const message = latest.docs[0]?.data();
    if (gateway.exists && message?.privacy === 'sanad' && message.content?.purged === true) {
      tx.update(gatewayRef, { lastMessage: '[محتوى سند اتمسح]' });
    }
  });
  await purgeOutbox(db, convId, reason === 'erasure' ? requestMs : null);
  let work = db.collection('sanad_gateway_work').where('gatewayConversationId', '==', gatewayConversationId).limit(200);
  for (;;) {
    const snap = await work.get();
    if (snap.empty) break;
    await deleteRefs(db, snap.docs.filter(item => item.data().status !== 'pending'
      && (reason === 'retention' || item.data().atMs <= requestMs!)).map(item => item.ref));
    work = work.startAfter(snap.docs[snap.docs.length - 1]);
  }
  return count;
}

async function purgeWithStatus({ db, blobStore }: PurgeDeps, convId: string, reason: PurgeReason, nowMs: number) {
  const owner = randomUUID();
  const lease = await acquireLease(db, convId, owner, nowMs);
  const result = { files: 0, messages: 0, gatewayMessages: 0, skippedBusy: false, purged: false };
  if (!lease.ok) {
    // A turn is in flight; leave everything for the next daily run.
    result.skippedBusy = (await conversationRef(db, convId).get()).data()?.lease?.untilMs > nowMs;
    return result;
  }
  try {
    const doc = lease.doc;
    // Recheck under the lease: the candidate query may have raced a new inbound or activation.
    const nextSubject = reason === 'retention' ? newSubjectId() : undefined;
    if (nextSubject) {
      // Webhooks do not take the turn lease. Rotate atomically with the final check so a
      // later inbound belongs to the next subject even during a long blob sweep.
      const rotated = await db.runTransaction(async tx => {
        const ref = conversationRef(db, convId);
        const live = (await tx.get(ref)).data();
        const sub = (await tx.get(db.collection('sanad_subscriptions').doc(convId))).data();
        const last = live?.state?.lastGenuineInboundMs;
        if (!live || live.lease?.owner !== owner || live.subjectId !== doc.subjectId || live.purge != null
          || typeof last !== 'number' || last > nowMs - RETENTION_DAYS * DAY_MS
          || (sub?.status === 'active' && sub.endsAtMs > nowMs && sub.expiredAtMs == null)) return false;
        tx.update(ref, { subjectId: nextSubject, revokedSubjects: [...doc.revokedSubjects, doc.subjectId],
          state: { ...initialFunnelState({ nowMs, synthetic: doc.state.synthetic, reads: doc.state.reads }), preview: doc.state.preview,
            erasureRequestedAtMs: live.state.erasureRequestedAtMs ?? null, freshStartAtMs: live.state.freshStartAtMs ?? null,
            lastGenuineInboundMs: last } });
        return true;
      });
      if (!rotated) return result;
    }
    const requestMs = doc.purge?.dueAtMs ?? doc.state.erasureRequestedAtMs;
    if (reason === 'erasure' && (!doc.revokedSubjects.length || requestMs === null || requestMs > nowMs)) return result;
    const subjects = reason === 'retention' ? [doc.subjectId, ...doc.revokedSubjects] : doc.revokedSubjects;
    for (const subject of new Set(subjects)) {
      await revokeSubjectFiles(db, subject, reason);
      // Metadata survives as purge proof, so paginate by document cursor, never by status/composite index.
      let query = db.collection(SANAD_FILES_COLLECTION).where('subjectKey', '==', subject).limit(200);
      for (;;) {
        const snap = await query.get();
        if (snap.empty) break;
        for (const file of snap.docs) {
          await purgeFile({ db, store: blobStore }, file.id);
          if (file.data().status !== 'purged') result.files++;
        }
        query = query.startAfter(snap.docs[snap.docs.length - 1]);
      }
    }
    // Erasure of a retired subject must not remove a master created after the fresh start.
    const masterRef = db.collection(SANAD_CV_MASTERS_COLLECTION).doc(convId);
    await db.runTransaction(async tx => {
      const master = await tx.get(masterRef);
      if (master.exists && subjects.includes(storedMasterDoc(master.data())!.subjectId)) tx.delete(masterRef);
    });
    // The head contains only a link id. Inspect its subject before purging links, under the conversation lease,
    // so erasing an older subject preserves the fresh start's head and link.
    const headRef = db.doc(`sanad_status_link_heads/${convId}`), head = (await headRef.get()).data();
    if (typeof head?.linkId === 'string' && /^[A-Za-z0-9_-]{43}$/.test(head.linkId)) {
      const link = (await db.doc(`sanad_status_links/${head.linkId}`).get()).data();
      if (!link || (link.convId === convId && subjects.includes(link.subjectId))) await deleteRefs(db, [headRef]);
    }
    // Subject ownership preserves records from a fresh start while an older subject is erased.
    for (const collection of SUBJECT_PURGE_COLLECTIONS) {
      let query = db.collection(collection).where('convId', '==', convId).limit(200);
      for (;;) {
        const snap = await query.get();
        if (snap.empty) break;
        await deleteRefs(db, snap.docs.filter(item => subjects.includes(item.data().subjectId)).map(item => item.ref));
        query = query.startAfter(snap.docs[snap.docs.length - 1]);
      }
    }
    // K4: Gmail access ends with the subject (revoked at Google; only hashed proof is kept). The funnel already
    // revoked it at the request (#71); this retries a failure.
    await endGmailForErasure(db, convId, subjects, { config: readGmailConfig(), nowMs });
    // K4 inventory: the seat waitlist entry (an erasure covers only an entry made before the request).
    const waitRef = db.collection(SANAD_WAITLIST_COLLECTION).doc(convId), waitSnap = await waitRef.get(), wait = waitSnap.data();
    if (wait && (reason === 'retention' || !(wait.atMs > requestMs!))) {
      try { await waitRef.delete({ lastUpdateTime: waitSnap.updateTime! }); }
      catch (error) {
        // A staff re-add after this read belongs to a fresh start; never delete the replacement.
        if ((error as { code?: number }).code !== 9) throw error; // FAILED_PRECONDITION
      }
    }
    const ref = conversationRef(db, convId);
    result.messages = await deleteBatches(db, reason === 'retention' ? ref.collection('messages')
      : ref.collection('messages').where('atMs', '<=', requestMs));
    // Dedup markers survive an erasure, so a redelivered erasure message is a duplicate, never a second erasure of
    // the fresh start. They hold no personal data: the transport passes opaque (keyed-hash) message ids.
    if (reason === 'retention') await deleteBatches(db, ref.collection('inbound'));
    // Filter the request time in code: a convId + atMs query would require a composite index.
    let forwards = db.collection(SANAD_FORWARDS_COLLECTION).where('convId', '==', convId).limit(200);
    for (;;) {
      const snap = await forwards.get();
      if (snap.empty) break;
      await deleteRefs(db, snap.docs.filter(doc => reason === 'retention' || doc.data().atMs <= requestMs!)
        .map(doc => doc.ref));
      forwards = forwards.startAfter(snap.docs[snap.docs.length - 1]);
    }
    let handoffs = db.collection(SANAD_HANDOFFS_COLLECTION).where('convId', '==', convId).limit(200);
    for (;;) {
      const snap = await handoffs.get();
      if (snap.empty) break;
      const batch = db.batch();
      snap.docs.forEach(doc => batch.update(doc.ref, { noteAr: '', receipt: null, findingAr: null, purgedAtMs: nowMs }));
      await batch.commit();
      handoffs = handoffs.startAfter(snap.docs[snap.docs.length - 1]);
    }
    if (doc.gateway) result.gatewayMessages = await purgeGateway(db, convId, doc.gateway.conversationId, reason, requestMs, nextSubject);
    // Consents, funnel events and hashed-number preview claims deliberately survive.
    await db.runTransaction(async tx => {
      const current = (await tx.get(ref)).data();
      if (current?.lease?.owner !== owner) throw new StaleFunnelLease();
      tx.update(ref, { revokedSubjects: [], purge: null, purgedAtMs: nowMs, purgeReason: reason,
        ...(reason === 'retention' && current.state.lastGenuineInboundMs === doc.state.lastGenuineInboundMs
          ? { 'state.lastGenuineInboundMs': null } : {}),
      });
    });
    result.purged = true;
    return result;
  } finally { await releaseLease(db, convId, owner); }
}

export async function purgeConversation(deps: PurgeDeps, convId: string, reason: PurgeReason, nowMs: number):
Promise<{ files: number; messages: number; gatewayMessages: number }> {
  const { files, messages, gatewayMessages } = await purgeWithStatus(deps, convId, reason, nowMs);
  return { files, messages, gatewayMessages };
}

export async function runSanadPurge(deps: PurgeDeps, nowMs: number, opts: { limit?: number; deadlineMs?: number } = {}) {
  const summary = { retention: 0, erasure: 0, files: 0, gatewayMessages: 0, skippedBusy: 0, errors: 0, gmailRevoked: 0, oauthCleaned: 0, reviewAccessesCleaned: 0, fileAccessesCleaned: 0 };
  const attempted = new Set<string>();
  const limit = opts.limit ?? 500;
  const expired = () => opts.deadlineMs !== undefined && Date.now() >= opts.deadlineMs;
  // Erasure first: a pending erasure must never purge the fresh subject through the retention path.
  for (const reason of ['erasure', 'retention'] as const) {
    if (expired() || attempted.size >= limit) break;
    const field = reason === 'erasure' ? 'purge.dueAtMs' : 'state.lastGenuineInboundMs';
    const cutoff = reason === 'erasure' ? nowMs : nowMs - RETENTION_DAYS * DAY_MS;
    let query = deps.db.collection(SANAD_CONVERSATIONS_COLLECTION).where(field, '<=', cutoff).orderBy(field).limit(100);
    for (;;) {
      if (expired() || attempted.size >= limit) break;
      const snap = await query.get();
      if (snap.empty) break;
      // Exempt current subscribers before counting the work limit; they must not starve expired subjects.
      const subscriptions = reason === 'retention' ? await deps.db.getAll(...snap.docs.map(doc =>
        deps.db.collection('sanad_subscriptions').doc(doc.id))) : [];
      const entitled = new Set(subscriptions.filter(sub => {
        const data = sub.data(); return data?.status === 'active' && data.endsAtMs > nowMs && data.expiredAtMs == null;
      }).map(sub => sub.id));
      for (const doc of snap.docs) {
        if (expired() || attempted.size >= limit) break;
        if (attempted.has(doc.id) || entitled.has(doc.id)) continue;
        if (reason === 'retention' && doc.data().purge != null) continue;
        attempted.add(doc.id);
        try {
          const result = await purgeWithStatus(deps, doc.id, reason, nowMs);
          summary.files += result.files;
          summary.gatewayMessages += result.gatewayMessages;
          if (result.skippedBusy) summary.skippedBusy++;
          if (result.purged) summary[reason]++;
        } catch { summary.errors++; sanadLog.error('purge', 'conversation purge failed', { convId: doc.id }); }
      }
      if (snap.size < 100) break;
      query = query.startAfter(snap.docs[snap.docs.length - 1]);
    }
  }
  // Gmail revocations that could not reach KMS or Google earlier, and expired connect links/states.
  try {
    const gmail = readGmailConfig();
    if (gmail && !expired()) summary.gmailRevoked = await retryPendingRevokes(deps.db, { config: gmail, nowMs, limit: 20 });
    if (gmail && !expired()) summary.gmailRevoked += await cleanupReviewerGrants(deps.db, { config: gmail, nowMs });
    if (!expired()) summary.oauthCleaned = await cleanupOAuthArtifacts(deps.db, nowMs);
  } catch { summary.errors++; sanadLog.error('purge', 'gmail cleanup failed'); }
  // Metadata-only access proofs expire after 30 days, independently of customer lifecycle.
  // At most five 200-row batches per run; leave any backlog for the next cron.
  for (const [collection, counter] of [[REVIEW_ACCESSES, 'reviewAccessesCleaned'], ['sanad_file_access', 'fileAccessesCleaned']] as const) {
    try {
      for (let batch = 0; batch < 5 && !expired(); batch++) {
        const snap = await deps.db.collection(collection).where('atMs', '<', nowMs - 30 * DAY_MS).limit(200).get();
        if (snap.empty) break;
        await deleteRefs(deps.db, snap.docs.map(doc => doc.ref));
        summary[counter] += snap.size;
        if (snap.size < 200) break;
      }
    } catch { summary.errors++; sanadLog.error('purge', 'access cleanup failed', { collection }); }
  }
  return summary;
}
