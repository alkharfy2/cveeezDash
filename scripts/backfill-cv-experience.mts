/**
 * Repair CVs whose entire work history collapsed into ONE entry.
 *
 *   DOTENV_CONFIG_PATH=.env.production.local npx tsx scripts/backfill-cv-experience.mts
 *   DOTENV_CONFIG_PATH=.env.production.local npx tsx scripts/backfill-cv-experience.mts --apply
 *
 * These were built before the harvest produced "Title | Company | Dates"
 * headers, so to-profile took its honest prose fallback: every job became a
 * bullet inside a single entry, and the CV lists employers while saying nothing
 * about the work. 26% of live documents look like this.
 *
 * Two different repairs, because the tasks are in two different states:
 *
 *   A. The task's stored text already PARSES into several roles — the document
 *      is simply stale. Re-parse and patch. No model call at all.
 *   B. It does not, so the client's file is read again with the structured
 *      extractor and the task's own field is repaired first.
 *
 * The trigger is the outcome — fewer than two roles — never the presence of a
 * pipe. One task carried a single header and twenty-one bullets, because the
 * harvest that produced it fell back to the flat reader and ran out of time. It
 * had pipes and was still a collapsed job.
 *
 * SAFETY. Only documents nobody has hand-edited are touched (lastEditedBy ===
 * createdBy). A moderator's work is never silently replaced; anything edited is
 * reported and skipped for a human to decide.
 */
import 'dotenv/config';

const APPLY = process.argv.includes('--apply');

const admin = await import('firebase-admin');
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    }),
  });
}
const db = admin.firestore();

const { buildProfileFromHarvest } = await import('../src/lib/cv-harvest/to-profile.ts');
const { structureCVFromDocument } = await import('../src/ai/flows/cv-from-document.ts');
const { structuredToCvData, looksLikeCvExtraction } = await import('../src/lib/cv-harvest/structured-to-cv-data.ts');

const all = await db.collection('cv_documents').orderBy('updatedAt', 'desc').get();
const seen = new Set<string>();
const live = all.docs.filter((d) => {
  const t = String(d.data()?.taskId || d.id);
  if (seen.has(t)) return false;
  seen.add(t);
  return true;
});

console.log(`${all.size} documents -> ${live.length} live`);
console.log(APPLY ? 'APPLYING\n' : 'DRY RUN — pass --apply to write\n');

let fixed = 0, reharvested = 0, skippedEdited = 0, noSource = 0, failed = 0;

for (const doc of live) {
  const data = doc.data();
  const roles = (data?.document?.profile?.experiences ?? []) as { responsibilities?: unknown[] }[];
  const bullets = roles.reduce((n, r) => n + (r.responsibilities?.length || 0), 0);
  if (!(roles.length === 1 && bullets >= 5)) continue;

  const name = String(data?.clientName || '').slice(0, 30);
  if (data?.lastEditedBy && data.lastEditedBy !== data.createdBy) {
    skippedEdited++;
    console.log(`  EDITED BY HAND — skipping  ${doc.id}  ${name}`);
    continue;
  }

  const taskId = String(data?.taskId || '');
  const taskRef = db.collection('tasks').doc(taskId);
  const taskSnap = await taskRef.get();
  if (!taskSnap.exists) { failed++; console.log(`  no task  ${doc.id}`); continue; }
  const task = taskSnap.data() as Record<string, unknown>;
  let experience = String(task.clientExperience || '');

  /**
   * Trigger on the OUTCOME, not on the format.
   *
   * The first version re-read the file only when the stored text had no pipes.
   * That missed the case this is chiefly for: a task whose text carries ONE
   * header and twenty-one bullets, because the harvest that produced it fell
   * back to the flat reader and ran out of time mid-way. It has pipes and it is
   * still a single collapsed job.
   *
   * So parse what is stored, and re-read the file whenever that yields fewer
   * than two roles — which is the actual defect being repaired.
   */
  const rolesFrom = (text: string) => {
    const p = buildProfileFromHarvest({
      ownerId: doc.id,
      data: { ...(task as never), clientExperience: text },
      experienceList: Array.isArray(task.clientExperienceList) ? (task.clientExperienceList as never) : [],
      fallbackPhone: String(task.clientWhatsapp || task.clientPhone || '') || undefined,
    });
    return p.experiences || [];
  };

  if (rolesFrom(experience).length <= 1) {
    const url = (task.oldCvUrls as string[] | undefined)?.[0];
    if (!url) {
      noSource++;
      console.log(`  NO FILE to re-read  ${doc.id}  ${name} — needs the client asked`);
      continue;
    }
    try {
      const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
      const mime = (res.headers.get('content-type') || 'application/pdf').split(';')[0].trim();
      const buf = Buffer.from(await res.arrayBuffer());
      const parsed = await structureCVFromDocument({
        fileDataUrl: `data:${mime};base64,${buf.toString('base64')}`,
        language: 'en',
      });
      if (!looksLikeCvExtraction(parsed)) { failed++; console.log(`  file is not a CV  ${doc.id}  ${name}`); continue; }
      const fresh = structuredToCvData(parsed);
      // Judged by whether it PARSES into roles, not by whether it contains a
      // pipe — the same mistake the trigger above used to make.
      if (rolesFrom(fresh.clientExperience || '').length <= 1) {
        failed++;
        console.log(`  re-read still one role  ${doc.id}  ${name}`);
        continue;
      }
      experience = fresh.clientExperience || experience;
      reharvested++;
      if (APPLY) {
        // Only the field being repaired, plus the summary when it is missing —
        // never a wholesale overwrite of a moderator's task.
        const patch: Record<string, unknown> = { clientExperience: experience };
        if (!String(task.clientSummary || '').trim() && fresh.clientSummary) patch.clientSummary = fresh.clientSummary;
        await taskRef.update(patch);
      }
    } catch (e) {
      failed++;
      console.log(`  re-read failed  ${doc.id}  ${name}  ${(e instanceof Error ? e.message : String(e)).slice(0, 70)}`);
      continue;
    }
  }

  // ── A. Re-parse into real roles and patch the document ──────────────────
  const newRoles = rolesFrom(experience);
  if (newRoles.length <= 1) { failed++; console.log(`  still one entry  ${doc.id}  ${name}`); continue; }

  console.log(`  ${APPLY ? 'wrote' : 'would'}  ${doc.id}  ${name.padEnd(32)} 1 entry -> ${newRoles.length} roles, ${newRoles.reduce((n, r) => n + (r.responsibilities?.length || 0), 0)} bullets`);
  if (APPLY) {
    // The experiences ONLY. The summary written by the previous backfill, the
    // template, the theme and anything else stay exactly as they are.
    await doc.ref.update({
      'document.profile.experiences': newRoles,
      experienceBackfilledAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  }
  fixed++;
}

console.log(`\n${APPLY ? 'repaired' : 'would repair'}: ${fixed} | re-read from file: ${reharvested} | skipped (hand-edited): ${skippedEdited} | no source: ${noSource} | failed: ${failed}`);
process.exit(0);
