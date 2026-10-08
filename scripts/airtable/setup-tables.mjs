// Create the 7 Cveeez backup tables in Airtable with correct field types.
//
// Airtable API constraints handled here:
//  - Cannot DELETE a table/field via API → idempotent: reuse a table if it
//    already has our `firestoreId` field; otherwise create fresh.
//  - Table names are unique → if a foreign "Tasks" (the xlsx import) occupies
//    the name, create ours as "Tasks (Cveeez)" and print rename instructions.
//  - Cannot create VIEWS via API → recommended filtered views are printed for
//    the user to add in the UI (typed fields make native filtering work).
//
// Usage: node scripts/airtable/setup-tables.mjs

import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const cfg = JSON.parse(await readFile(resolve('migration-data', 'airtable-config.json'), 'utf8'));
const { pat: PAT, baseId: BASE } = cfg;
const META = `https://api.airtable.com/v0/meta/bases/${BASE}`;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function api(url, init) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      ...init,
      headers: { Authorization: `Bearer ${PAT}`, 'Content-Type': 'application/json', ...(init?.headers || {}) },
    });
    if (res.status === 429 && attempt < 5) { await sleep(1200 * (attempt + 1)); continue; }
    const txt = await res.text();
    const body = txt ? JSON.parse(txt) : {};
    if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(body.error || body)}`);
    await sleep(250);
    return body;
  }
}

const sel = (c) => ({ choices: c.map(name => ({ name })) });
const isoDate = { dateFormat: { name: 'iso' } };
const RAW = { name: 'Raw JSON', type: 'multilineText' };
const FID = { name: 'firestoreId', type: 'singleLineText' };

const TABLES = [
  { table: 'Tasks', fields: [
    FID,
    { name: 'taskId', type: 'singleLineText' },
    { name: 'clientName', type: 'singleLineText' },
    { name: 'clientPhone', type: 'singleLineText' },
    { name: 'clientEmail', type: 'singleLineText' },
    { name: 'clientJobTitle', type: 'singleLineText' },
    { name: 'status', type: 'singleSelect', options: sel(['new','in_progress','submitted','to_review','done','cancelled']) },
    { name: 'priority', type: 'singleSelect', options: sel(['low','medium','high','urgent']) },
    { name: 'paymentStatus', type: 'singleSelect', options: sel(['unpaid','partial','paid']) },
    { name: 'designerName', type: 'singleLineText' },
    { name: 'moderatorName', type: 'singleLineText' },
    { name: 'designerId', type: 'singleLineText' },
    { name: 'moderatorId', type: 'singleLineText' },
    { name: 'financialTotal', type: 'number', options: { precision: 2 } },
    { name: 'financialPaid', type: 'number', options: { precision: 2 } },
    { name: 'financialRemaining', type: 'number', options: { precision: 2 } },
    { name: 'financialCurrency', type: 'singleLineText' },
    { name: 'paymentMethod', type: 'singleLineText' },
    { name: 'whatsappSource', type: 'singleLineText' },
    { name: 'createdAt', type: 'date', options: isoDate },
    { name: 'dueDate', type: 'date', options: isoDate },
    { name: 'completedAt', type: 'date', options: isoDate },
    { name: 'updatedAt', type: 'date', options: isoDate },
    { name: 'notes', type: 'multilineText' },
    { name: 'deliveryLink', type: 'singleLineText' },
    { name: 'createdBy', type: 'singleLineText' },
    { name: 'clientId', type: 'singleLineText' },
    RAW,
  ], views: ['New','In Progress','To Review','Done','Cancelled','Urgent (priority)','Unpaid','Partially Paid'] },
  { table: 'Clients', fields: [FID,
    { name: 'name', type: 'singleLineText' }, { name: 'phone', type: 'singleLineText' },
    { name: 'email', type: 'singleLineText' }, { name: 'jobTitle', type: 'singleLineText' },
    { name: 'totalSpent', type: 'number', options: { precision: 2 } },
    { name: 'tasksCount', type: 'number', options: { precision: 0 } },
    { name: 'createdAt', type: 'date', options: isoDate }, RAW ], views: [] },
  { table: 'Leads', fields: [FID,
    { name: 'name', type: 'singleLineText' }, { name: 'phone', type: 'singleLineText' },
    { name: 'status', type: 'singleSelect', options: sel(['new','contacted','qualified','converted','lost']) },
    { name: 'source', type: 'singleLineText' },
    { name: 'createdAt', type: 'date', options: isoDate }, RAW ], views: [] },
  { table: 'SMS Payments', fields: [FID,
    { name: 'amount', type: 'number', options: { precision: 2 } },
    { name: 'senderName', type: 'singleLineText' }, { name: 'phone', type: 'singleLineText' },
    { name: 'status', type: 'singleLineText' },
    { name: 'matched', type: 'checkbox', options: { icon: 'check', color: 'greenBright' } },
    { name: 'createdAt', type: 'date', options: isoDate }, RAW ], views: [] },
  { table: 'Invoices', fields: [FID,
    { name: 'invoiceNumber', type: 'singleLineText' }, { name: 'clientName', type: 'singleLineText' },
    { name: 'amount', type: 'number', options: { precision: 2 } },
    { name: 'status', type: 'singleLineText' },
    { name: 'createdAt', type: 'date', options: isoDate }, RAW ], views: [] },
  { table: 'Escalations', fields: [FID,
    { name: 'conversationId', type: 'singleLineText' }, { name: 'reason', type: 'singleLineText' },
    { name: 'status', type: 'singleLineText' }, { name: 'priority', type: 'singleLineText' },
    { name: 'createdAt', type: 'date', options: isoDate }, RAW ], views: [] },
  { table: 'TimeEntries', fields: [FID,
    { name: 'userId', type: 'singleLineText' }, { name: 'userName', type: 'singleLineText' },
    { name: 'date', type: 'singleLineText' }, { name: 'hours', type: 'number', options: { precision: 2 } },
    { name: 'createdAt', type: 'date', options: isoDate }, RAW ], views: [] },
];

const schema = await api(`${META}/tables`, { method: 'GET' });
const existing = new Map(schema.tables.map(t => [t.name, t]));
const created = {}; // logical name -> { id, name }
const renameNeeded = [];

for (const def of TABLES) {
  const cur = existing.get(def.table);
  const isOurs = cur && cur.fields.some(f => f.name === 'firestoreId');

  if (isOurs) {
    // Idempotent: add any missing fields.
    const have = new Set(cur.fields.map(f => f.name));
    for (const f of def.fields) {
      if (!have.has(f.name)) {
        await api(`${META}/tables/${cur.id}/fields`, { method: 'POST', body: JSON.stringify(f) });
        console.log(`  + field ${def.table}.${f.name}`);
      }
    }
    created[def.table] = { id: cur.id, name: cur.name };
    console.log(`= ${def.table} already managed (${cur.id})`);
    continue;
  }

  let name = def.table;
  if (cur && !isOurs) {
    name = `${def.table} (Cveeez)`;
    renameNeeded.push({ from: name, to: def.table, foreignId: cur.id });
  }
  const res = await api(`${META}/tables`, {
    method: 'POST',
    body: JSON.stringify({ name, fields: def.fields }),
  });
  created[def.table] = { id: res.id, name };
  console.log(`+ created table "${name}" (${res.id})`);
}

await writeFile(
  resolve('migration-data', 'airtable-tables.json'),
  JSON.stringify({ baseId: BASE, createdAt: new Date().toISOString(), tables: created }, null, 2),
);

console.log('\n✔ Tables ready. Map saved to migration-data/airtable-tables.json');
if (renameNeeded.length) {
  console.log('\n⚠ Name conflicts (foreign xlsx tables occupy the names):');
  for (const r of renameNeeded) {
    console.log(`  - "${r.to}" is taken by foreign table ${r.foreignId}. Delete it in the UI, then`);
    console.log(`    rename "${r.from}" → "${r.to}" (PATCH ${META}/tables/${created[r.to].id}).`);
  }
}
console.log('\nRecommended filtered views to add in the Airtable UI (Tasks):');
console.log('  ' + TABLES[0].views.join(' · '));
