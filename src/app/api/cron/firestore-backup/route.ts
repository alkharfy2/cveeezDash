import { NextRequest, NextResponse } from 'next/server';
import { GoogleAuth } from 'google-auth-library';

/**
 * GET /api/cron/firestore-backup — daily native Firestore export to Cloud Storage.
 *
 * Why native export and not a document dump: the managed export is done by
 * Firestore itself — it consumes NO document reads (a dump of ~150k docs a day
 * would burn the read budget that already caused the Aug-2026 quota crisis)
 * and restores with one `gcloud firestore import`.
 *
 * Destination: gs://<project>-firestore-backups/<YYYY-MM-DD>/ (bucket created
 * 2026-09-18, EU, private, 30-day lifecycle → ~30 daily snapshots).
 *
 * The Admin SDK service account needs the role **Cloud Datastore Import Export
 * Admin** (roles/datastore.importExportAdmin) on the project — granted once in
 * the Google Cloud console (IAM → firebase-adminsdk-fbsvc@…). Until then this
 * route answers 403 with that exact hint, and the daily health report's cron
 * table shows it red.
 *
 * Schedule: 03:00 UTC daily (deploy/vps/cveeez-dash.cron), Bearer CRON_SECRET.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const project = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\n/g, '\n').replace(/^["']|["']$/g, '');
  if (!project || !clientEmail || !privateKey) {
    return NextResponse.json({ error: 'firebase admin credentials missing' }, { status: 503 });
  }
  const bucket = process.env.FIRESTORE_BACKUP_BUCKET || `${project}-firestore-backups`;
  const day = new Date().toISOString().slice(0, 10);
  const prefix = `gs://${bucket}/${day}`;

  try {
    const auth = new GoogleAuth({ credentials: { client_email: clientEmail, private_key: privateKey }, scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
    const client = await auth.getClient();
    const res = await client.request<{ name?: string }>({
      url: `https://firestore.googleapis.com/v1/projects/${project}/databases/(default):exportDocuments`,
      method: 'POST',
      data: { outputUriPrefix: prefix },
    });
    // The export runs asynchronously inside Google; the operation name is the receipt.
    console.log(`[firestore-backup] started → ${prefix} (${res.data?.name})`);
    return NextResponse.json({ ok: true, destination: prefix, operation: res.data?.name || null });
  } catch (e) {
    const err = e as { response?: { status?: number; data?: { error?: { message?: string } } } };
    const status = err.response?.status || 500;
    const message = err.response?.data?.error?.message || (e instanceof Error ? e.message : String(e));
    console.error(`[firestore-backup] failed (${status}): ${message}`);
    return NextResponse.json(
      {
        ok: false,
        status,
        message,
        hint: status === 403
          ? `Grant roles/datastore.importExportAdmin to ${clientEmail} in Google Cloud IAM (project ${project}), then this runs on its own.`
          : undefined,
      },
      { status: status === 403 ? 403 : 500 },
    );
  }
}
