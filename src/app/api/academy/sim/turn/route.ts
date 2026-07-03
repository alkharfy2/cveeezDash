export const runtime = 'nodejs';
export const maxDuration = 60;

import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { getCandidate } from '@/lib/academy/guard';
import { generateCustomerReply } from '@/ai/flows/academy-customer';
import { formatHistory, type SimTurn } from '@/lib/academy/sim';

const TURN_CAP = 24; // 12 exchanges max

// POST { simId, traineeText } — trainee turn → server timestamps + generates customer reply.
export async function POST(request: Request) {
  const c = await getCandidate();
  if (!c) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });

  const body = await request.json().catch(() => ({}));
  const simId = String(body?.simId || '');
  const traineeText = String(body?.traineeText || '').trim();
  if (!simId || !traineeText) return NextResponse.json({ error: 'bad_request' }, { status: 400 });

  const db = getAdminDb();
  const ref = db.collection('academy_sim').doc(simId);
  const snap = await ref.get();
  if (!snap.exists) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  const sim = snap.data() as { userId: string; status: string; archetype: string; turns: SimTurn[] };
  if (sim.userId !== c.uid) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  if (sim.status !== 'active') return NextResponse.json({ error: 'not_active' }, { status: 409 });

  const turns: SimTurn[] = sim.turns || [];
  const lastCustomer = [...turns].reverse().find((t) => t.role === 'customer');
  const now = Date.now(); // server clock — authoritative
  turns.push({ role: 'trainee', text: traineeText, at: now, latencyMs: lastCustomer ? now - lastCustomer.at : 0 });

  const res = await generateCustomerReply({
    archetype: sim.archetype,
    history: formatHistory(turns),
    traineeMessage: traineeText,
  });

  // No AI provider responded (missing/expired key in this environment) — keep the
  // trainee's turn, stay active, and let the UI show a clear message instead of a fake reply.
  if (res.aiUnavailable) {
    await ref.update({ turns });
    return NextResponse.json({ aiUnavailable: true });
  }

  turns.push({ role: 'customer', text: res.customerReply, at: Date.now() });

  let ended = res.endedConversation;
  let endReason = res.endReason;
  if (turns.length >= TURN_CAP) { ended = true; if (endReason === 'none') endReason = 'left'; }

  await ref.update({
    turns,
    status: ended ? 'ended' : 'active',
    ...(ended ? { endReason, endedAt: FieldValue.serverTimestamp() } : {}),
  });

  // Do NOT leak endReason/buyingIntent — they'd tell a summative-exam candidate if they're "winning".
  return NextResponse.json({ customerReply: res.customerReply, ended });
}
