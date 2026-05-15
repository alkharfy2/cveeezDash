// Server-side Airtable sync endpoint. The browser calls this fire-and-forget
// after a Firestore write so the PAT stays server-only and a sync failure
// never blocks the user's action.
//
// Body: { table: <tableKey>, firestoreId: <docId> }

import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { syncToAirtable } from '@/lib/airtable/sync';
import { TABLE_BY_KEY } from '@/lib/airtable/schema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Normalize a PEM that may arrive with literal "\n" and/or wrapping quotes
// (how Vercel stores multi-line secrets).
function normalizeKey(k: string): string {
  return k.replace(/\\n/g, '\n').replace(/^["']|["']$/g, '').trim();
}

function getAdmin() {
  if (getApps().length > 0) return getApps()[0];
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) {
    try {
      const sa = JSON.parse(json);
      if (sa.private_key) sa.private_key = normalizeKey(sa.private_key);
      return initializeApp({ credential: cert(sa) });
    } catch {
      /* malformed service-account JSON — fall back to individual vars */
    }
  }
  return initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID!,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
      privateKey: normalizeKey(process.env.FIREBASE_PRIVATE_KEY || ''),
    }),
  });
}

export async function POST(req: NextRequest) {
  try {
    const { table, firestoreId } = await req.json();
    const def = TABLE_BY_KEY[table];
    if (!def || !firestoreId) {
      return NextResponse.json({ ok: false, error: 'bad_request' }, { status: 400 });
    }

    const db = getFirestore(getAdmin());
    const snap = await db.collection(def.collection).doc(firestoreId).get();
    if (!snap.exists) {
      return NextResponse.json({ ok: false, error: 'doc_not_found' }, { status: 404 });
    }

    const result = await syncToAirtable(table, firestoreId, snap.data() || {});
    return NextResponse.json(result, { status: result.ok ? 200 : 502 });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error('[api/airtable/sync] error:', error);
    return NextResponse.json({ ok: false, error }, { status: 500 });
  }
}
