import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { DigestReadUnavailable, initialFunnelState, step } from '../sanad/funnel/engine';
import { commitTurn, type Conversation } from '../sanad/funnel/store';
import * as grammar from '../sanad/funnel/grammar';
import * as copy from '../sanad/funnel/copy';
import type { ExtractedProfile, FunnelInput, FunnelServices, FunnelStage, MasterReplyOutcome, OutboundReply } from '../sanad/funnel/types';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const profile: ExtractedProfile = { track: 'accounting', roleIds: ['acc_general'], years: 4, cityText: 'القاهرة',
  governorate: 'cairo', metro: 'greater_cairo', gender: 'male', militaryStatus: 'completed', nationality: 'EG',
  certificates: [], skills: ['excel'], currentEmployer: null, summaryAr: 'محاسب افتراضي', facts: [] };
function state(stage: FunnelStage = 'cv_review') {
  const s = initialFunnelState({ nowMs: NOW - 60_000 });
  s.stage = stage;
  if (stage === 'consent') s.processingNotice = { atMs: NOW - 1000, inboundId: 'synthetic-notice', sentAtMs: NOW - 1000 };
  s.paid = { activationId: 'synthetic-paid', by: 'synthetic-staff', atMs: NOW - 50_000 };
  s.consent = { version: 'consent-v2', atMs: NOW - 40_000, inboundId: 'synthetic-consent', reply: '1' };
  s.applyConsent = { ...s.consent, version: 'apply-v1', decision: 'granted' };
  s.profile = structuredClone(profile); s.profileConfirmedAtMs = NOW - 30_000;
  s.profileDemographics = { gender: 'male', militaryStatus: 'completed', nationality: 'EG', confirmed: true };
  s.master = { status: stage === 'active' ? 'approved' : 'awaiting', hash: 'synthetic-current', version: 2,
    offered: { hash: 'synthetic-current', version: 2, sentAtMs: NOW - 1000, messageRef: 'synthetic-current-pdf' },
    editRounds: 0, failures: 0 };
  return s;
}
let serial = 0;
function inbound(text: string, patch: Partial<Extract<FunnelInput, { kind: 'inbound' }>['message']> = {}): FunnelInput {
  return { kind: 'inbound', adLead: false, message: { id: `synthetic-regression-${++serial}`, atMs: NOW,
    kind: 'text', text, file: null, ...patch } };
}
function fake() {
  const calls: string[] = [];
  let approved: { hash: string; version: number } | null = null;
  const document = (): MasterReplyOutcome => ({ ok: true, version: 2, hash: 'synthetic-current',
    document: { fileId: 'synthetic-pdf', fileName: 'CV.pdf', mimeType: 'application/pdf', caption: copy.MASTER_CAPTION } });
  const services: FunnelServices = {
    async buildMaster() { calls.push('build'); return document(); },
    async correctMaster() { calls.push('correct'); return document(); },
    async approveMaster({ hash }) { calls.push('approve'); approved = { hash, version: 2 }; return { ok: true }; },
    async masterApproved() { calls.push('approval'); return approved; },
    async recordForward() { calls.push('forward'); return { ok: true, status: 'private' }; },
    async previewAvailability() { return 'available'; }, async claimExtraction() { return { ok: true }; }, async releaseExtraction() {},
    async transcribe() { calls.push('voice'); return { ok: true, text: 'متشكر أوي' }; },
    async extractCv() { calls.push('extract'); return { ok: true, profile }; },
    async applyCorrection() { calls.push('profileEdit'); return { ok: true, profile }; },
    async buildPreview() { calls.push('preview'); return { ok: true, result: { status: 'none', items: [], searchedPairs: 0, cacheOnly: true } }; },
    async markPreviewUsed() {}, async priceTextAr() { return null; }, async moderatorActive() { return true; },
    profileId: () => 'synthetic-profile', async controlQuestionDelivered() { return false; },
    async replyToDaily() { calls.push('daily'); return null; },
    async replyToDigest() { calls.push('digest'); return { kind: 'clarify' }; },
  };
  return { calls, services };
}

