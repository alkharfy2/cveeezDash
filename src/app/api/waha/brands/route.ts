import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { GATEWAY_BRAND_SEEDS } from '@/lib/gateway/brands';

export const dynamic = 'force-dynamic';

// GET /api/waha/brands — seed brands (code) merged with owner-added ones (Firestore).
export async function GET(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  const snap = await getAdminDb().collection('gateway_brands').get();
  const byId = new Map<string, Record<string, unknown>>(GATEWAY_BRAND_SEEDS.map((b) => [b.id, { ...b }]));
  snap.docs.forEach((d) => byId.set(d.id, { ...(byId.get(d.id) || {}), ...d.data(), id: d.id }));
  return NextResponse.json({ brands: Array.from(byId.values()) });
}

// POST /api/waha/brands — owner adds a new brand (R7). Admin only.
export async function POST(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  if (auth.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 });
  let body: { id?: string; label?: string; color?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 });
  }
  const id = String(body.id || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  const label = String(body.label || '').trim();
  const color = /^#[0-9a-fA-F]{6}$/.test(String(body.color || '')) ? String(body.color) : '#64748B';
  if (!id || !label) return NextResponse.json({ error: 'id + label required' }, { status: 400 });
  // 'global' is the reserved sentinel for the official channels' shared library/quick-replies —
  // a brand with that id would read/overwrite the official data (Phase-4 review).
  if (id === 'global') return NextResponse.json({ error: 'المعرّف "global" محجوز' }, { status: 400 });
  // Arbitrary colors can't map to compiled Tailwind classes at runtime → store the hex; the UI
  // renders owner-added brands via an inline-style chip using `color` (see resolveBrand usage).
  await getAdminDb().collection('gateway_brands').doc(id).set(
    {
      id,
      label,
      color,
      bubbleClass: 'bg-slate-100 dark:bg-slate-800',
      badgeClass: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
      aiEnabled: false,
      officialChannel: null,
      createdBy: auth.uid,
      createdAt: Timestamp.now(),
    },
    { merge: true },
  );
  return NextResponse.json({ ok: true, id });
}
