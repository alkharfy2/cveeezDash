// Resumable Firestore exporter for the Spark-plan source project.
//
// - Skips regenerable/log collections (SKIP list) to stay under 50K reads/day.
// - Checkpoints progress to migration-data/firestore/_checkpoint.json after
//   every page, so a quota-exhaustion crash loses ZERO progress: rerun the
//   same command tomorrow and it resumes from the exact cursor.
// - Appends to <collection>.jsonl; on resume it truncates the partial tail of
//   an in-progress collection back to the checkpointed doc count first.
//
// Usage:
//   node scripts/migrate/export-firestore-resumable.mjs migration-data/old-service-account.json

import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { mkdir, writeFile, appendFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { argv, exit, stdout } from 'node:process';

import { serializeValue } from './_serialize.mjs';

const keyPath = argv[2];
if (!keyPath || !existsSync(keyPath)) {
  console.error('Usage: node export-firestore-resumable.mjs <service-account.json>');
  exit(1);
}

// Regenerable / ephemeral / log collections — safe to skip (saves ~17.6K reads).
const SKIP = new Set([
  'notifications',
  'whatsapp_ai_suggestions',
  'conversion_events',
  'list_template_sent_log',
  'alert_throttle',
  'webhook_debug_log',
  'moderator_presence',
]);

const serviceAccount = JSON.parse(await readFile(keyPath, 'utf8'));
const projectId = serviceAccount.project_id;
initializeApp({ credential: cert(serviceAccount), projectId });
const db = getFirestore();

const OUT_DIR = resolve('migration-data', 'firestore');
await mkdir(OUT_DIR, { recursive: true });
const CKPT_PATH = join(OUT_DIR, '_checkpoint.json');

let ckpt = { projectId, done: {}, partial: null };
if (existsSync(CKPT_PATH)) {
  ckpt = JSON.parse(await readFile(CKPT_PATH, 'utf8'));
  console.log(`Resuming. Completed so far: ${Object.keys(ckpt.done).length} collections.\n`);
}

const saveCkpt = async () => writeFile(CKPT_PATH, JSON.stringify(ckpt, null, 2));

let readsThisRun = 0;
const PAGE = 500;
// Soft stop ~46K to stay clear of the 50K hard cap (count() + probes already spent some).
const READ_BUDGET = 46000;

async function exportCollection(colRef, relPath) {
  if (ckpt.done[relPath] != null) return;                 // already finished
  if (SKIP.has(relPath.split('/').pop())) {               // skip-list (root id)
    console.log(`  [${relPath}] skipped (regenerable)`);
    ckpt.done[relPath] = 'skipped';
    await saveCkpt();
    return;
  }

  const fileName = relPath.replace(/[\/]/g, '__') + '.jsonl';
  const filePath = join(OUT_DIR, fileName);

  // Resume mid-collection: trust checkpoint's lastId, rewrite file to that count.
  let count = 0;
  let startAfterId = null;
  if (ckpt.partial && ckpt.partial.path === relPath) {
    count = ckpt.partial.count;
    startAfterId = ckpt.partial.lastId;
    if (existsSync(filePath)) {
      const kept = (await readFile(filePath, 'utf8')).split('\n').filter(Boolean).slice(0, count);
      await writeFile(filePath, kept.length ? kept.join('\n') + '\n' : '');
    }
    console.log(`  [${relPath}] resuming from doc #${count}`);
  } else {
    await writeFile(filePath, '');
  }

  while (true) {
    if (readsThisRun >= READ_BUDGET) {
      console.log(`\n⏸ Read budget (${READ_BUDGET}) reached. Progress checkpointed.`);
      console.log(`   Rerun the same command tomorrow to resume.`);
      await saveCkpt();
      exit(0);
    }

    let q = colRef.orderBy('__name__').limit(PAGE);
    if (startAfterId) q = q.startAfter(db.doc(`${relPath}/${startAfterId}`));
    const snap = await q.get();
    if (snap.empty) break;

    const lines = snap.docs.map(d => JSON.stringify({ id: d.id, data: serializeValue(d.data()) }));
    await appendFile(filePath, lines.join('\n') + '\n');

    count += snap.docs.length;
    readsThisRun += snap.docs.length;
    startAfterId = snap.docs[snap.docs.length - 1].id;
    ckpt.partial = { path: relPath, count, lastId: startAfterId };
    await saveCkpt();
    stdout.write(`\r  [${relPath}] ${count} docs (run reads: ${readsThisRun})`);

    if (snap.size < PAGE) break;
  }

  stdout.write(`\r  [${relPath}] ${count} docs — done\n`);
  ckpt.done[relPath] = count;
  ckpt.partial = null;
  await saveCkpt();

  // users subcollections (devices, prefs) — small, only when doing 'users'
  if (relPath === 'users') {
    const usersSnap = await colRef.get();
    readsThisRun += usersSnap.size;
    for (const u of usersSnap.docs) {
      for (const sub of await u.ref.listCollections()) {
        await exportCollection(sub, `users/${u.id}/${sub.id}`);
      }
    }
  }
}

console.log(`Exporting (resumable) from: ${projectId}\n`);
const roots = await db.listCollections();
for (const col of roots) {
  await exportCollection(col, col.id);
}

const summary = {
  projectId,
  finishedAt: new Date().toISOString(),
  collections: ckpt.done,
  totalExported: Object.values(ckpt.done).filter(v => typeof v === 'number').reduce((a, b) => a + b, 0),
  runReads: readsThisRun,
};
await writeFile(join(OUT_DIR, '_summary.json'), JSON.stringify(summary, null, 2));
console.log(`\n✔ Export complete. Docs exported: ${summary.totalExported} | reads this run: ${readsThisRun}`);
