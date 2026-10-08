// One-time backfill: rename the ServiceType literal that was changed in the
// 2026 pricing update so existing Firestore documents match the new union.
//
//   OLD: 'التقديم على 1000 وظيفة'
//   NEW: 'تنسيق وتجهيز 10 مواقع توظيف'
//
// Affected stored fields (only these two carry the literal):
//   1) tasks/{id}.services[]   -> array of { type, language, deliveryTime, notes? }
//   2) users/{id}.serviceExpertise[]  -> array of strings
//
// Safe by default: DRY-RUN unless you pass --apply.
//   - tasks: paginated scan (page 400) with .select('services') to minimise
//     read payload; resumable via a checkpoint file; batched writes (≤450).
//   - users: cheap targeted query (array-contains) — only affected docs read.
//
// Usage:
//   node scripts/migrate/backfill-service-type.mjs <service-account.json>            # dry-run
//   node scripts/migrate/backfill-service-type.mjs <service-account.json> --apply    # write
//
// Resume after an interruption: just re-run the same command; the checkpoint
// file (migration-data/backfill-service-type.checkpoint) is honoured.

import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const OLD = 'التقديم على 1000 وظيفة';
const NEW = 'تنسيق وتجهيز 10 مواقع توظيف';

const saPath = process.argv[2];
const APPLY = process.argv.includes('--apply');

if (!saPath) {
  console.error('Usage: node scripts/migrate/backfill-service-type.mjs <service-account.json> [--apply]');
  process.exit(1);
}

const key = JSON.parse(await readFile(saPath, 'utf8'));
initializeApp({ credential: cert(key), projectId: key.project_id });
const db = getFirestore();

const CHECKPOINT = resolve('migration-data', 'backfill-service-type.checkpoint');
const PAGE = 400;
const MAX_BATCH = 450;

console.log(`Project: ${key.project_id}`);
console.log(`Mode:    ${APPLY ? '🟥 APPLY (writing)' : '🟦 DRY-RUN (no writes)'}`);
console.log(`Rename:  "${OLD}"  ->  "${NEW}"\n`);

let usersScanned = 0;
let usersChanged = 0;
let tasksScanned = 0;
let tasksChanged = 0;

// ── 1) users.serviceExpertise[] (cheap targeted query) ──────────────────────
console.log('[users] querying serviceExpertise array-contains OLD ...');
const usersSnap = await db
  .collection('users')
  .where('serviceExpertise', 'array-contains', OLD)
  .get();

usersScanned = usersSnap.size;
let userBatch = db.batch();
let userBatchCount = 0;

for (const doc of usersSnap.docs) {
  const expertise = doc.get('serviceExpertise') || [];
  const next = expertise.map((s) => (s === OLD ? NEW : s));
  if (JSON.stringify(next) === JSON.stringify(expertise)) continue;
  usersChanged++;
  if (APPLY) {
    userBatch.update(doc.ref, { serviceExpertise: next });
    if (++userBatchCount >= MAX_BATCH) {
      await userBatch.commit();
      userBatch = db.batch();
      userBatchCount = 0;
    }
  } else {
    console.log(`  [dry] users/${doc.id} serviceExpertise -> ${JSON.stringify(next)}`);
  }
}
if (APPLY && userBatchCount > 0) await userBatch.commit();
console.log(`[users] scanned=${usersScanned} changed=${usersChanged}\n`);

// ── 2) tasks.services[].type (paginated scan, resumable) ────────────────────
let startAfterId = null;
if (existsSync(CHECKPOINT)) {
  startAfterId = (await readFile(CHECKPOINT, 'utf8')).trim() || null;
  if (startAfterId) console.log(`[tasks] resuming after doc id: ${startAfterId}`);
}

console.log('[tasks] scanning collection ...');
// eslint-disable-next-line no-constant-condition
while (true) {
  let q = db
    .collection('tasks')
    .select('services')
    .orderBy('__name__')
    .limit(PAGE);
  if (startAfterId) q = q.startAfter(startAfterId);

  const snap = await q.get();
  if (snap.empty) break;

  let batch = db.batch();
  let batchCount = 0;

  for (const doc of snap.docs) {
    tasksScanned++;
    const services = doc.get('services');
    if (!Array.isArray(services)) continue;
    let touched = false;
    const next = services.map((svc) => {
      if (svc && typeof svc === 'object' && svc.type === OLD) {
        touched = true;
        return { ...svc, type: NEW };
      }
      return svc;
    });
    if (!touched) continue;
    tasksChanged++;
    if (APPLY) {
      batch.update(doc.ref, { services: next });
      if (++batchCount >= MAX_BATCH) {
        await batch.commit();
        batch = db.batch();
        batchCount = 0;
      }
    } else {
      console.log(`  [dry] tasks/${doc.id} services[].type updated (${services.length} items)`);
    }
  }
  if (APPLY && batchCount > 0) await batch.commit();

  startAfterId = snap.docs[snap.docs.length - 1].id;
  if (APPLY) await writeFile(CHECKPOINT, startAfterId);
  process.stdout.write(`\r[tasks] scanned=${tasksScanned} changed=${tasksChanged} ...`);

  if (snap.size < PAGE) break;
}
console.log('');

console.log('\n──────── SUMMARY ────────');
console.log(`users: scanned=${usersScanned} changed=${usersChanged}`);
console.log(`tasks: scanned=${tasksScanned} changed=${tasksChanged}`);
console.log(APPLY ? '✅ Applied.' : '🟦 Dry-run only — re-run with --apply to write.');
if (APPLY) console.log(`Checkpoint kept at ${CHECKPOINT} (safe to delete after a clean full run).`);
