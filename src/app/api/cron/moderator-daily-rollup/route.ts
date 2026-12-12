import { isCronAuthorized } from '@/lib/server/cron-auth';
import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { buildDailyRollup } from '@/lib/server/moderator-stats';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Nightly moderator-performance rollup (P6 scale path). Writes one compact
// `moderator_daily_stats/{YYYY-MM-DD}` document per UTC day so the dashboard can
// rebuild long ranges from ~N tiny docs instead of re-scanning whatsapp_messages
// (the biggest collection). Idempotent: re-running a day overwrites its doc.
//
// Schedule (Vercel cron, daily): rolls up *yesterday*. Optional query params:
//   ?date=YYYY-MM-DD  → roll up a specific UTC day
//   ?days=N           → backfill the last N days (cap 92) — one-time seeding
//
// Read by Admin SDK only (the dashboard endpoint) → no firestore.rules entry needed.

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

const dayKey = (ms: number) => new Date(ms).toISOString().split('T')[0];

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (!isCronAuthorized(authHeader, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    ensureAdmin();
    const db = getFirestore();
    const nowMs = Date.now();
    const sp = req.nextUrl.searchParams;

    // Resolve which UTC day(s) to roll up.
    let dates: string[];
    const dateParam = sp.get('date');
    const daysParam = parseInt(sp.get('days') || '', 10);
    if (dateParam) {
      dates = [dateParam];
    } else if (daysParam && daysParam > 0) {
      const n = Math.min(daysParam, 92);
      dates = Array.from({ length: n }, (_, i) => dayKey(nowMs - (i + 1) * 86400000));
    } else {
      dates = [dayKey(nowMs - 86400000)]; // default: yesterday
    }

    const written: Array<{ date: string; mods: number }> = [];
    for (const date of dates) {
      const doc = await buildDailyRollup(db, date, nowMs);
      await db.collection('moderator_daily_stats').doc(date).set(doc);
      written.push({ date, mods: Object.keys(doc.mods).length });
    }

    return NextResponse.json({ ok: true, written });
  } catch (err) {
    console.error('[moderator-daily-rollup] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
