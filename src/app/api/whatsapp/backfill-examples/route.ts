import { NextRequest, NextResponse } from 'next/server';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { initAdmin } from '@/lib/firebase-admin';
import { extractWinningPatterns } from '@/lib/successful-examples';

export const runtime = 'nodejs';
export const maxDuration = 300;

// POST /api/whatsapp/backfill-examples
// One-time (re-runnable) backfill: mine winning patterns from ALL past
// purchased/completed conversations into successful_sales_examples (RAG learning),
// so the AI also learns from chats that converted before live mining existed.
// Body: { limit?: number } — cap conversations processed per run (default 200, max 500).
export async function POST(request: NextRequest) {
  try {
    initAdmin();
    const db = getFirestore();

    const idToken = request.headers.get('authorization')?.replace('Bearer ', '');
    if (!idToken) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    await getAuth().verifyIdToken(idToken);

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
