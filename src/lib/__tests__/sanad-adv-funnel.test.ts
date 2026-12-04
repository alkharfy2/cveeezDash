import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { initialFunnelState, step } from '../sanad/funnel/engine';
import { commitTurn, type Conversation } from '../sanad/funnel/store';
import { isOptOutMessage } from '../whatsapp/opt-out';
import * as copy from '../sanad/funnel/copy';
import type { ExtractedProfile, FunnelInput, FunnelServices, FunnelStage, FunnelState, MasterReplyOutcome } from '../sanad/funnel/types';

/** Adversarial expectations are handwritten, independent of production intent classifiers.
 * Collected invariants (not all have a newly proven counterexample):
 * - sanad-funnel-audit.test.ts I1: owned chats answer; human ownership suppresses all but control acknowledgements.
 * - Audit I2: paid users never fall into paywall; unpaid/expired users never become active.
 * - Audit I3/I4: chat/intent-only text never becomes content; replies are nonblank, bounded and actionable.
 * - Audit I5/I7: canned questions do not escalate; edits do not become CV-sales creation requests.
 * - Audit I6 and engine STOP tests: explicit withdrawal wins; mentions pause and need a delivered-question reply.
 * - types.ts F1/S6 and PLAN.md F1: consent precedes transcription/extraction/correction; customer-safe providers only.
 * - types.ts F2 and DECISIONS.md #26: atomic claims bound the number's one free preview and provider attempts.
 * - types.ts F3: facts count only after confirmation; unseen model demographics cannot silently become answers.
 * - PLAN.md F6/F7: paywall has no LLM processing; apply consent is explicit; unknown required answers stay unknown.
 * - PLAN.md F8 and DECISIONS.md #20/#28: genuine-inbound retention clock; immediate erasure barrier; bounded purge.
 * - engine.ts enterActive and sanad-funnel-master.test.ts: approval must match the delivered current master.
 * - runner.ts/store.ts and sanad-emu-funnel-flow.test.ts: duplicate ids do not replay a turn; lease owners fence commits.
 * - engine.ts service() and throwing-service tests: provider/service outages give actionable fallback, not aborted turns.
 * - types.ts/engine media tests: consent before voice, bounded PDF/photo/voice intake, rejected-file cleanup,
 *   synthetic-fixture isolation, bounded edits, and immutable caller state/additive legacy migration.
 * Every ADV case intentionally asserts the promised behaviour and FAILS on the reviewed code.
 * Only synthetic documents, fake services and an atomic in-memory commit adapter are used.
 */
const NOW = Date.parse('2026-12-03T10:00:00Z');
const profile: ExtractedProfile = {
  track: 'accounting', roleIds: ['acc_general'], years: 4, cityText: 'القاهرة',
  governorate: 'cairo', metro: 'greater_cairo', gender: 'male', militaryStatus: 'completed', nationality: 'EG',
  certificates: [], skills: ['excel'], currentEmployer: null, summaryAr: 'محاسب افتراضي',
  facts: [{ id: 'f1', type: 'role', valueAr: 'محاسب افتراضي', source: 'cv_text', confirmed: false }],
};
const document = (): MasterReplyOutcome => ({ ok: true, version: 2, hash: 'synthetic-hash-2',
  document: { fileId: 'synthetic-pdf-2', fileName: 'CV.pdf', mimeType: 'application/pdf', caption: copy.MASTER_CAPTION } });
