// Targeted export/import for specific named collections.
// Independent of the skip-list / checkpoint used by the bulk export — used to
// pull the deliberately-skipped collections (notifications, list_template_sent_log)
// on demand.
//
// Export (from OLD, Spark — costs 1 read/doc against the 50K/day cap):
//   node scripts/migrate/migrate-collections.mjs export migration-data/old-service-account.json notifications,list_template_sent_log
//
// Import (into NEW, Blaze — skip-if-exists, safe to re-run):
//   node scripts/migrate/migrate-collections.mjs import migration-data/new-service-account.json notifications,list_template_sent_log

import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { mkdir, writeFile, appendFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { argv, exit, stdout } from 'node:process';

import { serializeValue, deserializeValue } from './_serialize.mjs';

const [, , mode, keyPath, collectionsArg] = argv;
if (!['export', 'import'].includes(mode) || !keyPath || !collectionsArg) {
  console.error('Usage: migrate-collections.mjs <export|import> <service-account.json> <col1,col2,...>');
  exit(1);
}
if (!existsSync(keyPath)) { console.error(`Key not found: ${keyPath}`); exit(1); }

const collections = collectionsArg.split(',').map(s => s.trim()).filter(Boolean);
const serviceAccount = JSON.parse(await readFile(keyPath, 'utf8'));
initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id });
const db = getFirestore();

const DIR = resolve('migration-data', 'firestore');
await mkdir(DIR, { recursive: true });
const PAGE = 500;

if (mode === 'export') {
  console.log(`Exporting [${collections.join(', ')}] from ${serviceAccount.project_id}\n`);
  let reads = 0;
  for (const col of collections) {
    const file = join(DIR, `${col}.jsonl`);
    await writeFile(file, '');
    let count = 0, last = null;
    while (true) {
      let q = db.collection(col).orderBy('__name__').limit(PAGE);
      if (last) q = q.startAfter(last);
      const snap = await q.get();
      if (snap.empty) break;
      const lines = snap.docs.map(d => JSON.stringify({ id: d.id, data: serializeValue(d.data()) }));
      await appendFile(file, lines.join('\n') + '\n');
      count += snap.docs.length;
      reads += snap.docs.length;
      last = snap.docs[snap.docs.length - 1];
      stdout.write(`\r  [${col}] ${count} docs (reads ${reads})`);
      if (snap.size < PAGE) break;
    }
    stdout.write(`\r  [${col}] ${count} docs — done\n`);
  }
  console.log(`\n✔ Export complete. Total reads: ${reads}`);
} else {
  console.log(`Importing [${collections.join(', ')}] into ${serviceAccount.project_id} (skip-if-exists)\n`);
  const CHUNK = 300;
  let written = 0, skipped = 0;
  for (const col of collections) {
    const file = join(DIR, `${col}.jsonl`);
    if (!existsSync(file)) { console.log(`  [${col}] no export file — skipped`); continue; }
    const lines = (await readFile(file, 'utf8')).split('\n').filter(Boolean);
    let w = 0, s = 0;
    for (let i = 0; i < lines.length; i += CHUNK) {
      const chunk = lines.slice(i, i + CHUNK).map(l => JSON.parse(l));
      const refs = chunk.map(c => db.collection(col).doc(c.id));
      const snaps = await db.getAll(...refs);
      const exists = new Set(snaps.filter(x => x.exists).map(x => x.id));
      const batch = db.batch();
      let n = 0;
      for (const c of chunk) {
        if (exists.has(c.id)) { s++; continue; }
        batch.set(db.collection(col).doc(c.id), deserializeValue(c.data, db));
        n++;
      }
      if (n) await batch.commit();
      w += n;
      stdout.write(`\r  [${col}] written ${w}, skipped ${s} / ${lines.length}`);
    }
    stdout.write(`\r  [${col}] written ${w}, skipped ${s} / ${lines.length} — done\n`);
    written += w; skipped += s;
  }
  console.log(`\n✔ Import complete. Written ${written}, skipped ${skipped}.`);
}
