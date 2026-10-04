/**
 * ربط صفحات فيسبوك إضافية بإنبوكس الماسنجر في الداشبورد (زي مكة ستور).
 *
 *   npx tsx scripts/messenger-pages.mts list                      # الصفحات اللي الـSystem User شايفها + المربوط حاليًا
 *   npx tsx scripts/messenger-pages.mts add <pageId> <brandId>    # ربط صفحة (مثال: add 1234567890 makkah-store)
 *   npx tsx scripts/messenger-pages.mts remove <pageId>           # فك الربط (المحادثات القديمة بتفضل)
 *
 * الصفحة الأساسية (سيفيز) بتيجي من MESSENGER_PAGE_ID ومش بتتلمس هنا. الصفحات
 * الإضافية بتتسجّل في Firestore `messenger_meta/pages` والسيرفر بيقراها كل ٥ دقايق —
 * مفيش redeploy ولا تعديل .env على السيرفر. التوكن بتاع الصفحة **مش بيتخزن**: السيرفر
 * بيطلعه وقت التشغيل من توكن الـSystem User (cveez-api)، فالشرط الوحيد إن الصفحة تكون
 * متعيّنة للـSystem User ده في Business Settings. شوف src/lib/messenger/pages.ts.
 *
 * `add` بيعمل كمان: يتأكد إن قراية محادثات الصفحة شغالة (ده اللي الـpolling بيعتمد
 * عليه)، ويشترك الصفحة في webhooks التطبيق (POST /{page}/subscribed_apps).
 */
