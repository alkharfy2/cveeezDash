/**
 * فحص **بصري** بمتصفح حقيقي على الإنتاج.
 *
 *   PROBE_EMAIL=... PROBE_PASSWORD=... npx tsx scripts/probe-ui-visual.mts
 *
 * بيفتح Chrome، يسجّل دخول بحساب مودريتور، وياخد لقطات للشاشات اللي اتغيّرت.
 * الهدف مش «الصفحة بترد 200» — ده الـprobe التاني بيعمله. الهدف هنا:
 * **هل اللي على الشاشة هو اللي المفروض يكون؟**
 *
 * ── قواعد الأمان ─────────────────────────────────────────────────────────────
 * قراءة وتنقّل بس. مفيش ضغط على أي زرار بيبعت رسالة أو يسجّل بيع أو حضور.
 * البورد بيتفتح ويتقرا، وما بيتسحبش أي كارت.
 */
import { mkdirSync } from 'node:fs';
import nextEnv from '@next/env';
nextEnv.loadEnvConfig(process.cwd(), true, { info: () => {}, error: console.error });
import puppeteer from 'puppeteer-core';

const BASE = process.env.PROBE_BASE_URL || 'https://cveeez-dashboard.vercel.app';
const EMAIL = process.env.PROBE_EMAIL || '';
const PASSWORD = process.env.PROBE_PASSWORD || '';
const CHROME = process.env.PROBE_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = 'probe-shots';

if (!EMAIL || !PASSWORD) throw new Error('محتاج PROBE_EMAIL و PROBE_PASSWORD');
mkdirSync(OUT, { recursive: true });

