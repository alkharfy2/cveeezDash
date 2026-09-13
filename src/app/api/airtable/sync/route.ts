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
import { requireStaff } from '@/lib/api-auth';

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
  const staff = await requireStaff(req);
  if (staff instanceof NextResponse) return staff;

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

    let data = snap.data() || {};

    // Task campaign attribution: every task is linked to its WhatsApp
    // conversation by phone. Tasks are created 1-4h after the "purchased"
    // tag, so the conversation already carries the resolved ad campaign.
    // Stamp it onto the task + client here (this endpoint fires on task
    // create AND status change) — no fragile timed delay needed.
    if (table === 'tasks' && !(data as { campaign?: unknown }).campaign) {
      try {
        const rawPhone = String((data as { clientPhone?: string }).clientPhone || '');
        const digits = rawPhone.replace(/\D/g, '');
        if (digits.length >= 10) {
          const variants = [...new Set([
            digits.startsWith('0') && digits.length === 11 ? '2' + digits : digits,
            digits, '0' + digits.slice(-10),
          ])];
          for (const v of variants) {
            const conv = await db.collection('whatsapp_conversations').doc(v).get();
            const campaign = conv.exists ? conv.data()?.campaign : null;
            if (campaign?.campaignId) {
              data = { ...data, campaign };
              await db.collection('tasks').doc(firestoreId).set({ campaign }, { merge: true });
              const clientId = (data as { clientId?: string }).clientId;
              if (clientId) {
                await db.collection('clients').doc(clientId).set({ campaign }, { merge: true });
              }
              break;
            }
          }
        }
      } catch (e) {
        console.warn('[airtable/sync] task campaign enrich failed (non-fatal):', e instanceof Error ? e.message : e);
      }
    }

    const result = await syncToAirtable(table, firestoreId, data);
    return NextResponse.json(result, { status: result.ok ? 200 : 502 });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error('[api/airtable/sync] error:', error);
    return NextResponse.json({ ok: false, error }, { status: 500 });
  }
}
