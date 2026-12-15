import { erasureActive } from '../funnel/erasure';
import type { Firestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { businessStartOfDayMsForYmd, businessYmd, BUSINESS_TZ } from '@/lib/tz';
import type { Allocation } from '../alloc/types';
import { allocationDisplayText } from '../alloc/presentation';
import { resolveSanadRuntime } from '../config';
import type { Conversation } from '../funnel/store';
import { sanadLog } from '../redact';
import { SANAD_FILE_SUBJECTS_COLLECTION, validSubjectKey } from '../storage/files';
import { autopilotEffective } from './autopilot-policy';
import { readDailyConfig } from './config';
import { digestIdFor, digestItem } from './store';
import { STATUS_LINK_HEADS, STATUS_LINKS, verifyStatusToken, type StatusLink } from './status-link';
import { weekStartYmd } from './summary-store';
import type { Digest } from './types';

export const STATUS_LABELS = {
  waiting: 'مستنية ردّك', auto: 'هيتبعت تلقائي', queued: 'وافقت عليها، في قائمة الإرسال', sent: 'اتبعت',
  cancelled: 'اتلغت', expired: 'انتهى وقتها', failed: 'الإرسال فشل ومتبعتتش', review: 'محتاجة مراجعة من الفريق', kit: 'ملف التقديم اتبعتلك على واتساب',
} as const;
export interface StatusPageItem { title: string; employerLabel: string; statusLabel: string }
export interface StatusPageView {
  today: StatusPageItem[];
  week: { emailsSent: number; kitsDelivered: number; called: number; interview: number };
  autopilot: boolean;
  updatedAt: string;
}
const updatedFormatter = new Intl.DateTimeFormat('ar-EG', {
  timeZone: BUSINESS_TZ, year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

export function allocationStatusLabel(a: Allocation, opts: { nowMs: number; auto: boolean; needsReview?: boolean }): string {
  if (a.state === 'consumed') return STATUS_LABELS.sent;
  if (a.state === 'delivered') return STATUS_LABELS.kit;
  if (a.state === 'released') return a.releaseReason === 'send_failed' ? STATUS_LABELS.failed
    : ['ack_timeout', 'unapproved', 'kit_undelivered'].includes(a.releaseReason ?? '') ? STATUS_LABELS.expired : STATUS_LABELS.cancelled;
  if (a.needsReview || opts.needsReview) return STATUS_LABELS.review;
  if (a.state === 'authorised') return STATUS_LABELS.queued;
  const deadline = a.channel === 'kit' ? a.deliverDeadlineMs : a.approvalDeadlineMs;
  if ((a.digestDeliveredAtMs == null && opts.nowMs >= a.ackDeadlineMs)
    || (a.approvedAtMs == null && deadline != null && opts.nowMs >= deadline)
    || (a.channel === 'kit' && deadline != null && opts.nowMs >= deadline)) return STATUS_LABELS.expired;
  if (a.approvedAtMs != null) return STATUS_LABELS.queued;
  return opts.auto ? STATUS_LABELS.auto : STATUS_LABELS.waiting;
}

/** Only these three display leaves may reach the page; never spread a stored record into the view. */
export function statusPageItem(a: Allocation, post: Record<string, unknown>, confidential: boolean,
  opts: Parameters<typeof allocationStatusLabel>[1]): StatusPageItem {
  const item = digestItem(a, post, 1, confidential);
  // Use the shared job-label scrubber, also remove malformed contacts and arbitrary long digit runs.
  const safe = (value: string) => (allocationDisplayText(value) ?? '').replace(/(?:https?:\/\/|www\.)\S+/gi, '[رابط]')
    .replace(/\S*@\S*/g, '[بريد]').replace(/[0-9٠-٩۰-۹]{8,}/g, '[رقم]');
  return { title: safe(item.title), employerLabel: safe(item.employerLabel), statusLabel: allocationStatusLabel(a, opts) };
}

const missing = (reason: string): null => { sanadLog.warn('daily:status', reason); return null; };

/** A read-only transaction gives every request a fresh, consistent revocation/subject/config snapshot. */
export async function loadStatusPage(db: Firestore, token: string,
  { env = process.env, nowMs = Date.now() }: { env?: Record<string, string | undefined>; nowMs?: number } = {}): Promise<StatusPageView | null> {
  if (!resolveSanadRuntime(env, null).enabled) return missing('status_runtime_disabled');
  const verified = verifyStatusToken(token, env, nowMs);
  if (!verified) return missing('status_token_invalid');
  try {
    return await db.runTransaction(async tx => {
      const runtime = resolveSanadRuntime(env, (await tx.get(db.doc('sanad_config/runtime'))).data() ?? null);
      const config = await readDailyConfig(db, tx);
      if (!runtime.enabled || runtime.killed || !config.enabled || !config.statusPageEnabled) return missing('status_disabled');
      const link = (await tx.get(db.doc(`${STATUS_LINKS}/${verified.linkId}`))).data() as StatusLink | undefined;
      if (!link || link.revokedAtMs !== null || !Number.isFinite(link.expiresAtMs) || link.expiresAtMs <= nowMs
        || !/^[A-Za-z0-9_-]{1,128}$/.test(link.convId) || !validSubjectKey(link.subjectId)) return missing('status_link_inactive');
      const [convSnap, barrier, head] = await tx.getAll(db.doc(`sanad_conversations/${link.convId}`),
        db.doc(`${SANAD_FILE_SUBJECTS_COLLECTION}/${link.subjectId}`), db.doc(`${STATUS_LINK_HEADS}/${link.convId}`));
      const conv = convSnap.data() as Conversation | undefined;
      if (!conv || erasureActive(conv.state, conv.purge) || conv.subjectId !== link.subjectId || conv.revokedSubjects.includes(link.subjectId)
        || conv.state.stoppedAtMs != null
        || ['stopped', 'erased'].includes(conv.state.stage)
        || barrier.data()?.revoked === true || head.data()?.linkId !== verified.linkId) return missing('status_subject_unavailable');

      const ymd = businessYmd(nowMs), fromMs = businessStartOfDayMsForYmd(weekStartYmd(ymd));
      const digest = (await tx.get(db.doc(`sanad_digests/${digestIdFor(link.convId, ymd)}`))).data() as Digest | undefined;
      const listed = digest?.convId === link.convId && digest.subjectId === link.subjectId && digest.status === 'built' ? digest.items : [];
      const inWeek = (atMs: number | null | undefined) => typeof atMs === 'number' && atMs >= fromMs && atMs <= nowMs;
      const week = { emailsSent: 0, kitsDelivered: 0, called: 0, interview: 0 };
      const current = new Map<string, { allocation: Allocation; needsReview: boolean }>();
      let cursor: QueryDocumentSnapshot | undefined;
      // Outcomes can be recorded this week for an older job. Scan by customer (single-field index),
      // not just send date; pagination avoids silently truncating the customer's history.
      do {
        let query = db.collection('sanad_allocations').where('convId', '==', link.convId).orderBy('__name__').limit(100);
        if (cursor) query = query.startAfter(cursor);
        const rows = await tx.get(query);
        const candidates = rows.docs.map(d => d.data() as Allocation).filter(a => a.convId === link.convId
          && (a.scope === 'live' || config.testScope) && (listed.some(i => i.applicationId === a.applicationId && i.allocId === a.allocId)
            || inWeek(a.consumedAtMs) || inWeek(a.deliveredAtMs) || inWeek(a.outcomes?.called) || inWeek(a.outcomes?.interview)));
        const records = candidates.length ? await tx.getAll(...candidates.map(a => db.doc(`sanad_tailored/${a.applicationId}`))) : [];
        candidates.forEach((a, i) => {
          const record = records[i].data();
          // Allocations survive erasure; the application record supplies the current subject fence.
          if (record?.convId !== link.convId || record.subjectId !== link.subjectId) return;
          current.set(a.applicationId, { allocation: a, needsReview: record.status === 'needs_review' });
          if (a.channel === 'email' && a.state === 'consumed' && inWeek(a.consumedAtMs)) week.emailsSent++;
          if (a.channel === 'kit' && a.state === 'delivered' && inWeek(a.deliveredAtMs)) week.kitsDelivered++;
          if (inWeek(a.outcomes?.called)) week.called++;
          if (inWeek(a.outcomes?.interview)) week.interview++;
        });
        cursor = rows.size === 100 ? rows.docs.at(-1) : undefined;
      } while (cursor);
      const autopilot = autopilotEffective(conv.state, config), today: StatusPageItem[] = [];
      for (const item of listed) {
        const entry = current.get(item.applicationId);
        if (!entry || entry.allocation.allocId !== item.allocId || entry.allocation.digestYmd !== ymd) continue;
        const a = entry.allocation;
        const [post, vacancy] = await tx.getAll(db.doc(`sanad_postings/${a.sourcePostingId}`), db.doc(`sanad_vacancies/${a.vacancyId}`));
        today.push(statusPageItem(a, post.data() ?? {}, vacancy.data()?.confidential === true || item.employerLabel === 'جهة سرية',
          { nowMs, auto: autopilot && item.auto === true, needsReview: entry.needsReview }));
      }
      return { today, week, autopilot, updatedAt: updatedFormatter.format(nowMs) };
    }, { readOnly: true });
  } catch { return missing('status_read_unavailable'); }
}
