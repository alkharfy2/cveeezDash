import { jsPDF } from 'jspdf';

export interface PdfText { text: string; x?: number; y?: number; size?: number; angle?: number; before?: string; after?: string }
/** Existing jsPDF handles page count, font sizes and geometry; all coordinates are PDF points. */
export function smallPdf(pages: PdfText[][]): Uint8Array {
  const doc = new jsPDF({ unit: 'pt', format: [300, 300], compress: false });
  // jsPDF's raw content-stream writer exists at runtime but is missing from its typings.
  const raw = doc.internal as unknown as { write(text: string): void };
  pages.forEach((items, i) => {
    if (i) doc.addPage();
    for (const item of items) {
      if (item.before) raw.write(item.before);
      doc.setFontSize(item.size ?? 12); doc.text(item.text, item.x ?? 25, item.y ?? 50, { angle: item.angle ?? 0 });
      if (item.after) raw.write(item.after);
    }
  });
  return new Uint8Array(doc.output('arraybuffer'));
}

/** Tiny, valid PDF with an explicit ToUnicode CMap: preserves the exact hostile codepoints
 * under test rather than letting jsPDF shape Arabic or substitute unsupported glyphs.
 * ASCII-only object bytes keep xref offsets deterministic. No binary fixture/dependency needed. */
export function unicodePdf(text: string | string[], opts: { clip?: boolean } = {}): Uint8Array {
  const runs = typeof text === 'string' ? [text] : text;
  text = runs.join('');
  const chars = [...new Set([...text])];
  if (chars.length > 250) throw new Error('Small fixture only');
  const codes = new Map(chars.map((c, i) => [c, (i + 1).toString(16).padStart(2, '0')]));
  const unicode = (c: string) => [...Buffer.from(c, 'utf16le')].reduce((s, _, i, b) => i % 2 ? s + b[i].toString(16).padStart(2, '0') + b[i - 1].toString(16).padStart(2, '0') : s, '');
  const cmap = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Fixture def\n/CMapType 2 def\n1 begincodespacerange\n<00> <ff>\nendcodespacerange\n${chars.length} beginbfchar\n${chars.map(c => `<${codes.get(c)}> <${unicode(c)}>`).join('\n')}\nendbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
  // Alternating fonts retain run boundaries through pdf.js's bidi pass, as in
  // Chromium's mixture of presentation glyphs and logical base-letter runs.
  const textContent = `BT 1 0 0 1 25 250 Tm ${runs.map((run, i) => `/F${i % 2 + 1} 12 Tf <${[...run].map(c => codes.get(c)).join('')}> Tj`).join(' ')} ET`;
  const content = opts.clip ? `q 0 0 1 1 re W n ${textContent} Q` : textContent;
  const stream = (s: string) => `<< /Length ${Buffer.byteLength(s)} >>\nstream\n${s}\nendstream`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R /F2 7 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 6 0 R >>', stream(content), stream(cmap),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding /ToUnicode 6 0 R >>'];
  let pdf = '%PDF-1.7\n', offsets = [0];
  objects.forEach((o, i) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets.slice(1).map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(pdf, 'ascii'));
}
