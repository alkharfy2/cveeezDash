/** What did the hidden-text scan add to a real import? */
import { readFileSync } from 'node:fs';
const { extractPDFText } = await import('../src/services/cv-import/pdf-text-extractor.ts');

for (const f of process.argv.slice(2)) {
  const buf = readFileSync(f);
  const t0 = Date.now();
  const res = await extractPDFText(buf);
  console.log(`${(f.split(/[\/]/).pop() || '').padEnd(50)} ${String(Date.now() - t0).padStart(6)} ms  (${res.method}, ${res.text.length} chars)`);
}
