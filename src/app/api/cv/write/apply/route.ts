/**
 * POST /api/cv/write/apply — commit the moderator's approved CV content.
 *
 * Takes what the review dialog approved (with any role or bullet the moderator
 * rejected already removed), assembles it into a bilingual Profile, and writes
 * it onto the task's cv_document.
 *
 * The write is Admin-SDK only, like every other mutation in this feature:
 * firestore.rules denies client writes to cv_documents outright, because this
 * document is what gets printed and sent to a paying client.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireTaskActorOrSecret } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';
import { DocumentSchema } from '@/lib/cv-v2/schema';
import { CV_DOCUMENTS } from '@/lib/cv-harvest/cv-documents';
import { assembleProfileFromWritten, detectLanguageMismatch } from '@/lib/cv-harvest/written-to-profile';
import { pruneEmptyBlocks } from '@/lib/cv-harvest/prune-empty-blocks';
import type { WriteOutput } from '@/ai/flows/cv-write-content';

export const runtime = 'nodejs';
export const maxDuration = 30;

const Bi = z.object({ en: z.string().default(''), ar: z.string().default('') });

/**
 * The payload is re-validated here rather than trusted.
 *
 * It arrives from the browser, so "it came from our own dialog" is an
 * assumption, not a guarantee — and this object becomes the client's CV.
 */
const BodySchema = z.object({
  taskId: z.string().min(1),
  language: z.enum(['en', 'ar', 'bilingual']).default('en'),
  fullName: z.string().default(''),
  jobTitle: z.string().default(''),
  written: z.object({
    summary: Bi,
    roles: z.array(z.object({
      id: z.string(),
      jobTitle: Bi,
      company: Bi,
      bullets: z.array(Bi).max(8),
    })).max(12),
    skills: z.array(z.object({ en: z.string(), ar: z.string(), reason: z.string().default('') })).max(30),
    needsInput: z.array(z.object({ field: z.string(), question: z.string() })).max(8).default([]),
  }),
  structured: z.object({
    roles: z.array(z.object({
      id: z.string(),
      startDate: z.string().nullable().default(null),
      endDate: z.string().nullable().default(null),
    })),
    skills: z.array(z.string()).max(80).default([]),
    education: z.array(z.object({
      degree: z.string().nullable().default(null),
      institution: z.string().nullable().default(null),
      endDate: z.string().nullable().default(null),
    })).max(12).default([]),
    languages: z.array(z.object({
      name: z.string(),
      proficiency: z.string().nullable().default(null),
    })).max(12).default([]),
    certifications: z.array(z.object({
      name: z.string().nullable().default(null),
      issuer: z.string().nullable().default(null),
      date: z.string().nullable().default(null),
    })).max(20).default([]),
    courses: z.array(z.object({
      name: z.string().nullable().default(null),
      provider: z.string().nullable().default(null),
      date: z.string().nullable().default(null),
    })).max(20).default([]),
  }),
  excludeRoleIds: z.array(z.string()).max(12).default([]),
  excludeBulletPaths: z.array(z.string()).max(120).default([]),
});

