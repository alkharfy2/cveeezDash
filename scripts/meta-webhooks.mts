/**
 * إدارة اشتراكات الويب هوك على Meta من الترمينال — بديل لوحة المطورين.
 *
 *   npx tsx scripts/meta-webhooks.mts read
 *   npx tsx scripts/meta-webhooks.mts switch https://dash.cveeez.net
 *   npx tsx scripts/meta-webhooks.mts switch <old-host>   # رجوع (Vercel اتقفل 18 سبتمبر 2026)
 *
 * بيقرا التوكنات من .env.production.local (نفس اللي على Vercel/السيرفر). نفس الـAPI
 * اللي زرار «Verify and Save» بينادِيه: POST /{app}/subscriptions — Meta بتعمل
 * handshake (hub.challenge) على الرابط الجديد قبل ما تقبله، فلو الرابط مش شغال
 * الطلب بيفشل ومفيش حاجة بتتغيّر.
 *
 * التطبيقات (اتقرت من Meta بـ /app):
 *   CVeeez      773093112233724   whatsapp_business_account + page (Messenger)
 *   PromptMaster 2476470449481858 whatsapp_business_account (خط المبيعات)
 */
import nextEnv from '@next/env';
nextEnv.loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });

const t = (k: string) => (process.env[k] || '').trim();
const V = t('WHATSAPP_API_VERSION') || 'v21.0';
const G = `https://graph.facebook.com/${V}`;
const [mode, target] = process.argv.slice(2);
if (mode !== 'read' && !(mode === 'switch' && /^https:\/\/[a-z0-9.-]+$/i.test(target || ''))) {
  console.error('usage: meta-webhooks.mts read | switch https://host');
  process.exit(2);
}

const APPS = [
  { label: 'MAIN', app: '773093112233724', secret: t('META_APP_SECRET') },
  { label: 'SALES', app: '2476470449481858', secret: t('SALES_META_APP_SECRET') },
] as const;

async function readAll() {
  for (const a of APPS) {
    const r = await fetch(`${G}/${a.app}/subscriptions?access_token=${a.app}|${a.secret}`);
    const j: any = await r.json().catch(() => ({}));
    if (j.error) { console.log(`  [${a.label}] error: ${JSON.stringify(j.error).slice(0, 160)}`); continue; }
    for (const s of j.data || []) console.log(`  [${a.label}] ${s.object.padEnd(26)} ${s.callback_url}  active=${s.active}  fields=${(s.fields || []).map((f: any) => f.name || f).join(',')}`);
  }
  const pageTok = t('MESSENGER_PAGE_ACCESS_TOKEN'), pageId = t('MESSENGER_PAGE_ID');
  if (pageTok && pageId) {
    const r = await fetch(`${G}/${pageId}/subscribed_apps?fields=id,name,subscribed_fields&access_token=${encodeURIComponent(pageTok)}`);
    const j: any = await r.json().catch(() => ({}));
    const apps = (j.data || []).map((d: any) => `${d.name}(${d.id}) fields=${(d.subscribed_fields || []).join(',')}`);
    console.log(`  [MESSENGER] page ${pageId} subscribed apps: ${apps.length ? apps.join(' | ') : 'NONE — الصفحة مش مشتركة في التطبيق، Messenger webhooks مش بتتبعت'}`);
  }
}

console.log('--- current ---');
await readAll();

if (mode === 'switch') {
  const NEW = target.replace(/\/$/, '');
  const plan = [
    { label: 'MAIN whatsapp', ...APPS[0], object: 'whatsapp_business_account', callback: `${NEW}/api/whatsapp/webhook`, verify: t('WHATSAPP_VERIFY_TOKEN'), fields: 'messages' },
    { label: 'MAIN page (Messenger)', ...APPS[0], object: 'page', callback: `${NEW}/api/messenger/webhook`, verify: t('MESSENGER_VERIFY_TOKEN'), fields: 'messages,message_reads,message_edits' },
    { label: 'SALES whatsapp', ...APPS[1], object: 'whatsapp_business_account', callback: `${NEW}/api/whatsapp/webhook-sales`, verify: t('SALES_WHATSAPP_VERIFY_TOKEN'), fields: 'messages,message_template_status_update,phone_number_quality_update' },
  ];
  console.log(`\n--- switching to ${NEW} ---`);
  let failed = 0;
  for (const p of plan) {
    if (!p.secret || !p.verify) { console.log(`❌ ${p.label}: missing secret/verify token in env`); failed++; continue; }
    const body = new URLSearchParams({ object: p.object, callback_url: p.callback, verify_token: p.verify, fields: p.fields, access_token: `${p.app}|${p.secret}` });
    const t0 = Date.now();
    const r = await fetch(`${G}/${p.app}/subscriptions`, { method: 'POST', body });
    const j: any = await r.json().catch(() => ({}));
    const ok = r.status === 200 && j.success === true;
    if (!ok) failed++;
    console.log(`${ok ? '✅' : '❌'} ${p.label} → ${p.callback}  (${r.status}, ${Date.now() - t0}ms)${ok ? '' : ' ' + JSON.stringify(j).slice(0, 200)}`);
  }
  console.log('\n--- after ---');
  await readAll();
  process.exit(failed ? 1 : 0);
}
