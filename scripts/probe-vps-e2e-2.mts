/**
 * الجولة التانية — تفاعل حقيقي + المفاتيح الخارجية + ضغط + تجاوب.
 *
 *   PROBE_EMAIL=... PROBE_PASSWORD=... npx tsx scripts/probe-vps-e2e-2.mts
 *   (نفس متغيرات probe-vps-e2e.mts)
 *
 * ── بيتأكد من ───────────────────────────────────────────────────────────────
 *  A. API بمفاتيح البيئة الجديدة: قوالب Meta (توكن واتساب)، صحة الـAI
 *     (Gemini/Groq/Zen)، رفع لمكتبة الوسائط على R2 ثم حذفه (مفاتيح R2 اللي اتغيّرت).
 *  B. سلوك البروكسي: rate-limit لكل IP فعلاً (429 بعد الحد من نفس العميل)،
 *     هيدرات الكاش على الـstatic، هيدرات الأمان، service worker + manifest، زمن الاستجابة.
 *  C. ضغط: 6 رندر PDF متزامنين — كلهم لازم ينجحوا (حد الـ2 بيصفّ الباقي، مش بيرفضهم).
 *  D. متصفح: إعادة تحميل بعد الدخول، فتح محادثة، بحث، الجرس، زرار «تنزيل PDF»
 *     و«Word» الحقيقيين (تنزيل فعلي للملف)، الثيم، الموبايل 400px بدون سكرول أفقي،
 *     service worker متسجّل، تسجيل الخروج.
 *
 * ── قواعد الأمان ─────────────────────────────────────────────────────────────
 * صفر رسايل. الكتابة الوحيدة: عنصر مكتبة وسائط اسمه probe-vps-* بيتحذف في نفس التشغيلة.
 */
import nextEnv from '@next/env';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

nextEnv.loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });

const BASE = (process.env.PROBE_BASE_URL || 'https://dash.cveeez.net').replace(/\/$/, '');
const REF = (process.env.PROBE_REF_URL ?? '').replace(/\/$/, '');
const EMAIL = process.env.PROBE_EMAIL || '';
const PASSWORD = process.env.PROBE_PASSWORD || '';
const API_KEY = process.env.NEXT_PUBLIC_FIREBASE_API_KEY || '';
const CHROME = process.env.PROBE_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = process.env.PROBE_OUT || 'probe-shots/vps2';
const DL = join(OUT, 'downloads');
if (!EMAIL || !PASSWORD) throw new Error('محتاج PROBE_EMAIL و PROBE_PASSWORD');
mkdirSync(DL, { recursive: true });