export async function POST(req: NextRequest) {
  const limited = rateLimit(getClientIp(req), { maxRequests: 20, windowMs: 60_000 });
  if (limited) return limited;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: 'bad_json' }, { status: 400 });
  }
  // AUTHORISE BEFORE VALIDATING.
  //
  // Order matters here, not just tidiness: full validation first means an
  // anonymous caller gets a 400 with `error.flatten()` attached, which hands
  // them the entire expected shape of the payload and confirms the route
  // exists. Every other route in this feature answers an unauthenticated
  // request with a bare 401, and this one now matches.
  const taskId = typeof (raw as { taskId?: unknown })?.taskId === 'string'
    ? (raw as { taskId: string }).taskId.trim()
    : '';
  if (!taskId) return NextResponse.json({ error: 'taskId مطلوب' }, { status: 400 });

  const actor = await requireTaskActorOrSecret(req, taskId);
  if (actor instanceof NextResponse) return actor;

  const parsed = BodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'invalid_payload', details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const body = parsed.data;

  const db = getAdminDb();
  const taskSnap = await db.collection('tasks').doc(body.taskId).get();
  if (!taskSnap.exists) return NextResponse.json({ error: 'المهمة غير موجودة' }, { status: 404 });
  const task = taskSnap.data() as Record<string, unknown>;

  // The document must already exist — «أنشئ الخدمة» creates it. Writing content
  // into a document that was never created would produce a CV with no template,
  // no theme and no blocks: a valid, blank sheet.
  const existing = await db
    .collection(CV_DOCUMENTS)
    .where('taskId', '==', body.taskId)
    .orderBy('updatedAt', 'desc')
    .limit(1)
    .get();
  if (existing.empty) {
    return NextResponse.json(
      { error: 'اعمل «أنشئ الخدمة» الأول عشان يبقى فيه مستند نكتب فيه' },
      { status: 409 },
    );
  }
  const docRef = existing.docs[0].ref;
  const docData = existing.docs[0].data();

  const profile = assembleProfileFromWritten({
    ownerId: docRef.id,
    language: body.language,
    fullName: body.fullName || String(task.clientName || ''),
    jobTitle: body.jobTitle || String(task.clientJobTitle || ''),
    written: body.written as WriteOutput,
    structured: body.structured,
    // From the TASK, not the model: a WhatsApp answer to «مستوى الإنجليزي؟»
    // is never a list, so the structuring pass never reports it as a language.
    englishLevel: String(task.englishLevel || '') || undefined,
    contact: {
      email: String(task.clientEmail || ''),
      phone: String(task.clientPhone || task.clientWhatsapp || ''),
      location: String(task.clientCountry || ''),
      linkedin: String(task.clientLinkedIn || ''),
    },
    excludeRoleIds: body.excludeRoleIds,
    excludeBulletPaths: body.excludeBulletPaths,
  });

  // Hide sections the profile has no data for. A preset ships every block it
  // might need; printing the empty ones is what pushed a real client's CV onto
  // a second page that was 80% white.
  const pruned = pruneEmptyBlocks({ ...docData.document, profile }, profile);

  // Keep the document's template and theme; swap the profile, the language and
  // the pruned block list. Re-parsed so a malformed merge cannot reach the renderer.
  const nextDoc = DocumentSchema.safeParse({
    ...pruned.document,
    profile,
    profileId: profile.id,
    language: body.language,
    updatedAt: new Date().toISOString(),
  });
  if (!nextDoc.success) {
    return NextResponse.json(
      { error: 'invalid_document', details: nextDoc.error.flatten() },
      { status: 500 },
    );
  }

  await docRef.update({
    document: nextDoc.data,
    lastEditedBy: actor.uid,
    lastEditedByName: actor.name,
    updatedAt: FieldValue.serverTimestamp(),
    // Provenance: which parts of this CV a machine wrote, and who signed it off.
    aiWrittenAt: FieldValue.serverTimestamp(),
    aiWrittenBy: actor.uid,
    aiRolesWritten: body.written.roles.length - body.excludeRoleIds.length,
    // Kept so «أرسل التعديل» can show the moderator what to still ask the client.
    aiNeedsInput: body.written.needsInput,
  });

  return NextResponse.json({
    ok: true,
    docId: docRef.id,
    document: nextDoc.data,
    rolesWritten: profile.experiences.length,
    // Named, not silent: a moderator who expected a Certifications section needs
    // to know it was hidden for lack of data, not lost in a bug.
    hiddenSections: pruned.hidden,
    skillsWritten: profile.skills.length,
    /**
     * An English order that came out in Arabic.
     *
     * There is no translation step between harvest and the writer, so Arabic
     * source data produces an Arabic CV under an English order — and the
     * bilingual mirror made that look intentional rather than broken. Returned
     * as information, not as a failure: the document is still written and
     * saved, because a moderator refusing it is a decision and an empty editor
     * is not.
     */
    languageMismatch: detectLanguageMismatch(profile, body.language),
  });
}
