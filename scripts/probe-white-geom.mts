/** Where do the white runs sit relative to the coloured fills? */
import { readFileSync } from 'node:fs';
const { default: PDFParser } = await import('pdf2json');

for (const file of process.argv.slice(2)) {
  const data: any = await new Promise((resolve, reject) => {
    const p = new (PDFParser as any)(null, true);
    p.on('pdfParser_dataError', (e: any) => reject(new Error('fail')));
    p.on('pdfParser_dataReady', resolve);
    p.parseBuffer(readFileSync(file));
  });
  console.log(`\n=== ${file}`);
  for (const page of (data?.Pages || [])) {
    const fills = (page.Fills || []).map((f: any) => ({ x: f.x, y: f.y, w: f.w, h: f.h, clr: f.clr, oc: f.oc }));
    console.log('  FILLS:', JSON.stringify(fills).slice(0, 400));
    const whites = (page.Texts || []).filter((t: any) => t.clr === 1 || (t.R || []).some((r: any) => r.clr === 1));
    for (const t of whites.slice(0, 8)) {
      const txt = decodeURIComponent((t.R?.[0]?.T) || '').slice(0, 34);
      const over = fills.find((f: any) => f.clr !== 1 && t.x >= f.x && t.x <= f.x + f.w && t.y >= f.y && t.y <= f.y + f.h);
      console.log(`   white @ (${t.x?.toFixed(2)}, ${t.y?.toFixed(2)}) onColouredFill=${over ? 'YES clr=' + over.clr : 'NO'} :: ${txt}`);
    }
  }
}
