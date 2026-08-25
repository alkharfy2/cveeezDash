/** For each English order that came out Arabic: is the SOURCE data Arabic too? */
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
const { detectLanguageMismatch } = await import('../src/lib/cv-harvest/written-to-profile.ts');

const AR = /[\u0600-\u06FF]/;
const all = await db.collection('cv_documents').orderBy('updatedAt', 'desc').get();
const seen = new Set<string>();

for (const d of all.docs) {
  const data = d.data();
  const t = String(data?.taskId || d.id);
  if (seen.has(t)) continue;
  seen.add(t);
  if (String(data?.document?.language || '') !== 'en') continue;
  if (!detectLanguageMismatch(data?.document?.profile, 'en')) continue;

  const task = (await db.collection('tasks').doc(t).get()).data() || {};
  const fields = ['clientName', 'clientJobTitle', 'clientExperience', 'clientSkills', 'clientEducation'];
  const arabic = fields.filter((f) => AR.test(String(task[f] || '')));
  const hasFile = Array.isArray(task.oldCvUrls) && task.oldCvUrls.length > 0;
  console.log(
    `${String(data?.clientName || '').slice(0, 26).padEnd(28)} ` +
    `source Arabic in ${arabic.length}/${fields.length} fields | old CV file: ${hasFile ? 'yes' : 'NO'} | aiWritten: ${!!data?.aiWrittenAt}`,
  );
}
process.exit(0);
