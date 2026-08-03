/* TEMP repro — delete after use. */
import Module from 'node:module';

interface Sent { kind: string; text: string }
let sent: Sent[] = [];
let convDoc: Record<string, unknown> | null = null;
let convPatches: Record<string, unknown>[] = [];
let escalations: Record<string, unknown>[] = [];
let gateDecision: unknown = null;
let preflightResult: unknown = null;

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
    const convRef = {
      get: async () => ({ exists: !!convDoc, data: () => convDoc }),
      set: async (d: Record<string, unknown>) => { convPatches.push(d); },
      update: async (d: Record<string, unknown>) => { convPatches.push(d); },
    };
    const lockRef = {
      create: async () => undefined,
      get: async () => ({ data: () => ({ at: { toMillis: () => Date.now() } }) }),
      set: async () => undefined,
      delete: async () => undefined,
    };
    return {
      getAdminDb: () => ({
        collection: (name: string) => ({ doc: () => (name === 'funnel_locks' ? lockRef : convRef) }),
      }),
    };
  }
  if (request.endsWith('/gate') || request.endsWith('funnel/gate')) {
    const real = originalLoad.call(this, request, ...rest) as typeof import('../funnel/gate');
    return { ...real, shouldFunnelHandle: async () => gateDecision, funnelPreflight: async () => preflightResult };
  }
  return originalLoad.call(this, request, ...rest);
} as typeof originalLoad;

type RuntimeModule = typeof import('../funnel/runtime');
type Deps = Parameters<RuntimeModule['runFunnelTurn']>[1];
const { runFunnelTurn: rawRunFunnelTurn } = require('../funnel/runtime') as RuntimeModule;
const { DEFAULT_FLOW } = require('../funnel/default-flow') as typeof import('../funnel/default-flow');

let importResult: Record<string, string> = {};
let importCalls = 0;
const testDeps: Deps = {
  async sendMessage(_to, msg) {
    if (msg.kind === 'list') sent.push({ kind: 'list', text: `${msg.header}|${msg.body}` });
    else sent.push({ kind: msg.kind, text: msg.text });
    return 'wamid.1';
  },
  async saveOutbound() {},
  async escalate(d) { escalations.push(d as unknown as Record<string, unknown>); },
  async pricingBlocks() { return { PRICING_BLOCK: 'أسعار', PAYMENT_BLOCK: 'طرق الدفع', PAYMENT_METHODS: 'طرق الدفع' }; },
  async debounceText() { return true; },
  async generatePreview() { return { sentPreview: true }; },
  async importCv() { importCalls++; return importResult; },
};
const runFunnelTurn: RuntimeModule['runFunnelTurn'] = (input) => rawRunFunnelTurn(input, testDeps);
const BASE = { conversationId: '201000000000', waId: '201000000000', clientName: 'Test' };

function reset(conv: Record<string, unknown> = {}) {
  sent = []; convPatches = []; escalations = [];
  convDoc = { clientName: 'Test', ...conv };
  gateDecision = { run: true, flow: DEFAULT_FLOW, resume: true };
  preflightResult = { ok: true, flow: DEFAULT_FLOW };
  importResult = {}; importCalls = 0;
}
function patched(key: string): unknown {
  for (let i = convPatches.length - 1; i >= 0; i--) if (key in convPatches[i]) return convPatches[i][key];
  return undefined;
}

async function main() {
  // SCENARIO A: PDF sent at the welcome menu (prior state exists).
  reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: 'welcome', vars: {}, repliesOnCurrentStep: 1, stepHistory: ['welcome'], lastAdvancedAt: { toMillis: () => Date.now() } } });
  importResult = {
    clientName: 'Mahmoud Ali', clientJobTitle: 'Accountant', clientEmail: 'm@x.com',
    clientEducation: 'BSc', clientExperience: 'Acme 2019-2024', clientIndustry: 'محاسبة',
    clientSkills: 'Excel', englishLevel: 'Good',
  };
  const r = await runFunnelTurn({ ...BASE, messageText: '', hasMedia: true, mediaId: 'm1', mediaMime: 'application/pdf', wamid: 'w1' });
  console.log('--- A: PDF at welcome ---');
  console.log('result:', JSON.stringify(r));
  console.log('importCalls:', importCalls);
  sent.forEach((s, i) => console.log(`  [${i}] (${s.kind}) ${s.text}`));
  console.log('vars after:', JSON.stringify(patched('funnelState.vars')));
  console.log('stepId after:', JSON.stringify(patched('funnelState.stepId')));

  // SCENARIO A2: then he taps svc_cv.
  const varsAfter = patched('funnelState.vars') as Record<string, string>;
  reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: 'welcome', vars: varsAfter, repliesOnCurrentStep: 2, stepHistory: ['welcome'], lastAdvancedAt: { toMillis: () => Date.now() } } });
  const r2 = await runFunnelTurn({ ...BASE, messageText: '', optionId: 'svc_cv', wamid: 'w2' });
  console.log('--- A2: taps svc_cv afterwards ---');
  console.log('result:', JSON.stringify(r2));
  sent.forEach((s, i) => console.log(`  [${i}] (${s.kind}) ${s.text}`));

  // A3: then picks ats_ar at cv_type
  const vars2 = patched('funnelState.vars') as Record<string, string>;
  const step2 = patched('funnelState.stepId') as string;
  reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: step2, vars: vars2, repliesOnCurrentStep: 1, stepHistory: [], lastAdvancedAt: { toMillis: () => Date.now() } } });
  const r3 = await runFunnelTurn({ ...BASE, messageText: '', optionId: 'ats_ar', wamid: 'w3' });
  console.log('--- A3: picks ATS عربي ---');
  console.log('result:', JSON.stringify(r3));
  sent.forEach((s, i) => console.log(`  [${i}] (${s.kind}) ${s.text}`));

  // SCENARIO B: PDF is the very FIRST message (no prior state).
  reset({});
  importResult = { clientName: 'Mahmoud Ali' };
  const rb = await runFunnelTurn({ ...BASE, messageText: '', hasMedia: true, mediaId: 'm1', mediaMime: 'application/pdf', wamid: 'wb' });
  console.log('--- B: PDF as first message ---');
  console.log('result:', JSON.stringify(rb));
  console.log('importCalls:', importCalls);
  sent.forEach((s, i) => console.log(`  [${i}] (${s.kind}) ${s.text}`));
}
main();
