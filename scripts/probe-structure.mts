/**
 * Run the CV structuring call locally against the real providers.
 *
 * Answers, in seconds and without a deploy, the question three rounds of
 * guessing did not: does the PRIMARY (Gemini) path work for this call, or is
 * every request quietly falling through to the slow fallback and blowing the
 * route's time limit?
 */
import 'dotenv/config';
const t0 = Date.now();
const { structureCvFromText } = await import('../src/ai/flows/cv-structure-from-text.ts');
const { CV_STRUCTURE_MODELS } = await import('../src/lib/cv-v2/ai/models.ts');
console.log('ladder:', CV_STRUCTURE_MODELS);
try {
  const r = await structureCvFromText({
    rawText: [
      'الاسم: Test Candidate', 'المسمى الوظيفي: Civil Engineer', 'الخبرة:',
      'Site Engineer | ACME Construction | Jan 2020 - Present',
      '- Supervised finishing works on two residential towers',
      'المهارات:', 'AutoCAD', 'Primavera P6',
    ].join('\n'),
    language: 'en',
  });
  console.log(`took ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log(r ? { confidence: r.confidence, roles: r.experiences?.length, skills: r.skills?.length } : 'NULL');
} catch (e) {
  console.log(`threw after ${((Date.now() - t0) / 1000).toFixed(1)}s:`, e instanceof Error ? e.message.slice(0, 500) : e);
}
process.exit(0);
