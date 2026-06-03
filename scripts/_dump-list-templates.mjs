// Read-only: dump every list_templates doc + its rows so we can spot stale prices.
// Usage: node scripts/_dump-list-templates.mjs <service-account.json>
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFile } from 'node:fs/promises';

const key = JSON.parse(await readFile(process.argv[2], 'utf8'));
initializeApp({ credential: cert(key), projectId: key.project_id });
const db = getFirestore();
const snap = await db.collection('list_templates').get();
for (const d of snap.docs) {
  const t = d.data();
  console.log(`\n=== ${t.name} [${d.id}] (trigger: ${t.trigger}, enabled: ${t.enabled}) ===`);
  for (const sec of t.sections || []) {
    console.log(`  # ${sec.title}`);
    for (const r of sec.rows || []) console.log(`    - ${r.title}  ::  ${r.description || ''}`);
  }
}
process.exit(0);
