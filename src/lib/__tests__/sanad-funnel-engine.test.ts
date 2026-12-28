import './sanad-test-guard';
import { deliverTestQuestions } from './sanad-question-transport';
import { questionDispatchPatch } from '../sanad/funnel/question-dispatch';
import assert from 'node:assert/strict';
import { initialFunnelState, step, upgradeFunnelState } from '../sanad/funnel/engine';
import { gmailLinkAr } from '../sanad/gmail/commands';
import * as copy from '../sanad/funnel/copy';
import { cardTextAr, handoffNoteAr, toMatchProfile } from '../sanad/funnel/profile';
import type { ExtractedProfile, ExtractOutcome, FunnelInput, FunnelServices, FunnelStage, FunnelState, InboundFile, InboundKind, PreviewResult, StepResult } from '../sanad/funnel/types';
import { SanadMatchProfileSchema } from '../sanad/match/types';
import { isSyntheticFixtureText, SYNTHETIC_CVS } from '../sanad/funnel/fixtures';
import { sanadLog } from '../sanad/redact';
import { cairoAt } from '../sanad/alloc/config';
import { CONSENT_NOTICE_VERSION, FUNNEL_LIMITS, ONBOARDING_STEPS } from '../sanad/funnel/types';
import * as grammar from '../sanad/funnel/grammar';
import { questionFor } from '../sanad/funnel/onboarding';
import { SALES_ANSWER_PROMPT_VERSION } from '../sanad/funnel/sales-answer';

const extracted: ExtractedProfile = {
  track: 'accounting', roleIds: ['acc_general', 'acc_cost'], years: 4, cityText: 'مدينة نصر',
  governorate: 'cairo', metro: 'greater_cairo', gender: 'male', militaryStatus: 'completed', nationality: 'EG',
  certificates: ['cma'], skills: ['excel', 'odoo'], currentEmployer: null, summaryAr: 'محاسب خبرة 4 سنين',
  facts: [{ id: 'f1', type: 'years', valueAr: '4 سنين', source: 'cv_pdf', confirmed: false }],
};
const preview: PreviewResult = {
  status: 'shown', searchedPairs: 0, cacheOnly: true,
  items: [
    { rank: 1, vacancyId: 'v1', titleAr: 'محاسب', employerAr: 'شركة', placeAr: 'القاهرة', fresh: true, channel: 'email', reasonsAr: ['نفس تخصصك'], contact: null },
    { rank: 2, vacancyId: 'v2', titleAr: 'محاسب تكاليف', employerAr: null, placeAr: null, fresh: false, channel: 'kit', reasonsAr: [], contact: { kind: 'url', value: 'https://example.test/apply' } },
    { rank: 3, vacancyId: 'v3', titleAr: 'مراجع', employerAr: null, placeAr: null, fresh: false, channel: 'email', reasonsAr: [], contact: null },
  ],
};
const OFFER = { trial: { durationAr: 'أسبوع', priceEgp: 250, guarantee: { jobs: 7, extensionAr: 'أسبوع' } }, month: { durationAr: 'شهر', priceEgp: 900 } };
type Claim = Awaited<ReturnType<FunnelServices['claimExtraction']>>;
interface Config {
  extract?: ExtractOutcome[]; corrections?: ExtractOutcome[]; claims?: Claim[];
  availability?: Awaited<ReturnType<FunnelServices['previewAvailability']>>;
  preview?: Awaited<ReturnType<FunnelServices['buildPreview']>>;
  voice?: Awaited<ReturnType<FunnelServices['transcribe']>>;
  forward?: Awaited<ReturnType<FunnelServices['recordForward']>>;
  price?: string | null; shift?: boolean; throws?: (keyof FunnelServices)[];
  controlDelivered?: boolean;
  paymentInstructions?: string | null; gmail?: boolean; connected?: boolean; gmailReply?: string;
}
function fake(config: Config = {}): { services: FunnelServices; calls: { name: keyof FunnelServices; args: unknown[] }[] } {
  const calls: { name: keyof FunnelServices; args: unknown[] }[] = [];
  const touch = (name: keyof FunnelServices, ...args: unknown[]): void => {
    calls.push({ name, args: structuredClone(args) });
    if (config.throws?.includes(name)) throw new Error('service unavailable');
  };
  const services: FunnelServices = {
    gmailAvailable: () => config.gmail ?? false,
    async gmailConnected() { touch('gmailConnected'); return config.connected ?? false; },
    async gmailCommand(...args) { touch('gmailCommand', ...args); return config.gmailReply ?? gmailLinkAr('https://sanad.test/connect/signed-link'); },
    async paymentInstructionsAr(track, _before, headline) { touch('paymentInstructionsAr', track); return config.paymentInstructions ? [headline, config.paymentInstructions].filter(Boolean).join('\n\n') : null; },
    async controlQuestionDelivered(...args) { touch('controlQuestionDelivered', ...args); return config.controlDelivered ?? false; },
    async buildMaster() { touch('buildMaster'); return { ok: true, hash: 'approved-master', version: 1,
      document: { fileId: 'private-master', fileName: 'CV.pdf', mimeType: 'application/pdf', caption: copy.MASTER_CAPTION } }; },
    async correctMaster() { touch('correctMaster'); throw new Error('Use master suite'); },
    async approveMaster() { return { ok: true }; },
    async masterApproved() { return { hash: 'approved-master', version: 1 }; },
    async recordForward(input) { touch('recordForward', input); return config.forward ?? { ok: true, status: 'private' }; },
    async previewAvailability() { touch('previewAvailability'); return config.availability ?? 'available'; },
    async suggestJobs(query, who) { touch('suggestJobs', query, ...(who ? [who] : [])); return preview.items; },
    async claimExtraction(opts) { touch('claimExtraction', opts); return config.claims?.shift() ?? { ok: true }; },
    async releaseExtraction(opts) { touch('releaseExtraction', opts); },
    async transcribe(file, opts) { touch('transcribe', file, opts); return config.voice ?? { ok: true, text: 'أنا محاسب خبرة أربع سنين في القاهرة وبعرف Excel وOdoo' }; },
    async extractCv(parts, opts) { touch('extractCv', parts, opts); return config.extract?.shift() ?? { ok: true, profile: structuredClone(extracted) }; },
    async applyCorrection(profile, correction, opts) { touch('applyCorrection', profile, correction, opts); return config.corrections?.shift() ?? { ok: true, profile: { ...structuredClone(profile), years: 6 } }; },
    async buildPreview(profile, opts) { touch('buildPreview', profile, opts); return config.preview ?? { ok: true, result: structuredClone(preview) }; },
    async markPreviewUsed(value) { touch('markPreviewUsed', value); },
    async priceTextAr(track) { touch('priceTextAr', track); return config.price ?? null; },
    async moderatorActive() { touch('moderatorActive'); return config.shift ?? true; },
    profileId() { touch('profileId'); return 'profile-1'; },
  };
  return { services, calls };
}
let clock = 100;
function inbound(text = '', kind: InboundKind = 'text', file: InboundFile | null = null, adLead = false): FunnelInput {
  const atMs = ++clock;
  return { kind: 'inbound', message: { id: `m${atMs}`, atMs, text, kind, file }, adLead };
}
function file(kind: 'pdf' | 'image' | 'voice', patch: Partial<InboundFile> = {}): InboundFile {
  return { fileId: `private-${++clock}`, mimeType: kind === 'pdf' ? 'application/pdf' : kind === 'image' ? 'image/jpeg' : 'audio/ogg', bytes: 1000,
    ...(kind === 'pdf' ? { pages: 2 } : kind === 'voice' ? { durationBoundSec: 20 } : {}), ...patch };
}
function state(stage: FunnelStage = 'awaiting_cv'): FunnelState {
  const s = initialFunnelState({ nowMs: 1 }); s.stage = stage;
  if (stage === 'active' || stage === 'onboarding' || stage === 'cv_review') {
    s.paid = { activationId: 'paid-fixture', atMs: 1, by: 'staff' };
    s.master = { status: 'approved', hash: 'approved-master', version: 1, editRounds: 0, failures: 0 };
  } else if (stage === 'card' || stage === 'editing') {
    s.master = { status: 'building', hash: null, version: null, editRounds: 0, failures: 0 };
  }
  s.consent = { version: 'consent-v1', atMs: 2, inboundId: 'consent', reply: '1' };
  if (stage === 'consent') s.processingNotice = { atMs: 1, inboundId: 'fixture', sentAtMs: 1 };
  if (stage === 'card' || stage === 'editing') {
    s.cardQuestion = { atMs: 1, inboundId: 'fixture', sentAtMs: 1 };
    s.profile = structuredClone(extracted);
    s.profileDemographics = { gender: extracted.gender, militaryStatus: extracted.militaryStatus, nationality: extracted.nationality, confirmed: false };
  }
  return s;
}
async function run(s: FunnelState, input: FunnelInput, f: ReturnType<typeof fake>): Promise<StepResult> {
  const before = structuredClone(s);
  const r = await step(s, input, f.services);
  assert.deepEqual(s, before, 'step must not mutate its input');
  if (input.kind === 'inbound') assert.equal(r.state.lastGenuineInboundMs, input.message.atMs);
  else assert.equal(r.state.lastGenuineInboundMs, s.lastGenuineInboundMs);
  deliverTestQuestions(r, input);
  return r;
}
const text = (r: StepResult): string => r.replies.map((item) => item.kind === 'text' ? item.text : item.caption).join('\n');
/** Before the subscription «امسح بياناتي» is asked about once, and asking again erases. */
const eraseAsked = async (s: FunnelState, f: ReturnType<typeof fake>): Promise<StepResult> => {
  const asked = await run(s, inbound('امسح بياناتي'), f);
  assert.equal(text(asked), copy.CONFIRM_ERASURE); assert.equal(asked.erase, false); assert.equal(asked.state.stage, 'confirming_control');
  return run(asked.state, inbound('امسح بياناتي'), f);
};
const count = (f: ReturnType<typeof fake>, name: keyof FunnelServices): number => f.calls.filter((c) => c.name === name).length;
const noAi = (f: ReturnType<typeof fake>): void => {
  for (const name of ['transcribe', 'extractCv', 'applyCorrection', 'claimExtraction', 'recordForward'] as const) assert.equal(count(f, name), 0, name);
};

async function main(): Promise<void> {
  for (const delivery of ['failed', 'ambiguous', 'unavailable'] as const) for (const message of ['hello', 'استفسار مختلف عن الإعلان']) {
    const s = state('paywall'); s.profile = structuredClone(extracted);
    s.preview = { status: 'shown', atMs: 1, vacancyIds: ['v1'] };
    const f = fake(); let checks = 0;
    f.services.previewDeliveryFailed = async () => {
      checks++;
      if (delivery === 'unavailable') throw new Error('service unavailable');
      return delivery === 'failed';
    };
    const r = await run(s, inbound(message), f);
    assert.equal(checks, 1, 'delivery check must run even for shared conversation replies');
    assert.equal(r.state.stage, delivery === 'failed' ? 'card' : 'paywall', 'only definite failed delivery reasks the card');
    assert.equal(count(f, 'buildPreview'), 0);
    if (delivery === 'failed') {
      assert.equal(r.state.preview, null); assert.ok(r.state.cardQuestion);
    } else {
      assert.deepEqual(r.state.preview, s.preview); assert.equal(r.state.cardQuestion, null);
    }
  }

  // Real schedule questions preserve daily-list precedence and never become paid CV/onboarding content.
  {
    const nowMs = cairoAt('2026-12-03', '10:00'), nextAtMs = cairoAt('2026-12-06', '09:00');
    const ask = (text: string): FunnelInput => ({ kind: 'inbound', adLead: false,
      message: { id: 'schedule-question', atMs: nowMs, kind: 'text', text, file: null } });
    const questions = ['امتى هتبعتلي الوظايف؟', 'الوظايف هتوصل امتى', 'فين الوظايف', 'لسه مفيش وظايف؟',
      'مبعتليش وظايف ليه', 'هتبدأ تقدملي امتى', 'القايمة بتيجي امتى', 'امتى هبدأ استلم شغل', 'القائمة بتيجي إمتي؟'];
    for (const connected of [false, true]) for (const question of questions) {
      const s = state('active'); s.unknownCount = 1;
      const f = fake({ connected }), order: string[] = [];
      f.services.replyToDaily = async () => { order.push('daily'); return null; };
      f.services.nextListTime = async atMs => { assert.equal(atMs, nowMs); order.push('schedule'); return nextAtMs; };
      const r = await run(s, ask(question), f);
      assert.equal(text(r), copy.jobsScheduleAr(nextAtMs, nowMs, connected), question);
      assert.deepEqual(order, ['daily', 'schedule']); assert.equal(r.state.stage, 'active');
      assert.equal(r.state.unknownCount, 0); assert.equal(r.handoff, null); noAi(f);
    }
    for (const mode of ['missing', 'failed', 'null'] as const) {
      const f = fake({ connected: true });
      if (mode !== 'missing') f.services.nextListTime = async () => {
        if (mode === 'failed') throw new Error('schedule unavailable');
        return null;
      };
      const r = await run(state('active'), ask(questions[0]), f);
      assert.equal(text(r), copy.jobsScheduleAr(null, nowMs, true), mode);
      assert(!text(r).includes('القايمة الجاية:')); assert.equal(r.state.unknownCount, 0); noAi(f);
    }
    // The same strict question in a voice transcript is conversation, never CV content or an unknown handoff.
    for (const stage of ['active', 'onboarding', 'cv_review'] as const) {
      const s = state(stage); s.onboarding = { step: 'current_employer', retries: 0, answers: {} };
      if (stage === 'cv_review') s.master!.status = 'editing';
      const f = fake({ connected: true, voice: { ok: true, text: questions[0] } });
      f.services.nextListTime = async () => nextAtMs;
      const input: FunnelInput = { kind: 'inbound', adLead: false, message: { id: 'schedule-voice', atMs: nowMs,
        kind: 'voice', text: '', file: { fileId: 'private-schedule-voice', mimeType: 'audio/ogg', bytes: 1000, durationBoundSec: 10 } } };
      const r = await run(s, input, f);
      assert.equal(text(r), copy.jobsScheduleAr(nextAtMs, nowMs, true)
        + (stage === 'active' ? '' : '\n' + (stage === 'cv_review' ? copy.MASTER_REVIEW : questionFor('current_employer'))));
      assert.equal(r.handoff, null); assert.deepEqual(r.state.master, s.master);
      assert.deepEqual({ ...r.state.onboarding, question: undefined }, { ...s.onboarding, question: undefined });
      if (stage === 'onboarding') assert.equal(r.state.onboarding?.question?.sentAtMs, nowMs); assert.equal(count(f, 'transcribe'), 1);
      for (const name of ['correctMaster', 'applyCorrection', 'extractCv', 'buildMaster'] as const) assert.equal(count(f, name), 0);
    }
    // A daily reply or an outage wins even if the text also parses as a schedule question.
    for (const outage of [false, true]) {
      const f = fake(); let scheduleCalls = 0;
      f.services.nextListTime = async () => { scheduleCalls++; return nextAtMs; };
      f.services.replyToDaily = async () => { if (outage) throw new Error('daily unavailable'); return 'رد القائمة المفتوحة'; };
      const r = await run(state('active'), ask('فين الوظايف'), f);
      assert.equal(text(r), outage ? copy.DAILY_REPLY_RETRY : 'رد القائمة المفتوحة');
      assert.equal(scheduleCalls, 0);
    }
    for (const answer of ['1 3', 'لا', 'كله']) {
      const f = fake(); let digestCalls = 0, scheduleCalls = 0;
      f.services.nextListTime = async () => { scheduleCalls++; return nextAtMs; };
      f.services.replyToDaily = async () => null;
      f.services.replyToDigest = async () => { digestCalls++; return { kind: 'closed' }; };
      const r = await run(state('active'), ask(answer), f);
      assert.equal(text(r), copy.DIGEST_CLOSED); assert.equal(digestCalls, 1); assert.equal(scheduleCalls, 0);
    }
    for (const current of ONBOARDING_STEPS) for (const question of questions) {
      const s = state('onboarding'); s.unknownCount = 1;
      s.onboarding = { step: current, retries: 1, answers: {} };
      const f = fake(); f.services.nextListTime = async () => nextAtMs;
      const r = await run(s, ask(question), f);
      assert.equal(text(r), copy.jobsScheduleAr(nextAtMs, nowMs, false) + '\n' + questionFor(current));
      assert.deepEqual({ ...r.state.onboarding, question: undefined }, { ...s.onboarding, question: undefined });
      assert.equal(r.state.onboarding?.question?.sentAtMs, nowMs); assert.equal(r.state.stage, 'onboarding');
      assert.equal(r.state.unknownCount, 0); assert.equal(r.handoff, null); noAi(f);
    }
    for (const status of ['awaiting', 'editing', 'failed'] as const) for (const question of questions) {
      const s = state('cv_review'); s.unknownCount = 1;
      s.master = { ...s.master!, status, pendingAdd: 'experience' };
      s.profile = structuredClone(extracted);
      const f = fake({ connected: true }); f.services.nextListTime = async () => nextAtMs;
      const r = await run(s, ask(question), f);
      assert.equal(text(r), copy.jobsScheduleAr(nextAtMs, nowMs, true) + '\n' + copy.MASTER_REVIEW);
      assert.equal(r.state.stage, 'cv_review'); assert.equal(r.state.unknownCount, 0); assert.equal(r.handoff, null);
      assert.equal(r.state.master?.version, s.master.version); assert.equal(r.state.master?.hash, s.master.hash);
      assert.deepEqual(r.state.master, s.master, 'including edit state and pending section');
      assert.deepEqual(r.state.profile, s.profile); assert.deepEqual(r.state.cvSource, s.cvSource);
      assert.deepEqual(r.state.cvParts, s.cvParts);
      assert.equal(count(f, 'correctMaster'), 0); assert.equal(count(f, 'buildMaster'), 0); noAi(f);
    }
    for (const stage of ['onboarding', 'cv_review'] as const) {
      const s = state(stage); s.onboarding = { step: 'current_employer', retries: 0, answers: {} };
      if (s.master) s.master.status = 'editing';
      const f = fake(); // Missing schedule service still cannot feed the question into intake/correction.
      const r = await run(s, ask(questions[0]), f);
      assert.equal(text(r), copy.jobsScheduleAr(null, nowMs, false) + '\n'
        + (stage === 'cv_review' ? copy.MASTER_REVIEW : questionFor('current_employer')));
      assert.deepEqual(r.state.master, s.master); assert.deepEqual({ ...r.state.onboarding, question: undefined }, { ...s.onboarding, question: undefined });
      if (stage === 'onboarding') assert.equal(r.state.onboarding?.question?.sentAtMs, nowMs);
      assert.equal(count(f, 'correctMaster'), 0); assert.equal(count(f, 'buildMaster'), 0); noAi(f);
    }
  }
  // Conversation-help migration is additive, and the fallback throttle survives reloads and recognised turns.
  {
    const s = state('active'); s.unknownCount = 1; s.paid = { activationId: 'paid', atMs: 1, by: 'staff' };
    const { activeHelpAtMs: _help, gmailConnectLinkAtMs: _link, payment: _payment, ...old } = s;
    const migrated = upgradeFunnelState(old as FunnelState);
    assert.equal(migrated.activeHelpAtMs, null); assert.equal(migrated.gmailConnectLinkAtMs, null); assert.equal(migrated.payment, null);
    assert.deepEqual(migrated.consent, s.consent); assert.deepEqual(migrated.paid, s.paid);
    const f = fake(); let r = await run(migrated, inbound('مش واضح'), f);
    assert.equal(text(r), copy.ACTIVE_HELP); const sentAt = r.state.activeHelpAtMs!;
    assert.ok(copy.ACTIVE_HELP.includes('لو عايز تعدّل الـ CV ابعت «عدّل الـ CV»'));
    assert.ok(copy.NEXT_STEPS.includes('لو عايز تعدّل الـ CV ابعت «عدّل الـ CV»'));
    for (let i = 0; i < 5; i++) {
      r = await run(structuredClone(r.state), inbound('مش واضح'), f);
      assert.equal(text(r), copy.ACTIVE_HELP); assert.equal(r.handoff, null);
    }
    r = await run(r.state, inbound('في حاجة تانية المفروض اعملها ولا دلوقتي ايه اللي هيحصل ؟'), f);
    assert.equal(text(r), copy.NEXT_STEPS + '\n' + copy.GMAIL_CONNECT_HINT);
    r = await run(r.state, inbound('مش واضح'), f); assert.equal(text(r), copy.ACTIVE_HELP);
    clock = sentAt + 6 * 60 * 60_000 - 1;
    r = await run(r.state, inbound('مش واضح'), f); assert.equal(text(r), copy.ACTIVE_HELP);
    const connected = await run(r.state, inbound('مساعدة'), fake({ connected: true }));
    assert.equal(text(connected), copy.NEXT_STEPS); noAi(f);
    for (const stage of ['stopped', 'active'] as const) {
      const barrier = state(stage); if (stage === 'active') barrier.owner = 'human';
      assert.equal(text(await run(barrier, inbound('مساعدة'), fake())), stage === 'stopped' ? copy.STOPPED_HINT : '');
    }
  }
  // Gmail link precedes the master review in the same turn and never becomes a numbered question.
  for (const connected of [false, true]) {
    const s = state('onboarding'); s.paid = { activationId: 'paid', atMs: 1, by: 'staff' };
    s.profile = structuredClone(extracted); s.profileConfirmedAtMs = 3;
    s.onboarding = { step: 'apply_consent', retries: 0, answers: {} };
    const f = fake({ gmail: true, connected }); f.services.masterApproved = async () => null;
    const r = await run(s, inbound('1'), f);
    assert.equal(r.state.stage, 'cv_review'); assert.equal(count(f, 'gmailCommand'), connected ? 0 : 1);
    assert.equal(r.replies[connected ? 0 : 1].kind, 'document');
    if (!connected) {
      assert.equal(r.replies[0].kind === 'text' && r.replies[0].text, gmailLinkAr('https://sanad.test/connect/signed-link'));
      assert.equal(r.state.gmailConnectLinkAtMs, clock);
      assert.equal((f.calls.find(c => c.name === 'gmailCommand')!.args[1] as { decision: string }).decision, 'granted');
    }
    const offered = { ...r.state, master: { ...r.state.master!, offered: { hash: 'approved-master', version: 1, sentAtMs: clock } } };
    f.services.masterApproved = async () => ({ hash: 'approved-master', version: 1 });
    const done = await run(offered, inbound('1'), f);
    assert.equal(done.state.stage, 'active'); assert.equal(text(done), copy.ONBOARDING_DONE);
    assert.equal(count(f, 'gmailCommand'), connected ? 0 : 1);
    for (const patch of [{ gmail: false }, { gmail: true }]) {
      const refused = fake(patch); const no = await run(s, inbound('2'), refused);
      assert.equal(count(refused, 'gmailCommand'), 0); assert.equal(no.state.applyConsent?.decision, 'refused');
    }
    const unavailable = fake({ gmail: false }); await run(s, inbound('1'), unavailable); assert.equal(count(unavailable, 'gmailCommand'), 0);
    const failed = fake({ gmail: true, gmailReply: 'الربط غير متاح' }); const fallback = await run(s, inbound('1'), failed);
    assert.equal(fallback.state.gmailConnectLinkAtMs, null); assert.ok(text(fallback).includes(copy.GMAIL_CONNECT_HINT));
  }
  // Campaign 2026-12-22: a question in the customer's own words at the offer is answered, not met with the menu again.
  {
    const offer = 'سعر الاشتراك\nطريقة الدفع'; const said = 'أيوه، أقل تجربة أسبوع بـ250 جنيه.';
    const at = (): FunnelState => { const s = state('paywall'); s.profile = structuredClone(extracted); s.preview = { status: 'shown', atMs: clock, vacancyIds: ['v1'] }; return s; };
    const ai = (kind: 'answer' | 'noted' | 'goodbye' | 'subscribe' | 'staff' | null) => {
      const f = fake({ paymentInstructions: offer });
      f.services.answerQuestion = async (...args) => { f.calls.push({ name: 'answerQuestion', args: structuredClone(args) }); return kind && { kind, text: kind === 'answer' ? said : '' }; };
      return f;
    };
    for (const question of ['انا اللي هدفع ال 250', 'لما اشتغل ان شاء الله', 'ممكن افهم اكتر', 'مش عاوزه بفلوس', 'المكان فين']) {
      const f = ai('answer'), r = await run(at(), inbound(question), f);
      assert.equal(text(r), said + '\n' + copy.START_PROMPT, question); assert.equal(r.handoff, null); assert.equal(r.state.awaiting, 'pitch');
      assert.equal(count(f, 'answerQuestion'), 1); assert.deepEqual((f.calls.find(c => c.name === 'answerQuestion')!.args[0] as { vacancyIds: string[] }).vacancyIds, ['v1']);
      const yes = await run(r.state, inbound('تمام'), f); assert.equal(text(yes), offer, 'a yes to the answer asks for the payment details');
    }
    // The owner's fixed words, prices and payment details never go through the model.
    for (const command of ['بكام', 'إزاي', 'اشترك', 'دفعت', 'لا شكرا']) { const f = ai('answer'); await run(at(), inbound(command), f); assert.equal(count(f, 'answerQuestion'), 0, command); }
    assert.equal(text(await run(at(), inbound('طب عايزة نبدأ بقى'), ai('subscribe'))), offer);
    assert.equal(text(await run(at(), inbound('معايا بكالوريوس تجارة'), ai('noted'))), copy.PAYWALL_NOTED + '\n' + copy.START_PROMPT);
    assert.equal(text(await run(at(), inbound('سيبك مني خلاص'), ai('goodbye'))), copy.ASK_REASON);
    assert.equal((await run(at(), inbound('الموظف اللي كلمني كان وحش'), ai('staff'))).handoff?.reason, 'unclassified');
    // A wording the guard dropped leaves its reason, never its text; a sent one leaves the version and the provider (DECISIONS #151).
    { const f = ai('answer'); f.services.answerQuestion = async () => ({ kind: 'rejected', text: '', reason: 'competitor', by: 'gemini-paid' });
      const dropped = await run(at(), inbound('أحسن موقع إيه'), f), trace = (r: typeof dropped) => r.events.filter(e => e.name.startsWith('ai_')).map(e => [e.name, e.meta]);
      assert.equal(text(dropped), copy.PAYWALL_MENU); assert.deepEqual(trace(dropped), [['ai_rejected', { reason: 'competitor', step: 'offer', v: SALES_ANSWER_PROMPT_VERSION, by: 'gemini-paid' }]]);
      // The guard dropped the answer to «no money»: the fixed line for it, not «write it another way» and the offer again (Dec 24, a real chat reworded).
      for (const paying of [false, true]) {
        const s = at(); if (paying) s.payment = { awaitingReceipt: true, screenshotAsked: false };
        const broke = await run(s, inbound('لا شكرا انا ظروفي وحشه جدا'), f); assert.equal(text(broke), copy.NO_MONEY); assert.equal(broke.handoff, null);
        assert.equal(text(await run(broke.state, inbound('شكرا'), f)), copy.PAYWALL_COURTESY, 'no receipt is asked for');
        assert.equal(text(await run(broke.state, inbound('تمام'), f)), copy.PAYWALL_NOTED);
      }
      f.services.answerQuestion = async () => ({ kind: 'answer', text: said, by: 'anthropic' });
      assert.deepEqual(trace(await run(at(), inbound('المكان فين'), f)), [['ai_answered', { kind: 'answer', step: 'offer', v: SALES_ANSWER_PROMPT_VERSION, by: 'anthropic' }]]); }
    // No model answer, no consent, a subscriber or a spent allowance: the fixed menu, then a person.
    let r = await run(at(), inbound('المكان فين'), ai(null)); assert.equal(text(r), copy.PAYWALL_MENU);
    r = await run(r.state, inbound('المكان فين'), ai(null)); assert.equal(r.handoff?.reason, 'unclassified');
    // Lines typed before our reply reached them are one misunderstanding (#175): a burst calls nobody, the next unclear message after they read us does.
    { const typed = (words: string, lastShownAtMs?: number): FunnelInput => { const input = inbound(words) as Extract<FunnelInput, { kind: 'inbound' }>; return { ...input, message: { ...input.message, ...(lastShownAtMs !== undefined ? { lastShownAtMs } : {}) } }; };
      const shownAt = ++clock; let burst = await run(at(), typed('المكان فين', shownAt), ai(null)); assert.equal(burst.state.unknownCount, 1);
      for (const line of ['يعني فين', 'اقصد العنوان']) { burst = await run(burst.state, typed(line, shownAt), ai(null)); assert.equal(burst.handoff, null, line); assert.equal(burst.state.unknownCount, 1); assert.equal(burst.replies.length, 1); }
      // The last of them, read when our reply was on its way to them.
      const late = typed('المكان فين') as Extract<FunnelInput, { kind: 'inbound' }>; late.message.lastShownAtMs = late.message.atMs + 5;
      burst = await run(burst.state, late, ai(null)); assert.equal(burst.handoff, null); const read = clock += 10;
      burst = await run(burst.state, typed('المكان فين', read), ai(null)); assert.equal(burst.handoff?.reason, 'unclassified'); }
    { const s = at(); s.consent = null; const f = ai('answer'); await run(s, inbound('المكان فين'), f); assert.equal(count(f, 'answerQuestion'), 0, 'never before the consent'); }
    { let s = at(); const f = ai('answer'); for (let i = 0; i < FUNNEL_LIMITS.maxAiAnswersPerDay + 1; i++) s = (await run(s, inbound('المكان فين'), f)).state;
      assert.equal(count(f, 'answerQuestion'), FUNNEL_LIMITS.maxAiAnswersPerDay); s.aiAnswers!.sinceMs = clock - 25 * 3_600_000;
      await run(s, inbound('المكان فين'), f); assert.equal(count(f, 'answerQuestion'), FUNNEL_LIMITS.maxAiAnswersPerDay + 1); }
    // A wording the guard refused is paid for like a sent one: once per message, and it uses the day's allowance.
    for (const question of ['المكان فين', 'مش عاوزه بفلوس', 'ليه الاشتراك بفلوس؟', 'مش فاهم', 'مين معايا', 'ممكن افهم اكتر']) {
      const f = ai(null), refused = await run(at(), inbound(question), f);
      assert.ok(count(f, 'answerQuestion') <= 1, question); assert.equal(refused.state.aiAnswers?.count ?? 0, count(f, 'answerQuestion'), question);
      assert.ok(text(refused) || refused.handoff, question);
    }
    { const s = at(); s.aiAnswers = { sinceMs: clock, count: FUNNEL_LIMITS.maxAiAnswersPerDay }; const f = ai(null); await run(s, inbound('المكان فين'), f); assert.equal(count(f, 'answerQuestion'), 0); }
    // Who subscribed before is told so to the model: the returning price, never the trial week.
    for (const returning of [false, true]) { const s = at(); if (returning) { s.paid = { activationId: 'old', atMs: 1, by: 'staff' }; s.expiredAtMs = s.expiryNoticeAtMs = clock; } const f = ai('answer');
      await run(s, inbound('المكان فين'), f); assert.equal((f.calls.find(c => c.name === 'answerQuestion')!.args[0] as { returning: boolean }).returning, returning); }
    for (const no of ['مش محتاج منكم شغل', 'لا شكرا مش عايز شغل']) assert.equal(grammar.routingIntent(no), null, no);
    for (const post of ['مطلوب موظفين مبيعات في القاهرة خبرة سنتين، لو عايز تقدم ابعت بياناتك على الإيميل jobs@example.com', 'شركة كبرى تعلن عن حاجتها إلى محاسبين، لو محتاج وظيفة ابعت سيرتك الذاتية على jobs@example.com']) assert.equal(grammar.seeksWork(post), false, post);
    for (const ask of ['مطلوب وظيفة محاسب، انا عندي خبرة 5 سنين وساكن في الجيزة', 'وظيفه لسيده ترغب في العمل بصحة جيدة']) assert.equal(grammar.seeksWork(ask), true, ask);
    assert.equal(grammar.routingIntent('مش لاقي شغل'), 'job'); assert.equal(grammar.routingIntent('بدور على عملاء جدد'), null);
    // «خدمة عملاء» glued to «على» is a field, not the word «عمل».
    assert.equal(grammar.routingIntent('بدور علىعملاء'), null);
    for (const ask of ['بدوّرعلى شغل', 'ببددوّر على شغل', '1ابحث عن شغل', 'ابحث عن شغل يكون مرتب كويس', 'انا رجل على الله بدور على فرصة عمل']) assert.equal(grammar.routingIntent(ask), 'job', ask);
    // «Are you a person?» gets a plain fixed answer at every step, never the model.
    for (const ask of ['انت ذكاء صطناعي واللي انسان', 'انت انسان ولا روبوت', 'انا بكلم حد حقيقي؟']) for (const s of [at(), state('new'), state('awaiting_cv')]) {
      const f = ai('answer'), said = await run(s, inbound(ask), f); assert.ok(text(said).includes(copy.BOT_ANSWER), ask); assert.equal(count(f, 'answerQuestion'), 0); assert.equal(said.handoff, null); }
    for (const other of ['موافق على التحليل بالذكاء الاصطناعي', 'بدور على شغل في الذكاء الاصطناعي', 'انت فين']) assert.ok(!grammar.asksIfBot(other), other);
    // While they are asked to describe their work, a question is answered and the request stays.
    { const s = state('awaiting_cv'); s.cvDraft = 'بدوّر على شغل. المجال: مبيعات'; const f = ai('answer'); r = await run(s, inbound('مش عارف اكتب ايه'), f);
      assert.equal(text(r), said + '\n\n' + copy.ASK_EXPERIENCE); assert.equal(r.state.stage, 'awaiting_cv'); assert.equal(r.state.unknownCount, 0); }
    console.log('✓ free-form questions at the offer get one real answer; prices, payment, consent and limits stay in code');
  }
  // The offer is a choice of two, the payment details follow it, and an answer remembers what was said (campaign 2026-12-23).
  {
    const methods = 'طريقة الدفع 👇\n1) كذا\n2) كذا';
    const at = (patch: Partial<FunnelState> = {}): FunnelState => { const s = state('paywall'); s.profile = structuredClone(extracted); s.awaiting = 'pitch'; s.preview = { status: 'shown', atMs: clock, vacancyIds: ['v1'] };
      s.offerQuestion = { atMs: clock, inboundId: 'offered', index: 1, sentAtMs: clock, version: 'choice' }; return Object.assign(s, patch); };
    type Answer = Awaited<ReturnType<NonNullable<FunnelServices['answerQuestion']>>>;
    const shop = (...answers: Answer[]) => {
      const f = fake({ paymentInstructions: methods }); f.services.offerTerms = async () => OFFER;
      f.services.answerQuestion = async (...args) => { f.calls.push({ name: 'answerQuestion', args: structuredClone(args) }); return answers.shift() ?? null; };
      return f;
    };
    const historyOf = (f: ReturnType<typeof fake>) => (f.calls.filter(c => c.name === 'answerQuestion').at(-1)!.args[0] as { history: unknown }).history;
    for (const [said, plan] of [['1', 'trial'], ['١', 'trial'], ['1️⃣', 'trial'], ['2', 'month'], ['٢', 'month'], ['أسبوع', 'trial'], ['عايز التجربة', 'trial'], ['الشهر', 'month'], ['هشترك شهر', 'month'], ['أبو 250', 'trial'], ['عايز اشترك أسبوع', 'trial'], ['2 شهر', 'month']] as const) {
      const f = shop(), r = await run(at(), inbound(said), f);
      assert.equal(text(r), copy.paymentHeadlineAr(OFFER, plan) + '\n\n' + methods, said); assert.equal(r.state.payment?.plan, plan, said);
      assert.equal(r.handoff, null); assert.equal(r.state.awaiting, null); assert.equal(count(f, 'answerQuestion'), 0);
    }
    {
      const r = await run(at(), inbound('اشترك'), shop());
      assert.equal(text(r), copy.paymentHeadlineAr(OFFER, null) + '\n\n' + methods); assert.equal(r.state.payment?.plan, undefined);
    }
    // A bare yes under two offers picks neither: one short question, never a second time.
    for (const said of ['تمام', 'اه', 'موافق']) {
      let r = await run(at(), inbound(said), shop());
      assert.equal(text(r), copy.choosePlanAr(OFFER), said); assert.equal(r.state.awaiting, 'pitch'); assert.equal(r.state.payment, null);
      assert.ok(text(await run(r.state, inbound('2'), shop())).startsWith(copy.paymentHeadlineAr(OFFER, 'month')));
      r = await run(r.state, inbound(said), shop()); assert.equal(text(r), copy.paymentHeadlineAr(OFFER, null) + '\n\n' + methods);
    }
    // Campaign 2026-12-23: «1» then «صح» to the card. The second was typed before the offer arrived and must not buy it.
    for (const said of ['صح', '1', '2', 'تمام', 'اه']) {
      const waiting = at({ offerQuestion: { atMs: clock, inboundId: 'offered', index: 1, version: 'choice' } }), f = shop(), r = await run(waiting, inbound(said), f);
      assert.deepEqual(r.replies, [], said); assert.equal(r.handoff, null); assert.equal(r.state.awaiting, 'pitch'); assert.equal(r.state.payment, null); assert.equal(count(f, 'answerQuestion'), 0);
    }
    { // A price question then is still answered, and an offer lost on the way does not silence the chat.
      const waiting = () => at({ offerQuestion: { atMs: clock, inboundId: 'offered', index: 1, version: 'choice' } });
      assert.equal(text(await run(waiting(), inbound('بكام'), shop())), copy.offerPriceAr(OFFER, true));
      // Once only: if the offer arrived and its proof is late, the second answer is asked about.
      const early = await run(waiting(), inbound('1'), shop()); assert.deepEqual(early.replies, []); assert.equal(text(await run(early.state, inbound('1'), shop())), copy.choosePlanAr(OFFER));
      const lost = waiting(); lost.offerQuestion!.atMs -= 200_000; assert.equal(text(await run(lost, inbound('تمام'), shop())), copy.choosePlanAr(OFFER));
      const again = await step(at(), inbound('بكام'), shop().services); assert.equal(again.state.offerQuestion?.sentAtMs, undefined);
      assert.ok(again.state.offerQuestion?.firstSentAtMs, 'the offer already on their screen keeps counting'); assert.equal((await run(again.state, inbound('1'), shop())).state.payment?.plan, 'trial');
      const delivered = questionDispatchPatch(waiting(), 'elsewhere', 0, clock + 5, 'ref', copy.pitchAr(OFFER))['state.offerQuestion']; assert.equal(delivered?.firstSentAtMs, clock + 5);
      for (const said of [copy.pitchAr(OFFER), copy.pitchAr(null), copy.howItWorksAr(OFFER), copy.offerPriceAr(OFFER, true), copy.choosePlanAr(OFFER), copy.START_PROMPT, copy.startPromptAr(OFFER)]) assert.ok(copy.isOfferQuestion(said), said);
      assert.ok(!copy.isOfferQuestion(copy.offerPriceAr(OFFER, false))); assert.ok(!copy.isOfferQuestion(copy.RECEIPT_PROMPT));
    }
    // A question, a refusal or both at once is not a choice.
    for (const said of ['الأسبوع بكام', 'أسبوع ولا شهر', 'مش عايز الشهر', 'الأسبوع فيه ايه؟', 'كل أسبوع أدفع', '3']) assert.equal(grammar.planChoice(said, { trial: 250, month: 900 }, true), null, said);
    assert.equal(grammar.planChoice('2', { trial: 250, month: null }, true), null); assert.equal(grammar.planChoice('1', { trial: 250, month: 900 }, false), null);

    // Codex review 4. The month is not for sale: the word picks nothing.
    assert.equal(grammar.planChoice('عايز الشهر', { trial: 250, month: null }, true), null);
    { // «2» swiped on the profile card is «عدّل», not the month; swiped on the offer it is the month.
      const seen = at({ offerQuestion: { atMs: clock, inboundId: 'offered', index: 1, sentAtMs: clock, messageRef: 'offer-ref', version: 'choice' } });
      const swiped = async (ref: string) => { const turn = inbound('2'); if (turn.kind === 'inbound') turn.message.quotedRef = ref; return run(structuredClone(seen), turn, shop()); };
      const card = await swiped('card-ref'); assert.equal(text(card), copy.choosePlanAr(OFFER)); assert.equal(card.state.payment, null);
      assert.equal((await swiped('offer-ref')).state.payment?.plan, 'month');
    }
    { // «اشترك» then «2» before the payment methods arrived: the offer is still the only numbered list they see.
      const asked = await step(at(), inbound('اشترك'), shop().services); assert.equal(asked.state.payment?.menu?.sentAtMs, undefined); assert.ok(asked.state.payment?.menu);
      const picked = await run(asked.state, inbound('2'), shop()); assert.equal(picked.state.payment?.plan, 'month');
      const old = at({ awaiting: null, payment: { awaitingReceipt: true, screenshotAsked: false } }); assert.equal(text(await run(old, inbound('2'), shop())), copy.METHOD_NOTED, 'a state from before the menu was tracked');
    }
    { // The sum they sent says which one, whatever they picked before.
      const chosen = (await run(at(), inbound('1'), shop())).state;
      for (const [said, plan] of [['حولت 900 جنيه', 'month'], ['حولت 250', 'trial'], ['حولت 500 جنيه', undefined], ['حولت', 'trial']] as const) assert.equal((await run(structuredClone(chosen), inbound(said), shop())).state.payment?.plan, plan, said);
      // A goodbye ends the wait for a receipt; a search of another field works even while it is awaited.
      let left = await run(chosen, inbound('هفكر'), shop()); assert.equal(text(left), copy.ASK_REASON); left = await run(left.state, inbound('لا شكرا'), shop()); assert.equal(text(left), copy.OFFER_GOODBYE);
      assert.equal(text(await run(left.state, inbound('شكرا'), shop())), copy.PAYWALL_COURTESY);
      const g = shop(); await run((await run(at(), inbound('1'), shop())).state, inbound('شغل مبيعات في طنطا'), g); assert.equal(count(g, 'suggestJobs'), 1);
    }

    // The payment methods are numbered too: «2» picks one, and is neither a no nor the month.
    let r = await run(at(), inbound('1'), shop());
    for (const said of ['2', '3', 'فودافون كاش', 'هحول انستا باي']) { const f = shop(), noted = await run(r.state, inbound(said), f); assert.equal(text(noted), copy.METHOD_NOTED, said); assert.equal(noted.state.payment?.plan, 'trial'); assert.equal(noted.handoff, null); }
    assert.equal(text(await run(r.state, inbound('تمام شكرا'), shop())), copy.RECEIPT_PROMPT, 'not a goodbye to somebody about to pay');
    r = await run(r.state, inbound('خليها شهر'), shop()); assert.equal(r.state.payment?.plan, 'month', 'they may change their mind');
    r = await run(r.state, inbound('ادفع ازاي'), shop()); assert.ok(text(r).startsWith(copy.paymentHeadlineAr(OFFER, 'month')), 'the choice is kept');
    const receipt = await run(r.state, inbound('', 'image', { fileId: 'receipt', mimeType: 'image/jpeg', bytes: 10 }), shop());
    assert.equal(receipt.handoff?.reason, 'payment'); assert.ok(receipt.handoff!.noteAr.includes('اختار: الشهر'), 'staff see which one was chosen');

    // An answer that asks its own question leaves room for the reply; the next answer knows the last one.
    let f = shop({ kind: 'answer', text: 'براحتك. إيه أكتر حاجة شاغلاك؟' }, { kind: 'answer', text: 'المكان في الجيزة.' });
    r = await run(at(), inbound('مش عارف والله 01012345678'), f); assert.equal(text(r), 'براحتك. إيه أكتر حاجة شاغلاك؟'); assert.equal(r.state.awaiting, null); assert.deepEqual(historyOf(f), []);
    r = await run(r.state, inbound('المكان فين'), f); assert.equal(text(r), 'المكان في الجيزة.\n' + copy.startPromptAr(OFFER)); assert.equal(r.state.awaiting, 'pitch');
    assert.deepEqual(historyOf(f), [{ q: 'مش عارف والله', a: 'براحتك. إيه أكتر حاجة شاغلاك؟' }], 'no contact is kept or sent');
    { const gone = await eraseAsked(r.state, f); assert.equal(gone.state.stage, 'erased'); assert.deepEqual(gone.state.salesTalk, []); }

    // No, then the reason, then an answer to that reason.
    f = shop({ kind: 'answer', text: 'مفهوم، أقل مدة أسبوع بـ250 جنيه.' });
    r = await run(at(), inbound('لا شكرا'), f); assert.equal(text(r), copy.ASK_REASON); assert.equal(count(f, 'answerQuestion'), 0);
    r = await run(r.state, inbound('السعر'), f); assert.equal(text(r), 'مفهوم، أقل مدة أسبوع بـ250 جنيه.\n' + copy.startPromptAr(OFFER), 'the price is their reason, not a question');
    assert.deepEqual(historyOf(f), [{ q: 'لا شكرا', a: copy.ASK_REASON }]);
    r = await run(r.state, inbound('لا شكرا'), f); assert.equal(text(r), copy.OFFER_GOODBYE);

    // «غالي» hears what the smallest offer buys once; the second time a person looks at the price. Discounts and refunds are never worded by the model.
    f = shop({ kind: 'answer', text: 'حقك. الأسبوع أقل مبلغ.' }, { kind: 'answer', text: 'لا يقال' });
    r = await run(at(), inbound('غالي'), f); assert.ok(text(r).startsWith('حقك.')); assert.equal(r.handoff, null);
    r = await run(r.state, inbound('غالي عليا'), f); assert.equal(text(r), copy.PRICE_OBJECTION); assert.equal(r.handoff?.reason, 'price'); assert.equal(count(f, 'answerQuestion'), 1);
    r = await run(at(), inbound('ممكن تنزلوا السعر شوية يعني'), shop({ kind: 'discount', text: '' })); assert.equal(text(r), copy.PRICE_OBJECTION); assert.equal(r.handoff?.reason, 'price');
    r = await run(at(), inbound('لو معجبنيش الفلوس بترجع'), shop({ kind: 'refund', text: '' })); assert.equal(text(r), copy.refundAnswerAr(OFFER)); assert.equal(r.handoff, null);
    assert.equal((await run(r.state, inbound('عايز أكلم موظف'), shop())).handoff?.reason, 'human_request', 'the words the refund answer gives work');
    // The answers send people to a free search of another field and city: those exact words run it, also as an answer to «إيه اللي موقّفك».
    for (const patch of [{}, { awaiting: 'reason' as const, reasonAsked: true }]) for (const said of ['شغل مبيعات في طنطا', 'خدمة عملاء في الدقي']) {
      const g = shop(), found = await run(at(patch), inbound(said), g); assert.equal(count(g, 'suggestJobs'), 1, said); assert.equal(count(g, 'answerQuestion'), 0);
      assert.ok(text(found).endsWith(copy.startPromptAr(OFFER))); assert.equal(found.handoff, null); assert.equal(found.state.awaiting, 'pitch');
    }
    // The same choice in the words people use for it; asking for something cheaper is not a choice.
    for (const [said, plan] of [['واحد', 'trial'], ['رقم واحد', 'trial'], ['الأولى', 'trial'], ['عايزة أجرب', 'trial'], ['اللي بـ250', 'trial'], ['الأرخص', 'trial'], ['التانية', 'month'], ['اتنين', 'month'], ['نمرة 2', 'month']] as const)
      assert.equal((await run(at(), inbound(said), shop())).state.payment?.plan, plan, said);
    for (const said of ['عايز ارخص', 'مفيش أرخص', 'أول مرة أسمع عنكم', 'واحد صاحبي قالي', 'اتنين صحابي عايزين', 'واحد']) assert.equal(grammar.planChoice(said, { trial: 250, month: 900 }, false), null, said);
    for (const said of ['يلا نبدأ', 'أيوه عايز', 'أبدأ', 'توكلنا على الله']) for (const patch of [{}, { awaiting: null }]) assert.equal(text(await run(at(patch), inbound(said), shop())), copy.choosePlanAr(OFFER), said);
    assert.ok(!grammar.startsNow('ابدا')); assert.ok(!grammar.startsNow('أبداً'), 'never');
    for (const said of ['أحول إزاي', 'رقم المحفظة كام', 'هدفع فين']) assert.equal(text(await run(at(), inbound(said), shop())), copy.paymentHeadlineAr(OFFER, null) + '\n\n' + methods, said);
    // A voice note at the offer is an answer like any other (it used to go to a person nobody was).
    for (const [said, expected] of [['تمام', copy.choosePlanAr(OFFER)], ['عايز أشترك أسبوع', copy.paymentHeadlineAr(OFFER, 'trial') + '\n\n' + methods], ['هو المكان فين بالظبط', 'في الجيزة.\n' + copy.startPromptAr(OFFER)]] as const) {
      const g = fake({ paymentInstructions: methods, voice: { ok: true, text: said } }); g.services.offerTerms = async () => OFFER; g.services.answerQuestion = async () => ({ kind: 'answer', text: 'في الجيزة.' });
      const heard = await run(at({ consent: state('awaiting_cv').consent }), inbound('', 'voice', file('voice')), g); assert.equal(text(heard), expected, said); assert.equal(heard.handoff, null);
    }
    for (const later of ['هقرر وهرجعلكم', 'شكراً معنديش تاني']) assert.equal(text(await run(at(), inbound(later), shop())), copy.ASK_REASON, later);
    assert.equal(text(await run(at(), inbound('طيب تمام'), shop())), copy.choosePlanAr(OFFER)); assert.equal(grammar.yesNo('مزافق'), 'yes');
    // How to start is not repeated under every answer, and never under one the model marks as a hard moment.
    {
      const g = shop({ kind: 'answer', text: 'أول رد.', invite: true }, { kind: 'answer', text: 'تاني رد.', invite: true }, { kind: 'answer', text: 'تالت رد.', invite: true }, { kind: 'answer', text: 'ربنا يعينك.', invite: false });
      let talk = await run(at(), inbound('المكان فين'), g); assert.equal(text(talk), 'أول رد.\n' + copy.startPromptAr(OFFER));
      talk = await run(talk.state, inbound('طيب والمواعيد'), g); assert.equal(text(talk), 'تاني رد.');
      assert.equal((await run(talk.state, inbound('2'), shop())).state.payment?.plan, 'month', 'the two choices are still on their screen');
      assert.equal(text(await run(talk.state, inbound('تمام'), shop())), '👌 ' + copy.startPromptAr(OFFER)); assert.equal(text(await run(talk.state, inbound('شكرا'), shop())), copy.ASK_REASON);
      talk = await run(talk.state, inbound('ومين بيقدم'), g); assert.equal(text(talk), 'تالت رد.\n' + copy.startPromptAr(OFFER));
      talk = await run(at(), inbound('ظروفي صعبة'), { ...g }); assert.equal(text(talk), 'ربنا يعينك.'); assert.equal(talk.handoff, null);
    }
    // The city they already gave, inside a complaint, is not a new search; a field alone is searched there. Nothing found sells nothing.
    {
      const away = shop({ kind: 'answer', text: 'أغلب الفرص في القاهرة والجيزة.', invite: false }), r2 = await run(at(), inbound('الوظايف دي بعيدة عن القاهرة'), away);
      assert.equal(count(away, 'suggestJobs'), 0); assert.equal(text(r2), 'أغلب الفرص في القاهرة والجيزة.');
      const none = shop(); none.services.suggestJobs = async query => { none.calls.push({ name: 'suggestJobs', args: [query] }); return []; };
      const empty = await run(at(), inbound('عايز سكرتارية'), none), asked = none.calls.find(c => c.name === 'suggestJobs')!.args[0] as { place: { governorate: string }; field: { track: string } };
      assert.equal(asked.field.track, 'hr_admin'); assert.equal(asked.place.governorate, 'cairo'); assert.ok(text(empty).endsWith(copy.SEARCH_ELSEWHERE)); assert.ok(!text(empty).includes('تحب تبدأ'));
      assert.equal(empty.state.salesTalk?.at(-1)?.q, 'عايز سكرتارية', 'the next answer knows what was searched');
    }
    // A fear of fraud at the offer gets its own answer; the fixed text stays for the rest of the funnel and for an outage.
    assert.equal(text(await run(at(), inbound('ده نصب؟'), shop({ kind: 'answer', text: 'حقك تتأكد.', invite: false }))), 'حقك تتأكد.'); assert.ok(text(await run(at(), inbound('ده نصب؟'), shop())).startsWith(copy.TRUST_ANSWER));
    assert.equal(text(await run(at(), inbound('عايز ابدا معاكم يعني اعمل ايه'), shop({ kind: 'subscribe', text: '' }))), copy.choosePlanAr(OFFER), 'the model heard a yes: which one is still theirs to say');
    assert.equal(text(await run(at(), inbound('كلام غريب خالص'), shop())), copy.paywallUnclearAr(OFFER));
    // Codex review 5.
    {
      const spoken = (said: string) => { const g = fake({ paymentInstructions: methods, voice: { ok: true, text: said } }); g.services.offerTerms = async () => OFFER; g.services.answerQuestion = async () => null; return g; };
      const consent = state('awaiting_cv').consent, voice = () => inbound('', 'voice', file('voice'));
      // A command in a voice note comes before the renewal notice; an answer typed or said before the offer arrived chooses nothing.
      const expired = await run(at({ consent, paid: { activationId: 'old', atMs: 3, by: 'staff' }, expiredAtMs: clock, expiryNoticeAtMs: null }), voice(), spoken('امسح بياناتي')); assert.equal(expired.state.stage, 'erased');
      const early = await run(at({ consent, offerQuestion: { atMs: clock, inboundId: 'offered', index: 1, version: 'choice' } }), voice(), spoken('صح')); assert.deepEqual(early.replies, []); assert.equal(early.state.payment, null);
      // The lower of the two numbered lists on their screen owns «2».
      const paying = (await run(at(), inbound('1'), shop())).state, greeted = await run(paying, inbound('السلام عليكم'), shop());
      assert.ok(text(greeted).endsWith(copy.RECEIPT_PROMPT)); assert.equal(text(await run(greeted.state, inbound('2'), shop())), copy.METHOD_NOTED);
      const onItsWay = await step(paying, inbound('بكام'), shop().services); assert.equal(onItsWay.state.offerQuestion?.sentAtMs, undefined);
      const before = await run(onItsWay.state, inbound('2'), shop()); assert.equal(text(before), copy.METHOD_NOTED); assert.equal(before.state.payment?.plan, 'trial');
      const priced = await run(paying, inbound('بكام'), shop()); assert.equal((await run(priced.state, inbound('2'), shop())).state.payment?.plan, 'month');
      assert.equal(text(await run(paying, inbound('كلام غريب خالص'), shop())), copy.WRITE_AGAIN + copy.RECEIPT_PROMPT);
      // The sum in the last message or under the receipt is what the staff read.
      const claimed = await run(paying, inbound('حولت'), shop()), corrected = await run(claimed.state, inbound('حولت 900 جنيه'), shop());
      assert.equal(corrected.handoff?.reason, 'payment'); assert.ok(corrected.handoff!.noteAr.includes('اختار: الشهر'));
      for (const [caption, note] of [['900 جنيه', 'اختار: الشهر'], ['تم', 'اختار: أسبوع التجربة']] as const) {
        const paid = await run(paying, inbound(caption, 'image', { fileId: 'receipt', mimeType: 'image/jpeg', bytes: 10 }), shop()); assert.ok(paid.handoff!.noteAr.includes(note), caption);
      }
      assert.ok(!(await run(paying, inbound('500 جنيه', 'image', { fileId: 'receipt', mimeType: 'image/jpeg', bytes: 10 }), shop())).handoff!.noteAr.includes('اختار'));
      // A no while the methods are out ends the wait, and thanks after it is no reason to ask for a receipt.
      const left = await run(paying, inbound('هفكر'), shop()); assert.equal(text(left), copy.ASK_REASON);
      const bye = await run(left.state, inbound('شكرا'), shop()); assert.equal(text(bye), copy.PAYWALL_COURTESY); assert.equal(bye.state.payment?.awaitingReceipt, false);
      { // Codex review 6. Two copies of the methods queued back to back: the first one delivered already owns «2».
        const one = await step(at(), inbound('1'), shop().services), two = await step(one.state, inbound('أحول فين'), shop().services); assert.equal(two.state.payment?.menu?.sentAtMs, undefined);
        const sent = (one.replies[0] as { text: string }).text, proof = questionDispatchPatch(two.state, 'elsewhere', 0, clock + 5, 'ref', sent)['state.payment.menu']; assert.equal(proof?.firstSentAtMs, clock + 5);
        clock += 10_000; const picked = await run({ ...two.state, payment: { ...two.state.payment!, menu: proof } }, inbound('2'), shop()); assert.equal(text(picked), copy.METHOD_NOTED); assert.equal(picked.state.payment?.plan, 'trial');
        assert.ok(!JSON.stringify(two.state).includes('طريقة الدفع'), 'the wallets are not copied into the state');
      }
      for (const [said, sum] of [['حوّلت 900 جنيه، رقم العملية 1234', 900], ['حوّلت 900.00 جنيه', 900], ['حولت ٢٥٠ج', 250], ['تم التحويل 250 رقم العملية: 55512', 250], ['حولت 250 و 900', null], ['رقم العملية 1234', null], ['حولت 900', 900], ['paid 900 ref: 123456', 900]] as const) assert.equal(grammar.claimedAmount(said), sum, said);
      { const g = shop(); await run(at({ profileConfirmedAtMs: clock }), inbound('عايز خدمة عملاء ألماني في القاهرة'), g); assert.deepEqual((g.calls.find(c => c.name === 'suggestJobs')!.args[0] as { languages?: string[] }).languages, ['lang_german']); }
      { // Codex review 7. «1», then the transfer with its reference, then a receipt without words: the staff read the sum that was paid.
        const claimed = await run(paying, inbound('حوّلت 900 جنيه، رقم العملية 1234'), shop()); assert.equal(text(claimed), copy.PAYMENT_SCREENSHOT); assert.equal(claimed.state.payment?.plan, 'month');
        const receipt = await run(claimed.state, inbound('', 'image', { fileId: 'receipt', mimeType: 'image/jpeg', bytes: 10 }), shop()); assert.ok(receipt.handoff!.noteAr.includes('الشهر'), receipt.handoff!.noteAr);
        // An older pitch without the choice, delivered late, is no proof that they saw the choice; and «2» under it picks no month.
        const pending = at({ offerQuestion: { atMs: clock, inboundId: 'offered', index: 1, version: 'choice' } });
        assert.equal(questionDispatchPatch(pending, 'elsewhere', 0, clock + 5, 'ref', copy.PITCH)['state.offerQuestion'], undefined);
        assert.ok(questionDispatchPatch(pending, 'elsewhere', 0, clock + 5, 'ref', copy.choosePlanAr(OFFER))['state.offerQuestion']);
        const old = await run(at({ offerQuestion: { atMs: clock, inboundId: 'offered', index: 1, sentAtMs: clock, version: 'word' } }), inbound('2'), shop()); assert.equal(old.state.payment, null);
        for (const said of [copy.pitchAr(OFFER), copy.howItWorksAr(OFFER), copy.offerPriceAr(OFFER, true), copy.choosePlanAr(OFFER), copy.startPromptAr(OFFER)]) assert.equal(copy.offerVersion(said), 'choice', said);
        for (const said of [copy.PITCH, copy.pitchAr({ ...OFFER, month: null }), copy.START_PROMPT]) assert.equal(copy.offerVersion(said), 'word', said);
      }

      // Complaints and fears that name a field or a city are not searches.
      for (const said of ['وظايف المبيعات دي بعيدة عن القاهرة', 'الوظايف دي مش مناسبة ليا', 'شغل مبيعات في القاهرة ده نصب؟']) { const g = shop(); await run(at(), inbound(said), g); assert.equal(count(g, 'suggestJobs'), 0, said); }
      for (const said of ['عايز شغل مبيعات مش بعيد عن القاهرة', 'شوفلي مبيعات في طنطا']) { const g = shop(); await run(at({ profileConfirmedAtMs: clock }), inbound(said), g); assert.equal(count(g, 'suggestJobs'), 1, said);
        assert.equal((g.calls.find(c => c.name === 'suggestJobs')!.args[1] as { years: number }).years, extracted.years, 'the search knows who asks'); }
    }
    // The words of a command inside another sentence are not the command.
    for (const said of ['السعر عالي ليه كده', 'اشترك ايه؟', 'عايز اشترك بس خايف']) { const asked = shop({ kind: 'answer', text: 'حقك تسأل، ده اللي هتستلمه.' }); assert.ok(text(await run(at(), inbound(said), asked)).startsWith('حقك تسأل'), said); assert.equal(count(asked, 'answerQuestion'), 1); }
    for (const said of ['بكام الاشتراك', 'السعر كام لو سمحت', 'طب بكام']) { const asked = shop({ kind: 'answer', text: 'لا يقال' }); assert.equal(text(await run(at(), inbound(said), asked)), copy.offerPriceAr(OFFER, true), said); }
    { const asked = shop(null); assert.equal(text(await run(at(), inbound('السعر عالي ليه كده'), asked)), copy.offerPriceAr(OFFER, true), 'without a model answer the fixed one stands'); }
    // After the payment details an answer points at the receipt, not back at the choice.
    r = await run(at({ awaiting: null, payment: { awaitingReceipt: true, screenshotAsked: false, plan: 'trial' } }), inbound('هو لازم ابعت صورة'), shop({ kind: 'answer', text: 'آه عشان الفريق يفعّل.' }));
    assert.equal(text(r), 'آه عشان الفريق يفعّل.\n' + copy.RECEIPT_PROMPT); assert.equal(r.state.awaiting, null);
    console.log('✓ two options, one payment message for the choice, one question about a no, and answers that remember');
  }
  // Campaign 2026-12-23: «I paid», files, privacy and guarantees at the offer.
  {
    const methods = 'طريقة الدفع 👇\n1) كذا\n2) كذا';
    const at = (patch: Partial<FunnelState> = {}): FunnelState => Object.assign(state('paywall'), { profile: structuredClone(extracted), awaiting: 'pitch', preview: { status: 'shown', atMs: clock, vacancyIds: ['v1'] },
      offerQuestion: { atMs: clock, inboundId: 'offered', index: 1, sentAtMs: clock, version: 'choice' } }, patch);
    const sent = (screenshotAsked = false): FunnelState => at({ awaiting: null, payment: { awaitingReceipt: true, screenshotAsked, plan: 'trial' } });
    const shop = (answer: Awaited<ReturnType<NonNullable<FunnelServices['answerQuestion']>>> = null, config: Config = {}) => {
      const f = fake({ paymentInstructions: methods, ...config }); f.services.offerTerms = async () => OFFER;
      f.services.answerQuestion = async (...args) => { f.calls.push({ name: 'answerQuestion', args: structuredClone(args) }); return answer; };
      return f;
    };
    // «وصلني ✅» after the payment details reads as «the money arrived», and staff must see that it is about money.
    const noted = await run(sent(), inbound('اسمي على المحفظة مختلف'), shop({ kind: 'noted', text: '' }));
    assert.equal(text(noted), copy.RECEIPT_PROMPT); assert.equal(noted.handoff, null);
    assert.equal((await run(sent(), inbound('الموظف كلمني وحش'), shop({ kind: 'staff', text: '' }))).handoff?.reason, 'payment');
    assert.equal((await run(at(), inbound('الموظف كلمني وحش'), shop({ kind: 'staff', text: '' }))).handoff?.reason, 'unclassified');
    // Paid already: the screenshot once, then a person. Never the payment details again, never «it arrived».
    for (const said of ['حولت والله', 'حولت من محل', 'انا دفعت امبارح ومحدش فعل الاشتراك', 'تم', 'بعت', 'تم التحويل', 'تم الدفع يا باشا', 'بعتلك الايصال', 'حولت خلاص هتفعلوا امتى؟', 'بعت دلوقتي الفلوس على فودافون كاش ومستني التفعيل', 'لو سمحت انا حولت من ساعة', 'محول من امبارح', 'محدش رد', 'محدش بيرد', 'هو حضرتك محدش رد ليه',
      'السلام عليكم انا حولت المبلغ امبارح بالليل من محل جنب البيت ومحدش رد عليا ولا حد فعل الاشتراك لحد دلوقتي']) {
      const f = shop({ kind: 'noted', text: '' }); let r = await run(sent(), inbound(said), f);
      assert.equal(text(r), copy.PAYMENT_SCREENSHOT, said); assert.equal(r.handoff, null, said); assert.equal(r.state.payment?.screenshotAsked, true); assert.equal(r.state.payment?.plan, 'trial', said);
      r = await run(r.state, inbound(said), f);
      assert.equal(r.handoff?.reason, 'payment', said); assert.ok(!text(r).includes(methods), said); assert.equal(count(f, 'answerQuestion'), 0, said);
    }
    for (const said of ['مفيش ايصال', 'معنديش صورة للتحويل', 'الايصال ضاع مني', 'المحل ماداني ايصال ومش معايا ايصال']) {
      const r = await run(sent(), inbound(said), shop()); assert.equal(r.handoff?.reason, 'payment', said); assert.ok(!text(r).includes(methods), said);
    }
    { // The sum they name still tells the staff which plan it was; the time of day is no sum.
      const month = await run(sent(), inbound('حولت 900 جنيه من محل'), shop()); assert.equal(month.state.payment?.plan, 'month');
      assert.equal((await run(sent(), inbound('حولت من 10 دقايق من محل'), shop())).state.payment?.plan, 'trial');
      const voice = await run(sent(), inbound('', 'voice', file('voice')), shop(null, { voice: { ok: true, text: 'انا حولت من محل امبارح' } })); assert.equal(text(voice), copy.PAYMENT_SCREENSHOT);
    }
    // Not yet, how, and soon are no claims.
    for (const said of ['لسه محولتش', 'هحول بكرة', 'هدفع بالليل ان شاء الله', 'مش عارف احول', 'لو حولت دلوقتي هتبدأوا امتى', 'بعت الـCV لشركات كتير', 'حولت من كلية تجارة لحقوق', 'ينفع على دفعتين']) {
      const r = await run(sent(), inbound(said), shop({ kind: 'answer', text: 'ده رد على سؤالك.' })); assert.notEqual(text(r), copy.PAYMENT_SCREENSHOT, said); assert.equal(r.state.payment?.screenshotAsked, false, said); assert.equal(r.handoff, null, said);
    }
    for (const said of ['احول ازاي', 'ازاي ادفع']) assert.ok(text(await run(sent(), inbound(said), shop())).includes(methods), said);

    // «محدش رد» before any payment is about us: sorry, and their own next step.
    for (const said of ['محدش رد', 'محدش بيرد', 'محدش رد عليا', 'هو حضرتك محدش رد ليه']) {
      const offered = await run(at(), inbound(said), shop());
      assert.equal(text(offered), copy.NOBODY_ANSWERED + '\n' + copy.paywallMenuAr(OFFER), said); assert.equal(offered.handoff, null); assert.equal(offered.state.payment, null);
      for (const [from, next] of [['consent', copy.CONSENT_REASK], ['awaiting_cv', copy.ASK_CV], ['card', copy.CARD_REASK], ['job_search', copy.ASK_JOB_SEARCH]] as const) {
        const r = await run(state(from), inbound(said), shop()); assert.ok(text(r).startsWith(copy.NOBODY_ANSWERED), `${from}: ${said}`); assert.ok(text(r).endsWith(next), `${from}: ${said}`);
        assert.equal(r.handoff, null); assert.equal(r.state.stage, from);
      }
      assert.equal((await run(state('active'), inbound(said), shop())).handoff?.reason, 'payment', 'a subscriber keeps the human route');
    }
    { const search = await run(state('job_search'), inbound('قدمت في شركات كتير ومحدش رد'), shop()); assert.ok(!text(search).includes(copy.NOBODY_ANSWERED)); assert.equal(search.handoff, null); }
    assert.ok(text(await run(at(), inbound('محدش رد عليا بكام الاشتراك'), shop())).includes('250'), 'their question comes first');

    // A file nobody asked for is neither a payment nor a new CV.
    for (const [caption, kind] of [['', 'image'], ['cv mohamed.pdf', 'pdf'], ['ايه رايك في الوظيفه دي', 'image'], ['السلام عليكم', 'image'], ['السيرة الذاتية بتاعتي', 'pdf']] as const) {
      const upload = file(kind), f = shop(); let r = await run(at(), inbound(caption, kind, upload), f);
      assert.equal(text(r), copy.OFFER_FILE_ASK + '\n' + copy.startPromptAr(OFFER), caption); assert.equal(r.handoff, null); assert.equal(r.state.owner, 'sanad'); assert.equal(r.state.stage, 'paywall');
      assert.deepEqual(r.purgeFileIds, [upload.fileId]); assert.equal(r.state.payment, null); noAi(f);
      for (const said of ['ده الايصال', 'صوره التحويل', 'ايصال', 'ايوه ده ايصال التحويل', 'تحويل']) {
        const again = await run(r.state, inbound(said), f); assert.equal(text(again), copy.RECEIPT_AGAIN, said); assert.equal(again.handoff, null);
        const receipt = await run(again.state, inbound('', 'image', file('image')), f); assert.equal(receipt.handoff?.reason, 'payment'); assert.equal(text(receipt), copy.PAYMENT_RECEIVED);
      }
      for (const said of ['cv', 'ده السي في بتاعي', 'دي وظيفه', 'اعلان وظيفة']) {
        const later = await run(r.state, inbound(said), f); assert.equal(text(later), copy.OFFER_FILE_LATER + '\n' + copy.startPromptAr(OFFER), said); assert.equal(later.handoff, null); noAi(f);
      }
      r = await run(r.state, inbound('1'), f); assert.equal(r.state.payment?.plan, 'trial', 'the choice under it still works');
    }
    for (const caption of ['حولت', 'ده ايصال التحويل', 'حولت من محل', '250 جنيه']) {
      const r = await run(at(), inbound(caption, 'image', file('image')), shop()); assert.equal(r.handoff?.reason, 'payment', caption); assert.equal(text(r), copy.PAYMENT_RECEIVED, caption);
    }

    // Privacy is a fixed text wherever it is asked, and «nobody may analyse it» is a no.
    for (const said of ['بياناتي بتروح فين ومين بيشوفها', 'مين هيشوف بياناتي', 'هتعملوا ايه ببياناتي', 'يعني ايه سيرفرات خارجيه', 'هي بياناتي في امان؟', 'انتو بتحللوا ايه بالظبط']) {
      const f = shop({ kind: 'answer', text: 'بياناتك مش بتتشارك مع حد.' }), offered = await run(at(), inbound(said), f);
      assert.equal(text(offered), copy.PRIVACY_DETAILS_JOBS_ONLY + '\n\n' + copy.paywallMenuAr(OFFER), said); assert.equal(count(f, 'answerQuestion'), 0, said);
      const asked = await run({ ...state('consent'), consent: null }, inbound(said), shop()); assert.equal(text(asked), copy.CONSENT_DETAILS, said); assert.equal(asked.state.stage, 'consent'); assert.equal(asked.consents.length, 0);
    }
    for (const said of ['مش عايز حد يحلل بياناتي', 'لا مش عايز حد يشوف بياناتي', 'مش موافق تحللوا بياناتي']) {
      const no = await run({ ...state('consent'), consent: null }, inbound(said), shop());
      assert.equal(no.state.stage, 'refused', said); assert.equal(no.consents[0]?.decision, 'refused'); assert.equal(no.state.consent, null); assert.equal(text(no), copy.CONSENT_REFUSED);
      const listed = { ...state('job_search'), consent: null, processingNotice: { atMs: 1, inboundId: 'fixture', sentAtMs: 1, version: 'consent-v5' }, jobSearch: { field: { track: 'accounting' as const, roleId: null }, place: { governorate: 'cairo' as const, metro: null }, offeredFor: 'accounting' as const } } as FunnelState;
      const search = await run(listed, inbound(said), shop()); assert.equal(text(search), copy.SEARCH_CONSENT_REFUSED, said); assert.equal(search.consents[0]?.decision, 'refused'); assert.equal(search.state.consent, null);
    }

    // No guarantee of being hired, said by the code.
    for (const said of ['بتضمنولي شغل؟', 'في ضمان للتعيين؟', 'لو اشتركت هتضمنولي وظيفه', 'ايه الضمان اني هشتغل']) {
      const f = shop({ kind: 'answer', text: 'لا يقال' }), r = await run(at(), inbound(said), f);
      assert.equal(text(r), copy.hiringAnswerAr(OFFER) + '\n' + copy.startPromptAr(OFFER), said); assert.equal(count(f, 'answerQuestion'), 0); assert.equal(r.handoff, null);
      assert.equal(text(await run(sent(), inbound(said), shop())), copy.hiringAnswerAr(OFFER) + '\n' + copy.RECEIPT_PROMPT, said);
    }
    assert.ok(copy.hiringAnswerAr(OFFER).includes('أقل من 7 وظايف')); assert.ok(!copy.hiringAnswerAr(null).includes('7'));

    // After a receipt the staff hold the chat: «كمّل» starts the messages again and leaves the chat with them.
    {
      const receipt = await run(sent(), inbound('', 'image', file('image')), shop()); assert.equal(receipt.state.owner, 'human');
      const stopped = await run(receipt.state, inbound('وقف'), shop()); assert.equal(text(stopped), copy.STOPPED); assert.equal(stopped.state.stage, 'stopped');
      for (const said of ['كمّل', 'رجعولي الرسايل', 'لا انا اتلغبطت']) {
        const back = await run(stopped.state, inbound(said), shop());
        assert.equal(text(back), copy.BACK_WITH_STAFF, said); assert.equal(back.state.owner, 'human'); assert.equal(back.state.handoff?.reason, 'payment'); assert.equal(back.handoff, null);
        assert.equal(back.state.stage, 'paywall'); assert.equal(back.state.stoppedAtMs, null); assert.ok(back.events.some(e => e.name === 'stop_lifted'));
        assert.equal((await run(back.state, inbound('كمّل'), shop())).replies.length, 0, 'once');
        assert.equal(text(await run(back.state, inbound('وقف'), shop())), copy.STOPPED, 'STOP works again');
      }
      for (const said of ['شكرا', 'فين الاشتراك', 'عايز اشترك', 'موافق', '1', 'متبعتوش تاني', 'مش عايز اكمل', 'وقف', 'ليه لسه بتبعتوا']) {
        const quiet = await run(stopped.state, inbound(said), shop()); assert.equal(quiet.state.stage, 'stopped', said); assert.equal(quiet.replies.length, 0, said); assert.notEqual(quiet.state.stoppedAtMs, null);
      }
      const late = inbound('كمّل'); if (late.kind === 'inbound') late.message.atMs = stopped.state.stoppedAtMs!;
      const stale = await step(stopped.state, late, shop().services); assert.equal(stale.state.stage, 'stopped'); assert.equal(stale.replies.length, 0);
      const erased = await run(stopped.state, inbound('امسح بياناتي'), shop()); assert.equal(erased.state.stage, 'erased'); assert.equal(text(await run(erased.state, inbound('كمّل'), shop())), '', 'nothing to lift after an erasure');
      // Handed over while already stopped: the staff can give the chat back to a live step.
      const person = await run((await run(at(), inbound('وقف'), shop())).state, inbound('عايز اكلم حد'), shop()); assert.equal(person.state.stage, 'stopped');
      const lifted = await run(person.state, inbound('كمّل'), shop()); assert.equal(text(lifted), copy.BACK_WITH_STAFF); assert.equal(lifted.state.handoff?.resumeStage, 'paywall');
    }
    console.log('✓ paid claims, unasked files, privacy, guarantees and «كمّل» beside the staff');
  }
  // Configured payment stays with Sanad until a receipt/second payment claim; legacy handoffs remain intact.
  {
    const offer = 'سعر الاشتراك في سند:\n• سند محاسبين: 500 جنيه لمدة 30 يوم\n\nحوّل على وسيلة الدفع المحددة\n\nبعد ما تحوّل ابعت صورة التحويل هنا';
    const s = state('paywall'); s.profile = structuredClone(extracted); s.awaiting = 'pitch';
    for (const command of ['اشترك', 'اه', '1', 'تمام', 'ازاي ادفع']) {
      const f = fake({ paymentInstructions: offer }); const r = await run(s, inbound(command), f);
      assert.equal(text(r), offer); assert.equal(r.state.owner, 'sanad'); assert.equal(r.state.stage, 'paywall');
      assert.equal(r.handoff, null); assert.equal(r.state.awaiting, null); assert.equal(r.state.payment?.awaitingReceipt, true); noAi(f);
      const ack = await run(r.state, inbound('تمام'), f);
      assert.equal(text(ack), copy.RECEIPT_PROMPT); assert.equal(ack.handoff, null);
      assert.equal(ack.state.payment?.awaitingReceipt, true);
      assert.equal(count(f, 'paymentInstructionsAr'), 1, 'receipt request is not another pitch');
    }
    const f = fake({ paymentInstructions: offer }); let r = await run(s, inbound('دفعت'), f);
    assert.equal(text(r), copy.PAYMENT_SCREENSHOT); assert.equal(r.state.payment?.screenshotAsked, true);
    r = await run(r.state, inbound('اشترك'), f); assert.equal(r.state.payment?.screenshotAsked, true);
    r = await run(structuredClone(r.state), inbound('حوّلت'), f); assert.equal(r.handoff?.reason, 'payment'); assert.equal(r.handoff?.priority, 'high');
    assert.equal((await run(r.state, inbound('دفعت'), f)).replies.length, 0);
    // A receipt is one we asked for (or one whose caption says so): the payment details went out first.
    const waiting: FunnelState = { ...s, awaiting: null, payment: { awaitingReceipt: true, screenshotAsked: false } };
    for (const kind of ['image', 'pdf'] as const) {
      const f = fake({ paymentInstructions: offer }); const upload = file(kind, { pages: null });
      const receipt = await run(waiting, inbound('', kind, upload), f);
      assert.equal(receipt.handoff?.reason, 'payment'); assert.equal(receipt.handoff?.priority, 'high');
      assert.equal(text(receipt), copy.PAYMENT_RECEIVED); assert.deepEqual(receipt.purgeFileIds, []); noAi(f);
      const captionStop = await run(s, inbound('وقف', kind, upload), f); assert.equal(captionStop.state.stage, 'stopped'); assert.equal(captionStop.handoff, null);
    }
    // Audit #15 (Dec 21): a greeting caption does not swallow the screenshot; a failed download never gets «استلمنا».
    for (const caption of ['السلام عليكم', 'صباح الخير']) {
      const f = fake({ paymentInstructions: offer }); const greeted = await run(waiting, inbound(caption, 'image', file('image')), f);
      assert.equal(greeted.handoff?.reason, 'payment'); assert.equal(text(greeted), copy.PAYMENT_RECEIVED);
    }
    {
      const missing = await run(waiting, inbound('', 'image', null), fake({ paymentInstructions: offer }));
      assert.equal(missing.handoff?.reason, 'payment'); assert.equal(text(missing), copy.PAYMENT_MEDIA_MISSING);
    }
    assert.equal((await run(s, inbound('', 'file'), fake({ paymentInstructions: offer }))).handoff?.reason, 'paywall_media');
    for (const command of ['اشترك', 'ازاي ادفع', 'دفعت']) assert.ok((await run(s, inbound(command), fake())).handoff);
    const longCv = 'محاسب خبرة في الإدارة المالية ودفعت رسوم الدراسة وبشتغل على Excel. '.repeat(6);
    const long = await run(s, inbound(longCv), fake({ paymentInstructions: offer })); assert.equal(long.handoff, null); assert.equal(long.state.payment, null);
    const activated = await run({ ...s, payment: { awaitingReceipt: true, screenshotAsked: true } }, { kind: 'activated', activationId: 'manual', by: 'staff', atMs: ++clock }, f);
    assert.equal(activated.state.payment, null); assert.equal(activated.state.stage, 'onboarding');
  }
  // Payment instructions never move an entitled subscriber out of their current stage.
  for (const stage of ['active', 'onboarding', 'card', 'editing', 'cv_review', 'awaiting_cv', 'collecting', 'paywall', 'consent'] as const) {
    for (const [command, reason] of [['دفعت', 'payment'], ['ازاي ادفع', 'payment'], ['ازاي ادفع التجديد', 'payment'], ['اشترك', 'subscribe']] as const) {
      const s = state(stage); s.profile = structuredClone(extracted);
      s.paid = { activationId: 'entitled', atMs: 1, by: 'staff' };
      s.onboarding = { step: 'salary', retries: 0, answers: {} };
      const f = fake({ paymentInstructions: 'تعليمات دفع مفعّلة' });
      const r = await run(s, inbound(command), f);
      assert.equal(r.handoff?.reason, reason, `${stage}: ${command}`);
      assert.equal(r.state.stage, stage === 'paywall' ? 'onboarding' : stage); assert.equal(r.state.owner, 'human');
      assert.equal(r.state.payment, null); assert.equal(count(f, 'paymentInstructionsAr'), 0);
      assert.equal(text(r), copy.handoffLineAr(reason, true)); noAi(f);
    }
  }
  for (const stage of ['onboarding', 'card', 'cv_review'] as const) {
    const s = state(stage); s.profile = structuredClone(extracted);
    const f = fake({ paymentInstructions: 'تعليمات دفع مفعّلة' });
    let r = await run(s, inbound('اشترك'), f);
    // Before the offer the step that comes first is named; a person takes it only when they ask again.
    if (stage === 'card') { assert.equal(text(r), copy.SUBSCRIBE_FIRST + '\n\n' + copy.CARD_REASK); assert.equal(r.handoff, null); r = await run(r.state, inbound('عايز اشترك'), f); }
    assert.equal(r.handoff?.reason, 'subscribe'); assert.equal(r.state.stage, stage);
    assert.equal(r.state.payment, null); assert.equal(count(f, 'paymentInstructionsAr'), 0);
  }
  for (const entitled of [false, true]) {
    const s = state('paywall'); s.profile = structuredClone(extracted);
    s.paid = { activationId: 'paid', atMs: 1, by: 'staff' };
    if (!entitled) s.expiredAtMs = 2;
    const f = fake({ paymentInstructions: 'تعليمات دفع مفعّلة' });
    const claimed = await run(s, inbound('دفعت'), f);
    assert.equal(claimed.state.stage, entitled ? 'card' : 'paywall');
    assert.equal(claimed.handoff?.reason ?? null, entitled ? 'payment' : null);
    assert.equal(text(claimed), entitled ? copy.handoffLineAr('payment', true) : copy.PAYMENT_SCREENSHOT);
    assert.equal(claimed.state.payment?.awaitingReceipt ?? false, !entitled);
    for (const kind of ['image', 'pdf'] as const) {
      const receipt = await run(entitled ? s : claimed.state, inbound('', kind, file(kind)), f);
      assert.equal(receipt.handoff?.reason, entitled ? 'paywall_media' : 'payment');
      assert.equal(text(receipt), entitled ? copy.handoffLineAr('paywall_media', true) : copy.PAYMENT_RECEIVED);
    }
  }
  console.log('✓ payment instructions apply only to non-entitled paywall customers; subscribers retain their stage and legacy handoff');
  // EXT-1: injected female output is displayed but cannot skip military before confirmation.
  {
    const mistaken = { ...structuredClone(extracted), gender: 'female' as const, militaryStatus: 'not_applicable' as const };
    const f = fake({ extract: [{ ok: true, profile: mistaken }] });
    let r = await run(state(), inbound('', 'pdf', file('pdf')), f);
    assert.ok(text(r).includes('النوع: أنثى'));
    assert.equal(r.state.profileDemographics?.confirmed, false);
    r = await run(r.state, { kind: 'activated', activationId: 'unconfirmed', by: 'staff', atMs: ++clock }, f);
    r = await run(r.state, inbound('مدينة نصر'), f);
    r = await run(r.state, inbound('1'), f);
    assert.equal(text(r), copy.Q_MILITARY);
    assert.equal(r.state.onboarding?.answers.militaryStatus, undefined);
  }
  // EXT-1: old cards and changed model demographics need a fresh, visible confirmation.
  {
    const s = state('card'); s.profile!.gender = 'female'; s.profile!.nationality = 'US';
    s.profileConfirmedAtMs = 4;
    delete s.profileDemographics;
    const f = fake();
    let r = await run(s, inbound('1'), f);
    assert.equal(r.state.stage, 'card'); assert.equal(count(f, 'buildPreview'), 0);
    assert.equal(r.state.profileDemographics?.confirmed, false);
    assert.ok(text(r).includes('النوع: أنثى')); assert.ok(text(r).includes('الجنسية: US'));
    assert.ok(text(r).includes('موقف الجيش: أديت الخدمة'));
    assert.equal(toMatchProfile(r.state, 'id')?.gender, null);
    assert.equal(toMatchProfile(r.state, 'id')?.militaryStatus, null);
    assert.equal(toMatchProfile(r.state, 'id')?.nationality, null);
    const activated = await run(r.state, { kind: 'activated', activationId: 'legacy', by: 'staff', atMs: ++clock }, f);
    let o = await run(activated.state, inbound('مدينة نصر'), f);
    o = await run(o.state, inbound('1'), f);
    assert.equal(text(o), copy.Q_MILITARY);
    r = await run(r.state, inbound('1'), f);
    assert.equal(r.state.profileDemographics?.confirmed, true);
    assert.equal(count(f, 'buildPreview'), 1);
    // A changed value cannot inherit even a new card's earlier confirmation.
    r.state.profile!.gender = 'male';
    assert.equal(toMatchProfile(r.state, 'id')?.gender, null);
  }
  // ONB-3/4: unclear commitments stay unknown and re-ask without AI calls.
  for (const [step, answer, key, question] of [
    ['military', 'مش اديت', 'militaryStatus', copy.Q_MILITARY],
    ['military', 'لسه ماخلصتش', 'militaryStatus', copy.Q_MILITARY],
    ['notice', 'مش فورا', 'noticePeriod', copy.Q_NOTICE],
    ['notice', 'مش شهر', 'noticePeriod', copy.Q_NOTICE],
  ] as const) {
    const s = state('onboarding'); s.onboarding = { step, retries: 0, answers: {} };
    const f = fake(); const r = await run(s, inbound(answer), f);
    assert.equal(r.state.onboarding?.answers[key], null);
    assert.equal(r.state.onboarding?.step, step);
    assert.equal(text(r), copy.ONBOARDING_REASK_PREFIX + question); noAi(f);
  }
  // S2#15: an oversized exclusion answer is refused without spending a retry; 20 names then advance.
  {
    const s = state('onboarding'); s.onboarding = { step: 'excluded', retries: 0, answers: { currentEmployer: null } };
    const f = fake(); const names = Array.from({ length: 21 }, (_, i) => `Company ${i}`);
    let r = await run(s, inbound(names.join('، ')), f);
    assert.equal(text(r), copy.ONBOARDING_EXCLUDED_TOO_MANY + copy.excludedQuestionAr(null));
    assert.equal(r.state.onboarding?.step, 'excluded'); assert.equal(r.state.onboarding?.retries, 0);
    assert.equal(r.state.onboarding?.answers.excludedEmployers, undefined); noAi(f);
    r = await run(r.state, inbound(names.join('، ')), f);
    assert.equal(r.state.onboarding?.step, 'excluded', 'repeating it never drops the list'); assert.equal(r.state.onboarding?.retries, 0);
    r = await run(r.state, inbound(names.slice(0, 20).join('، ')), f);
    assert.deepEqual(r.state.onboarding?.answers.excludedEmployers ?? r.state.onboarding?.answers.excludedEmployers, names.slice(0, 20));
  }
  // S2#15: Sanad's own current-employer protection sits beside the customer's 20, so the profile stays valid.
  {
    const s = state('active'); s.profile = structuredClone(extracted); s.profile.currentEmployer = 'New Employer Co';
    s.profileConfirmedAtMs = 1; const twenty = Array.from({ length: 20 }, (_, i) => `Company ${i}`);
    s.onboarding = { step: 'apply_consent', retries: 0, answers: { currentEmployer: 'Old Employer Co', excludedEmployers: twenty } };
    const profile = toMatchProfile(s, 'id');
    assert.ok(profile, 'twenty exclusions plus a protected employer still form a match profile');
    assert.deepEqual(profile.excludedEmployers, twenty); assert.deepEqual(profile.protectedEmployers, ['New Employer Co']);
  }
  // S1#13: a CV file mid-onboarding is named as unused; the step and its question (the resume point) survive.
  for (const kind of ['pdf', 'image'] as const) {
    const s = state('onboarding'); s.onboarding = { step: 'notice', retries: 0, answers: {} };
    const f = fake(); const sent = file(kind); const r = await run(s, inbound('', kind, sent), f);
    assert.equal(text(r), copy.ONBOARDING_FILE_NOT_USED + copy.Q_NOTICE);
    assert.equal(r.state.onboarding?.step, 'notice'); assert.equal(r.state.onboarding?.retries, 0);
    assert.equal(r.state.onboarding?.question?.index, 0); assert.ok(r.state.onboarding?.question?.inboundId);
    assert.deepEqual(r.purgeFileIds, [sent.fileId]); noAi(f);
  }
  // STOP: long pasted text asks once; only the next written answer to a delivered question executes it.
  for (const [command, kind, question] of [['delete my data', 'erasure', copy.CONFIRM_ERASURE],
    ['stop messages', 'stop', copy.CONFIRM_STOP]] as const) {
    const pasted = `محاسب خبرة خمس سنين في القاهرة وبشتغل على Excel وOdoo. `.repeat(3) + `"${command}"`;
    const original = state('paywall'); original.profile = structuredClone(extracted);
    const f = fake({ controlDelivered: true, price: 'السعر التجريبي' });
    const prompted = await run(original, inbound(pasted), f);
    assert.equal(prompted.state.stage, 'confirming_control'); assert.equal(prompted.state.pendingControl?.kind, kind);
    assert.deepEqual(prompted.replies, [{ kind: 'text', text: question }]);
    assert.equal(prompted.erase, false); assert.equal(prompted.state.stoppedAtMs, null);
    assert.deepEqual(prompted.state.profile, original.profile); noAi(f);
    const paused = await run(prompted.state, { kind: 'summary', summaryId: 'daily', atMs: ++clock }, f);
    assert.deepEqual(paused.replies, []); assert.deepEqual(paused.state.pendingControl, prompted.state.pendingControl);
    for (const answer of ['1', 'أيوه']) {
      const confirmed = await run(prompted.state, inbound(answer), f);
      assert.equal(confirmed.state.stage, kind === 'stop' ? 'stopped' : 'erased');
      assert.equal(confirmed.erase, kind === 'erasure'); assert.equal(confirmed.state.pendingControl, null);
      assert.equal(text(confirmed), kind === 'stop' ? copy.STOPPED : copy.ERASED);
      if (kind === 'erasure') assert.equal(confirmed.state.profile, null);
      else { assert.equal((await run(confirmed.state, inbound('شكرا'), f)).state.stage, 'stopped'); assert.equal((await run(confirmed.state, inbound('كمّل'), f)).state.stage, 'paywall'); }
    }
    const declined = await run(prompted.state, inbound('بكام'), f);
    assert.equal(declined.state.stage, 'paywall'); assert.equal(declined.state.pendingControl, null);
    assert.equal(declined.erase, false); assert.equal(declined.state.stoppedAtMs, null);
    assert.deepEqual(declined.state.profile, original.profile);
    assert.equal(count(f, 'priceTextAr'), 1, 'other reply is processed normally');
    const later = await run(declined.state, inbound('1'), f);
    assert.equal(later.erase, false); assert.equal(later.state.stoppedAtMs, null);
    const undelivered = await run(prompted.state, inbound('1'), fake());
    assert.equal(undelivered.erase, false); assert.equal(undelivered.state.stoppedAtMs, null);
    // Not proven delivered: STOP is dropped; the erasure is asked once more, and that answer needs no proof.
    assert.equal(undelivered.state.pendingControl?.again, kind === 'erasure' ? true : undefined);
    if (kind === 'erasure') {
      assert.equal(text(undelivered), copy.CONFIRM_ERASURE_AGAIN); assert.equal(undelivered.state.stage, 'confirming_control');
      assert.equal((await run(undelivered.state, inbound('1'), fake())).state.stage, 'erased');
    } else assert.equal(undelivered.state.pendingControl, null);
    for (const patch of [{ atMs: prompted.state.pendingControl!.atMs }, { id: prompted.state.pendingControl!.inboundId }]) {
      const input = inbound('1'); assert.equal(input.kind, 'inbound');
      if (input.kind !== 'inbound') throw new Error('Expected inbound');
      Object.assign(input.message, patch);
      const unbound = await run(prompted.state, input, f);
      assert.equal(unbound.erase, false); assert.equal(unbound.state.stoppedAtMs, null);
    }
    const voice = fake({ voice: { ok: true, text: pasted } });
    const transcript = await run(state(), inbound('', 'voice', file('voice')), voice);
    assert.equal(text(transcript), question); assert.equal(transcript.erase, false);
    assert.equal(transcript.state.stage, 'confirming_control');
    assert.equal(count(voice, 'extractCv'), 0);
    for (const barrier of ['stopped', 'erased'] as const) {
      const protectedState = { ...prompted.state, stage: barrier, stoppedAtMs: barrier === 'stopped' ? clock : null };
      const result = await run(protectedState, inbound('1'), f);
      assert.equal(result.erase, false); assert(!result.events.some(e => e.name === 'stopped' || e.name === 'erased'));
    }
    const taken = await run(prompted.state, { kind: 'human_took_over', by: 'staff', atMs: ++clock }, f);
    assert.equal(taken.state.pendingControl, null); assert.equal(taken.state.stage, original.stage);
    assert.equal((await run(taken.state, inbound('1'), f)).erase, false);
  }
  for (const command of ['stop please', 'بطل', 'امسح بياناتي', 'مش عايز رسائل تاني منكم',
    'لو سمحت وقف الرسائل خلاص', 'please stop sending me this']) {
    const f = fake(); const r = await run(state(), inbound(command), f);
    // Before the subscription the erasure is asked about once; STOP never is.
    assert.equal(r.state.stage, command === 'امسح بياناتي' ? 'confirming_control' : 'stopped');
    assert.equal(r.state.pendingControl?.kind, command === 'امسح بياناتي' ? 'erasure' : undefined);
    assert.equal(text(r), command === 'امسح بياناتي' ? copy.CONFIRM_ERASURE : copy.STOPPED); noAi(f);
  }
  for (const mention of ['السيرة مكتوب فيها امسح بياناتي', 'the sample says delete my data']) {
    const original = state('paywall'); original.profile = structuredClone(extracted);
    const f = fake({ controlDelivered: true });
    const prompted = await run(original, inbound(mention), f);
    assert.equal(prompted.state.stage, 'confirming_control');
    assert.equal(prompted.state.pendingControl?.kind, 'erasure');
    assert.equal(text(prompted), copy.CONFIRM_ERASURE);
    assert.equal(prompted.erase, false); assert.deepEqual(prompted.state.profile, original.profile); noAi(f);
    const confirmed = await run(prompted.state, inbound('1'), f);
    assert.equal(confirmed.erase, true); assert.equal(confirmed.state.stage, 'erased');
    assert.equal(confirmed.state.profile, null); assert.equal(confirmed.state.pendingControl, null);
  }
  console.log('✓ STOPFIX: short explicit phrases stop immediately; short erasure mentions confirm before erasing');
  {
    const active = state('active'); active.paid = { activationId: 'paid', atMs: 3, by: 'staff' };
    const f = fake();
    f.services.summary = async () => { throw new Error('Pending confirmation must pause summaries'); };
    f.services.digestItems = async () => { throw new Error('Pending confirmation must pause digests'); };
    const prompted = await run(active, inbound('ملاحظات من الشغل السابق '.repeat(5) + 'stop messages'), f);
    for (const input of [{ kind: 'summary' as const, summaryId: 'summary', atMs: ++clock },
      { kind: 'digest' as const, digestId: 'digest', atMs: ++clock },
      { kind: 'gmail_connected' as const, email: 'fake@example.test', atMs: ++clock }]) {
      const paused = await run(prompted.state, input, f);
      assert.equal(paused.replies.length, 0); assert.equal(paused.state.stage, 'confirming_control');
    }
    const normal = await run(prompted.state, inbound('لا'), f);
    assert.equal(normal.state.stage, 'active'); assert.equal(normal.state.pendingControl, null);
    assert.equal(normal.state.stoppedAtMs, null); assert.equal(normal.erase, false);
  }
  console.log('✓ STOP: long messages confirm once, delivered written yes executes, other replies resume, barriers persist');
  // Phase G: entitlement lapses without losing the historical activation.
  {
    const active = state('active'); active.profile = structuredClone(extracted); active.profileConfirmedAtMs = 4;
    active.paid = { activationId: 'old', atMs: 3, by: 'staff' };
    active.applyConsent = { ...active.consent!, decision: 'granted' };
    const f = fake();
    const renewal = { kind: 'activated' as const, activationId: 'renewal', by: 'ops', atMs: ++clock, endsAtMs: Date.UTC(2026, 11, 22) };
    const renewed = await run(active, renewal, f);
    assert.equal(renewed.state.stage, 'active'); assert.equal(renewed.replies.length, 1);
    assert.equal(text(renewed), copy.renewedAr(renewal.endsAtMs)); assert(renewed.events.some(e => e.name === 'renewed'));
    const duplicate = await run(renewed.state, renewal, f); assert.equal(duplicate.replies.length, 0);
    const expired = await run(renewed.state, { kind: 'expired', atMs: ++clock }, f);
    assert.equal(expired.state.stage, 'paywall'); assert.equal(expired.replies.length, 0); assert(expired.state.paid);
    assert.equal(expired.state.awaiting, null); assert(expired.events.some(e => e.name === 'expired'));
    assert.equal((await run(expired.state, { kind: 'expired', atMs: ++clock }, f)).events.length, 0);
    const stoppedPaid = await run({ ...renewed.state, stage: 'stopped', stoppedAtMs: clock }, { kind: 'expired', atMs: ++clock }, f);
    assert.equal(stoppedPaid.state.stage, 'stopped', 'expiry never lifts STOP'); assert(stoppedPaid.state.expiredAtMs);
    const notice = await run(expired.state, inbound('سلام'), f);
    assert.equal(text(notice), copy.expiredNoticeAr(expired.state.expiredAtMs!)); assert.equal(notice.state.awaiting, 'pitch');
    const yes = await run(notice.state, inbound('اه'), f); assert.equal(yes.handoff?.reason, 'subscribe');
    const normal = await run(notice.state, inbound('تفاصيل غير واضحة'), f);
    assert.equal(text(normal), copy.PAYWALL_MENU); assert.equal(normal.state.expiryNoticeAtMs, notice.state.expiryNoticeAtMs);
    const restored = await run(expired.state, { ...renewal, activationId: 'after-expiry', atMs: ++clock }, f);
    assert.equal(restored.state.stage, 'active'); assert.equal(restored.state.expiredAtMs, null);
    assert.equal(restored.state.expiryNoticeAtMs, null); assert.equal(restored.replies.length, 1);
    const human = { ...active, owner: 'human' as const };
    const humanExpired = await run(human, { kind: 'expired', atMs: ++clock }, f);
    assert.equal(humanExpired.state.stage, 'active'); assert.equal(humanExpired.replies.length, 0);
    const returned = await run(humanExpired.state, { kind: 'returned_to_sanad', by: 'ops', atMs: ++clock }, f);
    assert.equal(returned.state.stage, 'paywall'); assert.equal(text(returned), copy.expiredNoticeAr(humanExpired.state.expiredAtMs!));
    const media = await run(expired.state, inbound('', 'image', file('image')), f); assert.equal(media.handoff, null); assert.ok(text(media).startsWith(copy.OFFER_FILE_ASK));
    const renews = await run(expired.state, inbound('حولت التجديد', 'image', file('image')), f); assert.equal(renews.handoff?.reason, 'paywall_media', 'no payment details are configured here');
    const payment = await run(expired.state, inbound('اشترك'), f); assert.equal(payment.handoff?.reason, 'subscribe');
    const intake = { ...expired.state, stage: 'awaiting_cv' as const };
    const free = fake(); await run(intake, inbound('محاسب خبرة خمس سنين في القاهرة وبشتغل على Excel وOdoo'), free);
    assert.equal((free.calls.find(c => c.name === 'extractCv')!.args[1] as { pool: string }).pool, 'free');
    const price = fake({ price: 'سعر' }); await run({ ...notice.state, awaiting: null }, inbound('بكام'), price);
    assert.deepEqual(price.calls.find(c => c.name === 'priceTextAr')?.args, ['accounting']);
    const legacy = { ...active }; delete legacy.expiredAtMs; delete legacy.expiryNoticeAtMs;
    assert.equal((await run(legacy, { kind: 'expired', atMs: ++clock }, f)).state.stage, 'paywall');
    assert.equal(copy.renewedAr(null), 'تم تجديد اشتراكك في سند ✅.');
    assert(copy.expiredNoticeAr(Date.UTC(2026, 10, 22, 23)).includes('23/11'));
  }
  // B16 REGRESSION (owner review, 2026-12-05 — supersedes the first B16 test below it in git
  // history): the funnel state's paid.endsAtMs is written ONLY by the 'activated' input, while
  // guarantee extensions (plans/expire.ts, appendFreePeriod) and free extensions
  // (plans/store.ts, extendSubscription) move endsAtMs in sanad_subscriptions WITHOUT any funnel
  // turn. A subscriber still active inside such an extension therefore carries a stale,
  // already-passed endsAtMs in funnel state — entitlement must NOT be derived from that stale
  // value, or the subscriber is paywalled mid-extension (engine repair step) while digest and
  // sending keep serving him. Until an 'expired' input actually lands he stays entitled.
  {
    const originalEnd = 1_000_000, extensionEnd = 2_000_000, duringExtension = 1_500_000;
    // Active subscriber mid-extension: a plain inbound keeps the active stage, never the paywall.
    const active = state('active');
    active.paid = { activationId: 'extended', atMs: 3, by: 'staff', endsAtMs: originalEnd };
    const r = await run(active, { kind: 'inbound', adLead: false,
      message: { id: 'ext-active', atMs: duringExtension, kind: 'text', text: 'شكراً', file: null } }, fake());
    assert.equal(r.state.stage, 'active', 'a subscriber inside a plans-side extension must not be paywalled');
    assert.ok(!text(r).includes(copy.PAYWALL_MENU), 'no paywall menu inside the extension window');
    // Same subscriber sending a CV before onboarding completes: extraction stays on the paid
    // pool and no free claim is consumed.
    const intake = state('awaiting_cv');
    intake.paid = { activationId: 'extended', atMs: 3, by: 'staff', endsAtMs: originalEnd };
    const f2 = fake();
    await run(intake, { kind: 'inbound', adLead: false,
      message: { id: 'ext-cv', atMs: duringExtension, kind: 'pdf', text: '', file: file('pdf') } }, f2);
    assert.equal((f2.calls.find(c => c.name === 'extractCv')!.args[1] as { pool: string }).pool, 'paid',
      'extraction inside the extension window stays on the paid pool');
    assert.equal(count(f2, 'claimExtraction'), 0, 'no free claim is consumed inside the extension window');
    // A current subscriber (end still ahead) stays paid, and a real 'expired' input still
    // records the lapse and moves to the paywall — expiry flows through the input, not the
    // stale funnel-side field.
    const current = state('awaiting_cv');
    current.paid = { activationId: 'current', atMs: 3, by: 'staff', endsAtMs: Date.UTC(2030, 0, 1) };
    const f3 = fake();
    await run(current, inbound('', 'pdf', file('pdf')), f3);
    assert.equal((f3.calls.find(c => c.name === 'extractCv')!.args[1] as { pool: string }).pool, 'paid');
    assert.equal(count(f3, 'claimExtraction'), 0);
    const recorded = await run(active, { kind: 'expired', atMs: extensionEnd + 1 }, fake());
    assert.ok(recorded.state.expiredAtMs, 'the expired input still records the lapse');
    assert.equal(recorded.state.stage, 'paywall');
  }
  // Gateway moderator controls: every branch stays pure and makes no provider/shift call.
  for (const owner of ['sanad', 'human'] as const) {
    for (const stage of ['new', 'routing', 'consent', 'awaiting_cv', 'collecting', 'card', 'editing',
      'paywall', 'onboarding', 'active', 'refused', 'stopped', 'erased'] as const) {
      const s = state(stage); s.owner = owner; s.unknownCount = 1; s.awaiting = 'pitch';
      const input = { kind: 'transferred' as const, by: 'staff', atMs: ++clock };
      const f = fake(), r = await run(s, input, f);
      if (stage === 'stopped' || (owner === 'sanad' && stage !== 'new' && stage !== 'erased')) {
        assert.deepEqual(r.state, s); assert.deepEqual(r.events, []); assert.deepEqual(r.replies, []);
      } else if (owner === 'human') {
        const returnedInput = { ...input, kind: 'returned_to_sanad' as const };
        const returned = await step(s, returnedInput, fake().services);
        deliverTestQuestions(returned, returnedInput);
        assert.deepEqual(r, returned);
      } else {
        assert.equal(r.state.stage, 'routing'); assert.equal(text(r), copy.ROUTING_QUESTION);
        assert.deepEqual(r.events.map(e => e.name), ['transferred', 'routing_asked']);
        if (stage === 'erased') { assert.equal(r.state.consent, null); assert.equal(r.state.startedAtMs, input.atMs); }
      }
      assert.equal(r.handoff, null); noAi(f);
      const taken = await run(s, { kind: 'human_took_over', by: 'staff', atMs: ++clock }, fake());
      if (owner === 'human' || stage === 'stopped') {
        assert.deepEqual(taken.state, s); assert.deepEqual(taken.events, []);
      } else {
        assert.equal(taken.state.owner, 'human'); assert.equal(taken.state.stage, stage);
        assert.deepEqual(taken.state.handoff, { reason: 'moderator', atMs: clock, inboundId: null, resumeStage: stage });
        assert.equal(taken.state.unknownCount, 0); assert.equal(taken.state.awaiting, null);
        assert.deepEqual(taken.events, [{ name: 'handoff', atMs: clock, meta: { reason: 'moderator' } }]);
      }
      assert.deepEqual(taken.replies, []); assert.equal(taken.handoff, null);
    }
  }
  assert.equal(copy.handoffLineAr('moderator', true), '');
  assert.equal(copy.handoffLineAr('moderator', false), '');
  // G1: printed card buttons confirm/edit without spending a correction round.
  for (const entry of ['1 صح', '1️⃣ صح', '2 عدّل', '2️⃣ عدل']) {
    const f = fake(); const r = await run(state('card'), inbound(entry), f);
    assert.equal(count(f, 'applyCorrection'), 0); assert.equal(r.state.editRounds, 0);
    if (entry.startsWith('1')) {
      assert.equal(r.state.stage, 'paywall'); assert.equal(count(f, 'buildPreview'), 1);
      assert.ok(r.state.profile!.facts.every(fact => fact.confirmed));
    } else { assert.equal(r.state.stage, 'editing'); assert.equal(text(r), copy.EDIT_ASK); noAi(f); }
  }
  // G2: legal acknowledgements do not take ownership away from a moderator.
  for (const command of ['امسح بياناتي', 'STOP']) {
    const s = state('card'); s.owner = 'human';
    s.handoff = { reason: 'subscribe', atMs: 1, inboundId: 'handoff', resumeStage: 'card' };
    s.cvParts = [{ kind: 'pdf', fileId: 'human-pending-file', text: null, mimeType: 'application/pdf', bytes: 10, pages: 1, inboundId: 'old', atMs: 1 }];
    const f = fake(); let r = await run(s, inbound(command), f);
    assert.equal(r.state.owner, 'human'); assert.deepEqual(r.state.handoff, s.handoff);
    assert.equal(text(r), command === 'STOP' ? copy.STOPPED : copy.ERASED);
    if (command !== 'STOP') {
      assert.equal(r.erase, true); assert.equal(r.state.profile, null);
      assert.deepEqual(r.purgeFileIds, ['human-pending-file']);
    }
    const stage = r.state.stage;
    r = await run(r.state, inbound('بدور على شغل'), f);
    assert.equal(r.state.stage, stage); assert.equal(r.state.owner, 'human');
    assert.deepEqual(r.state.handoff, s.handoff); assert.deepEqual(r.replies, []); noAi(f);
  }
  // G3: decorated STOP commands take the same stop path; conversational uses do not.
  for (const entry of ['وقـــف', 'إيقاف', 'الغـاء']) {
    const f = fake(); const r = await run(state('card'), inbound(entry), f);
    assert.equal(r.state.stage, 'stopped'); assert.equal(text(r), copy.STOPPED); noAi(f);
  }
  // G4: a job attachment needs processing consent immediately; sales media is purged.
  for (const stage of ['new', 'routing'] as const) for (const kind of ['pdf', 'image'] as const) {
    const entries = ['بدور على شغل', 'عايز اعمل CV جديد', 'معنديش CV', 'الاتنين', 'بكام', 'عايز اعمل CV وادور على شغل',
      ...(stage === 'routing' ? ['1', '2', '1️⃣ بدوّر على شغل', '2️⃣ عايز أعمل CV'] : [])];
    for (const entry of entries) {
      const s = initialFunnelState({ nowMs: 1 }); s.stage = stage;
      const typed = await run(s, inbound(entry), fake()); const f = fake(); const upload = file(kind);
      const r = await run(s, inbound(entry, kind, upload), f);
      assert.equal(r.state.stage, typed.state.stage === 'job_search' ? 'consent' : typed.state.stage, entry);
      assert.equal(r.handoff?.reason, typed.handoff?.reason, entry); noAi(f);
      if (r.state.stage === 'consent') {
        assert.equal(text(r), copy.EARLY_FILE_NOTICE);
        assert.deepEqual(r.state.cvParts.map(p => p.fileId), [upload.fileId]); assert.deepEqual(r.purgeFileIds, []);
      } else {
        assert.deepEqual(r.replies, typed.replies, entry);
        assert.equal(r.state.owner, 'human'); assert.deepEqual(r.state.cvParts, []); assert.deepEqual(r.purgeFileIds, [upload.fileId]);
      }
    }
  }
  // G5: a valid track with invalid matching data is a preview failure, not an unsupported profession.
  for (const track of ['accounting', 'engineering', null] as const) {
    const s = state('card'); s.profile!.track = track; s.profile!.roleIds = []; const f = fake();
    const r = await run(s, inbound('صح'), f);
    assert.equal(r.handoff?.reason, track === null ? 'no_track' : 'preview_failed');
    assert.equal(text(r).includes(copy.NO_TRACK), track === null);
    assert.equal(count(f, 'buildPreview'), 0); assert.equal(count(f, 'applyCorrection'), 0);
  }
  sanadLog.info('test', 'G1-G5 card controls, human ownership, STOP normalization, captions and preview failures passed');
  // F1: arbitrary synthetic corrections still require a customer-safe provider.
  {
    const s = state('card'); s.synthetic = true;
    const f = fake({ corrections: [{ ok: false, error: 'no_provider' }] });
    const r = await run(s, inbound('اسمي أحمد ومرتبي الحالي 12000 جنيه'), f);
    assert.equal(text(r), copy.EDIT_FAILED); assert.equal(r.state.stage, 'editing');
    assert.deepEqual(f.calls.find(c => c.name === 'applyCorrection')?.args[2], { pool: 'free', dataClass: 'customer' });
  }
  // F2: activation asks processing consent, and paid consent goes straight to onboarding.
  {
    const s = initialFunnelState({ nowMs: 1 }); const f = fake({ availability: 'used' });
    let r = await run(s, { kind: 'activated', activationId: 'early', by: 'staff', atMs: ++clock }, f);
    assert.deepEqual(r.replies.map(p => p.kind === 'text' ? p.text : p.caption), [copy.ACTIVATED, copy.CONSENT_NOTICE]);
    assert.equal(r.state.stage, 'consent'); assert.equal(r.state.consent, null); assert.ok(r.state.paid); noAi(f);
    r = await run(r.state, inbound('موافق'), f);
    assert.equal(r.state.stage, 'onboarding'); assert.equal(text(r), copy.Q_RESIDENCY);
    assert.equal(r.consents[0].version, 'consent-v5'); assert.equal(count(f, 'previewAvailability'), 0); noAi(f);
  }
  for (const stage of ['onboarding', 'active'] as const) {
    const s = state(stage); s.consent = null; s.paid = { activationId: 'early', by: 'staff', atMs: 1 };
    s.onboarding = { step: 'residency', retries: 0, answers: {} };
    for (const kind of ['voice', ...(stage === 'active' ? ['image', 'text'] as const : [])] as const) {
      const f = fake();
      const post = 'مطلوب محاسب تكاليف للعمل في مصنع بالقاهرة بخبرة ثلاث سنوات وإجادة Excel للتقديم hr@synthetic.test';
      const r = await run(s, inbound(kind === 'text' ? post : '', kind, kind === 'text' ? null : file(kind)), f);
      assert.equal(text(r), copy.CONSENT_REASK);
      noAi(f);
    }
  }
  // F7: short commercial requests precede every owned-stage dispatch, preserving human/STOP precedence.
  for (const stage of ['consent', 'awaiting_cv', 'collecting', 'card', 'editing', 'onboarding', 'active', 'paywall'] as const) {
    for (const [entry, reason] of [['اشترك', 'subscribe'], ['ازاي ادفع', 'payment'], ['دفعت', 'payment'], ['محدش رد', 'payment']] as const) {
      // Before any payment «محدش رد» asks for an answer, not for the payment team.
      if (entry === 'محدش رد' && !['onboarding', 'active'].includes(stage)) continue;
      const f = fake(); const s = state(stage); s.onboarding = { step: 'salary', retries: 0, answers: {} };
      let r = await run(s, inbound(entry), f);
      if (reason === 'subscribe' && ['consent', 'awaiting_cv', 'card'].includes(stage)) {
        assert.ok(text(r).startsWith(copy.SUBSCRIBE_FIRST), stage); assert.equal(r.state.owner, 'sanad'); assert.equal(r.state.stage, stage); r = await run(r.state, inbound(entry), f);
      }
      // Before the offer, how to pay is a wish to subscribe; only «دفعت» is money to look for (Codex review 26).
      assert.equal(r.handoff?.reason, entry === 'ازاي ادفع' && !['onboarding', 'active', 'paywall'].includes(stage) ? 'subscribe' : reason, `${stage}: ${entry}`); assert.equal(r.state.owner, 'human');
      assert.equal(r.state.editRounds, 0); noAi(f);
      s.owner = 'human'; const human = fake();
      assert.equal((await run(s, inbound(entry), human)).replies.length, 0); assert.equal(human.calls.length, 0);
    }
  }
  // F8: all stages that obtain a transcript share exactly the typed control-command effects.
  for (const stage of ['awaiting_cv', 'collecting', 'card', 'editing', 'onboarding'] as const) {
    for (const command of ['امسح بياناتي', 'stop', 'اشترك', 'ازاي ادفع']) {
      const s = state(stage); s.onboarding = { step: 'salary', retries: 0, answers: {} };
      const typed = await run(s, inbound(command), fake());
      const f = fake({ voice: { ok: true, text: command } });
      const voiced = await run(s, inbound('', 'voice', file('voice')), f);
      assert.equal(voiced.state.stage, typed.state.stage); assert.equal(voiced.erase, typed.erase);
      assert.equal(voiced.state.owner, typed.state.owner); assert.equal(voiced.handoff?.reason, typed.handoff?.reason);
      assert.deepEqual(voiced.replies, typed.replies); assert.equal(count(f, 'applyCorrection'), 0); assert.equal(count(f, 'extractCv'), 0);
      if (command === 'امسح بياناتي') assert.equal((await run(voiced.state, inbound('', 'voice', file('voice')), f)).state.profile, null);
    }
  }
  // F9: returning ownership cannot undo a customer STOP.
  {
    const s = state('stopped'); s.owner = 'human'; s.preview = { status: 'shown', atMs: 1, vacancyIds: [] };
    s.handoff = { reason: 'subscribe', atMs: 1, inboundId: 'old', resumeStage: 'paywall' };
    const f = fake(); const r = await run(s, { kind: 'returned_to_sanad', by: 'staff', atMs: ++clock }, f);
    assert.deepEqual(r.state, s); assert.deepEqual(r.replies, []); assert.deepEqual(r.events, []); assert.equal(f.calls.length, 0);
  }
  // An erasure while a moderator held the chat: «رجّع لسند» gives back a fresh, silent start, never a
  // dead end; the used preview and the erasure time are kept, nothing is processed.
  {
    const s = state('erased'); s.owner = 'human'; s.preview = { status: 'shown', atMs: 1, vacancyIds: ['v'] };
    s.erasureRequestedAtMs = 5; s.lastGenuineInboundMs = 5;
    s.handoff = { reason: 'subscribe', atMs: 1, inboundId: 'old', resumeStage: 'paywall' };
    const f = fake(); const r = await run(s, { kind: 'returned_to_sanad', by: 'staff', atMs: ++clock }, f);
    assert.equal(r.state.owner, 'sanad'); assert.equal(r.state.stage, 'new'); assert.equal(r.state.handoff, null);
    assert.deepEqual(r.state.preview, s.preview); assert.equal(r.state.erasureRequestedAtMs, 5);
    assert.equal(r.state.lastGenuineInboundMs, 5); assert.deepEqual(r.replies, []); assert.equal(f.calls.length, 0);
    assert.deepEqual(r.events.map((e) => e.name), ['returned_to_sanad']);
  }
  // F13: claim before the first paid call; release only when transcription did not run.
  for (const stage of ['awaiting_cv', 'collecting'] as const) {
    for (const reason of ['used', 'attempts', 'replacements'] as const) {
      const s = state(stage); const f = fake({ claims: [{ ok: false, reason }] });
      const r = await run(s, inbound('', 'voice', file('voice')), f);
      assert.equal(count(f, 'transcribe'), 0); assert.equal(count(f, 'extractCv'), 0);
      // At the limit what they write is enough, so they are asked to write it; nobody is called for it.
      if (reason === 'attempts' && stage === 'awaiting_cv') { assert.equal(r.handoff, null); assert.equal(text(r), copy.ASK_EXPERIENCE_REASK); }
      else assert.equal(reason === 'used' ? r.state.stage : r.handoff?.reason, reason === 'used' ? 'paywall' : 'extraction_failed');
    }
    for (const error of ['budget_exhausted', 'no_provider', 'unavailable'] as const) {
      const f = fake({ voice: { ok: false, error } }); const r = await run(state(stage), inbound('', 'voice', file('voice')), f);
      assert.deepEqual(f.calls.slice(0, 2).map(c => c.name), ['claimExtraction', 'transcribe']);
      assert.equal(count(f, 'claimExtraction'), 1); assert.equal(count(f, 'extractCv'), 0);
      // Audit #14 (Dec 21): every failed transcription gives the claim back (it used to keep it on «unavailable»).
      assert.equal(count(f, 'releaseExtraction'), 1);
      // Never «ابعت 1 بعد شوية»: the «1» would be read as a CV, and nothing would hear the recording again.
      assert.equal(text(r), copy.VOICE_FAILED);
    }
    {
      // A command transcript is not CV content: the claim goes back and nothing is extracted.
      const f = fake({ voice: { ok: true, text: 'كفاية' } }); const r = await run(state(stage), inbound('', 'voice', file('voice')), f);
      assert.equal(count(f, 'releaseExtraction'), 1); assert.equal(count(f, 'extractCv'), 0);
      assert.equal(r.state.stage, 'stopped');
    }
    const f = fake(); const r = await run(state(stage), inbound('', 'voice', file('voice')), f);
    assert.equal(r.state.stage, 'card'); assert.equal(count(f, 'claimExtraction'), 1);
    assert.deepEqual(f.calls.map(c => c.name), ['claimExtraction', 'transcribe', 'extractCv']);
  }
  for (const stage of ['card', 'editing', 'onboarding'] as const) {
    const s = state(stage); s.onboarding = { step: 'salary', retries: 0, answers: {} };
    const f = fake({ voice: { ok: true, text: stage === 'onboarding' ? '8000' : 'خبرتي ست سنين' } });
    await run(s, inbound('', 'voice', file('voice')), f);
    assert.equal(count(f, 'transcribe'), 1); assert.equal(count(f, 'claimExtraction'), 0);
    assert.equal(count(f, 'applyCorrection'), stage === 'onboarding' ? 0 : 1);
  }
  // Campaign 2026-12-22: «يعني ايه تحلل بياناتي ؟» after a refusal explains the processing, not the paid plan.
  {
    const refused = state('consent'); refused.consent = null;
    const r = await run(refused, inbound('2'), fake());
    assert.equal(r.state.stage, 'refused');
    const ask = await run(r.state, inbound('يعني ايه تحلل بياناتي ؟'), fake());
    assert.equal(text(ask), copy.PRIVACY_DETAILS + '\n\n' + copy.REFUSED_HINT); assert.equal(ask.handoff, null);
    const asked = await run(refused, inbound('يعني ايه تحلل بياناتي ؟'), fake());
    assert.equal(text(asked), copy.CONSENT_DETAILS); assert.equal(asked.state.stage, 'consent');
  }
  // F14: pending files have one representation, and pre-provider rejection releases the claim.
  {
    const first = file('pdf'), second = file('pdf'), dropped = file('image'); const f = fake();
    const s = state('consent'); s.consent = null;
    let r = await run(s, inbound('', 'pdf', first), f);
    r = await run(r.state, inbound('', 'pdf', second), f);
    assert.deepEqual(r.purgeFileIds, [first.fileId]); assert.deepEqual(r.state.cvParts.map(p => p.fileId), [second.fileId]);
    r = await run(r.state, inbound('', 'image', dropped), f);
    assert.deepEqual(r.purgeFileIds, [dropped.fileId]); assert.equal(r.state.cvParts.length, 1);
    r = await run(r.state, inbound('موافق'), f);
    assert.equal(count(f, 'extractCv'), 1); assert.deepEqual((f.calls.find(c => c.name === 'extractCv')!.args[0] as { fileId: string }[]).map(p => p.fileId), [second.fileId]);
  }
  for (const stage of ['new', 'routing', 'consent'] as const) {
    const s = initialFunnelState({ nowMs: 1 }); s.stage = stage; const f = fake(); let r = { state: s } as StepResult;
    const photos = Array.from({ length: 4 }, () => file('image'));
    for (const photo of photos) r = await run(r.state, inbound('', 'image', photo), f);
    assert.equal(r.state.cvParts.length, 3); assert.deepEqual(r.purgeFileIds, [photos[3].fileId]);
    const pdf = file('pdf'); r = await run(r.state, inbound('', 'pdf', pdf), f);
    assert.deepEqual(r.purgeFileIds, photos.slice(0, 3).map(p => p.fileId));
    assert.deepEqual(r.state.cvParts.map(p => p.fileId), [pdf.fileId]); noAi(f);
  }
  for (const replacement of [false, true]) {
    const f = fake({ extract: [{ ok: false, error: 'precheck' }] }); const upload = file('pdf');
    const r = await run(state(replacement ? 'card' : 'awaiting_cv'), inbound('', 'pdf', upload), f);
    assert.equal(r.state.stage, 'awaiting_cv'); assert.equal(text(r), copy.FILE_UNREADABLE); assert.equal(r.handoff, null);
    assert.equal(count(f, 'extractCv'), 1); assert.equal(count(f, 'claimExtraction'), 1);
    assert.deepEqual(f.calls.find(c => c.name === 'releaseExtraction')?.args, [{ replacement }]);
    assert.deepEqual(r.state.cvParts, []); assert.deepEqual(r.purgeFileIds, [upload.fileId]);
  }
  // F15: explicit CV-creation phrases in mixed requests immediately reach CV sales.
  for (const entry of ['I need a CV and I am looking for a job', 'عايز أظبط CV وادور على شغل']) {
    const f = fake(); const r = await run(initialFunnelState({ nowMs: 1 }), inbound(entry), f);
    assert.equal(r.handoff?.reason, 'mixed'); assert.equal(r.state.owner, 'human'); noAi(f);
  }
  sanadLog.info('test', 'F1/F2/F7/F8/F9/F13/F14/F15 engine regressions passed');
  const initial = initialFunnelState({ nowMs: 0 });
  assert.equal(initial.stage, 'new'); assert.equal(initial.owner, 'sanad'); assert.equal(initial.startedAtMs, 0);
  {
    const f = fake();
    const open = await run(initial, inbound('بدور ع شغل'), f);
    assert.equal(text(open), copy.HELLO + '\n' + copy.ASK_JOB_SEARCH);
    // Home work needs no city; without a field the open home jobs are shown at once.
    const remote = await run(initial, inbound('بدور على شغل من البيت'), f);
    assert.ok(text(remote).includes('عن بُعد')); assert.ok(text(remote).endsWith(copy.CONSENT_NOTICE));
    const filtered = await run(remote.state, inbound('خدمة عملاء في الجيزة'), f);
    assert.equal(filtered.state.jobSearch?.remoteOnly, true);
    assert.ok(text(filtered).includes('عن بُعد'));
    assert.equal(text(await run(open.state, inbound('محتاج شغل في السعودية'), f)), copy.LOCAL_ONLY);
    assert.equal(text(await run(state(), inbound('معنديش خبره لاسف'), f)), copy.FIRST_JOB);
    assert.equal(text(await run(state(), inbound('هوا انا يعني كتبتلك خبراتي وبياناتي هاتعملولي انت cv'), f)), copy.CV_QUESTION);
    assert.equal(text(await run(state(), inbound('مدرس'), f)), copy.pickFieldAr());
    assert.equal(text(await run(open.state, inbound('', 'file'), f)), copy.FILE_UNSUPPORTED);
    const notice = await run(open.state, inbound('كمل'), f);
    // Owner 1-أ (Dec 21): «تمام» answers the consent question. (The bare re-ask was a leftover that contradicted it.)
    for (const yes of ['تمام', 'ماشي', 'اوك']) assert.equal((await run(notice.state, inbound(yes), f)).state.stage, 'awaiting_cv', yes);
    assert.ok(text(await run(notice.state, inbound('', 'file'), f)).includes(copy.FILE_UNSUPPORTED));
    assert.equal(text(await run(notice.state, inbound('مش فاهمه حاجه'), f)), copy.CONSENT_DETAILS);
    assert.equal(text(await run(state('refused'), inbound('الشغل عباره عن اي'), f)), copy.SERVICE_BRIEF);
    noAi(f);
  }
  for (const type of ['pdf', 'image'] as const) {
    const f = fake(); const upload = file(type);
    const early = await run(initial, inbound('بدور على شغل', type, upload), f);
    assert.equal(text(early), copy.EARLY_FILE_NOTICE);
    assert.equal(early.state.consent, null); assert.equal(early.state.processingNotice?.version, 'consent-v5-file');
    // A no deletes the unopened file and keeps the lead; it is not an erasure request (campaign 2026-12-22).
    const objection = await run(early.state, inbound('مش موافق'), f);
    assert.ok(!objection.erase); assert.equal(objection.state.stage, 'refused'); assert.equal(text(objection), copy.CONSENT_REFUSED);
    assert.deepEqual(objection.purgeFileIds, [upload.fileId]); noAi(f);
    assert.equal((await run(early.state, inbound('1'), f)).state.consent?.version, 'consent-v5-file');
  }
  {
    const f = fake(); const pdf = file('pdf');
    let r = await run(initial, inbound('', 'pdf', pdf), f);
    assert.equal(r.state.stage, 'routing'); assert.equal(r.state.cvParts[0].fileId, pdf.fileId);
    r = await run(r.state, inbound('', 'image', file('image')), f);
    r = await run(r.state, inbound('1'), f);
    assert.equal(r.state.stage, 'consent');
    r = await run(r.state, inbound('', 'voice', file('voice')), f);
    assert.equal(text(r), copy.VOICE_NEEDS_CONSENT); noAi(f); assert.equal(f.calls.length, 0);
    r = await run(r.state, inbound('موافق'), f);
    assert.equal(r.state.stage, 'card'); assert.equal(count(f, 'claimExtraction'), 1); assert.equal(count(f, 'extractCv'), 1);
    const parts = f.calls.find((c) => c.name === 'extractCv')!.args[0] as { fileId: string }[];
    assert.equal(parts[0].fileId, pdf.fileId); assert.equal(parts.length, 1);
    assert.equal(r.consents[0].decision, 'granted');
  }
  for (const stage of ['new', 'routing', 'consent'] as const) for (const kind of ['pdf', 'image', 'voice'] as const) {
    const f = fake(); const s = initialFunnelState({ nowMs: 0 }); s.stage = stage;
    await run(s, inbound('', kind, file(kind)), f); assert.equal(f.calls.length, 0);
  }
  for (const stage of ['new', 'routing'] as const) for (const no of ['مش محتاج منكم شغل', 'لا شكرا مش عايز شغل']) {
    const f = fake(), r = await run(state(stage), inbound(no), f);
    assert.equal(text(r), copy.JOB_SEARCH_DONE, `${stage}: ${no}`); assert.equal(r.handoff, null); assert.equal(count(f, 'suggestJobs'), 0);
  }
  {
    const f = fake(); let r = await run(initial, inbound('', 'pdf', file('pdf')), f);
    const ids = r.state.cvParts.map((p) => p.fileId);
    r = await run(r.state, inbound('1'), f); r = await run(r.state, inbound('٢'), f);
    assert.equal(r.state.stage, 'refused'); assert.deepEqual(r.purgeFileIds, ids); assert.deepEqual(r.state.cvParts, []);
    assert.equal(text(r), copy.CONSENT_REFUSED); assert.equal(f.calls.length, 0);
    r = await run(r.state, inbound('', 'pdf', file('pdf')), f); assert.equal(text(r), copy.REFUSED_HINT);
    r = await run(r.state, inbound('hello'), f); assert.ok(text(r).includes(copy.REFUSED_HINT));
    r = await run(r.state, inbound('موافق'), f); assert.equal(r.state.stage, 'awaiting_cv');
  }
  console.log('✓ consent precedes all processing; refusals purge pending files and allow explicit re-consent');

  for (const [entry, reason] of [['2', 'cv_request'], ['لينكدإن', 'linkedin_request'], ['معنديش CV', 'no_cv'], ['الاتنين', 'both'], ['بكام', 'price_cv'], ['عايز اعمل cv وادور على شغل', 'mixed']] as const) {
    const f = fake(); const s = state('routing'); s.cvParts = [{ kind: 'pdf', fileId: 'pending', mimeType: 'application/pdf', bytes: 10, pages: 1, text: null, inboundId: 'x', atMs: 0 }];
    const r = await run(s, inbound(entry), f);
    assert.equal(r.handoff?.reason, reason); assert.equal(r.state.owner, 'human'); assert.equal(text(r), copy.HANDOFF_CV_ON_SHIFT);
    assert.deepEqual(r.purgeFileIds, ['pending']); assert.equal(r.state.cvParts.length, 0);
  }
  {
    const f = fake(); let r = await run(initial, inbound('السلام عليكم'), f);
    assert.equal(text(r), copy.ROUTING_QUESTION);
    r = await run(r.state, inbound('1'), f); assert.equal(text(r), copy.ASK_JOB_SEARCH);
    r = await run(initial, inbound('بدور على شغل'), f); assert.equal(r.state.stage, 'job_search');
    r = await run(initial, inbound('', 'voice', file('voice')), f); assert.ok(text(r).startsWith(copy.WRITE_PLEASE)); noAi(f);
    r = await run(initial, inbound('anything', 'text', null, true), f);
    assert.equal(r.handoff?.reason, 'ad_lead'); assert.equal(r.replies.length, 0); assert.ok(r.events.some((e) => e.name === 'ad_lead'));
    r = await run(r.state, inbound('عايز شغل'), f); assert.equal(r.replies.length, 0); assert.equal(r.events.length, 0);
    r = await run(r.state, inbound('امسح بياناتي'), f); assert.equal(r.erase, true);
    const human = state('card'); human.owner = 'human';
    r = await run(human, inbound('وقف'), f); assert.equal(text(r), copy.STOPPED); assert.equal(r.state.stage, 'stopped');
  }
  // Campaign 2026-12-22, second read: near home is not home work; a glued number, a detail and «تفاصيل» after the list.
  {
    for (const near of ['عايزه شغل قريبا من البيت', 'شغل قريب من بيتي', 'لا مش من البيت']) assert.equal(grammar.homeJob(near), false, near);
    for (const home of ['شغل من البيت', 'عايز اشتغل من المنزل', 'اونلاين']) assert.equal(grammar.homeJob(home), true, home);
    assert.equal(grammar.yesNo('1موافق'), 'yes'); assert.equal(grammar.yesNo('2مش موافق'), 'no');
    assert.equal(grammar.cardReply('1صح'), 'confirm'); assert.equal(grammar.cardReply('2عدل'), 'edit'); assert.equal(grammar.masterReply('1تمام'), 'confirm');
    assert.equal(grammar.cardCorrection('2عدل / خبرتي ٣ سنين'), 'خبرتي ٣ سنين'); assert.equal(grammar.cardCorrection('خبرتي ٣ سنين'), 'خبرتي ٣ سنين');
    for (const ask of ['ممكن اعرف يعني ايه اشتراك', 'الاشتراك ده ايه بقى بفلوس يعني', 'تفاصيل الاشتراك']) assert.equal(grammar.paywallIntent(ask), 'how', ask);
    for (const pay of ['عايز اشترك', 'اشترك', 'ازاي اشترك', 'اشتراك']) assert.equal(grammar.paywallIntent(pay), 'subscribe', pay);
    assert.equal(grammar.paywallIntent('الاشتراك بكام'), 'price');
    const f = fake(), list = await run(initial, inbound('بدور على شغل محاسب في الجيزة'), f);
    assert.ok(text(list).endsWith(copy.CONSENT_NOTICE)); assert.ok(copy.CONSENT_NOTICE.endsWith('مش موافق'), 'the choices are the last line');
    const detail = await run(list.state, inbound('انا خبره 5سنوات'), f);
    assert.equal(text(detail), copy.DETAIL_NOTED + '\n\n' + copy.CONSENT_REASK, 'the whole notice is above it already'); assert.ok(detail.state.cvDraft?.includes('5سنوات'));
    const more = await run(list.state, inbound('ممكن تفاصيل اكتر'), f);
    assert.equal(text(more), copy.LIST_DETAILS + '\n\n' + copy.CONSENT_REASK);
    assert.equal(text(await run(more.state, inbound('تمام شكرا'), f)), copy.CHAT_COURTESY + '\n\n' + copy.CONSENT_REASK);
    assert.equal((await run(more.state, inbound('1موافق'), f)).state.consent?.version, CONSENT_NOTICE_VERSION);
    const withMore = await run(list.state, inbound('موافق\nشؤون القانونيه والاداريه'), f);
    assert.equal(withMore.state.consent?.version, CONSENT_NOTICE_VERSION); assert.ok(withMore.state.cvDraft?.includes('والاداريه'));
    const offers = await run(list.state, inbound('ابعتلك ال سي في'), f);
    assert.equal(text(offers), copy.SEND_CV_HERE); assert.equal(offers.handoff, null);
    const spoken = await run((await run(initial, inbound('بدوّر على شغل'), f)).state, inbound('', 'voice', file('voice')), f);
    assert.equal(spoken.state.stage, 'consent'); assert.equal(text(spoken), copy.VOICE_NEEDS_CONSENT + '\n\n' + copy.CONSENT_NOTICE);
    assert.equal((await run(spoken.state, inbound('1'), f)).state.stage, 'awaiting_cv');
    assert.ok(text(await run(spoken.state, inbound('', 'voice', file('voice')), f)).startsWith(copy.VOICE_NEEDS_CONSENT), 'a second voice note is told why it is not heard');
    const senior = await run((await run(initial, inbound('بدوّر على شغل'), f)).state, inbound('وظيفه لسيده معاش حديثه ترغب في العمل بصحة جيدة ولياقة بدنيه وخبره شؤون اداريه وعلاقات إنسانية نطاق مدينه نصر'), f);
    assert.equal(senior.state.jobSearch?.field?.track, 'hr_admin', 'a long description of the wanted job is not a company post');
    const anyHome = await run(initial, inbound('بدور على شغل من البيت'), f);
    assert.equal((await run(anyHome.state, inbound('انا من المنصوره'), f)).state.jobSearch?.any, true, 'home work, then only a city: any job there');
    const home = await run(initial, inbound('بدور على شغل خدمة عملاء من البيت'), f);
    assert.equal(home.state.jobSearch?.remoteOnly, true);
    assert.equal((await run(home.state, inbound('اسكندريه'), f)).state.jobSearch?.remoteOnly, undefined, 'a city after the home list asks for jobs there');
    // The consent clears the search; the wish for home work still reaches the three free matches.
    { const agreed = await run(home.state, inbound('موافق'), f); assert.equal(agreed.state.jobSearch, null); assert.equal(agreed.state.wantedRemote, true);
      const card = await run(agreed.state, inbound('خدمة عملاء خبرة سنتين من القاهرة وبعرف Excel'), f); assert.equal(card.state.stage, 'card');
      await run(card.state, inbound('صح'), f);
      assert.equal((f.calls.filter(c => c.name === 'buildPreview').at(-1)!.args[1] as { remoteOnly?: boolean }).remoteOnly, true); }
  }
  {
    const f = fake();
    const opening = await run(initial, inbound('بدوّر على شغل'), f);
    assert.equal(text(opening), copy.HELLO + '\n' + copy.ASK_JOB_SEARCH);
    { // A word of the list they did not understand names the field; «شوفلي حاجة مناسبة» is any job.
      const g = fake(), listed = await run(opening.state, inbound('شغل'), g), place = await run(listed.state, inbound('المنصورة'), g);
      await run(place.state, inbound('ممكن يكون مشتريات ومخازن يعني ايه'), g); assert.equal((g.calls.find(c => c.name === 'suggestJobs')!.args[0] as { field: { track: string } }).field.track, 'supply_chain');
      assert.ok(text(await run(opening.state, inbound('انا معاي شهاده ثانويه شوفلي حاجه منسبه'), g)).endsWith(copy.ASK_JOB_PLACE));
    }
    // The open question comes once; an answer that names neither field nor city gets the numbered list, a city gets the field list.
    assert.ok(!copy.ASK_JOB_SEARCH.includes('1️⃣') && copy.ASK_JOB_SEARCH.length < 110);
    for (const vague of ['شغل', 'ايه وظائف المتاحة', 'خدمات', '1', '2', 'موافق', 'تمام']) assert.equal(text(await run(opening.state, inbound(vague), f)), copy.JOB_SEARCH_HELP, vague);
    assert.equal(text(await run(opening.state, inbound('عمري ٣٩'), f)), copy.EARLY_ANSWERS.age + '\n\n' + copy.JOB_SEARCH_HELP);
    assert.ok(text(await run(opening.state, inbound('القاهرة'), f)).endsWith(copy.ASK_JOB_FIELD)); assert.ok(text(await run(opening.state, inbound('السلام عليكم'), f)).endsWith(copy.ASK_JOB_SEARCH));
    assert.deepEqual(opening.events.map(e => e.name), ['started', 'routed_job']);
    assert.equal(opening.state.processingNotice, undefined);
    const field = await run(opening.state, inbound('محاسب'), f);
    const privacy = copy.SEARCH_PRIVACY + '\n\n';
    assert.equal(text(field), privacy + copy.ASK_JOB_PLACE);
    const place = await run(opening.state, inbound('من الجيزة'), f);
    {
      // Campaign 2026-12-22: a fee question mid-search is answered, not met with the city question again.
      const fee = await run(field.state, inbound('معلش فى اى رسوم هتتقدم'), fake());
      assert.ok(text(fee).startsWith(copy.FREE_EXPLAINED), text(fee)); assert.equal(fee.handoff, null);
      assert.equal(fee.state.stage, 'job_search');
      const trial = fake(); trial.services.offerTerms = async () => OFFER;
      for (const said of ['هدفع فلوس؟', 'بفلوس ولا ايه', 'بدون دفع اشتراك']) {
        const free = await run(field.state, inbound(said), trial);
        assert.ok(text(free).startsWith(copy.FREE_EXPLAINED + '\nجرّب أسبوع بـ250 جنيه.'), `${said}: ${text(free)}`);
        assert.equal(free.handoff, null); assert.equal(free.state.stage, 'job_search');
      }
      for (const said of ['أدفع كام', 'هيكلفني كام', 'كام في الشهر']) assert.equal(grammar.paywallIntent(said), 'price', said);
      assert.notEqual(grammar.paywallIntent('المرتب كام في الشهر'), 'price');
      assert.notEqual(grammar.paywallIntent('عايزة خدمة عملاء من البيت بس وبدون دفع اشتراك'), 'subscribe');
    }
    {
      // Campaign 2026-12-22: «أي حاجة» searches the fields that take beginners instead of asking again.
      const g = fake(), anything = await run(place.state, inbound('اي حاجه'), g);
      assert.equal((g.calls.at(-1)!.args[0] as { any?: boolean }).any, true); assert.equal(anything.handoff, null);
      assert.ok(text(anything).endsWith(copy.CONSENT_NOTICE));
      // Care, teaching and law are outside the fields: the talent referral plus the fields Sanad has, never a dead handoff.
      for (const job of ['تمريض', 'مدرس لغه', 'محامي', 'التمريض']) {
        const outside = await run(place.state, inbound(job), fake());
        assert.equal(outside.handoff, null, job); assert.equal(outside.state.stage, 'job_search');
        assert.ok(text(outside).startsWith(copy.talentReferralAr('cv')), job); assert.ok(text(outside).endsWith(copy.TRY_ANOTHER_FIELD));
        assert.equal(text(await run(outside.state, inbound(job), fake())), copy.OUTSIDE_AGAIN);
        assert.equal((await run(outside.state, inbound('1'), fake())).state.jobSearch?.offeredFor, 'accounting', 'the menu number works after it');
      }
      assert.equal((await run(place.state, inbound('الامن الصناعي'), fake())).state.jobSearch?.offeredFor, 'engineering');
    }
    assert.equal(text(place), privacy + copy.ASK_JOB_FIELD);
    assert.equal(count(f, 'suggestJobs'), 0);
    const listed = (items: Parameters<typeof copy.jobSuggestionsAr>[0]) => [copy.jobSuggestionsAr(items), copy.NEXT_STEP_FREE, copy.CONSENT_NOTICE].join('\n\n');
    const searches = [
      await run(field.state, inbound('الجيزة'), f),
      await run(place.state, inbound('محاسب'), f),
      await run(opening.state, inbound('محاسب من الجيزة'), f),
      await run(initial, inbound('بدور على شغل محاسب في الجيزة'), f),
      await run(initial, inbound('أنا محاسب من الجيزة وخبرتي ٣ سنين'), f),
    ];
    for (const [index, result] of searches.entries()) {
      assert.equal(result.state.jobSearch?.offeredFor, 'accounting');
      assert.equal(result.state.preview, null); assert.equal(result.state.profile, null);
      assert.equal(result.state.consent, null); assert.deepEqual(result.consents, []);
      assert.equal(text(result), (index > 2 ? copy.HELLO + '\n' : '') + listed(preview.items));
      assert(!text(result).replace(copy.PRIVACY_URL, '').includes('https'), 'the privacy page is the only link'); assert(!/^\d\./mu.test(text(result)), 'no list numbers: «1» is the consent answer');
      // The consent question came in the same message: one «موافق» / «1» after it is enough.
      const agreed = await run(result.state, inbound(index % 2 ? '1' : 'موافق'), fake());
      assert.equal(agreed.consents[0]?.decision, 'granted'); assert.equal(agreed.state.jobSearch, null);
      assert.equal(agreed.state.stage, 'awaiting_cv'); assert.equal(text(agreed), copy.ASK_EXPERIENCE);
    }
    assert.equal(count(f, 'suggestJobs'), 5);
    for (const call of f.calls) assert.deepEqual(call.args, [{ field: { track: 'accounting', roleId: 'acc_general' },
      place: { governorate: 'giza', metro: 'greater_cairo' } }]);
    const erased = await eraseAsked(field.state, f);
    assert.equal(erased.state.jobSearch, null); assert(erased.erase);
    // The new line names «امسح بياناتي» for erasure, so «مش موافق» only refuses the analysis and the search goes on.
    for (const answer of ['مش موافق', '2', 'لا']) {
      const refused = await run(searches[4].state, inbound(answer), f);
      assert.ok(!refused.erase, answer); assert.equal(refused.state.stage, 'job_search'); assert.equal(refused.consents[0]?.decision, 'refused');
      assert.equal(text(refused), copy.SEARCH_CONSENT_REFUSED);
      assert.equal((await run(refused.state, inbound('موافق'), fake())).consents[0]?.decision, 'granted');
    }
    // A state from before 2026-12-22 was promised that «مش موافق» erases; that promise still holds.
    const promised = structuredClone(searches[4].state); promised.jobSearch!.noticeAtMs = 1;
    for (const answer of ['مش موافق', 'مش موافقة', 'أنا مش موافق', 'غير موافق', 'مش موافق على استخدام بياناتي']) {
      const withdrawn = await run(promised, inbound(answer), f);
      assert.equal(withdrawn.erase, true, answer); assert.equal(withdrawn.state.stage, 'erased');
      assert.equal(withdrawn.state.jobSearch, null); assert.equal(text(withdrawn), copy.ERASED);
    }
    for (const answer of ['مش موافق؟', 'مش موافق على السعر', 'لا', '٢', 'مش دلوقتي']) {
      assert.ok(!(await run(field.state, inbound(answer), f)).erase, answer);
    }
    assert.ok(!(await run(opening.state, inbound('مش موافق'), f)).erase);
    for (const ad of ['مطلوب محاسب في الجيزة', 'محاسب في الجيزة؟']) {
      assert.equal((await run(initial, inbound(ad), f)).state.stage, 'routing');
    }
    const fileTurn = await run(place.state, inbound('', 'pdf', file('pdf')), f);
    assert.equal(text(fileTurn), copy.CONSENT_NOTICE); assert.equal(fileTurn.state.cvParts.length, 1);
    f.services.suggestJobs = async () => [];
    const empty = await run(field.state, inbound('أسوان'), f);
    assert.equal(text(empty), copy.jobSuggestionsAr([]) + '\n' + copy.ANOTHER_SEARCH); assert.equal(empty.state.jobSearch?.offeredFor, undefined);
    // Campaign 2026-12-22: another city after the list keeps the field and searches again.
    f.services.suggestJobs = async (query) => { f.calls.push({ name: 'suggestJobs', args: [query] }); return preview.items; };
    const before = f.calls.length;
    const again = await run(empty.state, inbound('طيب في القاهرة'), f);
    assert.equal(text(again), listed(preview.items));
    assert.deepEqual(f.calls.at(-1)?.args, [{ field: { track: 'accounting', roleId: 'acc_general' },
      place: { governorate: 'cairo', metro: 'greater_cairo' } }]);
    assert.equal(f.calls.length, before + 1);
    // Campaign 2026-12-22: «ترجم بالعربي» on the list is answered, not counted toward a handoff.
    for (const ask of ['ترجم بالعربي', 'مش بالانجليزي ياريت عربي']) {
      const tr = await run(again.state, inbound(ask), f);
      assert.equal(text(tr), copy.JOB_TITLES_AS_POSTED + '\n\n' + copy.CONSENT_REASK); assert.equal(tr.handoff, null);
      assert.equal(tr.state.jobSearch?.arabicOnly, true); assert.equal(tr.state.unknownCount, 0);
    }
    f.services.suggestJobs = async () => [];
    const declined = await run(empty.state, inbound('مش مهتم'), f);
    assert.equal(text(declined), copy.JOB_SEARCH_DONE); assert.deepEqual(declined.consents, []);
    const notice = await run(empty.state, inbound('كمّل'), f);
    assert.equal(text(notice), copy.CONSENT_NOTICE); assert.equal(notice.state.consent, null);
    assert.deepEqual(notice.events.map(e => e.name), ['consent_asked']);
    assert.ok(text(notice).length < 280, 'short enough to be read: the page has the rest');
    assert.ok(text(notice).includes('على سيرفرات خارجية'));
    assert.ok(!text(notice).includes('مصر'));
    assert.equal((await run(notice.state, inbound('موافق'), f)).state.stage, 'awaiting_cv');
    {
      // Campaign 2026-12-21: an answer typed before the notice arrived re-asks, but the re-ask keeps the
      // delivered notice, so the next answer after it is granted instead of looping into a handoff.
      const sent = notice.state.processingNotice?.sentAtMs; assert.ok(sent != null);
      const early: FunnelInput = { kind: 'inbound', message: { id: 'early', atMs: sent - 1, text: 'موافق', kind: 'text', file: null }, adLead: false };
      // Out-of-order delivery: step directly, since run() asserts arrival order.
      const reask = await step(notice.state, early, f.services); deliverTestQuestions(reask, early);
      assert.equal(text(reask), copy.CONSENT_NOTICE); assert.equal(reask.state.consent, null);
      assert.equal(reask.state.processingNotice?.firstSentAtMs, sent, 'the re-send keeps the first delivery time');
      const again = await run(reask.state, inbound('1'), f);
      assert.equal(again.state.stage, 'awaiting_cv'); assert.equal(again.handoff, null); assert.equal(again.consents.length, 1);
    }
    {
      // Campaign 2026-12-22: the first list went out after a second one was queued. Its notice is the same question, so
      // «1» typed under it is a yes; it used to bring the notice three more times.
      const queued = structuredClone(notice.state); const asked = queued.processingNotice!;
      queued.processingNotice = { atMs: asked.atMs, inboundId: 'second-list', index: 0, version: asked.version };
      const later = asked.sentAtMs! + 5;
      assert.deepEqual(questionDispatchPatch(queued, 'first-list', 0, later, 'ref-1', 'قايمة'), {}, 'another text proves nothing');
      const patch = questionDispatchPatch(queued, 'first-list', 0, later, 'ref-1', 'قايمة\n\n' + copy.CONSENT_NOTICE);
      queued.processingNotice = patch['state.processingNotice']!;
      assert.equal(queued.processingNotice.firstSentAtMs, later); assert.deepEqual(queued.processingNotice.priorRefs, ['ref-1']);
      const yes = (atMs: number): FunnelInput => ({ kind: 'inbound', message: { id: 'yes', atMs, text: '1', kind: 'text', file: null }, adLead: false });
      const early = await step(queued, yes(later - 1), f.services); assert.equal(early.state.consent, null, 'before the first copy it is still not an answer');
      const granted = await step(queued, yes(later + 1), f.services); assert.equal(granted.consents.length, 1); assert.equal(granted.state.stage, 'awaiting_cv');
      // A second identical copy arriving later adds its reference, so a quote of either is an answer; the first time stays.
      const third = questionDispatchPatch(queued, 'other-list', 0, later + 9, 'ref-2', copy.CONSENT_NOTICE)['state.processingNotice']!;
      assert.equal(third.firstSentAtMs, later); assert.deepEqual(third.priorRefs, ['ref-1', 'ref-2']);
      // … nor does a late copy move the time of a question that was itself delivered.
      assert.equal(questionDispatchPatch({ ...queued, processingNotice: { ...asked } }, 'other-list', 0, later + 9, 'ref-2', copy.CONSENT_NOTICE)['state.processingNotice']!.firstSentAtMs, asked.sentAtMs);
      // The short notice does not stand for the full details they asked for; the details do stand for the short notice.
      const bare = { ...queued, processingNotice: { atMs: asked.atMs, inboundId: 'second-list', index: 0, version: asked.version + '-details' } };
      assert.deepEqual(questionDispatchPatch(bare, 'first-list', 0, later, 'ref-1', copy.CONSENT_NOTICE), {});
      bare.processingNotice.version = asked.version!; assert.ok(questionDispatchPatch(bare, 'first-list', 0, later, 'ref-1', copy.CONSENT_DETAILS)['state.processingNotice']);
      // A copy triggered before «امسح بياناتي» and still on the wire proves nothing to whoever starts again.
      const again = { ...bare, erasureRequestedAtMs: later - 2 };
      assert.deepEqual(questionDispatchPatch(again, 'first-list', 0, later, 'ref-1', copy.CONSENT_NOTICE, false), {});
      assert.ok(questionDispatchPatch(again, 'first-list', 0, later, 'ref-1', copy.CONSENT_NOTICE, true)['state.processingNotice']);
    }
    // Codex review 2026-12-23: the fields menu reached them after the consent notice, so «1» picks accounting; it is no consent.
    {
      const both = structuredClone(again.state), at = both.processingNotice!.sentAtMs!; assert.equal(both.stage, 'job_search');
      both.jobSearch = { ...both.jobSearch, menu: { atMs: at - 1, inboundId: 'menu', index: 0, sentAtMs: at + 2 } };
      const one = (atMs: number): FunnelInput => ({ kind: 'inbound', message: { id: 'one', atMs, text: '1', kind: 'text', file: null }, adLead: false });
      const pick = await step(both, one(at + 3), f.services);
      assert.equal(pick.state.consent, null); assert.deepEqual(pick.consents, []); assert.equal(pick.state.stage, 'job_search');
      // A second copy of the notice delivered after they typed changes nothing about what they answered.
      both.processingNotice = { ...both.processingNotice!, firstSentAtMs: at, sentAtMs: at + 10 };
      assert.deepEqual((await step(both, one(at + 3), f.services)).consents, []);
      both.jobSearch!.menu!.sentAtMs = at - 1;
      assert.equal((await step(both, one(at + 3), f.services)).consents.length, 1, 'the notice came last');
    }
    // Campaign 2026-12-21: «موافق» and «1» on two lines is one yes, never an unknown that pages a human.
    for (const both of ['موافق\n1', '1\nموافق', 'موافق 1']) {
      const r = await run(notice.state, inbound(both), f);
      assert.equal(r.state.stage, 'awaiting_cv'); assert.equal(r.handoff, null); assert.equal(r.consents.length, 1);
    }
    assert.equal((await run(notice.state, inbound('مش موافق\n2'), f)).state.stage, 'refused');
    // A request to explain gets the details; a second confused turn reaches a human instead of looping.
    for (const question of ['ممكن توضيح اكتر', 'تفاصيل اكثر', 'مش فاهم', 'ممكن تفاصيل']) {
      const details = await run(notice.state, inbound(question), f);
      assert.equal(text(details), copy.CONSENT_DETAILS); assert.equal(details.state.consent, null);
      assert.equal(details.state.stage, 'consent'); assert.equal(details.handoff, null);
      assert.equal((await run(details.state, inbound('1'), f)).state.stage, 'awaiting_cv');
    }
    {
      const once = await run(notice.state, inbound('ممكن توضيح اكتر'), f);
      assert.equal((await run(once.state, inbound('اشرحلي'), f)).handoff?.reason, 'unclassified');
      // Canned help/how wording never escalates (audit I5), even repeated.
      const help = await run(once.state, inbound('مش فاهم'), f);
      assert.equal(help.handoff, null); assert.equal(text(help), copy.CONSENT_DETAILS);
      assert.equal((await run(help.state, inbound('يعني ايه'), f)).handoff, null);
    }
    for (const question of ['خصوصية', 'الخصوصية', 'تفاصيل', 'موافق على إيه؟', 'عايز تفاصيل الخصوصية', 'ايه الخصوصية دي']) {
      const details = await run(notice.state, inbound(question), f);
      assert.equal(text(details), copy.CONSENT_DETAILS); assert.equal(details.state.consent, null);
      assert.equal(details.consents.length, 0); assert.equal(details.state.stage, 'consent');
      const decision = await run(details.state, inbound('٢'), f);
      assert.equal(decision.state.stage, 'refused'); assert.equal(decision.consents[0].version, 'consent-v5-details');
      assert.equal((await run(details.state, inbound('1'), f)).consents[0].version, 'consent-v5-details');
    }
    // Campaign 2026-12-23: «للتفاصيل اكتب «خصوصية»» and «لإيقافها اكتب «وقف»» were read as orders. Nothing is quoted as the thing to write,
    // and after the yes the details end with the step they were on.
    for (const shown of [copy.CONSENT_NOTICE, copy.EARLY_FILE_NOTICE, copy.PRIVACY_DETAILS]) assert.ok(!/[«»]/u.test(shown), shown);
    for (const disclosed of ['سيرفرات خارجية', 'الخصوصية']) for (const shown of [copy.CONSENT_NOTICE, copy.EARLY_FILE_NOTICE]) assert.ok(shown.includes(disclosed));
    for (const disclosed of ['Google', 'سيرفرات خارجية', 'كلمة وقف', '٩٠ يوم', 'نمسح بياناتك', '٣٠ يوم']) assert.ok(copy.PRIVACY_DETAILS.includes(disclosed), disclosed);
    {
      const after = await run(state('awaiting_cv'), inbound('خصوصية'), f);
      assert.equal(text(after), copy.PRIVACY_DETAILS_JOBS_ONLY + '\n\n' + copy.ASK_CV); assert.equal(after.state.stage, 'awaiting_cv');
      const card = state('card'); card.profile = structuredClone(extracted); assert.ok(text(await run(card, inbound('خصوصيه'), f)).endsWith(copy.CARD_REASK));
      assert.equal(text(await run(state('job_search'), inbound('خصوصية'), f)), copy.PRIVACY_DETAILS_JOBS_ONLY + '\n\n' + copy.ASK_JOB_SEARCH);
      const teacher = await run({ ...state('job_search'), jobSearch: null }, inbound('مدرس خصوصي'), f); assert.ok(!text(teacher).includes('مقدّمي خدمة زي Google'));
    }
    { // Codex review 9. «عايز تمسحوا بياناتي» is confirmed; a yes with more under it is no consent; and it is heard after «وقف» too.
      const asked = await run(notice.state, inbound('عايز تمسحوا بياناتي'), f); assert.equal(text(asked), copy.CONFIRM_ERASURE); assert.equal(asked.state.stage, 'confirming_control');
      const mixed = await run(asked.state, inbound('1\nدلوقتي'), f); assert.equal(text(mixed), copy.CONFIRM_ERASURE_AGAIN); assert.equal(mixed.state.consent, null); assert.equal(mixed.consents.length, 0);
      assert.equal((await run(mixed.state, inbound('امسح بياناتي'), f)).state.stage, 'erased');
      const stopped = await run(notice.state, inbound('وقف'), f), heard = await run(stopped.state, inbound('عايز تمسحوا بياناتي'), f);
      assert.equal(text(heard), copy.ERASE_WHILE_STOPPED); assert.equal(heard.state.stage, 'stopped');
      assert.equal((await run(heard.state, inbound('امسح بياناتي'), f)).state.stage, 'erased');
    }
    const old = state('consent'); old.consent = null;
    assert.equal((await run(old, inbound('موافق'), f)).consents[0].version, 'consent-v2');
    const priceService = fake({ price: '٣٠٠ جنيه' });
    const price = await run(empty.state, inbound('بكام'), priceService);
    assert.deepEqual(priceService.calls[0].args, ['accounting']); assert.ok(text(price).includes('٣٠٠ جنيه'));
    for (const question of ['الخدمة بفلوس؟', 'هو ده بفلوس؟', 'هل لازم اشترك؟', 'مش عايز اشترك']) {
      const free = await run(notice.state, inbound(question), f);
      assert.ok(text(free).includes(copy.FREE_EXPLAINED)); assert.equal(free.state.stage, 'consent');
      assert.equal(free.consents.length, 0); assert.equal(free.handoff, null);
    }
    noAi(f);
  }
  {
    const f = fake({ availability: 'used' }); const s = state('consent'); s.consent = null;
    const r = await run(s, inbound('موافق'), f);
    assert.equal(text(r), copy.PREVIEW_USED_BEFORE + '\n' + copy.PITCH);
    assert.equal(r.state.stage, 'paywall'); assert.equal(r.state.awaiting, 'pitch'); noAi(f);
  }
  console.log('✓ routing, CV handoffs, ad leads, human ownership and used previews');

  {
    const f = fake(); let r = await run(state(), inbound('', 'image', file('image')), f);
    assert.equal(text(r), copy.PHOTO_ACK); assert.equal(r.state.stage, 'collecting'); noAi(f);
    r = await run(r.state, inbound('١'), f); assert.equal(r.state.stage, 'card');
    assert.equal((f.calls.find((c) => c.name === 'extractCv')!.args[0] as unknown[]).length, 1);
  }
  {
    const f = fake(); let s = state();
    for (let n = 0; n < 3; n++) s = (await run(s, inbound('', 'image', file('image')), f)).state;
    assert.equal(s.stage, 'card'); assert.equal(count(f, 'extractCv'), 1);
    assert.equal((f.calls.find((c) => c.name === 'extractCv')!.args[0] as unknown[]).length, 3);
  }
  {
    const f = fake(); let r = await run(state(), inbound('', 'image', file('image')), f);
    r = await run(r.state, inbound('؟'), f); assert.equal(text(r), copy.COLLECT_HINT);
    r = await run(r.state, inbound('؟'), f); assert.equal(r.state.stage, 'collecting'); assert.equal(text(r), copy.COLLECT_HINT); assert.equal(r.handoff, null);
    const voice = fake(); await run(state(), inbound('', 'voice', file('voice')), voice);
    const parts = voice.calls.find((c) => c.name === 'extractCv')!.args[0] as { kind: string }[];
    assert.equal(parts[0].kind, 'voice_transcript');
  }
  for (const [kind, patch, expected] of [
    ['pdf', { bytes: 6 * 1024 * 1024 }, copy.PDF_TOO_BIG], ['pdf', { pages: 5 }, copy.PDF_TOO_MANY_PAGES],
    ['pdf', { pages: null }, copy.FILE_UNREADABLE], ['image', { bytes: 6 * 1024 * 1024 }, copy.IMAGE_TOO_BIG],
    ['voice', { durationBoundSec: null }, copy.VOICE_FORMAT], ['voice', { durationBoundSec: 150 }, copy.VOICE_TOO_LONG],
  ] as const) {
    const f = fake(); const upload = file(kind, patch); const r = await run(state(), inbound('', kind, upload), f);
    assert.equal(text(r), expected); assert.equal(f.calls.length, 0);
    assert.deepEqual(r.purgeFileIds, [upload.fileId]);
  }
  {
    const f = fake(); const s = state(); s.synthetic = true;
    assert.equal(text(await run(s, inbound('', 'pdf', file('pdf')), f)), copy.FILE_UNSUPPORTED);
    assert.equal(text(await run(s, inbound('', 'voice', file('voice')), f)), copy.WRITE_PLEASE); noAi(f);
    await run(s, inbound(SYNTHETIC_CVS[0].text), f);
    assert.deepEqual(f.calls.find((c) => c.name === 'extractCv')?.args[1], { pool: 'free', dataClass: 'public' });
  }
  for (const stage of ['awaiting_cv', 'collecting'] as const) {
    for (const cv of SYNTHETIC_CVS) {
      assert.equal(isSyntheticFixtureText(` \n${cv.text}\n `), true);
      const f = fake(); const s = state(stage); s.synthetic = true;
      const r = await run(s, inbound(` \n${cv.text}\n `), f);
      assert.equal(r.state.stage, 'card'); assert.equal(count(f, 'extractCv'), 1);
      assert.deepEqual(f.calls.find(c => c.name === 'extractCv')?.args[1], { pool: 'free', dataClass: 'public' });
    }
    for (const content of [
      'أنا محاسب بخبرة أربع سنين وبعرف Excel وOdoo وساكن في القاهرة',
      SYNTHETIC_CVS[0].text + '\nبيانات إضافية', SYNTHETIC_CVS[0].text.replace('أحمد تجريبي', 'اسم مختلف'),
      SYNTHETIC_CVS[1].text.slice(1),
    ]) {
      assert.equal(isSyntheticFixtureText(content), false);
      const f = fake(); const s = state(stage); s.synthetic = true;
      const r = await run(s, inbound(content), f);
      assert.equal(text(r), copy.SYNTHETIC_FIXTURES_ONLY); assert.equal(r.state.stage, stage);
      assert.deepEqual(r.state.cvParts, s.cvParts); assert.equal(r.state.unknownCount, s.unknownCount); noAi(f);
    }
  }
  assert.equal(isSyntheticFixtureText(''), false);
  for (const stage of ['card', 'editing'] as const) {
    const f = fake(); const s = state(stage); s.synthetic = true;
    const r = await run(s, inbound('خبرتي ست سنين'), f);
    assert.equal(r.state.stage, 'card'); assert.equal(count(f, 'applyCorrection'), 1);
    assert.deepEqual(f.calls.find(c => c.name === 'applyCorrection')?.args[2], { pool: 'free', dataClass: 'customer' });
  }
  {
    const f = fake(); const r = await run(state(), inbound('أنا محاسب بخبرة أربع سنين وبعرف Excel وOdoo وساكن في القاهرة'), f);
    assert.equal(r.state.stage, 'card'); assert.equal(count(f, 'extractCv'), 1);
  }
  sanadLog.info('test', 'Synthetic CVs require exact built-in fixtures; customer CVs and short corrections still work');

  // Ignored/rejected files are purged even on the engine's early-return paths.
  for (const stage of ['refused', 'stopped', 'active', 'onboarding'] as const) {
    const f = fake(); const upload = file('pdf'); const s = state(stage);
    if (stage === 'onboarding') s.onboarding = { step: 'salary', retries: 0, answers: {} };
    const r = await run(s, inbound('', 'pdf', upload), f);
    assert.deepEqual(r.purgeFileIds, [upload.fileId]); noAi(f);
  }
  for (const kind of ['pdf', 'image', 'voice'] as const) {
    const f = fake(); const s = state(); s.synthetic = true; const upload = file(kind);
    const r = await run(s, inbound('', kind, upload), f);
    assert.deepEqual(r.purgeFileIds, [upload.fileId]); noAi(f);
  }
  {
    const s = state('collecting');
    s.cvParts = Array.from({ length: 3 }, (_, i) => ({ kind: 'image', fileId: `kept-${i}`, mimeType: 'image/jpeg',
      bytes: 100, pages: null, text: null, inboundId: `old-${i}`, atMs: 1 }));
    const f = fake(); const fourth = file('image');
    const r = await run(s, inbound('', 'image', fourth), f);
    assert.deepEqual(r.purgeFileIds, [fourth.fileId]); assert.deepEqual(r.state.cvParts, s.cvParts); noAi(f);
  }
  for (const command of ['وقف', 'امسح بياناتي'] as const) {
    const upload = file('pdf'); const f = fake();
    const r = await run(state(), inbound(command, 'pdf', upload), f);
    assert.deepEqual(r.purgeFileIds, [upload.fileId]); noAi(f);
  }
  {
    const upload = file('pdf'); const s = state('collecting');
    s.cvParts = [{ kind: 'pdf', fileId: upload.fileId, mimeType: 'application/pdf', bytes: 100,
      pages: 1, text: null, inboundId: 'old', atMs: 1 }];
    const asked = await run(s, inbound('امسح بياناتي', 'pdf', upload), fake());
    assert.deepEqual(asked.purgeFileIds, [], 'their pages stay until they answer');
    const r = await run(asked.state, inbound('امسح بياناتي', 'pdf', upload), fake());
    assert.deepEqual(r.purgeFileIds, [upload.fileId], 'purge ids are deduplicated');
    const empty = await run(state(), inbound('', 'pdf', file('pdf', { fileId: '', pages: 5 })), fake());
    assert.deepEqual(empty.purgeFileIds, [], 'uploads without a stored id need no purge');
  }
  {
    const upload = file('voice'); const f = fake({ voice: { ok: false, error: 'unavailable' } });
    const r = await run(state(), inbound('', 'voice', upload), f);
    assert.deepEqual(r.purgeFileIds, [upload.fileId]); assert.equal(count(f, 'transcribe'), 1);
    const rejected = file('pdf');
    const failed = await run(state(), inbound('', 'pdf', rejected), fake({ extract: [{ ok: false, error: 'not_cv' }] }));
    assert.deepEqual(failed.purgeFileIds, [rejected.fileId], 'unsuccessful extraction does not count as consumption');
  }
  // Keep (a) pending CV parts, (b) successfully consumed files, (c) a new handoff, (d) human ownership.
  {
    const upload = file('pdf'); const s = state('consent'); s.consent = null; const f = fake();
    const r = await run(s, inbound('', 'pdf', upload), f);
    assert.equal(r.state.cvParts[0].fileId, upload.fileId); assert.deepEqual(r.purgeFileIds, []); noAi(f);
  }
  {
    const upload = file('pdf');
    const r = await run(state(), inbound('', 'pdf', upload), fake({ extract: [
      { ok: false, error: 'invalid_output' }, { ok: true, profile: extracted },
    ] }));
    assert.equal(r.state.stage, 'card'); assert.deepEqual(r.state.cvParts, []); assert.deepEqual(r.purgeFileIds, []);
    const voice = file('voice');
    const transcribed = await run(state(), inbound('', 'voice', voice), fake({ extract: [{ ok: false, error: 'not_cv' }] }));
    assert.deepEqual(transcribed.state.cvParts, []); assert.equal(transcribed.handoff, null);
    assert.deepEqual(transcribed.purgeFileIds, [], 'successful transcription counts even if later extraction rejects');
  }
  {
    const upload = file('image'); const f = fake();
    const r = await run({ ...state('paywall'), payment: { awaitingReceipt: true, screenshotAsked: false } }, inbound('', 'image', upload), f);
    assert.ok(r.handoff); assert.deepEqual(r.state.cvParts, []); assert.deepEqual(r.purgeFileIds, []); noAi(f);
    const s = state('active'); s.owner = 'human';
    const human = await run(s, inbound('', 'pdf', file('pdf')), fake());
    assert.equal(human.handoff, null); assert.equal(human.state.owner, 'human'); assert.deepEqual(human.purgeFileIds, []);
  }
  sanadLog.info('test', 'Rejected and ignored inbound attachments purge immediately; all four retention exceptions are preserved');
  console.log('✓ photo collection, file/audio limits and synthetic data isolation');

  {
    const f = fake();
    const start = await run(initial, inbound('بدوّر على شغل'), f);
    const nurse = await run(start.state, inbound('ممرضة من طنطا'), f);
    assert.equal(nurse.handoff, null); assert.ok(nurse.events.some(e => e.name === 'outside_field'));
    assert.equal(text(nurse), copy.talentReferralAr('cv') + '\n\n' + copy.TRY_ANOTHER_FIELD);
    assert.equal(nurse.state.consent, null); noAi(f);
    const supported = await run(start.state, inbound('مبيعات في القاهرة'), f);
    assert(!text(supported).includes(copy.TALENT_LINK));
    const unclear = await run(start.state, inbound('مش متأكد'), f);
    assert.ok(!text(unclear).includes(copy.TALENT_LINK));
    for (const kind of ['text', 'pdf', 'image', 'voice'] as const) {
      const g = fake({ extract: [{ ok: true, profile: { ...extracted, track: null, roleIds: [] } }] });
      let result = await run(state(), kind === 'text'
        ? inbound('أنا مدرس لغة عربية من المنصورة وعندي خبرة خمس سنين في التدريس')
        : inbound('', kind, file(kind)), g);
      if (kind === 'image') result = await run(result.state, inbound('1'), g);
      // Campaign 2026-12-22: outside the eight fields is a question, not a dead end with staff.
      assert.equal(result.handoff, null, kind); assert.equal(result.state.stage, 'awaiting_cv');
      const answer = text(result);
      assert.equal(answer, copy.pickFieldAr()); assert.equal(answer.split('https://cveeez.net/talent').length, 2);
      assert.ok(!answer.includes(copy.PITCH) && !answer.includes('اشترك'));
      for (const [said, track, role] of [['3', 'customer_service', 'cs_agent'], ['مخازن', 'supply_chain', 'scm_warehouse'], ['أي شغل', 'customer_service', 'cs_agent']]) {
        const picked = await run(result.state, inbound(said), g);
        assert.equal(picked.state.stage, 'card', said); assert.equal(picked.state.profile?.track, track); assert.equal(picked.state.profile?.roleIds[0], role);
        assert.equal(picked.state.fieldPick, false); assert.ok(text(picked).includes('راجع بياناتك'));
      }
      const pro = await run(result.state, inbound('8'), g);
      assert.equal(text(pro), copy.PICK_FIELD_PRO); assert.equal(pro.state.stage, 'awaiting_cv');
      assert.equal((await run(result.state, inbound('CV'), g)).handoff?.reason, 'cv_request');
    }
  }

  for (const [outcomes, expected, claims] of [
    [[{ ok: true, profile: extracted }], 'card', 1],
    [[{ ok: true, profile: { ...extracted, track: null } }], 'awaiting_cv', 1],
    [[{ ok: false, error: 'invalid_output' }, { ok: true, profile: extracted }], 'card', 2],
    [[{ ok: false, error: 'invalid_output' }, { ok: false, error: 'invalid_output' }], 'extraction_failed', 2],
  ] as [ExtractOutcome[], string, number][]) {
    const f = fake({ extract: outcomes }); const r = await run(state(), inbound('', 'pdf', file('pdf')), f);
    assert.equal(r.handoff?.reason ?? r.state.stage, expected); assert.equal(count(f, 'claimExtraction'), claims);
    if (expected === 'card') { assert.ok(text(r).includes('راجع بياناتك')); assert.ok(text(r).includes('محاسب تكاليف')); }
    if (expected === 'awaiting_cv') { assert.ok(r.state.profile); assert.equal(r.state.fieldPick, true); }
    if (expected === 'awaiting_cv') {
      // They had searched in warehouses before consent: that field is used instead of asking again.
      const wanted = state(); wanted.wantedField = { track: 'supply_chain', roleId: null };
      const none = (): ExtractOutcome[] => [{ ok: true, profile: { ...extracted, track: null } }];
      const g = fake({ extract: none() }), used = await run(wanted, inbound('', 'pdf', file('pdf')), g);
      assert.equal(used.state.stage, 'card'); assert.deepEqual(used.state.profile?.roleIds, ['scm_warehouse', 'scm_worker', 'scm_logistics']);
      const tech = state(); tech.wantedField = { track: 'engineering', roleId: null };
      assert.equal((await run(tech, inbound('', 'pdf', file('pdf')), fake({ extract: none() }))).state.fieldPick, true);
    }
  }
  {
    const f = fake({ extract: [{ ok: false, error: 'budget_exhausted' }] });
    const r = await run(state(), inbound('', 'pdf', file('pdf')), f);
    assert.equal(text(r), copy.CV_WAITING); assert.equal(r.state.stage, 'collecting'); assert.equal(r.state.cvParts.length, 1);
    assert.equal(count(f, 'releaseExtraction'), 1);
    assert.deepEqual(f.calls.find((c) => c.name === 'releaseExtraction')?.args, [{ replacement: false }]);
  }
  for (const replacement of [false, true]) {
    const f = fake({ extract: [{ ok: false, error: 'no_provider' }] }); const upload = file('pdf');
    const r = await run(state(replacement ? 'card' : 'awaiting_cv'), inbound('', 'pdf', upload), f);
    assert.equal(text(r), copy.CV_WAITING); assert.equal(r.state.stage, 'collecting'); assert.equal(r.handoff, null);
    assert.equal(r.state.cvParts[0].fileId, upload.fileId); assert.deepEqual(r.purgeFileIds, []);
    assert.equal(count(f, 'claimExtraction'), 1); assert.equal(count(f, 'extractCv'), 1);
    assert.deepEqual(f.calls.find((c) => c.name === 'releaseExtraction')?.args, [{ replacement }]);
  }
  // Only an invalid answer is retried (one more claim); an outage is never retried.
  for (const first of ['invalid_output'] as const) {
    for (const error of ['budget_exhausted', 'no_provider', 'not_cv', 'unreadable', 'invalid_output', 'unavailable'] as const) {
      const f = fake({ extract: [{ ok: false, error: first }, { ok: false, error }] }); const upload = file('pdf');
      const r = await run(state('card'), inbound('', 'pdf', upload), f);
      assert.equal(count(f, 'claimExtraction'), 2); assert.equal(count(f, 'extractCv'), 2);
      assert.deepEqual(f.calls.filter((c) => c.name === 'claimExtraction').map((c) => c.args), [[{ replacement: true }], [{ replacement: false }]]);
      // A claim is given back when its call ended in an outage (nothing produced); an invalid answer counts.
      const released = [
        ...(['budget_exhausted', 'no_provider', 'unavailable'].includes(error) ? [[{ replacement: false }]] : []),
      ];
      assert.deepEqual(f.calls.filter((c) => c.name === 'releaseExtraction').map((c) => c.args), released, `${first}→${error}`);
      if (error === 'budget_exhausted' || error === 'no_provider' || error === 'unavailable') {
        assert.equal(text(r), copy.CV_WAITING); assert.equal(r.state.stage, 'collecting'); assert.equal(r.handoff, null);
        assert.equal(r.state.cvParts[0].fileId, upload.fileId);
      } else if (error === 'not_cv' || error === 'unreadable') {
        assert.equal(text(r), error === 'not_cv' ? copy.NOT_CV : copy.FILE_UNREADABLE);
        assert.equal(r.state.stage, 'awaiting_cv'); assert.deepEqual(r.state.cvParts, []); assert.equal(r.handoff, null);
      } else {
        assert.equal(r.handoff?.reason, 'extraction_failed');
      }
    }
  }
  {
    // A provider outage neither hands off, retries nor burns the free attempt; «1» tries again later.
    const f = fake({ extract: [{ ok: false, error: 'unavailable' }] });
    const r = await run(state(), inbound('', 'pdf', file('pdf')), f);
    assert.equal(r.handoff, null); assert.equal(text(r), copy.CV_WAITING); assert.equal(r.state.stage, 'collecting');
    assert.equal(count(f, 'claimExtraction'), 1); assert.equal(count(f, 'extractCv'), 1, 'no retry after an outage');
    assert.deepEqual(f.calls.filter((c) => c.name === 'releaseExtraction').map((c) => c.args), [[{ replacement: false }]]);
    const again = await run(r.state, inbound('1'), fake());
    assert.equal(again.state.stage, 'card', 'the kept CV is extracted on «1»');
    // A replacement upload during an outage gives its replacement claim back too.
    const g = fake({ extract: [{ ok: false, error: 'unavailable' }] });
    await run(state('card'), inbound('', 'pdf', file('pdf')), g);
    assert.deepEqual(g.calls.filter((c) => c.name === 'releaseExtraction').map((c) => c.args), [[{ replacement: true }]]);
    // Invalid answer, then a refused retry claim → handoff (the invalid call counted).
    const h = fake({ extract: [{ ok: false, error: 'invalid_output' }], claims: [{ ok: true }, { ok: false, reason: 'attempts' }] });
    const failed = await run(state(), inbound('', 'pdf', file('pdf')), h);
    assert.equal(failed.handoff?.reason, 'extraction_failed'); assert.equal(count(h, 'releaseExtraction'), 0);
  }
  console.log('✓ no-provider claims are released without retry; retry outcomes share the first-outcome handling');
  for (const error of ['not_cv', 'unreadable'] as const) {
    const f = fake({ extract: [{ ok: false, error }] }); const r = await run(state(), inbound('', 'pdf', file('pdf')), f);
    assert.equal(r.state.stage, 'awaiting_cv'); assert.equal(r.state.cvParts.length, 0);
    assert.equal(text(r), error === 'not_cv' ? copy.NOT_CV : copy.FILE_UNREADABLE);
    // A typed message is not a file (campaign 2026-12-21): the reply names the message, never «الملف».
    const typed = await run(state(), inbound('هوا انا يعني كتبتلك خبراتي وبياناتي هاتعملولي انت السيرة بتاعتي ولا ايه'), fake({ extract: [{ ok: false, error }] }));
    assert.equal(typed.state.stage, 'awaiting_cv'); assert.equal(text(typed), copy.NOT_CV_TEXT); assert(!text(typed).includes('الملف'));
  }
  {
    const f = fake({ claims: [{ ok: false, reason: 'used' }] }); const r = await run(state(), inbound('', 'pdf', file('pdf')), f);
    assert.equal(r.state.stage, 'paywall'); assert.equal(count(f, 'extractCv'), 0);
  }
  for (const reason of ['attempts', 'replacements'] as const) {
    const f = fake({ claims: [{ ok: false, reason }] }); const upload = file('pdf');
    const r = await run(state('card'), inbound('', 'pdf', upload), f);
    assert.equal(r.state.stage, 'card'); assert.ok(text(r).startsWith(copy.ATTEMPTS_USED));
    assert.deepEqual(r.purgeFileIds, [upload.fileId]); assert.deepEqual(r.state.cvParts, []);
    assert.deepEqual(r.state.profile, extracted); assert.equal(count(f, 'extractCv'), 0);
    const photos = fake({ claims: [{ ok: false, reason }] }); const uploads = [file('image'), file('image')];
    let collected = await run(state('card'), inbound('', 'image', uploads[0]), photos);
    collected = await run(collected.state, inbound('', 'image', uploads[1]), photos);
    const refused = await run(collected.state, inbound('1'), photos);
    assert.deepEqual(refused.purgeFileIds, uploads.map((p) => p.fileId)); assert.deepEqual(refused.state.cvParts, []);
    assert.equal(refused.state.stage, 'card'); assert.equal(count(photos, 'extractCv'), 0);
  }
  console.log('✓ extraction outcomes, bounded retry, attempt claims and budget release');
  {
    // #122: with a trial on sale the offer says its price; without one, or for a past subscriber, the old text stays.
    const f = fake({ paymentInstructions: 'ادفع هنا' }); f.services.offerTerms = async () => OFFER;
    const seen: unknown[] = []; f.services.priceTextAr = async (_track, before) => { seen.push(before); return 'السعر'; };
    const offer = await run(state('card'), inbound('1'), f), pitch = offer.replies[1];
    assert.equal(pitch.kind === 'text' && pitch.text, copy.pitchAr(OFFER)); assert.ok(text(offer).includes('250 جنيه'));
    let r = await run(offer.state, inbound('ازاي'), f); assert.equal(text(r), copy.howItWorksAr(OFFER)); assert.ok(text(r).endsWith('\n' + copy.startPromptAr(OFFER)));
    r = await run(r.state, inbound('بكام'), f); assert.equal(text(r), copy.offerPriceAr(OFFER, true)); assert.equal(r.state.awaiting, 'pitch');
    const past = structuredClone(offer.state); past.paid = { activationId: 'old', atMs: 1, by: 'staff' }; past.expiredAtMs = 2; past.expiryNoticeAtMs = 3;
    r = await run(past, inbound('ازاي'), f); assert.equal(text(r), copy.HOW_IT_WORKS);
    await run(r.state, inbound('بكام'), f); assert.deepEqual(seen, [true]);
    const activated = await run(offer.state, { kind: 'activated', activationId: 'trial', by: 'staff', atMs: ++clock, endsAtMs: null, startsWithFirstList: true }, f);
    assert.equal(activated.replies[0].kind === 'text' && activated.replies[0].text, copy.ACTIVATED_TRIAL);
  }

  let paywall: FunnelState;
  {
    const f = fake(); const r = await run(state('card'), inbound('1'), f); paywall = r.state;
    assert.equal(r.replies.length, 2); assert.equal((r.replies[1].kind === 'text' ? r.replies[1].text : r.replies[1].caption), copy.PITCH);
    assert.equal(r.state.stage, 'paywall'); assert.equal(r.state.awaiting, 'pitch');
    const mp = f.calls.find((c) => c.name === 'buildPreview')!.args[0]; assert.ok(SanadMatchProfileSchema.safeParse(mp).success);
    assert.equal(count(f, 'markPreviewUsed'), 1); assert.ok(r.state.profile!.facts.every((fact) => fact.confirmed));
    assert.deepEqual(f.calls.find((c) => c.name === 'markPreviewUsed')?.args, [{ status: 'shown', vacancyIds: ['v1', 'v2', 'v3'] }]);
    const formatted = copy.previewMessageAr(preview);
    for (const [n, wording] of [[1, 'فرصة'], [2, 'فرصتين'], [3, '٣ فرص']] as const) {
      const message = copy.previewMessageAr({ ...preview, items: Array.from({ length: n }, (_, i) => ({ ...preview.items[0], rank: i + 1 })) });
      assert.equal(message.split('\n')[0], `لقيتلك ${wording} حسب خبرتك 👇`, `preview count wording for ${n}`);
      assert.equal(message.includes(copy.PREVIEW_FOOTER), n > 1, `preview footer for ${n}`);
    }
    for (const n of [10, 11]) {
      const message = copy.previewMessageAr({ ...preview, items: Array.from({ length: n }, (_, i) => ({ ...preview.items[0], rank: i + 1 })) });
      assert.equal(message.split('\n')[0], 'لقيتلك ٣ فرص حسب خبرتك 👇', `preview count capped for ${n}`);
      assert.equal(message.match(/^▪️ /gmu)?.length, 3, `preview capped for ${n}`); assert.ok(!/^\d/mu.test(message), 'a digit under the list belongs to the offer');
      assert.ok(message.includes(copy.PREVIEW_FOOTER), `preview footer for ${n}`);
    }
    assert.equal((formatted.match(/https:\/\//g) ?? []).length, 1); assert.ok(formatted.includes('لينك التقديم على «محاسب تكاليف»\nhttps://example.test/apply'));
    assert.ok(formatted.includes(copy.PREVIEW_FOOTER));
    assert.ok(copy.previewMessageAr({ ...preview, reviewed: 64 }).startsWith('راجعت 64 إعلان في مجالك ولقيتلك ٣ فرص حسب خبرتك 👇')); assert.ok(copy.previewMessageAr({ ...preview, reviewed: 6 }).startsWith('لقيتلك'), 'a small number says nothing');
    const without = structuredClone(preview); without.items[1].contact = null;
    const english = { ...preview.items[0], titleAr: 'HR Specialist', roleAr: 'أخصائي موارد بشرية' };
    assert.ok(copy.previewMessageAr({ ...preview, items: [english] }).includes('▪️ HR Specialist (أخصائي موارد بشرية)'), 'the free matches carry the role in Arabic too');
    // Campaign 2026-12-22: «اونلاين» only, then three on-site posts with no word about it.
    const near = { ...english, near: true as const, elsewhere: true };
    assert.ok(copy.previewMessageAr({ ...preview, items: [near] }, true).includes(copy.PREVIEW_NO_REMOTE));
    const mixedPlaces = copy.previewMessageAr({ ...preview, items: [{ ...near, remote: true }, near] }, true);
    assert.ok(mixedPlaces.includes(copy.PREVIEW_FEW_REMOTE)); assert.ok(mixedPlaces.includes('مكتوب في عنوانها إنها عن بُعد'));
    assert.ok(!copy.previewMessageAr({ ...preview, items: [{ ...near, remote: true }] }, true).includes('مقر الشركة'));
    assert.ok(!copy.previewMessageAr({ ...preview, items: [near] }).includes('من البيت'), 'nobody else reads about work from home');
    assert.ok(!copy.previewMessageAr({ ...preview, items: [{ ...english, titleAr: 'أخصائي موارد بشرية' }] }).includes('('), 'an Arabic title is not repeated');
    assert.ok(!copy.previewMessageAr(without).includes('لينك التقديم'));
    without.items[1].contact = { kind: 'email', value: 'apply@example.test' };
    assert.ok(copy.previewMessageAr(without).includes('إيميل التقديم على «محاسب تكاليف»\napply@example.test'));
    assert.equal(copy.previewMessageAr({ ...preview, status: 'none', items: [] }), copy.PREVIEW_NONE);
    const multiple = structuredClone(preview);
    multiple.items[2].contact = { kind: 'email', value: 'hidden@example.test' };
    const limited = copy.previewMessageAr(multiple);
    assert.ok(limited.includes('https://example.test/apply')); assert.ok(!limited.includes('hidden@example.test'));
    assert.equal((limited.match(/التقديم على «/g) ?? []).length, 1);
    multiple.items[0].contact = { kind: 'email', value: 'first@example.test' };
    const firstOnly = copy.previewMessageAr(multiple);
    assert.ok(firstOnly.includes('first@example.test')); assert.ok(!firstOnly.includes('https://example.test/apply'));
    assert.ok(!firstOnly.includes('hidden@example.test'));
    assert.equal((firstOnly.match(/التقديم على «/g) ?? []).length, 1);
    assert.ok(!handoffNoteAr(r.state, 'subscribe').includes('https://'));
    assert.ok(handoffNoteAr(r.state, 'subscribe').includes('اتعرض عليه 3 وظايف'));
    const sensitive = structuredClone(r.state);
    sensitive.profile!.summaryAr = 'محاسب apply@example.test https://example.test/private ٠١٠١٢٣٤٥٦٧٨';
    const note = handoffNoteAr(sensitive, 'subscribe');
    assert.ok(!note.includes('@')); assert.ok(!note.includes('https://')); assert.ok(!note.includes('01012345678'));
    assert.ok(note.length <= 1200);
  }
  {
    const f = fake({ preview: { ok: true, result: { ...preview, status: 'none', items: [] } } });
    const r = await run(state('card'), inbound('صح'), f);
    assert.equal(r.replies.length, 1); assert.equal(text(r), copy.PREVIEW_NONE + '\n\n' + copy.talentInsteadAr(false)); assert.ok(text(r).includes(copy.TALENT_LINK) && text(r).endsWith(copy.NO_MATCH_NEXT));
    assert.equal(r.state.awaiting, null); assert.ok(!r.events.some(e => e.name === 'pitch_sent'));
    assert.ok(r.events.some((e) => e.name === 'preview_none'));
    const voice = fake({ voice: { ok: true, text: 'صح' } });
    assert.equal((await run(state('card'), inbound('', 'voice', file('voice')), voice)).state.stage, 'paywall');
    const correction = fake({ corrections: [{ ok: true, profile: { ...extracted, roleIds: [] } }] });
    const outside = await run(state('card'), inbound('غير تخصصي'), correction);
    assert.equal(outside.handoff, null); assert.equal(text(outside), copy.pickFieldAr());
  }
  {
    const edits = [{ years: 6 }, { years: 6, cityText: 'الجيزة' }, { years: 6, cityText: 'الجيزة', skills: [] }];
    const f = fake({ corrections: edits.map(edit => ({ ok: true, profile: { ...structuredClone(extracted), ...edit } })) }); let r = await run(state('card'), inbound('2'), f);
    assert.equal(text(r), copy.EDIT_ASK); assert.equal(r.state.stage, 'editing');
    r = await run(r.state, inbound('آخر شغل كان محاسب تكاليف'), f); assert.equal(count(f, 'applyCorrection'), 1); assert.equal(r.state.stage, 'card');
    r = await run(r.state, inbound('غير المكان إلى الجيزة'), f); r = await run(r.state, inbound('ضيف مهارة Python'), f);
    assert.equal(r.state.editRounds, 3);
    assert.ok(text(r).includes('فئات الإعلانات'));
    r = await run(r.state, inbound('تعديل رابع'), f);
    assert.equal(r.handoff, null); assert.equal(text(r), copy.EDIT_NOTED); assert.equal(r.state.stage, 'card'); assert.equal(count(f, 'applyCorrection'), 3);
    assert.equal(r.state.profileCorrections?.at(-1), 'تعديل رابع', 'a late correction is kept for the CV');
    r = await run(r.state, inbound('2'), f); assert.equal(text(r), copy.EDITS_DONE); assert.equal(r.handoff, null);
    // Campaign 2026-12-22: «لا», «الخبره 10سنين», «انت كتبها25», «غلط» typed in a row met the same text five times and 25 years stayed.
    // The engine answers each one and the dispatcher drops the repeats, so a line that never went out silences nobody.
    for (const typed of ['غلط', 'لا']) { const late = await run(r.state, inbound(typed), f); assert.equal(text(late), copy.EDITS_DONE); assert.equal(late.handoff, null); }
    // Later notes and repeated years never push out what the model applied, nor do years stated before the first edit.
    { const early = structuredClone(r.state), applied = early.profileCorrections!.slice(0, 3); let s: FunnelState = { ...early, profileCorrections: ['خبرتي 6 سنين', ...applied] };
      for (const note of ['ملحوظة أولى', 'ملحوظة تانية', 'ملحوظة تالتة', 'ملحوظة رابعة']) s = (await run(s, inbound(note), f)).state;
      assert.deepEqual(s.profileCorrections!.slice(0, 4), ['خبرتي 6 سنين', ...applied]); assert.equal(s.profileCorrections!.at(-1), 'ملحوظة رابعة'); }
    { let s = r.state; const applied = s.profileCorrections!.slice(0, 3);
      for (const note of ['خبرتي 6 سنين', 'ملحوظة أولى', 'خبرتي 7 سنين', 'ملحوظة تانية', 'ملحوظة تالتة', 'خبرتي 8 سنين', 'ملحوظة رابعة']) s = (await run(s, inbound(note), f)).state;
      assert.deepEqual(s.profileCorrections!.slice(0, 3), applied); assert.equal(s.profileCorrections!.length, FUNNEL_LIMITS.maxSavedCorrections);
      assert.deepEqual(s.profileCorrections!.filter(note => note.startsWith('خبرتي')), ['خبرتي 8 سنين']); assert.equal(s.profileCorrections!.at(-1), 'ملحوظة رابعة'); }
    for (const doubt of ['خبرتي 25 سنين؟', 'خبرتي 25 سنين ❌']) assert.notEqual((await run(r.state, inbound(doubt), f)).state.profile?.years, 25, doubt);
    const years = await run(r.state, inbound('الخبره 10سنين'), f);
    assert.equal(years.state.profile?.years, 10); assert.ok(text(years).includes('10 سنين')); assert.equal(years.state.stage, 'card'); assert.equal(count(f, 'applyCorrection'), 3, 'years alone need no model');
    assert.equal((await run(years.state, inbound('1'), f)).state.stage, 'paywall');
  }
  for (const entry of ['2', '٢', 'عدل', 'عدّل', 'تعديل', 'عايز اعدل', 'لا', 'لاء', 'لأ', 'غلط', 'مش صح', 'no']) {
    const f = fake(); const s = state('editing'); s.editRounds = 3;
    const r = await run(s, inbound(entry), f);
    assert.equal(text(r), copy.EDIT_ASK); assert.equal(r.state.stage, 'editing'); assert.equal(r.state.editRounds, 3);
    assert.equal(r.handoff, null); assert.equal(f.calls.length, 0);
  }
  for (const stage of ['card', 'editing'] as const) {
    for (const entry of ['شكرا', 'ربنا يخليك', 'متشكر', '🙏']) {
      const f = fake(); const s = state(stage); s.editRounds = 2;
      const r = await run(s, inbound(entry), f);
      assert.ok(text(r).includes(stage === 'card' ? copy.CARD_REASK : copy.EDIT_ASK)); assert.equal(f.calls.length, 0);
      assert.equal(r.state.stage, stage); assert.equal(r.state.editRounds, 2); assert.deepEqual(r.state.profile, s.profile);
    }
    for (const entry of ['تمام', 'ok']) {
      const f = fake(); const r = await run(state(stage), inbound(entry), f);
      assert.equal(r.state.stage, 'paywall'); assert.equal(count(f, 'buildPreview'), 1);
    }
  }
  for (const entry of ['ا ب']) {
    const f = fake(); let r = await run(state('card'), inbound(entry), f);
    assert.equal(text(r), copy.CARD_REASK); assert.equal(r.state.unknownCount, 1); assert.equal(r.state.editRounds, 0);
    assert.equal(f.calls.length, 0);
    r = await run(r.state, inbound(entry), f); assert.equal(r.handoff?.reason, 'unclassified'); noAi(f);
  }
  for (const entry of ['؟', '؟؟', '', 'xyz', ' ا ']) {
    const f = fake(); const r = await run(state('card'), inbound(entry), f);
    assert.equal(text(r), copy.CARD_REASK); assert.equal(r.handoff, null); noAi(f);
  }
  // Campaign Dec 22: a city alone on the card is the missing detail, not a menu word.
  for (const entry of ['المنوفيه', 'الجيزة', 'طنطا']) {
    const f = fake(); const r = await run(state('card'), inbound(entry), f);
    assert.equal(f.calls.find((c) => c.name === 'applyCorrection')?.args[1], `ساكن في ${entry}`); assert.equal(r.state.stage, 'card');
  }
  {
    // Campaign Dec 22: a CV captioned with its file name is a CV, not «عايز أعمل CV»; a bare «CV» after the offer invites it.
    const f = fake(), s = state('job_search'); s.consent = null; s.cvParts = [];
    s.jobSearch = { field: { track: 'accounting', roleId: 'acc_general' }, place: { governorate: 'giza', metro: null }, offeredFor: 'accounting' };
    s.processingNotice = { atMs: 1, inboundId: 'offer', sentAtMs: 1 };
    const sent = await run(s, inbound('new cv.pdf', 'pdf', file('pdf')), f);
    assert.equal(sent.handoff, null); assert.equal(text(sent), copy.EARLY_FILE_NOTICE);
    // Campaign Dec 22-23: «CV» was read both ways and answered in neither. It is asked back once; right after we offered to write one it orders that.
    const bare = await run(s, inbound('Cv'), f); assert.equal(bare.handoff, null); assert.ok(text(bare).startsWith(copy.CV_WHICH + '\n\n'), text(bare));
    assert.equal((await run(bare.state, inbound('سي في'), f)).handoff?.reason, 'cv_request');
    // Turning a kind of work down under the free list searches again (Codex review 23).
    { const g = fake(), sales = structuredClone(s); sales.jobSearch = { field: { track: 'sales', roleId: null }, place: { governorate: 'cairo', metro: null }, offeredFor: 'sales' };
      const again = await run(sales, inbound('مش في الشارع'), g); assert.equal(count(g, 'suggestJobs'), 1); assert.ok(!text(again).includes(copy.SAME_SEARCH)); }
    const none = await run(s, inbound('معنديش CV'), f); assert.ok(text(none).startsWith(copy.NO_CV_NEEDED), text(none));
    assert.equal((await run(none.state, inbound('CV'), f)).handoff?.reason, 'cv_request');
    const other = await run(none.state, inbound('السلام عليكم'), f); assert.equal((await run(other.state, inbound('CV'), f)).handoff, null, 'only right after the invitation');
    const waiting = state('awaiting_cv'); waiting.cvParts = []; waiting.profile = null;
    const early = await run(waiting, inbound('سيفي'), f); assert.equal(early.handoff, null); assert.equal(text(early), copy.CV_WHICH); assert.equal(early.state.stage, 'awaiting_cv');
    const start = await run(initial, inbound('بدوّر على شغل'), f), before = await run(start.state, inbound('CV'), f);
    assert.equal(before.handoff, null); assert.ok(text(before).startsWith(copy.CV_WHICH), text(before)); assert.equal((await run(start.state, inbound('عايز CV'), f)).handoff?.reason, 'cv_request');
  }
  {
    // «صح» typed while the corrected card is still queued: it is on its way and asks this, so no second copy.
    const f = fake(), s = state('card'); s.cardQuestion = { atMs: clock, inboundId: 'edit' };
    const queued = await step(s, inbound('صح'), f.services); assert.deepEqual(queued.replies, []); assert.equal(queued.state.stage, 'card');
    // Queued long ago (a lost send): show it again.
    const lost = structuredClone(s); clock += 6 * 60_000;
    const again = await step(lost, inbound('صح'), f.services); assert.equal(again.replies.length, 1); assert.equal(count(f, 'buildPreview'), 0);
    // A yes that crossed the delivered card re-shows the same card; the next yes, sent after the first copy, confirms it.
    const crossed = state('card'); crossed.cardQuestion = { atMs: clock, inboundId: 'edit', sentAtMs: clock + 2, messageRef: 'card-1' };
    const shown = await step(crossed, inbound('صح'), f.services); assert.equal(shown.replies.length, 1);
    assert.equal(shown.state.cardQuestion?.firstSentAtMs, crossed.cardQuestion.sentAtMs);
    clock += 5; const yes = await step(shown.state, inbound('اه'), f.services);
    assert.equal(yes.state.stage, 'paywall'); assert.equal(count(f, 'buildPreview'), 1);
  }
  console.log('✓ repeated edit requests and courtesy preserve edit rounds; short card replies re-ask then hand off');
  {
    const f = fake(); await run(state('card'), inbound('', 'pdf', file('pdf')), f);
    assert.deepEqual(f.calls.find((c) => c.name === 'claimExtraction')?.args, [{ replacement: true }]);
    const photoFake = fake(); let r = await run(state('card'), inbound('', 'image', file('image')), photoFake);
    assert.equal(r.state.stage, 'collecting'); r = await run(r.state, inbound('1'), photoFake);
    assert.deepEqual(photoFake.calls.find((c) => c.name === 'claimExtraction')?.args, [{ replacement: true }]);
  }
  {
    const f = fake({ corrections: [{ ok: false, error: 'budget_exhausted' }] });
    const r = await run(state('card'), inbound('تعديل الخبرة إلى 6 سنين'), f); assert.equal(r.state.editRounds, 0); assert.equal(r.state.stage, 'card');
  }
  // E-2: repeated outages preserve the remaining round; invalid answers still use it.
  for (const error of ['unavailable', 'no_provider', 'budget_exhausted'] as const) {
    const f = fake({ corrections: Array.from({ length: 4 }, () => ({ ok: false as const, error })) });
    let current = state('editing'); current.editRounds = 2;
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await run(current, inbound('خبرتي ست سنين'), f);
      assert.equal(r.state.editRounds, 2); assert.equal(r.handoff, null);
      // No model: the years they wrote are taken as they stand and the card comes back.
      assert.equal(r.state.stage, 'card'); assert.deepEqual(r.state.profile, { ...current.profile, years: 6 }); assert.match(text(r), /الخبرة: 6 سنين/u);
      current = r.state; current.stage = 'editing';
    }
    assert.equal(count(f, 'applyCorrection'), 4);
    const noted = await run(state('editing'), inbound('عندي شهادة سلامة مهنية من شركة كبيرة'), fake({ corrections: [{ ok: false, error }] }));
    assert.equal(text(noted), copy.EDIT_NOTED); assert.equal(noted.state.stage, 'card'); assert.equal(noted.state.profileCorrections?.length, 1);
    // Codex review 18: work they deny is not theirs, and a certificate beside the work does not hide it.
    for (const said of ['أنا مش شغال سكرتير', 'أنا ماشتغلتش سكرتير', 'عندي شهادة ICDL، وكورس مبيعات']) {
      const denied = await run(state('editing'), inbound(said), fake({ corrections: [{ ok: false, error }] }));
      assert.equal(text(denied), copy.EDIT_NOTED, said); assert.equal(denied.state.profileCorrections?.length, 1);
    }
    for (const said of ['مش مبيعات أنا سكرتيرة وعندي شهادة ICDL', 'أنا سكرتيرة معايا شهادة ICDL', 'أنا سكرتيرة بس مش شغالة حاليا']) {
      const beside = await run(state('editing'), inbound(said), fake({ corrections: [{ ok: false, error }] }));
      assert.equal(beside.state.profile?.track, 'hr_admin', said);
    }
    const moved = await run(state('editing'), inbound('ساكنة في المنصورة وعايزة سكرتارية'), fake({ corrections: [{ ok: false, error }] }));
    assert.equal(moved.state.profile?.track, 'hr_admin'); assert.equal(moved.state.profile?.governorate, 'dakahlia');
    const invalid = fake({ corrections: [{ ok: false, error: 'invalid_output' }] });
    const r = await run(current, inbound('خبرتي ست سنين'), invalid);
    assert.equal(r.state.editRounds, 3); assert.equal(text(r), copy.EDIT_FAILED);
    const capped = await run(r.state, inbound('خبرتي سبع سنين'), invalid);
    assert.equal(text(capped), copy.EDIT_NOTED); assert.equal(capped.handoff, null); assert.equal(count(invalid, 'applyCorrection'), 1);
  }
  console.log('✓ edit outages preserve rounds and invalid correction answers consume a round');
  console.log('✓ confirmation, projected preview contacts, correction caps and replacement claims');

  for (const [entry, reason] of [['اه', 'subscribe'], ['دفعت', 'payment'], ['بكام', 'price']] as const) {
    const f = fake(); const r = await run(paywall!, inbound(entry), f);
    assert.equal(r.handoff?.reason, reason); assert.equal(r.handoff.priority, 'high'); noAi(f);
  }
  for (const entry of ['تمام', 'ماشي', 'اوك', 'ok', 'حاضر', 'طيب']) {
    const f = fake(); const r = await run(paywall!, inbound(entry), f);
    assert.equal(r.handoff?.reason, 'subscribe'); assert.equal(r.handoff.priority, 'high'); noAi(f);
    const noPitch = structuredClone(paywall!); noPitch.awaiting = null;
    const quiet = fake(); const acknowledged = await run(noPitch, inbound(entry), quiet);
    assert.equal(text(acknowledged), copy.ASK_REASON); assert.equal(acknowledged.handoff, null); assert.equal(quiet.calls.length, 0);
  }
  for (const entry of ['لا', 'لا شكرا', 'مش عايز اشترك', 'هفكر']) {
    const f = fake(); const r = await run(paywall!, inbound(entry), f);
    assert.equal(text(r), copy.ASK_REASON); assert.equal(r.handoff, null); assert.equal(r.state.awaiting, 'reason');
    const again = await run(r.state, inbound(entry), f); assert.equal(text(again), copy.OFFER_GOODBYE, 'asked once, then goodbye'); assert.equal(again.state.awaiting, null);
    assert.ok(f.calls.every(call => call.name === 'offerTerms'));
  }
  {
    const f = fake();
    const updated = await run(paywall!, inbound('انا محتاجه شغل في المعادي'), f);
    assert.equal(count(f, 'suggestJobs'), 1); assert.equal(updated.handoff, null);
    assert.ok(text(updated).includes('مش الحي بالتحديد')); assert.equal(updated.state.stage, 'paywall');
  }
  for (const entry of ['لا ممعيش فلوس', 'للأسف المبلغ مش متوفر', 'للاسف مش متوفر', 'المبلغ كبير عليا']) {
    const r = await run(paywall!, inbound(entry), fake());
    assert.equal(text(r), copy.PRICE_OBJECTION, entry);
    assert.equal(r.handoff?.reason, 'price'); assert.equal(r.state.awaiting, null);
  }
  for (const entry of ['شكرا', 'متشكر']) {
    const f = fake(); const r = await run(paywall!, inbound(entry), f);
    assert.equal(text(r), copy.ASK_REASON); assert.equal(r.handoff, null); assert.equal(f.calls.length, 0);
    assert.equal(text(await run(r.state, inbound(entry), f)), copy.PAYWALL_COURTESY);
  }
  {
    const f = fake({ price: '250 جنيه' }); let r = await run(paywall!, inbound('بكام'), f);
    assert.ok(text(r).includes('250 جنيه')); assert.equal(r.state.awaiting, null);
    r = await run(paywall!, inbound('ازاي'), f); assert.equal(text(r), copy.HOW_IT_WORKS); assert.equal(r.state.awaiting, 'pitch');
    r = await run(paywall!, inbound('شكرا'), f); assert.equal(text(r), copy.ASK_REASON); assert.equal(r.state.awaiting, 'reason');
    r = await run(paywall!, inbound('unknown'), f); assert.equal(text(r), copy.PAYWALL_MENU); assert.equal(r.state.awaiting, null);
    r = await run(r.state, inbound('unknown again'), f); assert.equal(r.handoff?.reason, 'unclassified'); noAi(f);
  }
  for (const kind of ['image', 'pdf', 'file'] as const) {
    const f = fake(); const r = await run(paywall!, inbound('', kind, file(kind === 'file' ? 'pdf' : kind)), f);
    assert.equal(r.handoff?.reason, kind === 'file' ? 'paywall_media' : undefined); noAi(f);
    if (kind !== 'file') assert.equal(text(r), copy.OFFER_FILE_ASK + '\n' + copy.START_PROMPT);
  }
  console.log('✓ canned paywall routing, contextual pitch replies and zero AI processing');

  for (const stage of ['new', 'routing', 'consent', 'refused', 'awaiting_cv', 'collecting', 'card', 'editing', 'paywall', 'onboarding', 'active', 'erased', 'stopped'] as const) {
    const f = fake(); let r = await run(state(stage), inbound('وقف'), f);
    assert.equal(text(r), stage === 'stopped' ? '' : copy.STOPPED);
    r = await run(r.state, inbound('وقف'), f); assert.equal(r.replies.length, 0);
    r = await run(r.state, inbound('موافق'), f); assert.equal(r.replies.length, 0); assert.equal(f.calls.length, 0);
  }
  { // Campaign 2026-12-23: «وقف» copied from the privacy details, then «لا انا اتلغبطت» and «عايزه اشترك معاكم»: silence, and a buyer lost.
    const f = fake(), searching = { ...state('job_search'), consent: null, jobSearch: { field: { track: 'customer_service' as const, roleId: null }, place: { governorate: 'giza' as const, metro: null }, offeredFor: 'customer_service' as const } };
    const stopped = await run(searching, inbound('وقف'), f);
    assert.equal(text(stopped), copy.STOPPED); assert.ok(copy.STOPPED.includes('«كمّل»')); assert.equal(stopped.state.jobSearch?.offeredFor, undefined);
    for (const back of ['لا انا اتلغبطت', 'كمّل', 'بعتها بالغلط', 'انا مش عايز أوقف', 'بدوّر على شغل', 'انا مكنتش عايز اوقف', 'انا موقفتش حاجة', 'لا معلش مش عايز أوقف الرسايل', 'رجعولي الرسايل', 'ابعتولي تاني']) {
      const r = await run(stopped.state, inbound(back), fake());
      assert.equal(r.state.stage, 'job_search', back); assert.equal(r.state.stoppedAtMs, null); assert.equal(r.state.consent, null); assert.equal(r.consents.length, 0);
      assert.ok(text(r).startsWith(copy.BACK_AFTER_STOP), back); assert.ok(text(r).includes(copy.CONSENT_NOTICE), back); assert.ok(r.events.some(e => e.name === 'stop_lifted'));
    }
    const buyer = await run(stopped.state, inbound('عوزه اشترك معتكوم'), fake());
    assert.ok(text(buyer).startsWith(copy.SUBSCRIBE_FIRST)); assert.ok(text(buyer).includes(copy.CONSENT_NOTICE)); assert.equal(buyer.state.stoppedAtMs, null);
    for (const quiet of ['شكرا', 'تمام', 'اوك', '2', '1', 'لا', 'موافق', 'مش موافق', 'مش عايز اشترك', 'انا مش عايز شغل', 'لقيت شغل الحمد لله', 'مش محتاج خلاص', 'بطلوا بقى', 'وقف', 'متبعتوش تاني', 'لقيت شغل ومش محتاج حاجة', 'متبعتليش وظايف تاني', 'مش عايز أكمل، وقف الرسايل', 'مش عايز اوقف بس وقف الرسايل']) {
      const r = await run(stopped.state, inbound(quiet), fake()); assert.equal(r.state.stage, 'stopped', quiet); assert.equal(r.replies.length, 0, quiet); assert.notEqual(r.state.stoppedAtMs, null);
    }
    // Anything else is answered once with the way back, and starts nothing.
    const hint = await run(stopped.state, inbound('طب انتو مين بالظبط'), fake()); assert.equal(text(hint), copy.STOPPED_HINT); assert.equal(hint.state.stage, 'stopped');
    assert.equal((await run(hint.state, inbound('', 'voice', file('voice')), fake())).replies.length, 0);
    for (const said of ['عايز اكلم حد', 'عايز ارجع فلوسي', 'عايز الغي الاشتراك']) { const person = await run(stopped.state, inbound(said), fake()); assert.equal(person.handoff?.reason, 'human_request', said); assert.equal(person.state.stage, 'stopped'); }
    const other = await run(stopped.state, inbound('محاسبة في القاهرة'), fake()); assert.equal(other.state.jobSearch?.offeredFor, 'accounting');
    const notice = await run({ ...state('consent'), consent: null }, inbound('وقف'), f); assert.ok(text(await run(notice.state, inbound('كمل'), fake())).endsWith(copy.CONSENT_NOTICE));
    // At the offer they go on at the offer; the receipt they were asked for is never lost.
    const at = { ...state('paywall'), profile: structuredClone(extracted), preview: { status: 'shown' as const, atMs: 1, vacancyIds: ['v1'] } };
    const left = await run(at, inbound('وقف'), f), asks = await run(left.state, inbound('بكام الاشتراك'), fake({ price: '٣٠٠ جنيه' }));
    assert.equal(asks.state.stage, 'paywall'); assert.ok(text(asks).includes('٣٠٠ جنيه'));
    const paying = await run({ ...at, payment: { awaitingReceipt: true, screenshotAsked: true } }, inbound('وقف'), f);
    const paid = await run(paying.state, inbound('', 'image', file('image')), fake({ paymentInstructions: 'تعليمات دفع مفعّلة' })); assert.equal(paid.handoff?.reason, 'payment');
    // A subscriber goes back to the daily list, a state saved before this rule too; an erased one starts again.
    const active = state('active'); active.paid = { activationId: 'p', atMs: 1, by: 'staff' }; active.profile = structuredClone(extracted);
    const off = await run(active, inbound('وقف'), f), on = await run(off.state, inbound('كمل'), fake()); assert.equal(on.state.stage, 'active'); assert.equal(text(on), copy.BACK_AFTER_STOP + '\n\n' + copy.ACTIVE_HELP);
    // Codex review 11: only a clear request starts a subscriber's messages again, and only one written after the stop.
    for (const said of ['بكام التجديد', 'ليه موقفتوش الرسايل؟', 'موقفتش الرسايل ليه؟', 'ليه لسه بتبعتوا وظايف؟']) { const r = await run(off.state, inbound(said), fake()); assert.equal(r.state.stage, 'stopped', said); assert.equal(text(r), copy.STOPPED_HINT, said); }
    for (const said of ['متبعتليش وظايف تاني', 'مش عايز وظايف', 'مش عايز أوقف الاشتراك بس متبعتليش وظايف تاني', 'اتلغبطت بس متبعتوش تاني']) { const r = await run(off.state, inbound(said), fake()); assert.equal(r.state.stage, 'stopped', said); assert.equal(r.replies.length, 0, said); }
    // Codex review 15: what we got wrong is a complaint, never their own mistake; «رجعولي الفلوس» goes to a person.
    for (const said of ['انتوا لخبطتوا بياناتي كلها', 'بياناتي اتلخبطت عندكم', 'بتبعتولي وظايف بالغلط', 'انتوا غلطتوا في اسمي', 'مش راجع ابدا']) { const r = await run(off.state, inbound(said), fake()); assert.equal(r.state.stage, 'stopped', said); }
    for (const said of ['رجعولي الفلوس', 'رجعولي حقي تاني', 'رجعلي ال250 جنيه']) { const r = await run(off.state, inbound(said), fake()); assert.equal(r.state.stage, 'stopped', said); assert.equal(r.handoff?.reason, 'human_request', said); }
    for (const said of ['انا اتلغبط', 'معلش اتلخبطت', 'انا لخبطت', 'كانت بالغلط', 'دوست وقف بالغلط']) assert.equal((await run(off.state, inbound(said), fake())).state.stage, 'active', said);
    const late = inbound('كمّل'); if (late.kind === 'inbound') late.message.atMs = off.state.stoppedAtMs!;
    const older = inbound('وقف'); if (older.kind === 'inbound') older.message.atMs = 1;
    assert.equal((await step(off.state, older, fake().services)).state.stoppedAtMs, off.state.stoppedAtMs, 'an older stop delivered late never moves the stop back');
    const stale = await step(off.state, late, fake().services); assert.equal(stale.state.stage, 'stopped'); assert.equal(stale.replies.length, 0);
    const { stoppedFrom: _from, ...old } = left.state; assert.equal((await run(old as FunnelState, inbound('كمل'), fake())).state.stage, 'paywall');
    const gone = await run((await run(state('erased'), inbound('وقف'), f)).state, inbound('بدوّر على شغل'), fake()); assert.equal(gone.state.consent, null); assert.ok(text(gone).includes(copy.ASK_JOB_SEARCH));
  }
  { // Campaign 2026-12-23: «مش عايزه مندوب ولا حاجه في الشارع» was «noted» after three edits, and the three free matches were all outdoor sales.
    const profile: ExtractedProfile = { ...structuredClone(extracted), track: 'sales', roleIds: ['sales_retail', 'sales_coordinator', 'sales_rep'] };
    const card = (editRounds = 0): FunnelState => ({ ...state('card'), editRounds, profile: structuredClone(profile) });
    for (const rounds of [0, FUNNEL_LIMITS.maxEditRounds]) {
      const f = fake();
      let r = await run(card(rounds), inbound('انا مش عايزه اي حاجه في الشارع عايزه مكان اشتغل فيه مش عايزه مندوب مبيعات'), f);
      assert.equal(count(f, 'applyCorrection'), 0); assert.equal(r.state.stage, 'card'); assert.deepEqual(r.state.profile?.roleIds, ['sales_retail', 'sales_coordinator']);
      assert.ok(text(r).startsWith(copy.avoidedAr({ roleIds: ['sales_rep'] }))); assert.ok(!text(r).includes('هدوّرلك في إعلانات: مندوب')); assert.equal(r.state.editRounds, rounds);
      r = await run(r.state, inbound('صح'), f);
      const opts = f.calls.find(c => c.name === 'buildPreview')!.args[1] as { avoid?: { roleIds: string[] } };
      assert.ok(opts.avoid?.roleIds.includes('sales_rep')); assert.deepEqual((f.calls.find(c => c.name === 'buildPreview')!.args[0] as { roleIds: string[] }).roleIds, ['sales_retail', 'sales_coordinator']);
      // Nothing of the field is left: one question with the other fields, then the card for the one they pick.
      const none = await run(card(rounds), inbound('مش عايزه مبيعات ولا مندوب'), fake());
      assert.equal(none.state.stage, 'awaiting_cv'); assert.ok(!text(none).includes('2️⃣')); assert.ok(text(none).includes('4️⃣ سكرتارية وإدارة'));
      const picked = await run(none.state, inbound('4'), fake()); assert.equal(picked.state.stage, 'card'); assert.equal(picked.state.profile?.track, 'hr_admin');
      const back = await run(none.state, inbound('2'), fake()); assert.equal(back.state.profile?.track, 'sales', 'asked for by name, the field is open again'); assert.ok(back.state.profile!.roleIds.length);
      const no = await run(card(rounds), inbound('لا مندوب مبيعات'), fake()); assert.deepEqual(no.state.profile?.roleIds, ['sales_retail', 'sales_coordinator']);
    }
    // Other details in the same message still go to the model, and its answer cannot bring the work back.
    let f = fake({ corrections: [{ ok: true, profile: { ...structuredClone(profile), years: 7, roleIds: ['sales_rep', 'sales_retail'] } }] });
    let r = await run(card(), inbound('خبرتي 7 سنين ومش عايزه مندوب'), f);
    assert.equal(count(f, 'applyCorrection'), 1); assert.deepEqual(r.state.profile?.roleIds, ['sales_retail']); assert.equal(r.state.profile?.years, 7);
    // At the offer the same words bring another list, not the menu line.
    const at: FunnelState = { ...state('paywall'), profile: structuredClone(profile), profileConfirmedAtMs: 1, preview: { status: 'shown', atMs: 1, vacancyIds: ['v1'] } };
    for (const [said, avoided] of [['أنا عاوزة حاجة لغة عربية', { english: true }], ['لينك التقديم كله انجليزي', { english: true }], ['مش عايزه حاجه فيها تارجت', { tracks: ['sales'] }]] as const) {
      f = fake(); r = await run(at, inbound(said), f);
      assert.ok(text(r).startsWith(copy.avoidedAr(avoided as never)), said); assert.equal(count(f, 'suggestJobs'), 1, said); assert.equal(r.state.stage, 'paywall');
      const query = f.calls.find(c => c.name === 'suggestJobs')!.args[0] as { any?: boolean; avoid: { english?: boolean; tracks?: string[] } };
      assert.equal(!!query.any, said.includes('تارجت'), said); assert.ok('english' in avoided ? query.avoid.english : query.avoid.tracks?.includes('sales'), said);
    }
    // Several fields: one question, and the field they name is the one their daily lists will use.
    assert.ok(text(r).endsWith(copy.WHICH_FIELD)); r = await run(r.state, inbound('سكرتارية'), fake()); assert.equal(r.state.profile?.track, 'hr_admin'); assert.equal(toMatchProfile(r.state, 'x')?.track, 'hr_admin');
    assert.deepEqual(toMatchProfile({ ...at, avoid: { tracks: ['sales'] } }, 'x')?.roleIds, profile.roleIds, 'a subscriber never drops out of the lists');
    assert.equal(toMatchProfile({ ...at, avoid: { english: true } }, 'x')?.avoidEnglish, true); assert.equal(toMatchProfile(at, 'x')?.avoidEnglish, undefined);
    // What was turned down in the search still counts after the consent.
    const searching = { ...state('job_search'), consent: null, jobSearch: { place: { governorate: 'cairo' as const, metro: 'greater_cairo' as const } } };
    f = fake(); r = await run(searching, inbound('اي حاجه بس مش مندوب'), f);
    assert.ok(r.state.avoid?.roleIds?.includes('sales_rep')); assert.ok((f.calls.find(c => c.name === 'suggestJobs')?.args[0] as { avoid?: { roleIds?: string[] } }).avoid?.roleIds?.includes('sales_rep'));
    r = await run(searching, inbound('مش لاقي شغل مبيعات'), fake()); assert.equal(r.state.jobSearch?.field?.track, 'sales'); assert.ok(!r.state.avoid?.tracks?.length);
  }
  { // Campaign 2026-12-23: «هدفع فودان كاش وابعت» from a chief accountant was answered with «اكتب بكام للسعر».
    const paying: FunnelState = { ...state('paywall'), profile: structuredClone(extracted), preview: { status: 'shown', atMs: 1, vacancyIds: ['v1'] }, payment: { awaitingReceipt: true, screenshotAsked: false } };
    for (const said of ['هدفع فودان كاش وابعت', 'هحول دلوقتي', 'تمام هدفع بكره ان شاء الله', 'هحولك 250 فودافون كاش', 'ماشي وهحول كاش']) {
      const r = await run(paying, inbound(said), fake()); assert.equal(text(r), copy.RECEIPT_PROMPT, said); assert.equal(r.state.payment?.awaitingReceipt, true);
    }
    for (const said of ['هدفع لما اشتغل', 'هدفع كام', 'مش هدفع', 'هدفع ازاي', 'هدفع بعد ما اقبض اول مرتب', 'هدفع؟']) assert.equal(grammar.promisesPayment(said), false, said);
  }
  { // «لو روحت القاهرة فيه سكن؟» at the card is a question, not a correction.
    const f = fake(); f.services.answerQuestion = async () => ({ kind: 'answer', text: 'السكن بيختلف من شركة لشركة.' });
    const r = await run(state('card'), inbound('لو روحت القاهرة هيبقى فيه سكن؟'), f);
    assert.equal(count(f, 'applyCorrection'), 0); assert.ok(text(r).startsWith('السكن')); assert.ok(text(r).endsWith(copy.CARD_REASK)); assert.equal(r.state.stage, 'card');
    assert.equal(count(f, 'buildPreview'), 0); assert.equal((await run(r.state, inbound('1'), f)).state.stage, 'paywall');
  }
  {
    const f = fake(); const s = state('card'); s.preview = { status: 'shown', atMs: 1, vacancyIds: ['v1'] };
    s.cvParts = [{ kind: 'pdf', fileId: 'private', text: null, bytes: 1, mimeType: 'application/pdf', pages: 1, inboundId: 'x', atMs: 1 }];
    let r = await eraseAsked(s, f);
    assert.equal(r.erase, true); assert.equal(r.state.profile, null); assert.deepEqual(r.purgeFileIds, ['private']);
    assert.equal(r.state.onboarding, null); assert.equal(r.state.handoff, null);
    r = await run(r.state, inbound('شكرا'), f); assert.equal(r.replies.length, 0); assert.equal(r.state.stage, 'new');
    assert.deepEqual(r.state.preview, s.preview); assert.ok(r.state.erasureRequestedAtMs);
    r = await run(r.state, inbound('السلام عليكم'), f); assert.equal(r.state.stage, 'routing'); assert.deepEqual(r.state.preview, s.preview);
    assert.equal(f.calls.length, 0);
  }
  console.log('✓ STOP in every stage, erasure scrubbing and restart with preview usage preserved');

  {
    const f = fake(); const s = structuredClone(paywall!); s.profile!.gender = 'female'; s.profile!.currentEmployer = 'Acme';
    s.profileDemographics = { gender: 'female', militaryStatus: s.profile!.militaryStatus, nationality: s.profile!.nationality, confirmed: true };
    const activation: FunnelInput = { kind: 'activated', activationId: 'a1', by: 'staff', atMs: ++clock };
    let r = await run(s, activation, f);
    assert.deepEqual(r.replies.map((p) => p.kind === 'text' ? p.text : p.caption), [copy.ACTIVATED, copy.Q_RESIDENCY]); assert.equal(r.state.stage, 'onboarding');
    const activated = structuredClone(r.state);
    let duplicate = await run(r.state, activation, f); assert.deepEqual(duplicate.state, activated); assert.equal(duplicate.replies.length, 0);
    duplicate = await run(r.state, { ...activation, activationId: 'renewal' }, f);
    assert.equal(duplicate.state.paid!.activationId, 'renewal');
    assert.deepEqual(duplicate.replies.map(p => p.kind === 'text' ? p.text : p.caption), [copy.renewedAr(null), copy.Q_RESIDENCY]);
    r = await run(r.state, inbound('مدينة نصر'), f); assert.equal(text(r), copy.Q_RESTRICT);
    r = await run(r.state, inbound('1'), f); assert.equal(text(r), copy.Q_NOTICE);
    assert.equal(r.state.onboarding!.answers.militaryStatus, 'not_applicable');
    r = await run(r.state, inbound('2'), f); assert.equal(text(r), copy.Q_SALARY);
    r = await run(r.state, inbound('٨ آلاف'), f); assert.equal(text(r), copy.excludedQuestionAr('Acme'));
    assert.equal(r.state.onboarding!.answers.currentEmployer, 'Acme');
    r = await run(r.state, inbound('لا'), f); assert.equal(text(r), copy.Q_APPLY_CONSENT_V1);
    r = await run(r.state, inbound('١'), f); assert.equal(r.state.stage, 'cv_review');
    assert.equal(r.consents[0].decision, 'granted'); assert.ok(r.events.some(e => e.name === 'onboarding_done'));
    // D2: «1 تمام» approves only a master whose review PDF was dispatched before the reply (runner/dispatcher set this).
    const unsent = await run(r.state, inbound('1'), f); assert.equal(unsent.state.stage, 'cv_review');
    r.state.master!.offered = { hash: r.state.master!.hash!, version: r.state.master!.version!, sentAtMs: clock };
    r = await run(r.state, inbound('1'), f); assert.equal(r.state.stage, 'active');
    assert.equal(text(r), copy.ONBOARDING_DONE);
    const originalFacts = extracted.facts; assert.deepEqual(r.state.profile!.facts.map((p) => p.valueAr), originalFacts.map((p) => p.valueAr));
    let active = await run(r.state, inbound('hello'), f); assert.equal(text(active), copy.CHAT_ACK + '\n' + copy.ACTIVE_HELP);
    active = await run(active.state, inbound('شكرا'), f); assert.equal(text(active), copy.ACTIVE_COURTESY);
    active = await run(active.state, inbound('hello again'), f); assert.equal(text(active), copy.ACTIVE_HELP);
    active = await run(active.state, inbound('', 'image', file('image')), f); assert.equal(text(active), copy.FORWARD_ACK);
    active = await run(active.state, inbound('دفعت'), f); assert.equal(active.handoff?.reason, 'payment');
    const subscribe = await run(r.state, inbound('اشترك'), f); assert.equal(subscribe.handoff?.reason, 'subscribe');
  }
  {
    const f = fake(); const s = state('onboarding'); s.onboarding = { step: 'apply_consent', retries: 0, answers: {} };
    s.profile = structuredClone(extracted); s.profileConfirmedAtMs = 3;
    let r = await run(s, inbound('maybe'), f); assert.ok(text(r).startsWith(copy.ONBOARDING_REASK_PREFIX));
    r = await run(r.state, inbound('maybe'), f); assert.equal(r.state.applyConsent?.decision, 'refused');
    assert.equal(text(r), copy.ONBOARDING_DONE_NO_APPLY); assert.equal(r.state.stage, 'active');
    const salary = state('onboarding'); salary.onboarding = { step: 'salary', retries: 0, answers: {} };
    r = await run(salary, inbound('maybe'), f); r = await run(r.state, inbound('maybe'), f);
    assert.equal(r.state.onboarding?.answers.salaryFloorEgp, null);
  }
  {
    // Owner's test 2026-11-22: activated before any CV was read. Onboarding ends by asking for the CV; the
    // subscriber's CV is read on the paid budget (no free-attempt claim), the card is confirmed, no preview.
    const f = fake(); const s = state('onboarding'); s.onboarding = { step: 'apply_consent', retries: 0, answers: {} };
    s.paid = { activationId: 'a-paid', atMs: 3, by: 'staff' };
    let r = await run(s, inbound('1'), f);
    assert.equal(r.state.applyConsent?.decision, 'granted'); assert.equal(text(r), copy.PAID_NEED_CV); assert.equal(r.state.stage, 'awaiting_cv');
    r = await run(r.state, inbound('أنا محاسب تكاليف خبرة خمس سنين في مدينة نصر وبشتغل على SAP وExcel في مصنع'), f);
    assert.equal(r.state.stage, 'card'); assert.equal(count(f, 'claimExtraction'), 0); assert.equal(count(f, 'extractCv'), 1);
    assert.equal(f.calls.find((c) => c.name === 'extractCv')?.args[1] && (f.calls.find((c) => c.name === 'extractCv')!.args[1] as { pool: string }).pool, 'paid');
    r = await run(r.state, inbound('1'), f);
    assert.equal(r.state.stage, 'cv_review');
    r.state.master!.offered = { hash: r.state.master!.hash!, version: r.state.master!.version!, sentAtMs: clock };
    r = await run(r.state, inbound('1'), f); assert.equal(r.state.stage, 'active'); assert.equal(text(r), copy.ONBOARDING_DONE);
    assert.equal(count(f, 'buildPreview'), 0); assert.equal(count(f, 'markPreviewUsed'), 0); assert.ok(r.state.profileConfirmedAtMs);
    // An outage while a subscriber's CV is read: the paid wording, no release of a free claim.
    const g = fake({ extract: [{ ok: false, error: 'unavailable' }, { ok: false, error: 'unavailable' }] });
    const busy = structuredClone(s); busy.stage = 'awaiting_cv'; busy.onboarding = null; busy.applyConsent = { version: 'apply-v1', atMs: 4, inboundId: 'x', reply: '1', decision: 'granted' };
    const b = await run(busy, inbound('', 'pdf', file('pdf')), g);
    assert.equal(text(b), copy.CV_READING); assert.equal(count(g, 'claimExtraction'), 0); assert.equal(count(g, 'releaseExtraction'), 0);
    // Owner 5-أ: the tick re-reads the kept CV silently; the third read succeeds and shows the card.
    assert.equal(b.state.stage, 'collecting'); assert.equal(b.state.outageRetry?.kind, 'extraction'); assert.equal(b.state.cvParts.length, 1);
    const b2 = await run(b.state, { kind: 'retry_due', retryId: 'x1', atMs: b.state.outageRetry!.dueAtMs }, g);
    assert.equal(b2.replies.length, 0); assert.equal(b2.state.outageRetry?.attempt, 2); assert.equal(count(g, 'extractCv'), 2);
    const b3 = await run(b2.state, { kind: 'retry_due', retryId: 'x2', atMs: b2.state.outageRetry!.dueAtMs }, g);
    assert.equal(b3.state.stage, 'card'); assert.equal(b3.state.outageRetry, null); assert.equal(count(g, 'extractCv'), 3);
    // A moderator returning a paid, onboarded conversation without a CV asks for the CV again.
    const human = structuredClone(busy); human.owner = 'human'; human.handoff = { reason: 'payment', atMs: 5, inboundId: 'p', resumeStage: 'awaiting_cv' };
    const back = await run(human, { kind: 'returned_to_sanad', by: 'staff', atMs: ++clock }, fake());
    assert.equal(back.state.stage, 'awaiting_cv'); assert.equal(text(back), copy.PAID_NEED_CV);
  }
  for (const entry of ['اه', 'ايوه', 'نعم', 'yes', 'ok']) {
    const f = fake(); const s = state('onboarding'); s.onboarding = { step: 'current_employer', retries: 0, answers: {} };
    const r = await run(s, inbound(entry), f);
    assert.equal(text(r), (entry === 'ok' ? copy.CHAT_COURTESY + '\n' : copy.ONBOARDING_REASK_PREFIX) + copy.Q_CURRENT_EMPLOYER);
    assert.equal(r.state.onboarding?.step, 'current_employer'); assert.equal(r.state.onboarding?.retries, entry === 'ok' ? 0 : 1);
    assert.equal(r.state.onboarding?.answers.currentEmployer, undefined); assert.equal(f.calls.length, 0);
  }
  {
    const f = fake({ voice: { ok: true, text: 'مدينة نصر' } }); const s = state('onboarding');
    s.paid = { activationId: 'paid', atMs: 1, by: 'staff' };
    s.onboarding = { step: 'residency', retries: 0, answers: {} };
    let r = await run(s, inbound('', 'image', file('image')), f);
    assert.equal(text(r), copy.ONBOARDING_FILE_NOT_USED + copy.Q_RESIDENCY); noAi(f);
    r = await run(r.state, inbound('', 'voice', file('voice')), f); assert.equal(text(r), copy.Q_RESTRICT);
    assert.deepEqual(f.calls.find((c) => c.name === 'transcribe')?.args[1], { pool: 'paid' });
    const freeBusy = fake({ voice: { ok: false, error: 'budget_exhausted' } });
    assert.equal(text(await run(state(), inbound('', 'voice', file('voice')), freeBusy)), copy.VOICE_FAILED);
    const paidBusy = fake({ voice: { ok: false, error: 'budget_exhausted' } });
    assert.equal(text(await run(s, inbound('', 'voice', file('voice')), paidBusy)), copy.VOICE_FAILED);
    for (const stage of ['stopped', 'erased'] as const) {
      const blocked = state(stage);
      const noop = await run(blocked, { kind: 'activated', activationId: 'x', by: 'staff', atMs: ++clock }, f);
      assert.deepEqual(noop.state, blocked); assert.equal(noop.replies.length, 0);
    }
  }
  console.log('✓ idempotent activation, skipped paid onboarding, conservative consent and active replies');

  const forwardedPost = 'مطلوب محاسب تكاليف للعمل في مصنع بالقاهرة بخبرة ثلاث سنوات وإجادة برنامج Excel. للتقديم ارسل CV إلى hr@synthetic.test';
  for (const [config, expected, status] of [
    [{}, copy.FORWARD_ACK, 'private'],
    [{ forward: { ok: true, status: 'private' } }, copy.FORWARD_ACK, 'private'],
    // Audit #9: an unverified (non-verbatim) copy gets no «مالقيتش حاجة مش مطمّنة» reassurance.
    [{ forward: { ok: true, status: 'private', partial: true } }, copy.FORWARD_ACK_UNVERIFIED, 'private'],
    [{ forward: { ok: true, status: 'rejected' } }, copy.FORWARD_REJECTED, 'rejected'],
    [{ forward: { ok: false } }, copy.FORWARD_FAILED, 'failed'],
    [{ forward: { ok: false, error: 'daily_limit', notify: true } }, copy.FORWARD_DAILY_LIMIT, 'failed'],
    [{ forward: { ok: false, error: 'daily_limit', notify: false } }, copy.FORWARD_DAILY_LIMIT, 'failed'],
    [{ throws: ['recordForward'] }, copy.FORWARD_FAILED, 'failed'],
  ] satisfies [Config, string, string][]) {
    for (const kind of ['text', 'image'] as const) {
      const f = fake(config), upload = kind === 'image' ? file('image') : null;
      const input = inbound(kind === 'text' ? forwardedPost : '', kind, upload);
      if (input.kind !== 'inbound') throw new Error();
      const r = await run(state('active'), input, f);
      assert.equal(text(r), expected); assert.equal(count(f, 'recordForward'), 1);
      assert.deepEqual(f.calls[0].args, [kind === 'text'
        ? { kind, text: forwardedPost, inboundId: input.message.id }
        : { kind, file: upload, inboundId: input.message.id }]);
      assert.deepEqual(r.events, [{ name: 'forward_received', atMs: input.message.atMs, meta: { kind, status } }]);
      assert.deepEqual(r.purgeFileIds, upload && status === 'failed' ? [upload.fileId] : []);
    }
  }
  for (const stage of ['new', 'routing', 'consent', 'refused', 'awaiting_cv', 'collecting', 'card', 'editing', 'paywall', 'onboarding', 'erased', 'stopped'] as const) {
    for (const kind of ['text', 'image'] as const) {
      const f = fake(); await run(state(stage), inbound(forwardedPost, kind, kind === 'image' ? file('image') : null), f);
      assert.equal(count(f, 'recordForward'), 0);
    }
  }
  {
    // V4 keeps payment messages with a human, but a job post with payment words is screened first (final test,
    // Dec 16): «رسوم تسجيل 500 جنيه تتدفع فودافون كاش» had become «الفريق هيأكد معاك تفاصيل الاشتراك».
    const scamPost = 'مطلوب مهندس مدني للعمل بالسعودية فورا. رسوم تسجيل 500 جنيه تتدفع فودافون كاش قبل المقابلة';
    for (const [post, config, expected] of [
      [forwardedPost + ' والمرتب بيتحول فودافون كاش', {}, copy.FORWARD_ACK],
      [scamPost, { forward: { ok: true, status: 'rejected' } }, copy.FORWARD_REJECTED],
      // A multi-line post whose fee sits on a short line of its own is still the post's words.
      ['مطلوب مهندس مدني للعمل بالسعودية فورا\nخبرة 3 سنين ومرتب ممتاز\nرسوم تسجيل 500 جنيه فودافون كاش', { forward: { ok: true, status: 'rejected' } }, copy.FORWARD_REJECTED],
    ] satisfies [string, Config, string][]) {
      const f = fake(config);
      f.services.replyToDaily = async () => { throw new Error('a payment-worded job post never reaches daily replies'); };
      const r = await run(state('active'), inbound(post), f);
      assert.equal(count(f, 'recordForward'), 1); assert.equal(r.handoff, null); assert.equal(r.state.owner, 'sanad');
      assert.equal(text(r), expected);
    }
    // The extractor finds no job post (or cannot screen it): the V4 human route, as before.
    for (const config of [{ forward: { ok: false } }, { forward: { ok: false, error: 'daily_limit', notify: true } }, { throws: ['recordForward'] }] satisfies Config[]) {
      const f = fake(config);
      const r = await run(state('active'), inbound(scamPost), f);
      assert.equal(r.handoff?.reason, 'payment'); assert.equal(r.handoff?.priority, 'high');
      assert.equal(text(r), copy.handoffLineAr('payment', true));
    }
    for (const paid of [false, true]) for (const marker of ['فيزا', 'ايصال']) {
      const s = state('active');
      if (paid) s.paid = { activationId: 'subscriber', atMs: 1, by: 'staff' };
      const f = fake({ paymentInstructions: 'تعليمات دفع مفعّلة' });
      f.services.replyToDaily = async () => { throw new Error('V4 must precede daily replies'); };
      const long = `${forwardedPost.repeat(3)} ${marker} الخطوة الجاية`;
      assert(long.length > 300);
      const payment = await run(s, inbound(long), f);
      assert.equal(payment.handoff, null); assert.equal(payment.state.stage, 'active'); assert.equal(payment.state.payment, null);
      assert.equal(text(payment), copy.FORWARD_ACK);
      assert.equal(count(f, 'recordForward'), 1); assert.equal(count(f, 'paymentInstructionsAr'), 0);
    }
    // A plain payment message is not a job post and still goes straight to a human.
    const f = fake(); const r = await run(state('active'), inbound('حولت الاشتراك فودافون كاش'), f);
    assert.equal(count(f, 'recordForward'), 0); assert.equal(r.handoff?.reason, 'payment');
  }
  {
    const f = fake(); let r = await run(state('active'), inbound('شكرا'), f);
    assert.equal(text(r), copy.ACTIVE_COURTESY); assert.equal(count(f, 'recordForward'), 0);
    for (const courtesy of ['تمام', 'ok', '👍']) {
      const c = await run(state('active'), inbound(courtesy), f);
      assert.equal(text(c), copy.ACTIVE_COURTESY); assert.equal(c.handoff, null);
    }
    r = await run(r.state, inbound('عامل ايه'), f); assert.equal(text(r), copy.ACTIVE_ACK);
    r = await run(r.state, inbound('عامل ايه'), f); assert.equal(text(r), copy.ACTIVE_HELP);
    r = await run(r.state, inbound('عامل ايه تاني'), f); assert.equal(text(r), copy.ACTIVE_HELP);
    assert.equal(count(f, 'recordForward'), 0);
    const editPost = forwardedPost + ' للتقديم وتعديل البيانات';
    const postFake = fake();
    const postReply = await run(state('active'), inbound(editPost), postFake);
    assert.equal(text(postReply), copy.FORWARD_ACK); assert.equal(count(postFake, 'recordForward'), 1);
    assert.equal(postReply.state.stage, 'active');
    for (const command of ['دفعت', 'اشترك']) {
      const paymentFake = fake();
      const payment = await run(state('active'), inbound(command + '\n' + forwardedPost), paymentFake);
      assert.equal(payment.handoff?.reason, 'payment'); assert.equal(count(paymentFake, 'recordForward'), 0);
    }
    for (const kind of ['pdf', 'file'] as const) {
      const ignored = file(kind === 'file' ? 'pdf' : kind);
      const r = await run(state('active'), inbound('', kind, ignored), f);
      // S1#13: the unused PDF is still purged, but the reply says so and names the replacement path.
      assert.equal(text(r), kind === 'pdf' ? copy.ACTIVE_PDF_NOT_USED : copy.ACTIVE_HELP); assert.deepEqual(r.purgeFileIds, [ignored.fileId]);
      assert.equal(count(f, 'recordForward'), 0); assert.equal(r.state.stage, 'active');
    }
    assert.ok(copy.ACTIVE_PDF_NOT_USED.includes('«عدّل الـ CV»'));
    const missing = await run(state('active'), inbound('', 'image'), f);
    assert.equal(text(missing), copy.FORWARD_FAILED); assert.equal(count(f, 'recordForward'), 0);
  }
  // E-V1: active voice uses the consented, budgeted transcription path before any handoff.
  for (const paid of [true]) {
    const active = state('active');
    if (paid) active.paid = { activationId: 'paid', atMs: 3, by: 'staff' };
    const f = fake({ voice: { ok: true, text: 'عندي طلب بخصوص الخدمة' } });
    const r = await run(active, inbound('', 'voice', file('voice')), f);
    assert.equal(r.handoff?.reason, 'unclassified'); assert.equal(r.state.owner, 'human');
    assert.deepEqual(r.replies, [{ kind: 'text', text: copy.HANDOFF_GENERIC }, { kind: 'text', text: copy.ACTIVE_VOICE_CONTROL_HINT }]);
    assert.deepEqual(f.calls.find(c => c.name === 'transcribe')?.args[1], { pool: paid ? 'paid' : 'free' });
    assert.equal(count(f, 'transcribe'), 1); assert.equal(count(f, 'claimExtraction'), 0);
    assert.equal(count(f, 'extractCv'), 0); assert.equal(count(f, 'recordForward'), 0);
    assert.deepEqual(r.purgeFileIds, []);
    for (const [command, kind, question] of [['stop please', 'stop', copy.CONFIRM_STOP],
      ['امسح بياناتي', 'erasure', copy.CONFIRM_ERASURE]] as const) {
      const control = fake({ voice: { ok: true, text: command } });
      const stopped = await run(active, inbound('', 'voice', file('voice')), control);
      assert.equal(stopped.state.stage, kind === 'stop' ? 'stopped' : 'erased');
      assert.equal(stopped.erase, kind === 'erasure'); assert.equal(stopped.handoff, null);
      assert.deepEqual(stopped.replies, [{ kind: 'text', text: kind === 'stop' ? copy.STOPPED : copy.ERASED }]);
      const pasted = 'ملاحظات من الشغل السابق '.repeat(5) + command;
      const long = fake({ voice: { ok: true, text: pasted }, controlDelivered: true });
      const prompted = await run(active, inbound('', 'voice', file('voice')), long);
      assert.equal(prompted.state.stage, 'confirming_control'); assert.equal(prompted.state.pendingControl?.kind, kind);
      assert.deepEqual(prompted.replies, [{ kind: 'text', text: question }]);
      assert.equal(prompted.erase, false); assert.equal(prompted.handoff, null);
      const confirmed = await run(prompted.state, inbound('1'), long);
      assert.equal(confirmed.state.stage, kind === 'stop' ? 'stopped' : 'erased');
    }
    for (const error of ['unavailable', 'no_provider', 'budget_exhausted', 'format', 'too_long'] as const) {
      const failed = fake({ voice: { ok: false, error } }); const upload = file('voice');
      const r = await run(active, inbound('', 'voice', upload), failed);
      assert.deepEqual(r.replies, [{ kind: 'text', text: copy.VOICE_FAILED }]);
      assert.equal(r.state.stage, 'active'); assert.equal(r.handoff, null);
      assert.equal(count(failed, 'transcribe'), 1); assert.equal(count(failed, 'claimExtraction'), 0);
      assert.deepEqual(r.purgeFileIds, [upload.fileId]);
    }
    const throwing = fake({ throws: ['transcribe'] }); const upload = file('voice');
    const failed = await run(active, inbound('', 'voice', upload), throwing);
    assert.deepEqual(failed.replies, [{ kind: 'text', text: copy.VOICE_FAILED }]);
    assert.equal(failed.handoff, null); assert.equal(failed.state.stage, 'active');
    assert.deepEqual(failed.purgeFileIds, [upload.fileId]);
    const human = { ...active, owner: 'human' as const }; const silent = fake();
    assert.equal((await run(human, inbound('', 'voice', file('voice')), silent)).replies.length, 0); noAi(silent);
    const synthetic = { ...active, synthetic: true }; const refused = fake();
    assert.deepEqual((await run(synthetic, inbound('', 'voice', file('voice')), refused)).replies, [{ kind: 'text', text: copy.WRITE_PLEASE }]); noAi(refused);
  }
  console.log('✓ active voice handles controls, confirms long mentions, hands off other requests and asks for text on failure');
  sanadLog.info('test', 'Active forwards use private intake, coded events, file consumption and payment precedence');

  for (const [resume, expectedStage, prompt] of [
    ['new', 'routing', copy.ROUTING_QUESTION], ['consent', 'consent', copy.CONSENT_NOTICE],
    ['collecting', 'awaiting_cv', copy.ASK_CV], ['card', 'card', cardTextAr(extracted)],
  ] as const) {
    const f = fake(); const s = state(resume); s.owner = 'human';
    s.handoff = { reason: 'unclassified', resumeStage: resume, inboundId: 'x', atMs: 1 };
    const r = await run(s, { kind: 'returned_to_sanad', by: 'staff', atMs: ++clock }, f);
    assert.equal(r.state.stage, expectedStage); assert.equal(text(r), prompt); assert.equal(r.state.owner, 'sanad');
  }
  {
    const f = fake(); const s = structuredClone(paywall!); s.owner = 'human';
    let r = await run(s, { kind: 'returned_to_sanad', by: 'staff', atMs: ++clock }, f); assert.equal(text(r), copy.PAYWALL_MENU);
    r = await run(r.state, { kind: 'returned_to_sanad', by: 'staff', atMs: ++clock }, f); assert.equal(r.events.length, 0);
    const active = state('active'); active.owner = 'human'; active.paid = { activationId: 'a', atMs: 1, by: 'staff' };
    r = await run(active, { kind: 'returned_to_sanad', by: 'staff', atMs: ++clock }, f); assert.equal(r.replies.length, 0); assert.equal(r.state.stage, 'active');
    const paid = state('onboarding'); paid.owner = 'human'; paid.paid = active.paid;
    paid.onboarding = { step: 'salary', retries: 1, answers: {} };
    r = await run(paid, { kind: 'returned_to_sanad', by: 'staff', atMs: ++clock }, f);
    assert.equal(text(r), copy.Q_SALARY); assert.equal(r.state.stage, 'onboarding');
  }
  {
    // Campaign 2026-12-23, hostile test and the real chats: what people wrote and Sanad did not hear.
    const asked = () => { const s = state('consent'); s.consent = null; return s; };
    for (const yes of ['موافق ان شاء الله', 'ايوا موافق ياريت بسرعه', 'ماشي ياريت', 'موافق وعندي خبره 5 سنين', '(خصوصيه) موافق', 'موافق على استخدام البيانات المرسلة', 'موافق بس مش معايا cv', 'موقف', '١ موفق',
      'موافقه بس الشغل يكون قريب من البيت']) {
      const r = await run(asked(), inbound(yes), fake()); assert.equal(r.state.stage, 'awaiting_cv', yes); assert.equal(r.consents.at(-1)?.decision, 'granted', yes);
    }
    for (const no of ['موافق بس مش عايزكم تحللوا بياناتي', 'موافق بس من غير ذكاء اصطناعي', 'موافق بس مش دلوقتي', 'موافق بس متبعتوش بياناتي لحد', 'موافق لو ببلاش', 'موافق على ايه', 'انا موقف شغل من سنه', 'موافق؟', 'تمام شكرا', 'موافق بعد ما اشوف الوظايف', 'موافق بس قولي الاول هتعملوا ايه', 'موافق على الوظيفة دي', 'موافق بس عايز اعرف التفاصيل', 'موافق بس مين هيشوف بياناتي']) {
      const r = await run(asked(), inbound(no), fake()); assert.equal(r.state.consent, null, no); assert.equal(r.consents.length, 0, no);
    }
    { const r = await run(asked(), inbound('مش موافق عليها'), fake()); assert.equal(r.state.consent, null); assert.equal(r.consents.at(-1)?.decision, 'refused'); }
    assert.ok((await run(asked(), inbound('موافق وعندي خبره 5 سنين'), fake())).state.cvDraft?.includes('خبره 5'));
    // One line each before the yes, then the same question.
    for (const [q, kind] of [['المرتب كام', 'salary'], ['المكان فين', 'place'], ['انتو فين', 'office'], ['ضامنين الشغل؟', 'guarantee'], ['انتو مرخصين؟', 'licence'], ['وظايف تانيه غير دي', 'others'], ['مش هدفع فلوس', 'no_pay']] as const) {
      assert.equal(text(await run(asked(), inbound(q), fake())), copy.EARLY_ANSWERS[kind] + '\n\n' + copy.CONSENT_REASK, q);
    }
    assert.equal(grammar.earlyQuestion('عندي خبره في المكان ده 3 سنين'), null); assert.equal(grammar.earlyQuestion('كنت شغال في شركه مقاولات'), null);
    // No CV is no obstacle; asking for one still goes to the CV team.
    assert.equal(text(await run(state(), inbound('معنديش cv'), fake())), copy.NO_CV_WRITE);
    assert.equal((await run(state(), inbound('معنديش cv ممكن تعملولي واحد'), fake())).handoff?.reason, 'no_cv');
    assert.equal((await run(state(), inbound('معنديش cv بس انا محاسب خبره 5 سنين في القاهره'), fake())).state.stage, 'card');
    for (const right of ['اه صح', 'لا خلاص تمام', 'لا تمام', 'قلت صح', 'مظبوط كده']) assert.equal((await run(state('card'), inbound(right), fake())).state.stage, 'paywall', right);
    assert.equal(text(await run(state('card'), inbound('لا غلط'), fake())), copy.EDIT_ASK);

    const offer = (): FunnelState => { const s = state('paywall'); s.profile = structuredClone(extracted); s.preview = { status: 'shown', atMs: 2, vacancyIds: ['v1'] };
      s.awaiting = 'pitch'; s.offerQuestion = { atMs: 1, inboundId: 'fixture', sentAtMs: 1, version: 'choice' }; return s; };
    const selling = (): ReturnType<typeof fake> => { const f = fake({ paymentInstructions: 'PAY' }); Object.assign(f.services, { offerTerms: async () => OFFER, answerQuestion: async () => ({ kind: 'answer', text: 'مفهوم.', invite: false }) }); return f; };
    // A field Sanad does not search never gets jobs of the old one.
    for (const other of ['ممرض في سوهاج', 'شغل مدرس', 'صيدلي']) {
      const f = selling(), r = await run(offer(), inbound(other), f); assert.equal(text(r), copy.OUTSIDE_AT_OFFER, other); assert.equal(count(f, 'suggestJobs'), 0, other);
    }
    // What they search for at the offer lasts, and the staff note carries it.
    { const f = selling(); let r = await run(offer(), inbound('شغل مبيعات في طنطا'), f); r = await run(r.state, inbound('في الجيزة'), f);
      const query = f.calls.filter(c => c.name === 'suggestJobs').at(-1)!.args[0] as { field: { track: string }; place: { governorate: string } };
      assert.equal(query.field.track, 'sales'); assert.equal(query.place.governorate, 'giza');
      assert.match(handoffNoteAr(r.state, 'payment'), /آخر بحث طلبه بنفسه: .+ في الجيزة/u);
      // Everything on their card turned down and nothing chosen instead: the staff settle that before they activate.
      const none = { ...r.state, avoid: { tracks: [r.state.profile!.track!] } }; assert.match(handoffNoteAr(none, 'payment'), /قال مش عايز: .+ اتفق معاه على مجال بديل قبل التفعيل/u);
      assert.doesNotMatch(handoffNoteAr({ ...r.state, avoid: { tracks: ['hr_admin'] } }, 'payment'), /مجال بديل/u); }
    // «أدفع إزاي؟» beside a question about the subscription: the account goes out, so the screenshot after it is the receipt.
    { const f = selling(), r = await run(offer(), inbound('يعني كده أنا اشتركت ولا لسه؟ أدفع إزاي؟'), f); assert.ok(text(r).includes('PAY'), text(r)); assert.equal(r.state.payment?.awaitingReceipt, true);
      const shot = await run(r.state, inbound('', 'image', file('image')), f); assert.equal(shot.handoff?.reason, 'payment'); }
    { const f = selling(), shot = await run(offer(), inbound('ده إيصال تحويل ٩٠٠ جنيه', 'image', file('image')), f); assert.equal(shot.handoff?.reason, 'payment'); }
    for (const [said, part] of [['👍', 'تبدأ بأنهي واحدة'], ['بدا', 'تبدأ بأنهي واحدة'], ['عايز ادفع', 'PAY'], ['ابعت الرقم', 'PAY'], ['احولك ازاي', 'PAY'], ['تشترك ازاي', 'PAY'], ['بكم', 'سعر الاشتراك']] as const) assert.ok(text(await run(offer(), inbound(said), selling())).includes(part), said);
    // A question about what follows the payment is answered; it brings no account numbers.
    for (const said of ['لو دفعت هشتغل امتى', 'طب لو دفعت ومجاليش شغل']) { const r = await run(offer(), inbound(said), selling()); assert.ok(text(r).includes('مفهوم.') && !text(r).includes('PAY'), said); }
    // A hard situation: «تمام» under the answer closes it, with no price again. Swearing gets no question back.
    { const f = selling(); let r = await run(offer(), inbound('ظروفي صعبة ومش شغال من سنة'), f); r = await run(r.state, inbound('تمام'), f); assert.equal(text(r), copy.PAYWALL_NOTED); }
    assert.equal(text(await run(offer(), inbound('روح يا حيوان'), selling())), copy.OFFER_GOODBYE);
    // Somebody who talks of dying gets a person first, at any step.
    for (const [stage, said] of [['paywall', 'نفسي اموت'], ['awaiting_cv', 'انا هموت نفسي'], ['job_search', 'مش عايز اعيش']] as const) {
      const r = await run(stage === 'paywall' ? offer() : state(stage), inbound(said), selling()); assert.equal(text(r), copy.DISTRESS, said); assert.equal(r.handoff?.reason, 'distress'); assert.equal(r.handoff?.priority, 'high');
    }
    for (const said of ['هموت من الجوع', 'هموت على شغل', 'نفسي اموت في الشغل ده', 'مش عايز اعيش في القاهره', 'كنت بموت نفسي في الشغل', 'بموت نفسي عشان الشغل']) assert.equal(grammar.despair(said), false, said);
  }
  {
    // Campaign 2026-12-23: the prepaid AI balance ran out for hours. A lead's file is kept and read later; nobody is asked to send «1» «بعد شوية».
    const down = { ok: false as const, error: 'unavailable' as const }, at8 = Date.UTC(2026, 11, 23, 8, 0);
    const f = fake({ extract: Array.from({ length: 30 }, () => ({ ...down })) });
    let r = await run(state(), { kind: 'inbound', message: { id: 'cv', atMs: at8, text: '', kind: 'pdf', file: file('pdf') }, adLead: false }, f);
    assert.equal(text(r), copy.CV_WAITING); assert.equal(r.state.outageRetry?.dueAtMs, at8 + 5 * 60_000);
    const early = await run(r.state, { kind: 'inbound', message: { id: 'more', atMs: at8 + 60_000, text: 'تمام', kind: 'text', file: null }, adLead: false }, f);
    assert.equal(early.handoff, null); assert.equal(early.state.outageRetry?.attempt, 1);
    // Silent on every retry, asleep until eight, and a person only after a whole day.
    let tries = 0, spoke = 0;
    for (let i = 0; i < 80 && r.state.outageRetry && !r.handoff; i++) {
      const due = r.state.outageRetry.dueAtMs, hour = new Date(due + 2 * 3_600_000).getUTCHours(), before = count(f, 'extractCv');
      r = await run(r.state, { kind: 'retry_due', retryId: `t${i}`, atMs: due }, f);
      if (hour < 8) assert.equal(count(f, 'extractCv'), before, 'no try at night'); else tries++;
      if (!r.handoff && r.replies.length) spoke++;
    }
    assert.equal(spoke, 0); assert.equal(tries, FUNNEL_LIMITS.leadRetryMinutes.length); assert.equal(r.handoff?.reason, 'extraction_failed');
    // The balance is back: the next retry shows the card.
    const g = fake({ extract: [{ ...down }] });
    const waiting = await run(state(), { kind: 'inbound', message: { id: 'cv2', atMs: at8, text: '', kind: 'pdf', file: file('pdf') }, adLead: false }, g);
    const back = await run(waiting.state, { kind: 'retry_due', retryId: 'ok', atMs: waiting.state.outageRetry!.dueAtMs }, g);
    assert.equal(back.state.stage, 'card'); assert.equal(back.state.outageRetry, null); assert.ok(back.replies.length);
    // Codex review 17: the card of a retry is confirmed like any other; «امسح بياناتي» waiting at the gateway stops the retry; a refused claim ends it.
    const yes = await run(back.state, { kind: 'inbound', message: { id: 'yes', atMs: waiting.state.outageRetry!.dueAtMs + 20_000, text: '1', kind: 'text', file: null }, adLead: false }, g);
    assert.equal(yes.state.stage, 'paywall'); assert.ok(yes.replies.length);
    const k = fake(), blocked = await run(waiting.state, { kind: 'retry_due', retryId: 'b', atMs: waiting.state.outageRetry!.dueAtMs, blocked: true }, k);
    assert.equal(count(k, 'extractCv'), 0); assert.equal(blocked.replies.length, 0); assert.equal(blocked.state.outageRetry, null);
    const twice = structuredClone(waiting.state); twice.profile = structuredClone(extracted);
    assert.equal((await run(twice, { kind: 'retry_due', retryId: 'c', atMs: waiting.state.outageRetry!.dueAtMs }, fake({ claims: [{ ok: false, reason: 'replacements' }] }))).state.outageRetry, null);
    const wrong = state('card'); wrong.profile = { ...structuredClone(extracted), track: 'sales', roleIds: ['sales_rep'] };
    const fixed = await run(wrong, inbound('مش مبيعات أنا محاسب خبرة ست سنين'), fake({ corrections: [{ ...down }] }));
    assert.deepEqual(fixed.state.profile?.roleIds, ['acc_general']); assert.equal(fixed.state.profile?.years, 6);
    // Typed work needs no model at all; a line that names no field still waits for one.
    for (const [said, track, years] of [['اشتغلت سيلز ملابس 3 سنين في الجيزة وعايز شغل قريب مني', 'sales', 3], ['خدمة عملاء وكول سنتر خبرة سنتين ساكنة في القاهرة', 'customer_service', 2],
      ['سكرتيرة ومعنديش خبرة قبل كده وساكنة في طنطا', 'hr_admin', 0], ['أنا محاسب عندي 25 سنة وعايز شغل قريب من بيتي في القاهرة', 'accounting', null], ['عندي 25 سنة واشتغلت في مبيعات ملابس فترة كبيرة وساكن في اسكندرية', 'sales', null]] as const) {
      const typed = await run(state(), inbound(said), fake({ extract: [{ ...down }] }));
      assert.equal(typed.state.stage, 'card', said); assert.equal(typed.state.profile?.track, track, said); assert.equal(typed.state.profile?.years, years, said);
      assert.equal(typed.handoff, null); assert.equal(typed.state.outageRetry ?? null, null);
    }
    const unknownWork = await run(state(), inbound('بشتغل في مكان كبير بقالي فترة وعايز حاجة أحسن من كده'), fake({ extract: [{ ...down }] }));
    assert.equal(text(unknownWork), copy.CV_WAITING); assert.equal(unknownWork.state.stage, 'collecting');
    // A question at the offer while no model answers: what the service is and a way to a person, never «اكتبها بطريقة تانية».
    const s = state('paywall'), h = fake(); s.profile = structuredClone(extracted); s.preview = { status: 'shown', atMs: 2, vacancyIds: ['v1'] };
    Object.assign(h.services, { offerTerms: async () => OFFER, answerQuestion: async () => ({ kind: 'down', text: '' }) });
    const asked = await run(s, inbound('طيب والشركات دي بتكلمني إمتى بعد ما أقدم؟'), h);
    assert.ok(text(asked).endsWith(copy.ASK_A_PERSON)); assert.equal(asked.handoff, null); assert.equal(asked.state.aiAnswers?.count ?? 0, 0);
  }

  for (const method of ['previewAvailability', 'claimExtraction', 'extractCv', 'transcribe', 'applyCorrection', 'buildPreview', 'markPreviewUsed', 'priceTextAr', 'moderatorActive', 'profileId'] as const) {
    const f = fake({ throws: [method] });
    const s = method === 'previewAvailability' ? state('consent') : ['buildPreview', 'markPreviewUsed', 'profileId', 'applyCorrection'].includes(method) ? state('card') : ['priceTextAr', 'moderatorActive'].includes(method) ? structuredClone(paywall!) : state();
    const input = method === 'transcribe' ? inbound('', 'voice', file('voice'))
      : ['claimExtraction', 'extractCv'].includes(method) ? inbound('', 'pdf', file('pdf'))
      : method === 'applyCorrection' ? inbound('خبرتي ست سنين') : method === 'priceTextAr' ? inbound('بكام') : method === 'moderatorActive' ? inbound('دفعت') : inbound('1');
    const r = await run(s, input, f); assert.ok(r.replies.length || r.handoff, method);
    // A thrown extraction is an outage: no retry, the busy reply, the claim given back.
    if (method === 'extractCv') { assert.equal(count(f, 'extractCv'), 1); assert.equal(text(r), copy.CV_WAITING); assert.equal(count(f, 'releaseExtraction'), 1); }
  }
  // ENG-1: operation and allowlisted class/code survive, with no arbitrary exception or customer text.
  for (const [error, errorClass, errorCode] of [
    [Object.assign(new TypeError('private exception body'), { code: 'ETIMEDOUT' }), 'TypeError', 'ETIMEDOUT'],
    [Object.assign(new Error('private exception body'), { name: 'private exception name', code: 'private exception code' }), 'UnknownError', 'unknown'],
    ['private thrown text', 'UnknownError', 'unknown'],
  ] as const) {
    const lines: string[] = []; const previousWarn = console.warn;
    console.warn = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
    try {
      const f = fake(); f.services.applyCorrection = async () => { throw error; };
      const s = state('editing'); s.editRounds = 2;
      const r = await run(s, inbound('private customer correction'), f);
      assert.equal(r.state.editRounds, 2); assert.equal(r.state.stage, 'card');
      assert.equal(text(r), copy.EDIT_NOTED); assert.deepEqual(r.state.profile, s.profile);
      assert.equal(lines.length, 1);
      assert.ok(lines[0].includes('service_failed'));
      assert.ok(lines[0].includes('"operation":"applyCorrection"'));
      assert.ok(lines[0].includes(`"errorClass":"${errorClass}"`));
      assert.ok(lines[0].includes(`"errorCode":"${errorCode}"`));
      assert.ok(!lines[0].includes('private')); assert.ok(!lines[0].includes(extracted.summaryAr!));
    } finally { console.warn = previousWarn; }
  }
  console.log('✓ throwing correction services preserve fallback and rounds and log only fixed operation/class/code');
  console.log('✓ human return prompts, service exceptions and immutable state across every tested transition');

  // Round 2 — N3: a paid conversation without processing consent is returned to the consent notice.
  {
    const s = state('consent'); s.consent = null; s.owner = 'human';
    s.paid = { activationId: 'a1', atMs: 3, by: 'staff' };
    s.handoff = { reason: 'subscribe', atMs: 4, inboundId: 'sub', resumeStage: 'consent' };
    const f = fake();
    const r = await run(s, { kind: 'returned_to_sanad', by: 'staff', atMs: ++clock }, f);
    assert.equal(r.state.stage, 'consent'); assert.equal(r.state.owner, 'sanad'); assert.equal(text(r), copy.CONSENT_NOTICE);
    assert.equal(r.state.onboarding, null);
    // Consent then starts onboarding (paid), never the free preview.
    const g = await run(r.state, inbound('موافق'), f);
    assert.equal(g.state.stage, 'onboarding'); assert.equal(count(f, 'previewAvailability'), 0);
  }
  // Round 2 — N4: once a voice intake was transcribed, an extraction without a provider keeps the attempt.
  for (const error of ['no_provider', 'budget_exhausted'] as const) {
    const f = fake({ extract: [{ ok: false, error }] });
    const r = await run(state('awaiting_cv'), inbound('', 'voice', file('voice')), f);
    assert.equal(count(f, 'claimExtraction'), 1); assert.equal(count(f, 'transcribe'), 1);
    assert.equal(count(f, 'releaseExtraction'), 0, `${error}: transcription already ran`);
    // They said what they do, so the card is made from their own words.
    assert.equal(r.state.stage, 'card'); assert.equal(r.state.profile?.track, 'accounting'); assert.equal(r.state.profile?.years, 4); assert.equal(r.state.profile?.governorate, 'cairo');
  }
  {
    // Typed CV text: nothing ran, so the attempt is still given back.
    const f = fake({ extract: [{ ok: false, error: 'no_provider' }] });
    await run(state('awaiting_cv'), inbound('أنا محاسب تكاليف خبرة خمس سنين في مدينة نصر وبشتغل على SAP وExcel'), f);
    assert.equal(count(f, 'releaseExtraction'), 1);
  }
  // Round 2 — F7 rest: a long payment/subscription question at the card or in onboarding reaches a human.
  {
    const long = 'I would like to subscribe to Sanad. Please tell me the payment instructions so I can complete it today.';
    assert.ok(long.length >= 80);
    for (const stage of ['card', 'editing'] as const) {
      const f = fake(); const r = await run(state(stage), inbound(long), f);
      assert.ok(r.handoff); assert.equal(r.state.owner, 'human'); assert.equal(count(f, 'applyCorrection'), 0);
    }
    const o = state('onboarding'); o.paid = { activationId: 'a2', atMs: 3, by: 'staff' };
    o.onboarding = { step: 'salary', retries: 0, answers: {} };
    const f = fake(); const r = await run(o, inbound('محدش رد عليا من امبارح بخصوص الاشتراك، ازاي ادفع باقي المبلغ لو سمحت؟ مستني رد'), f);
    assert.equal(r.handoff?.reason, 'payment');
    // A long CV text in awaiting_cv that mentions «اشتراك» is still a CV (cap 80 there).
    const g = fake();
    const cv = await run(state('awaiting_cv'), inbound('محاسب خبرة سبع سنين، عندي اشتراك في نقابة التجاريين، بشتغل على Odoo وExcel في شركة مقاولات بالجيزة'), g);
    assert.equal(cv.handoff, null); assert.equal(count(g, 'extractCv'), 1);
  }
  console.log('✓ round-2 fixes: paid return needs consent, no refund after a paid transcription, long payment questions');
}
// One after the other: both move the shared clock.
const mainDone = main().catch(err => { console.error(err); process.exitCode = 1; });
// Live Muse test Dec 21 (owner 1-أ, S3): everyday yes-words, trust questions, a mid-onboarding residence fix, courtesy.
(async () => {
  await mainDone;
  {
    const f = fake(); const s = state('consent'); s.consent = null;
    let r = await run(s, inbound('', 'pdf', file('pdf')), f);
    r = await run(r.state, inbound('ماشي'), f);
    assert.equal(count(f, 'extractCv'), 1, 'consent «ماشي» starts the free analysis'); assert.ok(r.state.consent);
  }
  {
    const s = state('onboarding'); s.profile = structuredClone(extracted); s.profileConfirmedAtMs = 3;
    s.onboarding = { step: 'apply_consent', retries: 0, answers: {} };
    const f = fake(); f.services.masterApproved = async () => null;
    const r = await run(s, inbound('ماشي يا باشا'), f);
    assert.equal(r.state.stage, 'cv_review', 'apply consent «ماشي يا باشا» = granted');
    assert(r.events.some(e => e.name === 'apply_consent_granted'));
  }
  for (const stage of ['paywall', 'active'] as const) {
    const s = state(stage); s.profile = structuredClone(extracted);
    if (stage === 'paywall') s.preview = { status: 'shown', atMs: 1, vacancyIds: ['v1'] };
    const f = fake(); const r = await run(s, inbound('انتو مين؟ ده نصب ولا ايه'), f);
    assert(text(r).includes(copy.TRUST_ANSWER), stage); assert.equal(r.handoff, null, stage); assert.equal(r.state.stage, stage);
    noAi(f);
  }
  {
    const s = state('onboarding'); s.profile = structuredClone(extracted);
    s.onboarding = { step: 'salary', retries: 0, answers: { residency: { governorate: 'giza', metro: 'greater_cairo', text: 'الدقي' } } };
    const f = fake(); const r = await run(s, inbound('لا استنى انا ساكن فاكتوبر مش الدقي'), f);
    assert.deepEqual(r.state.onboarding?.answers.residency, { governorate: 'giza', metro: 'greater_cairo', text: 'اكتوبر' });
    assert.equal(r.state.onboarding?.step, 'salary');
    assert(text(r).startsWith(copy.residencyCorrectedAr('اكتوبر')), text(r)); assert(text(r).includes(questionFor('salary')));
    assert.equal(r.handoff, null); noAi(f);
  }
  {
    const s = state('active'); const f = fake();
    const r = await run(s, inbound('ربنا يكرمك يا باشا'), f);
    assert.equal(r.handoff, null); assert.equal(r.state.unknownCount, 0); noAi(f);
  }
  {
    // S5: a stray non-CV image after the card keeps the card, the profile and the accepted CV (live test Dec 21).
    const f = fake({ extract: [{ ok: false, error: 'not_cv' }] }); const s = state('card');
    s.cvSource = [{ kind: 'pdf', fileId: 'accepted-cv', text: null, mimeType: 'application/pdf', bytes: 1000, pages: 2, inboundId: 'cv', atMs: 1 }];
    const stray = file('image');
    let r = await run(s, inbound('', 'image', stray), f);
    assert.equal(r.state.stage, 'collecting');
    r = await run(r.state, inbound('بس كده'), f);
    assert.equal(count(f, 'extractCv'), 1); assert.equal(r.state.stage, 'card');
    assert(text(r).startsWith(copy.REPLACEMENT_REJECTED), text(r)); assert(!text(r).includes(copy.NOT_CV));
    assert.deepEqual(r.state.profile, s.profile); assert.deepEqual(r.state.cvSource, s.cvSource);
    assert.deepEqual(r.purgeFileIds, [stray.fileId]); assert.equal(r.state.cvParts.length, 0);
    assert(r.events.some(e => e.name === 'replacement_rejected')); assert(!r.events.some(e => e.name === 'extraction_failed'));
    // A first upload that is not a CV keeps today's behaviour.
    const g = fake({ extract: [{ ok: false, error: 'not_cv' }] }); const first = state('consent'); first.consent = null;
    let q = await run(first, inbound('', 'pdf', file('pdf')), g); q = await run(q.state, inbound('موافق'), g);
    assert.equal(q.state.stage, 'awaiting_cv'); assert(text(q).includes(copy.NOT_CV));
  }
  { // Campaign 2026-12-23: «لمسحه اكتب «امسح بياناتي»» under the city question was typed back as the next step, and they erased themselves.
    assert.deepEqual(Object.entries(copy).filter(([, line]) => [line].flat().some(l => typeof l === 'string' && l.includes('امسح بياناتي'))).map(([name]) => name).filter(name => name !== 'CONSENT_NOTICE_V1'),
      ['ERASE_WHILE_STOPPED'], 'nothing we ask names the order, except to somebody who has just asked for it');
    const seen = { controlDelivered: true }, opening = state('job_search'); opening.consent = null; opening.cvParts = [];
    const field = await run(opening, inbound('محاسب'), fake(seen)), shown = text(field);
    assert.ok(shown.includes('وبنمسحه وقت ما تطلب')); assert.ok(shown.endsWith(copy.ASK_JOB_PLACE)); assert.ok(copy.isSearchPrompt(shown));
    const ask = async (s: FunnelState, said = 'امسح بياناتي', f = fake(seen)) => { const r = await run(s, inbound(said), f); assert.equal(text(r), copy.CONFIRM_ERASURE, s.stage); assert.equal(r.erase, false); assert.deepEqual(r.purgeFileIds, []); return r.state; };
    const asked = await ask(field.state);
    assert.ok(copy.CONFIRM_ERASURE.includes('هيتمسح') && copy.CONFIRM_ERASURE.includes('هيقف'));
    for (const said of ['1', '١', 'ايوه', 'امسح', 'امسحها', '1 للمسح', 'واحد', 'امسح بياناتي', 'عايزكم تمسحوا بياناتي']) {
      const r = await run(asked, inbound(said), fake(seen)); assert.equal(r.erase, true, said); assert.equal(r.state.stage, 'erased', said); assert.equal(text(r), copy.ERASED, said); assert.equal(r.state.erasureAskedAtMs, null);
    }
    for (const said of ['2', 'لا', 'نكمّل', 'كمل', '2 نكمل', 'مش عايز امسح بياناتي', 'لا متمسحش']) {
      const r = await run(asked, inbound(said), fake(seen)); assert.equal(r.erase, false, said); assert.equal(r.state.stage, 'job_search', said); assert.equal(text(r), copy.ASK_JOB_PLACE, said);
      const f = fake(seen); const next = await run(r.state, inbound('القاهرة'), f); assert.equal(next.state.jobSearch?.place?.governorate, 'cairo', said);
      await ask(r.state); // A no closes the question: another request, even the same day, is asked about again.
    }
    // An ordinary answer to the question they were at goes on from there; asking once more within the day erases at once.
    const answered = await run(asked, inbound('القاهرة'), fake(seen)); assert.equal(answered.erase, false); assert.equal(answered.state.jobSearch?.place?.governorate, 'cairo'); assert.equal(answered.state.pendingControl, null);
    assert.equal((await run(answered.state, inbound('امسح بياناتي'), fake())).erase, true);
    // No answer: nothing is erased and nobody is reminded; a day later the step is still theirs.
    const quiet = await run(asked, { kind: 'retry_due', retryId: 'control_9', atMs: asked.pendingControl!.atMs + FUNNEL_LIMITS.controlConfirmTtlMs }, fake(seen));
    assert.equal(quiet.erase, false); assert.deepEqual(quiet.replies, []); assert.equal(quiet.state.stage, 'job_search'); clock = Math.max(clock, asked.pendingControl!.atMs + FUNNEL_LIMITS.controlConfirmTtlMs);
    await ask(quiet.state);
    // «2» brings back the question of every step before the subscription.
    for (const [stage, prompt] of [['routing', copy.ROUTING_QUESTION], ['consent', copy.CONSENT_REASK], ['refused', copy.REFUSED_HINT], ['awaiting_cv', copy.ASK_CV], ['collecting', copy.COLLECT_HINT], ['card', copy.CARD_REASK], ['editing', copy.EDIT_ASK], ['paywall', copy.PAYWALL_MENU]] as const) {
      const at = await ask(state(stage)), back = await run(at, inbound('2'), fake(seen)); assert.equal(back.state.stage, stage); assert.ok(text(back).includes(prompt), stage + ': ' + text(back));
      assert.equal((await run(at, inbound('1'), fake(seen))).erase, true, stage);
    }
    // «موافق» may be the answer to the consent question underneath: neither a consent nor an erasure until it is clear.
    const notice = state('consent'); notice.consent = null;
    const unclear = await run(await ask(notice), inbound('موافق'), fake(seen)); assert.equal(text(unclear), copy.CONFIRM_ERASURE_AGAIN); assert.equal(unclear.consents.length, 0); assert.equal(unclear.erase, false);
    const kept = await run(unclear.state, inbound('2'), fake(seen)); assert.equal(kept.state.stage, 'consent'); assert.equal((await run(kept.state, inbound('موافق'), fake(seen))).consents.length, 1);
    for (const said of ['1', 'موافق']) assert.equal((await run(unclear.state, inbound(said), fake())).erase, true, said + ': no proof of delivery is needed the second time');
    const wordy = await run(unclear.state, inbound('موافق وعندي خبرة ٥ سنين'), fake(seen)); assert.equal(wordy.erase, false); assert.equal(wordy.consents.length, 0); assert.equal(text(wordy), copy.CONSENT_REASK);
    // «1» quoting another of our messages answers that one.
    const quoting = () => { const q = inbound('1'); if (q.kind === 'inbound') q.message.quotedRef = 'older'; return q; };
    let quoted = await run(await ask(field.state), quoting(), fake()); assert.equal(text(quoted), copy.CONFIRM_ERASURE_AGAIN);
    quoted = await run(quoted.state, quoting(), fake()); assert.equal(quoted.erase, false); assert.equal(text(quoted), copy.ASK_JOB_PLACE); assert.equal((await run(quoted.state, inbound('امسح بياناتي'), fake())).erase, true);
    // A subscriber, a stopped chat, a chat with the staff, and a request the gateway has already carried out: at once.
    for (const [name, patch] of [['subscriber', { stage: 'active', paid: { activationId: 'p', atMs: 1, by: 'staff' } }], ['stopped', { stage: 'stopped', stoppedAtMs: 1 }], ['staff', { owner: 'human' }]] as const)
      assert.equal((await run({ ...state('card'), ...patch } as FunnelState, inbound('امسح بياناتي'), fake())).erase, true, name);
    const saved = inbound('امسح بياناتي'); if (saved.kind === 'inbound') saved.erasureSaved = true;
    assert.equal((await run(state('card'), saved, fake())).erase, true);
    // The answer in a voice note.
    const spoken = await run(await ask(state('card')), inbound('', 'voice', file('voice')), fake({ ...seen, voice: { ok: true, text: 'ايوه امسحوها' } })); assert.equal(spoken.erase, true);
    // «يا ريت نمسح البيانات» at the offer got a goodbye.
    const offer = state('paywall'); offer.profile = structuredClone(extracted);
    for (const said of ['يا ريت نمسح البيانات', 'احنا نمسح البيانات خالص', 'ممكن تمسحوا البيانات من عندكم']) { const f = fake(seen), at = await ask(offer, said, f); noAi(f); assert.equal((await run(at, inbound('1'), f)).erase, true, said); }
    console.log('✓ erasure before the subscription is asked about once, never lost and never taken for the next step');
  }
  { // Campaign 2026-12-23: «موافق», «واحد» and three voice notes under the card brought the same card five times.
    for (const said of ['موافق', 'واحد', 'ماشي']) assert.equal((await run(state('card'), inbound(said), fake())).state.stage, 'paywall', said);
    assert.equal(text(await run(state('card'), inbound('اتنين'), fake())), copy.EDIT_ASK);
    const undelivered = state('card'); undelivered.cardQuestion = null; assert.equal((await run(undelivered, inbound('موافق'), fake())).state.stage, 'card', 'only a card they have on their screen');
    const same = () => fake({ voice: { ok: true, text: 'يا فندم أنا مستني من بدري والله' }, corrections: [{ ok: true, profile: structuredClone(extracted) }] }), voice = () => inbound('', 'voice', file('voice'));
    let r = await run(state('card'), voice(), same()); assert.ok(text(r).startsWith('راجع بياناتك')); assert.equal(r.state.unknownCount, 1);
    assert.equal((await run(r.state, inbound('٣'), fake())).handoff?.reason, 'unclassified');
    r = await run(r.state, voice(), same()); assert.equal(text(r), copy.EDIT_NOTED); assert.equal(r.handoff, null);
    assert.equal((await run(r.state, inbound('واحد'), fake())).state.stage, 'paywall');
    assert.equal((await run(r.state, voice(), same())).handoff?.reason, 'unclassified');
    let digits = await run(state('card'), inbound('٣'), fake()); assert.equal(text(digits), copy.CARD_REASK); digits = await run(digits.state, inbound('٥'), fake()); assert.equal(digits.handoff?.reason, 'unclassified');
    // A correction that did change the card starts the count again.
    const changed = await run((await run(state('card'), voice(), same())).state, inbound('خبرتي في التكاليف مش العام'), fake()); assert.equal(changed.state.unknownCount, 0); assert.equal(changed.handoff, null);
    console.log('✓ the card is confirmed by «موافق» and «واحد», and nobody meets it for ever');
  }
  { // Campaign 2026-12-23: «انا محاسبة», accounting jobs shown, then a CV read as something else: «مجالك الأساسي لسه مش عند سند».
    const read = () => fake({ extract: [{ ok: true, profile: { ...structuredClone(extracted), track: null, roleIds: [] } }] });
    const named = state('awaiting_cv'); named.wantedField = { track: 'accounting', roleId: 'acc_general' };
    const r = await run(named, inbound('', 'pdf', file('pdf')), read()); assert.equal(r.state.stage, 'card'); assert.equal(r.state.profile?.track, 'accounting'); assert.deepEqual(r.state.profile?.roleIds, ['acc_general']);
    // A menu number alone claims no accounting work.
    const picked = state('awaiting_cv'); picked.wantedField = { track: 'accounting', roleId: null };
    assert.equal(text(await run(picked, inbound('', 'pdf', file('pdf')), read())), copy.pickFieldAr());
  }
  {
    // Audit #2/#3 (Dec 21): a yes/no answers the pending STOP/erasure question, never the step underneath; it lapses in 24 h.
    const base = state('onboarding'); base.profile = structuredClone(extracted); base.profileConfirmedAtMs = 3;
    base.onboarding = { step: 'apply_consent', retries: 0, answers: {} };
    const f = fake(); f.services.masterApproved = async () => null;
    const asked = await run(base, inbound('هو ينفع امسح بياناتي من هنا؟'), f);
    assert.equal(asked.state.stage, 'confirming_control'); assert.equal(text(asked), copy.CONFIRM_ERASURE);
    const yes = await run(asked.state, inbound('موافق'), f);
    assert.equal(yes.state.applyConsent, null, '«موافق» is not apply consent'); assert.equal(text(yes), copy.CONFIRM_ERASURE_AGAIN);
    assert.equal(yes.state.pendingControl?.resumeStage, 'onboarding'); assert.equal(yes.erase, false);
    const no = await run(asked.state, inbound('لا'), f);
    assert.equal(no.state.applyConsent, null, '«لا» is not a refusal of apply consent');
    assert.equal(no.state.stage, 'onboarding'); assert.equal(text(no), questionFor('apply_consent'));
    const delivered = fake({ controlDelivered: true });
    // «موافق» can belong to the question underneath: asked once more, then it is a yes.
    const erased = await run((await run(asked.state, inbound('موافق'), delivered)).state, inbound('موافق'), delivered);
    assert.equal((await run(asked.state, inbound('ايوه'), delivered)).erase, true);
    assert.equal(erased.state.stage, 'erased'); assert.equal(erased.erase, true);
    // Lapsed: a «1» a day later never erases, and the tick's retry_due input restores the paused stage.
    const old = structuredClone(asked.state); old.pendingControl!.atMs = clock - FUNNEL_LIMITS.controlConfirmTtlMs - 1;
    const late = await run(old, inbound('1'), delivered);
    assert.equal(late.erase, false); assert.equal(text(late).split('\n\n')[0], copy.CONTROL_EXPIRED); assert.equal(late.state.stage, 'onboarding');
    assert.equal(late.state.pendingControl, null); assert(late.events.some(e => e.name === 'control_expired'));
    const ticked = await run(old, { kind: 'retry_due', retryId: 'control_1', atMs: ++clock }, delivered);
    assert.equal(ticked.state.stage, 'onboarding'); assert.equal(ticked.state.pendingControl, null); assert.equal(ticked.replies.length, 0);
    // Codex review 10: after the tick lapsed it, and with more written under the «1», it is still no consent.
    const notice = state('consent'); notice.pendingControl = { kind: 'erasure', inboundId: 'asked', atMs: clock - FUNNEL_LIMITS.controlConfirmTtlMs - 1, resumeStage: 'consent' }; notice.stage = 'confirming_control'; notice.consent = null;
    for (const yes of ['1', 'موافق', '1\nدلوقتي']) {
      const sameTurn = await run(notice, inbound(yes), fake()); assert.equal(text(sameTurn).split('\n\n')[0], copy.CONTROL_EXPIRED, yes); assert.equal(sameTurn.consents.length, 0);
      const byTick = await run(notice, { kind: 'retry_due', retryId: 'control_3', atMs: ++clock }, fake()), later = await run(byTick.state, inbound(yes), fake());
      assert.equal(text(later).split('\n\n')[0], copy.CONTROL_EXPIRED, yes); assert.equal(later.consents.length, 0); assert.equal((await run(later.state, inbound('موافق'), fake())).consents.length, 1);
    }
    const refused = { ...structuredClone(notice), stage: 'confirming_control' as const, pendingControl: { ...notice.pendingControl!, resumeStage: 'refused' as const } };
    const lapsed = await run(refused, { kind: 'retry_due', retryId: 'control_4', atMs: ++clock }, fake()); assert.equal((await run(lapsed.state, inbound('1'), fake())).consents.length, 0);
    const fresh = await run(asked.state, { kind: 'retry_due', retryId: 'control_2', atMs: ++clock }, delivered);
    assert.equal(fresh.state.stage, 'confirming_control', 'a fresh question is kept');
  }
  {
    // Audit #7: «افصل الإيميل» as an image caption withdraws Gmail like a text message does.
    const f = fake({ gmail: true, connected: true, gmailReply: 'تم فصل الإيميل' }); const s = state('active');
    const r = await run(s, inbound('افصل الإيميل', 'image', file('image')), f);
    assert.equal(count(f, 'gmailCommand'), 1); assert.equal(f.calls.find(c => c.name === 'gmailCommand')!.args[0], 'disconnect');
    assert.equal(text(r), 'تم فصل الإيميل');
    // Audit #19: the excluded list is echoed back as parsed.
    const o = state('onboarding'); o.profile = structuredClone(extracted);
    o.onboarding = { step: 'excluded', retries: 0, answers: {} };
    const ex = await run(o, inbound('Acme وNile'), fake());
    assert.deepEqual(ex.state.onboarding?.answers.excludedEmployers, ['Acme', 'Nile']);
    assert(text(ex).startsWith(copy.excludedSavedAr(['Acme', 'Nile'])), text(ex));
  }
  {
    // Codex reviews 21 and 22: a yes to something else, a yes taken back, and a refusal under a «تمام» never start the analysis.
    const list = state('job_search'); list.consent = null; list.cvParts = [];
    list.jobSearch = { field: { track: 'accounting', roleId: 'acc_general' }, place: { governorate: 'giza', metro: null }, offeredFor: 'accounting' };
    list.processingNotice = { atMs: 1, inboundId: 'offer', sentAtMs: 1 };
    const notice = state('consent'); notice.consent = null; notice.processingNotice = { atMs: 1, inboundId: 'offer', sentAtMs: 1 };
    for (const base of [list, notice]) {
      for (const said of ['موافق على التانية', 'موافق\nعلى الوظيفة التانية', 'موافق\nلا شكرا', 'موافق لا شكرا', 'موافق على محاسب التكاليف', 'موافق اشتغل بمرتب 5000', 'موافق أنزل مقابلة بكره', 'موافق عليها', 'موافق بس محدش يشوف الكلام ده', 'موافق خلاص متبعتوش تاني', 'موافق ومش موافق', 'موافق بس ما تحللوش بياناتي', 'موافق\nبس مش عايزكم تحللوا بياناتي', 'تمام\nمش عايز حد يحلل بياناتي', 'موافق\nبعد ما اشوف الوظايف', 'موافق امسحوا بياناتي',
        'تمام\nمش موافق', 'موافق\nمن غير ذكاء اصطناعي', 'موافق\nبس من غير ما تشوفوا بياناتي', 'موافق\nلا خلاص مش عايز', 'موافق\nلو بياناتي هتفضل سرية'])
        assert.equal((await run(base, inbound(said), fake())).consents.filter(c => c.decision !== 'refused').length, 0, base.stage + ': ' + said);
      for (const said of ['موافق على تحليل بياناتي وأنا طالب في السنة التانية', 'موافق على استخدام البيانات المرسلة', 'موافق على كل حاجة', 'موافق على الشروط', 'موافق على طول', 'موافقه بس مش اكتر من 3 ساعات ويكون عربي', 'موافق\nمدخل بيانات من غير خبرة', 'موافق\nمش عايز شغل مبيعات', 'موافق\nاشتغلت محاسب بعد التخرج', 'موافق بعد كدا هتبعتلي المكان والعنوان', 'ماشي انا موافقه بس يكون حاجه اعرف فيها', 'موافق وعندي خبرة ٥ سنين', 'موافق\nمعنديش CV'])
        assert.equal((await run(base, inbound(said), fake())).consents.length, 1, base.stage + ': ' + said);
    }
    assert.equal((await run(notice, inbound('تمام\nمش عايز حد يحلل بياناتي'), fake())).state.stage, 'refused');
    // «عايز تمسحوا بياناتي» then «موافق امسحوها»: it answers our question about the erasure.
    const asked = await run(notice, inbound('عايز تمسحوا بياناتي'), fake()); assert.equal(text(asked), copy.CONFIRM_ERASURE);
    const erased = await run(asked.state, inbound('موافق امسحوها'), fake({ controlDelivered: true })); assert.equal(erased.erase, true); assert.equal(erased.consents.length, 0);
    for (const said of ['موافق امسحوها', 'موافق ان شاء الله', 'موافق وعندي خبرة ٥ سنين']) {
      const early = await run(asked.state, inbound(said), fake()); assert.equal(early.erase, false, said); assert.equal(text(early), copy.CONFIRM_ERASURE_AGAIN, said); assert.equal(early.consents.length, 0, said);
    }
    const lapsed = structuredClone(asked.state); lapsed.pendingControl!.atMs = clock - FUNNEL_LIMITS.controlConfirmTtlMs - 1;
    const late = await run(lapsed, inbound('موافق امسحوها'), fake({ controlDelivered: true })); assert.equal(text(late).split('\n\n')[0], copy.CONTROL_EXPIRED); assert.equal(late.erase, false);
    // A greeting under a file is manners; the file is the message (Codex review 24).
    for (const caption of ['السلام عليكم', 'شكرا', 'تمام']) {
      const cv = state('awaiting_cv'); cv.profile = null; cv.cvParts = [];
      const f = fake(), r = await run(cv, inbound(caption, 'pdf', file('pdf')), f); assert.equal(count(f, 'extractCv'), 1, caption); assert.equal(r.purgeFileIds.length, 0, caption);
    }
    // A file captioned «CV» is the CV: queued for the consent, also right after «عندك CV جاهز؟ ابعته».
    for (const base of [list, { ...list, cvInvited: true }, notice]) {
      const f = fake(), r = await run(base, inbound('CV', 'pdf', file('pdf')), f); assert.equal(r.handoff, null, base.stage); assert.equal(r.state.cvParts.length, 1, base.stage); assert.equal(count(f, 'extractCv'), 0);
    }
    // Distress is heard before the money, also in a caption under a screenshot.
    const paying = state('paywall'); paying.payment = { awaitingReceipt: true, screenshotAsked: false };
    for (const message of [inbound('دفعت ٢٥٠ ومحدش رد عليا، أنا هنتحر'), inbound('انا هنتحر', 'image', file('image'))]) {
      const cry = await run(paying, message, fake()); assert.equal(cry.handoff?.reason, 'distress'); assert.equal(text(cry), copy.DISTRESS);
    }
  }
  {
  // Campaign 2026-12-23, the model down for hours: «الخطوات بسيطة» goes out once, then a person or the way to pay.
  const down = () => { const h = fake(); Object.assign(h.services, { offerTerms: async () => OFFER, paymentInstructionsAr: async () => 'PAY', answerQuestion: async () => ({ kind: 'down', text: '' }) }); return h; };
  const s = state('paywall'); s.profile = structuredClone(extracted); s.preview = { status: 'shown', atMs: 2, vacancyIds: ['v1'] };
  const first = await run(s, inbound('طيب والشركات دي بتكلمني إمتى بعد ما أقدم؟'), down());
  assert.ok(text(first).endsWith(copy.ASK_A_PERSON)); assert.equal(first.handoff, null);
  const second = await run(first.state, inbound('طيب ولو مفيش شركة ردت عليا؟'), down());
  assert.equal(second.handoff?.reason, 'unclassified'); assert.ok(!text(second).includes(copy.ASK_A_PERSON));
  const how = await run(first.state, inbound('إزاي'), down());
  assert.equal(how.handoff, null); assert.ok(!text(how).includes(copy.howItWorksAr(OFFER))); assert.ok(text(how).includes('تبدأ'), text(how));
  const later = structuredClone(first.state); later.toldHowAtMs = clock - 25 * 3_600_000;
  assert.ok(text(await run(later, inbound('طيب ولو مفيش شركة ردت عليا؟'), down())).endsWith(copy.ASK_A_PERSON));
  for (const said of ['هو الدفع ازار', 'هو الدفع ازاى', 'طب الدفع فين']) assert.ok(text(await run(s, inbound(said), down())).includes('PAY'), said);
  for (const said of ['اكلم موظف', 'عايز حد من الفريق يكلمني', 'ابعتولي رقم موظف']) { const r = await run(s, inbound(said), down()); assert.equal(r.state.owner, 'human', said); assert.ok(!text(r).includes('الخطوات'), said); }
  for (const said of ['هشوف', 'هشوف وارد عليك', 'هرجع اسال ابني وارد عليكم']) { const r = await run(s, inbound(said), down()); assert.equal(r.handoff, null, said); assert.ok(!text(r).includes('الخطوات') && !text(r).includes('PAY'), said); }
  // What holds them back has a line of its own while nobody can read the rest; the steps under «ظروفي متسمحش» read like nobody listened.
  for (const [said, line] of [['لا تمام شكرا\nظروفي حاليا متسامحش ادفع', copy.NO_MONEY], ['معيش فلوس دلوقتي', copy.NO_MONEY], ['ظروفي صعبه شويه', copy.NO_MONEY], ['مش واثق فيكم', copy.TRUST_ANSWER], ['خايف تكون نصب', copy.TRUST_ANSWER],
    ['الوظايف دي بعيده عني', copy.SEARCH_ELSEWHERE], ['مش عاجباني الوظايف', copy.SEARCH_ELSEWHERE], ['محتاج افكر', copy.LATER], ['هستخير ربنا', copy.LATER], ['هشاور جوزي', copy.LATER],
    ['المرتب كام', copy.EARLY_ANSWERS.salary], ['هو في ضمان', copy.EARLY_ANSWERS.guarantee]] as const) {
    const r = await run(s, inbound(said), down()); assert.equal(r.handoff, null, said); assert.ok(text(r).startsWith(line), said + ' -> ' + text(r)); assert.ok(!text(r).includes('الخطوات'), said);
  }
  { const paying = structuredClone(s); paying.payment = { awaitingReceipt: true, screenshotAsked: false }; assert.equal((await run(paying, inbound('معيش فودافون كاش'), down())).handoff?.reason, 'payment'); }
  // A doubt repeated goes to a person; a buyer is never wished a good day.
  for (const said of ['ظروفي متسمحش ادفع', 'مش واثق فيكم', 'الوظايف مش مناسبة']) {
    const one = await run(s, inbound(said), down()), two = await run(one.state, inbound(said), down()); assert.equal(one.handoff, null, said); assert.ok(two.handoff, said);
  }
  for (const said of ['مقدرش ادفع غير بالفيزا', 'مش قادر ادفع 700 عايز الاسبوع', 'فكرت وهشترك', 'فكرت وموافق', 'انا فكرت خلاص وهبدأ', 'انا مش قلقان هبدأ معاكم', 'كنت قلقان بس خلاص هشترك', 'هروح احول دلوقتي وارجعلك', 'هقبض بكره واشترك وارجعلك'])
    assert.equal(text(await run(s, inbound(said), down())), copy.choosePlanAr(OFFER), said);
  for (const said of ['معنديش فلوس في المحفظة هحول من البنك', 'مش هعرف ادفع من الموبايل هروح فوري', 'الرقم مش شغال مش هعرف ادفع', 'هشوف حد يحولي']) {
    const paying = structuredClone(s); paying.payment = { awaitingReceipt: true, screenshotAsked: false };
    assert.equal((await run(paying, inbound(said), down())).handoff?.reason, 'payment', said);
  }
  assert.equal(text(await run(s, inbound('هجيب الفلوس وارجعلك'), down())), copy.LATER);
  // Second reader, the same evening. Money before any offer:
  for (const stage of ['awaiting_cv', 'card', 'job_search', 'new'] as const) for (const said of ['بعد ما دفعت محدش رد عليا', 'لما حولت الفلوس محدش بعتلي حاجة', 'انا دفعت 250 واتنصب عليا منكم', 'دفعت 250 لمكتب سند ومحدش فعل الاشتراك', 'سددت الاشتراك من يومين وفين الشغل'])
    assert.equal((await run(state(stage), inbound(said), fake())).handoff?.reason, 'payment', stage + ' ' + said);
  for (const said of ['دفعت 2000 لمكتب توظيف ومشتغلتش', 'دفعت فلوس كورس محاسبة', 'حولت من كلية هندسة لتجارة سنة 2019', 'لو دفعت 250 هشتغل']) assert.equal((await run(state('awaiting_cv'), inbound(said), fake())).handoff, null, said);
  for (const caption of ['حولت ومحدش رد', 'ده ايصال الدفع', 'صورة التحويل']) { const f = fake(), r = await run(state('awaiting_cv'), inbound(caption, 'image', file('image')), f); assert.equal(r.handoff?.reason, 'payment', caption); noAi(f); }
  // The next independent reading. A caption that says the file is sent is no payment, and an accountant's past is no transfer to us.
  for (const stage of ['awaiting_cv', 'job_search', 'consent', 'new'] as const) for (const kind of ['pdf', 'image'] as const) for (const caption of ['تم', 'بعته', 'وصلك', 'اشتغلت محاسب حولت حسابات الشركه وسددت موردين'])
    assert.notEqual((await run(state(stage), inbound(caption, kind, file(kind)), fake())).handoff?.reason, 'payment', stage + kind + caption);
  for (const [stage, said] of [['awaiting_cv', 'محاسبه في مدرسه سددت التامينات والضرايب وعملت مرتبات 150 موظف'], ['awaiting_cv', 'مدير مبيعات خبره 8 سنين حققت تارجت وحولت فرع خسران لفرع بيكسب 200 الف جنيه'], ['job_search', 'كنت بدفع مرتبات العمال وحولت فلوس للموردين انا محاسب'],
    ['job_search', 'محاسب القاهره وحولت شهاداتي وكورسات ب 3000'], ['new', 'محاسب حولت مبالغ وسددت موردين 5000 فاتوره القاهره'], ['card', 'زود سددت فواتير موردين بمبلغ مليون'], ['awaiting_cv', 'واحد نصاب قالي ادفع 300 جنيه ودفعت ومحدش رد']] as const)
    assert.equal((await run(state(stage), inbound(said), fake())).handoff, null, said);
  assert.equal((await run(state('consent'), inbound('موافق وكنت محاسب سددت شيكات بمبلغ كبير'), fake())).state.stage, 'awaiting_cv');
  for (const [stage, said] of [['new', 'انا دفعت'], ['new', 'تم الدفع'], ['new', 'دفعت 250 ومحدش رد عليا ليه؟'], ['job_search', 'دافع 250 ومحدش رد'], ['job_search', 'بعتلكو ٢٥٠ على المحفظه']] as const)
    assert.equal((await run(state(stage), inbound(said), fake())).handoff?.reason, 'payment', said);
  // Already paid: the payment details never go out again.
  assert.ok(!text(await run(s, inbound('من ساعة ما دفعت مفيش رد'), fake())).includes('PAY'));
  // A no, a fear, a condition or a question at the offer, while nobody can read it, is never taken for buying.
  for (const said of ['مش هدفع ولا مليم', 'لن اشترك', 'مش ناوي اشترك', 'عمري ما هحول فلوس', 'انا غير موافق على الدفع', 'فكرت ومش هشترك']) {
    const one = await run(s, inbound(said), down()), two = await run(one.state, inbound('قولتلك ' + said), down());
    assert.ok(text(one).startsWith(copy.OFFER_GOODBYE.slice(0, 6)) || text(one).includes('موقّفك'), said + ' -> ' + text(one)); assert.ok(!text(two).includes('PAY') && !text(two).includes('تبدأ بأنهي'), said);
  }
  for (const [said, line] of [['خايف احول وتنصبوا عليا', copy.TRUST_ANSWER], ['انا اشتركت قبل كده في موقع ونصبوا عليا', copy.TRUST_ANSWER], ['هدفع بعد ما اشتغل', copy.NO_MONEY], ['هدفع لما اقبض', copy.NO_MONEY], ['موافق بس مش معايا فلوس', copy.NO_MONEY],
    ['لو اشتركت ومجاش شغل فلوسي ترجع؟', copy.refundAnswerAr(OFFER)]] as const) assert.equal(text(await run(s, inbound(said), down())), line, said);
  for (const said of ['عايز اسبوع مجاني', 'ليه اشترك اصلا؟', 'انا كنت شغال في فودافون', 'هل صاحب الشغل موافق']) assert.ok(!text(await run(s, inbound(said), down())).includes('تبدأ بأنهي'), said);
  { const paying = structuredClone(s); paying.payment = { awaitingReceipt: true, screenshotAsked: false }; assert.equal((await run(paying, inbound('رجعولي فلوسي'), down())).handoff?.reason, 'payment'); }
  { let at = s, r = null as StepResult | null; for (let i = 0; i < 3; i++) { r = await run(at, inbound('هستخير'), down()); at = r.state; } assert.ok(r!.handoff, 'the same line is not said for ever'); }
  // A plain no with a tail is still a no; a yes that ends in «بس» is still a yes.
  for (const said of ['مش موافق يا باشا', 'مش موافق على الشروط', 'مش موافق دلوقتي', 'مش موافق على حاجه زي دي', 'مش موافق على سيرفرات خارجيه']) assert.equal((await run(state('consent'), inbound(said), fake())).state.stage, 'refused', said);
  for (const said of ['موافق حلل بياناتي وابعتلي وظايف في القاهره بس', 'موافق اسمي محمد علي بس']) assert.equal((await run(state('consent'), inbound(said), fake())).state.stage, 'awaiting_cv', said);
  assert.equal((await run(state('consent'), inbound('موافق تستخدم اسمي بس'), fake())).state.stage, 'consent');
  // Erase and stop, in their own words; an old employer on the card is an edit.
  for (const said of ['احذفوا رقمي من البيانات اللي عندكم', 'امسحو رقمي من بياناتكم', 'امسح رقمي من الملف بتاعكم', 'احذف كل بياناتي', 'لو سمحت متكلمونيش تاني على الرقم ده', 'متكلمونيش تاني انا لقيت شغل', 'لا ترسلون شي'])
    assert.equal((await run(s, inbound(said), fake())).state.stage, 'confirming_control', said);
  assert.notEqual((await run(state('card'), inbound('امسح كل معلومات الشركه القديمه عندكم'), fake())).state.stage, 'confirming_control');
  for (const said of ['بلاش تكتب استخدام اودو', 'بلاش تحليل بيانات دي مش مهارتي']) assert.ok(!text(await run(state('card'), inbound(said), fake())).includes(copy.LEFT), said);
  // «مش عايز» while we wait for more pages stops; «لا خلاص» says that was all.
  { const c = state('collecting'); c.cvParts = [{ kind: 'text', text: 'محاسب خبرة 4 سنين في الجيزة', inboundId: 'x', atMs: 1 } as never];
    for (const said of ['مش عايز', 'مش هكمل', 'انسى', 'بلاش']) { const f = fake(), r = await run(c, inbound(said), f); assert.equal(text(r), copy.LEFT, said); noAi(f); }
    for (const said of ['لا خلاص', 'مفيش تاني']) { const f = fake(); await run(c, inbound(said), f); assert.equal(count(f, 'extractCv'), 1, said); }
    // «خلاص مش محتاج» may be the service itself they no longer need: no model reads the pages on it.
    for (const said of ['خلاص مش محتاج', 'مش محتاج']) { const f = fake(); await run(c, inbound(said), f); noAi(f); } }
  // A number to take off the file is an edit, a complaint is no order to stop.
  for (const said of ['شيل رقمي من الملف', 'احذف رقمي من البيانات واكتب رقم تاني']) assert.notEqual((await run(state('card'), inbound(said), fake())).state.stage, 'confirming_control', said);
  for (const said of ['متكلمتش', 'متبعتوش حاجة']) assert.notEqual((await run(s, inbound(said), fake())).state.stage, 'confirming_control', said);
  for (const [said, kind] of [['لا تراسلني', 'stop'], ['محدش يكلمني تاني', 'stop'], ['شيلوني من القايمة', 'stop'], ['متكلمونيش تاني', 'stop'], ['امسحوا كل حاجة عندكم عني', 'erasure'], ['احذف رقمي من عندك', 'erasure']] as const) assert.equal((await run(s, inbound(said), fake())).state.pendingControl?.kind, kind, said);
  // About the job or the card, not about what we do with the data.
  for (const said of ['بلاش بيانات كتير انا محاسب خبرة 5 سنين في الجيزة', 'مش موافق على المبيعات انا مدخل بيانات خبرة سنتين']) { const f = fake(); await run(state(), inbound(said), f); assert.equal(count(f, 'extractCv'), 1, said); }
  for (const said of ['مش موافق على البيانات دي', 'بلاش بيانات الجيش', 'ليه القاهرة انا في الجيزة', 'ايه الغلط ده انا خبرتي 10 سنين', 'لم يتم اضافة شهادة الايكدل']) { const f = fake(); await run(state('card'), inbound(said), f); assert.equal(count(f, 'applyCorrection'), 1, said); }
  for (const said of ['مش موافق على استخدام بياناتي', 'مش موافق ان الذكاء الاصطناعي يحلل بياناتي', 'مش عايز ادي بيانات']) assert.equal(text(await run(state(), inbound(said), fake())), copy.LEFT, said);
  { const asked = state('consent'); asked.consent = null;
    for (const said of ['بلاش بعيد', 'بلاش تأخير', 'بلاش تأخير موافق', 'مش موافق على العنوان', 'موافق على انك تستخدم اسمي بس']) { const r = await run(asked, inbound(said), fake()); assert.equal(r.consents.length, 0, said); assert.equal(r.state.stage, 'consent', said); }
    for (const said of ['عايزه تفاصيل', 'وبعدين يعني ما انا مش فاهمه الموضوع عايزه توضيح اكثر', 'عايزه توضيح اكتر']) assert.ok(text(await run(asked, inbound(said), fake())).length > copy.CONSENT_REASK.length + 60, said);
    for (const said of ['لا مش موافق طبعا', 'مش موافق على بيانات', 'بلاش تحللوا حاجه', 'خلاص بلاش اتعب حد معايا', 'بلاش']) assert.equal((await run(asked, inbound(said), fake())).consents.at(-1)?.decision, 'refused', said); }
  // The list: each line once, then it counts as not understood and a person comes.
  { const list = state('job_search'); list.consent = null; list.jobSearch = { field: { track: 'accounting', roleId: null }, place: { governorate: 'cairo', metro: null }, offeredFor: 'accounting' } as never; list.processingNotice = { atMs: 1, inboundId: 'fixture', sentAtMs: 1 };
    for (const said of ['قريب من البيت', 'في محافظتي', 'مجال تاني', 'منتظر', 'بلاش القاهرة']) {
      let at = list, handed = false; const heard: string[] = [];
      for (let i = 0; i < 6 && !handed; i++) { const r = await run(at, inbound(said), fake()); heard.push(text(r)); handed = !!r.handoff; at = r.state; }
      assert.ok(handed, said); assert.notEqual(heard[0], heard[1], said);
    }
    assert.ok(text(await run(list, inbound('قريب من البيت'), fake())).startsWith(copy.CITY_LEVEL)); assert.equal(text(await run(list, inbound('بلاش القاهرة'), fake())), copy.ASK_JOB_PLACE);
    for (const [said, place] of [['عايز شغل في مصر كلها', { governorate: null, metro: 'greater_cairo' }], ['بلاش القاهره عايز الجيزه', { governorate: 'giza', metro: 'greater_cairo' }]] as const) assert.deepEqual((await run(list, inbound(said), fake())).state.jobSearch?.place, place, said);
    for (const said of ['عندي 30 عميل', 'عندي 20 الف مرتب دلوقتي', 'المرتب من 5 ل 7', 'خبره من 3 ل 5 سنين', 'هكلمكم بعد العصر']) { const r = text(await run(list, inbound(said), fake())); assert.ok(!r.includes(copy.EARLY_ANSWERS.age) && !r.includes(copy.EARLY_ANSWERS.hours), said); }
    assert.ok(!text(await run(list, inbound('شغال في مستشفى 5 سنين'), fake())).includes('cveeez.net/talent')); }
  // «مبيعات إن دور»: the shop or the showroom is searched, and the street is left out from then on.
  for (const said of ['اعمال اداريه \nمبيعات أن دور \nاو اكتوبر بسكن', 'مبيعات indoor في اكتوبر', 'مبيعات ثابته في مكان مش متنقله في اكتوبر']) {
    const at = { ...state('job_search'), consent: null }, f = fake(), r = await run(at, inbound(said), f), asked = f.calls.find(c => c.name === 'suggestJobs')?.args[0] as { field?: unknown; avoid?: { roleIds?: string[] } } | undefined;
    assert.deepEqual(asked?.field, { track: 'sales', roleId: 'sales_retail' }, said); assert.ok(asked?.avoid?.roleIds?.includes('sales_rep'), said); assert.equal(r.state.stage, 'job_search');
  }
  { const at = { ...state('job_search'), consent: null }, f = fake(); await run(at, inbound('مبيعات اوت دور في اكتوبر'), f); assert.equal((f.calls.find(c => c.name === 'suggestJobs')?.args[0] as any).field.roleId, 'sales_rep'); }
  // Field and city beside «معايا سي في» are the search itself.
  for (const said of ['معايا سي في محاسب القاهرة', 'عندي سي في وعايز شغل محاسب القاهرة', 'محاسب من السودان مقيم في مصر']) for (const stage of ['new', 'job_search'] as const) {
    const at = stage === 'new' ? initialFunnelState({ nowMs: 1 }) : { ...state('job_search'), consent: null }, f = fake(); await run(at, inbound(said), f); assert.equal(count(f, 'suggestJobs'), 1, stage + ' ' + said); }
  for (const said of ['يا ريت تاخدني عندك في الشغل', 'انا هولع في نفسي من الحر']) assert.notEqual((await run(s, inbound(said), fake())).handoff?.reason, 'distress', said);
  for (const said of ['يا ريت تاخدني من الدنيا', 'هولع في نفسي']) assert.equal((await run(s, inbound(said), fake())).handoff?.reason, 'distress', said);
  // More experience told at the offer is not a wish for a field we do not have.
  for (const said of ['عندي كمان خبره كاشير سنتين', 'عندي خبره سواق 5 سنين']) assert.ok(!text(await run(s, inbound(said), down())).includes(copy.OUTSIDE_AT_OFFER), said);
  assert.equal(text(await run(s, inbound('بدور على شغل مدرس خبره 5 سنين'), down())), copy.OUTSIDE_AT_OFFER);
  { const f = down(); await run(s, inbound('بدور على شغل سواق خبره 5 سنين'), f); assert.deepEqual((f.calls.find(c => c.name === 'suggestJobs')?.args[0] as any)?.field, { track: 'driving', roleId: 'drv_driver' }, '#146'); }
  // A wish inside the reason they give is searched, and a question about the listed jobs is not a new search.
  const wishes = down(); let asked: any = null; Object.assign(wishes.services, { suggestJobs: async (q: any) => { asked = q; return []; } });
  await run({ ...s, awaiting: 'reason' }, inbound('السعر والوظائف مش مناسبة لاني عاوزة كول سنتر من البيت'), wishes);
  assert.equal(asked?.remoteOnly, true); assert.equal(asked?.field.track, 'customer_service');
  asked = null; await run(s, inbound('المحاسبة دي للبنات صح؟'), wishes); assert.equal(asked, null);
  // Back from a person: «بكام» gets the price.
  const waited = structuredClone(s); waited.owner = 'human'; waited.handoff = { reason: 'price', atMs: 5, inboundId: null, resumeStage: 'paywall' };
  const back = await run(waited, { kind: 'returned_to_sanad', by: 'ops', atMs: ++clock }, down());
  assert.equal(back.state.owner, 'sanad'); assert.ok(text(back).includes('250') && text(back).includes('900'), text(back)); assert.ok(!text(back).includes('اكتب «بكام»'));
}
{
  // Real wordings of the campaign before the offer.
  const search = state('job_search'); search.consent = null; search.profile = null; search.cvParts = []; search.jobSearch = {};
  const list = structuredClone(search); list.jobSearch = { field: { track: 'accounting', roleId: 'acc_general' }, place: { governorate: 'giza', metro: null }, offeredFor: 'accounting' };
  list.processingNotice = { atMs: 1, inboundId: 'offer', sentAtMs: 1 };
  const notice = state('consent'); notice.consent = null; notice.processingNotice = { atMs: 1, inboundId: 'offer', sentAtMs: 1 };
  for (const said of ['لا خلاص', 'مش هوافق', 'خلاص مش عايز']) for (const base of [list, notice]) { const r = await run(base, inbound(said), fake()); if (base === notice) assert.equal(r.state.stage, 'refused', said); assert.ok(text(r).startsWith('تمام، مش هحلّل'), base.stage + ': ' + said); assert.equal(r.consents.filter(c => c.decision !== 'refused').length, 0); }
  for (const said of ['موافق على ان سند يحلل بياناتي', 'موافق على الذكاء الاصطناعي']) assert.equal((await run(notice, inbound(said), fake())).consents.length, 1, said);
  for (const base of [search, list, notice]) for (const said of ['هرجعلكم', 'هسأل ابني وارد عليكم', 'هبعتلك بعدين']) { const r = await run(base, inbound(said), fake()); assert.equal(text(r), copy.LATER, base.stage + ': ' + said); assert.equal(r.state.stage, base.stage); assert.equal(r.consents.length, 0); }
  assert.notEqual(text(await run(search, inbound('هترد عليا امتى؟'), fake())), copy.LATER);
  for (const said of ['مكان التقديم فين', 'اقدم فين']) assert.ok(text(await run(search, inbound(said), fake())).startsWith(copy.EARLY_ANSWERS.office), said);
  for (const said of ['المؤهل المطلوب ايه', 'اتواصل معاكم ازاي']) assert.ok(!text(await run(search, inbound(said), fake())).startsWith(copy.JOB_SEARCH_HELP), said);
  // The way to pay, a wallet or a card named inside a sentence about work is no payment.
  for (const said of ['معايا فيزا وعايز شغل في دبي', 'كنت شغال في محل فودافون كاش', 'لو دفعت هتضمنولي شغل؟']) assert.equal((await run(search, inbound(said), fake())).handoff, null, said);
  // The same governorate twice without a field: any work there, not the same menu a third time.
  let any: any = null; const f = fake(); Object.assign(f.services, { suggestJobs: async (q: any) => { any = q; return []; } });
  const once = await run(search, inbound('شغل داخل محافظة قنا'), f); assert.equal(any, null);
  await run(once.state, inbound('شغل داخل محافظة قنا'), f); assert.deepEqual((any as any)?.place, { governorate: 'qena', metro: null });
  // Distress in any wording gets the line and a person, also from somebody who had left.
  for (const said of ['زهقت من حياتي ومش قادر اعيش', 'نفسي اموت وارتاح']) for (const base of [search, { ...search, stage: 'stopped' as const }]) { const r = await run(base, inbound(said), fake()); assert.equal(r.handoff?.reason, 'distress', base.stage + ': ' + said); assert.equal(text(r), copy.DISTRESS); }
  // They found work, or paid somebody else before.
  assert.equal(text(await run(search, inbound('لقيت شغل الحمد لله'), fake())), copy.FOUND_WORK);
  const burnt = await run(search, inbound('دفعت قبل كده لمكتب توظيف وطلع نصاب'), fake()); assert.equal(burnt.handoff, null); assert.ok(text(burnt).startsWith(copy.TRUST_ANSWER));
}
{
  // One word under the card is the correction itself.
  const said: string[] = [];
  for (const [word, sent] of [['مؤجل', 'التجنيد'], ['المنوفية', 'ساكن في'], ['كاشير', 'شغل']] as const) {
    const s = state('card'); s.profile = structuredClone(extracted); const f = fake();
    f.services.applyCorrection = async (_profile: any, line: string) => { said.push(line); return { ok: true, profile: { ...structuredClone(extracted) } } as any; };
    await run(s, inbound(word), f); assert.ok(said.at(-1)?.includes(sent), word + ' → ' + said.at(-1));
  }
  const two = state('card'); two.profile = structuredClone(extracted); assert.equal((await run(two, inbound('سنتين'), fake())).state.profile?.years, 2);
}
{
  // 1,850 real messages replayed, Dec 23: what got the same menu or notice again.
  const search = state('job_search'); search.consent = null; search.profile = null; search.cvParts = []; search.jobSearch = {};
  const list = structuredClone(search); list.jobSearch = { field: { track: 'accounting', roleId: 'acc_general' }, place: { governorate: 'giza', metro: null }, offeredFor: 'accounting' };
  list.processingNotice = { atMs: 1, inboundId: 'offer', sentAtMs: 1 };
  const notice = state('consent'); notice.consent = null; notice.cvParts = []; notice.processingNotice = { atMs: 1, inboundId: 'offer', sentAtMs: 1 };
  const has = async (base: any, said: string, part: string) => { const r = await run(base, inbound(said), fake()); assert.ok(text(r).includes(part), base.stage + ': ' + said + ' → ' + text(r).slice(0, 80)); assert.equal(r.handoff, null, said); assert.equal(r.state.unknownCount, 0, said); return r; };
  for (const said of ['مش فاهم', 'تفاصيل الشغل', 'ترشيحات ايه بالظبط', 'طبيعه الشغل ازي']) await has(list, said, copy.LIST_DETAILS);
  for (const base of [search, list, notice]) { const r = await has(base, 'السن ٤٠', copy.EARLY_ANSWERS.age); assert.ok(r.state.cvDraft?.includes('٤٠')); }
  for (const base of [search, list]) await has(base, 'من ٣الى ١١ مساء', copy.EARLY_ANSWERS.hours);
  // A field, a city or a trade next to the age is the search itself.
  assert.ok(!text(await run(search, inbound('محاسب عندي 40 سنة من القاهرة'), fake())).includes(copy.EARLY_ANSWERS.age));
  // #185: under 18 nothing is sold in the classic chat either: before the list, under it and at the offer, until they say another age. What names no age of theirs changes nothing.
  for (const base of [search, list, notice, state('paywall')]) for (const said of ['سني 16', 'انا عمري 17 سنة ينفع؟']) {
    let r = await run(base, inbound(said), fake()); assert.equal(text(r), copy.TOO_YOUNG, said);
    for (const more of ['1', '2', 'عايز اشترك', 'بكام', 'محاسب من القاهرة']) { r = await run(r.state, inbound(more), fake()); assert.equal(text(r), copy.TOO_YOUNG, more); assert.equal(r.state.payment ?? null, null); }
    r = await run(r.state, inbound('تمام شكرا'), fake()); assert.ok(!/جنيه/u.test(text(r))); r = await run(r.state, inbound('لا انا عمري 20 سنة'), fake()); assert.ok(!text(r).includes(copy.TOO_YOUNG)); assert.equal(r.state.toldAge, 20);
  }
  // A menu of ways to pay is no account yet; whoever has the account goes on. The trust question does not open the payment, and neither does somebody else's age.
  const menu = state('paywall'); menu.payment = { awaitingReceipt: true, screenshotAsked: false, plan: 'trial', choosing: true } as any; let young = await run(menu, inbound('سني 17'), fake()); assert.equal(text(young), copy.TOO_YOUNG); young = await run(young.state, inbound('1'), fake()); assert.equal(text(young), copy.TOO_YOUNG);
  const account = state('paywall'); account.payment = { awaitingReceipt: true, screenshotAsked: false, plan: 'trial', method: 'vodafone_cash' } as any; assert.ok(!text(await run(account, inbound('سني 17'), fake())).includes(copy.TOO_YOUNG));
  young = await run(state('paywall'), inbound('سني 17، انتوا شركة حقيقية؟ ادفع ازاي؟'), fake()); assert.equal(text(young), copy.TOO_YOUNG); assert.equal(young.state.payment ?? null, null);
  for (const said of ['والدي عنده 45 سنة', 'ادفع ازاي']) { young = await run(young.state, inbound(said), fake()); assert.equal(text(young), copy.TOO_YOUNG, said); }
  young = await run(young.state, inbound('انتوا شركة حقيقية؟'), fake()); assert.equal(text(young), `${copy.TRUST_ANSWER}\n\n${copy.TOO_YOUNG}`);
  young = await run(state('paywall'), inbound('سني 17', 'image', file('image')), fake()); assert.equal(young.state.toldAge, 17); assert.equal(text(await run(young.state, inbound('ادفع ازاي'), fake())), copy.TOO_YOUNG);
  for (const said of ['ابني 16 سنة', 'خبرة 16 سنة', 'المرتب 16 الف', 'سني 18']) assert.ok(!text(await run(search, inbound(said), fake())).includes(copy.TOO_YOUNG), said);
  await has(list, 'اعمل مدرسه خبرة 16عام', 'مش من المجالات'); await has(list, 'كنت شغال ممرض 5 سنين', copy.DETAIL_NOTED);
  await has(list, 'لا عايزة فى محافظتى', copy.ASK_JOB_PLACE); await has(list, 'كنت عايزة شغل يكون اقرب ليا', copy.CITY_LEVEL);
  await has(search, 'مجال تاني', copy.ASK_OTHER_FIELD); await has(list, 'دا شغل اونلاين ؟', copy.HOME_OR_OFFICE);
  await has(list, 'كمل', copy.CONSENT_REASK); assert.equal((await run(list, inbound('كمل'), fake())).state.stage, 'job_search');
  for (const said of ['الدقهلية', 'مبيعات', 'اي حاجه', 'اول مره اشتغل']) { const r = await has(notice, said, copy.DETAIL_NOTED); assert.ok(r.state.cvDraft?.includes(said), said); assert.equal(r.consents.length, 0); }
  for (const said of ['فقلت لاء', 'لا مش موافق طبعا', 'مش موافق انو يعمل بالذكاء الاصطناعي', 'مش موافق على بيانات']) for (const base of [list, notice]) { const r = await run(base, inbound(said), fake()); assert.ok(text(r).startsWith('تمام، مش هحلّل'), base.stage + ': ' + said); assert.equal(r.consents.filter(c => c.decision !== 'refused').length, 0); }
  assert.ok(!text(await run(list, inbound('مش موافق على المبيعات'), fake())).startsWith('تمام، مش هحلّل'));
  assert.equal((await run(list, inbound('واحد'), fake())).consents.length, 0); assert.equal((await run(notice, inbound('واحد'), fake())).consents.length, 1);
  const kept = await run(list, inbound('لكن لو هتشوفلي شغل ف مصر تمام'), fake()); assert.equal(kept.state.jobSearch?.place?.governorate, 'giza');
  // A caption that takes the yes back: the file is dropped, not read.
  const cv = state('awaiting_cv'); cv.profile = null; cv.cvParts = []; const f = fake(), taken = await run(cv, inbound('مش موافق تحللوه', 'pdf', file('pdf')), f);
  assert.equal(count(f, 'extractCv'), 0); assert.equal(taken.purgeFileIds.length, 1); assert.equal(text(taken), copy.LEFT);
  // «لا خلاص» after «ابعت باقي الصفحات» means that was all.
  const pages = state('collecting'); pages.profile = null; pages.cvParts = [{ kind: 'pdf', fileId: 'one', atMs: 1 } as any]; const g = fake(); await run(pages, inbound('لا خلاص'), g); assert.equal(count(g, 'extractCv'), 1);
  const edit = state('editing'); edit.profile = structuredClone(extracted); assert.equal((await run(edit, inbound('خلاص مش عايز'), fake())).state.stage, 'card');
}
{
  // Independent review, Dec 23: somebody about to pay keeps the offer open, and a payment stays a payment.
  const paying = state('paywall'); paying.profile = structuredClone(extracted); paying.preview = { status: 'shown', atMs: 2, vacancyIds: ['v1'] }; paying.payment = { awaitingReceipt: true, screenshotAsked: false };
  const h = () => { const one = fake(); Object.assign(one.services, { offerTerms: async () => OFFER, paymentInstructionsAr: async () => 'PAY', answerQuestion: async () => ({ kind: 'answer', text: 'AI' }) }); return one; };
  for (const said of ['هجيب الفلوس وارجعلك', 'هشحن المحفظة وارجعلك', 'هرجعلك بالايصال']) { const r = await run(paying, inbound(said), h()); assert.equal(text(r), copy.LATER, said); assert.equal(r.state.payment?.awaitingReceipt, true); assert.notEqual(r.state.awaiting, 'reason'); }
  for (const said of ['دفعت 250 ومحدش رد عليا انتو نصابين', 'دفعت من مكتب البريد', 'حولت من مكتب فوري اللي جنبي']) assert.ok(text(await run(paying, inbound(said), h())).includes('صورة'), said);
  const offer = structuredClone(paying); offer.payment = null; offer.awaiting = 'reason'; offer.reasonAsked = true;
  for (const said of ['2', '1']) { const r = await run(offer, inbound(said), h()); assert.equal(text(r), copy.choosePlanAr(OFFER), said); assert.equal(r.state.awaiting, 'pitch'); }
  const searching = state('job_search'); searching.consent = null; searching.profile = null; searching.jobSearch = {};
  assert.equal((await run(searching, inbound('دفعت لكم امبارح 250 على فودافون كاش وعايز شغل محاسب'), h())).state.owner, 'human');
  assert.equal((await run(searching, inbound('معايا فيزا وعايز شغل'), h())).handoff, null);
  // «25 سنة» under the card is an age.
  const card = state('card'); card.profile = structuredClone(extracted); const sent: string[] = []; const c = fake();
  c.services.applyCorrection = async (_profile: any, line: string) => { sent.push(line); return { ok: true, profile: structuredClone(extracted) } as any; };
  await run(card, inbound('25 سنه'), c); assert.deepEqual(sent, ['25 سنه']);
}
{
  // Owner, 2026-12-24: what Sanad is and what is paid comes before the consent, in full once.
  const sale = (config: Config = {}) => { const one = fake(config); one.services.offerTerms = async () => OFFER; return one; };
  const searching = state('job_search'); searching.consent = null; searching.profile = null; searching.jobSearch = {};
  let r = await run(searching, inbound('محاسب من الجيزة'), sale()); assert.ok(text(r).includes(copy.introAr(OFFER)) && text(r).endsWith(copy.CONSENT_NOTICE), text(r)); assert.ok(text(r).includes('250 جنيه'));
  r = await run(r.state, inbound('محاسب في القاهرة'), sale()); assert.ok(!text(r).includes(copy.introAr(OFFER)) && text(r).includes(copy.NEXT_STEP_FREE) && text(r).endsWith(copy.CONSENT_NOTICE), text(r));
  // Three matches of which none is in their field and place: the talent network, not the offer.
  const none = { ok: true as const, result: { ...preview, suited: 0 } }, h = sale({ preview: none });
  const unsuited = await run(state('card'), inbound('1'), h); assert.equal(unsuited.state.stage, 'paywall'); assert.equal(unsuited.state.preview?.unsuited, true);
  assert.equal(unsuited.replies.length, 2); assert.equal((unsuited.replies[1] as { text: string }).text, copy.talentInsteadAr(true));
  assert.ok(unsuited.events.some(e => e.name === 'talent_offered') && unsuited.events.some(e => e.name === 'preview_shown') && !unsuited.events.some(e => e.name === 'pitch_sent'));
  assert.ok((await run(state('card'), inbound('1'), sale({ preview: { ok: true, result: { ...preview, suited: 1 } } }))).events.some(e => e.name === 'pitch_sent'), 'one that suits them is enough');
  // Their «لا» needs no «ليه؟», and an answer of the model sells them nothing. How it works stays one word away.
  assert.equal(text(await run(unsuited.state, inbound('لا شكرا'), h)).includes(copy.ASK_REASON), false);
  h.services.answerQuestion = async () => ({ kind: 'answer', text: 'رد' }); assert.equal(text(await run(unsuited.state, inbound('طب والشركات دي بتشتغل ازاي مع الناس اللي زيي'), h)), 'رد');
  assert.equal(text(await run(unsuited.state, inbound('ازاي'), h)), copy.howItWorksAr(OFFER));
  // Another field with jobs near them: now the offer. Jobs only in another city: no offer.
  const job = { rank: 1, vacancyId: 'n1', titleAr: 'مندوب', employerAr: 'شركة', placeAr: 'الجيزة', fresh: true, channel: 'email', reasonsAr: [], contact: null };
  h.services.suggestJobs = (async () => [job]) as never;
  r = await run(unsuited.state, inbound('مبيعات في الجيزة'), h); assert.ok(r.events.some(e => e.name === 'pitch_sent'), text(r)); assert.equal(r.state.preview?.unsuited, undefined); assert.ok(text(r).endsWith(copy.pitchAr(OFFER)));
  h.services.suggestJobs = (async () => [{ ...job, elsewhere: true }]) as never;
  r = await run(unsuited.state, inbound('مبيعات في اسوان'), h); assert.ok(!r.events.some(e => e.name === 'pitch_sent')); assert.equal(r.state.preview?.unsuited, true);
  // «مصانع» with no city known: the city is asked, the field is kept, and the model is not.
  const nowhere = state('paywall'); nowhere.profile = { ...structuredClone(extracted), governorate: null, metro: null, cityText: null } as never; nowhere.preview = { status: 'shown', atMs: 2, vacancyIds: ['v1'] }; nowhere.awaiting = 'pitch';
  const k = sale(); let asked = 0; k.services.answerQuestion = async () => { asked++; return null; };
  r = await run(nowhere, inbound('عايز شغل في مصانع'), k); assert.equal(text(r), copy.ASK_JOB_PLACE); assert.equal(asked, 0); assert.equal(r.state.offerSearch?.field?.track, 'trades');
  r = await run(r.state, inbound('الشرقية'), k); const query = k.calls.filter(c => c.name === 'suggestJobs').at(-1)?.args[0] as { field: { track: string }; place: { governorate: string } }; assert.equal(query.field.track, 'trades'); assert.equal(query.place.governorate, 'sharqia');
  // They chose, then said no and why: the answer does not ask for the receipt.
  const chose = state('paywall'); chose.profile = structuredClone(extracted); chose.preview = { status: 'shown', atMs: 2, vacancyIds: ['v1'] }; chose.payment = { awaitingReceipt: true, screenshotAsked: false } as never; chose.awaiting = 'reason'; chose.reasonAsked = true;
  const g = sale(); g.services.answerQuestion = async () => ({ kind: 'answer', text: 'مفهوم' }); assert.equal(text(await run(chose, inbound('السعر عالي عليا دلوقتي بصراحة'), g)), 'مفهوم');
}
console.log('✓ owner Dec-24: Sanad explained before the consent, the talent network where nothing suits, a field without a city, no receipt after a no');
// #166: one consent that names the companies, and a no to the sharing alone.
{
  const f = fake(), asked = state('consent'); asked.consent = null; asked.processingNotice = { atMs: 1, inboundId: 'fixture', sentAtMs: 1, version: 'consent-v5' };
  for (const notice of [copy.CONSENT_NOTICE, copy.EARLY_FILE_NOTICE, copy.CONSENT_DETAILS]) {
    assert(/ملفك ورقمك لشركات|بنبعت لها اسمك ورقمك/u.test(notice), 'the question itself names the companies and the phone'); assert(notice.includes(copy.PRIVACY_URL)); assert(!notice.includes('بس عشان يدوّرلك'));
    assert(notice.endsWith('2️⃣ مش موافق'), 'the choices stay last');
  }
  const plain = await run(asked, inbound('1'), f); assert.equal(plain.state.consent?.version, 'consent-v5'); assert.equal(plain.state.noSharingAtMs, undefined);
  // Asked with the older words, answered after this one went live: the yes is a yes to what they read.
  const before = structuredClone(asked); before.processingNotice!.version = 'consent-v4';
  assert.equal((await run(before, inbound('1'), f)).state.consent?.version, 'consent-v4');
  // The yes counts for everything else.
  const but = await run(asked, inbound('موافق بس ماتبعتوش رقمي لشركات'), f);
  assert.equal(but.state.consent?.version, 'consent-v5'); assert(but.state.noSharingAtMs); assert.equal(but.consents[0].decision, 'granted'); assert(text(but).startsWith(copy.NO_SHARING));
  // No yes yet: the question stays open, and a yes after it does not bring the sharing back.
  const no = await run(asked, inbound('مش عايز بياناتي تروح لشركات'), f);
  assert.equal(no.state.consent, null); assert.equal(no.state.stage, 'consent'); assert.equal(text(no), copy.NO_SHARING + '\n\n' + copy.CONSENT_REASK);
  const yes = await run(no.state, inbound('1'), f); assert.equal(yes.state.consent?.version, 'consent-v5'); assert(yes.state.noSharingAtMs);
  // Later, at the offer and in the subscription: the step they are on is kept, nothing is stopped or erased.
  const paywall = state('paywall'); paywall.consent!.version = 'consent-v5'; paywall.profile = structuredClone(extracted);
  const later = await run(paywall, inbound('ماتبعتوش ملفي لاي شركة'), f);
  assert(later.state.noSharingAtMs); assert.equal(later.state.stage, 'paywall'); assert(text(later).startsWith(copy.NO_SHARING)); assert.equal(later.state.stoppedAtMs, null); assert.equal(later.state.erasureRequestedAtMs, null);
  const active = state('active'), paid = await run(active, inbound('بلاش تشاركوا بياناتي مع شركات'), f); assert.equal(text(paid), copy.NO_SHARING); assert.equal(paid.state.stage, 'active');
  // «خصوصية» says what holds for this person.
  assert(text(await run(paywall, inbound('خصوصية'), f)).includes(copy.PRIVACY_DETAILS));
  const old = state('paywall'); old.consent!.version = 'consent-v4'; old.profile = structuredClone(extracted);
  assert(text(await run(old, inbound('خصوصية'), f)).includes(copy.PRIVACY_DETAILS_JOBS_ONLY), 'an older yes never covered companies');
  assert(text(await run(later.state, inbound('خصوصية'), f)).includes(copy.PRIVACY_DETAILS_JOBS_ONLY));
}
console.log('✓ #166: the consent names the companies; «ماتبعتوش ملفي لشركات» ends the sharing and nothing else');
console.log('✓ Dec-21 understanding flows: «ماشي» consent, trust answer, residence correction, courtesy, stray image keeps the card');
})().catch(err => { console.error(err); process.exitCode = 1; });
