/** استكشاف DOM الإنبوكس عشان نلاقي الselector الصح لعدّ الصفوف. مؤقت. */
import nextEnv from '@next/env';
nextEnv.loadEnvConfig(process.cwd(), true, { info: () => {}, error: console.error });
import puppeteer from 'puppeteer-core';

const BASE = process.env.PROBE_BASE_URL || 'https://cveeez-dashboard.vercel.app';
const CHROME = process.env.PROBE_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
try {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await page.waitForSelector('input[type="email"]', { timeout: 30_000 });
  await page.type('input[type="email"]', process.env.PROBE_EMAIL!);
  await page.type('input[type="password"]', process.env.PROBE_PASSWORD!);
  await page.click('button[type="submit"]');
  await new Promise((r) => setTimeout(r, 10_000));
  await page.goto(`${BASE}/dashboard/whatsapp`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await new Promise((r) => setTimeout(r, 25_000));

  const info = await page.evaluate(() => {
    const out: Record<string, unknown> = {};
    // كل نص فيه «←» (اسم المالك على الصف)
    let arrowNodes = 0;
    document.querySelectorAll('*').forEach((el) => {
      const t = (el as HTMLElement).innerText || '';
      if (t.includes('←') && (el as HTMLElement).childElementCount === 0) arrowNodes++;
    });
    out.arrowLeafNodes = arrowNodes;

    // أشهر الكلاسات على عناصر فيها رقم موبايل
    const classCount: Record<string, number> = {};
    document.querySelectorAll('div,li,button,a').forEach((el) => {
      const t = ((el as HTMLElement).innerText || '').trim();
      if (/\+?2?01\d{9}/.test(t) && t.length < 400) {
        const cls = (el.className || '').toString().slice(0, 90);
        classCount[cls] = (classCount[cls] || 0) + 1;
      }
    });
    out.topClasses = Object.entries(classCount).sort((a, b) => b[1] - a[1]).slice(0, 6);

    // كل الأرقام الفريدة في الصفحة
    const body = document.body.innerText;
    out.uniquePhones = [...new Set(body.match(/\+?2?01\d{9}/g) || [])].length;
    out.bodyLen = body.length;
    out.hasList = !!document.querySelector('[data-testid], [role="list"], [role="listbox"]');
    return out;
  });
  console.log(JSON.stringify(info, null, 2));
} finally {
  await browser.close();
}
