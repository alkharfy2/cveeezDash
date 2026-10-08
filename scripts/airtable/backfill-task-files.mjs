// Backfills the new delivery/payment fields onto the 1900 existing rows in
// Tasks ✦. Builds a firestoreId -> Airtable recordId index, then PATCHes
// (10 records/req, paced) so existing rows are updated in place — no dupes.
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { stdout } from 'node:process';

const c = JSON.parse(await readFile(resolve('migration-data', 'airtable-config.json'), 'utf8'));
const map = JSON.parse(await readFile(resolve('migration-data', 'airtable-tables.json'), 'utf8'));
const sa = JSON.parse(await readFile(resolve('migration-data', 'new-service-account.json'), 'utf8'));
const TABLE = map.tables['Tasks ✦'].id;
const API = `https://api.airtable.com/v0/${c.baseId}/${TABLE}`;

initializeApp({ credential: cert(sa), projectId: sa.project_id });
const db = getFirestore();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastAt = 0;
async function at(method, body, qs) {
  for (let a = 0; ; a++) {
    const gap = Math.max(0, lastAt + 230 - Date.now());
    if (gap) await sleep(gap);
    lastAt = Date.now();
    const r = await fetch(qs ? `${API}?${qs}` : API, {
      method,
      headers: { Authorization: `Bearer ${c.pat}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 429 && a < 6) { await sleep(1500 * (a + 1)); continue; }
    const t = await r.text();
    if (!r.ok) throw new Error(`${r.status} ${t.slice(0, 200)}`);
    return t ? JSON.parse(t) : {};
  }
}

// 1) firestoreId -> recordId
const idx = new Map();
let offset;
do {
  const u = new URLSearchParams({ pageSize: '100' });
  u.append('fields[]', 'firestoreId');
  if (offset) u.set('offset', offset);
  const d = await at('GET', null, u.toString());
  for (const rec of d.records) {
    const fid = rec.fields.firestoreId;
    if (fid) idx.set(fid, rec.id);
  }
  offset = d.offset;
} while (offset);
console.log(`indexed ${idx.size} Airtable rows`);

const attach = (v) => {
  const arr = Array.isArray(v) ? v.filter((u) => typeof u === 'string' && /^https?:\/\//.test(u)) : [];
  return arr.length ? arr.map((url) => ({ url })) : undefined;
};
const toIso = (v) => {
  if (!v) return null;
  if (typeof v === 'string') return v;
  if (typeof v?.toDate === 'function') return v.toDate().toISOString();
  if (typeof v?._seconds === 'number') return new Date(v._seconds * 1000).toISOString();
  if (typeof v?.seconds === 'number') return new Date(v.seconds * 1000).toISOString();
  return null;
};

// 2) build update payloads from Firestore
const snap = await db.collection('tasks').get();
const updates = [];
snap.forEach((doc) => {
  const recId = idx.get(doc.id);
  if (!recId) return; // not in Airtable yet (live sync will handle)
  const x = doc.data();
  const fields = {};
  const df = attach(x.deliveryUrls); if (df) fields['Delivery Files'] = df;
  if (x.deliveryLink) fields['Delivery Link'] = String(x.deliveryLink);
  const p1 = attach(x.payment1Urls); if (p1) fields['Payment Proof 1'] = p1;
  const p2 = attach(x.payment2Urls); if (p2) fields['Payment Proof 2'] = p2;
  if (typeof x.paymentVerified === 'boolean') fields.paymentVerified = x.paymentVerified;
  if (x.paymentVerificationStatus) fields.paymentVerificationStatus = String(x.paymentVerificationStatus);
  const pv = toIso(x.paymentVerifiedAt); if (pv) fields.paymentVerifiedAt = pv;
  if (Object.keys(fields).length) updates.push({ id: recId, fields });
});
console.log(`${updates.length} rows have file/payment data to backfill`);

// 3) PATCH in batches of 10
let done = 0;
for (let i = 0; i < updates.length; i += 10) {
  await at('PATCH', { records: updates.slice(i, i + 10), typecast: true });
  done += Math.min(10, updates.length - i);
  stdout.write(`\r  backfilled ${done}/${updates.length}`);
}
console.log(`\n✔ backfill complete (${done} rows updated)`);
