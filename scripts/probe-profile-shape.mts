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
const snap = await db.collection('cv_documents').orderBy('updatedAt', 'desc').limit(4).get();
for (const d of snap.docs) {
  const p = d.data()?.document?.profile ?? {};
  const e0 = (p.experiences ?? [])[0] ?? {};
  console.log(`\n--- ${d.id.slice(0,12)} lang=${d.data()?.document?.language} aiWrittenAt=${!!d.data()?.aiWrittenAt}`);
  console.log('  fullName :', JSON.stringify(p.fullName));
  console.log('  jobTitle :', JSON.stringify(p.jobTitle));
  console.log('  summary  :', JSON.stringify(p.summary).slice(0, 90));
  console.log('  exp[0].jobTitle:', JSON.stringify(e0.jobTitle));
  console.log('  exp[0].company :', JSON.stringify(e0.company));
  console.log('  skills[0]:', JSON.stringify((p.skills ?? [])[0]));
}
process.exit(0);
