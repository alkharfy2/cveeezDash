import { suppressionResponse } from '@/lib/gateway/suppression-http';
import { brandFeatureGuard } from '@/lib/brands/feature-guard';
import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { uploadMedia, sendMediaByIdMessage } from '@/lib/whatsapp-api';
import { saveOutboundMessage } from '@/lib/whatsapp-firestore';
import { getMediaLibraryItem } from '@/lib/media-library';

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

export async function POST(request: NextRequest) {
  try {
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

    const { mediaLibraryId, to, caption } = (await request.json()) as {
      mediaLibraryId?: string; to?: string; caption?: string;
    };
    if (!mediaLibraryId || !to) {
      return NextResponse.json({ error: 'mediaLibraryId و to مطلوبان' }, { status: 400 });
    }
    // conversation id = the recipient without the + (same rule as saveOutboundMessage).
    const denied = await brandFeatureGuard('cveeez', 'mediaLibrary', 'cveeez', { uid: decoded.uid, role, name: String(userDoc.data()?.name || '') }, { collection: 'whatsapp_conversations', id: String(to).replace(/^\+/, '') });
    if (denied) return denied;

    const suppressed = await suppressionResponse({ to });
    if (suppressed) return suppressed;
    const item = await getMediaLibraryItem(mediaLibraryId);
    if (!item) return NextResponse.json({ error: 'الصورة غير موجودة' }, { status: 404 });

    // Fetch the file from R2 (server-side, no Vercel body limit)
    const r2Res = await fetch(item.r2Url);
    if (!r2Res.ok) {
      return NextResponse.json({ error: `R2 fetch failed: ${r2Res.status}` }, { status: 502 });
    }
    const buffer = Buffer.from(await r2Res.arrayBuffer());
    const isPdf = item.mimeType === 'application/pdf';
    const ext = isPdf ? 'pdf' : (item.mimeType.split('/')[1] || 'jpg');
    const fileName = item.name.toLowerCase().endsWith(`.${ext}`)
      ? item.name
      : `${item.name}.${ext}`;
    const mediaType: 'image' | 'document' = isPdf ? 'document' : 'image';

    // Upload to WhatsApp Cloud (gets a media_id valid for ~30 days)
    const waMediaId = await uploadMedia(buffer, item.mimeType, fileName);

    const finalSuppressed = await suppressionResponse({ to });
    if (finalSuppressed) return finalSuppressed;
    // Send the file
    const waMessageId = await sendMediaByIdMessage(to, mediaType, waMediaId, {
      caption: caption || undefined,
      filename: fileName,
    });

    // Persist outbound message so it shows in chat
    await saveOutboundMessage({
      to,
      type: mediaType,
      content: {
        mediaId: waMediaId,
        mediaUrl: item.r2Url,
        mimeType: item.mimeType,
        fileName,
        ...(caption && { caption }),
      },
      waMessageId,
      sentBy: decoded.uid,
    });

    return NextResponse.json({ success: true, messageId: waMessageId });
  } catch (err) {
    console.error('[send-from-library] error', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'فشل الإرسال' },
      { status: 500 }
    );
  }
}
