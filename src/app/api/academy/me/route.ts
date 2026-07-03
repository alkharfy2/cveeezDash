export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { getCandidate } from '@/lib/academy/guard';

// GET — resolve the current candidate from the session cookie.
export async function GET() {
  const candidate = await getCandidate();
  if (!candidate) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  return NextResponse.json(candidate);
}
