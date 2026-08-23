/**
 * Retire CV documents that a rebuild abandoned.
 *
 *   DOTENV_CONFIG_PATH=.env.production.local npx tsx scripts/retire-orphan-cvs.mts
 *   DOTENV_CONFIG_PATH=.env.production.local npx tsx scripts/retire-orphan-cvs.mts --apply
 *
 * `create` used to mint a fresh id on every «أعد الإنشاء», so a task can carry
 * several documents — 48 across 19 tasks when this was written, one task with
 * 21. Only the newest is reachable through the app.
 *
 * The hazard is not clutter. The editor addresses a document by id in its URL,
 * so a moderator with an older tab open keeps editing a CV that will never be
 * delivered, with nothing on screen to say so. The fix in create stops NEW
 * orphans; these already exist.
 *
 * MARKS, does not delete. A tombstone is reversible and keeps the audit trail —
 * and one of these may be the version a moderator actually worked on, which is
 * a question for a human, not for a cleanup script. Anything hand-edited is
 * reported and left completely alone.
 */
import 'dotenv/config';

const APPLY = process.argv.includes('--apply');

const admin = await import('firebase-admin');
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    }),
  });
}
const db = admin.firestore();

const all = await db.collection('cv_documents').orderBy('updatedAt', 'desc').get();

/** taskId -> its documents, newest first (the query is already ordered). */
const byTask = new Map<string, typeof all.docs>();
for (const d of all.docs) {
  const t = String(d.data()?.taskId || `__no_task_${d.id}`);
  if (!byTask.has(t)) byTask.set(t, [] as never);
  byTask.get(t)!.push(d as never);
}

console.log(`${all.size} documents across ${byTask.size} tasks`);
console.log(APPLY ? 'APPLYING\n' : 'DRY RUN — pass --apply to write\n');

let retired = 0, keptEdited = 0;

for (const [taskId, docs] of byTask) {
  if (docs.length < 2) continue;
  const [live, ...orphans] = docs;

  for (const o of orphans) {
    const d = o.data();
    const name = String(d?.clientName || '').slice(0, 26);
    const handEdited = d?.lastEditedBy && d.lastEditedBy !== d.createdBy;

    if (handEdited) {
      keptEdited++;
      console.log(`  KEPT (hand-edited)  ${o.id}  ${name.padEnd(28)} task ${taskId}`);
      continue;
    }
    if (d?.supersededBy) continue; // already retired by an earlier run

    console.log(`  ${APPLY ? 'retired' : 'would retire'}  ${o.id}  ${name.padEnd(28)} -> superseded by ${live.id}`);
    if (APPLY) {
      await o.ref.update({
        supersededBy: live.id,
        supersededAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
    retired++;
  }
}

console.log(`\n${APPLY ? 'retired' : 'would retire'}: ${retired} | kept because hand-edited: ${keptEdited}`);
if (keptEdited) {
  console.log('\nThe kept ones carry somebody\'s edits and are NOT the version that ships.');
  console.log('Worth a human deciding whether that work should be moved onto the live document.');
}
process.exit(0);
