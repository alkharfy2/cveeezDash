export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { provisionStaffUser } from '@/lib/provision-user';
import type { AcademyUser } from '@/lib/types/academy';

const MANAGER_ROLES = ['admin', 'moderator_manager', 'team_leader'];
const CLAIM_TTL_MS = 120000; // a stuck claim (crash mid-provision) auto-releases after 2 min

function tsMs(v: unknown): number {
  if (!v) return 0;
  if (typeof v === 'number') return v;
  const o = v as { toMillis?: () => number; seconds?: number };
  if (typeof o.toMillis === 'function') return o.toMillis();
  if (typeof o.seconds === 'number') return o.seconds * 1000;
  return 0;
}

// POST { candidateId, email, phoneNumber, password } — D8 handoff: provision the real dashboard
// account AFTER a pass. Manager-initiated, never automatic. Idempotent + concurrency-safe.
export async function POST(request: Request) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (!MANAGER_ROLES.includes(op.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const body = await request.json().catch(() => ({}));
  const candidateId = String(body?.candidateId || '');
  const email = String(body?.email || '').trim();
  const phoneNumber = String(body?.phoneNumber || '').trim();
  const password = String(body?.password || '');
  if (!candidateId || !email || !password) return NextResponse.json({ error: 'جميع الحقول مطلوبة (بريد + باسورد)' }, { status: 400 });
  if (password.length < 6) return NextResponse.json({ error: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل' }, { status: 400 });

  const db = getAdminDb();
  const ref = db.collection('academy_users').doc(candidateId);
  const now = Date.now();

  // Atomic claim: only ONE activation may proceed at a time (prevents a second orphan Auth account).
  const claim = await db.runTransaction<
    { already: string } | { notFound: true } | { notPassed: true } | { busy: true } | { ok: true }
  >(async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists) return { notFound: true };
    const d = s.data() as AcademyUser & { activationClaimAt?: unknown };
    if (d.promotedUserUid) return { already: d.promotedUserUid };
    if (d.status !== 'passed') return { notPassed: true };
    const claimAt = tsMs(d.activationClaimAt);
    if (claimAt && now - claimAt < CLAIM_TTL_MS) return { busy: true };
    tx.update(ref, { activationClaimAt: FieldValue.serverTimestamp() });
    return { ok: true };
  });

  if ('notFound' in claim) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  if ('notPassed' in claim) return NextResponse.json({ error: 'المرشّح لسه منجحش (لازم اعتماد المدير الأول)' }, { status: 409 });
  if ('already' in claim) return NextResponse.json({ ok: true, alreadyActivated: true, uid: claim.already });
  if ('busy' in claim) return NextResponse.json({ error: 'جاري تفعيل الحساب بالفعل — جرّب بعد لحظة' }, { status: 409 });

  const u = (await ref.get()).data() as AcademyUser; // name for the Auth displayName

  let res: { uid: string; existing: boolean };
  try {
    res = await provisionStaffUser({ name: u.name, email, password, phoneNumber, role: 'moderator' });
  } catch (e: unknown) {
    await ref.update({ activationClaimAt: FieldValue.delete() }).catch(() => {}); // release on failure
    const msg = (e instanceof Error ? e.message : String(e)).toLowerCase();
    if (msg.includes('phone')) return NextResponse.json({ error: 'رقم الهاتف غير صالح (استخدم 01xxxxxxxxx)' }, { status: 400 });
    if (msg.includes('email')) return NextResponse.json({ error: 'بريد إلكتروني غير صالح أو مستخدم مسبقًا' }, { status: 400 });
    if (msg.includes('password')) return NextResponse.json({ error: 'كلمة المرور ضعيفة' }, { status: 400 });
    return NextResponse.json({ error: 'فشل التفعيل' }, { status: 500 });
  }

  await ref.update({ promotedUserUid: res.uid, promotedAt: FieldValue.serverTimestamp(), activationClaimAt: FieldValue.delete() });
  await db.collection('academy_audit').add({
    action: 'activate', candidateId, userUid: res.uid, by: op.uid, byName: op.name,
    at: FieldValue.serverTimestamp(), meta: { email, existing: res.existing },
  });
  return NextResponse.json({ ok: true, uid: res.uid, existing: res.existing });
}
