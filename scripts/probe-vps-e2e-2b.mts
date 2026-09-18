/**
 * إعادة فحص النقاط اللي فشلت في الجولة 2 بعد تصحيح افتراضات الاختبار نفسه:
 *  - R2: الحقل اسمه r2Url مش url
 *  - الضغط: الجولة 2 حرقت حصة الـrate-limit (26 طلب) قبل الضغط مباشرة → 429 كانت من الاختبار
 *  - البحث: لازم ≥6 أرقام لبحث الهاتف، أو اسم
 *  - التنزيل: Page.setDownloadBehavior + استماع لأحداث التنزيل + التوست
 *  - AI health على Vercel: إعادة قياس (كانت false في 49 ثانية)
 */
import nextEnv from '@next/env';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
nextEnv.loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });

const BASE = (process.env.PROBE_BASE_URL || 'https://dash.cveeez.net').replace(/\/$/, '');
const REF = (process.env.PROBE_REF_URL ?? '').replace(/\/$/, '');
const EMAIL = process.env.PROBE_EMAIL || '', PASSWORD = process.env.PROBE_PASSWORD || '';
const API_KEY = process.env.NEXT_PUBLIC_FIREBASE_API_KEY || '';
const CHROME = process.env.PROBE_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = process.env.PROBE_OUT || 'probe-shots/vps2b';
const DL = resolve(OUT, 'downloads');
mkdirSync(DL, { recursive: true });
let pass = 0, fail = 0; const lines: string[] = [];
const check = (n: string, ok: boolean, d = '') => { ok ? pass++ : fail++; lines.push(`  ${ok ? '✅' : '❌'} ${n}${d ? ` — ${d}` : ''}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const signIn = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: PASSWORD, returnSecureToken: true }) }).then((r) => r.json());
const TOKEN = signIn.idToken as string; if (!TOKEN) { throw new Error('login failed — check PROBE_EMAIL / PROBE_PASSWORD (' + (signIn.error?.message || '') + ')'); }
const auth = { Authorization: `Bearer ${TOKEN}` };

// R2
{
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
  const fd = new FormData(); fd.append('file', new Blob([png], { type: 'image/png' }), 'probe.png'); fd.append('name', `probe-vps-${Date.now()}`); fd.append('scope', 'global');
  const up = await fetch(`${BASE}/api/media-library/upload`, { method: 'POST', headers: auth, body: fd });
  const upj: any = await up.json().catch(() => ({}));
  check('[VPS] رفع لمكتبة الوسائط → R2 بالمفاتيح الجديدة', up.status === 200 && !!upj.r2Url, `status=${up.status} r2Url=${String(upj.r2Url || '').slice(0, 70)}`);
  if (upj.r2Url) { const pub = await fetch(upj.r2Url); check('[VPS] الملف على رابط R2 العام', pub.status === 200 && (pub.headers.get('content-type') || '').includes('image'), `status=${pub.status} ${pub.headers.get('content-type')}`); }
  if (upj.id) { const del = await fetch(`${BASE}/api/media-library?id=${encodeURIComponent(upj.id)}`, { method: 'DELETE', headers: auth }); check('[VPS] حذف عنصر الاختبار', del.status === 200, `status=${del.status}`); }
}
// AI health — مرتين على كل استضافة
for (const [label, base] of ([['VPS', BASE], ...(REF ? [['Vercel', REF]] : [])] as Array<[string, string]>)) {
  const rs: string[] = [];
  for (let i = 0; i < 2; i++) { const t0 = Date.now(); const r = await fetch(`${base}/api/cv/ai-health`, { headers: auth }); const jj: any = await r.json().catch(() => ({})); rs.push(`ok=${jj.ok} ${Date.now() - t0}ms${jj.error ? ` err=${String(jj.error).slice(0, 50)}` : ''}${jj.provider || jj.route ? ` via=${jj.provider || jj.route}` : ''}`); }
  lines.push(`  ℹ️ [${label}] cv/ai-health ×2: ${rs.join(' | ')}`);
}
// الضغط (بعد ما حصة الـrate-limit اتجددت)
{
  const { cert, initializeApp, getApps } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  if (!getApps().length) { const pk = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').replace(/^["']|["']$/g, ''); initializeApp({ credential: cert({ projectId: process.env.FIREBASE_PROJECT_ID!, clientEmail: process.env.FIREBASE_CLIENT_EMAIL!, privateKey: pk }) }); }
  const snap = await getFirestore().collection('cv_documents').orderBy('updatedAt', 'desc').limit(1).get();
  const doc: any = snap.docs[0]?.get('document'); var taskId = String(snap.docs[0]?.get('taskId') || ''); var docId = snap.docs[0]?.id || '';
  const body = JSON.stringify({ profile: doc.profile, document: doc, language: doc.language === 'en' ? 'en' : 'ar' });
  const t0 = Date.now();
  const rs = await Promise.all(Array.from({ length: 6 }, async () => { const t = Date.now(); const r = await fetch(`${BASE}/api/cv-v2/render-pdf`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body }); const b = Buffer.from(await r.arrayBuffer()); return { s: r.status, ok: b.subarray(0, 4).toString() === '%PDF', ms: Date.now() - t }; }));
  check('6 رندر متزامنين كلهم PDF (حد 2 بيصفّ الباقي)', rs.every((r) => r.ok), `statuses=${rs.map((r) => r.s).join(',')} each=${rs.map((r) => r.ms).join('/')}ms total=${Date.now() - t0}ms`);
}

// المتصفح: بحث + تنزيل
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--lang=ar'], defaultViewport: { width: 1440, height: 900 } });
const page = await browser.newPage();
const cdp = await page.createCDPSession();
await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL, eventsEnabled: true });
await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DL }).catch(() => {});
const dlEvents: string[] = [];
cdp.on('Browser.downloadWillBegin', (e: any) => dlEvents.push(`begin:${e.suggestedFilename}`));
cdp.on('Browser.downloadProgress', (e: any) => { if (e.state === 'completed') dlEvents.push('completed'); });
try {
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle2', timeout: 90_000 });
  await page.waitForSelector('input[type="email"]'); await page.type('input[type="email"]', EMAIL); await page.type('input[type="password"]', PASSWORD);
  await Promise.all([page.click('button[type="submit"]'), page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 90_000 }).catch(() => {})]); await sleep(4000);

  await page.goto(`${BASE}/dashboard/whatsapp`, { waitUntil: 'networkidle2', timeout: 90_000 }); await sleep(8000);
  const count = () => page.$$eval('[role="button"][tabindex="0"]', (els) => els.length);
  const n0 = await count();
  const firstName = await page.$$eval('[role="button"][tabindex="0"]', (els) => { for (const el of els.slice(0, 10)) { const w = (el as HTMLElement).innerText.split('\n').map((s) => s.trim()).find((s) => /^[A-Za-z؀-ۿ]{4,}/.test(s) && !/cveee|prompt|سيفيز|برومبت|ماسنجر|بوابة|ساخن|عاجل/i.test(s)); if (w) return w; } return 'Ayman'; });
  const search = await page.$('input[placeholder*="بحث"]');
  await search!.type(firstName.slice(0, 5), { delay: 30 }); await sleep(2500);
  const n1 = await count();
  await search!.click({ clickCount: 3 }); await page.keyboard.press('Backspace'); await sleep(1500);
  await search!.type('2010000000', { delay: 20 }); await sleep(2500);
  const n2 = await count();
  check('البحث بالاسم بيفلتر', n1 < n0 && n1 >= 1, `"${firstName.slice(0, 5)}": ${n0} → ${n1}`);
  check('البحث برقم غير موجود (≥6 أرقام) → صفر', n2 === 0, `2010000000: ${n0} → ${n2}`);
  await page.screenshot({ path: `${OUT}/30-search.png` as `${string}.png` });

  await page.goto(`${BASE}/dashboard/tasks/${taskId}/cv/edit?id=${docId}`, { waitUntil: 'networkidle2', timeout: 90_000 }); await sleep(10_000);
  const clicked = await page.evaluate(() => { const b = Array.from(document.querySelectorAll('button')).find((x) => x.innerText.trim() === 'تنزيل PDF' && x.offsetParent !== null); if (!b) return false; b.click(); return true; });
  let toast = false, modal = '';
  for (let i = 0; i < 30 && !toast; i++) { await sleep(1000); const t = await page.evaluate(() => document.body.innerText); if (/تم تنزيل|PDF downloaded/.test(t)) toast = true; if (/تأكيد|بالإنجليزي|بالعربي|اللغة/.test(t) && i === 3) modal = 'modal?'; }
  await page.screenshot({ path: `${OUT}/31-after-pdf-click.png` as `${string}.png` });
  await sleep(2000);
  const files = readdirSync(DL);
  const pdfOk = files.some((f) => f.endsWith('.pdf') && readFileSync(join(DL, f)).subarray(0, 4).toString() === '%PDF');
  check('زرار «تنزيل PDF» → توست نجاح + ملف PDF فعلي', clicked && toast && pdfOk, `clicked=${clicked} toast=${toast} events=${dlEvents.join(',') || 'none'} files=${files.join(',').slice(0, 80) || 'none'} ${modal}`);
  const wc = await page.evaluate(() => { const b = Array.from(document.querySelectorAll('button')).find((x) => /\bWord\b/.test(x.innerText) && x.offsetParent !== null); if (!b) return false; b.click(); return true; });
  await sleep(12_000);
  const files2 = readdirSync(DL);
  const docxOk = files2.some((f) => f.endsWith('.docx') && readFileSync(join(DL, f)).subarray(0, 2).toString() === 'PK');
  check('زرار «Word» → ملف DOCX فعلي', wc && docxOk, `clicked=${wc} files=${files2.join(',').slice(0, 100) || 'none'}`);
} finally { await browser.close(); }
try { rmSync(DL, { recursive: true, force: true }); } catch {}
console.log(lines.join('\n')); console.log(`\n${pass} ✅   ${fail} ❌`); process.exitCode = fail ? 1 : 0;
