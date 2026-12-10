import { erasureActive } from '../funnel/erasure';
import { randomUUID } from 'node:crypto';
import { FieldPath } from 'firebase-admin/firestore';
import { liveDeliveryEnabled, readSanadRuntimeFresh } from '../config';
import { readCustomerKill } from '../safety/kill';
import type { Conversation } from '../funnel/store';
import { runFunnelTurn } from '../funnel/runner';
import { OAUTH, type GmailToken } from '../gmail/oauth';
import { claimableReconnect, prepareReconnect, writeReconnectClaim } from '../gmail/reconnect';
import { sanadLog } from '../redact';
import { readDailyConfig } from './config';
import { digestIdFor, digestSkipReason } from './store';
import type { DigestDeps } from './digest';
import type { Digest } from './types';

/** A disconnected customer may have zero eligible kit allocations. They still get today's normal
 * morning-list turn (possibly empty) with its reconnect line, never a separate proactive message. */
export async function runReconnectDigests(deps: DigestDeps, opts: {
  nowMs: number; ymd: string; digestAtMs: number; withinBudget: () => boolean;
}): Promise<void> {
  if (!liveDeliveryEnabled(deps.env)) return;
  const { db } = deps, ref = db.doc(`sanad_digest_runs/gmail_notices_${opts.ymd}`), token = randomUUID();
  const runtime = deps.runtime ?? await readSanadRuntimeFresh(deps.env, db);
  if (!runtime.enabled || runtime.killed || runtime.dryRun || !(await readDailyConfig(db)).enabled) return;
  try {
    const pass = await db.runTransaction(async tx => {
      const old = (await tx.get(ref)).data();
      if (old?.complete || (old?.untilMs ?? 0) > opts.nowMs) return null;
      const next = { after: old?.after ?? null, token, untilMs: opts.nowMs + 90_000, complete: false };
      tx.set(ref, next); return next;
    });
    if (!pass) return;
    let after: string | null = pass.after;
    try {
      for (let scanned = 0; opts.withinBudget() && scanned < 100;) {
        let q = db.collection('sanad_subscriptions').where('status', '==', 'active').orderBy(FieldPath.documentId()).limit(10);
        if (after) q = q.startAfter(after);
        const page = await q.get();
        let retry = false;
        for (const row of page.docs) {
          if (!opts.withinBudget()) break;
          scanned++; after = row.id;
          const t = (await db.doc(`${OAUTH.tokens}/${row.id}`).get()).data() as GmailToken | undefined;
          if (t && (t.kind !== 'customer' || !t.reconnectPending || (t.endedAtMs ?? Infinity) > opts.digestAtMs)) continue;
          const [sub, conv, digest] = await db.getAll(db.doc(`sanad_subscriptions/${row.id}`),
            db.doc(`sanad_conversations/${row.id}`), db.doc(`sanad_digests/${digestIdFor(row.id, opts.ymd)}`));
          const s = sub.data(), c = conv.data() as Conversation | undefined;
          if (!c || c.transport === 'sim' || erasureActive(c.state, c.purge) || digestSkipReason(c.state) || s?.status !== 'active' || s.test === true
            || s.transport === 'sim' || !(s.endsAtMs > opts.nowMs) || s.expiredAtMs != null || await readCustomerKill(db, row.id)) continue;
          if (!digest.exists) {
            const allocations = await db.collection('sanad_allocations').where('convId', '==', row.id)
              .where('digestYmd', '==', opts.ymd).limit(1).get();
            if (!allocations.empty) continue; // Existing preparation owns the morning mapping, including translation gates.
            const reconnect = await prepareReconnect(db, c, row.id, { env: deps.env, nowMs: opts.nowMs, morning: true });
            if (!reconnect) continue;
            await db.runTransaction(async tx => {
              const [old, current] = await tx.getAll(digest.ref, conv.ref);
              const latest = current.data() as Conversation | undefined;
              if (old.exists || !latest || latest.subjectId !== c.subjectId) return;
              const grant = await claimableReconnect(db, tx, latest, row.id, reconnect);
              if (!grant) return;
              const d: Digest = { convId: row.id, ymd: opts.ymd, subjectId: c.subjectId, createdAtMs: opts.nowMs,
                status: 'built', items: [], gmailReconnect: reconnect.text };
              tx.create(digest.ref, d);
              writeReconnectClaim(db, tx, row.id, grant, { digestId: digest.ref.id });
            });
          }
          const current = (await digest.ref.get()).data() as Digest | undefined;
          if (current?.gmailReconnect && current.turnCommittedAtMs == null && current.status === 'built') {
            await runFunnelTurn({ ...deps, nowMs: opts.nowMs, runtime }, { transport: c.transport, existingConvId: row.id,
              chatKey: '', numberKey: '', input: { kind: 'digest', digestId: digest.ref.id, atMs: opts.nowMs },
              ...(c.gateway ? { gateway: { gatewayConversationId: c.gateway.conversationId, session: c.gateway.session,
                workId: null, messageDocId: null, storedFileId: null } } : {}) });
          }
          const committed = (await digest.ref.get()).data() as Digest | undefined;
          if (committed?.gmailReconnect && committed.turnCommittedAtMs != null) {
            if (t) await db.doc(`${OAUTH.tokens}/${row.id}`).update({ reconnectPending: false });
          }
          else if (committed?.gmailReconnect) retry = true;
        }
        const last = page.size < 10 && (page.empty || after === page.docs.at(-1)?.id);
        await db.runTransaction(async tx => {
          if ((await tx.get(ref)).data()?.token === token) tx.update(ref, { after: retry ? null : after, complete: last && !retry });
        });
        if (retry || last || after !== page.docs.at(-1)?.id) break;
      }
    } finally {
      await db.runTransaction(async tx => {
        if ((await tx.get(ref)).data()?.token === token) tx.update(ref, { untilMs: 0 });
      });
    }
  } catch { sanadLog.error('daily:gmail-notice', 'pass_failed'); }
}
