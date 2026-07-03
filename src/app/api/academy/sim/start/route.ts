export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { getCandidate } from '@/lib/academy/guard';
import { getEffectiveThresholds } from '@/lib/academy/thresholds';

type PersonaDoc = { difficulty?: number; openingMessage?: string; archetype?: string; sourceMode?: string; label?: string };

function tsMs(v: unknown): number {
  if (!v) return 0;
  if (typeof v === 'number') return v;
  const o = v as { toMillis?: () => number; seconds?: number };
  if (typeof o.toMillis === 'function') return o.toMillis();
  if (typeof o.seconds === 'number') return o.seconds * 1000;
  return 0;
}

// POST { stage? } — start the candidate's next simulation.
// stage 2 = formative training (persona rotation). stage 3 = summative exam (persisted battery).
export async function POST(request: Request) {
  const c = await getCandidate();
  if (!c) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });

  const body = await request.json().catch(() => ({}));
  const stage = body?.stage === 3 || body?.stage === 2 ? body.stage : c.currentStage;
  if (stage < 2) return NextResponse.json({ error: 'stage_not_available' }, { status: 403 });
  if (stage > c.currentStage) return NextResponse.json({ error: 'stage_not_available' }, { status: 403 });
  // A certified/failed candidate is done — no more formative sims (quota + integrity).
  if (stage === 2 && (c.status === 'passed' || c.status === 'failed')) {
    return NextResponse.json({ error: 'stage_not_available' }, { status: 403 });
  }

  const db = getAdminDb();
  const personasSnap = await db.collection('academy_personas').limit(200).get();
  if (personasSnap.empty) return NextResponse.json({ error: 'no_personas' }, { status: 409 });

  const personas = personasSnap.docs
    .map((d) => ({ id: d.id, ...(d.data() as PersonaDoc) }))
    .sort((a, b) => (a.difficulty || 1) - (b.difficulty || 1));

  const makeSim = async (
    persona: (typeof personas)[number], simStage: number, index: number,
    examSessionId?: string, examBounds?: { min: number; max: number },
  ) => {
    const opening = String(persona.openingMessage || 'أهلاً، ممكن أعرف تفاصيل خدماتكم؟');
    const now = Date.now();
    const ref = db.collection('academy_sim').doc();
    await ref.set({
      userId: c.uid,
      stage: simStage,
      personaId: persona.id,
      archetype: String(persona.archetype || 'direct'),
      sourceMode: String(persona.sourceMode || 'replay'),
      label: String(persona.label || ''),
      status: 'active',
      turns: [{ role: 'customer', text: opening, at: now }],
      startedAt: FieldValue.serverTimestamp(),
      ...(examSessionId ? { examSessionId } : {}),
    });
    return NextResponse.json({
      simId: ref.id, label: persona.label || '', archetype: persona.archetype || 'direct',
      opening, index, stage: simStage,
      ...(simStage === 3 && examBounds ? { examMin: examBounds.min, examMax: examBounds.max } : {}),
    });
  };

  // ── Stage 2: formative rotation (unchanged behavior) ──
  if (stage === 2) {
    const simsSnap = await db.collection('academy_sim').where('userId', '==', c.uid).limit(500).get();
    const doneCount = simsSnap.docs.map((d) => d.data()).filter((s) => s.stage === 2 && s.status === 'graded').length;
    return makeSim(personas[doneCount % personas.length], 2, doneCount + 1);
  }

  // ── Stage 3: summative exam over a persisted battery ──
  if (c.status === 'passed' || c.status === 'failed') {
    return NextResponse.json({ examComplete: true, finalStatus: c.status });
  }
  const t = await getEffectiveThresholds();
  const sessRef = db.collection('academy_exam_session').doc(c.uid);

  // Anti-gaming: if a conversation is already in progress, RESUME it. Refreshing/leaving must NOT
  // let a candidate abandon a bad conversation to dodge it and pull a fresh persona.
  const mySims = await db.collection('academy_sim').where('userId', '==', c.uid).limit(500).get();
  const active = mySims.docs
    .map((d) => ({ id: d.id, ...(d.data() as { stage?: number; status?: string; label?: string; archetype?: string; turns?: { role: string; text: string }[]; startedAt?: unknown }) }))
    .filter((s) => s.stage === 3 && s.status === 'active')
    .sort((a, b) => tsMs(b.startedAt) - tsMs(a.startedAt));
  if (active.length) {
    const a = active[0];
    const gradedCount = (((await sessRef.get()).data()?.gradedResults as unknown[]) || []).length;
    return NextResponse.json({
      simId: a.id, resumed: true, label: a.label || '', archetype: a.archetype || 'direct',
      turns: (a.turns || []).map((x) => ({ role: x.role, text: x.text })),
      index: gradedCount + 1, stage: 3, examMin: t.stage3MinBattery, examMax: t.stage3MaxBattery,
    });
  }

  // Atomically read-or-create the session and claim the next served index (concurrency-safe).
  const pick = await db.runTransaction<
    { finalized: true } | { personaId: string; gradedCount: number }
  >(async (tx) => {
    const s = await tx.get(sessRef);
    const data = s.exists ? (s.data() as { status: string; order: string[]; servedCount: number; gradedResults?: unknown[] }) : null;
    if (data && data.status === 'finalized') return { finalized: true };
    if (!data) {
      // Battery order: hardest-first over ALL distinct personas (serve cycles if fewer than MAX).
      const order = [...personas].sort((a, b) => (b.difficulty || 1) - (a.difficulty || 1)).map((p) => p.id);
      tx.set(sessRef, { userId: c.uid, status: 'active', order, servedCount: 1, gradedResults: [], startedAt: FieldValue.serverTimestamp() });
      return { personaId: order[0], gradedCount: 0 };
    }
    const servedIndex = data.servedCount || 0;
    const personaId = data.order[servedIndex % data.order.length];
    tx.update(sessRef, { servedCount: servedIndex + 1 });
    return { personaId, gradedCount: (data.gradedResults || []).length };
  });

  if ('finalized' in pick) {
    return NextResponse.json({ examComplete: true, awaitingReview: true });
  }
  const persona = personas.find((p) => p.id === pick.personaId) || personas[0];
  return makeSim(persona, 3, pick.gradedCount + 1, c.uid, { min: t.stage3MinBattery, max: t.stage3MaxBattery });
}
