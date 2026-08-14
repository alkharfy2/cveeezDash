/**
 * P2 acceptance test: structure → write → verify, on real production data.
 *
 *   npx tsx scripts/cv-write-dryrun.ts <taskDocId>
 *
 * Costs TWO Gemini calls. Writes nothing.
 *
 * The bar: a professional bilingual summary, 2-4 achievement bullets per role
 * that do NOT start with a banned phrase, categorised skills, questions for the
 * client where the data is thin — and every number in the output traceable to
 * the source, proven by the verifier rather than by reading.
 */

import path from 'path';
import dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '.env.local') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

async function main() {
  const { getAdminDb } = await import('../src/lib/firebase-admin');
  const { structureCvFromText } = await import('../src/ai/flows/cv-structure-from-text');
  const { writeCvContent } = await import('../src/ai/flows/cv-write-content');
  const { verifyNoFabrication } = await import('../src/lib/cv-v2/ai/verify-no-fabrication');
  const { flattenTranscript } = await import('../src/lib/cv-harvest/sources');
  const { resolveConversation } = await import('../src/lib/cv-harvest/resolve-conversation');

  const taskDocId = process.argv[2];
  if (!taskDocId) { console.error('usage: npx tsx scripts/cv-write-dryrun.ts <taskDocId>'); process.exit(1); }

  const db = getAdminDb();
  const snap = await db.collection('tasks').doc(taskDocId).get();
  if (!snap.exists) throw new Error(`task ${taskDocId} not found`);
  const t = snap.data() as Record<string, unknown>;

  const parts: string[] = [];
  const add = (l: string, v: unknown) => { const s = typeof v === 'string' ? v.trim() : ''; if (s) parts.push(`${l}: ${s}`); };
  for (const [l, k] of [['الاسم','clientName'],['المسمى الوظيفي','clientJobTitle'],['المجال','clientIndustry'],
    ['الإيميل','clientEmail'],['التليفون','clientPhone'],['الدولة','clientCountry'],['لينكدإن','clientLinkedIn'],
    ['التعليم','clientEducation'],['الخبرة','clientExperience'],['المهارات','clientSkills'],
    ['مستوى الإنجليزي','englishLevel'],['الإنجازات','achievements'],['ملاحظات','notes']] as const) add(l, t[k]);

  const convId = String(t.conversationId || '').trim();
  if (convId) {
    const r = await resolveConversation(db, convId);
    if (r) {
      const msgs = await db.collection(r.messagesCollection).where('conversationId','==',convId)
        .orderBy('timestamp','desc').limit(200).get();
      const tr = flattenTranscript(msgs.docs.reverse().map(d => ({ id: d.id, ...d.data() })));
      if (tr) parts.push(`\n--- المحادثة ---\n${tr}`);
    }
  }
  const rawText = parts.join('\n').slice(-30_000);
  console.log(`TASK ${t.taskId} — ${t.clientName}\nsource: ${rawText.length} chars\n`);

  console.log('1/2 structuring…');
  const structured = await structureCvFromText({ rawText, language: 'en', targetJobTitle: String(t.clientJobTitle || '') || undefined });
  if (!structured) { console.log('❌ structuring failed'); process.exit(1); }
  const roles = (structured.experiences || []).slice(0, 10).map((e, i) => ({
    id: `r${i}`, jobTitle: e.jobTitle ?? null, company: e.company ?? null,
    startDate: e.startDate ?? null, endDate: e.endDate ?? null,
    existing: (e.responsibilities || []).filter(Boolean).map(String).slice(0, 6),
  }));
  console.log(`   → ${roles.length} roles, confidence ${structured.confidence}\n`);

  console.log('2/2 writing…');
  const w = await writeCvContent({
    fullName: structured.fullName || String(t.clientName || ''),
    jobTitle: structured.jobTitle || String(t.clientJobTitle || ''),
    industry: String(t.clientIndustry || '') || undefined,
    language: 'en', roles,
    existingSkills: (structured.skills || []).map(String).slice(0, 60),
    sourceText: rawText,
  });
  if (!w) { console.log('❌ writing failed'); process.exit(1); }
  console.log('   done\n');

  console.log('══ SUMMARY ══════════════════════════════════════════');
  console.log('EN: ' + w.summary.en);
  console.log('AR: ' + w.summary.ar);
  console.log('');

  console.log('══ ROLES ════════════════════════════════════════════');
  for (const r of w.roles) {
    const src = roles.find(x => x.id === r.id);
    console.log(`\n▸ ${r.jobTitle.en || '—'}  /  ${r.jobTitle.ar || '—'}`);
    console.log(`  ${r.company.en || '∅'}   (${src?.startDate ?? '?'} → ${src?.endDate ?? '?'})`);
    for (const b of r.bullets) {
      console.log(`   • ${b.en}`);
      console.log(`     ${b.ar}`);
    }
  }
  console.log('');

  console.log('══ SKILLS ═══════════════════════════════════════════');
  for (const s of w.skills) console.log(`  ${s.en}  |  ${s.ar}   ← ${s.reason}`);
  console.log('');

  console.log('══ QUESTIONS FOR THE CLIENT ═════════════════════════');
  if (!w.needsInput.length) console.log('  (none)');
  for (const q of w.needsInput) console.log(`  [${q.field}] ${q.question}`);
  console.log('');

  const v = verifyNoFabrication({
    sourceText: rawText,
    knownEntities: roles.map(r => r.company || '').filter(Boolean),
    knownRoleIds: roles.map(r => r.id),
    rolesWithCompany: new Set(roles.filter(r => !!r.company).map(r => r.id)),
    output: w,
  });
  console.log('══ FABRICATION CHECK ════════════════════════════════');
  if (!v.violations.length) console.log('  ✅ every number and every employer traces back to the source');
  for (const x of v.violations) console.log(`  ❌ [${x.kind}] ${x.path} → «${x.token}»`);
  console.log('');

  // The owner's own banned-phrase rule, asserted rather than eyeballed.
  const BANNED = ['responsible for','assisted with','helped with','worked on','tasks included','duties involved','in charge of',
    'مسؤول عن','ساعدت في','ساهمت في','عملت على'];
  const allBullets = w.roles.flatMap(r => r.bullets.flatMap(b => [b.en, b.ar]));
  const hits = allBullets.filter(b => BANNED.some(p => (b || '').toLowerCase().includes(p)));
  console.log('══ CHECKS ═══════════════════════════════════════════');
  console.log(`  ${hits.length === 0 ? '✅' : '❌'} no banned phrases (${allBullets.length} bullets checked)`);
  hits.forEach(h => console.log(`      ❌ ${h}`));
  const emptyAr = allBullets.filter((b, i) => i % 2 === 1 && !b?.trim()).length;
  console.log(`  ${emptyAr === 0 ? '✅' : '⚠️ '} every bullet has both languages`);
  const perRole = w.roles.map(r => r.bullets.length);
  console.log(`  ${perRole.every(n => n >= 2) ? '✅' : '⚠️ '} bullets per role: ${perRole.join(', ')}`);
  console.log('\n(NOTHING WRITTEN — dry run)');
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
