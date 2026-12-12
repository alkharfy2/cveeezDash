import { isCronAuthorized } from '@/lib/server/cron-auth';
import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
// Imported, NOT redeclared. These must match what the UI uses to render presence and what the
// heartbeat interval can actually sustain — a local copy here meant this cron would flip every
// active moderator to "offline" every minute once the beat moved to 3 minutes.
import { OFFLINE_THRESHOLD_MS, AWAY_THRESHOLD_MS } from '@/lib/moderator-presence-utils';
import { stalePresenceQuery, awayPresenceQuery } from '@/lib/server/cron-read-queries';
import { markPresenceIfUnchanged } from '@/lib/server/ownership-handoff-guard';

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
  if (!isCronAuthorized(authHeader, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    ensureAdmin();
    const db = getFirestore();
    const now = Date.now();
    const offlineCutoff = Timestamp.fromMillis(now - OFFLINE_THRESHOLD_MS);
    const awayCutoff = Timestamp.fromMillis(now - AWAY_THRESHOLD_MS);

    // Select only states that need a transition, before paying for document reads.
    // Legacy docs without a status need no stored-state transition: live presence is
    // derived from the heartbeat, and the next heartbeat writes a valid status.
    const presence = db.collection('moderator_presence');
    const [staleSnap, awaySnap] = await Promise.all([
      stalePresenceQuery(presence, offlineCutoff).get(),
      awayPresenceQuery(presence, offlineCutoff, awayCutoff).get(),
    ]);

    let flippedOffline = 0;
    let flippedAway = 0;
    let skippedChanged = 0;
    const pending: Promise<void>[] = [];
    const guardedUpdate = (doc: FirebaseFirestore.QueryDocumentSnapshot, status: 'offline' | 'away') => {
      pending.push(markPresenceIfUnchanged(doc, status).then((result) => {
          if (result === 'changed') { skippedChanged++; return; }
          if (status === 'offline') flippedOffline++; else flippedAway++;
        }));
    };

    staleSnap.forEach((doc) => {
      const data = doc.data();
      if (data.status === 'offline') return;
      guardedUpdate(doc, 'offline');
    });

    // Also catch docs that pinged within the offline window but haven't sent the
    // hidden-tab ping for >5 min — mark them as 'away' if still 'online'.
    awaySnap.forEach((doc) => {
      guardedUpdate(doc, 'away');
    });

    await Promise.all(pending);

    return NextResponse.json({ ok: true, flippedOffline, flippedAway, skippedChanged });
  } catch (err) {
    console.error('[presence-sweep] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
