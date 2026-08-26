/**
 * Move any `previousDocument` undo copy into version history, where the
 * moderator's panel can actually reach it.
 *
 * The rewrite run wrote its undo to that field because the process had already
 * loaded the script before it was changed to write a version. The copy is
 * safe; it is just somewhere only a script can see, which is the exact
 * half-a-feature the change was made to remove.
 */
import 'dotenv/config';
const APPLY = process.argv.includes('--apply');
const admin = await import('firebase-admin');
if (!admin.apps.length) {
  admin.initializeApp({ credential: admin.credential.cert({
    projectId: process.env.FIREBASE_PROJECT_ID,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
    privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\n/g, '\n'),
  }) });
}
const db = admin.firestore();

const all = await db.collection('cv_documents').get();
let found = 0;
for (const d of all.docs) {
  const prev = d.data()?.previousDocument;
  if (!prev) continue;
  found++;
  const name = String(d.data()?.clientName || '').slice(0, 30);
  console.log(`  ${APPLY ? 'moved' : 'would move'}  ${d.id}  ${name}`);
  if (APPLY) {
    await d.ref.collection('versions').doc(`v-recovered-${Date.now().toString(36)}`).set({
      profile: prev.profile ?? null,
      document: prev,
      label: 'النسخة قبل إعادة الكتابة بالإنجليزي',
      source: 'manual',
      createdAt: new Date().toISOString(),
      savedBy: 'script:migrate-previous-doc',
      savedByName: null,
    });
    // The field goes away only AFTER the version is safely written.
    await d.ref.update({ previousDocument: admin.firestore.FieldValue.delete() });
  }
}
console.log(`\n${found} document(s) carried a previousDocument`);
process.exit(0);
