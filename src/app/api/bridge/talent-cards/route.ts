/**
 * POST /api/bridge/talent-cards — the nameless cards that cveeez.net shows to companies.
 *
 * HMAC like every bridge call. The answer has no name, phone, city, employer, free text or conversation id (`talentCard`).
 * Kept for five minutes: a person who withdraws is off the site within that time plus the site's own cache.
 */
import { NextRequest, NextResponse } from 'next/server';
import { bridgeFailureStatus, verifyBridgeRequest } from '@/lib/bridge/verify';
import { getAdminDb } from '@/lib/firebase-admin';
import { sanadLog } from '@/lib/sanad/redact';
import { loadTalentCards } from '@/lib/sanad/talent/pool';
import type { TalentCard } from '@/lib/sanad/talent/row';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const KEEP_MS = 5 * 60_000;
let kept: { atMs: number; cards: TalentCard[] } | null = null;

export async function POST(request: NextRequest) {
  const verified = await verifyBridgeRequest(request.headers, await request.text(), '/api/bridge/talent-cards');
  if (!verified.ok) return NextResponse.json({ error: verified.code }, { status: bridgeFailureStatus(verified.code!) });
  try {
    if (!kept || Date.now() - kept.atMs > KEEP_MS) {
      kept = { atMs: Date.now(), cards: (await loadTalentCards(getAdminDb(), process.env.BRIDGE_SHARED_SECRET!.trim())).cards };
    }
    return NextResponse.json({ cards: kept.cards }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    sanadLog.error('talent:cards', 'request failed');
    return NextResponse.json({ error: 'talent_failed' }, { status: 500 });
  }
}
