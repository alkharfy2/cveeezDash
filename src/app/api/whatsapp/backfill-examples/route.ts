import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { extractWinningPatterns } from '@/lib/successful-examples';

export const runtime = 'nodejs';
export const maxDuration = 300;

let cachedApp: ReturnType<typeof initializeApp> | null = null;
function getAdminApp() {
  if (getApps().length > 0) return getApps()[0];
  if (cachedApp) return cachedApp;
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY;
  if (!projectId || !clientEmail || !privateKey) throw new Error('Missing Firebase Admin credentials');
  privateKey = privateKey.replace(/\\n/g, '\n');
  cachedApp = initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) }, `backfill-${Date.now()}`);
  return cachedApp;
}

// POST /api/whatsapp/backfill-examples
// One-time (re-runnable) backfill: mine winning patterns from ALL past
// purchased/completed conversations into successful_sales_examples (RAG learning),
// so the AI also learns from chats that converted before live mining existed.
// Body: { limit?: number } — cap conversations processed per run (default 200, max 500).
export async function POST(request: NextRequest) {
  try {
    const app = getAdminApp();
    const db = getFirestore(app);

    const idToken = request.headers.get('authorization')?.replace('Bearer ', '');
    if (!idToken) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    await getAuth(app).verifyIdToken(idToken);

    const body = await request.json().catch(() => ({}));
    const limit: number = Math.min(Number(body.limit) || 200, 500);

    // Conversations that actually converted
    const [purchasedSnap, completedSnap] = await Promise.all([
      db.collection('whatsapp_conversations').where('tags', 'array-contains', 'purchased').limit(limit).get(),
      db.collection('whatsapp_conversations').where('tags', 'array-contains', 'completed').limit(limit).get(),
    ]);

    const ids = new Set<string>();
    purchasedSnap.docs.forEach(d => ids.add(d.id));
    completedSnap.docs.forEach(d => ids.add(d.id));
    const list = [...ids].slice(0, limit);

    let totalPatterns = 0;
    let processed = 0;
    let failed = 0;
    for (const convId of list) {
      try {
        const count = await extractWinningPatterns(convId);
        totalPatterns += count;
        processed++;
      } catch (e) {
        failed++;
        console.error(`backfill: failed for ${convId}:`, e);
      }
    }

    return NextResponse.json({
      success: true,
      conversationsFound: ids.size,
      processed,
      failed,
      patternsExtracted: totalPatterns,
      note: 'Re-run with a higher limit if conversationsFound equals the limit.',
    });
  } catch (err) {
    console.error('Backfill examples error:', err);
    return NextResponse.json({ error: 'فشل في تشغيل الـ backfill' }, { status: 500 });
  }
}
