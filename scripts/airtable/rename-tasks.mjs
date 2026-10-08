// Run AFTER deleting the old xlsx-imported "Tasks" table in the Airtable UI.
// Renames our clean "Tasks (Cveeez)" table back to "Tasks" and updates the
// saved table map.
//
// Usage: node scripts/airtable/rename-tasks.mjs

import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const cfg = JSON.parse(await readFile(resolve('migration-data', 'airtable-config.json'), 'utf8'));
const mapPath = resolve('migration-data', 'airtable-tables.json');
const tbls = JSON.parse(await readFile(mapPath, 'utf8'));
const META = `https://api.airtable.com/v0/meta/bases/${cfg.baseId}`;

async function api(url, init) {
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${cfg.pat}`, 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  const t = await res.text();
  const b = t ? JSON.parse(t) : {};
  if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(b.error || b)}`);
  return b;
}

const schema = await api(`${META}/tables`, { method: 'GET' });
const stillForeign = schema.tables.find(t => t.name === 'Tasks');
if (stillForeign && !stillForeign.fields.some(f => f.name === 'firestoreId')) {
  console.error('✗ The old xlsx "Tasks" table still exists. Delete it in the Airtable UI first, then re-run.');
  process.exit(1);
}

const ours = schema.tables.find(t => t.name === 'Tasks (Cveeez)');
if (!ours) {
  console.log('Nothing to rename — no "Tasks (Cveeez)" table found (already renamed?).');
  process.exit(0);
}

await api(`${META}/tables/${ours.id}`, { method: 'PATCH', body: JSON.stringify({ name: 'Tasks' }) });
tbls.tables['Tasks'] = { id: ours.id, name: 'Tasks' };
await writeFile(mapPath, JSON.stringify(tbls, null, 2));
console.log(`✔ Renamed "Tasks (Cveeez)" (${ours.id}) → "Tasks". Map updated.`);
