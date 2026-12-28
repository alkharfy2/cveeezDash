import './sanad-test-guard';
import { questionDispatchPatch } from '../sanad/funnel/question-dispatch';
import { deliverTestQuestions } from './sanad-question-transport';
import assert from 'node:assert/strict';
import { currentMasterEmployers, masterMatchFacts, toMatchProfile } from '../sanad/funnel/profile';
import { handoffOrigin } from '../sanad/gateway/ownership';
import { rawText } from '../sanad/qa/correction-corpus';
import { masterFromRaw } from '../sanad/cv/extract-master';
import { finishMaster } from '../sanad/cv/master';
import { applyInterviewCorrection } from '../sanad/cv/correct-master';
import { fakeProvider, THROW } from '../sanad/llm/fake';
import { dutyNote, factDump, siteJobs, vagueEdit } from './sanad-cv-correction-fixtures';
import { masterGaps, missingCore, type MasterGap } from '../sanad/cv/gaps';
import type { MasterCv } from '../sanad/cv/types';
import { masterReminderCurrent, MASTER_REMINDER_MIN_AGE_MS } from '../sanad/daily/master-reminder-store';
import type { Conversation } from '../sanad/funnel/store';
import type { MasterDoc } from '../sanad/cv/store';
import { digestSkipReason } from '../sanad/daily/store';
import { cairoAt } from '../sanad/alloc/config';
import { erasureActive } from '../sanad/funnel/erasure';
import { initialFunnelState, step as engineStep, upgradeFunnelState, SUGGESTION_GRACE_MS } from '../sanad/funnel/engine';
import * as copy from '../sanad/funnel/copy';
import { SYNTHETIC_CVS, isSyntheticFixtureText } from '../sanad/funnel/fixtures';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { FUNNEL_LIMITS } from '../sanad/funnel/types';
import { sanadLog } from '../sanad/redact';
import type { ExtractedProfile, ExtractOutcome, FunnelInput, FunnelServices, FunnelState, MasterReplyOutcome, StepResult } from '../sanad/funnel/types';

const profile: ExtractedProfile = { track: 'accounting', roleIds: ['acc_general'], years: 4, cityText: 'القاهرة',
  governorate: 'cairo', metro: 'greater_cairo', gender: 'male', militaryStatus: 'completed', nationality: 'EG',
  certificates: [], skills: ['excel'], currentEmployer: null, summaryAr: 'محاسب', facts: [] };
const master = (version = 1): MasterReplyOutcome => ({ ok: true, version, hash: `hash${version}`,
  document: { fileId: `private${version}`, fileName: 'CV.pdf', mimeType: 'application/pdf', caption: copy.MASTER_CAPTION } });
function paid(): FunnelState {
  const s = initialFunnelState({ nowMs: 0 });
  s.cardQuestion = { atMs: 1, inboundId: 'fixture', sentAtMs: 1 };
  Object.assign(s, { stage: 'card', paid: { activationId: 'paid', atMs: 1, by: 'staff' }, profile: structuredClone(profile),
    profileDemographics: { gender: profile.gender, militaryStatus: profile.militaryStatus, nationality: profile.nationality, confirmed: true },
    profileConfirmedAtMs: 1, consent: { version: 'consent-v1', atMs: 1, inboundId: 'consent', reply: '1' },
    applyConsent: { version: 'apply-v1', atMs: 1, inboundId: 'apply', reply: '1', decision: 'granted' } });
  s.cvSource = [{ kind: 'text', text: SYNTHETIC_CVS[0].text, fileId: null, mimeType: null, bytes: 0, pages: null, inboundId: 'source', atMs: 0 }];
  return s;
}
let clock = 10;
const inbound = (text: string, patch: Partial<Extract<FunnelInput, { kind: 'inbound' }>['message']> = {}): FunnelInput =>
  // Customers reply seconds apart; a suggestion choice inside SUGGESTION_GRACE_MS is a double tap.
  ({ kind: 'inbound', adLead: false, message: { id: `in${clock += 10_000}`, atMs: clock, kind: 'text', text, file: null, ...patch } });
