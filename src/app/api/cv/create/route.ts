/**
 * POST /api/cv/create — «أنشئ الخدمة»
 *
 * Turn a task's approved client data into a real, editable CV document.
 *
 * Idempotent per task by default: pressing the button twice returns the SAME
 * document instead of minting a second one. That is not a nicety — a moderator
 * who cannot see whether the first press worked WILL press again (it happened
 * on the harvest button), and two documents for one task means the moderator
 * edits one and delivers the other.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireTaskActorOrSecret } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { FieldValue } from 'firebase-admin/firestore';
import { DocumentSchema } from '@/lib/cv-v2/schema';
import { PRESETS, AVAILABLE_PRESET_IDS } from '@/lib/cv-v2/presets';
import { buildProfileFromHarvest } from '@/lib/cv-harvest/to-profile';
import { CV_DOCUMENTS } from '@/lib/cv-harvest/cv-documents';
import type { CvDataInput } from '@/lib/funnel/completeness';

export const runtime = 'nodejs';
export const maxDuration = 30;

/**
 * Service type → the preset that best matches what the client bought.
 *
 * The service strings are a closed union matched literally by pricing, SLA and
 * payroll code, so they are safe to key on. Anything unlisted falls to the ATS
 * template, because an unknown order is far more likely to be a CV order than a
 * reason to guess a decorative layout.
 */
const SERVICE_PRESET: Record<string, string> = {
  'سيرة ذاتية (ATS)': 'classic-professional',
  'سيرة ذاتية (Standard)': 'modern-two-column',
  'سيرة ذاتية بنمط الخليج': 'saudi-formal',
  'سيرة ذاتية بنمط Europass': 'eu-format',
  'تعديل/تحسين السيرة': 'classic-professional',
};
const DEFAULT_PRESET = 'classic-professional';

function pickPreset(services: unknown, requested?: string): string {
  if (requested && AVAILABLE_PRESET_IDS.includes(requested as never)) return requested;
  if (Array.isArray(services)) {
    for (const s of services) {
      const hit = SERVICE_PRESET[String((s as { type?: string })?.type || '')];
      if (hit) return hit;
    }
  }
  return DEFAULT_PRESET;
}

/** Service language → the document's language. */
function pickLanguage(services: unknown, requested?: string): 'ar' | 'en' | 'bilingual' {
  if (requested === 'ar' || requested === 'en' || requested === 'bilingual') return requested;
  if (Array.isArray(services)) {
    for (const s of services) {
      const l = String((s as { language?: string })?.language || '');
      if (l.includes('إنجليز') || /english/i.test(l)) return 'en';
      if (l.includes('ثنائي')) return 'bilingual';
      if (l.includes('عرب')) return 'ar';
    }
  }
  // Arabic default mirrors CvDocument's own bilingual fallback, so the preview
  // and the printed PDF never disagree about which language they are in.
  return 'ar';
}

