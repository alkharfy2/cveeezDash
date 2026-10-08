// Closes the historical gap: for every PURCHASED CTWA conversation, stamp the
// campaign onto the client doc + that client's tasks (Firestore) and patch the
// matching Airtable Clients/Tasks rows. Mirrors the new production
// propagateCampaignFromConversation logic — also serves as its verification.
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const c = JSON.parse(await readFile(resolve('migration-data', 'airtable-config.json'), 'utf8'));
const map = JSON.parse(await readFile(resolve('migration-data', 'airtable-tables.json'), 'utf8'));
const sa = JSON.parse(await readFile(resolve('migration-data', 'new-service-account.json'), 'utf8'));
initializeApp({ credential: cert(sa), projectId: sa.project_id });
const db = getFirestore();

const norm = (p) => { let s = String(p || '').replace(/[^0-9]/g, ''); if (s.startsWith('0') && s.length === 11) s = '2' + s; return s; };
const phoneVariants = (p) => { const d = String(p || '').replace(/[^0-9]/g, ''); return [...new Set([norm(p), d, '+' + d, '0' + d.slice(-10)])]; };
async function firstMatch(col, field, vals) { for (const v of vals) { const q = await db.collection(col).where(field, '==', v).limit(1).get(); if (!q.empty) return q.docs[0]; } return null; }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let lastAt = 0;
async function at(path, method, body, qs) {
  for (let a = 0; ; a++) {
    const g = Math.max(0, lastAt + 230 - Date.now()); if (g) await sleep(g); lastAt = Date.now();
    const r = await fetch(`https://api.airtable.com/v0/${path}${qs ? '?' + qs : ''}`, {
      method, headers: { Authorization: `Bearer ${c.pat}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 429 && a < 6) { await sleep(1500 * (a + 1)); continue; }
    const t = await r.text(); if (!r.ok) throw new Error(`${r.status} ${t.slice(0, 150)}`);
    return t ? JSON.parse(t) : {};
  }
}
// firestoreId -> Airtable recordId for a table
async function indexTable(tid) {
  const m = new Map(); let off;
  do {
    const u = new URLSearchParams({ pageSize: '100' }); u.append('fields[]', 'firestoreId');
    if (off) u.set('offset', off);
    const d = await at(`${c.baseId}/${tid}`, 'GET', null, u.toString());
    for (const r of d.records) if (r.fields.firestoreId) m.set(r.fields.firestoreId, r.id);
    off = d.offset;
  } while (off);
  return m;
}
const CLIENTS_T = map.tables['Clients'].id, TASKS_T = map.tables['Tasks ✦'].id;
const cIdx = await indexTable(CLIENTS_T);
const tIdx = await indexTable(TASKS_T);

const snap = await db.collection('whatsapp_conversations').where('entryPoint', '==', 'ctwa').get();
let clientsFs = 0, tasksFs = 0, clientsAt = 0, tasksAt = 0, convs = 0;
for (const d of snap.docs) {
  const x = d.data();
  if (!(x.tags || []).includes('purchased')) continue;
  const campaign = x.campaign;
  if (!campaign?.campaignId) continue;
  convs++;
  const vars = phoneVariants(x.clientPhone || d.id);

  // client (try clientId, then every phone variant)
  let clientId = x.clientId;
  if (!clientId) { const cd = await firstMatch('clients', 'phone', vars); if (cd) clientId = cd.id; }
  if (clientId) {
    const cRef = db.collection('clients').doc(clientId);
    const cs = await cRef.get();
    if (cs.exists && cs.data()?.campaign?.campaignId !== campaign.campaignId) { await cRef.set({ campaign }, { merge: true }); clientsFs++; }
    const recId = cIdx.get(clientId);
    if (recId) { await at(`${c.baseId}/${CLIENTS_T}`, 'PATCH', { records: [{ id: recId, fields: { Campaign: campaign.campaignName, campaignId: campaign.campaignId } }], typecast: true }); clientsAt++; }
  }
  // tasks by every phone variant
  const taskDocs = new Map();
  for (const v of vars) { const ts = await db.collection('tasks').where('clientPhone', '==', v).limit(25).get(); ts.forEach(t => taskDocs.set(t.id, t)); }
  for (const t of taskDocs.values()) {
    if (t.data().campaign?.campaignId !== campaign.campaignId) { await t.ref.set({ campaign }, { merge: true }); tasksFs++; }
    const recId = tIdx.get(t.id);
    if (recId) { await at(`${c.baseId}/${TASKS_T}`, 'PATCH', { records: [{ id: recId, fields: { Campaign: campaign.campaignName, campaignId: campaign.campaignId } }], typecast: true }); tasksAt++; }
  }
}
console.log(`purchased CTWA convs: ${convs}`);
console.log(`Firestore -> clients:${clientsFs} tasks:${tasksFs} | Airtable -> clients:${clientsAt} tasks:${tasksAt}`);
