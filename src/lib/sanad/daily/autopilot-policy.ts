import { autopilotSupplyAvailable } from './autopilot-supply';
import { erasureActive } from '../funnel/erasure';
import type { Firestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import type { FunnelState } from '../funnel/types';
import type { Allocation } from '../alloc/types';
import type { TailoredRecord } from '../cv/application';
import type { Conversation } from '../funnel/store';
import { digestSkipReason } from './store';
import type { DailyConfig } from './config';

export const AUTOPILOT_OFFER = 'وافقت على 5 وظايف مختلفة على الأقل. تحب سند يقدّم تلقائي من إيميلك على وظايف الإيميل المناسبة جدًا لخبرتك، من غير ما يستنى أرقامك لكل وظيفة؟ قائمة كل صباح هتعلّمها، وتقدر تلغي أي واحدة خلال ساعتين من وصول القائمة ليك. ابعت «1» لتشغيل التلقائي، و«وقّف التلقائي» يوقفه في أي وقت.';
export const AUTOPILOT_UNAVAILABLE = 'التقديم التلقائي مش متاح حاليًا. هنستنى موافقتك على كل وظيفة إيميل قبل ما نقدّم عليها.';
export const AUTOPILOT_ON = 'تمام، شغّلنا التلقائي. تقدر توقفه في أي وقت بـ «وقّف التلقائي».';
export const AUTOPILOT_OFF = 'تمام، وقفنا التلقائي ولغينا اللي لسه مستني الإرسال التلقائي. مش هنقدّم تلقائي تاني.';
export function autopilotEffective(s: FunnelState, config: Pick<DailyConfig, 'enabled' | 'autopilotEnabled'>): boolean {
  return config.enabled && config.autopilotEnabled && s.autopilot?.status === 'on' && !!s.autopilot.consent
    && s.applyConsent?.decision === 'granted' && !digestSkipReason(s);
}
export function autopilotItemEligible(a: Allocation, record: Pick<TailoredRecord, 'status'>, confidential: boolean, minScore: number): boolean {
  return a.channel === 'email' && !a.needsApproval && !a.needsReview && a.score >= minScore && record.status === 'ready' && !confidential;
}
export function autopilotOfferEligible(s: FunnelState, opts: { enabled: boolean; weekly: boolean; nowMs: number; approvals: number; simulation?: boolean }): boolean {
  const a = s.autopilot;
  return opts.simulation === true && opts.enabled && !opts.weekly && !digestSkipReason(s) && opts.approvals >= 5
    && (!a || (a.status === 'off' && a.onAtMs === null && !a.consent))
    && (a?.offeredAtMs == null || opts.nowMs - a.offeredAtMs >= 14 * 86_400_000);
}
/** Approvals survive erasure; their tailored record, like J-T4, supplies the current subject fence. */
export async function autopilotExtras(db: Firestore, convId: string, conv: Conversation, opts: { enabled: boolean; weekly: boolean; nowMs: number }): Promise<{ extras: string[]; offers: ('autopilot')[] }> {
  const empty = { extras: [] as string[], offers: [] as ('autopilot')[] };
  if (!autopilotOfferEligible(conv.state, { ...opts, approvals: 5, simulation: autopilotSupplyAvailable(conv) }) || erasureActive(conv.state, conv.purge)) return empty;
  const subscription = (await db.doc(`sanad_subscriptions/${convId}`).get()).data();
  if (subscription?.status !== 'active' || subscription.endsAtMs == null || subscription.endsAtMs <= opts.nowMs || subscription.expiredAtMs != null) return empty;
  const vacancies = new Set<string>();
  let cursor: QueryDocumentSnapshot | undefined;
  // Page all history: five distinct vacancies, never five versions or autopilot approvals.
  do {
    let q = db.collection('sanad_allocations').where('convId', '==', convId).orderBy('__name__').limit(100);
    if (cursor) q = q.startAfter(cursor);
    const rows = await q.get();
    const records = rows.size ? await db.getAll(...rows.docs.map(r => db.doc(`sanad_tailored/${r.data().applicationId}`))) : [];
    rows.docs.forEach((r, i) => {
      const a = r.data() as Allocation, record = records[i].data();
      if (a.approvalMode === 'customer' && a.approvedAtMs != null && record?.convId === convId && record.subjectId === conv.subjectId) vacancies.add(a.vacancyId);
    });
    if (vacancies.size >= 5) return { extras: [AUTOPILOT_OFFER], offers: ['autopilot'] };
    cursor = rows.size === 100 ? rows.docs.at(-1) : undefined;
  } while (cursor);
  return empty;
}
