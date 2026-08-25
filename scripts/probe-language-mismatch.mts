/**
 * How many LIVE English CVs are actually written in Arabic?
 *   DOTENV_CONFIG_PATH=.env.production.local npx tsx scripts/probe-language-mismatch.mts
 */
import 'dotenv/config';
const admin = await import('firebase-admin');
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\n/g, '\n'),
    }),
  });
}
const db = admin.firestore();
const { detectLanguageMismatch } = await import('../src/lib/cv-harvest/written-to-profile.ts');

const all = await db.collection('cv_documents').orderBy('updatedAt', 'desc').get();
const seen = new Set<string>();
const live = all.docs.filter((d) => {
  const t = String(d.data()?.taskId || d.id);
  if (seen.has(t)) return false;
  seen.add(t);
  return true;
});

let en = 0, bad = 0;
for (const d of live) {
  const data = d.data();
  const lang = String(data?.document?.language || '');
  if (lang !== 'en') continue;
  en++;
  const m = detectLanguageMismatch(data?.document?.profile, 'en');
  if (m) {
    bad++;
    console.log(`  ${String(data?.clientName || '').slice(0, 28).padEnd(30)} ${m.arabicValues}/${m.totalValues}  e.g. ${m.samples[0] ?? ''}`);
  }
}
console.log(`\n${live.length} live documents | ${en} English orders | ${bad} actually written in Arabic`);
process.exit(0);