// Only storage/atomic writes are faked; commitTurn decides which replies may reach the outbox.
function memoryDb(initial: Record<string, unknown>) {
  const docs = new Map(Object.entries(initial)); let auto = 0;
  const ref = (path: string): { path: string; collection(name: string): ReturnType<typeof collection> } =>
    ({ path, collection: name => collection(`${path}/${name}`) });
  function collection(path: string) { return { doc: (id = `synthetic-auto-${++auto}`) => ref(`${path}/${id}`) }; }
  return { docs, db: { collection, doc: ref, async runTransaction(fn: (tx: unknown) => Promise<unknown>) {
    const writes: (() => void)[] = [];
    const tx = {
      async get(r: { path: string }) { return { exists: docs.has(r.path), data: () => structuredClone(docs.get(r.path)) }; },
      set(r: { path: string }, data: object, opts?: { merge: boolean }) {
        writes.push(() => docs.set(r.path, { ...(opts?.merge ? docs.get(r.path) as object : {}), ...structuredClone(data) }));
      },
      update(r: { path: string }, data: object) {
        writes.push(() => { assert(docs.has(r.path)); docs.set(r.path, { ...docs.get(r.path) as object, ...structuredClone(data) }); });
      },
      create(r: { path: string }, data: object) {
        writes.push(() => { assert(!docs.has(r.path)); docs.set(r.path, structuredClone(data)); });
      },
    };
    const result = await fn(tx); writes.forEach(write => write()); return result;
  } } as unknown as Firestore };
}

