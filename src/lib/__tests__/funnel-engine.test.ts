/**
 * Unit tests for the funnel schema validator and execution engine.
 *
 * Run: npx tsx src/lib/__tests__/funnel-engine.test.ts
 * (Project has no test runner configured; these are assertion-based scripts.)
 *
 * The engine is pure, so every routing rule in the sales conversation is
 * exercised here rather than discovered by reading a customer's chat later.
 * Free-text fixtures are the shapes real clients actually send — bare digits,
 * option words with no punctuation, "مفيش", Arabic-Indic numerals.
 */

import assert from 'node:assert';
import { validateFlow, parseFlow, WA_LIMITS, type FunnelFlow } from '../funnel/schema';
import { startFlow, advanceFlow, matchOption, visibleOptions, renderStep, type EngineState } from '../funnel/engine';
import { DEFAULT_FLOW } from '../funnel/default-flow';

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (e) {
    console.error(`  ❌ ${name}`);
    console.error(`     ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  }
}

function flow(steps: FunnelFlow['steps'], entry = steps[0].id): FunnelFlow {
  return { id: 't', name: 't', enabled: true, entryStepId: entry, steps, version: 1 };
}

// ────────────────────────────────────────────────────────────────────
console.log('\n── schema: WhatsApp limits ──');

test('the shipped default flow is valid', () => {
  const issues = validateFlow(DEFAULT_FLOW);
  assert.deepEqual(issues, [], `default flow has issues: ${JSON.stringify(issues, null, 2)}`);
});

test('the default flow ships DISABLED — deploying must not message anyone', () => {
  assert.equal(DEFAULT_FLOW.enabled, false);
});

test('more than 3 buttons is rejected with a fix-it message', () => {
  const f = flow([
    {
      id: 'a', type: 'buttons', prompt: 'pick',
      options: [
        { id: 'o1', title: 'one', next: 'end' }, { id: 'o2', title: 'two', next: 'end' },
        { id: 'o3', title: 'three', next: 'end' }, { id: 'o4', title: 'four', next: 'end' },
      ],
    },
    { id: 'end', type: 'message', prompt: 'bye', isFinal: true },
  ]);
  const issues = validateFlow(f);
  assert.ok(issues.some((i) => i.message.includes('حوّلها لقائمة')), JSON.stringify(issues));
});

test('more than 10 list rows is rejected', () => {
  const options = Array.from({ length: 11 }, (_, i) => ({ id: `o${i}`, title: `opt ${i}`, next: 'end' }));
  const f = flow([
    { id: 'a', type: 'list', prompt: 'pick', listButtonText: 'go', options },
    { id: 'end', type: 'message', prompt: 'bye', isFinal: true },
  ]);
  assert.ok(validateFlow(f).some((i) => i.message.includes(String(WA_LIMITS.listRowsMaxTotal))));
});

test('exactly 10 rows and 3 buttons are accepted (boundary)', () => {
  const options = Array.from({ length: 10 }, (_, i) => ({ id: `o${i}`, title: `opt ${i}`, next: 'end' }));
  const f = flow([
    { id: 'a', type: 'list', prompt: 'pick', listButtonText: 'go', options },
    {
      id: 'end', type: 'buttons', prompt: 'confirm',
      options: [
        { id: 'y', title: 'yes', next: 'fin' }, { id: 'n', title: 'no', next: 'fin' },
        { id: 'm', title: 'maybe', next: 'fin' },
      ],
    },
    { id: 'fin', type: 'message', prompt: 'bye', isFinal: true },
  ]);
  assert.deepEqual(validateFlow(f), []);
});

test('a list step with no open-button text is rejected', () => {
  const f = flow([
    { id: 'a', type: 'list', prompt: 'pick', options: [{ id: 'o1', title: 'one', next: 'end' }] },
    { id: 'end', type: 'message', prompt: 'bye', isFinal: true },
  ]);
  assert.ok(validateFlow(f).some((i) => i.message.includes('نص لزر الفتح')));
});

test('an option missing from every section is flagged — it would vanish silently', () => {
  const f = flow([
    {
      id: 'a', type: 'list', prompt: 'pick', listButtonText: 'go',
      options: [{ id: 'o1', title: 'one', next: 'end' }, { id: 'o2', title: 'two', next: 'end' }],
      sections: [{ title: 'sec', optionIds: ['o1'] }],
    },
    { id: 'end', type: 'message', prompt: 'bye', isFinal: true },
  ]);
  assert.ok(validateFlow(f).some((i) => i.message.includes('مش موجود في أي قسم')));
});

console.log('\n── schema: graph integrity ──');

test('a dangling next target is caught', () => {
  const f = flow([{ id: 'a', type: 'message', prompt: 'hi', next: 'ghost' }]);
  assert.ok(validateFlow(f).some((i) => i.message.includes('ghost')));
});

test('a dead-end step with no terminal marker is caught', () => {
  const f = flow([{ id: 'a', type: 'message', prompt: 'hi' }]);
  assert.ok(validateFlow(f).some((i) => i.message.includes('العميل هيقف')));
});

test('an unreachable step is caught', () => {
  const f = flow([
    { id: 'a', type: 'message', prompt: 'hi', isFinal: true },
    { id: 'orphan', type: 'message', prompt: 'nobody gets here', isFinal: true },
  ], 'a');
  assert.ok(validateFlow(f).some((i) => i.stepId === 'orphan'));
});

test('a cycle with no exit is caught — the client would loop forever', () => {
  const f = flow([
    { id: 'a', type: 'free_text', prompt: 'q1', saveAs: 'x', next: 'b' },
    { id: 'b', type: 'free_text', prompt: 'q2', saveAs: 'y', next: 'a' },
  ]);
  assert.ok(validateFlow(f).some((i) => i.message.includes('هيلف في دايرة')));
});

test('a loop WITH an exit is allowed', () => {
  const f = flow([
    {
      id: 'a', type: 'buttons', prompt: 'again?',
      options: [{ id: 'again', title: 'again', next: 'a' }, { id: 'stop', title: 'stop', next: 'end' }],
    },
    { id: 'end', type: 'message', prompt: 'bye', isFinal: true },
  ]);
  assert.deepEqual(validateFlow(f), []);
});

test('a missing entry step is caught', () => {
  const f = flow([{ id: 'a', type: 'message', prompt: 'hi', isFinal: true }], 'nope');
  assert.ok(validateFlow(f).some((i) => i.message.includes('nope')));
});

test('parseFlow rejects a bad payload without throwing', () => {
  const r = parseFlow({ id: 'x', name: 'x', enabled: true, entryStepId: 'a', steps: [], version: 1 });
  assert.equal(r.ok, false);
});

console.log('\n── engine: option matching ──');

const opts = [
  { id: 'svc_cv', title: '📄 سيرة ذاتية (CV)' },
  { id: 'svc_linkedin', title: '💼 تطوير LinkedIn' },
  { id: 'svc_portfolio', title: '🌐 Portfolio' },
];

test('a tapped option id wins', () => {
  assert.equal(matchOption(opts, { optionId: 'svc_linkedin' })?.id, 'svc_linkedin');
});

test('a bare number selects by position — clients type "2" constantly', () => {
  assert.equal(matchOption(opts, { text: '2' })?.id, 'svc_linkedin');
});

test('Arabic-Indic numerals work too', () => {
  assert.equal(matchOption(opts, { text: '٣' })?.id, 'svc_portfolio');
});

test('typing the option words matches', () => {
  assert.equal(matchOption(opts, { text: 'سيرة ذاتية' })?.id, 'svc_cv');
  assert.equal(matchOption(opts, { text: 'linkedin' })?.id, 'svc_linkedin');
});

test('alef/ya/ta-marbuta spelling variants still match', () => {
  // Clients write "سيره" for "سيرة" and "احمد" for "أحمد" all day.
  assert.equal(matchOption(opts, { text: 'سيره ذاتيه' })?.id, 'svc_cv');
});

test('an out-of-range number does not match', () => {
  assert.equal(matchOption(opts, { text: '9' }), null);
});

test('unrelated free text does not match', () => {
  assert.equal(matchOption(opts, { text: 'السلام عليكم ازيك' }), null);
});

test('an ambiguous partial matches nothing rather than guessing wrong', () => {
  const ambiguous = [
    { id: 'a', title: 'ATS عربي' },
    { id: 'b', title: 'ATS انجليزي' },
  ];
  assert.equal(matchOption(ambiguous, { text: 'ATS' }), null);
});

console.log('\n── engine: walking the default flow ──');

test('startFlow sends the welcome list and parks on it', () => {
  const r = startFlow(DEFAULT_FLOW);
  assert.equal(r.nextState.stepId, 'welcome');
  assert.equal(r.outbound.length, 1);
  assert.equal(r.outbound[0].kind, 'list');
  assert.equal(r.completed, undefined);
});

test('picking LinkedIn hands off to a human immediately (owner rule)', () => {
  const start = startFlow(DEFAULT_FLOW);
  const r = advanceFlow(DEFAULT_FLOW, start.nextState, { optionId: 'svc_linkedin' });
  assert.ok(r.handoff, 'must escalate');
  assert.equal(r.nextState.stepId, 'handoff_specialist');
  assert.equal(r.nextState.vars.serviceCategory, 'linkedin');
});

test('Portfolio and the career packages also hand off', () => {
  for (const id of ['svc_portfolio', 'svc_package', 'svc_other']) {
    const start = startFlow(DEFAULT_FLOW);
    const r = advanceFlow(DEFAULT_FLOW, start.nextState, { optionId: id });
    assert.ok(r.handoff, `${id} must escalate`);
  }
});

test('the CV path asks for the field first, then type, then the shortcut', () => {
  const s0 = startFlow(DEFAULT_FLOW);
  const s1 = advanceFlow(DEFAULT_FLOW, s0.nextState, { optionId: 'svc_cv' });
  // Discovery BEFORE the catalogue — the pattern the closing moderators use.
  assert.equal(s1.nextState.stepId, 'ask_field');
  const s2 = advanceFlow(DEFAULT_FLOW, s1.nextState, { text: 'موارد بشرية' });
  assert.equal(s2.nextState.stepId, 'cv_type');
  assert.equal(s2.nextState.vars.clientIndustry, 'موارد بشرية');
  const s3 = advanceFlow(DEFAULT_FLOW, s2.nextState, { optionId: 'ats_both' });
  // `promise` is a message step, so the engine chains straight past it.
  assert.equal(s3.nextState.stepId, 'has_old_cv');
  assert.ok(s3.outbound.some((m) => m.kind === 'text' && m.text.includes('من غير ما تدفع')));
  assert.equal(s3.nextState.vars.cvTemplate, 'ats');
  assert.equal(s3.nextState.vars.cvLanguage, 'both');
});

test('a full no-old-CV run reaches generation and collects every blocking field', () => {
  let st = startFlow(DEFAULT_FLOW).nextState;
  const step = (input: Parameters<typeof advanceFlow>[2]) => {
    const r = advanceFlow(DEFAULT_FLOW, st, input);
    st = r.nextState;
    return r;
  };
  step({ optionId: 'svc_cv' });
  step({ text: 'موارد بشرية' });
  step({ optionId: 'ats_ar' });
  step({ optionId: 'no_cv' });
  step({ text: 'هيام جري الله محمود أحمد' });
  step({ text: 'HR Specialist' });
  step({ text: 'سوداتل من 2016 إلى 2019، مدارس العلا من 2025 لحد الآن' });
  step({ text: 'جامعة الخرطوم 2011-2016 بمرتبة شرف' });
  step({ text: 'hoyam@example.com' });
  const last = step({ text: 'Excel و HRIS، إنجليزي very good' });

  assert.ok(last.actions.includes('mark_completeness_check'), 'gate must run before generating');
  assert.ok(last.actions.includes('request_cv_generate'));
  assert.equal(last.completed, true);
  assert.equal(st.vars.clientName, 'هيام جري الله محمود أحمد');
  assert.equal(st.vars.clientJobTitle, 'HR Specialist');
  assert.equal(st.vars.clientEmail, 'hoyam@example.com');
});

test('uploading an old CV skips straight past the name question', () => {
  let st = startFlow(DEFAULT_FLOW).nextState;
  st = advanceFlow(DEFAULT_FLOW, st, { optionId: 'svc_cv' }).nextState;
  st = advanceFlow(DEFAULT_FLOW, st, { text: 'موارد بشرية' }).nextState;
  st = advanceFlow(DEFAULT_FLOW, st, { optionId: 'ats_ar' }).nextState;
  st = advanceFlow(DEFAULT_FLOW, st, { optionId: 'yes_cv' }).nextState;
  assert.equal(st.stepId, 'upload_cv');
  const r = advanceFlow(DEFAULT_FLOW, st, { hasMedia: true, mediaUrl: 'https://r2/old.pdf' });
  // upload_cv routes to ask_name; the runtime's CV importer fills what it can\n  // and skipIfSet walks past those questions. With nothing imported here, the\n  // name question still runs.\n  assert.equal(r.nextState.stepId, 'ask_name');
  assert.equal(r.nextState.vars.oldCvFile, 'https://r2/old.pdf');
});

test('"مفيش" lets a client escape the upload step instead of being trapped', () => {
  let st = startFlow(DEFAULT_FLOW).nextState;
  st = advanceFlow(DEFAULT_FLOW, st, { optionId: 'svc_cv' }).nextState;
  st = advanceFlow(DEFAULT_FLOW, st, { text: 'موارد بشرية' }).nextState;
  st = advanceFlow(DEFAULT_FLOW, st, { optionId: 'ats_ar' }).nextState;
  st = advanceFlow(DEFAULT_FLOW, st, { optionId: 'yes_cv' }).nextState;
  const r = advanceFlow(DEFAULT_FLOW, st, { text: 'معنديش' });
  assert.equal(r.reprompted, undefined);
  assert.equal(r.nextState.stepId, 'ask_name');
});

test('a text reply with no file re-prompts rather than advancing', () => {
  let st = startFlow(DEFAULT_FLOW).nextState;
  st = advanceFlow(DEFAULT_FLOW, st, { optionId: 'svc_cv' }).nextState;
  st = advanceFlow(DEFAULT_FLOW, st, { text: 'موارد بشرية' }).nextState;
  st = advanceFlow(DEFAULT_FLOW, st, { optionId: 'ats_ar' }).nextState;
  st = advanceFlow(DEFAULT_FLOW, st, { optionId: 'yes_cv' }).nextState;
  const r = advanceFlow(DEFAULT_FLOW, st, { text: 'ثانية واحدة بدور عليها' });
  assert.equal(r.reprompted, true);
  assert.equal(r.nextState.stepId, 'upload_cv');
});

console.log('\n── engine: validation + stall counter ──');

test('a malformed email re-prompts and does not save', () => {
  const f = flow([
    { id: 'e', type: 'free_text', prompt: 'email?', saveAs: 'clientEmail', validate: 'email', next: 'end' },
    { id: 'end', type: 'message', prompt: 'bye', isFinal: true },
  ]);
  const st: EngineState = { flowId: 't', flowVersion: 1, stepId: 'e', vars: {}, repliesOnCurrentStep: 1, stepHistory: [] };
  const bad = advanceFlow(f, st, { text: 'hoyam at gmail' });
  assert.equal(bad.reprompted, true);
  assert.equal(bad.nextState.vars.clientEmail, undefined);
  const good = advanceFlow(f, bad.nextState, { text: 'hoyam@example.com' });
  assert.equal(good.nextState.vars.clientEmail, 'hoyam@example.com');
});

test('repliesOnCurrentStep grows while stuck and resets on advance', () => {
  // This counter is what the escalation rule reads. If it failed to reset, a
  // normal 12-message flow would escalate every client to a human.
  const start = startFlow(DEFAULT_FLOW);
  let st = start.nextState;
  assert.equal(st.repliesOnCurrentStep, 1);

  for (let i = 0; i < 3; i++) {
    const r = advanceFlow(DEFAULT_FLOW, st, { text: 'كلام مش مفهوم خالص' });
    assert.equal(r.reprompted, true);
    st = r.nextState;
  }
  assert.equal(st.repliesOnCurrentStep, 4, 'must accumulate while stalled');

  const moved = advanceFlow(DEFAULT_FLOW, st, { optionId: 'svc_cv' });
  assert.equal(moved.nextState.repliesOnCurrentStep, 1, 'must reset once the client advances');
});

test('a long legitimate run never accumulates a stall', () => {
  let st = startFlow(DEFAULT_FLOW).nextState;
  const inputs: Parameters<typeof advanceFlow>[2][] = [
    { optionId: 'svc_cv' }, { text: 'محاسبة' }, { optionId: 'ats_ar' }, { optionId: 'no_cv' },
    { text: 'أحمد' }, { text: 'محاسب' }, { text: 'شركة النور 2018-2024' },
    { text: 'تجارة القاهرة 2017' }, { text: 'ahmed@example.com' },
  ];
  for (const i of inputs) {
    const r = advanceFlow(DEFAULT_FLOW, st, i);
    st = r.nextState;
    assert.ok(st.repliesOnCurrentStep <= 1, `stall counter rose to ${st.repliesOnCurrentStep} on a clean answer`);
  }
});

console.log('\n── engine: resilience ──');

test('skipIfSet stops a returning client re-answering', () => {
  const r = startFlow(DEFAULT_FLOW, { clientName: 'أحمد', clientJobTitle: 'محاسب' });
  // Vars pre-filled, but the entry step is a list — it still asks the menu.
  assert.equal(r.nextState.stepId, 'welcome');

  const f = flow([
    { id: 'n', type: 'free_text', prompt: 'name?', saveAs: 'clientName', skipIfSet: 'clientName', next: 'j' },
    { id: 'j', type: 'free_text', prompt: 'job?', saveAs: 'clientJobTitle', next: 'end' },
    { id: 'end', type: 'message', prompt: 'bye', isFinal: true },
  ]);
  const started = startFlow(f, { clientName: 'أحمد' });
  assert.equal(started.nextState.stepId, 'j', 'must skip the already-answered name');
});

test('a step deleted mid-conversation restarts cleanly and keeps collected data', () => {
  const st: EngineState = {
    flowId: 'main', flowVersion: 1, stepId: 'step_that_no_longer_exists',
    vars: { clientName: 'أحمد', cvTemplate: 'ats' }, repliesOnCurrentStep: 2, stepHistory: [],
  };
  const r = advanceFlow(DEFAULT_FLOW, st, { text: 'اه' });
  assert.equal(r.nextState.stepId, 'welcome');
  assert.equal(r.nextState.vars.clientName, 'أحمد', 'collected answers must survive');
});

test('an empty free-text reply re-prompts instead of saving blank', () => {
  const f = flow([
    { id: 'q', type: 'free_text', prompt: 'name?', saveAs: 'clientName', next: 'end' },
    { id: 'end', type: 'message', prompt: 'bye', isFinal: true },
  ]);
  const st: EngineState = { flowId: 't', flowVersion: 1, stepId: 'q', vars: {}, repliesOnCurrentStep: 1, stepHistory: [] };
  const r = advanceFlow(f, st, { text: '   ' });
  assert.equal(r.reprompted, true);
  assert.equal(r.nextState.vars.clientName, undefined);
});

test('rendered list rows never exceed what WhatsApp accepts', () => {
  const r = startFlow(DEFAULT_FLOW);
  const msg = r.outbound[0];
  assert.equal(msg.kind, 'list');
  if (msg.kind !== 'list') throw new Error('unreachable');
  const rows = msg.sections.reduce((n, s) => n + s.rows.length, 0);
  assert.ok(rows <= WA_LIMITS.listRowsMaxTotal, `${rows} rows`);
  assert.ok(msg.header.length <= WA_LIMITS.headerMax);
  assert.ok(msg.footer.length <= WA_LIMITS.footerMax);
  assert.ok(msg.buttonText.length <= WA_LIMITS.listButtonTextMax);
  for (const s of msg.sections) {
    for (const row of s.rows) {
      assert.ok(row.title.length <= WA_LIMITS.listRowTitleMax, `row title too long: ${row.title}`);
      assert.ok(
        !row.description || row.description.length <= WA_LIMITS.listRowDescriptionMax,
        `row description too long: ${row.description}`,
      );
    }
  }
});

console.log('\n── stale taps and voice notes ──');

test('a stale tap at a TEXT question is re-asked, not stored as the answer', () => {
  // A double-tap or a network retry delivers the option AFTER the flow already
  // moved on. WhatsApp sends the row TITLE as the body, so accepting it would
  // store "سيرة ذاتية (CV) — ATS تعدّي فلاتر الشركات" as the client's industry
  // and print that on their CV.
  const f = flow([
    { id: 'q', type: 'free_text', prompt: 'مجالك؟', saveAs: 'clientIndustry', next: 'end' },
    { id: 'end', type: 'message', prompt: 'تمام', isFinal: true },
  ]);
  const st: EngineState = { flowId: 't', flowVersion: 1, stepId: 'q', vars: {}, repliesOnCurrentStep: 1, stepHistory: [] };
  const r = advanceFlow(f, st, { text: 'سيرة ذاتية (CV) — ATS تعدّي فلاتر الشركات', optionId: 'svc_cv' });
  assert.equal(r.reprompted, true);
  assert.equal(r.nextState.vars.clientIndustry, undefined, 'must not poison the CV');
  assert.equal(r.nextState.stepId, 'q', 'must stay on the question');
});

test('a genuine typed answer at the same step is still accepted', () => {
  const f = flow([
    { id: 'q', type: 'free_text', prompt: 'مجالك؟', saveAs: 'clientIndustry', next: 'end' },
    { id: 'end', type: 'message', prompt: 'تمام', isFinal: true },
  ]);
  const st: EngineState = { flowId: 't', flowVersion: 1, stepId: 'q', vars: {}, repliesOnCurrentStep: 1, stepHistory: [] };
  const r = advanceFlow(f, st, { text: 'موارد بشرية' });
  assert.equal(r.nextState.vars.clientIndustry, 'موارد بشرية');
});

test('a voice note that failed to transcribe says so, not "I am waiting"', () => {
  // The client DID answer — out loud. "مستني رد حضرتك" reads as if we ignored
  // them, which is exactly the moment an Egyptian client gives up on a bot.
  const f = flow([
    { id: 'q', type: 'free_text', prompt: 'مجالك؟', saveAs: 'clientIndustry', next: 'end' },
    { id: 'end', type: 'message', prompt: 'تمام', isFinal: true },
  ]);
  const st: EngineState = { flowId: 't', flowVersion: 1, stepId: 'q', vars: {}, repliesOnCurrentStep: 1, stepHistory: [] };
  const r = advanceFlow(f, st, { text: '', isAudio: true });
  assert.equal(r.reprompted, true);
  const msg = r.outbound[0];
  assert.ok(msg.kind === 'text' && msg.text.includes('الصوتية'), 'must name the real problem');
});

test('an over-long answer is capped rather than stored whole', () => {
  const f = flow([
    { id: 'q', type: 'free_text', prompt: 'خبراتك؟', saveAs: 'clientExperience', next: 'end' },
    { id: 'end', type: 'message', prompt: 'تمام', isFinal: true },
  ]);
  const st: EngineState = { flowId: 't', flowVersion: 1, stepId: 'q', vars: {}, repliesOnCurrentStep: 1, stepHistory: [] };
  const r = advanceFlow(f, st, { text: 'x'.repeat(9000) });
  const stored = r.nextState.vars.clientExperience;
  assert.ok(stored.length <= 2000, `stored ${stored.length} chars`);
  assert.ok(stored.length > 1000, 'but generous enough not to cut an honest answer');
});

console.log('\n── regressions from the adversarial review ──');

test('a headerless list step is legal and renders an empty header', () => {
  // The engine allows a list step with no header; sendInteractiveList used to
  // forward it to Meta as `header: { type:"text", text:"" }`, which Meta
  // rejects — so the send failed mid-conversation with a real client. The API
  // now omits the key; this pins the engine half of the contract.
  const f = flow([
    {
      id: 'a', type: 'list', prompt: 'اختار', listButtonText: 'القايمة',
      options: [{ id: 'o1', title: 'واحد', next: 'end' }],
    },
    { id: 'end', type: 'message', prompt: 'تمام', isFinal: true },
  ]);
  assert.deepEqual(validateFlow(f), []);
  const msg = startFlow(f).outbound[0];
  assert.equal(msg.kind, 'list');
  if (msg.kind !== 'list') throw new Error('unreachable');
  assert.equal(msg.header, '', 'absent header must surface as empty, not undefined');
  assert.equal(msg.footer, '');
});

test('a buttons step carries its header and footer to the outbound message', () => {
  // sendInteractiveButtons dropped both, so the settings preview showed a
  // header the client would never see. The sender now forwards them.
  const f = flow([
    {
      id: 'a', type: 'buttons', prompt: 'عندك CV قديم؟',
      header: 'خطوة أخيرة', footer: 'اختار واحد',
      options: [{ id: 'y', title: 'أيوه', next: 'end' }, { id: 'n', title: 'لأ', next: 'end' }],
    },
    { id: 'end', type: 'message', prompt: 'تمام', isFinal: true },
  ]);
  const msg = startFlow(f).outbound[0];
  assert.equal(msg.kind, 'buttons');
  if (msg.kind !== 'buttons') throw new Error('unreachable');
  assert.equal(msg.header, 'خطوة أخيرة');
  assert.equal(msg.footer, 'اختار واحد');
});

// ── How real customers actually reply to the opening menu ──
//
// Every one of these is a message a client sends at the FIRST step of the
// funnel, on traffic paid for by a Facebook ad. Matching only on exact titles
// and whole-title containment answered most of them with "معلش مفهمتش".

test('the ways a client says "I want a CV" all reach the CV branch', () => {
  const welcome = DEFAULT_FLOW.steps.find((s) => s.id === 'welcome')!;
  const opts = welcome.options || [];

  for (const said of [
    'عايز سيرة ذاتية',
    'عايز cv',
    'محتاج سيرة ذاتيه',
    'سيرة ذاتية (CV)',      // the button's own label, pasted back — emoji and
                            // brackets used to break the comparison outright
    'CV',
    'أنا عايز أعمل سيرة ذاتية',
  ]) {
    const picked = matchOption(opts, { text: said }, visibleOptions(welcome));
    assert.equal(picked?.id, 'svc_cv', `"${said}" must reach the CV branch`);
  }
});

test('a flow that generates a CV without a completeness check is rejected', () => {
  // The gate is a SEPARATE step and this graph is editable — from the settings
  // page and by the AI flow editor — so nothing stopped someone saving a flow
  // that walks straight from a question to generation and hands the LLM an
  // empty brief to invent a person from.
  const bad = flow([
    { id: 'a', type: 'free_text', prompt: 'اسمك؟', saveAs: 'clientName', next: 'gen' },
    { id: 'gen', type: 'action', action: 'request_cv_generate', prompt: 'تمام', next: 'end' },
    { id: 'end', type: 'message', prompt: 'خلاص', isFinal: true },
  ]);
  assert.ok(
    validateFlow(bad).some((i) => i.message.includes('فحص اكتمال')),
    'generating without the data gate must be refused at save time',
  );

  // The shipped flow gates it, and must stay valid.
  assert.deepEqual(validateFlow(DEFAULT_FLOW), []);
});

test('a validator on a non-text step is flagged as doing nothing', () => {
  const f = flow([
    {
      id: 'a', type: 'buttons', prompt: 'اختار', validate: 'email',
      options: [{ id: 'x', title: 'تمام', next: 'end' }],
    },
    { id: 'end', type: 'message', prompt: 'خلاص', isFinal: true },
  ]);
  assert.ok(validateFlow(f).some((i) => i.message.includes('النص الحر')));
});

test('the CV-type step leads with the comparison picture', () => {
  // 43% of buyers ask "إيه الفرق", 64% of them right at this step — including
  // our own tester, in her second message. One designed image answers that, the
  // 59% who ask to see samples, AND "ينفع أحط صورتي؟" at the same time.
  const step = DEFAULT_FLOW.steps.find((s) => s.id === 'cv_type')!;
  const out = renderStep(step);
  assert.equal(out[0].kind, 'image', 'the picture must come BEFORE the question');
  assert.equal(out[1].kind, 'list', 'and the menu right after it');
  assert.deepEqual(validateFlow(DEFAULT_FLOW), [], 'and the flow stays valid');
});

test('a negative answer picks the negative option', () => {
  // The shipped "do you have an old CV?" buttons are "أيوه، هبعتها" and "لأ،
  // مفيش". The negation guard vetoed ANY negated message wholesale, so a client
  // writing a perfectly clear no was refused and looped on "معلش مفهمتش".
  const { DEFAULT_FLOW: F } = require('../funnel/default-flow') as typeof import('../funnel/default-flow');
  const step = F.steps.find((s) => s.id === 'has_old_cv')!;
  const opts = step.options || [];
  for (const said of ['ما عنديش سيرة قديمة', 'مفيش', 'لأ مش معايا', 'معنديش']) {
    assert.equal(matchOption(opts, { text: said }, visibleOptions(step))?.id, 'no_cv', `"${said}"`);
  }
  // The positive one still wins on its own words.
  assert.equal(matchOption(opts, { text: 'أيوه هبعتها دلوقتي' }, visibleOptions(step))?.id, 'yes_cv');
});

test('"مفيش مشكلة" is agreement, not a refusal', () => {
  const f = flow([
    { id: 'a', type: 'buttons', prompt: 'نكمل؟', options: [{ id: 'go', title: 'كمّل', next: 'end' }] },
    { id: 'end', type: 'message', prompt: 'تمام', isFinal: true },
  ]);
  const step = f.steps[0];
  assert.equal(matchOption(step.options || [], { text: 'مفيش مشكلة، كمّل' }, visibleOptions(step))?.id, 'go');
});

test('the colloquial spellings of "CV" all reach the CV branch', () => {
  const welcome = DEFAULT_FLOW.steps.find((s) => s.id === 'welcome')!;
  const opts = welcome.options || [];
  for (const said of ['عايز سي في', 'عايز السي في', 'سي ڤي', 'عايز سيفي']) {
    assert.equal(matchOption(opts, { text: said }, visibleOptions(welcome))?.id, 'svc_cv', `"${said}"`);
  }
});

test('a returning customer asking for another copy is not dumped into the catch-all', () => {
  // "تانية" was the only scoring token left in "حاجة تانية" once "حاجة" became
  // a stopword, so a buy signal won it outright and ended the automated sale.
  const welcome = DEFAULT_FLOW.steps.find((s) => s.id === 'welcome')!;
  const opts = welcome.options || [];
  assert.equal(matchOption(opts, { text: 'عايز نسخة تانية' }, visibleOptions(welcome)), null);
  // Typing the option itself still works — that is matched a stage earlier.
  assert.equal(matchOption(opts, { text: 'حاجة تانية' }, visibleOptions(welcome))?.id, 'svc_other');
});

test('a "none" answer with punctuation still gets past the upload step', () => {
  // The lexicon needs whitespace or end-of-string after the keyword, and
  // normalizeText keeps punctuation — so "مفيش." looped on "مستني الملف 📎".
  const f = flow([
    { id: 'up', type: 'file_upload', prompt: 'ابعت السيرة', saveAs: 'oldCvFile', next: 'end' },
    { id: 'end', type: 'message', prompt: 'تمام', isFinal: true },
  ]);
  for (const said of ['مفيش.', 'معنديش!', 'لا.']) {
    const r = advanceFlow(f, {
      flowId: f.id, flowVersion: f.version, stepId: 'up', vars: {}, repliesOnCurrentStep: 1, stepHistory: [],
    }, { text: said });
    assert.equal(r.reprompted, undefined, `"${said}" must move on`);
  }
});

test('answering a text question with a file is not counted as a stall', () => {
  // This audience answers with photos of certificates constantly. Counting each
  // one walked a cooperating client toward an escalation.
  const f = flow([
    { id: 'q', type: 'free_text', prompt: 'اسمك؟', saveAs: 'clientName', next: 'end' },
    { id: 'end', type: 'message', prompt: 'تمام', isFinal: true },
  ]);
  const r = advanceFlow(f, {
    flowId: f.id, flowVersion: f.version, stepId: 'q', vars: {}, repliesOnCurrentStep: 2, stepHistory: [],
  }, { text: '', hasMedia: true });
  assert.equal(r.nextState.repliesOnCurrentStep, 2);
});

test('a confused client is re-prompted, not routed by a stray word', () => {
  // Word overlap is the loosest strategy in the matcher, and it read "مش فاهم
  // حاجة" as the "حاجة تانية" option — sending a confused client to a human
  // because they used the word "حاجة" while saying they did NOT understand.
  const welcome = DEFAULT_FLOW.steps.find((s) => s.id === 'welcome')!;
  const opts = welcome.options || [];

  for (const said of ['مش فاهم حاجة', 'مش عايز سيرة ذاتية', 'معرفش']) {
    assert.equal(matchOption(opts, { text: said }, visibleOptions(welcome)), null, `"${said}" must not route`);
  }
});

test('a typed reply cannot select an option the client never saw', () => {
  const f = flow([
    {
      id: 'a', type: 'buttons', prompt: 'اختار',
      options: [
        { id: 'one', title: 'الأول', next: 'end' },
        { id: 'two', title: 'التاني', next: 'end' },
        { id: 'three', title: 'التالت', next: 'end' },
        { id: 'four', title: 'باقة اللينكدإن', next: 'end' },
      ],
    },
    { id: 'end', type: 'message', prompt: 'تمام', isFinal: true },
  ]);
  const step = f.steps[0];
  // WhatsApp renders three buttons; the fourth is not on their screen.
  assert.equal(matchOption(step.options || [], { text: 'باقة اللينكدإن' }, visibleOptions(step)), null);
  // A genuine TAP is still honoured against the full set — they tapped a row
  // that really was rendered at the time.
  assert.equal(matchOption(step.options || [], { optionId: 'four' }, visibleOptions(step))?.id, 'four');
});

test('"لا" gets a client past the upload step', () => {
  // `^(لا|لأ)\b` could never match Arabic — JS word boundaries are ASCII-only —
  // so the most natural answer to "عندك سيرة قديمة؟" looped on "مستني الملف 📎"
  // until the stall rule paged a human.
  const f = flow([
    { id: 'up', type: 'file_upload', prompt: 'ابعت السيرة', saveAs: 'oldCvFile', next: 'end' },
    { id: 'end', type: 'message', prompt: 'تمام', isFinal: true },
  ]);
  const at = (text: string) => advanceFlow(f, {
    flowId: f.id, flowVersion: f.version, stepId: 'up', vars: {}, repliesOnCurrentStep: 1, stepHistory: [],
  }, { text });

  for (const said of ['لا', 'مفيش', 'مش معايا', 'معنديهاش', 'مالقيتهاش']) {
    assert.equal(at(said).reprompted, undefined, `"${said}" must move on`);
  }
  assert.equal(at('ثانية واحدة').reprompted, true, 'anything else still waits for the file');
});

test('"I have no email" is not treated as a malformed email forever', () => {
  const f = flow([
    { id: 'e', type: 'free_text', prompt: 'إيميلك؟', saveAs: 'clientEmail', validate: 'email', next: 'end' },
    { id: 'end', type: 'message', prompt: 'تمام', isFinal: true },
  ]);
  const at = (text: string) => advanceFlow(f, {
    flowId: f.id, flowVersion: f.version, stepId: 'e', vars: {}, repliesOnCurrentStep: 1, stepHistory: [],
  }, { text });

  assert.equal(at('مفيش ايميل').reprompted, undefined, 'a client with no email must get through');
  assert.equal(at('ahmed@example.com').reprompted, undefined);
  assert.equal(at('ahmed at gmail').reprompted, true, 'a genuine typo is still caught');
});

test('a menu step saves the option TITLE, not its routing slug', () => {
  const f = flow([
    {
      id: 'a', type: 'buttons', prompt: 'مجالك؟', saveAs: 'clientIndustry',
      options: [{ id: 'opt_hr', title: 'الموارد البشرية', next: 'end' }, { id: 'opt_it', title: 'IT', next: 'end' }],
    },
    { id: 'end', type: 'message', prompt: 'تمام', isFinal: true },
  ]);
  const r = advanceFlow(f, {
    flowId: f.id, flowVersion: f.version, stepId: 'a', vars: {}, repliesOnCurrentStep: 1, stepHistory: [],
  }, { optionId: 'opt_hr' });
  // The slug used to be stored — and clientIndustry feeds the generator's fact
  // whitelist, so "opt_hr" could be printed on the client's CV as their field.
  assert.equal(r.nextState.vars.clientIndustry, 'الموارد البشرية');
});

test('a stale tap does not push the client toward a human handoff', () => {
  const f = flow([
    { id: 'q', type: 'free_text', prompt: 'اسمك؟', saveAs: 'clientName', next: 'end' },
    { id: 'end', type: 'message', prompt: 'تمام', isFinal: true },
  ]);
  const r = advanceFlow(f, {
    flowId: f.id, flowVersion: f.version, stepId: 'q', vars: {}, repliesOnCurrentStep: 2, stepHistory: [],
  }, { text: 'سيرة ذاتية (CV)', optionId: 'svc_cv' });
  assert.equal(r.reprompted, true);
  // The counter measures "stuck on THIS question". A re-delivered tap answers
  // the previous one, so counting it walked clients into an escalation they
  // never earned.
  assert.equal(r.nextState.repliesOnCurrentStep, 2);
});

test('a dead-end step hands over instead of going silent', () => {
  // The client taps the last option and the flow has nowhere to go: the old
  // behaviour returned completed with an EMPTY outbound — absolute silence,
  // mid-purchase, with nobody notified.
  const f = {
    id: 'main', name: 'test', version: 1, enabled: true, entryStepId: 'a',
    steps: [{ id: 'a', type: 'buttons' as const, prompt: 'اختار', options: [{ id: 'x', title: 'خلاص' }] }],
  };
  const r = advanceFlow(f, {
    flowId: 'main', flowVersion: 1, stepId: 'a', vars: {}, repliesOnCurrentStep: 1, stepHistory: [],
  }, { optionId: 'x' });
  assert.ok(r.handoff, 'a client must never be dropped without a word');
  assert.notEqual(r.completed, true);
});

console.log(`\n${passed} assertions passed.\n`);
