// One-time bulk migration: NEW Firestore (cveeezdashfinal) -> Airtable.
// Tables were just created empty, so this batch-creates records (10/req,
// paced under the 5 req/sec base limit). Re-run-safe: skips a table that
// already has records (warns) so it never duplicates.
//
// Usage: node scripts/airtable/migrate.mjs migration-data/new-service-account.json

import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { argv, exit, stdout } from 'node:process';

const keyPath = argv[2];
if (!keyPath) { console.error('Usage: migrate.mjs <new-service-account.json>'); exit(1); }

const cfg = JSON.parse(await readFile(resolve('migration-data', 'airtable-config.json'), 'utf8'));
const tbls = JSON.parse(await readFile(resolve('migration-data', 'airtable-tables.json'), 'utf8'));
const sa = JSON.parse(await readFile(keyPath, 'utf8'));
const { pat: PAT, baseId: BASE } = cfg;

initializeApp({ credential: cert(sa), projectId: sa.project_id });
const db = getFirestore();

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function at(path, init) {
  for (let a = 0; ; a++) {
    const res = await fetch(`https://api.airtable.com/v0/${BASE}/${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${PAT}`, 'Content-Type': 'application/json', ...(init?.headers || {}) },
    });
    if (res.status === 429 && a < 6) { await sleep(1200 * (a + 1)); continue; }
    const t = await res.text();
    const b = t ? JSON.parse(t) : {};
    if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(b.error || b)}`);
    await sleep(230);
    return b;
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
const n = (v) => (typeof v === 'number' ? v : v ? Number(v) || 0 : undefined);
const s = (v) => (v == null || v === '' ? undefined : String(v));
const jsonSafe = (v) => {
  if (v == null) return v;
  if (typeof v?.toDate === 'function') return v.toDate().toISOString();
  if (typeof v?._seconds === 'number') return new Date(v._seconds * 1000).toISOString();
  if (Array.isArray(v)) return v.map(jsonSafe);
  if (typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = jsonSafe(x); return o; }
  return v;
};

const M = {
  tasks: (d) => ({ taskId: s(d.taskId), clientName: s(d.clientName), clientPhone: s(d.clientPhone), clientEmail: s(d.clientEmail), clientJobTitle: s(d.clientJobTitle), status: s(d.status) || 'new', priority: s(d.priority) || 'medium', paymentStatus: s(d.paymentStatus) || 'unpaid', designerName: s(d.designerName), moderatorName: s(d.moderatorName), designerId: s(d.designerId), moderatorId: s(d.moderatorId), financialTotal: n(d.financialTotal), financialPaid: n(d.financialPaid), financialRemaining: n(d.financialRemaining), financialCurrency: s(d.financialCurrency) || 'EGP', paymentMethod: s(d.paymentMethod), whatsappSource: s(d.whatsappSource), createdAt: toIso(d.createdAt), dueDate: toIso(d.dueDate), completedAt: toIso(d.completedAt), updatedAt: toIso(d.updatedAt), notes: s(d.notes), deliveryLink: s(d.deliveryLink), createdBy: s(d.createdBy), clientId: s(d.clientId) }),
  clients: (d) => ({ name: s(d.name), phone: s(d.phone), email: s(d.email), jobTitle: s(d.jobTitle), totalSpent: n(d.totalSpent), tasksCount: n(d.tasksCount), createdAt: toIso(d.createdAt) }),
  leads: (d) => ({ name: s(d.name), phone: s(d.phone), status: s(d.status), source: s(d.source), createdAt: toIso(d.createdAt) }),
  sms_payments: (d) => ({ amount: n(d.amount), senderName: s(d.senderName), phone: s(d.phone), status: s(d.status), matched: Boolean(d.matched || d.matchedTaskId), createdAt: toIso(d.createdAt) }),
  invoices: (d) => ({ invoiceNumber: s(d.invoiceNumber), clientName: s(d.clientName), amount: n(d.amount ?? d.total), status: s(d.status), createdAt: toIso(d.createdAt) }),
  escalations: (d) => ({ conversationId: s(d.conversationId), reason: s(d.reason), status: s(d.status), priority: s(d.priority), createdAt: toIso(d.createdAt) }),
  timeEntries: (d) => ({ userId: s(d.userId), userName: s(d.userName), date: s(d.date), hours: n(d.hours), createdAt: toIso(d.createdAt) }),
};

// table key -> { collection, airtableName }
const PLAN = [
  ['tasks', 'tasks', 'Tasks'],
  ['clients', 'clients', 'Clients'],
  ['leads', 'leads', 'Leads'],
  ['sms_payments', 'sms_payments', 'SMS Payments'],
  ['invoices', 'invoices', 'Invoices'],
  ['escalations', 'escalations', 'Escalations'],
  ['timeEntries', 'timeEntries', 'TimeEntries'],
];

for (const [key, collection, logical] of PLAN) {
  const meta = tbls.tables[logical];
  if (!meta) { console.log(`  [${logical}] no table mapping — skipped`); continue; }
  const tableRef = encodeURIComponent(meta.name);

  // Skip if already populated (re-run safety).
  const head = await at(`${tableRef}?maxRecords=1`, { method: 'GET' });
  if (head.records?.length) { console.log(`  [${logical}] already has records — skipped`); continue; }

  const snap = await db.collection(collection).get();
  const docs = snap.docs;
  let done = 0;
  for (let i = 0; i < docs.length; i += 10) {
    const batch = docs.slice(i, i + 10).map((doc) => {
      const data = doc.data();
      const typed = M[key](data);
      const fields = { firestoreId: doc.id };
      for (const [k, v] of Object.entries(typed)) if (v !== undefined && v !== null) fields[k] = v;
      fields['Raw JSON'] = JSON.stringify(jsonSafe(data));
      return { fields };
    });
    await at(tableRef, { method: 'POST', body: JSON.stringify({ records: batch, typecast: true }) });
    done += batch.length;
    stdout.write(`\r  [${logical}] ${done}/${docs.length}`);
  }
  stdout.write(`\r  [${logical}] ${done}/${docs.length} — done\n`);
}

console.log('\n✔ Bulk migration complete.');
