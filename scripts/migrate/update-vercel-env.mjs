// Batch-update Firebase env vars on Vercel using `vercel env add --value=... --force --yes`.
// `--value` makes the command fully non-interactive (no stdin pipe needed);
// `--force` overwrites the existing value if present.
//
// Prereq: `vercel login` authenticated with permission on the linked project.
//
// Usage: node scripts/migrate/update-vercel-env.mjs

import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';

const sa = JSON.parse(await readFile('migration-data/new-service-account.json', 'utf8'));
const webConfig = JSON.parse(await readFile('migration-data/new-web-config.json', 'utf8'));

const VAPID = 'BCT2CWriU8WL8otn2RIOh-TwKbSlb_A7pdaY2B_eaMsw3218WhdiUGbo_6uWVCR-LsL4P3x_zBjnR2KsugHHOVw';

const FIREBASE_CONFIG_JSON = JSON.stringify({
  projectId: webConfig.projectId,
  appId: webConfig.appId,
  apiKey: webConfig.apiKey,
  authDomain: webConfig.authDomain,
  measurementId: webConfig.measurementId || '',
  messagingSenderId: webConfig.messagingSenderId,
});

const ALL_ENVS = ['production', 'preview', 'development'];
const PROD_ONLY = ['production'];

const updates = [
  { name: 'NEXT_PUBLIC_FIREBASE_API_KEY',              value: webConfig.apiKey,            envs: ALL_ENVS },
  { name: 'NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN',          value: webConfig.authDomain,        envs: ALL_ENVS },
  { name: 'NEXT_PUBLIC_FIREBASE_PROJECT_ID',           value: webConfig.projectId,         envs: ALL_ENVS },
  { name: 'NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET',       value: webConfig.storageBucket,     envs: ALL_ENVS },
  { name: 'NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID',  value: webConfig.messagingSenderId, envs: ALL_ENVS },
  { name: 'NEXT_PUBLIC_FIREBASE_APP_ID',               value: webConfig.appId,             envs: ALL_ENVS },
  { name: 'NEXT_PUBLIC_FIREBASE_CONFIG',               value: FIREBASE_CONFIG_JSON,        envs: ALL_ENVS },
  { name: 'FIREBASE_PROJECT_ID',                       value: webConfig.projectId,         envs: ALL_ENVS },
  { name: 'NEXT_PUBLIC_FIREBASE_VAPID_KEY',            value: VAPID,                       envs: PROD_ONLY },
  { name: 'FIREBASE_CLIENT_EMAIL',                     value: sa.client_email,             envs: PROD_ONLY },
  { name: 'FIREBASE_PRIVATE_KEY',                      value: sa.private_key,              envs: PROD_ONLY },
  // FIREBASE_SERVICE_ACCOUNT intentionally REMOVED — re-adding it caused the May 2026
  // production outage (~43 routes JSON.parse it with no try/catch). The trio above is
  // the only admin-credential path. Do NOT re-add this var. See FIREBASE_REMIGRATION_PLAN.md §5.
];

// Preview env requires a git-branch positional. Empty string "" means "all branches".
// For multiline values (FIREBASE_PRIVATE_KEY) we pipe via stdin to avoid shell escaping;
// for the rest we pass --value for cleanest non-interactive behavior.
function runVercelAdd(name, env, value) {
  return new Promise((resolve) => {
    const isMultiline = value.includes('\n');
    const baseArgs = ['env', 'add', name, env];
    if (env === 'preview') baseArgs.push('""'); // git branch = all
    if (!isMultiline) baseArgs.push('--value', JSON.stringify(value));
    baseArgs.push('--force', '--yes');

    const p = spawn('vercel', baseArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: true,
    });
    let out = '', err = '';
    p.stdout.on('data', d => out += d);
    p.stderr.on('data', d => err += d);
    p.on('close', code => resolve({ code, stdout: out, stderr: err }));

    if (isMultiline) {
      p.stdin.write(value);
    }
    p.stdin.end();
  });
}

console.log(`Updating Firebase env vars on Vercel (using --value --force --yes)...\n`);

const failures = [];
let count = 0;
for (const u of updates) {
  for (const env of u.envs) {
    count++;
    process.stdout.write(`  [${u.name}] (${env}) ... `);
    const r = await runVercelAdd(u.name, env, u.value);
    if (r.code === 0) {
      process.stdout.write('ok\n');
    } else {
      process.stdout.write('FAILED\n');
      failures.push({ name: u.name, env, error: r.stderr.trim().slice(0, 400) });
    }
  }
}

console.log('');
if (failures.length) {
  console.log(`⚠ ${failures.length}/${count} failures:`);
  for (const f of failures) console.log(`  - ${f.name} (${f.env}):\n    ${f.error}\n`);
  process.exit(1);
} else {
  console.log(`✔ All ${count} env var updates completed.`);
}
