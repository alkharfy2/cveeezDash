/**
 * فحص لوحة المحادثة — بيفتح محادثة **فعلاً** ويتأكد من شارة المرحلة.
 *
 *   PROBE_EMAIL=... PROBE_PASSWORD=... npx tsx scripts/probe-chat-panel.mts
 *
 * ── ليه سكريبت لوحده ────────────────────────────────────────────────────────
 * الـprobe البصري كان بيدوّر على أي عنصر «شكله صف» ويدوس عليه، وبيتأكد إن
 * المحادثة اتفتحت بمقارنة **طول النص** — وده نجح كذباً: اللقطة ورّت
 * «اختر محادثة للبدء»، يعني مفتحش حاجة، والفحص قال «اتفتحت».
 *
 * هنا بنفتح بإحداثيات صف حقيقي وبنتأكد إن شاشة الترحيب اختفت — علامة قاطعة.
 *
 * قراءة بس: مفيش إرسال ولا تغيير مرحلة.
 */
import { mkdirSync } from 'node:fs';
import nextEnv from '@next/env';
nextEnv.loadEnvConfig(process.cwd(), true, { info: () => {}, error: console.error });
import puppeteer from 'puppeteer-core';

const BASE = process.env.PROBE_BASE_URL || 'https://cveeez-dashboard.vercel.app';
const CHROME = process.env.PROBE_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = 'probe-shots';
mkdirSync(OUT, { recursive: true });

let pass = 0, fail = 0;
const lines: string[] = [];
const check = (n: string, ok: boolean, d = '') => {
  if (ok) { pass++; lines.push(`  ✅ ${n}`); } else { fail++; lines.push(`  ❌ ${n}${d ? ` — ${d}` : ''}`); }
};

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

  // فتح مباشر بمحادثة **بتاعت بلال نفسه** — بيعزل حارس الحصرية على الفتح:
  // لو دي فتحت وواحدة بتاعت زميل لأ، يبقى الحارس هو السبب.
  const MINE = process.env.PROBE_CONV || '201004952280';
  await page.goto(`${BASE}/dashboard/whatsapp?conversation=${MINE}`, { waitUntil: 'networkidle2', timeout: 90_000 });
  await new Promise((r) => setTimeout(r, 15_000));

  const welcome = () => page.evaluate(() => /اختر محادثة للبدء/.test(document.body.innerText));
  check('محادثة بلال اتفتحت بالرابط المباشر', !(await welcome()));

  // ── نلاقي صف حقيقي بإحداثياته ─────────────────────────────────────────────
  // الصف = عنصر جوّه قايمة المحادثات، طوله معقول، وفيه وقت (٠٩:١٨ م).
  const box = await page.evaluate(() => {
    const cands: Array<{ x: number; y: number; w: number; h: number; t: string }> = [];
    document.querySelectorAll('div').forEach((el) => {
      const t = (el as HTMLElement).innerText || '';
      if (t.length < 15 || t.length > 300) return;
      if (!/[٠-٩0-9]{1,2}:[٠-٩0-9]{2}/.test(t)) return;      // فيه وقت
      const r = el.getBoundingClientRect();
      if (r.width < 200 || r.height < 40 || r.height > 160) return;
      if (r.x < 800) return;                                   // قايمة المحادثات على اليمين
      cands.push({ x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height, t: t.slice(0, 40) });
    });
    cands.sort((a, b) => a.y - b.y);
    return cands[1] || cands[0] || null;                       // نتجنب أول صف (ممكن يكون هيدر)
  });

  if (!box) {
    check('لقينا صف محادثة', false, 'مفيش عنصر مطابق');
  } else {
    console.log(`   🎯 هندوس على: "${box.t}" عند (${Math.round(box.x)}, ${Math.round(box.y)})`);
    await page.mouse.click(box.x, box.y);
    await new Promise((r) => setTimeout(r, 7000));
    await page.screenshot({ path: `${OUT}/07-chat-open.png` });
    console.log(`   📸 ${OUT}/07-chat-open.png`);

    const stillWelcome = await welcome();
    check('🔴 صف زميل ظاهر في القايمة **بيتفتح** كمان', !stillWelcome,
      'كان بيتقفل فورًا — القايمة والحارس كانوا بقاعدتين مختلفتين');

    const t = await page.evaluate(() => document.body.innerText);
    check('زرار «+ عميل محتمل» مش موجود', !/\+\s*عميل محتمل/.test(t));

    // الشارة: لازم تكون واحدة من الخمسة، وبنتأكد إنها **جوّه لوحة المحادثة**
    // مش في القايمة (القايمة فيها تاجات تانية زي «ساخن»/«عاجل»).
    const chip = await page.evaluate(() => {
      const labels = ['جديد', 'في محادثة', 'يفكر', 'تم البيع', 'خسارة'];
      const found: string[] = [];
      document.querySelectorAll('button').forEach((b) => {
        const txt = (b as HTMLElement).innerText.trim();
        const r = b.getBoundingClientRect();
        if (r.x < 900 && labels.includes(txt)) found.push(txt);   // يسار = لوحة المحادثة
      });
      return found;
    });
    check('شارة المرحلة ظاهرة في لوحة المحادثة', chip.length > 0, `لقينا: ${JSON.stringify(chip)}`);
    if (chip.length) console.log(`   ℹ️  المرحلة المعروضة: ${chip.join(' / ')}`);
  }

  console.log('\n' + lines.join('\n'));
  console.log(`\n${fail === 0 ? '✅' : '⚠️'}  ${pass} نجح · ${fail} فشل\n`);
  process.exitCode = fail === 0 ? 0 : 1;
} finally {
  await browser.close();
}
