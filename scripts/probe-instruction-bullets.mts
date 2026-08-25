/**
 * How many live CVs print the CLIENT'S INSTRUCTIONS as work experience?
 *
 * A responsibility that talks about the CV itself, or asks us for something,
 * is a message to the moderator that leaked into the document.
 */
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

/** A bullet that refers to the DOCUMENT, or asks us to do something. */
const MENTIONS_CV = /(^|\s)(cv|c\.v|السي\s*في|السيره|السيرة|سيره ذاتيه|سيرتي)(\s|$|\b)/i;
const ASKS_US = /(^|\s)(عايز|عاوز|عازي|ياريت|يا ريت|لو سمحت|ممكن تعمل|زودل|زوّدل|ضيفل|ضيّفل|شيلل|غيرل|عدلل|اعملل|رجاء|من فضلك)/;
const REVIEW = /(مع\s*مراجع|راجعل|برجاء المراجعه)/;

const all = await db.collection('cv_documents').orderBy('updatedAt', 'desc').get();
const seen = new Set<string>();
let docs = 0, hitDocs = 0, hitBullets = 0;

for (const d of all.docs) {
  const data = d.data();
  const t = String(data?.taskId || d.id);
  if (seen.has(t)) continue;
  seen.add(t);
  docs++;

  const bad: string[] = [];
  for (const exp of (data?.document?.profile?.experiences ?? [])) {
    for (const r of (exp?.responsibilities ?? [])) {
      const txt = typeof r === 'string' ? r : ((r?.ar || r?.en || '') as string);
      if (!txt) continue;
      if (MENTIONS_CV.test(txt) || ASKS_US.test(txt) || REVIEW.test(txt)) bad.push(txt.trim());
    }
  }
  if (bad.length) {
    hitDocs++; hitBullets += bad.length;
    console.log(`\n${String(data?.clientName || '').slice(0, 30)}  (${bad.length} bullets)  ${d.id}`);
    bad.slice(0, 3).forEach((b) => console.log(`    "${b.slice(0, 72)}"`));
  }
}
console.log(`\n${docs} live documents | ${hitDocs} print client instructions as experience | ${hitBullets} such bullets`);
process.exit(0);
