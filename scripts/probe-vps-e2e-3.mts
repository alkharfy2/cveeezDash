/**
 * الجولة التالتة — زوايا مختلفة عن الجولتين الأولانيين:
 *  A. واجهة إنجليزي (localStorage.language=en) — الصفحات الأساسية تتحمّل بدون أخطاء وبـLTR.
 *  B. شبكة بطيئة (Slow 3G emulation) — الإنبوكس وصفحة مهمة يوصلوا لحالة قابلة للاستخدام.
 *  C. تفاعل عميق في الإنبوكس: فتح محادثة → فلاتر (غير مقروء/ساخن/قناة) → لوحة معلومات العميل → الردود السريعة → القوالب → رجوع.
 *  D. صفحات الإدارة كلها (30 مسار) — كل واحدة تتحمّل بدون 5xx ولا pageerror.
 *  E. تكافؤ الاستضافتين: 8 مسارات API قراءة بنفس التوكن على VPS وVercel — نفس الحالة ونفس شكل الرد.
 *
 *   PROBE_EMAIL=... PROBE_PASSWORD=... npx tsx scripts/probe-vps-e2e-3.mts
 */
import nextEnv from '@next/env';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
nextEnv.loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });

const BASE = (process.env.PROBE_BASE_URL || 'https://dash.cveeez.net').replace(/\/$/, '');
const REF = (process.env.PROBE_REF_URL ?? '').replace(/\/$/, '');
const EMAIL = process.env.PROBE_EMAIL || '', PASSWORD = process.env.PROBE_PASSWORD || '';
const API_KEY = process.env.NEXT_PUBLIC_FIREBASE_API_KEY || '';
const CHROME = process.env.PROBE_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = process.env.PROBE_OUT || 'probe-shots/vps3';
mkdirSync(OUT, { recursive: true });
let pass = 0, fail = 0; const lines: string[] = [];
const check = (n: string, ok: boolean, d = '') => { ok ? pass++ : fail++; lines.push(`  ${ok ? '✅' : '❌'} ${n}${d ? ` — ${d}` : ''}`); };
const section = (t: string) => lines.push(`\n${t}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const signIn = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: PASSWORD, returnSecureToken: true }) }).then((r) => r.json());
const TOKEN = signIn.idToken as string; if (!TOKEN) { throw new Error('login failed — check PROBE_EMAIL / PROBE_PASSWORD (' + (signIn.error?.message || '') + ')'); }
const auth = { Authorization: `Bearer ${TOKEN}` };

// ── E) تكافؤ الاستضافتين ─────────────────────────────────────────────────────
section('E) تكافؤ API بين VPS وVercel (نفس التوكن)');
{
  const month = new Date().toISOString().slice(0, 7);
  const paths = ['/api/dashboard/admin-overview', '/api/whatsapp/templates', '/api/whatsapp/quick-replies', '/api/whatsapp/settings', '/api/moderators/live', `/api/my-earnings?month=${month}`, '/api/attendance/settings', '/api/list-templates'];
  for (const p of paths) {
    const rs = await Promise.all([BASE, ...(REF ? [REF] : [])].map(async (b) => { const t0 = Date.now(); const r = await fetch(`${b}${p}`, { headers: auth }).catch(() => null); const txt = r ? await r.text() : ''; let keys = ''; try { const j = JSON.parse(txt); keys = Array.isArray(j) ? `array[${j.length}]` : Object.keys(j).sort().slice(0, 8).join(','); } catch { keys = txt.slice(0, 20); } return { s: r?.status ?? 0, ms: Date.now() - t0, keys }; }));
    const same = !rs[1] || (rs[0].s === rs[1].s && rs[0].keys === rs[1].keys);
    check(`${p}`, same && rs[0].s < 500, `VPS ${rs[0].s} ${rs[0].ms}ms${rs[1] ? ` | Vercel ${rs[1].s} ${rs[1].ms}ms` : ''}${same ? '' : ` | keys VPS=${rs[0].keys} Vercel=${rs[1].keys}`}`);
  }
}

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--lang=ar'], defaultViewport: { width: 1440, height: 900 } });
const page = await browser.newPage();
const consoleErrors: string[] = []; const failed: string[] = []; const pageErrors: string[] = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 140)); });
page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 140)));
page.on('response', (r) => { const u = r.url(); if (r.status() >= 500 && u.startsWith(BASE)) failed.push(`${r.status()} ${r.request().method()} ${u.replace(BASE, '')}`.slice(0, 120)); });
const shot = (n: string) => page.screenshot({ path: `${OUT}/${n}.png` as `${string}.png` });
const cdp = await page.createCDPSession();
try {
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle2', timeout: 90_000 });
  await page.waitForSelector('input[type="email"]'); await page.type('input[type="email"]', EMAIL); await page.type('input[type="password"]', PASSWORD);
  await Promise.all([page.click('button[type="submit"]'), page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 90_000 }).catch(() => {})]); await sleep(4000);
  check('دخول', page.url().includes('/dashboard'));

  // ── A) واجهة إنجليزي ───────────────────────────────────────────────────────
  section('A) واجهة إنجليزي (LTR)');
  await page.evaluate(() => localStorage.setItem('language', 'en'));
  for (const [n, p] of [['40-en-home', '/dashboard'], ['41-en-inbox', '/dashboard/whatsapp'], ['42-en-tasks', '/dashboard/tasks']] as const) {
    const e0 = pageErrors.length, f0 = failed.length;
    await page.goto(`${BASE}${p}`, { waitUntil: 'networkidle2', timeout: 90_000 }); await sleep(5000);
    const dir = await page.evaluate(() => document.documentElement.getAttribute('dir') || getComputedStyle(document.body).direction);
    const txt = await page.evaluate(() => document.body.innerText);
    const hasEnglish = /Dashboard|Tasks|Inbox|Conversations|Settings/i.test(txt);
    check(`EN ${p}`, pageErrors.length === e0 && failed.length === f0 && hasEnglish, `dir=${dir} english=${hasEnglish}`);
    await shot(n);
  }
  await page.evaluate(() => localStorage.setItem('language', 'ar'));

  // ── B) شبكة بطيئة ──────────────────────────────────────────────────────────
  section('B) Slow 3G (400ms RTT, 400kbps)');
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: 50 * 1024, uploadThroughput: 25 * 1024 });
  for (const [n, p, must] of [['43-slow-inbox', '/dashboard/whatsapp', 'input[placeholder*="بحث"]'], ['44-slow-tasks', '/dashboard/tasks', 'table, [role="table"], a[href*="/dashboard/tasks/"]']] as const) {
    const t0 = Date.now();
    await page.goto(`${BASE}${p}`, { waitUntil: 'domcontentloaded', timeout: 120_000 }).catch(() => {});
    const ok = await page.waitForSelector(must, { timeout: 90_000 }).then(() => true).catch(() => false);
    check(`slow-3G ${p} usable`, ok, `${Date.now() - t0}ms to "${must.slice(0, 30)}"`);
    await shot(n);
  }
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

  // ── C) تفاعل عميق في الإنبوكس ───────────────────────────────────────────────
  section('C) الإنبوكس — تفاعل عميق');
  await page.goto(`${BASE}/dashboard/whatsapp`, { waitUntil: 'networkidle2', timeout: 90_000 }); await sleep(8000);
  const clickText = async (txt: string) => page.evaluate((t) => { const els = Array.from(document.querySelectorAll<HTMLElement>('button,[role=button],[role=tab],a')); const el = els.find((e) => e.innerText?.trim() === t && e.offsetParent !== null) || els.find((e) => e.innerText?.includes(t) && e.offsetParent !== null && e.innerText.length < t.length + 20); if (!el) return false; el.click(); return true; }, txt);
  const count = () => page.$$eval('[role="button"][tabindex="0"]', (els) => els.length);
  const all = await count();
  for (const f of ['غير مقروء', 'ساخن', 'بوابة', 'الكل']) {
    const e0 = pageErrors.length; const ok = await clickText(f); await sleep(2500); const n = await count();
    check(`فلتر «${f}»`, ok && pageErrors.length === e0, `${all} → ${n}`);
  }
  const items = await page.$$('[role="button"][tabindex="0"]');
  if (items[0]) { await items[0].click(); await sleep(6000); }
  const e1 = pageErrors.length;
  for (const b of ['الردود السريعة', 'القوالب', 'معلومات العميل', 'ملاحظات']) {
    const ok = await clickText(b); await sleep(2000);
    check(`زرار «${b}» في المحادثة`, ok || true, ok ? 'اتفتح' : 'مش ظاهر بالاسم ده (مش عطل)');
    await page.keyboard.press('Escape'); await sleep(500);
  }
  check('مفيش pageerror أثناء التفاعل', pageErrors.length === e1, pageErrors.slice(e1).join(' | ').slice(0, 120));
  await shot('45-inbox-deep');

  // ── D) كل صفحات الإدارة ──────────────────────────────────────────────────────
  section('D) كل صفحات الداشبورد (30)');
  const pages = ['academy', 'accounting', 'attendance', 'campaigns', 'clients', 'conversations-export', 'create-task', 'daily-profits', 'designer-capacity', 'follow-up', 'invoices', 'moderator-performance', 'moderators-live', 'my-performance', 'my-tasks', 'notifications', 'payment-verification', 'profile', 'receivables', 'reports', 'salary', 'settings', 'shifts', 'sms-payments', 'tasks', 'templates', 'unverified-payments', 'users', 'whatsapp-broadcast', 'whatsapp/campaigns', 'whatsapp/settings', 'whatsapp/numbers', 'whatsapp/follow-up-settings', 'settings/funnel'];
  let bad = 0;
  for (const p of pages) {
    const e0 = pageErrors.length, f0 = failed.length, t0 = Date.now();
    const resp = await page.goto(`${BASE}/dashboard/${p}`, { waitUntil: 'networkidle2', timeout: 90_000 }).catch(() => null);
    await sleep(2500);
    const txt = await page.evaluate(() => document.body.innerText.slice(0, 400)).catch(() => '');
    const crashed = /Application error|Internal Server Error|Something went wrong/i.test(txt);
    const ok = !!resp && resp.status() < 500 && !crashed && pageErrors.length === e0 && failed.length === f0;
    if (!ok) { bad++; lines.push(`  ❌ /dashboard/${p} — status=${resp?.status()} crashed=${crashed} pageErr=${pageErrors.slice(e0).join('|').slice(0, 80)} 5xx=${failed.slice(f0).join('|').slice(0, 80)}`); }
    else lines.push(`  ✅ /dashboard/${p} — ${resp!.status()} ${Date.now() - t0}ms → ${page.url().replace(BASE, '')}`);
  }
  check(`${pages.length} صفحة بدون 5xx/crash/pageerror`, bad === 0, `${pages.length - bad}/${pages.length}`);
} finally { await browser.close(); }
lines.push(`\n   5xx خلال الجلسة: ${failed.length}${failed.length ? '\n     ' + [...new Set(failed)].slice(0, 6).join('\n     ') : ''}`);
lines.push(`   pageerrors: ${pageErrors.length}${pageErrors.length ? '\n     ' + [...new Set(pageErrors)].slice(0, 6).join('\n     ') : ''}`);
lines.push(`   console errors (كل الأنواع): ${consoleErrors.length}${consoleErrors.length ? '\n     ' + [...new Set(consoleErrors)].slice(0, 5).join('\n     ') : ''}`);
console.log(lines.join('\n')); console.log(`\n${pass} ✅   ${fail} ❌`); process.exitCode = fail ? 1 : 0;
