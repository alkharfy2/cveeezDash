/**
 * Unit tests for the funnel runtime — one complete turn against the webhook.
 *
 * Run: npx tsx src/lib/__tests__/funnel-runtime.test.ts
 * (Project has no test runner configured; these are assertion-based scripts.)
 *
 * The contract under test is blunt and load-bearing: `handled: true` means the
 * client ALREADY got a reply and the normal AI pipeline must not run. Getting
 * that wrong in either direction is visible to a real customer — either two
 * different voices answer the same message, or nobody does.
 *
 * WhatsApp and Firestore are stubbed, so sends are captured rather than
 * delivered and every branch runs without touching production.
 */

import assert from 'node:assert';
import Module from 'node:module';

// ── Captured side effects ──
interface Sent { kind: string; text: string }
let sent: Sent[] = [];
let convDoc: Record<string, unknown> | null = null;
let convPatches: Record<string, unknown>[] = [];
let escalations: Record<string, unknown>[] = [];
let gateDecision: unknown = null;

const originalLoad = (Module as unknown as { _load: (...a: unknown[]) => unknown })._load;
(Module as unknown as { _load: (...a: unknown[]) => unknown })._load = function (
  this: unknown,
  request: string,
  ...rest: unknown[]
) {
  if (request.includes('firebase-admin/firestore')) {
    return { Timestamp: { now: () => ({ __ts: true, toMillis: () => Date.now() }) } };
  }
  if (request.includes('firebase-admin')) {
    const docRef = {
      get: async () => ({ exists: !!convDoc, data: () => convDoc }),
      set: async (d: Record<string, unknown>) => { convPatches.push(d); },
      update: async (d: Record<string, unknown>) => { convPatches.push(d); },
    };
    return { getAdminDb: () => ({ collection: () => ({ doc: () => docRef }) }) };
  }
  if (request.endsWith('/gate') || request.endsWith('funnel/gate')) {
    const real = originalLoad.call(this, request, ...rest) as typeof import('../funnel/gate');
    return { ...real, shouldFunnelHandle: async () => gateDecision };
  }
  // WhatsApp / escalation / pricing are NOT stubbed here: the runtime reaches
  // them through dynamic `import()`, which tsx compiles to a native ESM import
  // that never passes through this CJS hook. They are injected as `deps`
  // instead — which is the honest way round, since it also means production
  // code has no test-only seam.
  return originalLoad.call(this, request, ...rest);
} as typeof originalLoad;

type RuntimeModule = typeof import('../funnel/runtime');
type Deps = Parameters<RuntimeModule['runFunnelTurn']>[1];

const { runFunnelTurn: rawRunFunnelTurn } = require('../funnel/runtime') as RuntimeModule;
const { DEFAULT_FLOW } = require('../funnel/default-flow') as typeof import('../funnel/default-flow');

/** Fakes for every side effect the runtime performs. */
let sendThrows = false;
const testDeps: Deps = {
  async sendMessage(_to, msg) {
    if (sendThrows) throw new Error('whatsapp down');
    if (msg.kind === 'list') sent.push({ kind: 'list', text: `${msg.header}|${msg.body}` });
    else sent.push({ kind: msg.kind, text: msg.text });
    return 'wamid.1';
  },
  async saveOutbound() { /* logging is not under test */ },
  async escalate(d) { escalations.push(d as unknown as Record<string, unknown>); },
  async pricingBlocks() { return { PRICING_BLOCK: 'أسعار', PAYMENT_BLOCK: 'طرق الدفع' }; },
};

const runFunnelTurn: RuntimeModule['runFunnelTurn'] = (input) => rawRunFunnelTurn(input, testDeps);

