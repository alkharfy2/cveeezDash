export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { getCandidate } from '@/lib/academy/guard';

// POST — start the candidate's next stage-2 training simulation (picks a persona).
export async function POST() {
  const c = await getCandidate();
  if (!c) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  if (c.currentStage < 2) return NextResponse.json({ error: 'stage_not_available' }, { status: 403 });

  const db = getAdminDb();
  const personasSnap = await db.collection('academy_personas').limit(200).get();
  if (personasSnap.empty) return NextResponse.json({ error: 'no_personas' }, { status: 409 });

  type PersonaDoc = { difficulty?: number; openingMessage?: string; archetype?: string; sourceMode?: string; label?: string };
  const personas = personasSnap.docs
    .map((d) => ({ id: d.id, ...(d.data() as PersonaDoc) }))
    .sort((a, b) => (a.difficulty || 1) - (b.difficulty || 1));

  const simsSnap = await db.collection('academy_sim').where('userId', '==', c.uid).limit(300).get();
  const doneCount = simsSnap.docs
    .map((d) => d.data())
    .filter((s) => s.stage === 2 && s.status === 'graded').length;

  const persona = personas[doneCount % personas.length];
  const opening = String(persona.openingMessage || 'أهلاً، ممكن أعرف تفاصيل خدماتكم؟');
  const now = Date.now();

  const ref = db.collection('academy_sim').doc();
  await ref.set({
    userId: c.uid,
    stage: 2,
    personaId: persona.id,
    archetype: String(persona.archetype || 'direct'),
    sourceMode: String(persona.sourceMode || 'replay'),
    label: String(persona.label || ''),
    status: 'active',
    turns: [{ role: 'customer', text: opening, at: now }],
    startedAt: FieldValue.serverTimestamp(),
  });

  return NextResponse.json({
    simId: ref.id,
    label: persona.label || '',
    archetype: persona.archetype || 'direct',
    opening,
    index: doneCount + 1,
  });
}
