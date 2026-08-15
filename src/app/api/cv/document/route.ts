/**
 * GET  /api/cv/document?docId=…  — load a task's CV for the editor
 * PATCH /api/cv/document          — save the editor's changes
 *
 * The editor's persistence layer. Both verbs authorise against the TASK the
 * document belongs to, not against the document itself: a cv_document is
 * org-owned and its only meaningful owner is the order it was created for.
 *
 * firestore.rules denies client writes to cv_documents outright, so this route
 * is the only way the editor can save — deliberately, because this document is
 * what gets printed and sent to a paying client.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireTaskActorOrSecret } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { FieldValue } from 'firebase-admin/firestore';
import { DocumentSchema, ProfileSchema } from '@/lib/cv-v2/schema';
import { CV_DOCUMENTS } from '@/lib/cv-harvest/cv-documents';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function GET(req: NextRequest) {
  const limited = rateLimit(getClientIp(req), { maxRequests: 60, windowMs: 60_000 });
  if (limited) return limited;

  const docId = (req.nextUrl.searchParams.get('docId') || '').trim();
  if (!docId) return NextResponse.json({ error: 'docId مطلوب' }, { status: 400 });

  const db = getAdminDb();
  const snap = await db.collection(CV_DOCUMENTS).doc(docId).get();
  if (!snap.exists) return NextResponse.json({ error: 'المستند غير موجود' }, { status: 404 });
  const data = snap.data() as Record<string, unknown>;

  const actor = await requireTaskActorOrSecret(req, String(data.taskId || ''));
  if (actor instanceof NextResponse) return actor;

  return NextResponse.json({
    ok: true,
    docId,
    taskId: data.taskId,
    clientName: data.clientName ?? null,
    document: data.document,
    updatedAt: data.updatedAt ?? null,
    lastEditedByName: data.lastEditedByName ?? null,
  });
}

export async function PATCH(req: NextRequest) {
  const limited = rateLimit(getClientIp(req), { maxRequests: 120, windowMs: 60_000 });
  if (limited) return limited;

  let body: { docId?: string; document?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'bad_json' }, { status: 400 });
  }

  const docId = (body.docId || '').trim();
  if (!docId) return NextResponse.json({ error: 'docId مطلوب' }, { status: 400 });

  const db = getAdminDb();
  const ref = db.collection(CV_DOCUMENTS).doc(docId);
  const snap = await ref.get();
  if (!snap.exists) return NextResponse.json({ error: 'المستند غير موجود' }, { status: 404 });
  const existing = snap.data() as Record<string, unknown>;

  const actor = await requireTaskActorOrSecret(req, String(existing.taskId || ''));
  if (actor instanceof NextResponse) return actor;

  /**
   * Re-validated, never trusted.
   *
   * The payload is whatever the browser sent. Parsing through the SAME schema
   * the renderer and the PDF route use means a malformed document cannot be
   * stored — the alternative is a save that succeeds and a CV that throws when
   * someone opens it a week later.
   */
  const parsed = DocumentSchema.safeParse(body.document);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'invalid_document', details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  // The profile travels INSIDE the document; validate it explicitly so a
  // half-shaped profile cannot ride in on a valid-looking document.
  const profileOk = ProfileSchema.safeParse(parsed.data.profile);
  if (!profileOk.success) {
    return NextResponse.json(
      { error: 'invalid_profile', details: profileOk.error.flatten() },
      { status: 400 },
    );
  }

  /**
   * The document's IDENTITY is not editable.
   *
   * A save carrying a different id would move a client's CV onto another
   * order's record. The stored ids win over anything the client sent.
   */
  const next = {
    ...parsed.data,
    id: String(existing.docId || docId),
    userId: (existing.document as { userId?: string } | undefined)?.userId ?? parsed.data.userId,
    updatedAt: new Date().toISOString(),
  };

  await ref.update({
    document: next,
    lastEditedBy: actor.uid,
    lastEditedByName: actor.name,
    updatedAt: FieldValue.serverTimestamp(),
  });

  return NextResponse.json({ ok: true, docId, savedAt: new Date().toISOString() });
}