function state(stage: FunnelStage = 'cv_review'): FunnelState {
  const s = initialFunnelState({ nowMs: NOW - 60_000 });
  Object.assign(s, { stage, paid: { activationId: 'synthetic-paid', by: 'synthetic-staff', atMs: NOW - 50_000 },
    consent: { version: 'consent-v2', atMs: NOW - 40_000, inboundId: 'synthetic-consent', reply: '1' },
    applyConsent: { version: 'apply-v1', atMs: NOW - 30_000, inboundId: 'synthetic-apply', reply: '1', decision: 'granted' },
    profile: structuredClone(profile), profileConfirmedAtMs: NOW - 20_000,
    profileDemographics: { gender: 'male', militaryStatus: 'completed', nationality: 'EG', confirmed: true },
    master: { status: stage === 'active' ? 'approved' : 'awaiting', version: 1, hash: 'synthetic-hash-1',
      offered: { hash: 'synthetic-hash-1', version: 1, sentAtMs: NOW - 10_000 }, editRounds: 0, failures: 0 } });
  return s;
}
let serial = 0;
function inbound(text: string, patch: Partial<Extract<FunnelInput, { kind: 'inbound' }>['message']> = {}): FunnelInput {
  return { kind: 'inbound', adLead: false, message: { id: `synthetic-in-${++serial}`, atMs: NOW,
    kind: 'text', text, file: null, ...patch } };
}
function fake() {
  const calls: { operation: string; text?: string }[] = [];
  let approved: { hash: string; version: number } | null = null;
  const services: FunnelServices = {
    async buildMaster() { calls.push({ operation: 'buildMaster' }); return document(); },
    async correctMaster(opts) { calls.push({ operation: 'correctMaster', text: opts.text }); return document(); },
    async approveMaster(opts) { calls.push({ operation: 'approveMaster' }); approved = { hash: opts.hash, version: 1 }; return { ok: true }; },
    async masterApproved() { calls.push({ operation: 'masterApproved' }); return approved; },
    async recordForward() { calls.push({ operation: 'recordForward' }); return { ok: true, status: 'private' }; },
    async previewAvailability() { return 'available'; }, async claimExtraction() { return { ok: true }; }, async releaseExtraction() {},
    async transcribe() { calls.push({ operation: 'transcribe' }); return { ok: true, text: 'شكرا جدا' }; },
    async extractCv() { calls.push({ operation: 'extractCv' }); return { ok: true, profile: structuredClone(profile) }; },
    async applyCorrection(p, text) { calls.push({ operation: 'applyCorrection', text }); return { ok: true, profile: structuredClone(p) }; },
    async buildPreview() { calls.push({ operation: 'buildPreview' }); return { ok: true,
      result: { status: 'none', items: [], searchedPairs: 0, cacheOnly: true } }; },
    async markPreviewUsed() {}, async priceTextAr() { return '100 جنيه'; }, async moderatorActive() { return true; },
    profileId: () => 'synthetic-profile', async controlQuestionDelivered() { return true; },
    async replyToDaily() { return null; }, async replyToDigest() { return { kind: 'clarify' }; },
  };
  return { services, calls };
}
type Case = { name: string; run: () => Promise<void> };
const cases: Case[] = [];
function adv(n: number, invariant: string, input: string, run: Case['run']) {
  cases.push({ name: `ADV-funnel-${n}: ${invariant} — ${input}`, run });
}

