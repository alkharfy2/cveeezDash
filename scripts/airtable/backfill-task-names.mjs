// Backfills designerName / moderatorName onto the existing rows in Tasks ✦.
// Tasks were saved with designerId/moderatorId only, so those two columns are
// empty for ~1900 rows. Resolves names from the users collection and PATCHes
// existing rows in place (10/req, paced) — no dupes, no new rows.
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

// 0) userId -> name (one read of the whole users collection)
const userName = new Map();
const usersSnap = await db.collection('users').get();
usersSnap.forEach((u) => {
  const n = String(u.data()?.name || '').trim();
  if (n) userName.set(u.id, n);
});
console.log(`loaded ${userName.size} user names`);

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

// 2) build update payloads from Firestore
const snap = await db.collection('tasks').get();
const updates = [];
snap.forEach((doc) => {
  const recId = idx.get(doc.id);
  if (!recId) return; // not in Airtable yet (live sync will handle)
  const x = doc.data();
  const fields = {};
  if (!x.designerName && x.designerId) {
    const n = userName.get(x.designerId);
    if (n) fields.designerName = n;
  }
  if (!x.moderatorName && x.moderatorId) {
    const n = userName.get(x.moderatorId);
    if (n) fields.moderatorName = n;
  }
  if (Object.keys(fields).length) updates.push({ id: recId, fields });
});
console.log(`${updates.length} rows have designer/moderator names to backfill`);

// 3) PATCH in batches of 10
let done = 0;
for (let i = 0; i < updates.length; i += 10) {
  await at('PATCH', { records: updates.slice(i, i + 10), typecast: true });
  done += Math.min(10, updates.length - i);
  stdout.write(`\r  backfilled ${done}/${updates.length}`);
}
console.log(`\n✔ backfill complete (${done} rows updated)`);
