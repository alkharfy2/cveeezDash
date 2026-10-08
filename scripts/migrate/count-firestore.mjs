// Cheaply count documents per collection using count() aggregation.
// Aggregation billing: 1 read per 1000 index entries — so counting the
// entire DB costs only a few hundred reads, leaving the 50K/day budget
// almost fully intact for the real export.
//
// Usage: node scripts/migrate/count-firestore.mjs migration-data/old-service-account.json

import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const key = JSON.parse(await readFile(process.argv[2], 'utf8'));
initializeApp({ credential: cert(key), projectId: key.project_id });
const db = getFirestore();

console.log(`Counting collections in: ${key.project_id}\n`);

const roots = await db.listCollections();
const counts = {};
let total = 0;

for (const col of roots) {
  try {
    const snap = await col.count().get();
    const n = snap.data().count;
    counts[col.id] = n;
    total += n;
    console.log(`  ${col.id.padEnd(34)} ${n}`);
  } catch (e) {
    counts[col.id] = `ERROR: ${e.code || e.message}`;
    console.log(`  ${col.id.padEnd(34)} ERROR ${e.code || ''}`);
  }
}

console.log(`\n  ${'TOTAL'.padEnd(34)} ${total}`);

const out = resolve('migration-data', 'firestore-counts.json');
await writeFile(out, JSON.stringify({ projectId: key.project_id, countedAt: new Date().toISOString(), total, counts }, null, 2));
console.log(`\nSaved: ${out}`);
console.log(`\nNote: subcollections (users/*/devices, users/*/prefs) not counted here.`);
