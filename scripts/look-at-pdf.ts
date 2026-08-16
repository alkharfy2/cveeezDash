/**
 * Open a PDF in Chrome and screenshot it, so a human (or I) can SEE it.
 *
 *   npx tsx scripts/look-at-pdf.ts <file.pdf>
 *
 * Byte-level checks are indirect: "no Arabic face in /BaseFont" strongly
 * suggests tofu, but a subsetted or CID-keyed font can be named anything, and
 * declaring a client-facing document broken on a heuristic is how you spend a
 * day fixing something that was fine. This renders the actual page.
 */

import fs from 'fs';
import path from 'path';
import puppeteer from 'puppeteer-core';

function chromePath(): string {
  const c = [
    `${process.env['ProgramFiles']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['LOCALAPPDATA']}\\Google\\Chrome\\Application\\chrome.exe`,
  ].find((p) => { try { return fs.existsSync(p); } catch { return false; } });
  if (!c) throw new Error('no Chrome found');
  return c;
}

async function main() {
  const file = process.argv[2];
  if (!file || !fs.existsSync(file)) {
    console.error('usage: npx tsx scripts/look-at-pdf.ts <file.pdf>');
    process.exit(1);
  }
  const abs = path.resolve(file);
  const out = path.join(path.dirname(abs), `${path.basename(abs, '.pdf')}-page.png`);

  const browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: false,
    defaultViewport: { width: 1000, height: 1400 },
    args: ['--no-sandbox'],
  });
  const page = await browser.newPage();
  // Chrome's built-in viewer renders with the PDF's own embedded fonts, which
  // is the point: a system font substituted by some other reader would hide
  // exactly the failure being looked for.
  await page.goto(`file:///${abs.replace(/\\/g, '/')}#zoom=100`, { waitUntil: 'networkidle2', timeout: 60_000 });
  await new Promise((r) => setTimeout(r, 6_000));
  await page.screenshot({ path: out as `${string}.png` });
  console.log(out);
  await browser.close();
}

main().then(() => process.exit(0));
