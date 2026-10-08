// Adds delivery + payment-proof fields to the Tasks ✦ table.
// Attachments for the deliverable + payment screenshots (viewable in-grid),
// a URL for the alternate delivery link, and the payment-verification trio.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const c = JSON.parse(await readFile(resolve('migration-data', 'airtable-config.json'), 'utf8'));
const map = JSON.parse(await readFile(resolve('migration-data', 'airtable-tables.json'), 'utf8'));
const TABLE = map.tables['Tasks ✦'].id;
const BASE = `https://api.airtable.com/v0/meta/bases/${c.baseId}/tables/${TABLE}/fields`;

const newFields = [
  { name: 'Delivery Files', type: 'multipleAttachments' },
  { name: 'Delivery Link', type: 'url' },
  { name: 'Payment Proof 1', type: 'multipleAttachments' },
  { name: 'Payment Proof 2', type: 'multipleAttachments' },
  { name: 'paymentVerified', type: 'checkbox', options: { icon: 'check', color: 'greenBright' } },
  { name: 'paymentVerificationStatus', type: 'singleLineText' },
  { name: 'paymentVerifiedAt', type: 'date', options: { dateFormat: { name: 'iso' } } },
];

// Skip any field that already exists (idempotent re-run).
const schema = await (await fetch(`https://api.airtable.com/v0/meta/bases/${c.baseId}/tables`, {
  headers: { Authorization: `Bearer ${c.pat}` },
})).json();
const existing = new Set(
  schema.tables.find(t => t.id === TABLE).fields.map(f => f.name),
);

for (const f of newFields) {
  if (existing.has(f.name)) { console.log(`= ${f.name} exists, skip`); continue; }
  const res = await fetch(BASE, {
    method: 'POST',
    headers: { Authorization: `Bearer ${c.pat}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(f),
  });
  const body = await res.text();
  console.log(`${res.ok ? '+' : '✗'} ${f.name}: ${res.status} ${res.ok ? '' : body.slice(0, 160)}`);
  await new Promise(r => setTimeout(r, 250));
}
console.log('done');
