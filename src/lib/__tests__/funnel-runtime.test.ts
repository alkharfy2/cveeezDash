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
let preflightResult: unknown = null;
/** Per-conversation lock state — another instance is mid-turn for this client. */
let lockHeldByOther = false;
let lockHeldAtMs = Date.now();
let lockReleases = 0;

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
    // The runtime touches TWO collections: whatsapp_conversations and the
    // per-conversation lock in funnel_locks. Returning one blob for both made
    // the lock's create()/delete() silently absent.
    const convRef = {
      get: async () => ({ exists: !!convDoc, data: () => convDoc }),
      set: async (d: Record<string, unknown>) => { convPatches.push(d); },
      update: async (d: Record<string, unknown>) => { convPatches.push(d); },
    };
    const lockRef = {
      create: async () => { if (lockHeldByOther) throw new Error('already exists'); },
      get: async () => ({ data: () => ({ at: { toMillis: () => lockHeldAtMs } }) }),
      set: async () => undefined,
      delete: async () => { lockReleases++; },
    };
    return {
      getAdminDb: () => ({
        collection: (name: string) => ({ doc: () => (name === 'funnel_locks' ? lockRef : convRef) }),
      }),
    };
  }
  if (request.endsWith('/gate') || request.endsWith('funnel/gate')) {
    const real = originalLoad.call(this, request, ...rest) as typeof import('../funnel/gate');
    return {
      ...real,
      shouldFunnelHandle: async () => gateDecision,
      funnelPreflight: async () => preflightResult,
    };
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
/** Lets a test fail a LATER send while letting the first one through. */
let sendFailsAfter: (() => void) | null = null;
/** Fails the logging step AFTER a message has genuinely reached the client. */
let saveFailsAfter: (() => void) | null = null;
/** Whether this turn is still the latest message for the conversation. */
let debounceWins = true;
/** What the cveeez.net bridge is pretending to do this test. */
let previewResult: { sentPreview: boolean; error?: string } | null = { sentPreview: true };
let previewCalls = 0;
/** What reading the client's uploaded CV is pretending to return. */
let importResult: Record<string, string> = {};
let importCalls = 0;
const testDeps: Deps = {
  async sendMessage(_to, msg) {
    if (sendThrows) throw new Error('whatsapp down');
    if (sendFailsAfter) sendFailsAfter();
    if (msg.kind === 'list') sent.push({ kind: 'list', text: `${msg.header}|${msg.body}` });
    else sent.push({ kind: msg.kind, text: msg.text });
    return 'wamid.1';
  },
  async saveOutbound() {
    if (saveFailsAfter) saveFailsAfter();
  },
  async escalate(d) { escalations.push(d as unknown as Record<string, unknown>); },
  async pricingBlocks() {
    return { PRICING_BLOCK: 'أسعار', PAYMENT_BLOCK: 'طرق الدفع', PAYMENT_METHODS: 'طرق الدفع' };
  },
  async debounceText() { return debounceWins; },
  async generatePreview() {
    previewCalls++;
    return previewResult;
  },
  async importCv() {
    importCalls++;
    return importResult;
  },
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
  preflightResult = { ok: true, flow: DEFAULT_FLOW };
  sendThrows = false;
  sendFailsAfter = null;
  saveFailsAfter = null;
  debounceWins = true;
  previewResult = { sentPreview: true };
  previewCalls = 0;
  importResult = {};
  importCalls = 0;
  lockHeldByOther = false;
  lockHeldAtMs = Date.now();
  lockReleases = 0;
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
    assert.equal(r.stepId, 'ask_field', 'the id must win over the text');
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

  const COMPLETE = {
    clientName: 'هيام جري الله',
    clientJobTitle: 'HR Specialist',
    clientExperience: 'سوداتل من 2016 إلى 2019',
    clientEducation: 'جامعة الخرطوم 2016',
    clientEmail: 'hoyam@example.com',
  };

  await test('complete data generates the teaser and does NOT bother a human', async () => {
    reset(nearlyDone(COMPLETE));
    const r = await runFunnelTurn({ ...BASE, messageText: 'Excel و HRIS' });
    assert.equal(r.handled, true);
    assert.equal(previewCalls, 1, 'the bridge must be called');
    assert.equal(patched('funnelReadyForProduction'), true, 'the brief is still persisted');
    assert.equal(escalations.length, 0, 'a human is not needed until they pay or get stuck');
  });

  await test('the brief is saved even when the bridge is unreachable', async () => {
    // Five days of chat distilled into a structured record must not depend on
    // cveeez.net being up.
    reset(nearlyDone(COMPLETE));
    previewResult = { sentPreview: false, error: 'bridge_not_configured' };
    const r = await runFunnelTurn({ ...BASE, messageText: 'خلاص' });
    assert.equal(r.handled, true);
    assert.equal(patched('funnelReadyForProduction'), true);
  });

  await test('a failed render falls back to a human, with the reason attached', async () => {
    reset(nearlyDone(COMPLETE));
    previewResult = { sentPreview: false, error: 'chromium exploded' };
    const r = await runFunnelTurn({ ...BASE, messageText: 'خلاص' });
    assert.equal(r.escalated, true, 'the client must not be left waiting for a file');
    assert.equal(escalations.length, 1);
    assert.ok(
      String(escalations[0].reasonDetails).includes('chromium exploded'),
      'the moderator needs to know WHY it fell back',
    );
  });

  await test('generation is never attempted on incomplete data', async () => {
    reset(nearlyDone({ clientName: 'هيام' }));
    await runFunnelTurn({ ...BASE, messageText: 'خلاص' });
    assert.equal(previewCalls, 0, 'the completeness gate must run first');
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

  console.log('\n── regressions from the adversarial review ──');

  await test('the funnel does not read the conversation while it is switched off', async () => {
    // Preflight (env + kill switch + master AI + flow, all cached) runs BEFORE
    // the conversation read. With the funnel off — the normal state, and the
    // state on every deploy — the old ordering paid one Firestore read per
    // inbound message forever. This project has had a quota outage from
    // exactly that shape.
    reset();
    let convRead = false;
    convDoc = new Proxy({}, { get(t, p) { convRead = true; return (t as Record<string | symbol, unknown>)[p]; } });
    preflightResult = { ok: false, reason: 'no_active_flow' };
    const r = await runFunnelTurn({ ...BASE, messageText: 'hi' });
    assert.equal(r.handled, false);
    assert.equal(convRead, false, 'must not touch the conversation document');
  });

  await test('a re-delivered message is recognised and not replayed', async () => {
    // Meta re-delivers webhooks. Replaying a turn asks the same question twice
    // AND advances the flow twice off a single answer.
    reset({
      funnelState: {
        flowId: 'main', flowVersion: 1, stepId: 'cv_type', vars: {},
        repliesOnCurrentStep: 1, stepHistory: [], lastInboundWamid: 'wamid.dup',
      },
    });
    const r = await runFunnelTurn({ ...BASE, messageText: 'حاجة', wamid: 'wamid.dup' });
    assert.equal(r.handled, true, 'still owns the turn — the client was already answered');
    assert.equal(sent.length, 0, 'but must not send anything again');
    assert.equal(convPatches.length, 0, 'nor advance the flow');
  });

  await test('a NEW message id is processed normally', async () => {
    reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: 'welcome', vars: {}, repliesOnCurrentStep: 1, stepHistory: [], lastInboundWamid: 'wamid.old' } });
    const r = await runFunnelTurn({ ...BASE, messageText: '', optionId: 'svc_cv', wamid: 'wamid.new' });
    assert.equal(r.stepId, 'ask_field');
    assert.equal(patched('funnelState.lastInboundWamid'), 'wamid.new', 'the new id must be stamped');
  });

  await test('an uploaded CV is READ, and its answers skip those questions', async () => {
    // The promise is "ابعتهالي هوفّر عليك أسئلة كتير". Before this, the file
    // was stored and ignored, and a real tester answered "موجود برده في الـ CV
    // اللي بعتهولك" three times because the flow asked anyway.
    reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: 'upload_cv', vars: { cvTemplate: 'ats', cvLanguage: 'ar' }, repliesOnCurrentStep: 1, stepHistory: [] } });
    importResult = {
      clientName: 'Said Mohamed Ibrahim',
      clientJobTitle: 'HR Specialist',
      clientEmail: 'said@example.com',
      clientEducation: 'BSc Commerce, Cairo University, 2016',
      clientExperience: 'HR Specialist, Acme, 2019-2024',
    };
    const r = await runFunnelTurn({ ...BASE, messageText: '', hasMedia: true, mediaId: 'media1', mediaMime: 'application/pdf' });
    assert.equal(importCalls, 1, 'the file must actually be read');

    const vars = patched('funnelState.vars') as Record<string, string>;
    assert.equal(vars.clientName, 'Said Mohamed Ibrahim');
    assert.equal(vars.clientJobTitle, 'HR Specialist');

    // Every question the file answered carries skipIfSet, so the flow should
    // land on the FIRST thing the CV could not provide.
    assert.equal(r.stepId, 'ask_extras', `expected to skip to ask_extras, got ${r.stepId}`);
    assert.ok(
      sent.some((s) => s.text.includes('قريت سيرتك')),
      'the client must be told the upload did something',
    );
  });

  await test("a typed answer beats the file — an old title must not overwrite it", async () => {
    reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: 'upload_cv', vars: { clientJobTitle: 'Sales Manager' }, repliesOnCurrentStep: 1, stepHistory: [] } });
    importResult = { clientJobTitle: 'Junior Accountant', clientName: 'Said' };
    await runFunnelTurn({ ...BASE, messageText: '', hasMedia: true, mediaId: 'm', mediaMime: 'application/pdf' });
    const vars = patched('funnelState.vars') as Record<string, string>;
    assert.equal(vars.clientJobTitle, 'Sales Manager', 'the client is applying for what THEY said');
    assert.equal(vars.clientName, 'Said');
  });

  await test('a file that is not a CV falls back to asking normally', async () => {
    reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: 'upload_cv', vars: {}, repliesOnCurrentStep: 1, stepHistory: [] } });
    importResult = {}; // importCv returns {} for a receipt / random photo / failure
    const r = await runFunnelTurn({ ...BASE, messageText: '', hasMedia: true, mediaId: 'm', mediaMime: 'image/jpeg' });
    assert.equal(r.stepId, 'ask_name', 'must still collect the data by asking');
    assert.ok(!sent.some((s) => s.text.includes('قريت سيرتك')), 'and must not claim it read anything');
  });

  await test('a CV sent at ANY collection step is read, not just at the upload step', async () => {
    // Clients send the file whenever it occurs to them. The importer rejects
    // non-CVs, so reading it costs one cheap call rather than a wrong answer.
    reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: 'ask_email', vars: {}, repliesOnCurrentStep: 1, stepHistory: [] } });
    importResult = { clientEmail: 'said@example.com' };
    await runFunnelTurn({ ...BASE, messageText: '', hasMedia: true, mediaId: 'm', mediaMime: 'application/pdf' });
    assert.equal(importCalls, 1);
    const vars = patched('funnelState.vars') as Record<string, string>;
    assert.equal(vars.clientEmail, 'said@example.com');
  });

  await test('sending the file INSTEAD of tapping "أيوه" is understood', async () => {
    // Answering "عندك سيرة قديمة؟" with the actual file is more definitive than
    // the button. Replying "اختار من القايمة" to that is obtuse.
    reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: 'has_old_cv', vars: { cvTemplate: 'ats' }, repliesOnCurrentStep: 1, stepHistory: [] } });
    importResult = { clientName: 'Said', clientJobTitle: 'HR' };
    const r = await runFunnelTurn({ ...BASE, messageText: '', hasMedia: true, mediaId: 'm', mediaMime: 'application/pdf' });
    assert.equal(r.handled, true);
    assert.notEqual(r.stepId, 'upload_cv', 'must not ask for the file they just sent');
    const vars = patched('funnelState.vars') as Record<string, string>;
    assert.equal(vars.oldCvFile, 'pending', 'the upload step was consumed');
    assert.equal(vars.clientName, 'Said');
  });

  await test('an uploaded CV advances even though the media URL is not resolved yet', async () => {
    // The media handler downloads and re-uploads on a separate async path, so
    // at webhook time there IS no URL. Requiring one answered a client who had
    // just sent their CV with "مستني الملف 📎" — breaking the flow's single
    // most valuable shortcut.
    reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: 'upload_cv', vars: {}, repliesOnCurrentStep: 1, stepHistory: [] } });
    const r = await runFunnelTurn({ ...BASE, messageText: '', hasMedia: true, wamid: 'w1' });
    assert.equal(r.handled, true);
    // upload_cv routes to ask_name; with nothing extracted, nothing is skipped.
    assert.equal(r.stepId, 'ask_name', 'must move past the upload step');
    const vars = patched('funnelState.vars') as Record<string, string>;
    assert.equal(vars.oldCvFile, 'pending', 'the file is recorded for later resolution');
  });

  await test('a failure AFTER the first send still claims the turn — never two voices', async () => {
    // The message genuinely reached the client and the LOGGING failed. Falling
    // through here would have the AI pipeline answer the same question the
    // funnel just asked. One slightly incomplete exchange beats a customer
    // getting two different replies to one message.
    reset();
    saveFailsAfter = () => { throw new Error('firestore died mid-turn'); };
    const r = await runFunnelTurn({ ...BASE, messageText: 'ابدأ' });
    assert.equal(sent.length, 1, 'the client did receive a message');
    assert.equal(r.handled, true, 'must own the turn once anything reached the client');
    assert.equal(r.reason, 'error');
  });

  await test('a burst of quick texts is absorbed — only the latest turn answers', async () => {
    // Without this each message of "عايز" / "cv" / "لو سمحت" would be consumed
    // by a DIFFERENT question, filling the CV with fragments.
    reset();
    debounceWins = false;
    const r = await runFunnelTurn({ ...BASE, messageText: 'عايز' });
    assert.equal(r.handled, true, 'the newer message owns the reply');
    assert.equal(sent.length, 0, 'this turn must stay silent');
    assert.equal(convPatches.length, 0, 'and must not advance the flow');
  });

  await test('a tapped option skips the debounce entirely', async () => {
    // A button press is discrete and unambiguous; making it wait 6s would make
    // the menu feel broken.
    reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: 'welcome', vars: {}, repliesOnCurrentStep: 1, stepHistory: [] } });
    debounceWins = false; // would suppress a text turn
    const r = await runFunnelTurn({ ...BASE, messageText: '', optionId: 'svc_cv' });
    assert.equal(r.handled, true);
    assert.equal(r.stepId, 'ask_field', 'the tap must be answered immediately');
  });

  console.log('\n── concurrency: one turn at a time per client ──');

  await test('a second instance mid-turn stays silent instead of double-answering', async () => {
    // A tap and a typed line arriving together land on two serverless
    // instances. Both would read the same state, both advance it, and the
    // client gets two questions while one of their answers is overwritten.
    // The wamid guard cannot catch this — the ids genuinely differ.
    reset();
    lockHeldByOther = true;
    lockHeldAtMs = Date.now();
    const r = await runFunnelTurn({ ...BASE, messageText: 'أهلا', wamid: 'w-second' });
    assert.equal(r.handled, true, 'the other turn owns the reply');
    assert.equal(sent.length, 0, 'this one must not send');
    assert.equal(convPatches.length, 0, 'nor advance the flow');
  });

  await test('a STALE lock from a crashed instance does not freeze the client', async () => {
    reset();
    lockHeldByOther = true;
    lockHeldAtMs = Date.now() - 5 * 60_000; // long past the turn budget
    const r = await runFunnelTurn({ ...BASE, messageText: 'أهلا' });
    assert.equal(r.handled, true);
    assert.ok(sent.length > 0, 'must take over rather than sit in silence');
  });

  await test('the lock is released even when the turn fails', async () => {
    reset();
    sendThrows = true;
    await runFunnelTurn({ ...BASE, messageText: 'أهلا' });
    sendThrows = false;
    assert.equal(lockReleases, 1, 'a leaked lock would mute the client until it expires');
  });

  console.log('\n── interrupts: a client mid-flow is not only answering ──');

  const midFlow = (stepId: string) => ({
    funnelState: { flowId: 'main', flowVersion: 1, stepId, vars: { cvTemplate: 'ats' }, repliesOnCurrentStep: 1, stepHistory: [] },
  });

  await test('"عايز اكلم حد" mid-flow escalates instead of becoming the answer', async () => {
    // The funnel returns BEFORE the webhook's escalation-keyword block, so
    // without this the request would be stored as the client's job title and
    // no human would ever be called — breaking the owner's explicit rule.
    reset(midFlow('ask_job_title'));
    const r = await runFunnelTurn({ ...BASE, messageText: 'عايز اكلم حد من فضلك' });
    assert.equal(r.escalated, true);
    assert.equal(patched('escalated'), true);
    const vars = patched('funnelState.vars') as Record<string, string>;
    assert.equal(vars.clientJobTitle, undefined, 'must NOT be stored as an answer');
    assert.ok(sent.some((s) => s.text.includes('زميل مختص')));
  });

  await test('an angry client mid-flow reaches a human', async () => {
    reset(midFlow('ask_experience'));
    const r = await runFunnelTurn({ ...BASE, messageText: 'ده نصب انتوا' });
    assert.equal(r.escalated, true);
  });

  await test('"بكام؟" is answered and the question re-asked, not stored', async () => {
    reset(midFlow('ask_field'));
    const r = await runFunnelTurn({ ...BASE, messageText: 'بكام؟' });
    assert.ok(!r.escalated);
    const texts = sent.map((s) => s.text).join('\n');
    assert.ok(texts.includes('150'), 'must answer the question');
    assert.ok(texts.includes('بعد ما تعجبك'), 'and reframe it as risk-free');
    assert.ok(texts.includes('مجال'), 'and re-ask the step');
    const vars = patched('funnelState.vars') as Record<string, string>;
    assert.equal(vars.clientIndustry, undefined, 'must not poison the CV with "بكام؟"');
  });

  await test('a REAL job title that merely contains a trap word is stored normally', async () => {
    // "مدير مبيعات" must not read as "I want a manager"; "محاسب تكاليف" must
    // not read as a price question. A false interrupt loops a client who was
    // answering perfectly well.
    for (const [title, step] of [['مدير مبيعات', 'ask_job_title'], ['محاسب تكاليف', 'ask_job_title']] as const) {
      reset(midFlow(step));
      const r = await runFunnelTurn({ ...BASE, messageText: title });
      assert.ok(!r.escalated, `"${title}" must not escalate`);
      const vars = patched('funnelState.vars') as Record<string, string>;
      assert.equal(vars.clientJobTitle, title, `"${title}" must be stored`);
    }
  });

  await test('"علوم انسانية" as a field is stored, not treated as asking for a human', async () => {
    reset(midFlow('ask_field'));
    const r = await runFunnelTurn({ ...BASE, messageText: 'علوم انسانية' });
    assert.ok(!r.escalated);
    const vars = patched('funnelState.vars') as Record<string, string>;
    assert.equal(vars.clientIndustry, 'علوم انسانية');
  });

  await test('"انتوا نصابين" as the FIRST message escalates, not a cheerful menu', async () => {
    // Gating interrupts on prior state meant someone arriving from the ad and
    // opening with an accusation was handed the services list — the worst
    // possible reply to that message.
    reset();
    const r = await runFunnelTurn({ ...BASE, messageText: 'انتوا نصابين' });
    assert.equal(r.escalated, true);
    assert.equal(escalations.length, 1);
    assert.ok(!sent.some((s) => s.kind === 'list'), 'must not send the menu');
  });

  await test('"بكام؟" as the FIRST message is answered, then the flow starts', async () => {
    reset();
    const r = await runFunnelTurn({ ...BASE, messageText: 'بكام؟' });
    assert.equal(r.handled, true);
    const texts = sent.map((s) => s.text).join('\n');
    assert.ok(texts.includes('150'), 'answer the question they actually asked');
    assert.ok(sent.some((s) => s.kind === 'list'), 'and still get them into the flow');
  });

  await test('a tapped option is never treated as an interrupt', async () => {
    reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: 'welcome', vars: {}, repliesOnCurrentStep: 1, stepHistory: [] } });
    const r = await runFunnelTurn({ ...BASE, messageText: 'شكوى', optionId: 'svc_cv' });
    assert.ok(!r.escalated, 'the tap is the intent, not the stale title text');
    assert.equal(r.stepId, 'ask_field');
  });

  console.log('\n── after the teaser: the payment wait ──');

  await test('the teaser suppresses the "team will deliver in 24h" message', async () => {
    // The graph's terminal text is true when a HUMAN produces the CV, and
    // flatly contradictory next to an image that just said "pay 150 to
    // unlock" — the client would not know which of the two is real.
    reset(nearlyDone(COMPLETE));
    const r = await runFunnelTurn({ ...BASE, messageText: 'خلاص' });
    assert.equal(r.handled, true);
    const texts = sent.map((s) => s.text).join('\n');
    assert.ok(!texts.includes('24 ساعة'), 'the 24h promise must not follow the paywall');
    assert.equal(r.completed, false, 'the flow must stay alive to receive the payment');
    const vars = patched('funnelState.vars') as Record<string, string>;
    assert.equal(vars.__awaitingPayment, '1');
  });

  const awaitingPayment = () => ({
    funnelState: {
      flowId: 'main', flowVersion: 1, stepId: 'generate',
      vars: { ...COMPLETE, cvTemplate: 'ats', cvLanguage: 'ar', __awaitingPayment: '1' },
      repliesOnCurrentStep: 1, stepHistory: [],
    },
  });

  await test('"تمام" after the teaser gets the payment details', async () => {
    reset(awaitingPayment());
    const r = await runFunnelTurn({ ...BASE, messageText: 'تمام' });
    assert.equal(r.handled, true);
    const texts = sent.map((s) => s.text).join('\n');
    assert.ok(texts.includes('طرق الدفع'), 'must send how to pay');
    assert.ok(texts.includes('150'), 'and restate the amount');
    assert.equal(escalations.length, 0, 'no human needed just to quote a price');
  });

  await test('an unclear reply after the teaser ALWAYS gets an answer, never silence', async () => {
    // This branch escalated and returned without sending anything: the client
    // asked a real question — "غالي", "ينفع أشوفها كلها؟" — and got NOTHING
    // while a moderator was paged in the background. Silence right after
    // showing someone a price is how a sale dies.
    reset(awaitingPayment());
    const r = await runFunnelTurn({ ...BASE, messageText: 'غالي شوية، ينفع خصم؟' });
    assert.equal(r.escalated, true);
    assert.ok(sent.length > 0, 'the client must hear something immediately');
  });

  await test('one combined extras answer satisfies skills, English and LinkedIn', async () => {
    // ask_extras asks for all four in ONE message specifically to avoid the
    // five-day field-by-field chase. Mapping it only to `achievements` meant
    // the gate re-asked the other three — manufacturing the very thread the
    // single question exists to prevent.
    reset(nearlyDone({
      ...COMPLETE,
      extras: 'Excel و SQL، إنجليزي very good، linkedin.com/in/said',
    }));
    await runFunnelTurn({ ...BASE, messageText: 'خلاص' });
    const asked = sent.map((s) => s.text).join('\n');
    assert.ok(!asked.includes('مستوى الإنجليزي'), 'must not re-ask English');
    assert.ok(!asked.includes('لينك LinkedIn'), 'must not re-ask LinkedIn');
  });

  await test("the client's WhatsApp number is used as their phone", async () => {
    // Blocking a CV on "no contact method" while talking to them on WhatsApp is
    // absurd, and it forced an email — quietly excluding clients without one.
    reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: 'ask_field', vars: {}, repliesOnCurrentStep: 1, stepHistory: [] } });
    await runFunnelTurn({ ...BASE, messageText: 'محاسبة' });
    const vars = patched('funnelState.vars') as Record<string, string>;
    assert.ok(vars.clientPhone?.includes('201000000000'));
  });

  await test('the payment details are sent ONCE, then nudged', async () => {
    // Re-sending the whole bank-details wall reads as a bot repeating itself,
    // and buries the earlier copy the client was about to use.
    reset(awaitingPayment());
    await runFunnelTurn({ ...BASE, messageText: 'تمام' });
    const firstVars = patched('funnelState.vars') as Record<string, string>;
    assert.equal(firstVars.__paymentSent, '1');

    reset({ funnelState: { flowId: 'main', flowVersion: 1, stepId: 'generate', vars: firstVars, repliesOnCurrentStep: 1, stepHistory: [] } });
    await runFunnelTurn({ ...BASE, messageText: 'تمام' });
    const texts = sent.map((s) => s.text).join('\n');
    assert.ok(!texts.includes('طرق الدفع'), 'must not repeat the wall');
    assert.ok(texts.includes('الإيصال'), 'but must still tell them what to do next');
  });

  await test('a receipt image goes to a human — money decisions are not automated', async () => {
    // The owner deliberately kept InstaPay/VF-Cash with manual verification so
    // a person signs off on money. The funnel's job is to hand it over with
    // full context, not to approve it.
    reset(awaitingPayment());
    const r = await runFunnelTurn({ ...BASE, messageText: '', hasMedia: true });
    assert.equal(r.escalated, true);
    assert.equal(patched('awaitingPaymentReview'), true);
    assert.ok(sent.some((s) => s.text.includes('وصلني الإيصال')), 'the client must be acknowledged');
  });

  await test('an unclear reply after the teaser escalates instead of improvising', async () => {
    reset(awaitingPayment());
    const r = await runFunnelTurn({ ...BASE, messageText: 'ينفع أغير التصميم وأخصم من السعر؟' });
    assert.equal(r.escalated, true, 'a menu engine must not negotiate on money');
    assert.equal(escalations.length, 1);
  });

  await test('the payment wait does not advance the flow or reset the stall counter', async () => {
    reset(awaitingPayment());
    await runFunnelTurn({ ...BASE, messageText: 'تمام' });
    assert.equal(patched('funnelState.lastAdvancedAt'), undefined);
  });

  console.log(`\n${passed} assertions passed.\n`);
}

void main();