let pass = 0, fail = 0;
const lines: string[] = [];
const check = (name: string, ok: boolean, detail = '') => { ok ? pass++ : fail++; lines.push(`  ${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`); };
const section = (t: string) => lines.push(`\n${t}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── دخول REST ────────────────────────────────────────────────────────────────
const signIn = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${API_KEY}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: EMAIL, password: PASSWORD, returnSecureToken: true }),
}).then((r) => r.json());
if (!signIn.idToken) { throw new Error('login failed — check PROBE_EMAIL / PROBE_PASSWORD (' + (signIn.error?.message || '') + ')'); }
const TOKEN = signIn.idToken as string;
const auth = { Authorization: `Bearer ${TOKEN}` };

async function j(base: string, path: string, init: RequestInit = {}) {
  const t0 = Date.now();
  const r = await fetch(`${base}${path}`, { ...init, headers: { ...auth, ...(init.headers || {}) } });
  const text = await r.text();
  let json: any; try { json = JSON.parse(text); } catch {}
  return { status: r.status, ms: Date.now() - t0, json, text, headers: r.headers };
}

// ── A) المفاتيح الخارجية من بيئة السيرفر ────────────────────────────────────
section('A) مفاتيح البيئة الجديدة عبر مسارات حقيقية');
for (const [label, base] of ([['VPS', BASE], ...(REF ? [['Vercel', REF]] : [])] as Array<[string, string]>)) {
  const t = await j(base, '/api/whatsapp/templates');
  const n = Array.isArray(t.json?.templates) ? t.json.templates.length : (Array.isArray(t.json) ? t.json.length : -1);
  check(`[${label}] Meta Graph بتوكن واتساب (قوالب)`, t.status === 200 && n > 0, `status=${t.status} templates=${n} ${t.ms}ms${t.json?.error ? ` err=${String(t.json.error).slice(0, 60)}` : ''}`);
  const ai = await j(base, '/api/cv/ai-health');
  check(`[${label}] AI health (Gemini/Groq/Zen من env السيرفر)`, ai.status === 200 && ai.json?.ok === true, `status=${ai.status} ok=${ai.json?.ok} provider=${ai.json?.provider ?? ai.json?.model ?? '?'} ${ai.ms}ms`);
}
{
  // R2: رفع صورة 1×1 لمكتبة الوسائط ثم حذفها — بيثبت إن مفاتيح R2 الجديدة شغالة من السيرفر.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
  const fd = new FormData();
  fd.append('file', new Blob([png], { type: 'image/png' }), 'probe.png');
  fd.append('name', `probe-vps-${Date.now()}`);
  fd.append('scope', 'global');
  const up = await fetch(`${BASE}/api/media-library/upload`, { method: 'POST', headers: auth, body: fd });
  const upj: any = await up.json().catch(() => ({}));
  const url: string = upj?.item?.url || upj?.url || upj?.item?.publicUrl || '';
  const id: string = upj?.item?.id || upj?.id || '';
  check('[VPS] رفع لمكتبة الوسائط → R2 (مفاتيح R2 اتغيّرت في التحديث)', up.status === 200 && !!url, `status=${up.status} url=${url.slice(0, 60)}${upj?.error ? ` err=${upj.error}` : ''}`);
  if (url) {
    const pub = await fetch(url).then((r) => ({ s: r.status, ct: r.headers.get('content-type') })).catch(() => ({ s: 0, ct: '' }));
    check('[VPS] الملف المرفوع متاح على رابط R2 العام', pub.s === 200, `status=${pub.s} ${pub.ct}`);
  }
  if (id) {
    const del = await j(BASE, `/api/media-library?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    check('[VPS] حذف عنصر الاختبار من المكتبة', del.status === 200, `status=${del.status}`);
  }
}

