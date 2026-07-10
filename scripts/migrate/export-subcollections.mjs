// collectionGroup exporter for subcollections the bulk resumable exporter MISSES.
// export-firestore-resumable.mjs only recurses subcollections under the `users`
// root, so notes (under whatsapp_conversations / sales_whatsapp_conversations) and
// broadcast_recipients (under broadcasts) are never captured. This script grabs
// EVERY doc of a given subcollection name across the whole DB via collectionGroup,
// groups them by their exact parent collection path, and writes one
// <parent>__<docId>__<sub>.jsonl file per parent — the SAME filename scheme that
// import-firestore-safe.mjs reconstructs (it replaces __ with /). So these files
// import automatically alongside the bulk export, with zero importer changes.
//
// Usage:
//   node scripts/migrate/export-subcollections.mjs <service-account.json> notes,broadcast_recipients

import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { argv, exit, stdout } from 'node:process';

import { serializeValue } from './_serialize.mjs';

const keyPath = argv[2];
const namesArg = argv[3];
if (!keyPath || !existsSync(keyPath) || !namesArg) {
  console.error('Usage: node export-subcollections.mjs <service-account.json> <sub1,sub2,...>');
  exit(1);
}

const names = namesArg.split(',').map((s) => s.trim()).filter(Boolean);
const sa = JSON.parse(await readFile(keyPath, 'utf8'));
initializeApp({ credential: cert(sa), projectId: sa.project_id });
const db = getFirestore();

const OUT = resolve('migration-data', 'firestore');
await mkdir(OUT, { recursive: true });
const PAGE = 500;

console.log(`collectionGroup export from ${sa.project_id}: [${names.join(', ')}]\n`);

const summary = {};
for (const name of names) {
  const byParent = new Map(); // full subcollection path -> [json lines]
  let last = null;
  let total = 0;
  while (true) {
    let q = db.collectionGroup(name).orderBy('__name__').limit(PAGE);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    if (snap.empty) break;
    for (const d of snap.docs) {
      const colPath = d.ref.parent.path; // e.g. whatsapp_conversations/<id>/notes
      const line = JSON.stringify({ id: d.id, data: serializeValue(d.data()) });
      if (!byParent.has(colPath)) byParent.set(colPath, []);
      byParent.get(colPath).push(line);
    }
    total += snap.docs.length;
    last = snap.docs[snap.docs.length - 1];
    stdout.write(`\r  [${name}] ${total} docs across ${byParent.size} parents`);
    if (snap.size < PAGE) break;
  }
  for (const [colPath, lines] of byParent) {
    const file = join(OUT, colPath.replace(/\//g, '__') + '.jsonl');
    await writeFile(file, lines.join('\n') + '\n');
  }
  stdout.write(`\r  [${name}] ${total} docs across ${byParent.size} parents — done\n`);
  summary[name] = { docs: total, parents: byParent.size };
}

console.log(`\n✔ Subcollection export complete: ${JSON.stringify(summary)}`);
