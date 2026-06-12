// One-time backfill: LinkedIn-profile services are fulfilled over a fixed 10-day
// window, but the delivery-time dropdown only goes up to 72h — so tasks created
// before the 10-day fix stored a too-early `dueDate` (taskDate + ≤72h). Those
// tasks were wrongly flagged "متأخرة" and fired delay alerts days too early.
//
// This script recomputes, for every task whose services include a LinkedIn
// service:
//   dueDate = taskDate + 10 days (240h)
// and, when the corrected deadline is still in the FUTURE for an active task,
// resets the stale delay state so escalation re-arms on the correct schedule:
//   isDelayed -> false, delayAlertLevel -> 'none', and the dedup timestamps
//   (delayAlertAt / designerStartNowAlertAt / designerDueSoonAlertAt) are cleared.
//
// New tasks already store the right dueDate (create-task + QuickCreate use
// effectiveSlaHours), and the runtime self-heals existing tasks on read via
// effectiveDueMs — this backfill makes the STORED data consistent too, so raw
// `dueDate < now` overdue checks (dashboards/reports) agree with the badges.
//
// Safe by default: DRY-RUN unless you pass --apply.
//   - paginated scan (page 400), resumable via a checkpoint file
//   - batched writes (≤450), only touches LinkedIn tasks that actually change
//
// Usage:
//   node scripts/migrate/backfill-linkedin-due.mjs <service-account.json>           # dry-run
//   node scripts/migrate/backfill-linkedin-due.mjs <service-account.json> --apply   # write
//
// Resume after an interruption: re-run the same command; the checkpoint file
// (migration-data/backfill-linkedin-due.checkpoint) is honoured.

import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const LINKEDIN_SLA_MS = 240 * 60 * 60 * 1000; // 10 days
const isLinkedIn = (s) => /linkedin|لينكد/i.test(String(s?.type ?? ''));

const saPath = process.argv[2];
const APPLY = process.argv.includes('--apply');

if (!saPath) {
  console.error('Usage: node scripts/migrate/backfill-linkedin-due.mjs <service-account.json> [--apply]');
  process.exit(1);
}

const key = JSON.parse(await readFile(saPath, 'utf8'));
initializeApp({ credential: cert(key), projectId: key.project_id });
const db = getFirestore();

const CHECKPOINT = resolve('migration-data', 'backfill-linkedin-due.checkpoint');
const PAGE = 400;
const MAX_BATCH = 450;

console.log(`Project: ${key.project_id}`);
console.log(`Mode:    ${APPLY ? '🟥 APPLY (writing)' : '🟦 DRY-RUN (no writes)'}`);
console.log('Rule:    LinkedIn tasks -> dueDate = taskDate + 10 days (240h)\n');

let scanned = 0;
let linkedin = 0;
let changed = 0;
let flagsReset = 0;
let skippedNoTaskDate = 0;

let startAfterId = null;
if (existsSync(CHECKPOINT)) {
  startAfterId = (await readFile(CHECKPOINT, 'utf8')).trim() || null;
  if (startAfterId) console.log(`[tasks] resuming after doc id: ${startAfterId}`);
}

const nowMs = Date.now();

// eslint-disable-next-line no-constant-condition
while (true) {
  let q = db
    .collection('tasks')
    .select(
      'services', 'taskDate', 'dueDate', 'status',
      'isDelayed', 'delayAlertLevel', 'delayAlertAt',
      'designerStartNowAlertAt', 'designerDueSoonAlertAt',
    )
    .orderBy('__name__')
    .limit(PAGE);
  if (startAfterId) q = q.startAfter(startAfterId);

  const snap = await q.get();
  if (snap.empty) break;

  let batch = db.batch();
  let batchCount = 0;

  for (const doc of snap.docs) {
    scanned++;
    const services = doc.get('services');
    if (!Array.isArray(services) || !services.some(isLinkedIn)) continue;
    linkedin++;

    const taskMs = doc.get('taskDate')?.toMillis?.();
    if (!taskMs) { skippedNoTaskDate++; continue; }

    const newDueMs = taskMs + LINKEDIN_SLA_MS;
    const curDueMs = doc.get('dueDate')?.toMillis?.() ?? null;
    const status = doc.get('status');
    const active = !['done', 'cancelled'].includes(status);

    const update = {};
    // Correct the stored deadline (tolerance 1min to avoid no-op writes).
    if (curDueMs == null || Math.abs(curDueMs - newDueMs) > 60_000) {
      update.dueDate = Timestamp.fromMillis(newDueMs);
    }
    // Re-arm escalation only when the corrected deadline is still ahead.
    let resetThis = false;
    if (active && newDueMs > nowMs) {
      if (doc.get('isDelayed') === true) { update.isDelayed = false; resetThis = true; }
      const lvl = doc.get('delayAlertLevel');
      if (lvl && lvl !== 'none') { update.delayAlertLevel = 'none'; resetThis = true; }
      if (doc.get('delayAlertAt')) { update.delayAlertAt = FieldValue.delete(); resetThis = true; }
      if (doc.get('designerStartNowAlertAt')) { update.designerStartNowAlertAt = FieldValue.delete(); resetThis = true; }
      if (doc.get('designerDueSoonAlertAt')) { update.designerDueSoonAlertAt = FieldValue.delete(); resetThis = true; }
    }

    if (Object.keys(update).length === 0) continue;
    changed++;
    if (resetThis) flagsReset++;

    if (APPLY) {
      batch.update(doc.ref, update);
      if (++batchCount >= MAX_BATCH) {
        await batch.commit();
        batch = db.batch();
        batchCount = 0;
      }
    } else {
      const dueStr = update.dueDate ? new Date(newDueMs).toISOString() : '(unchanged)';
      console.log(`  [dry] tasks/${doc.id} dueDate=${dueStr}${resetThis ? ' + reset delay flags' : ''}`);
    }
  }
  if (APPLY && batchCount > 0) await batch.commit();

  startAfterId = snap.docs[snap.docs.length - 1].id;
  if (APPLY) await writeFile(CHECKPOINT, startAfterId);
  process.stdout.write(`\r[tasks] scanned=${scanned} linkedin=${linkedin} changed=${changed} ...`);

  if (snap.size < PAGE) break;
}
console.log('');

console.log('\n──────── SUMMARY ────────');
console.log(`scanned:            ${scanned}`);
console.log(`linkedin tasks:     ${linkedin}`);
console.log(`changed:            ${changed}`);
console.log(`  of which flags reset: ${flagsReset}`);
console.log(`skipped (no taskDate): ${skippedNoTaskDate}`);
console.log(APPLY ? '✅ Applied.' : '🟦 Dry-run only — re-run with --apply to write.');
if (APPLY) console.log(`Checkpoint kept at ${CHECKPOINT} (safe to delete after a clean full run).`);
