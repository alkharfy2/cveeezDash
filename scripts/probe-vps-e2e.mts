/**
 * فحص شامل للداشبورد على استضافة جديدة (VPS) مقابل Vercel — بحساب حقيقي.
 *
 *   PROBE_EMAIL=... PROBE_PASSWORD=... npx tsx scripts/probe-vps-e2e.mts
 *   PROBE_BASE_URL   الافتراضي https://dash.cveeez.net
 *   PROBE_REF_URL    مرجع للمقارنة (الافتراضي Vercel) — فاضي = بدون مقارنة
 *   PROBE_CHROME     مسار Chrome محلي (للجزء المرئي)
 *   PROBE_OUT        مجلد اللقطات (الافتراضي probe-shots/vps)
 *
 * ── ما يعمله ─────────────────────────────────────────────────────────────────
 *  1. Firebase Admin (من .env.production.local): يجيب آخر مستند CV حقيقي
 *     (cv_documents) — قراءة فقط، عشان نرندر PDF من بيانات حقيقية مش وهمية.
 *  2. تسجيل دخول REST → ID token، ثم نفس مسارات الـAPI على الاستضافتين:
 *     document / render-pdf / cover-letter / docx / admin-overview — بيتأكد من
 *     المحتوى (بايتات %PDF، توقيع docx) مش من كود الحالة بس، وبيقارن الحجم.
 *  3. متصفح Chrome حقيقي: دخول بالفورم، زيارة الصفحات الأساسية، تجميع أخطاء
 *     الـconsole والطلبات الفاشلة (≥400) ولقطات شاشة.
 *
 * ── قواعد الأمان ─────────────────────────────────────────────────────────────
 * صفر كتابة على Firestore، صفر رسايل. الرندر بيطلع ملفات في الذاكرة وبس.
 */
import nextEnv from '@next/env';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

nextEnv.loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });

const BASE = (process.env.PROBE_BASE_URL || 'https://dash.cveeez.net').replace(/\/$/, '');
const REF = (process.env.PROBE_REF_URL ?? 'https://cveeez-dashboard.vercel.app').replace(/\/$/, '');
const EMAIL = process.env.PROBE_EMAIL || '';
const PASSWORD = process.env.PROBE_PASSWORD || '';
const API_KEY = process.env.NEXT_PUBLIC_FIREBASE_API_KEY || '';
const CHROME = process.env.PROBE_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = process.env.PROBE_OUT || 'probe-shots/vps';

if (!EMAIL || !PASSWORD) throw new Error('محتاج PROBE_EMAIL و PROBE_PASSWORD');
if (!API_KEY) throw new Error('محتاج NEXT_PUBLIC_FIREBASE_API_KEY (.env.production.local)');
mkdirSync(OUT, { recursive: true });

let pass = 0, fail = 0;
const lines: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { pass++; lines.push(`  ✅ ${name}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; lines.push(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`); }
}
const section = (t: string) => lines.push(`\n${t}`);
const ms = (t0: number) => `${Date.now() - t0}ms`;

// ── 1) بيانات حقيقية للرندر (قراءة فقط) ─────────────────────────────────────
section('1) Firestore (Admin, قراءة فقط)');
let docId = '', taskId = '', clientName = '', conversationId = '';
{
  const { cert, initializeApp, getApps } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  if (!getApps().length) {
    const pk = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').replace(/^["']|["']$/g, '');
    initializeApp({ credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID!,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
      privateKey: pk,
    }) });
  }
  const db = getFirestore();
  const snap = await db.collection('cv_documents').orderBy('updatedAt', 'desc').limit(1).get();
  check('لقينا مستند CV حقيقي', !snap.empty);
  if (!snap.empty) {
    const d = snap.docs[0];
    docId = d.id;
    taskId = String(d.get('taskId') || '');
    clientName = String(d.get('clientName') || '');
    conversationId = String(d.get('conversationId') || '');
    lines.push(`     docId=${docId.slice(0, 8)}… task=${taskId.slice(0, 8)}… client=${clientName.slice(0, 20)}`);
  }
}

// ── 2) دخول REST ─────────────────────────────────────────────────────────────
section('2) تسجيل الدخول (Identity Toolkit)');
const signIn = await fetch(
  `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${API_KEY}`,
  { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD, returnSecureToken: true }) },
).then((r) => r.json());
check('دخول ناجح', !!signIn.idToken, signIn.error?.message || `uid=${String(signIn.localId || '').slice(0, 8)}`);
if (!signIn.idToken) { console.log(lines.join('\n')); process.exitCode = 1; throw new Error('login failed — check PROBE_EMAIL / PROBE_PASSWORD'); }
const TOKEN = signIn.idToken as string;