adv(1, 'AI requires unambiguous processing consent', 'queued PDF then موافق ❌', async () => {
  const s = state('consent'); s.paid = null; s.consent = null; s.applyConsent = null; s.profile = null; s.master = null;
  s.cvParts = [{ kind: 'pdf', fileId: 'synthetic-pending-pdf', text: null, mimeType: 'application/pdf', bytes: 200,
    pages: 1, inboundId: 'synthetic-upload', atMs: NOW - 1000 }];
  const f = fake(), r = await step(s, inbound('موافق ❌'), f.services);
  assert.deepEqual(f.calls.filter(c => c.operation === 'extractCv'), [],
    `Contradictory consent must clarify before extraction; actual consent=${r.state.consent?.reply}, stage=${r.state.stage}`);
});
adv(2, 'Applying requires unambiguous consent', 'apply-consent question then 1 👎', async () => {
  const s = state('onboarding'); s.applyConsent = null;
  s.onboarding = { step: 'apply_consent', retries: 0, answers: {} };
  const r = await step(s, inbound('1 👎'), fake().services);
  assert.notEqual(r.state.applyConsent?.decision, 'granted', 'Negative emoji cannot authorize job applications');
});
adv(3, 'Only affirmative review approves the PDF', 'delivered master then 1 ❌', async () => {
  const f = fake(), r = await step(state(), inbound('1 ❌'), f.services);
  assert.equal(f.calls.filter(c => c.operation === 'approveMaster').length, 0,
    `Negative review must not approve the CV; actual stage=${r.state.stage}, status=${r.state.master?.status}`);
});
adv(4, 'Every active transition verifies the stored current master', 'paid stale paywall; old approved hash; help', async () => {
  const s = state('paywall'); s.master!.status = 'approved';
  const f = fake(); // Authoritative masterApproved is null: current stored master has no approval.
  const r = await step(s, inbound('مساعدة'), f.services);
  assert.notEqual(r.state.stage, 'active', `Stale state bypassed masterApproved; calls=${JSON.stringify(f.calls)}`);
});
adv(5, 'A delayed inbound cannot cancel a newer erasure pause', 'erasure question at t; older greeting at t-1000', async () => {
  const f = fake(), original = state('active');
  const prompted = await step(original, inbound('ده نص قديم بيقول امسح بياناتي بس محتاج أعرف معناه'), f.services);
  assert.equal(prompted.state.stage, 'confirming_control'); // Establish the genuine production path first.
  const delayed = await step(prompted.state, inbound('السلام عليكم', { atMs: NOW - 1000 }), f.services);
  assert.equal(delayed.state.stage, 'confirming_control',
    `An inbound predating the question is not its answer; actual pending=${JSON.stringify(delayed.state.pendingControl)}`);
});

/** Only the Firestore surface used by commitTurn, with buffered atomic writes and create preconditions.
 * No fake implements classification, ownership, STOP cancellation or outbox decisions.
 */
