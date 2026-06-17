// One-time backfill: disable the Firebase Auth account of every user whose
// Firestore doc already has isActive === false.
//
// Why: deactivation used to flip only users/{uid}.isActive (Firestore). The new
// flow (/api/admin/set-user-active) ALSO disables the Auth account so the user
// can't sign in at all. Users deactivated BEFORE that change still have live Auth
// accounts — this script closes that gap for them. Idempotent: skips accounts
// already disabled, and never touches active users.
//
// Usage:
//   node scripts/migrate/disable-auth-for-inactive-users.mjs <service-account.json>
//   node scripts/migrate/disable-auth-for-inactive-users.mjs <service-account.json> --dry-run

import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { argv, exit } from 'node:process';

const keyPath = argv[2];
const dryRun = argv.includes('--dry-run');
if (!keyPath || !existsSync(keyPath)) {
  console.error('Usage: node disable-auth-for-inactive-users.mjs <service-account.json> [--dry-run]');
  exit(1);
}

const sa = JSON.parse(await readFile(keyPath, 'utf8'));
initializeApp({ credential: cert(sa), projectId: sa.project_id });
const db = getFirestore();
const auth = getAuth();

console.log(`\nDisabling Auth for inactive users in ${sa.project_id}${dryRun ? '  (DRY RUN)' : ''}\n`);

const snap = await db.collection('users').where('isActive', '==', false).get();
console.log(`Found ${snap.size} user doc(s) with isActive === false\n`);

let disabled = 0;
let alreadyDisabled = 0;
let missing = 0;
let failed = 0;

for (const docSnap of snap.docs) {
  const uid = docSnap.id;
  const name = docSnap.data()?.name || docSnap.data()?.email || uid;

  // Probe current state. Only a genuine "user-not-found" means there's nothing to
  // disable; any OTHER getUser error (e.g. "Invalid user info response" on a record
  // corrupted by a malformed phone) must NOT stop us — we still try to disable.
  let accountExists = true;
  let already = false;
  try {
    const user = await auth.getUser(uid);
    already = user.disabled;
  } catch (err) {
    if (err?.code === 'auth/user-not-found') {
      accountExists = false;
    } else {
      console.log(`  … getUser warning for ${name} (${uid}): ${err?.message || err} — will still try to disable`);
    }
  }

  if (!accountExists) {
    missing++;
    console.log(`  ⚠ no Auth account: ${name} (${uid}) — Firestore-only, skipped`);
    continue;
  }
  if (already) {
    alreadyDisabled++;
    console.log(`  • already disabled: ${name} (${uid})`);
    continue;
  }
  if (dryRun) {
    disabled++;
    console.log(`  → would disable: ${name} (${uid})`);
    continue;
  }

  try {
    await auth.updateUser(uid, { disabled: true });
    await auth.revokeRefreshTokens(uid);
    disabled++;
    console.log(`  ✓ disabled: ${name} (${uid})`);
  } catch (err) {
    failed++;
    console.log(`  ✗ failed to disable: ${name} (${uid}) — ${err?.message || err}`);
  }
}

console.log(
  `\nDone. ${dryRun ? 'would disable' : 'disabled'}=${disabled}  alreadyDisabled=${alreadyDisabled}  noAuthAccount=${missing}  failed=${failed}\n`
);
exit(failed > 0 ? 1 : 0);
