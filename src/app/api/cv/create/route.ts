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
import { detectLanguageMismatch } from '@/lib/cv-harvest/written-to-profile';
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
  /**
   * A DERIVED id, not a random one, for the first document of a task.
   *
   * Reusing the id above fixed rebuilds, but the very first build could still
   * orphan: the lookup and the write are seconds apart (harvest and the model
   * run in between), so a double-click — or two moderators on the same task —
   * has both requests see "no document yet" and both mint their own. That is
   * the same defect the note above describes, entering through the one door it
   * left open, and a transaction cannot close it because the expensive work
   * happens in the middle.
   *
   * `task_<taskId>` makes the answer independent of timing: concurrent builds
   * address the SAME document, the later one overwrites the earlier with
   * equivalent content, and one task can never end up with two CVs again.
   * Documents already created with random ids keep them and are still found by
   * the query above, so nothing existing moves.
   */
  const docRef = existingForTask.empty
    ? db.collection(CV_DOCUMENTS).doc(`task_${taskId}`)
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

  /**
   * Keep a step of undo across a rebuild — as a VERSION, where the moderator
   * can actually see it.
   *
   * Rebuilding in place is correct; it is what the button promises. But it also
   * means a good CV is one press away from being replaced by a worse one, and
   * the harvest and the writer are model calls that do not produce the same
   * output twice.
   *
   * The first version of this wrote the old document to a `previousDocument`
   * field. That was a safety net with no way to reach it: nothing in the editor
   * reads that field, so "you can undo" meant "somebody can run a script". The
   * same half-a-feature this file's own history is full of.
   *
   * Version history is the undo the moderator already has a panel for, and it
   * works now (see /api/cv/versions — it was refused by firestore.rules on
   * every write until today). Marked `manual` so the auto-snapshot trimmer
   * never discards it. Best-effort: a failed snapshot must not block a rebuild
   * the moderator asked for, and the rebuild is still the thing they pressed.
   */
  const prior = isRebuild ? existingForTask.docs[0].data() : undefined;
  if (prior?.document && JSON.stringify(prior.document).length < 400_000) {
    try {
      await docRef.collection('versions').doc(`v-rebuild-${Date.now().toString(36)}`).set({
        profile: prior.document.profile ?? null,
        document: prior.document,
        label: `قبل إعادة الإنشاء · ${new Date().toLocaleString('ar-EG-u-nu-latn')}`,
        source: 'manual',
        createdAt: new Date().toISOString(),
        savedBy: actor.uid,
        savedByName: actor.name ?? null,
      });
    } catch (e) {
      console.warn('[cv/create] pre-rebuild snapshot failed', e);
    }
  }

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

  return NextResponse.json({
    ok: true,
    docId: docRef.id,
    reused: false,
    document: parsed.data,
    /**
     * CHECKED HERE TOO, and here is where it actually matters.
     *
     * The same check was first added only to /api/cv/write/apply. Measured
     * against live data immediately afterwards: all five English orders that
     * came out in Arabic had `aiWrittenAt` unset — the writer had never run on
     * any of them. They are raw harvest output, they never touch the apply
     * route, and the check could not have fired on a single one of the
     * documents it was written for.
     *
     * A guard on a path the affected case does not take is not a guard.
     */
    languageMismatch: detectLanguageMismatch(parsed.data.profile, parsed.data.language),
  });
}
