// Creates a new, carefully-ordered Tasks table. Airtable creates fields in
// array order = column order, and the first field is the primary field —
// so this is the one thing the API CAN do for "organization": a curated,
// readable column layout. Colors/Views remain a 2-min UI step (API can't).
//
// Temp name "Tasks ✦" to avoid the unique-name clash with the old xlsx
// "Tasks"; renamed to "Tasks" after the user deletes the old tables.
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const c = JSON.parse(await readFile(resolve('migration-data', 'airtable-config.json'), 'utf8'));
const META = `https://api.airtable.com/v0/meta/bases/${c.baseId}/tables`;

const sel = (choices) => ({ choices: choices.map((name) => ({ name })) });
const isoDate = { dateFormat: { name: 'iso' } };

// Curated, human-readable order: identity → client → status → money →
// people → dates → extra → keys → raw backup.
const fields = [
  { name: 'taskId', type: 'singleLineText' },               // primary (readable)
  { name: 'clientName', type: 'singleLineText' },
  { name: 'clientPhone', type: 'singleLineText' },
  { name: 'status', type: 'singleSelect', options: sel(['new', 'in_progress', 'submitted', 'to_review', 'done', 'cancelled']) },
  { name: 'priority', type: 'singleSelect', options: sel(['low', 'medium', 'high', 'urgent']) },
  { name: 'paymentStatus', type: 'singleSelect', options: sel(['unpaid', 'partial', 'paid']) },
  { name: 'financialTotal', type: 'number', options: { precision: 2 } },
  { name: 'financialPaid', type: 'number', options: { precision: 2 } },
  { name: 'financialRemaining', type: 'number', options: { precision: 2 } },
  { name: 'financialCurrency', type: 'singleLineText' },
  { name: 'paymentMethod', type: 'singleLineText' },
  { name: 'designerName', type: 'singleLineText' },
  { name: 'moderatorName', type: 'singleLineText' },
  { name: 'createdAt', type: 'date', options: isoDate },
  { name: 'dueDate', type: 'date', options: isoDate },
  { name: 'completedAt', type: 'date', options: isoDate },
  { name: 'updatedAt', type: 'date', options: isoDate },
  { name: 'clientEmail', type: 'singleLineText' },
  { name: 'clientJobTitle', type: 'singleLineText' },
  { name: 'whatsappSource', type: 'singleLineText' },
  { name: 'notes', type: 'multilineText' },
  { name: 'deliveryLink', type: 'singleLineText' },
  { name: 'createdBy', type: 'singleLineText' },
  { name: 'clientId', type: 'singleLineText' },
  { name: 'designerId', type: 'singleLineText' },
  { name: 'moderatorId', type: 'singleLineText' },
  { name: 'firestoreId', type: 'singleLineText' },          // upsert key (kept)
  { name: 'Raw JSON', type: 'multilineText' },              // lossless backup
];

const res = await fetch(META, {
  method: 'POST',
  headers: { Authorization: `Bearer ${c.pat}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: 'Tasks ✦', fields }),
});
const body = await res.json();
if (!res.ok) { console.error('FAILED', res.status, JSON.stringify(body.error || body)); process.exit(1); }

console.log(`✔ created "Tasks ✦" id=${body.id} fields=${body.fields.length}`);

// Persist the id into the table map so migrate/sync can target it.
const mapPath = resolve('migration-data', 'airtable-tables.json');
const map = JSON.parse(await readFile(mapPath, 'utf8'));
map.tables['Tasks ✦'] = { id: body.id, name: 'Tasks ✦' };
await writeFile(mapPath, JSON.stringify(map, null, 2));
console.log('map updated with Tasks ✦');
