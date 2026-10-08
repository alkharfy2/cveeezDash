import assert from 'node:assert/strict';
import {
  ensureFirestoreBackup, usableExport, BACKUP_RETENTION_SECONDS, BACKUP_MAX_AGE_MS,
  type BackupService, type BackupSchedule, type ManagedBackup, type ExportOperation,
} from '../server/firestore-backup';

const now = Date.parse('2026-10-05T03:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const database = { name: 'projects/example/databases/(default)', uid: 'current-uid' };
const destination = 'gs://example-firestore-backups/2026-10-05';
const daily: BackupSchedule = {
  name: `${database.name}/backupSchedules/daily`, dailyRecurrence: {},
  retention: `${BACKUP_RETENTION_SECONDS}s`, createTime: iso(now - 10 * 86400_000),
};
const ready: ManagedBackup = {
  name: 'projects/example/locations/eur3/backups/one', ...{ database: database.name, databaseUid: database.uid },
  snapshotTime: iso(now - 12 * 3600_000), expireTime: iso(now - 12 * 3600_000 + BACKUP_RETENTION_SECONDS * 1_000), state: 'READY',
};
const exportOperation: ExportOperation = {
  name: `${database.name}/operations/export`, done: false,
  metadata: {
    '@type': 'type.googleapis.com/google.firestore.admin.v1.ExportDocumentsMetadata',
    outputUriPrefix: destination, operationState: 'PROCESSING',
  },
};
const denied = { response: { status: 403, data: { error: { message: 'permission denied' } } } };

function fixture(overrides: Partial<BackupService> = {}) {
  const calls: string[] = [];
  const service: BackupService = {
    getDatabase: async () => { calls.push('metadata'); return database; },
    listSchedules: async () => { calls.push('list schedules'); return [daily]; },
    createDailySchedule: async (retention) => {
      calls.push(`create ${retention}`);
      return { ...daily, retention, createTime: iso(now) };
    },
    extendRetention: async (schedule, retention) => {
      calls.push(`extend ${schedule.name} ${retention}`);
      return { ...schedule, retention };
    },
    listBackups: async (uid) => { calls.push(`list backups ${uid}`); return { backups: [ready] }; },
    findExport: async () => { calls.push('find export'); return null; },
    startExport: async () => { calls.push('export'); return exportOperation; },
    ...overrides,
  };
  return { service, calls };
}

let passed = 0;
async function ok(name: string, run: () => Promise<void>) {
  await run();
  passed++;
  console.log(`  ✓ ${name}`);
}

async function main() {
  await ok('empty schedules create daily 30-day retention and keep the bootstrap export', async () => {
    const { service, calls } = fixture({ listSchedules: async () => [], listBackups: async () => ({ backups: [] }) });
    const result = await ensureFirestoreBackup(service, destination, now);
    assert.equal(result.mode, 'export_fallback');
    assert.equal(result.scheduleAction, 'created');
    assert.ok(calls.includes('create 2592000s'));
    assert.ok(calls.includes('export'));
    assert.ok(result.warnings.length);
  });

  await ok('verified READY backup stops the document-reading export', async () => {
    const { service, calls } = fixture();
    const result = await ensureFirestoreBackup(service, destination, now);
    assert.equal(result.mode, 'managed_backup');
    assert.equal(result.backup_snapshot_time, ready.snapshotTime);
    assert.equal(result.destination, null);
    assert.equal(result.operation, null);
    assert.ok(!calls.includes('export') && !calls.includes('find export'));
    assert.ok(calls.includes('list backups current-uid'));
  });

  await ok('slight daily schedule jitter after 24 hours does not restart exports', async () => {
    const { service, calls } = fixture({ listBackups: async () => ({ backups: [{ ...ready, snapshotTime: iso(now - 26 * 3600_000) }] }) });
    assert.equal((await ensureFirestoreBackup(service, destination, now)).mode, 'managed_backup');
    assert.ok(!calls.includes('export'));
  });

  for (const [name, backup] of [
    ['older than 36 hours', { ...ready, snapshotTime: iso(now - BACKUP_MAX_AGE_MS - 1) }],
    ['still creating', { ...ready, state: 'CREATING' }],
    ['unavailable', { ...ready, state: 'NOT_AVAILABLE' }],
    ['expired', { ...ready, expireTime: iso(now - 1) }],
    ['from a deleted database with the same name', { ...ready, databaseUid: 'prior-uid' }],
    ['from a different database', { ...ready, database: 'projects/example/databases/other' }],
    ['future-dated', { ...ready, snapshotTime: iso(now + 1) }],
  ] as const) {
    await ok(`${name} backup retains the export fallback`, async () => {
      const { service, calls } = fixture({ listBackups: async () => ({ backups: [backup] }) });
      assert.equal((await ensureFirestoreBackup(service, destination, now)).mode, 'export_fallback');
      assert.ok(calls.includes('export'));
    });
  }

  await ok('weekly schedule is untouched and its prior copy does not prove daily bootstrap', async () => {
    const weekly: BackupSchedule = { name: 'weekly', weeklyRecurrence: { day: 'MONDAY' }, retention: '8467200s' };
    const { service, calls } = fixture({ listSchedules: async () => [weekly] });
    const result = await ensureFirestoreBackup(service, destination, now);
    assert.equal(result.scheduleAction, 'created');
    assert.equal(result.mode, 'export_fallback');
    assert.deepEqual(weekly, { name: 'weekly', weeklyRecurrence: { day: 'MONDAY' }, retention: '8467200s' });
    assert.ok(!calls.some((c) => c.startsWith('extend')));
  });

  await ok('existing short daily retention is extended, never reduced', async () => {
    const { service, calls } = fixture({ listSchedules: async () => [{ ...daily, retention: '604800s' }] });
    const result = await ensureFirestoreBackup(service, destination, now);
    assert.equal(result.scheduleAction, 'extended');
    assert.equal(result.mode, 'managed_backup');
    assert.ok(calls.includes(`extend ${daily.name} 2592000s`));
    const longer = fixture({ listSchedules: async () => [{ ...daily, retention: '8467200s' }] });
    assert.equal((await ensureFirestoreBackup(longer.service, destination, now)).scheduleAction, 'existing');
    assert.ok(!longer.calls.some((c) => c.startsWith('extend')));
  });

  await ok('extending a 7-day schedule waits for a completed 30-day retained copy', async () => {
    const { service, calls } = fixture({
      listSchedules: async () => [{ ...daily, retention: '604800s' }],
      listBackups: async () => ({ backups: [{ ...ready, expireTime: iso(Date.parse(ready.snapshotTime!) + 7 * 86400_000) }] }),
    });
    const result = await ensureFirestoreBackup(service, destination, now);
    assert.equal(result.scheduleAction, 'extended');
    assert.equal(result.mode, 'export_fallback');
    assert.ok(calls.includes('export'));
    assert.ok(result.warnings.some((warning) => warning.includes('30-day retention')));
  });

  for (const stage of ['listSchedules', 'createDailySchedule', 'listBackups'] as const) {
    await ok(`missing ${stage} permission reports roles and retains the export`, async () => {
      const { service, calls } = fixture({
        ...(stage === 'createDailySchedule' ? { listSchedules: async () => [] } : {}),
        [stage]: async () => { throw denied; },
      });
      const result = await ensureFirestoreBackup(service, destination, now);
      assert.equal(result.mode, 'export_fallback');
      assert.ok(calls.includes('export'));
      assert.ok(result.warnings.some((warning) => warning.includes('roles/datastore.backupSchedulesAdmin') && warning.includes('roles/datastore.backupsViewer')));
    });
  }

  await ok('same-day in-progress or successful export is not started again', async () => {
    for (const done of [false, true]) {
      const existing = { ...exportOperation, done, metadata: { ...exportOperation.metadata, operationState: done ? 'SUCCESSFUL' : 'PROCESSING' } };
      const { service, calls } = fixture({ listBackups: async () => ({ backups: [] }), findExport: async () => existing });
      const result = await ensureFirestoreBackup(service, destination, now);
      assert.equal(result.exportState, done ? 'completed' : 'in_progress');
      assert.ok(!calls.includes('export'));
    }
  });

  await ok('failed and partial exports cannot suppress a full recovery export', async () => {
    for (const existing of [
      { ...exportOperation, done: true, error: { code: 13 } },
      { ...exportOperation, metadata: { ...exportOperation.metadata, operationState: 'CANCELLED' } },
      { ...exportOperation, metadata: { ...exportOperation.metadata, collectionIds: ['tasks'] } },
    ]) {
      assert.equal(usableExport(existing, destination), false);
      const { service, calls } = fixture({ listBackups: async () => ({ backups: [] }), findExport: async () => existing });
      assert.equal((await ensureFirestoreBackup(service, destination, now)).exportState, 'started');
      assert.ok(calls.includes('export'));
    }
  });

  await ok('failure to list operations keeps protection and reports duplicate-check failure', async () => {
    const { service, calls } = fixture({ listBackups: async () => ({ backups: [] }), findExport: async () => { throw denied; } });
    const result = await ensureFirestoreBackup(service, destination, now);
    assert.ok(calls.includes('export'));
    assert.ok(result.warnings.some((warning) => warning.includes('existing export')));
  });

  await ok('failure of the safety export is propagated rather than reporting successful protection', async () => {
    const { service } = fixture({ listBackups: async () => ({ backups: [] }), startExport: async () => { throw denied; } });
    await assert.rejects(ensureFirestoreBackup(service, destination, now), (err) => err === denied);
  });

  console.log(`\n${passed} managed backup regression tests passed`);
}
void main().catch((err) => { console.error(err); process.exitCode = 1; });
