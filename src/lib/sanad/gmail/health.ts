import { erasureActive } from '../funnel/erasure';
import { randomUUID } from 'node:crypto';
import { FieldPath } from 'firebase-admin/firestore';
import { businessYmd, businessStartOfDayMsForYmd } from '@/lib/tz';
import { cairoAt, isWorkingDay } from '../alloc/config';
import { liveDeliveryEnabled, readSanadRuntimeFresh } from '../config';
import { readDailyConfig } from '../daily/config';
import type { Conversation } from '../funnel/store';
import { readCustomerKill } from '../safety/kill';
import { alertOps, type OpsAlertDeps } from '../ops/alert';
import { sanadLog } from '../redact';
import { readGmailConfig, type GmailConfig } from './config';
import { refreshGmailAccess } from './access';
import { gmailConnectSkipReason, gmailHealthPassPath, OAUTH, type GmailToken } from './oauth';

interface Pass {
  scannedAll?: boolean;
  after: string | null; connected: number; disconnected: number; complete: boolean; retry: boolean;
  token: string; untilMs: number;
}
export interface GmailHealthDeps extends OpsAlertDeps { gmailConfig?: GmailConfig | null }
/** One daily resumable pass, claimed before subscription reads. Successful generations refresh once;
 * transient failures retry next sweep. Only aggregates/cursor here, customer metadata stays on the erasable grant. */
export async function runGmailHealth(deps: GmailHealthDeps, opts: {
  nowMs: number; holidays?: ReadonlySet<string>; budgetMs?: number; onlyConvId?: string;
}): Promise<void> {
  if (opts.onlyConvId || !liveDeliveryEnabled(deps.env)) return;
  const { db } = deps, started = Date.now(), now = () => opts.nowMs + Date.now() - started;
  const within = () => Date.now() - started < (opts.budgetMs ?? 6000);
  const allowed = async () => {
    const fresh = await readSanadRuntimeFresh(deps.env, db), runtime = deps.runtime ?? fresh;
    return fresh.enabled && !fresh.killed && runtime.enabled && !runtime.killed && !runtime.dryRun && (await readDailyConfig(db)).enabled;
  };
  try {
    if (!await allowed()) return;
    const config = await readDailyConfig(db), ymd = businessYmd(opts.nowMs);
    if (!isWorkingDay(ymd, opts.holidays)) return;
    const ref = db.doc(gmailHealthPassPath(ymd)), token = randomUUID();
    const claimed = await db.runTransaction(async tx => {
      const old = (await tx.get(ref)).data() as Pass | undefined;
      if (old?.complete || (old?.untilMs ?? 0) > now()) return null;
      // Start early enough to protect the morning list; an already-started pass can retry all day.
      if (!old && opts.nowMs > cairoAt(ymd, config.digestAtLocal) - 60 * 60_000) return null;
      const next: Pass = { after: null, connected: 0, disconnected: 0, complete: false, retry: false, ...old,
        token, untilMs: now() + 90_000 };
      tx.set(ref, next); return next;
    });
    if (claimed) {
      try {
        const gmailConfig = deps.gmailConfig === undefined ? readGmailConfig(deps.env) : deps.gmailConfig;
        if (!gmailConfig) return;
        let state = claimed;
        for (let scanned = 0; within() && scanned < 100;) {
          let q = db.collection('sanad_subscriptions').where('status', '==', 'active').orderBy(FieldPath.documentId()).limit(10);
          if (state.after) q = q.startAfter(state.after);
          const page = await q.get();
          let retry = state.retry, after = state.after;
          for (const row of page.docs) {
            if (!within() || !await allowed()) break;
            scanned++; after = row.id;
            const s = row.data();
            if (s.test === true || s.transport === 'sim' || !(s.endsAtMs > now()) || s.expiredAtMs != null) continue;
            const c = (await db.doc(`sanad_conversations/${row.id}`).get()).data() as Conversation | undefined;
            if (!c || c.transport === 'sim' || erasureActive(c.state, c.purge) || gmailConnectSkipReason(c.state) || c.state.applyConsent?.decision !== 'granted'
              || await readCustomerKill(db, row.id)) continue;
            const grantRef = db.doc(`${OAUTH.tokens}/${row.id}`);
            const grant = await db.runTransaction(async tx => {
              const t = (await tx.get(grantRef)).data() as GmailToken | undefined;
              if (!t || t.kind !== 'customer' || t.subjectId !== c.subjectId) return null;
              const deadToday = t.status === 'disconnected' && (t.endedAtMs ?? 0) >= businessStartOfDayMsForYmd(ymd);
              if (t.status !== 'connected' && !deadToday) return null;
              const pass = (await tx.get(ref)).data() as Pass;
              if (pass.token !== token) return null;
              if (t.healthDay?.ymd !== ymd) {
                const healthDay = { ymd, disconnected: deadToday, checkedGeneration: deadToday ? t.generation : null };
                tx.update(grantRef, { healthDay });
                tx.update(ref, { connected: pass.connected + 1, disconnected: pass.disconnected + (deadToday ? 1 : 0) });
                return { ...t, healthDay };
              }
              return t;
            });
            if (!grant || grant.status !== 'connected' || grant.healthDay?.checkedGeneration === grant.generation) continue;
            if (!await allowed()) { after = state.after; break; }
            const result = await refreshGmailAccess({ db, config: gmailConfig, now, beforeRefresh: allowed }, row.id);
            if (result.ok) await db.runTransaction(async tx => {
              const t = (await tx.get(grantRef)).data() as GmailToken | undefined;
              if (t?.generation === result.generation && t.healthDay?.ymd === ymd)
                tx.update(grantRef, { 'healthDay.checkedGeneration': result.generation });
            });
            else if (result.code !== 'gmail_disconnected' && result.code !== 'gmail_not_connected') retry = true;
          }
          const last = page.size < 10 && (page.empty || after === page.docs.at(-1)?.id);
          const saved = await db.runTransaction(async tx => {
            const current = (await tx.get(ref)).data() as Pass;
            if (current.token !== token) return null;
            const next = { ...current, after: last && retry ? null : after, retry: last ? false : retry,
              scannedAll: current.scannedAll || last, complete: last && !retry, untilMs: now() + 90_000 };
            tx.set(ref, next); return next;
          });
          if (!saved || last || after !== page.docs.at(-1)?.id) break;
          state = saved;
        }
      } finally {
        await db.runTransaction(async tx => {
          if ((await tx.get(ref)).data()?.token === token) tx.update(ref, { untilMs: 0 });
        });
      }
    }
    // Cheap daily read after completion also catches grants that die in an afternoon send preflight.
    const pass = (await ref.get()).data() as Pass | undefined;
    if (pass?.scannedAll && pass.disconnected >= 3 && await allowed()) {
      const appWide = pass.disconnected / Math.max(1, pass.connected) > 0.2;
      await alertOps(deps, { key: `gmail_grants_${ymd}`, titleAr: '⚠️ سند: انقطع ربط Gmail لعدة مشتركين',
        bodyAr: `عدد العملاء المنقطع ربطهم اليوم: ${pass.disconnected} من ${pass.connected}.`
          + (appWide ? ' يبدو أنها مشكلة Google على مستوى التطبيق، مثل بقاء تطبيق OAuth في وضع Testing.' : ''),
        link: '/dashboard/sanad/gmail' });
    }
  } catch { sanadLog.error('gmail:health', 'pass_failed'); }
}
