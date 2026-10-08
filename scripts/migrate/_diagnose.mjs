// Quick probe: can we read at all from the project?
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFile } from 'node:fs/promises';

const key = JSON.parse(await readFile(process.argv[2], 'utf8'));
initializeApp({ credential: cert(key), projectId: key.project_id });
const db = getFirestore();

console.log('Project:', key.project_id);
console.log('Probing listCollections()...');
try {
  const roots = await db.listCollections();
  console.log(`  OK — ${roots.length} collections found:`);
  for (const c of roots) console.log(`    - ${c.id}`);
} catch (e) {
  console.error('  FAILED:', e.code, e.message?.slice(0, 200));
}

console.log('\nProbing a single doc read from "users" (limit 1)...');
try {
  const snap = await db.collection('users').limit(1).get();
  console.log(`  OK — got ${snap.size} doc(s).`);
  if (snap.size > 0) console.log('    sample id:', snap.docs[0].id);
} catch (e) {
  console.error('  FAILED:', e.code, e.message?.slice(0, 200));
}