type Hit = { status: number; ms: number; ct: string; bytes: number; head: string; json?: any; xfit?: string };
async function hit(base: string, path: string, init: RequestInit = {}): Promise<Hit> {
  const t0 = Date.now();
  try {
    const r = await fetch(`${base}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}`, ...(init.headers || {}) },
    });
    const buf = Buffer.from(await r.arrayBuffer());
    const ct = r.headers.get('content-type') || '';
    let json: any;
    if (ct.includes('json')) { try { json = JSON.parse(buf.toString('utf8')); } catch {} }
    return { status: r.status, ms: Date.now() - t0, ct, bytes: buf.length, head: buf.subarray(0, 4).toString('latin1'), json, xfit: r.headers.get('x-cv-fit') || undefined };
  } catch (e) {
    return { status: 0, ms: Date.now() - t0, ct: '', bytes: 0, head: String(e).slice(0, 60) };
  }
}

// ── 3) الـAPI على الاستضافتين ────────────────────────────────────────────────
section(`3) API — ${BASE}${REF ? `  (مرجع: ${REF})` : ''}`);
let profile: any = null, document_: any = null, language = 'ar';
if (docId) {
  const d = await hit(BASE, `/api/cv/document?docId=${encodeURIComponent(docId)}`);
  check('GET /api/cv/document', d.status === 200 && !!d.json?.document?.profile, `status=${d.status} ${d.ms}ms`);
  document_ = d.json?.document; profile = document_?.profile;
  language = document_?.language === 'en' ? 'en' : 'ar';
}

