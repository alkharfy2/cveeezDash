/** Does the detector fire at all, and does the walk find bilingual pairs in a REAL profile? */
import 'dotenv/config';
const admin = await import('firebase-admin');
if (!admin.apps.length) {
  admin.initializeApp({ credential: admin.credential.cert({
    projectId: process.env.FIREBASE_PROJECT_ID,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
    privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\n/g, '\n'),
  }) });
}
const { detectLanguageMismatch } = await import('../src/lib/cv-harvest/written-to-profile.ts');

// 1. Synthetic: an English CV whose every value is Arabic. MUST fire.
const arabic = {
  fullName: { en: 'محمد علي', ar: 'محمد علي' },
  jobTitle: { en: 'مهندس مدني', ar: 'مهندس مدني' },
  summary: { en: 'مهندس بخبرة عشر سنوات في إدارة المشاريع', ar: 'نفس النص' },
  experiences: Array.from({ length: 4 }, (_, i) => ({
    jobTitle: { en: `مهندس موقع ${i}`, ar: 'x' },
    company: { en: 'شركة المقاولون العرب', ar: 'x' },
    responsibilities: [{ en: 'الإشراف على التنفيذ', ar: 'x' }],
  })),
};
console.log('all-Arabic English CV  ->', JSON.stringify(detectLanguageMismatch(arabic, 'en')));

// 2. Synthetic: a proper English CV with ONE Arabic company. MUST NOT fire.
const english = {
  fullName: { en: 'Mohamed Ali', ar: 'محمد علي' },
  jobTitle: { en: 'Civil Engineer', ar: 'مهندس' },
  summary: { en: 'Engineer with ten years of project management experience', ar: '' },
  experiences: Array.from({ length: 4 }, (_, i) => ({
    jobTitle: { en: `Site Engineer ${i}`, ar: 'x' },
    company: { en: i === 0 ? 'المقاولون العرب' : 'Orascom Construction', ar: 'x' },
    responsibilities: [{ en: 'Supervised execution on site', ar: 'x' }],
  })),
};
console.log('proper English CV      ->', JSON.stringify(detectLanguageMismatch(english, 'en')));

// 3. A real live profile — does the walk actually find pairs?
const db = admin.firestore();
const snap = await db.collection('cv_documents').orderBy('updatedAt', 'desc').limit(3).get();
for (const d of snap.docs) {
  const p = d.data()?.document?.profile;
  let pairs = 0;
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== 'object') return;
    const o = n as Record<string, unknown>;
    if (typeof o.en === 'string' && typeof o.ar === 'string') { if (o.en.trim()) pairs++; return; }
    Object.values(o).forEach(walk);
  };
  walk(p);
  console.log(`real doc ${d.id.slice(0, 12)} lang=${d.data()?.document?.language}  bilingual pairs found = ${pairs}`);
}
process.exit(0);
