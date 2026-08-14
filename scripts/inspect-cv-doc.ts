/**
 * Read back the LAST CV document the pipeline wrote, next to its source task.
 *
 *   npx tsx scripts/inspect-cv-doc.ts [taskDocId]
 *
 * Written after a client comparison found the generated CV had changed a job
 * title, invented an end date, dropped whole sections and lost every tool
 * keyword — none of which the fabrication checker flagged. The point here is to
 * see WHICH step lost what, by putting the task's stored input and the
 * document's stored output side by side.
 *
 * Read-only.
 */

import path from 'path';
import dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '.env.local') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

function line(s = '') { console.log(s); }
function head(s: string) { line(''); line(`── ${s} ${'─'.repeat(Math.max(0, 54 - s.length))}`); }

async function main() {
  const { getAdminDb } = await import('../src/lib/firebase-admin');
  const db = getAdminDb();

  const arg = process.argv[2];
  let docSnap;
  if (arg) {
    const q = await db.collection('cv_documents').where('taskId', '==', arg)
      .orderBy('updatedAt', 'desc').limit(1).get();
    if (q.empty) throw new Error(`no cv_document for task ${arg}`);
    docSnap = q.docs[0];
  } else {
    const q = await db.collection('cv_documents').orderBy('updatedAt', 'desc').limit(1).get();
    if (q.empty) throw new Error('no cv_documents at all');
    docSnap = q.docs[0];
  }

  const d = docSnap.data() as Record<string, any>;
  const taskSnap = await db.collection('tasks').doc(String(d.taskId)).get();
  const t = (taskSnap.data() || {}) as Record<string, any>;

  line('══════════════════════════════════════════════════════════');
  line(`cv_document ${docSnap.id}`);
  line(`task ${d.taskDisplayId || d.taskId}  —  ${d.clientName}`);
  line(`written by AI: ${d.aiWrittenAt ? 'YES' : 'no (created only)'}${d.aiWrittenByName ? ' by ' + d.aiWrittenByName : ''}`);
  line(`language: ${d.document?.language}   preset: ${d.document?.preset}`);
  line('══════════════════════════════════════════════════════════');

  const p = d.document?.profile || {};

  head('WHAT THE TASK HELD (the input)');
  for (const k of ['clientName', 'clientJobTitle', 'clientCountry', 'clientLinkedIn',
    'clientEmail', 'clientPhone', 'clientEducation', 'englishLevel']) {
    const v = String(t[k] ?? '').replace(/\s+/g, ' ').trim();
    if (v) line(`  ${k.padEnd(18)} ${v.slice(0, 88)}`);
  }
  const exp = String(t.clientExperience ?? '').trim();
  if (exp) { line(`  clientExperience:`); exp.split('\n').slice(0, 12).forEach(l => line(`      ${l.trim().slice(0, 84)}`)); }
  const sk = String(t.clientSkills ?? '').trim();
  if (sk) { line(`  clientSkills:`); line(`      ${sk.replace(/\s+/g, ' ').slice(0, 300)}`); }

  head('WHAT THE DOCUMENT HOLDS (the output)');
  line(`  fullName   en="${p.fullName?.en ?? ''}"  ar="${p.fullName?.ar ?? ''}"`);
  line(`  jobTitle   en="${p.jobTitle?.en ?? ''}"  ar="${p.jobTitle?.ar ?? ''}"`);
  line(`  location   en="${p.contact?.location?.en ?? ''}"  ar="${p.contact?.location?.ar ?? ''}"`);
  line(`  linkedin   "${p.contact?.linkedin ?? ''}"`);
  line(`  email      "${p.contact?.email ?? ''}"`);
  line(`  phone      "${p.contact?.phone ?? ''}"`);
  line(`  summary.en ${String(p.summary?.en ?? '').slice(0, 150)}`);

  head(`EXPERIENCES (${(p.experiences || []).length})`);
  for (const e of p.experiences || []) {
    line(`  • ${e.jobTitle?.en || '—'}  |  ${e.company?.en || '∅'}`);
    line(`      ${e.startDate || '?'} → ${e.endDate || '?'}   current=${e.isCurrent}`);
    for (const r of e.responsibilities || []) line(`      - ${String(r.en || r.ar).slice(0, 92)}`);
  }

  head(`SECTIONS PRESENT`);
  for (const k of ['education', 'skills', 'languages', 'certifications', 'courses',
    'projects', 'awards', 'volunteer', 'publications']) {
    const n = Array.isArray(p[k]) ? p[k].length : 0;
    line(`  ${n > 0 ? '✅' : '⬜'} ${k.padEnd(16)} ${n}`);
  }
  line('');
  line(`  education : ${(p.education || []).map((e: any) => `${e.degree?.en || ''} @ ${e.institution?.en || ''} (${e.endDate || ''})`).join(' | ')}`);
  line(`  skills    : ${(p.skills || []).map((s: any) => s.name?.en || s.name?.ar).join(' · ').slice(0, 400)}`);
  line(`  languages : ${(p.languages || []).map((l: any) => `${l.name?.en}:${l.proficiency?.en}`).join(' | ')}`);

  head('BLOCKS THE TEMPLATE WILL DRAW');
  line(`  ${(d.document?.blocks || []).map((b: any) => b.type).join(', ')}`);

  // The specific failure the client reported: source keywords that vanished.
  head('KEYWORD SURVIVAL (source → output)');
  const sourceText = [t.clientExperience, t.clientSkills, t.clientEducation, t.notes]
    .filter(Boolean).join(' ');
  const outText = JSON.stringify(p);
  const caps = [...new Set((sourceText.match(/\b[A-Z][A-Za-z0-9.\-]{1,}\b/g) || []))]
    .filter(w => w.length > 2 && !/^(The|And|For|With|From|This|That)$/i.test(w));
  const lost = caps.filter(w => !outText.includes(w));
  line(`  capitalised tokens in source : ${caps.length}`);
  line(`  ${lost.length === 0 ? '✅ all survived' : '❌ LOST: ' + lost.join(', ')}`);

  head('ARABIC LEAKING INTO AN ENGLISH DOCUMENT');
  if (d.document?.language === 'en') {
    const hits: string[] = [];
    const walk = (o: any, at: string) => {
      if (o == null) return;
      if (typeof o === 'string') { if (/[؀-ۿ]/.test(o) && at.endsWith('.en')) hits.push(`${at} = "${o.slice(0, 50)}"`); return; }
      if (Array.isArray(o)) return o.forEach((x, i) => walk(x, `${at}[${i}]`));
      if (typeof o === 'object') return Object.entries(o).forEach(([k, v]) => walk(v, `${at}.${k}`));
    };
    walk(p, 'profile');
    line(hits.length === 0 ? '  ✅ no Arabic on any .en field' : `  ❌ ${hits.length} Arabic values on .en fields:`);
    hits.slice(0, 15).forEach(h => line(`      ${h}`));
  } else {
    line(`  (document language is "${d.document?.language}" — check skipped)`);
  }
}

main().then(() => process.exit(0)).catch(e => { console.error(e.message || e); process.exit(1); });
