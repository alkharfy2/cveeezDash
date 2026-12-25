/**
 * POST /api/bridge/talent-request — a company on cveeez.net asked for people from the cards.
 *
 * It only writes the request down and tells the admins. No candidate data goes back: staff check the company first.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { bridgeFailureStatus, verifyBridgeRequest } from '@/lib/bridge/verify';
import { getAdminDb } from '@/lib/firebase-admin';
import { alertOps } from '@/lib/sanad/ops/alert';
import { sanadLog } from '@/lib/sanad/redact';
import { saveTalentRequest } from '@/lib/sanad/talent/pool';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const text = (max: number) => z.string().trim().max(max).default('');
const inputSchema = z.object({
  company: z.string().trim().min(2).max(120), contactName: z.string().trim().min(2).max(80), phone: z.string().trim().regex(/^\+?\d{10,15}$/),
  jobTitle: z.string().trim().min(2).max(120), place: text(80), salary: text(60), note: text(500),
  cards: z.array(z.string().regex(/^[a-f0-9]{24}$/)).max(30).default([]),
}).strict();

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const verified = await verifyBridgeRequest(request.headers, rawBody, '/api/bridge/talent-request');
  if (!verified.ok) return NextResponse.json({ error: verified.code }, { status: bridgeFailureStatus(verified.code!) });
  let raw: unknown;
  try { raw = JSON.parse(rawBody); } catch { return NextResponse.json({ error: 'invalid_input' }, { status: 400 }); }
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  try {
    const db = getAdminDb();
    const saved = await saveTalentRequest(db, process.env.BRIDGE_SHARED_SECRET!.trim(), parsed.data, Date.now());
    if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: 429 });
    await alertOps({ db }, { key: `talent_request_${saved.id}`, titleAr: '🏢 شركة طلبت مرشحين من الموقع',
      bodyAr: 'افتح «مواهب سند» وراجع الطلب واتأكد من الشركة قبل ما تبعت أي ملف.', link: '/dashboard/sanad/talent' });
    return NextResponse.json({ ok: true });
  } catch {
    sanadLog.error('talent:request', 'request failed');
    return NextResponse.json({ error: 'talent_failed' }, { status: 500 });
  }
}
