/** Synthetic Unicode text layer: PDF.js applies bidi ordering without repairing glyph order.
 * No font file, browser, disk fixture, customer data, or provider is involved. */
export function arabicTextLayerPdf(): Uint8Array {
  const lines = ['يستخدم', 'محاسب تجريبي', 'شخصية افتراضية'];
  const chars = [...new Set(lines.join(''))];
  const code = (c: string) => (65 + chars.indexOf(c)).toString(16).padStart(2, '0');
  const unicode = (text: string) => [...text].map(c => c.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  const cmap = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Synthetic def /CMapType 2 def
1 begincodespacerange <00> <FF> endcodespacerange
${chars.length} beginbfchar
${chars.map(char => `<${code(char)}> <${unicode(char)}>`).join('\n')}
endbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
  const content = lines.map((line, i) => `BT /F1 14 Tf 40 ${740 - i * 30} Td <${[...line].map(code).join('')}> Tj ET`).join('\n');
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count 1 /Kids [6 0 R] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 5 0 R >>',
    '<< >>',
    `<< /Length ${Buffer.byteLength(cmap)} >>\nstream\n${cmap}\nendstream`,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 7 0 R >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = Buffer.byteLength(pdf); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; return offset;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
    + offsets.map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')
    + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(Buffer.from(pdf));
}