let pass = 0, fail = 0;
const lines: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  if (ok) { pass++; lines.push(`  ✅ ${name}`); }
  else { fail++; lines.push(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`); }
};

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
// أخطاء الكونسول مؤشر مباشر على صفحة اتكسرت — بنجمّعها ونعرضها.
const consoleErrors: string[] = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 160)); });
page.on('pageerror', (e) => consoleErrors.push(`PAGEERROR: ${String(e).slice(0, 160)}`));

async function shot(name: string) {
  await page.screenshot({ path: `${OUT}/${name}.png` as `${string}.png`, fullPage: false });
  console.log(`   📸 ${OUT}/${name}.png`);
}

try {
  // ── 1) تسجيل الدخول ───────────────────────────────────────────────────────
  console.log('\n🔐 تسجيل الدخول…');
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle2', timeout: 90_000 });
  await page.waitForSelector('input[type="email"]', { timeout: 30_000 });
  await page.type('input[type="email"]', EMAIL, { delay: 20 });
  await page.type('input[type="password"]', PASSWORD, { delay: 20 });
  await Promise.all([
    page.click('button[type="submit"]'),
    page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 90_000 }).catch(() => {}),
  ]);
  await new Promise((r) => setTimeout(r, 6000));
  const url = page.url();
  check('الدخول نجح ووصلنا للداشبورد', !url.includes('/login'), `url=${url}`);
  await shot('01-after-login');

  // ── 2) بورد متابعة العملاء ────────────────────────────────────────────────
  console.log('\n📋 بورد متابعة العملاء…');
  await page.goto(`${BASE}/dashboard/follow-up`, { waitUntil: 'networkidle2', timeout: 90_000 });
  await new Promise((r) => setTimeout(r, 9000));
  const boardText = await page.evaluate(() => document.body.innerText);
  await shot('02-follow-up-board');

  check('البورد فتح', /متابعة العملاء/.test(boardText), boardText.slice(0, 100));
  check('الجملة الجديدة ظاهرة (مفيش إضافة يدوية)',
    /تلقائ/.test(boardText), 'المفروض: «كل محادثة بتظهر هنا تلقائيًا»');
  check('زرار «عميل محتمل جديد» **اختفى**', !/عميل محتمل جديد/.test(boardText));
  check('زرار «تحديث» ظهر', /تحديث/.test(boardText));
  check('كل الأعمدة الخمسة موجودة',
    ['جديد', 'في محادثة', 'يفكر', 'تم البيع', 'خسارة'].every((s) => boardText.includes(s)));
  check('معدل التحويل ظاهر', /معدل التحويل/.test(boardText));
  const conv = boardText.match(/معدل التحويل[\s\S]{0,40}?(\d+\.?\d*)\s*%/);
  if (conv) console.log(`   ℹ️  معدل التحويل على الشاشة: ${conv[1]}%`);

  // ── 3) الإنبوكس + لوحة المحادثة ───────────────────────────────────────────
  console.log('\n💬 الإنبوكس…');
  await page.goto(`${BASE}/dashboard/whatsapp`, { waitUntil: 'networkidle2', timeout: 90_000 });
  await new Promise((r) => setTimeout(r, 12_000));
  await shot('03-inbox');
  const inboxText = await page.evaluate(() => document.body.innerText);
  check('الإنبوكس فتح', /واتساب|محادث/.test(inboxText));

  // ── عدّ الصفوف: الحصرية شغالة فعلاً ولا لأ؟ ────────────────────────────────
  // اللقطة لوحدها بتضلّل: القاعدة **بتسمح** بمحادثة زميل لو `needsCoverage`
  // (العميل مستني ومحدش رد) أو `escalated`. فالعين بتشوف اسم زميل وتستنتج إن
  // الحصرية مكسورة — والعدّ هو اللي بيحسم.
  const rendered = await page.evaluate(() => {
    const t = document.body.innerText;
    return {
      phones: new Set((t.match(/\+?2?01\d{9}/g) || [])).size,
      owners: [...new Set((t.match(/←\s*[^\n]{2,40}/g) || []).map((s) => s.replace(/^←\s*/, '').trim()))],
      bodyLen: t.length,
    };
  });
  console.log(`   ℹ️  الواجهة رسمت ~${rendered.phones} محادثة (طول النص ${rendered.bodyLen})`);
  console.log(`   ℹ️  المالكين الظاهرين: ${rendered.owners.slice(0, 8).join(' · ') || '—'}`);
  check('الإنبوكس رسم محادثات فعلاً', rendered.bodyLen > 1000, `bodyLen=${rendered.bodyLen}`);
  // القاعدة بتسمح بـ3561 من 9868. الإنبوكس بيحمّل 1000 كحد أقصى، فالمهم إنه
  // **أقل من الإجمالي** بفارق واضح — لو كان بيعرض الكل كان العدد هيلمس الحد.
  check('🔒 الإنبوكس مش بيعرض كل المحادثات', rendered.phones < 900, `= ${rendered.phones}`);

  // نفتح أول محادثة عشان نشوف لوحة المحادثة نفسها.
  const rows = await page.$$('[role="button"], li, div[class*="cursor-pointer"]');
  let opened = false;
  for (const r of rows.slice(0, 40)) {
    const t = await page.evaluate((el) => (el as HTMLElement).innerText || '', r);
    if (t && t.length > 20 && /\d{6,}|[\u0600-\u06FF]{3,}/.test(t)) {
      await r.click().catch(() => {});
      await new Promise((x) => setTimeout(x, 5000));
      const after = await page.evaluate(() => document.body.innerText);
      if (after.length > inboxText.length * 0.8) { opened = true; break; }
    }
  }
  await shot('04-chat-panel');
  const chatText = await page.evaluate(() => document.body.innerText);
  check('محادثة اتفتحت', opened, 'مفتحتش — اللقطة هتوضح');
  check('زرار «+ عميل محتمل» **اختفى** من المحادثة', !/\+\s*عميل محتمل/.test(chatText));
  const hasStageChip = ['جديد', 'في محادثة', 'يفكر', 'تم البيع', 'خسارة']
    .some((s) => chatText.includes(s));
  check('شارة المرحلة ظاهرة في المحادثة', hasStageChip);

  // ── 4) صفحة المرتب ────────────────────────────────────────────────────────
  console.log('\n💰 صفحة المرتب…');
  await page.goto(`${BASE}/dashboard/salary`, { waitUntil: 'networkidle2', timeout: 90_000 });
  await new Promise((r) => setTimeout(r, 8000));
  await shot('05-salary');
  const salaryText = await page.evaluate(() => document.body.innerText);
  check('صفحة المرتب فتحت', /مرتب|راتب|العمولة|صافي/.test(salaryText), salaryText.slice(0, 120));

  // ── 5) صفحة ممنوعة على المودريتور ─────────────────────────────────────────
  console.log('\n🚫 صفحة إعدادات الحضور (ممنوعة)…');
  await page.goto(`${BASE}/dashboard/attendance/settings`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await new Promise((r) => setTimeout(r, 6000));
  await shot('06-attendance-settings-denied');
  const settingsText = await page.evaluate(() => document.body.innerText);
  const settingsUrl = page.url();
  check('المودريتور مش بيوصل لإعدادات الحضور',
    !settingsUrl.includes('/attendance/settings') || !/بنك التأخير|شرائح الغياب/.test(settingsText),
    `url=${settingsUrl}`);

  console.log('\n' + lines.join('\n'));
  if (consoleErrors.length) {
    console.log(`\n⚠️  أخطاء كونسول (${consoleErrors.length}) — أول 6:`);
    [...new Set(consoleErrors)].slice(0, 6).forEach((e) => console.log(`   · ${e}`));
  } else {
    console.log('\n✅ مفيش أخطاء كونسول');
  }
  console.log(`\n${fail === 0 ? '✅' : '⚠️'}  ${pass} نجح · ${fail} فشل\n`);
} finally {
  await browser.close();
}
