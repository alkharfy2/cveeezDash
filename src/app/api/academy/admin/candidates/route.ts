export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import {
  hashPassword,
  generatePassword,
  generateUsername,
  createToken,
  INVITE_TTL_MS,
} from '@/lib/academy/auth';
import type { AcademyCandidateSummary, AcademyUser } from '@/lib/types/academy';

// Only these operator roles may mint/list academy candidates.
const MANAGER_ROLES = ['admin', 'moderator_manager', 'team_leader'];

// POST — mint a new candidate; returns username + one-time password + invite link.
export async function POST(request: Request) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (!MANAGER_ROLES.includes(op.role)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!name) return NextResponse.json({ error: 'name_required' }, { status: 400 });

  const db = getAdminDb();

  // Unique username (retry on the rare collision).
  let username = '';
  for (let i = 0; i < 6; i++) {
    const candidate = generateUsername();
    const exists = await db.collection('academy_users').where('username', '==', candidate).limit(1).get();
    if (exists.empty) { username = candidate; break; }
  }
  if (!username) return NextResponse.json({ error: 'username_generation_failed' }, { status: 500 });

  const password = generatePassword();
  const ref = db.collection('academy_users').doc();
  const doc: AcademyUser = {
    name,
    username,
    passwordHash: hashPassword(password),
    createdBy: op.uid,
    createdByName: op.name,
    createdAt: FieldValue.serverTimestamp() as unknown as AcademyUser['createdAt'],
    status: 'invited',
    currentStage: 1,
    retakeAllowed: false,
  };
  await ref.set(doc);

  const inviteToken = createToken(ref.id, 'invite', INVITE_TTL_MS);
  const origin = new URL(request.url).origin;
  const inviteUrl = `${origin}/academy?token=${encodeURIComponent(inviteToken)}`;

  // password + inviteUrl are shown to the manager ONCE and never stored in plaintext.
  return NextResponse.json({ id: ref.id, name, username, password, inviteUrl });
}

// GET — list all candidates (manager view). Never returns passwordHash.
export async function GET(request: Request) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (!MANAGER_ROLES.includes(op.role)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const db = getAdminDb();
  const [snap, resultsSnap] = await Promise.all([
    db.collection('academy_users').orderBy('createdAt', 'desc').limit(300).get(),
    db.collection('academy_results').limit(1000).get(),
  ]);

  // Group results (score + pass/fail per stage) by candidate.
  const byUser = new Map<string, { stage: number; score: number; passed: boolean }[]>();
  for (const doc of resultsSnap.docs) {
    const r = doc.data() as { userId: string; stage: number; score: number; passed: boolean };
    const arr = byUser.get(r.userId) || [];
    arr.push({ stage: r.stage, score: r.score, passed: r.passed });
    byUser.set(r.userId, arr);
  }

  const candidates: AcademyCandidateSummary[] = snap.docs.map((d) => {
    const u = d.data() as AcademyUser;
    return {
      id: d.id,
      name: u.name,
      username: u.username,
      status: u.status,
      currentStage: u.currentStage,
      createdByName: u.createdByName,
      retakeAllowed: u.retakeAllowed,
      examOutcome: u.examOutcome,
      promotedUserUid: u.promotedUserUid,
      results: (byUser.get(d.id) || []).sort((a, b) => a.stage - b.stage),
    };
  });

  return NextResponse.json({ candidates });
}
