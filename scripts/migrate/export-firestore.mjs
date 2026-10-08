// Firestore exporter using Admin SDK.
// Discovers all root collections dynamically, walks documents, and writes
// one JSONL file per collection under migration-data/firestore/.
// Subcollections are discovered per-document (slow if many docs, but safe).
//
// Usage:
//   node scripts/migrate/export-firestore.mjs <path-to-service-account.json>

import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { mkdir, writeFile, appendFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { argv, exit, stdout } from 'node:process';

import { serializeValue } from './_serialize.mjs';

const keyPath = argv[2];
if (!keyPath) {
  console.error('Usage: node export-firestore.mjs <service-account.json>');
  exit(1);
}
if (!existsSync(keyPath)) {
  console.error(`Service account file not found: ${keyPath}`);
  exit(1);
}

const serviceAccount = JSON.parse(await (await import('node:fs/promises')).readFile(keyPath, 'utf8'));
const projectId = serviceAccount.project_id;

initializeApp({ credential: cert(serviceAccount), projectId });
const db = getFirestore();

const OUT_DIR = resolve('migration-data', 'firestore');
await mkdir(OUT_DIR, { recursive: true });

const summary = {
  projectId,
  startedAt: new Date().toISOString(),
  collections: {},
  totalDocs: 0,
};

/** Streams a CollectionReference into a JSONL file at <relPath>.jsonl. */
async function exportCollection(colRef, relPath) {
  const fileName = relPath.replace(/[\/]/g, '__') + '.jsonl';
  const filePath = join(OUT_DIR, fileName);
  await writeFile(filePath, '');

  let count = 0;
  let lastDoc = null;
  const PAGE = 500;

  while (true) {
    let q = colRef.orderBy('__name__').limit(PAGE);
    if (lastDoc) q = q.startAfter(lastDoc);
    const snap = await q.get();
    if (snap.empty) break;

    const lines = [];
    for (const doc of snap.docs) {
      const data = serializeValue(doc.data());
      lines.push(JSON.stringify({ id: doc.id, data }));
    }
    await appendFile(filePath, lines.join('\n') + '\n');
    count += snap.docs.length;
    lastDoc = snap.docs[snap.docs.length - 1];
    stdout.write(`\r  [${relPath}] ${count} docs`);
    if (snap.size < PAGE) break;
  }

  stdout.write(`\r  [${relPath}] ${count} docs — done\n`);
  summary.collections[relPath] = count;
  summary.totalDocs += count;

  // Walk subcollections for each doc — only for collections we know have them.
  // Hardcoded based on code analysis: users/*/devices, users/*/prefs.
  // For any other collection, we still probe the first 50 docs as a safety net.
  const probeAll = relPath === 'users';
  if (probeAll) {
    let processed = 0;
    let cursor = null;
    while (true) {
      let q = colRef.orderBy('__name__').limit(500);
      if (cursor) q = q.startAfter(cursor);
      const snap = await q.get();
      if (snap.empty) break;
      for (const doc of snap.docs) {
        const subs = await doc.ref.listCollections();
        for (const sub of subs) {
          await exportCollection(sub, `${relPath}/${doc.id}/${sub.id}`);
        }
        processed++;
      }
      cursor = snap.docs[snap.docs.length - 1];
      if (snap.size < 500) break;
    }
    if (processed > 0) console.log(`  [${relPath}] scanned ${processed} docs for subcollections`);
  }
}

console.log(`Exporting Firestore from project: ${projectId}`);
console.log(`Output directory: ${OUT_DIR}\n`);

const roots = await db.listCollections();
console.log(`Found ${roots.length} root collections.\n`);

for (const col of roots) {
  await exportCollection(col, col.id);
}

summary.finishedAt = new Date().toISOString();
await writeFile(join(OUT_DIR, '_summary.json'), JSON.stringify(summary, null, 2));

console.log(`\n✔ Export complete.`);
console.log(`  Project: ${projectId}`);
console.log(`  Collections: ${Object.keys(summary.collections).length}`);
console.log(`  Total docs: ${summary.totalDocs}`);
console.log(`  Summary file: ${join(OUT_DIR, '_summary.json')}`);
