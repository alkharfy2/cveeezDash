import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { getSanadGatewayGate, OFF_GATE, parseGatewaySessions, resetSanadGatewayGateCache, resolveGatewayGate } from '../sanad/gateway/config';
import { decideNewConversationOwner, flipToHuman, isSanadEcho, textHash, handoffOrigin, systemReturnDue, isStaffRequest, gatewayErasureActive } from '../sanad/gateway/ownership';
import { initialFunnelState, step } from '../sanad/funnel/engine';
import type { FunnelServices } from '../sanad/funnel/types';
import { gatewayAliasDocId, gatewayInboundId, gatewayWorkId } from '../sanad/gateway/ids';
import { buildGatewayWorkItem, gatewayInboundKind } from '../sanad/gateway/work';
import { validateInboundId } from '../sanad/funnel/store';
import { sanadLog } from '../sanad/redact';

async function main() {
  assert.equal(gatewayErasureActive(undefined), false);
  for (const barrier of [{ erasureRequestedAtMs: 10 }, { erasureInboundAtMs: 20 }, { erasureRequestedAtMs: 10, erasureInboundAtMs: 20 }]) {
    assert(gatewayErasureActive(barrier));
    assert(gatewayErasureActive({ ...barrier, freshStartAtMs: 10 }));
    assert.equal(gatewayErasureActive({ ...barrier, freshStartAtMs: 21 }), false);
    assert(gatewayErasureActive({ ...barrier, freshStartAtMs: 21, erasureRequestedAtMs: 22 }));
  }
  const runtime = { enabled: true, killed: false, dryRun: false };
  const doc = { mode: 'live', goLiveAtMs: 1000, inventory: { status: 'complete' } };
  const input = { runtime, allowlisted: true, doc, idKeyOk: true };
  const live = { routing: 'live' as const, goLiveAtMs: 1000 };
  assert.deepEqual(parseGatewaySessions({}), new Set());
  assert.deepEqual(parseGatewaySessions({ SANAD_GATEWAY_SESSIONS: ' a, ,b,a, ' }), new Set(['a', 'b']));
  assert.deepEqual(resolveGatewayGate(input), live);
  for (const overrides of [
    { runtime: { ...runtime, enabled: false } }, { allowlisted: false }, { idKeyOk: false },
    { doc: null }, { doc: { ...doc, mode: 'off' } }, { doc: { ...doc, mode: 'unexpected' } },
  ]) assert.deepEqual(resolveGatewayGate({ ...input, ...overrides }), OFF_GATE);
  for (const overrides of [
    { runtime: { ...runtime, dryRun: true } }, { doc: { ...doc, mode: 'transfer_only' } },
    ...['none', 'running', undefined].map(status => ({ doc: { ...doc, inventory: { status } } })),
    { doc: { ...doc, inventory: null } },
    ...[null, NaN, Infinity, -Infinity, '1000', undefined].map(goLiveAtMs => ({ doc: { ...doc, goLiveAtMs } })),
  ]) assert.equal(resolveGatewayGate({ ...input, ...overrides }).routing, 'transfer_only');

  const env = { NODE_ENV: 'test', SANAD_ID_PEPPER: 'gateway-test-pepper-'.repeat(3), SANAD_GATEWAY_SESSIONS: 'session' };
  let reads = 0;
  const db = { collection() { return { doc() { return { async get() {
    reads++; return { exists: true, data: () => doc };
  } }; } }; } } as unknown as Firestore;
  resetSanadGatewayGateCache();
  assert.deepEqual(await getSanadGatewayGate('not-listed', { env, runtime, db }), OFF_GATE);
  assert.deepEqual(await getSanadGatewayGate('session', { env: { SANAD_ENABLED: 'true' }, runtime, db }), OFF_GATE);
  assert.deepEqual(await getSanadGatewayGate('session', { env: { SANAD_GATEWAY_SESSIONS: 'session' }, db }), OFF_GATE);
  assert.deepEqual(await getSanadGatewayGate('session', { env, runtime: { ...runtime, enabled: false }, db }), OFF_GATE);
  assert.deepEqual(await getSanadGatewayGate('session', { env: { NODE_ENV: 'production', SANAD_GATEWAY_SESSIONS: 'session' }, runtime, db }), OFF_GATE);
  assert.equal(reads, 0, 'unlisted, disabled and missing-key paths do not read Firestore');
  assert.deepEqual(await getSanadGatewayGate('session', { env, runtime, db }), live);
  assert.deepEqual(await getSanadGatewayGate('session', { env, runtime, db }), live);
  assert.deepEqual(await getSanadGatewayGate('session', { env, runtime: { ...runtime, dryRun: true }, db }),
    { ...live, routing: 'transfer_only' });
  assert.equal(reads, 1, 'gate is cached per session without bypassing a dry runtime');
  const realNow = Date.now;
  try {
    const later = realNow() + 30_000;
    Date.now = () => later;
    assert.deepEqual(await getSanadGatewayGate('session', { env, runtime, db }), live);
    assert.equal(reads, 2, 'cached gate expires after 30 seconds');
  } finally { Date.now = realNow; }
  resetSanadGatewayGateCache();
  const brokenDb = { collection() { throw new Error('test read error'); } } as unknown as Firestore;
  assert.deepEqual(await getSanadGatewayGate('session', { env, runtime, db: brokenDb }), OFF_GATE);
  resetSanadGatewayGateCache();

  const base = { gate: live, aliasKnown: false, adLead: false, firstKind: 'text' as const,
    firstText: 'السلام عليكم', messageAtMs: 1000, nowMs: 2000 };
  const sanad = decideNewConversationOwner(base)!;
  assert.deepEqual(sanad, { owner: 'sanad', reason: 'new_after_go_live', protected: true, seq: 1, decidedBy: 'system', sinceMs: 2000, protectionStartedAtMs: 2000 });
  for (const routing of ['off', 'transfer_only'] as const)
    assert.equal(decideNewConversationOwner({ ...base, gate: { ...live, routing }, adLead: true }), null);
  const cases = [
    { args: { adLead: true, aliasKnown: true, messageAtMs: 999, firstKind: 'media' as const, firstText: 'بكام' }, reason: 'before_go_live' },
    { args: { adLead: true, aliasKnown: true, firstKind: 'media' as const, firstText: 'بكام' }, reason: 'media_first' },
    { args: { aliasKnown: true, messageAtMs: 999, firstKind: 'media' as const, firstText: 'بكام' }, reason: 'inventory_known' },
    { args: { messageAtMs: 999, firstKind: 'media' as const, firstText: 'بكام' }, reason: 'before_go_live' },
    { args: { firstKind: 'media' as const, firstText: 'عايز اعمل CV' }, reason: 'media_first' },
  ];
  for (const c of cases) assert.deepEqual(decideNewConversationOwner({ ...base, ...c.args }), {
    owner: 'human', reason: c.reason, decidedBy: 'system', sinceMs: 2000, seq: 1, protected: false,
  });
  for (const [firstText, detail] of [ ['عايز اعمل CV', 'cv'], ['معنديش cv', 'no_cv'], ['بكام', 'price'],
    ['الاتنين', 'both'], ['عايز شغل وعايز cv', 'mixed'] ]) {
    assert.deepEqual(decideNewConversationOwner({ ...base, firstText }), {
      owner: 'human', reason: 'cv_first_message', detail, decidedBy: 'system', sinceMs: 2000, seq: 1, protected: false,
    });
  }
  assert.equal(decideNewConversationOwner({ ...base, firstText: 'بدور على شغل' })?.owner, 'sanad');
  for (const firstKind of ['image', 'pdf'] as const) {
    assert.equal(decideNewConversationOwner({ ...base, firstKind, firstText: 'بدور على شغل' })?.owner, 'sanad');
    assert.equal(decideNewConversationOwner({ ...base, firstKind, firstText: '' })?.owner, 'human');
    assert.equal(decideNewConversationOwner({ ...base, firstKind, firstText: 'عايز اعمل cv' })?.owner, 'human');
  }
  // Owner Dec 12 (1-ب): an ad lead goes to Sanad, even when the number chatted with us before.
  for (const aliasKnown of [false, true])
    assert.deepEqual(decideNewConversationOwner({ ...base, adLead: true, aliasKnown }), { ...sanad, detail: 'ad_lead' });
  assert.deepEqual(decideNewConversationOwner({ ...base, adLead: true, firstText: 'بكام' }), {
    owner: 'human', reason: 'cv_first_message', detail: 'price', decidedBy: 'system', sinceMs: 2000, seq: 1, protected: false,
  });
  const flipped = flipToHuman(sanad, { reason: 'human_reply', decidedBy: 'phone', nowMs: 3000 });
  const handoffAt = 4000, due = handoffAt + 3 * 3_600_000;
  const system = flipToHuman(sanad, { reason: 'handoff', detail: 'unclassified', decidedBy: 'sanad', nowMs: handoffAt });
  assert.equal(systemReturnDue(system, due - 1), false); assert.equal(systemReturnDue(system, due), true);
  assert.equal(systemReturnDue({ ...system, lastStaffMessageAtMs: handoffAt }, due), false);
  // A reply that could not leave comes back in ten minutes where no daily cap can refuse it again; a real handoff never does.
  const denied = flipToHuman(sanad, { reason: 'send_denied', decidedBy: 'sanad', nowMs: handoffAt }), soon = handoffAt + 600_000;
  assert.equal(systemReturnDue(denied, soon), false); assert.equal(systemReturnDue(denied, due), true);
  assert.equal(systemReturnDue(denied, soon - 1, true), false); assert.equal(systemReturnDue(denied, soon, true), true);
  assert.equal(systemReturnDue(system, soon, true), false);
  assert.equal(systemReturnDue({ ...denied, lastStaffMessageAtMs: handoffAt }, soon, true), false);
  // Campaign Dec 22: a lead nobody took comes back after twenty minutes, once, on an uncapped number only.
  const lead = { ...system, stage: 'job_search' }, twenty = handoffAt + 20 * 60_000;
  assert.equal(systemReturnDue(lead, twenty - 1, true), false); assert.equal(systemReturnDue(lead, twenty, true), true);
  assert.equal(systemReturnDue(lead, twenty), false); assert.equal(systemReturnDue({ ...lead, autoReturnedAtMs: 1 }, twenty, true), false);
  assert.equal(systemReturnDue({ ...lead, autoReturnedAtMs: 1 }, due, true), true);
  assert.equal(systemReturnDue({ ...lead, lastStaffMessageAtMs: handoffAt }, twenty, true), false);
  for (const stage of ['paywall', 'onboarding', 'active', 'cv_review', undefined]) assert.equal(systemReturnDue({ ...lead, stage }, twenty, true), false, stage);
  assert.equal(systemReturnDue({ ...lead, detail: 'no_track' }, twenty, true), true);
  assert.equal(systemReturnDue({ ...lead, detail: 'master_pdf_gate' }, twenty, true), false);
  for (const detail of ['payment', 'cv_request', 'human_request', 'moderator']) {
    assert.equal(systemReturnDue(flipToHuman(sanad, { reason: 'handoff', detail, decidedBy: 'sanad', nowMs: handoffAt }), due), false);
  }
  // Campaign Dec 22-23: a CV order nobody took for an hour, and they wrote again: the job search goes on, once.
  const order = { ...flipToHuman(sanad, { reason: 'handoff', detail: 'cv_request', decidedBy: 'sanad', nowMs: handoffAt }), stage: 'job_search' }, hour = handoffAt + 3_600_000, wrote = handoffAt + 60_000;
  assert.equal(systemReturnDue(order, hour, true, wrote), true); assert.equal(systemReturnDue(order, hour - 1, true, wrote), false);
  for (const last of [null, undefined, handoffAt]) assert.equal(systemReturnDue(order, hour, true, last), false, 'only when they wrote again and nobody answered');
  assert.equal(systemReturnDue(order, hour, false, wrote), false); assert.equal(systemReturnDue({ ...order, stage: 'paywall' }, hour, true, wrote), false);
  assert.equal(systemReturnDue({ ...order, lastStaffMessageAtMs: handoffAt + 1 }, hour, true, wrote), false); assert.equal(systemReturnDue({ ...order, autoReturnedAtMs: 1 }, hour, true, wrote), false);
  for (const detail of ['distress', 'moderator', 'ad_lead']) assert.equal(systemReturnDue({ ...order, detail }, due, true, wrote), false, detail);
  // Owner 2026-12-24: nobody takes these over, so after an hour they are Sanad's again, whether they wrote or not, at the offer too. Never a subscriber, never after staff wrote.
  for (const detail of ['human_request', 'price', 'subscribe', 'paywall_media']) for (const stage of ['job_search', 'card', 'paywall']) {
    const left = { ...order, detail, stage };
    assert.equal(systemReturnDue(left, hour, true, null), true, `${detail} ${stage}`); assert.equal(systemReturnDue(left, hour - 1, true, null), false); assert.equal(systemReturnDue(left, due, false, null), false);
    assert.equal(systemReturnDue({ ...left, autoReturnedAtMs: 1 }, hour, true, null), true); assert.equal(systemReturnDue({ ...left, lastStaffMessageAtMs: handoffAt + 1 }, due, true, null), false);
    assert.equal(systemReturnDue({ ...left, stopped: true }, due, true, null), false);
    for (const paid of ['active', 'onboarding', 'cv_review', undefined]) assert.equal(systemReturnDue({ ...left, stage: paid }, due, true, null), false);
  }
  // «عايز اشترك» before there was an offer is the same; the money they sent is with the staff.
  assert.equal(systemReturnDue({ ...order, detail: 'payment' }, due, true, wrote), false, 'money they say they sent stays with the staff');
  assert.equal(isStaffRequest(order), true); assert.equal(isStaffRequest({ ...order, detail: 'human_request' }), false); assert.equal(isStaffRequest({ ...order, reason: 'human_reply' }), false);
  for (const barrier of ['stopped', 'stopRequestedAtMs', 'stopInboundAtMs', 'erasureRequestedAtMs', 'erasureInboundAtMs'])
    assert.equal(systemReturnDue({ ...system, [barrier]: barrier === 'stopped' ? true : handoffAt }, due), false);
  assert.equal(handoffOrigin('handoff', 'future_unknown_reason'), 'customer', 'unclassified legacy ownership stays conservative');
  const resumed = await step({ ...initialFunnelState({ nowMs: handoffAt }), owner: 'human', stage: 'active',
    handoff: { reason: 'unclassified', atMs: handoffAt, inboundId: null, resumeStage: 'active' } },
  { kind: 'returned_to_sanad', by: 'system', automatic: true, atMs: due }, {} as FunnelServices);
  assert.equal(resumed.state.owner, 'sanad'); assert.equal(resumed.state.handoff, null);
  assert.equal(resumed.state.stage, 'active'); assert.deepEqual(resumed.replies, []);
  const requested = await step(initialFunnelState({ nowMs: handoffAt }), { kind: 'inbound', adLead: false,
    message: { id: 'human-request', kind: 'text', text: 'عايز أكلم موظف', atMs: handoffAt, file: null } },
  { moderatorActive: async () => false } as FunnelServices);
  assert.equal(requested.handoff?.reason, 'human_request'); assert.equal(requested.state.owner, 'human');
  assert.equal(flipped.owner, 'human'); assert.equal(flipped.reason, 'human_reply'); assert.equal(flipped.seq, 2);
  assert.equal(flipped.protected, true); assert.equal(flipped.sinceMs, 3000); assert.equal(flipped.decidedBy, 'phone');
  assert.equal(sanad.owner, 'sanad', 'pure transition does not mutate its input');
  assert.equal(flipToHuman(flipped, { reason: 'handoff', decidedBy: 'system', nowMs: 4000 }).protected, true);
  const detailed = flipToHuman(sanad, { reason: 'handoff', detail: 'cv_request', decidedBy: 'sanad', nowMs: 4000 });
  assert.equal(detailed.detail, 'cv_request');
  assert.ok(!('detail' in flipToHuman(detailed, { reason: 'human_reply', decidedBy: 'staff', nowMs: 5000 })));
  const echo = { ...sanad, lastSendTextHash: textHash(' hello '), lastSendAtMs: 200_000 };
  assert.equal(textHash('hello'), '2cf24dba5fb0a30e'); assert.equal(textHash(' hello '), textHash('hello'));
  for (const delta of [-120_000, 0, 120_000]) assert.equal(isSanadEcho(echo, 'hello', 200_000 + delta), true);
  for (const delta of [-120_001, 120_001]) assert.equal(isSanadEcho(echo, 'hello', 200_000 + delta), false);
  assert.equal(isSanadEcho(echo, 'other', 200_000), false); assert.equal(isSanadEcho(sanad, 'hello', 0), false);
  for (const [type, mime, kind] of [ ['text', null, 'text'], ['image', null, 'image'],
    ['document', 'application/pdf', 'pdf'], ['document', null, 'file'], ['document', 'text/plain', 'file'],
    ['document', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'pdf'], ['document', 'application/msword', 'file'],
    ['audio', 'audio/ogg', 'voice'], ['video', null, 'other'], ['sticker', null, 'other'],
    ['location', null, 'other'], ['contacts', null, 'other'] ] as const) assert.equal(gatewayInboundKind(type, mime), kind);
  const id = gatewayInboundId('session', 'false_201000000000@c.us_message', env);
  assert.doesNotThrow(() => validateInboundId(id)); assert.equal(id.length, 32); assert.ok(!id.includes('201000000000'));
  assert.equal(id, gatewayInboundId('session', 'false_201000000000@c.us_message', env));
  assert.notEqual(id, gatewayInboundId('other', 'false_201000000000@c.us_message', env));
  assert.notEqual(gatewayAliasDocId('session', 'phone', '201000000000', env), gatewayAliasDocId('session', 'lid', '201000000000', env));
  assert.notEqual(gatewayAliasDocId('session', 'phone', '201000000000', env), gatewayAliasDocId('other', 'phone', '201000000000', env));
  assert.equal(gatewayWorkId(id), 'w_' + id);
  assert.deepEqual(buildGatewayWorkItem({ session: 'session', gatewayConversationId: 'conv', messageDocId: 'message',
    inboundId: id, atMs: 1000, kind: 'text' }, 2000), { session: 'session', gatewayConversationId: 'conv',
    messageDocId: 'message', inboundId: id, atMs: 1000, kind: 'text', status: 'pending', attempts: 0, createdAtMs: 2000, updatedAtMs: 2000 });
  sanadLog.info('test', 'Passed gateway ownership, gates, opaque IDs, echoes and inbound kinds');
}
main().catch(error => { sanadLog.error('test', 'Gateway ownership suite failed', error); process.exitCode = 1; });
