// Local visual check only: npx tsx scripts/sanad-render-master.mts. No services/credentials/env files.
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
// Explicit CJS loading also works under Node 26's native TypeScript/tsx interop.
const require = createRequire(import.meta.url);
const { allowGuardedChildProcess } = require('../src/lib/__tests__/sanad-test-guard.ts') as typeof import('../src/lib/__tests__/sanad-test-guard');
const { MASTER_CV_FIXTURES } = require('../src/lib/sanad/cv/fixtures.ts') as typeof import('../src/lib/sanad/cv/fixtures');
const { masterFromRaw, MASTER_PROMPT_VERSION } = require('../src/lib/sanad/cv/extract-master.ts') as typeof import('../src/lib/sanad/cv/extract-master');
const { renderMasterPdf } = require('../src/lib/sanad/cv/render-master.ts') as typeof import('../src/lib/sanad/cv/render-master');

if (process.env.CI) throw new Error('Local visual check only; never run in CI');
allowGuardedChildProcess();
// Disallow all application HTTP requests. Chromium's content/fonts are embedded; there are no images.
globalThis.fetch = async () => { throw new Error('Network disabled for synthetic master renders'); };
const directory = resolve('.tmp/sanad-masters');
await mkdir(directory, { recursive: true });
for (const fixture of MASTER_CV_FIXTURES) {
  const result = masterFromRaw(fixture.golden, { kinds: ['text'], textLayer: true, promptVersion: MASTER_PROMPT_VERSION }, fixture.text, true);
  if (!result.ok) throw new Error(`Invalid synthetic fixture ${fixture.id}`);
  const lang = result.master.lang === 'ar' ? 'ar' : 'en';
  const rendered = await renderMasterPdf(result.master, { lang, years: fixture.years, nowMs: Date.now() });
  await writeFile(resolve(directory, `${fixture.id}.pdf`), rendered.pdf);
  process.stdout.write(`${fixture.id}: ${rendered.pages} pages; squeezed=${rendered.squeezed}; overPageLimit=${rendered.overPageLimit}\n`);
}