function commitDb(initial: Record<string, Record<string, unknown>>) {
  let auto = 0;
  const docs = new Map(Object.entries(initial).map(([path, value]) => [path, structuredClone(value)]));
  const ref = (path: string): { path: string; collection: (name: string) => ReturnType<typeof collection> } =>
    ({ path, collection: name => collection(`${path}/${name}`) });
  function collection(path: string) { return { doc: (id = `synthetic-auto-${++auto}`) => ref(`${path}/${id}`) }; }
  const db = { collection, doc: ref, async runTransaction<T>(fn: (tx: unknown) => Promise<T>) {
    const writes: (() => void)[] = [];
    const tx = {
      async get(r: { path: string }) { return { exists: docs.has(r.path), data: () => structuredClone(docs.get(r.path)) }; },
      update(r: { path: string }, value: Record<string, unknown>) {
        writes.push(() => { assert(docs.has(r.path)); docs.set(r.path, { ...docs.get(r.path), ...structuredClone(value) }); });
      },
      set(r: { path: string }, value: Record<string, unknown>, options?: { merge: boolean }) {
        writes.push(() => docs.set(r.path, { ...(options?.merge ? docs.get(r.path) : {}), ...structuredClone(value) }));
      },
      create(r: { path: string }, value: Record<string, unknown>) {
        writes.push(() => { assert(!docs.has(r.path), 'Firestore create precondition'); docs.set(r.path, structuredClone(value)); });
      },
    };
    const result = await fn(tx); writes.forEach(write => write()); return result;
  } } as unknown as Firestore;
  return { db, docs };
}
adv(6, 'STOP is acknowledged even under staff ownership', 'human-owned protected chat then كفاية', async () => {
  const s = state('active'); s.owner = 'human';
  assert.equal(isOptOutMessage('كفاية'), false, 'Sales opt-out detector will not send a substitute confirmation');
  const input = inbound('كفاية'); assert.equal(input.kind, 'inbound'); if (input.kind !== 'inbound') return;
  const r = await step(s, input, fake().services);
  assert.deepEqual(r.replies, [{ kind: 'text', text: copy.STOPPED }]); assert.equal(r.state.stage, 'stopped');
  const conv: Conversation = { transport: 'gateway', numberHash: 'synthetic-number', subjectId: 'synthetic-subject', revokedSubjects: [],
    state: s, lease: { owner: 'synthetic-lease', untilMs: NOW + 60_000 }, seq: 0, createdAtMs: NOW, updatedAtMs: NOW, purge: null };
  const mem = commitDb({ 'sanad_conversations/synthetic-conv': conv as unknown as Record<string, unknown>,
    'gateway_conversations/synthetic-gateway': { sanad: { owner: 'human', protected: true, seq: 2,
      sinceMs: NOW - 1000, decidedBy: 'synthetic-staff' } } });
  await commitTurn(mem.db, { convId: 'synthetic-conv', owner: 'synthetic-lease', nowMs: NOW, state: r.state,
    transcript: [], inboundId: input.message.id, consents: r.consents, handoff: r.handoff, events: r.events, rotateSubject: r.erase,
    gateway: { gatewayConversationId: 'synthetic-gateway', session: 'synthetic-session', workId: null, messageDocId: null, storedFileId: null },
    replies: r.replies, triggerAtMs: NOW });
  const outbox = [...mem.docs].filter(([path]) => path.startsWith('sanad_outbox/')).map(([, value]) => value);
  assert.equal(outbox.length, 1); assert.equal(outbox[0].text, copy.STOPPED);
  assert.equal(outbox[0].status, 'queued', `No sales acknowledgement exists; actual reason=${outbox[0].reason}`);
});
adv(7, 'A daily-service outage returns a customer reply', 'active 1 with replyToDaily throwing', async () => {
  const f = fake(); f.services.replyToDaily = async () => { throw new Error('synthetic daily read unavailable'); };
  await assert.doesNotReject(async () => {
    const r = await step(state('active'), inbound('1'), f.services);
    assert(r.replies.length, 'Outage must return a retry reply');
  }, 'A service exception must not discard the entire turn');
});
adv(8, 'A digest-service outage returns a customer reply', 'active 1 with replyToDigest throwing', async () => {
  const f = fake(); f.services.replyToDigest = async () => { throw new Error('synthetic digest read unavailable'); };
  await assert.doesNotReject(async () => {
    const r = await step(state('active'), inbound('1'), f.services);
    assert(r.replies.length, 'Outage must return a retry reply');
  }, 'A service exception must not discard the entire turn');
});
adv(9, 'Intent without facts never becomes CV content', 'editing then عندي خبرة جديدة عاوز أزودها', async () => {
  const s = state(); s.master!.status = 'editing'; const f = fake();
  await step(s, inbound('عندي خبرة جديدة عاوز أزودها'), f.services);
  assert.deepEqual(f.calls.filter(c => c.operation === 'correctMaster'), [], 'Ask for the actual experience before spending an edit');
});
adv(10, 'A voice courtesy never becomes CV content', 'editing then voice transcript شكرا جدا', async () => {
  const s = state(); s.master!.status = 'editing'; const f = fake();
  const r = await step(s, inbound('', { kind: 'voice', file: { fileId: 'synthetic-voice', bytes: 300,
    mimeType: 'audio/ogg', durationBoundSec: 2 } }), f.services);
  assert(f.calls.some(c => c.operation === 'transcribe'));
  assert.deepEqual(f.calls.filter(c => c.operation === 'correctMaster'), [],
    `Courtesy was submitted as a correction; actual editRounds=${r.state.master?.editRounds}`);
});
adv(11, 'Out-of-order genuine messages never rewind retention', '12:00 inbound followed by delayed 11:59 inbound', async () => {
  const f = fake(), first = await step(state('active'), inbound('السلام عليكم'), f.services);
  const delayed = await step(first.state, inbound('السلام عليكم', { atMs: NOW - 60_000 }), f.services);
  assert.equal(delayed.state.lastGenuineInboundMs, NOW, 'F8 clock must retain the most recent genuine inbound time');
});
adv(12, 'Legacy paid cards still require processing consent', 'paid card without consent then 1', async () => {
  const s = state('card'); s.consent = null; s.master = null; s.profileConfirmedAtMs = null;
  const f = fake(), r = await step(s, inbound('1'), f.services);
  assert.equal(f.calls.filter(c => c.operation === 'buildMaster').length, 0,
    `Card confirmation bypassed consent and built customer PDF; actual stage=${r.state.stage}`);
});
adv(13, 'A routing answer predating the notice is not processing consent', 'job-menu 1 then a delayed older job-menu 1', async () => {
  const s = state('routing'); s.paid = null; s.consent = null; s.applyConsent = null; s.profile = null; s.master = null;
  s.cvParts = [{ kind: 'pdf', fileId: 'synthetic-pending-pdf', text: null, mimeType: 'application/pdf', bytes: 200,
    pages: 1, inboundId: 'synthetic-upload', atMs: NOW - 5000 }];
  const f = fake(), notice = await step(s, inbound('1'), f.services);
  assert.equal(notice.state.stage, 'consent'); assert.equal(notice.state.consent, null);
  const r = await step(notice.state, inbound('1', { atMs: NOW - 1000 }), f.services);
  assert.deepEqual(f.calls.filter(c => c.operation === 'extractCv'), [],
    `An older menu answer authorized extraction under a notice it predates; consentAtMs=${r.state.consent?.atMs}`);
});
adv(14, 'Approval refers to the PDF the customer answered', 'v2 delivered; 1 quoting the old v1 PDF', async () => {
  const f = fake();
  const editing = await step(state(), inbound('2', { atMs: NOW - 3000 }), f.services);
  assert.equal(editing.state.master?.status, 'editing');
  const edited = await step(editing.state, inbound('غير تاريخ شركة النور إلى 2022', { atMs: NOW - 2000 }), f.services);
  assert.equal(edited.state.master?.version, 2);
  // Simulate the real dispatcher recording successful delivery of v2 after the correction.
  // Lead triage: the dispatcher now stores the delivered message reference with the offer.
  edited.state.master!.offered = { hash: 'synthetic-hash-2', version: 2, sentAtMs: NOW - 1000, messageRef: 'synthetic-pdf-v2' };
  const r = await step(edited.state, inbound('1', { quotedRef: 'synthetic-quoted-old-pdf-v1' }), f.services);
  assert.equal(f.calls.filter(c => c.operation === 'approveMaster').length, 0,
    `A reply explicitly quoting v1 must not approve v2; actual approved hash=${r.state.master?.hash}, stage=${r.state.stage}`);
  await step(edited.state, inbound('1', { quotedRef: 'synthetic-pdf-v2' }), f.services);
  assert.equal(f.calls.filter(c => c.operation === 'approveMaster').length, 1, 'quoting the delivered v2 approves it');
  // An offer recorded before references existed keeps its time/hash binding; a quoted 1 must not loop on clarify.
  const legacy = structuredClone(edited.state);
  delete legacy.master!.offered!.messageRef;
  await step(legacy, inbound('1', { quotedRef: 'synthetic-unknown-ref' }), f.services);
  assert.equal(f.calls.filter(c => c.operation === 'approveMaster').length, 2, 'legacy offers stay approvable when quoted');
});

async function main() {
  let failures = 0;
  for (const c of cases) {
    try { await c.run(); console.log(`PASS ${c.name}`); }
    catch (error) { failures++; console.error(`FAIL ${c.name}`); console.error(error instanceof Error ? error.message : error); }
  }
  console.log(`${failures}/${cases.length} ADV cases failed on current production code`);
  if (failures) process.exitCode = 1;
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
