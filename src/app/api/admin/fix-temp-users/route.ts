import { NextRequest, NextResponse } from 'next/server';
import { getApps, initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

function getAdminApp() {
  if (getApps().length > 0) return getApps()[0];
  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (serviceAccountJson) {
    const serviceAccount = JSON.parse(serviceAccountJson);
    return initializeApp({ credential: cert(serviceAccount) });
  }
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  return initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) });
}

// POST /api/admin/fix-temp-users — one-off repair from the Firebase migration (users created
// with temp_ UIDs). RETIRED for writes (Oct 2026): it overwrote the destination user doc
// wholesale (could clobber a real account), DELETED the original record and fell back to a
// hard-coded password — all three against the owner's rules. Only `dryRun: true` still runs,
// as a diagnostic. A genuine fix must be a reviewed script that merges and archives.
export async function POST(request: NextRequest) {
  const authHeader = request.headers.get('authorization')?.trim();
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const { email, dryRun } = body;
    if (dryRun !== true) {
      return NextResponse.json(
        { error: 'retired', message: 'Write mode is retired (it deleted and overwrote user records). Only dryRun:true is supported.' },
        { status: 410 },
      );
    }

    const app = getAdminApp();
    const db = getFirestore(app);

    // Find all users with temp_ UIDs, or a specific one by email
    const usersRef = db.collection('users');
    const snapshot = email
      ? await usersRef.where('email', '==', email).get()
      : await usersRef.get();

    const results: Array<{ email: string; status: string; oldId: string; newId?: string }> = [];

    for (const doc of snapshot.docs) {
      const data = doc.data();
      const uid = data.uid as string;

      if (!uid?.startsWith('temp_')) continue;

      results.push({ email: data.email, status: 'would_fix', oldId: uid });
    }

    return NextResponse.json({ success: true, fixed: results.length, results });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
