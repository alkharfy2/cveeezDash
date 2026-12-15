import { autopilotSupplyAvailable } from './autopilot-supply';
import { erasureActive } from '../funnel/erasure';
import type { Firestore } from 'firebase-admin/firestore';
import { businessYmd } from '@/lib/tz';
import { isWorkingDay, nextCairoYmd } from '../alloc/config';
import { digestIdFor, digestSkipReason } from './store';
import type { Conversation } from '../funnel/store';
import type { Summary } from './types';
import { readDailyConfig } from './config';

export const SUMMARIES = 'sanad_summaries';
export const summaryIdFor = digestIdFor;
export const shiftYmd = (ymd: string, days: number) => new Date(Date.parse(`${ymd}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** Cairo's week starts Sunday. Date arithmetic uses calendar dates, never 24h across DST. */
export function weekStartYmd(ymd: string): string {
  return shiftYmd(ymd, -new Date(`${ymd}T12:00:00Z`).getUTCDay());
}
export function lastWorkingDayOfWeek(ymd: string, holidays?: ReadonlySet<string>): boolean {
  if (!isWorkingDay(ymd, holidays)) return false;
  const end = shiftYmd(weekStartYmd(ymd), 6);
  for (let day = nextCairoYmd(ymd); day <= end; day = nextCairoYmd(day)) if (isWorkingDay(day, holidays)) return false;
  return true;
}
export function summaryHasContent(s: Summary): boolean {
  return !!(s.sent.length || s.unanswered || s.kits.length || s.weekly || s.extras.length || s.reviewing || s.rejected || s.failed);
}
export async function summaryForTurn(db: Firestore, convId: string, id: string, nowMs: number): Promise<Summary | null> {
  if (id !== summaryIdFor(convId, businessYmd(nowMs))) return null;
  const [snap, convSnap] = await db.getAll(db.collection(SUMMARIES).doc(id), db.doc(`sanad_conversations/${convId}`));
  const summary = snap.data() as Summary | undefined, conv = convSnap.data() as Conversation | undefined;
  if (summary?.offers?.includes('autopilot') && (!autopilotSupplyAvailable(conv) || !(await readDailyConfig(db)).autopilotEnabled)) return null;
  return summary?.convId === convId && summary.status === 'built' && conv && !erasureActive(conv.state, conv.purge)
    && summary.subjectId === conv.subjectId && !digestSkipReason(conv.state) ? summary : null;
}
/** Latest delivered list, with subject and inbound-time fences; an old subject can never bind a reply. */
export async function latestDeliveredSummary(db: Firestore, convId: string, subjectId: string, nowMs: number, weekly = false, messageRef?: string): Promise<Summary | null> {
  const query = db.collection(SUMMARIES).where('convId', '==', convId);
  const rows = await (messageRef === undefined ? query.orderBy('ymd', 'desc').limit(8)
    : query.where('messageRef', '==', messageRef)).get();
  return rows.docs.map(d => d.data() as Summary).find(s => s.subjectId === subjectId && s.status === 'built'
    && s.turnCommittedAtMs !== undefined && s.deliveredAtMs !== undefined && s.deliveredAtMs <= nowMs
    && s.createdAtMs <= nowMs && nowMs - s.createdAtMs <= 7 * 86_400_000
    && (messageRef === undefined || s.turnCommittedAtMs <= nowMs)
    && (!weekly || s.weekly !== null)) ?? null;
}
