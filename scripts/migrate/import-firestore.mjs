// Firestore importer using Admin SDK.
// Reads every *.jsonl file under migration-data/firestore/ and writes
// docs to the target project using batched writes (500 ops/batch).
//
// File-name convention from the exporter: subcollection paths use "__"
// as separator (e.g., users__abc123__devices.jsonl → users/abc123/devices).
//
// Usage:
//   node scripts/migrate/import-firestore.mjs <path-to-service-account.json>

import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { argv, exit, stdout } from 'node:process';

import { deserializeValue } from './_serialize.mjs';

const keyPath = argv[2];
if (!keyPath) {
  console.error('Usage: node import-firestore.mjs <service-account.json>');
  exit(1);
}
if (!existsSync(keyPath)) {
  console.error(`Service account file not found: ${keyPath}`);
  exit(1);
}

const serviceAccount = JSON.parse(await readFile(keyPath, 'utf8'));
const projectId = serviceAccount.project_id;

initializeApp({ credential: cert(serviceAccount), projectId });
const db = getFirestore();

const IN_DIR = resolve('migration-data', 'firestore');
if (!existsSync(IN_DIR)) {
  console.error(`Input directory missing: ${IN_DIR}. Run export-firestore.mjs first.`);
  exit(1);
}

const files = (await readdir(IN_DIR)).filter(f => f.endsWith('.jsonl'));
console.log(`Importing Firestore into project: ${projectId}`);
console.log(`Source: ${IN_DIR}`);
console.log(`Files to import: ${files.length}\n`);

const BATCH = 500;
const report = { projectId, startedAt: new Date().toISOString(), collections: {}, totalDocs: 0 };

for (const file of files) {
  const colPath = file.replace(/\.jsonl$/, '').replace(/__/g, '/');
  const text = await readFile(join(IN_DIR, file), 'utf8');
  const lines = text.split('\n').filter(Boolean);
  if (lines.length === 0) {
    stdout.write(`  [${colPath}] empty — skipped\n`);
    continue;
  }

  let written = 0;
  for (let i = 0; i < lines.length; i += BATCH) {
    const chunk = lines.slice(i, i + BATCH);
    const batch = db.batch();
    for (const line of chunk) {
      const { id, data } = JSON.parse(line);
      const docRef = db.collection(colPath).doc(id);
      batch.set(docRef, deserializeValue(data, db));
    }
    await batch.commit();
    written += chunk.length;
    stdout.write(`\r  [${colPath}] ${written}/${lines.length}`);
  }
  stdout.write(`\r  [${colPath}] ${written}/${lines.length} — done\n`);

  report.collections[colPath] = written;
  report.totalDocs += written;
}

report.finishedAt = new Date().toISOString();
await writeFile(resolve('migration-data', 'firestore', '_import_report.json'), JSON.stringify(report, null, 2));

console.log(`\n✔ Import complete.`);
console.log(`  Project: ${projectId}`);
console.log(`  Total docs written: ${report.totalDocs}`);
