// #3 verification: the Claude fallback must degrade gracefully (return null,
// never throw) when Claude is unavailable, so generateAutoReply can fall
// through to deterministic text instead of crashing the reply pipeline.
import { tsImport } from 'tsx/esm/api';

// Ensure no Anthropic key in this test process → simulates "Claude down".
delete process.env.ANTHROPIC_API_KEY;

const cc = await tsImport('../src/ai/flows/claude-closing.ts', import.meta.url);
const m = cc.generateClaudeFallbackReply ? cc : cc.default;

let pass = 0, fail = 0;
const expect = (n, c) => { c ? (pass++, console.log('PASS', n)) : (fail++, console.log('FAIL', n)); };

expect('generateClaudeFallbackReply is a function', typeof m.generateClaudeFallbackReply === 'function');

let result, threw = false;
try {
  result = await m.generateClaudeFallbackReply({ clientMessage: 'السلام عليكم عايز CV', clientName: 'Test' });
} catch { threw = true; }
expect('does not throw when Claude unavailable', threw === false);
expect('returns null when Claude unavailable (caller -> canned)', result === null);

console.log(`\nRESULT pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
