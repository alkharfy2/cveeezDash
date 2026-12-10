import { erasureActive } from '../funnel/erasure';
import { randomUUID } from 'node:crypto';
import { FieldPath } from 'firebase-admin/firestore';
import { businessYmd } from '@/lib/tz';
import { liveDeliveryEnabled, readSanadRuntimeFresh } from '../config';
import { isWorkingDay } from '../alloc/config';
import type { Conversation } from '../funnel/store';
import { storedMasterDoc } from '../cv/store';
import { handoffOrigin } from '../gateway/ownership';
import { OAUTH, type GmailToken } from '../gmail/oauth';
import { alertOps, type OpsAlertDeps } from '../ops/alert';
import { readCustomerKills } from '../safety/kill';
import { sanadLog } from '../redact';
import { readDailyConfig } from './config';
import { MASTER_REMINDER_MAX_PER_HASH, MASTER_REMINDER_VERSIONS, masterReminderCurrent } from './master-reminder-store';
import { stalledCustomerRef } from './stalled-alerts';

type Kind = 'handoff_age' | 'master_age' | 'gmail_refresh' | 'gmail_ambiguous';
interface Pass {
  after: string | null; count: number; reasons: Record<string, number>; refs: string[];
  aged: boolean; complete: boolean; token: string; untilMs: number;
}
const titles: Record<Kind, string> = {
  handoff_age: '⚠️ سند: تحويلات مفتوحة منذ أكثر من يوم', master_age: '⚠️ سند: موافقة النسخة الأساسية متأخرة',
  gmail_refresh: '⚠️ سند: عطل في تجديد Gmail', gmail_ambiguous: '⚠️ سند: إرسال Gmail ملتبس يحتاج مراجعة',
};

/** One resumable daily pass per kind, claimed before any subscriber/attempt queries.
 * Bounded pages and aggregates only. Customer refs are capped pseudonyms, never profile text. */
