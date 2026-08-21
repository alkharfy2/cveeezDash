/**
 * Run ONLY the harvest button, and apply its report.
 *
 *   npx tsx scripts/e2e-harvest.ts <email> <password> <taskDocId>
 *
 * Split out of the full sweep because verifying a harvest fix should not cost
 * eight minutes of AI calls — and because the first attempt at verifying one
 * ran against a build that had not finished deploying, which looks exactly
 * like a fix that did not work.
 */

import fs from 'fs';
import path from 'path';
import puppeteer, { type Page } from 'puppeteer-core';

const BASE = process.env.E2E_BASE || 'https://cveeez-dashboard.vercel.app';
const OUT = path.join(__dirname, '..', '.e2e-out');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function chromePath(): string {
  const c = [
    // Forward slashes on purpose: Node accepts them on Windows, and they
    // survive being written through a shell heredoc, which ate the backslashes
    // and silently produced "C:\Program FilesGoogleChrome…".
    `${process.env['ProgramFiles']}/Google/Chrome/Application/chrome.exe`,
    `${process.env['ProgramFiles(x86)']}/Google/Chrome/Application/chrome.exe`,
    `${process.env['LOCALAPPDATA']}/Google/Chrome/Application/chrome.exe`,
  ].find((p) => { try { return fs.existsSync(p); } catch { return false; } });
  if (!c) throw new Error('no Chrome found');
  return c;
}

async function main() {
  const [email, password, taskId] = process.argv.slice(2);
  const browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: false,
    defaultViewport: { width: 1500, height: 950 },
    userDataDir: path.join(OUT, 'chrome-profile'),
    args: ['--no-sandbox'],
    // The harvest reads a PDF through a model; the default 30s protocol timeout
    // fires mid-run and reports an empty result that looks like a broken button.
    protocolTimeout: 240_000,
  });
  // Delete last run's report FIRST. Reading a stale one silently reported
  // another client's data as this client's — the single most dangerous kind of
  // wrong answer a test can give.
  fs.rmSync(path.join(OUT, 'harvest-report.json'), { force: true });

  const page: Page = await browser.newPage();
  const calls: string[] = [];
  /**
   * The report body, not just the status.
   *
   * A run that reads no file still returns 200 with the task's own old values
   * pre-selected, which is indistinguishable from a successful harvest by
   * looking at the dialog — and it is exactly what happened. The report carries
   * `notices` (why a file was skipped) and a `source` per candidate, which is
   * the difference between "the fix did not deploy" and "the extractor threw".
   */
  interface HarvestReport {
    candidates?: Record<string, { value: string; source: string; origin: string }[]>;
    notices?: { level: string; message: string }[];
    stats?: Record<string, unknown>;
  }
  // A one-element box rather than a `let`. Control-flow analysis cannot see the
  // async response listener assigning it, so it narrows the binding to `null`
  // and every read below becomes an error on type `never`.
  const captured: { report: HarvestReport | null } = { report: null };

  page.on('response', async (r) => {
    const u = r.url();
    if (!u.includes('/api/cv/harvest')) return;
    calls.push(`${r.status()} ${u.replace(BASE, '').split('?')[0]}`);
    if (u.endsWith('/api/cv/harvest') && r.status() === 200) {
      const body = await r.json().catch(() => null);
      if (body?.report) captured.report = body.report;
    }
  });

  try {
    await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await sleep(6_000);
    if (page.url().includes('/login')) {
      const fill = (sel: string, val: string) =>
        page.evaluate((s, v) => {
          const el = document.querySelector(s) as HTMLInputElement;
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, v);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }, sel, val);
      await page.waitForSelector('input[type="email"]', { timeout: 30_000 });
      await sleep(2_000);
      await fill('input[type="email"]', email);
      await fill('input[type="password"]', password);
      await page.click('button[type="submit"]');
      for (let i = 0; i < 40 && page.url().includes('/login'); i++) await sleep(1_000);
    }

    await page.goto(`${BASE}/dashboard/tasks/${taskId}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await sleep(12_000);

    const opened = await page.evaluate(() => {
      const b = [...document.querySelectorAll('button, a')].find((e) => (e.textContent || '').includes('اسحب البيانات'));
      if (!b) return false;
      (b as HTMLElement).click();
      return true;
    });
    console.log('harvest button:', opened);
    await sleep(120_000); // reads the PDF through a model — genuinely slow
    await page.screenshot({ path: path.join(OUT, 'harvest-report.png') as `${string}.png` });

    // Read the report's own field values. The whole question is WHAT was
    // extracted, and a screenshot only shows the two fields that happen to be
    // scrolled into view.
    const fields = await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]') || document.body;
      return [...dialog.querySelectorAll('textarea, input[type="text"]')]
        .map((el) => (el as HTMLInputElement).value)
        .filter((v) => v && v.trim().length > 1);
    });
    console.log('\n══ EXTRACTED VALUES ══');
    fields.forEach((v) => console.log(`  • ${v.replace(/\n/g, '\n    ')}`));

    // Written to disk as well as printed: the interesting values are long, and
    // reading them through a terminal tail has twice now cut off the exact
    // field the run was checking.
    if (captured.report) {
      fs.writeFileSync(path.join(OUT, 'harvest-report.json'), JSON.stringify(captured.report, null, 2));
      console.log('full report ->', path.join(OUT, 'harvest-report.json'));
    }

    // The diagnosis lives here, not in the dialog.
    const rep = captured.report;
    if (rep) {
      console.log('\n══ STATS ══');
      console.log(' ', JSON.stringify(rep.stats));
      console.log('\n══ NOTICES ══');
      (rep.notices || []).forEach((n) => console.log(`  [${n.level}] ${n.message}`));
      console.log('\n══ WHERE EACH VALUE CAME FROM ══');
      for (const [field, cands] of Object.entries(rep.candidates || {})) {
        const srcs = cands.map((c) => c.source).join(', ');
        console.log(`  ${field.padEnd(20)} ${srcs}`);
      }
    } else {
      console.log('\n(no report body captured)');
    }

    // Apply the report, which is what writes the fields back onto the task.
    const applied = await page.evaluate(() => {
      // "احفظ في المهمة" — matched anywhere, not anchored. An earlier anchored
      // pattern missed it because the word starts with the alif of the
      // imperative, and the run silently saved nothing.
      const b = [...document.querySelectorAll('button')]
        .find((e) => /احفظ|طبّق|طبق|اعتمد/.test((e.textContent || '').trim()));
      if (!b) return null;
      (b as HTMLElement).click();
      return (b.textContent || '').trim();
    });
    console.log('applied via:', applied ?? '(no apply button found)');
    await sleep(12_000);
    await page.screenshot({ path: path.join(OUT, 'harvest-applied.png') as `${string}.png` });
    console.log('harvest calls:', calls.join(', ') || '(none)');
  } catch (e) {
    console.error('FAILED:', e instanceof Error ? e.message : e);
  } finally {
    await browser.close().catch(() => {});
  }
}

main().then(() => process.exit(0));
