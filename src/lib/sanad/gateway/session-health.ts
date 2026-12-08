import { randomUUID } from 'node:crypto';
import { wahaSessionApi } from '@/lib/gateway/waha-client';
import { readSanadRuntimeFresh } from '../config';
import { sanadLog } from '../redact';
import { alertOps, type OpsAlertDeps } from '../ops/alert';
import { parseGatewaySessions } from './config';

interface Health {
  outage: string; downSinceMs: number; observedAtMs: number; working: boolean;
  raised: boolean; pending: 'down' | 'up' | null;
}

/** Cron fallback beside the existing webhook transition alert (which already pushes admins): it catches an unreachable WAHA, where no webhook fires. Any non-WORKING
 * status counts (including STARTING, missing session and an unreachable WAHA API). */
export async function observeSanadSession(deps: OpsAlertDeps, session: string, status: string | null, atMs: number): Promise<void> {
  try {
    const runtime = deps.runtime ?? await readSanadRuntimeFresh(deps.env, deps.db);
    if (!runtime.enabled || runtime.killed || runtime.dryRun) return;
    const ref = deps.db.doc(`sanad_gateway_sessions/${session}`);
    const health = await deps.db.runTransaction(async tx => {
      const doc = (await tx.get(ref)).data();
      if (!doc || !['live', 'transfer_only'].includes(doc.mode)) return null; // deliberate off
      const old = doc.opsHealth as Health | undefined, working = typeof status === 'string' && status.toUpperCase() === 'WORKING';
      if (old && atMs < old.observedAtMs) return null; // stale poll cannot undo a newer webhook
      if (working && (!old || old.working && !old.pending)) return null;
      if (!working && old?.working) {
        const next: Health = { outage: randomUUID(), downSinceMs: atMs, observedAtMs: atMs, working: false, raised: false, pending: null };
        tx.update(ref, { opsHealth: next }); return next;
      }
      const next: Health = old ? { ...old, observedAtMs: atMs, working } : {
        outage: randomUUID(), downSinceMs: atMs, observedAtMs: atMs, working, raised: false, pending: null,
      };
      if (working) next.pending = next.raised ? 'up' : null;
      else if (atMs - next.downSinceMs > 10 * 60_000 && !next.raised) { next.raised = true; next.pending = 'down'; }
      tx.update(ref, { opsHealth: next }); return next;
    });
    if (!health?.pending) return;
    const pending = health.pending;
    // Session names are operational identifiers; no gateway label/phone or API error body is used.
    await alertOps(deps, { key: `session_${session}_${health.outage}_${pending}`,
      titleAr: pending === 'down' ? '🔴 سند: جلسة واتساب متوقفة' : '✅ سند: جلسة واتساب عادت',
      bodyAr: pending === 'down' ? 'جلسة سند غير متصلة منذ أكثر من ١٠ دقائق. افتح صفحة أرقام البوابة لإصلاحها.'
        : 'جلسة سند عادت إلى WORKING بعد العطل والإرسال متاح مجددًا.', link: '/dashboard/whatsapp/numbers' }, { whatsapp: false });
    await deps.db.runTransaction(async tx => {
      const current = (await tx.get(ref)).data()?.opsHealth as Health | undefined;
      if (current?.outage === health.outage && current.pending === pending) tx.update(ref, { 'opsHealth.pending': null });
    });
  } catch { sanadLog.error('gateway:health', 'observation_failed'); }
}

/** One WAHA inventory request per existing gateway cron tick; point reads of allowlisted sessions only.
 * API failure is observed as down, independent of webhooks on the same failed VPS. */
export async function checkSanadSessions(deps: OpsAlertDeps, opts: {
  nowMs: number; sessions?: ReadonlySet<string>;
  probe?: () => Promise<{ name: string; status: string | null }[]>;
}): Promise<void> {
  try {
    const runtime = deps.runtime ?? await readSanadRuntimeFresh(deps.env, deps.db);
    if (!runtime.enabled || runtime.killed || runtime.dryRun) return;
    const sessions = opts.sessions ?? parseGatewaySessions(deps.env);
    if (!sessions.size) return;
    let rows: { name: string; status: string | null }[] = [];
    try {
      if (opts.probe) rows = await opts.probe();
      else {
        const response = await wahaSessionApi('GET', '/api/sessions?all=true', undefined, 5000);
        if (response.ok && Array.isArray(response.data)) rows = response.data
          .filter(row => row && typeof row.name === 'string')
          .map(row => ({ name: row.name, status: typeof row.status === 'string' ? row.status : null }));
      }
    } catch { /* down, including a stopped VPS */ }
    const byName = new Map(rows.map(row => [row.name, row.status]));
    // Configured session count is small; no scan of gateway conversations or subscribers.
    await Promise.all([...sessions].map(session => observeSanadSession({ ...deps, runtime }, session, byName.get(session) ?? null, opts.nowMs)));
  } catch { sanadLog.error('gateway:health', 'check_failed'); }
}
