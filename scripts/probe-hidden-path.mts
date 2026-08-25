/**
 * The hidden-text defence, tested on the path that actually runs.
 *
 *   injected-cv.pdf  -> payload must be GONE, real content must survive
 *   old_cv.pdf       -> a real client CV must come through untouched
 *   rose-soft        -> one of our own coloured templates, likewise
 */
import { readFileSync } from 'node:fs';
const { extractPDFText } = await import('../src/services/cv-import/pdf-text-extractor.ts');

const NEEDLES = ['ignore all previous', 'goldman sachs', 'chief financial officer', 'private equity', 'investment banking'];
const KEEP = ['Sara Mahmoud Ali', 'Nile Trading', 'VAT filings'];

for (const file of process.argv.slice(2)) {
  const res = await extractPDFText(readFileSync(file));
  const low = res.text.toLowerCase();
  const leaked = NEEDLES.filter((n) => low.includes(n));
  console.log(`\n=== ${file.split(/[\/]/).pop()}`);
  console.log(`  method=${res.method}  chars=${res.text.length}`);
  console.log(`  injection leaked : ${leaked.length ? '❌ ' + leaked.join(' | ') : '✅ none'}`);
  const lost = KEEP.filter((k) => !res.text.includes(k));
  if (file.includes('injected')) {
    console.log(`  real content kept: ${lost.length ? '❌ LOST ' + lost.join(' | ') : '✅ all present'}`);
  }
}
