/**
 * Run the harvest pipeline for real, outside the HTTP route.
 *
 *   npx tsx scripts/harvest-dryrun.ts            # list good candidate tasks
 *   npx tsx scripts/harvest-dryrun.ts <docId>    # harvest that task, write nothing
 *
 * Exercises the parts a click cannot prove on demand: cross-channel
 * conversation resolution, the 200-message read, fetching attachments from R2,
 * the Gemini file importer, the transcript extractor, and the candidate merge.
 * Makes REAL Gemini calls — bounded to 4 files plus one transcript, same as the
 * route.
 *
 * READ-ONLY. It never writes to Firestore; the apply step is a separate route.
 */

import path from 'path';
import dotenv from 'dotenv';
import type { HarvestNotice } from '../src/lib/cv-harvest/types';

dotenv.config({ path: path.join(__dirname, '..', '.env.local') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

/**
 * ⚠️ Everything below is imported DYNAMICALLY, after dotenv has run.
 *
 * Static imports are hoisted — every one of them executes before the first
 * statement of this file, so `dotenv.config()` at the top would still run too
 * late for any module that reads `process.env` at LOAD time. `src/ai/genkit.ts`
 * does exactly that, which is why the first run of this script printed
 * "GEMINI_API_KEY is not set" while the key sat in .env.local. The Firestore
 * helper happened to work only because it reads env at call time.
 *
 * The type-only import above is erased at compile time and is safe.
 */
/**
 * Stage 1 only. firebase-admin reads process.env at CALL time, so it is safe to
 * load before the R2 host has been discovered — everything else is not.
 */
async function loadDb() {
  const { getAdminDb } = await import('../src/lib/firebase-admin');
  return getAdminDb();
}

/**
 * Stage 2, loaded only AFTER NEXT_PUBLIC_R2_PUBLIC_URL is set.
 *
 * `src/lib/r2.ts` freezes the value into a module constant at load time
 * (`export const R2_PUBLIC_URL = process.env...`), so importing it one line too
 * early bakes in an empty string — and then the SSRF lock rejects every
 * attachment and the run "proves" that files cannot be read.
 */
async function load() {
  const [resolve, sources, transcript, merge, r2] = await Promise.all([
    import('../src/lib/cv-harvest/resolve-conversation'),
    import('../src/lib/cv-harvest/sources'),
    import('../src/lib/cv-harvest/transcript'),
    import('../src/lib/cv-harvest/merge'),
    import('../src/lib/r2'),
  ]);
  return { ...resolve, ...sources, ...transcript, ...merge, R2_PUBLIC_URL: r2.R2_PUBLIC_URL };
}

/**
 * The R2 public host is not in .env.local (only the server needs it in prod),
 * and without it the SSRF lock rejects every attachment — so a local dry run
 * would report "untrusted URL" for perfectly good files and prove nothing.
 *
 * Derive it from a real stored URL. This is a public bucket hostname, not a
 * secret; it is literally in every attachment link in the database.
 */
async function ensureR2PublicUrl(db: FirebaseFirestore.Firestore): Promise<string | null> {
  if (process.env.NEXT_PUBLIC_R2_PUBLIC_URL) return process.env.NEXT_PUBLIC_R2_PUBLIC_URL;
  const snap = await db.collection('tasks').orderBy('createdAt', 'desc').limit(60).get();
  for (const d of snap.docs) {
    for (const k of ['oldCvUrls', 'certificatesUrls', 'imagesUrls']) {
      const arr = d.data()[k];
      if (!Array.isArray(arr)) continue;
      for (const u of arr) {
        if (typeof u !== 'string' || !u.startsWith('https://')) continue;
        const marker = '/tasks/';
        const i = u.indexOf(marker);
        const base = i > 0 ? u.slice(0, i) : new URL(u).origin;
        process.env.NEXT_PUBLIC_R2_PUBLIC_URL = base;
        return base;
      }
    }
  }
  return null;
}

/** Tasks worth testing against: they actually have somewhere to look. */
async function listCandidates(db: FirebaseFirestore.Firestore) {
  const snap = await db.collection('tasks').orderBy('createdAt', 'desc').limit(120).get();
  const rows: { id: string; taskId: string; name: string; conv: string; files: number }[] = [];
  for (const d of snap.docs) {
    const t = d.data();
    const files =
      (Array.isArray(t.oldCvUrls) ? t.oldCvUrls.length : 0) +
      (Array.isArray(t.certificatesUrls) ? t.certificatesUrls.length : 0) +
      (Array.isArray(t.imagesUrls) ? t.imagesUrls.length : 0);
    if (!t.conversationId && files === 0) continue;
    rows.push({
      id: d.id,
      taskId: String(t.taskId || ''),
      name: String(t.clientName || '—').slice(0, 28),
      conv: String(t.conversationId || '—'),
      files,
    });
  }
  console.log(`scanned 120 recent tasks — ${rows.length} have a conversation and/or attachments\n`);
  console.log('doc id                        taskId          files  conversationId        client');
  console.log('─'.repeat(104));
  for (const r of rows.slice(0, 25)) {
    console.log(
      `${r.id.padEnd(28)}  ${r.taskId.padEnd(14)}  ${String(r.files).padStart(5)}  ${r.conv.padEnd(20).slice(0, 20)}  ${r.name}`,
    );
  }
}

async function harvest(
  taskDocId: string,
  db: FirebaseFirestore.Firestore,
  m: Awaited<ReturnType<typeof load>>,
) {
  const { resolveConversation, conversationPhone, fromFunnelVars, fromTask, fromFiles,
    flattenTranscript, mediaFromMessages, fromTranscript, combine, buildReport } = m;
  const snap = await db.collection('tasks').doc(taskDocId).get();
  if (!snap.exists) throw new Error(`task ${taskDocId} not found`);
  const task = snap.data() as Record<string, unknown>;
  const notices: HarvestNotice[] = [];

  console.log('══════════════════════════════════════════════════════');
  console.log(`TASK ${task.taskId}  —  ${task.clientName}`);
  console.log('══════════════════════════════════════════════════════\n');

  const conversationId = String(task.conversationId || '').trim();
  let conv: Record<string, unknown> | null = null;
  let messages: Record<string, unknown>[] = [];

  if (conversationId) {
    const resolved = await resolveConversation(db, conversationId);
    if (!resolved) {
      console.log(`❌ conversation ${conversationId} not found in ANY inbox`);
    } else {
      conv = resolved.data;
      console.log(`✅ conversation resolved → channel=${resolved.channel} (${resolved.messagesCollection})`);
      console.log(`   identity phone: ${conversationPhone(resolved, conversationId) ?? 'UNVERIFIABLE (psid channel)'}`);
      const msgs = await db
        .collection(resolved.messagesCollection)
        .where('conversationId', '==', conversationId)
        .orderBy('timestamp', 'desc')
        .limit(200)
        .get();
      messages = msgs.docs.reverse().map((d) => ({ id: d.id, ...d.data() }));
      console.log(`   messages read : ${messages.length}`);
    }
  } else {
    console.log('⚠️  task has no linked conversation');
  }

  const taskFiles: { url: string; label: string }[] = [];
  for (const [key, folder] of [['oldCvUrls', 'old_cv'], ['certificatesUrls', 'certificates'], ['imagesUrls', 'images']] as const) {
    const arr = task[key];
    if (!Array.isArray(arr)) continue;
    for (const u of arr) {
      if (typeof u === 'string' && u) taskFiles.push({ url: u, label: `${folder}/${u.split('/').pop()}` });
    }
  }
  const chatFiles = mediaFromMessages(messages, notices);
  console.log(`   task files    : ${taskFiles.length}`);
  console.log(`   chat media    : ${chatFiles.length}\n`);

  const transcript = flattenTranscript(messages);
  console.log(`transcript: ${transcript.length} chars`);
  if (transcript) console.log(`  first line: ${transcript.split('\n')[0]?.slice(0, 90)}\n`);

  console.log('running sources (real Gemini calls)…\n');
  const t0 = Date.now();
  const [fileResult, transcriptCandidates] = await Promise.all([
    fromFiles([...taskFiles, ...chatFiles], 4, notices, Date.now() + 90_000),
    fromTranscript(transcript, notices),
  ]);
  console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s — files read: ${fileResult.read}\n`);

  const candidates = combine(fromFunnelVars(conv), fromTask(task), fileResult.candidates, transcriptCandidates);
  const report = buildReport(candidates, notices, {
    messagesRead: messages.length,
    filesRead: fileResult.read,
    filesSkipped: fileResult.skipped,
    fromCache: false,
  });

  console.log('── CANDIDATES BY FIELD ───────────────────────────────');
  const fields = Object.keys(report.candidates);
  if (!fields.length) console.log('  (nothing found)');
  for (const f of fields) {
    const list = report.candidates[f as keyof typeof report.candidates] || [];
    console.log(`\n  ${f}  (${list.length})`);
    for (const c of list) {
      console.log(`    [${c.source.padEnd(10)}] ${c.value.replace(/\s+/g, ' ').slice(0, 74)}${c.value.length > 74 ? '…' : ''}`);
      console.log(`                 ↳ ${c.origin}`);
    }
  }

  console.log('\n── NOTICES ───────────────────────────────────────────');
  if (!report.notices.length) console.log('  (none)');
  for (const n of report.notices) console.log(`  [${n.level}] ${n.message}`);

  console.log('\n── SUGGESTED (what would be pre-selected) ────────────');
  for (const [k, v] of Object.entries(report.suggested)) {
    console.log(`  ${k.padEnd(18)} ${String(v).replace(/\s+/g, ' ').slice(0, 70)}`);
  }
  console.log(`\n  completeness: ${report.completeness.score}%  canGenerate=${report.completeness.canGenerate}`);
  if (report.completeness.blocking.length) console.log(`  blocking: ${report.completeness.blocking.join(' • ')}`);
  console.log('\n(NOTHING WAS WRITTEN — dry run)');
}

(async () => {
  const db = await loadDb();
  const base = await ensureR2PublicUrl(db);

  // Only now — see the note on load().
  const m = await load();

  console.log(`R2 public base: ${m.R2_PUBLIC_URL || '❌ none — attachment reads will be rejected'}`);
  console.log(`Gemini keys   : ${process.env.GEMINI_API_KEY ? 'loaded' : '❌ missing'}`);
  if (base && !m.R2_PUBLIC_URL) console.log('  (derived too late — module already froze an empty value)');
  console.log('');

  const arg = process.argv[2];
  if (arg) await harvest(arg, db, m);
  else await listCandidates(db);
})()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
