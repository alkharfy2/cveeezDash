/**
 * #4 from the adversarial review: is white text a reliable "hidden" signal, or
 * do legitimate designer templates paint the name white on a coloured band?
 *
 * Runs pdf2json directly and reports every run isHiddenRun() would DELETE.
 */
import { readFileSync } from 'node:fs';

const { default: PDFParser } = await import('pdf2json');

const files = process.argv.slice(2);

for (const file of files) {
  const buf = readFileSync(file);
  const data: any = await new Promise((resolve, reject) => {
    const p = new (PDFParser as any)(null, true);
    p.on('pdfParser_dataError', (e: any) => reject(new Error(e?.parserError?.message || 'fail')));
    p.on('pdfParser_dataReady', resolve);
    p.parseBuffer(buf);
  });

  const pages = data?.Pages || data?.formImage?.Pages || [];
  let total = 0;
  const dropped: string[] = [];
  const fillColors = new Set<number>();

  for (const page of pages) {
    for (const f of page.Fills || []) fillColors.add(f.clr);
    for (const t of page.Texts || []) {
      const runs = (t.R || []);
      for (const r of runs) {
        total++;
        const size = r?.TS?.[1];
        const white = t.clr === 1 || r.clr === 1;
        const tiny = typeof size === 'number' && size > 0 && size < 6;
        if (white || tiny) {
          dropped.push(`${white ? 'WHITE' : 'TINY '} size=${size} :: ${decodeURIComponent(r.T || '').slice(0, 60)}`);
        }
      }
    }
  }

  console.log(`\n=== ${file}`);
  console.log(`runs: ${total} | would DROP: ${dropped.length} | fill colours on page: [${[...fillColors].join(', ')}]`);
  for (const d of dropped.slice(0, 12)) console.log('   ', d);
  if (dropped.length > 12) console.log(`    … ${dropped.length - 12} more`);
}
