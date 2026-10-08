// Verifies the AI-failure classifier + that notifyAiFailure never throws
// when no firebase-admin app is initialized. Uses tsx's programmatic API so
// the TS module (with its firebase-admin import) loads correctly.
import { tsImport } from 'tsx/esm/api';

const mod = await tsImport('../src/lib/ai-failure-alert.ts', import.meta.url);
// tsx transpiles this firebase-admin-importing module to CJS, so named
// exports land under .default here (Next.js bundles it correctly itself).
const { classifyAiFailure, notifyAiFailure } = mod.classifyAiFailure ? mod : mod.default;

let pass = 0, fail = 0;
const expect = (name, cond) => { cond ? (pass++, console.log('PASS', name)) : (fail++, console.log('FAIL', name)); };

expect('typeof classifyAiFailure === function', typeof classifyAiFailure === 'function');
expect('invalid key => critical', classifyAiFailure(new Error('API key not valid. Please pass a valid API key.')) === 'critical');
expect('PERMISSION_DENIED => critical', classifyAiFailure(new Error('PERMISSION_DENIED')) === 'critical');
expect('403 => critical', classifyAiFailure(new Error('request failed 403 Forbidden')) === 'critical');
expect('SERVICE_DISABLED => critical', classifyAiFailure(new Error('SERVICE_DISABLED billing')) === 'critical');
expect('429 quota => warning', classifyAiFailure(new Error('RESOURCE_EXHAUSTED 429 quota')) === 'warning');
expect('generic => warning', classifyAiFailure(new Error('socket hang up')) === 'warning');

let threw = false;
try { await notifyAiFailure(new Error('API key not valid'), { provider: 'gemini', stage: 'test' }); }
catch { threw = true; }
expect('notifyAiFailure no-throw without admin app', threw === false);

console.log(`\nRESULT pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
