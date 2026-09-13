import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { requireOperator } from '@/lib/api-auth';
import {
  aggregateModeratorRange, aggregateModeratorRangeSmart, loadActiveModerators, aggregateBrandActivity,
} from '@/lib/server/moderator-stats';

export const maxDuration = 60;

// Moderator performance aggregation — all heavy reads server-side, date-scoped.
// See MODERATOR_PERFORMANCE_REVAMP_PLAN.md. Aggregation logic lives in
// src/lib/server/moderator-stats.ts (shared with the nightly rollup cron).

const MAX_RANGE_DAYS = 92; // cost guard — cap custom ranges

function getDb() {
  const apps = getApps();
  if (apps.length > 0) return getFirestore(apps[0]);
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (sa) return getFirestore(initializeApp({ credential: cert(JSON.parse(sa)) }));
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  const app = initializeApp({ credential: cert({ projectId: projectId!, clientEmail: clientEmail!, privateKey }) });
  return getFirestore(app);
}

export async function GET(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const sp = request.nextUrl.searchParams;
    const startStr = sp.get('start');
    const endStr = sp.get('end');
    if (!startStr || !endStr) {
      return NextResponse.json({ error: 'start و end مطلوبين' }, { status: 400 });
    }
    const startDate = new Date(startStr);
    const endDate = new Date(endStr);
    if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
      return NextResponse.json({ error: 'تاريخ غير صالح' }, { status: 400 });
    }
    const rangeDays = (endDate.getTime() - startDate.getTime()) / 86400000;
    if (rangeDays > MAX_RANGE_DAYS) {
      return NextResponse.json({ error: `الحد الأقصى للفترة ${MAX_RANGE_DAYS} يوم` }, { status: 400 });
    }
    const startMs = startDate.getTime();
    const endMs = endDate.getTime();
    const wantRollup = sp.get('rollup') === '1';

    const db = getDb();

    // ── Brand filter (Phase-6): replies + conversations for ONE brand across all its channels.
    //    Always live (additive to the cveeez rich report; no rollup dependency). ──────────────
    const brand = (sp.get('brand') || '').replace(/[^a-z0-9-]/gi, '').slice(0, 40);
    if (brand && brand !== 'all') {
      const seed = await loadActiveModerators(db);
      const mods = new Map([...seed.entries()].map(([uid, a]) => [uid, { name: a.name }]));
      const brandActivity = await aggregateBrandActivity(db, startMs, endMs, brand, mods);
      return NextResponse.json({ range: { start: startMs, end: endMs }, brand, brandActivity, source: 'live-brand' });
    }

    // ── Scale path (P6): rebuild a long range from pre-computed daily rollup docs
    //    instead of re-scanning whatsapp_messages. Engages ONLY when the caller opts
    //    in AND every fully-past UTC day in the range has a rollup doc; otherwise we
    //    fall through to the (always-correct) live aggregation. ───────────────────
    if (wantRollup) {
      return NextResponse.json(await aggregateModeratorRangeSmart(db, startMs, endMs));
    }

    const response = await aggregateModeratorRange(db, startMs, endMs);
    return NextResponse.json({ ...response, source: 'live' });
  } catch (error) {
    console.error('moderator-performance error:', error);
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
