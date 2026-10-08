// Deeper probe: test Auth + Firestore separately to find what's blocked.
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { readFile } from 'node:fs/promises';

const key = JSON.parse(await readFile(process.argv[2], 'utf8'));
initializeApp({ credential: cert(key), projectId: key.project_id });

console.log('=== Auth API ===');
try {
  const result = await getAuth().listUsers(1);
  console.log(`  ✓ Auth OK — got ${result.users.length} user(s). Total page tokens: ${result.pageToken ? 'more available' : 'none'}`);
  if (result.users[0]) console.log(`    sample uid: ${result.users[0].uid}`);
} catch (e) {
  console.error(`  ✗ Auth FAILED: code=${e.code} msg=${(e.message || '').slice(0, 200)}`);
}

console.log('\n=== Firestore single-doc read ===');
try {
  const db = getFirestore();
  // Try a known doc path — pick something likely to exist
  const ref = db.doc('users/__diagnose_probe__');
  const start = Date.now();
  const doc = await ref.get();
  console.log(`  ✓ Firestore READ OK — exists=${doc.exists} (${Date.now() - start}ms)`);
} catch (e) {
  console.error(`  ✗ Firestore READ FAILED: code=${e.code} msg=${(e.message || '').slice(0, 200)}`);
}

console.log('\n=== Firestore single-doc write (then delete) ===');
try {
  const db = getFirestore();
  const ref = db.doc('_migration_probes/probe_' + Date.now());
  await ref.set({ at: new Date(), test: true });
  await ref.delete();
  console.log('  ✓ Firestore WRITE OK');
} catch (e) {
  console.error(`  ✗ Firestore WRITE FAILED: code=${e.code} msg=${(e.message || '').slice(0, 200)}`);
}
