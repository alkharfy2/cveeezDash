/** Fetch a staff-only JSON route from inside a logged-in browser session. */
import fs from 'fs'; import path from 'path'; import puppeteer from 'puppeteer-core';
const BASE = 'https://cveeez-dashboard.vercel.app';
const OUT = path.join(__dirname, '..', '.e2e-out');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const exe = [`${process.env['ProgramFiles']}/Google/Chrome/Application/chrome.exe`,
    `${process.env['LOCALAPPDATA']}/Google/Chrome/Application/chrome.exe`]
    .find((p) => { try { return fs.existsSync(p); } catch { return false; } })!;
  const b = await puppeteer.launch({ executablePath: exe, headless: false,
    userDataDir: path.join(OUT, 'chrome-profile'), args: ['--no-sandbox'], protocolTimeout: 240_000 });
  const page = await b.newPage();
  await page.goto(`${BASE}/dashboard`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await sleep(9_000);
  const out = await page.evaluate(async (route) => {
    const res = await fetch(route, { credentials: 'include' });
    return { status: res.status, body: (await res.text()).slice(0, 1800) };
  }, process.argv[2] || '/api/cv/ai-health');
  console.log(out.status); console.log(out.body);
  await b.close();
})().then(() => process.exit(0));