const targets = REF ? [['VPS', BASE], ['Vercel', REF]] as const : [['VPS', BASE]] as const;
const sizes: Record<string, Record<string, number>> = {};
for (const [label, base] of targets) {
  sizes[label] = {};
  if (profile && document_) {
    const pdf = await hit(base, '/api/cv-v2/render-pdf', { method: 'POST', body: JSON.stringify({ profile, document: document_, language }) });
    check(`[${label}] render-pdf → PDF حقيقي`, pdf.status === 200 && pdf.head === '%PDF' && pdf.bytes > 10_000,
      `status=${pdf.status} ${pdf.ct.split(';')[0]} ${pdf.bytes}B ${pdf.ms}ms${pdf.xfit ? ` ${pdf.xfit}` : ''}${pdf.json?.error ? ` err=${pdf.json.error}` : ''}`);
    sizes[label].pdf = pdf.bytes;

    const cl = await hit(base, '/api/cv-v2/export-cover-letter', { method: 'POST',
      body: JSON.stringify({ profile, letter: 'خطاب تقديم تجريبي — فحص الاستضافة.\n\nسطر تاني.', language }) });
    check(`[${label}] export-cover-letter → PDF حقيقي (المسار اللي كان مكسور)`, cl.status === 200 && cl.head === '%PDF' && cl.bytes > 5_000,
      `status=${cl.status} ${cl.ct.split(';')[0]} ${cl.bytes}B ${cl.ms}ms${cl.json?.error ? ` err=${cl.json.error}` : ''}`);
    sizes[label].cl = cl.bytes;

    const dx = await hit(base, '/api/cv-v2/export-docx', { method: 'POST', body: JSON.stringify({ profile, document: document_, language }) });
    check(`[${label}] export-docx → DOCX حقيقي`, dx.status === 200 && dx.head.startsWith('PK') && dx.bytes > 5_000,
      `status=${dx.status} ${dx.bytes}B ${dx.ms}ms${dx.json?.error ? ` err=${dx.json.error}` : ''}`);
    sizes[label].docx = dx.bytes;
  }
  const ov = await hit(base, '/api/dashboard/admin-overview');
  check(`[${label}] admin-overview`, ov.status === 200 || ov.status === 403, `status=${ov.status} ${ov.ms}ms${ov.status === 403 ? ' (الحساب مش أدمن — سلوك صح)' : ''}`);
  const noauthRes = await fetch(`${base}/api/cron/ownership-handoff`).catch(() => null);
  const noauth = noauthRes?.status ?? 0;
  const noauthBody = noauthRes ? await noauthRes.text().catch(() => '') : '';
  // Vercel answers every /api/cron/* with an idle 200 since the crons moved (src/middleware.ts).
  const noopHost = noauth === 200 && /cron-host-moved/.test(noauthBody);
  check(`[${label}] كرون بدون توكن مرفوض`, noauth === 401 || noopHost, `status=${noauth}${noopHost ? ' (idle no-op — crons moved)' : ''}`);
  const mcp = await fetch(`${base}/api/mcp-viewer/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((r) => r.status).catch(() => 0);
  check(`[${label}] MCP بدون توكن مرفوض`, mcp === 401, `status=${mcp}`);
}
if (REF && sizes.VPS?.pdf && sizes.Vercel?.pdf) {
  const ratio = sizes.VPS.pdf / sizes.Vercel.pdf;
  check('حجم PDF متقارب بين الاستضافتين (نفس المحتوى، Chromium مختلف)', ratio > 0.7 && ratio < 1.4, `VPS/Vercel = ${ratio.toFixed(2)}`);
}

// ── 4) متصفح حقيقي ───────────────────────────────────────────────────────────
section(`4) متصفح Chrome حقيقي — ${BASE}`);
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--lang=ar'], defaultViewport: { width: 1440, height: 900 } });
const page = await browser.newPage();
const consoleErrors: string[] = [];
const failed: string[] = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 160)); });
page.on('pageerror', (e) => consoleErrors.push(`PAGEERROR: ${String(e).slice(0, 160)}`));
page.on('response', (r) => {
  const u = r.url();
  if (r.status() >= 400 && u.startsWith(BASE) && !/\/favicon|\/_next\/image/.test(u)) failed.push(`${r.status()} ${r.request().method()} ${u.replace(BASE, '')}`.slice(0, 140));
});
async function shot(name: string) { await page.screenshot({ path: `${OUT}/${name}.png` as `${string}.png` }); }

try {
  const t0 = Date.now();
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle2', timeout: 90_000 });
  await page.waitForSelector('input[type="email"]', { timeout: 30_000 });
  await page.type('input[type="email"]', EMAIL, { delay: 10 });
  await page.type('input[type="password"]', PASSWORD, { delay: 10 });
  await Promise.all([
    page.click('button[type="submit"]'),
    page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 90_000 }).catch(() => {}),
  ]);
  await new Promise((r) => setTimeout(r, 5000));
  check('دخول بالفورم → /dashboard', page.url().includes('/dashboard'), `${page.url().replace(BASE, '')} ${ms(t0)}`);
  await shot('01-home');

  const pages: Array<[string, string, string]> = [
    ['02-inbox', '/dashboard/whatsapp', 'الإنبوكس'],
    ['03-tasks', '/dashboard/tasks', 'المهام'],
    ...(taskId ? [['04-task', `/dashboard/tasks/${taskId}`, 'صفحة مهمة'] as [string, string, string]] : []),
    ...(taskId && docId ? [['05-cv-editor', `/dashboard/tasks/${taskId}/cv/edit?id=${docId}`, 'محرر الـCV'] as [string, string, string]] : []),
    ['06-performance', '/dashboard/moderator-performance', 'لوحة المودريتورز'],
    ['07-numbers', '/dashboard/whatsapp/numbers', 'أرقام البوابة'],
    ['08-salary', '/dashboard/salary', 'المرتب'],
  ];
  for (const [name, path, label] of pages) {
    const before = { c: consoleErrors.length, f: failed.length };
    const t = Date.now();
    let navErr = '';
    await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle2', timeout: 90_000 }).catch((e) => { navErr = String(e).slice(0, 80); });
    await new Promise((r) => setTimeout(r, name === '05-cv-editor' ? 12_000 : 6_000));
    await shot(name);
    const title = await page.title().catch(() => '');
    const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 200) || '').catch(() => '');
    const crashed = /Application error|Internal Server Error|500/.test(bodyText) && bodyText.length < 120;
    const newFails = failed.slice(before.f);
    const newCons = consoleErrors.slice(before.c);
    check(`${label} (${path})`, !navErr && !crashed && page.url().startsWith(BASE),
      `${ms(t)} title="${title.slice(0, 30)}"${navErr ? ` nav=${navErr}` : ''}${newFails.length ? ` fails=${newFails.length}` : ''}${newCons.length ? ` consoleErr=${newCons.length}` : ''}`);
    for (const f of newFails) lines.push(`       ↳ ${f}`);
    for (const c of newCons.slice(0, 3)) lines.push(`       ↳ console: ${c}`);
  }
} finally {
  await browser.close();
}

console.log(lines.join('\n'));
console.log(`\n${pass} ✅   ${fail} ❌   لقطات: ${OUT}/`);
// exitCode (not process.exit): lets Firebase Admin's gRPC handles close first — a hard exit trips a libuv assertion on Windows.
process.exitCode = fail ? 1 : 0;