async function main() {
  for (const marker of ['👎', '❌', '✖', '🚫', '⛔', '🙅']) for (const text of [`موافق ${marker}`, `${marker} 1`, `1 تمام ${marker}`]) {
    assert.equal(grammar.yesNo(text), null, text); assert.equal(grammar.menuChoice(text), null, text);
    assert.equal(grammar.cardReply(text), null, text); assert.equal(grammar.masterReply(text), null, text);
    const s = state('onboarding'); s.applyConsent = null; s.onboarding = { step: 'apply_consent', retries: 0, answers: {} };
    assert.notEqual((await step(s, inbound(text), fake().services)).state.applyConsent?.decision, 'granted');
  }
  for (const text of ['1', 'موافق', '1 ✅']) {
    assert.equal(grammar.yesNo(text), 'yes');
    const s = state('consent'); s.consent = null;
    assert((await step(s, inbound(text), fake().services)).state.consent, text);
  }
  for (const text of ['1', 'تمام 👍', '1 ✅']) {
    const f = fake(), r = await step(state(), inbound(text), f.services);
    assert(f.calls.includes('approve'), text); assert.equal(r.state.stage, 'active');
  }
  console.log('PASS extra: negative markers across menus; ordinary affirmative replies remain valid');

  for (const approved of [null, { hash: 'synthetic-current', version: 1 }]) {
    const s = state('paywall'), f = fake(); s.master!.status = 'approved';
    f.services.masterApproved = async () => approved;
    const r = await step(s, inbound('السلام عليكم'), f.services);
    assert.notEqual(r.state.stage, 'active'); assert(f.calls.includes('build'));
  }
  for (const stage of ['card', 'cv_review'] as const) {
    const s = state(stage), f = fake(); s.consent = null;
    if (stage === 'card') s.paid = null; else s.master!.status = 'failed';
    const r = await step(s, inbound('1'), f.services);
    assert.equal(r.state.stage, 'consent'); assert.deepEqual(f.calls, []);
  }
  console.log('PASS extra: authoritative version check and consent gates cover other legacy processing paths');

  const controlFake = fake(); controlFake.services.controlQuestionDelivered = async (_p, _t, quote) => quote === 'synthetic-control-question';
  const prompted = await step(state('active'), inbound('ده نص قديم بيقول stop messages ومش بطلب ده دلوقتي '.repeat(2)), controlFake.services);
  assert.equal(prompted.state.stage, 'confirming_control');
  for (const patch of [{ atMs: NOW - 1 }, { atMs: NOW }, { atMs: NOW + 1, quotedRef: 'synthetic-old-question' }]) {
    const r = await step(prompted.state, inbound('1', patch), controlFake.services);
    assert.equal(r.state.stage, 'confirming_control'); assert.deepEqual(r.state.pendingControl, prompted.state.pendingControl);
    assert(!r.erase); assert(!controlFake.calls.includes('daily'));
  }
  const withdrawn = await step(prompted.state, inbound('كفاية', { atMs: NOW - 1 }), controlFake.services);
  assert.equal(withdrawn.state.stage, 'stopped');
  const answered = await step(prompted.state, inbound('1', { atMs: NOW + 1, quotedRef: 'synthetic-control-question' }), controlFake.services);
  assert.equal(answered.state.stage, 'stopped');
  const unbound = fake(), unboundReply = await step(prompted.state, inbound('1', { atMs: NOW + 1 }), unbound.services);
  assert.deepEqual(unboundReply.replies, [{ kind: 'text', text: copy.CONTROL_REPLY_CLARIFY }]);
  assert.deepEqual(unbound.calls, []); assert.equal(unboundReply.state.stoppedAtMs, null);
  for (const stage of ['active', 'erased'] as const) {
    const s = state(stage); s.lastGenuineInboundMs = NOW + 1000;
    assert.equal((await step(s, inbound('السلام عليكم'), fake().services)).state.lastGenuineInboundMs, NOW + 1000);
  }
  console.log('PASS extra: delayed/equal/old-quoted STOP answers stay paused; erasure restart retains the newest clock');

  const notice = state('consent'); notice.consent = null;
  notice.processingNotice = { inboundId: 'synthetic-notice', atMs: NOW - 1000, sentAtMs: NOW + 1000, messageRef: 'synthetic-notice-ref' };
  for (const patch of [{ atMs: NOW }, { atMs: NOW + 1000 }, { atMs: NOW + 2000, quotedRef: 'synthetic-old-menu' }]) {
    const f = fake(), r = await step(notice, inbound('1', patch), f.services);
    assert.equal(r.state.consent, null); assert(!f.calls.includes('extract')); assert.equal(r.state.stage, 'consent');
  }
  assert((await step(notice, inbound('1', { atMs: NOW + 2000, quotedRef: 'synthetic-notice-ref' }), fake().services)).state.consent);
  for (const quotedRef of ['synthetic-old-pdf', 'synthetic-unknown']) {
    const f = fake(), r = await step(state(), inbound('1', { quotedRef }), f.services);
    assert(!f.calls.includes('approve')); assert.equal(r.state.stage, 'cv_review'); assert(r.replies.length);
  }
  const current = fake(); assert.equal((await step(state(), inbound('1', { quotedRef: 'synthetic-current-pdf' }), current.services)).state.stage, 'active');
  console.log('PASS extra: notice delivery time and exact quoted message bind both consent and current-PDF approval');

  for (const text of ['عندي شهادة جديدة وعايز أضيفها', 'عايز أحطهم في المهارات', 'متشكر أوي', 'تسلم جدا']) {
    const s = state(), f = fake(); s.master!.status = 'editing';
    await step(s, inbound(text), f.services); assert(!f.calls.includes('correct'), text);
  }
  for (const stage of ['card', 'cv_review'] as const) {
    const s = state(stage), f = fake(); if (s.master) s.master.status = 'editing';
    await step(s, inbound('', { kind: 'voice', file: { fileId: 'synthetic-voice', mimeType: 'audio/ogg', bytes: 300, durationBoundSec: 2 } }), f.services);
    assert(f.calls.includes('voice')); assert(!f.calls.includes('correct')); assert(!f.calls.includes('profileEdit'));
  }
  const substance = state(), substantive = fake(); substance.master!.status = 'editing';
  await step(substance, inbound('أضف شهادة PMP من PMI سنة 2024'), substantive.services); assert(substantive.calls.includes('correct'));
  console.log('PASS extra: suffixed add intents and emphatic voice courtesies remain separate from actual CV facts');

  for (const operation of ['replyToDaily', 'replyToDigest'] as const) {
    const f = fake(); f.services[operation] = async () => { throw new TypeError('synthetic outage'); };
    const r = await step(state('active'), inbound('2 3'), f.services);
    assert.deepEqual(r.replies, [{ kind: 'text', text: copy.DAILY_REPLY_RETRY }]);
    assert.equal(r.state.unknownCount, 0); assert.equal(r.state.owner, 'sanad');
    if (operation === 'replyToDaily') assert(!f.calls.includes('digest'));
  }
  {
    // Audit #13 (Dec 21): an unread summary must not commit as "nothing to say" either; the runner retries next tick.
    const f = fake(); f.services.summary = async () => { throw new Error('synthetic outage'); };
    await assert.rejects(() => step(state('active'), { kind: 'summary', summaryId: 'synthetic-summary', atMs: NOW }, f.services), DigestReadUnavailable);
    const none = fake(); none.services.summary = async () => null;
    const quiet = await step(state('active'), { kind: 'summary', summaryId: 'synthetic-summary', atMs: NOW }, none.services);
    assert.equal(quiet.replies.length, 0);
  }
  {
    // Review S3#7: an unread digest must not commit as an empty turn (that releases every prepared job); the daily
    // runner catches this and retries on the next tick.
    const f = fake(); f.services.digestItems = async () => { throw new Error('synthetic outage'); };
    await assert.rejects(() => step(state('active'), { kind: 'digest', digestId: 'synthetic-digest', atMs: NOW }, f.services), DigestReadUnavailable);
  }
  console.log('PASS extra: daily outages cannot fall through to another list or escalate; proactive reads share the boundary');

  for (const [command, acknowledgement] of [['كفاية', copy.STOPPED], ['امسح بياناتي', copy.ERASED]]) {
    const s = state('active'); s.owner = 'human';
    const r = await step(s, inbound(command), fake().services);
    const conv: Conversation = { transport: 'gateway', numberHash: 'synthetic-number', subjectId: 'synthetic-subject', revokedSubjects: [],
      state: s, lease: { owner: 'synthetic-lease', untilMs: NOW + 60_000 }, seq: 0, createdAtMs: NOW, updatedAtMs: NOW, purge: null };
    const mem = memoryDb({ 'sanad_conversations/synthetic-conv': conv, 'gateway_conversations/synthetic-gateway': {
      sanad: { owner: 'human', protected: true, seq: 1, sinceMs: NOW - 1000, decidedBy: 'synthetic-staff' } } });
    const extra: OutboundReply[] = [{ kind: 'text', text: copy.ACTIVE_HELP },
      { kind: 'text', text: acknowledgement === copy.STOPPED ? copy.ERASED : copy.STOPPED },
      { kind: 'document', fileId: 'synthetic-doc', fileName: 'CV.pdf', mimeType: 'application/pdf', caption: acknowledgement }];
    await commitTurn(mem.db, { convId: 'synthetic-conv', owner: 'synthetic-lease', nowMs: NOW, state: r.state,
      transcript: [], inboundId: `synthetic-control-${serial}`, consents: r.consents, handoff: r.handoff, events: r.events, rotateSubject: r.erase,
      gateway: { gatewayConversationId: 'synthetic-gateway', session: 'synthetic-session', workId: null, messageDocId: null, storedFileId: null },
      replies: [...r.replies, ...extra], triggerAtMs: NOW });
    const outbox = [...mem.docs].filter(([path]) => path.startsWith('sanad_outbox/')).map(([, data]) => data as { status: string; text: string });
    assert.deepEqual(outbox.filter(x => x.status === 'queued').map(x => x.text), [acknowledgement]);
    assert.equal(outbox.filter(x => x.status === 'cancelled').length, extra.length);
  }
  console.log('PASS extra: human-owned STOP and erasure commit only their exact acknowledgement, suppressing all other replies');

  // A dispatcher can persist these references after the worker took its state snapshot.
  const stored = state('active');
  stored.processingNotice = { atMs: NOW - 3000, inboundId: 'synthetic-notice', sentAtMs: NOW - 2000, messageRef: 'synthetic-notice-ref' };
  const snapshot = structuredClone(stored); delete snapshot.master!.offered!.messageRef;
  snapshot.processingNotice = { atMs: NOW - 3000, inboundId: 'synthetic-notice' };
  const conv: Conversation = { transport: 'gateway', numberHash: 'synthetic-number', subjectId: 'synthetic-subject', revokedSubjects: [],
    state: stored, lease: { owner: 'synthetic-lease', untilMs: NOW + 60_000 }, seq: 0, createdAtMs: NOW, updatedAtMs: NOW, purge: null };
  const mem = memoryDb({ 'sanad_conversations/synthetic-conv': conv });
  await commitTurn(mem.db, { convId: 'synthetic-conv', owner: 'synthetic-lease', nowMs: NOW, state: snapshot,
    transcript: [], inboundId: 'synthetic-delivery-race', consents: [], handoff: null, events: [], rotateSubject: false });
  const committed = mem.docs.get('sanad_conversations/synthetic-conv') as Conversation;
  assert.deepEqual(committed.state.master?.offered, stored.master?.offered);
  assert.deepEqual(committed.state.processingNotice, stored.processingNotice);
  // The same race when the turn asks again: the delivery of the earlier menu and notice answers for the new copies.
  const old = { atMs: NOW - 3000, inboundId: 'synthetic-menu', index: 0 }, asked = { atMs: NOW, inboundId: 'synthetic-delivery-again', index: 0 };
  for (const version of ['consent-v4', 'consent-v4-details']) for (const menu of [old, asked]) {
    const doc = structuredClone({ ...conv, state: stored }), next = structuredClone(stored);
    doc.state.jobSearch = { menu: { ...old, sentAtMs: NOW - 2000, messageRef: 'synthetic-menu-ref' } }; next.jobSearch = { menu: { ...menu } };
    doc.state.processingNotice = { ...old, version: 'consent-v4', sentAtMs: NOW - 2000, messageRef: 'synthetic-notice-ref' }; next.processingNotice = { ...asked, version };
    const store = memoryDb({ 'sanad_conversations/synthetic-conv': doc });
    await commitTurn(store.db, { convId: 'synthetic-conv', owner: 'synthetic-lease', nowMs: NOW, state: next,
      transcript: [], inboundId: 'synthetic-delivery-again', consents: [], handoff: null, events: [], rotateSubject: false });
    const after = (store.docs.get('sanad_conversations/synthetic-conv') as Conversation).state;
    const seen = after.jobSearch!.menu!; assert.equal(seen.firstSentAtMs ?? seen.sentAtMs, NOW - 2000);
    assert.ok(seen.messageRef === 'synthetic-menu-ref' || seen.priorRefs?.includes('synthetic-menu-ref'));
    assert.equal(after.processingNotice?.firstSentAtMs, version === 'consent-v4' ? NOW - 2000 : undefined, 'the short notice never answers for the details');
  }
  console.log('PASS extra: concurrent delivery references survive a turn committing an older snapshot');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
