import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { listMediaLibrary, archiveMediaLibraryItem } from '@/lib/media-library';
import { refreshFolderMeta } from '@/lib/gateway/media-folders';
import { recordAudit } from '@/lib/audit/audit-log';
import { assignLooseMediaToFolder, UnifiedCatalogError } from '@/lib/catalog/unified-catalog';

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

    // ARCHIVE, never delete (owner rule, Oct 2026). The R2 object is kept on purpose: messages
    // already sent to customers link to its URL, and deleting it broke their chat history.
    await archiveMediaLibraryItem(id, auth.uid);
    if (data.folderId) await refreshFolderMeta(data.folderId as string); // keep folder cover/count current
    await recordAudit({
      action: 'media.archive',
      actorUid: auth.uid,
      target: { collection: 'media_library', id },
      before: { name: data.name ?? null, folderId: data.folderId ?? null, brandScope: data.brandScope ?? null },
    });

    return NextResponse.json({ success: true, archived: true });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

// Moving a loose upload uses the same role and ownership boundary as image archival.
export async function PATCH(request: NextRequest) {
  const auth = await authCheck(request);
  if (auth instanceof NextResponse) return auth;
  try {
    const { mediaId, folderId } = await request.json();
    if (typeof mediaId !== 'string' || typeof folderId !== 'string') return NextResponse.json({ error: 'الصورة والفولدر مطلوبان' }, { status: 400 });
    await assignLooseMediaToFolder(mediaId, folderId, auth);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: e instanceof UnifiedCatalogError ? e.status : 400 });
  }
}
