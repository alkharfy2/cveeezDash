/**
 * Exercise the editor's AI tools by calling their ROUTES, not their panels.
 *
 *   npx tsx scripts/e2e-editor-tools.ts <email> <password> <taskDocId>
 *
 * The full browser sweep reported all six as "button not found" or "no API
 * call", and both readings were wrong: the panels open fine, the model call
 * fires from a second click inside them, and my selector kept pressing the
 * dashboard sidebar instead. Chasing panel internals tests the selector.
 *
 * These tools ARE their routes — /api/cv-v2/ai with a mode. Calling them with
 * the page's own token tests what the moderator's click would test, and answers
 * the question that actually matters after unpinning a retired model from
 * eleven flows: does each one reach a model that answers?
 */

import fs from 'fs';
import path from 'path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE || 'https://cveeez-dashboard.vercel.app';
const OUT = path.join(__dirname, '..', '.e2e-out');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function chromePath(): string {
  const c = [
    `${process.env['ProgramFiles']}/Google/Chrome/Application/chrome.exe`,
    `${process.env['LOCALAPPDATA']}/Google/Chrome/Application/chrome.exe`,
  ].find((p) => { try { return fs.existsSync(p); } catch { return false; } });
  if (!c) throw new Error('no Chrome found');
  return c;
}

async function main() {
  const [, , taskId] = process.argv.slice(2);
  const browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: false,
    defaultViewport: { width: 1400, height: 900 },
    userDataDir: path.join(OUT, 'chrome-profile'),
    args: ['--no-sandbox'],
    protocolTimeout: 300_000,
  });
  const page = await browser.newPage();

  try {
    // Load the CV page so the document exists and the session is warm, then
    // drive the routes from inside it — same origin, same token, no UI to fight.
    await page.goto(`${BASE}/dashboard/tasks/${taskId}/cv`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await sleep(20_000);

    const results = await page.evaluate(async (task: string) => {
      const out: string[] = [];

      // The page's own fetch already carries the session; api-client adds the
      // bearer token from the live Auth instance for same-origin calls.
      const token = await new Promise<string | null>((resolve) => {
        const req = indexedDB.open('firebaseLocalStorageDb');
        req.onerror = () => resolve(null);
        req.onsuccess = () => {
          try {
            const all = req.result
              .transaction('firebaseLocalStorage')
              .objectStore('firebaseLocalStorage')
              .getAll();
            all.onsuccess = () => {
              const rec = all.result.find(
                (x: { value?: { stsTokenManager?: { accessToken?: string } } }) =>
                  x?.value?.stsTokenManager?.accessToken,
              );
              resolve(rec?.value?.stsTokenManager?.accessToken ?? null);
            };
            all.onerror = () => resolve(null);
          } catch { resolve(null); }
        };
      });
      if (!token) return ['no ID token — cannot call staff routes'];

      // Fetch the document the tools operate on.
      const created = await fetch('/api/cv/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ taskId: task }),
      }).then((r) => r.json()).catch(() => null);
      const document = created?.document;
      const profile = document?.profile;
      if (!profile) return ['could not load a CV document for this task'];

      const call = async (label: string, body: Record<string, unknown>) => {
        const t0 = Date.now();
        try {
          const res = await fetch('/api/cv-v2/ai', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify(body),
          });
          const secs = ((Date.now() - t0) / 1000).toFixed(0);
          const text = await res.text();
          // A body is the difference between "it answered" and "it 200'd with
          // nothing", which is a distinction this feature has needed all day.
          out.push(`${res.status} ${label} (${secs}s) ${res.ok ? `${text.length}b` : text.slice(0, 120)}`);
        } catch (e) {
          out.push(`ERR ${label}: ${e instanceof Error ? e.message : String(e)}`);
        }
      };

      // Flow names and the { flow, input } envelope come from the route's own
      // FLOWS registry — guessing them produced 400 unknown_flow, which reads
      // exactly like a broken tool.
      await call('generate-summary', { flow: 'generate-summary', input: { profile, language: 'en' } });
      await call('suggest-skills', { flow: 'suggest-skills', input: { profile, language: 'en' } });
      await call('cover-letter', { flow: 'cover-letter', input: { profile, language: 'en', jobTitle: 'Engineer', companyName: 'ACME' } });
      await call('audit', { flow: 'audit', input: { profile, document, language: 'en' } });
      await call('ats-match', { flow: 'ats-match', input: { profile, jobDescription: 'Senior engineer, project coordination, AutoCAD', language: 'en' } });
      await call('translate', { flow: 'translate', input: { text: 'Prepared shop drawings and material submittals', targetLanguage: 'ar' } });

      return out;
    }, taskId);

    console.log('\n══ EDITOR AI ROUTES ══');
    results.forEach((r) => console.log(`  ${r}`));
  } catch (e) {
    console.error('FAILED:', e instanceof Error ? e.message : e);
  } finally {
    await browser.close().catch(() => {});
  }
}

main().then(() => process.exit(0));
