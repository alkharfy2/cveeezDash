import './sanad-test-guard';
import assert from 'node:assert/strict';
import { initialFunnelState, step as engineStep, upgradeFunnelState } from '../sanad/funnel/engine';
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
  Object.assign(s, { stage: 'card', paid: { activationId: 'paid', atMs: 1, by: 'staff' }, profile: structuredClone(profile),
    profileDemographics: { gender: profile.gender, militaryStatus: profile.militaryStatus, nationality: profile.nationality, confirmed: true },
    profileConfirmedAtMs: 1, consent: { version: 'consent-v1', atMs: 1, inboundId: 'consent', reply: '1' },
    applyConsent: { version: 'apply-v1', atMs: 1, inboundId: 'apply', reply: '1', decision: 'granted' } });
  s.cvSource = [{ kind: 'text', text: SYNTHETIC_CVS[0].text, fileId: null, mimeType: null, bytes: 0, pages: null, inboundId: 'source', atMs: 0 }];
  return s;
}
let clock = 10;
const inbound = (text: string, patch: Partial<Extract<FunnelInput, { kind: 'inbound' }>['message']> = {}): FunnelInput =>
  ({ kind: 'inbound', adLead: false, message: { id: `in${++clock}`, atMs: clock, kind: 'text', text, file: null, ...patch } });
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
  if (r.replies.some(x => x.kind === 'document') && r.state.master?.hash && r.state.master.version) {
    r.state.master.offered = { hash: r.state.master.hash, version: r.state.master.version, sentAtMs: clock };
  }
  return r;
}
const text = (r: StepResult) => r.replies.filter(x => x.kind === 'text').map(x => x.text).join('\n');
async function main() {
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
    const a = await step(r.state, inbound(path === 'card' ? '١ تمام' : 'تمام'), f.services);
    assert.equal(a.state.stage, 'active'); assert.equal(a.state.master?.status, 'approved'); assert.equal(text(a), copy.ONBOARDING_DONE);
    assert(a.events.some(e => e.name === 'master_approved'));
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
  queued.state.master!.offered = { hash: 'hash1', version: 1, sentAtMs: clock + 10 };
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
  const outage = fake(); outage.builds.push(...Array.from({ length: 3 }, (): MasterReplyOutcome => ({ ok: false, error: 'budget_exhausted' })));
  r = await step(paid(), inbound('1'), outage.services);
  for (let i = 1; i <= 3; i++) {
    assert.equal(r.state.master?.failures, i); assert(r.events.some(e => e.name === 'master_failed'));
    if (i < 3) { assert.equal(text(r), copy.BUSY_PAID); r = await step(r.state, inbound('حاول'), outage.services); }
  }
  assert.equal(r.handoff?.reason, 'extraction_failed'); assert.equal(outage.calls.filter(x => x === 'build').length, 3);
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
    assert.equal(okAdd.state.master?.version, 2);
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
  {
    const f = fake(); let r = await step(paid(), inbound('1'), f.services);
    r = await step(r.state, inbound('2'), f.services);
    for (const [i, phrase] of ['دي مش خبرة جديدة، التعديل على الـ CV نفسه', 'البند هو أحمد سمير، التعديل تحته', 'غير البند أحمد سمير'].entries()) {
      f.edits.push({ ok: false, error: 'missing_item' });
      r = await step(r.state, inbound(phrase), f.services);
      assert.equal(r.state.master?.failures, i + 1);
      if (i === 1) assert.equal(text(r), copy.MASTER_EDIT_EXIT);
    }
    assert.equal(r.handoff?.reason, 'extraction_failed');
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
  for (const skip of ['تخطي', 'مش عايز', 'bad twice']) {
    const f = fake(); const built = master(); assert(built.ok);
    f.builds.push({ ...built, missingContact: ['email', 'phone'] });
    let r = await step(paid(), inbound('1'), f.services);
    if (skip === 'bad twice') {
      r = await step(r.state, inbound('معرفش'), f.services); assert(!r.replies.some(x => x.kind === 'document'));
      r = await step(r.state, inbound('مش فاهم'), f.services); assert(text(r).includes(copy.MASTER_CONTACT_FALLBACK));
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
  sanadLog.info('test', 'Passed master gate paths, approval/staleness, edits, failures, source replacement, controls and migration');
}
main().catch(error => { sanadLog.error('test', 'Master funnel suite failed', error); process.exitCode = 1; });