// ── B) سلوك البروكسي ─────────────────────────────────────────────────────────
section('B) Caddy / Next على السيرفر');
{
  const login = await fetch(`${BASE}/login`);
  const html = await login.text();
  const h = login.headers;
  check('HSTS + X-Frame-Options + nosniff', !!h.get('strict-transport-security') && !!h.get('x-frame-options') && h.get('x-content-type-options') === 'nosniff');
  lines.push(`     x-powered-by=${h.get('x-powered-by') ?? '(none)'} server=${h.get('server') ?? '(none)'} content-encoding=${h.get('content-encoding') ?? '(none)'} alt-svc(h3)=${h.get('alt-svc') ? 'yes' : 'no'}`);
  const chunk = html.match(/\/_next\/static\/chunks\/[^"]+\.js/)?.[0];
  if (chunk) {
    const c = await fetch(`${BASE}${chunk}`, { headers: { 'Accept-Encoding': 'gzip, br, zstd' } });
    check('static chunk: immutable cache + مضغوط', /immutable/.test(c.headers.get('cache-control') || '') && !!c.headers.get('content-encoding'),
      `cache-control="${c.headers.get('cache-control')}" enc=${c.headers.get('content-encoding')}`);
  }
  for (const [p, want] of [['/sw.js', 'javascript'], ['/firebase-messaging-sw.js', 'javascript'], ['/manifest.json', 'json']] as const) {
    const r = await fetch(`${BASE}${p}`);
    check(`${p}`, r.status === 200 && (r.headers.get('content-type') || '').includes(want), `status=${r.status} ${r.headers.get('content-type')}${p === '/sw.js' ? ` sw-allowed=${r.headers.get('service-worker-allowed')}` : ''}`);
  }
  // rate limit per-IP: render-pdf بيعدّ قبل الـauth (20/دقيقة) — من غير توكن.
  let s401 = 0, s429 = 0, other = 0;
  for (let i = 0; i < 26; i++) {
    const s = await fetch(`${BASE}/api/cv-v2/render-pdf`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((r) => r.status).catch(() => 0);
    if (s === 401) s401++; else if (s === 429) s429++; else other++;
  }
  check('rate-limit بيشوف IP العميل الحقيقي (429 بعد 20 من نفس الجهاز)', s401 >= 15 && s429 >= 1 && other === 0, `401×${s401} 429×${s429} other×${other}`);
  // latency
  for (const [label, base] of ([['VPS', BASE], ...(REF ? [['Vercel', REF]] : [])] as Array<[string, string]>)) {
    const ts: number[] = [];
    for (let i = 0; i < 5; i++) { const t0 = Date.now(); await fetch(`${base}/api/dashboard/admin-overview`, { headers: auth }); ts.push(Date.now() - t0); }
    ts.sort((a, b) => a - b);
    lines.push(`     [${label}] admin-overview ×5 من هنا: median ${ts[2]}ms  min ${ts[0]}ms  max ${ts[4]}ms`);
  }
}

// ── C) ضغط الرندر ────────────────────────────────────────────────────────────
section('C) 6 رندر PDF متزامنين على السيرفر (حد Chromium = 2)');
{
  const { cert, initializeApp, getApps } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  if (!getApps().length) {
    const pk = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').replace(/^["']|["']$/g, '');
    initializeApp({ credential: cert({ projectId: process.env.FIREBASE_PROJECT_ID!, clientEmail: process.env.FIREBASE_CLIENT_EMAIL!, privateKey: pk }) });
  }
  const snap = await getFirestore().collection('cv_documents').orderBy('updatedAt', 'desc').limit(1).get();
  const document_: any = snap.docs[0]?.get('document');
  var stressTaskId = String(snap.docs[0]?.get('taskId') || '');
  var stressDocId = snap.docs[0]?.id || '';
  if (document_?.profile) {
    const body = JSON.stringify({ profile: document_.profile, document: document_, language: document_.language === 'en' ? 'en' : 'ar' });
    const t0 = Date.now();
    const rs = await Promise.all(Array.from({ length: 6 }, async () => {
      const t = Date.now();
      const r = await fetch(`${BASE}/api/cv-v2/render-pdf`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body }).catch(() => null);
      const buf = r ? Buffer.from(await r.arrayBuffer()) : Buffer.alloc(0);
      return { s: r?.status ?? 0, ok: buf.subarray(0, 4).toString() === '%PDF', ms: Date.now() - t };
    }));
    const okN = rs.filter((r) => r.ok).length;
    check('كل الـ6 نجحوا (مفيش OOM ولا رفض)', okN === 6, `ok=${okN}/6 statuses=${rs.map((r) => r.s).join(',')} each=${rs.map((r) => r.ms).join('/')}ms total=${Date.now() - t0}ms`);
  } else check('مستند للضغط', false);
}

// ── D) متصفح حقيقي — تفاعل ────────────────────────────────────────────────────
section('D) Chrome — تفاعل');
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--lang=ar'], defaultViewport: { width: 1440, height: 900 } });
const page = await browser.newPage();
const consoleErrors: string[] = [];
const failed: string[] = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 140)); });
page.on('pageerror', (e) => consoleErrors.push(`PAGEERROR: ${String(e).slice(0, 140)}`));
page.on('response', (r) => { const u = r.url(); if (r.status() >= 400 && u.startsWith(BASE) && !/favicon|_next\/image/.test(u)) failed.push(`${r.status()} ${r.request().method()} ${u.replace(BASE, '')}`.slice(0, 120)); });
const cdp = await page.createCDPSession();
await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: join(process.cwd(), DL), eventsEnabled: true });
const shot = (n: string) => page.screenshot({ path: `${OUT}/${n}.png` as `${string}.png` });
const clickText = async (txt: string, tags = 'button,a,[role=button],div,span') => page.evaluate((t, sel) => {
  const els = Array.from(document.querySelectorAll<HTMLElement>(sel));
  const el = els.find((e) => e.innerText?.trim() === t) || els.find((e) => e.innerText?.includes(t) && e.innerText.length < t.length + 30);
  if (!el) return false; el.click(); return true;
}, txt, tags);
const noFailsSince = (n: number) => failed.slice(n);

