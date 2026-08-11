/**
 * Phase 2 end-to-end, offline: a real task → Profile → Document → ATS → PNG.
 *
 *   npx tsx scripts/cv-create-dryrun.ts <taskDocId> [presetId]
 *
 * Renders an image so the CV can be LOOKED at. Every real bug in this project
 * so far needed either a real run or a look at the output; a passing typecheck
 * has never once caught one.
 *
 * READ-ONLY — builds the document in memory, writes nothing to Firestore.
 */

import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '.env.local') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

// Dynamic, after dotenv — see the note in harvest-dryrun.ts.
async function main() {
  const { getAdminDb } = await import('../src/lib/firebase-admin');
  const { buildProfileFromHarvest } = await import('../src/lib/cv-harvest/to-profile');
  const { DocumentSchema } = await import('../src/lib/cv-v2/schema');
  const { PRESETS } = await import('../src/lib/cv-v2/presets');
  const { computeAtsScore } = await import('../src/lib/cv-v2/ats-score');
  const { buildCvHtml } = await import('../src/lib/cv-v2/render/build-cv-html');
  const { launchCvBrowser } = await import('../src/lib/cv-v2/render/launch-browser');

  const taskDocId = process.argv[2];
  const presetId = process.argv[3] || 'classic-professional';
  if (!taskDocId) {
    console.error('usage: npx tsx scripts/cv-create-dryrun.ts <taskDocId> [presetId]');
    process.exit(1);
  }

  const db = getAdminDb();
  const snap = await db.collection('tasks').doc(taskDocId).get();
  if (!snap.exists) throw new Error(`task ${taskDocId} not found`);
  const task = snap.data() as Record<string, unknown>;

  console.log(`TASK ${task.taskId} — ${task.clientName}\n`);

  const profile = buildProfileFromHarvest({
    ownerId: 'dryrun',
    data: {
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
    },
    experienceList: Array.isArray(task.clientExperienceList) ? (task.clientExperienceList as never) : [],
    fallbackPhone: String(task.clientWhatsapp || task.clientPhone || '') || undefined,
  });

  console.log('── PROFILE ───────────────────────────────────────────');
  console.log(`  fullName    ar="${profile.fullName?.ar || ''}"  en="${profile.fullName?.en || ''}"`);
  console.log(`  jobTitle    ar="${profile.jobTitle?.ar || ''}"  en="${profile.jobTitle?.en || ''}"`);
  console.log(`  contact     ${profile.contact?.email || '—'} | ${profile.contact?.phone || '—'}`);
  console.log(`  experiences ${profile.experiences?.length ?? 0}`);
  console.log(`  education   ${profile.education?.length ?? 0}`);
  console.log(`  skills      ${profile.skills?.length ?? 0}`);
  console.log(`  languages   ${profile.languages?.length ?? 0}`);
  const unmapped = (profile as unknown as { unmappedSections?: unknown[] }).unmappedSections;
  console.log(`  unmapped    ${Array.isArray(unmapped) ? unmapped.length : 0} (kept verbatim, not guessed)\n`);

  const preset = PRESETS[presetId as keyof typeof PRESETS];
  if (!preset) throw new Error(`unknown preset ${presetId}`);
  const now = new Date(0).toISOString();
  const document = DocumentSchema.parse({
    ...preset,
    id: 'dryrun', userId: 'dryrun', profileId: profile.id, type: 'cv',
    title: `${task.clientName} — ${presetId}`, language: 'ar', preset: presetId,
    profile, isPublic: false, createdAt: now, updatedAt: now,
  });
  console.log(`── DOCUMENT ──────────────────────────────────────────`);
  console.log(`  preset ${presetId}   blocks ${document.blocks.length}   layout ${document.layout}\n`);

  const ats = computeAtsScore(profile, document);
  console.log('── ATS ───────────────────────────────────────────────');
  console.log(`  total ${ats.total}/100  (${ats.tier})`);
  for (const f of ats.fixes.slice(0, 6)) console.log(`  +${String(f.points).padStart(2)}  ${f.labelAr}`);
  console.log('');

  const outDir = path.join(__dirname, '..', '.cv-gate-out');
  fs.mkdirSync(outDir, { recursive: true });
  const html = await buildCvHtml({ profile, document, language: 'ar', watermark: false, origin: '' });

  const browser = await launchCvBrowser();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 794, height: 1123, deviceScaleFactor: 2 });
    await page.setContent(html, { waitUntil: 'load', timeout: 30_000 });
    await page.evaluate('document.fonts.ready.then(() => true)');
    const png = await page.screenshot({ fullPage: true, type: 'png' });
    fs.writeFileSync(path.join(outDir, 'cv-task.png'), png);
    console.log(`png → .cv-gate-out/cv-task.png (${(png.length / 1024).toFixed(0)} KB)`);
  } finally {
    await browser.close().catch(() => {});
  }
  console.log('\n(NOTHING WRITTEN — dry run)');
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
