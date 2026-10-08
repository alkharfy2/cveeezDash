import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

function getAdmin() {
  if (getApps().length > 0) return getApps()[0];
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) return initializeApp({ credential: cert(JSON.parse(json)) });
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  return initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID!,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
      privateKey,
    }),
  });
}

/**
 * Bridges native auth (Capacitor Firebase Authentication plugin) to JS SDK.
 * Client sends the native Firebase ID token → server verifies it and mints a custom token.
 * Client then uses signInWithCustomToken(auth, customToken) to sync JS SDK auth state.
 */
export async function POST(req: NextRequest) {
  try {
    const authHeader = req.headers.get('authorization') || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!idToken) {
      return NextResponse.json({ error: 'missing_token' }, { status: 401 });
    }

    const app = getAdmin();
    const auth = getAuth(app);

    const decoded = await auth.verifyIdToken(idToken);
    if (!decoded?.uid) {
      return NextResponse.json({ error: 'invalid_token' }, { status: 401 });
    }

    const customToken = await auth.createCustomToken(decoded.uid);
    return NextResponse.json({ customToken, uid: decoded.uid });
  } catch (err) {
    console.error('[exchange-token] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