import nextEnv from '@next/env';
nextEnv.loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });
import { cert, initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

const t = (k: string) => (process.env[k] || '').trim();
const G = `https://graph.facebook.com/${t('WHATSAPP_API_VERSION') || 'v22.0'}`;
const SYSTEM_TOKEN = t('FACEBOOK_ACCESS_TOKEN') || t('WHATSAPP_ACCESS_TOKEN');
const PRIMARY = t('MESSENGER_PAGE_ID');
const [mode, pageArg, brandArg] = process.argv.slice(2);
// = the seed ids in src/lib/gateway/brands.ts (a .mts script can't import that .ts module's named exports).
const KNOWN_BRANDS = ['cveeez', 'promptmaster', 'makkah-store', 'wazaef'];

if (!['list', 'add', 'remove'].includes(mode || '') || (mode !== 'list' && !/^\d{5,25}$/.test(pageArg || '')) || (mode === 'add' && !brandArg)) {
  console.error('usage: messenger-pages.mts list | add <pageId> <brandId> | remove <pageId>');
  process.exit(2);
}
if (!SYSTEM_TOKEN) { console.error('❌ FACEBOOK_ACCESS_TOKEN / WHATSAPP_ACCESS_TOKEN مش موجود في .env.production.local'); process.exit(1); }

if (!getApps().length) {
  initializeApp({
    credential: cert({
      projectId: t('FIREBASE_PROJECT_ID'),
      clientEmail: t('FIREBASE_CLIENT_EMAIL'),
      privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').replace(/^["']|["']$/g, ''),
    }),
  });
}
const db = getFirestore();
const regRef = db.collection('messenger_meta').doc('pages');
type Extra = { pageId: string; brandId: string; name?: string; addedAt?: unknown };

async function graph(path: string, token: string, init?: RequestInit): Promise<any> {
  const sep = path.includes('?') ? '&' : '?';
  const r = await fetch(`${G}/${path}${sep}access_token=${encodeURIComponent(token)}`, init);
  return r.json().catch(() => ({ error: { message: `HTTP ${r.status}` } }));
}

async function pageToken(pageId: string): Promise<{ token?: string; name?: string; error?: string }> {
  const j = await graph(`${pageId}?fields=name,access_token`, SYSTEM_TOKEN);
  if (j.error || !j.access_token) return { error: j.error?.message || 'no access_token returned', name: j.name };
  return { token: j.access_token, name: j.name };
}

async function readRegistry(): Promise<Extra[]> {
  return ((await regRef.get()).data()?.extra || []) as Extra[];
}

async function list() {
  const me = await graph('me?fields=id,name', SYSTEM_TOKEN);
  console.log(`System User: ${me.name || '?'} (${me.id || me.error?.message})\n`);
  const acc = await graph('me/accounts?fields=id,name,tasks&limit=100', SYSTEM_TOKEN);
  console.log('الصفحات اللي الـSystem User شايفها:');
  if (acc.error) console.log(`  ❌ ${acc.error.message}`);
  for (const p of acc.data || []) {
    const tag = p.id === PRIMARY ? '  ← الأساسية (سيفيز)' : '';
    console.log(`  ${p.name}  id=${p.id}  tasks=${(p.tasks || []).join(',')}${tag}`);
  }
  const reg = await readRegistry();
  console.log(`\nالصفحات الإضافية المربوطة بالداشبورد (${reg.length}):`);
  for (const p of reg) {
    const tok = await pageToken(p.pageId);
    const conv = tok.token ? await graph(`${p.pageId}/conversations?platform=messenger&limit=1&fields=updated_time`, tok.token) : null;
    const subs = tok.token ? await graph(`${p.pageId}/subscribed_apps?fields=id,name,subscribed_fields`, tok.token) : null;
    const state = (await db.collection('messenger_meta').doc(`poll_state_${p.pageId}`).get()).data();
    console.log(`  ${p.name || '?'}  id=${p.pageId}  brand=${p.brandId}`);
    console.log(`     توكن: ${tok.token ? '✅' : '❌ ' + tok.error}`);
    if (conv) console.log(`     قراية المحادثات (polling): ${conv.error ? '❌ ' + conv.error.message : '✅ آخر تحديث ' + (conv.data?.[0]?.updated_time || 'مفيش محادثات')}`);
    if (subs) console.log(`     webhooks: ${subs.error ? '❌ ' + subs.error.message : (subs.data || []).map((a: any) => `${a.name}[${(a.subscribed_fields || []).join(',')}]`).join(' | ') || 'مش مشتركة'}`);
    console.log(`     آخر polling: ${state?.lastPollAt?.toDate?.().toISOString() || 'لسه'}`);
  }
}

async function add(pageId: string, brandId: string) {
  if (pageId === PRIMARY) { console.error('❌ دي الصفحة الأساسية (سيفيز) — مربوطة أصلًا'); process.exit(1); }
  if (!KNOWN_BRANDS.includes(brandId)) {
    console.warn(`⚠️ البراند "${brandId}" مش من البراندات المعروفة (${KNOWN_BRANDS.join(', ')}) — هيتسجّل بس اسمه هيظهر زي ما هو`);
  }

  console.log(`1) توكن الصفحة ${pageId} من الـSystem User...`);
  const tok = await pageToken(pageId);
  if (!tok.token) {
    console.error(`❌ مفيش توكن: ${tok.error}`);
    console.error('   → في Business Settings: Users → System users → cveez-api → Assign assets → Pages → الصفحة → Full control (أو على الأقل Messaging + Manage Page)');
    process.exit(1);
  }
  console.log(`   ✅ ${tok.name}`);

  console.log('2) تجربة قراية المحادثات (ده اللي بيجيب الرسايل للداشبورد)...');
  const conv = await graph(`${pageId}/conversations?platform=messenger&limit=3&fields=updated_time,participants`, tok.token);
  if (conv.error) {
    console.error(`❌ ${conv.error.message}`);
    console.error('   → الصفحة لازم تتعيّن للـSystem User بصلاحية Messaging، والتطبيق CVeeez لازم يكون عنده pages_messaging + pages_read_engagement');
    process.exit(1);
  }
  console.log(`   ✅ شغالة — ${(conv.data || []).length} محادثة في أول صفحة نتايج`);

  console.log('3) تسجيل الصفحة في الداشبورد (messenger_meta/pages)...');
  const reg = (await readRegistry()).filter((p) => p.pageId !== pageId);
  reg.push({ pageId, brandId, name: tok.name, addedAt: Timestamp.now() });
  await regRef.set({ extra: reg, updatedAt: Timestamp.now() }, { merge: true });
  console.log('   ✅ اتسجلت');

  console.log('4) اشتراك الصفحة في webhooks التطبيق (للمستقبل — بعد موافقة Meta)...');
  const sub = await graph(`${pageId}/subscribed_apps?subscribed_fields=messages,message_reads`, tok.token, { method: 'POST' });
  if (sub.success) console.log('   ✅ اتشتركت');
  else console.log(`   ⚠️ ماتشتركتش (${sub.error?.message}) — مش مشكلة دلوقتي: الرسايل بتيجي بالـpolling. ممكن تتعمل من لوحة المطورين: Messenger → Settings → Webhooks → Add Page`);

  console.log('\n✅ خلاص. السيرفر هيقرا الصفحة الجديدة خلال ٥ دقايق، وأول polling بعدها بيجيب آخر ١٥ محادثة.');
  console.log('   المحادثات هتظهر في الإنبوكس تحت فلتر 🟣 ماسنجر بعلامة «ماسنجر · <اسم البراند>».');
}

async function remove(pageId: string) {
  const reg = await readRegistry();
  const next = reg.filter((p) => p.pageId !== pageId);
  if (next.length === reg.length) { console.log('الصفحة دي مش مربوطة أصلًا'); return; }
  await regRef.set({ extra: next, updatedAt: Timestamp.now() }, { merge: true });
  console.log(`✅ اتفك ربط ${pageId} — السيرفر هيبطل يسحب منها خلال ٥ دقايق. المحادثات القديمة فضلت زي ما هي.`);
}

if (mode === 'list') await list();
else if (mode === 'add') await add(pageArg!, brandArg!);
else await remove(pageArg!);
process.exit(0);
