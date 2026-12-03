import type { Firestore, Query } from 'firebase-admin/firestore';
import { businessStartOfDayMsForYmd } from '@/lib/tz';
import { nextCairoYmd, readAllocConfig } from '../alloc/config';
import { allocationCustomerLabel } from '../alloc/presentation';
import type { Conversation } from '../funnel/store';
import { readSanadRuntimeFresh } from '../config';
import { readDailyConfigWithStatus } from './config';
import { tariffExpiryWarnings } from '../budget/tariffs';
import { MASTER_REMINDERS } from './master-reminder-store';

export function validDailyDay(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T12:00:00Z`))
    && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value;
}
const reasons = ['unavailable', 'erased', 'stopped', 'handoff', 'not_active', 'not_opted_in',
  'gateway_control', 'no_ready_items', 'awaiting_translation', 'no_reply', 'nothing_to_say', 'autopilot_disabled'] as const;
const count = async (q: Query) => (await q.count().get()).data().count;

/** Aggregations are exact; every display list is capped and projected before it leaves Firestore. */
export async function dailyAdminView(db: Firestore, ymd: string, env = process.env) {
  if (!validDailyDay(ymd)) throw new Error('Invalid day');
  const from = businessStartOfDayMsForYmd(ymd), until = businessStartOfDayMsForYmd(nextCairoYmd(ymd));
  const range = (col: string, field: string) => db.collection(col).where(field, '>=', from).where(field, '<', until);
  const allocations = db.collection('sanad_allocations');
  const review = allocations.where('needsReview', '==', true);
  const alerts = db.collection('sanad_alerts').where('kind', '==', 'daily_noack').where('ymd', '==', ymd);
  async function turns(col: string) {
    const q = db.collection(col).where('ymd', '==', ymd);
    const [built, skipped, delivered, values] = await Promise.all([
      count(q.where('status', '==', 'built')), count(q.where('status', '==', 'skipped')),
      count(q.where('deliveredAtMs', '>=', from).where('deliveredAtMs', '<', until)),
      Promise.all(reasons.map(reason => count(q.where('status', '==', 'skipped').where('reason', '==', reason)))),
    ]);
    const skippedByReason: Record<string, number> = Object.fromEntries(reasons.map((r, i) => [r, values[i]]).filter(([, n]) => n));
    const other = skipped - values.reduce((a, b) => a + b, 0);
    if (other) skippedByReason.other = other;
    return { built, skipped, skippedByReason, delivered };
  }
  const [configRead, hours, runtime, digests, summaries, approvedWaiting, sentToday, dryToday, needsReview,
    ambiguous, kitsDelivered, suppressedAdded, releasesPending, autopilotCustomers, alertCount, reviewRows, alertRows, suppressionRows,
    awaitingMasterApproval, masterRemindersSent, stalledCount] = await Promise.all([
    readDailyConfigWithStatus(db), readAllocConfig(db), readSanadRuntimeFresh(env, db), turns('sanad_digests'), turns('sanad_summaries'),
    count(allocations.where('state', '==', 'reserved').where('channel', '==', 'email').where('approvedAtMs', '!=', null)),
    count(range('sanad_allocations', 'consumedAtMs').where('channel', '==', 'email').where('state', '==', 'consumed')),
    count(range('sanad_dry_sends', 'atMs')), count(review), count(review.where('state', '==', 'authorised')),
    count(range('sanad_allocations', 'deliveredAtMs').where('channel', '==', 'kit').where('state', '==', 'delivered')),
    count(range('sanad_suppressed_inboxes', 'atMs')),
    count(db.collection('sanad_suppressed_inboxes').where('releasedAtMs', '==', null)),
    count(db.collection('sanad_conversations').where('state.autopilot.status', '==', 'on')),
    count(alerts), review.select('convId', 'state', 'reviewReason').limit(200).get(),
    alerts.select('convId').limit(200).get(),
    db.collection('sanad_suppressed_inboxes').where('status', 'in', ['pending', 'confirmed'])
      .select('scope', 'reports', 'status').limit(201).get(),
    count(db.collection('sanad_cv_masters').where('status', '==', 'awaiting_approval')),
    count(range(MASTER_REMINDERS, 'sentAtMs')),
    count(db.collection('sanad_alerts').where('ymd', '==', ymd).where('kind', 'in', ['daily_stalled', 'daily_alloc_pending'])),
  ]);
  const ids = [...new Set([...reviewRows.docs, ...alertRows.docs].map(r => r.data().convId)
    .filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)))];
  // Each label batch is bounded too. Never read names, phones, CVs or message bodies for this view.
  const labels = new Map<string, ReturnType<typeof allocationCustomerLabel>>();
  for (let offset = 0; offset < ids.length; offset += 200) {
    const rows = await db.getAll(...ids.slice(offset, offset + 200).map(id => db.doc(`sanad_conversations/${id}`)),
      { fieldMask: ['gateway.conversationId', 'gateway.session', 'sim.label'] });
    rows.forEach(row => labels.set(row.id, allocationCustomerLabel(row.data() as Partial<Conversation> | undefined)));
  }
  const customer = (id: unknown) => typeof id === 'string' ? labels.get(id) ?? allocationCustomerLabel(undefined) : allocationCustomerLabel(undefined);
  const { config, valid } = configRead;
  return { ymd, configValid: valid, config: { enabled: config.enabled, sendEnabled: config.sendEnabled, autopilotEnabled: config.autopilotEnabled,
    statusPageEnabled: config.statusPageEnabled, testScope: config.testScope, digestAtLocal: config.digestAtLocal,
    summaryAtLocal: config.summaryAtLocal, summaryUntilLocal: config.summaryUntilLocal,
    minGapMinutes: config.minGapMinutes, maxGapMinutes: config.maxGapMinutes,
    workStartLocal: hours.workStartLocal, workEndLocal: hours.workEndLocal, ackDeadlineLocal: hours.ackDeadlineLocal },
  runtime: { enabled: runtime.enabled, dryRun: runtime.dryRun, killed: runtime.killed }, digests, summaries,
  masterApproval: { waiting: awaitingMasterApproval, sentToday: masterRemindersSent },
  tariffWarnings: tariffExpiryWarnings(Date.now()),
  queue: { approvedWaiting, sentToday, dryToday, needsReview, ambiguous,
    items: reviewRows.docs.map(row => ({ customer: customer(row.data().convId),
      ambiguous: row.data().state === 'authorised',
      reviewReason: row.data().reviewReason === 'content_changed_after_approval' ? 'content_changed_after_approval' : 'manual_review' })),
    truncated: needsReview > reviewRows.size },
  kitsDelivered, bounce: { suppressedAdded, releasesPending }, autopilotCustomers,
  inboxSuppressions: { items: suppressionRows.docs.slice(0, 200).map(row => ({ id: row.id,
    scope: row.data().scope === 'test' ? 'test' as const : 'live' as const,
    reports: typeof row.data().reports === 'number' ? row.data().reports : 0,
    status: row.data().status === 'confirmed' ? 'confirmed' as const : 'pending' as const })),
    truncated: suppressionRows.size > 200 },
  alerts: { count: alertCount, stalledCount, items: alertRows.docs.map(row => ({ customer: customer(row.data().convId) })), truncated: alertCount > alertRows.size } };
}
export type DailyAdminView = Awaited<ReturnType<typeof dailyAdminView>>;
