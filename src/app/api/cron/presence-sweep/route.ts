import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
// Imported, NOT redeclared. These must match what the UI uses to render presence and what the
// heartbeat interval can actually sustain — a local copy here meant this cron would flip every
// active moderator to "offline" every minute once the beat moved to 3 minutes.
import { OFFLINE_THRESHOLD_MS, AWAY_THRESHOLD_MS } from '@/lib/moderator-presence-utils';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function ensureAdmin() {
  if (getApps().length > 0) return;
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) {
    initializeApp({ credential: cert(JSON.parse(json)) });
    return;
  }
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID!,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
      privateKey,
    }),
  });
}

/**
 * Flips stale presence docs to away/offline when the client stops sending heartbeats.
 * Should run every minute.
 */
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    ensureAdmin();
    const db = getFirestore();
    const now = Date.now();
    const offlineCutoff = Timestamp.fromMillis(now - OFFLINE_THRESHOLD_MS);
    const awayCutoff = Timestamp.fromMillis(now - AWAY_THRESHOLD_MS);

    // Find docs not currently offline whose last heartbeat is older than the offline threshold
    const staleSnap = await db.collection('moderator_presence')
      .where('lastHeartbeatAt', '<', offlineCutoff)
      .get();

    let flippedOffline = 0;
    let flippedAway = 0;
    const batch = db.batch();

    staleSnap.forEach((doc) => {
      const data = doc.data();
      if (data.status === 'offline') return;
      batch.update(doc.ref, {
        status: 'offline',
        tabVisible: false,
        updatedAt: Timestamp.now(),
      });
      flippedOffline++;
    });

    // Also catch docs that pinged within the offline window but haven't sent the
    // hidden-tab ping for >5 min — mark them as 'away' if still 'online'.
    const awaySnap = await db.collection('moderator_presence')
      .where('status', '==', 'online')
      .where('lastHeartbeatAt', '<', awayCutoff)
      .get();

    awaySnap.forEach((doc) => {
      batch.update(doc.ref, {
        status: 'away',
        updatedAt: Timestamp.now(),
      });
      flippedAway++;
    });

    if (flippedOffline > 0 || flippedAway > 0) {
      await batch.commit();
    }

    return NextResponse.json({ ok: true, flippedOffline, flippedAway });
  } catch (err) {
    console.error('[presence-sweep] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
