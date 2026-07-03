export const runtime = 'nodejs';
export const maxDuration = 60;

import { NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { extractPersonasFromPurchased } from '@/lib/academy/persona-extractor';

const MANAGER_ROLES = ['admin', 'moderator_manager', 'team_leader'];

// POST { limit? } — build/refresh personas from `purchased` conversations (manager only).
export async function POST(request: Request) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (!MANAGER_ROLES.includes(op.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const body = await request.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body?.limit) || 60, 1), 200);
  const result = await extractPersonasFromPurchased(limit);
  return NextResponse.json(result);
}

// GET — how many personas exist.
export async function GET(request: Request) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (!MANAGER_ROLES.includes(op.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const snap = await getAdminDb().collection('academy_personas').count().get();
  return NextResponse.json({ count: snap.data().count });
}
