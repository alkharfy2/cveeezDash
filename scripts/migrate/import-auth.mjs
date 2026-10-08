// Auth importer using Admin SDK.
// Reads migration-data/auth/users.json and migration-data/auth/hash-config.json,
// then bulk-imports users (up to 1000/batch) preserving their password hashes.
//
// Usage:
//   node scripts/migrate/import-auth.mjs <path-to-service-account.json>

import { initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { argv, exit, stdout } from 'node:process';

const keyPath = argv[2];
if (!keyPath || !existsSync(keyPath)) {
  console.error('Usage: node import-auth.mjs <service-account.json>');
  exit(1);
}

const serviceAccount = JSON.parse(await readFile(keyPath, 'utf8'));
const projectId = serviceAccount.project_id;
initializeApp({ credential: cert(serviceAccount), projectId });
const auth = getAuth();

const IN_DIR = resolve('migration-data', 'auth');
const usersFile = join(IN_DIR, 'users.json');
const hashFile = join(IN_DIR, 'hash-config.json');

if (!existsSync(usersFile)) {
  console.error(`Missing ${usersFile}. Run export-auth.mjs first.`);
  exit(1);
}
if (!existsSync(hashFile)) {
  console.error(`Missing ${hashFile}. See export-auth.mjs output for the format.`);
  exit(1);
}

const { users } = JSON.parse(await readFile(usersFile, 'utf8'));
const hashCfg = JSON.parse(await readFile(hashFile, 'utf8'));

// Build hash options for Firebase auth.importUsers.
// Firebase native SCRYPT requires key, saltSeparator (both base64-encoded),
// plus integer rounds + memCost.
const importOptions = {
  hash: {
    algorithm: hashCfg.algorithm || 'SCRYPT',
    key: Buffer.from(hashCfg.key, 'base64'),
    saltSeparator: Buffer.from(hashCfg.saltSeparator, 'base64'),
    rounds: hashCfg.rounds,
    memoryCost: hashCfg.memCost,
  },
};

const toImportRecord = u => ({
  uid: u.uid,
  email: u.email,
  emailVerified: u.emailVerified,
  phoneNumber: u.phoneNumber,
  displayName: u.displayName,
  photoURL: u.photoURL,
  disabled: u.disabled,
  passwordHash: u.passwordHash ? Buffer.from(u.passwordHash, 'base64') : undefined,
  passwordSalt: u.passwordSalt ? Buffer.from(u.passwordSalt, 'base64') : undefined,
  customClaims: u.customClaims,
  providerData: u.providerData?.length ? u.providerData : undefined,
  metadata: {
    creationTime: u.metadata?.creationTime,
    lastSignInTime: u.metadata?.lastSignInTime,
  },
});

const BATCH = 1000;
let imported = 0;
const failures = [];

for (let i = 0; i < users.length; i += BATCH) {
  const chunk = users.slice(i, i + BATCH).map(toImportRecord);
  const result = await auth.importUsers(chunk, importOptions);
  imported += result.successCount;
  for (const e of result.errors) {
    failures.push({ index: e.index, error: e.error?.message, uid: chunk[e.index]?.uid });
  }
  stdout.write(`\r  Imported ${imported}/${users.length} (${failures.length} errors so far)`);
}
stdout.write('\n');

if (failures.length) {
  await writeFile(join(IN_DIR, 'import-failures.json'), JSON.stringify(failures, null, 2));
  console.log(`⚠ ${failures.length} failures written to migration-data/auth/import-failures.json`);
}

console.log(`✔ Imported ${imported}/${users.length} users into ${projectId}`);
