/**
 * GET    /api/cv/versions?docId=…              — list a CV's saved versions
 * POST   /api/cv/versions                      — save a version
 * DELETE /api/cv/versions?docId=…&versionId=…  — delete one
 *
 * WHY THIS ROUTE EXISTS AT ALL.
 *
 * Version history was ported from the cveeez site along with the editor, and it
 * kept the site's data model: `users/{uid}/cv-v2-documents/{docId}/versions`.
 * That path is wrong here twice over.
 *
 * It was DEAD. `firestore.rules` declares only `devices` and `prefs` under
 * `users/{userId}`, and rules do not cascade to undeclared subcollections — so
 * every save, list, restore and delete was refused by default-deny. All four
 * call sites swallow the rejection into `logger.error`, so the panel simply
 * showed an empty list, which reads as "no versions yet" rather than "this
 * feature does not work". «حفظ نسخة» had never once saved anything.
 *
 * It was also SCOPED TO THE WRONG THING. A CV belongs to a TASK, not to a
 * person — the editor's own sync layer says so. Under a per-user path, two
 * moderators on the same order keep two private histories and neither can
 * restore the other's work.
 *
 * So versions live where the document lives: `cv_documents/{docId}/versions`,
 * written by the Admin SDK behind the same task-scoped authorisation as
 * /api/cv/document. That also means no rules change is needed to make the
 * feature work — the client no longer touches Firestore for this at all.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireStaff, requireTaskActorOrSecret } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { CV_DOCUMENTS } from '@/lib/cv-harvest/cv-documents';

export const runtime = 'nodejs';
export const maxDuration = 30;

const VERSIONS = 'versions';

/** Newest first, and enough to be a history without being a backup product. */
const MAX_LIST = 20;

/**
 * Hard ceiling on how many versions one document keeps.
 *
 * Auto-snapshots fire on a timer during editing, so without a cap a long
 * session grows the subcollection without bound — each entry holding a FULL
 * copy of the profile and document. Trimming on write keeps the cost
 * proportional to a history somebody would actually scroll.
 */
const MAX_KEPT = 40;

/**
 * Resolve the document and authorise the caller against its task.
 *
 * Same two-stage shape as /api/cv/document, for the same reason: the
 * task-scoped check needs the document's taskId, so a cheap staff check has to
 * come first or an anonymous caller gets a Firestore read and an existence
 * oracle (404 vs 403) for free.
 */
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

  // ?versionId=… asks for ONE version in full — the restore path, which needs
  // the profile and document the list deliberately omits.
  const one = (req.nextUrl.searchParams.get('versionId') || '').trim();
  if (one) {
    const v = await auth.ref.collection(VERSIONS).doc(one).get();
    if (!v.exists) return NextResponse.json({ error: 'النسخة غير موجودة' }, { status: 404 });
    return NextResponse.json({ ok: true, version: { id: v.id, ...v.data() } });
  }

  const snap = await auth.ref
    .collection(VERSIONS)
    .orderBy('createdAt', 'desc')
    .limit(MAX_LIST)
    .get();

  // The LIST carries no profile/document — a history panel needs labels and
  // times, and shipping 20 full CVs to render a list would be the page's
  // heaviest request by an order of magnitude.
  return NextResponse.json({
    ok: true,
    versions: snap.docs.map((d) => ({
      id: d.id,
      label: d.data()?.label ?? '',
      createdAt: d.data()?.createdAt ?? '',
      source: d.data()?.source ?? 'auto',
      savedByName: d.data()?.savedByName ?? null,
    })),
  });
}

export async function POST(req: NextRequest) {
  const limited = rateLimit(getClientIp(req), { maxRequests: 60, windowMs: 60_000 });
  if (limited) return limited;

  let body: { docId?: string; versionId?: string; version?: Record<string, unknown> };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'JSON غير صالح' }, { status: 400 });
  }

  const docId = (body.docId || '').trim();
  const versionId = (body.versionId || '').trim();
  if (!docId || !versionId || !body.version) {
    return NextResponse.json({ error: 'docId و versionId و version مطلوبة' }, { status: 400 });
  }

  const auth = await authorise(req, docId);
  if (auth.error) return auth.error;

  const { profile, document, label, source } = body.version as Record<string, unknown>;
  if (!profile || !document) {
    return NextResponse.json({ error: 'النسخة يجب أن تحتوي على profile و document' }, { status: 400 });
  }

  await auth.ref.collection(VERSIONS).doc(versionId).set({
    profile,
    document,
    label: typeof label === 'string' ? label : '',
    source: source === 'manual' ? 'manual' : 'auto',
    // The SERVER's clock and the SERVER's idea of who is calling. A client-sent
    // timestamp or author would let a browser backdate or misattribute an entry
    // in the history the restore button reads from.
    createdAt: new Date().toISOString(),
    savedBy: auth.actor.uid,
    savedByName: auth.actor.name ?? null,
  });

  /**
   * Trim oldest-first, and only AUTO snapshots.
   *
   * A manual «حفظ نسخة» is somebody deciding this state is worth keeping; an
   * auto-snapshot is a timer. Dropping the manual one because forty timer ticks
   * happened afterwards would delete the only version anyone meant to save.
   */
  const all = await auth.ref.collection(VERSIONS).orderBy('createdAt', 'desc').get();
  if (all.size > MAX_KEPT) {
    const surplus = all.docs.slice(MAX_KEPT).filter((d) => d.data()?.source !== 'manual');
    await Promise.all(surplus.map((d) => d.ref.delete()));
  }

  return NextResponse.json({ ok: true, versionId });
}

export async function DELETE(req: NextRequest) {
  const limited = rateLimit(getClientIp(req), { maxRequests: 60, windowMs: 60_000 });
  if (limited) return limited;

  const docId = (req.nextUrl.searchParams.get('docId') || '').trim();
  const versionId = (req.nextUrl.searchParams.get('versionId') || '').trim();
  if (!docId || !versionId) {
    return NextResponse.json({ error: 'docId و versionId مطلوبان' }, { status: 400 });
  }

  const auth = await authorise(req, docId);
  if (auth.error) return auth.error;

  await auth.ref.collection(VERSIONS).doc(versionId).delete();
  return NextResponse.json({ ok: true });
}
