// Auth exporter using Admin SDK.
// Lists all users (paginated 1000 at a time) and writes them as JSON,
// including password hash + salt so they can be re-imported without
// forcing password resets.
//
// Usage:
//   node scripts/migrate/export-auth.mjs <path-to-service-account.json>

import { initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { argv, exit, stdout } from 'node:process';

const keyPath = argv[2];
if (!keyPath || !existsSync(keyPath)) {
  console.error('Usage: node export-auth.mjs <service-account.json>');
  exit(1);
}

const serviceAccount = JSON.parse(await readFile(keyPath, 'utf8'));
const projectId = serviceAccount.project_id;
initializeApp({ credential: cert(serviceAccount), projectId });
const auth = getAuth();

const OUT_DIR = resolve('migration-data', 'auth');
await mkdir(OUT_DIR, { recursive: true });

const users = [];
let pageToken = undefined;
let page = 0;

do {
  const result = await auth.listUsers(1000, pageToken);
  for (const u of result.users) {
    users.push({
      uid: u.uid,
      email: u.email,
      emailVerified: u.emailVerified,
      phoneNumber: u.phoneNumber,
      displayName: u.displayName,
      photoURL: u.photoURL,
      disabled: u.disabled,
      passwordHash: u.passwordHash, // base64
      passwordSalt: u.passwordSalt, // base64
      customClaims: u.customClaims,
      providerData: u.providerData.map(p => ({
        uid: p.uid,
        email: p.email,
        phoneNumber: p.phoneNumber,
        displayName: p.displayName,
        photoURL: p.photoURL,
        providerId: p.providerId,
      })),
      metadata: {
        creationTime: u.metadata.creationTime,
        lastSignInTime: u.metadata.lastSignInTime,
        lastRefreshTime: u.metadata.lastRefreshTime,
      },
    });
  }
  page++;
  stdout.write(`\r  Exported ${users.length} users (page ${page})`);
  pageToken = result.pageToken;
} while (pageToken);

const outFile = join(OUT_DIR, 'users.json');
await writeFile(outFile, JSON.stringify({ projectId, exportedAt: new Date().toISOString(), users }, null, 2));

stdout.write('\n');
console.log(`✔ Exported ${users.length} users to ${outFile}`);
console.log('');
console.log('⚠ IMPORTANT — password hash config:');
console.log('  To re-import passwords without resets, you need the OLD project\'s hash params from:');
console.log('  Firebase Console → Project Settings → Users → ⋮ (top-right) → Password hash parameters');
console.log('  Copy: hash algorithm, signer_key, salt_separator, rounds, mem_cost.');
console.log('  Paste them into migration-data/auth/hash-config.json with this shape:');
console.log('    {');
console.log('      "algorithm": "SCRYPT",');
console.log('      "key": "<base64 signer_key>",');
console.log('      "saltSeparator": "<base64 salt_separator>",');
console.log('      "rounds": <int>,');
console.log('      "memCost": <int>');
console.log('    }');
