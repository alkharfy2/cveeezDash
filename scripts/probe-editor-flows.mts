/**
 * Do the editor's AI flows reach a working model?
 *
 *   DOTENV_CONFIG_PATH=.env.production.local npx tsx scripts/probe-editor-flows.mts
 *
 * Written after a browser probe reported all six editor tools as 500
 * `ai_failed` in under a second. That was the probe's fault: it posted a made-up
 * `{ profile, language }` envelope, while each flow declares its own flat zod
 * schema, so every call died in validation before reaching a model. A test that
 * fails identically for every case is usually testing itself.
 *
 * These inputs are copied from the flows' OWN schemas. Run locally against
 * .env.production.local, because the question is whether PRODUCTION's keys can
 * reach a model — a local dev key answers a different question.
 */
import 'dotenv/config';

const { cvV2GenerateSummary } = await import('../src/ai/flows/cv-v2-generate-summary.ts');
const { cvV2SuggestSkills } = await import('../src/ai/flows/cv-v2-suggest-skills.ts');
const { cvV2TranslateText } = await import('../src/ai/flows/cv-v2-translate-text.ts');

async function run(label: string, fn: () => Promise<unknown>) {
  const t = Date.now();
  try {
    const r = await fn();
    console.log(`OK   ${label} (${((Date.now() - t) / 1000).toFixed(0)}s) ${JSON.stringify(r).slice(0, 130)}`);
  } catch (e) {
    console.log(`FAIL ${label} (${((Date.now() - t) / 1000).toFixed(0)}s) ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`);
  }
}

await run('generate-summary', () => cvV2GenerateSummary({
  fullNameEn: 'Maha Nawar', fullNameAr: 'مها نوار',
  jobTitleEn: 'Civil Engineer', jobTitleAr: 'مهندسة مدنية',
  yearsOfExperience: 20,
  experiences: [{
    jobTitle: 'Project Coordinator', company: 'Al-Tabarak', yearsAtRole: 7,
    topAccomplishments: ['Coordinated site works across contractors'],
  }],
  topSkills: ['AutoCAD', 'Primavera'],
} as never));

await run('suggest-skills', () => cvV2SuggestSkills({
  jobTitleEn: 'Civil Engineer', jobTitleAr: 'مهندسة مدنية',
  experiences: [{ jobTitle: 'Project Coordinator', company: 'Al-Tabarak', responsibilities: ['Coordinated site works'] }],
  existingSkills: ['AutoCAD'],
} as never));

await run('translate', () => cvV2TranslateText({
  text: 'Prepared shop drawings and material submittals',
  from: 'en', to: 'ar', fieldKind: 'bullet',
} as never));

process.exit(0);
