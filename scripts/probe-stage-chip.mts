/** فحص مركّز: هل شارة المرحلة بترسم في لوحة المحادثة؟ (فتح بالرابط المباشر) */
import { mkdirSync } from 'node:fs';
import nextEnv from '@next/env';
nextEnv.loadEnvConfig(process.cwd(), true, { info: () => {}, error: console.error });
import puppeteer from 'puppeteer-core';

const BASE = process.env.PROBE_BASE_URL || 'https://cveeez-dashboard.vercel.app';
const CHROME = process.env.PROBE_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
mkdirSync('probe-shots', { recursive: true });

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
try {
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle2', timeout: 90_000 });
  await page.waitForSelector('input[type="email"]', { timeout: 30_000 });
  await page.type('input[type="email"]', process.env.PROBE_EMAIL!, { delay: 20 });
  await page.type('input[type="password"]', process.env.PROBE_PASSWORD!, { delay: 20 });
  await Promise.all([
    page.click('button[type="submit"]'),
    page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 90_000 }).catch(() => {}),
  ]);
  await new Promise((r) => setTimeout(r, 6000));

  const CONV = process.env.PROBE_CONV || '201004952280';
  await page.goto(`${BASE}/dashboard/whatsapp?conversation=${CONV}`, { waitUntil: 'networkidle2', timeout: 90_000 });
  await new Promise((r) => setTimeout(r, 18_000));
  await page.screenshot({ path: 'probe-shots/08-stage-chip.png' });

  const info = await page.evaluate(() => {
    const labels = ['جديد', 'في محادثة', 'يفكر', 'تم البيع', 'خسارة'];
    const hits: Array<{ tag: string; text: string; x: number; y: number }> = [];
    document.querySelectorAll('button, span, div').forEach((el) => {
      const t = ((el as HTMLElement).innerText || '').trim();
      if (!labels.includes(t)) return;
      if ((el as HTMLElement).childElementCount > 1) return;
      const r = el.getBoundingClientRect();
      if (r.width === 0) return;
      hits.push({ tag: el.tagName, text: t, x: Math.round(r.x), y: Math.round(r.y) });
    });
    return {
      welcome: /اختر محادثة للبدء/.test(document.body.innerText),
      hits: hits.slice(0, 12),
      // كل الأزرار في أعلى لوحة المحادثة (y < 120) — عشان نشوف إيه اللي موجود
      topButtons: [...document.querySelectorAll('button')]
        .map((b) => ({ t: (b as HTMLElement).innerText.trim().slice(0, 24), x: Math.round(b.getBoundingClientRect().x), y: Math.round(b.getBoundingClientRect().y) }))
        .filter((b) => b.y < 200 && b.t)
        .slice(0, 20),
    };
  });
  console.log(JSON.stringify(info, null, 1));
} finally {
  await browser.close();
}
