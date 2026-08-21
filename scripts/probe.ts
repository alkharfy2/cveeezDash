/**
 * Call a staff-only JSON route with a real Firebase ID token.
 *
 * The app authenticates with `Authorization: Bearer <idToken>`, so a plain
 * cookie fetch from the page is refused. This pulls the token the same way
 * api-client does — from the live Auth instance — and calls the route with it.
 */
import fs from 'fs'; import path from 'path'; import puppeteer from 'puppeteer-core';
const BASE = 'https://cveeez-dashboard.vercel.app';
const OUT = path.join(__dirname, '..', '.e2e-out');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const exe = [`${process.env['ProgramFiles']}/Google/Chrome/Application/chrome.exe`,
    `${process.env['LOCALAPPDATA']}/Google/Chrome/Application/chrome.exe`]
    .find((p) => { try { return fs.existsSync(p); } catch { return false; } })!;
  const b = await puppeteer.launch({ executablePath: exe, headless: false,
    userDataDir: path.join(OUT, 'chrome-profile'), args: ['--no-sandbox'], protocolTimeout: 300_000 });
  const page = await b.newPage();
  await page.goto(`${BASE}/dashboard`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await sleep(10_000);

  const route = process.argv[2] || '/api/cv/ai-health';
  const out = await page.evaluate(async (r) => {
    // The app keeps its Firebase token in IndexedDB; the SDK on the page can
    // mint a fresh one, but it is not on `window`. Read the persisted record.
    const token = await new Promise<string | null>((resolve) => {
      const req = indexedDB.open('firebaseLocalStorageDb');
      req.onerror = () => resolve(null);
      req.onsuccess = () => {
        try {
          const db = req.result;
          const store = db.transaction('firebaseLocalStorage').objectStore('firebaseLocalStorage');
          const all = store.getAll();
          all.onsuccess = () => {
            const rec = all.result.find((x: { value?: { stsTokenManager?: { accessToken?: string } } }) =>
              x?.value?.stsTokenManager?.accessToken);
            resolve(rec?.value?.stsTokenManager?.accessToken ?? null);
          };
          all.onerror = () => resolve(null);
        } catch { resolve(null); }
      };
    });
    if (!token) return { status: 0, body: 'no ID token found in IndexedDB' };
    const res = await fetch(r, { headers: { Authorization: `Bearer ${token}` } });
    return { status: res.status, body: (await res.text()).slice(0, 2000) };
  }, route);

  console.log(out.status);
  console.log(out.body);
  await b.close();
})().then(() => process.exit(0));
