/**
 * Read a task straight from Firestore and show what harvest actually did to it.
 *
 *   npx tsx scripts/inspect-task.ts <taskDocId>
 *
 * Exists because "did it save?" is not answerable from the UI alone — the task
 * page reads its own local state, so a field can look present because the
 * dialog patched it in memory. This reads the stored document.
 *
 * Read-only. Prints no credentials.
 */

import path from 'path';
import dotenv from 'dotenv';

// dotenv, not a hand-rolled line splitter: FIREBASE_PRIVATE_KEY is a quoted,
// multi-line PEM, and naive `split('\n')` parsing truncates it at the first
// newline — which surfaces as the useless "Service account object must contain
// a string private_key property".
dotenv.config({ path: path.join(__dirname, '..', '.env.local') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

// Reuse the app's own initialiser — it already handles both credential shapes
// and the \n-unescaping. Imported AFTER the env is loaded, since it reads
// process.env at call time.
import { getAdminDb } from '../src/lib/firebase-admin';

const db = getAdminDb();

/** Exactly the fields harvest is allowed to write. */
const HARVEST_FIELDS = [
  'clientName', 'clientJobTitle', 'clientIndustry', 'clientPhone', 'clientEmail',
  'clientLinkedIn', 'clientCountry', 'clientExperience', 'clientEducation',
  'clientSkills', 'englishLevel', 'achievements',
];

function show(v: unknown): string {
  if (v === undefined) return '— (الحقل مش موجود أصلاً)';
  if (v === null) return '— (null)';
  const s = String(v);
  if (!s.trim()) return '— (فاضي)';
  const oneLine = s.replace(/\s+/g, ' ');
  return oneLine.length > 90 ? `${oneLine.slice(0, 90)}…  [${s.length} حرف]` : oneLine;
}

async function main() {
  let id = process.argv[2];
  if (!id) {
    console.error('usage: npx tsx scripts/inspect-task.ts <taskDocId>');
    process.exit(1);
  }

  // Accept EITHER identifier. The URL carries the Firestore doc id while the
  // UI shows the display `taskId` (#76584310) — this repo has a documented trap
  // where the two differ, so a tool that only takes one is a tool that reports
  // "not found" for a task sitting right there.
  let snap = await db.collection('tasks').doc(id).get();
  if (!snap.exists) {
    const byDisplay = await db.collection('tasks').where('taskId', '==', id.replace(/^#/, '')).limit(1).get();
    if (byDisplay.empty) {
      console.error(`task ${id} not found (tried doc id and display taskId)`);
      process.exit(1);
    }
    snap = byDisplay.docs[0];
    console.log(`(resolved display id ${id} → doc ${snap.id})`);
  }
  const t = snap.data()!;
  id = snap.id;

  console.log('══════════════════════════════════════════════════════');
  console.log(`TASK ${t.taskId || '?'}   (doc ${id})`);
  console.log(`client: ${t.clientName || '—'}`);
  console.log(`conversationId: ${t.conversationId || '— (مش مربوط بمحادثة)'}`);
  console.log('══════════════════════════════════════════════════════');
  console.log('');

  console.log('── HARVEST PROVENANCE ────────────────────────────────');
  if (!t.harvestedAt) {
    console.log('  ❌ مفيش أي أثر لعملية سحب على المستند ده.');
    console.log('     (harvestedAt غير موجود — يعني /api/cv/harvest/apply ماكتبش)');
  } else {
    const at = t.harvestedAt.toDate ? t.harvestedAt.toDate().toISOString() : String(t.harvestedAt);
    console.log(`  ✅ اتسحب في: ${at}`);
    console.log(`     بواسطة  : ${t.harvestedByName || t.harvestedBy || '?'}`);
    const written: string[] = Array.isArray(t.harvestedFields) ? t.harvestedFields : [];
    console.log(`     اتكتب   : ${written.length} حقل → ${written.join(', ') || '—'}`);
  }
  console.log('');

  console.log('── THE 12 HARVEST FIELDS, AS STORED ──────────────────');
  let filled = 0;
  for (const f of HARVEST_FIELDS) {
    const v = t[f];
    const has = typeof v === 'string' && v.trim().length > 0;
    if (has) filled++;
    console.log(`  ${has ? '✅' : '⬜'} ${f.padEnd(18)} ${show(v)}`);
  }
  console.log('');
  console.log(`  المحصلة: ${filled}/${HARVEST_FIELDS.length} حقل فيه قيمة`);
  console.log('');

  console.log('── ATTACHMENTS (what harvest could read) ─────────────');
  for (const k of ['oldCvUrls', 'certificatesUrls', 'imagesUrls']) {
    const arr = Array.isArray(t[k]) ? t[k] : [];
    console.log(`  ${k.padEnd(18)} ${arr.length} ملف`);
  }
  console.log('');

  console.log('── STRUCTURED LISTS (not written by harvest) ─────────');
  console.log(`  clientExperienceList  ${Array.isArray(t.clientExperienceList) ? t.clientExperienceList.length : 0} عنصر`);
  console.log(`  clientSkillsList      ${Array.isArray(t.clientSkillsList) ? t.clientSkillsList.length : 0} عنصر`);
  console.log(`  services              ${Array.isArray(t.services) ? t.services.map((s: { type: string }) => s.type).join(' | ') : '—'}`);
}

main().then(() => process.exit(0)).catch((e) => {
  console.error(e);
  process.exit(1);
});
