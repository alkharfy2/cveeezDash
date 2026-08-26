import 'dotenv/config';
const admin = await import('firebase-admin');
if (!admin.apps.length) {
  admin.initializeApp({ credential: admin.credential.cert({
    projectId: process.env.FIREBASE_PROJECT_ID,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
    privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\n/g, '\n'),
  }) });
}
const db = admin.firestore();
const doc = await db.collection('cv_documents').doc('V1oX08mTk2AIDM4LxoQh').get();
console.log('clientName :', doc.data()?.clientName);
console.log('aiWrittenBy:', doc.data()?.aiWrittenBy);
const vs = await doc.ref.collection('versions').orderBy('createdAt', 'desc').get();
console.log(`versions   : ${vs.size}`);
for (const v of vs.docs) {
  const d = v.data();
  console.log(`  ${v.id}  source=${d.source}  label=${String(d.label).slice(0, 44)}  hasDocument=${!!d.document}`);
}
process.exit(0);
