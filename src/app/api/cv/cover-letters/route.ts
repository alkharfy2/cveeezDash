/**
 * GET    /api/cv/cover-letters?docId=…        — list a CV's saved letters
 * POST   /api/cv/cover-letters                — save one
 * DELETE /api/cv/cover-letters?docId=&id=…    — delete one
 *
 * Same story as /api/cv/versions, same cause: ported from the cveeez site with
 * the site's per-user path (`users/{uid}/cv-v2-cover-letters`), which
 * `firestore.rules` never declares, so default-deny refused every write. Here
 * the failure at least reached the screen — the panel's «حفظ» flipped to an
 * error state every time — but the letter was lost all the same.
 *
 * A cover letter is written against a specific order's CV, so it belongs to
 * that document: `cv_documents/{docId}/cover-letters/{id}`, behind the same
 * task-scoped authorisation as the CV itself.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireStaff, requireTaskActorOrSecret } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { CV_DOCUMENTS } from '@/lib/cv-harvest/cv-documents';

export const runtime = 'nodejs';
export const maxDuration = 30;

const LETTERS = 'cover-letters';

async function authorise(req: NextRequest, docId: string) {
  const staff = await requireStaff(req);
  if (staff instanceof NextResponse) return { error: staff };

  const db = getAdminDb();
  const ref = db.collection(CV_DOCUMENTS).doc(docId);
  const snap = await ref.get();
  if (!snap.exists) {
    return { error: NextResponse.json({ error: 'المستند غير موجود' }, { status: 404 }) };
  }

  const actor = await requireTaskActorOrSecret(req, String(snap.data()?.taskId || ''));
  if (actor instanceof NextResponse) return { error: actor };

  return { ref, actor };
}

export async function GET(req: NextRequest) {
  const limited = rateLimit(getClientIp(req), { maxRequests: 60, windowMs: 60_000 });
  if (limited) return limited;

  const docId = (req.nextUrl.searchParams.get('docId') || '').trim();
  if (!docId) return NextResponse.json({ error: 'docId مطلوب' }, { status: 400 });

  const auth = await authorise(req, docId);
  if (auth.error) return auth.error;

  const id = (req.nextUrl.searchParams.get('id') || '').trim();
  if (id) {
    const one = await auth.ref.collection(LETTERS).doc(id).get();
    if (!one.exists) return NextResponse.json({ error: 'الخطاب غير موجود' }, { status: 404 });
    return NextResponse.json({ ok: true, letter: { id: one.id, ...one.data() } });
  }

  const snap = await auth.ref.collection(LETTERS).orderBy('updatedAt', 'desc').get();
  return NextResponse.json({
    ok: true,
    letters: snap.docs.map((d) => ({
      id: d.id,
      targetCompany: d.data()?.targetCompany ?? { ar: '', en: '' },
      tone: d.data()?.tone ?? 'formal',
      createdAt: d.data()?.createdAt ?? '',
      updatedAt: d.data()?.updatedAt ?? '',
    })),
  });
}

export async function POST(req: NextRequest) {
  const limited = rateLimit(getClientIp(req), { maxRequests: 60, windowMs: 60_000 });
  if (limited) return limited;

  let body: { docId?: string; letter?: Record<string, unknown> };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'JSON غير صالح' }, { status: 400 });
  }

  const docId = (body.docId || '').trim();
  const letter = body.letter;
  const id = String(letter?.id || '').trim();
  if (!docId || !letter || !id) {
    return NextResponse.json({ error: 'docId و letter.id مطلوبان' }, { status: 400 });
  }

  const auth = await authorise(req, docId);
  if (auth.error) return auth.error;

  const ref = auth.ref.collection(LETTERS).doc(id);

  // Preserve the ORIGINAL createdAt across updates. The client sends its own
  // idea of it, and on the second save that value is whatever the panel is
  // holding in React state — which is gone the moment the page reloads.
  const existing = await ref.get();
  const createdAt = existing.exists
    ? (existing.data()?.createdAt ?? new Date().toISOString())
    : (typeof letter.createdAt === 'string' && letter.createdAt) || new Date().toISOString();

  await ref.set({
    ...letter,
    createdAt,
    updatedAt: new Date().toISOString(),
    savedBy: auth.actor.uid,
    savedByName: auth.actor.name ?? null,
  });

  return NextResponse.json({ ok: true, id });
}

export async function DELETE(req: NextRequest) {
  const limited = rateLimit(getClientIp(req), { maxRequests: 60, windowMs: 60_000 });
  if (limited) return limited;

  const docId = (req.nextUrl.searchParams.get('docId') || '').trim();
  const id = (req.nextUrl.searchParams.get('id') || '').trim();
  if (!docId || !id) return NextResponse.json({ error: 'docId و id مطلوبان' }, { status: 400 });

  const auth = await authorise(req, docId);
  if (auth.error) return auth.error;

  await auth.ref.collection(LETTERS).doc(id).delete();
  return NextResponse.json({ ok: true });
}
