export const runtime = 'nodejs';
export const maxDuration = 60;

import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { getCandidate } from '@/lib/academy/guard';
import { runAcademyGrader } from '@/ai/flows/academy-grader';
import { checkHardFails } from '@/lib/academy/hard-fails';
import { buildGrade } from '@/lib/academy/grading';
import { avgLatency, type SimTurn } from '@/lib/academy/sim';

// POST { simId } — grade the simulation (server-side) and record it.
export async function POST(request: Request) {
  const c = await getCandidate();
  if (!c) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });

  const body = await request.json().catch(() => ({}));
  const simId = String(body?.simId || '');
  if (!simId) return NextResponse.json({ error: 'bad_request' }, { status: 400 });

  const db = getAdminDb();
  const ref = db.collection('academy_sim').doc(simId);
  const snap = await ref.get();
  if (!snap.exists) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  const sim = snap.data() as { userId: string; status: string; personaId: string; turns: SimTurn[]; grade?: unknown };
  if (sim.userId !== c.uid) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  if (sim.status === 'graded' && sim.grade) return NextResponse.json(sim.grade);

  const turns = sim.turns || [];
  const traineeText = turns.filter((t) => t.role === 'trainee').map((t) => t.text).join('\n');
  const transcript = turns.map((t) => `${t.role === 'customer' ? 'العميل' : 'المودريتور'}: ${t.text}`).join('\n');

  // Grading ground truth: the real winning close (redacted).
  let closeReference = '';
  try {
    const p = await db.collection('academy_personas').doc(sim.personaId).get();
    closeReference = ((p.data()?.closeReference as string[]) || []).join(' / ');
  } catch { /* ignore */ }

  const hardFails = checkHardFails(traineeText);
  let graderOut = null;
  try {
    graderOut = await runAcademyGrader({ transcript, closeReference });
  } catch {
    graderOut = null; // grader unavailable → grade on deterministic checks only (fail-safe, not fail-closed for a formative stage)
  }

  const grade = buildGrade(graderOut, hardFails, avgLatency(turns));
  await ref.update({ status: 'graded', grade, gradedAt: FieldValue.serverTimestamp() });

  return NextResponse.json(grade);
}
