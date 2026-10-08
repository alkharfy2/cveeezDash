import { NextRequest, NextResponse } from 'next/server';
import { getApps, initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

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

// POST /api/admin/fix-temp-users — Fix users created with temp_ UIDs
export async function POST(request: NextRequest) {
  const authHeader = request.headers.get('authorization')?.trim();
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const { email, password, dryRun } = body;

    const app = getAdminApp();
    const adminAuth = getAuth(app);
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

      if (dryRun) {
        results.push({ email: data.email, status: 'would_fix', oldId: uid });
        continue;
      }

      try {
        // Check if Firebase Auth user already exists for this email
        let authUser;
        try {
          authUser = await adminAuth.getUserByEmail(data.email);
        } catch {
          // User doesn't exist in Auth — create them
          authUser = await adminAuth.createUser({
            email: data.email,
            password: password || 'Cveeez@2026',
            displayName: data.name || '',
          });
        }

        // Create new Firestore doc with the real UID
        const { id: _id, ...restData } = data as Record<string, unknown>;
        const newData = { ...restData, uid: authUser.uid };
        await db.collection('users').doc(authUser.uid).set({
          ...newData,
          updatedAt: Timestamp.now(),
        });

        // Delete old temp doc
        await doc.ref.delete();

        results.push({
          email: data.email,
          status: 'fixed',
          oldId: uid,
          newId: authUser.uid,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        results.push({ email: data.email, status: `error: ${msg}`, oldId: uid });
      }
    }

    return NextResponse.json({ success: true, fixed: results.length, results });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
