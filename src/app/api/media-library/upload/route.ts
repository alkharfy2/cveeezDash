import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { r2Client, R2_BUCKET, R2_PUBLIC_URL } from '@/lib/r2';
import { addMediaLibraryItem } from '@/lib/media-library';
import { refreshFolderMeta, getMediaFolder } from '@/lib/gateway/media-folders';

const ALLOWED_ROLES = ['admin', 'moderator', 'team_leader', 'moderator_manager'];
const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'application/pdf'];
const MAX_FILE_SIZE = 4 * 1024 * 1024; // 4MB to stay under Vercel 4.5MB limit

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

export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get('authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

    const app = getAdmin();
    const decoded = await getAuth(app).verifyIdToken(token);
    if (!decoded?.uid) return NextResponse.json({ error: 'invalid_token' }, { status: 401 });

    const userDoc = await getFirestore(app).collection('users').doc(decoded.uid).get();
    const userData = userDoc.data() || {};
    const role = userData.role as string | undefined;
    if (!role || !ALLOWED_ROLES.includes(role)) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    const name = (formData.get('name') as string | null)?.trim();
    const tagsRaw = (formData.get('tags') as string | null) || '';
    // 'global' (official) or a gateway brand id → uploaded into that brand's private library.
    const brandScope = ((formData.get('scope') as string | null) || 'global').replace(/[^a-z0-9-]/gi, '').slice(0, 40) || 'global';
    // optional catalog folder to place the item into.
    const folderId = ((formData.get('folderId') as string | null) || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60) || undefined;

    if (!file) return NextResponse.json({ error: 'الملف مطلوب' }, { status: 400 });
    if (!name) return NextResponse.json({ error: 'الاسم مطلوب' }, { status: 400 });

    if (!ALLOWED_TYPES.includes(file.type)) {
      return NextResponse.json(
        { error: 'الأنواع المسموحة: PNG, JPG, WEBP, PDF' },
        { status: 400 }
      );
    }
    if (file.size > MAX_FILE_SIZE) {
      return NextResponse.json({ error: 'الحجم أكبر من 4 ميجابايت' }, { status: 413 });
    }

    const tags = tagsRaw
      .split(/[,،]/)
      .map((t) => t.trim())
      .filter((t) => t.length > 0 && t.length <= 40)
      .slice(0, 10);

    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
    const r2Key = `media-library/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;

    const buffer = Buffer.from(await file.arrayBuffer());
    await r2Client.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: r2Key,
        Body: buffer,
        ContentType: file.type,
        CacheControl: 'public, max-age=31536000',
      })
    );

    // A folder item ALWAYS inherits the folder's brand (authoritative) — never trust a client scope
    // that mismatches the folder, else an item could land in another brand's folder (Phase-5 review).
    let effectiveScope = brandScope;
    if (folderId) {
      const folder = await getMediaFolder(folderId);
      if (!folder) return NextResponse.json({ error: 'الفولدر غير موجود' }, { status: 404 });
      effectiveScope = folder.brandScope;
    }

    const r2Url = `${R2_PUBLIC_URL}/${r2Key}`;
    const id = await addMediaLibraryItem({
      name,
      tags,
      r2Url,
      r2Key,
      mimeType: file.type,
      sizeBytes: file.size,
      uploadedBy: decoded.uid,
      uploadedByName: (userData.name as string) || (userData.displayName as string) || (decoded.email as string) || 'مستخدم',
      brandScope: effectiveScope,
      // Only pass the key when there IS a folder — an explicit `folderId: undefined` is a value
      // Firestore refuses, not an absent field.
      ...(folderId ? { folderId } : {}),
    });
    if (folderId) await refreshFolderMeta(folderId); // keep the folder's cover + count current

    return NextResponse.json({ success: true, id, r2Url });
  } catch (err) {
    // Log the real error; show the operator Arabic. This used to return err.message verbatim,
    // which is how a raw Firestore SDK sentence ended up in the dashboard's alert box.
    console.error('[media-library] upload error', err);
    return NextResponse.json({ error: 'فشل الرفع — حصلت مشكلة على الخادم، جرّب تاني' }, { status: 500 });
  }
}
