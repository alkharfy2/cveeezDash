/**
 * Run the REAL write pipeline on a real task and print what the fabrication
 * checker says — the question being whether that checker is what silently
 * stopped five English orders from ever being rewritten.
 *
 *   DOTENV_CONFIG_PATH=.env.production.local npx tsx scripts/probe-write-verdict.mts <taskId> [en|ar]
 *
 * Mirrors /api/cv/write step for step (source text → structure → write →
 * verify) so the verdict is the one production would produce, not an
 * approximation of it. Writes nothing.
 */
import 'dotenv/config';

const taskId = process.argv[2];
const language = (process.argv[3] === 'ar' ? 'ar' : 'en') as 'en' | 'ar';
if (!taskId) {
  console.error('usage: probe-write-verdict.mts <taskId> [en|ar]');
  process.exit(1);
}

const admin = await import('firebase-admin');
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    }),
  });
}
const db = admin.firestore();

const { structureCvFromText } = await import('../src/ai/flows/cv-structure-from-text.ts');
const { writeCvContent } = await import('../src/ai/flows/cv-write-content.ts');
const { verifyNoFabrication } = await import('../src/lib/cv-v2/ai/verify-no-fabrication.ts');

const snap = await db.collection('tasks').doc(taskId).get();
if (!snap.exists) { console.error('no such task'); process.exit(1); }
const t = snap.data() as Record<string, unknown>;

const parts: string[] = [];
const add = (label: string, v: unknown) => {
  const s = String(v ?? '').trim();
  if (s) parts.push(`${label}: ${s}`);
};
add('الاسم', t.clientName);
add('المسمى الوظيفي', t.clientJobTitle);
add('التعليم', t.clientEducation);
add('الخبرة', t.clientExperience);
add('المهارات', t.clientSkills);
add('الإنجازات', t.achievements);
add('الملخص الحالي في سيرته', t.clientSummary);

const rawText = parts.join('\n');
console.log(`source text: ${rawText.length} chars`);

console.log('\n── 1. STRUCTURE ──');
const structured = await structureCvFromText(
  { rawText, language, targetJobTitle: String(t.clientJobTitle || '') || undefined },
  { primaryBudgetMs: 90_000 },
);
if (!structured) { console.error('structuring FAILED — this alone would stop the rewrite'); process.exit(1); }
console.log(`  confidence=${structured.confidence}  roles=${(structured.experiences || []).length}  skills=${(structured.skills || []).length}`);

const roles = (structured.experiences || []).slice(0, 10).map((e: Record<string, unknown>, i: number) => ({
  id: `r${i}`,
  jobTitle: (e.jobTitle ?? null) as string | null,
  company: (e.company ?? null) as string | null,
  startDate: (e.startDate ?? null) as string | null,
  endDate: (e.endDate ?? null) as string | null,
  existing: ((e.responsibilities || []) as unknown[]).filter(Boolean).map(String).slice(0, 6),
}));

console.log('\n── 2. WRITE ──');
const written = await writeCvContent({
  fullName: structured.fullName || String(t.clientName || ''),
  jobTitle: structured.jobTitle || String(t.clientJobTitle || ''),
  industry: String(t.clientIndustry || '') || undefined,
  language,
  roles,
  existingSkills: (structured.skills || []).map(String).slice(0, 60),
  sourceText: rawText,
}, { primaryBudgetMs: 120_000 });
if (!written) { console.error('writing FAILED — this alone would stop the rewrite'); process.exit(1); }
console.log(`  summary(en): ${(written.summary?.en || '').slice(0, 90)}`);
console.log(`  roles written: ${(written.roles || []).length}`);

console.log('\n── 3. VERIFY ──');
const verdict = verifyNoFabrication({
  sourceText: rawText,
  knownEntities: roles.map((r) => r.company || '').filter(Boolean),
  knownRoleIds: roles.map((r) => r.id),
  rolesWithCompany: new Set(roles.filter((r) => !!r.company).map((r) => r.id)),
  knownRoles: roles.map((r) => ({ id: r.id, jobTitle: r.jobTitle, startDate: r.startDate, endDate: r.endDate })),
  knownBulletCounts: Object.fromEntries(roles.map((r) => [r.id, r.existing.length])),
  output: written,
});

const byKind = new Map<string, number>();
for (const v of verdict.violations) byKind.set(v.kind, (byKind.get(v.kind) || 0) + 1);
console.log(`  violations: ${verdict.violations.length}  ${JSON.stringify(Object.fromEntries(byKind))}`);
for (const v of verdict.violations.slice(0, 10)) {
  console.log(`   [${v.kind}] ${JSON.stringify(v).slice(0, 150)}`);
}

const blocking = verdict.violations.filter((v) => v.kind !== 'bulletLoss');
console.log(
  `\nVERDICT: ${blocking.length ? `auto-write BLOCKED by ${blocking.length} non-bulletLoss violation(s)` : 'auto-write would APPLY'}`,
);
process.exit(0);
