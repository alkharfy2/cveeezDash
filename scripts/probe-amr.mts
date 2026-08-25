/** Where does the Arabic come from when the task's own fields are English? */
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
const AR = /[\u0600-\u06FF]/;

const q = await db.collection('cv_documents').where('clientName', '==', 'AMR MOHAMED NAEEM').get();
for (const d of q.docs) {
  const data = d.data();
  const p = data?.document?.profile ?? {};
  console.log(`doc ${d.id}  lang=${data?.document?.language}  task=${data?.taskId}`);

  // Which PROFILE values are Arabic?
  const bad: string[] = [];
  const walk = (n: unknown, path: string): void => {
    if (Array.isArray(n)) return n.forEach((v, i) => walk(v, `${path}[${i}]`));
    if (!n || typeof n !== 'object') return;
    const o = n as Record<string, unknown>;
    if (typeof o.en === 'string' && typeof o.ar === 'string') {
      const en = o.en.trim(), ar = o.ar.trim();
      if ((!en && ar) || (en && AR.test(en))) bad.push(`${path} = ${(ar || en).slice(0, 46)}`);
      return;
    }
    Object.entries(o).forEach(([k, v]) => walk(v, `${path}.${k}`));
  };
  walk(p, '');
  console.log('  Arabic-rendering values:');
  bad.slice(0, 12).forEach((b) => console.log('   ', b));

  // And what did the TASK actually hold?
  const task = (await db.collection('tasks').doc(String(data?.taskId)).get()).data() || {};
  for (const f of ['clientName', 'clientJobTitle', 'clientSkills', 'clientEducation', 'clientCountry']) {
    const v = String(task[f] || '');
    console.log(`  task.${f.padEnd(18)} ${AR.test(v) ? 'AR' : 'en'} :: ${v.slice(0, 54)}`);
  }
}
process.exit(0);
