// npx tsx scripts/backfill-sanad-retention.ts [--repair-erasure] [--apply]
// Default mode repairs retention. The other mode requires matching processing consent evidence.
import { FieldPath, type DocumentData, type Firestore } from 'firebase-admin/firestore';
import { getAdminDb } from '../src/lib/firebase-admin';
import { protectedConversation } from '../src/lib/gateway/privacy';
import { protectionStart } from '../src/lib/gateway/privacy-backfill';
import { recordProtectedInbound } from '../src/lib/gateway/retention';
import { suppressionMillis } from '../src/lib/gateway/suppression-policy';
import { conversationIdFor } from '../src/lib/sanad/funnel/ids';
import { gatewayErasureActive } from '../src/lib/sanad/gateway/ownership';

const apply = process.argv.includes('--apply'), repair = process.argv.includes('--repair-erasure');
const counts = { scanned: 0, candidates: 0, writes: 0, busy: 0, missing: 0, noEvidence: 0, errors: 0 };

async function latestInbound(db: Firestore, id: string, gateway: DocumentData, funnel?: DocumentData) {
  const start = protectionStart(gateway, funnel);
  const last = suppressionMillis(gateway.lastInboundAt);
  let latest = last != null && last > (funnel?.purgedAtMs ?? 0) && (start == null || last >= start) ? last : 0;
  // Historical import and out-of-order delivery can leave the parent timestamp behind.
  const query = db.collection('gateway_messages').where('conversationId', '==', id)
    .select('direction', 'timestamp', 'privacy', 'content.purged').orderBy(FieldPath.documentId()).limit(300);
  let cursor = '';
  for (;;) {
    const page = await (cursor ? query.startAfter(cursor) : query).get();
    if (page.empty) return latest;
    for (const row of page.docs) {
      const m = row.data(), at = suppressionMillis(m.timestamp);
      if (m.direction === 'inbound' && !m.content?.purged && at != null
        && (m.privacy === 'sanad' || (start != null && at >= start))) latest = Math.max(latest, at);
    }
    cursor = page.docs.at(-1)!.id;
  }
}

async function run(db: Firestore) {
  for (const [field, value] of [['sanad.protected', true], ['sanad.owner', 'sanad']] as const) {
    const query = db.collection('gateway_conversations').where(field, '==', value).orderBy(FieldPath.documentId()).limit(100);
    let cursor = '';
    for (;;) {
      const page = await (cursor ? query.startAfter(cursor) : query).get();
      if (page.empty) break;
      for (const row of page.docs) {
        const gateway = row.data();
        if (field === 'sanad.owner' && gateway.sanad.protected) continue;
        counts.scanned++;
        try {
          const id = gateway.sanad.convId ?? conversationIdFor('gateway', row.id);
          const ref = db.collection('sanad_conversations').doc(id);
          const before = (await ref.get()).data();
          const at = repair ? 0 : await latestInbound(db, row.id, gateway, before);
          const result = await db.runTransaction(async tx => {
            const [parent, snapshot] = await tx.getAll(row.ref, ref);
            const g = parent.data(), c = snapshot.data();
            if (!g || !protectedConversation(g) || (g.sanad.convId ?? conversationIdFor('gateway', row.id)) !== id
              || c?.gateway && c.gateway.conversationId !== row.id) return 'missing';
            if (c?.lease?.untilMs > Date.now() || c?.subjectId !== before?.subjectId || c?.purgedAtMs !== before?.purgedAtMs) return 'busy';
            if (repair) {
              if (!gatewayErasureActive(g.sanad)) return null;
              const consent = c?.state?.consent;
              const barrier = Math.max(g.sanad.erasureRequestedAtMs ?? 0, g.sanad.erasureInboundAtMs ?? 0,
                c?.state?.erasureRequestedAtMs ?? 0, c?.purge?.dueAtMs ?? 0);
              if (!c || !consent?.inboundId || !(consent.atMs > barrier) || c.revokedSubjects?.includes(c.subjectId)) return 'noEvidence';
              const proof = (await tx.get(db.collection('sanad_consents').doc(`${id}_processing_${consent.inboundId}`))).data();
              if (proof?.kind !== 'processing' || proof.decision !== 'granted' || proof.convId !== id
                || proof.atMs !== consent.atMs || proof.inboundId !== consent.inboundId || proof.version !== consent.version
                || (await tx.get(db.collection('sanad_file_subjects').doc(c.subjectId))).data()?.revoked) return 'noEvidence';
              if (apply) {
                tx.update(ref, { 'state.erasureRequestedAtMs': barrier, 'state.freshStartAtMs': consent.atMs });
                tx.update(row.ref, { 'sanad.freshStartAtMs': consent.atMs });
              }
            } else {
              if (!at || at <= (c?.state?.lastGenuineInboundMs ?? 0)) return null;
              if (!g.channelNumberId || (!c && !g.clientPhone && !g.clientLid)) return 'missing';
              if (apply && !await recordProtectedInbound(db, tx, row.id, g.channelNumberId, g, at, Date.now())) throw new Error('missing_subject');
            }
            return 'candidates';
          });
          if (result) counts[result]++;
          if (result === 'candidates' && apply) counts.writes += repair ? 2 : 1;
        } catch { counts.errors++; }
      }
      cursor = page.docs.at(-1)!.id;
    }
  }
}

void Promise.resolve().then(() => run(getAdminDb())).catch(() => { counts.errors++; }).finally(() => {
  console.log(JSON.stringify(counts));
  if (counts.errors) process.exitCode = 1;
});
