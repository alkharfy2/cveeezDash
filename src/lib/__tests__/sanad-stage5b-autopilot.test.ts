import './sanad-test-guard';
import assert from 'node:assert/strict';
import { SupplyMemory } from './sanad-supply-memory';
import { autopilotExtras, AUTOPILOT_UNAVAILABLE } from '../sanad/daily/autopilot-policy';
import { autopilotSupplyAvailable } from '../sanad/daily/autopilot-supply';
import { DEFAULT_DAILY_CONFIG } from '../sanad/daily/config';
import { summaryForTurn, summaryIdFor } from '../sanad/daily/summary-store';
import { replyToDaily } from '../sanad/daily/replies';
import { initialFunnelState } from '../sanad/funnel/engine';
import type { Conversation } from '../sanad/funnel/store';
import { businessYmd } from '../tz';
import { dispatchSanadOutbox } from '../sanad/gateway/dispatch';

async function main() {
  const m = new SupplyMemory(), db = m.db, nowMs = Date.parse('2026-12-07T17:01:00Z'), convId = 'synthetic_live_supply';
  const id = summaryIdFor(convId, businessYmd(nowMs));
  const state = { ...initialFunnelState({ nowMs }), stage: 'active', owner: 'sanad', paid: { atMs: nowMs - 1000 },
    consent: { atMs: nowMs - 1000 }, applyConsent: { decision: 'granted' },
    autopilot: { status: 'off', onAtMs: null, consent: null, offeredAtMs: nowMs - 100, offerSummaryId: id } };
  m.seed('sanad_config/daily', { ...DEFAULT_DAILY_CONFIG, enabled: true, autopilotEnabled: true });
  m.seed(`sanad_conversations/${convId}`, { transport: 'gateway', subjectId: 'synthetic_subject', state });
  m.seed(`sanad_subscriptions/${convId}`, { status: 'active', endsAtMs: nowMs + 10000 });
  m.seed(`sanad_summaries/${id}`, { convId, subjectId: 'synthetic_subject', ymd: businessYmd(nowMs), status: 'built', weekly: null,
    turnCommittedAtMs: nowMs - 100, deliveredAtMs: nowMs - 50, offers: ['autopilot'], extras: ['synthetic legacy offer'] });
  const conv = (await db.doc(`sanad_conversations/${convId}`).get()).data() as Conversation;
  assert(!autopilotSupplyAvailable(conv)); assert(autopilotSupplyAvailable({ transport: 'sim' }));
  assert(autopilotSupplyAvailable({ transport: 'gateway', state: { ...conv.state, synthetic: true } }), 'synthetic dry-run fixtures still work');
  for (let n = 0; n < 5; n++) {
    m.seed(`sanad_allocations/history_${n}`, { convId, applicationId: `history_${n}`, vacancyId: `vacancy_${n}`, approvalMode: 'customer', approvedAtMs: nowMs - 1000 });
    m.seed(`sanad_tailored/history_${n}`, { convId, subjectId: conv.subjectId });
  }
  assert.deepEqual(await autopilotExtras(db, convId, { ...conv, state: { ...conv.state, autopilot: null } }, { enabled: true, weekly: false, nowMs }), { extras: [], offers: [] });
  assert.equal(await summaryForTurn(db, convId, id, nowMs), null, 'a queued legacy offer cannot be presented to a real subscriber');
  assert.equal(await replyToDaily(db, convId, 'شغّل التلقائي', { nowMs, inboundAtMs: nowMs, inboundId: 'synthetic_reply' }), AUTOPILOT_UNAVAILABLE);
  assert.equal((await db.doc(`sanad_conversations/${convId}`).get()).data()?.state.autopilot.status, 'off');
  const tomorrow = nowMs + 86_400_000;
  assert.equal(await replyToDaily(db, convId, '1', { nowMs: tomorrow, inboundAtMs: tomorrow, inboundId: 'synthetic_later_job_approval' }), null,
    'an old autopilot offer must not intercept later manual job approvals');
  assert.equal((await replyToDaily(db, convId, 'وقف التلقائي', { nowMs, inboundAtMs: nowMs, inboundId: 'synthetic_stop' }) as { autopilot: string }).autopilot, 'off');
  // A pre-deploy queued offer must also be withheld at the actual transport boundary.
  const session = 'synthetic_session';
  const env = { NODE_ENV: 'test', SANAD_GATEWAY_SESSIONS: session, SANAD_ID_PEPPER: 'synthetic-pepper-'.repeat(4) };
  m.seed(`gateway_sessions/${session}`, { status: 'WORKING' });
  m.seed(`sanad_gateway_sessions/${session}`, { mode: 'transfer_only' });
  m.seed('gateway_conversations/synthetic_gateway', { sanad: { owner: 'sanad', seq: 1 } });
  m.seed('sanad_outbox/synthetic_offer', { convId, session, gatewayConversationId: 'synthetic_gateway', summaryId: id,
    kind: 'proactive', text: 'Synthetic legacy offer', ownerSeq: 1, createdAtMs: nowMs - 1000,
    turnKey: 'synthetic_turn', index: 0, status: 'queued', notBeforeMs: 1, attempts: 0, lease: null });
  await dispatchSanadOutbox({ db, env, now: () => nowMs, sleep: async () => {},
    runtimeFresh: async () => ({ enabled: true, killed: false, dryRun: true }),
    claimSlot: async () => ({ allowed: true, reason: 'ok' }), recordSuccess: async () => {}, recordFailure: async () => {},
    send: async () => assert.fail('unsupported offer must not reach transport'), mirror: async () => {} });
  const queued = (await db.doc('sanad_outbox/synthetic_offer').get()).data()!;
  assert.equal(queued.status, 'cancelled'); assert.equal(queued.reason, 'autopilot_disabled');
  await db.doc(`sanad_conversations/${convId}`).update({ transport: 'sim' });
  assert((await summaryForTurn(db, convId, id, nowMs))?.offers.includes('autopilot'), 'the simulator retains its offer path');
  console.log('PASS unsupported live offers/activation withheld; simulator and withdrawal retained');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
