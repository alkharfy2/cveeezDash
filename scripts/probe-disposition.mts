/**
 * Does the header survive a real Headers object? The failure was thrown BY the
 * Headers API, so nothing short of handing it to one proves the fix.
 */
const build = (rawName: string, preset: string, language: string) => {
  const base = `${rawName}-${preset}-${language}`;
  const asciiBase = base.replace(/[^\w-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '')
    || `cv-${preset}-${language}`;
  const utf8Name = encodeURIComponent(`${base}.pdf`);
  return `attachment; filename="${asciiBase}.pdf"; filename*=UTF-8''${utf8Name}`;
};

const OLD = (rawName: string, preset: string, language: string) =>
  `attachment; filename="${rawName.replace(/[^\w؀-ۿ-]+/g, '-')}-${preset}-${language}.pdf"`;

for (const name of ['سارة أحمد', 'مروة محمد عبد العزيز', 'Sara Ahmed', 'محمد Ali حسين']) {
  for (const [label, make] of [['before', OLD], ['after ', build]] as const) {
    try {
      const h = new Headers();
      h.set('Content-Disposition', make(name, 'classic-professional', 'ar'));
      console.log(`${label} ✅  ${name.padEnd(22)} -> ${h.get('Content-Disposition')!.slice(0, 62)}`);
    } catch (e) {
      console.log(`${label} ❌  ${name.padEnd(22)} -> ${(e as Error).message.slice(0, 72)}`);
    }
  }
}
