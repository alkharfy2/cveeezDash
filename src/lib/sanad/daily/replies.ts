import { erasureActive } from '../funnel/erasure';
import type { Firestore } from 'firebase-admin/firestore';
import { businessYmd } from '@/lib/tz';
import type { Conversation } from '../funnel/store';
import type { Allocation } from '../alloc/types';
import { recordOutcome, releaseAllocation, reportKitSubmission } from '../alloc/ledger';
import * as grammar from '../funnel/grammar';
import * as copy from '../funnel/copy';
import { digestSkipReason, digestForTurn, digestIdFor, bindDigestSelection, digestSubjectAvailable } from './store';
import { readDailyConfig } from './config';
import { latestDeliveredSummary, summaryIdFor, shiftYmd } from './summary-store';
import type { Digest, Summary } from './types';
import { reportBounce } from './bounce';
import { autopilotSupplyAvailable } from './autopilot-supply';
import { AUTOPILOT_ON, AUTOPILOT_OFF, AUTOPILOT_UNAVAILABLE } from './autopilot-policy';
import { issueStatusLink } from './status-link';

export type DailyReply = string | { autopilot: 'on' | 'off'; text: string };
export const BOUNCE_CLARIFY_WINDOW_MS = 2 * 60 * 60_000;

export async function replyToDaily(db: Firestore, convId: string, text: string, opts: { nowMs: number; inboundAtMs: number; inboundId: string; quotedRef?: string; env?: Record<string, string | undefined> }): Promise<DailyReply | null> {
  const config = await readDailyConfig(db);
  // A customer's withdrawal must survive a temporarily disabled daily loop. One conversation read either way.
  const convRef = db.doc(`sanad_conversations/${convId}`), conv = (await convRef.get()).data() as Conversation | undefined;
  if (!config.enabled && !grammar.autopilotStop(text) && conv?.transport !== 'sim') return null;
  if (!conv || erasureActive(conv.state, conv.purge) || digestSkipReason(conv.state)) return null;
  if (config.statusPageEnabled && grammar.statusLinkRequest(text)) {
    const url = await issueStatusLink(db, convId, { env: opts.env, nowMs: opts.nowMs });
    return url ? `ده رابط حالتك، شغّال لمدة 7 أيام وبيعرِض وظايفك بس. ابعت «رابط جديد» علشان تستبدله:\n${url}`
      : 'صفحة الحالة مش متاحة دلوقتي. جرّب تاني بعد شوية.';
  }
  const atMs = Math.min(opts.nowMs, opts.inboundAtMs), bounce = grammar.bounceReport(text);
  const pending = conv.bounceClarify;
  const selection = grammar.digestSelection(text);
  if (grammar.autopilotStop(text)) return { autopilot: 'off', text: AUTOPILOT_OFF };
  const cancel = grammar.autopilotCancel(text);
  const outcome = grammar.outcomeReport(text);
  const pendingNumber = !bounce && pending?.subjectId === conv.subjectId
    && selection?.kind === 'numbers' && selection.numbers.length === 1;
  const pendingEligible = pendingNumber && atMs >= pending.atMs
    && atMs - pending.atMs <= BOUNCE_CLARIFY_WINDOW_MS && businessYmd(pending.atMs) === businessYmd(atMs);
  if (pendingNumber && !pendingEligible && opts.quotedRef === undefined) {
    const digest = await digestForTurn(db, convId, digestIdFor(convId, businessYmd(opts.nowMs)), opts.nowMs);
    const delivered = digest?.deliveredAtMs ?? digest?.sentAtMs ?? digest?.turnCommittedAtMs;
    if (digest?.subjectId === conv.subjectId && delivered != null && (pending.sentAtMs ?? pending.atMs) > delivered) {
      return copy.BOUNCE_OR_DIGEST;
    }
  }
  let quotedTarget: 'digest' | 'weekly' | 'autopilot' | 'bounce' | undefined;
  let quotedWeekly: Summary | null = null;
  if (opts.quotedRef !== undefined && (selection || cancel || outcome || grammar.autopilotReply(text))) {
    const today = businessYmd(opts.nowMs);
    const [digest, summarySnap, weekly, offerSnap] = await Promise.all([
      digestForTurn(db, convId, digestIdFor(convId, today), opts.nowMs),
      db.doc(`sanad_summaries/${summaryIdFor(convId, today)}`).get(),
      latestDeliveredSummary(db, convId, conv.subjectId, atMs, true),
      conv.state.autopilot?.offerSummaryId ? db.doc(`sanad_summaries/${conv.state.autopilot.offerSummaryId}`).get() : null,
    ]);
    const summary = summarySnap.data() as Summary | undefined, offered = offerSnap?.data() as Summary | undefined;
    const closed = summary?.subjectId === conv.subjectId && summary.status === 'built'
      && summary.turnCommittedAtMs !== undefined && summary.turnCommittedAtMs <= atMs;
    const quotedDigest = !closed && digest?.subjectId === conv.subjectId && digest.messageRef === opts.quotedRef
      && digest.turnCommittedAtMs !== undefined && businessYmd(atMs) === today;
    if (quotedDigest && (selection || cancel) && !outcome?.explicit) quotedTarget = 'digest';
    else if (!cancel && pendingEligible && pending?.messageRef === opts.quotedRef) quotedTarget = 'bounce';
    else if (!cancel && grammar.autopilotReply(text) && config.autopilotEnabled && conv.state.autopilot?.status !== 'on'
      && offered?.convId === convId && offered.subjectId === conv.subjectId && offered.messageRef === opts.quotedRef
      && offered.status === 'built' && offered.turnCommittedAtMs !== undefined && !offered.weekly
      && offered.offers?.includes('autopilot') && offered.deliveredAtMs !== undefined && offered.deliveredAtMs < atMs) quotedTarget = 'autopilot';
    else if (!cancel && outcome && weekly?.weekly && weekly.messageRef === opts.quotedRef
      && (outcome.explicit || (closed && weekly.ymd === today && businessYmd(atMs) === today))) {
      quotedTarget = 'weekly'; quotedWeekly = weekly;
    }
    if (!quotedTarget) return copy.DIGEST_CLARIFY;
  }
  if (cancel) {
    const today = businessYmd(opts.nowMs), summary = (await db.doc(`sanad_summaries/${summaryIdFor(convId, today)}`).get()).data() as Summary | undefined;
    if (businessYmd(atMs) !== today || (summary?.subjectId === conv.subjectId && summary.status === 'built'
      && summary.turnCommittedAtMs !== undefined && summary.turnCommittedAtMs <= atMs)) return copy.DIGEST_CLOSED;
    const digest = await digestForTurn(db, convId, digestIdFor(convId, today), opts.nowMs);
    if (!digest || !digestSubjectAvailable(digest, conv) || digest.turnCommittedAtMs === undefined
      || Math.floor(atMs / 1000) < Math.floor(digest.createdAtMs / 1000)) return copy.DIGEST_CLARIFY;
    const chosen = bindDigestSelection(digest.items, 'all' in cancel ? { kind: 'all' } : { kind: 'numbers', numbers: cancel.numbers });
    if (!chosen) return copy.DIGEST_CLARIFY;
    const lines: string[] = [];
    for (const item of chosen) {
      const a = (await db.doc(`sanad_allocations/${item.allocId}`).get()).data() as Allocation | undefined;
      if (!a || a.convId !== convId || a.applicationId !== item.applicationId || a.digestYmd !== today) { lines.push(copy.DIGEST_CLARIFY); continue; }
      if (a.state === 'consumed' || a.state === 'delivered') { lines.push(`رقم ${item.n} اتبعت بالفعل.`); continue; }
      const r = await releaseAllocation(db, a.allocId, { reason: 'declined', by: 'customer', atMs: opts.nowMs, applicationId: item.applicationId });
      lines.push(r.status === 'updated' || r.status === 'already' ? `تمام، لغينا رقم ${item.n}.` : `رقم ${item.n} بدأ إرساله، مش نقدر نأكد إلغاءه دلوقتي.`);
    }
    return lines.join('\n');
  }
  // A quote to the digest cannot answer a pending bounce question or a summary's offer/outcome list.
  if (quotedTarget === 'digest' && selection) return null;
  // Explicit bounce always wins. A pending «which one?» question binds only ONE bare number, the same Cairo day and
  // within 2 hours: it suppresses an inbox for every customer, so a later «2» or «1 3» meant for the next digest must
  // never be read as a bounce answer.
  const pendingOpen = pendingEligible && (opts.quotedRef === undefined || quotedTarget === 'bounce');
  if (bounce || pendingOpen) {
    const bound = pendingOpen ? (await db.doc(`sanad_summaries/${pending!.summaryId}`).get()).data() as Summary | undefined
      : await latestDeliveredSummary(db, convId, conv.subjectId, atMs, false, opts.quotedRef);
    const summary = bound?.subjectId === conv.subjectId && bound.status === 'built' && bound.turnCommittedAtMs !== undefined
      && bound.deliveredAtMs !== undefined && bound.deliveredAtMs <= atMs
      && bound.createdAtMs <= atMs && atMs - bound.createdAtMs <= 7 * 86_400_000 ? bound : null;
    const n = bounce?.n ?? (pendingOpen && selection?.kind === 'numbers' ? selection.numbers[0] : null);
    if (bounce && opts.quotedRef !== undefined && !summary?.sent.length) return copy.BOUNCE_SUMMARY_CLARIFY;
    let a: Allocation | undefined;
    if (n !== null) {
      const item = summary?.sent.find(i => i.n === n);
      if (item) {
        const found = (await db.doc(`sanad_allocations/${item.allocId}`).get()).data() as Allocation | undefined;
        if (found?.applicationId === item.applicationId) a = found;
      }
    } else if (opts.quotedRef === undefined) {
      const rows = await db.collection('sanad_allocations').where('convId', '==', convId)
        .where('consumedAtMs', '>=', atMs - 7 * 86_400_000).where('consumedAtMs', '<=', atMs).limit(200).get();
      const records = rows.size ? await db.getAll(...rows.docs.map(d => db.doc(`sanad_tailored/${d.data().applicationId}`))) : [];
      const currentApplications = new Set(records.filter(r => r.data()?.subjectId === conv.subjectId && r.data()?.convId === convId).map(r => r.id));
      const sent = rows.docs.map(d => d.data() as Allocation).filter(a => a.channel === 'email' && a.state === 'consumed' && currentApplications.has(a.applicationId));
      if (sent.length === 1) a = sent[0];
      else if (!sent.length) return copy.BOUNCE_NOT_FOUND;
    }
    if (n === null && !a && summary?.sent.length) {
      await convRef.update({ bounceClarify: { summaryId: summaryIdFor(convId, summary.ymd), subjectId: conv.subjectId, atMs, inboundId: opts.inboundId } });
      return copy.bounceClarifyAr(summary.sent);
    }
    if (!a || a.consumedAtMs === null || a.consumedAtMs > atMs || atMs - a.consumedAtMs > 7 * 86_400_000) return copy.BOUNCE_NOT_FOUND;
    if (!await reportBounce(db, convId, conv.subjectId, a, { atMs: opts.nowMs, inboundId: opts.inboundId })) return copy.BOUNCE_NOT_FOUND;
    await convRef.update({ bounceClarify: null });
    return copy.BOUNCE_CONFIRMED;
  }
  if ((opts.quotedRef === undefined || quotedTarget === 'autopilot')
    && config.autopilotEnabled && grammar.autopilotReply(text) && conv.state.autopilot?.status !== 'on') {
    const a = conv.state.autopilot;
    const offered = a?.offerSummaryId ? (await db.doc(`sanad_summaries/${a.offerSummaryId}`).get()).data() as Summary | undefined : undefined;
    const delivered = a?.offeredAtMs != null && offered?.convId === convId && offered.subjectId === conv.subjectId
      && (opts.quotedRef === undefined || offered.messageRef === opts.quotedRef)
      && offered.status === 'built' && offered.turnCommittedAtMs !== undefined && offered.offers?.includes('autopilot')
      && !offered.weekly && offered.deliveredAtMs !== undefined && atMs > offered.deliveredAtMs;
    if (delivered && (grammar.autopilotStart(text) || (businessYmd(opts.nowMs) === businessYmd(atMs)
      && a!.offerSummaryId === summaryIdFor(convId, businessYmd(atMs))))) {
      if (!autopilotSupplyAvailable(conv)) return AUTOPILOT_UNAVAILABLE;
      const sub = (await db.doc(`sanad_subscriptions/${convId}`).get()).data();
      if (sub?.status === 'active' && sub.endsAtMs != null && sub.endsAtMs > opts.nowMs && sub.expiredAtMs == null
        && conv.state.applyConsent?.decision === 'granted') return { autopilot: 'on', text: AUTOPILOT_ON };
    }
  }
  if (quotedTarget === 'autopilot') return copy.DIGEST_CLARIFY;
  const submission = grammar.kitSubmission(text);
  if (submission) {
    if (submission.kind === 'which' && opts.quotedRef === undefined) return copy.KIT_SUBMISSION_WHICH;
    const today = businessYmd(opts.nowMs);
    const digest = await digestForTurn(db, convId, digestIdFor(convId, today), opts.nowMs);
    const immediateKits: { n: number; applicationId: string }[] = [];
    // Quotes bind to their own PDF/cover, including a recent day's immediate kit.
    const digests = [digest];
    if (opts.quotedRef !== undefined && !digest?.kitRefs?.[opts.quotedRef]) {
      const recent = await db.getAll(...Array.from({ length: 14 }, (_, i) =>
        db.doc(`sanad_digests/${digestIdFor(convId, shiftYmd(today, -i - 1))}`)));
      digests.push(...recent.map(row => row.data() as Digest | undefined).filter((d): d is Digest => !!d));
    }
    for (const d of digests) {
      if (!d || d.convId !== convId || d.subjectId !== conv.subjectId || d.status !== 'built'
        || d.turnCommittedAtMs === undefined || d.turnCommittedAtMs > atMs || d.createdAtMs > atMs
        || atMs - d.createdAtMs > 14 * 86_400_000) continue;
      for (const item of d.items) {
        if (item.channel !== 'kit' || (opts.quotedRef !== undefined && d.kitRefs?.[opts.quotedRef] !== item.applicationId)) continue;
        const a = (await db.doc(`sanad_allocations/${item.allocId}`).get()).data() as Allocation | undefined;
        if (!a || a.convId !== convId || a.applicationId !== item.applicationId || a.approvedAtMs == null || a.approvedAtMs > atMs) continue;
        const entries = await db.collection('sanad_outbox').where('convId', '==', convId).where('kitApplicationId', '==', item.applicationId).get();
        if (entries.docs.some(row => { const e = row.data(); return !e.summaryId
            && ((e.status === 'sent' && (e.sentAtMs === undefined || e.sentAtMs <= atMs))
              || (e.kitDeliveryAtMs != null && e.kitDeliveryAtMs <= atMs)); })) immediateKits.push(item);
      }
    }
    const query = db.collection('sanad_summaries').where('convId', '==', convId);
    const rows = await (opts.quotedRef !== undefined ? query.where('messageRef', '==', opts.quotedRef)
      : query.orderBy('ymd', 'desc').limit(15)).get();
    const eligible = (s: Summary) => s.subjectId === conv.subjectId && s.status === 'built'
      && s.turnCommittedAtMs !== undefined && s.turnCommittedAtMs <= atMs && s.deliveredAtMs !== undefined && s.deliveredAtMs <= atMs
      && s.createdAtMs <= atMs && atMs - s.createdAtMs <= 14 * 86_400_000;
    const summaries = rows.docs.map(d => d.data() as Summary).filter(eligible);
    let quotedKit: { n: number; applicationId: string } | undefined = opts.quotedRef !== undefined ? immediateKits[0] : undefined;
    if (opts.quotedRef !== undefined && !summaries.length && !quotedKit) {
      // Use the existing conversation/day index; dynamic kitRefs keys need no new query index.
      const recent = await query.where('ymd', '>=', businessYmd(atMs - 14 * 86_400_000))
        .where('ymd', '<=', businessYmd(atMs)).orderBy('ymd', 'desc').get();
      for (const row of recent.docs) {
        const summary = row.data() as Summary;
        if (!eligible(summary)) continue;
        const applicationId = summary.kitRefs?.[opts.quotedRef];
        if (applicationId) {
          quotedKit = summary.kits.find(k => k.applicationId === applicationId);
          break;
        }
      }
    }
    if (submission.kind === 'which' && !quotedKit) return summaries.length ? copy.KIT_SUBMISSION_WHICH
      : 'مش لاقي ملف تقديم وصلك في آخر 14 يوم.';
    const numbers = submission.kind === 'numbers' ? submission.numbers : [quotedKit!.n];
    const lines: string[] = [];
    for (const n of numbers) {
      const immediateKit = immediateKits.find(k => k.n === n);
      if (opts.quotedRef === undefined && immediateKit
        && summaries.some(s => s.kits.some(k => k.n === n && k.applicationId !== immediateKit.applicationId))) {
        lines.push(copy.KIT_SUBMISSION_AMBIGUOUS);
        continue;
      }
      const kit = quotedKit ? (quotedKit.n === n ? quotedKit : undefined)
        : immediateKit ?? summaries.find(s => s.kits.some(k => k.n === n))?.kits.find(k => k.n === n);
      const result = kit ? await reportKitSubmission(db, kit.applicationId, { itemRef: opts.inboundId, atMs: opts.nowMs }) : null;
      lines.push(copy.kitSubmissionReplyAr(n, result?.status === 'updated' ? 'recorded' : result?.status === 'already' ? 'already' : 'not_found'));
    }
    return lines.join('\n');
  }
  if (!outcome) return null;
  const today = (await db.doc(`sanad_summaries/${summaryIdFor(convId, businessYmd(opts.nowMs))}`).get()).data() as Summary | undefined;
  const todayClosed = today?.subjectId === conv.subjectId && today.status === 'built' && today.turnCommittedAtMs !== undefined && today.turnCommittedAtMs <= atMs;
  // Only ONE list is open for bare numbers: explicit bounce above; after today's committed summary,
  // its weekly list (once delivered); otherwise the open digest. Explicit outcome wording uses latest weekly.
  if (!outcome.explicit && !todayClosed) return null;
  const weeklySummary = quotedWeekly ?? await latestDeliveredSummary(db, convId, conv.subjectId, atMs, true);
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
