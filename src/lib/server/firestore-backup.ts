/** REST resources only: this coordinator never scans Firestore documents. */
export const BACKUP_RETENTION_SECONDS = 30 * 24 * 60 * 60;
// Google chooses a different backup time each day. Allow schedule jitter before
// falling back to the existing daily export, but never trust an old/missing copy.
export const BACKUP_MAX_AGE_MS = 36 * 60 * 60_000;

export interface BackupSchedule {
  name: string;
  retention?: string;
  createTime?: string;
  dailyRecurrence?: Record<string, never>;
  weeklyRecurrence?: { day?: string };
}
export interface ManagedBackup {
  name: string;
  database: string;
  databaseUid: string;
  snapshotTime?: string;
  expireTime?: string;
  state?: string;
}
export interface ExportOperation {
  name: string;
  done?: boolean;
  error?: unknown;
  metadata?: {
    '@type'?: string;
    operationState?: string;
    outputUriPrefix?: string;
    collectionIds?: string[];
  };
}
export interface BackupService {
  getDatabase(): Promise<{ name: string; uid: string }>;
  listSchedules(): Promise<BackupSchedule[]>;
  createDailySchedule(retention: string): Promise<BackupSchedule>;
  extendRetention(schedule: BackupSchedule, retention: string): Promise<BackupSchedule>;
  listBackups(databaseUid: string): Promise<{ backups: ManagedBackup[]; unreachable?: string[] }>;
  findExport(destination: string): Promise<ExportOperation | null>;
  startExport(destination: string): Promise<ExportOperation>;
}
export interface BackupResult {
  ok: true;
  mode: 'managed_backup' | 'export_fallback';
  schedule: string | null;
  scheduleAction: 'existing' | 'created' | 'extended' | null;
  backup: string | null;
  backup_snapshot_time: string | null;
  destination: string | null;
  operation: string | null;
  exportState: 'started' | 'in_progress' | 'completed' | null;
  warnings: string[];
}

export function backupError(e: unknown): { status: number; message: string } {
  const err = e as { response?: { status?: number; data?: { error?: { message?: string } } } } | null;
  return {
    status: err?.response?.status || 500,
    message: err?.response?.data?.error?.message || (e instanceof Error ? e.message : String(e)),
  };
}

export function usableExport(operation: ExportOperation, destination: string): boolean {
  const metadata = operation.metadata;
  return !!metadata?.['@type']?.endsWith('ExportDocumentsMetadata')
    && (metadata.outputUriPrefix === destination || !!metadata.outputUriPrefix?.startsWith(`${destination}/`))
    && !metadata.collectionIds?.length
    && !operation.error
    && !['FAILED', 'CANCELLED', 'CANCELLING'].includes(metadata.operationState || '')
    && (!operation.done || metadata.operationState === 'SUCCESSFUL');
}

export async function ensureFirestoreBackup(
  service: BackupService,
  destination: string,
  nowMs = Date.now(),
): Promise<BackupResult> {
  const result: BackupResult = {
    ok: true, mode: 'export_fallback', schedule: null, scheduleAction: null,
    backup: null, backup_snapshot_time: null, destination, operation: null,
    exportState: null, warnings: [],
  };
  try {
    const database = await service.getDatabase();
    if (!database.uid) throw new Error('Database metadata did not include its UID; cannot verify backup identity.');
    const schedules = await service.listSchedules();
    let schedule = schedules.find((s) => s.dailyRecurrence != null);
    const retention = `${BACKUP_RETENTION_SECONDS}s`;
    if (!schedule) {
      schedule = await service.createDailySchedule(retention);
      // A fresh copy from a prior weekly schedule is not proof that the newly
      // enabled daily schedule has completed its first backup.
      schedule.createTime ||= new Date(nowMs).toISOString();
      result.scheduleAction = 'created';
    } else {
      result.scheduleAction = 'existing';
      const seconds = /^(\d+(?:\.\d+)?)s$/.exec(schedule.retention || '');
      if (!seconds) throw new Error('Daily schedule has an unknown retention; cannot verify 30-day recovery coverage.');
      if (Number(seconds[1]) < BACKUP_RETENTION_SECONDS) {
        schedule = await service.extendRetention(schedule, retention);
        result.scheduleAction = 'extended';
      }
    }
    result.schedule = schedule.name;
    const copies = await service.listBackups(database.uid);
    if (copies.unreachable?.length) {
      result.warnings.push(`Backup listing was partial: ${copies.unreachable.join(', ')}.`);
    }
    const scheduleStart = Date.parse(schedule.createTime || '') || 0;
    const ready = copies.backups.filter((b) => {
      const snapshot = Date.parse(b.snapshotTime || '');
      const expires = Date.parse(b.expireTime || '');
      return b.database === database.name && b.databaseUid === database.uid && b.state === 'READY'
        && snapshot >= scheduleStart && snapshot <= nowMs && nowMs - snapshot <= BACKUP_MAX_AGE_MS
        // Extending the schedule does not extend previously taken backups.
        // Wait for a copy with the full retention before retiring daily exports.
        && expires > nowMs && expires - snapshot >= BACKUP_RETENTION_SECONDS * 1_000;
    }).sort((a, b) => Date.parse(b.snapshotTime!) - Date.parse(a.snapshotTime!))[0];
    if (ready) {
      return {
        ...result, mode: 'managed_backup', backup: ready.name,
        backup_snapshot_time: ready.snapshotTime!, destination: null,
      };
    }
    result.warnings.push('No completed daily backup from the current database within 36 hours with at least 30-day retention; retaining the billable export fallback.');
  } catch (e) {
    const { status, message } = backupError(e);
    result.warnings.push(`Managed backup verification failed (${status}): ${message}. Export fallback remains enabled.`);
    if (status === 403) {
      result.warnings.push('Managed backups require roles/datastore.backupSchedulesAdmin and roles/datastore.backupsViewer; this route does not change IAM permissions.');
    }
  }

  try {
    const existing = await service.findExport(destination);
    if (existing && usableExport(existing, destination)) {
      result.operation = existing.name;
      result.exportState = existing.done ? 'completed' : 'in_progress';
      return result;
    }
  } catch (e) {
    result.warnings.push(`Could not check for an existing export: ${backupError(e).message}. Starting the safety fallback.`);
  }
  const operation = await service.startExport(destination);
  result.operation = operation.name;
  result.exportState = 'started';
  return result;
}
