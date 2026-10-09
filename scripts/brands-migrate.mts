// Local command: tsx scripts/brands-migrate.mts. Dry-run is the default.
import * as adminNs from '../src/lib/firebase-admin';
import * as registryNs from '../src/lib/brands/registry';
import type { MigrationSource } from '../src/lib/brands/migration';
import * as migrationNs from '../src/lib/brands/migration';
import { readFileSync } from 'node:fs';
import { cert, initializeApp, getApps } from 'firebase-admin/app';
// Local runs: initialise from the service-account file before src/ helpers read env vars.
if (!getApps().length) {
  initializeApp({ credential: cert(JSON.parse(readFileSync('migration-data/new-service-account.json', 'utf8'))) });
}
// tsx loads src/ as CommonJS: take the exports from the default object (named ESM imports fail).
const cjs = <T>(ns: T): T => ((ns as { default?: T }).default ?? ns);
const { getAdminDb } = cjs(adminNs);
const { LEGACY_FORM_IDS, FALLBACK_BRANDS } = cjs(registryNs);
const { planBrandsMigration } = cjs(migrationNs);
const apply = process.argv.includes('--apply');
const db = getAdminDb();
const sources: MigrationSource[] = [];
// Only the two pre-existing order forms are migration data. Gateway seeds are display defaults.
for (const id of LEGACY_FORM_IDS) sources.push({ id, data: FALLBACK_BRANDS.find(b => b.id === id), source: 'BRAND_FORMS' });
const [registry, pages, sessions] = await Promise.all([
  db.collection('gateway_brands').get(), db.collection('messenger_meta').doc('pages').get(), db.collection('gateway_sessions').get()
]);
for (const doc of registry.docs) sources.push({ id: doc.id, data: doc.data(), source: 'gateway_brands' });
for (const page of pages.data()?.extra || []) if (page.brandId) {
  sources.push({ id: page.brandId, data: { label: page.name || page.brandId }, source: 'messenger_meta/pages' });
}
const primary = (process.env.MESSENGER_PAGE_ID || '').trim();
if (primary) sources.push({ id: 'cveeez', source: 'messenger primary page' });
for (const collection of ['orders','whatsapp_conversations','sales_whatsapp_conversations','gateway_conversations','messenger_conversations']) {
  let last: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  do {
    let q = db.collection(collection).orderBy('__name__').limit(500);
    if (last) q = q.startAfter(last);
    const snap = await q.select('brandId').get();
    for (const doc of snap.docs) if (typeof doc.data().brandId === 'string') sources.push({ id: doc.data().brandId, source: collection + '.brandId' });
    last = snap.size === 500 ? snap.docs[snap.docs.length - 1] : undefined;
  } while (last);
}
const plan = planBrandsMigration(sources);
for (const document of plan.documents) {
  const existing = registry.docs.find(d => d.id === document.id);
  // Existing values win over inferred page names/defaults; never overwrite archive metadata.
  document.data = { ...document.data, ...existing?.data(), id: document.id }; if (document.id === 'cveeez') document.data.serviceLines = [...new Set([...(document.data.serviceLines || []), 'cveeez', 'cveeez شركات'])];
  const channels = [...document.data.channels];
  for (const session of sessions.docs) if (session.data().brandId === document.id) channels.push({ type: 'gateway', id: session.id });
  for (const page of pages.data()?.extra || []) if (page.brandId === document.id) channels.push({ type: 'messenger', id: page.pageId });
  if (primary && document.id === 'cveeez') channels.push({ type: 'messenger', id: primary });
  document.data.channels = [...new Map(channels.map(c => [c.type + ':' + c.id, c])).values()];
}
console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', ...plan }, null, 2));
if (apply) {
  for (let offset = 0; offset < plan.documents.length; offset += 200) {
    const batch = db.batch();
    for (const d of plan.documents.slice(offset, offset + 200)) {
      batch.set(db.collection('gateway_brands').doc(d.id), d.data, { merge: true });
      batch.create(db.collection('audit_log').doc(), { action: 'brands.migrate', actorUid: 'brands-migrate', targetCollection: 'gateway_brands', targetId: d.id, sources: d.sources, at: new Date().toISOString() });
    }
    await batch.commit();
  }
}
