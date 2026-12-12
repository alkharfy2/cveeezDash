import { randomUUID } from 'node:crypto';
import { businessYmd, formatBusinessTime } from '@/lib/tz';
import type { Firestore } from 'firebase-admin/firestore';
import { liveDeliveryEnabled } from '../config';
import { alertOps, opsAlertId, type OpsAlertDeps } from '../ops/alert';
import { parseGatewaySessions } from './config';
import { sanadLog } from '../redact';

const HOUR = 60 * 60_000;
export interface RestrictionHold {
  id: string; code: 463 | 475; active: boolean; endsAtMs: number; rejectedAtMs: number; defaultMs: number;
  probe: { entryId: string; owner: string } | null; liftedAtMs?: number; providerEndMs: number | null;
}
export const restrictionReason = (code: 463 | 475) => code === 475 ? 'message_capped' : 'reachout_timelock';
/** The escalation uses the previous DEFAULT, never a provider deadline. */
export function restrictionHold(nowMs: number, providerEnd: number | null | undefined, previous?: RestrictionHold): RestrictionHold {
  const recent = previous && previous.rejectedAtMs <= nowMs && nowMs - previous.rejectedAtMs < 24 * HOUR;
  const defaultMs = recent ? Math.min(48 * HOUR, previous.defaultMs * 2) : 6 * HOUR;
  const providerEndMs = typeof providerEnd === 'number' && Number.isFinite(providerEnd) && providerEnd > nowMs ? providerEnd : null;
  return { id: randomUUID(), code: 463, active: true, rejectedAtMs: nowMs, defaultMs, probe: null, providerEndMs,
    endsAtMs: providerEndMs ?? nowMs + defaultMs };
}
export async function holdRestriction(db: Firestore, session: string, code: 463 | 475, nowMs: number,
  providerEnd?: number | null): Promise<RestrictionHold> {
  const ref = db.doc(`gateway_sessions/${session}`);
  return db.runTransaction(async tx => {
    const sessionDoc = (await tx.get(ref)).data();
    const previous = sessionDoc?.sanadRestriction as RestrictionHold | undefined;
    const known = sessionDoc?.reachoutTimelock;
    const deadline = Math.max(providerEnd ?? 0, known?.isActive && typeof known.endsAtMs === 'number'
      && Number.isFinite(known.endsAtMs) ? known.endsAtMs : 0);
    const hold = { ...restrictionHold(nowMs, deadline, previous), code };
    // Keep send rejections local: shared health also gates sales conversation replies.
    tx.set(ref, { sanadRestriction: hold }, { merge: true });
    return hold;
  });
}
export async function alertRestriction(deps: OpsAlertDeps, session: string, hold: RestrictionHold, lifted = false) {
  try {
  if (!deps.runtime?.enabled || deps.runtime.killed || deps.runtime.dryRun || !liveDeliveryEnabled(deps.env)) return;
  if (!parseGatewaySessions(deps.env ?? process.env).has(session)
    || !['live', 'transfer_only'].includes((await deps.db.doc(`sanad_gateway_sessions/${session}`).get()).data()?.mode)) return;
  const key = `wa_restriction_${session}_${hold.id}_${lifted ? 'lifted' : 'held'}`;
  if ((await deps.db.doc(`sanad_ops_alerts/${opsAlertId(key)}`).get()).exists) return;
  const q = deps.db.collection('sanad_outbox').where('session', '==', session).where('status', '==', 'queued');
  const totals = lifted ? [] : await Promise.all([q.where('kind', '==', 'proactive').count().get(),
    q.where('kind', '==', 'reply').where('restrictionQueued', '==', true).count().get()]);
  const count = totals.reduce((n, snap) => n + snap.data().count, 0);
  await alertOps(deps, { key,
    titleAr: lifted ? '✅ سند: انتهى تعليق واتساب بعد قبول رسالة الاختبار' : '⚠️ سند: واتساب علّق الإرسال الاستباقي',
    bodyAr: `كود ${hold.code}. الرسائل المنتظرة: ${count}. موعد رسالة الاختبار: ${businessYmd(hold.endsAtMs)} ${formatBusinessTime(hold.endsAtMs)} بتوقيت القاهرة. `
      + 'لا تعمل restart أو logout أو إعادة ربط (no restart, logout or re-pair).', link: '/dashboard/sanad/gateway' });
  } catch { sanadLog.error('gateway:restriction', 'alert_failed'); }
}
