/**
 * Run BOTH write-route stages on the ACTUAL task text, then verify the result.
 *
 *   DOTENV_CONFIG_PATH=.env.production.local npx tsx scripts/probe-real.mts
 *
 * Answers in ~60 s, without a deploy, the questions that cost this feature a
 * whole day of guessing: does the primary model path work for THESE keys, how
 * long does each stage really take, and — since a proposal is only applied when
 * nothing is flagged — what does the fabrication checker object to?
 *
 * Point it at .env.production.local. The local key is an older one that can
 * still call retired models, so it answers a different question than the one
 * production is asking.
 */
import 'dotenv/config'; // DOTENV_CONFIG_PATH selects which env file
import fs from 'fs';

const raw = fs.readFileSync('.e2e-out/raw-text.txt', 'utf8');
const { structureCvFromText } = await import('../src/ai/flows/cv-structure-from-text.ts');
const { writeCvContent } = await import('../src/ai/flows/cv-write-content.ts');
const { verifyNoFabrication } = await import('../src/lib/cv-v2/ai/verify-no-fabrication.ts');

let t = Date.now();
const s = await structureCvFromText({ rawText: raw, language: 'en', targetJobTitle: 'Project Coordinator' });
console.log(`STRUCTURE: ${((Date.now() - t) / 1000).toFixed(1)}s ->`, s ? `${s.experiences?.length} roles, ${s.skills?.length} skills` : 'NULL');
if (!s) process.exit(0);

const roles = (s.experiences || []).slice(0, 10).map((e, i) => ({
  id: `r${i}`,
  jobTitle: e.jobTitle ?? null,
  company: e.company ?? null,
  startDate: e.startDate ?? null,
  endDate: e.endDate ?? null,
  existing: (e.responsibilities || []).filter(Boolean).map(String).slice(0, 6),
}));

t = Date.now();
const w = await writeCvContent({
  fullName: s.fullName || '',
  jobTitle: s.jobTitle || '',
  language: 'en',
  roles,
  existingSkills: (s.skills || []).map(String).slice(0, 60),
  sourceText: raw,
});
console.log(`WRITE:     ${((Date.now() - t) / 1000).toFixed(1)}s ->`, w ? 'ok' : 'NULL');
if (!w) process.exit(0);

// The proposal is auto-applied ONLY when nothing is flagged, so what the
// checker objects to is what decides whether a rewrite ever reaches a client.
const verdict = verifyNoFabrication({
  sourceText: raw,
  knownEntities: roles.map((r) => r.company || '').filter(Boolean),
  knownRoleIds: roles.map((r) => r.id),
  rolesWithCompany: new Set(roles.filter((r) => !!r.company).map((r) => r.id)),
  knownRoles: roles.map((r) => ({ id: r.id, jobTitle: r.jobTitle, startDate: r.startDate, endDate: r.endDate })),
  knownBulletCounts: Object.fromEntries(roles.map((r) => [r.id, r.existing.length])),
  output: w,
});
console.log(`VIOLATIONS: ${verdict.violations.length}`);
for (const v of verdict.violations.slice(0, 12)) {
  console.log('  -', typeof v === 'string' ? v : JSON.stringify(v).slice(0, 240));
}
process.exit(0);
