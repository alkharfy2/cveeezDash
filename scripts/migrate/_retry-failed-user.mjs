// One-off: retry the single user who failed import due to invalid photoURL.
// Strips the invalid photoURL (Windows file path) and re-imports.

import { initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { readFile } from 'node:fs/promises';

const key = JSON.parse(await readFile(process.argv[2], 'utf8'));
initializeApp({ credential: cert(key), projectId: key.project_id });
const auth = getAuth();

const { users } = JSON.parse(await readFile('migration-data/auth/users.json', 'utf8'));
const hashCfg = JSON.parse(await readFile('migration-data/auth/hash-config.json', 'utf8'));

const failed = users.find(u => u.uid === '2tA9xMBVUwZ6KWl1zuAN2kUbxXB2');
if (!failed) { console.error('User not found'); process.exit(1); }

const cleaned = {
  uid: failed.uid,
  email: failed.email,
  emailVerified: failed.emailVerified,
  phoneNumber: failed.phoneNumber,
  displayName: failed.displayName,
  disabled: failed.disabled,
  passwordHash: failed.passwordHash ? Buffer.from(failed.passwordHash, 'base64') : undefined,
  passwordSalt: failed.passwordSalt ? Buffer.from(failed.passwordSalt, 'base64') : undefined,
  customClaims: failed.customClaims,
  providerData: failed.providerData?.length
    ? failed.providerData.map(p => ({ uid: p.uid, email: p.email, providerId: p.providerId, displayName: p.displayName }))
    : undefined,
  metadata: { creationTime: failed.metadata?.creationTime, lastSignInTime: failed.metadata?.lastSignInTime },
};

const options = {
  hash: {
    algorithm: hashCfg.algorithm || 'SCRYPT',
    key: Buffer.from(hashCfg.key, 'base64'),
    saltSeparator: Buffer.from(hashCfg.saltSeparator, 'base64'),
    rounds: hashCfg.rounds,
    memoryCost: hashCfg.memCost,
  },
};

const result = await auth.importUsers([cleaned], options);
console.log(`Success: ${result.successCount}`);
if (result.errors.length) console.log('Errors:', JSON.stringify(result.errors, null, 2));
