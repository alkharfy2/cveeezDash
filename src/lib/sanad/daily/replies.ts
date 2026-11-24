import type { Firestore } from 'firebase-admin/firestore';
import { businessYmd } from '@/lib/tz';
import type { Conversation } from '../funnel/store';
import type { Allocation } from '../alloc/types';
import { recordOutcome } from '../alloc/ledger';
import * as grammar from '../funnel/grammar';
import * as copy from '../funnel/copy';
import { digestSkipReason } from './store';
import { readDailyConfig } from './config';
import { latestDeliveredSummary, summaryIdFor } from './summary-store';
import type { Summary } from './types';
import { reportBounce } from './bounce';

export async function replyToDaily(db: Firestore, convId: string, text: string, opts: { nowMs: number; inboundAtMs: number; inboundId: string }): Promise<string | null> {
  if (!(await readDailyConfig(db)).enabled) return null;
  const convRef = db.doc(`sanad_conversations/${convId}`), conv = (await convRef.get()).data() as Conversation | undefined;
  if (!conv || conv.purge || digestSkipReason(conv.state)) return null;
  const atMs = Math.min(opts.nowMs, opts.inboundAtMs), bounce = grammar.bounceReport(text);
  const pending = (conv as Conversation & { bounceClarify?: { summaryId: string; subjectId: string; atMs: number } }).bounceClarify;
  const selection = grammar.digestSelection(text);
  // Explicit bounce always wins; its next bare number is bound to the saved summary, never to another list.
  if (bounce || (pending?.subjectId === conv.subjectId && atMs >= pending.atMs && atMs - pending.atMs <= 7 * 86_400_000
    && selection?.kind === 'numbers')) {
    const latest = await latestDeliveredSummary(db, convId, conv.subjectId, atMs);
    const bound = !bounce && pending ? (await db.doc(`sanad_summaries/${pending.summaryId}`).get()).data() as Summary | undefined : latest;
    const summary = bound?.subjectId === conv.subjectId && bound.status === 'built' && bound.turnCommittedAtMs !== undefined
      && bound.deliveredAtMs !== undefined && bound.deliveredAtMs <= atMs
      && bound.createdAtMs <= atMs && atMs - bound.createdAtMs <= 7 * 86_400_000 ? bound : null;
    const n = bounce?.n ?? (!bounce && selection?.kind === 'numbers' && selection.numbers.length === 1 ? selection.numbers[0] : null);
    let a: Allocation | undefined;
    if (n !== null) {
      const item = summary?.sent.find(i => i.n === n);
      if (item) {
        const found = (await db.doc(`sanad_allocations/${item.allocId}`).get()).data() as Allocation | undefined;
        if (found?.applicationId === item.applicationId) a = found;
      }
    } else {
      const rows = await db.collection('sanad_allocations').where('convId', '==', convId)
        .where('consumedAtMs', '>=', atMs - 7 * 86_400_000).where('consumedAtMs', '<=', atMs).limit(200).get();
      const records = rows.size ? await db.getAll(...rows.docs.map(d => db.doc(`sanad_tailored/${d.data().applicationId}`))) : [];
      const currentApplications = new Set(records.filter(r => r.data()?.subjectId === conv.subjectId && r.data()?.convId === convId).map(r => r.id));
      const sent = rows.docs.map(d => d.data() as Allocation).filter(a => a.channel === 'email' && a.state === 'consumed' && currentApplications.has(a.applicationId));
      if (sent.length === 1) a = sent[0];
      else if (sent.length > 1 && summary?.sent.length) {
        await convRef.update({ bounceClarify: { summaryId: summaryIdFor(convId, summary.ymd), subjectId: conv.subjectId, atMs } });
        return copy.bounceClarifyAr(summary.sent);
      }
    }
    if (!a || a.consumedAtMs === null || a.consumedAtMs > atMs || atMs - a.consumedAtMs > 7 * 86_400_000) return copy.BOUNCE_NOT_FOUND;
    if (!await reportBounce(db, convId, conv.subjectId, a, { atMs: opts.nowMs, inboundId: opts.inboundId })) return copy.BOUNCE_NOT_FOUND;
    await convRef.update({ bounceClarify: null });
    return copy.BOUNCE_CONFIRMED;
  }
  const outcome = grammar.outcomeReport(text);
  if (!outcome) return null;
  const today = (await db.doc(`sanad_summaries/${summaryIdFor(convId, businessYmd(opts.nowMs))}`).get()).data() as Summary | undefined;
  const todayClosed = today?.subjectId === conv.subjectId && today.status === 'built' && today.turnCommittedAtMs !== undefined && today.turnCommittedAtMs <= atMs;
  // Only ONE list is open for bare numbers: explicit bounce above; after today's committed summary,
  // its weekly list (once delivered); otherwise the open digest. Explicit outcome wording uses latest weekly.
  if (!outcome.explicit && !todayClosed) return null;
  const weeklySummary = await latestDeliveredSummary(db, convId, conv.subjectId, atMs, true);
  if (!outcome.explicit && (!today?.weekly || weeklySummary?.ymd !== today.ymd)) return copy.DIGEST_CLOSED;
  if (!weeklySummary?.weekly) return copy.OUTCOME_CLARIFY;
  if (outcome.kind === 'none') return copy.OUTCOME_NONE;
  const asked = weeklySummary.weekly.asked;
  if (!outcome.numbers.length || outcome.numbers.some(n => !asked.some(i => i.n === n))) return copy.OUTCOME_CLARIFY;
  let updated = 0;
  for (const n of outcome.numbers) {
    const result = await recordOutcome(db, asked.find(i => i.n === n)!.allocId, { kind: outcome.kind, atMs: opts.nowMs });
    if (result.status === 'updated') updated++;
    else if (result.status !== 'already') return copy.OUTCOME_CLARIFY;
  }
  return updated ? copy.OUTCOME_RECORDED : copy.OUTCOME_ALREADY;
}
