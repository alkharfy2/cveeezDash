import { storedMasterDoc } from '../cv/store';
import { FieldPath } from 'firebase-admin/firestore';
import { businessYmd } from '@/lib/tz';
import { cairoAt, isWorkingDay } from '../alloc/config';
import { runFunnelTurn, type FunnelTurnDeps } from '../funnel/runner';
import type { Conversation } from '../funnel/store';
import { safeErrorDetail, sanadLog } from '../redact';
import type { DailyConfig } from './config';
import { MASTER_REMINDERS, MASTER_REMINDER_MAX_PER_HASH, MASTER_REMINDER_MIN_AGE_MS, MASTER_REMINDER_VERSIONS,
  interviewQuestionId, masterReminderId, masterReminderSkipReason } from './master-reminder-store';

/** Called with the digest's already-read config/runtime/holidays: no reads outside its window.
 * One projected query (200 max), rotating across ticks so capped/paused customers cannot starve later ids.
 * Only the funnel commit reserves a day/version; a crash before that commit can safely retry.
 */
export async function runMasterReminders(deps: FunnelTurnDeps, opts: {
  nowMs: number; config: DailyConfig; holidays?: ReadonlySet<string>; budgetMs?: number; onlyConvId?: string;
}) {
  const counts = { attempted: 0, queued: 0, failed: 0 }, started = Date.now();
  const ymd = businessYmd(opts.nowMs), runtime = deps.runtime;
  if (!opts.config.enabled || !runtime?.enabled || runtime.killed || runtime.dryRun
    || !isWorkingDay(ymd, opts.holidays) || opts.nowMs < cairoAt(ymd, opts.config.digestAtLocal)
    || (opts.budgetMs ?? 5000) <= 0) return counts;
  const cursorRef = deps.db.doc('sanad_master_reminder_runs/cursor');
  // One pass per Cairo day: after a full clean pass, later ticks cost a single read (Firestore quota, Dec 2026).
  const run = opts.onlyConvId ? undefined : (await cursorRef.get()).data();
  if (run?.ymd === ymd && run.complete === true) return counts;
  const cursor = run?.ymd === ymd ? run.after : undefined;
  let query = deps.db.collection('sanad_cv_masters').where('status', '==', 'awaiting_approval')
    .orderBy(FieldPath.documentId()).select('current.hash', 'current.version').limit(200);
  if (opts.onlyConvId) query = query.where(FieldPath.documentId(), '==', opts.onlyConvId);
  else if (typeof cursor === 'string') query = query.startAfter(cursor);
  const page = await query.get();
  let after: string | null = typeof cursor === 'string' ? cursor : null;
  for (const row of page.docs) {
    if (Date.now() - started >= (opts.budgetMs ?? 5000)) break;
    after = row.id;
    const current = storedMasterDoc(row.data())?.current;
    if (typeof current?.hash !== 'string' || !/^[a-f0-9]{64}$/.test(current.hash) || !Number.isSafeInteger(current.version)) continue;
    try {
      const conv = (await deps.db.doc(`sanad_conversations/${row.id}`).get()).data() as Conversation | undefined;
      if (!conv || masterReminderSkipReason(conv.state) || (conv.transport === 'gateway' && !conv.gateway)) continue;
      const questionId = interviewQuestionId(conv.state);
      const question = conv.state.master?.interview?.question;
      const offeredAt = question ? question.sentAtMs : conv.state.master?.offered?.sentAtMs;
      if (typeof offeredAt !== 'number' || offeredAt > opts.nowMs - MASTER_REMINDER_MIN_AGE_MS) continue;
      // Cheap pre-checks so a reminded or capped customer never costs a funnel turn; the commit re-checks both.
      const [today, perHash] = await deps.db.getAll(deps.db.collection(MASTER_REMINDERS).doc(masterReminderId(row.id, ymd)),
        deps.db.collection(MASTER_REMINDER_VERSIONS).doc(`${row.id}_${current.hash}`));
      if (today.exists || (perHash.data()?.count ?? 0) >= MASTER_REMINDER_MAX_PER_HASH) continue;
      counts.attempted++;
      const result = await runFunnelTurn({ ...deps, nowMs: opts.nowMs }, {
        transport: conv.transport, existingConvId: row.id, chatKey: '', numberKey: '',
        input: { kind: 'master_reminder', ...(questionId ? { questionId } : {}), reminderId: masterReminderId(row.id, ymd), hash: current.hash,
          version: current.version, atMs: opts.nowMs },
        ...(conv.gateway ? { gateway: { gatewayConversationId: conv.gateway.conversationId, session: conv.gateway.session,
          workId: null, messageDocId: null, storedFileId: null } } : {}),
      });
      if (result.status === 'ok' && result.replies.length) counts.queued++;
      if (result.status === 'busy' || result.status === 'disabled') counts.failed++;
    } catch (error) {
      counts.failed++; sanadLog.error('daily:master-reminder', 'turn failed', { convId: row.id, ...safeErrorDetail(error) });
    }
  }
  if (!opts.onlyConvId) {
    const finished = page.empty || (after === page.docs.at(-1)?.id && page.size < 200);
    // Remember failures across pages. Only a full clean pass can seal the day.
    const failedInPass = counts.failed > 0 || (run?.ymd === ymd && run.failedInPass === true);
    await cursorRef.set({ ymd, after: finished ? null : after, complete: finished && !failedInPass,
      failedInPass: !finished && failedInPass });
  }
  return counts;
}
