/** Time BOTH write-route stages on the ACTUAL task text, not a toy fixture. */
import 'dotenv/config'; // DOTENV_CONFIG_PATH=.env.local supplies the keys
import fs from 'fs';
const raw = fs.readFileSync('.e2e-out/raw-text.txt', 'utf8');
const { structureCvFromText } = await import('../src/ai/flows/cv-structure-from-text.ts');
const { writeCvContent } = await import('../src/ai/flows/cv-write-content.ts');

let t = Date.now();
const s = await structureCvFromText({ rawText: raw, language: 'en', targetJobTitle: 'Project Coordinator' });
console.log(`STRUCTURE: ${((Date.now() - t) / 1000).toFixed(1)}s ->`, s ? `${s.experiences?.length} roles, ${s.skills?.length} skills` : 'NULL');
if (!s) process.exit(0);

const roles = (s.experiences || []).slice(0, 10).map((e, i) => ({
  id: `r${i}`, jobTitle: e.jobTitle ?? null, company: e.company ?? null,
  startDate: e.startDate ?? null, endDate: e.endDate ?? null,
  existing: (e.responsibilities || []).filter(Boolean).map(String).slice(0, 6),
}));
t = Date.now();
const w = await writeCvContent({
  fullName: s.fullName || '', jobTitle: s.jobTitle || '', language: 'en',
  roles, existingSkills: (s.skills || []).map(String).slice(0, 60), sourceText: raw,
});
console.log(`WRITE:     ${((Date.now() - t) / 1000).toFixed(1)}s ->`, w ? 'ok' : 'NULL');
process.exit(0);
