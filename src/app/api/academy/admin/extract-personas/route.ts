export const runtime = 'nodejs';
export const maxDuration = 60;

import { NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { extractPersonasFromPurchased } from '@/lib/academy/persona-extractor';


// POST { limit? } — build/refresh personas from `purchased` conversations (manager only).
export async function POST(request: Request) {
  const op = await requireCapability(request, 'academy.manage');
  if (op instanceof NextResponse) return op;

  const body = await request.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body?.limit) || 60, 1), 200);
  const result = await extractPersonasFromPurchased(limit);
  return NextResponse.json(result);
}

// GET — how many personas exist.
export async function GET(request: Request) {
  const op = await requireCapability(request, 'academy.manage');
  if (op instanceof NextResponse) return op;

  const snap = await getAdminDb().collection('academy_personas').count().get();
  return NextResponse.json({ count: snap.data().count });
}