function fake() {
  const calls: string[] = [], builds: MasterReplyOutcome[] = [], edits: MasterReplyOutcome[] = [], extracts: ExtractOutcome[] = [];
  let approved: { hash: string; version: number } | null = null, stale = false;
  const services: FunnelServices = {
    async buildMaster(opts) { calls.push('build'); assert.equal(opts.pool, 'paid'); return builds.shift() ?? master(); },
    async correctMaster(opts) { calls.push('correct'); assert(opts.text); return edits.shift() ?? master(2); },
    async approveMaster(opts) { calls.push('approve'); assert(opts.inboundId.startsWith('in'));
      if (stale) return { ok: false, error: 'stale_hash' };
      approved = { hash: opts.hash, version: Number(opts.hash.slice(4)) }; return { ok: true }; },
    async masterApproved() { calls.push('approval'); return approved; },
    async extractCv(_parts, opts) { calls.push('extract'); assert.equal(opts.pool, 'paid'); return extracts.shift() ?? { ok: true, profile }; },
    async transcribe(_file, opts) { calls.push('voice'); assert.equal(opts.pool, 'paid'); return { ok: true, text: voice }; },
    async moderatorActive() { return true; },
    async recordForward() { throw new Error('Unexpected forward'); },
    async previewAvailability() { throw new Error('Unexpected preview'); },
    async claimExtraction() { throw new Error('Unexpected free claim'); },
    async releaseExtraction() { throw new Error('Unexpected release'); },
    async applyCorrection() { throw new Error('Unexpected profile correction'); },
    async buildPreview() { throw new Error('Unexpected preview'); },
    async markPreviewUsed() { throw new Error('Unexpected preview'); },
    async priceTextAr() { return null; }, profileId: () => 'test',
  };
  let voice = 'التاريخ في الشركة 2020';
  return { services, calls, builds, edits, extracts, setApproved(value: typeof approved) { approved = value; },
    stale() { stale = true; }, voice(text: string) { voice = text; } };
}
// This unit driver explicitly simulates successful document dispatch after the engine queues it.
async function step(...args: Parameters<typeof engineStep>) {
  const r = await engineStep(...args);
  deliverTestQuestions(r, args[1]);
  if (r.replies.some(x => x.kind === 'document') && r.state.master?.hash && r.state.master.version) {
    r.state.master.offered = { hash: r.state.master.hash, version: r.state.master.version, sentAtMs: clock };
  }
  return r;
}
const text = (r: StepResult) => r.replies.filter(x => x.kind === 'text').map(x => x.text).join('\n');
function interviewFake(patch: Partial<typeof MASTER_CV_FIXTURES[0]['golden']> = {}) {
  const raw = { ...structuredClone(MASTER_CV_FIXTURES[0].golden), name: 'Synthetic Person', headline: null,
    contact: { email: null, phone: null, location: null, links: ['linkedin.com/in/synthetic-person'] }, summary: [],
    experiences: [{ title: 'Accountant', company: null, location: null, dates: null, bullets: [] }],
    certifications: [{ name: 'Synthetic Credential', issuer: null, date: null }],
    languages: [{ name: 'English', level: 'Native' }],
    projects: [{ name: 'Synthetic Project', description: null }],
    skills: ['Excel', 'SQL', 'Reporting', 'Accounting', 'Planning'], ...patch };
  const built = masterFromRaw(raw, { kinds: ['text'], textLayer: true, promptVersion: 'test' }, rawText(raw), true);
  assert(built.ok); let draft = built.master, failCount = 0;
  const f = fake(), applied: Parameters<NonNullable<FunnelServices['correctMasterDraft']>>[0][] = [];
  f.services.buildMasterDraft = async () => { f.calls.push('draft-build'); return { ok: true, master: draft, eligible: true }; };
  f.services.readMasterDraft = async () => ({ ok: true, master: draft });
  f.services.correctMasterDraft = async input => {
    f.calls.push('draft-correct'); applied.push(input);
    if (failCount-- > 0) return { ok: false, error: 'invalid_output' };
    const corrected = await applyInterviewCorrection({ providers: [fakeProvider(THROW)], readFile: async () => null }, draft, input);
    if (!corrected.ok) return { ok: false, error: 'invalid_output' };
    draft = corrected.master; return { ok: true, master: draft };
  };
  f.services.suggestMaster = async gap => gap.kind === 'tasks'
    ? ['Prepare reports', 'Review records', 'Maintain documents'] : ['Accountant', 'Accountant', 'Accountant'];
  f.services.renderCurrent = async () => { f.calls.push('render'); return { ...master(draft.version), hash: draft.hash, missingCore: missingCore(draft) } as MasterReplyOutcome; };
  f.services.priceTextAr = async () => 'السعر التجريبي';
  f.services.interviewReminded = async () => false;
  return { ...f, applied, getDraft: () => draft, failNext(n: number) { failCount = n; }, setDraft(m: MasterCv) { draft = m; } };
}
async function interviewCases() {
  // A: extraction and each answer are drafts; one render only when all prompts end.
  // #108: a CV without a LinkedIn link is asked for one (the other fakes already have a link).
  const full = interviewFake({ contact: { email: null, phone: null, location: null, links: [] } }), suggest = full.services.suggestMaster!;
  full.services.suggestMaster = async (gap, years) => gap.kind === 'summary'
    ? [`Accountant with ${years} years of experience`, 'Review records', 'Prepare reports'] : suggest(gap, years);
  let r = await step(paid(), inbound('1'), full.services);
  assert(r.events.some(e => e.name === 'interview_started'));
  assert.equal(r.state.master?.interview?.current?.kind, 'contact');
  assert(!r.replies.some(x => x.kind === 'document')); assert(!full.calls.includes('render'));
  for (const [kind, answer] of [
    ['contact', 'synthetic@example.com 01012345678'], ['headline', 'Accountant'],
    ['dates', '2020 - present'], ['tasks', 'Prepare reports\nReview records'], ['linkedin', 'linkedin.com/in/synthetic-person'], ['summary', '1'],
  ] as const) {
    assert.equal(r.state.master?.interview?.current?.kind, kind);
    assert(text(r).endsWith(copy.INTERVIEW_SKIP));
    r = await step(r.state, inbound(answer), full.services);
  }
  assert.equal(r.state.master?.interviewDone, true); assert.equal(r.state.master?.interview, undefined);
  assert.equal(full.calls.filter(c => c === 'render').length, 1);
  assert.equal(full.calls.filter(c => c === 'draft-correct').length, 6);
  assert.equal(r.replies.filter(x => x.kind === 'document').length, 1); assert(text(r).endsWith(copy.MASTER_REVIEW));
  assert.deepEqual(r.events.find(e => e.name === 'interview_done')?.meta,
    { asked: 6, answered: 6, skipped: 0, suggestionsAccepted: 1, endedEarly: false });
  assert(!r.events.some(e => e.name === 'master_thin'));
  assert(full.getDraft().clauses.some(c => c.origin === 'customer_approved'));
  assert.equal(full.applied.at(-1)?.years, profile.years);
  assert(full.getDraft().clauses.some(c => c.kind === 'summary' && c.text === 'Accountant with 4 years of experience'));
  assert(!full.calls.includes('build') && !full.calls.includes('correct'));

  // The existing summary's years suggestion follows projects and replaces only on an answer.
  for (const choice of ['1', '2', '3', 'تخطي', 'invalid draft'] as const) {
    const summary = 'Civil site engineer working on residential and commercial buildings.';
    const years = interviewFake({ headline: 'Site Engineer', summary: [summary], projects: [],
      contact: { email: 'synthetic@example.com', phone: '01012345678', location: null, links: [] },
      experiences: [{ title: 'Site Engineer', company: null, location: null, dates: '2020 - present', bullets: ['Prepare reports', 'Review records'] }] });
    const before = structuredClone(years.getDraft()), lines = ['Site engineer with 6 years of experience', 'Review records', 'Prepare reports'];
    years.services.suggestMaster = async (gap, count) => {
      assert.deepEqual(gap, { kind: 'summary', suggestion: true, label: 'years' }); assert.equal(count, 6);
      return choice === 'invalid draft' ? null : lines;
    };
    let rendered: MasterCv | undefined;
    const render = years.services.renderCurrent!;
    years.services.renderCurrent = async () => { rendered = structuredClone(years.getDraft()); return render(); };
    const state = paid(); state.profile!.years = 6;
    let flow = await step(state, inbound('1'), years.services);
    assert.equal(flow.state.master?.interview?.current?.kind, 'projects');
    flow = await step(flow.state, inbound('تخطي'), years.services);
    assert.equal(flow.state.master?.interview?.current?.kind, 'linkedin');
    flow = await step(flow.state, inbound('تخطي'), years.services);
    if (choice !== 'invalid draft') {
      assert.deepEqual(flow.state.master?.interview?.current, { kind: 'summary', suggestion: true, label: 'years' });
      assert(text(flow).startsWith('دي نبذة مقترحة فيها سنين خبرتك، هتحل مكان النبذة اللي في الـ CV:'));
      assert.equal(flow.state.master.interview.asked, 3, 'years is offered last after projects and LinkedIn');
      assert(!years.calls.includes('render'));
      flow = await step(flow.state, inbound(choice), years.services);
      if (choice === '2') {
        assert.equal(text(flow), copy.INTERVIEW_SUGGESTION_EDIT);
        flow = await step(flow.state, inbound('Site engineer with 6 years of experience'), years.services);
      }
    } else assert(!text(flow).includes(copy.interviewPrompt({ kind: 'summary' }, '')), 'invalid years drafts never fall back to a plain question');
    assert.equal(flow.state.master?.interviewDone, true); assert.equal(years.calls.filter(c => c === 'render').length, 1); assert(rendered);
    if (choice === '1' || choice === '2') {
      assert.deepEqual(rendered.sections.summary.map(id => rendered!.clauses.find(c => c.id === id)!.text), choice === '1' ? lines : [lines[0]]);
      assert(!rendered.clauses.some(c => before.sections.summary.includes(c.id)), 'the rendered master contains no old summary clause');
    } else {
      assert.deepEqual(rendered, before, 'skip or a failed suggestion preserves the existing summary');
      assert.equal(years.applied.length, 0);
    }
  }

  // F3: queued duplicate choices and replies quoting an old prompt cannot accept the next suggestion.
  const fenced = interviewFake();
  let suggestion = await step(paid(), inbound('1'), fenced.services);
  for (const answer of ['تخطي', 'تخطي', 'تخطي', 'تخطي']) suggestion = await step(suggestion.state, inbound(answer), fenced.services);
  assert(suggestion.state.master?.interview?.draft);
  const firstPromptAt = suggestion.state.master.interview.question!.sentAtMs!;
  const approvedSuggestion = await step(suggestion.state, inbound('1'), fenced.services);
  assert.equal(fenced.applied.length, 1); assert(approvedSuggestion.state.master?.interview?.draft, 'next prompt is the summary suggestion');
  const currentInterview = structuredClone(approvedSuggestion.state.master.interview);
  const sentAt = currentInterview.question!.sentAtMs!;
  assert(sentAt > firstPromptAt);
  const queued = structuredClone(approvedSuggestion.state), question = queued.master!.interview!.question!;
  delete question.sentAtMs;
  const unseen = await engineStep(queued, inbound('1'), fenced.services);
  assert.equal(text(unseen), currentInterview.prompt); assert.equal(fenced.applied.length, 1);
  assert((await engineStep(queued, inbound('كفاية كده', { quotedRef: 'older' }), fenced.services)).state.master?.interviewDone);
  const delayed = questionDispatchPatch(queued, question.inboundId!, question.index!, clock, 'current-prompt');
  queued.master!.interview!.question = delayed['state.master.interview.question'];
  const tooSoon = await engineStep(queued, inbound('1', { atMs: clock + SUGGESTION_GRACE_MS }), fenced.services);
  assert.equal(text(tooSoon), currentInterview.prompt); assert.equal(fenced.applied.length, 1);
  for (const choice of ['1', '2', '3']) {
    for (const patch of [{ atMs: firstPromptAt }, { atMs: sentAt },
      { atMs: sentAt + SUGGESTION_GRACE_MS }]) {
      const rejected = await step(approvedSuggestion.state, inbound(choice, patch), fenced.services);
      assert.deepEqual({ ...rejected.state.master?.interview, question: currentInterview.question }, currentInterview); assert.equal(fenced.applied.length, 1);
      assert.equal(text(rejected), currentInterview.prompt);
    }
  }
  // A quote must match a dispatched prompt, even if transport supplied no reference.
  const draftBefore = fenced.getDraft();
  const swipeReply = await step(approvedSuggestion.state, inbound('1', { quotedRef: 'some-message' }), fenced.services);
  assert.equal(text(swipeReply), currentInterview.prompt); assert.equal(fenced.applied.length, 1);
  assert.deepEqual(fenced.getDraft(), draftBefore);
  const knownPrompt = structuredClone(approvedSuggestion.state); knownPrompt.master!.interview!.question!.messageRef = 'current-prompt';
  const wrongQuote = await step(knownPrompt, inbound('1', { quotedRef: 'older-prompt' }), fenced.services);
  assert.equal(text(wrongQuote), currentInterview.prompt); assert.equal(fenced.applied.length, 1);
  const acceptedQuote = await step(knownPrompt, inbound('1', { quotedRef: 'current-prompt' }), fenced.services);
  assert.equal(acceptedQuote.state.master?.interviewDone, true); assert.equal(fenced.applied.length, 2);
  const legacyPrompt = structuredClone(approvedSuggestion.state); delete legacyPrompt.master!.interview!.question;
  const legacyChoice = await step(legacyPrompt, inbound('1', { atMs: firstPromptAt, quotedRef: 'legacy-prompt' }), fenced.services);
  assert.equal(legacyChoice.state.master?.interviewDone, true, 'legacy states keep their previous behavior');

  // Every prompt can be skipped, including suggestions, without re-entering it.
  const skipped = interviewFake({ education: [], skills: [], languages: [], projects: [], courses: [], certifications: [] });
  r = await step(paid(), inbound('1'), skipped.services);
  const seen: string[] = [];
  while (r.state.master?.interview && seen.length <= 10) {
    const i = r.state.master.interview; seen.push(`${i.current?.kind}:${i.current?.suggestion ?? false}`);
    r = await step(r.state, inbound('تخطي'), skipped.services);
  }
  assert.equal(new Set(seen).size, seen.length); assert.equal(seen.length, 10);
  assert.equal(r.events.find(e => e.name === 'interview_done')?.meta?.asked, 10);
  assert.equal(r.events.find(e => e.name === 'interview_done')?.meta?.skipped, 10);
  assert.equal(skipped.calls.filter(c => c === 'render').length, 1); assert.equal(skipped.applied.length, 0);
  assert(r.events.some(e => e.name === 'master_thin'));

  // #94: many job gaps cannot use the budget reserved for an unoffered core summary.
  const crowded = interviewFake({ education: [], skills: [], languages: [], projects: [], courses: [], certifications: [],
    experiences: Array.from({ length: 3 }, () => ({ title: 'Accountant', company: null, location: null, dates: null, bullets: [] })) });
  assert(!masterGaps(crowded.getDraft(), { years: 4, freshGrad: false }).some(g => g.kind === 'summary'));
  r = await step(paid(), inbound('1'), crowded.services);
  const crowdedKinds: string[] = [];
  while (r.state.master?.interview && crowdedKinds.length <= 10) {
    crowdedKinds.push(r.state.master.interview.current!.kind);
    r = await step(r.state, inbound('تخطي'), crowded.services);
  }
  assert.equal(crowdedKinds.length, 10); assert(crowdedKinds.includes('summary')); assert(crowdedKinds.includes('skills'));
  assert.equal(r.state.master?.interviewDone, true); assert.equal(crowded.calls.filter(c => c === 'render').length, 1);

  // Skip coverage also includes the graduate and experienced-engineer project branches.
  const skipBranches: [Partial<typeof MASTER_CV_FIXTURES[0]['golden']>, string[]][] = [
    [{ experiences: [], education: [], projects: [], courses: [], certifications: [], languages: [], skills: [] }, ['graduation_project', 'training']],
    [{ projects: [] }, ['projects']],
  ];
  for (const [patch, expectedKinds] of skipBranches) {
    const branch = interviewFake(patch);
    r = await step(paid(), inbound('1'), branch.services);
    const kinds: string[] = [];
    while (r.state.master?.interview && kinds.length <= 10) {
      kinds.push(r.state.master.interview.current!.kind);
      r = await step(r.state, inbound('تخطي'), branch.services);
    }
    for (const kind of expectedKinds) assert(kinds.includes(kind));
    assert(kinds.length <= 10); assert.equal(r.state.master?.interviewDone, true);
    assert.equal(branch.calls.filter(c => c === 'render').length, 1);
  }

  for (const phrase of ['كفاية كده', 'مش عايز أكمل', 'ابعت الـ CV']) {
    const early = interviewFake(); r = await step(paid(), inbound('1'), early.services);
    r = await step(r.state, inbound(phrase), early.services);
    assert.equal(r.state.stage, 'cv_review', phrase); assert.equal(r.state.owner, 'sanad');
    assert.equal(r.state.master?.interviewDone, true);
    assert.equal(r.events.find(e => e.name === 'interview_done')?.meta?.endedEarly, true);
    assert.equal(early.calls.filter(c => c === 'render').length, 1);
    assert(r.events.some(e => e.name === 'master_thin'));
  }
  const split = interviewFake();
  const askBoth = await step(paid(), inbound('1'), split.services);
  const askPhone = await step(askBoth.state, inbound('test@example.com'), split.services);
  assert.equal(askPhone.state.master?.interview?.current?.label, 'phone');
  const askTitle = await step(askPhone.state, inbound('01012345678'), split.services);
  assert.equal(askTitle.state.master?.interview?.current?.kind, 'headline');
  const contactDraft = split.getDraft();
  assert(contactDraft.sections.contact.email && contactDraft.sections.contact.phone && !contactDraft.sections.headline);
  {
    // Audit #23 (Dec 21): an answer over 1,000 characters asks for two parts, spends no retry and calls no model;
    // part one is saved and the same question waits for part two, then the interview moves on.
    const before = split.calls.filter(c => c === 'draft-correct').length;
    let long = await step(structuredClone(askTitle.state), inbound('محاسب '.repeat(200)), split.services);
    assert.equal(text(long), copy.INTERVIEW_TOO_LONG);
    assert.equal(long.state.master?.interview?.attempts, 0); assert.equal(long.state.master?.interview?.current?.kind, 'headline');
    assert.equal(split.calls.filter(c => c === 'draft-correct').length, before);
    long = await step(long.state, inbound('Senior Accountant'), split.services);
    assert.equal(text(long), copy.INTERVIEW_SECOND_PART); assert.equal(long.state.master?.interview?.current?.kind, 'headline');
    const answered = long.state.master!.interview!.answered;
    long = await step(long.state, inbound('Financial Reporting'), split.services);
    assert.notEqual(long.state.master?.interview?.current?.kind, 'headline');
    assert.equal(long.state.master?.interview?.split, undefined);
    assert.equal(long.state.master?.interview?.answered, answered, 'two parts count as one answer');
    assert.equal(split.calls.filter(c => c === 'draft-correct').length, before + 2);
  }
  const failure = interviewFake(); failure.failNext(2);
  r = await step(paid(), inbound('1'), failure.services);
  const prompt = r.state.master!.interview!.prompt!;
  assert.equal(text(r), `${copy.INTERVIEW_INTRO}\n\n${prompt}`); // the intro leads the first question only
  r = await step(r.state, inbound('bad answer'), failure.services); assert.equal(text(r), `${copy.INTERVIEW_RETRY}\n\n${prompt}`);
  assert.equal(r.state.master!.interview!.prompt, prompt, 'reminders keep the original prompt');
  assert.deepEqual(r.events.find(e => e.name === 'interview_answer_failed')?.meta, { gap: 'contact', error: 'invalid_output' });
  r = await step(r.state, inbound('bad answer'), failure.services);
  assert.equal(r.state.master?.interview?.current?.kind, 'headline'); assert.equal(r.state.master.interview.skipped, 1);
  assert(text(r).startsWith(copy.INTERVIEW_GAVE_UP), 'a second failed answer is announced, never dropped in silence');
  const correct = failure.services.correctMasterDraft!;
  failure.services.correctMasterDraft = async () => ({ ok: false, error: 'unavailable' });
  r = await step(r.state, inbound('Accountant'), failure.services);
  assert.equal(r.state.master?.interview?.attempts, 0, 'outage consumes no attempt');
  failure.services.correctMasterDraft = correct;
  r = await step(r.state, inbound('01012345678'), failure.services);
  assert.equal(r.state.master?.interview?.current?.kind, 'headline');
  assert.equal(r.state.master.interview.attempts, 1);
  const draft = failure.getDraft();
  assert.equal(draft.clauses.find(c => c.id === draft.sections.contact.phone)?.text, '01012345678');
  r = await step(r.state, inbound('01012345678'), failure.services);
  assert.notEqual(r.state.master?.interview?.current?.kind, 'headline');
  assert.equal(r.state.master?.interview?.skipped, 2);
  assert.equal(failure.getDraft().sections.headline, null);

  const withdrawal = interviewFake();
  withdrawal.voice('افصل الإيميل');
  withdrawal.services.gmailCommand = async kind => { withdrawal.calls.push(kind); return 'تمام'; };
  const review = await step(paid(), inbound('1'), withdrawal.services);
  await step(review.state, inbound('', { kind: 'voice', file: { fileId: 'voice', mimeType: 'audio/ogg', bytes: 10, durationBoundSec: 2 } }), withdrawal.services);
  assert.equal(withdrawal.calls.filter(call => call === 'disconnect').length, 1);
  assert.equal(withdrawal.applied.length, 0);
  const voice = interviewFake(); voice.voice('synthetic@example.com 01012345678');
  r = await step(paid(), inbound('1'), voice.services);
  r = await step(r.state, inbound('', { kind: 'voice', file: { fileId: 'voice', mimeType: 'audio/ogg', bytes: 10, durationBoundSec: 2 } }), voice.services);
  assert(voice.calls.includes('voice')); assert.equal(r.state.master?.interview?.current?.kind, 'headline');
  assert.equal(voice.applied[0].answer, 'synthetic@example.com 01012345678');

  const interruptions = interviewFake(); r = await step(paid(), inbound('1'), interruptions.services);
  const before = structuredClone(r.state.master!.interview);
  r = await step(r.state, inbound('بكام'), interruptions.services);
  assert(text(r).includes('السعر التجريبي')); assert(text(r).endsWith(before!.prompt!));
  assert.deepEqual({ ...r.state.master?.interview, question: before!.question }, before);
  r = await step(r.state, inbound('اتفعل؟'), interruptions.services);
  assert(text(r).includes(copy.ONBOARDING_STATUS)); assert(text(r).endsWith(before!.prompt!));
  assert.equal(interruptions.applied.length, 0);
  const human = await step(r.state, inbound('عايز أكلم حد'), interruptions.services);
  assert.equal(human.handoff?.reason, 'human_request');
  const returned = await step(human.state, { kind: 'returned_to_sanad', by: 'staff', atMs: ++clock }, interruptions.services);
  assert.equal(returned.state.master?.interview?.current?.kind, 'contact');
  assert(text(returned).endsWith(before!.prompt!));
  const stopped = await step(r.state, inbound('وقف'), interruptions.services); assert.equal(stopped.state.stage, 'stopped');
  const erased = await step(r.state, inbound('امسح بياناتي'), interruptions.services); assert.equal(erased.state.stage, 'erased');

  // B: a thin or skipped tasks answer gets a separate suggestion; 1, 2 and 3 stay distinct.
  for (const choice of ['1', '2', '3'] as const) {
    const suggested = interviewFake(); r = await step(paid(), inbound('1'), suggested.services);
    for (const answer of ['تخطي', 'تخطي', 'تخطي', choice === '1' ? 'Prepare reports' : 'تخطي'])
      r = await step(r.state, inbound(answer), suggested.services);
    assert.equal(r.state.master?.interview?.current?.kind, 'tasks');
    assert.equal(r.state.master?.interview?.current?.suggestion, true);
    const count = suggested.applied.length;
    r = await step(r.state, inbound(choice), suggested.services);
    if (choice === '2') {
      assert.equal(text(r), copy.INTERVIEW_SUGGESTION_EDIT);
      r = await step(r.state, inbound('Review records\nPrepare reports'), suggested.services);
      assert.equal(suggested.applied.at(-1)?.approvedLines, undefined);
      assert(suggested.getDraft().clauses.filter(c => c.kind === 'exp_bullet').every(c => c.origin === 'customer_edit'));
    } else if (choice === '1') {
      assert(suggested.applied.at(-1)?.approvedLines?.length);
      assert.equal(suggested.getDraft().clauses.filter(c => c.origin === 'customer_approved').length, 3);
    } else assert.equal(suggested.applied.length, count);
    assert.equal(r.state.master?.interview?.current?.kind, 'summary');
  }
  const outage = interviewFake(); outage.services.suggestMaster = async () => { throw new Error('provider outage'); };
  r = await step(paid(), inbound('1'), outage.services);
  for (let i = 0; i < 4; i++) r = await step(r.state, inbound('تخطي'), outage.services);
  assert.deepEqual(r.state.master?.interview?.current, { kind: 'summary' });
  assert.equal(text(r), copy.interviewPrompt({ kind: 'summary' }, ''));
  r = await step(r.state, inbound('تخطي'), outage.services);
  assert.equal(r.state.master?.interviewDone, true); assert.equal(outage.calls.filter(c => c === 'render').length, 1);

  const ownSummary = interviewFake({ headline: 'Accountant',
    contact: { email: 'synthetic@example.com', phone: '01012345678', location: null, links: ['linkedin.com/in/synthetic-person'] },
    experiences: [{ title: 'Accountant', company: null, location: null, dates: '2020 - present', bullets: ['Review records', 'Prepare reports'] }] });
  ownSummary.services.suggestMaster = async () => null;
  r = await step(paid(), inbound('1'), ownSummary.services);
  assert.deepEqual(r.state.master?.interview?.current, { kind: 'summary' });
  assert.equal(r.state.master.interview.draft, undefined);
  const summaryPrompt = `اكتب في سطرين نبذة عنك: تخصصك، وخبرتك، وأهم حاجة بتعرف تعملها. ${copy.INTERVIEW_SKIP}`;
  assert.equal(r.state.master.interview.prompt, summaryPrompt);
  assert.equal(text(r), `${copy.INTERVIEW_INTRO}\n\n${summaryPrompt}`);
  const ownLines = ['Accountant experienced in reviewing records', 'Prepare reports and maintain documents'];
  r = await step(r.state, inbound(ownLines.join('\n')), ownSummary.services);
  assert.equal(r.state.master?.interviewDone, true);
  assert.equal(ownSummary.applied[0].approvedLines, undefined);
  assert.deepEqual(ownSummary.applied[0].gap, { kind: 'summary' });
  assert.deepEqual(ownSummary.getDraft().clauses.filter(c => c.kind === 'summary').map(c => c.text), ownLines);
  assert(ownSummary.getDraft().clauses.filter(c => c.kind === 'summary').every(c => c.origin === 'customer_edit'));
  assert.equal(ownSummary.calls.filter(c => c === 'render').length, 1);

  // A: old stored versions and in-flight contact requests retain their previous behaviour.
  const versioned = interviewFake(), old = paid(); old.master = { status: 'awaiting', hash: 'hash1', version: 1, editRounds: 0, failures: 0 };
  r = await step(old, inbound('1'), versioned.services);
  assert(!versioned.calls.includes('draft-build')); assert(versioned.calls.includes('build'));
  const stored = interviewFake(); stored.services.buildMasterDraft = async () => ({ ok: true, master: stored.getDraft(), eligible: false });
  r = await step(paid(), inbound('1'), stored.services); assert(!r.events.some(e => e.name === 'interview_started'));
  assert(stored.calls.includes('build'));
  const legacy = interviewFake(), legacyState = paid(); legacyState.stage = 'cv_review';
  const doc = master(); assert(doc.ok);
  legacyState.master = { status: 'awaiting', version: 1, hash: 'hash1', editRounds: 0, failures: 0,
    contactRequest: { missing: ['email'], attempts: 0, document: doc.document } };
  r = await step(legacyState, inbound('تخطي'), legacy.services);
  assert(r.replies.some(x => x.kind === 'document')); assert(!legacy.calls.includes('draft-build'));

  // Reminders re-ask the current draft question only once, including across changed draft hashes.
  const reminder = interviewFake(); r = await step(paid(), inbound('1'), reminder.services);
  const pending = r.state, expected = { questionId: pending.master!.offered!.questionId, hash: pending.master!.hash!, version: pending.master!.version! };
  const atMs = clock + MASTER_REMINDER_MIN_AGE_MS;
  const conv = { state: pending, subjectId: 'subject', purge: null } as unknown as Conversation;
  const masterDoc = { current: reminder.getDraft(), status: 'awaiting_approval', subjectId: 'subject', pdf: null,
    interviewDraft: true } as MasterDoc;
  assert(masterReminderCurrent(conv, masterDoc, { status: 'active', endsAtMs: atMs + 1000 }, expected, atMs));
  const iq = pending.master!.interview!.question!;
  const undelivered = structuredClone(pending);
  delete undelivered.master!.interview!.question!.sentAtMs;
  const earlyText = await engineStep(undelivered, inbound('2020 - present'), reminder.services);
  assert.equal(text(earlyText), pending.master!.interview!.prompt); assert.equal(reminder.applied.length, 0);
  iq.reminderTurnKey = 'reminder';
  const proof = questionDispatchPatch(pending, 'reminder', 0, atMs, 'reminder-ref', pending.master!.interview!.prompt);
  pending.master!.interview!.question = proof['state.master.interview.question'];
  for (const answer of ['2020 - present', 'تخطي']) {
    const stale = await engineStep(pending, inbound(answer, { quotedRef: 'previous' }), reminder.services);
    assert.equal(text(stale), pending.master!.interview!.prompt); assert.equal(reminder.applied.length, 0);
  }
  const advanced = await step(pending, inbound('تخطي', { quotedRef: 'reminder-ref', atMs: atMs + 1 }), reminder.services);
  assert.equal(advanced.state.master!.interview!.skipped, 1);
  const nextConv = { ...conv, state: advanced.state }, nextOffer = advanced.state.master!.offered!;
  const sub = { status: 'active', endsAtMs: atMs + 2 * MASTER_REMINDER_MIN_AGE_MS };
  assert(!masterReminderCurrent(nextConv, masterDoc, sub, nextOffer, atMs + 2));
  assert(!masterReminderCurrent(nextConv, masterDoc, sub, expected, atMs + MASTER_REMINDER_MIN_AGE_MS + 1));
  assert(masterReminderCurrent(nextConv, masterDoc, sub, nextOffer, atMs + MASTER_REMINDER_MIN_AGE_MS + 1));
  r = await step(pending, { kind: 'master_reminder', reminderId: 'r1', atMs, ...expected }, reminder.services);
  assert.equal(text(r), pending.master!.interview!.prompt);
  r = await step(r.state, { kind: 'master_reminder', reminderId: 'r2', atMs: atMs + 1, ...expected }, reminder.services);
  assert.equal(r.replies.length, 0);
  // Funnel commits restore authoritative state on proactive turns; persistent reminder records cover that case.
  reminder.services.interviewReminded = async () => true;
  r = await step(pending, { kind: 'master_reminder', reminderId: 'r3', atMs: atMs + 2, ...expected }, reminder.services);
  assert.equal(r.replies.length, 0);

  // A reminder's draft timestamp can never approve a PDF before actual dispatch.
  const delivery = interviewFake();
  let awaiting = await step(paid(), inbound('1'), delivery.services);
  const questionMarker = awaiting.state.master!.offered;
  assert(questionMarker?.interviewQuestion);
  awaiting = await engineStep(awaiting.state, inbound('كفاية كده'), delivery.services);
  awaiting.state.master!.offered = questionMarker; // commitTurn preserves concurrent offered timestamps.
  awaiting = await engineStep(awaiting.state, inbound('1'), delivery.services);
  assert.equal(text(awaiting), copy.MASTER_APPROVAL_WAITING); assert(!delivery.calls.includes('approve'));

  // D: missing name is outside the normal checklist, but gets a core-gate prompt below the cap.
  const core = interviewFake({ name: null, headline: 'Accountant', summary: ['Accountant with 4 years of experience'],
    contact: { email: 'synthetic@example.com', phone: '01012345678', location: null, links: ['linkedin.com/in/synthetic-person'] },
    experiences: [{ title: 'Accountant', company: null, location: null, dates: '2020 - present', bullets: ['Review records', 'Prepare reports'] }] });
  r = await step(paid(), inbound('1'), core.services);
  assert.equal(r.state.master?.interview?.current?.kind, 'name'); assert(!core.calls.includes('render'));
  // #184: nobody skips the name. The question says so by not offering it, and comes back in the same words until a name is given.
  const nameAsk = copy.interviewPrompt({ kind: 'name' }, ''); assert(!nameAsk.includes('تخطي')); assert(text(r)!.endsWith(nameAsk)); assert(!copy.INTERVIEW_INTRO.includes('تتخطاه'));
  for (const no of ['تخطي', 'مش عايز', 'بلاش', 'ليه', 'لا', 'نفس الاسم', 'زي ما هو', 'كفاية كده', 'تخطي', '1', 'بدون اسم', 'سيبها فاضية', 'skip']) {
    r = await step(r.state, inbound(no), core.services);
    assert.equal(text(r), nameAsk, no); assert.equal(r.state.master?.interview?.current?.kind, 'name'); assert(!core.calls.includes('render'), no);
  }
  // Their number, again and again, is no fault of ours: it never opens the way to a CV without a name.
  for (let n = 0; n < 6; n++) { r = await step(r.state, inbound('01012345678'), core.services); assert(text(r)!.endsWith(nameAsk)); assert(!core.calls.includes('render')); }
  r = await step(r.state, inbound('أنا Aya Mohamed'), core.services);
  assert(!r.events.some(e => e.name === 'master_thin')); assert.equal(core.calls.filter(c => c === 'render').length, 1);
  assert.equal(core.getDraft().clauses.find(c => c.id === core.getDraft().sections.name)?.text, 'Aya Mohamed');
  // Whoever ends the questions early is asked for the name first, then gets the CV. With a name in it already nothing changes.
  const early = interviewFake({ name: null });
  r = await step(paid(), inbound('1'), early.services); assert.equal(r.state.master?.interview?.current?.kind, 'contact');
  r = await step(r.state, inbound('كفاية كده'), early.services); assert.equal(text(r), nameAsk); assert(!early.calls.includes('render'));
  r = await step(r.state, inbound('مش عايز أكمل'), early.services); assert.equal(text(r), nameAsk);
  r = await step(r.state, inbound('Mona Ahmed'), early.services);
  assert.equal(early.calls.filter(c => c === 'render').length, 1); assert.equal(r.state.master?.interview, undefined); assert(early.getDraft().sections.name);
  const known = interviewFake(); r = await step(paid(), inbound('1'), known.services);
  r = await step(r.state, inbound('كفاية كده'), known.services); assert.equal(known.calls.filter(c => c === 'render').length, 1);
  // A fault of ours that lasts does not hold a paying customer for ever.
  const broken = interviewFake({ name: null }); r = await step(paid(), inbound('1'), broken.services); r = await step(r.state, inbound('كفاية كده'), broken.services);
  broken.failNext(4);
  for (let n = 0; n < 3; n++) { r = await step(r.state, inbound('Mona Ahmed'), broken.services); assert.equal(text(r), `${copy.INTERVIEW_RETRY_NAME}\n\n${nameAsk}`); }
  r = await step(r.state, inbound('Mona Ahmed'), broken.services); assert.equal(broken.calls.filter(c => c === 'render').length, 1);

  // #108: a single-language CV with jobs goes straight to polish when only the summary is missing.
  const ready = { headline: 'Accountant', contact: { email: 'synthetic@example.com', phone: '01012345678', location: null, links: ['linkedin.com/in/synthetic-person'] },
    experiences: [{ title: 'Accountant', company: null, location: null, dates: '2020 - present', bullets: ['Review records', 'Prepare reports'] }] };
  for (const polishedNow of [true, false]) {
    const polish = interviewFake(ready), order: string[] = [];
    const confirmed: (number | null)[] = [];
    polish.services.polishMaster = async years => { order.push('polish'); confirmed.push(years);
      return polishedNow ? { ok: true, polished: true, counts: { bullets: 2, rejected: 1 } } : { ok: true, polished: false }; };
    const render = polish.services.renderCurrent!;
    polish.services.renderCurrent = async () => {
      order.push('render');
      const reply = await render();
      return reply.ok && polishedNow ? { ...reply, polished: true, missingCore: [] } : reply;
    };
    const card = paid(); card.profileConfirmedAtMs = null;
    r = await step(card, inbound('1'), polish.services);
    assert.deepEqual(confirmed, [profile.years], 'the same turn confirmed these years');
    assert.deepEqual(r.events.find(e => e.name === 'master_thin')?.meta?.missing, polishedNow ? undefined : ['summary']);
    assert.equal(r.state.master?.interviewDone, true, 'no summary question: the draft goes straight to polish and render');
    assert.deepEqual(order, ['polish', 'render']);
    assert.equal(r.replies.filter(x => x.kind === 'document').length, 1);
    assert(text(r).endsWith(polishedNow ? copy.MASTER_REVIEW_POLISHED : copy.MASTER_REVIEW));
    assert.deepEqual(r.events.find(e => e.name === 'master_polished')?.meta, polishedNow ? { bullets: 2, rejected: 1, polished: true } : undefined);
  }
  // #19: the old summary question remains available where polish cannot generate a summary.
  for (const mixed of [true, false]) {
    const ineligible = interviewFake(mixed ? ready : { ...ready, experiences: [] });
    if (mixed) ineligible.setDraft({ ...ineligible.getDraft(), lang: 'mixed' });
    ineligible.services.polishMaster = async () => ({ ok: true, polished: false });
    ineligible.services.suggestMaster = async () => null;
    r = await step(paid(), inbound('1'), ineligible.services);
    if (!mixed) {
      assert.equal(r.state.master?.interview?.current?.kind, 'training');
      r = await step(r.state, inbound('تخطي'), ineligible.services);
    }
    assert.deepEqual(r.state.master?.interview?.current, { kind: 'summary' });
    assert(!ineligible.calls.includes('render'));
  }
  // #27: the first render can fail after persistence. Only the rendered master knows what to disclose.
  const retry = interviewFake(ready);
  let saved = false, firstRender = true;
  retry.services.polishMaster = async () => {
    const polished = !saved; saved = true; return { ok: true, polished };
  };
  retry.services.renderCurrent = async () => {
    if (firstRender) { firstRender = false; return { ok: false, error: 'unavailable' }; }
    const reply = master(2); assert(reply.ok); return { ...reply, polished: true };
  };
  r = await step(paid(), inbound('1'), retry.services);
  assert(!r.replies.some(x => x.kind === 'document'));
  r = await step(r.state, inbound('تمام'), retry.services);
  assert(text(r).endsWith(copy.MASTER_REVIEW_POLISHED)); assert(!r.events.some(e => e.name === 'master_polished'));
  assert(copy.MASTER_REVIEW_POLISHED.startsWith('حسّنت صياغة الـ CV من بياناتك بس'));
  for (const contact of [true, false]) {
    const direct = fake(), reply = master(2); assert(reply.ok);
    direct.builds.push({ ...reply, polished: true, polishCounts: { headline: 1, summary: 0, bullets: 0 },
      ...(contact ? { missingContact: ['phone' as const] } : {}) });
    r = await step(paid(), inbound('1'), direct.services);
    assert.deepEqual(r.events.find(e => e.name === 'master_polished')?.meta, { headline: 1, summary: 0, bullets: 0, polished: true });
    if (contact) r = await step(r.state, inbound('تخطي'), direct.services);
    assert(text(r).endsWith(copy.MASTER_REVIEW_POLISHED));
  }
  const polishDown = interviewFake(ready);
  polishDown.services.polishMaster = async () => { throw new Error('polish outage'); };
  r = await step(paid(), inbound('1'), polishDown.services);
  assert.equal(r.replies.filter(x => x.kind === 'document').length, 1, 'a polish outage still sends the draft');
  assert(text(r).endsWith(copy.MASTER_REVIEW));
}
async function main() {
  for (const [at, next, expected] of [
    ['2026-12-06 08:00', '2026-12-06 09:00', 'النهارده الساعة 9 الصبح'],
    ['2026-12-06 10:00', '2026-12-07 09:00', 'بكرة الساعة 9 الصبح'],
    ['2026-12-03 10:00', '2026-12-06 09:00', 'الأحد الساعة 9 الصبح'],
  ]) {
    const f = fake(), now = cairoAt(at.split(' ')[0], at.split(' ')[1]), nextMs = cairoAt(next.split(' ')[0], next.split(' ')[1]);
    f.services.nextListTime = async () => nextMs;
    let r = await step(paid(), inbound('1', { atMs: now - 10_000 }), f.services);
    r = await step(r.state, inbound('1', { atMs: now }), f.services);
    assert.equal(r.state.stage, 'active'); assert.equal(text(r), `${copy.ONBOARDING_DONE}\nأول قايمة وظايف هتوصلك ${expected} 📋`);
  }
  {
    const f = fake(), s = paid(); s.stage = 'onboarding'; s.profile!.currentEmployer = 'Acme';
    s.onboarding = { step: 'salary', retries: 0, answers: {} };
    const r = await step(s, inbound('8000'), f.services);
    assert.equal(r.state.onboarding?.step, 'excluded'); assert(text(r).includes('شركتك الحالية «Acme»'));
    assert(r.state.onboarding?.question, 'the dynamic question is tracked for delivery');
  }
  await interviewCases();
  const fresh = fake();
  let restarted = await step(paid(), inbound('امسح بياناتي'), fresh.services);
  const erasedAt = restarted.state.erasureRequestedAtMs;
  assert(erasureActive(restarted.state));
  restarted = await step(restarted.state, inbound('بدور على شغل'), fresh.services);
  assert.equal(restarted.state.stage, 'consent'); assert(erasureActive(restarted.state));
  restarted = await step(restarted.state, inbound('موافق'), fresh.services);
  const freshAt = restarted.state.freshStartAtMs;
  assert(freshAt! > erasedAt!); assert.equal(erasureActive(restarted.state), false);
  restarted = await step(restarted.state, { kind: 'activated', activationId: 'fresh-paid', by: 'staff', atMs: ++clock }, fresh.services);
  for (const answer of ['القاهرة', '1', '1', '1', '8000', 'مش شغال', 'لا', '1'])
    restarted = await step(restarted.state, inbound(answer), fresh.services);
  assert.equal(restarted.state.stage, 'awaiting_cv');
  restarted = await step(restarted.state, inbound(SYNTHETIC_CVS[0].text), fresh.services);
  assert.equal(restarted.state.stage, 'card');
  restarted = await step(restarted.state, inbound('1'), fresh.services);
  assert.equal(restarted.state.stage, 'cv_review');
  restarted = await step(restarted.state, inbound('1'), fresh.services);
  assert.equal(restarted.state.stage, 'active'); assert.equal(restarted.state.master?.status, 'approved');
  assert.equal(restarted.state.erasureRequestedAtMs, erasedAt); assert.equal(restarted.state.freshStartAtMs, freshAt);
  assert.equal(digestSkipReason(restarted.state), null);
  assert.equal(erasureActive(restarted.state, { dueAtMs: erasedAt! }), false, 'retired-subject purge can stay queued');
  assert.equal(erasureActive({ erasureRequestedAtMs: null }, { dueAtMs: erasedAt! }), true, 'legacy pending purge still blocks');
  assert.equal(erasureActive(restarted.state, { dueAtMs: freshAt! }), true, 'a newer pending purge still blocks');
  assert.equal(erasureActive({ erasureRequestedAtMs: erasedAt, freshStartAtMs: erasedAt }), true, 'fresh consent must be strictly newer');
  restarted = await step(restarted.state, inbound('امسح بياناتي'), fresh.services);
  assert(restarted.state.erasureRequestedAtMs! > freshAt!); assert(erasureActive(restarted.state));
  assert.equal(digestSkipReason(restarted.state), 'erased');
  assert.equal(copy.MASTER_APPROVAL_REMINDER,
    'لسه مستني موافقتك على الـ CV اللي بعتهولك علشان أبدأ أبعتلك وظايف 🙏\nابعت 1️⃣ لو تمام أو 2️⃣ لو عايز تعدّل حاجة.');
  for (const fixture of MASTER_CV_FIXTURES) assert(isSyntheticFixtureText(fixture.text));
  // All former active paths must consult the same gate.
  for (const path of ['card', 'onboarding', 'renewal', 'return', 'legacy_return'] as const) {
    const f = fake(), s = paid(); let input: FunnelInput;
    if (path === 'card') input = inbound('١');
    else if (path === 'onboarding') {
      s.stage = 'onboarding'; s.applyConsent = null; s.onboarding = { step: 'apply_consent', retries: 0, answers: {} }; input = inbound('1');
    } else if (path === 'renewal') input = { kind: 'activated', activationId: 'renewal', atMs: ++clock, by: 'staff' };
    else {
      s.stage = 'active'; s.owner = 'human';
      if (path === 'legacy_return') s.applyConsent = null;
      input = { kind: 'returned_to_sanad', atMs: ++clock, by: 'staff' };
    }
    const before = structuredClone(s), r = await step(s, input, f.services);
    assert.deepEqual(s, before); assert.equal(r.state.stage, 'cv_review', path); assert.equal(r.state.master?.status, 'awaiting');
    assert.deepEqual(r.replies.map(x => x.kind), path === 'renewal' ? ['text', 'document', 'text'] : ['document', 'text']);
    assert(text(r).endsWith(copy.MASTER_REVIEW));
    assert(r.events.some(e => e.name === 'master_sent')); assert.deepEqual(f.calls, ['approval', 'build']);
    const readApproved = f.services.masterApproved;
    f.services.masterApproved = async () => {
      const approved = await readApproved();
      return approved && { ...approved, currentEmployers: currentMasterEmployers([
        { company: 'NewCo', dates: null, end: 'present' },
        { company: 'ConcurrentCo', dates: '2023 حتى الآن', end: null },
        { company: 'Former', dates: '2020-2021', end: '2021-00' },
      ]) };
    };
    r.state.masterEmployers = ['OldCo'];
    // Audit #16 (Dec 21): the approved master no longer names Python; matching must follow it.
    const withFacts = f.services.masterApproved;
    f.services.masterApproved = async () => {
      const approved = await withFacts();
      return approved && { ...approved, matchFacts: masterMatchFacts({ clauses: [
        { id: 'k1', kind: 'skill', lang: 'en', text: 'Excel', verbatim: true, origin: 'extracted' },
        { id: 'k2', kind: 'skill', lang: 'en', text: 'React.js', verbatim: true, origin: 'customer_edit' },
      ] as MasterCv['clauses'] }) };
    };
    r.state.profile!.skills = ['excel', 'python', 'odoo']; r.state.profile!.certificates = ['cma'];
    const a = await step(r.state, inbound(path === 'card' ? '١ تمام' : 'تمام'), f.services);
    assert.deepEqual(a.state.profile?.skills, ['excel', 'react']); assert.deepEqual(a.state.profile?.certificates, []);
    assert.deepEqual(toMatchProfile(a.state, 'customer')?.skills, ['excel', 'react']);
    assert.equal(a.state.stage, 'active'); assert.equal(a.state.master?.status, 'approved'); assert.equal(text(a), copy.ONBOARDING_DONE);
    assert(a.events.some(e => e.name === 'master_approved'));
    // Review round 2, S2#15: master employers are Sanad's own protection, kept apart from the customer's list.
    assert.deepEqual(toMatchProfile(a.state, 'customer')?.excludedEmployers, []);
    assert.deepEqual(toMatchProfile(a.state, 'customer')?.protectedEmployers, ['OldCo', 'NewCo', 'ConcurrentCo']);
    assert.equal(a.state.cvSource, null, 'MS4-approval-clears-source');
    const buildsBeforeReuse = f.calls.filter(call => call === 'build').length;
    // Legacy returns have no apply consent: renewal must still run onboarding.
    // Return them from moderator ownership to exercise the approved-master gate instead.
    const reuseState = structuredClone(a.state);
    if (path === 'legacy_return') reuseState.owner = 'human';
    const reuseInput: FunnelInput = path === 'legacy_return'
      ? { kind: 'returned_to_sanad', by: 'staff', atMs: ++clock }
      : { kind: 'activated', activationId: 'reuse', by: 'staff', atMs: ++clock };
    const reused = await step(reuseState, reuseInput, f.services);
    assert.equal(reused.state.stage, 'active', 'MS4-approved-master-reusable-without-source');
    assert.equal(f.calls.filter(call => call === 'build').length, buildsBeforeReuse);
  }
  // D2: queuing v2 cannot approve it, nor can an inbound older than its eventual dispatch.
  const delayed = fake(), queued = await engineStep(paid(), inbound('1'), delayed.services);
  assert.equal(queued.state.master?.offered, undefined, 'D2-queue-is-not-offer');
  let delayResult = await engineStep(queued.state, inbound('1 تمام'), delayed.services);
  assert(!delayed.calls.includes('approve'), 'D2-no-approval-before-dispatch');
  queued.state.master!.offered = { hash: 'hash1', version: 1, sentAtMs: clock + 20_000 }; // after the next inbound
  delayResult = await engineStep(queued.state, inbound('1 تمام'), delayed.services);
  assert(!delayed.calls.includes('approve'), 'D2-delayed-inbound-not-approved');
  queued.state.master!.offered = { hash: 'old-hash', version: 1, sentAtMs: 0 };
  await engineStep(queued.state, inbound('1 تمام'), delayed.services);
  assert(!delayed.calls.includes('approve'), 'D2-offer-must-match-current-hash');
  const pdfFailure = fake(); pdfFailure.builds.push({ ok: false, error: 'master_pdf_gate' });
  const failedBuild = await engineStep(paid(), inbound('1'), pdfFailure.services);
  assert.equal(failedBuild.handoff?.reason, 'master_pdf_gate', 'D1-gate-handoff');
  assert.deepEqual(failedBuild.state.cvSource, paid().cvSource, 'MS4-failed-build-preserves-source');
  const failedApproval = fake();
  let unapproved = await step(paid(), inbound('1'), failedApproval.services);
  failedApproval.services.approveMaster = async () => ({ ok: false, error: 'unavailable' });
  unapproved = await step(unapproved.state, inbound('1'), failedApproval.services);
  assert.equal(unapproved.state.stage, 'cv_review');
  assert.deepEqual(unapproved.state.cvSource, paid().cvSource, 'MS4-failed-approval-preserves-source');
  const f = fake(); let r = await step(paid(), inbound('صح'), f.services);
  f.stale(); f.builds.push(master(2)); r = await step(r.state, inbound('١'), f.services);
  assert.equal(r.state.stage, 'cv_review'); assert.equal(r.state.master?.hash, 'hash2'); assert.equal(r.replies[0].kind, 'document');
  assert(!r.events.some(e => e.name === 'master_approved'));
  assert.deepEqual(r.state.cvSource, paid().cvSource, 'MS4-stale-approval-preserves-source');

  const editing = fake(); r = await step(paid(), inbound('1'), editing.services);
  for (let i = 1; i <= 3; i++) {
    r = await step(r.state, inbound('٢'), editing.services); assert.equal(r.state.master?.status, 'editing');
    assert.equal(text(r), copy.MASTER_EDIT_ASK); editing.edits.push(master(i + 1));
    r = await step(r.state, inbound('التاريخ 2020'), editing.services);
    assert.equal(r.state.master?.editRounds, i); assert.equal(r.state.master.status, 'awaiting'); assert.equal(r.replies[0].kind, 'document');
    assert(r.events.some(e => e.name === 'master_edited'));
  }
  r = await step(r.state, inbound('2'), editing.services); assert.equal(r.handoff?.reason, 'edit_rounds');
  assert.equal(editing.calls.filter(x => x === 'correct').length, 3);
  const failedEdit = fake(); r = await step(paid(), inbound('1'), failedEdit.services);
  r = await step(r.state, inbound('عدل'), failedEdit.services);
  for (const error of ['invalid_output', 'unreadable', 'unavailable'] as const) {
    // Each error gets its own first attempt; the second consecutive failure is tested below.
    r.state.master!.failures = 0;
    failedEdit.edits.push({ ok: false, error });
    r = await step(r.state, inbound('غير التاريخ في شركة النور إلى 2022'), failedEdit.services);
    assert.equal(r.state.master?.status, 'editing'); assert.equal(text(r), copy.MASTER_EDIT_REASK);
    assert.equal(r.state.master?.editRounds, 0, `failed-${error}-preserves-editRounds`);
  }
  r = await step(r.state, inbound('', { kind: 'voice', file: { fileId: 'voice', mimeType: 'audio/ogg', bytes: 10, durationBoundSec: 2 } }), failedEdit.services);
  assert.equal(r.state.master?.status, 'awaiting'); assert.equal(r.state.master?.editRounds, 1); assert(failedEdit.calls.includes('voice'));

  // C5: carry code-rendered changes; ambiguous targets re-ask, then hand off.
  const changes = fake(); let correctedReply = await step(paid(), inbound('1'), changes.services);
  correctedReply = await step(correctedReply.state, inbound('عدل'), changes.services);
  const editedMaster = master(2); assert(editedMaster.ok); changes.edits.push({ ...editedMaster, changes: 'OldCo → NewCo' });
  correctedReply = await step(correctedReply.state, inbound('Change OldCo to NewCo'), changes.services);
  const correctedDocument = correctedReply.replies.find(x => x.kind === 'document');
  assert.equal(correctedDocument?.caption, `${copy.MASTER_CAPTION}\nOldCo → NewCo`, 'C5-corrected-PDF-changes');
  const ambiguous = fake(); let ambiguousReply = await step(paid(), inbound('1'), ambiguous.services);
  ambiguousReply = await step(ambiguousReply.state, inbound('عدل'), ambiguous.services);
  ambiguous.edits.push({ ok: false, error: 'ambiguous_target' });
  ambiguousReply = await step(ambiguousReply.state, inbound('Change OldCo to NewCo'), ambiguous.services);
  assert.equal(ambiguousReply.state.owner, 'sanad', 'C5-first-ambiguous-target-reasks');
  assert.equal(text(ambiguousReply), copy.MASTER_EDIT_REASK);
  ambiguous.edits.push({ ok: false, error: 'ambiguous_target' });
  ambiguousReply = await step(ambiguousReply.state, inbound('Change OldCo to NewCo'), ambiguous.services);
  assert.equal(text(ambiguousReply), copy.MASTER_EDIT_EXIT);
  assert.equal(ambiguousReply.state.owner, 'sanad');
  ambiguous.edits.push({ ok: false, error: 'ambiguous_target' });
  ambiguousReply = await step(ambiguousReply.state, inbound('Change OldCo to NewCo'), ambiguous.services);
  assert.equal(ambiguousReply.state.owner, 'human', 'C5-ambiguous-target-handoff');
  assert.equal(ambiguousReply.state.master?.editRounds, 0, 'D-ambiguous-target-preserves-editRounds');
  assert(!ambiguousReply.replies.some(x => x.kind === 'document'), 'C5-no-wrong-PDF');
  // C6: cap falls after CMA but before "in progress"; the entire credential line is dropped.
  const intake = fake(), intakeState = paid(); intakeState.stage = 'awaiting_cv'; intakeState.cvSource = null;
  const prefix = SYNTHETIC_CVS[0].text + '\n';
  const padded = prefix + 'x'.repeat(FUNNEL_LIMITS.maxCvTextChars - prefix.length - 4) + '\nCMA in progress';
  const boundedIntake = await step(intakeState, inbound(padded), intake.services);
  assert.equal(boundedIntake.state.cvSource?.[0].text, padded.slice(0, padded.lastIndexOf('\n', FUNNEL_LIMITS.maxCvTextChars)), 'C6-last-complete-line');
  assert.equal(boundedIntake.state.cvSource?.[0].truncated, true, 'C6-intake-truncation-flag');
  assert(!boundedIntake.state.cvSource?.[0].text?.endsWith('CMA'), 'C6-no-partial-claim');
  // Owner 5-أ: an outage schedules an automatic retry (one waiting line per customer message, never «ابعت 1»);
  // the first build + 3 retries failing hands off.
  const outage = fake(); outage.builds.push(...Array.from({ length: 4 }, (): MasterReplyOutcome => ({ ok: false, error: 'budget_exhausted' })));
  r = await step(paid(), inbound('1'), outage.services);
  for (let i = 1; i <= 4; i++) {
    assert(r.events.some(e => e.name === 'master_failed'));
    if (i < 4) {
      assert.equal(text(r), copy.MASTER_PREPARING); assert.equal(r.state.master?.failures, 0);
      assert.equal(r.state.outageRetry?.attempt, i); assert.equal(r.state.outageRetry?.kind, 'master');
      r = await step(r.state, inbound('حاول'), outage.services);
    }
  }
  assert.equal(r.handoff?.reason, 'extraction_failed'); assert.equal(outage.calls.filter(x => x === 'build').length, 4);
  assert.equal(r.state.outageRetry, null);
  {
    // The tick: silent retries at +2 min, success sends the CV once; a not-yet-due or cleared retry is a no-op.
    const f = fake(); f.builds.push({ ok: false, error: 'unavailable' }, { ok: false, error: 'unavailable' });
    let t = await step(paid(), inbound('1'), f.services);
    assert.equal(text(t), copy.MASTER_PREPARING); assert(!text(t).includes(copy.BUSY_PAID));
    assert(t.events.some(e => e.name === 'outage_retry_scheduled' && e.meta?.attempt === 1));
    const due = t.state.outageRetry!.dueAtMs; assert.equal(due, clock + FUNNEL_LIMITS.outageRetryDelayMs);
    const early = await step(t.state, { kind: 'retry_due', retryId: 'r0', atMs: due - 1 }, f.services);
    assert.equal(early.replies.length, 0); assert.equal(f.calls.filter(x => x === 'build').length, 2 - 1);
    t = await step(t.state, { kind: 'retry_due', retryId: 'r1', atMs: due }, f.services);
    assert.equal(t.replies.length, 0, 'automatic retries are silent'); assert.equal(t.state.outageRetry?.attempt, 2);
    assert(t.events.some(e => e.name === 'outage_retry_result' && e.meta?.ok === false));
    t = await step(t.state, { kind: 'retry_due', retryId: 'r2', atMs: t.state.outageRetry!.dueAtMs }, f.services);
    assert.equal(t.replies.filter(x => x.kind === 'document').length, 1); assert(text(t).includes(copy.MASTER_REVIEW));
    assert.equal(t.state.outageRetry, null); assert.equal(t.state.master?.status, 'awaiting');
    assert(t.events.some(e => e.name === 'outage_retry_result' && e.meta?.ok === true));
    const again = await step(t.state, { kind: 'retry_due', retryId: 'r3', atMs: clock + 10 * 60_000 }, f.services);
    assert.equal(again.replies.length, 0); assert.equal(f.calls.filter(x => x === 'build').length, 3);
  }
  {
    // A customer «1» while a retry is pending builds now; the later tick finds nothing to do (no duplicate build).
    const f = fake(); f.builds.push({ ok: false, error: 'budget_exhausted' });
    let t = await step(paid(), inbound('1'), f.services); const due = t.state.outageRetry!.dueAtMs;
    t = await step(t.state, inbound('1'), f.services);
    assert.equal(t.replies.filter(x => x.kind === 'document').length, 1); assert.equal(t.state.outageRetry, null);
    const tick = await step(t.state, { kind: 'retry_due', retryId: 'r', atMs: due }, f.services);
    assert.equal(tick.replies.length, 0); assert.equal(f.calls.filter(x => x === 'build').length, 2);
  }
  {
    // Audit #12 (Dec 21): dispatch lost the review PDF (file_unavailable) and scheduled a retry: the tick re-renders and
    // resends; once the resends are used up, the next loss hands off instead of «النسخة الجديدة في الطريق» forever.
    const f = fake(); let t = await step(paid(), inbound('1'), f.services);
    assert.equal(t.replies.filter(x => x.kind === 'document').length, 1);
    const builds = f.calls.filter(x => x === 'build').length, m = t.state.master!;
    const lost = (count: number) => { const st = structuredClone(t.state);
      st.master!.deliveryLost = { hash: m.hash!, version: m.version!, count, atMs: clock };
      st.outageRetry = { kind: 'master', attempt: count, dueAtMs: clock }; return st; };
    const resent = await step(lost(1), { kind: 'retry_due', retryId: 'lost1', atMs: clock + 1 }, f.services);
    assert.equal(resent.replies.filter(x => x.kind === 'document').length, 1); assert.equal(resent.handoff, null);
    assert.equal(f.calls.filter(x => x === 'build').length, builds + 1); assert.equal(resent.state.outageRetry, null);
    const gaveUp = await step(lost(FUNNEL_LIMITS.masterDeliveryResends + 1), { kind: 'retry_due', retryId: 'lost3', atMs: clock + 1 }, f.services);
    assert.equal(gaveUp.handoff?.reason, 'extraction_failed'); assert.equal(f.calls.filter(x => x === 'build').length, builds + 1);
    assert.equal(gaveUp.state.outageRetry, null); assert.equal(gaveUp.state.master?.deliveryLost, undefined);
  }
  {
    // A staff take-over or STOP drops the pending retry; free customers keep FREE/BUSY wording (no retry).
    const f = fake(); f.builds.push({ ok: false, error: 'unavailable' });
    const t = await step(paid(), inbound('1'), f.services); const held = structuredClone(t.state); held.owner = 'human';
    const tick = await step(held, { kind: 'retry_due', retryId: 'h', atMs: t.state.outageRetry!.dueAtMs }, f.services);
    assert.equal(tick.replies.length, 0); assert.equal(tick.state.outageRetry, null); assert.equal(f.calls.filter(x => x === 'build').length, 1);
    const stop = await step(t.state, inbound('وقف'), f.services); assert.equal(stop.state.outageRetry ?? null, null);
    const invalid = fake(); invalid.builds.push({ ok: false, error: 'invalid_output' });
    const bad = await step(paid(), inbound('1'), invalid.services);
    assert.equal(text(bad), copy.BUSY_PAID); assert.equal(bad.state.outageRetry ?? null, null); assert.equal(bad.state.master?.failures, 1);
  }
  const missing = fake(); missing.builds.push({ ok: false, error: 'no_source' });
  const noSource = paid(); noSource.cvSource = null;
  r = await step(noSource, inbound('1'), missing.services); assert.equal(r.state.stage, 'awaiting_cv'); assert.equal(text(r), copy.PAID_NEED_CV);
  r = await step(r.state, inbound(SYNTHETIC_CVS[0].text), missing.services); assert.equal(r.state.stage, 'cv_review');
  assert.deepEqual(r.state.cvSource?.map(p => p.text), [SYNTHETIC_CVS[0].text]);
  r = await step(r.state, inbound('1'), missing.services); assert.equal(r.state.stage, 'active'); assert(r.state.profileConfirmedAtMs);

  const replacement = fake(); r = await step(paid(), inbound('1'), replacement.services);
  const pdf = { fileId: 'replacement', bytes: 100, mimeType: 'application/pdf', pages: 2 };
  r = await step(r.state, inbound('', { kind: 'pdf', file: pdf }), replacement.services);
  assert.equal(r.state.stage, 'card'); assert.equal(r.state.cvSource?.[0].fileId, pdf.fileId); assert.equal(r.state.master?.hash, null);
  assert(!r.purgeFileIds.includes(pdf.fileId));
  r = await step(r.state, inbound('1'), replacement.services); assert.equal(r.state.stage, 'cv_review');
  const previousSource = structuredClone(r.state.cvSource);
  replacement.extracts.push({ ok: false, error: 'not_cv' });
  r = await step(r.state, inbound('', { kind: 'pdf', file: { ...pdf, fileId: 'bad-replacement' } }), replacement.services);
  assert.deepEqual(r.state.cvSource, previousSource, 'a failed extraction cannot replace the source');

  for (const command of ['STOP', 'امسح بياناتي', 'دفعت', 'اشترك', 'عايز اعمل CV']) {
    const control = fake(); const review = (await step(paid(), inbound('1'), control.services)).state;
    control.calls.length = 0; r = await step(review, inbound(command), control.services);
    assert.equal(control.calls.length, 0, command);
    if (command === 'STOP') assert.equal(r.state.stage, 'stopped');
    else if (command === 'امسح بياناتي') { assert(r.erase); assert.equal(r.state.cvSource, null); assert.equal(r.state.master, null); }
    else assert.equal(r.state.owner, 'human');
  }
  for (const command of ['STOP', 'امسح بياناتي']) {
    const spoken = fake(); r = await step(paid(), inbound('1'), spoken.services); spoken.voice(command);
    r = await step(r.state, inbound('', { kind: 'voice', file: { fileId: 'voice', mimeType: 'audio/ogg', bytes: 10, durationBoundSec: 2 } }), spoken.services);
    assert.equal(r.state.stage, command === 'STOP' ? 'stopped' : 'erased');
    assert.equal(spoken.calls.filter(x => x === 'build').length, 1);
  }
  const renewal = fake(), s = paid(); s.master = { status: 'approved', hash: 'hash1', version: 1, failures: 0, editRounds: 1 };
  renewal.setApproved({ hash: 'hash1', version: 1 });
  r = await step(s, { kind: 'activated', activationId: 'renewed', by: 'staff', atMs: ++clock }, renewal.services);
  assert.equal(r.state.stage, 'active'); assert(!renewal.calls.includes('build')); assert.equal(r.replies.length, 1);
  assert.equal(r.state.cvSource, null, 'MS4-authoritative-approved-master-clears-legacy-source');
  // Legacy state preserves paid/consent/control fields and adds nulls.
  const { cvSource: _source, master: _master, ...old } = paid();
  const upgraded = upgradeFunnelState({ ...old, version: 1 } as unknown as FunnelState);
  assert.equal(upgraded.version, 2); assert.equal(upgraded.cvSource, null); assert.equal(upgraded.master, null);
  assert.deepEqual(upgraded.paid, old.paid); assert.deepEqual(upgraded.consent, old.consent);
  const noApply = fake(), refused = paid(); refused.applyConsent!.decision = 'refused';
  r = await step(refused, inbound('1'), noApply.services); r = await step(r.state, inbound('صح'), noApply.services);
  assert.equal(r.state.stage, 'active'); assert.equal(text(r), copy.ONBOARDING_DONE_NO_APPLY);
  const unknown = fake(); r = await step(paid(), inbound('1'), unknown.services);
  r = await step(r.state, inbound('???'), unknown.services); r = await step(r.state, inbound('???'), unknown.services);
  assert.equal(r.handoff, null); assert.equal(text(r), copy.MASTER_REVIEW);
  const expiry = fake(); r = await step(paid(), inbound('1'), expiry.services);
  r = await step(r.state, { kind: 'expired', atMs: ++clock }, expiry.services); assert.equal(r.state.stage, 'paywall');

  // Bug 2: active subscriber can request CV edit (3 production phrases + full round-trip back to active),
  // missing master asks for CV, edit rounds limit hands off, payment precedes edit, cv_review edit does not go to sales.
  for (const phrase of ['عاوز اعدل السيرة الذاتية بتاعتي', 'عاوز اعدل السيرة الذاتية', 'عاوز اعدل ال CV']) {
    const activeEdit = fake();
    const activeState: FunnelState = { ...paid(), stage: 'active', cvSource: null,
      master: { status: 'approved', hash: 'hash1', version: 1, failures: 0, editRounds: 0 } };
    activeEdit.setApproved({ hash: 'hash1', version: 1 });
    let flow = await step(activeState, inbound(phrase), activeEdit.services);
    assert.equal(flow.state.stage, 'cv_review', phrase);
    assert.equal(flow.state.master?.status, 'editing', phrase);
    assert.equal(text(flow), copy.MASTER_EDIT_ASK, phrase);
    assert(flow.events.some(e => e.name === 'master_edit_requested'), phrase);
    assert.equal(flow.handoff, null, phrase);
    activeEdit.edits.push(master(2));
    flow = await step(flow.state, inbound('التاريخ في الشركة 2020'), activeEdit.services);
    assert.equal(flow.state.master?.status, 'awaiting');
    assert.equal(flow.state.master?.version, 2);
    assert.equal(flow.replies[0].kind, 'document');
    activeEdit.setApproved({ hash: 'hash2', version: 2 });
    flow = await step(flow.state, inbound('1'), activeEdit.services);
    assert.equal(flow.state.stage, 'active');
    assert.equal(flow.state.master?.status, 'approved');
    assert.equal(flow.state.master?.hash, 'hash2');
    assert(flow.events.some(e => e.name === 'master_approved'));
  }
  // S1#13: ACTIVE_PDF_NOT_USED points to «عدّل الـ CV» then the file; that path replaces the source and
  // drops the old approval (master hash) instead of purging the new PDF.
  {
    const swap = fake(); swap.setApproved({ hash: 'hash1', version: 1 });
    const activeState: FunnelState = { ...paid(), stage: 'active',
      master: { status: 'approved', hash: 'hash1', version: 1, failures: 0, editRounds: 0 } };
    let flow = await step(activeState, inbound('', { kind: 'pdf', file: { fileId: 'unasked', bytes: 100, mimeType: 'application/pdf', pages: 2 } }), swap.services);
    assert.equal(text(flow), copy.ACTIVE_PDF_NOT_USED); assert.deepEqual(flow.purgeFileIds, ['unasked']);
    assert.equal(flow.state.master?.hash, 'hash1'); assert.equal(swap.calls.includes('extract'), false);
    flow = await step(flow.state, inbound('عاوز اعدل ال CV'), swap.services);
    assert.equal(flow.state.stage, 'cv_review'); assert.equal(text(flow), copy.MASTER_EDIT_ASK);
    const pdf = { fileId: 'new-cv', bytes: 100, mimeType: 'application/pdf', pages: 2 };
    flow = await step(flow.state, inbound('', { kind: 'pdf', file: pdf }), swap.services);
    assert(swap.calls.includes('extract')); assert.equal(flow.state.cvSource?.[0].fileId, pdf.fileId);
    assert.equal(flow.state.master?.hash, null); assert(!flow.purgeFileIds.includes(pdf.fileId));
  }
  {
    const noMaster = fake();
    const activeNoMaster: FunnelState = { ...paid(), stage: 'active', cvSource: null, master: null };
    const rNoMaster = await step(activeNoMaster, inbound('عاوز اعدل ال CV'), noMaster.services);
    assert.equal(rNoMaster.state.stage, 'awaiting_cv');
    assert.equal(text(rNoMaster), copy.PAID_NEED_CV);
    assert(rNoMaster.events.some(e => e.name === 'master_edit_requested'));

    const capped = fake();
    const activeCapped: FunnelState = { ...paid(), stage: 'active', cvSource: null,
      master: { status: 'approved', hash: 'hash1', version: 1, failures: 0, editRounds: FUNNEL_LIMITS.maxEditRounds } };
    const rCapped = await step(activeCapped, inbound('عاوز اعدل ال CV'), capped.services);
    assert.equal(rCapped.handoff?.reason, 'edit_rounds');
    assert.equal(rCapped.state.owner, 'human');
    assert(rCapped.events.some(e => e.name === 'master_edit_requested'));

    const payFirst = fake();
    const rPay = await step(activeCapped, inbound('دفعت عشان تعديل ال CV'), payFirst.services);
    assert.equal(rPay.handoff?.reason, 'payment');
    assert(!rPay.events.some(e => e.name === 'master_edit_requested'));
  }
  for (const editPhrase of ['عاوز اعدل ال CV', 'عاوز اعدل السي في', 'تعديل الملف']) {
    const cvReview = fake();
    const review = (await step(paid(), inbound('1'), cvReview.services)).state;
    const edited = await step(review, inbound(editPhrase), cvReview.services);
    assert.equal(edited.state.stage, 'cv_review', editPhrase);
    assert.equal(edited.state.owner, 'sanad', editPhrase);
    assert.equal(edited.state.master?.status, 'editing', editPhrase);
    assert.equal(text(edited), copy.MASTER_EDIT_ASK, editPhrase);
    assert.equal(edited.handoff, null, editPhrase);
  }
  {
    const sales = fake();
    const review = (await step(paid(), inbound('1'), sales.services)).state;
    const createCv = await step(review, inbound('عايز اعمل CV'), sales.services);
    assert.equal(createCv.handoff?.reason, 'cv_request');
    assert.equal(createCv.state.owner, 'human');
  }
  // B/C/D: intent-only add requests reply with section guides without calling the model or consuming editRounds;
  // failed adds (placeholder rejection, invalid_output, ambiguous_target, unreadable) reply the guide and preserve editRounds.
  {
    const intent = fake();
    let review = (await step(paid(), inbound('1'), intent.services)).state;
    review = (await step(review, inbound('2'), intent.services)).state;
    const beforeIntent = structuredClone(review);
    const prod2 = await step(review, inbound('محتاج اضيف خبره جديده'), intent.services);
    assert.equal(text(prod2), copy.MASTER_ADD_GUIDES.experience, 'B-production-sentence-2-guide');
    assert.equal(prod2.state.master?.editRounds, 0, 'B-no-edit-round');
    assert.equal(prod2.state.master?.version, beforeIntent.master?.version, 'B-cv-version-unchanged');
    assert.equal(prod2.state.master?.hash, beforeIntent.master?.hash, 'B-cv-hash-unchanged');
    assert.equal(intent.calls.filter(c => c === 'correct').length, 0, 'B-no-llm-call');

    for (const [phrase, guide] of [
      ['عاوز ازود كورس جديد', copy.MASTER_ADD_GUIDES.course],
      ['عايز اضيف شهادة جديدة', copy.MASTER_ADD_GUIDES.certification],
      ['محتاج اضيف مهارة', copy.MASTER_ADD_GUIDES.skill],
      ['اضافة تعليم جديد', copy.MASTER_ADD_GUIDES.education],
      ['حط مشروع جديد', copy.MASTER_ADD_GUIDES.project],
      ['اضيف لغة جديدة', copy.MASTER_ADD_GUIDES.language],
      ['عاوز اضيف حاجة جديدة', copy.MASTER_ADD_GUIDES.generic],
    ] as const) {
      const g = await step(prod2.state, inbound(phrase), intent.services);
      assert.equal(text(g), guide, phrase);
      assert.equal(g.state.master?.editRounds, 0, phrase);
      assert.equal(intent.calls.filter(c => c === 'correct').length, 0, phrase);
    }

    // Placeholder title rejected -> guide reply, no edit round consumed.
    const placeholder = await step(prod2.state, inbound('خبره جديده'), intent.services);
    assert.equal(text(placeholder), copy.MASTER_ADD_GUIDES.experience, 'C-placeholder-guide');
    assert.equal(placeholder.state.master?.editRounds, 0, 'C-no-edit-round');
    assert.equal(placeholder.state.master?.status, 'editing');
    assert.equal(intent.calls.filter(c => c === 'correct').length, 0, 'placeholder rejected before the model');

    // An ADD with content gets a correction re-ask on its first failure, not an intent-only guide.
    for (const error of ['invalid_output', 'unreadable', 'ambiguous_target'] as const) {
      intent.edits.push({ ok: false, error });
      const failedAdd = await step(placeholder.state, inbound('عاوز اضيف كورس PMP'), intent.services);
      assert.equal(text(failedAdd), copy.MASTER_ADD_GUIDES.course, `D-failed-add-${error}-guide`);
      assert.equal(failedAdd.state.master?.editRounds, 0, `D-failed-add-${error}-rounds`);
      assert.equal(failedAdd.state.owner, 'sanad');
      assert.equal(failedAdd.handoff, null);
    }

    // Language mismatch does not consume an edit round; only a successful new version counts.
    intent.edits.push({ ok: false, error: 'language_mismatch', languageAsk: 'اكتبها بالإنجليزي' });
    const langAsk = await step(placeholder.state, inbound('عاوز اضيف خبرة مدير مصنع'), intent.services);
    assert.equal(text(langAsk), 'اكتبها بالإنجليزي');
    assert.equal(langAsk.state.master?.editRounds, 0, 'D-language-ask-no-round');

    intent.edits.push(master(2));
    const okAdd = await step(langAsk.state, inbound('عاوز اضيف خبره اني اشتغلت مدير مصنع مكة ستور من سنة 2022 الي 2023'), intent.services);
    assert.equal(okAdd.state.master?.editRounds, 1, 'D-success-counts-round');
    assert.equal(okAdd.state.master?.unclearEdits, 0);
    assert.equal(okAdd.state.master?.version, 2);
  }
  {
    const f = fake();
    const review = await step(paid(), inbound('1'), f.services);
    const editing = (await step(review.state, inbound('2'), f.services)).state;
    const edits: Parameters<FunnelServices['correctMaster']>[0][] = [];
    const correct = f.services.correctMaster;
    f.services.correctMaster = opts => { edits.push(opts); return correct(opts); };
    const choices = siteJobs.map(({ title, company }, i) => ({ title, company, id: `x${i + 1}` })).reverse();
    f.voice(dutyNote);
    f.edits.push({ ok: false, error: 'ambiguous_target', dutyChoices: choices });
    const question = await step(editing, inbound('', { kind: 'voice', file: { fileId: 'voice', mimeType: 'audio/ogg', bytes: 10, durationBoundSec: 2 } }), f.services);
    assert.equal(text(question), 'المهام دي تبع أنهي شغلانة؟\n1. Site Engineer — Nile Build Contracting\n2. Junior Site Engineer — Delta Structures Co.');
    assert.equal(question.replies.length, 1);
    assert.deepEqual(question.state.master?.pendingDuties, { text: dutyNote, choices });
    assert.equal(question.state.master?.unclearEdits, 0); assert.equal(question.state.master?.failures, 0);
    assert.equal(question.state.master?.editRounds, 0); assert(!question.events.some(e => e.name === 'master_edit_failed'));
    for (const [answer, id] of [['1', 'x2'], ['٢', 'x1'], ['Delta Structures Co', 'x1'], ['nile build contracting', 'x2']]) {
      const applied = await step(question.state, inbound(answer), f.services);
      assert.equal(edits.at(-1)?.text, dutyNote); assert.equal(edits.at(-1)?.dutyExperienceId, id);
      assert.equal(applied.state.master?.pendingDuties, undefined); assert.equal(applied.state.master?.editRounds, 1);
      assert.equal(applied.replies[0].kind, 'document'); assert.equal(text(applied), copy.MASTER_REVIEW);
    }
    const dropped = await step(question.state, inbound('ضيف مهارة'), f.services);
    assert.equal(dropped.state.master?.pendingDuties, undefined); assert.equal(text(dropped), copy.MASTER_ADD_GUIDES.skill);
    const changed = await step(question.state, inbound('غير المسمى الوظيفي إلى مهندس'), f.services);
    assert.equal(changed.state.master?.pendingDuties, undefined); assert.equal(edits.at(-1)?.text, 'غير المسمى الوظيفي إلى مهندس');
    assert.equal(edits.at(-1)?.dutyExperienceId, undefined);

    const kinds = ['experiences_more', 'education_details', 'phone_missing', 'skills_layout', 'courses_more', 'photo'] as const;
    editing.master!.unclearEdits = 1;
    f.edits.push({ ok: false, error: 'no_change', unapplied: [...kinds] });
    const asks = await step(editing, inbound(vagueEdit), f.services);
    assert.equal(edits.at(-1)?.text, vagueEdit); assert.equal(asks.replies.length, 1);
    assert.equal(text(asks), kinds.map(k => copy.MASTER_UNAPPLIED[k]).join('\n'));
    assert(!text(asks).includes(copy.MASTER_EDIT_EXIT)); assert.equal(asks.state.master?.status, 'editing');
    assert.equal(asks.state.master?.unclearEdits, 1); assert.equal(asks.state.master?.failures, 0);
    assert.equal(asks.state.master?.editRounds, 0); assert.equal(asks.state.master?.hash, editing.master?.hash);
    assert(!asks.events.some(e => e.name === 'master_edit_failed')); assert.equal(asks.handoff, null);
    for (const message of [factDump, factDump.padStart(1000, 'بص ')]) {
      const updated = master(2); assert(updated.ok);
      f.edits.push({ ...updated, unapplied: ['skills_layout'], changes: '+ Primavera — 2022' });
      const partial = await step(asks.state, inbound(message), f.services);
      assert.equal(edits.at(-1)?.text, message);
      assert.deepEqual(partial.replies.map(x => x.kind), ['document', 'text']);
      assert(partial.replies[0].kind === 'document');
      assert.equal(partial.replies[0].caption, copy.MASTER_CAPTION + '\n+ Primavera — 2022');
      assert.equal(text(partial), copy.MASTER_UNAPPLIED.skills_layout);
      assert.equal(partial.state.master?.editRounds, 1); assert.equal(partial.state.master?.status, 'editing');
      assert.equal(partial.state.master?.unclearEdits, 0); assert.equal(partial.state.master?.failures, 0);
    }
    f.edits.push({ ok: false, error: 'no_change', unapplied: ['other'] });
    const other = await step(question.state, inbound('ظبطلي الجزء ده كمان'), f.services);
    assert.equal(other.state.master?.unclearEdits, 1); assert.equal(other.state.master?.failures, 0);
    assert.equal(text(other), copy.MASTER_UNAPPLIED.other);
  }
  // Dec 9: every editing exit re-asks approval without correcting or approving anything.
  for (const phrase of ['سيبه كده', 'سيب الـCV كده', 'خليه زي ما هو', 'تمام كده', 'كده تمام', 'مش عايز أعدل', 'لا خلاص', 'خلاص كده', 'مفيش تعديل', '1', 'موافق', 'طب سيب الـCV كده، هتبعت الوظايف امتى؟']) {
    const f = fake(); let r = await step(paid(), inbound('1'), f.services);
    r = await step(r.state, inbound('2'), f.services); f.calls.length = 0;
    r = await step(r.state, inbound(phrase), f.services);
    assert.equal(r.state.master?.status, 'awaiting', phrase);
    assert(text(r).includes(copy.MASTER_REVIEW), phrase);
    assert(!f.calls.includes('correct') && !f.calls.includes('approve'), phrase);
    if (phrase.includes('امتى')) assert(text(r).includes(copy.MASTER_JOBS_AFTER_APPROVAL));
  }
  {
    const f = fake(); let r = await step(paid(), inbound('1'), f.services);
    r = await step(r.state, inbound('2'), f.services);
    r.state.master!.offered!.hash = 'stale'; f.calls.length = 0;
    r = await step(r.state, inbound('1'), f.services);
    assert(f.calls.includes('build')); assert(!f.calls.includes('approve')); assert.equal(r.replies[0].kind, 'document');
  }
  {
    const f = fake(); let r = await step(paid(), inbound('1'), f.services);
    r = await step(r.state, inbound('2'), f.services);
    r = await step(r.state, inbound('ضيف الإيميل والرقم ورتّب الخبرة من الأحدث'), f.services);
    assert.equal(r.state.master?.pendingAdd, 'contact');
    assert(text(r).includes(copy.MASTER_EXPERIENCE_ORDER)); assert(text(r).includes(copy.MASTER_ADD_GUIDES.contact));
    assert(!f.calls.includes('correct'));
    r = await step(r.state, inbound('رتّب الخبرة من الأحدث'), f.services);
    assert(text(r).includes(copy.MASTER_EXPERIENCE_ORDER)); assert(!f.calls.includes('correct'));
  }
  for (const [error, counter, reason, label] of [
    ['missing_item', 'unclear', 'master_edit_unclear', 'طلب تعديل CV مش واضح'],
    ['unavailable', 'failure', 'master_edit_failed', 'تعديل الـ CV ماتمش (عطل)'],
  ] as const) {
    const f = fake(); let r = await step(paid(), inbound('1'), f.services);
    r = await step(r.state, inbound('2'), f.services);
    for (const [i, phrase] of ['دي مش خبرة جديدة، التعديل على الـ CV نفسه', 'البند هو أحمد سمير، التعديل تحته', 'غير البند أحمد سمير'].entries()) {
      f.edits.push({ ok: false, error });
      r = await step(r.state, inbound(phrase), f.services);
      assert.equal(r.state.master?.failures, counter === 'failure' ? i + 1 : 0);
      assert.equal(r.state.master?.unclearEdits, counter === 'unclear' ? i + 1 : 0);
      assert.deepEqual(r.events.filter(e => e.name === 'master_edit_failed').map(e => e.meta), [{ error, counter, n: i + 1 }]);
      assert(!JSON.stringify(r.events).includes(phrase));
      if (i < 2) assert.equal(r.handoff, null);
      if (i === 1) assert.equal(text(r), copy.MASTER_EDIT_EXIT);
    }
    assert.equal(r.handoff?.reason, reason);
    assert(r.handoff.noteAr.includes(label));
    assert.equal(handoffOrigin('handoff', reason), 'system');
  }
  {
    const f = fake(); let r = await step(paid(), inbound('1'), f.services);
    r = await step(r.state, inbound('2'), f.services);
    for (const error of ['missing_item', 'unavailable', 'ambiguous_target'] as const) {
      f.edits.push({ ok: false, error });
      r = await step(r.state, inbound('غير البند في شركة الخيال'), f.services);
      assert.equal(r.handoff, null); assert.notEqual(text(r), copy.MASTER_EDIT_EXIT);
    }
    assert.equal(r.state.master?.unclearEdits, 1); assert.equal(r.state.master?.failures, 1);
    r = await step(r.state, inbound('سيبه كده'), f.services);
    assert.equal(r.state.master?.unclearEdits, 0); assert.equal(r.state.master?.failures, 0);
  }
  // Contact capture is additive: old services/states without metadata retain the original review flow.
  for (const missingContact of [['email', 'phone'], ['email'], ['phone']] as const) {
    const f = fake(); const built = master(); assert(built.ok);
    f.builds.push({ ...built, missingContact: [...missingContact] });
    let r = await step(paid(), inbound('1'), f.services);
    assert(!r.replies.some(x => x.kind === 'document'));
    assert.equal(text(r), copy.masterContactAsk(missingContact));
    const edited = master(2); assert(edited.ok); f.edits.push(edited);
    r = await step(r.state, inbound('synthetic@example.com 01012345678'), f.services);
    assert.equal(r.state.master?.version, 2); assert.equal(r.state.master?.contactRequest, undefined);
    assert(r.replies.some(x => x.kind === 'document')); assert(text(r).includes(copy.MASTER_REVIEW));
    assert.equal(r.state.master?.editRounds, 0);
  }
  // Codex review 2026-12-23: the number they turn down never answers the missing-contact question.
  {
    const f = fake(); const built = master(); assert(built.ok); f.builds.push({ ...built, missingContact: ['phone'] });
    let r = await step(paid(), inbound('1'), f.services);
    r = await step(r.state, inbound('01012345678 ده مش رقمي'), f.services);
    assert(!f.calls.includes('correct')); assert(!r.replies.some(x => x.kind === 'document')); assert.equal(r.state.master?.contactRequest?.attempts, 1);
  }
  // Live Muse test Dec 21: «name@example,com» gets a typo hint before the re-ask, not the generic retry.
  {
    const f = fake(); const built = master(); assert(built.ok);
    f.builds.push({ ...built, missingContact: ['email'] });
    let r = await step(paid(), inbound('1'), f.services);
    r = await step(r.state, inbound('synthetic@example,com'), f.services);
    assert.equal(text(r), `${copy.EMAIL_TYPO_HINT}\n${copy.masterContactAsk(['email'])}`);
    assert(!r.replies.some(x => x.kind === 'document')); assert.equal(r.state.master?.contactRequest?.attempts, 1);
    r = await step(r.state, inbound('معرفش'), f.services);
    assert(text(r).includes(copy.MASTER_CONTACT_FALLBACK)); assert(!text(r).includes(copy.EMAIL_TYPO_HINT));
  }
  for (const skip of ['تخطي', 'مش عايز', 'bad twice']) {
    const f = fake(); const built = master(); assert(built.ok);
    f.builds.push({ ...built, missingContact: ['email', 'phone'] });
    let r = await step(paid(), inbound('1'), f.services);
    if (skip === 'bad twice') {
      r = await step(r.state, inbound('معرفش'), f.services); assert(!r.replies.some(x => x.kind === 'document'));
      r = await step(r.state, inbound('مش فاهم'), f.services);
      assert(text(r).includes(copy.MASTER_CONTACT_FALLBACK));
      assert.equal(r.state.master?.contactRequest, undefined);
    } else r = await step(r.state, inbound(skip), f.services);
    assert(r.replies.some(x => x.kind === 'document')); assert.equal(r.handoff, null); assert(!f.calls.includes('correct'));
  }
  {
    const f = fake(), built = master(); assert(built.ok);
    f.builds.push({ ...built, missingContact: ['email', 'phone'] });
    let r = await step(paid(), inbound('1'), f.services);
    r = await step(r.state, inbound('غلط'), f.services);
    const edited = master(2); assert(edited.ok); f.edits.push(edited);
    r = await step(r.state, inbound('synthetic@example.com'), f.services);
    assert.equal(r.state.master?.contactRequest?.attempts, 0);
    assert.equal(text(r), copy.masterContactAsk(['phone'])); assert(!r.replies.some(x => x.kind === 'document'));
    r = await step(r.state, inbound('مش عايز'), f.services);
    assert.equal(r.state.master?.hash, 'hash2'); assert.equal(r.replies[0].kind, 'document');
  }
  {
    const f = fake(), s = paid(); s.stage = 'onboarding'; s.onboarding = { step: 'residency', retries: 0, answers: {} };
    const r = await step(s, inbound('كده خلاص؟ هتبعتولي إمتى؟'), f.services);
    assert.equal(r.state.onboarding?.step, 'residency'); assert.equal(r.state.onboarding?.retries, 0);
    assert.equal(text(r), `${copy.ONBOARDING_STATUS}\n${copy.Q_RESIDENCY}`);
    s.onboarding.step = 'salary';
    const salary = await step(s, inbound('يعني 25'), f.services);
    assert.equal(salary.state.onboarding?.answers.salaryFloorEgp, 25000);
    assert(text(salary).startsWith('تمام، اعتبرته 25,000 جنيه 👍'));
  }
  {
    const f = fake(), s = initialFunnelState({ nowMs: 0 }); s.stage = 'paywall';
    f.services.paymentInstructionsAr = async () => 'طرق الدفع الاختبارية';
    const r = await step(s, inbound('يعني كده أنا اشتركت ولا لسه؟ أدفع إزاي؟'), f.services);
    assert.equal(text(r), `${copy.PAYWALL_STATUS}\nطرق الدفع الاختبارية`); assert.equal(r.handoff, null);
  }
  // Owner 2-أ (Dec 21 live test): a message sent while staff held the chat is answered on «رجّع لسند».
  {
    const details = 'ضيف كورس بريمافيرا 2022 وكورس OSHA 2023';
    const held = async () => {
      const f = fake(); let r = await step(paid(), inbound('1'), f.services);
      r = await step(r.state, inbound('2'), f.services);
      r = await step(r.state, inbound('عايز أكلم حد'), f.services);
      assert.equal(r.handoff?.reason, 'human_request');
      r = await step(r.state, inbound(details), f.services);
      assert.equal(r.replies.length, 0); assert.equal(r.state.heldInbound?.text, details);
      f.calls.length = 0;
      return { f, r };
    };
    {
      const { f, r } = await held();
      const back = await step(r.state, { kind: 'returned_to_sanad', by: 'staff', atMs: ++clock, customerWaiting: true }, f.services);
      assert.deepEqual(f.calls, ['correct']);
      assert.equal(back.replies[0].kind, 'document'); assert.equal(back.state.master?.hash, 'hash2');
      assert.equal(back.state.owner, 'sanad'); assert.equal(back.state.heldInbound, null);
      assert.deepEqual(back.events.map(e => e.name).slice(0, 2), ['returned_to_sanad', 'held_message_replayed']);
      assert(!JSON.stringify(back.events).includes('OSHA'));
      // A duplicate return is a no-op: the message is not replayed twice.
      const again = await step(back.state, { kind: 'returned_to_sanad', by: 'staff', atMs: ++clock, customerWaiting: true }, f.services);
      assert.deepEqual(f.calls, ['correct']); assert.equal(again.replies.length, 0);
    }
    {
      // Staff answered after the customer's message: the normal resume prompt, no replay.
      const { f, r } = await held();
      const back = await step(r.state, { kind: 'returned_to_sanad', by: 'staff', atMs: ++clock, customerWaiting: false }, f.services);
      assert(!f.calls.includes('correct')); assert.equal(back.state.heldInbound, null);
      assert(!back.events.some(e => e.name === 'held_message_replayed'));
    }
    {
      // Automatic (silent) return: a fresh held message is answered, a day-old one is not.
      const { f, r } = await held();
      const fresh = await step(r.state, { kind: 'returned_to_sanad', by: 'system', atMs: clock + 2 * 3_600_000, automatic: true, customerWaiting: true }, f.services);
      assert.deepEqual(f.calls, ['correct']); assert.equal(fresh.replies[0].kind, 'document');
      const old = await held();
      const stale = await step(old.r.state, { kind: 'returned_to_sanad', by: 'system', atMs: clock + 30 * 3_600_000, automatic: true, customerWaiting: true }, old.f.services);
      assert(!old.f.calls.includes('correct')); assert.equal(stale.replies.length, 0); assert.equal(stale.state.owner, 'sanad');
    }
    {
      // A held file whose bytes were not kept: ask for it again, then the usual prompt.
      const { f, r } = await held();
      r.state.heldInbound = { id: 'img', atMs: clock, kind: 'image', text: '', file: null };
      const back = await step(r.state, { kind: 'returned_to_sanad', by: 'staff', atMs: ++clock, customerWaiting: true }, f.services);
      assert(text(back).startsWith(copy.HELD_MEDIA_RESEND)); assert(!f.calls.includes('correct'));
    }
    {
      // STOP while staff hold the chat drops the held message.
      const { f, r } = await held();
      const stopped = await step(r.state, inbound('وقف'), f.services);
      assert.equal(stopped.state.heldInbound, null);
    }
  }
  sanadLog.info('test', 'Passed master gate paths, approval/staleness, edits, failures, source replacement, controls and migration');
}
main().catch(error => { sanadLog.error('test', 'Master funnel suite failed', error); process.exitCode = 1; });