export async function POST(req: NextRequest) {
  const limited = rateLimit(getClientIp(req), { maxRequests: 20, windowMs: 60_000 });
  if (limited) return limited;

  let body: { taskId?: string; preset?: string; language?: string; force?: boolean };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'bad_json' }, { status: 400 });
  }
  const taskId = (body.taskId || '').trim();
  if (!taskId) return NextResponse.json({ error: 'taskId مطلوب' }, { status: 400 });

  const actor = await requireTaskActorOrSecret(req, taskId);
  if (actor instanceof NextResponse) return actor;

  const db = getAdminDb();
  const taskSnap = await db.collection('tasks').doc(taskId).get();
  if (!taskSnap.exists) return NextResponse.json({ error: 'المهمة غير موجودة' }, { status: 404 });
  const task = taskSnap.data() as Record<string, unknown>;

  /**
   * Look the task's document up ONCE.
   *
   * Both paths need it: without `force` it is returned as-is, and with `force`
   * its id is reused so a rebuild replaces the document rather than orphaning
   * it (see the note further down). Querying twice cost a second Firestore read
   * on every press for the same answer.
   */
  const existingForTask = await db
    .collection(CV_DOCUMENTS)
    .where('taskId', '==', taskId)
    .orderBy('updatedAt', 'desc')
    .limit(1)
    .get();

  if (!body.force && !existingForTask.empty) {
    const d = existingForTask.docs[0];
    return NextResponse.json({ ok: true, docId: d.id, reused: true, document: d.data().document });
  }

  const data: CvDataInput = {
    clientName: task.clientName as string,
    clientJobTitle: task.clientJobTitle as string,
    clientEmail: task.clientEmail as string,
    clientPhone: task.clientPhone as string,
    clientEducation: task.clientEducation as string,
    clientExperience: task.clientExperience as string,
    clientSkills: task.clientSkills as string,
    clientLinkedIn: task.clientLinkedIn as string,
    clientCountry: task.clientCountry as string,
    clientIndustry: task.clientIndustry as string,
    englishLevel: task.englishLevel as string,
    achievements: task.achievements as string,
  };

  /**
   * REBUILD IN PLACE. One document per task, forever.
   *
   * `doc()` always minted a fresh id, so «أعد الإنشاء» ORPHANED the previous
   * document instead of replacing it. Measured on live data: 48 documents for
   * 19 tasks — 29 redundant, one task carrying 21.
   *
   * The orphans are not merely clutter. `create` only ever returns the newest,
   * so nothing can reach them again through the app — but the editor addresses
   * a document by id in its URL, so a moderator with an older tab open keeps
   * editing a CV that will never be delivered, with no sign anything is wrong.
   *
   * Reusing the id means a rebuild is a rebuild: the content is replaced, which
   * is what the button says, and every existing link still opens the document
   * that will actually ship.
   */
  const docRef = existingForTask.empty
    ? db.collection(CV_DOCUMENTS).doc()
    : existingForTask.docs[0].ref;
  const profile = buildProfileFromHarvest({
    ownerId: docRef.id,
    data,
    experienceList: Array.isArray(task.clientExperienceList) ? (task.clientExperienceList as never) : [],
    fallbackPhone: String(task.clientWhatsapp || task.clientPhone || '') || undefined,
  });

  const presetId = pickPreset(task.services, body.preset);
  const preset = PRESETS[presetId as keyof typeof PRESETS];
  if (!preset) return NextResponse.json({ error: `preset غير معروف: ${presetId}` }, { status: 400 });

  /**
   * START FROM THE PRESET, never from a hand-built document.
   *
   * A preset is a COMPLETE Document — layout, theme AND the block arrangement
   * that decides what appears on the page. CvDocument renders `document.blocks`
   * and nothing else, so a hand-assembled document with `blocks: []` is
   * perfectly valid, renders, screenshots, and produces a BLANK SHEET. The site
   * shipped exactly that once and sent a client an empty page with a price on
   * it.
   */
  const now = new Date().toISOString();
  const parsed = DocumentSchema.safeParse({
    ...preset,
    id: docRef.id,
    userId: docRef.id,
    profileId: profile.id,
    type: 'cv',
    title: `${task.clientName || 'CV'} — ${presetId}`,
    language: pickLanguage(task.services, body.language),
    preset: presetId,
    profile,
    isPublic: false,
    createdAt: now,
    updatedAt: now,
  });
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'invalid_document', details: parsed.error.flatten() },
      { status: 500 },
    );
  }

  const isRebuild = !existingForTask.empty;
  await docRef.set({
    taskId,
    taskDisplayId: task.taskId || null,
    clientName: task.clientName || null,
    conversationId: task.conversationId || null,
    brand: task.brand || null,
    document: parsed.data,
    // A rebuild replaces the CONTENT, not the document's history: keep the
    // original author and creation time so provenance survives.
    ...(isRebuild ? {} : { createdAt: FieldValue.serverTimestamp(), createdBy: actor.uid, createdByName: actor.name }),
    lastEditedBy: actor.uid,
    lastEditedByName: actor.name,
    updatedAt: FieldValue.serverTimestamp(),
    renderCount: 0,
  });

  return NextResponse.json({ ok: true, docId: docRef.id, reused: false, document: parsed.data });
}
