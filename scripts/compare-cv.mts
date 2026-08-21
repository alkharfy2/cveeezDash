/**
 * What did we LOSE from the client's own CV, and what did we add?
 *
 *   npx tsx scripts/compare-cv.mts <original.pdf> <ours.pdf>
 *
 * Eyeballing two PDFs catches layout problems and misses content ones. A
 * dropped qualification, an employer that never made it across, a certification
 * quietly absent — those look like nothing at all on a page that is otherwise
 * well laid out, and they are the failures a client actually complains about.
 *
 * So this compares CONTENT: every meaningful token in the source that does not
 * appear in ours, and vice versa. Deliberately crude — it reports candidates
 * for a human to judge, it does not decide.
 */
import fs from 'fs';
import path from 'path';

const { extractPDFText } = await import('../src/services/cv-import/pdf-text-extractor.ts');

const [srcPath, oursPath] = process.argv.slice(2);
if (!srcPath || !oursPath) {
  console.error('usage: npx tsx scripts/compare-cv.mts <original.pdf> <ours.pdf>');
  process.exit(1);
}

const read = async (p: string) => (await extractPDFText(fs.readFileSync(path.resolve(p)))).text;
const [src, ours] = await Promise.all([read(srcPath), read(oursPath)]);

/** Words worth tracking: names, numbers, employers — not glue. */
const STOP = new Set([
  'and', 'the', 'for', 'with', 'from', 'that', 'this', 'are', 'was', 'were', 'has',
  'have', 'had', 'not', 'all', 'any', 'his', 'her', 'their', 'its', 'into', 'over',
  'under', 'between', 'using', 'used', 'per', 'via', 'other', 'more', 'such', 'also',
]);
const tokens = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .split(/[^a-z0-9؀-ۿ]+/)
      .filter((w) => w.length > 3 && !STOP.has(w)),
  );

const a = tokens(src);
const b = tokens(ours);
const missing = [...a].filter((w) => !b.has(w));
const added = [...b].filter((w) => !a.has(w));

console.log(`source: ${src.length} chars, ${a.size} terms`);
console.log(`ours:   ${ours.length} chars, ${b.size} terms`);
console.log(`\n══ IN THE CLIENT'S CV, NOT IN OURS (${missing.length}) ══`);
console.log(missing.slice(0, 80).join('  '));
console.log(`\n══ IN OURS, NOT IN THE CLIENT'S CV (${added.length}) ══`);
console.log('Anything here that is a FACT rather than a rephrasing is fabrication.');
console.log(added.slice(0, 80).join('  '));
process.exit(0);