try {
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle2', timeout: 90_000 });
  await page.waitForSelector('input[type="email"]', { timeout: 30_000 });
  await page.type('input[type="email"]', EMAIL); await page.type('input[type="password"]', PASSWORD);
  await Promise.all([page.click('button[type="submit"]'), page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 90_000 }).catch(() => {})]);
  await sleep(4000);
  check('دخول', page.url().includes('/dashboard'));

  await page.reload({ waitUntil: 'networkidle2', timeout: 90_000 }); await sleep(3000);
  check('إعادة التحميل بتفضل داخل (persistence على الدومين الجديد)', page.url().includes('/dashboard') && !page.url().includes('/login'), page.url().replace(BASE, ''));

  const sw = await page.evaluate(async () => { const r = await navigator.serviceWorker?.getRegistrations?.(); return r ? r.length : -1; });
  check('service worker متسجّل على الدومين الجديد (PWA/FCM)', sw >= 1, `registrations=${sw}`);

  // الثيم
  const before = await page.evaluate(() => document.documentElement.className);
  const toggled = await page.evaluate(() => { const b = Array.from(document.querySelectorAll('button')).find((x) => /theme|الوضع|مظهر/i.test(x.getAttribute('aria-label') || '') || x.querySelector('svg.lucide-moon, svg.lucide-sun')); if (!b) return false; (b as HTMLElement).click(); return true; });
  await sleep(800);
  const after = await page.evaluate(() => document.documentElement.className);
  check('تبديل الثيم بيغيّر class على <html>', toggled && before !== after, `${before.slice(0, 20)} → ${after.slice(0, 20)}`);

  // الجرس
  {
    const f0 = failed.length;
    const clicked = await page.evaluate(() => { const b = Array.from(document.querySelectorAll('button')).find((x) => x.querySelector('svg.lucide-bell')); if (!b) return false; (b as HTMLElement).click(); return true; });
    await sleep(2500);
    const txt = await page.evaluate(() => document.body.innerText);
    check('الجرس بيفتح قائمة الإشعارات', clicked && /إشعار|تنبيه|notification/i.test(txt), noFailsSince(f0).join(' | ').slice(0, 100));
    await shot('10-bell');
    await page.keyboard.press('Escape');
  }

  // الإنبوكس: فتح محادثة + بحث
  {
    const f0 = failed.length;
    await page.goto(`${BASE}/dashboard/whatsapp`, { waitUntil: 'networkidle2', timeout: 90_000 }); await sleep(8000);
    const items = await page.$$('[role="button"][tabindex="0"]');
    check('قايمة المحادثات اتحمّلت', items.length > 3, `items=${items.length}`);
    if (items[0]) { await items[0].click(); await sleep(7000); }
    const composer = await page.$('textarea, [contenteditable="true"]');
    const bodyLen = await page.evaluate(() => document.body.innerText.length);
    check('فتح أول محادثة: الرسايل + صندوق الكتابة ظهروا', !!composer && bodyLen > 800, `bodyText=${bodyLen} composer=${!!composer}${noFailsSince(f0).length ? ` fails=${noFailsSince(f0).join(' | ').slice(0, 100)}` : ''}`);
    await shot('11-conversation');
    const imgs = await page.evaluate(() => Array.from(document.images).filter((i) => i.src.startsWith('http') && !i.src.includes('_next/image')).map((i) => ({ ok: i.complete && i.naturalWidth > 0, host: new URL(i.src).host })));
    const broken = imgs.filter((i) => !i.ok);
    check('الصور (أفاتار/وسائط) بتتحمّل', broken.length === 0, `imgs=${imgs.length} broken=${broken.length} hosts=${[...new Set(imgs.map((i) => i.host))].join(',').slice(0, 80)}`);
    const search = await page.$('input[placeholder*="بحث"]');
    if (search) {
      const n0 = (await page.$$('[role="button"][tabindex="0"]')).length;
      await search.type('20106', { delay: 30 }); await sleep(3000);
      const n1 = (await page.$$('[role="button"][tabindex="0"]')).length;
      check('البحث بيفلتر القايمة', n1 < n0 && n1 >= 1, `${n0} → ${n1}`);
      await shot('12-search');
      await search.click({ clickCount: 3 }); await page.keyboard.press('Backspace');
    } else check('صندوق البحث موجود', false);
  }

  // محرر الـCV: أزرار التنزيل الحقيقية
  if (stressTaskId && stressDocId) {
    const f0 = failed.length;
    await page.goto(`${BASE}/dashboard/tasks/${stressTaskId}/cv/edit?id=${stressDocId}`, { waitUntil: 'networkidle2', timeout: 90_000 }); await sleep(10_000);
    const dl0 = readdirSync(DL).length;
    const okPdf = await clickText('تنزيل PDF', 'button');
    await sleep(25_000);
    const pdfFiles = readdirSync(DL).filter((f) => f.endsWith('.pdf'));
    const pdfOk = pdfFiles.some((f) => readFileSync(join(DL, f)).subarray(0, 4).toString() === '%PDF');
    check('زرار «تنزيل PDF» الحقيقي بينزّل ملف PDF', okPdf && pdfOk, `clicked=${okPdf} files=${pdfFiles.join(',').slice(0, 80) || '(none)'}${noFailsSince(f0).length ? ` fails=${noFailsSince(f0).join(' | ').slice(0, 100)}` : ''}`);
    const okDocx = await clickText('Word', 'button');
    await sleep(12_000);
    const docxFiles = readdirSync(DL).filter((f) => f.endsWith('.docx'));
    const docxOk = docxFiles.some((f) => readFileSync(join(DL, f)).subarray(0, 2).toString() === 'PK');
    check('زرار «Word» الحقيقي بينزّل ملف DOCX', okDocx && docxOk, `clicked=${okDocx} files=${docxFiles.join(',').slice(0, 80) || '(none)'}`);
    lines.push(`     downloads: ${readdirSync(DL).length - dl0} ملف جديد في ${DL}`);
    const okCl = await clickText('رسالة تقديم', 'button');
    await sleep(3000);
    check('لوحة «رسالة تقديم» بتتفتح (بدون توليد)', okCl, '');
    await shot('13-cover-letter-panel');
    await page.keyboard.press('Escape');
  }

  // موبايل
  {
    await page.setViewport({ width: 400, height: 860, isMobile: true, hasTouch: true });
    for (const [n, p] of [['20-m-inbox', '/dashboard/whatsapp'], ['21-m-tasks', '/dashboard/tasks'], ['22-m-task', `/dashboard/tasks/${stressTaskId}`]] as const) {
      await page.goto(`${BASE}${p}`, { waitUntil: 'networkidle2', timeout: 90_000 }); await sleep(6000);
      const { sw: scrollW, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      check(`موبايل 400px ${p} بدون سكرول أفقي`, scrollW <= iw + 2, `scrollWidth=${scrollW} innerWidth=${iw}`);
      await shot(n);
    }
    await page.setViewport({ width: 1440, height: 900 });
  }

  // خروج
  {
    await page.goto(`${BASE}/dashboard`, { waitUntil: 'networkidle2', timeout: 90_000 }); await sleep(3000);
    const clicked = await clickText('تسجيل الخروج');
    await sleep(4000);
    const loggedOut = page.url().includes('/login');
    await page.goto(`${BASE}/dashboard`, { waitUntil: 'networkidle2', timeout: 60_000 }).catch(() => {}); await sleep(3000);
    check('تسجيل الخروج → /login، و/dashboard بعدها بيحوّل لـ/login', clicked && loggedOut && page.url().includes('/login'), page.url().replace(BASE, ''));
  }
} finally {
  await browser.close();
}
const uniqFails = [...new Set(failed)];
lines.push(`\n   طلبات فاشلة (≥400) خلال الجلسة: ${uniqFails.length}${uniqFails.length ? '\n     ' + uniqFails.slice(0, 8).join('\n     ') : ''}`);
lines.push(`   أخطاء console: ${consoleErrors.length}${consoleErrors.length ? '\n     ' + [...new Set(consoleErrors)].slice(0, 6).join('\n     ') : ''}`);
try { rmSync(DL, { recursive: true, force: true }); } catch {}

console.log(lines.join('\n'));
console.log(`\n${pass} ✅   ${fail} ❌   لقطات: ${OUT}/`);
// exitCode (not process.exit): lets Firebase Admin's gRPC handles close first — a hard exit trips a libuv assertion on Windows.
process.exitCode = fail ? 1 : 0;