export async function runUnstickWatchdogs(deps: OpsAlertDeps, opts: {
  nowMs: number; holidays?: ReadonlySet<string>; budgetMs?: number; onlyConvId?: string;
}): Promise<void> {
  if (opts.onlyConvId || !liveDeliveryEnabled(deps.env)) return;
  const runtime = deps.runtime ?? await readSanadRuntimeFresh(deps.env, deps.db);
  if (!runtime.enabled || runtime.killed || runtime.dryRun || !(await readDailyConfig(deps.db)).enabled) return;
  const ymd = businessYmd(opts.nowMs);
  if (!isWorkingDay(ymd, opts.holidays)) return;
  const started = Date.now(), within = () => Date.now() - started < (opts.budgetMs ?? 5000);
  for (const kind of Object.keys(titles) as Kind[]) {
    if (!within()) return;
    try { await pass(kind); } catch { sanadLog.error('daily:unstick-watchdog', 'pass_failed', { kind }); }
  }
  async function pass(kind: Kind) {
    const db = deps.db, ref = db.doc(`sanad_digest_runs/watchdog_${kind}_${ymd}`), token = randomUUID();
    const claimed = await db.runTransaction(async tx => {
      const old = (await tx.get(ref)).data() as Pass | undefined;
      if (old?.complete || (old?.untilMs ?? 0) > opts.nowMs) return null;
      const next: Pass = { after: null, count: 0, reasons: {}, refs: [], aged: false, ...old,
        complete: false, token, untilMs: opts.nowMs + 60_000 };
      tx.set(ref, next); return next;
    });
    if (!claimed) return;
    if (kind === 'gmail_ambiguous') {
      // The ledger is the authority for unresolved Gmail ambiguity (provider attempt records stay
      // ambiguous even after staff resolveReview()). One bounded query on the existing
      // (needsReview, state) index; the review set is small, so filter the rest in memory.
      const rows = await db.collection('sanad_allocations').where('needsReview', '==', true)
        .where('state', '==', 'authorised').limit(500).get();
      const candidates = rows.docs.map(r => r.data()).filter(a => a.scope === 'live' && a.channel === 'email'
        && typeof a.updatedAtMs === 'number' && a.updatedAtMs < opts.nowMs - 60 * 60_000 && typeof a.convId === 'string');
      const ids = [...new Set(candidates.map(a => a.convId as string))];
      const [subs, convs] = ids.length ? await Promise.all([
        db.getAll(...ids.map(id => db.doc(`sanad_subscriptions/${id}`))),
        db.getAll(...ids.map(id => db.doc(`sanad_conversations/${id}`)))]) : [[], []];
      // Test and simulator customers never page the owner.
      const excluded = new Set(ids.filter((_, i) => {
        const s = subs[i].data(), c = convs[i].data();
        return !c || erasureActive(c.state, c.purge) || s?.test === true || s?.transport === 'sim' || c.transport === 'sim';
      }));
      const count = candidates.filter(a => !excluded.has(a.convId as string)).length;
      if (count) await alertOps(deps, { key: `${kind}_${ymd}`, titleAr: titles[kind], bodyAr: `العدد: ${count}.`, link: '/dashboard/sanad/gmail' });
      await db.runTransaction(async tx => {
        if ((await tx.get(ref)).data()?.token === token) tx.set(ref, { ...claimed, count, complete: true, untilMs: 0 });
      });
      return;
    }
    let state = claimed;
    try {
      for (let scanned = 0; within() && scanned < 500;) {
        let q = (kind === 'handoff_age'
          ? db.collection('gateway_conversations').where('sanad.owner', '==', 'human')
          : db.collection('sanad_subscriptions').where('status', '==', 'active'))
          .orderBy(FieldPath.documentId()).limit(25);
        if (state.after) q = q.startAfter(state.after);
        const page = await q.get(); scanned += page.size;
        const active = page.docs.filter(row => {
          const s = row.data();
          if (kind === 'handoff_age') return s.sanad?.protected === true && typeof s.sanad.convId === 'string'
            && s.sanad.sinceMs < opts.nowMs - 24 * 60 * 60_000;
          return s.test !== true && s.transport !== 'sim' && s.endsAtMs > opts.nowMs && s.expiredAtMs == null;
        });
        const convId = (r: typeof page.docs[number]): string => kind === 'handoff_age' ? r.data().sanad.convId : r.id;
        const killed = await readCustomerKills(db, active.map(convId));
        const conversations = active.length ? await db.getAll(...active.map(r => db.doc(`sanad_conversations/${convId(r)}`))) : [];
        const next: Pass = { ...state, reasons: { ...state.reasons }, refs: [...state.refs], after: page.docs.at(-1)?.id ?? state.after };
        for (let i = 0; i < active.length; i++) {
          const row = active[i], c = conversations[i].data() as Conversation | undefined;
          if (!c || c.transport === 'sim' || erasureActive(c.state, c.purge) || killed.has(convId(row)) || c.state.stage === 'stopped' || c.state.stage === 'erased'
            || c.state.stoppedAtMs != null) continue;
          if (kind === 'handoff_age') {
            const sub = (await db.doc(`sanad_subscriptions/${convId(row)}`).get()).data();
            if (sub?.test === true || sub?.transport === 'sim' || c.gateway?.conversationId !== row.id) continue;
            const g = row.data();
            const s = g?.sanad;
            if (s?.owner !== 'human' || !s.protected || !(s.sinceMs < opts.nowMs - 24 * 60 * 60_000)) continue;
            next.count++;
            const origin = s.handoffOrigin ?? handoffOrigin(s.reason, s.detail ?? s.handoff?.reason);
            const reason = /^[a-z_]{1,64}$/.test(s.detail ?? s.reason) ? (s.detail ?? s.reason) : 'other';
            const key = `${origin}_${reason}`;
            next.reasons[key] = (next.reasons[key] ?? 0) + 1;
          } else if (kind === 'master_age') {
            const offered = c.state.master?.offered;
            if (!offered || !(offered.sentAtMs < opts.nowMs - 48 * 60 * 60_000)) continue;
            const [master, reminders] = await db.getAll(db.doc(`sanad_cv_masters/${row.id}`),
              db.doc(`${MASTER_REMINDER_VERSIONS}/${row.id}_${offered.hash}`));
            if ((reminders.data()?.count ?? 0) < MASTER_REMINDER_MAX_PER_HASH
              || !masterReminderCurrent(c, storedMasterDoc(master.data()), row.data(), offered, opts.nowMs)) continue;
            next.count++;
            if (next.refs.length < 20) next.refs.push(stalledCustomerRef(row.id, c.gateway?.conversationId));
          } else if (kind === 'gmail_refresh') {
            const t = (await db.doc(`${OAUTH.tokens}/${row.id}`).get()).data() as GmailToken | undefined, failure = t?.refreshFailure;
            if (t?.kind !== 'customer' || t.subjectId !== c.subjectId || t.status !== 'connected'
              || !failure || failure.generation !== t.generation || !['token_unavailable', 'kms_unavailable'].includes(failure.code)) continue;
            next.count++;
            next.reasons[failure.code] = (next.reasons[failure.code] ?? 0) + 1;
            next.aged ||= failure.firstAtMs < opts.nowMs - 2 * 60 * 60_000;
          }
        }
        const last = page.size < 25;
        if (last && next.count && (kind !== 'gmail_refresh' || next.count >= 3 || next.aged)) {
          const details = Object.entries(next.reasons).map(([reason, n]) => `${reason}: ${n}`).join('، ');
          await alertOps(deps, { key: `${kind}_${ymd}`, titleAr: titles[kind],
            bodyAr: `العدد: ${next.count}.${details ? ` ${details}.` : ''}${next.refs.length ? ` مراجع: ${next.refs.join('، ')}${next.count > next.refs.length ? ' (أول 20)' : ''}.` : ''}`,
            link: kind.startsWith('gmail_') ? '/dashboard/sanad/gmail' : '/dashboard/sanad/daily' });
        }
        const saved = await db.runTransaction(async tx => {
          if ((await tx.get(ref)).data()?.token !== token) return false;
          tx.set(ref, { ...next, complete: last, untilMs: last ? 0 : opts.nowMs + 60_000 }); return true;
        });
        if (!saved || last) return;
        state = next;
      }
    } finally {
      await db.runTransaction(async tx => {
        if ((await tx.get(ref)).data()?.token === token) tx.update(ref, { untilMs: 0 });
      });
    }
  }
}
