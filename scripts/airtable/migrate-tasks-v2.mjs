// One-time: load all tasks from Firestore (cveeezdashfinal) into the new
// "Tasks ✦" table. Same field mapping as the main migrate script. Empty
// target → pure batch-creates (10/req, paced under Airtable's 5 req/sec).
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { stdout } from 'node:process';

const c = JSON.parse(await readFile(resolve('migration-data', 'airtable-config.json'), 'utf8'));
const map = JSON.parse(await readFile(resolve('migration-data', 'airtable-tables.json'), 'utf8'));
const sa = JSON.parse(await readFile(resolve('migration-data', 'new-service-account.json'), 'utf8'));
const TABLE_ID = map.tables['Tasks ✦'].id;

initializeApp({ credential: cert(sa), projectId: sa.project_id });
const db = getFirestore();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastAt = 0;
async function atCreate(records) {
  for (let a = 0; ; a++) {
    const gap = Math.max(0, lastAt + 230 - Date.now());
    if (gap) await sleep(gap);
    lastAt = Date.now();
    const r = await fetch(`https://api.airtable.com/v0/${c.baseId}/${TABLE_ID}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.pat}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ records, typecast: true }),
    });
    if (r.status === 429 && a < 6) { await sleep(1500 * (a + 1)); continue; }
    const t = await r.text();
    if (!r.ok) throw new Error(`${r.status} ${t.slice(0, 200)}`);
    return;
  }
}

const toIso = (v) => {
  if (!v) return null;
  if (typeof v === 'string') return v;
  if (typeof v?.toDate === 'function') return v.toDate().toISOString();
  if (typeof v?._seconds === 'number') return new Date(v._seconds * 1000).toISOString();
  if (typeof v?.seconds === 'number') return new Date(v.seconds * 1000).toISOString();
  return null;
};
const S = (v) => (v == null || v === '' ? undefined : String(v));
const N = (v) => (typeof v === 'number' ? v : v ? Number(v) || 0 : undefined);
const jsonSafe = (v) => {
  if (v == null) return v;
  if (typeof v?.toDate === 'function') return v.toDate().toISOString();
  if (typeof v?._seconds === 'number') return new Date(v._seconds * 1000).toISOString();
  if (Array.isArray(v)) return v.map(jsonSafe);
  if (typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = jsonSafe(x); return o; }
  return v;
};
const mapTask = (d) => ({
  taskId: S(d.taskId), clientName: S(d.clientName), clientPhone: S(d.clientPhone),
  status: S(d.status) || 'new', priority: S(d.priority) || 'medium', paymentStatus: S(d.paymentStatus) || 'unpaid',
  financialTotal: N(d.financialTotal), financialPaid: N(d.financialPaid), financialRemaining: N(d.financialRemaining),
  financialCurrency: S(d.financialCurrency) || 'EGP', paymentMethod: S(d.paymentMethod),
  designerName: S(d.designerName), moderatorName: S(d.moderatorName),
  createdAt: toIso(d.createdAt), dueDate: toIso(d.dueDate), completedAt: toIso(d.completedAt), updatedAt: toIso(d.updatedAt),
  clientEmail: S(d.clientEmail), clientJobTitle: S(d.clientJobTitle), whatsappSource: S(d.whatsappSource),
  notes: S(d.notes), deliveryLink: S(d.deliveryLink), createdBy: S(d.createdBy),
  clientId: S(d.clientId), designerId: S(d.designerId), moderatorId: S(d.moderatorId),
});

const snap = await db.collection('tasks').get();
const docs = snap.docs;
let done = 0;
for (let i = 0; i < docs.length; i += 10) {
  const batch = docs.slice(i, i + 10).map((doc) => {
    const data = doc.data();
    const typed = mapTask(data);
    const fields = { firestoreId: doc.id };
    for (const [k, v] of Object.entries(typed)) if (v !== undefined && v !== null) fields[k] = v;
    fields['Raw JSON'] = JSON.stringify(jsonSafe(data));
    return { fields };
  });
  await atCreate(batch);
  done += batch.length;
  stdout.write(`\r  Tasks ✦: ${done}/${docs.length}`);
}
console.log(`\n✔ migrated ${done} tasks into "Tasks ✦"`);
