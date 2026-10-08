// Safe importer: writes exported docs into the destination project but
// SKIPS any document that already exists there. This protects data that
// accumulated in the new project after the production cutover (incoming
// WhatsApp messages, etc.) from being overwritten by older snapshots.
//
// Destination is on Blaze, so the extra existence reads have no quota cap
// (~46K reads ≈ $0.30). Net effect: union of old history + new post-cutover
// data, with new data always winning on conflicts.
//
// Usage:
//   node scripts/migrate/import-firestore-safe.mjs migration-data/new-service-account.json

import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { argv, exit, stdout } from 'node:process';

import { deserializeValue } from './_serialize.mjs';

const keyPath = argv[2];
if (!keyPath || !existsSync(keyPath)) {
  console.error('Usage: node import-firestore-safe.mjs <service-account.json>');
  exit(1);
}

const serviceAccount = JSON.parse(await readFile(keyPath, 'utf8'));
const projectId = serviceAccount.project_id;
initializeApp({ credential: cert(serviceAccount), projectId });
const db = getFirestore();

const IN_DIR = resolve('migration-data', 'firestore');
const files = (await readdir(IN_DIR)).filter(f => f.endsWith('.jsonl'));

console.log(`Importing into: ${projectId} (skip-if-exists mode)`);
console.log(`Files: ${files.length}\n`);

const CHUNK = 300; // getAll + batch write per chunk
const report = { projectId, startedAt: new Date().toISOString(), collections: {}, written: 0, skipped: 0 };

for (const file of files) {
  const colPath = file.replace(/\.jsonl$/, '').replace(/__/g, '/');
  const lines = (await readFile(join(IN_DIR, file), 'utf8')).split('\n').filter(Boolean);
  if (!lines.length) { console.log(`  [${colPath}] empty`); continue; }

  let written = 0, skipped = 0;
  for (let i = 0; i < lines.length; i += CHUNK) {
    const chunk = lines.slice(i, i + CHUNK).map(l => JSON.parse(l));
    const refs = chunk.map(c => db.collection(colPath).doc(c.id));
    const snaps = await db.getAll(...refs);
    const existsSet = new Set(snaps.filter(s => s.exists).map(s => s.id));

    const batch = db.batch();
    let batchCount = 0;
    for (const c of chunk) {
      if (existsSet.has(c.id)) { skipped++; continue; }
      batch.set(db.collection(colPath).doc(c.id), deserializeValue(c.data, db));
      batchCount++;
    }
    if (batchCount > 0) await batch.commit();
    written += batchCount;
    stdout.write(`\r  [${colPath}] written ${written}, skipped ${skipped} / ${lines.length}`);
  }
  stdout.write(`\r  [${colPath}] written ${written}, skipped ${skipped} / ${lines.length} — done\n`);
  report.collections[colPath] = { written, skipped, total: lines.length };
  report.written += written;
  report.skipped += skipped;
}

report.finishedAt = new Date().toISOString();
await writeFile(join(IN_DIR, '_import_report.json'), JSON.stringify(report, null, 2));
console.log(`\n✔ Import done. Written: ${report.written} | Skipped (already existed): ${report.skipped}`);
