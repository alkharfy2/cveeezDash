// Reconciliation cron: the safety net that keeps Airtable in sync with
// Firestore regardless of which code path wrote the data (UI, webhook,
// automation). Each run upserts docs created/updated since the last run.
//
// Immediate sync (POST /api/airtable/sync from the UI) covers tasks with
// low latency; this cron guarantees nothing is ever permanently missed.

import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { syncToAirtable } from '@/lib/airtable/sync';
import { TABLES } from '@/lib/airtable/schema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function normalizeKey(k: string): string {
  return k.replace(/\\n/g, '\n').replace(/^["']|["']$/g, '').trim();
}

function ensureAdmin() {
  if (getApps().length > 0) return;
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) {
    try {
      const sa = JSON.parse(json);
      if (sa.private_key) sa.private_key = normalizeKey(sa.private_key);
      initializeApp({ credential: cert(sa) });
      return;
    } catch {
      /* fall back to individual vars */
    }
  }
  initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID!,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
      privateKey: normalizeKey(process.env.FIREBASE_PRIVATE_KEY || ''),
    }),
  });
}

const STATE_DOC = 'airtable_sync_state/state';
// Cap docs synced per collection per run so one run can't exceed Airtable's
// rate budget. With a frequent schedule this still keeps everything current.
const PER_COLLECTION_CAP = 150;

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  ensureAdmin();
  const db = getFirestore();
  const url = new URL(req.url);
  // ?full=1&collection=tasks → resync everything in one collection (manual repair)
  const full = url.searchParams.get('full') === '1';
  const onlyCol = url.searchParams.get('collection');

  const stateRef = db.doc(STATE_DOC);
  const stateSnap = await stateRef.get();
  const state: Record<string, string> = stateSnap.exists ? (stateSnap.data() as any) : {};

  const startedAt = new Date();
  const report: Record<string, { synced: number; failed: number }> = {};

  for (const def of TABLES) {
    if (onlyCol && def.collection !== onlyCol) continue;

    const lastRunIso = state[def.collection];
    // Default window: last 2 days (bulk import already covered history).
    const since = full
      ? new Date(0)
      : new Date(lastRunIso || Date.now() - 2 * 24 * 60 * 60 * 1000);
    const sinceTs = Timestamp.fromDate(since);

    // Collect candidate docs: new (createdAt) + changed (updatedAt, when present).
    const seen = new Map<string, FirebaseFirestore.DocumentData>();
    const colRef = db.collection(def.collection);

    let probeFailed = false;
    for (const field of ['createdAt', 'updatedAt']) {
      try {
        const q = full
          ? colRef.orderBy(field, 'desc').limit(PER_COLLECTION_CAP)
          : colRef.where(field, '>=', sinceTs).orderBy(field, 'asc').limit(PER_COLLECTION_CAP);
        const snap = await q.get();
        for (const d of snap.docs) if (!seen.has(d.id)) seen.set(d.id, d.data());
      } catch (e) {
        // A Firestore range query on a field absent from all docs returns
        // empty WITHOUT throwing — so a throw here is a real error
        // (permission/deadline/index). Don't advance the cursor or those
        // docs are skipped forever.
        probeFailed = true;
        console.error(`[airtable-reconcile] ${def.collection}.${field} probe failed:`, e instanceof Error ? e.message : e);
      }
      if (full) break; // full mode: one ordered pass is enough
    }

    let synced = 0;
    let failed = 0;
    for (const [id, data] of seen) {
      const r = await syncToAirtable(def.key, id, data as Record<string, unknown>);
      if (r.ok) synced++;
      else failed++;
    }
    report[def.collection] = { synced, failed, ...(probeFailed ? { probeFailed: true } : {}) };

    // Advance the cursor only on a normal run AND only if the probes didn't
    // error — otherwise unprobed docs would be permanently skipped.
    if (!full && !probeFailed) state[def.collection] = startedAt.toISOString();
  }

  if (!full) await stateRef.set(state, { merge: true });

  return NextResponse.json({
    ok: true,
    ranAt: startedAt.toISOString(),
    mode: full ? 'full' : 'incremental',
    report,
  });
}
