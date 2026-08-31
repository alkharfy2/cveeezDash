/**
 * فحص الحصرية في الإنبوكس — **عدّ حقيقي**، مش نظرة على لقطة.
 *
 *   PROBE_EMAIL=... PROBE_PASSWORD=... npx tsx scripts/probe-ui-exclusivity.mts
 *
 * بيعدّ الصفوف اللي الإنبوكس رسمها فعلاً لمودريتور، وبيقارنها بالعدد اللي
 * القاعدة بتسمح بيه من Firestore. لو الاتنين اتفقوا، الحصرية شغالة.
 *
 * ── ليه كده مش بالعين ────────────────────────────────────────────────────────
 * لقطة الشاشة ورّت محادثات باسم زمايل، فاستنتجت إن الحصرية مكسورة. بس القاعدة
 * **بتسمح** بمحادثة زميل لو `needsCoverage` (العميل مستني ومحدش رد) أو
 * `escalated`. العين مش هتفرّق — العدّ هيفرّق.
 */
import nextEnv from '@next/env';
nextEnv.loadEnvConfig(process.cwd(), true, { info: () => {}, error: console.error });
import puppeteer from 'puppeteer-core';
import { cert, initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const BASE = process.env.PROBE_BASE_URL || 'https://cveeez-dashboard.vercel.app';
const EMAIL = process.env.PROBE_EMAIL!;
const PASSWORD = process.env.PROBE_PASSWORD!;
const CHROME = process.env.PROBE_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

if (!getApps().length) {
  const pk = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').replace(/^["']|["']$/g, '');
  initializeApp({ credential: cert({
    projectId: process.env.FIREBASE_PROJECT_ID!,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
    privateKey: pk,
  }) });
}
const db = getFirestore();
// import ديناميكي: الاستيراد الثابت من ملف TS بيفشل في tsx (ESM/CJS interop)
const { canSeeConversation } = await import('../src/lib/whatsapp/ownership.js');

// ── المتوقّع من القاعدة ──────────────────────────────────────────────────────
const UID = 'ZNsoZkD5FMOUOvDqASIR6QlXaT32'; // بلال
const me = { uid: UID, role: 'moderator' };
const snap = await db.collection('whatsapp_conversations').get();

let allowed = 0, blocked = 0;
const reasons: Record<string, number> = { mine: 0, ai: 0, unassigned: 0, coverage: 0, escalated: 0 };
const allowedNames = new Set<string>();

for (const d of snap.docs) {
  const c = d.data() as Record<string, unknown>;
  const esc = c.escalated === true;
  const can = esc || canSeeConversation(c as never, me);
  if (!can) { blocked++; continue; }
  allowed++;
  const owner = c.assignedModerator as string | undefined;
  if (owner === UID) reasons.mine++;
  else if (owner === 'AI') reasons.ai++;
  else if (!owner) reasons.unassigned++;
  else if (c.needsCoverage === true) reasons.coverage++;
  else if (esc) reasons.escalated++;
  if (c.clientName) allowedNames.add(String(c.clientName));
}

console.log(`\n📐 القاعدة بتسمح بـ ${allowed} من ${snap.size} · مخفي ${blocked}`);
console.log(`   بتاعته: ${reasons.mine} · AI: ${reasons.ai} · بلا صاحب: ${reasons.unassigned}`
  + ` · تغطية: ${reasons.coverage} · تصعيد: ${reasons.escalated}`);

// ── اللي الواجهة رسمته فعلاً ────────────────────────────────────────────────
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
try {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await page.waitForSelector('input[type="email"]', { timeout: 30_000 });
  await page.type('input[type="email"]', EMAIL);
  await page.type('input[type="password"]', PASSWORD);
  await page.click('button[type="submit"]');
  await new Promise((r) => setTimeout(r, 10_000));

  await page.goto(`${BASE}/dashboard/whatsapp`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  // الإنبوكس بيحمّل تدريجيًا — بنستنى لحد ما العدد يستقر.
  let prev = -1, stable = 0;
  const countRows = () => page.evaluate(() => {
    const phones = new Set<string>();
    document.querySelectorAll('*').forEach((el) => {
      const t = (el as HTMLElement).childElementCount === 0 ? (el as HTMLElement).innerText || '' : '';
      const m = t.match(/^\+?\d{10,15}$/);
      if (m) phones.add(m[0].replace(/\D/g, ''));
    });
    return phones.size;
  });
  for (let i = 0; i < 25; i++) {
    await new Promise((r) => setTimeout(r, 2500));
    const n = await countRows();
    if (n === prev) { stable++; if (stable >= 3 && n > 0) break; } else { stable = 0; prev = n; }
  }

  // نسحب أسماء المالكين الظاهرة على الصفوف («← اسم»).
  const ownersShown = await page.evaluate(() => {
    const out = new Set<string>();
    document.querySelectorAll('*').forEach((el) => {
      if ((el as HTMLElement).childElementCount !== 0) return;
      const t = ((el as HTMLElement).innerText || '').trim();
      if (t.startsWith('←') && t.length < 60) out.add(t.replace(/^←\s*/, ''));
    });
    return [...out];
  });

  console.log(`\n🖥️  الواجهة رسمت ${prev} محادثة`);
  console.log(`   المالكين الظاهرين: ${ownersShown.join(' · ') || '—'}`);

  const ok = prev > 0 && prev <= allowed;
  console.log(`\n${ok ? '✅' : '❌'} الواجهة ${ok ? 'ملتزمة بالقاعدة' : 'بتعرض أكتر من المسموح'}`
    + ` (رسمت ${prev} · مسموح ${allowed} · الإجمالي ${snap.size})`);
  process.exitCode = ok ? 0 : 1;
} finally {
  await browser.close();
}
