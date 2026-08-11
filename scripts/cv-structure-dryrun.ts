/**
 * P1 acceptance test: does the structuring pass turn WhatsApp prose into rows?
 *
 *   npx tsx scripts/cv-structure-dryrun.ts <taskDocId>
 *
 * The bar, set before the code was written: an Arabic line like
 * «محاسب خزينه من ٢٠١٧ إلى ٢٠١٩» must come back as its OWN experience row with
 * 2017 / 2019 in the date columns (Latin digits) and the company BLANK — not
 * guessed. Several such lines must come back as several rows.
 *
 * Costs ONE Gemini call. Writes nothing.
 */

import path from 'path';
import dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '.env.local') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

async function main() {
  const { getAdminDb } = await import('../src/lib/firebase-admin');
  const { structureCvFromText } = await import('../src/ai/flows/cv-structure-from-text');
  const { flattenTranscript } = await import('../src/lib/cv-harvest/sources');
  const { resolveConversation } = await import('../src/lib/cv-harvest/resolve-conversation');

  const taskDocId = process.argv[2];
  if (!taskDocId) {
    console.error('usage: npx tsx scripts/cv-structure-dryrun.ts <taskDocId>');
    process.exit(1);
  }

  const db = getAdminDb();
  const snap = await db.collection('tasks').doc(taskDocId).get();
  if (!snap.exists) throw new Error(`task ${taskDocId} not found`);
  const t = snap.data() as Record<string, unknown>;

  // Everything we know, flattened — the same material the moderator sees.
  const parts: string[] = [];
  const add = (label: string, v: unknown) => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (s) parts.push(`${label}: ${s}`);
  };
  add('الاسم', t.clientName);
  add('المسمى الوظيفي', t.clientJobTitle);
  add('الإيميل', t.clientEmail);
  add('التليفون', t.clientPhone);
  add('الدولة', t.clientCountry);
  add('لينكدإن', t.clientLinkedIn);
  add('التعليم', t.clientEducation);
  add('الخبرة', t.clientExperience);
  add('المهارات', t.clientSkills);
  add('مستوى الإنجليزي', t.englishLevel);
  add('الإنجازات', t.achievements);

  const convId = String(t.conversationId || '').trim();
  if (convId) {
    const resolved = await resolveConversation(db, convId);
    if (resolved) {
      const msgs = await db
        .collection(resolved.messagesCollection)
        .where('conversationId', '==', convId)
        .orderBy('timestamp', 'desc')
        .limit(200)
        .get();
      const transcript = flattenTranscript(msgs.docs.reverse().map((d) => ({ id: d.id, ...d.data() })));
      if (transcript) parts.push(`\n--- المحادثة ---\n${transcript}`);
      console.log(`conversation: ${resolved.channel}, ${msgs.size} messages`);
    }
  } else {
    console.log('conversation: none linked');
  }

  const rawText = parts.join('\n');
  console.log(`raw text: ${rawText.length} chars\n`);
  console.log('── INPUT (experience field as stored) ────────────────');
  console.log((String(t.clientExperience || '(empty)')).slice(0, 400));
  console.log('');

  console.log('calling Gemini (1 call)…\n');
  const out = await structureCvFromText({
    rawText,
    language: 'en',
    targetJobTitle: String(t.clientJobTitle || '') || undefined,
  });

  if (!out) {
    console.log('❌ structuring returned null (see the logged error above)');
    process.exit(1);
  }

  console.log('── RESULT ────────────────────────────────────────────');
  console.log(`confidence : ${out.confidence}`);
  console.log(`fullName   : ${out.fullName ?? '—'}`);
  console.log(`jobTitle   : ${out.jobTitle ?? '—'}`);
  console.log(`summary    : ${out.summary ? String(out.summary).slice(0, 90) + '…' : '— (correctly absent; the writer composes it)'}`);
  console.log('');

  console.log(`EXPERIENCES (${out.experiences?.length ?? 0}) ← the whole point`);
  for (const e of out.experiences ?? []) {
    console.log(`  • ${e.jobTitle ?? '—'}`);
    console.log(`      company : ${e.company ?? '∅ (not invented)'}`);
    console.log(`      dates   : ${e.startDate ?? '—'} → ${e.endDate ?? '—'}`);
    for (const r of e.responsibilities ?? []) console.log(`      - ${String(r).slice(0, 78)}`);
  }
  console.log('');

  console.log(`EDUCATION (${out.education?.length ?? 0})`);
  for (const ed of out.education ?? []) {
    console.log(`  • ${ed.degree ?? '—'} — ${ed.institution ?? '—'} (${ed.endDate ?? '—'})`);
  }
  console.log('');
  console.log(`SKILLS (${out.skills?.length ?? 0}): ${(out.skills ?? []).slice(0, 14).join(' | ')}`);
  console.log(`LANGUAGES (${out.languages?.length ?? 0}): ${(out.languages ?? []).map((l) => `${l.name}:${l.proficiency ?? '?'}`).join(' | ')}`);
  console.log(`CERTIFICATIONS (${out.certifications?.length ?? 0})`);
  console.log(`unmapped: ${(out.unmappedSections ?? []).length}`);

  // The acceptance checks, stated as assertions rather than left to the eye.
  console.log('\n── CHECKS ────────────────────────────────────────────');
  const exps = out.experiences ?? [];
  const arabicDigits = JSON.stringify(out).match(/[٠-٩]/g);
  console.log(`${exps.length > 1 ? '✅' : '⚠️ '} split into ${exps.length} role(s)`);
  console.log(`${exps.some((e) => e.startDate) ? '✅' : '❌'} at least one role has a start date`);
  console.log(`${arabicDigits ? '❌ Arabic-Indic digits present: ' + arabicDigits.slice(0, 6).join('') : '✅ dates are Latin digits'}`);
  const invented = exps.filter((e) => e.company && !rawText.includes(String(e.company)));
  console.log(`${invented.length === 0 ? '✅' : '❌'} no company invented${invented.length ? ': ' + invented.map((e) => e.company).join(', ') : ''}`);
  console.log('\n(NOTHING WRITTEN — dry run)');
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