let passed = 0;
function test(name: string, fn: () => Promise<void>) {
  return fn()
    .then(() => { passed++; console.log(`  ✅ ${name}`); })
    .catch((e) => {
      console.error(`  ❌ ${name}`);
      console.error(`     ${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 1;
    });
}

function reset(conv: Record<string, unknown> = {}) {
  sent = [];
  convPatches = [];
  escalations = [];
  convDoc = { clientName: 'Test', ...conv };
  gateDecision = { run: true, flow: DEFAULT_FLOW, resume: true };
}

const BASE = { conversationId: '201000000000', waId: '201000000000', clientName: 'Test' };

/** Flatten the dot-path patches the runtime writes so tests can read them. */
function patched(key: string): unknown {
  for (let i = convPatches.length - 1; i >= 0; i--) {
    if (key in convPatches[i]) return convPatches[i][key];
  }
  return undefined;
}

async function main() {
  console.log('\n── the gate owns the decision ──');

  await test('a gate refusal means the funnel does nothing at all', async () => {
    reset();
    gateDecision = { run: false, reason: 'runtime_killed' };
    const r = await runFunnelTurn({ ...BASE, messageText: 'صباح الخير' });
    assert.equal(r.handled, false);
    assert.equal(r.reason, 'runtime_killed');
    assert.equal(sent.length, 0, 'a refused turn must not send anything');
    assert.equal(convPatches.length, 0, 'nor write anything');
  });

  await test('a missing conversation is skipped, not crashed on', async () => {
    reset();
    convDoc = null;
    const r = await runFunnelTurn({ ...BASE, messageText: 'hi' });
    assert.equal(r.handled, false);
  });

  console.log('\n── starting and advancing ──');

  await test('a first message sends the welcome list and claims the thread for the AI', async () => {
    reset();
    const r = await runFunnelTurn({ ...BASE, messageText: 'السلام عليكم' });
    assert.equal(r.handled, true, 'the caller must skip the normal AI');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].kind, 'list');
    // Without this a moderator gets a push, opens the chat and starts typing
    // into a conversation the funnel is already driving.
    assert.equal(patched('assignedToAi'), true);
    assert.equal(patched('assignedModerator'), 'AI');
  });

  await test('a tapped option id routes even when the title was renamed', async () => {
    reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: 'welcome', vars: {}, repliesOnCurrentStep: 1, stepHistory: ['welcome'] } });
    const r = await runFunnelTurn({ ...BASE, messageText: 'أي كلام مختلف تمامًا', optionId: 'svc_cv' });
    assert.equal(r.handled, true);
    assert.equal(r.stepId, 'cv_type', 'the id must win over the text');
  });

  await test('an unmatched reply re-prompts and does NOT count as progress', async () => {
    reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: 'welcome', vars: {}, repliesOnCurrentStep: 1, stepHistory: [] } });
    const r = await runFunnelTurn({ ...BASE, messageText: 'مش فاهم حاجة' });
    assert.equal(r.handled, true);
    // lastAdvancedAt must NOT move — it is what the escalation rule reads to
    // tell a healthy long flow apart from a client stuck in a loop.
    assert.equal(patched('funnelState.lastAdvancedAt'), undefined);
    assert.equal(patched('funnelState.repliesOnCurrentStep'), 2);
  });

  await test('a real advance DOES stamp lastAdvancedAt', async () => {
    reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: 'welcome', vars: {}, repliesOnCurrentStep: 3, stepHistory: [] } });
    await runFunnelTurn({ ...BASE, messageText: '', optionId: 'svc_cv' });
    assert.notEqual(patched('funnelState.lastAdvancedAt'), undefined);
    assert.equal(patched('funnelState.repliesOnCurrentStep'), 1, 'the stall counter must reset');
  });

  console.log('\n── handoff ──');

  await test('picking LinkedIn escalates and marks the thread human-owned', async () => {
    reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: 'welcome', vars: {}, repliesOnCurrentStep: 1, stepHistory: [] } });
    const r = await runFunnelTurn({ ...BASE, messageText: '', optionId: 'svc_linkedin' });
    assert.equal(r.handled, true);
    assert.equal(r.escalated, true);
    assert.equal(escalations.length, 1);
    assert.equal(patched('escalated'), true);
    assert.equal(patched('assignedToAi'), false, 'a human owns it now');
    assert.ok(sent.some((s) => s.text.includes('زميل مختص')), 'the client must be told');
  });

  console.log('\n── the completeness gate ──');

  const nearlyDone = (vars: Record<string, string>) => ({
    funnelState: {
      flowId: 'main', flowVersion: 1, stepId: 'ask_extras',
      vars: { cvTemplate: 'ats', cvLanguage: 'ar', ...vars },
      repliesOnCurrentStep: 1, stepHistory: [],
    },
  });

  await test('complete data runs generation and finishes', async () => {
    reset(nearlyDone({
      clientName: 'هيام جري الله',
      clientJobTitle: 'HR Specialist',
      clientExperience: 'سوداتل من 2016 إلى 2019',
      clientEducation: 'جامعة الخرطوم 2016',
      clientEmail: 'hoyam@example.com',
    }));
    const r = await runFunnelTurn({ ...BASE, messageText: 'Excel و HRIS' });
    assert.equal(r.handled, true);
    assert.equal(patched('funnelReadyForProduction'), true, 'the team must get the brief');
    assert.equal(escalations.length, 1, 'and be told it is ready');
  });

  await test('missing a BLOCKING field stops generation and asks for it by name', async () => {
    // The whole point of the gate: an LLM handed a name and nothing else will
    // invent a degree and three jobs for a real person, under our name.
    reset(nearlyDone({ clientName: 'هيام جري الله' }));
    const r = await runFunnelTurn({ ...BASE, messageText: 'خلاص' });
    assert.equal(r.handled, true);
    assert.equal(patched('funnelReadyForProduction'), undefined, 'must NOT hand over incomplete data');
    assert.equal(escalations.length, 0);
    assert.equal(patched('funnelState.completedAt'), undefined, 'must not mark the flow finished');

    const asked = sent.map((s) => s.text).join('\n');
    assert.ok(asked.includes('المسمى الوظيفي'), 'must name the missing field');
    // The client must never be told their CV is on the way while we are still
    // missing their job title.
    assert.ok(!asked.includes('اتفضل سيرتك'), 'must not send the completion message');
  });

  await test('the gap loop keeps asking until the data is usable', async () => {
    reset(nearlyDone({ clientName: 'هيام' }));
    await runFunnelTurn({ ...BASE, messageText: 'خلاص' });
    const pendingVars = patched('funnelState.vars') as Record<string, string>;
    assert.equal(pendingVars.__gapsPending, '1', 'must park in the gap loop');

    // Client answers with something still incomplete.
    reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: 'check_data', vars: pendingVars, repliesOnCurrentStep: 1, stepHistory: [] } });
    const r2 = await runFunnelTurn({ ...BASE, messageText: 'مش فاكر' });
    assert.equal(r2.handled, true);
    assert.equal(escalations.length, 0, 'still must not hand over');
    assert.equal(patched('funnelState.lastAdvancedAt'), undefined, 'stuck is not progress');
  });

  await test('a single missing field is filed to that field, not dumped in extras', async () => {
    reset(nearlyDone({
      clientName: 'هيام',
      clientExperience: 'سوداتل من 2016 إلى 2019',
      clientEmail: 'h@example.com',
      __gapsPending: '1',
    }));
    // Only clientJobTitle is blocking, so the answer is unambiguous.
    await runFunnelTurn({ ...BASE, messageText: 'HR Specialist' });
    const vars = patched('funnelState.vars') as Record<string, string>;
    assert.equal(vars.clientJobTitle, 'HR Specialist');
    assert.equal(vars.__gapsPending, undefined, 'the loop must clear once satisfied');
  });

  console.log('\n── resilience ──');

  await test('a send failure degrades to the AI pipeline instead of stranding the client', async () => {
    reset();
    sendThrows = true;
    const r = await runFunnelTurn({ ...BASE, messageText: 'hi' });
    sendThrows = false;
    assert.equal(r.handled, false, 'must not claim it handled a message it failed to send');
    assert.equal(r.reason, 'error');
  });

  console.log(`\n${passed} assertions passed.\n`);
}

void main();
