import { readFileSync } from 'node:fs';
import { cert, initializeApp, getApps } from 'firebase-admin/app';
import { processKpi, type Cursor } from '../src/lib/kpi/server/processor.ts';
import { KPI_EPOCH_MS } from '../src/lib/kpi/cycle.ts';
import { getAdminDb } from '../src/lib/firebase-admin.ts';
import { recordAudit } from '../src/lib/audit/audit-log.ts';

const apply = process.argv.includes('--apply') && !process.argv.includes('--dry-run');
if (!getApps().length) {
  initializeApp({ credential: cert(JSON.parse(readFileSync('migration-data/new-service-account.json', 'utf8'))) });
}
const toMs = Date.now();
let progress: Record<string, Cursor> = {};
let more = true;
let batch = 0;
const totals = {
  scanned: 0,
  eventCount: 0,
  dailyCount: 0
};
while (more) {
  const result = await processKpi({
    apply,
    fromMs: KPI_EPOCH_MS,
    toMs,
    progress,
    deadline: Number.POSITIVE_INFINITY
  });
  progress = result.progress;
  more = result.more;
  totals.scanned += result.scanned;
  totals.eventCount += result.eventCount;
  totals.dailyCount += result.dailyCount;
  batch++;
  console.log(JSON.stringify(
    {
      mode: apply ? 'apply' : 'dry-run',
      batch,
      ...totals,
      sample: result.sample,
      progress
    },
    null,
    2
  ));
}
if (apply) {
  for (const [collection, cursor] of Object.entries(progress)) {
    await getAdminDb().collection('kpi_cursor').doc(collection).set(cursor);
  }
  await recordAudit({
    action: 'kpi.compute',
    actorUid: 'kpi-backfill',
    target: { collection: 'kpi_daily', id: 'backfill' },
    after: totals
  });
}

