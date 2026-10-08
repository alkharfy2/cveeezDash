import { NextRequest, NextResponse } from 'next/server';
import { GoogleAuth } from 'google-auth-library';
import {
  ensureFirestoreBackup, backupError, usableExport,
  type BackupSchedule, type ManagedBackup, type ExportOperation, type BackupResult,
} from '@/lib/server/firestore-backup';

/**
 * Daily backup safety check (03:00 UTC). Prefer Google's managed daily backups
 * with >=30-day retention. Managed backups charge storage/restore; exports bill
 * one document read per exported document, even when absent from Usage charts.
 * https://docs.cloud.google.com/firestore/native/docs/backups
 * https://docs.cloud.google.com/firestore/native/docs/manage-data/export-import
 *
 * Keep the existing Cloud Storage export until a READY copy of THIS database
 * is verified within 36 hours. Schedule creation alone must not remove recovery
 * protection. Permission failures keep exporting and report the missing roles.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
let inflight: { destination: string; promise: Promise<BackupResult> } | null = null;

export async function GET(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!cronSecret) return NextResponse.json({ error: 'cron_auth_not_configured' }, { status: 503 });
  if (req.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  let project = process.env.FIREBASE_PROJECT_ID?.trim();
  let clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    try {
      const account = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT) as { project_id?: string; client_email?: string; private_key?: string };
      project ||= account.project_id?.trim();
      clientEmail = account.client_email?.trim();
      privateKey = account.private_key || '';
    } catch {
      return NextResponse.json({ error: 'invalid Firebase service account JSON' }, { status: 503 });
    }
  }
  privateKey = privateKey.replace(/\\n/g, '\n').replace(/^["']|["']$/g, '');
  if (!project || !clientEmail || !privateKey) {
    return NextResponse.json({ error: 'firebase admin credentials missing' }, { status: 503 });
  }
  const bucket = process.env.FIRESTORE_BACKUP_BUCKET?.trim() || `${project}-firestore-backups`;
  const day = new Date().toISOString().slice(0, 10);
  const destination = `gs://${bucket}/${day}`;
  const database = `projects/${project}/databases/(default)`;
  const base = 'https://firestore.googleapis.com/v1';

  try {
    if (!inflight || inflight.destination !== destination) {
      const run = async () => {
        const auth = new GoogleAuth({
          credentials: { client_email: clientEmail, private_key: privateKey },
          scopes: ['https://www.googleapis.com/auth/cloud-platform'],
        });
        const client = await auth.getClient();
        const request = async <T,>(path: string, method: 'GET' | 'POST' | 'PATCH' = 'GET', data?: unknown, params?: Record<string, string | number>) => {
          const response = await client.request<T>({ url: `${base}/${path}`, method, data, params, timeout: 10_000 });
          return response.data;
        };
        return ensureFirestoreBackup({
          getDatabase: () => request<{ name: string; uid: string }>(database),
          listSchedules: async () => (await request<{ backupSchedules?: BackupSchedule[] }>(`${database}/backupSchedules`)).backupSchedules || [],
          createDailySchedule: (retention) => request<BackupSchedule>(`${database}/backupSchedules`, 'POST', { retention, dailyRecurrence: {} }),
          extendRetention: (schedule, retention) => request<BackupSchedule>(schedule.name, 'PATCH', { name: schedule.name, retention }, { updateMask: 'retention' }),
          // '-' searches every region/multi-region. UID rejects copies from a
          // deleted/recreated database even if it has the same '(default)' name.
          listBackups: (databaseUid) => request<{ backups: ManagedBackup[]; unreachable?: string[] }>(
            `projects/${project}/locations/-/backups`, 'GET', undefined, { filter: `databaseUid="${databaseUid}"` },
          ).then((response) => ({ ...response, backups: response.backups || [] })),
          findExport: async (prefix) => {
            let pageToken = '';
            // Bounded metadata-only pagination, no database document reads.
            for (let page = 0; page < 10; page++) {
              const response = await request<{ operations?: ExportOperation[]; nextPageToken?: string }>(
                `${database}/operations`, 'GET', undefined, { pageSize: 100, ...(pageToken ? { pageToken } : {}) },
              );
              const existing = response.operations?.find((operation) => usableExport(operation, prefix));
              if (existing) return existing;
              if (!response.nextPageToken) return null;
              pageToken = response.nextPageToken;
            }
            throw new Error('Export-operation history exceeded 1,000 metadata records.');
          },
          startExport: (prefix) => request<ExportOperation>(`${database}:exportDocuments`, 'POST', { outputUriPrefix: prefix }),
        }, destination);
      };
      const promise = run();
      inflight = { destination, promise };
      void promise.finally(() => { if (inflight?.promise === promise) inflight = null; }).catch(() => {});
    }
    const result = await inflight.promise;
    for (const warning of result.warnings) console.warn(`[firestore-backup] ${warning}`);
    console.log(`[firestore-backup] ${result.mode} (${result.backup || result.operation})`);
    return NextResponse.json(result);
  } catch (e) {
    const { status, message } = backupError(e);
    console.error(`[firestore-backup] fallback failed (${status}): ${message}`);
    return NextResponse.json(
      {
        ok: false,
        status,
        message,
        hint: status === 403
          ? `The export fallback requires roles/datastore.importExportAdmin for ${clientEmail}; managed backups additionally require roles/datastore.backupSchedulesAdmin and roles/datastore.backupsViewer (project ${project}).`
          : undefined,
      },
      { status: status === 403 ? 403 : 500 },
    );
  }
}
