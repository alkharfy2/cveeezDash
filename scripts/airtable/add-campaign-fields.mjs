// Adds Campaign + campaignId columns to Clients and Tasks ✦, then backfills:
//  - Clients: from client.campaign (Firestore)
//  - Tasks ✦: join task.clientPhone -> conversation campaign (conversationId
//    is the normalized phone), so every historical purchase shows its campaign.
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { stdout } from 'node:process';

const c = JSON.parse(await readFile(resolve('migration-data', 'airtable-config.json'), 'utf8'));
const map = JSON.parse(await readFile(resolve('migration-data', 'airtable-tables.json'), 'utf8'));
const sa = JSON.parse(await readFile(resolve('migration-data', 'new-service-account.json'), 'utf8'));
initializeApp({ credential: cert(sa), projectId: sa.project_id });
const db = getFirestore();

const TASKS = map.tables['Tasks ✦'].id;
const CLIENTS = map.tables['Clients'].id;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fb(path, method, body, qs) {
  for (let a = 0; ; a++) {
    const r = await fetch(`https://api.airtable.com/v0/${path}${qs ? '?' + qs : ''}`, {
      method, headers: { Authorization: `Bearer ${c.pat}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 429 && a < 6) { await sleep(1500 * (a + 1)); continue; }
    const t = await r.text(); if (!r.ok) throw new Error(`${r.status} ${t.slice(0, 160)}`);
    await sleep(220); return t ? JSON.parse(t) : {};
  }
}

// 1) add fields (idempotent)
const schema = await fb(`meta/bases/${c.baseId}/tables`, 'GET');
for (const [tid, label] of [[TASKS, 'Tasks ✦'], [CLIENTS, 'Clients']]) {
  const have = new Set(schema.tables.find((t) => t.id === tid).fields.map((f) => f.name));
  for (const f of [{ name: 'Campaign', type: 'singleLineText' }, { name: 'campaignId', type: 'singleLineText' }]) {
    if (have.has(f.name)) { console.log(`= ${label}.${f.name} exists`); continue; }
    await fb(`meta/bases/${c.baseId}/tables/${tid}/fields`, 'POST', f);
    console.log(`+ ${label}.${f.name}`);
  }
}

// 2) phone -> {campaignName,campaignId} index from conversations
const convSnap = await db.collection('whatsapp_conversations').where('entryPoint', '==', 'ctwa').get();
const byPhone = new Map();
convSnap.forEach((d) => {
  const cmp = d.data().campaign;
  if (cmp?.campaignName) byPhone.set(d.id, cmp); // conversationId === normalized phone
});
console.log(`campaign index: ${byPhone.size} phones`);

const normPhone = (p) => {
  let s = String(p || '').replace(/[^0-9]/g, '');
  if (s.startsWith('0') && s.length === 11) s = '2' + s;
  return s;
};

// 3) backfill a table: pull firestoreId+phone, match, PATCH Campaign
async function backfill(tid, label, phoneFieldCandidates, fsCollection) {
  const idx = new Map(); // recordId -> {phone}
  let offset;
  do {
    const u = new URLSearchParams({ pageSize: '100' });
    u.append('fields[]', 'firestoreId');
    for (const pf of phoneFieldCandidates) u.append('fields[]', pf);
    if (offset) u.set('offset', offset);
    const d = await fb(`${c.baseId}/${tid}`, 'GET', null, u.toString());
    for (const r of d.records) idx.set(r.id, r.fields);
    offset = d.offset;
  } while (offset);

  const updates = [];
  for (const [recId, f] of idx) {
    let phone = '';
    for (const pf of phoneFieldCandidates) if (f[pf]) { phone = f[pf]; break; }
    const cmp = byPhone.get(normPhone(phone));
    if (cmp) updates.push({ id: recId, fields: { Campaign: cmp.campaignName, campaignId: cmp.campaignId } });
  }
  let done = 0;
  for (let i = 0; i < updates.length; i += 10) {
    await fb(`${c.baseId}/${tid}`, 'PATCH', { records: updates.slice(i, i + 10), typecast: true });
    done += Math.min(10, updates.length - i);
    stdout.write(`\r  ${label}: ${done}/${updates.length}`);
  }
  console.log(`\n  ${label} backfilled ${done} rows (of ${idx.size})`);
}

await backfill(TASKS, 'Tasks ✦', ['clientPhone'], 'tasks');
await backfill(CLIENTS, 'Clients', ['phone'], 'clients');
console.log('✔ campaign fields added + backfilled');
