import { NextRequest, NextResponse } from 'next/server';
import { isCronAuthorized } from '@/lib/server/cron-auth';
import { promises as dns } from 'node:dns';
import { getAdminDb } from '@/lib/firebase-admin';
import { resolveSanadRuntime } from '@/lib/sanad/config';
import { DIGEST_MAX_BUDGET_MS, runDigests } from '@/lib/sanad/daily/digest';
import { runAutopilot } from '@/lib/sanad/daily/autopilot';
import { runSendQueue } from '@/lib/sanad/daily/send';
import { runSummaries } from '@/lib/sanad/daily/summary';
import { dryMailSender } from '@/lib/sanad/daily/sender';
import { readSanadHolidays } from '@/lib/sanad/alloc/config';
import { readGmailConfig } from '@/lib/sanad/gmail/config';
import { gmailMailSender } from '@/lib/sanad/gmail/sender';
import { privateR2Store } from '@/lib/sanad/storage/r2-private';
import type { SanadBlobStore } from '@/lib/sanad/storage/blob-store';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';
// VPS host cron (deploy/vps/cron.sh: per-route flock, curl -m 600); the whole tick stays ≤ ~230 s of its 5-minute slot.
export const maxDuration = 300;
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!isCronAuthorized(request.headers.get('authorization'), secret)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    if (!resolveSanadRuntime(process.env, null).enabled) return NextResponse.json({ skipped: 'disabled' });
    // Resolve storage only on actual preparation, so an off tick is exactly one config read.
    let store: SanadBlobStore | undefined;
    const lazyStore: SanadBlobStore = {
      put: (...args) => (store ??= privateR2Store()).put(...args),
      get: (...args) => (store ??= privateR2Store()).get(...args),
      delete: (...args) => (store ??= privateR2Store()).delete(...args),
    };
    const started = Date.now(), db = getAdminDb(), deps = { db, blobStore: lazyStore };
    let holidays: Promise<ReadonlySet<string>> | undefined;
    const loadHolidays = () => holidays ??= readSanadHolidays(db);
    const result = await runDigests(deps, { nowMs: started, budgetMs: DIGEST_MAX_BUDGET_MS, loadHolidays });
    if (result.status === 'daily_disabled') return NextResponse.json(result);
    // Each later stage gets its own budget: a full digest run must not leave them zero time.
    const autopilot = await runAutopilot(deps, { nowMs: Date.now(), holidays: await loadHolidays(), budgetMs: 10_000 });
    // The Gmail sender exists only with a client id + KMS configured; selectMailSender still records dry sends unless the
    // runtime allows real ones (production + SANAD_DRY_RUN=false + sanad_config/runtime {dryRun:false}).
    const gmail = readGmailConfig();
    const sendQueue = await runSendQueue(deps, { nowMs: Date.now(), sender: gmail ? gmailMailSender({ db, config: gmail }) : dryMailSender(db),
      holidays: await loadHolidays(),
      mx: { resolveMx: domain => dns.resolveMx(domain) }, budgetMs: 40_000 });
    const summaries = await runSummaries(deps, { nowMs: Date.now(), holidays: await loadHolidays(), budgetMs: 30_000 });
    return NextResponse.json({ ...result, autopilot, sendQueue, summaries });
  } catch {
    sanadLog.error('cron:sanad-daily', 'tick failed');
    return NextResponse.json({ error: 'sanad_daily_failed' }, { status: 500 });
  }
}
export const POST = GET;
