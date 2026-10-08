// Swap Vercel env: remove the old client-side NEXT_PUBLIC_AIRTABLE_* vars,
// add the new server-side AIRTABLE_PAT + AIRTABLE_BASE_ID across all envs.
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const cfg = JSON.parse(await readFile(resolve('migration-data', 'airtable-config.json'), 'utf8'));
const ENVS = ['production', 'preview', 'development'];

function v(args) {
  return new Promise((res) => {
    const p = spawn('vercel', args, { stdio: ['pipe', 'pipe', 'pipe'], shell: true });
    let o = '', e = '';
    p.stdout.on('data', d => o += d); p.stderr.on('data', d => e += d);
    p.on('close', code => res({ code, o, e }));
    p.stdin.end();
  });
}

const OLD = ['NEXT_PUBLIC_AIRTABLE_API_KEY', 'NEXT_PUBLIC_AIRTABLE_BASE_ID', 'NEXT_PUBLIC_AIRTABLE_TABLE_NAME'];
for (const name of OLD) {
  for (const env of ENVS) {
    const r = await v(['env', 'rm', name, env, '-y']);
    console.log(`rm ${name} (${env}): ${r.code === 0 ? 'ok' : 'skip'}`);
  }
}

const NEW = [
  ['AIRTABLE_PAT', cfg.pat],
  ['AIRTABLE_BASE_ID', cfg.baseId],
];
for (const [name, val] of NEW) {
  for (const env of ENVS) {
    const args = ['env', 'add', name, env];
    if (env === 'preview') args.push('""');
    args.push('--value', JSON.stringify(val), '--force', '--yes');
    const r = await v(args);
    console.log(`add ${name} (${env}): ${r.code === 0 ? 'ok' : 'FAILED ' + r.e.slice(0, 120)}`);
  }
}
console.log('done');
