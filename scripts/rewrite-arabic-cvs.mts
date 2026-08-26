/**
 * Re-run the AI writer on English orders that were delivered in Arabic.
 *
 *   DOTENV_CONFIG_PATH=.env.production.local npx tsx scripts/rewrite-arabic-cvs.mts
 *   DOTENV_CONFIG_PATH=.env.production.local npx tsx scripts/rewrite-arabic-cvs.mts --apply
 *
 * Five live documents carry an English order and Arabic content. None of them
 * has `aiWrittenAt` — the writer never ran, and the writer is what produces
 * English. Running the real pipeline against one of them returned zero
 * violations and a clean English summary, so these are fixable rather than
 * stuck.
 *
 * Mirrors /api/cv/write and /api/cv/write/apply exactly — same structuring
 * call, same writer, same fabrication check, same assembler and pruning — so
 * the result is what the moderator's own button would produce.
 *
 * FOUR REFUSALS TO WRITE, because these are real client deliverables:
 *   1. anything a human has hand-edited is left alone
 *   2. any fabrication violation that is not bulletLoss aborts that document —
 *      the same rule the editor applies, not a looser one for a batch job
 *   3. the rewrite must actually be LESS Arabic than what is there now; a
 *      rewrite that fails to translate is not an improvement worth overwriting
 *      a delivered CV for
 *   4. the previous document is snapshotted to `previousDocument` first, so a
 *      bad outcome is one field-copy away from being undone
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

const { structureCvFromText } = await import('../src/ai/flows/cv-structure-from-text.ts');
const { writeCvContent } = await import('../src/ai/flows/cv-write-content.ts');
const { verifyNoFabrication } = await import('../src/lib/cv-v2/ai/verify-no-fabrication.ts');
const { assembleProfileFromWritten, detectLanguageMismatch } = await import('../src/lib/cv-harvest/written-to-profile.ts');
const { pruneEmptyBlocks } = await import('../src/lib/cv-harvest/prune-empty-blocks.ts');
const { DocumentSchema } = await import('../src/lib/cv-v2/schema/index.ts');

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

let fixed = 0, skippedEdited = 0, blocked = 0, failed = 0, noBetter = 0;

for (const doc of live) {
  const data = doc.data();
  if (String(data?.document?.language || '') !== 'en') continue;

  const before = detectLanguageMismatch(data?.document?.profile, 'en');
  if (!before) continue;

  const name = String(data?.clientName || '').slice(0, 28);
  console.log(`\n${name.padEnd(30)} ${before.arabicValues}/${before.totalValues} Arabic  ${doc.id}`);

  if (data?.lastEditedBy && data.lastEditedBy !== data.createdBy) {
    skippedEdited++;
    console.log('  EDITED BY HAND — skipping');
    continue;
  }

  const taskId = String(data?.taskId || '');
  const taskSnap = await db.collection('tasks').doc(taskId).get();
  if (!taskSnap.exists) { failed++; console.log('  no task'); continue; }
  const t = taskSnap.data() as Record<string, unknown>;

  const parts: string[] = [];
  const add = (label: string, v: unknown) => {
    const s = String(v ?? '').trim();
    if (s) parts.push(`${label}: ${s}`);
  };
  add('الاسم', t.clientName);
  add('المسمى الوظيفي', t.clientJobTitle);
  add('التعليم', t.clientEducation);
  add('الخبرة', t.clientExperience);
  add('المهارات', t.clientSkills);
  add('الإنجازات', t.achievements);
  add('الملخص الحالي في سيرته', t.clientSummary);
  const rawText = parts.join('\n');
  if (rawText.trim().length < 40) { failed++; console.log('  too little source data'); continue; }

  try {
    const structured = await structureCvFromText(
      { rawText, language: 'en', targetJobTitle: String(t.clientJobTitle || '') || undefined },
      { primaryBudgetMs: 90_000 },
    );
    if (!structured || structured.confidence === 0) { failed++; console.log('  structuring failed'); continue; }

    const roles = (structured.experiences || []).slice(0, 10).map((e: Record<string, unknown>, i: number) => ({
      id: `r${i}`,
      jobTitle: (e.jobTitle ?? null) as string | null,
      company: (e.company ?? null) as string | null,
      startDate: (e.startDate ?? null) as string | null,
      endDate: (e.endDate ?? null) as string | null,
      existing: ((e.responsibilities || []) as unknown[]).filter(Boolean).map(String).slice(0, 6),
    }));
    if (!roles.length) { failed++; console.log('  no roles to write about'); continue; }

    const written = await writeCvContent({
      fullName: structured.fullName || String(t.clientName || ''),
      jobTitle: structured.jobTitle || String(t.clientJobTitle || ''),
      industry: String(t.clientIndustry || '') || undefined,
      language: 'en',
      roles,
      existingSkills: (structured.skills || []).map(String).slice(0, 60),
      sourceText: rawText,
    }, { primaryBudgetMs: 120_000 });
    if (!written) { failed++; console.log('  writing failed'); continue; }

    const verdict = verifyNoFabrication({
      sourceText: rawText,
      knownEntities: roles.map((r) => r.company || '').filter(Boolean),
      knownRoleIds: roles.map((r) => r.id),
      rolesWithCompany: new Set(roles.filter((r) => !!r.company).map((r) => r.id)),
      knownRoles: roles.map((r) => ({ id: r.id, jobTitle: r.jobTitle, startDate: r.startDate, endDate: r.endDate })),
      knownBulletCounts: Object.fromEntries(roles.map((r) => [r.id, r.existing.length])),
      output: written,
    });
    const blocking = verdict.violations.filter((v) => v.kind !== 'bulletLoss');
    if (blocking.length) {
      blocked++;
      console.log(`  BLOCKED by ${blocking.length} violation(s): ${blocking.map((v) => v.kind).join(', ')}`);
      blocking.slice(0, 3).forEach((v) => console.log(`     [${v.kind}] ${v.token}`));
      continue;
    }

    const profile = assembleProfileFromWritten({
      ownerId: doc.id,
      language: 'en',
      fullName: String(t.clientName || ''),
      jobTitle: String(t.clientJobTitle || ''),
      written: written as never,
      structured: { roles, skills: structured.skills || [], education: structured.education || [] } as never,
      englishLevel: String(t.englishLevel || '') || undefined,
      contact: {
        email: String(t.clientEmail || ''),
        phone: String(t.clientPhone || t.clientWhatsapp || ''),
        location: String(t.clientCountry || ''),
        linkedin: String(t.clientLinkedIn || ''),
      },
    } as never);

    const after = detectLanguageMismatch(profile, 'en');
    const beforeRatio = before.arabicValues / before.totalValues;
    const afterRatio = after ? after.arabicValues / after.totalValues : 0;
    if (afterRatio >= beforeRatio) {
      noBetter++;
      console.log(`  NOT BETTER — ${Math.round(beforeRatio * 100)}% Arabic before, ${Math.round(afterRatio * 100)}% after. Left alone.`);
      continue;
    }

    const pruned = pruneEmptyBlocks({ ...data.document, profile }, profile);
    const nextDoc = DocumentSchema.safeParse({
      ...pruned.document,
      profile,
      profileId: profile.id,
      language: 'en',
      updatedAt: new Date().toISOString(),
    });
    if (!nextDoc.success) { failed++; console.log('  assembled document is invalid — not written'); continue; }

    console.log(`  ${APPLY ? 'REWROTE' : 'would rewrite'} — ${Math.round(beforeRatio * 100)}% Arabic -> ${Math.round(afterRatio * 100)}%`);
    console.log(`     summary: ${(written.summary?.en || '').slice(0, 80)}`);

    if (APPLY) {
      // The old CV goes into VERSION HISTORY, where the moderator can see and
      // restore it from the panel — not into a field only a script can reach.
      await doc.ref.collection('versions').doc(`v-rewrite-${Date.now().toString(36)}`).set({
        profile: data.document?.profile ?? null,
        document: data.document,
        label: `قبل إعادة الكتابة بالإنجليزي · ${new Date().toLocaleString('ar-EG')}`,
        source: 'manual',
        createdAt: new Date().toISOString(),
        savedBy: 'script:rewrite-arabic-cvs',
        savedByName: null,
      });
      await doc.ref.update({
        document: nextDoc.data,
        aiWrittenAt: admin.firestore.FieldValue.serverTimestamp(),
        aiWrittenBy: 'script:rewrite-arabic-cvs',
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
    fixed++;
  } catch (e) {
    failed++;
    console.log(`  error: ${(e instanceof Error ? e.message : String(e)).slice(0, 90)}`);
  }
}

console.log(
  `\n${APPLY ? 'rewrote' : 'would rewrite'}: ${fixed} | blocked by the checker: ${blocked} | not an improvement: ${noBetter} | hand-edited: ${skippedEdited} | failed: ${failed}`,
);
process.exit(0);
