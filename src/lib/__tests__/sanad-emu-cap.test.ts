import './sanad-test-guard';
// Emulator-only suite: proves a Firestore transaction holds a hard cap under concurrency
// (the pattern Sanad's caps G3–G9 rely on: 3 customers per job, 10 per HR inbox, …).
//
//   npm run test:emu   → starts the Firestore emulator (project demo-sanad) and runs it
//   npm test           → skipped (no FIRESTORE_EMULATOR_HOST), never touches production
//
// On this machine run it from the ASCII junction (`cd C:\cvz; npm run test:emu`): the
// emulator's Java can't open files under the Arabic folder D:\نهائي\ (FileNotFoundException).
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    console.log('- skipped: FIRESTORE_EMULATOR_HOST not set (run `npm run test:emu`)');
    return;
  }
  // A demo-* project id can never reach a real Firebase project.
  const app = initializeApp({ projectId: 'demo-sanad' }, `sanad-emu-${Date.now()}`);
  const db = getFirestore(app);
  const ref = db.doc(`sanad_counters/job_${Date.now()}`);
  const CAP = 3;

  const claim = (who: string) =>
    db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const holders: string[] = snap.exists ? (snap.data()!.holders as string[]) : [];
      if (holders.length >= CAP) return false;
      tx.set(ref, { holders: FieldValue.arrayUnion(who), count: holders.length + 1 }, { merge: true });
      return true;
    });

  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => claim(`c${i}`)));
  const won = results.filter(Boolean).length;
  const final = (await ref.get()).data()!;
  assert.equal(won, CAP, `exactly ${CAP} claims must win, got ${won}`);
  assert.equal(final.holders.length, CAP);
  assert.equal(final.count, CAP);
  console.log(`✓ 8 concurrent claims → exactly ${CAP} won (transaction cap holds)`);
  await deleteApp(app);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
