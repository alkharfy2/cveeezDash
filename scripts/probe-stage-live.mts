/**
 * السيناريو اللي المالك بلّغ عنه بالظبط: **الشارة بتتغيّر بعد البيع ولا لأ؟**
 *
 *   PROBE_EMAIL=... PROBE_PASSWORD=... npx tsx scripts/probe-stage-live.mts
 *
 * بيفتح متصفح حقيقي، يفتح محادثة، يقرا الشارة، وبعدين **من برّه المتصفح**
 * يعمل نفس اللي تسجيل البيع بيعمله (`lockConversationOwnership`) — وبيتأكد إن
 * الشارة اتغيّرت لـ«تم البيع» **من غير ما يقفل المحادثة ويفتحها تاني**.
 *
 * ── ليه القفل من برّه بدل نافذة البيع؟ ───────────────────────────────────────
 * نافذة البيع بتعمل صف حقيقي في `sales` وبتبعت Purchase لميتا. اللي بنختبره
 * هنا هو **تفاعل الواجهة** مع تغيّر المستند، وده بيحصل بنفس الشكل سواء التغيير
 * جه من النافذة أو من أي مكان تاني. فبنتجنب تلويث الإيرادات وتعلّم الإعلان.
 *
 * الحالة الأصلية بترجع في الآخر.
 */
import { mkdirSync } from 'node:fs';
import nextEnv from '@next/env';
nextEnv.loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });
import puppeteer from 'puppeteer-core';
import { cert, initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

const BASE = process.env.PROBE_BASE_URL || 'https://cveeez-dashboard.vercel.app';
const CHROME = process.env.PROBE_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BILAL = 'ZNsoZkD5FMOUOvDqASIR6QlXaT32';
const CONV = process.env.PROBE_CONV || '201004952280';   // محادثة بلال
const OUT = 'probe-shots';
mkdirSync(OUT, { recursive: true });

if (!getApps().length) {
  const pk = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').replace(/^["']|["']$/g, '');
  initializeApp({ credential: cert({
    projectId: process.env.FIREBASE_PROJECT_ID!,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
    privateKey: pk,
  }) });
}
const db = getFirestore();
const ref = db.collection('whatsapp_conversations').doc(CONV);
const before = (await ref.get()).data() || {};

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

/** نص شارة المرحلة في لوحة المحادثة (يسار الشاشة). */
const readChip = () => page.evaluate(() => {
  const labels = ['جديد', 'في محادثة', 'يفكر', 'تم البيع', 'خسارة'];
  for (const b of Array.from(document.querySelectorAll('button'))) {
    const t = (b as HTMLElement).innerText.trim();
    if (labels.includes(t) && b.getBoundingClientRect().x < 900) return t;
  }
  return null;
});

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

  // نضمن نقطة بداية معروفة: مفتوحة، مش مقفولة.
  await ref.set({ ownerLocked: false, ownerModerator: null, coveredBy: [] }, { merge: true });
  await new Promise((r) => setTimeout(r, 2000));

  await page.goto(`${BASE}/dashboard/whatsapp?conversation=${CONV}`, { waitUntil: 'networkidle2', timeout: 90_000 });
  await new Promise((r) => setTimeout(r, 18_000));
  await page.screenshot({ path: `${OUT}/09-before-sale.png` });

  const chipBefore = await readChip();
  console.log(`\n🏷️  الشارة قبل البيع: ${chipBefore ?? '(مفيش)'}`);
  check('الشارة ظاهرة قبل البيع', !!chipBefore && chipBefore !== 'تم البيع', `= ${chipBefore}`);

  // ── نفس اللي تسجيل البيع بيعمله، والمتصفح مفتوح ─────────────────────────
  console.log('💰 بنقفل الملكية (زي تسجيل البيع) والمتصفح مفتوح…');
  await ref.set({
    ownerLocked: true,
    ownerModerator: BILAL,
    ownerModeratorName: 'بلال احمد رمضان',
    ownerLockedReason: 'sale',
    ownerLockedAt: Timestamp.now(),
    needsCoverage: false,
    coveredBy: [],
    updatedAt: Timestamp.now(),
  }, { merge: true });

  // بنستنى الـlistener يوصّل التغيير — من غير أي إعادة تحميل.
  let chipAfter: string | null = null;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    chipAfter = await readChip();
    if (chipAfter === 'تم البيع') break;
  }
  await page.screenshot({ path: `${OUT}/10-after-sale.png` });
  console.log(`🏷️  الشارة بعد البيع:  ${chipAfter ?? '(مفيش)'}`);

  check('🔴 الشارة اتغيّرت لـ«تم البيع» **من غير إعادة فتح**',
    chipAfter === 'تم البيع', `= ${chipAfter}`);

  const url = page.url();
  check('من غير إعادة تحميل الصفحة', url.includes(`conversation=${CONV}`), url);
} finally {
  // ترجيع
  await ref.set({
    ownerLocked: before.ownerLocked ?? false,
    ownerModerator: before.ownerModerator ?? null,
    ownerModeratorName: before.ownerModeratorName ?? null,
    ownerLockedReason: before.ownerLockedReason ?? null,
    needsCoverage: before.needsCoverage ?? false,
    coveredBy: before.coveredBy ?? [],
  }, { merge: true });
  await browser.close();
  console.log('\n♻️  الحالة رجعت');
  console.log(lines.join('\n'));
  console.log(`\n${fail === 0 ? '✅' : '⚠️'}  ${pass} نجح · ${fail} فشل\n`);
  process.exitCode = fail === 0 ? 0 : 1;
}
