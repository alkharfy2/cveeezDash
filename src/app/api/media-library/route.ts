import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import { r2Client, R2_BUCKET } from '@/lib/r2';
import { listMediaLibrary } from '@/lib/media-library';
import { refreshFolderMeta } from '@/lib/gateway/media-folders';

const ALLOWED_ROLES = ['admin', 'moderator', 'team_leader', 'moderator_manager'];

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

async function authCheck(request: NextRequest): Promise<{ uid: string; role: string } | NextResponse> {
  const authHeader = request.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const app = getAdmin();
  const decoded = await getAuth(app).verifyIdToken(token).catch(() => null);
  if (!decoded?.uid) return NextResponse.json({ error: 'invalid_token' }, { status: 401 });

  const userDoc = await getFirestore(app).collection('users').doc(decoded.uid).get();
  const role = (userDoc.data() || {}).role as string | undefined;
  if (!role || !ALLOWED_ROLES.includes(role)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  return { uid: decoded.uid, role };
}

export async function GET(request: NextRequest) {
  const auth = await authCheck(request);
  if (auth instanceof NextResponse) return auth;
  try {
    // scope = 'global' (official channels) or a gateway brand id → that brand's private library.
    const scope = (request.nextUrl.searchParams.get('scope') || 'global').replace(/[^a-z0-9-]/gi, '').slice(0, 40) || 'global';
    // folderId → that folder's items; omitted → the loose (not-in-a-folder) items of the scope.
    const folderId = (request.nextUrl.searchParams.get('folderId') || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60) || undefined;
    const items = await listMediaLibrary(scope, folderId);
    return NextResponse.json({ items });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await authCheck(request);
  if (auth instanceof NextResponse) return auth;
  try {
    const id = request.nextUrl.searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'id مطلوب' }, { status: 400 });

    // Read first to check ownership before deleting
    const ref = getFirestore().collection('media_library').doc(id);
    const snap = await ref.get();
    if (!snap.exists) return NextResponse.json({ error: 'not_found' }, { status: 404 });
    const data = snap.data()!;

    if (auth.role !== 'admin' && data.uploadedBy !== auth.uid) {
      return NextResponse.json({ error: 'لا يمكنك حذف صور الآخرين' }, { status: 403 });
    }

    await ref.delete();
    if (data.folderId) await refreshFolderMeta(data.folderId as string); // keep folder cover/count current

    // Best-effort R2 cleanup
    try {
      if (data.r2Key) {
        await r2Client.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: data.r2Key }));
      }
    } catch (r2Err) {
      console.warn('[media-library] R2 delete failed (non-fatal):', r2Err);
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
